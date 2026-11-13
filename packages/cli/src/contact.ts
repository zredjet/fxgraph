// コンタクトシートとスプライトシートの合成（SPEC 11 章）。
// Canvas 2D は使わない。フレーム番号も埋め込みのビットマップフォントで描くので、
// 出力はフォント環境によらず、バイト単位で決まる。

import { sheetCell, type SheetLayout } from "@fxgraph/core";

export interface Image {
  width: number;
  height: number;
  /** RGBA、行 0 が上端。 */
  data: Uint8Array;
}

/** フレームを整数倍に拡大する（最近傍）。 */
export function scaleFrame(frame: Uint8Array, width: number, height: number, scale: number): Uint8Array {
  if (scale === 1) return frame;
  const out = new Uint8Array(width * scale * height * scale * 4);
  const stride = width * scale * 4;
  for (let y = 0; y < height; y++) {
    const rowStart = y * scale * stride;
    for (let x = 0; x < width; x++) {
      const pixel = frame.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
      for (let dx = 0; dx < scale; dx++) out.set(pixel, rowStart + (x * scale + dx) * 4);
    }
    for (let dy = 1; dy < scale; dy++) out.copyWithin(rowStart + dy * stride, rowStart, rowStart + stride);
  }
  return out;
}

/** ストレートアルファを、色にアルファを掛けた形（プリマルチプライド、8 ビット）にする。 */
export function premultiplyFrame(frame: Uint8Array): Uint8Array {
  const out = new Uint8Array(frame.length);
  for (let i = 0; i < frame.length; i += 4) {
    const alpha = frame[i + 3]!;
    out[i] = Math.round((frame[i]! * alpha) / 255);
    out[i + 1] = Math.round((frame[i + 1]! * alpha) / 255);
    out[i + 2] = Math.round((frame[i + 2]! * alpha) / 255);
    out[i + 3] = alpha;
  }
  return out;
}

/**
 * スプライトシート。フレームを左から右、上から下へ並べる。空いたコマと余白は透明。
 * フレームは layout.scale 倍に拡大（最近傍）して置く。
 */
export function composeSheet(frames: readonly Uint8Array[], frameWidth: number, frameHeight: number, layout: SheetLayout, premultiplied = false): Image {
  const data = new Uint8Array(layout.width * layout.height * 4);
  frames.forEach((frame, index) => {
    const scaled = scaleFrame(frame, frameWidth, frameHeight, layout.scale);
    const pixels = premultiplied ? premultiplyFrame(scaled) : scaled;
    const [left, top] = sheetCell(layout, index);
    const stride = layout.cellWidth * 4;
    for (let y = 0; y < layout.cellHeight; y++) {
      data.set(pixels.subarray(y * stride, (y + 1) * stride), ((top + y) * layout.width + left) * 4);
    }
  });
  return { width: layout.width, height: layout.height, data };
}

// ---- コンタクトシート ----

/** 外周の余白と、コマの間隔（px）。 */
const MARGIN = 4;
const GAP = 4;
/** 既定の拡大率は、シートの長辺がこの値以下に収まる最大の整数にする（SPEC 10.2）。 */
const TARGET_LONG_SIDE = 1568;

type Rgb = readonly [number, number, number];
/** 背景の配色。外周と間隔の色、市松模様の 2 色。 */
const THEMES: Record<"dark" | "light", { sheet: Rgb; checker: readonly [Rgb, Rgb] }> = {
  dark: { sheet: [16, 16, 20], checker: [[36, 38, 43], [50, 53, 60]] },
  light: { sheet: [150, 152, 158], checker: [[236, 237, 240], [214, 216, 221]] },
};
/** 市松模様の 1 マス（元の画像の px）。 */
const CHECKER_SIZE = 8;

/** 5×7 の数字。各行は左端が最上位ビット。 */
const DIGITS: readonly (readonly number[])[] = [
  [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  [0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111],
  [0b01110, 0b10001, 0b00001, 0b00110, 0b00001, 0b10001, 0b01110],
  [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
  [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
];
const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;

export interface ContactLayout {
  columns: number;
  rows: number;
  scale: number;
  width: number;
  height: number;
}

/**
 * コンタクトシートの並べ方。列数は常にフレーム数の平方根の切り上げ
 * （スプライトシートの columns には合わせない。正方形に近いほうが大きく表示できる）。
 */
export function contactLayout(frameCount: number, frameWidth: number, frameHeight: number, scale?: number): ContactLayout {
  const columns = Math.ceil(Math.sqrt(frameCount));
  const rows = Math.ceil(frameCount / columns);
  const fit = (cells: number, size: number): number => Math.floor((TARGET_LONG_SIDE - MARGIN * 2 - GAP * (cells - 1)) / (cells * size));
  const chosen = scale ?? Math.max(1, Math.min(fit(columns, frameWidth), fit(rows, frameHeight)));
  return {
    columns,
    rows,
    scale: chosen,
    width: MARGIN * 2 + columns * frameWidth * chosen + GAP * (columns - 1),
    height: MARGIN * 2 + rows * frameHeight * chosen + GAP * (rows - 1),
  };
}

export interface ContactOptions {
  /** 拡大率（整数）。省略すると自動。 */
  scale?: number;
  /** 背景色（RGB、0〜255）。省略すると市松模様。 */
  background?: readonly [number, number, number];
  /** 市松模様の配色。省略すると暗い配色。明るい背景での見え方は "light" で確かめる。 */
  theme?: "dark" | "light";
}

/** 全フレームを格子状に並べ、背景を敷き、各コマの左上にフレーム番号を入れる。拡大は最近傍。 */
export function composeContactSheet(
  frames: readonly Uint8Array[],
  frameWidth: number,
  frameHeight: number,
  options: ContactOptions = {},
): Image & { layout: ContactLayout } {
  const layout = contactLayout(frames.length, frameWidth, frameHeight, options.scale);
  const { scale, width, height } = layout;
  const theme = THEMES[options.theme ?? "dark"];
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = theme.sheet[0];
    data[i * 4 + 1] = theme.sheet[1];
    data[i * 4 + 2] = theme.sheet[2];
    data[i * 4 + 3] = 255;
  }

  const cellWidth = frameWidth * scale;
  const cellHeight = frameHeight * scale;
  frames.forEach((frame, index) => {
    const left = MARGIN + (index % layout.columns) * (cellWidth + GAP);
    const top = MARGIN + Math.floor(index / layout.columns) * (cellHeight + GAP);

    for (let sy = 0; sy < frameHeight; sy++) {
      for (let sx = 0; sx < frameWidth; sx++) {
        const source = (sy * frameWidth + sx) * 4;
        const alpha = frame[source + 3]!;
        const light = (Math.floor(sx / CHECKER_SIZE) + Math.floor(sy / CHECKER_SIZE)) % 2 === 1;
        const background = options.background ?? theme.checker[light ? 1 : 0];
        // ストレートアルファを背景に重ねる。色空間の変換はしない（SPEC 5 章）。
        const r = Math.round((frame[source]! * alpha + background[0] * (255 - alpha)) / 255);
        const g = Math.round((frame[source + 1]! * alpha + background[1] * (255 - alpha)) / 255);
        const b = Math.round((frame[source + 2]! * alpha + background[2] * (255 - alpha)) / 255);
        for (let dy = 0; dy < scale; dy++) {
          let target = ((top + sy * scale + dy) * width + left + sx * scale) * 4;
          for (let dx = 0; dx < scale; dx++) {
            data[target] = r;
            data[target + 1] = g;
            data[target + 2] = b;
            target += 4;
          }
        }
      }
    }

    drawLabel(data, width, left, top, cellWidth, cellHeight, String(index));
  });
  return { width, height, data, layout };
}

/** コマの左上に、暗い下地つきでフレーム番号を描く。コマからはみ出す部分は描かない。 */
function drawLabel(data: Uint8Array, imageWidth: number, left: number, top: number, cellWidth: number, cellHeight: number, text: string): void {
  const k = Math.min(cellWidth, cellHeight) >= 96 ? 2 : 1;
  const pad = k;
  const textWidth = text.length * GLYPH_WIDTH * k + (text.length - 1) * k;
  const boxWidth = Math.min(cellWidth, textWidth + pad * 2);
  const boxHeight = Math.min(cellHeight, GLYPH_HEIGHT * k + pad * 2);

  // 下地。元の色を 30% 残して暗くする。
  for (let y = 0; y < boxHeight; y++) {
    for (let x = 0; x < boxWidth; x++) {
      const target = ((top + y) * imageWidth + left + x) * 4;
      data[target] = Math.round(data[target]! * 0.3);
      data[target + 1] = Math.round(data[target + 1]! * 0.3);
      data[target + 2] = Math.round(data[target + 2]! * 0.3);
    }
  }

  [...text].forEach((char, index) => {
    const glyph = DIGITS[Number(char)];
    if (!glyph) return;
    const glyphLeft = pad + index * (GLYPH_WIDTH + 1) * k;
    for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
      for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
        if ((glyph[gy]! & (1 << (GLYPH_WIDTH - 1 - gx))) === 0) continue;
        for (let dy = 0; dy < k; dy++) {
          for (let dx = 0; dx < k; dx++) {
            const x = glyphLeft + gx * k + dx;
            const y = pad + gy * k + dy;
            if (x >= boxWidth || y >= boxHeight) continue;
            const target = ((top + y) * imageWidth + left + x) * 4;
            data[target] = 255;
            data[target + 1] = 255;
            data[target + 2] = 255;
          }
        }
      }
    }
  });
}
