// WebGL2 レンダラ（SPEC 9 章）。ブラウザ専用。CLI もエディタもこの実装を使う。
//
// 上下の扱い: フレームバッファの行 0 を「画像の上端」と決める。頂点シェーダーは UV の y = 0 を
// 行 0 に対応させ、テクスチャも同じ向きで読むので、途中で反転は要らない。readPixels の結果も
// そのまま上端の行から並ぶ。

import type { Registry } from "../graph/compile";
import type { FrameTime } from "../graph/expr";
import { frameTime, gradientLut, resolveParams, timeAt } from "../graph/resolve";
import type { CompiledGraph, FileRef, Gradient, ResolvedValue } from "../graph/types";
import type { Filter, NodeDef, PassInput, RenderContext, Tex, UniformValue, Wrap } from "../nodes/define";
import { VERTEX_SHADER, fragmentSource, uniformDeclarations } from "../nodes/glsl";

/** 描画時のエラー。CLI は終了コード 2 にする。 */
export class RenderError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** 読み込んだ画像（file 型のパラメータ）。RGBA、8 ビット、ストレートアルファ、行 0 が上端。 */
export interface SourceImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** ノードの出力を持つテクスチャと、そこへ描くためのフレームバッファ。ノードには Tex として渡す。 */
interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, { location: WebGLUniformLocation; type: number }>;
}

interface TextureBinding {
  texture: WebGLTexture;
  wrap: Wrap;
  filter: Filter;
}

/** 最終読み出し。0〜1 に切り詰めてからアンプリマルチプライする（SPEC 5 章、9 章）。 */
const READOUT = /* glsl */ `
uniform sampler2D u_src;

vec4 node(vec2 uv) {
  vec4 c = clamp(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0), 0.0, 1.0);
  // 8 ビットにするとアルファが 0 になる画素は、色も 0 にそろえる。
  if (c.a < 0.5 / 255.0) return vec4(0.0);
  return vec4(min(c.rgb / c.a, 1.0), c.a);
}
`;

const COPY = /* glsl */ `
uniform sampler2D u_src;

vec4 node(vec2 uv) {
  return texelFetch(u_src, ivec2(gl_FragCoord.xy), 0);
}
`;

/**
 * サムネイル用の読み出し（エディタ。SPEC 14.1）。縮めながら読むので、1 画素につき最大 4×4 か所を平均する。
 * 切り詰めとアンプリマルチプライは、最終読み出しと同じ。
 */
const THUMBNAIL = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform int u_taps;

vec4 node(vec2 uv) {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      if (x >= u_taps || y >= u_taps) continue;
      vec2 offset = (vec2(float(x), float(y)) + 0.5) / float(u_taps) - 0.5;
      sum += clamp(texture(u_src, uv + offset * u_texel), 0.0, 1.0);
    }
  }
  vec4 c = sum / float(u_taps * u_taps);
  if (c.a < 0.5 / 255.0) return vec4(0.0);
  return vec4(min(c.rgb / c.a, 1.0), c.a);
}
`;

/** 評価するノードの順と、各ノードの出力を使う箇所の数。 */
interface Pass {
  order: string[];
  /** ノード ID → その出力を入力に使う箇所の数。0 になった時点でテクスチャを返す。 */
  consumers: Map<string, number>;
}

interface Plan extends Pass {
  /** order のうち、状態を持つノード（SPEC 14.2）。 */
  stateful: string[];
  /** 状態を持つノードと、その上流のノードだけの評価順。フレームを区切って計算するときに、区切りごとに実行する。 */
  inner: Pass;
}

/** ループ素材で、状態を持つノードを、先頭のフレームの前に空回しする周の数（SPEC 14.2）。 */
const PREROLL_LAPS = 2;
/** 1 フレームを区切る数の上限。 */
const MAX_SLICES = 16;

/** 状態を持つノードの、あるフレームでの結果。 */
interface Snapshot {
  /** そのフレームでの出力。先頭のフレームの手前では null。 */
  target: Target | null;
  /** そのフレームの終わりの状態。型はノードごとに違う。 */
  state: unknown;
}

/** 状態を持つノードが、フレームをまたいで持つもの（SPEC 14.2）。 */
interface Memory {
  /** current が何フレーム目の結果か。-1 は、先頭のフレームの手前。 */
  frame: number;
  /** current の 1 つ前の結果。同じフレームを描き直すときは、ここからやり直す。 */
  previous: Snapshot;
  current: Snapshot;
}

/** `renderFrameWithThumbnails` の結果。どれも RGBA（8 ビット、ストレートアルファ）で、行 0 が上端。 */
export interface FrameWithThumbnails {
  /** 最終の絵。`renderFrame` と同じ。 */
  pixels: Uint8Array;
  /** ノード ID → そのノードの出力を縮めた絵。出力ノードは含まない。 */
  thumbnails: Map<string, Uint8Array>;
  thumbnailWidth: number;
  thumbnailHeight: number;
}

export class Renderer {
  /** WebGL の実装名。 */
  readonly rendererName: string;
  /** ノードの出力を RGBA16F で持てているか。 */
  readonly floatTargets: boolean;

  private readonly gl: WebGL2RenderingContext;
  private readonly width: number;
  private readonly height: number;
  private readonly vertexShader: WebGLShader;
  private readonly programs = new Map<string, Program>();
  private readonly samplers = new Map<string, WebGLSampler>();
  private readonly luts = new Map<Gradient, WebGLTexture>();
  /** 読み込んだ画像。キーはグラフに書かれたパス。 */
  private readonly images = new Map<string, WebGLTexture>();
  /** 空いているテクスチャ。大きさと形式はすべて同じなので、区別せずに使い回す。 */
  private readonly pool: Target[] = [];
  private readonly allTargets: Target[] = [];
  /** 状態を持つノードの結果。キーはノード ID。 */
  private readonly memories = new Map<string, Memory>();
  /** memories が持っているテクスチャ。次のフレームで使うので、プールへ返さない。 */
  private readonly held = new Set<Target>();
  private readonly readTarget: Target;
  private readonly emptyTexture: WebGLTexture;
  private graph: CompiledGraph;
  /** 出力につながるノードだけを評価する計画。 */
  private plan: Plan;
  /** 出力につながらないノードも評価する計画（サムネイル用）。使うときに作る。 */
  private fullPlan: Plan | null = null;
  private thumbnailTarget: (Target & { width: number; height: number }) | null = null;

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    graph: CompiledGraph,
    private readonly registry: Registry,
    images: ReadonlyMap<string, SourceImage> = new Map(),
  ) {
    this.graph = graph;
    this.width = graph.canvas.width;
    this.height = graph.canvas.height;
    canvas.width = this.width;
    canvas.height = this.height;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: true,
      premultipliedAlpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new RenderError("E_WEBGL", "WebGL2 のコンテキストを作れませんでした。");
    this.gl = gl;

    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    this.rendererName = String(gl.getParameter(debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.floatTargets = gl.getExtension("EXT_color_buffer_float") !== null || gl.getExtension("EXT_color_buffer_half_float") !== null;

    this.vertexShader = this.shader(gl.VERTEX_SHADER, VERTEX_SHADER, "共通の頂点処理");
    this.readTarget = this.createTarget(gl.RGBA8);

    const empty = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, empty);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.emptyTexture = empty;

    for (const [path, image] of images) this.images.set(path, this.imageTexture(path, image));
    this.plan = this.makePlan(graph.order);
  }

  /**
   * グラフを差し替える（エディタ用）。キャンバスの大きさが同じときだけ使える。
   * コンパイル済みのシェーダーは使い回すので、スライダーを動かすたびに作り直すより速い。
   * images を渡すと、読み込んだ画像も差し替える。
   */
  setGraph(graph: CompiledGraph, images?: ReadonlyMap<string, SourceImage>): void {
    const gl = this.gl;
    if (graph.canvas.width !== this.width || graph.canvas.height !== this.height) {
      throw new RenderError("E_RENDER", "キャンバスの大きさが違うグラフには差し替えられません。レンダラを作り直してください。");
    }
    // グラデーションの表は、前のグラフの値をキーにしている。使い回せないので捨てる。
    for (const lut of this.luts.values()) gl.deleteTexture(lut);
    this.luts.clear();
    if (images) {
      for (const texture of this.images.values()) gl.deleteTexture(texture);
      this.images.clear();
      for (const [path, image] of images) this.images.set(path, this.imageTexture(path, image));
    }
    // 状態を持つノードの結果は、前のグラフのもの。捨てて、次に描くときに最初から計算し直す。
    for (const id of [...this.memories.keys()]) this.forget(id);
    this.graph = graph;
    this.plan = this.makePlan(graph.order);
    this.fullPlan = null;
  }

  /** 1 フレームを描き、RGBA（8 ビット、ストレートアルファ）を返す。行 0 が画像の上端。 */
  renderFrame(frame: number): Uint8Array {
    return this.run(frame, this.plan, null);
  }

  /**
   * 1 フレームを描き、最終の絵と、各ノードの出力を縮めた絵を返す（エディタのサムネイル用）。
   * 出力につながっていないノードも描く。縮めた絵は、長辺が maxSize 以下（キャンバスより大きくはしない）。
   */
  renderFrameWithThumbnails(frame: number, maxSize: number): FrameWithThumbnails {
    const gl = this.gl;
    const scale = Math.min(1, maxSize / Math.max(this.width, this.height));
    const width = Math.max(1, Math.round(this.width * scale));
    const height = Math.max(1, Math.round(this.height * scale));
    if (!this.thumbnailTarget || this.thumbnailTarget.width !== width || this.thumbnailTarget.height !== height) {
      if (this.thumbnailTarget) {
        gl.deleteFramebuffer(this.thumbnailTarget.framebuffer);
        gl.deleteTexture(this.thumbnailTarget.texture);
      }
      this.thumbnailTarget = { ...this.createTarget(gl.RGBA8, width, height), width, height };
    }
    const target = this.thumbnailTarget;
    const program = this.program(fragmentSource(THUMBNAIL), "サムネイルの読み出し");
    const uniforms: Record<string, UniformValue> = {
      u_texel: [1 / width, 1 / height],
      u_taps: Math.min(4, Math.max(1, Math.ceil(this.width / width))),
    };
    this.fullPlan ??= this.makePlan(this.fullOrder());
    const thumbnails = new Map<string, Uint8Array>();
    const pixels = this.run(frame, this.fullPlan, (id, output) => {
      this.draw(program, target, uniforms, { u_src: { texture: output.texture, wrap: "clamp", filter: "linear" } }, [width, height]);
      const data = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
      thumbnails.set(id, data);
    });
    return { pixels, thumbnails, thumbnailWidth: width, thumbnailHeight: height };
  }

  /** 出力ノードを除く全ノードの評価順。出力につながるノード（graph.order）を先に、同じ順で並べる。 */
  private fullOrder(): string[] {
    const { nodes, order } = this.graph;
    const result = [...order];
    const visited = new Set(order);
    const visit = (id: string): void => {
      const node = nodes[id];
      if (!node || visited.has(id)) return;
      const kind = this.registry.get(node.type)?.impl.kind;
      if (kind === undefined || kind === "output") return;
      visited.add(id);
      for (const input of Object.values(node.inputs)) if (input) visit(input);
      result.push(id);
    };
    for (const id of Object.keys(nodes)) visit(id);
    return result;
  }

  private makePlan(order: string[]): Plan {
    const { nodes } = this.graph;
    const count = (ids: readonly string[]): Map<string, number> => {
      const consumers = new Map<string, number>();
      for (const id of ids) {
        for (const source of Object.values(nodes[id]!.inputs)) {
          if (source) consumers.set(source, (consumers.get(source) ?? 0) + 1);
        }
      }
      return consumers;
    };
    const consumers = count(order);
    // 最終読み出しも、source の出力を使う 1 か所と数える。
    consumers.set(this.graph.source, (consumers.get(this.graph.source) ?? 0) + 1);
    const stateful = order.filter((id) => this.registry.get(nodes[id]!.type)?.stateful === true);
    // 状態を持つノードと、その上流。order は評価順なので、後ろからたどれば、上流を 1 回で拾える。
    const needed = new Set(stateful);
    for (const id of [...order].reverse()) {
      if (!needed.has(id)) continue;
      for (const source of Object.values(nodes[id]!.inputs)) if (source) needed.add(source);
    }
    const innerOrder = order.filter((id) => needed.has(id));
    return { order, consumers, stateful, inner: { order: innerOrder, consumers: count(innerOrder) } };
  }

  /** plan の順にノードを実行し、最終の絵を読み出す。onNode は、各ノードの出力ができるたびに呼ぶ。 */
  private run(frame: number, plan: Plan, onNode: ((id: string, output: Target) => void) | null): Uint8Array {
    try {
      this.catchUp(frame, plan);
      const pixels = this.step(frame, plan, onNode, true);
      if (!pixels) throw new RenderError("E_RENDER", "絵を読み出せませんでした。");
      return pixels;
    } catch (error) {
      // 途中で止まると、状態を持つノードが、ばらばらのフレームで止まる。捨てて、次は最初から計算し直す。
      for (const id of plan.stateful) this.forget(id);
      throw error;
    }
  }

  /**
   * 状態を持つノードを、frame を描ける所まで進める（SPEC 14.2）。
   * どのノードも、frame か、その 1 つ前まで進んでいれば、何もしない（続きから描ける）。
   * そうでなければ、最初から計算し直す。ループ素材では、先頭のフレームの前に PREROLL_LAPS 周ぶんを空回しする。
   */
  private catchUp(frame: number, plan: Plan): void {
    if (plan.stateful.length === 0) return;
    const ready = plan.stateful.every((id) => {
      const memory = this.memories.get(id);
      return memory !== undefined && (memory.frame === frame || memory.frame === frame - 1);
    });
    if (ready) return;
    for (const id of plan.stateful) {
      this.forget(id);
      const def = this.registry.get(this.graph.nodes[id]!.type);
      const state: unknown = def?.impl.kind === "render" && def.impl.state ? def.impl.state() : undefined;
      this.memories.set(id, { frame: -1, previous: { target: null, state }, current: { target: null, state } });
    }
    const { frames, loop } = this.graph.canvas;
    if (loop) {
      for (let lap = 0; lap < PREROLL_LAPS; lap++) {
        for (let f = 0; f < frames; f++) this.step(f, plan, null, false);
        // 最終フレームの次が、先頭のフレームになる。
        for (const id of plan.stateful) this.memories.get(id)!.frame = -1;
      }
    }
    for (let f = 0; f < frame; f++) this.step(f, plan, null, false);
  }

  /** 状態を持つノードの結果を捨てる。 */
  private forget(id: string): void {
    const memory = this.memories.get(id);
    if (!memory) return;
    this.unhold(memory.previous.target);
    this.unhold(memory.current.target);
    this.memories.delete(id);
  }

  /** 状態を持つノードが持っていたテクスチャを、プールへ返す。 */
  private unhold(target: Target | null): void {
    if (target && this.held.delete(target)) this.pool.push(target);
  }

  /** 使い終えたテクスチャをプールへ返す。状態を持つノードが次のフレームのために持っているものは、返さない。 */
  private release(target: Target): void {
    if (!this.held.has(target)) this.pool.push(target);
  }

  /**
   * 1 フレームぶん、plan の順にノードを実行する。read が true なら、最終の絵を読み出して返す。
   * false なら、状態を持つノードを進めるだけで、null を返す。
   *
   * 状態を持つノードが、フレームを区切って計算するよう求めていれば（SPEC 14.2）、前のフレームとの間の時刻でも、
   * 状態を持つノードとその上流を実行する。速く動く絵の残像が、点々にならずにつながる。
   */
  private step(frame: number, plan: Plan, onNode: ((id: string, output: Target) => void) | null, read: boolean): Uint8Array | null {
    const slices = this.slices(frame, plan);
    for (let j = 1; j < slices; j++) this.evaluate(plan.inner, frame, frame - 1 + j / slices, slices, j > 1, null, false);
    return this.evaluate(plan, frame, frame, slices, slices > 1, onNode, read);
  }

  /** frame を、いくつに区切って計算するか。状態を持つノードが求める数の、いちばん大きいもの。 */
  private slices(frame: number, plan: Plan): number {
    const { canvas, nodes } = this.graph;
    // ループでない素材の先頭のフレームには、前がない。
    if (plan.stateful.length === 0 || (!canvas.loop && frame === 0)) return 1;
    let slices = 1;
    for (const id of plan.stateful) {
      const node = nodes[id]!;
      const impl = this.registry.get(node.type)?.impl;
      if (impl?.kind !== "render" || !impl.substeps) continue;
      const wanted = impl.substeps(resolveParams(node, timeAt(frame, canvas)));
      if (Number.isFinite(wanted)) slices = Math.max(slices, Math.min(MAX_SLICES, Math.floor(wanted)));
    }
    return slices;
  }

  /**
   * pass の順に、ノードを 1 回ずつ実行する。
   * moment は、フレーム番号で数えた時刻（frame − 1 より後、frame 以下。区切りの途中では小数）。
   * continuing は、同じフレームの 2 つ目より後の区切りか。状態を持つノードは、直前の区切りの結果から続ける。
   */
  private evaluate(
    pass: Pass,
    frame: number,
    moment: number,
    slices: number,
    continuing: boolean,
    onNode: ((id: string, output: Target) => void) | null,
    read: boolean,
  ): Uint8Array | null {
    const gl = this.gl;
    const { canvas } = this.graph;
    const { frames, loop } = canvas;
    // ループ素材の先頭のフレームの手前は、最終フレームの後ろ。
    const position = loop && frames > 0 ? ((moment % frames) + frames) % frames : moment;
    const time: FrameTime = { t: frameTime(position, frames, loop), frame: position, frames };
    const { t } = time;
    const dt = (frames <= 1 ? 1 : loop ? 1 / frames : 1 / (frames - 1)) / slices;
    const builtins: Record<string, UniformValue> = {
      u_t: t,
      u_frame: frame,
      u_frames: canvas.frames,
      u_size: [this.width, this.height],
      u_loop: canvas.loop,
    };

    const outputs = new Map<string, Target>();
    const remaining = new Map(pass.consumers);
    const done = (source: string): void => {
      const left = (remaining.get(source) ?? 0) - 1;
      remaining.set(source, left);
      const target = outputs.get(source);
      if (left <= 0 && target) {
        this.release(target);
        outputs.delete(source);
      }
    };

    for (const id of pass.order) {
      const node = this.graph.nodes[id]!;
      const def = this.registry.get(node.type);
      if (!def) throw new RenderError("E_RENDER", `ノードの種類 "${node.type}" が登録されていません。`);
      const inputs: Record<string, Target | null> = {};
      for (const [name, source] of Object.entries(node.inputs)) inputs[name] = source ? (outputs.get(source) ?? null) : null;
      const output = this.runNode(def, id, resolveParams(node, time), inputs, builtins, { frame, t, dt, continuing });
      outputs.set(id, output);
      onNode?.(id, output);
      for (const source of Object.values(node.inputs)) if (source) done(source);
      // どこからも使われないノード（出力につながっていないノード）の出力は、ここで返す。
      if ((remaining.get(id) ?? 0) <= 0) {
        this.release(output);
        outputs.delete(id);
      }
    }

    let pixels: Uint8Array | null = null;
    if (read) {
      const final = outputs.get(this.graph.source);
      if (!final) throw new RenderError("E_RENDER", `読み出すノード "${this.graph.source}" の出力がありません。`);
      this.draw(this.program(fragmentSource(READOUT), "読み出し"), this.readTarget, builtins, {
        u_src: { texture: final.texture, wrap: "clamp", filter: "nearest" },
      });
      pixels = new Uint8Array(this.width * this.height * 4);
      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    }

    for (const target of outputs.values()) this.release(target);
    return pixels;
  }

  /** 全フレームを順に描く。 */
  renderAll(): Uint8Array[] {
    return Array.from({ length: this.graph.canvas.frames }, (_, frame) => this.renderFrame(frame));
  }

  dispose(): void {
    const gl = this.gl;
    for (const target of [...this.allTargets, this.readTarget, ...(this.thumbnailTarget ? [this.thumbnailTarget] : [])]) {
      gl.deleteFramebuffer(target.framebuffer);
      gl.deleteTexture(target.texture);
    }
    for (const lut of this.luts.values()) gl.deleteTexture(lut);
    for (const image of this.images.values()) gl.deleteTexture(image);
    for (const sampler of this.samplers.values()) gl.deleteSampler(sampler);
    for (const { program } of this.programs.values()) gl.deleteProgram(program);
    gl.deleteTexture(this.emptyTexture);
    gl.deleteShader(this.vertexShader);
  }

  // ---- ノードの実行 ----

  private runNode(
    def: NodeDef,
    id: string,
    params: Record<string, ResolvedValue>,
    inputs: Record<string, Target | null>,
    builtins: Record<string, UniformValue>,
    clock: { frame: number; t: number; dt: number; continuing: boolean },
  ): Target {
    const label = `ノード "${id}"（${def.type}）`;
    const impl = def.impl;

    if (impl.kind === "fragment") {
      const uniforms: Record<string, UniformValue> = { ...builtins };
      const textures: Record<string, TextureBinding> = {};
      for (const [name, paramDef] of Object.entries(def.params)) {
        const value = params[name];
        if (value === undefined) throw new RenderError("E_RENDER", `${label}のパラメータ "${name}" に値がありません。`);
        if (paramDef.kind === "gradient") {
          textures[`u_${name}`] = { texture: this.lut(value as Gradient), wrap: "clamp", filter: "linear" };
        } else if (paramDef.kind === "file") {
          const file = value as FileRef;
          textures[`u_${name}`] = { texture: this.image(file, label), wrap: "clamp", filter: "linear" };
          uniforms[`u_${name}Size`] = [file.width, file.height];
        } else {
          uniforms[`u_${name}`] = value as UniformValue;
        }
      }
      for (const [name, input] of Object.entries(def.inputs)) {
        textures[`u_${name}`] = { texture: inputs[name]?.texture ?? this.emptyTexture, wrap: input.wrap, filter: input.filter };
      }
      const target = this.acquire();
      this.draw(this.program(fragmentSource(impl.fragment, uniformDeclarations(def)), label), target, uniforms, textures);
      return target;
    }

    if (impl.kind === "render") {
      const gl = this.gl;
      const created: Target[] = [];
      /** ctx.data で作った数値の表。このノードの実行が終わったら消す。 */
      const tables: { texture: WebGLTexture }[] = [];

      // 状態を持つノードは、前のフレームの結果から、このフレームの結果を作る（SPEC 14.2）。
      const memory = impl.stateful ? this.memories.get(id) : undefined;
      if (impl.stateful && !memory) throw new RenderError("E_RENDER", `${label}の、前のフレームの結果がありません。`);
      /** このノードが「前の結果」として受け取るもの。 */
      let base: Snapshot = { target: null, state: undefined };
      if (memory) {
        if (clock.continuing) {
          // 同じフレームの中の、次の区切り。直前の区切りの結果から続ける。
          base = memory.current;
        } else if (memory.frame === clock.frame) {
          // 同じフレームの描き直し。さっきの結果を捨てて、1 つ前のフレームの結果からやり直す。
          this.unhold(memory.current.target);
          base = memory.previous;
        } else {
          // 次のフレームへ進む。2 つ前のフレームの結果は、もう使わない。
          this.unhold(memory.previous.target);
          memory.previous = memory.current;
          base = memory.previous;
        }
        memory.frame = clock.frame;
      }
      let nextState = base.state;

      const pass = (fragment: string, uniforms: Record<string, UniformValue>, passInputs: Record<string, Tex | PassInput>): Tex => {
        const textures: Record<string, TextureBinding> = {};
        for (const [name, input] of Object.entries(passInputs)) {
          const withOptions = "tex" in input ? input : { tex: input };
          // Tex の実体は、このレンダラが作った Target か、ctx.data で作った数値の表だけ。
          const tex = withOptions.tex as unknown as { texture: WebGLTexture };
          // 数値の表は float のテクスチャなので、補間せずに読む（補間には拡張が要る）。
          const table = tables.includes(tex);
          textures[name] = {
            texture: tex.texture,
            wrap: table ? "clamp" : (withOptions.wrap ?? "clamp"),
            filter: table ? "nearest" : (withOptions.filter ?? "linear"),
          };
        }
        const target = this.acquire();
        created.push(target);
        this.draw(this.program(fragmentSource(fragment), label), target, { ...builtins, ...uniforms }, textures);
        return target as unknown as Tex;
      };
      const images: Record<string, { texture: WebGLTexture }> = {};
      for (const [name, paramDef] of Object.entries(def.params)) {
        if (paramDef.kind === "file") images[name] = { texture: this.image(params[name] as FileRef, label) };
      }
      const data = (values: Float32Array, width: number, height: number): Tex => {
        if (values.length !== width * height * 4) {
          throw new RenderError("E_RENDER", `${label}が作った数値の表は、${width}×${height} に対して、値が ${values.length} 個です。`);
        }
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        // 描画先にはしないので、拡張がなくても RGBA32F で持てる。
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, values);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        const table = { texture };
        tables.push(table);
        return table as unknown as Tex;
      };
      const { frames, loop } = this.graph.canvas;
      // params と inputs の中身は定義どおりに作ってある。ノード側の細かい型（タプルなど）へは、ここで変換する。
      const ctx = {
        params,
        inputs,
        images,
        size: [this.width, this.height],
        t: clock.t,
        frame: clock.frame,
        frames,
        loop,
        dt: clock.dt,
        previous: base.target,
        state: base.state,
        setState: (next: unknown): void => {
          nextState = next;
        },
        pass,
        data,
      } as unknown as RenderContext;
      let result = impl.render(ctx) as unknown as Target;
      if (!created.includes(result)) {
        // 入力をそのまま返された場合。入力のテクスチャは別のノードも使うので、写しを作る。
        const copy = this.acquire();
        this.draw(this.program(fragmentSource(COPY), label), copy, builtins, {
          u_src: { texture: result.texture, wrap: "clamp", filter: "nearest" },
        });
        result = copy;
      }
      for (const target of created) if (target !== result) this.pool.push(target);
      for (const table of tables) gl.deleteTexture(table.texture);
      if (memory) {
        // 区切りの途中の結果は、次の区切りの結果ができたら、もう使わない。
        if (clock.continuing) this.unhold(base.target);
        // 次のフレーム（または区切り）で、前の結果として渡す。それまで、プールへ返さない。
        memory.current = { target: result, state: nextState };
        this.held.add(result);
      }
      return result;
    }

    throw new RenderError("E_RENDER", `${label}は出力ノードなので、描画できません。`);
  }

  private draw(
    program: Program,
    target: Target,
    uniforms: Record<string, UniformValue>,
    textures: Record<string, TextureBinding>,
    size: readonly [number, number] = [this.width, this.height],
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, size[0], size[1]);
    gl.useProgram(program.program);
    let unit = 0;
    for (const [name, { location, type }] of program.uniforms) {
      if (type === gl.SAMPLER_2D) {
        const binding = textures[name];
        if (!binding) throw new RenderError("E_RENDER", `シェーダーの入力 "${name}" に画像が渡されていません。`);
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, binding.texture);
        gl.bindSampler(unit, this.sampler(binding.wrap, binding.filter));
        gl.uniform1i(location, unit);
        unit++;
        continue;
      }
      const value = uniforms[name];
      if (value === undefined) throw new RenderError("E_RENDER", `シェーダーの uniform "${name}" に値が渡されていません。`);
      const numbers = typeof value === "object" ? value : [Number(value)];
      const size = type === gl.FLOAT_VEC2 ? 2 : type === gl.FLOAT_VEC3 ? 3 : type === gl.FLOAT_VEC4 ? 4 : 1;
      if (numbers.length !== size) throw new RenderError("E_RENDER", `uniform "${name}" は成分が ${size} 個ですが、${numbers.length} 個の値が渡されました。`);
      if (type === gl.FLOAT) gl.uniform1f(location, numbers[0]!);
      else if (type === gl.INT || type === gl.BOOL) gl.uniform1i(location, Math.trunc(numbers[0]!));
      else if (type === gl.FLOAT_VEC2) gl.uniform2f(location, numbers[0]!, numbers[1]!);
      else if (type === gl.FLOAT_VEC3) gl.uniform3f(location, numbers[0]!, numbers[1]!, numbers[2]!);
      else if (type === gl.FLOAT_VEC4) gl.uniform4f(location, numbers[0]!, numbers[1]!, numbers[2]!, numbers[3]!);
      else throw new RenderError("E_RENDER", `uniform "${name}" の型には対応していません。`);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---- リソース ----

  private acquire(): Target {
    const gl = this.gl;
    const pooled = this.pool.pop();
    if (pooled) return pooled;
    const target = this.createTarget(this.floatTargets ? gl.RGBA16F : gl.RGBA8);
    this.allTargets.push(target);
    return target;
  }

  private createTarget(internalFormat: number, width = this.width, height = this.height): Target {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
    // 読み方はサンプラーで決めるが、ミップマップなしで完全なテクスチャにしておく。
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new RenderError("E_WEBGL", `描画先のテクスチャ（${width}×${height}）を用意できませんでした。`);
    }
    return { texture, framebuffer };
  }

  private sampler(wrap: Wrap, filter: Filter): WebGLSampler {
    const gl = this.gl;
    const key = `${wrap}/${filter}`;
    let sampler = this.samplers.get(key);
    if (!sampler) {
      sampler = gl.createSampler();
      const wrapMode = wrap === "repeat" ? gl.REPEAT : wrap === "mirror" ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
      const filterMode = filter === "nearest" ? gl.NEAREST : gl.LINEAR;
      gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, wrapMode);
      gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, wrapMode);
      gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, filterMode);
      gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, filterMode);
      this.samplers.set(key, sampler);
    }
    return sampler;
  }

  private image(file: FileRef, label: string): WebGLTexture {
    const texture = this.images.get(file.path);
    if (!texture) throw new RenderError("E_RENDER", `${label}が使う画像 "${file.path}" が、レンダラに渡されていません。`);
    return texture;
  }

  /**
   * 読み込んだ画像をテクスチャにする。プリマルチプライドの float で持つ（RGBA16F）。
   * 8 ビットのままプリマルチプライすると、薄い画素の色が丸められ、読み込んで書き出すだけで色が変わる。
   */
  private imageTexture(path: string, image: SourceImage): WebGLTexture {
    const gl = this.gl;
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (image.width > limit || image.height > limit) {
      throw new RenderError("E_RENDER", `画像 "${path}"（${image.width}×${image.height}）が大きすぎます。この環境の上限は ${limit}px です。`);
    }
    const pixels = new Float32Array(image.width * image.height * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = image.data[i + 3]! / 255;
      pixels[i] = (image.data[i]! / 255) * alpha;
      pixels[i + 1] = (image.data[i + 1]! / 255) * alpha;
      pixels[i + 2] = (image.data[i + 2]! / 255) * alpha;
      pixels[i + 3] = alpha;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // 行 0 を画像の上端として、そのまま渡す。ノードの出力と同じ向き。
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, image.width, image.height, 0, gl.RGBA, gl.FLOAT, pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return texture;
  }

  /** グラデーションの 256×1 テクスチャ。グラデーションはフレームによらないので、1 回だけ作る。 */
  private lut(gradient: Gradient): WebGLTexture {
    const gl = this.gl;
    let texture = this.luts.get(gradient);
    if (!texture) {
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      // 描画先にはしないので、拡張がなくても RGBA16F で持てる。
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 1, 0, gl.RGBA, gl.FLOAT, gradientLut(gradient, 256));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      this.luts.set(gradient, texture);
    }
    return texture;
  }

  private shader(type: number, source: string, label: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new RenderError("E_WEBGL", "シェーダーを作れませんでした。");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? "";
      gl.deleteShader(shader);
      throw new RenderError("E_SHADER", `${label}のシェーダーをコンパイルできませんでした。\n${log.trim()}`);
    }
    return shader;
  }

  private program(fragment: string, label: string): Program {
    const gl = this.gl;
    const cached = this.programs.get(fragment);
    if (cached) return cached;
    const fragmentShader = this.shader(gl.FRAGMENT_SHADER, fragment, label);
    const program = gl.createProgram();
    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "";
      gl.deleteProgram(program);
      throw new RenderError("E_SHADER", `${label}のシェーダーをリンクできませんでした。\n${log.trim()}`);
    }
    const uniforms: Program["uniforms"] = new Map();
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      const location = info ? gl.getUniformLocation(program, info.name) : null;
      if (info && location) uniforms.set(info.name, { location, type: info.type });
    }
    const result = { program, uniforms };
    this.programs.set(fragment, result);
    return result;
  }
}
