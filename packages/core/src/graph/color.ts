import type { Rgba } from "./types";

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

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

/** ストレートアルファをプリマルチプライドにする。内部の色はすべてこの形で持つ（SPEC 5 章）。 */
export function premultiply(color: readonly [number, number, number, number]): Rgba {
  const [r, g, b, a] = color;
  return [r * a, g * a, b * a, a];
}
