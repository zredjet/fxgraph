// トゥイーン、キー、式の動きを、曲線として描くための計算（SPEC 14.1「曲線の表示」。表示だけ）。

import { resolveParams, type CompiledCanvas, type CompiledNode, type FrameTime, type ResolvedValue } from "@fxgraph/core";

/** 正規化時間 t での、式が使える時間。t からフレーム番号を逆算する（フレームの間の時刻も描くので、小数になる）。 */
export function timeOf(t: number, canvas: Pick<CompiledCanvas, "frames" | "loop">): FrameTime {
  const span = canvas.loop ? canvas.frames : Math.max(1, canvas.frames - 1);
  return { t, frame: t * span, frames: canvas.frames };
}

/** あるパラメータの、時刻 t での値。計算できなければ undefined。 */
export function valueAt(node: CompiledNode, name: string, time: FrameTime): ResolvedValue | undefined {
  try {
    return resolveParams(node, time)[name];
  } catch {
    return undefined;
  }
}

export interface CurveData {
  /** 系列ごとの値。number なら 1 本、vec2 なら X と Y の 2 本。各 samples + 1 個。 */
  series: number[][];
  min: number;
  max: number;
}

/** t = 0〜1 を samples 等分して、値を並べる。数値でも vec2 でもなければ null。 */
export function sampleCurve(node: CompiledNode, name: string, canvas: Pick<CompiledCanvas, "frames" | "loop">, samples = 92): CurveData | null {
  const series: number[][] = [];
  for (let i = 0; i <= samples; i++) {
    const value = valueAt(node, name, timeOf(i / samples, canvas));
    const parts = typeof value === "number" ? [value] : Array.isArray(value) && value.every((part) => typeof part === "number") ? (value as number[]) : null;
    if (parts === null || parts.length === 0 || parts.length > 2) return null;
    parts.forEach((part, index) => (series[index] ??= []).push(part));
  }
  const all = series.flat().filter(Number.isFinite);
  if (all.length === 0) return null;
  return { series, min: Math.min(...all), max: Math.max(...all) };
}

/** 曲線を描く枠（SVG の座標）。設計キャンバスの絵と同じ、288×56 の中の 6〜282、6〜50。 */
export const CURVE_BOX = { width: 288, height: 56, left: 6, right: 282, top: 6, bottom: 50 } as const;

export function curveX(t: number): number {
  return CURVE_BOX.left + (CURVE_BOX.right - CURVE_BOX.left) * Math.min(1, Math.max(0, t));
}

/** 値を、枠の中の高さにする。値が動かないとき（min と max が同じ）は、枠の中央。 */
export function curveY(value: number, data: Pick<CurveData, "min" | "max">): number {
  if (!(data.max > data.min)) return (CURVE_BOX.top + CURVE_BOX.bottom) / 2;
  return CURVE_BOX.bottom - ((value - data.min) / (data.max - data.min)) * (CURVE_BOX.bottom - CURVE_BOX.top);
}

/** 系列を、SVG の path の d にする。 */
export function curvePath(values: readonly number[], data: Pick<CurveData, "min" | "max">): string {
  const last = values.length - 1;
  return values.map((value, index) => `${index === 0 ? "M" : "L"} ${round1(curveX(last === 0 ? 0 : index / last))} ${round1(curveY(value, data))}`).join(" ");
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
