// WebGL2 レンダラ（SPEC 9 章）。ブラウザ専用。CLI もエディタもこの実装を使う。
//
// 上下の扱い: フレームバッファの行 0 を「画像の上端」と決める。頂点シェーダーは UV の y = 0 を
// 行 0 に対応させ、テクスチャも同じ向きで読むので、途中で反転は要らない。readPixels の結果も
// そのまま上端の行から並ぶ。

import type { Registry } from "../graph/compile";
import { gradientLut, resolveParams, timeAt } from "../graph/resolve";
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
  private readonly readTarget: Target;
  private readonly emptyTexture: WebGLTexture;
  /** ノード ID → その出力を入力に使う箇所の数。0 になった時点でテクスチャを返す。 */
  private readonly consumers = new Map<string, number>();

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly graph: CompiledGraph,
    private readonly registry: Registry,
    images: ReadonlyMap<string, SourceImage> = new Map(),
  ) {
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

    for (const id of graph.order) {
      for (const source of Object.values(graph.nodes[id]!.inputs)) {
        if (source) this.consumers.set(source, (this.consumers.get(source) ?? 0) + 1);
      }
    }
    // 最終読み出しも、source の出力を使う 1 か所と数える。
    this.consumers.set(graph.source, (this.consumers.get(graph.source) ?? 0) + 1);
  }

  /** 1 フレームを描き、RGBA（8 ビット、ストレートアルファ）を返す。行 0 が画像の上端。 */
  renderFrame(frame: number): Uint8Array {
    const gl = this.gl;
    const { canvas } = this.graph;
    const time = timeAt(frame, canvas);
    const { t } = time;
    const builtins: Record<string, UniformValue> = {
      u_t: t,
      u_frame: frame,
      u_frames: canvas.frames,
      u_size: [this.width, this.height],
    };

    const outputs = new Map<string, Target>();
    const remaining = new Map(this.consumers);
    const done = (source: string): void => {
      const left = (remaining.get(source) ?? 0) - 1;
      remaining.set(source, left);
      const target = outputs.get(source);
      if (left <= 0 && target) {
        this.pool.push(target);
        outputs.delete(source);
      }
    };

    for (const id of this.graph.order) {
      const node = this.graph.nodes[id]!;
      const def = this.registry.get(node.type);
      if (!def) throw new RenderError("E_RENDER", `ノードの種類 "${node.type}" が登録されていません。`);
      const inputs: Record<string, Target | null> = {};
      for (const [name, source] of Object.entries(node.inputs)) inputs[name] = source ? (outputs.get(source) ?? null) : null;
      outputs.set(id, this.runNode(def, id, resolveParams(node, time), inputs, builtins, frame, t));
      for (const source of Object.values(node.inputs)) if (source) done(source);
    }

    const final = outputs.get(this.graph.source);
    if (!final) throw new RenderError("E_RENDER", `読み出すノード "${this.graph.source}" の出力がありません。`);
    this.draw(this.program(fragmentSource(READOUT), "読み出し"), this.readTarget, builtins, {
      u_src: { texture: final.texture, wrap: "clamp", filter: "nearest" },
    });
    const pixels = new Uint8Array(this.width * this.height * 4);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

    for (const target of outputs.values()) this.pool.push(target);
    return pixels;
  }

  /** 全フレームを順に描く。 */
  renderAll(): Uint8Array[] {
    return Array.from({ length: this.graph.canvas.frames }, (_, frame) => this.renderFrame(frame));
  }

  dispose(): void {
    const gl = this.gl;
    for (const target of [...this.allTargets, this.readTarget]) {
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
    frame: number,
    t: number,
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
      const created: Target[] = [];
      const pass = (fragment: string, uniforms: Record<string, UniformValue>, passInputs: Record<string, Tex | PassInput>): Tex => {
        const textures: Record<string, TextureBinding> = {};
        for (const [name, input] of Object.entries(passInputs)) {
          const withOptions = "tex" in input ? input : { tex: input };
          textures[name] = {
            // Tex の実体は、このレンダラが作った Target だけ。
            texture: (withOptions.tex as unknown as Target).texture,
            wrap: withOptions.wrap ?? "clamp",
            filter: withOptions.filter ?? "linear",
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
      // params と inputs の中身は定義どおりに作ってある。ノード側の細かい型（タプルなど）へは、ここで変換する。
      const ctx = {
        params,
        inputs,
        images,
        size: [this.width, this.height],
        t,
        frame,
        frames: this.graph.canvas.frames,
        pass,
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
      return result;
    }

    throw new RenderError("E_RENDER", `${label}は出力ノードなので、描画できません。`);
  }

  private draw(program: Program, target: Target, uniforms: Record<string, UniformValue>, textures: Record<string, TextureBinding>): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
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

  private createTarget(internalFormat: number): Target {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, this.width, this.height);
    // 読み方はサンプラーで決めるが、ミップマップなしで完全なテクスチャにしておく。
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new RenderError("E_WEBGL", `描画先のテクスチャ（${this.width}×${this.height}）を用意できませんでした。`);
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
