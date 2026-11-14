// 粒の位置を、絵を描かずに求める（SPEC 14.4）。エディタの、粒の補助線が使う。
//
// 状態を持つノードのうち、状態の進め方を純粋な計算として書いたもの（ノード定義の advance と guides）だけが対象。
// レンダラと同じ順（pace.ts）で状態を進めるので、求めた位置は、描いた絵の粒の位置と同じになる。
// WebGL にも、Node の API にも触れない。

import type { GuidePoint, NodeDef, StepContext } from "../nodes/define";
import { PREROLL_LAPS, frameMoments, frameSlices } from "./pace";
import { resolveParams } from "./resolve";
import type { CompiledGraph } from "./types";

/** あるノードの、全フレームの粒の位置。 */
export interface GuideTrace {
  /** ノード ID。 */
  node: string;
  /** フレームごとの、見えている粒。添字がフレーム番号。 */
  frames: GuidePoint[][];
}

/**
 * ノード id の、全フレームの粒の位置を求める。
 * そのノードが、粒の位置を返せないとき（ノード定義に guides がない。グラフにない）は null。
 */
export function traceGuides(graph: CompiledGraph, registry: ReadonlyMap<string, NodeDef>, id: string): GuideTrace | null {
  const node = graph.nodes[id];
  const impl = node ? registry.get(node.type)?.impl : undefined;
  if (!node || impl?.kind !== "render" || !impl.advance || !impl.guides) return null;
  const { advance, guides } = impl;
  const { canvas } = graph;
  const size = [canvas.width, canvas.height] as const;

  let state: unknown = impl.state ? impl.state() : undefined;
  const frames: GuidePoint[][] = [];
  const run = (frame: number, collect: boolean): void => {
    for (const moment of frameMoments(canvas, frame, frameSlices(graph, registry, frame))) {
      // params の中身は、定義どおりに作ってある。ノード側の細かい型へは、レンダラと同じく、ここで変換する。
      const step = {
        params: resolveParams(node, moment.time),
        size,
        t: moment.time.t,
        dt: moment.dt,
        frames: canvas.frames,
        loop: canvas.loop,
      } as unknown as StepContext;
      state = advance(state, step);
      if (collect && moment.last) frames[frame] = guides(state, step);
    }
  };
  // ループ素材では、レンダラと同じく、先頭のフレームの前に空回しする。
  if (canvas.loop) {
    for (let lap = 0; lap < PREROLL_LAPS; lap++) {
      for (let frame = 0; frame < canvas.frames; frame++) run(frame, false);
    }
  }
  for (let frame = 0; frame < canvas.frames; frame++) run(frame, true);
  return { node: id, frames };
}
