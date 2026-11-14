// 状態を持つノードを、どの時刻で、何回進めるか（SPEC 14.2）。
//
// レンダラ（絵を描く）と、粒の位置の計算（絵を描かない。trace.ts）が、同じ順で状態を進めるように、ここに 1 つだけ書く。
// WebGL にも、Node の API にも触れない。

import type { NodeDef } from "../nodes/define";
import type { FrameTime } from "./expr";
import { frameTime, resolveParams, timeAt } from "./resolve";
import type { CompiledCanvas, CompiledGraph } from "./types";

/** ループ素材で、状態を持つノードを、先頭のフレームの前に空回しする周の数。 */
export const PREROLL_LAPS = 2;
/** 1 フレームを区切る数の上限。 */
export const MAX_SLICES = 16;

/** 状態を持つノードを 1 回進める時刻。 */
export interface Moment {
  /** 何フレーム目のための計算か。 */
  frame: number;
  /** 式が使う時間。区切りの途中では、frame は小数になる。 */
  time: FrameTime;
  /** この 1 回で進む t の幅。 */
  dt: number;
  /** 同じフレームの、2 つ目より後の区切りか。 */
  continuing: boolean;
  /** フレームの時刻か（区切りの途中ではない）。絵を読み出すのは、ここだけ。 */
  last: boolean;
}

/** 1 フレームで進む t の幅。ループなら 1 ÷ frames、ループでなければ 1 ÷ (frames − 1)。frames が 1 なら 1。 */
export function frameStep(canvas: CompiledCanvas): number {
  const { frames, loop } = canvas;
  return frames <= 1 ? 1 : loop ? 1 / frames : 1 / (frames - 1);
}

/**
 * frame を、いくつに区切って計算するか。出力につながる、状態を持つノード（graph.pacers）が求める数の、いちばん大きいもの。
 * 途中のノードを描くときも、出力につながるノードから決める（最終の絵のときと、同じ区切りになる）。
 */
export function frameSlices(graph: CompiledGraph, registry: ReadonlyMap<string, NodeDef>, frame: number): number {
  const { canvas, nodes } = graph;
  // ループでない素材の先頭のフレームには、前がない。
  if (!canvas.loop && frame === 0) return 1;
  let slices = 1;
  for (const id of graph.pacers) {
    const node = nodes[id];
    const impl = node ? registry.get(node.type)?.impl : undefined;
    if (!node || impl?.kind !== "render" || !impl.substeps) continue;
    const wanted = impl.substeps(resolveParams(node, timeAt(frame, canvas)));
    if (Number.isFinite(wanted)) slices = Math.max(slices, Math.min(MAX_SLICES, Math.floor(wanted)));
  }
  return slices;
}

/**
 * frame のために、状態を持つノードを進める時刻を、順に並べる。slices 個。最後の 1 つが、フレームの時刻。
 * 区切りの時刻は、フレーム番号で数えて frame − 1 + j ÷ slices（j = 1〜slices）。
 */
export function frameMoments(canvas: CompiledCanvas, frame: number, slices: number): Moment[] {
  const { frames, loop } = canvas;
  const dt = frameStep(canvas) / slices;
  const moments: Moment[] = [];
  for (let j = 1; j <= slices; j++) {
    const moment = j === slices ? frame : frame - 1 + j / slices;
    // ループ素材の先頭のフレームの手前は、最終フレームの後ろ。
    const position = loop && frames > 0 ? ((moment % frames) + frames) % frames : moment;
    moments.push({
      frame,
      time: { t: frameTime(position, frames, loop), frame: position, frames },
      dt,
      continuing: j > 1,
      last: j === slices,
    });
  }
  return moments;
}
