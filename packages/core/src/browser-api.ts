// ブラウザ用バンドルが `globalThis.__fxgraph` に公開する関数の型。
// CLI（Node）とバンドル（ブラウザ）の両方がこの型を見る。型だけなので、どちらの環境にも依存しない。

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
  /** WebGL の実装名（SwiftShader など）。 */
  renderer: string;
  /** ノードの出力を RGBA16F で持てているか。false なら RGBA8 で、1.0 を超える値を持てない。 */
  floatTargets: boolean;
}

export interface EncodedLayers {
  front: string;
  back: string | null;
  normal: string | null;
}

/** Node 側で読んだ画像。data は RGBA（8 ビット、ストレートアルファ、行 0 が上端）を base64 にしたもの。 */
export interface EncodedImage {
  width: number;
  height: number;
  data: string;
}

export interface OpenOptions {
  /** 出力ノードの in の代わりに、このノードの出力を描く（`render --node`）。 */
  node?: string;
  /** 一時的にバイパスするノード ID 一覧（`render --disable`）。 */
  disabledNodes?: readonly string[];
  /** グラフが読み込む画像。キーはグラフに書かれたパス。 */
  images?: Record<string, EncodedImage>;
}

export interface BrowserApi {
  /** グラフ（パース済みの JSON）を開き、レンダラを用意する。 */
  open(graph: JsonValue, options?: OpenOptions): BrowserResult<OpenResult>;
  /** 1 フレームを描く。RGBA（8 ビット、ストレートアルファ、行 0 が上端）を base64 にして返す。 */
  renderFrame(frame: number): BrowserResult<string>;
  /** 1 フレームを描き、手前・奥・法線マップ（なければ null）を base64 で返す。 */
  renderLayers(frame: number): BrowserResult<EncodedLayers>;
  /** 指定フレームの特定ノードの出力を base64 RGBA で返す（`--diagnose` 等の中間診断用）。 */
  renderNode(frame: number, nodeId: string): BrowserResult<string | null>;
  /** RGBA バッファ（base64）を WebP バイナリ（base64）へエンコードする。 */
  encodeWebp(rgbaBase64: string, width: number, height: number, quality?: number): BrowserResult<string>;
  close(): void;
}
