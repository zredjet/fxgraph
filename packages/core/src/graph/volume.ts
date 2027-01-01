// 立体のノード（`image.volume`。SPEC 14.8）の、断面の描き方。
//
// 断面 k は、上流のノードを「断面のキャンバスを持ち、式の z を sliceZ(k) にした別のグラフ」として描いた絵と同じになる。
// 時刻は、グラフのフレームの時刻のまま。検証とレンダラが同じ規則を使うように、ここに 1 つだけ書く。純粋な TypeScript。

import { MIDDLE_Z, usesZ } from "./expr";
import { flipbookGrid } from "./flipbook";
import type { CompiledCanvas, CompiledGraph, CompiledVolume, ValueExpr } from "./types";

/** 断面の短辺の下限（px）。 */
export const MIN_SLICE_SIDE = 8;
/** 断面の数の上限。ノード定義の hardMax と、式の値の検査に使う。 */
export const MAX_VOLUME_SLICES = 64;

/** 断面の並べ方。シートの並びは、連番と同じ。 */
export const volumeGrid = flipbookGrid;

/** 断面 index の高さ（0 が立体の下の端、1 が上の端）。断面の厚みの中央。 */
export function sliceZ(index: number, slices: number): number {
  return (index + 0.5) / slices;
}

/** パラメータの式が、断面の高さ z を使うか。 */
export function exprUsesZ(expr: ValueExpr): boolean {
  return expr.kind === "expr" ? expr.parts.some(usesZ) : expr.kind === "colorExpr" && usesZ(expr.color);
}

/** 式の値を調べる高さ。断面の数は接続が決まるまで分からないので、最も細かい分け方と、途中のノードとして描くときの高さで調べる。 */
export const CHECKED_Z: readonly number[] = [MIDDLE_Z, ...Array.from({ length: MAX_VOLUME_SLICES }, (_, index) => sliceZ(index, MAX_VOLUME_SLICES))];

/** 断面を描くときのキャンバス。大きさだけをキャンバスの sliceScale 倍にする。フレーム数とループは、グラフのまま。 */
export function volumeCanvas(canvas: CompiledCanvas, sliceScale: number): CompiledCanvas {
  return {
    ...canvas,
    width: Math.max(1, Math.round(canvas.width * sliceScale)),
    height: Math.max(1, Math.round(canvas.height * sliceScale)),
    refSize: canvas.refSize ?? [canvas.width, canvas.height],
  };
}

/** 断面のシートの大きさ（px）。 */
export function volumeSheetSize(volume: Pick<CompiledVolume, "canvas" | "columns" | "rows">): { width: number; height: number } {
  return { width: volume.canvas.width * volume.columns, height: volume.canvas.height * volume.rows };
}

/** 断面 index の、シートの中での左上の位置（px）。 */
export function sliceOrigin(volume: Pick<CompiledVolume, "canvas" | "columns">, index: number): readonly [number, number] {
  return [(index % volume.columns) * volume.canvas.width, Math.floor(index / volume.columns) * volume.canvas.height];
}

/** 立体の上流を、断面のキャンバスを持つ 1 つのグラフとして取り出す。連番と、別の立体は上流に置けないので、空にする。 */
export function volumeGraph(graph: CompiledGraph, volume: CompiledVolume): CompiledGraph {
  return {
    ...graph,
    canvas: volume.canvas,
    order: volume.order,
    pacers: [],
    source: volume.source,
    backSource: null,
    normalSource: null,
    flowSource: null,
    emissiveSource: null,
    outputs: [],
    flipbooks: new Map(),
    volumes: new Map(),
  };
}
