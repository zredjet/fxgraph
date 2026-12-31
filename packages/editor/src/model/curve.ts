// トゥイーン、キー、式の動きを、曲線として描くための計算（SPEC 14.1「曲線の表示」）と、
// 曲線の点をドラッグして直すための計算（SPEC 14.3）。

import { EASE_NAMES, ease, isEaseSpec, resolveParams, type CompiledCanvas, type CompiledNode, type EaseName, type EaseSpec, type FrameTime, type JsonObject, type JsonValue, type ResolvedValue } from "@fxgraph/core";
import { colorToHex } from "./values";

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

// ---- ドラッグして直す曲線（SPEC 14.3） ----


/** ドラッグして直す曲線の枠（SVG の座標）。設計キャンバスの絵と同じ。幅は、欄の幅に合わせる（インスペクタでは 288）。 */
export interface PlotBox {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const PLOT_HEIGHT = 140;
/** 低い枠の高さ。vec2 のトゥイーンに使う（設計キャンバスの絵のとおり。目盛りの数字と、フレームの刻みは出さない）。 */
export const PLOT_HEIGHT_COMPACT = 110;

export function plotBox(width: number, compact = false): PlotBox {
  const right = Math.max(9, width - 8);
  return compact ? { width, height: PLOT_HEIGHT_COMPACT, left: 8, right, top: 14, bottom: 94 } : { width, height: PLOT_HEIGHT, left: 8, right, top: 16, bottom: 120 };
}

/**
 * vec2 の、縦の範囲の元になる範囲。vec2 には、スライダーも範囲もない（ノード定義に min、max を書けない）ので、
 * 数値のスライダーで範囲がないときと同じ決め方にする（0 から、既定値の 2 倍か 1 の大きいほう。14.1「画面の実装」）。
 */
export function vec2Range(defaults: readonly number[]): [number, number] {
  return [Math.min(0, ...defaults.map((value) => value * 2)), Math.max(1, ...defaults.map((value) => value * 2))];
}

/** 縦の範囲。 */
export interface ValueRange {
  min: number;
  max: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function plotX(t: number, box: PlotBox): number {
  return box.left + (box.right - box.left) * clamp(t, 0, 1);
}

export function plotY(value: number, range: ValueRange, box: PlotBox): number {
  if (!(range.max > range.min)) return (box.top + box.bottom) / 2;
  return box.bottom - ((value - range.min) / (range.max - range.min)) * (box.bottom - box.top);
}

/** 枠の中の横の位置から、時刻（0〜1）。 */
export function plotTime(x: number, box: PlotBox): number {
  return clamp((x - box.left) / (box.right - box.left), 0, 1);
}

/** 枠の中の縦の位置から、値。枠の外は、範囲の端。 */
export function plotValue(y: number, range: ValueRange, box: PlotBox): number {
  return range.min + clamp((box.bottom - y) / (box.bottom - box.top), 0, 1) * (range.max - range.min);
}

/**
 * 縦の範囲。その値のスライダーの範囲を、曲線が通る値まで広げたもの（SPEC 14.3）。
 * 幅が 0 になるとき（値が 1 つで、範囲も決まらない）は、上下に 0.5 ずつ広げる。
 */
export function plotRange(slider: readonly [number, number], values: readonly number[]): ValueRange {
  const finite = values.filter(Number.isFinite);
  const min = Math.min(slider[0], ...finite);
  const max = Math.max(slider[1], ...finite);
  return max > min ? { min, max } : { min: min - 0.5, max: max + 0.5 };
}

/** t が 0 から 1 へ進む間の、フレームの刻みの数。ループなら frames、そうでなければ frames − 1（4 章）。 */
export function frameSpan(canvas: Pick<CompiledCanvas, "frames" | "loop">): number {
  return canvas.loop ? canvas.frames : Math.max(1, canvas.frames - 1);
}

/**
 * ドラッグした点の時刻を、書く値にする。フレームの時刻に吸いつけて、小数 4 桁に丸める（16 フレームの 6 フレーム目なら 0.3333）。
 * free（Shift を押している間）は、吸いつけずに、小数 3 桁。
 */
export function snapTime(t: number, canvas: Pick<CompiledCanvas, "frames" | "loop">, free = false): number {
  const clamped = clamp(t, 0, 1);
  if (free) return Number(clamped.toFixed(3));
  const span = frameSpan(canvas);
  return Number((Math.round(clamped * span) / span).toFixed(4));
}

/** 時刻が、フレームの時刻（小数 4 桁に丸めたもの）なら、そのフレーム（0 始まり）。そうでなければ null。 */
export function frameAt(t: number, canvas: Pick<CompiledCanvas, "frames" | "loop">): number | null {
  const span = frameSpan(canvas);
  const index = Math.round(t * span);
  return Math.abs(Number((index / span).toFixed(4)) - t) < 1e-9 ? index : null;
}

/** ドラッグした点の値を、書く値にする。刻みに吸いつける。free（Shift）は、吸いつけずに、小数 4 桁。厳密な範囲の外へは出さない。 */
export function snapValue(value: number, step: number, free: boolean, limit: { hardMin?: number; hardMax?: number } = {}): number {
  const decimals = free ? 4 : Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  const snapped = free ? value : Math.round(value / step) * step;
  const limited = clamp(snapped, limit.hardMin ?? -Infinity, limit.hardMax ?? Infinity);
  return Number(limited.toFixed(decimals));
}

/** 曲線を描くための、時刻と、系列ごとの値。数値なら 1 本、vec2 なら X と Y の 2 本。 */
export interface CurveSeries {
  times: number[];
  series: number[][];
}

/**
 * 曲線を描くための、時刻と値の並び。等間隔の時刻に、角になる時刻（キー、始まり、終わり）を追加する。
 * 数値でも vec2 でもなければ null。
 */
export function curveSeries(node: CompiledNode, name: string, canvas: Pick<CompiledCanvas, "frames" | "loop">, corners: readonly number[] = [], samples = 136): CurveSeries | null {
  const wanted = new Set<number>();
  for (let i = 0; i <= samples; i++) wanted.add(i / samples);
  for (const corner of corners) {
    if (!(corner >= 0 && corner <= 1)) continue;
    wanted.add(corner);
    // 値が跳ぶ位置（同じ時刻のキー、step）を、縦の線で描く。
    if (corner > 0) wanted.add(Math.max(0, corner - 1e-6));
  }
  const times = [...wanted].sort((a, b) => a - b);
  const series: number[][] = [];
  for (const t of times) {
    const value = valueAt(node, name, timeOf(t, canvas));
    const parts = typeof value === "number" ? [value] : Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "number") ? (value as number[]) : null;
    if (parts === null || !parts.every(Number.isFinite)) return null;
    parts.forEach((part, index) => (series[index] ??= []).push(part));
  }
  return { times, series };
}

/** 数値の曲線の、時刻と値の並び。数値でなければ null。 */
export function curvePoints(
  node: CompiledNode,
  name: string,
  canvas: Pick<CompiledCanvas, "frames" | "loop">,
  corners: readonly number[] = [],
  samples = 136,
): [number, number][] | null {
  const data = curveSeries(node, name, canvas, corners, samples);
  if (!data || data.series.length !== 1) return null;
  return data.times.map((t, index) => [t, data.series[0]![index]!]);
}

/** 系列の 1 本を、時刻と値の並びにする。 */
export function seriesPoints(data: CurveSeries, index: number): [number, number][] {
  return data.times.map((t, i) => [t, data.series[index]![i]!]);
}

/**
 * 色の動きを、横が時間のバーに描くための、時刻と色（`#rrggbb` か `#rrggbbaa`）の並び。色でなければ null。
 * 角になる時刻（キー、始まり、終わり）を追加するので、色が切り替わる位置が、ぼやけない。
 */
export function colorSamples(node: CompiledNode, name: string, canvas: Pick<CompiledCanvas, "frames" | "loop">, corners: readonly number[] = [], samples = 48): [number, string][] | null {
  const wanted = new Set<number>();
  for (let i = 0; i <= samples; i++) wanted.add(i / samples);
  for (const corner of corners) {
    if (!(corner >= 0 && corner <= 1)) continue;
    wanted.add(corner);
    if (corner > 0) wanted.add(Math.max(0, corner - 1e-6));
  }
  const result: [number, string][] = [];
  for (const t of [...wanted].sort((a, b) => a - b)) {
    const hex = colorHexAt(node, name, t, canvas);
    if (hex === null) return null;
    result.push([t, hex]);
  }
  return result;
}

/** ある時刻の色を、ファイルに書く形（`#rrggbb`。透けていれば `#rrggbbaa`）にする。色でなければ null。 */
export function colorHexAt(node: CompiledNode, name: string, t: number, canvas: Pick<CompiledCanvas, "frames" | "loop">): string | null {
  const value = valueAt(node, name, timeOf(t, canvas));
  return Array.isArray(value) && value.length === 4 && value.every((part) => typeof part === "number") ? colorToHex(value as number[]) : null;
}

export function plotPath(points: readonly (readonly [number, number])[], range: ValueRange, box: PlotBox): string {
  return points.map(([t, value], index) => `${index === 0 ? "M" : "L"} ${round1(plotX(t, box))} ${round1(plotY(value, range, box))}`).join(" ");
}

/** 動きを選ぶメニューの並び。左の列が入り（in）、右の列が出（out）になる（15 種類）。 */
export const EASE_MENU: readonly EaseName[] = [
  "linear",
  "step",
  "inQuad",
  "outQuad",
  "inCubic",
  "outCubic",
  "inExpo",
  "outExpo",
  "inOutQuad",
  "inOutCubic",
  "inBack",
  "outBack",
  "outElastic",
  "outBounce",
  "spring",
];

/** 動きの形を、40×24 の絵にする（メニューに出す）。 */
export function easeIconPath(spec: EaseSpec): string {
  if (spec === "step") return "M 3 21 L 37 21 L 37 3";
  const steps = spec === "linear" ? 1 : 36;
  return Array.from({ length: steps + 1 }, (_, index) => {
    const u = index / steps;
    return `${index === 0 ? "M" : "L"} ${round1(3 + 34 * u)} ${round1(21 - 18 * ease(spec, u))}`;
  }).join(" ");
}

export function isEaseName(value: unknown): value is EaseName {
  return typeof value === "string" && (EASE_NAMES as readonly string[]).includes(value);
}

export function isEaseValue(value: unknown): value is EaseSpec {
  return isEaseSpec(value as JsonValue | undefined);
}

// ---- キーの並びを書き換える ----

/** ファイルに書くキー。[時刻, 値] か [時刻, 値, 動き]。 */
export type RawKey = JsonValue[];

/**
 * キーを動かす。時刻は、隣のキーを追い越せない（隣と同じ時刻までは寄せられる）。
 * times は、今のキーの時刻（式で書いた時刻は、計算した値）。time か value が null なら、そちらは変えない。
 */
export function moveKey(keys: readonly RawKey[], times: readonly number[], index: number, time: number | null, value: JsonValue | null): RawKey[] {
  return keys.map((key, i) => {
    if (i !== index) return key;
    const copy = [...key];
    if (time !== null) copy[0] = clamp(time, times[index - 1] ?? 0, times[index + 1] ?? 1);
    if (value !== null) copy[1] = value;
    return copy;
  });
}

/**
 * キーを追加する。時刻の順になる位置に入れる。動きは、その区間の動き（手前のキーに書いてある動き）を引き継ぐ。
 * 同じ時刻のキーがあれば、追加せずに、そのキーの番号を返す（added が false）。
 */
export function insertKey(keys: readonly RawKey[], times: readonly number[], time: number, value: JsonValue): { keys: RawKey[]; index: number; added: boolean } {
  const same = times.findIndex((other) => Math.abs(other - time) < 1e-9);
  if (same >= 0) return { keys: keys.map((key) => [...key]), index: same, added: false };
  let index = 0;
  while (index < times.length && times[index]! < time) index++;
  const before = keys[index - 1];
  const inherited = before && index < keys.length && before[2] !== undefined && isEaseValue(before[2]) ? [before[2]] : [];
  const next = keys.map((key) => [...key]);
  next.splice(index, 0, [time, value, ...inherited]);
  return { keys: next, index, added: true };
}

// ---- tween と keys を書き換える ----

/** tween と keys のキーの並び。追加するキーは、この順になる位置に入れる。 */
export const TWEEN_ORDER = ["from", "to", "start", "end", "ease"];
export const KEYS_ORDER = ["keys", "ease"];

/** オブジェクトのキーを 1 つ書く。今ないキーは、order の順になる位置に追加する。 */
export function withKey(object: JsonObject, order: readonly string[], key: string, value: JsonValue): JsonObject {
  if (Object.hasOwn(object, key)) return { ...object, [key]: value };
  const result: JsonObject = {};
  let placed = false;
  for (const [existing, current] of Object.entries(object)) {
    if (!placed && order.indexOf(existing) > order.indexOf(key)) {
      result[key] = value;
      placed = true;
    }
    result[existing] = current;
  }
  if (!placed) result[key] = value;
  return result;
}

/**
 * tween のキーを 1 つ書く。書かれていないキーに、既定値と同じ値を書くだけなら、何も書かない
 * （`start` と `end` の既定は 0 と 1、`ease` の既定は linear）。
 */
export function withTweenKey(object: JsonObject, key: string, value: JsonValue, fallback?: JsonValue): JsonObject {
  if (!Object.hasOwn(object, key) && value === fallback) return object;
  return withKey(object, TWEEN_ORDER, key, value);
}
