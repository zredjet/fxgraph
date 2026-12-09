// 複数ノードのタイミング一覧（タイムライン概要）のための純粋な計算。
// ファイルに書かれた tween / keys / particle ノードの動作区間を抽出し、
// バーやキーひし形のドラッグ操作を既存スキーマの値へ変換する（スキーマ変更なし）。

import { ease, isEaseSpec, type CompiledCanvas, type EaseName, type EaseSpec, type JsonObject, type JsonValue } from "@fxgraph/core";
import { KEYS_ORDER, frameSpan, moveKey, snapTime, snapValue, timeOf, valueAt, withKey, withTweenKey, type RawKey } from "./curve";
import type { GraphModel } from "./graph";
import { sliderRange, sliderStep } from "./values";

export type TimelineTrackKind = "tween" | "keys" | "particle";

export interface CurveValueBounds {
  min: number;
  max: number;
  step: number;
  hardMin?: number;
  hardMax?: number;
}

export interface TimelineTrack {
  /** 一意キー。 */
  id: string;
  nodeId: string;
  nodeType: string;
  paramName: string;
  /** 左ラベルに出す表示名（`nodeId.paramName` または `nodeId（粒）`）。 */
  label: string;
  kind: TimelineTrackKind;
  /** 開始時刻（0〜1）。 */
  start: number;
  /** 終了時刻（0〜1）。 */
  end: number;
  /** `keys` の各キーフレーム時刻（0〜1）。 */
  keyTimes: readonly number[];
  /** タイムライン上で直接ドラッグ編集できるか。 */
  editable: boolean;
  /** タイムライン直下の展開式カーブエディタで数値 2D 編集できるか（Wave 19）。 */
  isNumericCurve?: boolean;
  /** 数値カーブの値域とステップ（Wave 19）。 */
  valueBounds?: CurveValueBounds;
  /** 元の tween JSON オブジェクト（編集時に他キーを保つため）。 */
  rawTween?: JsonObject;
  /** 元の keys JSON オブジェクト（キー時刻ドラッグ時に他キーを保つため）。 */
  rawKeys?: JsonObject;
  /** particle の継続幅（life + stagger）。start ドラッグ時の視覚バー幅に使う。 */
  particleSpan?: number;
  /** particle ノードに元の JSON で start キーが明示されていたか。 */
  hasExplicitStart?: boolean;
  /** ease の名前。 */
  ease?: string;
}

export const TIMELINE_EASE_OPTIONS: readonly EaseName[] = [
  "linear",
  "inQuad",
  "outQuad",
  "inOutQuad",
  "inCubic",
  "outCubic",
  "inOutCubic",
  "outExpo",
  "outBack",
  "spring",
  "step",
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveNumericParam(model: GraphModel, nodeId: string, raw: JsonObject, key: string, fallback: number): number {
  const direct = raw[key];
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  const compiled = model.compiled?.nodes[nodeId];
  if (compiled) {
    const evaluated = valueAt(compiled, key, timeOf(0, model.canvas));
    if (typeof evaluated === "number" && Number.isFinite(evaluated)) return evaluated;
  }
  return fallback;
}

/** グラフ内の全ノードから、時間変化するパラメータ（tween / keys）とパーティクル寿命区間を抽出する。 */
export function extractTimelineTracks(model: GraphModel): TimelineTrack[] {
  const tracks: TimelineTrack[] = [];
  for (const node of model.nodes) {
    if (node.kind !== "node" || node.isOutput) continue;

    if (node.type === "particle.emit" || node.type === "particle.simulate") {
      const defParams = node.def?.params;
      const startDefault = typeof defParams?.start?.default === "number" ? defParams.start.default : 0;
      const lifeDefault = typeof defParams?.life?.default === "number" ? defParams.life.default : 0.6;
      const staggerDefault = typeof defParams?.stagger?.default === "number" ? defParams.stagger.default : 0;
      const rawStart = node.raw.start;
      const startEditable = rawStart === undefined || (typeof rawStart === "number" && Number.isFinite(rawStart));
      const start = Number(clamp(resolveNumericParam(model, node.id, node.raw, "start", startDefault), 0, 1).toFixed(4));
      const life = Math.max(0, resolveNumericParam(model, node.id, node.raw, "life", lifeDefault));
      const stagger = Math.max(0, resolveNumericParam(model, node.id, node.raw, "stagger", staggerDefault));
      const span = Number((life + stagger).toFixed(4));
      const end = Number(clamp(start + span, start, 1).toFixed(4));
      tracks.push({
        id: `${node.id}:particle`,
        nodeId: node.id,
        nodeType: node.type,
        paramName: "start",
        label: `${node.id}（粒）`,
        kind: "particle",
        start,
        end,
        keyTimes: [],
        editable: startEditable,
        particleSpan: span,
        hasExplicitStart: rawStart !== undefined,
      });
    }

    const inputNames = new Set(Object.keys(node.def?.inputs ?? {}));
    for (const [key, value] of Object.entries(node.raw)) {
      if (key === "type" || key === "comment" || inputNames.has(key)) continue;
      if (!isObject(value)) continue;

      if (Object.hasOwn(value, "from") && Object.hasOwn(value, "to")) {
        const rawStart = value.start;
        const rawEnd = value.end;
        const startEditable = rawStart === undefined || (typeof rawStart === "number" && Number.isFinite(rawStart));
        const endEditable = rawEnd === undefined || (typeof rawEnd === "number" && Number.isFinite(rawEnd));
        const start = clamp(typeof rawStart === "number" && Number.isFinite(rawStart) ? rawStart : 0, 0, 1);
        const end = clamp(typeof rawEnd === "number" && Number.isFinite(rawEnd) ? rawEnd : 1, start, 1);
        const scalarNumeric =
          startEditable &&
          endEditable &&
          typeof value.from === "number" &&
          Number.isFinite(value.from) &&
          typeof value.to === "number" &&
          Number.isFinite(value.to);
        const paramDef = node.def?.params[key];
        const valueBounds = scalarNumeric ? computeValueBounds(paramDef, [value.from as number, value.to as number]) : undefined;
        tracks.push({
          id: `${node.id}:${key}`,
          nodeId: node.id,
          nodeType: node.type,
          paramName: key,
          label: `${node.id}.${key}`,
          kind: "tween",
          start,
          end,
          keyTimes: [],
          editable: startEditable && endEditable,
          ...(scalarNumeric ? { isNumericCurve: true, valueBounds } : {}),
          rawTween: value,
          ...(typeof value.ease === "string" ? { ease: value.ease } : {}),
        });
        continue;
      }

      if (Array.isArray(value.keys)) {
        const times: number[] = [];
        const values: number[] = [];
        let allNumeric = value.keys.length > 0;
        let allScalarValues = value.keys.length > 0;
        for (const entry of value.keys) {
          if (Array.isArray(entry) && typeof entry[0] === "number" && Number.isFinite(entry[0])) {
            times.push(clamp(entry[0], 0, 1));
            if (typeof entry[1] === "number" && Number.isFinite(entry[1])) {
              values.push(entry[1]);
            } else {
              allScalarValues = false;
            }
          } else {
            allNumeric = false;
            allScalarValues = false;
          }
        }
        if (times.length > 0) {
          const sorted = [...times].sort((a, b) => a - b);
          const scalarNumeric = allNumeric && allScalarValues;
          const paramDef = node.def?.params[key];
          const valueBounds = scalarNumeric ? computeValueBounds(paramDef, values) : undefined;
          tracks.push({
            id: `${node.id}:${key}`,
            nodeId: node.id,
            nodeType: node.type,
            paramName: key,
            label: `${node.id}.${key}`,
            kind: "keys",
            start: sorted[0]!,
            end: sorted[sorted.length - 1]!,
            keyTimes: allNumeric ? times : sorted,
            editable: allNumeric,
            ...(scalarNumeric ? { isNumericCurve: true, valueBounds } : {}),
            ...(allNumeric ? { rawKeys: value } : {}),
            ...(typeof value.ease === "string" ? { ease: value.ease } : {}),
          });
        }
      }
    }
  }
  return tracks;
}

/** フレーム番号（0 始まり）を正規化時刻（0〜1）へ変換する。 */
export function frameToNormTime(frame: number, canvas: Pick<CompiledCanvas, "frames" | "loop">): number {
  const span = frameSpan(canvas);
  return clamp(frame / span, 0, 1);
}

/** 正規化時刻（0〜1）を最も近いフレーム番号（0〜frames-1）へ変換する。 */
export function normTimeToFrame(t: number, canvas: Pick<CompiledCanvas, "frames" | "loop">): number {
  const span = frameSpan(canvas);
  return clamp(Math.round(clamp(t, 0, 1) * span), 0, Math.max(0, canvas.frames - 1));
}

export type TimelineDragMode = "start" | "end" | "move";

/**
 * タイムラインバーのドラッグ操作から、新しい `[start, end]` を計算する。
 * フレーム刻みへ吸着し（Shift 押下時は自由）、`0 <= start < end <= 1` を保つ。
 */
export function shiftTimelineSpan(
  start: number,
  end: number,
  mode: TimelineDragMode,
  targetT: number,
  anchorOffset: number,
  canvas: Pick<CompiledCanvas, "frames" | "loop">,
  free = false,
): [number, number] {
  const step = 1 / Math.max(1, frameSpan(canvas));
  const minGap = free ? 0.01 : Math.min(0.05, Number(step.toFixed(4)));
  if (mode === "start") {
    const nextStart = clamp(snapTime(targetT, canvas, free), 0, Math.max(0, Number((end - minGap).toFixed(4))));
    return [nextStart, end];
  }
  if (mode === "end") {
    const nextEnd = clamp(snapTime(targetT, canvas, free), Math.min(1, Number((start + minGap).toFixed(4))), 1);
    return [start, nextEnd];
  }
  const duration = Math.max(minGap, end - start);
  const clampedStart = clamp(targetT - anchorOffset, 0, Math.max(0, 1 - duration));
  let nextStart = snapTime(clampedStart, canvas, free);
  let nextEnd = Number((nextStart + duration).toFixed(4));
  if (nextEnd > 1) {
    nextEnd = 1;
    nextStart = clamp(Number((1 - duration).toFixed(4)), 0, Math.max(0, Number((1 - minGap).toFixed(4))));
  }
  return [nextStart, nextEnd];
}

/** 元の tween JSON の `start` と `end` を更新したオブジェクトを返す。 */
export function applyTweenTiming(raw: JsonObject, start: number, end: number): JsonObject {
  return withTweenKey(withTweenKey(raw, "start", start, 0), "end", end, 1);
}

/** `keys` の指定インデックスのキー時刻を移動した新しい JSON と時刻列を返す（隣を追い越さない）。 */
export function moveTimelineKey(
  rawKeys: JsonObject,
  keyTimes: readonly number[],
  index: number,
  targetT: number,
  canvas: Pick<CompiledCanvas, "frames" | "loop">,
  free = false,
): { nextRaw: JsonObject; nextTimes: number[] } {
  const entries = (Array.isArray(rawKeys.keys) ? rawKeys.keys : []) as RawKey[];
  const snapped = snapTime(targetT, canvas, free);
  const moved = moveKey(entries, keyTimes, index, snapped, null);
  const nextTimes = moved.map((entry, i) => (typeof entry[0] === "number" ? entry[0] : (keyTimes[i] ?? 0)));
  return { nextRaw: { ...rawKeys, keys: moved }, nextTimes };
}

/** パーティクルノードの `start` ドラッグから新しい `[start, end]` を計算する。 */
export function shiftParticleStart(
  span: number,
  targetT: number,
  anchorOffset: number,
  canvas: Pick<CompiledCanvas, "frames" | "loop">,
  free = false,
): [number, number] {
  const nextStart = snapTime(clamp(targetT - anchorOffset, 0, 1), canvas, free);
  const nextEnd = Number(clamp(nextStart + span, nextStart, 1).toFixed(4));
  return [nextStart, nextEnd];
}

// ---- Wave 19: タイムライン展開式カーブエディタ計算 ----

function computeValueBounds(
  paramDef: GraphModel["nodes"][number]["def"] extends infer D
    ? D extends { params: Record<string, infer P> }
      ? P | undefined
      : undefined
    : undefined,
  values: readonly number[],
): CurveValueBounds {
  const vMin = Math.min(...values);
  const vMax = Math.max(...values);
  if (paramDef && (paramDef.kind === "number" || paramDef.kind === "int")) {
    const [sMin, sMax] = sliderRange(paramDef, values[0] ?? paramDef.default);
    const min = Math.min(sMin, vMin);
    const max = Math.max(sMax, vMax);
    const step = sliderStep(min, max, paramDef.kind === "int");
    return {
      min: max > min ? min : min - 0.5,
      max: max > min ? max : max + 0.5,
      step,
      ...(paramDef.hardMin !== undefined ? { hardMin: paramDef.hardMin } : {}),
      ...(paramDef.hardMax !== undefined ? { hardMax: paramDef.hardMax } : {}),
    };
  }
  const lo = Math.min(0, vMin);
  const hi = Math.max(1, vMax);
  const span = Math.max(0.01, hi - lo);
  const step = span <= 2 ? 0.01 : span <= 20 ? 0.1 : 1;
  return {
    min: hi > lo ? lo : lo - 0.5,
    max: hi > lo ? hi : hi + 0.5,
    step,
  };
}

/** 数値 tween / keys JSON から制御点列 `{ t, v }` を抽出する。 */
export function extractCurveControlPoints(raw: JsonObject, kind: "tween" | "keys"): { t: number; v: number }[] {
  if (kind === "tween") {
    const start = clamp(typeof raw.start === "number" && Number.isFinite(raw.start) ? raw.start : 0, 0, 1);
    const end = clamp(typeof raw.end === "number" && Number.isFinite(raw.end) ? raw.end : 1, start, 1);
    const from = typeof raw.from === "number" && Number.isFinite(raw.from) ? raw.from : 0;
    const to = typeof raw.to === "number" && Number.isFinite(raw.to) ? raw.to : 1;
    return [
      { t: start, v: from },
      { t: end, v: to },
    ];
  }
  if (!Array.isArray(raw.keys)) return [];
  const pts: { t: number; v: number }[] = [];
  for (const entry of raw.keys) {
    if (Array.isArray(entry) && typeof entry[0] === "number" && typeof entry[1] === "number") {
      pts.push({ t: clamp(entry[0], 0, 1), v: entry[1] });
    }
  }
  return pts;
}

/** 数値 tween / keys JSON を t ∈ [0, 1] でサンプリングし、SVG ポリライン用の `[t, value]` 列を返す。 */
export function evaluateTrackCurve(raw: JsonObject, kind: "tween" | "keys", samples = 80): [number, number][] {
  const defaultEase: EaseSpec = isEaseSpec(raw.ease) ? raw.ease : "linear";
  if (kind === "tween") {
    const start = clamp(typeof raw.start === "number" && Number.isFinite(raw.start) ? raw.start : 0, 0, 1);
    const end = clamp(typeof raw.end === "number" && Number.isFinite(raw.end) ? raw.end : 1, start, 1);
    const from = typeof raw.from === "number" && Number.isFinite(raw.from) ? raw.from : 0;
    const to = typeof raw.to === "number" && Number.isFinite(raw.to) ? raw.to : 1;
    const ts = new Set<number>([0, 1, start, end]);
    if (start > 0) ts.add(Math.max(0, start - 1e-5));
    if (end > 0) ts.add(Math.max(0, end - 1e-5));
    for (let i = 0; i <= samples; i++) ts.add(i / samples);
    const sorted = [...ts].sort((a, b) => a - b);
    return sorted.map((t) => {
      if (t <= start) return [t, from];
      if (t >= end) return [t, to];
      const u = end > start ? (t - start) / (end - start) : 1;
      const e = ease(defaultEase, u);
      return [t, from + (to - from) * e];
    });
  }

  const rawEntries = Array.isArray(raw.keys) ? raw.keys : [];
  const parsed: { t: number; v: number; segEase: EaseSpec }[] = [];
  for (const entry of rawEntries) {
    if (Array.isArray(entry) && typeof entry[0] === "number" && typeof entry[1] === "number") {
      const segEase = entry[2] !== undefined && isEaseSpec(entry[2]) ? entry[2] : defaultEase;
      parsed.push({ t: clamp(entry[0], 0, 1), v: entry[1], segEase });
    }
  }
  if (parsed.length === 0) return [];
  const ts = new Set<number>([0, 1]);
  for (const k of parsed) {
    ts.add(k.t);
    if (k.t > 0) ts.add(Math.max(0, k.t - 1e-5));
  }
  for (let i = 0; i <= samples; i++) ts.add(i / samples);
  const sorted = [...ts].sort((a, b) => a - b);

  return sorted.map((t) => {
    if (t <= parsed[0]!.t) return [t, parsed[0]!.v];
    const last = parsed[parsed.length - 1]!;
    if (t >= last.t) return [t, last.v];
    for (let i = 0; i < parsed.length - 1; i++) {
      const a = parsed[i]!;
      const b = parsed[i + 1]!;
      if (t >= a.t && t <= b.t) {
        if (b.t <= a.t) return [t, b.v];
        const u = (t - a.t) / (b.t - a.t);
        const e = ease(a.segEase, u);
        return [t, a.v + (b.v - a.v) * e];
      }
    }
    return [t, last.v];
  });
}

/** 数値 tween の始点または終点を 2D（時刻 + 値）で更新した JSON を返す。 */
export function applyTweenCurvePoint(
  raw: JsonObject,
  handle: "start" | "end",
  targetT: number,
  targetValue: number,
  canvas: Pick<CompiledCanvas, "frames" | "loop">,
  step: number,
  free = false,
  limit: { hardMin?: number; hardMax?: number } = {},
): JsonObject {
  const curStart = clamp(typeof raw.start === "number" && Number.isFinite(raw.start) ? raw.start : 0, 0, 1);
  const curEnd = clamp(typeof raw.end === "number" && Number.isFinite(raw.end) ? raw.end : 1, curStart, 1);
  const [nextStart, nextEnd] = shiftTimelineSpan(curStart, curEnd, handle, targetT, 0, canvas, free);
  const snappedVal = snapValue(targetValue, step, free, limit);
  const timed = applyTweenTiming(raw, nextStart, nextEnd);
  return withTweenKey(timed, handle === "start" ? "from" : "to", snappedVal);
}

/** 数値 keys の指定インデックスを 2D（時刻 + 値）で更新した JSON と時刻列を返す。 */
export function applyKeysCurvePoint(
  rawKeys: JsonObject,
  keyTimes: readonly number[],
  index: number,
  targetT: number,
  targetValue: number,
  canvas: Pick<CompiledCanvas, "frames" | "loop">,
  step: number,
  free = false,
  limit: { hardMin?: number; hardMax?: number } = {},
): { nextRaw: JsonObject; nextTimes: number[] } {
  const entries = (Array.isArray(rawKeys.keys) ? rawKeys.keys : []) as RawKey[];
  const snappedT = snapTime(targetT, canvas, free);
  const snappedV = snapValue(targetValue, step, free, limit);
  const moved = moveKey(entries, keyTimes, index, snappedT, snappedV);
  const nextTimes = moved.map((entry, i) => (typeof entry[0] === "number" ? entry[0] : (keyTimes[i] ?? 0)));
  return { nextRaw: { ...rawKeys, keys: moved }, nextTimes };
}

/** tween または keys の `ease` を書き換えた JSON を返す。 */
export function applyTrackEase(raw: JsonObject, kind: "tween" | "keys", easeName: EaseName): JsonObject {
  if (kind === "tween") {
    return withTweenKey(raw, "ease", easeName, "linear");
  }
  return withKey(raw, KEYS_ORDER, "ease", easeName);
}
