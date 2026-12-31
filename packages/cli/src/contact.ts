// コンタクトシートとスプライトシートの合成（SPEC 11 章）。
// Canvas 2D は使わない。フレーム番号も埋め込みのビットマップフォントで描くので、
// 出力はフォント環境によらず、バイト単位で決まる。

import { extrudeRectPixels, sheetCell, type SheetLayout, type TrimmedSheetLayout } from "@fxgraph/core";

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

/** 加算合成用。黒背景へ焼き込み、アルファを 255（不透明）にする。黒（0, 0, 0）は加算しても元の絵を変えない。 */
export function bakeAdditiveFrame(frame: Uint8Array): Uint8Array {
  const out = new Uint8Array(frame.length);
  for (let i = 0; i < frame.length; i += 4) {
    const alpha = frame[i + 3]!;
    out[i] = Math.round((frame[i]! * alpha) / 255);
    out[i + 1] = Math.round((frame[i + 1]! * alpha) / 255);
    out[i + 2] = Math.round((frame[i + 2]! * alpha) / 255);
    out[i + 3] = 255;
  }
  return out;
}

/**
 * スプライトシート。フレームを左から右、上から下へ並べる。空いたコマと余白は透明（additive なら不透明な黒）。
 * フレームは layout.scale 倍に拡大（最近傍）して置く。
 */
export function composeSheet(frames: readonly Uint8Array[], frameWidth: number, frameHeight: number, layout: SheetLayout, premultiplied = false, additive = false): Image {
  const data = new Uint8Array(layout.width * layout.height * 4);
  if (additive) {
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
  }
  frames.forEach((frame, index) => {
    const scaled = scaleFrame(frame, frameWidth, frameHeight, layout.scale);
    const pixels = additive ? bakeAdditiveFrame(scaled) : premultiplied ? premultiplyFrame(scaled) : scaled;
    const [left, top] = sheetCell(layout, index);
    const stride = layout.cellWidth * 4;
    for (let y = 0; y < layout.cellHeight; y++) {
      data.set(pixels.subarray(y * stride, (y + 1) * stride), ((top + y) * layout.width + left) * 4);
    }
    if (layout.extrude && layout.extrude > 0) {
      extrudeRectPixels(data, layout.width, layout.height, left, top, layout.cellWidth, layout.cellHeight, layout.extrude);
    }
  });
  return { width: layout.width, height: layout.height, data };
}

/**
 * トリミング済みスプライトシート。packed.sourceRects の範囲だけをフレームから切り出し、
 * packed.rects の位置へ packed.scale 倍（最近傍）で配置する。
 */
export function composeTrimmedSheet(
  frames: readonly Uint8Array[],
  frameWidth: number,
  frameHeight: number,
  packed: TrimmedSheetLayout,
  premultiplied = false,
  additive = false,
): Image {
  const data = new Uint8Array(packed.width * packed.height * 4);
  if (additive) {
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
  }
  const scale = packed.scale;
  frames.forEach((frame, index) => {
    const converted = additive ? bakeAdditiveFrame(frame) : premultiplied ? premultiplyFrame(frame) : frame;
    const [dstX, dstY] = packed.rects[index]!;
    const [srcXScaled, srcYScaled, wScaled, hScaled] = packed.sourceRects[index]!;
    const srcX = Math.floor(srcXScaled / scale);
    const srcY = Math.floor(srcYScaled / scale);
    const srcW = Math.min(frameWidth - srcX, Math.max(1, Math.floor(wScaled / scale)));
    const srcH = Math.min(frameHeight - srcY, Math.max(1, Math.floor(hScaled / scale)));
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const si = ((srcY + y) * frameWidth + (srcX + x)) * 4;
        const r = converted[si]!;
        const g = converted[si + 1]!;
        const b = converted[si + 2]!;
        const a = converted[si + 3]!;
        for (let dy = 0; dy < scale; dy++) {
          let di = ((dstY + y * scale + dy) * packed.width + (dstX + x * scale)) * 4;
          for (let dx = 0; dx < scale; dx++) {
            data[di] = r;
            data[di + 1] = g;
            data[di + 2] = b;
            data[di + 3] = a;
            di += 4;
          }
        }
      }
    }
    if (packed.extrude && packed.extrude > 0) {
      extrudeRectPixels(data, packed.width, packed.height, dstX, dstY, srcW * scale, srcH * scale, packed.extrude);
    }
  });
  return { width: packed.width, height: packed.height, data };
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

/** ストレートアルファの 2 枚を重ねる（top を bottom の上に載せる）。 */
export function compositeOver(bottom: Uint8Array, top: Uint8Array): Uint8Array {
  const out = new Uint8Array(bottom.length);
  for (let i = 0; i < bottom.length; i += 4) {
    const ta = top[i + 3]! / 255;
    if (ta <= 0) {
      out[i] = bottom[i]!;
      out[i + 1] = bottom[i + 1]!;
      out[i + 2] = bottom[i + 2]!;
      out[i + 3] = bottom[i + 3]!;
      continue;
    }
    if (ta >= 1) {
      out[i] = top[i]!;
      out[i + 1] = top[i + 1]!;
      out[i + 2] = top[i + 2]!;
      out[i + 3] = 255;
      continue;
    }
    const ba = bottom[i + 3]! / 255;
    const oa = ta + ba * (1 - ta);
    if (oa <= 0) continue;
    const inv = 1 / oa;
    out[i] = Math.round((top[i]! * ta + bottom[i]! * ba * (1 - ta)) * inv);
    out[i + 1] = Math.round((top[i + 1]! * ta + bottom[i + 1]! * ba * (1 - ta)) * inv);
    out[i + 2] = Math.round((top[i + 2]! * ta + bottom[i + 2]! * ba * (1 - ta)) * inv);
    out[i + 3] = Math.round(oa * 255);
  }
  return out;
}

/** 線分 (ax, ay)-(bx, by) からの距離（カプセルの符号付き距離に使う）。 */
function sdCapsule(px: number, py: number, ax: number, ay: number, bx: number, by: number, r: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const len2 = bax * bax + bay * bay;
  const h = len2 > 0 ? Math.max(0, Math.min(1, (pax * bax + pay * bay) / len2)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

/**
 * キャラ重ね確認（--ref silhouette）用の、決定的で環境に依らない仮シルエット（RGBA、行 0 が上端）。
 * 足元はキャンバス中央から下へ短辺の 27.5%（正方形なら y = 0.775）、頭頂は y = 0.225 付近。
 */
export function buildSilhouette(width: number, height: number): Image {
  const data = new Uint8Array(width * height * 4);
  const short = Math.min(width, height);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const pxUnit = 1 / Math.max(short, 1);
  const footY = Math.round(cy + 0.275 * short);
  const footHalfW = Math.round(0.18 * short);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = (x + 0.5 - cx) / short;
      const ny = (y + 0.5 - cy) / short;
      const head = Math.hypot(nx, ny + 0.195) - 0.072;
      const neck = sdCapsule(nx, ny, 0, -0.14, 0, -0.09, 0.028);
      const shoulders = sdCapsule(nx, ny, -0.06, -0.088, 0.06, -0.088, 0.044);
      const torso = sdCapsule(nx, ny, 0, -0.08, 0, 0.045, 0.066);
      const armL = sdCapsule(nx, ny, -0.086, -0.085, -0.112, 0.06, 0.025);
      const armR = sdCapsule(nx, ny, 0.086, -0.085, 0.112, 0.06, 0.025);
      const legL = sdCapsule(nx, ny, -0.036, 0.045, -0.052, 0.245, 0.029);
      const legR = sdCapsule(nx, ny, 0.036, 0.045, 0.052, 0.245, 0.029);
      const d = Math.min(head, neck, shoulders, torso, armL, armR, legL, legR);
      const idx = (y * width + x) * 4;
      if (d <= pxUnit * 1.1) {
        // 外周は濃い縁取り、内側は明暗両背景で読める中間スレート（左上をわずかに明るく）。
        const isRim = d > -pxUnit * 1.15;
        if (isRim) {
          data[idx] = 28;
          data[idx + 1] = 34;
          data[idx + 2] = 48;
          data[idx + 3] = 230;
        } else {
          const lit = nx * -0.5 + ny * -0.5 > 0.02 ? 1 : 0;
          data[idx] = lit ? 116 : 92;
          data[idx + 1] = lit ? 129 : 103;
          data[idx + 2] = lit ? 154 : 126;
          data[idx + 3] = 235;
        }
      } else if (y === footY && Math.abs(x - Math.round(cx)) <= footHalfW) {
        // 足元の基準線（魔法陣や床バウンドの高さ合わせ用）。
        data[idx] = 140;
        data[idx + 1] = 152;
        data[idx + 2] = 176;
        data[idx + 3] = 135;
      }
    }
  }
  return { width, height, data };
}

/** 任意の参照画像をキャンバス中央へ収める（キャンバス以下なら等倍中央、超えるなら縦横比を保って縮小）。 */
export function fitReferenceImage(source: Image, width: number, height: number): Image {
  const data = new Uint8Array(width * height * 4);
  const scale = source.width <= width && source.height <= height ? 1 : Math.min(width / source.width, height / source.height);
  const drawW = Math.max(1, Math.round(source.width * scale));
  const drawH = Math.max(1, Math.round(source.height * scale));
  const offsetX = Math.floor((width - drawW) / 2);
  const offsetY = Math.floor((height - drawH) / 2);
  for (let y = 0; y < drawH; y++) {
    const sy = Math.min(source.height - 1, Math.floor((y / drawH) * source.height));
    for (let x = 0; x < drawW; x++) {
      const sx = Math.min(source.width - 1, Math.floor((x / drawW) * source.width));
      const srcIdx = (sy * source.width + sx) * 4;
      const dstIdx = ((offsetY + y) * width + (offsetX + x)) * 4;
      data[dstIdx] = source.data[srcIdx]!;
      data[dstIdx + 1] = source.data[srcIdx + 1]!;
      data[dstIdx + 2] = source.data[srcIdx + 2]!;
      data[dstIdx + 3] = source.data[srcIdx + 3]!;
    }
  }
  return { width, height, data };
}

export interface ContactOptions {
  /** 拡大率（整数）。省略すると自動。 */
  scale?: number;
  /** 背景色（RGB、0〜255）。省略すると市松模様。 */
  background?: readonly [number, number, number];
  /** 市松模様の配色。省略すると暗い配色。明るい背景での見え方は "light" で確認する。 */
  theme?: "dark" | "light";
  /** 奥の層（2 層出力の back）。背景の上、ref と frames の下に重ねる。 */
  backFrames?: readonly Uint8Array[];
  /** キャラ重ね確認用の参照画像（シルエットまたは PNG）。backFrames と frames の間に重ねる。 */
  ref?: Image;
  /** アニメーション参照キャラ（GIF やスプライトシートの各コマ）。指定時はフレーム i に refFrames[i % refFrames.length] を同期重ねする。 */
  refFrames?: readonly Image[];
  /** 基準点（canvas.anchor）の十字マークを各コマへ重ねる（確認用のみ）。 */
  anchor?: readonly [number, number];
  /** フレームイベント（該当コマの右上にイベント名バッジを重ねる。確認用のみ）。 */
  events?: readonly { readonly frame: number; readonly name: string }[];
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
  const staticRefData = options.ref && options.ref.width === frameWidth && options.ref.height === frameHeight ? options.ref.data : null;
  const animatedRefs =
    options.refFrames && options.refFrames.length > 0
      ? options.refFrames.filter((img) => img.width === frameWidth && img.height === frameHeight).map((img) => img.data)
      : null;
  frames.forEach((frame, index) => {
    const refData = animatedRefs && animatedRefs.length > 0 ? animatedRefs[index % animatedRefs.length]! : staticRefData;
    const left = MARGIN + (index % layout.columns) * (cellWidth + GAP);
    const top = MARGIN + Math.floor(index / layout.columns) * (cellHeight + GAP);
    const backFrame = options.backFrames?.[index];

    for (let sy = 0; sy < frameHeight; sy++) {
      for (let sx = 0; sx < frameWidth; sx++) {
        const source = (sy * frameWidth + sx) * 4;
        const light = (Math.floor(sx / CHECKER_SIZE) + Math.floor(sy / CHECKER_SIZE)) % 2 === 1;
        const background = options.background ?? theme.checker[light ? 1 : 0];
        let r = background[0];
        let g = background[1];
        let b = background[2];
        // 重ねる順: 背景 → 奥の層（back）→ 参照キャラ（ref）→ 手前の層（frames）。
        if (backFrame) {
          const ba = backFrame[source + 3]!;
          if (ba > 0) {
            r = Math.round((backFrame[source]! * ba + r * (255 - ba)) / 255);
            g = Math.round((backFrame[source + 1]! * ba + g * (255 - ba)) / 255);
            b = Math.round((backFrame[source + 2]! * ba + b * (255 - ba)) / 255);
          }
        }
        if (refData) {
          const ra = refData[source + 3]!;
          if (ra > 0) {
            r = Math.round((refData[source]! * ra + r * (255 - ra)) / 255);
            g = Math.round((refData[source + 1]! * ra + g * (255 - ra)) / 255);
            b = Math.round((refData[source + 2]! * ra + b * (255 - ra)) / 255);
          }
        }
        const alpha = frame[source + 3]!;
        // ストレートアルファを背景に重ねる。色空間の変換はしない（SPEC 5 章）。
        r = Math.round((frame[source]! * alpha + r * (255 - alpha)) / 255);
        g = Math.round((frame[source + 1]! * alpha + g * (255 - alpha)) / 255);
        b = Math.round((frame[source + 2]! * alpha + b * (255 - alpha)) / 255);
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
    if (options.anchor) {
      drawAnchorCrosshair(data, width, left, top, cellWidth, cellHeight, options.anchor);
    }
    if (options.events && options.events.length > 0) {
      const names = options.events.filter((e) => e.frame === index).map((e) => e.name);
      if (names.length > 0) {
        drawEventBadge(data, width, height, left, top, cellWidth, cellHeight, names.join(","));
      }
    }
  });
  return { width, height, data, layout };
}

/** コマの右上にフレームイベント名のバッジを描く（暗い下地＋鮮やかなアンバー文字）。 */
function drawEventBadge(
  data: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  left: number,
  top: number,
  cellWidth: number,
  cellHeight: number,
  text: string,
): void {
  const k = Math.min(cellWidth, cellHeight) >= 120 ? 2 : 1;
  const pad = k + 1;
  const maxChars = Math.max(1, Math.floor((cellWidth - pad * 2 - 20) / ((GLYPH_WIDTH + 1) * k)));
  const shown = text.length > maxChars ? text.slice(0, maxChars) : text;
  const textW = shown.length * (GLYPH_WIDTH + 1) * k - k;
  const boxW = Math.min(cellWidth, textW + pad * 2);
  const boxH = Math.min(cellHeight, GLYPH_HEIGHT * k + pad * 2);
  const bx = left + Math.max(0, cellWidth - boxW);
  const by = top;
  for (let y = by; y < by + boxH && y < imageHeight; y++) {
    for (let x = bx; x < bx + boxW && x < imageWidth; x++) {
      const target = (y * imageWidth + x) * 4;
      data[target] = 36;
      data[target + 1] = 24;
      data[target + 2] = 10;
    }
  }
  drawAscii(data, imageWidth, imageHeight, bx + pad, by + pad, boxW - pad * 2, shown, k, [255, 208, 92]);
}

/** コマ内に基準点（canvas.anchor）の十字マークを描く（黒縁＋シアン/白で明暗両背景から視認可能）。 */
function drawAnchorCrosshair(
  data: Uint8Array,
  imageWidth: number,
  left: number,
  top: number,
  cellWidth: number,
  cellHeight: number,
  anchor: readonly [number, number],
): void {
  const cx = Math.max(0, Math.min(cellWidth - 1, Math.round(anchor[0] * cellWidth)));
  const cy = Math.max(0, Math.min(cellHeight - 1, Math.round(anchor[1] * cellHeight)));
  const arm = Math.max(5, Math.min(12, Math.round(Math.min(cellWidth, cellHeight) * 0.08)));
  const put = (x: number, y: number, r: number, g: number, b: number): void => {
    if (x < 0 || x >= cellWidth || y < 0 || y >= cellHeight) return;
    const i = ((top + y) * imageWidth + left + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  };
  // 1px 黒縁。
  for (let d = -arm - 1; d <= arm + 1; d++) {
    for (let o = -1; o <= 1; o++) {
      put(cx + d, cy + o, 14, 18, 28);
      put(cx + o, cy + d, 14, 18, 28);
    }
  }
  // 十字の腕（鮮やかなシアン）、中心点（白）。
  for (let d = -arm; d <= arm; d++) {
    put(cx + d, cy, 56, 224, 255);
    put(cx, cy + d, 56, 224, 255);
  }
  put(cx, cy, 255, 255, 255);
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

// ---- スイープ比較シート（--sweep） ----

/** 5×7 ASCII ビットマップフォント。OS やフォント環境に依らずバイト単位で決定的に文字を描く。 */
const ASCII_5X7: Record<string, readonly number[]> = {
  "0": DIGITS[0]!,
  "1": DIGITS[1]!,
  "2": DIGITS[2]!,
  "3": DIGITS[3]!,
  "4": DIGITS[4]!,
  "5": DIGITS[5]!,
  "6": DIGITS[6]!,
  "7": DIGITS[7]!,
  "8": DIGITS[8]!,
  "9": DIGITS[9]!,
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01111],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  J: [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  Q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  V: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
  "=": [0b00000, 0b00000, 0b11111, 0b00000, 0b11111, 0b00000, 0b00000],
  "-": [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
  "_": [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111],
  ".": [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
  ",": [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b01000],
  ":": [0b00000, 0b00100, 0b00100, 0b00000, 0b00100, 0b00100, 0b00000],
  "#": [0b01010, 0b01010, 0b11111, 0b01010, 0b11111, 0b01010, 0b01010],
  "!": [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000, 0b00100],
  "/": [0b00001, 0b00010, 0b00100, 0b00100, 0b01000, 0b10000, 0b00000],
  "+": [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
  "(": [0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b00100, 0b00010],
  ")": [0b01000, 0b00100, 0b00010, 0b00010, 0b00010, 0b00100, 0b01000],
  "%": [0b11001, 0b11010, 0b00100, 0b01000, 0b10110, 0b00110, 0b00000],
  "|": [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  " ": [0, 0, 0, 0, 0, 0, 0],
};

function drawAscii(data: Uint8Array, imageWidth: number, imageHeight: number, left: number, top: number, maxWidth: number, text: string, k: number, color: Rgb): void {
  const upper = text.toUpperCase();
  const step = (GLYPH_WIDTH + 1) * k;
  for (let i = 0; i < upper.length; i++) {
    const gx0 = left + i * step;
    if (gx0 + GLYPH_WIDTH * k > left + maxWidth) break;
    const glyph = ASCII_5X7[upper[i]!] ?? ASCII_5X7[" "]!;
    for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
      const row = glyph[gy]!;
      for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
        if ((row & (1 << (GLYPH_WIDTH - 1 - gx))) === 0) continue;
        for (let dy = 0; dy < k; dy++) {
          const y = top + gy * k + dy;
          if (y < 0 || y >= imageHeight) continue;
          for (let dx = 0; dx < k; dx++) {
            const x = gx0 + gx * k + dx;
            if (x < 0 || x >= imageWidth) continue;
            const target = (y * imageWidth + x) * 4;
            data[target] = color[0];
            data[target + 1] = color[1];
            data[target + 2] = color[2];
          }
        }
      }
    }
  }
}

export interface SweepRow {
  label: string;
  frames: readonly Uint8Array[];
  backFrames?: readonly Uint8Array[];
  /** 端切れしているフレーム番号の集合。 */
  clippedFrames?: ReadonlySet<number>;
  /** 警告コード一覧（ヘッダ帯に表示する）。 */
  warnings: readonly string[];
}

export interface SweepSheetOptions {
  frameWidth: number;
  frameHeight: number;
  /** 各行で並べる代表フレームの番号。 */
  sampleIndices: readonly number[];
  scale?: number;
  background?: readonly [number, number, number];
  theme?: "dark" | "light";
  ref?: Image;
}

/**
 * スイープ比較コンタクトシート。1 行 = 1 パターン、各列 = 代表フレーム。
 * 行の見出しにパラメータ値と警告を出し、端切れフレームには橙の枠を付ける。
 */
export function composeSweepSheet(rows: readonly SweepRow[], options: SweepSheetOptions): Image & { scale: number } {
  const { frameWidth, frameHeight, sampleIndices } = options;
  const cols = Math.max(1, sampleIndices.length);
  const fitW = Math.floor((TARGET_LONG_SIDE - MARGIN * 2 - GAP * (cols - 1)) / (cols * frameWidth));
  const scale = options.scale ?? Math.max(1, Math.min(3, fitW));
  const cellWidth = frameWidth * scale;
  const cellHeight = frameHeight * scale;
  const k = cellWidth >= 140 ? 2 : 1;
  const headerH = GLYPH_HEIGHT * k + 6;
  const rowStride = headerH + cellHeight + GAP;
  const width = MARGIN * 2 + cols * cellWidth + GAP * (cols - 1);
  const height = MARGIN * 2 + Math.max(1, rows.length) * rowStride - GAP;
  const isLight = options.theme === "light";
  const theme = THEMES[isLight ? "light" : "dark"];
  const headerBg: Rgb = isLight ? [128, 131, 139] : [26, 28, 34];
  const textColor: Rgb = isLight ? [255, 255, 255] : [230, 234, 242];
  const warnColor: Rgb = [255, 176, 56];

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = theme.sheet[0];
    data[i * 4 + 1] = theme.sheet[1];
    data[i * 4 + 2] = theme.sheet[2];
    data[i * 4 + 3] = 255;
  }

  const refData = options.ref && options.ref.width === frameWidth && options.ref.height === frameHeight ? options.ref.data : null;

  rows.forEach((row, rowIndex) => {
    const rowTop = MARGIN + rowIndex * rowStride;
    // 見出し帯。
    for (let y = rowTop; y < rowTop + headerH; y++) {
      for (let x = MARGIN; x < width - MARGIN; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = headerBg[0];
        data[idx + 1] = headerBg[1];
        data[idx + 2] = headerBg[2];
      }
    }
    const warnSuffix = row.warnings.length > 0 ? `  ! ${row.warnings.join(" ")}` : "";
    const textY = rowTop + 3;
    drawAscii(data, width, height, MARGIN + 4, textY, width - MARGIN * 2 - 8, row.label, k, textColor);
    if (warnSuffix) {
      const labelPx = row.label.length * (GLYPH_WIDTH + 1) * k;
      drawAscii(data, width, height, MARGIN + 4 + labelPx, textY, width - MARGIN * 2 - 8 - labelPx, warnSuffix, k, warnColor);
    }

    const cellTop = rowTop + headerH;
    sampleIndices.forEach((frameIndex, colIndex) => {
      const left = MARGIN + colIndex * (cellWidth + GAP);
      const frame = row.frames[frameIndex];
      const backFrame = row.backFrames?.[frameIndex];
      for (let sy = 0; sy < frameHeight; sy++) {
        for (let sx = 0; sx < frameWidth; sx++) {
          const source = (sy * frameWidth + sx) * 4;
          const light = (Math.floor(sx / CHECKER_SIZE) + Math.floor(sy / CHECKER_SIZE)) % 2 === 1;
          const background = options.background ?? theme.checker[light ? 1 : 0];
          let r = background[0];
          let g = background[1];
          let b = background[2];
          if (backFrame) {
            const ba = backFrame[source + 3]!;
            if (ba > 0) {
              r = Math.round((backFrame[source]! * ba + r * (255 - ba)) / 255);
              g = Math.round((backFrame[source + 1]! * ba + g * (255 - ba)) / 255);
              b = Math.round((backFrame[source + 2]! * ba + b * (255 - ba)) / 255);
            }
          }
          if (refData) {
            const ra = refData[source + 3]!;
            if (ra > 0) {
              r = Math.round((refData[source]! * ra + r * (255 - ra)) / 255);
              g = Math.round((refData[source + 1]! * ra + g * (255 - ra)) / 255);
              b = Math.round((refData[source + 2]! * ra + b * (255 - ra)) / 255);
            }
          }
          if (frame) {
            const alpha = frame[source + 3]!;
            r = Math.round((frame[source]! * alpha + r * (255 - alpha)) / 255);
            g = Math.round((frame[source + 1]! * alpha + g * (255 - alpha)) / 255);
            b = Math.round((frame[source + 2]! * alpha + b * (255 - alpha)) / 255);
          }
          for (let dy = 0; dy < scale; dy++) {
            let target = ((cellTop + sy * scale + dy) * width + left + sx * scale) * 4;
            for (let dx = 0; dx < scale; dx++) {
              data[target] = r;
              data[target + 1] = g;
              data[target + 2] = b;
              target += 4;
            }
          }
        }
      }
      drawLabel(data, width, left, cellTop, cellWidth, cellHeight, String(frameIndex));
      if (row.clippedFrames?.has(frameIndex)) {
        const bw = Math.max(1, k);
        for (let y = 0; y < cellHeight; y++) {
          for (let x = 0; x < cellWidth; x++) {
            if (x >= bw && x < cellWidth - bw && y >= bw && y < cellHeight - bw) continue;
            const target = ((cellTop + y) * width + left + x) * 4;
            data[target] = warnColor[0];
            data[target + 1] = warnColor[1];
            data[target + 2] = warnColor[2];
          }
        }
      }
    });
  });

  return { width, height, data, scale };
}

// ---- 視覚差分シート（fxgraph diff） ----

export interface FrameDiffStats {
  /** 全画素のプリマルチプライド最大チャネル差の平均（0〜255）。 */
  meanDiff: number;
  /** 最大の画素差（0〜255）。 */
  maxDiff: number;
  /** 差が 2/255 を超える画素の割合（0〜1）。 */
  changedRatio: number;
}

export interface DiffSheetEntry extends FrameDiffStats {
  frame: number;
  before: Uint8Array;
  after: Uint8Array;
}

export interface DiffSheetOptions {
  scale?: number;
  background?: readonly [number, number, number];
  theme?: "dark" | "light";
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** サイズが異なるフレームを比較するため、中央揃えで余白を透明パディングする。 */
export function padFrameCenter(frame: Uint8Array, srcW: number, srcH: number, dstW: number, dstH: number): Uint8Array {
  if (srcW === dstW && srcH === dstH) return frame;
  const out = new Uint8Array(dstW * dstH * 4);
  const ox = Math.floor((dstW - srcW) / 2);
  const oy = Math.floor((dstH - srcH) / 2);
  for (let y = 0; y < srcH; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= dstH) continue;
    const srcStart = y * srcW * 4;
    const dstStart = (dy * dstW + Math.max(0, ox)) * 4;
    const copyX0 = Math.max(0, -ox);
    const copyW = Math.min(srcW - copyX0, dstW - Math.max(0, ox));
    if (copyW <= 0) continue;
    out.set(frame.subarray(srcStart + copyX0 * 4, srcStart + (copyX0 + copyW) * 4), dstStart);
  }
  return out;
}

/** 1 画素のプリマルチプライド最大チャネル差（0〜255）。透明同士は RGB が違っても 0。 */
function pixelDiff(before: Uint8Array, after: Uint8Array, offset: number): number {
  const ba = before[offset + 3]!;
  const aa = after[offset + 3]!;
  const br = (before[offset]! * ba) / 255;
  const bg = (before[offset + 1]! * ba) / 255;
  const bb = (before[offset + 2]! * ba) / 255;
  const ar = (after[offset]! * aa) / 255;
  const ag = (after[offset + 1]! * aa) / 255;
  const ab = (after[offset + 2]! * aa) / 255;
  return Math.max(Math.abs(ar - br), Math.abs(ag - bg), Math.abs(ab - bb), Math.abs(aa - ba));
}

/** 2 フレーム間の差分統計（プリマルチプライド RGBA）。 */
export function frameDiffStats(before: Uint8Array, after: Uint8Array, width: number, height: number): FrameDiffStats {
  const pixels = Math.max(1, width * height);
  let sum = 0;
  let maxDiff = 0;
  let changed = 0;
  for (let i = 0; i < width * height * 4; i += 4) {
    const d = pixelDiff(before, after, i);
    sum += d;
    if (d > maxDiff) maxDiff = d;
    if (d > 2) changed++;
  }
  return {
    meanDiff: round4(sum / pixels),
    maxDiff: Math.round(maxDiff),
    changedRatio: round4(changed / pixels),
  };
}

/** 差の大きさ（0〜1）をヒートマップ色（シアン→黄→赤）へ変換する。 */
function heatmapColor(t: number): Rgb {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped < 0.35) {
    const u = clamped / 0.35;
    return [Math.round(35 + u * 165), Math.round(210 + u * 35), Math.round(255 - u * 195)];
  }
  if (clamped < 0.7) {
    const u = (clamped - 0.35) / 0.35;
    return [Math.round(200 + u * 55), Math.round(245 - u * 115), Math.round(60 - u * 30)];
  }
  const u = (clamped - 0.7) / 0.3;
  return [255, Math.round(130 - u * 90), Math.round(30 + u * 35)];
}

/**
 * 2 つの描画結果を `[BEFORE | AFTER | DIFF]` の 3 列組で並べる視覚差分コンタクトシート。
 * 6 フレーム以下は 1 組/行、7 フレーム以上は 2 組/行で並べる。
 */
export function composeDiffSheet(
  entries: readonly DiffSheetEntry[],
  frameWidth: number,
  frameHeight: number,
  options: DiffSheetOptions = {},
): Image & { scale: number } {
  const tripletCols = entries.length <= 6 ? 1 : 2;
  const tripletRows = Math.max(1, Math.ceil(entries.length / tripletCols));
  const innerGap = 2;
  const groupGap = 10;
  const fitW = Math.floor((TARGET_LONG_SIDE - MARGIN * 2 - groupGap * (tripletCols - 1) - innerGap * 2 * tripletCols) / (tripletCols * 3 * frameWidth));
  const fitH = Math.floor((TARGET_LONG_SIDE - MARGIN * 2 - 40 * tripletRows) / (tripletRows * frameHeight));
  const scale = options.scale ?? Math.max(1, Math.min(4, fitW, fitH));

  const cellW = frameWidth * scale;
  const cellH = frameHeight * scale;
  const groupW = cellW * 3 + innerGap * 2;
  const k = cellW >= 110 ? 2 : 1;
  const colHeaderH = GLYPH_HEIGHT * k + 6;
  const entryHeaderH = GLYPH_HEIGHT * k + 6;
  const rowStride = entryHeaderH + cellH + GAP + 2;

  const width = MARGIN * 2 + tripletCols * groupW + groupGap * (tripletCols - 1);
  const height = MARGIN * 2 + colHeaderH + GAP + tripletRows * rowStride - (GAP + 2);

  const isLight = options.theme === "light";
  const theme = THEMES[isLight ? "light" : "dark"];
  const colHeaderBg: Rgb = isLight ? [112, 116, 125] : [30, 34, 44];
  const entryHeaderBg: Rgb = isLight ? [128, 131, 139] : [24, 26, 32];
  const textColor: Rgb = isLight ? [255, 255, 255] : [230, 234, 242];
  const mutedColor: Rgb = isLight ? [225, 228, 235] : [145, 152, 168];
  const changedColor: Rgb = [255, 196, 72];
  const heatBaseBg: Rgb = isLight ? [28, 30, 38] : [16, 18, 24];

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = theme.sheet[0];
    data[i * 4 + 1] = theme.sheet[1];
    data[i * 4 + 2] = theme.sheet[2];
    data[i * 4 + 3] = 255;
  }

  const fillRect = (x0: number, y0: number, w: number, h: number, color: Rgb): void => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = color[0];
        data[idx + 1] = color[1];
        data[idx + 2] = color[2];
      }
    }
  };

  // 最上段に BEFORE | AFTER | DIFF の列見出しを描く。
  const panelTitles = ["BEFORE", "AFTER", "DIFF"] as const;
  for (let gc = 0; gc < tripletCols; gc++) {
    const gx = MARGIN + gc * (groupW + groupGap);
    fillRect(gx, MARGIN, groupW, colHeaderH, colHeaderBg);
    for (let p = 0; p < 3; p++) {
      const px = gx + p * (cellW + innerGap);
      drawAscii(data, width, height, px + 4, MARGIN + 3, cellW - 8, panelTitles[p]!, k, textColor);
    }
  }

  const paintFrame = (frame: Uint8Array, dstX: number, dstY: number): void => {
    for (let sy = 0; sy < frameHeight; sy++) {
      for (let sx = 0; sx < frameWidth; sx++) {
        const source = (sy * frameWidth + sx) * 4;
        const light = (Math.floor(sx / CHECKER_SIZE) + Math.floor(sy / CHECKER_SIZE)) % 2 === 1;
        const bg = options.background ?? theme.checker[light ? 1 : 0];
        const a = frame[source + 3]!;
        const r = Math.round((frame[source]! * a + bg[0] * (255 - a)) / 255);
        const g = Math.round((frame[source + 1]! * a + bg[1] * (255 - a)) / 255);
        const b = Math.round((frame[source + 2]! * a + bg[2] * (255 - a)) / 255);
        for (let dy = 0; dy < scale; dy++) {
          let target = ((dstY + sy * scale + dy) * width + dstX + sx * scale) * 4;
          for (let dx = 0; dx < scale; dx++) {
            data[target] = r;
            data[target + 1] = g;
            data[target + 2] = b;
            target += 4;
          }
        }
      }
    }
  };

  const paintHeatmap = (before: Uint8Array, after: Uint8Array, dstX: number, dstY: number): void => {
    for (let sy = 0; sy < frameHeight; sy++) {
      for (let sx = 0; sx < frameWidth; sx++) {
        const source = (sy * frameWidth + sx) * 4;
        const d = pixelDiff(before, after, source);
        let r: number;
        let g: number;
        let b: number;
        if (d > 2) {
          const heat = heatmapColor(d / 128);
          r = heat[0];
          g = heat[1];
          b = heat[2];
        } else {
          // 変化のない画素は、位置の手がかりとして After の輝度を暗く残す。
          const aa = after[source + 3]! / 255;
          const lum = ((after[source]! * 0.299 + after[source + 1]! * 0.587 + after[source + 2]! * 0.114) * aa) * 0.28;
          r = Math.min(255, Math.round(heatBaseBg[0] + lum));
          g = Math.min(255, Math.round(heatBaseBg[1] + lum));
          b = Math.min(255, Math.round(heatBaseBg[2] + lum));
        }
        for (let dy = 0; dy < scale; dy++) {
          let target = ((dstY + sy * scale + dy) * width + dstX + sx * scale) * 4;
          for (let dx = 0; dx < scale; dx++) {
            data[target] = r;
            data[target + 1] = g;
            data[target + 2] = b;
            target += 4;
          }
        }
      }
    }
  };

  const bodyTop = MARGIN + colHeaderH + GAP;
  entries.forEach((entry, index) => {
    const gr = Math.floor(index / tripletCols);
    const gc = index % tripletCols;
    const gx = MARGIN + gc * (groupW + groupGap);
    const gy = bodyTop + gr * rowStride;

    fillRect(gx, gy, groupW, entryHeaderH, entryHeaderBg);
    const frameTag = `F${String(entry.frame).padStart(2, "0")}`;
    const pct = `${(entry.changedRatio * 100).toFixed(1)}%`;
    const metrics = entry.maxDiff <= 2 ? "  SAME" : `  MEAN ${entry.meanDiff.toFixed(1)}  CHG ${pct}`;
    drawAscii(data, width, height, gx + 4, gy + 3, groupW - 8, frameTag, k, textColor);
    const tagPx = frameTag.length * (GLYPH_WIDTH + 1) * k;
    drawAscii(data, width, height, gx + 4 + tagPx, gy + 3, groupW - 8 - tagPx, metrics, k, entry.maxDiff <= 2 ? mutedColor : changedColor);

    const cellY = gy + entryHeaderH;
    paintFrame(entry.before, gx, cellY);
    paintFrame(entry.after, gx + cellW + innerGap, cellY);
    paintHeatmap(entry.before, entry.after, gx + (cellW + innerGap) * 2, cellY);
  });

  return { width, height, data, scale };
}

export interface CompareTile {
  label: string;
  sublabel?: string;
  frame: Uint8Array;
  width: number;
  height: number;
  warned?: boolean;
}

export interface CompareGridOptions {
  cellWidth: number;
  cellHeight: number;
  columns?: number;
  scale?: number;
  theme?: "dark" | "light";
  background?: readonly [number, number, number];
}

/**
 * 複数エフェクト・バリアントの代表（ピーク）フレームを均一グリッドへ並べる比較シート（`fxgraph compare`・Wave 19）。
 * 1 セル = 1 グラフ／バリアント。見出しに名前、下帯に解像度・スコア等を表示する。
 */
export function composeCompareGrid(tiles: readonly CompareTile[], options: CompareGridOptions): Image & { scale: number; columns: number; rows: number } {
  const count = Math.max(1, tiles.length);
  const columns = Math.max(1, Math.min(count, options.columns ?? Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / columns);
  const { cellWidth: srcW, cellHeight: srcH } = options;
  const fitW = Math.floor((TARGET_LONG_SIDE - MARGIN * 2 - GAP * (columns - 1)) / (columns * srcW));
  const scale = options.scale ?? Math.max(1, Math.min(2, fitW));
  const cellW = srcW * scale;
  const cellH = srcH * scale;
  const k = cellW >= 180 ? 2 : 1;
  const headerH = GLYPH_HEIGHT * k + 8;
  const footerH = GLYPH_HEIGHT * k + 6;
  const tileH = headerH + cellH + footerH;
  const width = MARGIN * 2 + columns * cellW + GAP * (columns - 1);
  const height = MARGIN * 2 + rows * tileH + GAP * (rows - 1);
  const isLight = options.theme === "light";
  const theme = THEMES[isLight ? "light" : "dark"];

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    data[o] = theme.sheet[0];
    data[o + 1] = theme.sheet[1];
    data[o + 2] = theme.sheet[2];
    data[o + 3] = 255;
  }

  const fillRect = (x0: number, y0: number, rw: number, rh: number, color: Rgb): void => {
    for (let y = y0; y < y0 + rh; y++) {
      if (y < 0 || y >= height) continue;
      for (let x = x0; x < x0 + rw; x++) {
        if (x < 0 || x >= width) continue;
        const o = (y * width + x) * 4;
        data[o] = color[0];
        data[o + 1] = color[1];
        data[o + 2] = color[2];
        data[o + 3] = 255;
      }
    }
  };

  const headBg: Rgb = isLight ? [210, 214, 222] : [26, 30, 40];
  const footBg: Rgb = isLight ? [222, 226, 232] : [20, 24, 33];
  const titleColor: Rgb = isLight ? [24, 28, 36] : [234, 240, 248];
  const subColor: Rgb = isLight ? [76, 84, 98] : [148, 160, 178];
  const warnColor: Rgb = isLight ? [190, 74, 16] : [250, 170, 70];
  const solid = options.background;

  tiles.forEach((tile, idx) => {
    const col = idx % columns;
    const row = Math.floor(idx / columns);
    const x0 = MARGIN + col * (cellW + GAP);
    const y0 = MARGIN + row * (tileH + GAP);

    fillRect(x0, y0, cellW, headerH, headBg);
    drawAscii(data, width, height, x0 + 4, y0 + 4, cellW - 8, tile.label, k, tile.warned ? warnColor : titleColor);

    const frameY = y0 + headerH;
    const fitted = tile.width === srcW && tile.height === srcH ? tile.frame : padFrameCenter(tile.frame, tile.width, tile.height, srcW, srcH);
    for (let sy = 0; sy < srcH; sy++) {
      for (let sx = 0; sx < srcW; sx++) {
        const si = (sy * srcW + sx) * 4;
        const sr = fitted[si]!;
        const sg = fitted[si + 1]!;
        const sb = fitted[si + 2]!;
        const sa = fitted[si + 3]! / 255;
        for (let dy = 0; dy < scale; dy++) {
          const py = frameY + sy * scale + dy;
          for (let dx = 0; dx < scale; dx++) {
            const px = x0 + sx * scale + dx;
            const bg = solid ?? theme.checker[(Math.floor((px - x0) / 8) + Math.floor((py - frameY) / 8)) % 2]!;
            const di = (py * width + px) * 4;
            data[di] = Math.round(sr * sa + bg[0] * (1 - sa));
            data[di + 1] = Math.round(sg * sa + bg[1] * (1 - sa));
            data[di + 2] = Math.round(sb * sa + bg[2] * (1 - sa));
            data[di + 3] = 255;
          }
        }
      }
    }

    fillRect(x0, frameY + cellH, cellW, footerH, footBg);
    if (tile.sublabel) {
      drawAscii(data, width, height, x0 + 4, frameY + cellH + 3, cellW - 8, tile.sublabel, k, tile.warned ? warnColor : subColor);
    }
  });

  return { width, height, data, scale, columns, rows };
}
