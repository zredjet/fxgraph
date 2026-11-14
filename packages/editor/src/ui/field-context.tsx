// インスペクタの欄が、共通で使うもの。選んでいるノードの、検証を通った形と、今のフレームでの値。

import { createContext, useContext } from "react";
import type { CompiledCanvas, CompiledNode, FrameTime, ResolvedValue } from "@fxgraph/core";
import type { NodeView } from "../model/graph";

/** 選んでいるノードについて、欄が共通で使うもの。 */
export interface FieldContextValue {
  view: NodeView;
  /** 検証を通っているときだけ。 */
  compiled: CompiledNode | undefined;
  canvas: CompiledCanvas | undefined;
  /** 今のフレームでの、各パラメータの値。 */
  resolved: Record<string, ResolvedValue> | null;
  time: FrameTime;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

export function useField(): FieldContextValue {
  const value = useContext(FieldContext);
  if (!value) throw new Error("FieldContext がありません。");
  return value;
}

/** 「t = 0.40 のとき」。 */
export function atTime(time: FrameTime): string {
  return `t = ${time.t.toFixed(2)} のとき`;
}

export function number2(value: unknown): string {
  return typeof value === "number" ? value.toFixed(2) : "—";
}
