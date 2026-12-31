// 調整値（params）を追加する、設定を変えるための入力（SPEC 14.1。キャンバスの「調整値と名前の操作」）。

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
  /** number と int の値、color の値、enum の値。 */
  value: string;
  /** vec2 の値。 */
  x: string;
  y: string;
  /** bool の値。 */
  on: boolean;
  min: string;
  max: string;
  /** enum の選択肢（カンマ区切り）。 */
  options: string;
  /** gradient の色リスト（カンマ区切りの HEX、または JSON 配列）。 */
  gradient: string;
}

export const EMPTY_DRAFT: ParamDraft = {
  name: "",
  label: "",
  type: "number",
  value: "1",
  x: "0.5",
  y: "0.5",
  on: true,
  min: "0",
  max: "2",
  options: "add, screen, normal",
  gradient: "#ffffff, #ff6600, #33000000",
};

function optionalNumber(text: string): number | undefined | "invalid" {
  if (text.trim() === "") return undefined;
  return parseNumber(text) ?? "invalid";
}

function parseGradientDraft(raw: string): JsonValue | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed) || parsed.length < 2) return null;
      return parsed as JsonValue;
    } catch {
      return null;
    }
  }
  const parts = trimmed.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  if (parts.length < 2) return null;
  for (const hex of parts) {
    if (!parseColor(hex)) return null;
  }
  return parts;
}

/** 入力から、ファイルに書く値と設定を作る。誤りがあれば、その説明。 */
function readDraft(draft: ParamDraft): { value: JsonValue; meta: GraphParamMeta } | { error: string } {
  // ファイルに書く順（min、max、options、label）に入れる。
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
  } else if (draft.type === "enum") {
    const opts = draft.options
      .split(",")
      .map((s) => s.trim())
      .filter((s, i, arr) => s.length > 0 && arr.indexOf(s) === i);
    if (opts.length === 0) return { error: "選択肢（カンマ区切り）を 1 つ以上入力してください。" };
    meta.options = opts;
    const chosen = draft.value.trim();
    value = opts.includes(chosen) ? chosen : opts[0]!;
  } else if (draft.type === "gradient") {
    const stops = parseGradientDraft(draft.gradient);
    if (stops === null) return { error: "グラデーションは 2 色以上の #rrggbb（カンマ区切り）または JSON 配列で入力してください。" };
    value = stops;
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
 * editValue が true なら、edit でも、値を直せる（部品の調整値の、既定の値。SPEC 14.5）。valueLabel は、値の欄の名前。
 */
export function ParamForm({
  mode,
  initial,
  used,
  editValue = false,
  valueLabel = "値",
  onSubmit,
  onCancel,
}: {
  mode: "add" | "edit";
  initial: ParamDraft;
  used: readonly string[];
  editValue?: boolean;
  valueLabel?: string;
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
  /** 値の欄を出すか。 */
  const withValue = mode === "add" || editValue;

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
          {withValue && <TextField size="sm" label={valueLabel} value={draft.value} onChange={(event) => set({ value: event.target.value })} autoComplete="off" />}
          <TextField size="sm" label="最小" value={draft.min} onChange={(event) => set({ min: event.target.value })} autoComplete="off" />
          <TextField size="sm" label="最大" value={draft.max} onChange={(event) => set({ max: event.target.value })} autoComplete="off" />
        </div>
      )}
      {withValue && draft.type === "color" && (
        <TextField size="sm" fieldClassName="fx-mono" label={valueLabel} value={draft.value} onChange={(event) => set({ value: event.target.value })} autoComplete="off" spellCheck={false} />
      )}
      {withValue && draft.type === "vec2" && (
        <div className="fx-row fx-row--top">
          <TextField size="sm" label="X" value={draft.x} onChange={(event) => set({ x: event.target.value })} autoComplete="off" />
          <TextField size="sm" label="Y" value={draft.y} onChange={(event) => set({ y: event.target.value })} autoComplete="off" />
        </div>
      )}
      {withValue && draft.type === "bool" && <Switch label={valueLabel} checked={draft.on} onChange={(on) => set({ on })} />}
      {draft.type === "enum" && (
        <>
          <TextField
            size="sm"
            fieldClassName="fx-mono"
            label="選択肢（カンマ区切り）"
            value={draft.options}
            onChange={(event) => set({ options: event.target.value })}
            autoComplete="off"
            spellCheck={false}
          />
          {withValue && (() => {
            const opts = draft.options
              .split(",")
              .map((s) => s.trim())
              .filter((s, i, arr) => s.length > 0 && arr.indexOf(s) === i);
            return opts.length > 0 ? (
              <Select
                size="sm"
                label={valueLabel}
                options={opts}
                value={opts.includes(draft.value) ? draft.value : opts[0]!}
                onChange={(event) => set({ value: event.target.value })}
              />
            ) : null;
          })()}
        </>
      )}
      {withValue && draft.type === "gradient" && (
        <TextField
          size="sm"
          fieldClassName="fx-mono"
          label={valueLabel}
          description="2色以上の #rrggbb（カンマ区切り）または JSON 配列"
          value={draft.gradient}
          onChange={(event) => set({ gradient: event.target.value })}
          autoComplete="off"
          spellCheck={false}
        />
      )}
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
