// 粒の補助線（SPEC 14.4。設計キャンバスの 5 段目「粒の補助線」の案 A）。
//
// プレビューの絵の上に、粒の位置（点）、進む向き（矢印）、道筋（線）を重ねる。「調整」画面のプレビューでも、
// 「グラフ」画面の小さいプレビューでも、同じ部品を使う。書き出す絵には入らない（画面にだけ重ねる）。

import { useId, useMemo, useRef, type ReactNode } from "react";
import { registry, type CompiledGraph, type GuidePoint } from "@fxgraph/core";
import { Button } from "../aizome/components";
import {
  OFFSET_THRESHOLD,
  buildGuides,
  guideAlign,
  guideOrigin,
  hasGuideNodes,
  movingNote,
  offsetLength,
  offsetNote,
  pictureCenter,
  pictureOffset,
  splitTrack,
  type GuideNote,
  type GuideSet,
  type Offset,
} from "../model/guides";
import { useEditor, usePreviewVersion, useSession, useUi } from "./state";

// 補助線の色。エフェクトを見るための絵の上に描くので、絵の地の色と同じく、Aizome のトークンではなく、値を直接書く（SPEC 14.4）。
const GUIDE_COLOR = "#7fd4ff";
const OFFSET_COLOR = "#ffe08a";
/** 矢印の長さ（px）。画面の上で一定（プレビューの拡大率で変えない）。 */
const ARROW_LENGTH = 14;

/** 補助線の読み方。補助線を出している間、プレビューの下に出す。 */
export const GUIDE_LEGEND = "点: 粒の位置　矢印: 進む向き　線: 道筋（実線は通った分、破線はこれから）";

/** プレビューに重ねるもの。 */
export interface GuideView {
  /** 補助線を出せるノードが、グラフにあるか。なければ、ボタンを押せない。 */
  available: boolean;
  /** 補助線を出しているか。 */
  on: boolean;
  frame: number;
  canvas: CompiledGraph["canvas"] | null;
  sets: GuideSet[];
  /** ノード ID ごとの、粒の絵のずれ。ずれていなければ、入っていない。 */
  offsets: Map<string, Offset>;
  notes: GuideNote[];
}

/**
 * 今のグラフとフレームから、プレビューに重ねる補助線を作る。
 * only は、そのノードの分だけを出すとき（「グラフ」画面で、粒のノードを選んでいる間）。
 * 検証を通らない間は、直前に描けたグラフの補助線を出す（プレビューの絵と同じ）。
 */
export function useGuideView(only: string | null): GuideView {
  const { engine } = useEditor();
  const { guides: on, frame } = useUi();
  const { model } = useSession();
  const version = usePreviewVersion();
  const last = useRef<CompiledGraph | null>(null);
  if (model.compiled) last.current = model.compiled;
  const graph = last.current;

  const available = useMemo(() => graph !== null && hasGuideNodes(graph, registry), [graph]);
  const sets = useMemo(() => (on && graph ? buildGuides(graph, registry, only) : []), [on, graph, only]);

  // 粒の絵のずれ。絵（in）につないだノードの、今のフレームのサムネイルから、不透明度の重心を求める。
  const needsPicture = sets.some((set) => set.picture !== null);
  const thumbnails = useMemo(() => (needsPicture ? engine.thumbnails(frame) : null), [engine, frame, version, needsPicture]);
  return useMemo(() => {
    const offsets = new Map<string, Offset>();
    const notes: GuideNote[] = [];
    if (graph) {
      for (const set of sets) {
        const image = set.picture !== null ? thumbnails?.get(set.picture) : undefined;
        const offset = image ? pictureOffset(image) : null;
        if (offset && offsetLength(offset) > OFFSET_THRESHOLD && set.picture !== null) {
          offsets.set(set.node.id, offset);
          notes.push(offsetNote(set.node.id, set.picture, offset, guideAlign(set.node, graph.canvas, frame)));
        }
        if (set.moving) notes.push(movingNote(set.node.id, set.moving));
      }
    }
    return { available, on, frame, canvas: graph?.canvas ?? null, sets, offsets, notes };
  }, [available, on, frame, graph, sets, thumbnails]);
}

/** 「補助線」のボタン。押した状態が分かる。選んだ状態は、ブラウザに覚えておく。 */
export function GuideToggle({ view }: { view: GuideView }): ReactNode {
  const { ui } = useEditor();
  return (
    <Button
      variant="secondary"
      size="sm"
      className="fx-toggle"
      aria-pressed={view.on}
      disabled={!view.available}
      title={view.available ? "粒の位置、進む向き、道筋を、プレビューに重ねます。書き出す絵には、入りません。" : "補助線を出せるノード（particle.simulate）が、このグラフにありません。"}
      onClick={() => ui.set({ guides: !view.on })}
    >
      補助線
    </Button>
  );
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** プレビューの絵の上に重ねる補助線。width と height は、絵を出している大きさ（px）。 */
export function GuideOverlay({ view, width, height }: { view: GuideView; width: number; height: number }): ReactNode {
  const arrow = useId();
  const { canvas, frame, sets } = view;
  if (!view.on || !canvas || sets.length === 0 || width <= 0 || height <= 0) return null;
  const px = (point: { x: number; y: number }): [number, number] => [round1(point.x * width), round1(point.y * height)];
  const line = (set: GuideSet, frames: readonly number[], key: string): string =>
    frames
      .map((index, step) => {
        const point = set.points[index]?.get(key);
        if (!point) return "";
        const [x, y] = px(point);
        return `${step === 0 ? "M" : "L"} ${x} ${y}`;
      })
      .join(" ");

  let count = 0;
  const layers = sets.map((set) => {
    const now: GuidePoint[] = set.frames[frame] ?? [];
    count += now.length;
    const past: string[] = [];
    const future: string[] = [];
    for (const track of set.tracks) {
      const parts = splitTrack(track, frame, canvas.frames, canvas.loop);
      if (parts.past.length > 1) past.push(line(set, parts.past, track.key));
      if (parts.future.length > 1) future.push(line(set, parts.future, track.key));
    }
    const origin = guideOrigin(set.node, canvas, frame);
    const offset = view.offsets.get(set.node.id);
    const centers = offset ? now.map((point) => ({ from: px(point), to: px({ x: pictureCenter(point, offset, canvas)[0], y: pictureCenter(point, offset, canvas)[1] }) })) : [];
    return (
      <g key={set.node.id} data-guide-node={set.node.id}>
        {origin && (
          <path
            data-guide="origin"
            d={`M ${round1(origin[0] * width - 5)} ${round1(origin[1] * height)} H ${round1(origin[0] * width + 5)} M ${round1(origin[0] * width)} ${round1(origin[1] * height - 5)} V ${round1(origin[1] * height + 5)}`}
            style={{ fill: "none", stroke: GUIDE_COLOR, strokeWidth: 1, opacity: 0.6 }}
          />
        )}
        {past.length > 0 && <path data-guide="past" d={past.join(" ")} style={{ fill: "none", stroke: GUIDE_COLOR, strokeWidth: 1.25 }} />}
        {future.length > 0 && <path data-guide="future" d={future.join(" ")} style={{ fill: "none", stroke: GUIDE_COLOR, strokeWidth: 1.25, strokeDasharray: "3 4", opacity: 0.75 }} />}
        {centers.length > 0 && (
          <path data-guide="offset" d={centers.map(({ from, to }) => `M ${from[0]} ${from[1]} L ${to[0]} ${to[1]}`).join(" ")} style={{ fill: "none", stroke: OFFSET_COLOR, strokeWidth: 1.5 }} />
        )}
        {now.map((point) => {
          const [x, y] = px(point);
          const radians = (point.heading * Math.PI) / 180;
          return (
            <path
              key={point.key}
              data-guide="arrow"
              d={`M ${x} ${y} L ${round1(x + Math.cos(radians) * ARROW_LENGTH)} ${round1(y + Math.sin(radians) * ARROW_LENGTH)}`}
              markerEnd={`url(#${arrow})`}
              style={{ fill: "none", stroke: GUIDE_COLOR, strokeWidth: 1.5 }}
            />
          );
        })}
        {now.map((point) => {
          const [x, y] = px(point);
          return <circle key={point.key} data-guide="point" data-key={point.key} cx={x} cy={y} r={2.5} style={{ fill: "#ffffff", stroke: GUIDE_COLOR, strokeWidth: 1 }} />;
        })}
        {centers.map(({ to }, index) => (
          <circle key={index} data-guide="center" cx={to[0]} cy={to[1]} r={3} style={{ fill: "none", stroke: OFFSET_COLOR, strokeWidth: 1.5 }} />
        ))}
      </g>
    );
  });

  return (
    <svg
      className="fx-guides"
      width={width}
      height={height}
      viewBox={`0 0 ${round1(width)} ${round1(height)}`}
      role="img"
      aria-label={`粒の補助線。粒が ${count} 個。粒ごとに、位置の点、進む向きの矢印、道筋の線がある。道筋は、通った分が実線、これからの分が破線`}
    >
      <defs>
        <marker id={arrow} viewBox="0 0 8 8" refX={7} refY={4} markerWidth={6} markerHeight={6} orient="auto">
          <path d="M 0 0.5 L 8 4 L 0 7.5 Z" style={{ fill: GUIDE_COLOR }} />
        </marker>
      </defs>
      {layers}
    </svg>
  );
}

/** プレビューの下に出す、補助線の読み方と、知らせ。補助線を出していなければ、何も出さない。 */
export function GuideNotes({ view }: { view: GuideView }): ReactNode {
  if (!view.on || view.sets.length === 0) return null;
  return (
    <>
      <p className="fx-caption fx-guide-legend">{GUIDE_LEGEND}</p>
      {view.notes.map((note) => (
        <div key={`${note.kind}:${note.node}`} className="fx-guide-note" role="status" data-kind={note.kind}>
          <span className="fx-guide-note__title">{note.title}</span>
          <span className="fx-guide-note__body">{note.body}</span>
        </div>
      ))}
    </>
  );
}
