// フレームごとの統計と、描画結果からの警告（SPEC 11 章）。
// 計算ロジック本体は @fxgraph/core（packages/core/src/graph/stats.ts）にあり、CLI とエディタで共有する。

import { cellWarnings, frameStats, sliceWarnings, type CompiledGraph, type FrameStats, type LoopSeam, type RenderWarning } from "@fxgraph/core";
import type { RenderWorker } from "./browser";

/**
 * 描画に使う連番（SPEC 14.7）のコマと、立体（SPEC 14.8）の断面の、端切れを調べる。
 * worker で graph を開いて、全フレームを描いた後に呼ぶ（立体は、描いたときの結果を使う）。
 */
export async function nodeWarnings(worker: RenderWorker, graph: CompiledGraph): Promise<RenderWarning[]> {
  const warnings: RenderWarning[] = [];
  for (const id of graph.order) {
    const book = graph.flipbooks.get(id);
    if (!book) continue;
    const cells = await worker.renderFlipbook(id, book);
    warnings.push(...cellWarnings(id, cells.map((cell, index) => frameStats(index, cell, book.canvas.width, book.canvas.height))));
  }
  if (graph.volumes.size > 0) warnings.push(...sliceWarnings(await worker.clippedSlices()));
  return warnings;
}

export { cellWarnings, frameDifference, frameStats, loopSeam, renderWarnings, type FrameStats, type LoopSeam, type RenderWarning } from "@fxgraph/core";

/** stats.json の内容。フレーム 1 つを 1 行に書く。 */
export function formatStatsJson(stats: readonly FrameStats[], warnings: readonly RenderWarning[], seam: LoopSeam | null = null): string {
  const frameLines = stats.map((frame) => {
    const bbox = frame.bbox ? `[${frame.bbox.join(", ")}]` : "null";
    return `    { "frame": ${frame.frame}, "coverage": ${frame.coverage}, "solid": ${frame.solid}, "white": ${frame.white}, "bbox": ${bbox}, "maxAlpha": ${frame.maxAlpha}, "touchesEdge": ${frame.touchesEdge} }`;
  });
  const warningLines = warnings.map((warning) => {
    const fields = [`"code": ${JSON.stringify(warning.code)}`, `"message": ${JSON.stringify(warning.message)}`];
    if (warning.hint) fields.push(`"hint": ${JSON.stringify(warning.hint)}`);
    if (warning.frames) fields.push(`"frames": [${warning.frames.join(", ")}]`);
    return `    { ${fields.join(", ")} }`;
  });
  const list = (lines: string[]): string => (lines.length === 0 ? "[]" : `[\n${lines.join(",\n")}\n  ]`);
  const seamLine = seam ? `  "loopSeam": { "seam": ${seam.seam}, "typical": ${seam.typical} },\n` : "";
  return `{\n  "frames": ${list(frameLines)},\n${seamLine}  "warnings": ${list(warningLines)}\n}\n`;
}
