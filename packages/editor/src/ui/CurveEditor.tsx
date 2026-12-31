// 曲線の点を、ドラッグして直す（SPEC 14.3。設計キャンバスの 4 段目「曲線を直す 案 A：インスペクタの中で」
// 「vec2 と色の動きを、ドラッグして直す」）。
//
// 数値と vec2 の、キー（ひし形の点）とトゥイーン（丸い点）。vec2 は、成分ごとに点がある（実線が X、破線が Y）。
// ドラッグ中は、画面とプレビューだけを変え（preview）、指を離した時に、ファイルへ 1 回で書く（commit）。

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { formatEaseSpec, isCubicBezierEase, type CompiledCanvas, type CubicBezierEase, type EaseSpec, type FrameTime, type JsonObject, type JsonValue, type ParamDef } from "@fxgraph/core";
import { Icon } from "../aizome/components";
import {
  EASE_MENU,
  KEYS_ORDER,
  curveSeries,
  easeIconPath,
  frameAt,
  frameSpan,
  insertKey,
  moveKey,
  plotBox,
  plotPath,
  plotRange,
  plotTime,
  plotValue,
  plotX,
  plotY,
  seriesPoints,
  snapTime,
  snapValue,
  timeOf,
  valueAt,
  vec2Range,
  withKey,
  withTweenKey,
  type PlotBox,
  type RawKey,
  type ValueRange,
} from "../model/curve";
import { ordinal } from "../model/labels";
import { decimalsOf, numericText, round4, sliderRange, sliderStep } from "../model/values";
import { Layer, useLayer } from "./common";
import { atTime, useField } from "./field-context";

export type NumberDef = Extract<ParamDef, { kind: "number" }>;
export type Vec2Def = Extract<ParamDef, { kind: "vec2" }>;
/** 曲線で直せる値。数値か、vec2。 */
export type CurveDef = NumberDef | Vec2Def;

/** 点をドラッグして直す欄の、書き込みの 3 つの形。 */
export interface CurveWriters {
  /** 書く。続けて書いたものは、元に戻す 1 回にまとまる（キーボードで動かすとき）。 */
  write: (value: JsonValue) => void;
  /** ドラッグして動かした結果を書く。元に戻す 1 回になる。 */
  commit: (value: JsonValue) => void;
  /** ドラッグ中。画面とプレビューだけを変える。null で、やめる。 */
  preview: (value: JsonValue | null) => void;
}

/** ドラッグしたと見なす、ポインタの動き（px）。これより小さければ、押しただけ（選ぶだけ）。 */
const DRAG_START = 3;
const AXIS_NAMES = ["X", "Y"] as const;
/** vec2 の、X の点と Y の点が、これより近いとき（px）は、重なっていると見なす。 */
const SPREAD_NEAR = 8;
/** 重なっている X の点と Y の点を、左右へずらす量（px）。2 つの点は、10px 離れる。 */
const SPREAD = 5;
// vec2 の点の、ドラッグできる範囲は、半径 7px（数値は 11px）。ずらした 2 つの点の中心が、互いの範囲に入らない大きさにしてある。

/**
 * vec2 の、X の点と Y の点が重なるとき（値が同じ。中心が [0.5, 0.5] など）に、点を横へずらす量。
 * ずらさないと、下になった点をドラッグできない。X を左、Y を右へ。枠の端では、内側へだけずらす。
 * ずらすのは、絵だけ。時刻は変わらない。
 */
function spreadOf(ys: readonly number[], axis: number, x: number, box: PlotBox): number {
  if (ys.length !== 2 || Math.abs(ys[0]! - ys[1]!) >= SPREAD_NEAR) return 0;
  if (x - SPREAD < box.left - 4) return axis === 0 ? 0 : SPREAD * 2;
  if (x + SPREAD > box.right + 4) return axis === 0 ? -SPREAD * 2 : 0;
  return axis === 0 ? -SPREAD : SPREAD;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function axisText(value: number): string {
  return String(round4(value));
}

/**
 * 縦の範囲の元と、縦の刻み。数値は、その値のスライダーの範囲と刻み（SPEC 14.1「画面の実装」）。
 * vec2 には、スライダーがないので、既定値から決める（model/curve の vec2Range）。厳密な範囲は、数値にだけある。
 */
export function scaleOf(def: CurveDef): { range: [number, number]; step: number; limit: { hardMin?: number; hardMax?: number } } {
  if (def.kind === "vec2") {
    const range = vec2Range(def.default);
    return { range, step: sliderStep(range[0], range[1], false), limit: {} };
  }
  const range = sliderRange(def, def.default);
  return { range, step: sliderStep(range[0], range[1], false), limit: def };
}

/** 欄の幅（px）。曲線は、欄の幅に合わせて描く（文字や点が、横に伸びないように）。 */
function useWidth(): [(element: SVGSVGElement | null) => void, SVGSVGElement | null, number] {
  const [element, setElement] = useState<SVGSVGElement | null>(null);
  const [width, setWidth] = useState(288);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = (): void => {
      const measured = Math.round(element.getBoundingClientRect().width);
      if (measured > 0) setWidth(measured);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, element, width];
}

/** 曲線の枠。目盛り、フレームの刻み、今の時刻の線。低い枠（compact）には、目盛りの数字と刻みを出さない。 */
function Frame({
  setElement,
  box,
  range,
  canvas,
  now,
  label,
  compact,
  onDoubleClick,
  children,
}: {
  setElement: (element: SVGSVGElement | null) => void;
  box: PlotBox;
  range: ValueRange;
  canvas: Pick<CompiledCanvas, "frames" | "loop">;
  /** 今の時刻。線を出さないときは null（ドラッグ中）。 */
  now: number | null;
  label: string;
  compact?: boolean;
  onDoubleClick?: (event: ReactMouseEvent<SVGSVGElement>) => void;
  children: ReactNode;
}): ReactNode {
  const span = frameSpan(canvas);
  const middle = (box.top + box.bottom) / 2;
  const grid = [
    `M ${box.left} ${box.top} H ${box.right}`,
    `M ${box.left} ${middle} H ${box.right}`,
    `M ${box.left} ${box.bottom} H ${box.right}`,
    ...[0, 0.25, 0.5, 0.75, 1].map((u) => `M ${round1(plotX(u, box))} ${box.top} V ${box.bottom}`),
  ].join(" ");
  // フレームの刻み。細かすぎるときは、間引く（刻みの間が 4px より狭くならないように）。
  const every = Math.max(1, Math.ceil(span / ((box.right - box.left) / 4)));
  const ticks = Array.from({ length: Math.floor(span / every) + 1 }, (_, index) => `M ${round1(plotX((index * every) / span, box))} ${box.bottom} v 5`).join(" ");
  return (
    <svg
      ref={setElement}
      className={compact ? "fx-plot fx-plot--compact" : "fx-plot"}
      height={box.height}
      viewBox={`0 0 ${box.width} ${box.height}`}
      role="group"
      aria-label={label}
      {...(onDoubleClick ? { onDoubleClick } : {})}
    >
      <path className="fx-plot__grid" d={grid} />
      {!compact && (
        <>
          <path className="fx-plot__ticks" d={ticks} />
          <text className="fx-plot__text" x={box.left + 4} y={box.top - 3}>
            {axisText(range.max)}
          </text>
          <text className="fx-plot__text" x={box.left + 4} y={box.bottom - 3}>
            {axisText(range.min)}
          </text>
          <text className="fx-plot__text" x={box.left} y={box.bottom + 16}>
            0
          </text>
          <text className="fx-plot__text" x={(box.left + box.right) / 2} y={box.bottom + 16} textAnchor="middle">
            0.5
          </text>
          <text className="fx-plot__text" x={box.right} y={box.bottom + 16} textAnchor="end">
            1
          </text>
        </>
      )}
      {now !== null && <path className="fx-plot__now" d={`M ${round1(plotX(now, box))} 4 V ${box.bottom + 4}`} />}
      {children}
    </svg>
  );
}

/** ドラッグしている点の、今の時刻と値。点の右（入りきらなければ左）に出す。 */
function Tip({ x, y, box, text }: { x: number; y: number; box: PlotBox; text: string }): ReactNode {
  const width = 132;
  const left = x + 19 + width <= box.width - 4 ? x + 19 : Math.max(4, x - 19 - width);
  const top = Math.min(box.bottom - 24, Math.max(4, y - 13));
  return (
    <g className="fx-plot__tip">
      <rect x={round1(left)} y={round1(top)} width={width} height={24} rx={4} />
      <text x={round1(left + 8)} y={round1(top + 16)}>
        {text}
      </text>
    </g>
  );
}

/** ドラッグしている途中の、点から軸への点線と、点のまわりのマーク。 */
function Guides({ x, y, box }: { x: number; y: number; box: PlotBox }): ReactNode {
  return (
    <>
      <path className="fx-plot__guide" d={`M ${round1(x)} ${round1(y)} V ${box.bottom + 5} M ${box.left} ${round1(y)} H ${round1(x)}`} />
      <circle className="fx-plot__halo" cx={round1(x)} cy={round1(y)} r={12} />
    </>
  );
}

/** 吸いついている時刻の説明。「フレーム 6（t = 0.33）に吸いついています」。 */
function snapText(t: number, canvas: Pick<CompiledCanvas, "frames" | "loop">, free: boolean): string {
  const frame = free ? null : frameAt(t, canvas);
  if (frame === null) return `吸いつきを外しています（t = ${t.toFixed(3)}）`;
  // ループの t = 1 は、一周して先頭に戻る時刻。その番号のフレームはない。
  if (frame >= canvas.frames) return `t = ${t.toFixed(2)}（一周して、先頭に戻る時刻）に吸いついています`;
  return `フレーム ${frame + 1}（t = ${t.toFixed(2)}）に吸いついています`;
}

/** 今の時刻での値の説明。数値は「t = 0.40 のとき 0.56」、vec2 は「実線が X、破線が Y。t = 0.40 のとき X 0.50、Y 0.32」。 */
function nowText(time: FrameTime, now: readonly number[]): string {
  const at = atTime(time);
  const text = (value: number | undefined): string => (value !== undefined && Number.isFinite(value) ? value.toFixed(2) : "—");
  return now.length === 2 ? `実線が X、破線が Y。${at} X ${text(now[0])}、Y ${text(now[1])}` : `${at} ${text(now[0])}`;
}

/** 今の時刻での値。数値なら 1 個、vec2 なら 2 個。 */
function partsOf(value: unknown, count: number): number[] {
  if (typeof value === "number") return [value];
  if (Array.isArray(value)) return value.slice(0, count).map((part) => (typeof part === "number" ? part : Number.NaN));
  return [];
}

/** ドラッグ中の、共通の内容。 */
interface DragBase {
  pointerId: number;
  startX: number;
  startY: number;
  /** ドラッグを開始した位置と、点の中心のずれ。ドラッグを開始した瞬間に、点が跳ばないようにする。 */
  offsetX: number;
  offsetY: number;
  /** 動かし始めたか。押しただけなら false。 */
  moved: boolean;
  /** Shift を押している（吸いつかない）。 */
  free: boolean;
  /** ドラッグしている成分。数値は 0。vec2 は、0 が X、1 が Y。 */
  axis: number;
  /** ドラッグ開始時の縦の範囲。動かしている間は、変えない。 */
  range: ValueRange;
  /** ドラッグ開始時の曲線。点線で残す。 */
  ghost: string[];
  /** ドラッグ開始時の、ファイルの値。 */
  raw: JsonObject;
  /** 今の位置で書く値。まだ動かしていなければ null。 */
  next: JsonObject | null;
}

/** ドラッグ中の後始末。Esc でやめる。欄が消えたら、試しの編集を外す。 */
function useDragCleanup(active: DragBase | null, cancel: () => void): void {
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  const dragging = active !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") cancelRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dragging]);
  useEffect(() => () => cancelRef.current(), []);
}

function pointIn(svg: SVGSVGElement, event: { clientX: number; clientY: number }): [number, number] {
  const rect = svg.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

/** 曲線と、X、Y の名前。vec2 は、実線が X、破線が Y。名前は、曲線の右寄りに、上の曲線は上、下の曲線は下に出す。 */
function Curves({ paths, labelAt }: { paths: string[]; labelAt: { x: number; ys: number[] } | null }): ReactNode {
  const upper = labelAt && labelAt.ys.length === 2 && labelAt.ys[0]! < labelAt.ys[1]! ? 0 : 1;
  return (
    <>
      {paths.map((path, axis) => (
        <path key={axis} className={axis === 1 ? "fx-plot__curve fx-plot__curve--dashed" : "fx-plot__curve"} d={path} />
      ))}
      {labelAt &&
        labelAt.ys.length === 2 &&
        labelAt.ys.map((y, axis) => (
          <text key={axis} className="fx-plot__text" x={round1(labelAt.x)} y={round1(axis === upper ? y - 8 : y + 14)}>
            {AXIS_NAMES[axis]}
          </text>
        ))}
    </>
  );
}

// ---- キー ----

interface KeyDrag extends DragBase {
  index: number;
  keys: RawKey[];
  times: number[];
}

export function rawKeys(raw: JsonObject): RawKey[] {
  return Array.isArray(raw.keys) ? raw.keys.filter((key): key is RawKey => Array.isArray(key)) : [];
}

/** キーの値のうち、ある成分。数値のキーなら、値そのもの。 */
function keyPart(key: RawKey, vec: boolean, axis: number): JsonValue | undefined {
  return vec ? (Array.isArray(key[1]) ? key[1][axis] : undefined) : key[1];
}

/** キーの値の、ある成分を書き換えたもの。式で書いた成分（数値でない）は、変えない（null）。 */
function withKeyPart(key: RawKey, vec: boolean, axis: number, value: number): JsonValue | null {
  if (typeof keyPart(key, vec, axis) !== "number") return null;
  return vec ? (key[1] as JsonValue[]).map((item, index) => (index === axis ? value : item)) : value;
}

/**
 * キーの曲線。ひし形の点をドラッグして動かすと、時刻と値が変わる。押すと、そのキーを選ぶ。
 * vec2 は、キーごとに X の点と Y の点がある。縦に引くと、その成分の値。横に引くと、キーの時刻（X と Y は、一緒に動く）。
 * 曲線の上をダブルクリックすると、その時刻に、今の曲線の値でキーを追加する。
 */
export function KeysCurve({
  name,
  label,
  def,
  raw,
  disabled,
  selected,
  onSelect,
  onDragging,
  write,
  commit,
  preview,
}: {
  name: string;
  label: string;
  def: CurveDef;
  raw: JsonObject;
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number) => void;
  /** ドラッグして動かしている間は true。 */
  onDragging: (dragging: boolean) => void;
} & CurveWriters): ReactNode {
  const { compiled, canvas, time } = useField();
  const [setElement, svg, width] = useWidth();
  const drag = useRef<KeyDrag | null>(null);
  const [active, setActive] = useState<KeyDrag | null>(null);
  /** 選んだキーの、どちらの成分の点を目立たせるか。vec2 だけ。最後に触った方。 */
  const [chosenAxis, setChosenAxis] = useState(0);

  const finish = (value: JsonObject | null): void => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setActive(null);
    onDragging(false);
    if (value !== null) commit(value);
    else preview(null);
  };
  useDragCleanup(active, () => finish(null));

  const vec = def.kind === "vec2";
  const count = vec ? 2 : 1;
  const keys = rawKeys(raw);
  const expr = compiled?.params[name];
  const compiledKeys = expr?.kind === "keys" ? expr.keys : null;
  const readable = compiledKeys !== null && compiledKeys.length === keys.length && compiledKeys.every((key) => (vec ? Array.isArray(key[1]) && key[1].length === 2 : typeof key[1] === "number"));
  const times = readable ? compiledKeys.map((key) => key[0]) : [];
  const data = compiled && canvas && readable ? curveSeries(compiled, name, canvas, times) : null;
  if (!compiled || !canvas || !compiledKeys || !data || data.series.length !== count) {
    return <span className="fx-caption">検証を通ると、ここに動きを表示します。</span>;
  }
  /** キーごと、成分ごとの値。 */
  const values = compiledKeys.map((key) => (vec ? (key[1] as readonly number[]) : [key[1] as number]));

  const scale = scaleOf(def);
  const box = plotBox(width);
  const range = active?.range ?? plotRange(scale.range, [...values.flat(), ...data.series.flat()]);
  const paths = data.series.map((_, axis) => plotPath(seriesPoints(data, axis), range, box));
  const moving = active?.moved ? active : null;
  const now = partsOf(valueAt(compiled, name, time), count);
  const decimals = Math.max(2, decimalsOf(scale.step));

  const withKeys = (next: RawKey[]): JsonObject => withKey(raw, KEYS_ORDER, "keys", next);

  const onPointerDown = (index: number, axis: number) => (event: ReactPointerEvent<SVGGElement>) => {
    if (event.button !== 0 || !svg) return;
    onSelect(index);
    setChosenAxis(axis);
    if (disabled) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const [x, y] = pointIn(svg, event);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: x - plotX(times[index]!, box),
      offsetY: y - plotY(values[index]![axis]!, range, box),
      moved: false,
      free: event.shiftKey,
      axis,
      range,
      ghost: paths,
      raw,
      next: null,
      index,
      keys,
      times,
    };
    setActive(drag.current);
  };

  const onPointerMove = (event: ReactPointerEvent<SVGGElement>): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !svg) return;
    if (!current.moved && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_START) return;
    const [x, y] = pointIn(svg, event);
    const key = current.keys[current.index]!;
    // 式で書いた時刻、式で書いた値は、ドラッグしても変えない（式を、数値で上書きしない）。
    const t = typeof key[0] === "number" ? snapTime(plotTime(x - current.offsetX, box), canvas, event.shiftKey) : null;
    const value = withKeyPart(key, vec, current.axis, snapValue(plotValue(y - current.offsetY, current.range, box), scale.step, event.shiftKey, scale.limit));
    const next = withKey(current.raw, KEYS_ORDER, "keys", moveKey(current.keys, current.times, current.index, t, value));
    if (!current.moved) onDragging(true);
    drag.current = { ...current, moved: true, free: event.shiftKey, next };
    setActive(drag.current);
    preview(next);
  };

  const onPointerUp = (event: ReactPointerEvent<SVGGElement>): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const changed = current.next !== null && JSON.stringify(current.next) !== JSON.stringify(current.raw);
    finish(changed ? current.next : null);
  };

  const onKeyDown = (index: number, axis: number) => (event: ReactKeyboardEvent<SVGGElement>) => {
    if (disabled || drag.current) return;
    const key = keys[index]!;
    const span = frameSpan(canvas);
    let next: RawKey[] | null = null;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && typeof key[0] === "number") {
      // 1 フレーム。フレームの間にあるときは、まず、その向きの隣のフレームへ。
      const position = times[index]! * span;
      const frame = event.key === "ArrowLeft" ? Math.ceil(position - 1e-6) - 1 : Math.floor(position + 1e-6) + 1;
      next = moveKey(keys, times, index, Number((Math.min(span, Math.max(0, frame)) / span).toFixed(4)), null);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const value = withKeyPart(key, vec, axis, snapValue(values[index]![axis]! + (event.key === "ArrowUp" ? scale.step : -scale.step), scale.step, false, scale.limit));
      if (value === null) return;
      next = moveKey(keys, times, index, null, value);
    } else {
      return;
    }
    event.preventDefault();
    if (JSON.stringify(next) !== JSON.stringify(keys)) write(withKeys(next));
  };

  /** 曲線の上をダブルクリック。その時刻（フレームに吸いつく）に、今の曲線の値で、キーを追加する。 */
  const onDoubleClick = (event: ReactMouseEvent<SVGSVGElement>): void => {
    if (disabled || !svg || (event.target as Element).closest("[data-point]")) return;
    const [x] = pointIn(svg, event);
    const t = snapTime(plotTime(x, box), canvas, event.shiftKey);
    const current = partsOf(valueAt(compiled, name, timeOf(t, canvas)), count);
    if (current.length !== count || !current.every(Number.isFinite)) return;
    const result = insertKey(keys, times, t, vec ? current.map(round4) : round4(current[0]!));
    if (result.added) commit(withKeys(result.keys));
    onSelect(result.index);
  };

  const place = (index: number, axis: number): { x: number; y: number } => ({ x: plotX(times[index]!, box), y: plotY(values[index]![axis]!, range, box) });
  /** 点を描く位置。X の点と Y の点が重なるときは、横へずらす。 */
  const shown = (index: number, axis: number): { x: number; y: number } => {
    const at = place(index, axis);
    const ys = values[index]!.map((value) => plotY(value, range, box));
    return { x: at.x + spreadOf(ys, axis, at.x, box), y: at.y };
  };
  const dragged = moving ? place(moving.index, moving.axis) : null;
  const caption = moving ? snapText(times[moving.index]!, canvas, moving.free) : nowText(time, now);
  // X と Y の名前を出す欄。右寄り（時刻 0.82）。
  const labelTime = 0.82;
  const labelValues = vec ? partsOf(valueAt(compiled, name, timeOf(labelTime, canvas)), 2) : [];
  const labelAt = vec && !moving && labelValues.every(Number.isFinite) ? { x: plotX(labelTime, box), ys: labelValues.map((value) => plotY(value, range, box)) } : null;

  return (
    <>
      <Frame
        setElement={setElement}
        box={box}
        range={range}
        canvas={canvas}
        now={moving ? null : time.t}
        label={
          vec
            ? `${label}の曲線。実線が X、破線が Y。キーが ${keys.length} 個あり、キーごとに、X の点と Y の点がある。点をドラッグして動かすと、時刻と値が変わる`
            : `${label}の曲線。キーが ${keys.length} 個。点をドラッグして動かすと、時刻と値が変わる`
        }
        onDoubleClick={onDoubleClick}
      >
        {moving && moving.ghost.map((path, axis) => <path key={axis} className="fx-plot__ghost" d={path} />)}
        {dragged && <Guides x={dragged.x} y={dragged.y} box={box} />}
        {vec && <path className="fx-plot__link" d={keys.map((_, index) => `M ${round1(place(index, 0).x)} ${round1(place(index, 0).y)} V ${round1(place(index, 1).y)}`).join(" ")} />}
        <Curves paths={paths} labelAt={labelAt} />
        {!moving && now.map((value, axis) => (Number.isFinite(value) ? <circle key={axis} className="fx-plot__dot" cx={round1(plotX(time.t, box))} cy={round1(plotY(value, range, box))} r={3} /> : null))}
        {keys.flatMap((key, index) =>
          Array.from({ length: count }, (_, axis) => {
            const { x, y } = shown(index, axis);
            const chosen = index === selected && (!vec || axis === chosenAxis);
            const size = chosen ? 7 : vec ? 4 : 5;
            const part = keyPart(key, vec, axis);
            return (
              <g
                key={`${index}-${axis}`}
                className="fx-plot__point"
                data-point="key"
                data-index={index}
                {...(vec ? { "data-axis": axis === 0 ? "x" : "y" } : {})}
                role="button"
                tabIndex={0}
                aria-pressed={chosen}
                aria-label={`${ordinal(index)}のキー${vec ? `の ${AXIS_NAMES[axis]}` : ""}。時刻 ${numericText(key[0])}、値 ${numericText(part)}`}
                onPointerDown={onPointerDown(index, axis)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => finish(null)}
                onKeyDown={onKeyDown(index, axis)}
                onFocus={() => {
                  onSelect(index);
                  setChosenAxis(axis);
                }}
              >
                <circle className="fx-plot__hit" cx={round1(x)} cy={round1(y)} r={vec ? 7 : 11} />
                <path className={chosen ? "fx-plot__mark fx-plot__mark--on" : "fx-plot__mark"} d={`M ${round1(x)} ${round1(y - size)} L ${round1(x + size)} ${round1(y)} L ${round1(x)} ${round1(y + size)} L ${round1(x - size)} ${round1(y)} Z`} />
              </g>
            );
          }),
        )}
        {moving && dragged && (
          <Tip x={dragged.x} y={dragged.y} box={box} text={`時刻 ${times[moving.index]!.toFixed(2)}　${vec ? AXIS_NAMES[moving.axis] : "値"} ${values[moving.index]![moving.axis]!.toFixed(decimals)}`} />
        )}
      </Frame>
      <span className="fx-caption fx-tabular">{caption}</span>
    </>
  );
}

// ---- トゥイーン ----

type TweenEnd = "start" | "end";

interface TweenDrag extends DragBase {
  which: TweenEnd;
  start: number;
  end: number;
}

const TWEEN_ENDS: Record<TweenEnd, { timeKey: "start" | "end"; valueKey: "from" | "to"; fallback: number; name: string; valueName: string }> = {
  start: { timeKey: "start", valueKey: "from", fallback: 0, name: "始まり", valueName: "開始" },
  end: { timeKey: "end", valueKey: "to", fallback: 1, name: "終わり", valueName: "終了" },
};

/**
 * トゥイーンの曲線。丸い点が、始まりと終わりにある。横に引くと start と end、縦に引くと from と to が変わる。
 * vec2 は、成分ごとに点がある（始まりと終わりに、X と Y）。縦に引くと、その成分の開始値か終了値。
 */
export function TweenCurve({
  name,
  label,
  def,
  raw,
  disabled,
  onDragging,
  write,
  commit,
  preview,
}: {
  name: string;
  label: string;
  def: CurveDef;
  raw: JsonObject;
  disabled: boolean;
  onDragging: (dragging: boolean) => void;
} & CurveWriters): ReactNode {
  const { compiled, canvas, time } = useField();
  const [setElement, svg, width] = useWidth();
  const drag = useRef<TweenDrag | null>(null);
  const [active, setActive] = useState<TweenDrag | null>(null);
  /** 最後に触った点。塗って目立たせる。 */
  const [touched, setTouched] = useState<{ which: TweenEnd; axis: number } | null>(null);

  const finish = (value: JsonObject | null): void => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setActive(null);
    onDragging(false);
    if (value !== null) commit(value);
    else preview(null);
  };
  useDragCleanup(active, () => finish(null));

  const vec = def.kind === "vec2";
  const count = vec ? 2 : 1;
  const expr = compiled?.params[name];
  const tween = expr?.kind === "tween" ? expr : null;
  const partsFit = (value: unknown): boolean => (vec ? Array.isArray(value) && value.length === 2 : typeof value === "number");
  const data = compiled && canvas && tween && partsFit(tween.from) && partsFit(tween.to) ? curveSeries(compiled, name, canvas, [tween.start, tween.end]) : null;
  if (!compiled || !canvas || !tween || !data || data.series.length !== count) {
    return <span className="fx-caption">検証を通ると、ここに動きを表示します。</span>;
  }
  const from = partsOf(tween.from, count);
  const to = partsOf(tween.to, count);

  const scale = scaleOf(def);
  // vec2 のトゥイーンは、低い枠（設計キャンバスの絵のとおり）。
  const box = plotBox(width, vec);
  const range = active?.range ?? plotRange(scale.range, [...from, ...to]);
  const paths = data.series.map((_, axis) => plotPath(seriesPoints(data, axis), range, box));
  const moving = active?.moved ? active : null;
  const now = partsOf(valueAt(compiled, name, time), count);
  const decimals = Math.max(2, decimalsOf(scale.step));
  const span = frameSpan(canvas);
  const timeAtEnd = (which: TweenEnd): number => (which === "start" ? tween.start : tween.end);
  const valueAtEnd = (which: TweenEnd, axis: number): number => (which === "start" ? from : to)[axis]!;
  /** ファイルに書いてある値の、ある成分。 */
  const rawPart = (source: JsonObject, which: TweenEnd, axis: number): JsonValue | undefined => {
    const value = source[TWEEN_ENDS[which].valueKey];
    return vec ? (Array.isArray(value) ? value[axis] : undefined) : value;
  };

  /**
   * 点を動かした後の値。始まりは、終わりより手前。1 フレームより近くへは、寄せられない。
   * 式で書いた時刻、式で書いた値は、変えない。
   */
  const moved = (source: JsonObject, which: TweenEnd, axis: number, start: number, end: number, t: number | null, value: number | null): JsonObject => {
    const point = TWEEN_ENDS[which];
    let next = source;
    if (t !== null && typeof (source[point.timeKey] ?? point.fallback) === "number") {
      const gap = 1 / span;
      const limited = which === "start" ? Math.max(0, Math.min(t, end - gap)) : Math.min(1, Math.max(t, start + gap));
      const ok = which === "start" ? limited < end : limited > start;
      if (ok) next = withTweenKey(next, point.timeKey, Number(limited.toFixed(4)), point.fallback);
    }
    if (value !== null && typeof rawPart(source, which, axis) === "number") {
      next = withTweenKey(next, point.valueKey, vec ? (source[point.valueKey] as JsonValue[]).map((item, index) => (index === axis ? value : item)) : value);
    }
    return next;
  };

  const place = (which: TweenEnd, axis: number): { x: number; y: number } => ({ x: plotX(timeAtEnd(which), box), y: plotY(valueAtEnd(which, axis), range, box) });
  /** 点を描く位置。X の点と Y の点が重なるときは、横へずらす。 */
  const shown = (which: TweenEnd, axis: number): { x: number; y: number } => {
    const at = place(which, axis);
    const ys = (which === "start" ? from : to).map((value) => plotY(value, range, box));
    return { x: at.x + spreadOf(ys, axis, at.x, box), y: at.y };
  };

  const onPointerDown = (which: TweenEnd, axis: number) => (event: ReactPointerEvent<SVGGElement>) => {
    if (event.button !== 0 || !svg) return;
    setTouched({ which, axis });
    if (disabled) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const [x, y] = pointIn(svg, event);
    const at = place(which, axis);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: x - at.x,
      offsetY: y - at.y,
      moved: false,
      free: event.shiftKey,
      axis,
      range,
      ghost: paths,
      raw,
      next: null,
      which,
      start: tween.start,
      end: tween.end,
    };
    setActive(drag.current);
  };

  const onPointerMove = (event: ReactPointerEvent<SVGGElement>): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !svg) return;
    if (!current.moved && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_START) return;
    const [x, y] = pointIn(svg, event);
    const t = snapTime(plotTime(x - current.offsetX, box), canvas, event.shiftKey);
    const value = snapValue(plotValue(y - current.offsetY, current.range, box), scale.step, event.shiftKey, scale.limit);
    const next = moved(current.raw, current.which, current.axis, current.start, current.end, t, value);
    if (!current.moved) onDragging(true);
    drag.current = { ...current, moved: true, free: event.shiftKey, next };
    setActive(drag.current);
    preview(next);
  };

  const onPointerUp = (event: ReactPointerEvent<SVGGElement>): void => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const changed = current.next !== null && JSON.stringify(current.next) !== JSON.stringify(current.raw);
    finish(changed ? current.next : null);
  };

  const onKeyDown = (which: TweenEnd, axis: number) => (event: ReactKeyboardEvent<SVGGElement>) => {
    if (disabled || drag.current) return;
    let next: JsonObject;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const position = timeAtEnd(which) * span;
      const frame = event.key === "ArrowLeft" ? Math.ceil(position - 1e-6) - 1 : Math.floor(position + 1e-6) + 1;
      next = moved(raw, which, axis, tween.start, tween.end, Math.min(span, Math.max(0, frame)) / span, null);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      next = moved(raw, which, axis, tween.start, tween.end, null, snapValue(valueAtEnd(which, axis) + (event.key === "ArrowUp" ? scale.step : -scale.step), scale.step, false, scale.limit));
    } else {
      return;
    }
    event.preventDefault();
    if (JSON.stringify(next) !== JSON.stringify(raw)) write(next);
  };

  const dragged = moving ? place(moving.which, moving.axis) : null;
  const caption = moving ? snapText(timeAtEnd(moving.which), canvas, moving.free) : nowText(time, now);
  const timeText = (which: TweenEnd): string => numericText(raw[TWEEN_ENDS[which].timeKey] ?? TWEEN_ENDS[which].fallback);

  /**
   * 点の横に出す名前。数値は、始まりと終わりの両方に、時刻を出す（「始まり 0.5」）。
   * vec2 は、最後に触った点にだけ、成分と値を出す（「終了 X 0.7」）。点が 4 つあるので、全部に出すと重なる。
   * 始まりは右下、終わりは左上に置き、枠からはみ出すときは、反対側へ。
   */
  const tag = (which: TweenEnd, axis: number): ReactNode => {
    const { x, y } = place(which, axis);
    const text = vec ? `${TWEEN_ENDS[which].valueName} ${AXIS_NAMES[axis]} ${numericText(rawPart(raw, which, axis))}` : `${TWEEN_ENDS[which].name} ${timeText(which)}`;
    const room = 64;
    const right = which === "start" ? x + 8 + room <= box.right : x - 10 - room < box.left;
    const below = which === "start" ? y + 14 <= box.bottom - 2 : y - 10 < box.top + 8;
    return (
      <text key={`${which}-${axis}`} className="fx-plot__text" x={round1(right ? x + 8 : x - 10)} y={round1(below ? y + (which === "start" ? 14 : 18) : y - (which === "start" ? 8 : 10))} textAnchor={right ? "start" : "end"}>
        {text}
      </text>
    );
  };

  return (
    <>
      <Frame
        setElement={setElement}
        box={box}
        range={range}
        canvas={canvas}
        now={moving ? null : time.t}
        compact={vec}
        label={vec ? `${label}のトゥイーン。実線が X、破線が Y。始まりと終わりに、X と Y の丸い点がある` : `${label}のトゥイーン。始まりと終わりに、ドラッグできる点がある`}
      >
        {moving && moving.ghost.map((path, axis) => <path key={axis} className="fx-plot__ghost" d={path} />)}
        {dragged && <Guides x={dragged.x} y={dragged.y} box={box} />}
        <Curves paths={paths} labelAt={null} />
        {!moving && now.map((value, axis) => (Number.isFinite(value) ? <circle key={axis} className="fx-plot__dot" cx={round1(plotX(time.t, box))} cy={round1(plotY(value, range, box))} r={3} /> : null))}
        {!moving && (vec ? touched && tag(touched.which, touched.axis) : [tag("start", 0), tag("end", 0)])}
        {(["start", "end"] as const).flatMap((which) =>
          Array.from({ length: count }, (_, axis) => {
            const { x, y } = shown(which, axis);
            const on = touched?.which === which && touched.axis === axis;
            return (
              <g
                key={`${which}-${axis}`}
                className="fx-plot__point"
                data-point={which}
                {...(vec ? { "data-axis": axis === 0 ? "x" : "y" } : {})}
                role="button"
                tabIndex={0}
                aria-pressed={on}
                aria-label={`${TWEEN_ENDS[which].name}の${vec ? ` ${AXIS_NAMES[axis]} の` : ""}点。時刻 ${timeText(which)}、値 ${numericText(rawPart(raw, which, axis))}`}
                onPointerDown={onPointerDown(which, axis)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => finish(null)}
                onKeyDown={onKeyDown(which, axis)}
                onFocus={() => setTouched({ which, axis })}
              >
                <circle className="fx-plot__hit" cx={round1(x)} cy={round1(y)} r={vec ? 7 : 11} />
                <circle className={on ? "fx-plot__mark fx-plot__mark--on" : "fx-plot__mark"} cx={round1(x)} cy={round1(y)} r={on ? 5.5 : vec ? 4.5 : 5} />
              </g>
            );
          }),
        )}
        {moving && dragged && (
          <Tip x={dragged.x} y={dragged.y} box={box} text={`時刻 ${timeAtEnd(moving.which).toFixed(2)}　${vec ? AXIS_NAMES[moving.axis] : "値"} ${valueAtEnd(moving.which, moving.axis).toFixed(decimals)}`} />
        )}
      </Frame>
      <span className="fx-caption fx-tabular">{caption}</span>
    </>
  );
}

/** ドラッグ中に出す説明。 */
export function SnapHint({ step }: { step: number }): ReactNode {
  return <p className="fx-caption">横はフレームの刻みに、縦は {step} 刻みに吸いつきます。Shift を押している間は、吸いつきません。指を離すと、ファイルに書きます。</p>;
}

// ---- 動きを選ぶ ----

/**
 * 動き（ease）を選ぶ欄。押すと、10 種類の曲線の形と名前を、2 列に並べたメニューが開く。
 * 名前の代わりに、形を見て選べる。
 */
export function EaseField({
  label,
  name,
  value,
  disabled,
  fieldClassName,
  onChange,
}: {
  /** 欄の上に出す名前。出さないときは、name だけを渡す。 */
  label?: string;
  /** 読み上げる名前。 */
  name: string;
  /** 今の動き。選べないとき（最後のキー）は null。 */
  value: EaseSpec | null;
  disabled?: boolean;
  fieldClassName?: string;
  onChange: (ease: EaseSpec) => void;
}): ReactNode {
  const layer = useLayer();
  const isCustom = value !== null && isCubicBezierEase(value);
  const initialBezier: [number, number, number, number] = isCustom ? [value[0], value[1], value[2], value[3]] : [0.22, 1, 0.36, 1];
  const [bezier, setBezier] = useState<[number, number, number, number]>(initialBezier);
  const [bezierDraft, setBezierDraft] = useState<[string, string, string, string]>([
    String(initialBezier[0]),
    String(initialBezier[1]),
    String(initialBezier[2]),
    String(initialBezier[3]),
  ]);
  const display = value === null ? "—" : formatEaseSpec(value);

  useEffect(() => {
    if (value !== null && isCubicBezierEase(value)) {
      setBezier([value[0], value[1], value[2], value[3]]);
      setBezierDraft([String(value[0]), String(value[1]), String(value[2]), String(value[3])]);
    }
  }, [value]);

  const openMenu = (): void => {
    if (!layer.open && value !== null && isCubicBezierEase(value)) {
      setBezier([value[0], value[1], value[2], value[3]]);
      setBezierDraft([String(value[0]), String(value[1]), String(value[2]), String(value[3])]);
    }
    layer.setOpen(!layer.open);
  };

  const clampBezierAxis = (idx: number, rawNum: number): number => {
    const clamped = idx === 0 || idx === 2 ? Math.max(0, Math.min(1, rawNum)) : Math.max(-3, Math.min(4, rawNum));
    return Number(clamped.toFixed(2));
  };

  const onBezierDraftChange = (idx: number, text: string): void => {
    setBezierDraft((prev) => {
      const next: [string, string, string, string] = [...prev];
      next[idx] = text;
      return next;
    });
    const trimmed = text.trim();
    if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.") return;
    const rawNum = Number(trimmed);
    if (!Number.isFinite(rawNum)) return;
    setBezier((prev) => {
      const next: [number, number, number, number] = [...prev];
      next[idx] = clampBezierAxis(idx, rawNum);
      return next;
    });
  };

  const applyBezier = (): void => {
    const resolved: [number, number, number, number] = [bezier[0], bezier[1], bezier[2], bezier[3]];
    for (let i = 0; i < 4; i++) {
      const trimmed = bezierDraft[i]!.trim();
      const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
      if (Number.isFinite(parsed)) resolved[i] = clampBezierAxis(i, parsed);
    }
    setBezier(resolved);
    setBezierDraft([String(resolved[0]), String(resolved[1]), String(resolved[2]), String(resolved[3])]);
    onChange(resolved);
    layer.setOpen(false);
  };

  return (
    <div className={fieldClassName ? `az-field ${fieldClassName}` : "az-field"}>
      {label && <span className="az-field__label">{label}</span>}
      <button
        ref={layer.setAnchor}
        type="button"
        className="fx-ease"
        aria-label={value === null ? name : `${name}（${display}）`}
        aria-haspopup="menu"
        aria-expanded={layer.open}
        disabled={disabled || value === null}
        onClick={openMenu}
      >
        <span className="fx-ease__name">{display}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      {layer.open && (
        <Layer anchor={layer.anchor} align="end" onClose={() => layer.setOpen(false)}>
          <div className="fx-menu fx-ease-popover" role="menu" aria-label={name}>
            <div className="fx-ease-menu">
              {EASE_MENU.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="fx-menu__item fx-ease-menu__item"
                  role="menuitemradio"
                  aria-checked={item === value}
                  onClick={() => {
                    if (item !== value) onChange(item);
                    layer.setOpen(false);
                  }}
                >
                  <svg width={40} height={24} viewBox="0 -5 40 30" aria-hidden="true">
                    <path d={easeIconPath(item)} />
                  </svg>
                  {item}
                </button>
              ))}
            </div>
            <div className="fx-ease-custom">
              <div className="fx-ease-custom__head">
                <svg width={40} height={24} viewBox="0 -5 40 30" aria-hidden="true">
                  <path d={easeIconPath(bezier as CubicBezierEase)} />
                </svg>
                <span className="fx-caption">カスタム曲線 (cubic-bezier)</span>
              </div>
              <div className="fx-ease-custom__inputs">
                {(["x1", "y1", "x2", "y2"] as const).map((axis, idx) => (
                  <label key={axis} className="fx-ease-custom__cell">
                    <span>{axis}</span>
                    <input
                      type="number"
                      step={0.05}
                      min={idx === 0 || idx === 2 ? 0 : -3}
                      max={idx === 0 || idx === 2 ? 1 : 4}
                      value={bezierDraft[idx]}
                      aria-label={`カスタム曲線 ${axis}`}
                      onChange={(e) => onBezierDraftChange(idx, e.target.value)}
                    />
                  </label>
                ))}
                <button
                  type="button"
                  className="fx-tl__add-event"
                  data-testid="ease-bezier-apply"
                  onClick={applyBezier}
                >
                  適用
                </button>
              </div>
            </div>
          </div>
        </Layer>
      )}
    </div>
  );
}
