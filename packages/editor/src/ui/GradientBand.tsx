// グラデーションのバー（SPEC 14.3。設計キャンバスの 4 段目「色の帯を直す」）。バーとハンドルは、StopBand。
// ここでは、グラデーションの内容（色の並び）から、帯の内容を作る。横は、位置（0〜1）。

import type { ReactNode } from "react";
import type { GradientStop } from "@fxgraph/core";
import { colorKind, gradientHexAt, insertStop, moveStop, removeStop, type GradientView } from "../model/gradient";
import { ordinal } from "../model/labels";
import { colorToHex, round4 } from "../model/values";
import type { CurveWriters } from "./CurveEditor";
import { StopBand, type BandHover, type BandModel } from "./StopBand";

/** バーの上で追加するとき、これより近い色があれば、追加せずに、その色を選ぶ。 */
const SAME_POSITION = 0.005;

/** ハンドルの下に出すマーク。式なら「式」、調整値なら「$」。 */
export function markOf(color: unknown): "" | "式" | "$" {
  const kind = colorKind(typeof color === "string" ? color : "");
  return kind === "expr" ? "式" : kind === "param" ? "$" : "";
}

/** ハンドルの、読み上げる名前に追加する説明。「。式」「。調整値 $color」「、透明」。 */
export function colorDetail(color: unknown, transparent: boolean): string {
  const mark = markOf(color);
  return mark === "式" ? "。式" : mark === "$" ? `。調整値 ${String(color)}` : transparent ? "、透明" : "";
}

export function GradientBand({
  view,
  shown,
  disabled,
  selected,
  onSelect,
  onHover,
  onRemoving,
  write,
  commit,
  preview,
}: {
  /** ファイルに書いた色の並び。 */
  view: GradientView;
  /** 計算した色の並び（位置と、プリマルチプライドの色）。 */
  shown: readonly GradientStop[];
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number) => void;
  onHover: (hover: BandHover | null) => void;
  /** ハンドルを、バーから下へ引き離している間は true。 */
  onRemoving: (removing: boolean) => void;
} & CurveWriters): ReactNode {
  const positions = shown.map((stop) => stop.pos);
  // 検証を通っていない間は、ハンドルを出さない（色の数と、計算した色の数が、合わない）。
  const ready = shown.length === view.stops.length;
  const limit = (index: number, pos: number): number => Math.min(positions[index + 1] ?? 1, Math.max(positions[index - 1] ?? 0, pos));
  const model: BandModel = {
    stops: ready
      ? view.stops.map((stop, index) => {
          const transparent = shown[index]!.color[3] <= 0;
          return {
            pos: positions[index]!,
            color: colorToHex(shown[index]!.color),
            transparent,
            mark: markOf(stop.color),
            label: (pos) => `${ordinal(index)}の色。位置 ${pos}${colorDetail(stop.color, transparent)}`,
          };
        })
      : [],
    css: shown.map((stop) => `${colorToHex(stop.color)} ${round4(stop.pos * 100)}%`).join(", "),
    describe: `グラデーション。色が ${view.stops.length} 個。バーの上を押すと、その位置に色を追加する`,
    // 引いている間の位置は、0.01 刻み。Shift を押している間は、0.001 刻み。
    snap: (pos, free) => Number(pos.toFixed(free ? 3 : 2)),
    move: (index, pos) => {
      const limited = limit(index, pos);
      return { value: moveStop(view.stops, positions, index, limited), pos: limited };
    },
    nudge: (index, direction) => {
      const pos = limit(index, Math.min(1, Math.max(0, round4(positions[index]! + direction * 0.01))));
      return pos === positions[index] ? null : moveStop(view.stops, positions, index, pos);
    },
    colorAt: (pos) => gradientHexAt(shown, pos),
    add: (pos) => {
      const near = positions.findIndex((other) => Math.abs(other - pos) < SAME_POSITION);
      if (near >= 0) return { index: near };
      const result = insertStop(view.stops, positions, pos, gradientHexAt(shown, pos));
      return { value: result.stops, index: result.index };
    },
    // 色は 2 個より少なくできない。
    remove: (index) => (view.stops.length > 2 ? removeStop(view, index) : null),
  };
  return <StopBand model={model} disabled={disabled} selected={selected} onSelect={onSelect} onHover={onHover} onRemoving={onRemoving} write={write} commit={commit} preview={preview} />;
}
