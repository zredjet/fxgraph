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
