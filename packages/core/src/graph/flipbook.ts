// 連番のノード（`image.flipbook`。SPEC 14.7）の、コマの描き方。
//
// 連番のコマは、上流のノードを「コマのキャンバスを持つ別のグラフ」として描いた絵と同じになる。
// 検証、レンダラ、info が同じ規則を使うように、ここに 1 つだけ書く。純粋な TypeScript。

import type { NodeDef } from "../nodes/define";
import type { FrameTime } from "./expr";
import { frameMoments, frameSlices } from "./pace";
import { resolveParams } from "./resolve";
import type { CompiledCanvas, CompiledFlipbook, CompiledGraph } from "./types";

/** コマの短辺の下限（px）。 */
export const MIN_CELL_SIDE = 8;
/** シートの 1 辺の上限（px）。 */
export const MAX_SHEET_SIDE = 4096;

/** コマの並べ方。列数は √cells の切り上げ。 */
export function flipbookGrid(cells: number): { columns: number; rows: number } {
  const columns = Math.ceil(Math.sqrt(cells));
  return { columns, rows: Math.ceil(cells / columns) };
}

/**
 * コマを描くときのキャンバス。大きさはキャンバスの cellScale 倍、frames はコマの数で、ループしない。
 * 基準解像度を、グラフの基準解像度（なければキャンバスの大きさ）にするので、px 単位の値はコマの解像度に合わせて換算される。
 */
export function flipbookCanvas(canvas: CompiledCanvas, cells: number, cellScale: number): CompiledCanvas {
  return {
    width: Math.max(1, Math.round(canvas.width * cellScale)),
    height: Math.max(1, Math.round(canvas.height * cellScale)),
    refSize: canvas.refSize ?? [canvas.width, canvas.height],
    frames: cells,
    fps: canvas.fps,
    loop: false,
    anchor: canvas.anchor,
  };
}

/** シートの大きさ（px）。 */
export function flipbookSheetSize(book: Pick<CompiledFlipbook, "canvas" | "columns" | "rows">): { width: number; height: number } {
  return { width: book.canvas.width * book.columns, height: book.canvas.height * book.rows };
}

/** コマ index の、シートの中での左上の位置（px）。 */
export function flipbookCellOrigin(book: Pick<CompiledFlipbook, "canvas" | "columns">, index: number): readonly [number, number] {
  return [(index % book.columns) * book.canvas.width, Math.floor(index / book.columns) * book.canvas.height];
}

/** 連番の上流を、コマのキャンバスを持つ 1 つのグラフとして取り出す。連番の中に、別の連番と立体は置けないので、空にする。 */
export function flipbookGraph(graph: CompiledGraph, book: CompiledFlipbook): CompiledGraph {
  return {
    ...graph,
    canvas: book.canvas,
    order: book.order,
    pacers: book.pacers,
    source: book.source,
    backSource: null,
    normalSource: null,
    flowSource: null,
    emissiveSource: null,
    outputs: [],
    flipbooks: new Map(),
    volumes: new Map(),
  };
}

/**
 * ノードの入力のうち、そのノードと同じ時刻で評価するもの。
 * 連番のノードの上流はコマの時刻で、立体のノードの上流は断面ごとに、別に描くので、それらのノードでは空になる。
 */
export function frameInputs(graph: Pick<CompiledGraph, "nodes" | "flipbooks" | "volumes">, id: string): string[] {
  if (graph.flipbooks.has(id) || graph.volumes.has(id)) return [];
  return Object.values(graph.nodes[id]?.inputs ?? {}).filter((source): source is string => source !== null);
}

/** 描画に使う全ノード。order と、order に含まれる連番と立体の上流。重複は除く。 */
export function drawnNodes(graph: CompiledGraph): string[] {
  const ids = new Set(graph.order);
  for (const id of graph.order) {
    for (const inner of (graph.flipbooks.get(id) ?? graph.volumes.get(id))?.order ?? []) ids.add(inner);
  }
  return [...ids];
}

/**
 * 出力につながらないノード（連番の上流を含む）を、フレームの時刻で描いてよいかを調べる関数を返す。
 * 連番の上流だけで使うノードは、検証ではコマの時刻しか調べない（SPEC 12 章）。フレームの時刻では、式の値が
 * 数値にならなかったり、書ける範囲を外れたりするので、確認せずに描くと、描画が終わらないことがある。
 */
export function frameTimeCheck(graph: CompiledGraph, registry: ReadonlyMap<string, NodeDef>): (id: string) => boolean {
  let times: FrameTime[] | null = null;
  return (id) => {
    const node = graph.nodes[id];
    const def = node ? registry.get(node.type) : undefined;
    if (!node || !def) return false;
    if (node.disabled === true || !Object.values(node.params).some(({ kind }) => kind === "expr" || kind === "colorExpr")) return true;
    // 状態を持つノードのために、フレームとフレームの間の時刻も描く。
    times ??= Array.from({ length: graph.canvas.frames }, (_, frame) =>
      frameMoments(graph.canvas, frame, frameSlices(graph, registry, frame)).map(({ time }) => time),
    ).flat();
    return times.every((time) => {
      const values = resolveParams(node, time);
      return Object.entries(def.params).every(([name, param]) => {
        const value = values[name];
        if (Array.isArray(value)) return (value as readonly unknown[]).every((item) => typeof item !== "number" || Number.isFinite(item));
        if (typeof value !== "number") return true;
        if (!Number.isFinite(value)) return false;
        return param.kind !== "number" || (value >= (param.hardMin ?? value) && value <= (param.hardMax ?? value));
      });
    });
  };
}
