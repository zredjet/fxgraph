// ブラウザ用バンドルが `globalThis.__fxgraph` に公開する関数の型。
// CLI（Node）とバンドル（ブラウザ）の両方がこの型を見る。型だけなので、どちらの環境にも依存しない。

import type { ClippedSlices } from "./graph/stats";
import type { JsonValue } from "./graph/types";

/** ページの中で起きた失敗を、コード付きで Node 側へ返すための形。 */
export type BrowserResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

export interface OpenResult {
  width: number;
  height: number;
  frames: number;
  /** 奥の層（output.*.back）があるか。 */
  hasBack: boolean;
  /** 同期法線マップ層（output.*.normal）があるか。 */
  hasNormal: boolean;
  /** 同期モーションベクター層（output.*.flow）があるか。 */
  hasFlow: boolean;
  /** 同期発光マップ層（output.*.emissive）があるか。 */
  hasEmissive: boolean;
  /** WebGL の実装名（SwiftShader など）。 */
  renderer: string;
  /** ノードの出力を RGBA16F で持てているか。false なら RGBA8 で、1.0 を超える値を持てない。 */
  floatTargets: boolean;
}

export interface EncodedLayers {
  front: string;
  back: string | null;
  normal: string | null;
  flow: string | null;
  emissive: string | null;
}

/** WebP 単体フレーム（ブラウザ側で createImageBitmap デコードする用）。 */
export interface EncodedWebpFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  blend: boolean;
  dispose: boolean;
  /** 単体 WebP バイナリ（base64）。 */
  data: string;
}

/** Node 側で読んだ画像。data は RGBA（8 ビット、ストレートアルファ、行 0 が上端）を base64 にしたもの。 */
export interface EncodedImage {
  width: number;
  height: number;
  data: string;
  /** アニメーション画像（GIF / APNG / WebP）の場合のデコード済みフレーム数。省略時は 1。 */
  frames?: number;
  /** WebP 読み込み時の未展開フレーム列（ブラウザ側でストリップ RGBA8 へ展開する）。 */
  webpFrames?: readonly EncodedWebpFrame[];
}

export interface OpenOptions {
  /** 出力ノードの in の代わりに、このノードの出力を描く（`render --node`）。 */
  node?: string;
  /** 一時的にバイパスするノード ID 一覧（`render --disable`）。 */
  disabledNodes?: readonly string[];
  /** グラフが読み込む画像。キーはグラフに書かれたパス。 */
  images?: Record<string, EncodedImage>;
  /** true のとき同一キャンバス寸法での再 open 時に上流ノード差分キャッシュ・未変更状態メモリを保持する（evolve / --sweep 等用）。省略時は状態を破棄して新規評価する。 */
  keepCache?: boolean;
}

export type RenderLayerName = "front" | "back" | "normal" | "flow" | "emissive";

export interface RenderAllLayersOptions {
  /** 開始フレーム（既定 0、含む）。大容量グラフの分割バッチ転送用。 */
  startFrame?: number;
  /** 終了フレーム（既定 frames、含まない）。 */
  endFrame?: number;
  /** 転送する層の一覧。省略時はグラフが持つ全層を返す。 */
  layers?: readonly RenderLayerName[];
}

export interface BrowserCacheStats {
  hits: number;
  misses: number;
  entries: number;
  bytes: number;
  maxBytes: number;
  programCount: number;
  heldTargets: number;
  poolSize: number;
  totalTargets: number;
  sheets: number;
  sheetDraws: number;
}

export interface ShaderVerifyUniform {
  name: string;
  type: "float" | "int" | "bool" | "vec2" | "vec4";
  value: number | boolean | readonly number[];
}

export interface ShaderVerifyRequest {
  target: "glsl" | "pixi" | "wgsl";
  code: string;
  width: number;
  height: number;
  frames: number;
  fps: number;
  loop: boolean;
  sampleFrames: readonly number[];
  uniforms: readonly ShaderVerifyUniform[];
  textures?: Record<string, EncodedImage>;
  /** PixiJS v8 プール RenderTexture 検証用の実バックテクスチャ寸法（省略時は [width, height]）。 */
  pixiInputSize?: readonly [number, number];
}

export interface ShaderVerifyResponse {
  compiled: boolean;
  compileLog: string;
  renderedFrames?: readonly string[];
  gpuChecked?: boolean;
}

export interface BrowserApi {
  /** グラフ（パース済みの JSON）を開き、レンダラを用意する。 */
  open(graph: JsonValue, options?: OpenOptions): Promise<BrowserResult<OpenResult>> | BrowserResult<OpenResult>;
  /** 1 フレームを描く。RGBA（8 ビット、ストレートアルファ、行 0 が上端）を base64 にして返す。 */
  renderFrame(frame: number): BrowserResult<string>;
  /** 1 フレームを描き、手前・奥・法線マップ・フローマップ（なければ null）を base64 で返す。 */
  renderLayers(frame: number): BrowserResult<EncodedLayers>;
  /** 指定フレーム範囲・指定層を一括描画し、各層の連結バッファを 1 回の IPC 往復で返す。 */
  renderAllLayers(options?: RenderAllLayersOptions): BrowserResult<{ front: string; back: string | null; normal: string | null; flow: string | null; emissive: string | null }>;
  /** 指定フレームの特定ノードの出力を base64 RGBA で返す（`--diagnose` 等の中間診断用）。 */
  renderNode(frame: number, nodeId: string): BrowserResult<string | null>;
  /** 連番のノードのコマ from〜to − 1 を、コマの解像度の RGBA をつなげた base64 で返す。連番のノードでなければ null（SPEC 14.7）。 */
  renderFlipbook(nodeId: string, from: number, to: number): BrowserResult<string | null>;
  /** 立体のノード（image.volume）の、frame の時刻の断面を下から順に、RGBA をつなげた base64 で返す。R が濃さ、G が発光。立体のノードでなければ null（SPEC 14.8）。 */
  renderSlices(nodeId: string, frame: number): BrowserResult<string | null>;
  /** 描画に使う立体の、絵が断面の端に達しているフレームと断面（W_SLICE_CLIPPED）。全フレームを描いた後に呼べば、描き直さない。 */
  clippedSlices(): BrowserResult<ClippedSlices[]>;
  /** RGBA バッファ（base64）を WebP バイナリ（base64）へエンコードする。 */
  encodeWebp(rgbaBase64: string, width: number, height: number, quality?: number): BrowserResult<string>;
  /** compile-shader で生成された GLSL / PixiJS / WGSL シェーダをブラウザ内で実コンパイル・実描画検証する。 */
  verifyShader(req: ShaderVerifyRequest): Promise<BrowserResult<ShaderVerifyResponse>>;
  /** ノード単位差分キャッシュおよびコンパイル済みシェーダー数の統計を返す（テスト・診断用）。 */
  cacheStats(): BrowserCacheStats | null;
  /** ノード単位差分キャッシュの有効／無効と上限バイト数を設定する（テスト用）。 */
  configureCache(options: { enabled?: boolean; maxBytes?: number; clear?: boolean }): void;
  /** コンパイル済みシェーダーを保持したまま、直前のグラフ状態・画像リソースだけを解放する（常駐ワーカー再利用用）。 */
  reset(): void;
  close(): void;
}
