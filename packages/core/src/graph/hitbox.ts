// フレーム別タイト当たり判定（ヒットボックス）＆エネルギー波形抽出（Wave 16）。
// CLI の --hitboxes 書き出し・コード生成と、エディタのタイムライン波形・判定枠オーバーレイで共有する純粋 TypeScript。

import type { Vec2 } from "./types";

export interface FrameHitbox {
  /** 0 始まりのフレーム番号。 */
  frame: number;
  /** しきい値以上の可視画素が 1 つも無いフレームか。 */
  empty: boolean;
  /** フレーム左上基準のタイト矩形 X（px）。 */
  x: number;
  /** フレーム左上基準のタイト矩形 Y（px）。 */
  y: number;
  /** タイト矩形の幅（px）。 */
  w: number;
  /** タイト矩形の高さ（px）。 */
  h: number;
  /** canvas.anchor 基準の相対左上 X（px、小数 1 桁丸め）。 */
  relX: number;
  /** canvas.anchor 基準の相対左上 Y（px、小数 1 桁丸め）。 */
  relY: number;
  /** アルファ加重重心 X（px）。 */
  cx: number;
  /** アルファ加重重心 Y（px）。 */
  cy: number;
  /** canvas.anchor 基準の相対重心 X（px）。 */
  relCx: number;
  /** canvas.anchor 基準の相対重心 Y（px）。 */
  relCy: number;
  /** しきい値以上の画素面積比（0〜1）。 */
  coverage: number;
  /** フレーム内の最大輝度×アルファ（0〜1）。 */
  peakLuma: number;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/** 1 フレームのストレート RGBA（8bit）からタイト当たり判定矩形・重心・面積・最大輝度を算出する。 */
export function extractFrameHitbox(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  anchor: Vec2,
  frame = 0,
  threshold = 0.2,
): FrameHitbox {
  const alphaMin = Math.max(1, Math.min(255, Math.round(Math.max(0, Math.min(1, threshold)) * 255)));
  const anchorPxX = anchor[0] * width;
  const anchorPxY = anchor[1] * height;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  let peakLuma = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = rowOff + x * 4;
      const a = rgba[i + 3] ?? 0;
      if (a > 0) {
        const luma = ((0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0)) / 255) * (a / 255);
        if (luma > peakLuma) peakLuma = luma;
      }
      if (a < alphaMin) continue;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const w = a / 255;
      sumW += w;
      sumX += (x + 0.5) * w;
      sumY += (y + 0.5) * w;
    }
  }

  const totalPixels = Math.max(1, width * height);
  if (count === 0) {
    return {
      frame,
      empty: true,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      relX: 0,
      relY: 0,
      cx: round1(anchorPxX),
      cy: round1(anchorPxY),
      relCx: 0,
      relCy: 0,
      coverage: 0,
      peakLuma: round4(peakLuma),
    };
  }

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const cx = sumX / Math.max(sumW, 1e-6);
  const cy = sumY / Math.max(sumW, 1e-6);
  return {
    frame,
    empty: false,
    x: minX,
    y: minY,
    w,
    h,
    relX: round1(minX - anchorPxX),
    relY: round1(minY - anchorPxY),
    cx: round1(cx),
    cy: round1(cy),
    relCx: round1(cx - anchorPxX),
    relCy: round1(cy - anchorPxY),
    coverage: round4(count / totalPixels),
    peakLuma: round4(peakLuma),
  };
}

/** 全フレームのヒットボックス・エネルギー波形配列を一括算出する。 */
export function extractAllHitboxes(
  frames: readonly (Uint8Array | Uint8ClampedArray)[],
  width: number,
  height: number,
  anchor: Vec2,
  threshold = 0.2,
): FrameHitbox[] {
  return frames.map((rgba, idx) => extractFrameHitbox(rgba, width, height, anchor, idx, threshold));
}
