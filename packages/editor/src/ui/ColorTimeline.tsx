// 色の、キーとトゥイーンの帯（SPEC 14.3。設計キャンバスの 4 段目「vec2 と色の動きを、ドラッグして直す」）。
// バーとハンドルは、グラデーションと同じ StopBand。横は、時間（0〜1）。ハンドルを横に引くと、時刻が変わる（フレームの時刻に吸いつく）。

import type { ReactNode } from "react";
import type { JsonObject, JsonValue } from "@fxgraph/core";
import { KEYS_ORDER, colorHexAt, colorSamples, frameSpan, insertKey, moveKey, snapTime, withKey, withTweenKey, type RawKey } from "../model/curve";
import { ordinal } from "../model/labels";
import { colorToHex, numericText, round4 } from "../model/values";
import { rawKeys, type CurveWriters } from "./CurveEditor";
import { useField } from "./field-context";
import { colorDetail, markOf } from "./GradientBand";
import { StopBand, type BandHover, type BandModel } from "./StopBand";

function cssOf(samples: readonly (readonly [number, string])[]): string {
  return samples.map(([t, hex]) => `${hex} ${round4(t * 100)}%`).join(", ");
}

/** 1 フレーム動かした時刻。フレームの間にあるときは、まず、その向きの隣のフレームへ。 */
function stepFrame(t: number, direction: -1 | 1, span: number): number {
  const position = t * span;
  const frame = direction < 0 ? Math.ceil(position - 1e-6) - 1 : Math.floor(position + 1e-6) + 1;
  return Number((Math.min(span, Math.max(0, frame)) / span).toFixed(4));
}

/**
 * 色のキーの帯。キーごとに、ハンドルがある。横に引くと、キーの時刻が変わる。バーの上をクリックすると、
 * その時刻に、その時の色でキーを追加する。下へ引き離すと、そのキーを消す（キーは 1 個より少なくできない）。
 */
export function ColorKeysBand({
  name,
  label,
  raw,
  disabled,
  selected,
  onSelect,
  onHover,
  onRemoving,
  write,
  commit,
  preview,
}: {
  name: string;
  label: string;
  raw: JsonObject;
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number) => void;
  onHover: (hover: BandHover | null) => void;
  onRemoving: (removing: boolean) => void;
} & CurveWriters): ReactNode {
  const { compiled, canvas, time } = useField();
  const keys = rawKeys(raw);
  const expr = compiled?.params[name];
  const compiledKeys = expr?.kind === "keys" && expr.keys.length === keys.length && expr.keys.every((key) => Array.isArray(key[1]) && key[1].length === 4) ? expr.keys : null;
  const samples = compiled && canvas && compiledKeys ? colorSamples(compiled, name, canvas, compiledKeys.map((key) => key[0])) : null;
  if (!compiled || !canvas || !compiledKeys || !samples) return <span className="fx-caption">検証を通ると、ここに動きを表示します。</span>;

  const times = compiledKeys.map((key) => key[0]);
  const withKeys = (next: RawKey[]): JsonObject => withKey(raw, KEYS_ORDER, "keys", next);
  /** キーを動かした後の値。式で書いた時刻は、変えない。 */
  const moved = (index: number, t: number): { value: JsonValue; pos: number } | null => {
    if (typeof keys[index]![0] !== "number") return null;
    const next = moveKey(keys, times, index, t, null);
    return { value: withKeys(next), pos: next[index]![0] as number };
  };
  const model: BandModel = {
    stops: keys.map((key, index) => {
      const color = compiledKeys[index]![1] as readonly number[];
      const transparent = color[3]! <= 0;
      return {
        pos: times[index]!,
        color: colorToHex(color),
        transparent,
        mark: markOf(key[1]),
        label: (pos) => `${ordinal(index)}のキー。時刻 ${pos}${colorDetail(key[1], transparent)}`,
      };
    }),
    css: cssOf(samples),
    describe: `${label}の変化。横が時間。キーが ${keys.length} 個。バーの上を押すと、その時刻にキーを追加する`,
    now: time.t,
    snap: (pos, free) => snapTime(pos, canvas, free),
    move: moved,
    nudge: (index, direction) => {
      const target = moved(index, stepFrame(times[index]!, direction, frameSpan(canvas)));
      return target === null || target.pos === times[index] ? null : target.value;
    },
    colorAt: (pos) => colorHexAt(compiled, name, pos, canvas),
    add: (pos) => {
      const color = colorHexAt(compiled, name, pos, canvas);
      const result = insertKey(keys, times, pos, color ?? "#ffffff");
      return result.added ? { value: withKeys(result.keys), index: result.index } : { index: result.index };
    },
    // キーは 1 個より少なくできない。
    remove: (index) => (keys.length > 1 ? withKeys(keys.filter((_, i) => i !== index)) : null),
  };
  return <StopBand model={model} disabled={disabled} selected={selected} onSelect={onSelect} onHover={onHover} onRemoving={onRemoving} write={write} commit={commit} preview={preview} />;
}

/**
 * 色のトゥイーンの帯。ハンドルは、始まりと終わりの 2 つ。横に引くと、時刻（start、end）が変わる。
 * 追加することも、消すこともできない。色は、欄で変える。
 */
export function ColorTweenBand({ name, label, raw, disabled, write, commit, preview }: { name: string; label: string; raw: JsonObject; disabled: boolean } & CurveWriters): ReactNode {
  const { compiled, canvas, time } = useField();
  const expr = compiled?.params[name];
  const tween = expr?.kind === "tween" && Array.isArray(expr.from) && expr.from.length === 4 && Array.isArray(expr.to) && expr.to.length === 4 ? expr : null;
  const samples = compiled && canvas && tween ? colorSamples(compiled, name, canvas, [tween.start, tween.end]) : null;
  if (!compiled || !canvas || !tween || !samples) return <span className="fx-caption">検証を通ると、ここに動きを表示します。</span>;

  const span = frameSpan(canvas);
  const ends = [
    { key: "start", fallback: 0, name: "始まり", t: tween.start, color: tween.from as readonly number[], raw: raw.from },
    { key: "end", fallback: 1, name: "終わり", t: tween.end, color: tween.to as readonly number[], raw: raw.to },
  ] as const;
  /** 始まりは、終わりより手前。1 フレームより近くへは、寄せられない。式で書いた時刻は、変えない。 */
  const moved = (index: number, t: number): { value: JsonValue; pos: number } | null => {
    const end = ends[index]!;
    if (typeof (raw[end.key] ?? end.fallback) !== "number") return null;
    const gap = 1 / span;
    const limited = Number((index === 0 ? Math.max(0, Math.min(t, tween.end - gap)) : Math.min(1, Math.max(t, tween.start + gap))).toFixed(4));
    const ok = index === 0 ? limited < tween.end : limited > tween.start;
    return ok ? { value: withTweenKey(raw, end.key, limited, end.fallback), pos: limited } : { value: raw, pos: end.t };
  };
  const model: BandModel = {
    stops: ends.map((end) => {
      const transparent = end.color[3]! <= 0;
      return {
        pos: end.t,
        color: colorToHex(end.color),
        transparent,
        mark: markOf(end.raw),
        label: (pos) => `${end.name}。時刻 ${pos === end.t ? numericText(raw[end.key] ?? end.fallback) : pos}${colorDetail(end.raw, transparent)}`,
      };
    }),
    css: cssOf(samples),
    describe: `${label}の変化。横が時間。始まりと終わりに、ハンドルがある`,
    now: time.t,
    snap: (pos, free) => snapTime(pos, canvas, free),
    move: moved,
    nudge: (index, direction) => {
      const target = moved(index, stepFrame(ends[index]!.t, direction, span));
      return target === null || target.pos === ends[index]!.t ? null : target.value;
    },
  };
  return <StopBand model={model} disabled={disabled} selected={null} onSelect={() => undefined} write={write} commit={commit} preview={preview} />;
}
