// パラメータの値の種類（SPEC 14.1「値の種類の切り替え」）と、種類を変えるときの値の作り方、数値の表示。

import { isAnimatable, parseColor, type JsonValue, type ParamDef, type ParamType, type ResolvedValue } from "@fxgraph/core";

export type ValueKind = "const" | "param" | "tween" | "keys" | "expr";

/** 種類のボタンに出す名前。 */
export const KIND_LABELS: Record<ValueKind, string> = { const: "定数", param: "調整値", tween: "トゥイーン", keys: "キー", expr: "式" };
/** 種類のメニューに出す名前と、ファイルでの書き方の例。 */
export const KIND_MENU: Record<ValueKind, { label: string; hint: string }> = {
  const: { label: "定数", hint: "" },
  param: { label: "調整値につなぐ", hint: '"$名前"' },
  tween: { label: "トゥイーン", hint: "from, to" },
  keys: { label: "キー", hint: "keys" },
  expr: { label: "式", hint: '"radius * 0.75"' },
};

const REFERENCE = /^\$([a-z][a-zA-Z0-9_]*)$/;

/** `"$名前"` だけが書かれていれば、その名前。 */
export function referenceName(value: JsonValue | undefined): string | null {
  return typeof value === "string" ? (REFERENCE.exec(value)?.[1] ?? null) : null;
}

function isObject(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** そのパラメータで選べる種類。選べなければ空（種類のボタンを出さない）。 */
export function kindsFor(def: ParamDef): ValueKind[] {
  const animated: ValueKind[] = isAnimatable(def) ? ["tween", "keys"] : [];
  switch (def.kind) {
    case "number":
    case "color":
      return ["const", "param", ...animated, "expr"];
    case "vec2":
      return ["const", "param", ...animated];
    case "int":
      return ["const", "param", "expr"];
    case "bool":
    case "enum":
    case "gradient":
      return ["const", "param"];
    default:
      return [];
  }
}

/** ファイルに書かれた値の種類。書かれていなければ（既定値）、定数。 */
export function classify(def: ParamDef, raw: JsonValue | undefined): ValueKind {
  if (isObject(raw)) return "keys" in raw ? "keys" : "tween";
  if (typeof raw !== "string") return "const";
  if (referenceName(raw) !== null) return "param";
  if (def.kind === "color") return parseColor(raw) ? "const" : "expr";
  return def.kind === "number" || def.kind === "int" ? "expr" : "const";
}

/** 調整値の型のうち、そのパラメータにつなげるもの（SPEC 3.2。int だけは number の場所にもつなげる）。 */
export function compatibleParamTypes(def: ParamDef): ParamType[] {
  switch (def.kind) {
    case "number":
      return ["number", "int"];
    case "int":
      return ["int"];
    case "bool":
      return ["bool"];
    case "vec2":
      return ["vec2"];
    case "color":
      return ["color"];
    case "enum":
      return ["enum"];
    case "gradient":
      return ["gradient"];
    default:
      return [];
  }
}

/** 小数を 4 桁までに丸める。スライダーや計算の結果を、ファイルに長い小数で書かないため。 */
export function round4(value: number): number {
  return Number(value.toFixed(4));
}

function hex2(value: number): string {
  return Math.round(Math.min(1, Math.max(0, value)) * 255)
    .toString(16)
    .padStart(2, "0");
}

/** プリマルチプライドの RGBA を、ファイルに書く形（`#rrggbb` か `#rrggbbaa`）にする。 */
export function colorToHex(color: readonly number[]): string {
  const alpha = Math.min(1, Math.max(0, color[3] ?? 1));
  const straight = (value: number): number => (alpha > 0 ? value / alpha : 0);
  const rgb = `#${hex2(straight(color[0] ?? 0))}${hex2(straight(color[1] ?? 0))}${hex2(straight(color[2] ?? 0))}`;
  return alpha >= 1 - 0.5 / 255 ? rgb : `${rgb}${hex2(alpha)}`;
}

/** ファイルに書いた色（`#rgb` など）を、CSS で使える `#rrggbbaa` にする。読めなければ null。 */
export function cssColor(text: string): string | null {
  const color = parseColor(text);
  return color ? `#${hex2(color[0])}${hex2(color[1])}${hex2(color[2])}${hex2(color[3])}` : null;
}

/** あるフレームでの値を、定数としてファイルに書く形にする。 */
export function constantOf(def: ParamDef, current: ResolvedValue | undefined): JsonValue {
  switch (def.kind) {
    case "number":
      return typeof current === "number" ? round4(current) : def.default;
    case "int":
      return typeof current === "number" ? Math.round(current) : def.default;
    case "bool":
      return typeof current === "boolean" ? current : def.default;
    case "vec2":
      return Array.isArray(current) && current.length === 2 ? [round4(current[0] as number), round4(current[1] as number)] : [def.default[0], def.default[1]];
    case "color":
      return Array.isArray(current) && current.length === 4 ? colorToHex(current as number[]) : def.default;
    case "enum":
      return typeof current === "number" && def.options[current] !== undefined ? def.options[current]! : def.default;
    case "gradient": {
      if (current && typeof current === "object" && "stops" in current && Array.isArray(current.stops)) {
        return current.stops.map((stop) => [round4(stop.pos), colorToHex(stop.color)]);
      }
      return def.default as JsonValue;
    }
    default:
      return def.default as JsonValue;
  }
}

/**
 * 値の種類を変えたときに、ファイルに書く値。今のフレームでの値（current）を引き継ぐ。
 * 調整値につないでいた値を動きに変えるときは、つないだまま（"$名前"）を開始と終了に入れる。
 */
export function convertValue(def: ParamDef, raw: JsonValue | undefined, to: ValueKind, current: ResolvedValue | undefined): JsonValue {
  const reference = referenceName(raw);
  const constant = constantOf(def, current);
  // 動きの開始、終了、キーに書く値。つないでいた調整値は、そのまま引き継ぐ（vec2 の全体につないだものは、要素に分けられないので数値にする）。
  const seed: JsonValue = reference !== null && def.kind !== "vec2" ? `$${reference}` : constant;
  switch (to) {
    case "const":
      return constant;
    case "tween":
      return { from: seed, to: seed };
    case "keys":
      return { keys: [[0, seed], [1, seed]] };
    case "expr":
      if (typeof raw === "string") return raw;
      if (def.kind === "int") return `${constant} + 0`;
      return def.kind === "color" ? (constant as string) : String(constant);
    case "param":
      // つなぐ先は、呼び出す側が選ぶ。
      return raw ?? constant;
  }
}

/** スライダーの刻み。範囲の広さから決める。 */
export function sliderStep(min: number, max: number, integer: boolean): number {
  if (integer) return 1;
  const range = max - min;
  if (range > 20) return 1;
  if (range > 10) return 0.1;
  if (range >= 0.2) return 0.01;
  return 0.001;
}

/** 刻みに合う小数の桁数。 */
export function decimalsOf(step: number): number {
  return step >= 1 ? 0 : Math.min(4, Math.round(-Math.log10(step)));
}

/** 数値を表示用の文字にする。少なくとも decimals 桁の小数を出し、それより細かい値は 4 桁まで出す。 */
export function formatNumber(value: number, decimals = 0): string {
  const fixed = value.toFixed(decimals);
  return Number(fixed) === round4(value) ? fixed : String(round4(value));
}

/**
 * ノード定義から、スライダーの範囲を決める。値が範囲の外にあれば、値まで広げる。
 * 定義に範囲がなければ、単位から決める（角度は 0〜360、ピクセルは 0〜64）。単位もなければ、0 から、既定値の 2 倍（1 以上）まで。
 */
export function sliderRange(def: { min?: number; max?: number; hardMin?: number; hardMax?: number; unit?: string; default: number }, value: number): [number, number] {
  const fallbackMax = def.unit === "deg" ? 360 : def.unit === "px" ? 64 : 1;
  let min = def.min ?? def.hardMin ?? Math.min(0, def.default * 2);
  let max = def.max ?? def.hardMax ?? Math.max(fallbackMax, def.default * 2);
  if (def.hardMin !== undefined) min = Math.max(min, def.hardMin);
  if (def.hardMax !== undefined) max = Math.min(max, def.hardMax);
  if (Number.isFinite(value)) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return [min, max];
}

/** 欄に入力された文字を数値にする。数値でなければ null。 */
export function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** 数値を書く場所の値（数値か、式の文字列）を、欄に出す文字にする。 */
export function numericText(value: JsonValue | undefined): string {
  return typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
}

/** 欄に入力された文字を、数値を書く場所の値にする。数値として読めれば数値、そうでなければ式の文字列。 */
export function numericValue(text: string): JsonValue {
  return parseNumber(text) ?? text.trim();
}
