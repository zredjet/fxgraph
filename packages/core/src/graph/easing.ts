import { EASE_NAMES, type CubicBezierEase, type EaseName, type EaseSpec, type JsonValue } from "./types";

const BACK_C1 = 1.70158;
const BACK_C3 = BACK_C1 + 1;

function outBounce(u: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (u < 1 / d1) return n1 * u * u;
  if (u < 2 / d1) {
    const x = u - 1.5 / d1;
    return n1 * x * x + 0.75;
  }
  if (u < 2.5 / d1) {
    const x = u - 2.25 / d1;
    return n1 * x * x + 0.9375;
  }
  const x = u - 2.625 / d1;
  return n1 * x * x + 0.984375;
}

/** 減衰ばね（0 で 0、1 で 1 に正規化。素早く立ち上がって 1 回心地よく弾み収束する）。 */
function springEase(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const raw = (x: number): number => 1 - Math.exp(-6.5 * x) * Math.cos(x * Math.PI * 2.5);
  return raw(u) / raw(1);
}

/**
 * CSS `cubic-bezier(x1, y1, x2, y2)` 互換の 3 次ベジェイージング（完全決定的・倍精度）。
 * x(s) = u となるパラメータ s をニュートン法＋二分法フォールバックで解いて y(s) を返す。
 */
export function cubicBezierEase(x1: number, y1: number, x2: number, y2: number, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (x1 === y1 && x2 === y2) return u;
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const sampleX = (s: number): number => ((ax * s + bx) * s + cx) * s;
  const sampleDerivX = (s: number): number => (3 * ax * s + 2 * bx) * s + cx;

  let s = u;
  for (let i = 0; i < 8; i++) {
    const err = sampleX(s) - u;
    if (Math.abs(err) < 1e-7) break;
    const dx = sampleDerivX(s);
    if (Math.abs(dx) < 1e-6) break;
    s -= err / dx;
  }
  if (!(s >= 0 && s <= 1) || Math.abs(sampleX(s) - u) > 1e-6) {
    let lo = 0;
    let hi = 1;
    s = u;
    for (let i = 0; i < 24; i++) {
      const x = sampleX(s);
      if (Math.abs(x - u) < 1e-7) break;
      if (x < u) lo = s;
      else hi = s;
      s = (lo + hi) * 0.5;
    }
  }
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  return ((ay * s + by) * s + cy) * s;
}

/** 値が 3 次ベジェ曲線イージング `[x1, y1, x2, y2]` として有効か。 */
export function isCubicBezierEase(value: JsonValue | EaseSpec | undefined): value is CubicBezierEase {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [x1, y1, x2, y2] = value as unknown[];
  return (
    typeof x1 === "number" &&
    typeof y1 === "number" &&
    typeof x2 === "number" &&
    typeof y2 === "number" &&
    Number.isFinite(x1) &&
    Number.isFinite(y1) &&
    Number.isFinite(x2) &&
    Number.isFinite(y2) &&
    x1 >= 0 &&
    x1 <= 1 &&
    x2 >= 0 &&
    x2 <= 1 &&
    y1 >= -3 &&
    y1 <= 4 &&
    y2 >= -3 &&
    y2 <= 4
  );
}

/** 値が有効な EaseSpec（名前付き、または `[x1, y1, x2, y2]`）か。 */
export function isEaseSpec(value: JsonValue | EaseSpec | undefined): value is EaseSpec {
  if (typeof value === "string") return (EASE_NAMES as readonly string[]).includes(value);
  return isCubicBezierEase(value);
}

/** イージング指定の表示用ラベル。 */
export function formatEaseSpec(spec: EaseSpec): string {
  if (typeof spec === "string") return spec;
  return `bezier(${spec.map((n) => Number(n.toFixed(2))).join(", ")})`;
}

/**
 * イージング。u は 0〜1。どれも 0 で 0、1 で 1 を返す。
 * inBack、outBack、outElastic、spring、カスタムベジェは途中で 0〜1 の外へはみ出すことがある。
 */
export function ease(spec: EaseSpec, u: number): number {
  if (Array.isArray(spec)) return cubicBezierEase(spec[0], spec[1], spec[2], spec[3], u);
  switch (spec as EaseName) {
    case "linear":
      return u;
    case "inQuad":
      return u * u;
    case "outQuad":
      return 1 - (1 - u) * (1 - u);
    case "inOutQuad":
      return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
    case "inCubic":
      return u * u * u;
    case "outCubic":
      return 1 - (1 - u) ** 3;
    case "inOutCubic":
      return u < 0.5 ? 4 * u * u * u : 1 - 4 * (1 - u) ** 3;
    case "inExpo":
      return u <= 0 ? 0 : 2 ** (10 * u - 10);
    case "outExpo":
      return u >= 1 ? 1 : 1 - 2 ** (-10 * u);
    case "inBack":
      return u <= 0 ? 0 : u >= 1 ? 1 : BACK_C3 * u * u * u - BACK_C1 * u * u;
    case "outBack":
      return u <= 0 ? 0 : u >= 1 ? 1 : 1 + BACK_C3 * (u - 1) ** 3 + BACK_C1 * (u - 1) ** 2;
    case "outElastic":
      return u <= 0 ? 0 : u >= 1 ? 1 : 2 ** (-10 * u) * Math.sin(((u * 10 - 0.75) * (2 * Math.PI)) / 3) + 1;
    case "outBounce":
      return u <= 0 ? 0 : u >= 1 ? 1 : outBounce(u);
    case "spring":
      return springEase(u);
    case "step":
      return u < 1 ? 0 : 1;
  }
}
