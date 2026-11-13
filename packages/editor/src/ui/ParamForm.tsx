// 調整値（params）を足す、設定を変えるための入力（SPEC 14.1。キャンバスの「調整値と名前の操作」）。

import { useState, type ReactNode } from "react";
import { PARAM_TYPES, parseColor, type JsonValue, type ParamType } from "@fxgraph/core";
import type { GraphParamMeta } from "@fxgraph/core/edit";
import { Button, Select, Switch, TextField } from "../aizome/components";
import { parseNumber } from "../model/values";

const NAME = /^[a-z][a-zA-Z0-9_]*$/;
const NAME_RULE = "小文字で始まる半角の英数字と _ が使えます。";

/** 名前が使えない理由。使えれば null。 */
export function nameProblem(name: string, used: readonly string[]): string | null {
  if (name === "") return "名前を入力してください。";
  if (!NAME.test(name)) return "小文字で始まる半角の英数字と _ だけが使えます。";
  if (used.includes(name)) return `「${name}」は、すでに使われています。別の名前にしてください。`;
  return null;
}

/** まだ使われていない名前を作る（strength、strength2、strength3…）。 */
export function freshName(base: string, used: readonly string[]): string {
  if (!used.includes(base)) return base;
  for (let n = 2; ; n++) if (!used.includes(`${base}${n}`)) return `${base}${n}`;
}

export interface ParamDraft {
  name: string;
  label: string;
  type: ParamType;
  /** number と int の値、color の値。 */
  value: string;
  /** vec2 の値。 */
  x: string;
  y: string;
  /** bool の値。 */
  on: boolean;
  min: string;
  max: string;
}

export const EMPTY_DRAFT: ParamDraft = { name: "", label: "", type: "number", value: "1", x: "0.5", y: "0.5", on: true, min: "0", max: "2" };

function optionalNumber(text: string): number | undefined | "invalid" {
  if (text.trim() === "") return undefined;
  return parseNumber(text) ?? "invalid";
}

/** 入力から、ファイルに書く値と設定を作る。誤りがあれば、その説明。 */
function readDraft(draft: ParamDraft): { value: JsonValue; meta: GraphParamMeta } | { error: string } {
  // ファイルに書く順（min、max、label）に入れる。
  const meta: GraphParamMeta = {};
  const label = draft.label.trim();
  let value: JsonValue;
  if (draft.type === "number" || draft.type === "int") {
    const number = parseNumber(draft.value);
    if (number === null) return { error: "値には、数値を入力してください。" };
    if (draft.type === "int" && !Number.isInteger(number)) return { error: "値には、整数を入力してください。" };
    const min = optionalNumber(draft.min);
    const max = optionalNumber(draft.max);
    if (min === "invalid" || max === "invalid") return { error: "最小と最大には、数値を入力してください。空のままでもかまいません。" };
    if (min !== undefined && max !== undefined && min >= max) return { error: "最小は、最大より小さくしてください。" };
    if (min !== undefined) meta.min = min;
    if (max !== undefined) meta.max = max;
    value = number;
  } else if (draft.type === "color") {
    if (!parseColor(draft.value.trim())) return { error: "値には、#rrggbb の形の色を入力してください。" };
    value = draft.value.trim();
  } else if (draft.type === "vec2") {
    const x = parseNumber(draft.x);
    const y = parseNumber(draft.y);
    if (x === null || y === null) return { error: "X と Y には、数値を入力してください。" };
    value = [x, y];
  } else {
    value = draft.on;
  }
  if (label !== "") meta.label = label;
  return { value, meta };
}

export interface ParamFormResult {
  name: string;
  type: ParamType;
  value: JsonValue;
  meta: GraphParamMeta;
}

/**
 * mode が add なら、名前、ラベル、型、値、範囲を入力する。edit なら、名前、ラベル、範囲だけ（型と値は変えない）。
 * used は、すでに使われている調整値の名前（edit のときは、自分の名前を除く）。
 */
export function ParamForm({
  mode,
  initial,
  used,
  onSubmit,
  onCancel,
}: {
  mode: "add" | "edit";
  initial: ParamDraft;
  used: readonly string[];
  onSubmit: (result: ParamFormResult) => string | null;
  onCancel: () => void;
}): ReactNode {
  const [draft, setDraft] = useState(initial);
  const [failure, setFailure] = useState<string | null>(null);
  const set = (patch: Partial<ParamDraft>): void => {
    setDraft({ ...draft, ...patch });
    setFailure(null);
  };
  const nameError = draft.name === initial.name && mode === "add" && draft.name === "" ? null : nameProblem(draft.name, used);
  const read = readDraft(draft);
  const valueError = "error" in read ? read.error : null;
  const ready = nameProblem(draft.name, used) === null && valueError === null;
  const numeric = draft.type === "number" || draft.type === "int";

  const submit = (): void => {
    if (!ready || "error" in read) return;
    setFailure(onSubmit({ name: draft.name, type: draft.type, value: read.value, meta: read.meta }));
  };

  return (
    <form
      className="fx-pop"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <TextField
        size="sm"
        fieldClassName="fx-mono"
        label="名前"
        value={draft.name}
        onChange={(event) => set({ name: event.target.value })}
        description={NAME_RULE}
        error={nameError ?? undefined}
        autoComplete="off"
        spellCheck={false}
        autoFocus
      />
      <TextField size="sm" label="ラベル" value={draft.label} onChange={(event) => set({ label: event.target.value })} autoComplete="off" />
      {mode === "add" && <Select size="sm" label="型" options={PARAM_TYPES} value={draft.type} onChange={(event) => set({ type: event.target.value as ParamType })} />}
      {numeric && (
        <div className="fx-row fx-row--top">
          {mode === "add" && <TextField size="sm" label="値" value={draft.value} onChange={(event) => set({ value: event.target.value })} autoComplete="off" />}
          <TextField size="sm" label="最小" value={draft.min} onChange={(event) => set({ min: event.target.value })} autoComplete="off" />
          <TextField size="sm" label="最大" value={draft.max} onChange={(event) => set({ max: event.target.value })} autoComplete="off" />
        </div>
      )}
      {mode === "add" && draft.type === "color" && (
        <TextField size="sm" fieldClassName="fx-mono" label="値" value={draft.value} onChange={(event) => set({ value: event.target.value })} autoComplete="off" spellCheck={false} />
      )}
      {mode === "add" && draft.type === "vec2" && (
        <div className="fx-row fx-row--top">
          <TextField size="sm" label="X" value={draft.x} onChange={(event) => set({ x: event.target.value })} autoComplete="off" />
          <TextField size="sm" label="Y" value={draft.y} onChange={(event) => set({ y: event.target.value })} autoComplete="off" />
        </div>
      )}
      {mode === "add" && draft.type === "bool" && <Switch label="値" checked={draft.on} onChange={(on) => set({ on })} />}
      {(valueError ?? failure) && nameError === null && draft.name !== "" && <p className="az-field__error">{valueError ?? failure}</p>}
      <div className="fx-pop__actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          キャンセル
        </Button>
        <Button variant={ready ? "primary" : "secondary"} size="sm" type="submit" disabled={!ready}>
          {mode === "add" ? "追加" : "変更"}
        </Button>
      </div>
    </form>
  );
}
