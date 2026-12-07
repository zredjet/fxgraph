// スプライトシートの並べ方（SPEC 8.1 output.spritesheet、11 章）。検証と CLI の両方が使う。

import type { ResolvedValue } from "./types";

/** スプライトシートの長辺の上限（px）。これを超えるグラフは検証で止める。 */
export const MAX_SHEET_SIZE = 8192;

/** アトラス詰め方アルゴリズム。既定は shelf（従来の棚詰め）、maxrects は高密度ビンパッキング。 */
export type SheetPacker = "shelf" | "maxrects";

export interface SheetOptions {
  /** 列数。0 は自動（フレーム数の平方根の切り上げ）。 */
  columns: number;
  /** フレームの間の余白（px）。拡大しない。 */
  padding: number;
  /** 外周の余白（px）。拡大しない。 */
  margin: number;
  /** 各コマの端ピクセルを外周へ複製する幅（px）。拡大しない。0 で無効。 */
  extrude: number;
  /** フレームを整数倍に拡大する倍率。 */
  scale: number;
  /** シートの幅と高さを、それぞれ 2 のべき乗に切り上げる。 */
  powerOfTwo: boolean;
  /** トリム時の詰め方（shelf または maxrects）。 */
  packer: SheetPacker;
}

export interface SheetLayout {
  columns: number;
  rows: number;
  /** シート全体の大きさ（px）。 */
  width: number;
  height: number;
  /** シートの中での 1 フレームの大きさ（px）。拡大後（extrude は含まない）。 */
  cellWidth: number;
  cellHeight: number;
  padding: number;
  margin: number;
  extrude?: number;
  scale: number;
}

const DEFAULTS: SheetOptions = { columns: 0, padding: 0, margin: 0, extrude: 0, scale: 1, powerOfTwo: false, packer: "shelf" };

function nextPowerOfTwo(value: number): number {
  let result = 1;
  while (result < value) result *= 2;
  return result;
}

/**
 * columns が 0 のときは、フレーム数の平方根を切り上げた列数にする。
 * フレーム数より多い列数は、フレーム数に切り詰める。padding はフレームの間だけに、margin は外周だけに入れる。
 * extrude > 0 のときは、各フレームの四辺に extrude px の押し出し領域を確保する。
 */
export function sheetLayout(frames: number, frameWidth: number, frameHeight: number, options: Partial<SheetOptions> = {}): SheetLayout {
  const { columns, padding, margin, extrude, scale, powerOfTwo } = { ...DEFAULTS, ...options };
  const ext = Math.max(0, Math.trunc(extrude));
  const cols = columns <= 0 ? Math.ceil(Math.sqrt(frames)) : Math.min(columns, frames);
  const rows = Math.ceil(frames / cols);
  const cellWidth = frameWidth * scale;
  const cellHeight = frameHeight * scale;
  const slotWidth = cellWidth + ext * 2;
  const slotHeight = cellHeight + ext * 2;
  const width = margin * 2 + cols * slotWidth + (cols - 1) * padding;
  const height = margin * 2 + rows * slotHeight + (rows - 1) * padding;
  return {
    columns: cols,
    rows,
    width: powerOfTwo ? nextPowerOfTwo(width) : width,
    height: powerOfTwo ? nextPowerOfTwo(height) : height,
    cellWidth,
    cellHeight,
    padding,
    margin,
    ...(ext > 0 ? { extrude: ext } : {}),
    scale,
  };
}

/** シートの中での、フレーム index の左上の位置（px、押し出し領域の内側）。 */
export function sheetCell(layout: SheetLayout, index: number): [number, number] {
  const ext = layout.extrude ?? 0;
  return [
    layout.margin + (index % layout.columns) * (layout.cellWidth + ext * 2 + layout.padding) + ext,
    layout.margin + Math.floor(index / layout.columns) * (layout.cellHeight + ext * 2 + layout.padding) + ext,
  ];
}

/** output.spritesheet の定数のパラメータから、並べ方の指定を取り出す。 */
export function sheetOptions(params: Record<string, ResolvedValue>): SheetOptions {
  const number = (name: string, fallback: number): number => (typeof params[name] === "number" ? (params[name] as number) : fallback);
  const packer: SheetPacker = params.packer === 1 ? "maxrects" : "shelf";
  return {
    columns: number("columns", DEFAULTS.columns),
    padding: number("paddingPx", DEFAULTS.padding),
    margin: number("marginPx", DEFAULTS.margin),
    extrude: Math.max(0, Math.trunc(number("extrudePx", DEFAULTS.extrude))),
    scale: number("scale", DEFAULTS.scale),
    powerOfTwo: params.powerOfTwo === true,
    packer,
  };
}

/**
 * シート RGBA バッファ内の矩形 `[dx, dy, rw, rh]` の外周 `extrude` px へ、端ピクセル（四辺＋四隅）を複製する。
 * バイリニア補間やミップマップ描画時の境界滲み・暗いフリンジを防止する。
 */
export function extrudeRectPixels(
  sheet: Uint8Array,
  sheetWidth: number,
  sheetHeight: number,
  dx: number,
  dy: number,
  rw: number,
  rh: number,
  extrude: number,
): void {
  const ext = Math.max(0, Math.trunc(extrude));
  if (ext <= 0 || rw <= 0 || rh <= 0) return;
  const xMin = Math.max(0, dx - ext);
  const xMax = Math.min(sheetWidth - 1, dx + rw - 1 + ext);
  const yMin = Math.max(0, dy - ext);
  const yMax = Math.min(sheetHeight - 1, dy + rh - 1 + ext);
  for (let y = yMin; y <= yMax; y++) {
    const sy = y < dy ? dy : y >= dy + rh ? dy + rh - 1 : y;
    for (let x = xMin; x <= xMax; x++) {
      if (x >= dx && x < dx + rw && y >= dy && y < dy + rh) continue;
      const sx = x < dx ? dx : x >= dx + rw ? dx + rw - 1 : x;
      const src = (sy * sheetWidth + sx) * 4;
      const dst = (y * sheetWidth + x) * 4;
      sheet[dst] = sheet[src]!;
      sheet[dst + 1] = sheet[src + 1]!;
      sheet[dst + 2] = sheet[src + 2]!;
      sheet[dst + 3] = sheet[src + 3]!;
    }
  }
}

/** トリミング済みのスプライトシートの並べ方。 */
export interface TrimmedSheetLayout extends SheetLayout {
  /** シート上の各フレームの位置と大きさ `[x, y, w, h]`（拡大後、フレーム順）。 */
  rects: [number, number, number, number][];
  /** 元のフレーム内での位置と大きさ `[srcX, srcY, w, h]`（拡大後、フレーム順）。 */
  sourceRects: [number, number, number, number][];
}

/**
 * 1 フレームの絵がある最小の矩形 `[x0, y0, x1, y1]`（x1, y1 は含まない）を求める。
 * additive が true のときは黒以外（RGB のどれかが 0 より大きい画素）、それ以外はアルファが 0 より大きい画素を対象にする。
 * 完全に空のフレームは、エンジン側で 0 サイズにならないよう `[0, 0, 1, 1]` にする。
 */
export function frameTrimBox(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, additive = false): [number, number, number, number] {
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const visible = additive ? rgba[i]! > 0 || rgba[i + 1]! > 0 || rgba[i + 2]! > 0 : rgba[i + 3]! > 0;
      if (!visible) continue;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x >= x1) x1 = x + 1;
      if (y >= y1) y1 = y + 1;
    }
  }
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : [0, 0, 1, 1];
}

// ---- 決定的 MaxRects（Best-Short-Side-Fit）ビンパッカー ----

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

class MaxRectsBin {
  private free: FreeRect[];
  usedWidth = 0;
  usedHeight = 0;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.free = [{ x: 0, y: 0, w: width, h: height }];
  }

  /** Best-Short-Side-Fit で配置先を探し、見つかれば配置して `[x, y]` を返す。収まらなければ null。 */
  insert(w: number, h: number): [number, number] | null {
    let bestShort = Number.POSITIVE_INFINITY;
    let bestLong = Number.POSITIVE_INFINITY;
    let bestX = 0;
    let bestY = 0;
    let found = false;

    for (const r of this.free) {
      if (r.w >= w && r.h >= h) {
        const leftX = r.w - w;
        const leftY = r.h - h;
        const shortSide = Math.min(leftX, leftY);
        const longSide = Math.max(leftX, leftY);
        if (
          shortSide < bestShort ||
          (shortSide === bestShort && (longSide < bestLong || (longSide === bestLong && (r.y < bestY || (r.y === bestY && r.x < bestX)))))
        ) {
          bestShort = shortSide;
          bestLong = longSide;
          bestX = r.x;
          bestY = r.y;
          found = true;
        }
      }
    }
    if (!found) return null;

    const placed: FreeRect = { x: bestX, y: bestY, w, h };
    const next: FreeRect[] = [];
    for (const f of this.free) {
      if (placed.x >= f.x + f.w || placed.x + placed.w <= f.x || placed.y >= f.y + f.h || placed.y + placed.h <= f.y) {
        next.push(f);
        continue;
      }
      if (placed.x > f.x) next.push({ x: f.x, y: f.y, w: placed.x - f.x, h: f.h });
      if (placed.x + placed.w < f.x + f.w) next.push({ x: placed.x + placed.w, y: f.y, w: f.x + f.w - (placed.x + placed.w), h: f.h });
      if (placed.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: placed.y - f.y });
      if (placed.y + placed.h < f.y + f.h) next.push({ x: f.x, y: placed.y + placed.h, w: f.w, h: f.y + f.h - (placed.y + placed.h) });
    }
    // 他の空き矩形に完全包含される冗長な矩形を剪定する。
    this.free = [];
    for (let i = 0; i < next.length; i++) {
      const a = next[i]!;
      let contained = false;
      for (let j = 0; j < next.length; j++) {
        if (i === j) continue;
        const b = next[j]!;
        if (a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h) {
          if (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && i < j) continue;
          contained = true;
          break;
        }
      }
      if (!contained) this.free.push(a);
    }
    if (bestX + w > this.usedWidth) this.usedWidth = bestX + w;
    if (bestY + h > this.usedHeight) this.usedHeight = bestY + h;
    return [bestX, bestY];
  }
}

/**
 * 複数のスロットサイズ `[slotW, slotH]` を MaxRects（BSSF）で 1 ページへ決定的に高密度配置する。
 * 複数の候補幅を試して最小面積（powerOfTwo 考慮）を選ぶ。
 */
function packSingleMaxRects(
  slots: readonly (readonly [number, number])[],
  padding: number,
  margin: number,
  powerOfTwo: boolean,
  maxSize = MAX_SHEET_SIZE,
): { width: number; height: number; coords: [number, number][] } | null {
  if (slots.length === 0) {
    const empty = powerOfTwo ? nextPowerOfTwo(Math.max(1, margin * 2)) : Math.max(1, margin * 2);
    return { width: empty, height: empty, coords: [] };
  }
  const order = slots.map((_, index) => index).sort((a, b) => {
    const [aw, ah] = slots[a]!;
    const [bw, bh] = slots[b]!;
    return Math.max(bw, bh) - Math.max(aw, ah) || bw * bh - aw * ah || bh - ah || bw - aw || a - b;
  });
  let maxW = 0;
  let maxH = 0;
  let totalArea = 0;
  for (const [w, h] of slots) {
    if (w > maxW) maxW = w;
    if (h > maxH) maxH = h;
    totalArea += (w + padding) * (h + padding);
  }
  const maxInner = maxSize - margin * 2;
  if (maxW > maxInner || maxH > maxInner) return null;

  const sqrtA = Math.sqrt(totalArea);
  const candidateWidths = new Set<number>();
  for (const factor of [0.85, 0.95, 1.0, 1.08, 1.18, 1.32, 1.55]) {
    const w = Math.min(maxInner, Math.max(maxW, Math.ceil(sqrtA * factor)));
    candidateWidths.add(w);
    if (powerOfTwo) {
      const potInner = Math.min(maxInner, Math.max(maxW, nextPowerOfTwo(w + margin * 2) - margin * 2));
      candidateWidths.add(potInner);
    }
  }
  candidateWidths.add(maxInner);

  let best: { width: number; height: number; area: number; maxSide: number; coords: [number, number][] } | null = null;
  for (const candW of [...candidateWidths].sort((a, b) => a - b)) {
    const bin = new MaxRectsBin(candW + padding, maxInner + padding);
    const coords: [number, number][] = new Array(slots.length);
    let ok = true;
    for (const index of order) {
      const [sw, sh] = slots[index]!;
      const pos = bin.insert(sw + padding, sh + padding);
      if (!pos) {
        ok = false;
        break;
      }
      coords[index] = [margin + pos[0], margin + pos[1]];
    }
    if (!ok) continue;
    const rawW = margin * 2 + Math.max(0, bin.usedWidth - padding);
    const rawH = margin * 2 + Math.max(0, bin.usedHeight - padding);
    const width = powerOfTwo ? nextPowerOfTwo(rawW) : rawW;
    const height = powerOfTwo ? nextPowerOfTwo(rawH) : rawH;
    if (width > maxSize || height > maxSize) continue;
    const area = width * height;
    const maxSide = Math.max(width, height);
    if (!best || area < best.area || (area === best.area && maxSide < best.maxSide)) {
      best = { width, height, area, maxSide, coords };
    }
  }
  return best ? { width: best.width, height: best.height, coords: best.coords } : null;
}

/**
 * トリミング済みの矩形を、決定的かつ省面積に詰める（既定は Shelf Packing、`packer: "maxrects"` で MaxRects BSSF）。
 * columns が 1 以上ならフレーム順でその列数ごとに並べ、0 なら省面積自動詰めを行う。
 * extrude > 0 のときは各矩形の四辺に押し出し領域を確保し、返す rects は内側の実画像矩形を指す。
 * 返却する rects と sourceRects は、どちらもフレームの順（0〜N-1）。
 */
export function packTrimmedSheet(
  boxes: readonly (readonly [number, number, number, number])[],
  frameWidth: number,
  frameHeight: number,
  options: Partial<SheetOptions> = {},
): TrimmedSheetLayout {
  const { columns, padding, margin, extrude, scale, powerOfTwo, packer } = { ...DEFAULTS, ...options };
  const ext = Math.max(0, Math.trunc(extrude));
  const cellWidth = frameWidth * scale;
  const cellHeight = frameHeight * scale;
  const sourceRects: [number, number, number, number][] = boxes.map(([x0, y0, x1, y1]) => [
    x0 * scale,
    y0 * scale,
    Math.max(1, x1 - x0) * scale,
    Math.max(1, y1 - y0) * scale,
  ]);
  const rects: [number, number, number, number][] = new Array(boxes.length);

  if (boxes.length === 0) {
    const size = powerOfTwo ? nextPowerOfTwo(Math.max(1, margin * 2)) : margin * 2;
    return { columns: 0, rows: 0, width: size, height: size, cellWidth, cellHeight, padding, margin, ...(ext > 0 ? { extrude: ext } : {}), scale, rects, sourceRects };
  }

  let maxCols = 0;
  let rows = 0;
  let innerWidth = 0;
  let innerHeight = 0;

  if (columns > 0) {
    const cols = Math.min(columns, boxes.length);
    let y = margin;
    for (let start = 0; start < boxes.length; start += cols) {
      const end = Math.min(boxes.length, start + cols);
      let x = margin;
      let rowHeight = 0;
      for (let i = start; i < end; i++) {
        const [, , w, h] = sourceRects[i]!;
        const sw = w + ext * 2;
        const sh = h + ext * 2;
        rects[i] = [x + ext, y + ext, w, h];
        x += sw + padding;
        if (sh > rowHeight) rowHeight = sh;
      }
      const rowInner = x - margin - padding;
      if (rowInner > innerWidth) innerWidth = rowInner;
      y += rowHeight + padding;
      maxCols = Math.max(maxCols, end - start);
      rows++;
    }
    innerHeight = y - margin - padding;
  } else if (packer === "maxrects") {
    const slots = sourceRects.map(([, , w, h]) => [w + ext * 2, h + ext * 2] as const);
    const packed = packSingleMaxRects(slots, padding, margin, powerOfTwo);
    if (packed) {
      for (let i = 0; i < sourceRects.length; i++) {
        const [, , w, h] = sourceRects[i]!;
        const [sx, sy] = packed.coords[i]!;
        rects[i] = [sx + ext, sy + ext, w, h];
      }
      return {
        columns: Math.ceil(Math.sqrt(boxes.length)),
        rows: Math.ceil(boxes.length / Math.max(1, Math.ceil(Math.sqrt(boxes.length)))),
        width: packed.width,
        height: packed.height,
        cellWidth,
        cellHeight,
        padding,
        margin,
        ...(ext > 0 ? { extrude: ext } : {}),
        scale,
        rects,
        sourceRects,
      };
    }
  }

  if (columns <= 0) {
    const maxW = Math.max(...sourceRects.map(([, , w]) => w + ext * 2));
    const totalArea = sourceRects.reduce((sum, [, , w, h]) => sum + (w + ext * 2 + padding) * (h + ext * 2 + padding), 0);
    const targetInnerWidth = Math.max(maxW, Math.ceil(Math.sqrt(totalArea * 1.1)));
    const order = sourceRects.map((_, index) => index).sort((a, b) => {
      const [, , aw, ah] = sourceRects[a]!;
      const [, , bw, bh] = sourceRects[b]!;
      return bh - ah || bw - aw || a - b;
    });
    const shelves: { y: number; height: number; used: number; count: number }[] = [];
    for (const index of order) {
      const [, , w, h] = sourceRects[index]!;
      const sw = w + ext * 2;
      const sh = h + ext * 2;
      let placed = false;
      for (const shelf of shelves) {
        if (shelf.used + padding + sw <= targetInnerWidth) {
          rects[index] = [margin + shelf.used + padding + ext, shelf.y + ext, w, h];
          shelf.used += padding + sw;
          shelf.count++;
          placed = true;
          break;
        }
      }
      if (!placed) {
        const prev = shelves[shelves.length - 1];
        const y = prev ? prev.y + prev.height + padding : margin;
        shelves.push({ y, height: sh, used: sw, count: 1 });
        rects[index] = [margin + ext, y + ext, w, h];
      }
    }
    for (const shelf of shelves) {
      if (shelf.used > innerWidth) innerWidth = shelf.used;
      if (shelf.count > maxCols) maxCols = shelf.count;
    }
    rows = shelves.length;
    const last = shelves[shelves.length - 1]!;
    innerHeight = last.y + last.height - margin;
  }

  const rawWidth = margin * 2 + innerWidth;
  const rawHeight = margin * 2 + innerHeight;
  return {
    columns: maxCols,
    rows,
    width: powerOfTwo ? nextPowerOfTwo(rawWidth) : rawWidth,
    height: powerOfTwo ? nextPowerOfTwo(rawHeight) : rawHeight,
    cellWidth,
    cellHeight,
    padding,
    margin,
    ...(ext > 0 ? { extrude: ext } : {}),
    scale,
    rects,
    sourceRects,
  };
}

export interface AtlasPackOptions {
  padding?: number;
  margin?: number;
  extrude?: number;
  powerOfTwo?: boolean;
  packer?: SheetPacker;
}

export interface PackedAtlasLayout {
  width: number;
  height: number;
  rects: [number, number, number, number][];
}

/**
 * 複数のエフェクトのフレーム群（サイズ混在可）を、1 枚のテクスチャアトラスへ決定的に詰める。
 * 既定は shelf（棚詰め）、`packer: "maxrects"` で高密度 MaxRects（BSSF）。
 * `extrude > 0` のときは四辺の押し出し領域を確保し、返す rects は内側の実画像矩形を指す。
 * 返す rects は入力配列と同じ順序。
 */
export function packAtlasRects(
  sizes: readonly (readonly [number, number])[],
  options: AtlasPackOptions = {},
): PackedAtlasLayout {
  const padding = options.padding ?? 1;
  const margin = options.margin ?? 0;
  const ext = Math.max(0, Math.trunc(options.extrude ?? 0));
  const powerOfTwo = options.powerOfTwo === true;
  const packer: SheetPacker = options.packer ?? "shelf";
  if (sizes.length === 0) {
    const empty = powerOfTwo ? nextPowerOfTwo(Math.max(1, margin * 2)) : Math.max(1, margin * 2);
    return { width: empty, height: empty, rects: [] };
  }

  if (packer === "maxrects") {
    const slots = sizes.map(([w, h]) => [w + ext * 2, h + ext * 2] as const);
    const packed = packSingleMaxRects(slots, padding, margin, powerOfTwo, Number.MAX_SAFE_INTEGER);
    if (packed) {
      const rects: [number, number, number, number][] = sizes.map(([w, h], i) => {
        const [sx, sy] = packed.coords[i]!;
        return [sx + ext, sy + ext, w, h];
      });
      return { width: packed.width, height: packed.height, rects };
    }
  }

  const maxW = Math.max(...sizes.map(([w]) => w + ext * 2));
  const totalArea = sizes.reduce((sum, [w, h]) => sum + (w + ext * 2 + padding) * (h + ext * 2 + padding), 0);
  const targetInnerWidth = Math.max(maxW, Math.ceil(Math.sqrt(totalArea * 1.12)));
  const order = sizes.map((_, index) => index).sort((a, b) => {
    const [aw, ah] = sizes[a]!;
    const [bw, bh] = sizes[b]!;
    return bh - ah || bw - aw || a - b;
  });

  const rects: [number, number, number, number][] = new Array(sizes.length);
  const shelves: { y: number; height: number; used: number }[] = [];
  for (const index of order) {
    const [w, h] = sizes[index]!;
    const sw = w + ext * 2;
    const sh = h + ext * 2;
    let placed = false;
    for (const shelf of shelves) {
      if (shelf.used + padding + sw <= targetInnerWidth) {
        rects[index] = [margin + shelf.used + padding + ext, shelf.y + ext, w, h];
        shelf.used += padding + sw;
        placed = true;
        break;
      }
    }
    if (!placed) {
      const prev = shelves[shelves.length - 1];
      const y = prev ? prev.y + prev.height + padding : margin;
      shelves.push({ y, height: sh, used: sw });
      rects[index] = [margin + ext, y + ext, w, h];
    }
  }

  let innerWidth = 0;
  for (const shelf of shelves) {
    if (shelf.used > innerWidth) innerWidth = shelf.used;
  }
  const last = shelves[shelves.length - 1]!;
  const innerHeight = last.y + last.height - margin;
  const rawWidth = margin * 2 + innerWidth;
  const rawHeight = margin * 2 + innerHeight;
  return {
    width: powerOfTwo ? nextPowerOfTwo(rawWidth) : rawWidth,
    height: powerOfTwo ? nextPowerOfTwo(rawHeight) : rawHeight,
    rects,
  };
}

export interface AtlasPageOptions extends AtlasPackOptions {
  /** 1 ページあたりの最大辺（px）。既定は MAX_SHEET_SIZE（8192）。 */
  maxSize?: number;
}

export interface AtlasPage {
  width: number;
  height: number;
  /** このページに配置された各要素の「入力配列のインデックス」と「配置先矩形 [x, y, w, h]」。 */
  placements: readonly { index: number; rect: [number, number, number, number] }[];
}

export interface PackedAtlasPages {
  pages: readonly AtlasPage[];
  /** 入力インデックスごとの `{ page, rect }`。 */
  locations: readonly { page: number; rect: [number, number, number, number] }[];
}

/**
 * 複数の矩形群を、1 ページの上限（maxSize）に収まるよう決定的に 1 枚または複数ページへ分割配置する。
 * 1 ページに収まる場合は `packAtlasRects` と完全に同じ配置を返す。
 * 単体の矩形（extrude 込み）が maxSize - margin * 2 を超える場合は null を返す。
 */
export function packAtlasPages(
  sizes: readonly (readonly [number, number])[],
  options: AtlasPageOptions = {},
): PackedAtlasPages | null {
  const padding = options.padding ?? 1;
  const margin = options.margin ?? 0;
  const ext = Math.max(0, Math.trunc(options.extrude ?? 0));
  const powerOfTwo = options.powerOfTwo === true;
  const packer: SheetPacker = options.packer ?? "shelf";
  const maxSize = options.maxSize ?? MAX_SHEET_SIZE;
  const maxInner = maxSize - margin * 2;

  if (sizes.length === 0) {
    const empty = powerOfTwo ? nextPowerOfTwo(Math.max(1, margin * 2)) : Math.max(1, margin * 2);
    return { pages: [{ width: empty, height: empty, placements: [] }], locations: [] };
  }
  for (const [w, h] of sizes) {
    if (w + ext * 2 > maxInner || h + ext * 2 > maxInner) return null;
  }

  // まず 1 ページで収まるなら、単一ページの結果をそのまま返す。
  if (packer === "maxrects") {
    const slots = sizes.map(([w, h]) => [w + ext * 2, h + ext * 2] as const);
    const singleMr = packSingleMaxRects(slots, padding, margin, powerOfTwo, maxSize);
    if (singleMr) {
      const rects: [number, number, number, number][] = sizes.map(([w, h], i) => {
        const [sx, sy] = singleMr.coords[i]!;
        return [sx + ext, sy + ext, w, h];
      });
      return {
        pages: [{ width: singleMr.width, height: singleMr.height, placements: rects.map((rect, index) => ({ index, rect })) }],
        locations: rects.map((rect) => ({ page: 0, rect })),
      };
    }

    // 収まらない場合はマルチページ MaxRects（First-Fit Decreasing）。
    const order = sizes.map((_, index) => index).sort((a, b) => {
      const [aw, ah] = sizes[a]!;
      const [bw, bh] = sizes[b]!;
      return Math.max(bw, bh) - Math.max(aw, ah) || bw * bh - aw * ah || bh - ah || bw - aw || a - b;
    });
    const bins: { bin: MaxRectsBin; placements: { index: number; rect: [number, number, number, number] }[] }[] = [];
    const locations: { page: number; rect: [number, number, number, number] }[] = new Array(sizes.length);
    for (const index of order) {
      const [w, h] = sizes[index]!;
      const sw = w + ext * 2;
      const sh = h + ext * 2;
      let placedPage = -1;
      let placedRect: [number, number, number, number] | null = null;
      for (let p = 0; p < bins.length; p++) {
        const pos = bins[p]!.bin.insert(sw + padding, sh + padding);
        if (pos) {
          placedPage = p;
          placedRect = [margin + pos[0] + ext, margin + pos[1] + ext, w, h];
          break;
        }
      }
      if (!placedRect) {
        const bin = new MaxRectsBin(maxInner + padding, maxInner + padding);
        const pos = bin.insert(sw + padding, sh + padding);
        if (!pos) return null;
        placedPage = bins.length;
        placedRect = [margin + pos[0] + ext, margin + pos[1] + ext, w, h];
        bins.push({ bin, placements: [] });
      }
      bins[placedPage]!.placements.push({ index, rect: placedRect });
      locations[index] = { page: placedPage, rect: placedRect };
    }
    const pages: AtlasPage[] = bins.map(({ bin, placements }) => {
      const rawW = margin * 2 + Math.max(0, bin.usedWidth - padding);
      const rawH = margin * 2 + Math.max(0, bin.usedHeight - padding);
      return {
        width: powerOfTwo ? nextPowerOfTwo(rawW) : rawW,
        height: powerOfTwo ? nextPowerOfTwo(rawH) : rawH,
        placements,
      };
    });
    return { pages, locations };
  }

  const single = packAtlasRects(sizes, { padding, margin, extrude: ext, powerOfTwo, packer: "shelf" });
  if (single.width <= maxSize && single.height <= maxSize) {
    return {
      pages: [{ width: single.width, height: single.height, placements: single.rects.map((rect, index) => ({ index, rect })) }],
      locations: single.rects.map((rect) => ({ page: 0, rect })),
    };
  }

  // 収まらない場合は、高さ降順で決定的マルチページ棚詰め（Shelf First-Fit Decreasing）。
  const order = sizes.map((_, index) => index).sort((a, b) => {
    const [aw, ah] = sizes[a]!;
    const [bw, bh] = sizes[b]!;
    return bh - ah || bw - aw || a - b;
  });

  interface MutablePage {
    shelves: { y: number; height: number; used: number }[];
    placements: { index: number; rect: [number, number, number, number] }[];
  }
  const mutablePages: MutablePage[] = [];
  const locations: { page: number; rect: [number, number, number, number] }[] = new Array(sizes.length);

  for (const index of order) {
    const [w, h] = sizes[index]!;
    const sw = w + ext * 2;
    const sh = h + ext * 2;
    let placedPage = -1;
    let placedRect: [number, number, number, number] | null = null;

    for (let p = 0; p < mutablePages.length; p++) {
      const page = mutablePages[p]!;
      for (const shelf of page.shelves) {
        if (shelf.used + padding + sw <= maxInner && sh <= shelf.height) {
          placedRect = [margin + shelf.used + padding + ext, shelf.y + ext, w, h];
          shelf.used += padding + sw;
          placedPage = p;
          break;
        }
      }
      if (placedRect) break;
      const prev = page.shelves[page.shelves.length - 1];
      const nextY = prev ? prev.y + prev.height + padding : margin;
      if (nextY + sh - margin <= maxInner) {
        page.shelves.push({ y: nextY, height: sh, used: sw });
        placedRect = [margin + ext, nextY + ext, w, h];
        placedPage = p;
        break;
      }
    }

    if (!placedRect) {
      placedPage = mutablePages.length;
      placedRect = [margin + ext, margin + ext, w, h];
      mutablePages.push({ shelves: [{ y: margin, height: sh, used: sw }], placements: [] });
    }
    mutablePages[placedPage]!.placements.push({ index, rect: placedRect });
    locations[index] = { page: placedPage, rect: placedRect };
  }

  const pages: AtlasPage[] = mutablePages.map((page) => {
    let innerWidth = 0;
    for (const shelf of page.shelves) if (shelf.used > innerWidth) innerWidth = shelf.used;
    const last = page.shelves[page.shelves.length - 1]!;
    const innerHeight = last.y + last.height - margin;
    const rawW = margin * 2 + innerWidth;
    const rawH = margin * 2 + innerHeight;
    return {
      width: powerOfTwo ? nextPowerOfTwo(rawW) : rawW,
      height: powerOfTwo ? nextPowerOfTwo(rawH) : rawH,
      placements: page.placements,
    };
  });

  return { pages, locations };
}
