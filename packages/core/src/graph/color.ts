import type { Rgba } from "./types";

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** 色の値の書式。エラーメッセージに並べて示す（SPEC 10.1）。 */
export const COLOR_FORMATS = '"#rgb"、"#rgba"、"#rrggbb"、"#rrggbbaa"';

/** 色の名前で書かれたときに示す書き方。CSS の色名は使えない。 */
export const NAMED_COLORS: Record<string, string> = { transparent: "#00000000", white: "#ffffff", black: "#000000" };

/**
 * `#rgb`、`#rgba`、`#rrggbb`、`#rrggbbaa` を読む。
 * 返すのはファイルに書かれたままの sRGB、ストレートアルファ（各 0〜1）。読めなければ null。
 */
export function parseColor(text: string): [number, number, number, number] | null {
  if (!HEX.test(text)) return null;
  const hex = text.slice(1);
  const short = hex.length <= 4;
  const channel = (index: number): number => {
    if (short) {
      const digit = hex[index];
      return digit === undefined ? 1 : parseInt(digit + digit, 16) / 255;
    }
    const pair = hex.slice(index * 2, index * 2 + 2);
    return pair === "" ? 1 : parseInt(pair, 16) / 255;
  };
  return [channel(0), channel(1), channel(2), channel(3)];
}

/** GLSL の mod。x − y × floor(x ÷ y)。負の x でも 0 以上 y 未満になる。 */
function mod(x: number, y: number): number {
  return x - y * Math.floor(x / y);
}

/**
 * RGB（ストレートアルファ。各 0〜1）を、色相（0〜1。1 で 1 周）、彩度、明度にする。
 * ノードの color.hsv（nodes/color/hsv.ts）の rgbToHsv と同じ式。色の式の hue、saturate が使う（SPEC 3.6）。
 * 同じ色に同じ値を掛けたら、ノードと同じ結果になるように、式をそろえてある。変えるときは、両方を直す。
 */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const delta = high - low;
  let h = 0;
  if (delta > 0) {
    if (high === r) h = mod((g - b) / delta, 6);
    else if (high === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
  }
  return [h / 6, high > 0 ? delta / high : 0, high];
}

/** 色相（0〜1）、彩度、明度を RGB にする。ノードの color.hsv の hsvToRgb と同じ式。 */
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const channel = (n: number): number => {
    const k = mod(n + h * 6, 6);
    return v - v * s * Math.min(1, Math.max(0, Math.min(k, 4 - k)));
  };
  return [channel(5), channel(3), channel(1)];
}

/** 色相（0〜1）、彩度（0〜1）、明度（0〜1）の HSL をストレート RGB にする。色の式の hsl() が使う。 */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const h1 = mod(h, 1);
  const s1 = Math.min(1, Math.max(0, s));
  const l1 = Math.min(1, Math.max(0, l));
  const a = s1 * Math.min(l1, 1 - l1);
  const channel = (n: number): number => {
    const k = mod(n + h1 * 12, 12);
    return l1 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

/** ストレートアルファをプリマルチプライドにする。内部の色はすべてこの形で持つ（SPEC 5 章）。 */
export function premultiply(color: readonly [number, number, number, number]): Rgba {
  const [r, g, b, a] = color;
  return [r * a, g * a, b * a, a];
}
