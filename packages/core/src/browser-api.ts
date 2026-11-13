// ブラウザ用バンドルが `globalThis.__fxgraph` に公開する関数の型。
// CLI（Node）とバンドル（ブラウザ）の両方がこの型を見る。型だけなので、どちらの環境にも依存しない。

import type { JsonValue } from "./graph/types";

/** ページの中で起きた失敗を、コード付きで Node 側へ返すための形。 */
export type BrowserResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

export interface OpenResult {
  width: number;
  height: number;
  frames: number;
  /** WebGL の実装名（SwiftShader など）。 */
  renderer: string;
  /** ノードの出力を RGBA16F で持てているか。false なら RGBA8 で、1.0 を超える値を持てない。 */
  floatTargets: boolean;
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
  /** グラフが読み込む画像。キーはグラフに書かれたパス。 */
  images?: Record<string, EncodedImage>;
}

export interface BrowserApi {
  /** グラフ（パース済みの JSON）を開き、レンダラを用意する。 */
  open(graph: JsonValue, options?: OpenOptions): BrowserResult<OpenResult>;
  /** 1 フレームを描く。RGBA（8 ビット、ストレートアルファ、行 0 が上端）を base64 にして返す。 */
  renderFrame(frame: number): BrowserResult<string>;
  close(): void;
}
