// グラデーションのバーを、ドラッグして直すための計算（SPEC 14.3）。

import type { GradientStop, JsonValue } from "@fxgraph/core";
import { colorToHex, round4 } from "./values";

/** ファイルに書いた 1 色。pos は、色だけを並べた書き方（等間隔）なら、計算した位置。 */
export interface StopView {
  pos: JsonValue;
  color: JsonValue;
}

export interface GradientView {
  /** `[位置, 色]` の書き方か。false なら、色だけを並べた書き方（等間隔）。 */
  paired: boolean;
  stops: StopView[];
}

export function readGradient(source: readonly JsonValue[]): GradientView {
  const paired = source.length > 0 && source.every((stop) => Array.isArray(stop));
  const stops = source.map((stop, index) =>
    Array.isArray(stop) ? { pos: stop[0] ?? 0, color: stop[1] ?? "" } : { pos: source.length > 1 ? round4(index / (source.length - 1)) : 0, color: stop },
  );
  return { paired, stops };
}

/** `[位置, 色]` の書き方にする。 */
export function toPairs(stops: readonly StopView[]): JsonValue[][] {
  return stops.map((stop) => [stop.pos, stop.color]);
}

/** 色の種類。色の値か、調整値（`"$名前"`）か、色の式か。 */
export function colorKind(color: JsonValue): "value" | "param" | "expr" {
  if (typeof color !== "string") return "value";
  if (/^\$[a-z][a-zA-Z0-9_]*$/.test(color)) return "param";
  return color.startsWith("#") ? "value" : "expr";
}

/** ある位置の色（プリマルチプライド）。規則は、core の gradientLut と同じ（3.1）。 */
export function gradientAt(stops: readonly GradientStop[], pos: number): readonly number[] {
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return [0, 0, 0, 0];
  if (pos <= first.pos) return first.color;
  if (pos >= last.pos) return last.color;
  let index = 0;
  for (let k = 0; k < stops.length; k++) {
    if (stops[k]!.pos <= pos) index = k;
  }
  const a = stops[index]!;
  const b = stops[index + 1]!;
  const u = (pos - a.pos) / (b.pos - a.pos);
  return a.color.map((value, channel) => value + (b.color[channel]! - value) * u);
}

/** ある位置の色を、ファイルに書く形（`#rrggbb`。透けていれば `#rrggbbaa`）にする。 */
export function gradientHexAt(stops: readonly GradientStop[], pos: number): string {
  return colorToHex(gradientAt(stops, pos));
}

/**
 * 色を動かす。位置は、隣の色を追い越せない（隣と同じ位置までは寄せられる）。`[位置, 色]` の書き方で返す。
 * positions は、今の色の位置（計算した値）。
 */
export function moveStop(stops: readonly StopView[], positions: readonly number[], index: number, pos: number): JsonValue[][] {
  const limited = Math.min(positions[index + 1] ?? 1, Math.max(positions[index - 1] ?? 0, pos));
  return stops.map((stop, i) => [i === index ? limited : stop.pos, stop.color]);
}

/** 色を追加する。位置の順になる位置に入れる。`[位置, 色]` の書き方で返す。 */
export function insertStop(stops: readonly StopView[], positions: readonly number[], pos: number, color: string): { stops: JsonValue[][]; index: number } {
  let index = 0;
  while (index < positions.length && positions[index]! <= pos) index++;
  const next = toPairs(stops);
  next.splice(index, 0, [pos, color]);
  return { stops: next, index };
}

/**
 * 色を消す。残りの色の位置は変えない。色だけを並べた書き方（等間隔）は、消した後も等間隔になるときだけ、そのまま。
 * そうでなければ、`[位置, 色]` の書き方に直す。
 */
export function removeStop(view: GradientView, index: number): JsonValue[] {
  const rest = view.stops.filter((_, i) => i !== index);
  const even = !view.paired && rest.every((stop, i) => typeof stop.pos === "number" && Math.abs(stop.pos - (rest.length > 1 ? i / (rest.length - 1) : 0)) < 1e-6);
  return even ? rest.map((stop) => stop.color) : rest.map((stop) => [stop.pos, stop.color]);
}
