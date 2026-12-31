// 帯と、その下のハンドル（SPEC 14.3。設計キャンバスの 4 段目「色の帯を直す」「vec2 と色の動きを、ドラッグして直す」）。
//
// グラデーションの色（横が位置）、色のキー（横が時間）、色のトゥイーン（横が時間）の 3 つが、同じ帯を使う。
// ハンドルを横に引くと、位置（時刻）が変わる。バーから下へ引き離すと、消す。バーの上にポインタを置くと、追加する位置に
// 点線のハンドルが出て、クリックで追加する。何を書くかは、バーごとの内容（BandModel）が決める。

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { JsonValue } from "@fxgraph/core";
import { round4 } from "../model/values";
import type { CurveWriters } from "./CurveEditor";

/** ドラッグしたと見なす、ポインタの動き（px）。 */
const DRAG_START = 3;
/** ハンドルを、下の端から、これより下へ引き離すと、消す（px）。 */
const REMOVE_DISTANCE = 28;
/** バーとハンドルの高さ（px）。ハンドルの下の端は、ここ。 */
const HANDLE_BOTTOM = 50;

/** ハンドル 1 つ。 */
export interface BandStop {
  /** 横の位置（0〜1）。グラデーションなら位置、色のキーとトゥイーンなら時刻。 */
  pos: number;
  /** ハンドルに塗る色。分からなければ null。 */
  color: string | null;
  /** 透明（アルファが 0）。斜めの線を入れる。 */
  transparent: boolean;
  /** ハンドルの下に出すマーク。式なら「式」、調整値なら「$」。 */
  mark: "" | "式" | "$";
  /** 読み上げる名前。「2 つ目の色。位置 0.3」。pos は、今の位置（ドラッグ中は、動かした先）。 */
  label: (pos: number) => string;
}

/** 帯の内容。帯ごとに、何を描いて、何を書くかを決める。 */
export interface BandModel {
  stops: BandStop[];
  /** 帯の絵（CSS の linear-gradient の内容）。描けないときは、空。 */
  css: string;
  /** 帯の、読み上げる名前。 */
  describe: string;
  /** 今の時刻（0〜1）。線を出す。横が位置の帯（グラデーション）には、ない。 */
  now?: number;
  /** ポインタの位置を、書く位置にする（吸いつき）。free は、Shift を押している間。 */
  snap: (pos: number, free: boolean) => number;
  /** ハンドルを pos へ動かした後の値と、動かした先（隣は追い越せない）。動かせなければ null（式で書いた時刻）。 */
  move: (index: number, pos: number) => { value: JsonValue; pos: number } | null;
  /** 矢印キーで 1 つ動かした後の値。動かなければ null。 */
  nudge: (index: number, direction: -1 | 1) => JsonValue | null;
  /** その位置の、今の色。追加できない帯（トゥイーン）には、ない。 */
  colorAt?: (pos: number) => string | null;
  /** その位置に追加する。追加せずに、今あるハンドルを選ぶだけのときは、value がない。 */
  add?: (pos: number) => { value?: JsonValue; index: number };
  /** ハンドルを消した後の値。消せなければ null（数が足りない）。消せない帯（トゥイーン）には、ない。 */
  remove?: (index: number) => JsonValue | null;
}

/** バーの上で、追加しようとしている位置と、その位置の今の色。 */
export interface BandHover {
  pos: number;
  color: string;
}

interface StopDrag {
  pointerId: number;
  index: number;
  startX: number;
  startY: number;
  /** ドラッグを開始した位置と、ハンドルの中心のずれ。 */
  offsetX: number;
  moved: boolean;
  /** バーから下へ引き離している（指を離すと、消す）。 */
  removing: boolean;
  /** ドラッグ開始時の内容。ドラッグ中のハンドルは、これから描く（消す前の並びのまま）。動かした後の値も、これから作る。 */
  model: BandModel;
  /** ドラッグ開始時の位置。 */
  origin: number;
  /** 今のハンドルの位置。 */
  pos: number;
  next: JsonValue | null;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** ハンドルの位置（左端）。バーは、左右に 8px ずつ内側にある。 */
function handleLeft(pos: number): string {
  return `calc((100% - 16px) * ${round4(clamp01(pos))})`;
}

/** 帯の中の線の位置。 */
function lineLeft(pos: number): string {
  return `calc(8px + (100% - 16px) * ${round4(clamp01(pos))})`;
}

function Handle({ color, transparent, chosen, dashed }: { color: string | null; transparent: boolean; chosen?: boolean; dashed?: "ghost" | "add" }): ReactNode {
  const outline = chosen ? "M 8 0.5 L 15.5 7 L 15.5 19.5 L 0.5 19.5 L 0.5 7 Z" : "M 8 1.5 L 14.5 7 L 14.5 18.5 L 1.5 18.5 L 1.5 7 Z";
  const fill = dashed === "ghost" ? "none" : transparent || color === null ? "var(--bg-subtle)" : color;
  return (
    <svg width={16} height={20} viewBox="0 0 16 20" aria-hidden="true">
      <path
        d={outline}
        style={{
          fill,
          stroke: chosen || dashed === "add" ? "var(--primary)" : "var(--border-strong)",
          strokeWidth: chosen ? 2.5 : 1.5,
          strokeLinejoin: "round",
          ...(dashed ? { strokeDasharray: "3 2" } : {}),
        }}
      />
      {transparent && !dashed && <path d="M 3.5 16.5 L 12.5 8.5" style={{ fill: "none", stroke: "var(--border-strong)", strokeWidth: 1.5, strokeLinecap: "round" }} />}
      {dashed === "add" && <path d="M 8 9.5 V 16 M 4.75 12.75 H 11.25" style={{ fill: "none", stroke: "#1a1a1a", strokeWidth: 1.5, strokeLinecap: "round" }} />}
    </svg>
  );
}

export function StopBand({
  model,
  disabled,
  selected,
  onSelect,
  onHover,
  onRemoving,
  write,
  commit,
  preview,
}: {
  model: BandModel;
  disabled: boolean;
  /** 選んでいるハンドル。選ばない帯（トゥイーン）は null。 */
  selected: number | null;
  onSelect: (index: number) => void;
  onHover?: (hover: BandHover | null) => void;
  /** ハンドルを、バーから下へ引き離している間は true。 */
  onRemoving?: (removing: boolean) => void;
} & CurveWriters): ReactNode {
  const container = useRef<HTMLDivElement | null>(null);
  const drag = useRef<StopDrag | null>(null);
  const [active, setActive] = useState<StopDrag | null>(null);
  const [hover, setHover] = useState<BandHover | null>(null);

  const finish = (value: JsonValue | null): void => {
    if (!drag.current) return;
    drag.current = null;
    setActive(null);
    onRemoving?.(false);
    if (value !== null) commit(value);
    else preview(null);
  };
  const cancel = useRef(() => finish(null));
  cancel.current = () => finish(null);
  const dragging = active !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") cancel.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dragging]);
  useEffect(() => () => cancel.current(), []);

  // ドラッグ中は、ドラッグ開始時の並びで、ハンドルを描く（消そうとしているハンドルも、残しておく）。
  const stops = active ? active.model.stops : model.stops;
  const positionOfStop = (index: number): number => (active && active.index === index ? active.pos : stops[index]!.pos);
  const marks = stops.some((stop) => stop.mark !== "");
  const canAdd = !disabled && model.add !== undefined && model.colorAt !== undefined;

  /** ポインタの横の位置から、帯の中の位置（0〜1）。 */
  const positionOf = (clientX: number): number => {
    const rect = container.current!.getBoundingClientRect();
    return clamp01((clientX - rect.left - 8) / Math.max(1, rect.width - 16));
  };
  const leave = (): void => {
    setHover(null);
    onHover?.(null);
  };

  const onPointerDown = (index: number) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !container.current) return;
    onSelect(index);
    leave();
    if (disabled) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = container.current.getBoundingClientRect();
    const pos = model.stops[index]!.pos;
    drag.current = {
      pointerId: event.pointerId,
      index,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - (rect.left + 8 + (rect.width - 16) * pos),
      moved: false,
      removing: false,
      model,
      origin: pos,
      pos,
      next: null,
    };
    setActive(drag.current);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !container.current) return;
    if (!current.moved && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_START) return;
    const rect = container.current.getBoundingClientRect();
    // 引き離して消せるのは、消せる帯で、消した後の数が足りるときだけ。
    const removed = event.clientY > rect.top + HANDLE_BOTTOM + REMOVE_DISTANCE ? (current.model.remove?.(current.index) ?? null) : null;
    const target = current.model.move(current.index, current.model.snap(positionOf(event.clientX - current.offsetX), event.shiftKey));
    const removing = removed !== null;
    const pos = target?.pos ?? current.origin;
    const next = removing ? removed : (target?.value ?? null);
    if (removing !== current.removing) onRemoving?.(removing);
    drag.current = { ...current, moved: true, removing, pos, next };
    setActive(drag.current);
    preview(next);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    // 元の位置へ戻したときは、書かない（色だけを並べたグラデーションを、[位置, 色] に直すだけ、にしない）。
    const changed = current.next !== null && (current.removing || current.pos !== current.origin);
    if (changed && current.removing) onSelect(Math.max(0, Math.min(current.index, current.model.stops.length - 2)));
    finish(changed ? current.next : null);
  };

  const onKeyDown = (index: number) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || drag.current || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    const next = model.nudge(index, event.key === "ArrowLeft" ? -1 : 1);
    if (next !== null) write(next);
  };

  const hoverAt = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!canAdd || drag.current) return;
    const pos = model.snap(positionOf(event.clientX), event.shiftKey);
    const color = model.colorAt!(pos);
    if (color === null) return leave();
    setHover({ pos, color });
    onHover?.({ pos, color });
  };

  /** バーの上をクリック。その位置に、その位置の今の色を追加する（絵は変わらない）。 */
  const add = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!canAdd || event.button !== 0) return;
    const result = model.add!(model.snap(positionOf(event.clientX), event.shiftKey));
    if (result.value !== undefined) commit(result.value);
    onSelect(result.index);
    leave();
  };

  return (
    <div ref={container} className={marks ? "fx-gradient fx-gradient--marks" : "fx-gradient"}>
      <div className="fx-gradient__band fx-checker" role="img" aria-label={model.describe} data-disabled={!canAdd || undefined} onPointerMove={hoverAt} onPointerLeave={leave} onClick={add}>
        <span style={model.css !== "" ? { background: `linear-gradient(to right, ${model.css})` } : undefined} />
      </div>
      {model.now !== undefined && hover === null && <span className="fx-gradient__line" style={{ left: lineLeft(model.now) }} aria-hidden="true" />}
      {hover !== null && <span className="fx-gradient__line" style={{ left: lineLeft(hover.pos) }} aria-hidden="true" />}
      {active?.moved && (
        <span className="fx-gradient__handle fx-gradient__handle--still" style={{ left: handleLeft(active.origin) }} aria-hidden="true">
          <Handle color={null} transparent={false} dashed="ghost" />
        </span>
      )}
      {stops.map((stop, index) => {
        const chosen = index === selected;
        const pos = positionOfStop(index);
        return (
          <button
            key={index}
            type="button"
            className="fx-gradient__handle"
            data-index={index}
            data-removing={(active?.index === index && active.removing) || undefined}
            style={{ left: handleLeft(pos) }}
            aria-label={stop.label(pos)}
            aria-pressed={selected === null ? undefined : chosen}
            onPointerDown={onPointerDown(index)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => finish(null)}
            onKeyDown={onKeyDown(index)}
            onFocus={() => onSelect(index)}
          >
            <Handle color={stop.color} transparent={stop.transparent} chosen={chosen} />
          </button>
        );
      })}
      {hover !== null && (
        <span className="fx-gradient__handle fx-gradient__handle--still" style={{ left: handleLeft(hover.pos) }} aria-hidden="true">
          <Handle color={hover.color} transparent={false} dashed="add" />
        </span>
      )}
      {stops.map((stop, index) =>
        stop.mark === "" ? null : (
          <span key={index} className={stop.mark === "$" ? "fx-gradient__mark fx-mono" : "fx-gradient__mark"} data-chosen={index === selected || undefined} style={{ left: handleLeft(positionOfStop(index)) }} aria-hidden="true">
            {stop.mark}
          </span>
        ),
      )}
    </div>
  );
}
