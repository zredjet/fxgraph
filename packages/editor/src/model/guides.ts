// 粒の補助線（SPEC 14.4）の計算。プレビューに重ねる、粒の位置、進む向き、道筋と、通知の内容を作る。
//
// 粒の位置は、core の traceGuides が求める（絵を描かない）。ここでは、それを、画面に描く形にする。
// どれも、画面に依らない計算。

import { resolveParams, timeAt, traceGuides, type CompiledGraph, type CompiledNode, type GuidePoint, type NodeDef } from "@fxgraph/core";

/** 粒の絵が、キャンバスの中央から、これより離れていたら、ずれていると見なす（短辺を 1.0 とする長さ）。 */
export const OFFSET_THRESHOLD = 0.02;
/** 絵が空と見なす、不透明度の合計（0〜1 の値を、全画素で追加したもの）。 */
const EMPTY_ALPHA = 0.5;

/** 絵を動かすノードの分類。粒のノードの後ろにあると、補助線が、最終の絵とずれる。 */
export const MOVING_CATEGORIES: readonly string[] = ["transform", "distort", "particle"];

type Registry = ReadonlyMap<string, NodeDef>;

/** 補助線を出せるノード（ノード定義の guides がマーク）が、グラフに 1 つでもあるか。 */
export function hasGuideNodes(graph: CompiledGraph, registry: Registry): boolean {
  return Object.values(graph.nodes).some((node) => registry.get(node.type)?.guides === true);
}

/**
 * 補助線を出すノード。出力につながる、補助線を出せるノードの全部（評価順）。部品の中のノード（展開した後の ID）も含む。
 * only を渡したときは、そのノードだけ（補助線を出せるノードなら。出力につながっていなくても出す）。
 * only が、部品を使っているノードなら、その中の、補助線を出せるノード。
 */
export function guideTargets(graph: CompiledGraph, registry: Registry, only: string | null = null): string[] {
  const can = (id: string): boolean => {
    const node = graph.nodes[id];
    return node !== undefined && registry.get(node.type)?.guides === true;
  };
  if (only !== null && can(only)) return [only];
  // 部品を使っているノード（SPEC 2.6）を選んでいるときは、その中のノード（展開した後の ID）から探す。
  const inside = only !== null ? (graph.instances[only]?.nodes.filter(can) ?? []) : [];
  if (inside.length > 0) return inside;
  return graph.order.filter(can);
}

/** 1 つの粒の道筋。フレームの番号を、粒が進む順に並べたもの。ループ素材では、最終フレームから先頭へ続くことがある。 */
export interface Track {
  key: string;
  frames: number[];
}

/**
 * 同じ粒（key）の点を、フレームの順に結んで、道筋にする。粒が出たフレームから、消えるフレームまで。
 * ループ素材では、最終フレームと先頭のフレームも、同じ粒ならつなぐ（継ぎ目をまたいで出ている粒の道筋が、途切れない）。
 */
export function guideTracks(frames: readonly (readonly GuidePoint[])[], loop: boolean): Track[] {
  const count = frames.length;
  const present = new Map<string, boolean[]>();
  frames.forEach((points, frame) => {
    for (const point of points) {
      let row = present.get(point.key);
      if (!row) present.set(point.key, (row = new Array<boolean>(count).fill(false)));
      row[frame] = true;
    }
  });
  const tracks: Track[] = [];
  for (const [key, row] of present) {
    const before = (frame: number): boolean => (frame > 0 ? row[frame - 1]! : loop && count > 1 && row[count - 1]!);
    const starts = row.flatMap((here, frame) => (here && !before(frame) ? [frame] : []));
    // 全部のフレームに出ている粒（ループ素材で、一周ずっと見えている）は、先頭のフレームから。
    if (starts.length === 0 && row.every(Boolean)) starts.push(0);
    for (const start of starts) {
      const run: number[] = [];
      for (let step = 0; step < count; step++) {
        const frame = start + step;
        if (frame >= count && !loop) break;
        if (!row[frame % count]) break;
        run.push(frame % count);
      }
      tracks.push({ key, frames: run });
    }
  }
  return tracks;
}

/**
 * 道筋を、通過済み（今のフレームまで）と、未通過に分ける。どちらも、フレームの番号の並び。
 * 今のフレームに、その粒がいないとき。ループでなければ、今より前の道筋は通過済み、後の道筋は未通過。
 * ループ素材では、終わってからの時間が、次に始まるまでの時間より短ければ、通過済み。
 */
export function splitTrack(track: Track, frame: number, total: number, loop: boolean): { past: number[]; future: number[] } {
  const at = track.frames.indexOf(frame);
  if (at >= 0) return { past: track.frames.slice(0, at + 1), future: track.frames.slice(at) };
  const first = track.frames[0]!;
  const last = track.frames[track.frames.length - 1]!;
  const ended = loop ? (((frame - last) % total) + total) % total <= (((first - frame) % total) + total) % total : last < frame;
  return ended ? { past: track.frames, future: [] } : { past: [], future: track.frames };
}

/** 粒が出る位置（今の origin。UV）。ノードに origin がなければ null。 */
export function guideOrigin(node: CompiledNode, canvas: CompiledGraph["canvas"], frame: number): [number, number] | null {
  try {
    const origin = resolveParams(node, timeAt(frame, canvas)).origin;
    return Array.isArray(origin) && origin.length === 2 && typeof origin[0] === "number" && typeof origin[1] === "number" ? [origin[0], origin[1]] : null;
  } catch {
    return null;
  }
}

/** 粒の絵を、進む向きへ回すか（今の align）。 */
export function guideAlign(node: CompiledNode, canvas: CompiledGraph["canvas"], frame: number): boolean {
  try {
    return resolveParams(node, timeAt(frame, canvas)).align === true;
  } catch {
    return false;
  }
}

/** 絵の中心の、キャンバスの中央からのずれ（短辺を 1.0 とする長さ。右と下が正）。 */
export interface Offset {
  x: number;
  y: number;
}

/**
 * 絵の中心（不透明度の重心）の、キャンバスの中央からのずれ。絵が空なら null。
 * image は、そのノードの出力を縮めた絵（サムネイル）。縦横の比は、キャンバスと同じ。
 */
export function pictureOffset(image: { width: number; height: number; data: ArrayLike<number> }): Offset | null {
  const { width, height, data } = image;
  let total = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3]! / 255;
      if (alpha <= 0) continue;
      total += alpha;
      sumX += alpha * (x + 0.5);
      sumY += alpha * (y + 0.5);
    }
  }
  if (total < EMPTY_ALPHA) return null;
  const short = Math.min(width, height);
  return { x: (sumX / total - width / 2) / short, y: (sumY / total - height / 2) / short };
}

export function offsetLength(offset: Offset): number {
  return Math.hypot(offset.x, offset.y);
}

/** ずれの向きの名前。上、下、左、右と、その間の 4 つ。 */
export function offsetDirection(offset: Offset): string {
  const names = ["右", "右下", "下", "左下", "左", "左上", "上", "右上"];
  const turn = Math.atan2(offset.y, offset.x) / (Math.PI / 4);
  return names[((Math.round(turn) % 8) + 8) % 8]!;
}

/**
 * 粒ごとの、絵の中心（UV）。粒の位置 + ずれ × 大きさ を、絵の向きだけ回した位置。
 * ずれは、短辺を 1.0 とする長さなので、UV へ直すときに、キャンバスの縦横の比を掛ける。
 */
export function pictureCenter(point: GuidePoint, offset: Offset, canvas: { width: number; height: number }): [number, number] {
  const radians = (point.angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const short = Math.min(canvas.width, canvas.height);
  const x = (offset.x * cos - offset.y * sin) * point.size;
  const y = (offset.x * sin + offset.y * cos) * point.size;
  return [point.x + (x * short) / canvas.width, point.y + (y * short) / canvas.height];
}

/**
 * 粒のノードの後ろで、絵を動かすノード（分類が、変形、ゆがみ、粒）。粒のノードから出力までの間で、最初に見つかった 1 つ。
 * なければ null。粒のノードが、出力につながっていないときも null。
 */
export function movingNodeAfter(graph: CompiledGraph, registry: Registry, id: string): CompiledNode | null {
  const reached = new Set(graph.order);
  const seen = new Set<string>([id]);
  let front = [id];
  while (front.length > 0) {
    const next: string[] = [];
    // 評価順に見るので、粒のノードに近いものから見つかる。
    for (const candidate of graph.order) {
      if (seen.has(candidate) || !reached.has(candidate)) continue;
      const node = graph.nodes[candidate]!;
      if (!Object.values(node.inputs).some((source) => source !== null && front.includes(source))) continue;
      seen.add(candidate);
      if (MOVING_CATEGORIES.includes(registry.get(node.type)?.category ?? "")) return node;
      next.push(candidate);
    }
    front = next;
  }
  return null;
}

/** 1 つのノードの補助線。全フレームの粒と、道筋。 */
export interface GuideSet {
  node: CompiledNode;
  /** フレームごとの、見えている粒。 */
  frames: GuidePoint[][];
  tracks: Track[];
  /** フレームごと、粒（key）ごとの点。道筋を描くときに引く。 */
  points: Map<string, GuidePoint>[];
  /** 後ろで絵を動かすノード。なければ null。 */
  moving: CompiledNode | null;
  /** 絵の中心のずれを求める、粒の絵（最初の入力）につないだノードの ID。つないでいないときと、連番をつないだときは null（pictureNode）。 */
  picture: string | null;
}

/**
 * 絵の中心のずれを求める、粒の絵のノード。粒のノードの、最初の入力につないだノード。
 * 連番（SPEC 14.7）をつないだときは null。連番の絵は、コマを並べたシートなので、全体の中心は、粒の絵の中心ではない。
 * コマごとの中心も、塊が形を変えるだけで動くので、描く位置の誤りと区別できない。
 */
function pictureNode(graph: CompiledGraph, node: CompiledNode): string | null {
  const source = Object.values(node.inputs)[0] ?? null;
  return source !== null && graph.flipbooks.has(source) ? null : source;
}

/** 補助線を出すノードの補助線を、全部求める。求められなかったノードは、除く。 */
export function buildGuides(graph: CompiledGraph, registry: Registry, only: string | null = null): GuideSet[] {
  const sets: GuideSet[] = [];
  for (const id of guideTargets(graph, registry, only)) {
    let trace;
    try {
      trace = traceGuides(graph, registry, id);
    } catch {
      trace = null;
    }
    if (!trace) continue;
    const node = graph.nodes[id]!;
    sets.push({
      node,
      frames: trace.frames,
      tracks: guideTracks(trace.frames, graph.canvas.loop),
      points: trace.frames.map((points) => new Map(points.map((point) => [point.key, point]))),
      moving: movingNodeAfter(graph, registry, id),
      picture: pictureNode(graph, node),
    });
  }
  return sets;
}

/** 通知 1 つ。1 行目（太字）と、2 行目。 */
export interface GuideNote {
  kind: "offset" | "moving";
  node: string;
  title: string;
  body: string;
}

/** 粒の絵がずれているときの通知。 */
export function offsetNote(node: string, picture: string, offset: Offset, align: boolean): GuideNote {
  return {
    kind: "offset",
    node,
    title: `粒の絵（${picture}）が、中央から${offsetDirection(offset)}へ ${offsetLength(offset).toFixed(2)} ずれています`,
    body: align ? "絵は、粒の位置からずれて出ます。align がオンなので、進む向きに合わせて、粒の位置のまわりを回ります。" : "絵は、粒の位置から、そのずれの量だけずれて出ます。",
  };
}

/** 後ろのノードが、絵を動かすときの通知。 */
export function movingNote(node: string, moving: CompiledNode): GuideNote {
  return {
    kind: "moving",
    node,
    title: "補助線は、絵とずれています",
    body: `${node} の後ろの ${moving.id}（${moving.type}）が、絵を動かしています。補助線は、${node} の出力での位置です。`,
  };
}
