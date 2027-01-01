// WebGL2 レンダラ（SPEC 9 章）。ブラウザ専用。CLI もエディタもこの実装を使う。
//
// 上下の扱い: フレームバッファの行 0 を「画像の上端」と決める。頂点シェーダーは UV の y = 0 を
// 行 0 に対応させ、テクスチャも同じ向きで読むので、途中で反転は要らない。readPixels の結果も
// そのまま上端の行から並ぶ。

import type { Registry } from "../graph/compile";
import { computeNodeFingerprints } from "../graph/fingerprint";
import { flipbookCellOrigin, flipbookGraph, flipbookSheetSize, frameInputs, frameTimeCheck } from "../graph/flipbook";
import { PREROLL_LAPS, frameMoments, frameSlices, type Moment } from "../graph/pace";
import { canvasPxScale, gradientLut, resolveParams, scalePxParams } from "../graph/resolve";
import { EDGE_ALPHA, type ClippedSlices } from "../graph/stats";
import type { CompiledFlipbook, CompiledGraph, CompiledVolume, FileRef, Gradient, ResolvedValue, Vec2 } from "../graph/types";
import { sliceOrigin, sliceZ, volumeGraph, volumeSheetSize } from "../graph/volume";
import type { ColliderData, Filter, FlipbookLayout, ForceFieldData, NodeDef, PassInput, RenderContext, StepContext, Tex, UniformValue, Wrap } from "../nodes/define";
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
  /** アニメーション画像（GIF / APNG / WebP）の場合のデコード済みフレーム数。省略時は 1。 */
  frames?: number;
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

/** 連番のコマ 1 つを、シートの中の決まった位置へ書き込む（SPEC 14.7）。 */
const SHEET_CELL = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_origin;

vec4 node(vec2 uv) {
  return texelFetch(u_src, ivec2(gl_FragCoord.xy) - ivec2(u_origin), 0);
}
`;

/** 立体の断面 1 つを、シートの中の決まった位置へ書き込む。濃さは R、発光は G に入れるので、書き込む成分は colorMask で選ぶ。 */
const SLICE_CELL = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_origin;
uniform vec2 u_gain;

vec4 node(vec2 uv) {
  float value = clamp(fx_scalar(texelFetch(u_src, ivec2(gl_FragCoord.xy) - ivec2(u_origin), 0)), 0.0, 1.0);
  return vec4(value * u_gain, 0.0, 0.0);
}
`;

/** 立体のシートから、断面 1 つを読み出す。R が濃さ、G が発光。 */
const SLICE_READOUT = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_origin;

vec4 node(vec2 uv) {
  return vec4(clamp(texelFetch(u_src, ivec2(gl_FragCoord.xy) + ivec2(u_origin), 0).rg, 0.0, 1.0), 0.0, 1.0);
}
`;

/** 断面 1 つの、上下左右の端の画素の、濃さの最大値。横の位置が断面の番号。 */
const SLICE_EDGES = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_cell;
uniform int u_columns;

vec4 node(vec2 uv) {
  int index = int(gl_FragCoord.x);
  ivec2 cell = ivec2(u_cell);
  ivec2 origin = ivec2(index % u_columns, index / u_columns) * cell;
  ivec2 last = cell - 1;
  float most = 0.0;
  for (int x = 0; x < cell.x; x++) {
    most = max(most, max(texelFetch(u_src, origin + ivec2(x, 0), 0).r, texelFetch(u_src, origin + ivec2(x, last.y), 0).r));
  }
  for (int y = 0; y < cell.y; y++) {
    most = max(most, max(texelFetch(u_src, origin + ivec2(0, y), 0).r, texelFetch(u_src, origin + ivec2(last.x, y), 0).r));
  }
  return vec4(clamp(most, 0.0, 1.0));
}
`;

/** 立体を描くノードのシェーダーが、パラメータのほかに使う uniform。 */
const VOLUME_UNIFORMS = `uniform sampler2D u_sheet;
uniform vec2 u_grid;
uniform vec2 u_sliceSize;`;

/** 連番のシートから、コマ 1 つを読み出す。切り詰めとアンプリマルチプライは、最終読み出しと同じ。 */
const SHEET_CELL_READOUT = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_origin;

vec4 node(vec2 uv) {
  vec4 c = clamp(texelFetch(u_src, ivec2(gl_FragCoord.xy) + ivec2(u_origin), 0), 0.0, 1.0);
  if (c.a < 0.5 / 255.0) return vec4(0.0);
  return vec4(min(c.rgb / c.a, 1.0), c.a);
}
`;

/** 連番のシート全体を、縦横比を保ってキャンバスに収める（ノードの出力を 1 枚の絵として表示するとき）。縮めるときは、最大 4×4 か所を平均する。 */
const SHEET_VIEW = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_scale;
uniform int u_taps;

vec4 node(vec2 uv) {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      if (x >= u_taps || y >= u_taps) continue;
      vec2 offset = (vec2(float(x), float(y)) + 0.5) / float(u_taps) - 0.5;
      vec2 p = (uv + offset / u_size - 0.5) * u_scale + 0.5;
      if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) continue;
      sum += texture(u_src, p);
    }
  }
  return sum / float(u_taps * u_taps);
}
`;

const CLEAR_SHADER = /* glsl */ `
vec4 node(vec2 uv) {
  return vec4(0.0);
}
`;

/** 内部シミュレーションバッファ可視化用の生クランプ読み出し（アンプリマルチプライしない）。 */
const RAW_CLAMP_READOUT = /* glsl */ `
uniform sampler2D u_src;

vec4 node(vec2 uv) {
  return clamp(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0), 0.0, 1.0);
}
`;

/** 任意 UV 周辺の 3×3 画素だけを高速抽出する読み出し（AI レビュー座標ピンの寄与ノード推定用）。 */
const PATCH_READOUT = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_origin;
uniform vec2 u_srcSize;

vec4 node(vec2 uv) {
  ivec2 pos = ivec2(u_origin) + ivec2(gl_FragCoord.xy);
  ivec2 sz = ivec2(u_srcSize);
  if (pos.x < 0 || pos.y < 0 || pos.x >= sz.x || pos.y >= sz.y) return vec4(0.0);
  vec4 c = clamp(texelFetch(u_src, pos, 0), 0.0, 1.0);
  if (c.a < 0.5 / 255.0) return vec4(0.0);
  return vec4(min(c.rgb / c.a, 1.0), c.a);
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


/** 状態を持つノードの、あるフレームでの結果。 */
interface Snapshot {
  /** そのフレームでの出力。先頭のフレームの手前では null。 */
  target: Target | null;
  /** そのフレームの終わりの状態。型はノードごとに違う。 */
  state: unknown;
  /** 過去フレームの主入力履歴（historyFrames 宣言ノード用。index 0 が 1 フレーム前）。 */
  history: (Target | null)[];
  /** フレームをまたいで保持する名前付き補助テクスチャ（sim.fluid 等）。 */
  buffers: Record<string, Target>;
}

/** 状態を持つノードが、フレームをまたいで持つもの（SPEC 14.2）。 */
interface Memory {
  /** current が何フレーム目の結果か。-1 は、先頭のフレームの手前。 */
  frame: number;
  /** current の 1 つ前の結果。同じフレームを描き直すときは、ここからやり直す。 */
  previous: Snapshot;
  current: Snapshot;
}

/** `renderLayers` の結果。2 層出力（output.*.back）、同期法線（normal）、同期フロー（flow）、同期発光（emissive）があれば併せて返す。 */
export interface FrameLayers {
  /** 手前の絵（output.*.in）。RGBA、8 ビット、ストレートアルファ、行 0 が上端。 */
  front: Uint8Array;
  /** 奥の絵（output.*.back）。2 層出力でなければ null。 */
  back: Uint8Array | null;
  /** 法線マップ（output.*.normal）。同期法線出力でなければ null。 */
  normal: Uint8Array | null;
  /** モーションベクター／フローマップ（output.*.flow）。接続されていなければ null。 */
  flow: Uint8Array | null;
  /** 発光マップ（output.*.emissive）。2D ライティング用の発光領域。接続されていなければ null。 */
  emissive: Uint8Array | null;
}

/** `renderFrameWithThumbnails` の結果。どれも RGBA（8 ビット、ストレートアルファ）で、行 0 が上端。 */
export interface FrameWithThumbnails {
  /** 最終の絵（手前）。`renderFrame` と同じ。 */
  pixels: Uint8Array;
  /** 奥の絵（output.*.back）。2 層出力でなければ null。 */
  backPixels: Uint8Array | null;
  /** 法線マップ（output.*.normal）。同期法線出力でなければ null。 */
  normalPixels: Uint8Array | null;
  /** フローマップ（output.*.flow）。接続されていなければ null。 */
  flowPixels: Uint8Array | null;
  /** ノード ID → そのノードの出力を縮めた絵。出力ノードは含まない。 */
  thumbnails: Map<string, Uint8Array>;
  thumbnailWidth: number;
  thumbnailHeight: number;
}

/** ノード単位の描画プロファイル（エディタのプロファイラ表示用）。 */
export interface NodeProfile {
  /** 実測描画時間（ミリ秒。gl.finish 同期）。 */
  ms: number;
  /** このノードで発行した描画パス数。 */
  passes: number;
}

/** ノード単位差分キャッシュの設定（Wave 22）。 */
export interface RendererOptions {
  /** ノード単位の上流差分キャッシュを有効にするか（既定 true）。 */
  enableNodeCache?: boolean;
  /** 差分キャッシュの最大 VRAM 見積もりバイト数（既定 64 MiB）。 */
  cacheMaxBytes?: number;
}

/** ノード単位差分キャッシュの統計（テスト・診断用）。 */
export interface NodeCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly entries: number;
  readonly bytes: number;
  readonly maxBytes: number;
  readonly programCount: number;
  readonly heldTargets: number;
  readonly poolSize: number;
  readonly totalTargets: number;
  /** 保持している連番のシートの数と、これまでにシートを描いた回数（SPEC 14.7）。 */
  readonly sheets: number;
  readonly sheetDraws: number;
}

/** 任意 UV 座標におけるノードごとのアルファ寄与サンプル（3×3 近傍最大値と中心値）。 */
export interface NodeUvSample {
  readonly alpha: number;
  readonly centerAlpha: number;
}

/** 立体の断面を描くためのテクスチャ。大きさが同じ立体で使い回し、フレームごとに作り直さない。 */
interface VolumeTargets {
  sheet: Target;
  /** 断面ごとの、端の画素の濃さの最大値を書く。1 断面が 1 画素で、横に並べる。 */
  edges: Target;
  /** 断面の大きさの、空いている描画先と、作った全部。 */
  pool: Target[];
  all: Target[];
}

interface CachedNodeFrame {
  target: Target;
  bytes: number;
}

const DEFAULT_NODE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const MAX_DATA_LUTS = 64;

function sanitizeCacheMaxBytes(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_NODE_CACHE_MAX_BYTES;
  return Math.max(0, Math.trunc(value));
}

function imageSignature(image: SourceImage): string {
  const data = image.data;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < data.length; i++) {
    const b = data[i]!;
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${image.width}x${image.height}:${image.frames ?? 1}:${data.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

function dataLutKey(values: Float32Array, width: number, height: number): string {
  const words = new Uint32Array(values.buffer, values.byteOffset, values.length);
  let out = `${width}x${height}:`;
  for (let i = 0; i < words.length; i++) out += `${words[i]!.toString(36)},`;
  return out;
}

/** 端に達した断面の控えの上限。差分キャッシュに残っている絵（元に戻した編集など）の結果も、描き直さずに返せる数にする。 */
const MAX_CLIPPED_SLICE_ENTRIES = 4096;

/** 断面を描くテクスチャを使い回せる立体どうしで、同じになるキー。 */
function volumeKey({ canvas, columns, rows }: CompiledVolume): string {
  return `${canvas.width}x${canvas.height}:${columns}x${rows}`;
}

export class Renderer {
  /** WebGL の実装名。 */
  readonly rendererName: string;
  /** ノードの出力を RGBA16F で持てているか。 */
  readonly floatTargets: boolean;

  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly gl: WebGL2RenderingContext;
  private width: number;
  private height: number;
  private readonly vertexShader: WebGLShader;
  private readonly programs = new Map<string, Program>();
  private readonly samplers = new Map<string, WebGLSampler>();
  private readonly luts = new Map<Gradient, WebGLTexture>();
  /** パレット LUT 等の小型不変 RGBA32F データテクスチャ LRU キャッシュ（毎フレーム再生成の排除）。 */
  private readonly dataLuts = new Map<string, WebGLTexture>();
  private readonly dataLutSet = new Set<WebGLTexture>();
  /** 読み込んだ画像。キーはグラフに書かれたパス。 */
  private readonly images = new Map<string, WebGLTexture>();
  /** 読み込んだ画像の内容署名（keepCache 時の同一画像テクスチャ再利用用）。 */
  private readonly imageSignatures = new Map<string, string>();
  /** 立体の断面を描くテクスチャ。キーは volumeKey。 */
  private readonly volumeTargets = new Map<string, VolumeTargets>();
  /** 立体を描いたときに調べた、絵が端に達している断面の番号。キーは、ノード単位の差分キャッシュと同じ（内容のハッシュとフレーム番号）。 */
  private readonly clippedSliceCache = new Map<string, number[]>();
  /** 空いているテクスチャ。大きさと形式はすべて同じなので、区別せずに使い回す。 */
  private pool: Target[] = [];
  private allTargets: Target[] = [];
  /** 状態を持つノードの結果。キーはノード ID。 */
  private memories = new Map<string, Memory>();
  /** 連番のシート（SPEC 14.7）。キーは連番のノードの内容のハッシュ。フレームによらないので、ハッシュが同じ間は使い回す。 */
  private readonly sheets = new Map<string, Target>();
  private sheetDraws = 0;
  /** memories・nodeFrameCache・実行中 outputs が保持しているテクスチャの参照カウント。1 以上ある間はプールへ返さない。 */
  private readonly holdCounts = new Map<Target, number>();
  private readTarget: Target | null;
  private patchTarget: Target | null = null;
  private readonly emptyTexture: WebGLTexture;
  private graph: CompiledGraph;
  /** 出力につながるノードだけを評価する計画。 */
  private plan: Plan;
  /** 出力につながらないノードも評価する計画（サムネイル用）。使うときに作る。 */
  private fullPlan: Plan | null = null;
  private thumbnailTarget: (Target & { width: number; height: number }) | null = null;
  private drawCount = 0;
  private profileCollector: Map<string, NodeProfile> | null = null;
  /** 画像パスごとのリビジョン番号（内容が変わった差し替え時のみインクリメント）。 */
  private readonly imageVersions = new Map<string, number>();
  private nextImageVer = 1;
  /** ノード ID → 現行グラフの内容フィンガープリント。 */
  private nodeFingerprints = new Map<string, string>();
  /** `${fingerprint}@f${frame}` → キャッシュされた出力ターゲット（holdCounts で所有権保護）。 */
  private readonly nodeFrameCache = new Map<string, CachedNodeFrame>();
  private nodeCacheBytes = 0;
  private maxNodeCacheBytes: number;
  private cacheEnabled: boolean;
  private cacheHits = 0;
  private cacheMisses = 0;
  /** ループ素材のプリロール空回し中フラグ（空回し中の途中状態は最終フレームではないためキャッシュを読み書きしない）。 */
  private inPreroll = false;
  /** 診断用ステップ中に差分キャッシュへ書き込まないための抑制フラグ。 */
  private suppressCacheWrite = false;

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    graph: CompiledGraph,
    private readonly registry: Registry,
    images: ReadonlyMap<string, SourceImage> = new Map(),
    options: RendererOptions = {},
  ) {
    this.canvas = canvas;
    this.graph = graph;
    this.width = graph.canvas.width;
    this.height = graph.canvas.height;
    this.cacheEnabled = options.enableNodeCache !== false;
    this.maxNodeCacheBytes = sanitizeCacheMaxBytes(options.cacheMaxBytes);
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

    for (const [path, image] of images) {
      this.images.set(path, this.imageTexture(path, image));
      this.imageSignatures.set(path, imageSignature(image));
      this.imageVersions.set(path, this.nextImageVer++);
    }
    this.nodeFingerprints = computeNodeFingerprints(graph, this.registry, this.imageVersions);
    this.plan = this.makePlan(graph.order);
  }

  /** WebGL コンテキストが失われているか。 */
  get contextLost(): boolean {
    return this.gl.isContextLost();
  }

  /** コンパイル済みシェーダープログラム数。 */
  get programCount(): number {
    return this.programs.size;
  }

  /** ノード単位差分キャッシュの統計。 */
  get cacheStats(): NodeCacheStats {
    return {
      hits: this.cacheHits,
      misses: this.cacheMisses,
      entries: this.nodeFrameCache.size,
      bytes: this.nodeCacheBytes,
      maxBytes: this.maxNodeCacheBytes,
      programCount: this.programs.size,
      heldTargets: this.holdCounts.size,
      poolSize: this.pool.length,
      totalTargets: this.allTargets.length,
      sheets: this.sheets.size,
      sheetDraws: this.sheetDraws,
    };
  }

  /** ノード単位差分キャッシュの有効／無効を切り替える。無効化時は既存キャッシュを即解放する。 */
  setCacheEnabled(enabled: boolean): void {
    this.cacheEnabled = enabled;
    if (!enabled) this.clearNodeCache();
  }

  /** ノード単位差分キャッシュをすべて解放し、ターゲットをプールへ返す。連番のシートも破棄する。 */
  clearNodeCache(): void {
    this.dropSheets(new Set());
    for (const entry of this.nodeFrameCache.values()) {
      this.unhold(entry.target);
    }
    this.nodeFrameCache.clear();
    this.nodeCacheBytes = 0;
  }

  /** 状態を持つノードのフレーム履歴メモリのみをすべて破棄する（シェーダーは保持）。 */
  resetMemories(): void {
    for (const id of [...this.memories.keys()]) this.forget(id);
  }

  /** ノード単位差分キャッシュの上限バイト数を変更する（上限超過分は即座に LRU 解放）。 */
  setCacheMaxBytes(maxBytes: number): void {
    this.maxNodeCacheBytes = sanitizeCacheMaxBytes(maxBytes);
    while (this.nodeCacheBytes > this.maxNodeCacheBytes && this.nodeFrameCache.size > 0) {
      const oldestKey = this.nodeFrameCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.nodeFrameCache.get(oldestKey)!;
      this.nodeFrameCache.delete(oldestKey);
      this.nodeCacheBytes -= oldest.bytes;
      this.unhold(oldest.target);
    }
  }

  private assertContextAlive(): void {
    if (this.gl.isContextLost()) {
      throw new RenderError("E_WEBGL", "WebGL2 のコンテキストが失われました。");
    }
  }

  private targetBytes(): number {
    return this.width * this.height * (this.floatTargets ? 8 : 4);
  }

  private cacheKey(nodeId: string, frame: number): string | null {
    const fp = this.nodeFingerprints.get(nodeId);
    return fp ? `${fp}@f${frame}` : null;
  }

  private getCachedTarget(nodeId: string, frame: number): Target | null {
    if (!this.cacheEnabled || this.profileCollector !== null || this.inPreroll) return null;
    const key = this.cacheKey(nodeId, frame);
    if (!key) return null;
    const entry = this.nodeFrameCache.get(key);
    if (!entry) return null;
    // LRU 更新
    this.nodeFrameCache.delete(key);
    this.nodeFrameCache.set(key, entry);
    return entry.target;
  }

  private putCachedTarget(nodeId: string, frame: number, target: Target): void {
    if (!this.cacheEnabled || this.profileCollector !== null || this.inPreroll || this.suppressCacheWrite || this.maxNodeCacheBytes <= 0) return;
    const key = this.cacheKey(nodeId, frame);
    if (!key) return;
    const bytes = this.targetBytes();
    // 1 枚だけで上限を超える超大解像度はキャッシュしない。
    if (bytes <= 0 || bytes > this.maxNodeCacheBytes) return;
    const existing = this.nodeFrameCache.get(key);
    if (existing) {
      // 同一フィンガープリント・同一フレームは内容が等価なので既存キャッシュエントリをそのまま LRU 更新して温存する。
      this.nodeFrameCache.delete(key);
      this.nodeFrameCache.set(key, existing);
      return;
    }
    while (this.nodeCacheBytes + bytes > this.maxNodeCacheBytes && this.nodeFrameCache.size > 0) {
      const oldestKey = this.nodeFrameCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.nodeFrameCache.get(oldestKey)!;
      this.nodeFrameCache.delete(oldestKey);
      this.nodeCacheBytes -= oldest.bytes;
      this.unhold(oldest.target);
    }
    this.hold(target);
    this.nodeFrameCache.set(key, { target, bytes });
    this.nodeCacheBytes += bytes;
  }

  /**
   * グラフを差し替える（エディタ・常駐ワーカー・連続描画用）。
   * コンパイル済みのシェーダー（programs）と WebGL2 コンテキスト、さらに同一サイズ時は
   * 未変更上流ノードの差分キャッシュと状態メモリを温存する。
   * images を渡すと、読み込んだ画像も差し替える。
   */
  setGraph(graph: CompiledGraph, images?: ReadonlyMap<string, SourceImage>): void {
    const gl = this.gl;
    this.assertContextAlive();
    const nextWidth = graph.canvas.width;
    const nextHeight = graph.canvas.height;
    const needsResize = this.readTarget === null || nextWidth !== this.width || nextHeight !== this.height;
    // 先に新しい readTarget と変更分の画像テクスチャをすべて検証付きで確保し、失敗時は確保分を解放して既存リソースを破壊しない。
    const nextReadTarget = needsResize ? this.createTarget(gl.RGBA8, nextWidth, nextHeight) : null;
    const newImageTextures = new Map<string, { texture: WebGLTexture; sig: string }>();
    const reusedPaths = new Set<string>();
    try {
      if (images) {
        for (const [path, image] of images) {
          const sig = imageSignature(image);
          if (this.images.has(path) && this.imageSignatures.get(path) === sig) {
            reusedPaths.add(path);
          } else {
            newImageTextures.set(path, { texture: this.imageTexture(path, image), sig });
          }
        }
      }
    } catch (error) {
      if (nextReadTarget) {
        gl.deleteFramebuffer(nextReadTarget.framebuffer);
        gl.deleteTexture(nextReadTarget.texture);
      }
      for (const { texture } of newImageTextures.values()) gl.deleteTexture(texture);
      throw error;
    }

    // グラデーションの表は前のグラフの値をキーにしている。使い回せないので捨てる。
    for (const lut of this.luts.values()) gl.deleteTexture(lut);
    this.luts.clear();

    if (images) {
      for (const [path, texture] of [...this.images.entries()]) {
        if (!reusedPaths.has(path)) {
          gl.deleteTexture(texture);
          this.images.delete(path);
          this.imageSignatures.delete(path);
          this.imageVersions.delete(path);
        }
      }
      for (const [path, { texture, sig }] of newImageTextures) {
        this.images.set(path, texture);
        this.imageSignatures.set(path, sig);
        this.imageVersions.set(path, this.nextImageVer++);
      }
    }

    const nextFingerprints = computeNodeFingerprints(graph, this.registry, this.imageVersions);

    if (needsResize) {
      this.clearNodeCache();
      for (const id of [...this.memories.keys()]) this.forget(id);
      for (const target of [...this.allTargets, ...(this.readTarget ? [this.readTarget] : []), ...(this.thumbnailTarget ? [this.thumbnailTarget] : [])]) {
        gl.deleteFramebuffer(target.framebuffer);
        gl.deleteTexture(target.texture);
      }
      this.allTargets.length = 0;
      this.pool.length = 0;
      this.holdCounts.clear();
      this.thumbnailTarget = null;
      this.width = nextWidth;
      this.height = nextHeight;
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      this.readTarget = nextReadTarget;
    } else {
      // 同一サイズ時: フィンガープリントが変わった（または消えた）状態ノードだけ破棄し、未変更の上流状態・キャッシュは維持する。
      for (const id of [...this.memories.keys()]) {
        if (this.nodeFingerprints.get(id) !== nextFingerprints.get(id)) {
          this.forget(id);
        }
      }
      // 保持中（memories・nodeFrameCache）のターゲットを除いてプールを再構築し、前回失敗時の漏れを回収する。
      this.pool.length = 0;
      for (const target of this.allTargets) {
        if (!this.holdCounts.has(target)) this.pool.push(target);
      }
    }

    this.nodeFingerprints = nextFingerprints;
    this.graph = graph;
    this.dropSheets(new Set([...graph.flipbooks.keys()].map((id) => nextFingerprints.get(id)!)));
    this.dropVolumeTargets(new Set([...graph.volumes.values()].map(volumeKey)));
    this.plan = this.makePlan(graph.order);
    this.fullPlan = null;
  }

  /**
   * 待機中のワーカーへ戻す際に、グラフ固有の一時テクスチャ（状態・差分キャッシュ・LUT・ソース画像・大きな中間バッファ）を解放する。
   * コンパイル済みシェーダー（programs）とサンプラーは保持したままにする。
   */
  releaseGraphResources(): void {
    const gl = this.gl;
    this.clearNodeCache();
    this.dropVolumeTargets(new Set());
    this.clippedSliceCache.clear();
    for (const id of [...this.memories.keys()]) this.forget(id);
    for (const lut of this.luts.values()) gl.deleteTexture(lut);
    this.luts.clear();
    for (const tex of this.dataLuts.values()) gl.deleteTexture(tex);
    this.dataLuts.clear();
    this.dataLutSet.clear();
    for (const texture of this.images.values()) gl.deleteTexture(texture);
    this.images.clear();
    this.imageSignatures.clear();
    this.imageVersions.clear();
    this.nodeFingerprints.clear();
    this.holdCounts.clear();
    if (this.width * this.height > 256 * 256) {
      for (const target of [...this.allTargets, ...(this.readTarget ? [this.readTarget] : []), ...(this.thumbnailTarget ? [this.thumbnailTarget] : [])]) {
        gl.deleteFramebuffer(target.framebuffer);
        gl.deleteTexture(target.texture);
      }
      this.allTargets.length = 0;
      this.pool.length = 0;
      this.thumbnailTarget = null;
      this.readTarget = null;
      this.width = 0;
      this.height = 0;
      this.canvas.width = 1;
      this.canvas.height = 1;
    } else {
      this.pool.length = 0;
      this.pool.push(...this.allTargets);
    }
  }

  /** 1 フレームを描き、RGBA（8 ビット、ストレートアルファ）を返す。行 0 が画像の上端。 */
  renderFrame(frame: number): Uint8Array {
    return this.run(frame, this.plan, null).front;
  }

  /** 1 フレームを描き、手前（in）と奥（back。なければ null）を同時に返す。共通の上流は 1 回だけ評価する。 */
  renderLayers(frame: number): FrameLayers {
    return this.run(frame, this.plan, null);
  }

  /** 指定した 1 ノードの出力を、キャンバスと同じ大きさで読み出す（エディタのソロプレビュー用）。出力につながらないノードも描ける。 */
  renderNode(frame: number, nodeId: string): Uint8Array | null {
    if (!this.graph.nodes[nodeId]) return null;
    this.fullPlan ??= this.makePlan(this.fullOrder());
    let captured: Uint8Array | null = null;
    this.run(frame, this.fullPlan, (id, output) => {
      if (id === nodeId) captured = this.readout(output);
    });
    return captured;
  }

  /**
   * 状態を持つ `sim.*` ノード（sim.fluid / sim.wave / sim.reaction 等）の指定フレーム時点の内部バッファ
   * （例: vel / curr / state）を、差分キャッシュを汚さず RGBA8（アンプリマルチプライなし）で読み出す（エディタ可視化専用）。
   * 失敗時は状態メモリを破棄して整合性を保つ。
   */
  renderSimBuffer(frame: number, nodeId: string, bufferName: string): Uint8Array | null {
    const node = this.graph.nodes[nodeId];
    if (!node || node.disabled === true || this.registry.get(node.type)?.stateful !== true) return null;
    this.fullPlan ??= this.makePlan(this.fullOrder());
    if (this.memories.get(nodeId)?.frame !== frame) {
      this.assertContextAlive();
      const prevSuppress = this.suppressCacheWrite;
      this.suppressCacheWrite = true;
      try {
        this.catchUp(frame, this.fullPlan);
        this.step(frame, this.fullPlan, null, false);
      } catch (error) {
        for (const id of this.fullPlan.stateful) this.forget(id);
        throw error;
      } finally {
        this.suppressCacheWrite = prevSuppress;
      }
    }
    const target = this.memories.get(nodeId)?.current.buffers[bufferName];
    if (!target) return null;
    return this.rawReadout(target);
  }

  /**
   * 指定フレームの指定 UV 座標（3×3 近傍）について、対象ノード群のアルファ寄与を 1 回のグラフ走査で高速サンプリングする
   * （AI レビュー座標ピンの寄与ノード推定用。全画素 readPixels を避け 3×3=36 バイトのみ読み出す）。
   */
  sampleNodesAtUv(frame: number, u: number, v: number, nodeIds: readonly string[]): Map<string, NodeUvSample> {
    const result = new Map<string, NodeUvSample>();
    if (nodeIds.length === 0 || this.width <= 0 || this.height <= 0) return result;
    const gl = this.gl;
    this.assertContextAlive();
    const want = new Set(nodeIds.filter((id) => Boolean(this.graph.nodes[id])));
    if (want.size === 0) return result;

    const inMainPlan = [...want].every((id) => this.plan.order.includes(id));
    const plan = inMainPlan ? this.plan : (this.fullPlan ??= this.makePlan(this.fullOrder()));
    this.patchTarget ??= this.createTarget(gl.RGBA8, 3, 3);
    const patchTarget = this.patchTarget;
    const program = this.program(fragmentSource(PATCH_READOUT), "座標パッチ読み出し");
    const cx = Math.min(this.width - 1, Math.max(0, Math.floor(u * this.width)));
    const cy = Math.min(this.height - 1, Math.max(0, Math.floor(v * this.height)));
    const uniforms: Record<string, UniformValue> = {
      u_origin: [cx - 1, cy - 1],
      u_srcSize: [this.width, this.height],
    };
    const patchBuf = new Uint8Array(3 * 3 * 4);

    this.run(
      frame,
      plan,
      (id, output) => {
        if (!want.has(id)) return;
        this.draw(program, patchTarget, uniforms, { u_src: { texture: output.texture, wrap: "clamp", filter: "nearest" } }, [3, 3]);
        gl.readPixels(0, 0, 3, 3, gl.RGBA, gl.UNSIGNED_BYTE, patchBuf);
        this.assertContextAlive();
        let maxA = 0;
        for (let i = 3; i < patchBuf.length; i += 4) {
          const a = patchBuf[i]! / 255;
          if (a > maxA) maxA = a;
        }
        const centerA = patchBuf[(1 * 3 + 1) * 4 + 3]! / 255;
        result.set(id, { alpha: maxA, centerAlpha: centerA });
      },
      false,
    );
    return result;
  }

  /** 生の 0〜1 クランプ RGBA8 読み出し（速度場・波高場・濃度場等のエンコード済みデータ用）。 */
  private rawReadout(source: Target): Uint8Array {
    const gl = this.gl;
    this.readTarget ??= this.createTarget(gl.RGBA8, this.width, this.height);
    const program = this.program(fragmentSource(RAW_CLAMP_READOUT), "シミュレーション可視化読み出し");
    this.draw(program, this.readTarget, {}, { u_src: { texture: source.texture, wrap: "clamp", filter: "nearest" } });
    const data = new Uint8Array(this.width * this.height * 4);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    this.assertContextAlive();
    return data;
  }

  /**
   * 1 フレームを描き、最終の絵と、各ノードの出力を縮めた絵を返す（エディタのサムネイル用）。
   * 出力につながっていないノードも描く。縮めた絵は、長辺が maxSize 以下（キャンバスより大きくはしない）。
   */
  renderFrameWithThumbnails(frame: number, maxSize: number): FrameWithThumbnails {
    const gl = this.gl;
    this.assertContextAlive();
    const scale = Math.min(1, maxSize / Math.max(this.width, this.height));
    const width = Math.max(1, Math.round(this.width * scale));
    const height = Math.max(1, Math.round(this.height * scale));
    if (!this.thumbnailTarget || this.thumbnailTarget.width !== width || this.thumbnailTarget.height !== height) {
      const nextThumb = { ...this.createTarget(gl.RGBA8, width, height), width, height };
      if (this.thumbnailTarget) {
        gl.deleteFramebuffer(this.thumbnailTarget.framebuffer);
        gl.deleteTexture(this.thumbnailTarget.texture);
      }
      this.thumbnailTarget = nextThumb;
    }
    const target = this.thumbnailTarget;
    const program = this.program(fragmentSource(THUMBNAIL), "サムネイルの読み出し");
    const uniforms: Record<string, UniformValue> = {
      u_texel: [1 / width, 1 / height],
      u_taps: Math.min(4, Math.max(1, Math.ceil(this.width / width))),
    };
    this.fullPlan ??= this.makePlan(this.fullOrder());
    const thumbnails = new Map<string, Uint8Array>();
    const layers = this.run(frame, this.fullPlan, (id, output) => {
      this.draw(program, target, uniforms, { u_src: { texture: output.texture, wrap: "clamp", filter: "linear" } }, [width, height]);
      const data = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
      this.assertContextAlive();
      thumbnails.set(id, data);
    });
    return {
      pixels: layers.front,
      backPixels: layers.back,
      normalPixels: layers.normal,
      flowPixels: layers.flow,
      thumbnails,
      thumbnailWidth: width,
      thumbnailHeight: height,
    };
  }

  /**
   * 指定フレームの各ノード（出力ノードを除く）の WebGL 描画時間（ms）とパス数を実測する（エディタ負荷可視化用）。
   */
  profileFrame(frame: number): Record<string, NodeProfile> {
    this.fullPlan ??= this.makePlan(this.fullOrder());
    // 連番のシートは、読み込み後に 1 回だけ描くもの。1 フレームの負荷に含めないように、先に用意する。
    for (const id of this.graph.flipbooks.keys()) this.sheet(id);
    const collector = new Map<string, NodeProfile>();
    this.profileCollector = collector;
    try {
      this.run(frame, this.fullPlan, null);
    } finally {
      this.profileCollector = null;
    }
    const result: Record<string, NodeProfile> = {};
    for (const [id, entry] of collector) result[id] = entry;
    return result;
  }

  /**
   * 出力ノードを除く全ノードの評価順。出力につながるノード（graph.order）を先に、同じ順で並べる。
   * 連番があるグラフでは、フレームの時刻で描けないノードと、それを入力にするノードを含まない（SPEC 14.7）。
   */
  private fullOrder(): string[] {
    const { nodes, order, flipbooks } = this.graph;
    const result = [...order];
    const visited = new Set(order);
    // 立体の断面だけで使うノードは、検証で、途中のノードとして描くときの高さでも値を調べてあるので、確認は要らない。
    const drawable = flipbooks.size > 0 ? frameTimeCheck(this.graph, this.registry) : () => true;
    const blocked = new Set<string>();
    const visit = (id: string): void => {
      const node = nodes[id];
      if (!node || visited.has(id)) return;
      const kind = this.registry.get(node.type)?.impl.kind;
      if (kind === undefined || kind === "output") return;
      visited.add(id);
      for (const input of Object.values(node.inputs)) if (input) visit(input);
      if (frameInputs(this.graph, id).some((input) => blocked.has(input)) || !drawable(id)) blocked.add(id);
      else result.push(id);
    };
    for (const id of Object.keys(nodes)) visit(id);
    return result;
  }

  private makePlan(order: string[]): Plan {
    const { nodes } = this.graph;
    const count = (ids: readonly string[]): Map<string, number> => {
      const consumers = new Map<string, number>();
      for (const id of ids) {
        for (const source of frameInputs(this.graph, id)) consumers.set(source, (consumers.get(source) ?? 0) + 1);
      }
      return consumers;
    };
    const consumers = count(order);
    // 最終読み出しも、source（と backSource・normalSource・flowSource）の出力を使う箇所と数える。
    consumers.set(this.graph.source, (consumers.get(this.graph.source) ?? 0) + 1);
    if (this.graph.backSource !== null) {
      consumers.set(this.graph.backSource, (consumers.get(this.graph.backSource) ?? 0) + 1);
    }
    if (this.graph.normalSource !== null) {
      consumers.set(this.graph.normalSource, (consumers.get(this.graph.normalSource) ?? 0) + 1);
    }
    if (this.graph.flowSource !== null) {
      consumers.set(this.graph.flowSource, (consumers.get(this.graph.flowSource) ?? 0) + 1);
    }
    if (this.graph.emissiveSource !== null) {
      consumers.set(this.graph.emissiveSource, (consumers.get(this.graph.emissiveSource) ?? 0) + 1);
    }
    const stateful = order.filter((id) => this.registry.get(nodes[id]!.type)?.stateful === true && nodes[id]!.disabled !== true);
    // 状態を持つノードと、その上流。order は評価順なので、後ろからたどれば、上流を 1 回で取得できる。
    const needed = new Set(stateful);
    for (const id of [...order].reverse()) {
      if (!needed.has(id)) continue;
      for (const source of frameInputs(this.graph, id)) needed.add(source);
    }
    const innerOrder = order.filter((id) => needed.has(id));
    return { order, consumers, stateful, inner: { order: innerOrder, consumers: count(innerOrder) } };
  }

  /** 必要出力から逆算して、キャッシュにヒットせず実際に評価が必要なノード集合とキャッシュ参照ターゲットを求める。 */
  private planDiffForFrame(
    frame: number,
    plan: Plan,
    onNode: ((id: string, output: Target) => void) | null,
  ): { evalNodes: Set<string>; reuseNodes: Map<string, Target> } | null {
    if (!this.cacheEnabled || this.profileCollector !== null) return null;
    const roots: string[] =
      onNode !== null
        ? [...plan.order]
        : [this.graph.source, this.graph.backSource, this.graph.normalSource, this.graph.flowSource, this.graph.emissiveSource].filter(
            (id): id is string => id !== null,
          );
    const evalNodes = new Set<string>();
    const reuseNodes = new Map<string, Target>();
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id)) return;
      visited.add(id);
      const cached = this.getCachedTarget(id, frame);
      if (cached !== null) {
        reuseNodes.set(id, cached);
        return;
      }
      evalNodes.add(id);
      const node = this.graph.nodes[id];
      if (!node) return;
      if (node.disabled === true) {
        const primary = node.inputs.in ?? Object.values(node.inputs).find((candidate) => candidate !== null) ?? null;
        if (primary) visit(primary);
        return;
      }
      for (const src of frameInputs(this.graph, id)) visit(src);
    };
    for (const root of roots) visit(root);
    return { evalNodes, reuseNodes };
  }

  /** plan の順にノードを実行し、read=true なら最終の絵を読み出す。onNode は各ノードの出力ができるたびに呼ぶ。 */
  private run(frame: number, plan: Plan, onNode: ((id: string, output: Target) => void) | null): FrameLayers;
  private run(frame: number, plan: Plan, onNode: ((id: string, output: Target) => void) | null, read: false): null;
  private run(frame: number, plan: Plan, onNode: ((id: string, output: Target) => void) | null, read = true): FrameLayers | null {
    this.assertContextAlive();
    try {
      const diff = this.planDiffForFrame(frame, plan, onNode);
      const activeStateful = diff ? plan.stateful.filter((id) => diff.evalNodes.has(id)) : plan.stateful;
      if (diff && activeStateful.length === 0) {
        // 必要な状態ノードがすべてキャッシュ済みなので catchUp とサブステップを丸ごとスキップできる。
        const moment = frameMoments(this.graph.canvas, frame, 1)[0]!;
        const layers = this.evaluate(plan, moment, onNode, read, diff);
        if (read && !layers) throw new RenderError("E_RENDER", "絵を読み出せませんでした。");
        return layers;
      }
      this.catchUp(frame, plan);
      const layers = this.step(frame, plan, onNode, read);
      if (read && !layers) throw new RenderError("E_RENDER", "絵を読み出せませんでした。");
      return layers;
    } catch (error) {
      // 途中で止まると、状態を持つノードが、ばらばらのフレームで止まる。捨てて、次は最初から計算し直す。
      for (const id of plan.stateful) this.forget(id);
      throw error;
    }
  }

  /**
   * 状態を持つノードを、frame を描ける位置まで進める（SPEC 14.2）。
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
      this.memories.set(id, {
        frame: -1,
        previous: { target: null, state, history: [], buffers: {} },
        current: { target: null, state, history: [], buffers: {} },
      });
    }
    const { frames, loop } = this.graph.canvas;
    if (loop) {
      this.inPreroll = true;
      try {
        for (let lap = 0; lap < PREROLL_LAPS; lap++) {
          for (let f = 0; f < frames; f++) this.step(f, plan, null, false);
          // 最終フレームの次が、先頭のフレームになる。
          for (const id of plan.stateful) this.memories.get(id)!.frame = -1;
        }
      } finally {
        this.inPreroll = false;
      }
    }
    for (let f = 0; f < frame; f++) this.step(f, plan, null, false);
  }

  /** 状態を持つノードの結果を捨てる。 */
  private forget(id: string): void {
    const memory = this.memories.get(id);
    if (!memory) return;
    this.unholdSnapshot(memory.previous);
    this.unholdSnapshot(memory.current);
    this.memories.delete(id);
  }

  private hold(target: Target | null): void {
    if (!target) return;
    this.holdCounts.set(target, (this.holdCounts.get(target) ?? 0) + 1);
  }

  private holdSnapshot(snapshot: Snapshot): void {
    this.hold(snapshot.target);
    for (const item of snapshot.history) this.hold(item);
    for (const buf of Object.values(snapshot.buffers)) this.hold(buf);
  }

  private unholdSnapshot(snapshot: Snapshot): void {
    this.unhold(snapshot.target);
    for (const item of snapshot.history) this.unhold(item);
    for (const buf of Object.values(snapshot.buffers)) this.unhold(buf);
  }

  /** 状態を持つノードが持っていたテクスチャの参照を 1 つ外し、0 になったらプールへ返す。 */
  private unhold(target: Target | null): void {
    if (!target) return;
    const count = this.holdCounts.get(target);
    if (count === undefined) return;
    if (count <= 1) {
      this.holdCounts.delete(target);
      this.pool.push(target);
    } else {
      this.holdCounts.set(target, count - 1);
    }
  }

  /** 使い終えたテクスチャをプールへ返す。状態を持つノードが次のフレームのために持っているものは、返さない。 */
  private release(target: Target): void {
    if (!this.holdCounts.has(target)) this.pool.push(target);
  }

  /**
   * 1 フレームぶん、plan の順にノードを実行する。read が true なら、最終の絵を読み出して返す。
   * false なら、状態を持つノードを進めるだけで、null を返す。
   *
   * 状態を持つノードが、フレームを区切って計算するよう求めていれば（SPEC 14.2）、前のフレームとの間の時刻でも、
   * 状態を持つノードとその上流を実行する。速く動く絵の残像が、点々にならずにつながる。
   */
  private step(frame: number, plan: Plan, onNode: ((id: string, output: Target) => void) | null, read: boolean): FrameLayers | null {
    // 区切る数と、区切りの時刻は、絵を描かずに粒の位置を求める計算（graph/trace.ts）と、同じ規則で決める（graph/pace.ts）。
    // 状態を持つノードがなければ、区切らない（区切っても、絵は変わらない）。
    const slices = plan.stateful.length === 0 ? 1 : frameSlices(this.graph, this.registry, frame);
    let layers: FrameLayers | null = null;
    for (const moment of frameMoments(this.graph.canvas, frame, slices)) {
      layers = moment.last ? this.evaluate(plan, moment, onNode, read) : this.evaluate(plan.inner, moment, null, false);
    }
    return layers;
  }

  /**
   * pass の順に、ノードを 1 回ずつ実行する。moment は、その時刻（区切りの途中なら、フレームとフレームの間）。
   * 同じフレームの 2 つ目より後の区切りでは、状態を持つノードは、直前の区切りの結果から続ける。
   */
  private evaluate(
    pass: Pass,
    moment: Moment,
    onNode: ((id: string, output: Target) => void) | null,
    read: boolean,
    diff?: { evalNodes: Set<string>; reuseNodes: Map<string, Target> },
  ): FrameLayers | null {
    const { canvas } = this.graph;
    const { frame, time, dt, continuing, last } = moment;
    const { t } = time;
    const builtins: Record<string, UniformValue> = {
      u_t: t,
      u_frame: frame,
      u_frames: canvas.frames,
      u_size: [this.width, this.height],
      u_loop: canvas.loop,
    };

    /**
     * 評価中フレームのノード出力マップ。
     * 新規評価・キャッシュ借用を問わず、outputs へ格納する全エントリが独立に hold(+1) を所有し、
     * 解放時に必ず 1 回ずつ unhold(-1) する。これにより評価中の LRU 追い出しや同一フィンガープリント重複でも
     * 使用中ターゲットがプールへ戻る・二重解放される・参照カウントが漏れることを構造的に防ぐ。
     */
    const outputs = new Map<string, Target>();

    let remaining: Map<string, number>;
    if (diff) {
      remaining = new Map<string, number>();
      for (const id of pass.order) {
        if (!diff.evalNodes.has(id)) continue;
        const node = this.graph.nodes[id]!;
        if (node.disabled === true) {
          const primary = node.inputs.in ?? Object.values(node.inputs).find((candidate) => candidate !== null) ?? null;
          if (primary) remaining.set(primary, (remaining.get(primary) ?? 0) + 1);
        } else {
          for (const source of frameInputs(this.graph, id)) remaining.set(source, (remaining.get(source) ?? 0) + 1);
        }
      }
      if (read) {
        for (const root of [this.graph.source, this.graph.backSource, this.graph.normalSource, this.graph.flowSource, this.graph.emissiveSource]) {
          if (root) remaining.set(root, (remaining.get(root) ?? 0) + 1);
        }
      }
    } else {
      remaining = new Map(pass.consumers);
    }

    const done = (source: string): void => {
      const left = (remaining.get(source) ?? 0) - 1;
      remaining.set(source, left);
      const target = outputs.get(source);
      if (left <= 0 && target) {
        this.unhold(target);
        outputs.delete(source);
      }
    };

    const profiling = this.profileCollector !== null && last && read;
    if (profiling) this.gl.finish();

    try {
      // 評価中に LRU 追い出しが起きても参照先が消えないよう、先に全 reuseNodes のターゲットを outputs スロット単位で hold する。
      if (diff) {
        for (const [id, cached] of diff.reuseNodes) {
          this.hold(cached);
          outputs.set(id, cached);
        }
      }

      for (const id of pass.order) {
        if (diff && !diff.evalNodes.has(id)) {
          if (!diff.reuseNodes.has(id)) continue;
          const cached = outputs.get(id)!;
          this.cacheHits++;
          onNode?.(id, cached);
          if ((remaining.get(id) ?? 0) <= 0) {
            this.unhold(cached);
            outputs.delete(id);
          }
          continue;
        }

        const node = this.graph.nodes[id]!;
        const def = this.registry.get(node.type);
        if (!def) throw new RenderError("E_RENDER", `ノードの種類 "${node.type}" が登録されていません。`);

        // 差分スキップモード以外（catchUp 経由の最終瞬間）でも、未状態ノードならキャッシュを再利用できる。
        const isStateful = def.impl.kind === "render" && def.impl.stateful === true;
        if (!diff && last && !isStateful) {
          const cached = this.getCachedTarget(id, frame);
          if (cached) {
            this.cacheHits++;
            this.hold(cached);
            outputs.set(id, cached);
            onNode?.(id, cached);
            for (const source of frameInputs(this.graph, id)) done(source);
            if ((remaining.get(id) ?? 0) <= 0) {
              this.unhold(cached);
              outputs.delete(id);
            }
            continue;
          }
        }

        const inputs: Record<string, Target | null> = {};
        for (const [name, source] of Object.entries(node.inputs)) inputs[name] = source ? (outputs.get(source) ?? null) : null;
        const flipbook = this.graph.flipbooks.get(id);
        const volume = this.graph.volumes.get(id);
        let output: Target;
        const drawsBefore = profiling ? this.drawCount : 0;
        const t0 = profiling ? performance.now() : 0;
        if (last && this.cacheEnabled && !profiling && !this.inPreroll && !this.suppressCacheWrite) this.cacheMisses++;
        if (flipbook) {
          output = this.sheet(id);
        } else if (node.disabled === true) {
          const primaryName = inputs.in ? "in" : Object.keys(inputs).find((name) => inputs[name] !== null);
          const primary = primaryName !== undefined ? inputs[primaryName]! : null;
          const book = primaryName !== undefined ? this.graph.flipbooks.get(node.inputs[primaryName]!) : undefined;
          output = this.acquire();
          try {
            if (primary && book) {
              this.drawSheetView(primary, book, output);
            } else if (primary) {
              this.draw(this.program(fragmentSource(COPY), `バイパス "${id}"`), output, builtins, {
                u_src: { texture: primary.texture, wrap: "clamp", filter: "nearest" },
              });
            } else {
              this.draw(this.program(fragmentSource(CLEAR_SHADER), `バイパス "${id}"`), output, builtins, {});
            }
          } catch (error) {
            this.release(output);
            throw error;
          }
        } else {
          const pxScale = canvasPxScale(canvas);
          const resolved = scalePxParams(def, resolveParams(node, time), pxScale);
          if (volume) output = this.drawVolume(def, id, volume, resolved, builtins, moment);
          else output = this.runNode(def, id, resolved, inputs, builtins, { frame, t, dt, continuing, last });
        }
        if (profiling) {
          this.gl.finish();
          const ms = Number((performance.now() - t0).toFixed(2));
          this.profileCollector!.set(id, { ms, passes: this.drawCount - drawsBefore });
        }
        // outputs 自身の所有権 (+1) をキャッシュ登録前に必ず確保する。
        this.hold(output);
        outputs.set(id, output);
        if (flipbook) {
          // シートはキャンバスと大きさが違い、フレームにも依らない。差分キャッシュには入れず、sheets で保持する。
          if (onNode) this.withSheetView(output, flipbook, (view) => onNode(id, view));
        } else {
          if (last) this.putCachedTarget(id, frame, output);
          onNode?.(id, output);
        }
        if (diff && node.disabled === true) {
          const primaryKey =
            node.inputs.in !== undefined && node.inputs.in !== null
              ? "in"
              : (Object.keys(node.inputs).find((k) => node.inputs[k] !== null) ?? null);
          if (primaryKey && node.inputs[primaryKey]) done(node.inputs[primaryKey]!);
        } else {
          for (const source of frameInputs(this.graph, id)) done(source);
        }
        // どこからも使われないノード（出力につながっていないノード）の出力は、ここで返す。
        if ((remaining.get(id) ?? 0) <= 0) {
          this.unhold(output);
          outputs.delete(id);
        }
      }

      let layers: FrameLayers | null = null;
      if (read) {
        const readTarget = (id: string): Uint8Array => {
          const target = outputs.get(id);
          if (!target) throw new RenderError("E_RENDER", `読み出すノード "${id}" の出力がありません。`);
          const book = this.graph.flipbooks.get(id);
          return book ? this.withSheetView(target, book, (view) => this.readout(view)) : this.readout(target);
        };
        const front = readTarget(this.graph.source);
        const back = this.graph.backSource !== null ? readTarget(this.graph.backSource) : null;
        const normal = this.graph.normalSource !== null ? readTarget(this.graph.normalSource) : null;
        const flow = this.graph.flowSource !== null ? readTarget(this.graph.flowSource) : null;
        const emissive = this.graph.emissiveSource !== null ? readTarget(this.graph.emissiveSource) : null;
        layers = { front, back, normal, flow, emissive };
      }

      return layers;
    } finally {
      for (const target of outputs.values()) this.unhold(target);
      outputs.clear();
    }
  }

  /** マスクテクスチャから不透明画素の UV 座標を決定的な走査順で抽出する（emitMask / targetMask 用）。mode="edge" は輪郭線上のみ抽出。 */
  private extractMaskPoints(target: Target, mode: "fill" | "edge" = "fill"): Vec2[] {
    const rgba = this.readout(target);
    const stride = Math.max(1, Math.ceil(Math.max(this.width, this.height) / 128));
    const opaqueAt = (px: number, py: number): boolean => {
      if (px < 0 || py < 0 || px >= this.width || py >= this.height) return false;
      return rgba[(py * this.width + px) * 4 + 3]! >= 26;
    };
    const points: Vec2[] = [];
    for (let y = 0; y < this.height; y += stride) {
      for (let x = 0; x < this.width; x += stride) {
        if (!opaqueAt(x, y)) continue;
        if (mode === "edge") {
          const isEdge =
            !opaqueAt(x - stride, y) ||
            !opaqueAt(x + stride, y) ||
            !opaqueAt(x, y - stride) ||
            !opaqueAt(x, y + stride);
          if (!isEdge) continue;
        }
        points.push([(x + 0.5) / this.width, (y + 0.5) / this.height]);
      }
    }
    if (points.length === 0 && mode === "edge") return this.extractMaskPoints(target, "fill");
    return points;
  }

  /** フォース場テクスチャから最大 64×64 の RGBA8 グリッドを決定的に抽出する（forceMap 用）。 */
  private extractForceField(target: Target): ForceFieldData {
    const rgba = this.readout(target);
    const short = Math.min(this.width, this.height);
    const unitSize: Vec2 = [this.width / short, this.height / short];
    const stride = Math.max(1, Math.ceil(Math.max(this.width, this.height) / 64));
    if (stride === 1) {
      return { width: this.width, height: this.height, unitSize, data: rgba };
    }
    const fw = Math.max(1, Math.ceil(this.width / stride));
    const fh = Math.max(1, Math.ceil(this.height / stride));
    const data = new Uint8Array(fw * fh * 4);
    for (let fy = 0; fy < fh; fy++) {
      const sy = Math.min(this.height - 1, fy * stride + (stride >> 1));
      for (let fx = 0; fx < fw; fx++) {
        const sx = Math.min(this.width - 1, fx * stride + (stride >> 1));
        const src = (sy * this.width + sx) * 4;
        const dst = (fy * fw + fx) * 4;
        data[dst] = rgba[src]!;
        data[dst + 1] = rgba[src + 1]!;
        data[dst + 2] = rgba[src + 2]!;
        data[dst + 3] = rgba[src + 3]!;
      }
    }
    return { width: fw, height: fh, unitSize, data };
  }

  /** 障害物シルエットテクスチャから最大 64×64 のアルファマスク＋外向き Sobel 法線を決定的に抽出する（colliderMask 用）。 */
  private extractCollider(target: Target): ColliderData {
    const rgba = this.readout(target);
    const short = Math.min(this.width, this.height);
    const unitSize: Vec2 = [this.width / short, this.height / short];
    const stride = Math.max(1, Math.ceil(Math.max(this.width, this.height) / 64));
    const fw = stride === 1 ? this.width : Math.max(1, Math.ceil(this.width / stride));
    const fh = stride === 1 ? this.height : Math.max(1, Math.ceil(this.height / stride));
    const alpha = new Uint8Array(fw * fh);
    for (let fy = 0; fy < fh; fy++) {
      const sy = stride === 1 ? fy : Math.min(this.height - 1, fy * stride + (stride >> 1));
      for (let fx = 0; fx < fw; fx++) {
        const sx = stride === 1 ? fx : Math.min(this.width - 1, fx * stride + (stride >> 1));
        alpha[fy * fw + fx] = rgba[(sy * this.width + sx) * 4 + 3]!;
      }
    }
    const nx = new Float32Array(fw * fh);
    const ny = new Float32Array(fw * fh);
    const at = (x: number, y: number): number => alpha[Math.max(0, Math.min(fh - 1, y)) * fw + Math.max(0, Math.min(fw - 1, x))]! / 255;
    for (let fy = 0; fy < fh; fy++) {
      for (let fx = 0; fx < fw; fx++) {
        const tl = at(fx - 1, fy - 1);
        const tc = at(fx, fy - 1);
        const tr = at(fx + 1, fy - 1);
        const ml = at(fx - 1, fy);
        const mr = at(fx + 1, fy);
        const bl = at(fx - 1, fy + 1);
        const bc = at(fx, fy + 1);
        const br = at(fx + 1, fy + 1);
        // 内側（高アルファ）から外側（低アルファ）へ向かう法線 = -grad(alpha)
        const gx = tr + 2 * mr + br - (tl + 2 * ml + bl);
        const gy = bl + 2 * bc + br - (tl + 2 * tc + tr);
        const len = Math.hypot(gx, gy);
        const idx = fy * fw + fx;
        if (len > 1e-4) {
          nx[idx] = -gx / len;
          ny[idx] = -gy / len;
        } else {
          nx[idx] = 0;
          ny[idx] = -1;
        }
      }
    }
    return { width: fw, height: fh, unitSize, alpha, nx, ny };
  }

  /** テクスチャ 1 枚を、0〜1 に切り詰めてアンプリマルチプライした 8 ビット RGBA として読み出す。 */
  private readout(target: Target): Uint8Array {
    this.assertContextAlive();
    if (!this.readTarget) throw new RenderError("E_WEBGL", "読み出し用のフレームバッファがありません。");
    this.draw(this.program(fragmentSource(READOUT), "読み出し"), this.readTarget, {}, {
      u_src: { texture: target.texture, wrap: "clamp", filter: "nearest" },
    });
    const buffer = new Uint8Array(this.width * this.height * 4);
    this.gl.readPixels(0, 0, this.width, this.height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, buffer);
    this.assertContextAlive();
    return buffer;
  }

  // ---- 連番（SPEC 14.7） ----

  /** 連番のシート。内容のハッシュが同じシートがあれば使い回し、なければ描く。 */
  private sheet(id: string): Target {
    const key = this.nodeFingerprints.get(id);
    const book = this.graph.flipbooks.get(id);
    if (key === undefined || !book) throw new RenderError("E_RENDER", `ノード "${id}" は連番ではありません。`);
    const kept = this.sheets.get(key);
    if (kept) return kept;
    const target = this.drawSheet(id, book);
    // sheets が 1 つ保持している間は、使い終えてもプールへ戻らない（大きさが違うので、プールへ入れてはいけない）。
    this.hold(target);
    this.sheets.set(key, target);
    this.sheetDraws++;
    return target;
  }

  /** keep にないハッシュのシートを破棄する。 */
  private dropSheets(keep: ReadonlySet<string>): void {
    for (const [key, target] of [...this.sheets]) {
      if (keep.has(key)) continue;
      this.sheets.delete(key);
      this.deleteTarget(target);
    }
  }

  private deleteTarget(target: Target): void {
    this.holdCounts.delete(target);
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.texture);
  }

  /**
   * 連番の全コマを描いて、1 枚のシートに並べる。
   * 上流を、コマのキャンバスを持つ別のグラフとして評価する。大きさ、描画先、状態は連番ごとに分け、
   * 差分キャッシュは使わない（キーがフレーム番号なので、コマの絵と混ざる）。終わったら、元のグラフの評価に戻す。
   */
  private drawSheet(id: string, book: CompiledFlipbook): Target {
    const gl = this.gl;
    const sheet = flipbookSheetSize(book);
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (sheet.width > limit || sheet.height > limit) {
      throw new RenderError("E_RENDER", `ノード "${id}" の連番のシート（${sheet.width}×${sheet.height}）が大きすぎます。この環境の上限は ${limit}px です。`);
    }
    const target = this.createTarget(this.floatTargets ? gl.RGBA16F : gl.RGBA8, sheet.width, sheet.height);
    const { width, height, graph, pool, allTargets, memories, cacheEnabled, profileCollector, inPreroll } = this;
    const cell = [book.canvas.width, book.canvas.height] as const;
    this.width = cell[0];
    this.height = cell[1];
    this.graph = flipbookGraph(graph, book);
    this.pool = [];
    this.allTargets = [];
    this.memories = new Map();
    this.cacheEnabled = false;
    this.profileCollector = null;
    this.inPreroll = false;
    let complete = false;
    try {
      this.draw(this.program(fragmentSource(CLEAR_SHADER), "連番のシート"), target, {}, {}, [sheet.width, sheet.height]);
      const program = this.program(fragmentSource(SHEET_CELL), "連番のシート");
      const plan = this.makePlan(book.order);
      for (let index = 0; index < book.cells; index++) {
        const origin = flipbookCellOrigin(book, index);
        const copy = (node: string, output: Target): void => {
          if (node !== book.source) return;
          this.draw(program, target, { u_origin: origin }, { u_src: { texture: output.texture, wrap: "clamp", filter: "nearest" } }, cell, origin);
        };
        this.run(index, plan, copy, false);
      }
      complete = true;
      return target;
    } finally {
      for (const node of [...this.memories.keys()]) this.forget(node);
      for (const used of this.allTargets) this.deleteTarget(used);
      this.width = width;
      this.height = height;
      this.graph = graph;
      this.pool = pool;
      this.allTargets = allTargets;
      this.memories = memories;
      this.cacheEnabled = cacheEnabled;
      this.profileCollector = profileCollector;
      this.inPreroll = inPreroll;
      if (!complete) this.deleteTarget(target);
    }
  }

  // ---- 立体（SPEC 14.8） ----

  /**
   * 立体の全断面を、moment の時刻で描いてシートに並べ、積んだ絵を描く。
   * 上流を、断面のキャンバスを持つ別のグラフとして評価する。断面の大きさの描画先は分け、差分キャッシュは使わない
   * （キーがフレーム番号なので、断面どうしが混ざる）。終わったら、元のグラフの評価に戻す。
   */
  private drawVolume(
    def: NodeDef,
    id: string,
    volume: CompiledVolume,
    params: Record<string, ResolvedValue>,
    builtins: Record<string, UniformValue>,
    moment: Moment,
  ): Target {
    if (def.impl.kind !== "volume") throw new RenderError("E_RENDER", `ノード "${id}" は立体ではありません。`);
    const label = `ノード "${id}"（${def.type}）`;
    const targets = this.drawSlices(id, volume, moment);
    const { sheet } = targets;
    // 区切りの途中の時刻と、ループ素材の空回しは、フレームの絵ではないので調べない。
    if (moment.last && !this.inPreroll) this.clippedIn(id, moment.frame, volume, targets);
    const uniforms: Record<string, UniformValue> = {
      ...builtins,
      u_grid: [volume.columns, volume.rows],
      u_sliceSize: [volume.canvas.width, volume.canvas.height],
    };
    for (const name of Object.keys(def.params)) uniforms[`u_${name}`] = params[name] as UniformValue;
    const target = this.acquire();
    try {
      const program = this.program(fragmentSource(def.impl.fragment, `${uniformDeclarations(def)}\n${VOLUME_UNIFORMS}`), label);
      this.draw(program, target, uniforms, { u_sheet: { texture: sheet.texture, wrap: "clamp", filter: "linear" } });
      return target;
    } catch (error) {
      this.release(target);
      throw error;
    }
  }

  /** 立体の全断面を、moment の時刻で描く。返すシートは、次に断面を描くまで使える。 */
  private drawSlices(id: string, volume: CompiledVolume, moment: Moment): VolumeTargets {
    const gl = this.gl;
    const key = volumeKey(volume);
    let targets = this.volumeTargets.get(key);
    if (!targets) {
      const size = volumeSheetSize(volume);
      const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      if (size.width > limit || size.height > limit) {
        throw new RenderError("E_RENDER", `ノード "${id}" の断面のシート（${size.width}×${size.height}）が大きすぎます。この環境の上限は ${limit}px です。`);
      }
      const sheet = this.createTarget(this.floatTargets ? gl.RGBA16F : gl.RGBA8, size.width, size.height);
      try {
        targets = { sheet, edges: this.createTarget(gl.RGBA8, volume.columns * volume.rows, 1), pool: [], all: [] };
      } catch (error) {
        this.deleteTarget(sheet);
        throw error;
      }
      this.volumeTargets.set(key, targets);
    }
    const { sheet } = targets;
    const { width, height, graph, pool, allTargets, cacheEnabled, profileCollector } = this;
    const cell = [volume.canvas.width, volume.canvas.height] as const;
    this.width = cell[0];
    this.height = cell[1];
    this.graph = volumeGraph(graph, volume);
    this.pool = targets.pool;
    this.allTargets = targets.all;
    this.cacheEnabled = false;
    this.profileCollector = null;
    let complete = false;
    try {
      const program = this.program(fragmentSource(SLICE_CELL), "立体の断面");
      const plan = this.makePlan(volume.order);
      for (let index = 0; index < volume.slices; index++) {
        const origin = sliceOrigin(volume, index);
        const copy = (node: string, output: Target): void => {
          const density = node === volume.source;
          const glow = node === volume.glow;
          if (!density && !glow) return;
          // glow をつないでいなければ、濃さと一緒に 0 を書く。シートは、ほかの立体やフレームと使い回すので、前の発光が残っている。
          gl.colorMask(density, glow || volume.glow === null, false, false);
          try {
            this.draw(program, sheet, { u_origin: origin, u_gain: [density ? 1 : 0, glow ? 1 : 0] }, { u_src: { texture: output.texture, wrap: "clamp", filter: "nearest" } }, cell, origin);
          } finally {
            gl.colorMask(true, true, true, true);
          }
        };
        this.evaluate(plan, { ...moment, time: { ...moment.time, z: sliceZ(index, volume.slices) } }, copy, false);
      }
      complete = true;
      return targets;
    } finally {
      this.width = width;
      this.height = height;
      this.graph = graph;
      this.pool = pool;
      this.allTargets = allTargets;
      this.cacheEnabled = cacheEnabled;
      this.profileCollector = profileCollector;
      if (!complete) this.dropVolumeTargets(new Set([...this.volumeTargets.keys()].filter((other) => other !== key)));
    }
  }

  /**
   * 立体の、frame の時刻の全断面を、下から順に返す。断面の解像度の RGBA（8 ビット）で、R が濃さ、G が発光。立体のノードでなければ null。
   * 立体を描くときと同じ手順で描くので、実際に使う断面を確認できる。
   */
  renderSlices(id: string, frame: number): Uint8Array[] | null {
    const volume = this.graph.volumes.get(id);
    if (!volume) return null;
    this.assertContextAlive();
    const gl = this.gl;
    const { sheet } = this.drawSlices(id, volume, frameMoments(this.graph.canvas, frame, 1)[0]!);
    const { width, height } = volume.canvas;
    const target = this.createTarget(gl.RGBA8, width, height);
    try {
      const program = this.program(fragmentSource(SLICE_READOUT), "立体の断面の読み出し");
      return Array.from({ length: volume.slices }, (_, index) => {
        this.draw(program, target, { u_origin: sliceOrigin(volume, index) }, { u_src: { texture: sheet.texture, wrap: "clamp", filter: "nearest" } }, [width, height]);
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        this.assertContextAlive();
        return pixels;
      });
    } finally {
      this.deleteTarget(target);
    }
  }

  /** keep にない大きさの、断面を描くテクスチャを破棄する。 */
  private dropVolumeTargets(keep: ReadonlySet<string>): void {
    for (const [key, { sheet, edges, all }] of [...this.volumeTargets]) {
      if (keep.has(key)) continue;
      this.volumeTargets.delete(key);
      for (const target of [sheet, edges, ...all]) this.deleteTarget(target);
    }
  }

  /** 描いたばかりの断面のシートから、絵が端に達している断面の番号を調べて、控える。 */
  private clippedIn(id: string, frame: number, volume: CompiledVolume, { sheet, edges }: VolumeTargets): number[] {
    const gl = this.gl;
    const width = volume.columns * volume.rows;
    const uniforms: Record<string, UniformValue> = { u_cell: [volume.canvas.width, volume.canvas.height], u_columns: volume.columns };
    this.draw(this.program(fragmentSource(SLICE_EDGES), "立体の断面の端"), edges, uniforms, { u_src: { texture: sheet.texture, wrap: "clamp", filter: "nearest" } }, [width, 1]);
    const pixels = new Uint8Array(width * 4);
    gl.readPixels(0, 0, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    this.assertContextAlive();
    const clipped = Array.from({ length: volume.slices }, (_, index) => index).filter((index) => pixels[index * 4]! >= EDGE_ALPHA);
    const key = this.cacheKey(id, frame);
    if (key) {
      this.clippedSliceCache.delete(key);
      this.clippedSliceCache.set(key, clipped);
      const oldest = this.clippedSliceCache.keys().next().value;
      if (this.clippedSliceCache.size > MAX_CLIPPED_SLICE_ENTRIES && oldest !== undefined) this.clippedSliceCache.delete(oldest);
    }
    return clipped;
  }

  /**
   * 描画に使う立体の、絵が断面の端に達しているフレームと断面（W_SLICE_CLIPPED）。
   * 立体を描いたときに控えた結果を使うので、全フレームを描いた後に呼べば、断面を描き直さない。
   */
  clippedSlices(): ClippedSlices[] {
    this.assertContextAlive();
    return this.graph.order.flatMap((id) => {
      const volume = this.graph.volumes.get(id);
      if (!volume) return [];
      return Array.from({ length: this.graph.canvas.frames }, (_, frame) => {
        const key = this.cacheKey(id, frame);
        const known = key ? this.clippedSliceCache.get(key) : undefined;
        const slices = known ?? this.clippedIn(id, frame, volume, this.drawSlices(id, volume, frameMoments(this.graph.canvas, frame, 1)[0]!));
        return { node: id, frame, slices };
      }).filter(({ slices }) => slices.length > 0);
    });
  }

  /** シート全体を、キャンバスの大きさの描画先に収めて描く。 */
  private drawSheetView(sheet: Target, book: CompiledFlipbook, view: Target): void {
    const { width, height } = flipbookSheetSize(book);
    const fit = Math.min(this.width / width, this.height / height);
    const uniforms: Record<string, UniformValue> = {
      u_size: [this.width, this.height],
      u_scale: [this.width / (width * fit), this.height / (height * fit)],
      u_taps: Math.min(4, Math.max(1, Math.ceil(1 / fit))),
    };
    this.draw(this.program(fragmentSource(SHEET_VIEW), "連番のシートの表示"), view, uniforms, {
      u_src: { texture: sheet.texture, wrap: "clamp", filter: "linear" },
    });
  }

  /** シート全体を収めた、キャンバスの大きさの絵を run に渡す。絵は、run が終わるとプールへ戻る。 */
  private withSheetView<T>(sheet: Target, book: CompiledFlipbook, run: (view: Target) => T): T {
    const view = this.acquire();
    try {
      this.drawSheetView(sheet, book, view);
      return run(view);
    } finally {
      this.release(view);
    }
  }

  /**
   * 連番のコマ from〜to − 1 を、コマの解像度の RGBA（8 ビット、ストレートアルファ）で返す。連番のノードでなければ null。
   * 粒が使うシートから読み出すので、描画に使う絵そのものを確認できる。
   */
  renderFlipbook(id: string, from = 0, to = Number.POSITIVE_INFINITY): Uint8Array[] | null {
    const book = this.graph.flipbooks.get(id);
    if (!book) return null;
    this.assertContextAlive();
    const gl = this.gl;
    const sheet = this.sheet(id);
    const { width, height } = book.canvas;
    const program = this.program(fragmentSource(SHEET_CELL_READOUT), "連番のコマの読み出し");
    const target = this.createTarget(gl.RGBA8, width, height);
    try {
      const cells: Uint8Array[] = [];
      for (let index = Math.max(0, from); index < Math.min(book.cells, to); index++) {
        this.draw(program, target, { u_origin: flipbookCellOrigin(book, index) }, { u_src: { texture: sheet.texture, wrap: "clamp", filter: "nearest" } }, [width, height]);
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        this.assertContextAlive();
        cells.push(pixels);
      }
      return cells;
    } finally {
      this.deleteTarget(target);
    }
  }

  /** 全フレームを順に描く。 */
  renderAll(): Uint8Array[] {
    return Array.from({ length: this.graph.canvas.frames }, (_, frame) => this.renderFrame(frame));
  }

  dispose(): void {
    const gl = this.gl;
    this.dropSheets(new Set());
    this.dropVolumeTargets(new Set());
    this.nodeFrameCache.clear();
    this.nodeCacheBytes = 0;
    this.nodeFingerprints.clear();
    this.imageSignatures.clear();
    this.imageVersions.clear();
    for (const target of [
      ...this.allTargets,
      ...(this.readTarget ? [this.readTarget] : []),
      ...(this.patchTarget ? [this.patchTarget] : []),
      ...(this.thumbnailTarget ? [this.thumbnailTarget] : []),
    ]) {
      gl.deleteFramebuffer(target.framebuffer);
      gl.deleteTexture(target.texture);
    }
    this.allTargets.length = 0;
    this.pool.length = 0;
    this.holdCounts.clear();
    this.readTarget = null;
    this.patchTarget = null;
    this.thumbnailTarget = null;
    for (const lut of this.luts.values()) gl.deleteTexture(lut);
    this.luts.clear();
    for (const tex of this.dataLuts.values()) gl.deleteTexture(tex);
    this.dataLuts.clear();
    this.dataLutSet.clear();
    for (const image of this.images.values()) gl.deleteTexture(image);
    this.images.clear();
    for (const sampler of this.samplers.values()) gl.deleteSampler(sampler);
    this.samplers.clear();
    for (const { program } of this.programs.values()) gl.deleteProgram(program);
    this.programs.clear();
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
    clock: { frame: number; t: number; dt: number; continuing: boolean; last: boolean },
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
          uniforms[`u_${name}Frames`] = file.frames ?? 1;
        } else {
          uniforms[`u_${name}`] = value as UniformValue;
        }
      }
      for (const [name, input] of Object.entries(def.inputs)) {
        textures[`u_${name}`] = { texture: inputs[name]?.texture ?? this.emptyTexture, wrap: input.wrap, filter: input.filter };
      }
      const target = this.acquire();
      try {
        this.draw(this.program(fragmentSource(impl.fragment, uniformDeclarations(def)), label), target, uniforms, textures);
        return target;
      } catch (error) {
        this.pool.push(target);
        throw error;
      }
    }

    if (impl.kind === "render") {
      const gl = this.gl;
      const created: Target[] = [];
      /** ctx.data で作った数値の表。このノードの実行が終わったら消す。 */
      const tables: { texture: WebGLTexture }[] = [];

      // 状態を持つノードは、前のフレームの結果から、このフレームの結果を作る（SPEC 14.2）。
      // 途中のノードを描くときに、出力につながらない、状態を持つノードは、実行されない（plan に入らない）。
      const memory = impl.stateful ? this.memories.get(id) : undefined;
      if (impl.stateful && !memory) throw new RenderError("E_RENDER", `${label}の、前のフレームの結果がありません。`);
      /** このノードが「前の結果」として受け取るもの。 */
      let base: Snapshot = { target: null, state: undefined, history: [], buffers: {} };
      if (memory) {
        if (clock.continuing) {
          // 同じフレームの中の、次の区切り。直前の区切りの結果から続ける。
          base = memory.current;
        } else if (memory.frame === clock.frame) {
          // 同じフレームの描き直し。さっきの結果を捨てて、1 つ前のフレームの結果からやり直す。
          this.unholdSnapshot(memory.current);
          memory.current = { target: null, state: undefined, history: [], buffers: {} };
          base = memory.previous;
        } else {
          // 次のフレームへ進む。2 つ前のフレームの結果は、もう使わない。
          this.unholdSnapshot(memory.previous);
          memory.previous = memory.current;
          memory.current = { target: null, state: undefined, history: [], buffers: {} };
          base = memory.previous;
        }
        memory.frame = clock.frame;
      }
      const maskTarget = impl.maskInput ? (inputs[impl.maskInput] ?? null) : null;
      const maskMode = params.emitMaskMode === 1 ? "edge" : "fill";
      const maskPoints = maskTarget ? this.extractMaskPoints(maskTarget, maskMode) : null;
      const forceTarget = impl.forceInput ? (inputs[impl.forceInput] ?? null) : null;
      const forceField = forceTarget ? this.extractForceField(forceTarget) : null;
      const colliderTarget = impl.colliderInput ? (inputs[impl.colliderInput] ?? null) : null;
      const collider = colliderTarget ? this.extractCollider(colliderTarget) : null;
      const goalTarget = impl.targetInput ? (inputs[impl.targetInput] ?? null) : null;
      const targetPoints = goalTarget ? this.extractMaskPoints(goalTarget) : null;

      let nextState = base.state;
      const { frames, loop } = this.graph.canvas;
      if (impl.advance) {
        // 状態の進め方を、純粋な計算として書いたノード。絵を描く前に進めて、進めた後の状態を渡す。
        // params の内容は定義どおりに作ってある。ノード側の細かい型へは、ここで変換する。
        const step = { params, size: [this.width, this.height], t: clock.t, dt: clock.dt, frames, loop, maskPoints, forceField, collider, targetPoints } as unknown as StepContext;
        nextState = impl.advance(base.state, step);
      }

      const pass = (fragment: string, uniforms: Record<string, UniformValue>, passInputs: Record<string, Tex | PassInput>): Tex => {
        const textures: Record<string, TextureBinding> = {};
        for (const [name, input] of Object.entries(passInputs)) {
          const withOptions = "tex" in input ? input : { tex: input };
          // Tex の実体は、このレンダラが作った Target、ctx.data で作った数値の表、ctx.gradient の LUT。
          const tex = withOptions.tex as unknown as { texture: WebGLTexture };
          // 数値の表は float のテクスチャなので、補間せずに読む（補間には拡張が要る）。
          const table = tables.includes(tex) || this.dataLutSet.has(tex.texture);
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
      const release = (tex: Tex): void => {
        const target = tex as unknown as Target;
        const idx = created.indexOf(target);
        if (idx >= 0) {
          created.splice(idx, 1);
          this.pool.push(target);
        }
      };
      const images: Record<string, { texture: WebGLTexture }> = {};
      for (const [name, paramDef] of Object.entries(def.params)) {
        if (paramDef.kind === "file") images[name] = { texture: this.image(params[name] as FileRef, label) };
      }
      const data = (values: Float32Array, width: number, height: number): Tex => {
        if (values.length !== width * height * 4) {
          throw new RenderError("E_RENDER", `${label}が作った数値の表は、${width}×${height} に対して、値が ${values.length} 個です。`);
        }
        // パレット LUT 等の小型不変データ表は内容ビット列で LRU キャッシュし、毎フレームの再アップロードを避ける。
        if (width * height <= 256) {
          const key = dataLutKey(values, width, height);
          const cached = this.dataLuts.get(key);
          if (cached) {
            this.dataLuts.delete(key);
            this.dataLuts.set(key, cached);
            return { texture: cached } as unknown as Tex;
          }
          if (this.dataLuts.size >= MAX_DATA_LUTS) {
            const oldestKey = this.dataLuts.keys().next().value;
            if (oldestKey !== undefined) {
              const oldestTex = this.dataLuts.get(oldestKey)!;
              gl.deleteTexture(oldestTex);
              this.dataLuts.delete(oldestKey);
              this.dataLutSet.delete(oldestTex);
            }
          }
          const texture = gl.createTexture();
          if (!texture) throw new RenderError("E_WEBGL", `${label}の数値テーブル用テクスチャを作れませんでした。`);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, values);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          this.dataLuts.set(key, texture);
          this.dataLutSet.add(texture);
          return { texture } as unknown as Tex;
        }
        const texture = gl.createTexture();
        if (!texture) throw new RenderError("E_WEBGL", `${label}の数値テーブル用テクスチャを作れませんでした。`);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        // 描画先にはしないので、拡張がなくても RGBA32F で持てる。
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, values);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        const table = { texture };
        tables.push(table);
        return table as unknown as Tex;
      };
      /** 連番をつないだ入力の、シートの並び。 */
      const sheets: Record<string, FlipbookLayout> = {};
      for (const [name, source] of Object.entries(this.graph.nodes[id]!.inputs)) {
        const book = source ? this.graph.flipbooks.get(source) : undefined;
        if (book) sheets[name] = { cells: book.cells, columns: book.columns, rows: book.rows };
      }
      const gradient = (value: Gradient): Tex => ({ texture: this.lut(value) }) as unknown as Tex;
      // params と inputs の内容は定義どおりに作ってある。ノード側の細かい型（タプルなど）へは、ここで変換する。
      const nextBuffers: Record<string, Target> = {};
      const ctx = {
        params,
        inputs,
        sheets,
        images,
        size: [this.width, this.height],
        t: clock.t,
        frame: clock.frame,
        frames,
        loop,
        dt: clock.dt,
        previous: base.target,
        history: base.history,
        buffers: base.buffers,
        setBuffer: (name: string, tex: Tex): void => {
          nextBuffers[name] = tex as unknown as Target;
        },
        maskPoints,
        forceField,
        collider,
        targetPoints,
        state: impl.advance ? nextState : base.state,
        setState: (next: unknown): void => {
          nextState = next;
        },
        pass,
        release,
        data,
        gradient,
      } as unknown as RenderContext;
      let result: Target;
      const kept = new Set<Target>();
      try {
        result = impl.render(ctx) as unknown as Target;
        if (!created.includes(result)) {
          // 入力をそのまま返された場合。入力のテクスチャは別のノードも使うので、コピーを作る。
          const copy = this.acquire();
          created.push(copy);
          this.draw(this.program(fragmentSource(COPY), label), copy, builtins, {
            u_src: { texture: result.texture, wrap: "clamp", filter: "nearest" },
          });
          result = copy;
        }
        // 保持バッファとして渡されたテクスチャが、別のノード入力などの借用物ならコピーを作って所有権を分離する。
        const baseBufferSet = new Set(Object.values(base.buffers));
        kept.add(result);
        for (const [bName, bTarget] of Object.entries(nextBuffers)) {
          if (!created.includes(bTarget) && !baseBufferSet.has(bTarget)) {
            const copy = this.acquire();
            created.push(copy);
            this.draw(this.program(fragmentSource(COPY), `${label}のバッファ保存`), copy, builtins, {
              u_src: { texture: bTarget.texture, wrap: "clamp", filter: "nearest" },
            });
            nextBuffers[bName] = copy;
            kept.add(copy);
          } else {
            kept.add(bTarget);
          }
        }
      } catch (error) {
        // ノードの実装が投げたエラーには、どのノードかが書かれていない。
        throw error instanceof RenderError ? error : new RenderError("E_RENDER", `${label}を描けません。${error instanceof Error ? error.message : String(error)}`);
      } finally {
        for (const target of created) if (!kept.has(target)) this.pool.push(target);
        for (const table of tables) gl.deleteTexture(table.texture);
      }
      if (memory) {
        const maxHist = impl.historyFrames ? Math.max(0, Math.trunc(impl.historyFrames(params))) : 0;
        let nextHistory: (Target | null)[] = base.history;
        if (maxHist > 0 && clock.last) {
          const primaryIn = inputs.in ?? null;
          let inCopy: Target | null = null;
          if (primaryIn) {
            inCopy = this.acquire();
            this.draw(this.program(fragmentSource(COPY), `${label}の履歴保存`), inCopy, builtins, {
              u_src: { texture: primaryIn.texture, wrap: "clamp", filter: "nearest" },
            });
          }
          nextHistory = [inCopy, ...base.history].slice(0, maxHist);
        }
        const nextSnapshot: Snapshot = { target: result, state: nextState, history: nextHistory, buffers: nextBuffers };
        // 先に新しいスナップショットを保持してから古い継続スナップショットを解放し、共有履歴・バッファテクスチャの誤解放を防ぐ。
        this.holdSnapshot(nextSnapshot);
        if (clock.continuing) this.unholdSnapshot(base);
        memory.current = nextSnapshot;
      }
      return result;
    }

    throw new RenderError("E_RENDER", `${label}は、1 つのノードとしては描画できません（出力ノードか、連番のノード）。`);
  }

  private draw(
    program: Program,
    target: Target,
    uniforms: Record<string, UniformValue>,
    textures: Record<string, TextureBinding>,
    size: readonly [number, number] = [this.width, this.height],
    /** 描画先の中で、描く範囲の左上。シートのコマへ書き込むときだけ使う。 */
    origin: readonly [number, number] = [0, 0],
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(origin[0], origin[1], size[0], size[1]);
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
    this.drawCount++;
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
    if (!texture) throw new RenderError("E_WEBGL", `描画先のテクスチャ（${width}×${height}）を作れませんでした。`);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
    // 読み方はサンプラーで決めるが、ミップマップなしで完全なテクスチャにしておく。
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      gl.deleteTexture(texture);
      throw new RenderError("E_WEBGL", `描画先のフレームバッファ（${width}×${height}）を作れませんでした。`);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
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
    if (cached) {
      // LRU 更新（最近使ったプログラムを末尾へ移す）。
      this.programs.delete(fragment);
      this.programs.set(fragment, cached);
      return cached;
    }
    const fragmentShader = this.shader(gl.FRAGMENT_SHADER, fragment, label);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fragmentShader);
      throw new RenderError("E_WEBGL", `${label}のシェーダープログラムを作れませんでした。`);
    }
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
    // 長時間稼働のデーモン・エディタで動的パレットシェーダー等が無制限に増えないよう LRU 上限を設ける。
    const MAX_PROGRAMS = 256;
    if (this.programs.size >= MAX_PROGRAMS) {
      const oldestKey = this.programs.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.programs.get(oldestKey);
        if (oldest) gl.deleteProgram(oldest.program);
        this.programs.delete(oldestKey);
      }
    }
    this.programs.set(fragment, result);
    return result;
  }
}
