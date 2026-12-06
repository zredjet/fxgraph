// スプライトシートの並べ方（SPEC 8.1 output.spritesheet、11 章）。検証と CLI の両方が使う。

import type { ResolvedValue } from "./types";

/** スプライトシートの長辺の上限（px）。これを超えるグラフは検証で止める。 */
export const MAX_SHEET_SIZE = 8192;

export interface SheetOptions {
  /** 列数。0 は自動（フレーム数の平方根の切り上げ）。 */
  columns: number;
  /** フレームの間の余白（px）。拡大しない。 */
  padding: number;
  /** 外周の余白（px）。拡大しない。 */
  margin: number;
  /** フレームを整数倍に拡大する倍率。 */
  scale: number;
  /** シートの幅と高さを、それぞれ 2 のべき乗に切り上げる。 */
  powerOfTwo: boolean;
}

export interface SheetLayout {
  columns: number;
  rows: number;
  /** シート全体の大きさ（px）。 */
  width: number;
  height: number;
  /** シートの中での 1 フレームの大きさ（px）。拡大後。 */
  cellWidth: number;
  cellHeight: number;
  padding: number;
  margin: number;
  scale: number;
}

const DEFAULTS: SheetOptions = { columns: 0, padding: 0, margin: 0, scale: 1, powerOfTwo: false };

function nextPowerOfTwo(value: number): number {
  let result = 1;
  while (result < value) result *= 2;
  return result;
}

/**
 * columns が 0 のときは、フレーム数の平方根を切り上げた列数にする。
 * フレーム数より多い列数は、フレーム数に切り詰める。padding はフレームの間だけに、margin は外周だけに入れる。
 */
export function sheetLayout(frames: number, frameWidth: number, frameHeight: number, options: Partial<SheetOptions> = {}): SheetLayout {
  const { columns, padding, margin, scale, powerOfTwo } = { ...DEFAULTS, ...options };
  const cols = columns <= 0 ? Math.ceil(Math.sqrt(frames)) : Math.min(columns, frames);
  const rows = Math.ceil(frames / cols);
  const cellWidth = frameWidth * scale;
  const cellHeight = frameHeight * scale;
  const width = margin * 2 + cols * cellWidth + (cols - 1) * padding;
  const height = margin * 2 + rows * cellHeight + (rows - 1) * padding;
  return {
    columns: cols,
    rows,
    width: powerOfTwo ? nextPowerOfTwo(width) : width,
    height: powerOfTwo ? nextPowerOfTwo(height) : height,
    cellWidth,
    cellHeight,
    padding,
    margin,
    scale,
  };
}

/** シートの中での、フレーム index の左上の位置（px）。 */
export function sheetCell(layout: SheetLayout, index: number): [number, number] {
  return [
    layout.margin + (index % layout.columns) * (layout.cellWidth + layout.padding),
    layout.margin + Math.floor(index / layout.columns) * (layout.cellHeight + layout.padding),
  ];
}

/** output.spritesheet の定数のパラメータから、並べ方の指定を取り出す。 */
export function sheetOptions(params: Record<string, ResolvedValue>): SheetOptions {
  const number = (name: string, fallback: number): number => (typeof params[name] === "number" ? (params[name] as number) : fallback);
  return {
    columns: number("columns", DEFAULTS.columns),
    padding: number("paddingPx", DEFAULTS.padding),
    margin: number("marginPx", DEFAULTS.margin),
    scale: number("scale", DEFAULTS.scale),
    powerOfTwo: params.powerOfTwo === true,
  };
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

/**
 * トリミング済みの矩形を、決定的かつ省面積に棚詰め（Shelf Packing）する。
 * columns が 1 以上ならフレーム順でその列数ごとに並べ、0 なら高さの降順に並べて正方形に近く詰める。
 * 返却する rects と sourceRects は、どちらもフレームの順（0〜N-1）。
 */
export function packTrimmedSheet(
  boxes: readonly (readonly [number, number, number, number])[],
  frameWidth: number,
  frameHeight: number,
  options: Partial<SheetOptions> = {},
): TrimmedSheetLayout {
  const { columns, padding, margin, scale, powerOfTwo } = { ...DEFAULTS, ...options };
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
    return { columns: 0, rows: 0, width: size, height: size, cellWidth, cellHeight, padding, margin, scale, rects, sourceRects };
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
        rects[i] = [x, y, w, h];
        x += w + padding;
        if (h > rowHeight) rowHeight = h;
      }
      const rowInner = x - margin - padding;
      if (rowInner > innerWidth) innerWidth = rowInner;
      y += rowHeight + padding;
      maxCols = Math.max(maxCols, end - start);
      rows++;
    }
    innerHeight = y - margin - padding;
  } else {
    const maxW = Math.max(...sourceRects.map(([, , w]) => w));
    const totalArea = sourceRects.reduce((sum, [, , w, h]) => sum + (w + padding) * (h + padding), 0);
    const targetInnerWidth = Math.max(maxW, Math.ceil(Math.sqrt(totalArea * 1.1)));
    const order = sourceRects.map((_, index) => index).sort((a, b) => {
      const [, , aw, ah] = sourceRects[a]!;
      const [, , bw, bh] = sourceRects[b]!;
      return bh - ah || bw - aw || a - b;
    });
    const shelves: { y: number; height: number; used: number; count: number }[] = [];
    for (const index of order) {
      const [, , w, h] = sourceRects[index]!;
      let placed = false;
      for (const shelf of shelves) {
        if (shelf.used + padding + w <= targetInnerWidth) {
          rects[index] = [margin + shelf.used + padding, shelf.y, w, h];
          shelf.used += padding + w;
          shelf.count++;
          placed = true;
          break;
        }
      }
      if (!placed) {
        const prev = shelves[shelves.length - 1];
        const y = prev ? prev.y + prev.height + padding : margin;
        shelves.push({ y, height: h, used: w, count: 1 });
        rects[index] = [margin, y, w, h];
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
    scale,
    rects,
    sourceRects,
  };
}

export interface AtlasPackOptions {
  padding?: number;
  margin?: number;
  powerOfTwo?: boolean;
}

export interface PackedAtlasLayout {
  width: number;
  height: number;
  rects: [number, number, number, number][];
}

/**
 * 複数のエフェクトのフレーム群（サイズ混在可）を、1 枚のテクスチャアトラスへ決定的に棚詰め（Shelf Packing）する。
 * 返す rects は入力配列と同じ順序。
 */
export function packAtlasRects(
  sizes: readonly (readonly [number, number])[],
  options: AtlasPackOptions = {},
): PackedAtlasLayout {
  const padding = options.padding ?? 1;
  const margin = options.margin ?? 0;
  const powerOfTwo = options.powerOfTwo === true;
  if (sizes.length === 0) {
    const empty = powerOfTwo ? nextPowerOfTwo(Math.max(1, margin * 2)) : Math.max(1, margin * 2);
    return { width: empty, height: empty, rects: [] };
  }

  const maxW = Math.max(...sizes.map(([w]) => w));
  const totalArea = sizes.reduce((sum, [w, h]) => sum + (w + padding) * (h + padding), 0);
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
    let placed = false;
    for (const shelf of shelves) {
      if (shelf.used + padding + w <= targetInnerWidth) {
        rects[index] = [margin + shelf.used + padding, shelf.y, w, h];
        shelf.used += padding + w;
        placed = true;
        break;
      }
    }
    if (!placed) {
      const prev = shelves[shelves.length - 1];
      const y = prev ? prev.y + prev.height + padding : margin;
      shelves.push({ y, height: h, used: w });
      rects[index] = [margin, y, w, h];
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
 * 複数の矩形群を、1 ページの上限（maxSize）に収まるよう決定的に 1 枚または複数ページへ棚詰め分割する。
 * 1 ページに収まる場合は `packAtlasRects` と完全に同じ配置を返す。
 * 単体の矩形が maxSize - margin * 2 を超える場合は null を返す。
 */
export function packAtlasPages(
  sizes: readonly (readonly [number, number])[],
  options: AtlasPageOptions = {},
): PackedAtlasPages | null {
  const padding = options.padding ?? 1;
  const margin = options.margin ?? 0;
  const powerOfTwo = options.powerOfTwo === true;
  const maxSize = options.maxSize ?? MAX_SHEET_SIZE;
  const maxInner = maxSize - margin * 2;

  if (sizes.length === 0) {
    const empty = powerOfTwo ? nextPowerOfTwo(Math.max(1, margin * 2)) : Math.max(1, margin * 2);
    return { pages: [{ width: empty, height: empty, placements: [] }], locations: [] };
  }
  for (const [w, h] of sizes) {
    if (w > maxInner || h > maxInner) return null;
  }

  // まず 1 ページで収まるなら、既存の packAtlasRects と完全同一の結果を返す。
  const single = packAtlasRects(sizes, { padding, margin, powerOfTwo });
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
    let placedPage = -1;
    let placedRect: [number, number, number, number] | null = null;

    for (let p = 0; p < mutablePages.length; p++) {
      const page = mutablePages[p]!;
      for (const shelf of page.shelves) {
        if (shelf.used + padding + w <= maxInner && h <= shelf.height) {
          placedRect = [margin + shelf.used + padding, shelf.y, w, h];
          shelf.used += padding + w;
          placedPage = p;
          break;
        }
      }
      if (placedRect) break;
      const prev = page.shelves[page.shelves.length - 1];
      const nextY = prev ? prev.y + prev.height + padding : margin;
      if (nextY + h - margin <= maxInner) {
        page.shelves.push({ y: nextY, height: h, used: w });
        placedRect = [margin, nextY, w, h];
        placedPage = p;
        break;
      }
    }

    if (!placedRect) {
      placedPage = mutablePages.length;
      placedRect = [margin, margin, w, h];
      mutablePages.push({ shelves: [{ y: margin, height: h, used: w }], placements: [] });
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
