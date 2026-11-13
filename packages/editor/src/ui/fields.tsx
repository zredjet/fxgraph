// インスペクタの、パラメータ 1 つぶんの編集欄（SPEC 14.1「値の種類の切り替え」。キャンバスの「インスペクタ：値の種類」
// 「インスペクタ：色と vec2 の動き」）。どの欄を出すかは、ノード定義（ParamDef）と、ファイルに書かれた値から決める。

import { createContext, useContext, useId, useState, type ReactNode } from "react";
import {
  EASE_NAMES,
  parseColor,
  type CompiledCanvas,
  type CompiledNode,
  type FrameTime,
  type JsonObject,
  type JsonValue,
  type ParamDef,
  type ResolvedValue,
  type ValueExpr,
} from "@fxgraph/core";
import { Button, Icon, RadioGroup, Select, Switch } from "../aizome/components";
import { CURVE_BOX, curvePath, curveX, curveY, sampleCurve, timeOf, valueAt } from "../model/curve";
import type { NodeView, ParamView } from "../model/graph";
import { ordinal, shortLabel } from "../model/labels";
import { addParamOp, nodeValueOp } from "../model/ops";
import {
  KIND_LABELS,
  KIND_MENU,
  classify,
  colorToHex,
  compatibleParamTypes,
  constantOf,
  convertValue,
  decimalsOf,
  formatNumber,
  kindsFor,
  numericText,
  numericValue,
  parseNumber,
  referenceName,
  round4,
  sliderRange,
  sliderStep,
  type ValueKind,
} from "../model/values";
import { CommitField, Layer, useLayer } from "./common";
import { EMPTY_DRAFT, ParamForm, freshName, type ParamDraft } from "./ParamForm";
import { useEditor, useSession } from "./state";
import { ColorSwatch, paramValueText } from "./TuneScreen";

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

function useField(): FieldContextValue {
  const value = useContext(FieldContext);
  if (!value) throw new Error("FieldContext がありません。");
  return value;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 「t = 0.40 のとき」。 */
function atTime(time: FrameTime): string {
  return `t = ${time.t.toFixed(2)} のとき`;
}

function number2(value: unknown): string {
  return typeof value === "number" ? value.toFixed(2) : "—";
}

// ---- 1 つのパラメータ ----

export function ParamField({ name, def }: { name: string; def: ParamDef }): ReactNode {
  const { view, resolved } = useField();
  const { editable, edit } = useSession();
  const raw = view.raw[name];
  const label = shortLabel(def.doc);
  const kinds = kindsFor(def);
  const actual = classify(def, raw);
  // 「式」を選んだ直後は、値がまだ定数や調整値の形（"0.02"、"$power"）なので、選んだ種類を覚えておく。
  const [forced, setForced] = useState<ValueKind | null>(null);
  const kind = forced === "expr" && typeof raw === "string" ? "expr" : actual;
  const id = useId();
  const write = (value: JsonValue | undefined): void => void edit(nodeValueOp(view.id, name, label, value));

  // 選択肢は、ラジオボタンの見出しに名前を出す（キャンバスの「にじみの足し方（mode）」）。
  if (def.kind === "enum") {
    const value = typeof raw === "string" ? raw : def.default;
    if (def.options.length > 4) {
      return (
        <div className="fx-field" title={def.doc}>
          <FieldHead label={label} name={name} htmlFor={id} />
          <Select id={id} size="sm" options={def.options} value={value} disabled={!editable} onChange={(event) => write(event.target.value)} />
        </div>
      );
    }
    return (
      <div title={def.doc}>
        <RadioGroup label={`${label}（${name}）`} options={def.options} value={value} disabled={!editable} onChange={write} />
      </div>
    );
  }

  return (
    <div className="fx-field" data-field={name}>
      <FieldHead label={label} name={name} htmlFor={id} doc={def.doc}>
        {kinds.length > 0 && (
          <KindMenu
            def={def}
            name={name}
            label={label}
            raw={raw}
            kind={kind}
            kinds={kinds}
            current={resolved?.[name]}
            onPick={(next, value) => {
              setForced(next === "expr" ? "expr" : null);
              write(value);
            }}
          />
        )}
      </FieldHead>
      <ParamBody name={name} def={def} raw={raw} kind={kind} label={label} id={id} write={write} />
    </div>
  );
}

export function FieldHead({ label, name, htmlFor, doc, children }: { label: string; name: string; htmlFor?: string; doc?: string; children?: ReactNode }): ReactNode {
  return (
    <div className="fx-field__head" title={doc}>
      {htmlFor ? (
        <label className="fx-field__label" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="fx-field__label">{label}</span>
      )}
      <span className="fx-field__key">{name}</span>
      <span className="fx-grow" />
      {children}
    </div>
  );
}

interface BodyProps {
  name: string;
  def: ParamDef;
  raw: JsonValue | undefined;
  kind: ValueKind;
  label: string;
  id: string;
  write: (value: JsonValue | undefined) => void;
}

function ParamBody(props: BodyProps): ReactNode {
  const { def, raw, kind, label, id, write, name } = props;
  const { editable } = useSession();
  const { resolved, time } = useField();
  const disabled = !editable;

  if (kind === "param") return <ReferenceChip name={referenceName(raw) ?? ""} />;
  if (kind === "tween" && isObject(raw)) return <TweenEditor {...props} raw={raw} />;
  if (kind === "keys" && isObject(raw)) return <KeysEditor {...props} raw={raw} />;

  switch (def.kind) {
    case "number": {
      if (kind === "expr") return <ExpressionEditor {...props} />;
      const value = typeof raw === "number" ? raw : def.default;
      const [min, max] = sliderRange(def, value);
      const step = sliderStep(min, max, false);
      return (
        <div className="fx-row">
          <input id={id} type="range" className="fx-range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(event) => write(round4(Number(event.target.value)))} />
          <CommitField
            fieldClassName={def.unit ? "fx-w96" : "fx-w72"}
            aria-label={`${label}の値`}
            suffix={def.unit}
            value={formatNumber(value, decimalsOf(step))}
            disabled={disabled}
            onCommit={(text) => {
              const number = parseNumber(text);
              if (number === null) return false;
              write(number);
              return true;
            }}
          />
        </div>
      );
    }
    case "int": {
      const value = typeof raw === "number" ? raw : def.default;
      const ranged = def.min !== undefined || def.max !== undefined || def.hardMin !== undefined || def.hardMax !== undefined;
      const [min, max] = sliderRange(def, value);
      return (
        <div className="fx-row">
          {ranged && <input id={id} type="range" className="fx-range" min={min} max={max} step={1} value={value} disabled={disabled} onChange={(event) => write(Math.round(Number(event.target.value)))} />}
          <CommitField
            {...(ranged ? {} : { id })}
            fieldClassName={def.unit ? "fx-w96" : "fx-w72"}
            aria-label={`${label}の値`}
            suffix={def.unit}
            value={String(value)}
            disabled={disabled}
            onCommit={(text) => {
              const number = parseNumber(text);
              if (number === null || !Number.isInteger(number)) return false;
              write(number);
              return true;
            }}
          />
        </div>
      );
    }
    case "bool":
      return <Switch aria-label={label} checked={typeof raw === "boolean" ? raw : def.default} disabled={disabled} onChange={write} />;
    case "vec2": {
      const value: JsonValue[] = Array.isArray(raw) && raw.length === 2 ? raw : [def.default[0], def.default[1]];
      const current = resolved?.[name];
      const hasExpression = value.some((part) => typeof part === "string");
      const commit = (index: number) => (text: string) => {
        if (text.trim() === "") return false;
        write(value.map((part, i) => (i === index ? numericValue(text) : part)));
        return true;
      };
      return (
        <>
          {(["X", "Y"] as const).map((axis, index) => (
            <div className="fx-row" key={axis}>
              <span className="fx-axis">{axis}</span>
              <CommitField {...(index === 0 ? { id } : {})} fieldClassName="fx-mono" aria-label={`${label}の ${axis}`} value={numericText(value[index])} disabled={disabled} spellCheck={false} onCommit={commit(index)} />
            </div>
          ))}
          {hasExpression && Array.isArray(current) && (
            <span className="fx-caption">
              {atTime(time)} X {number2(current[0])}、Y {number2(current[1])}
            </span>
          )}
        </>
      );
    }
    case "color": {
      if (kind === "expr") return <ColorExpressionEditor {...props} />;
      const value = typeof raw === "string" ? raw : def.default;
      return (
        <div className="fx-row">
          <ColorSwatch color={value} label="色を選ぶ" disabled={disabled} onChange={write} />
          <CommitField
            id={id}
            fieldClassName="fx-w104"
            aria-label={`${label}のコード`}
            value={value}
            disabled={disabled}
            spellCheck={false}
            onCommit={(text) => {
              if (!parseColor(text.trim())) return false;
              write(text.trim());
              return true;
            }}
          />
        </div>
      );
    }
    case "gradient":
      return <GradientEditor {...props} />;
    case "file":
      return <FileEditor {...props} />;
    default:
      return null;
  }
}

// ---- 値の種類のメニュー ----

function KindMenu({
  def,
  name,
  label,
  raw,
  kind,
  kinds,
  current,
  onPick,
}: {
  def: ParamDef;
  name: string;
  label: string;
  raw: JsonValue | undefined;
  kind: ValueKind;
  kinds: ValueKind[];
  current: ResolvedValue | undefined;
  onPick: (kind: ValueKind, value: JsonValue) => void;
}): ReactNode {
  const { view } = useField();
  const { model, editable, edit } = useSession();
  const layer = useLayer();
  /** メニューの中身。kinds: 種類の一覧、params: つなぐ調整値の一覧、create: 新しい調整値の入力。 */
  const [page, setPage] = useState<"kinds" | "params" | "create">("kinds");
  const close = (): void => layer.setOpen(false);
  const constant = constantOf(def, current);
  const constantText = typeof constant === "string" ? constant : typeof constant === "boolean" ? (constant ? "オン" : "オフ") : Array.isArray(constant) ? constant.join(", ") : String(constant);
  const types = compatibleParamTypes(def);
  const candidates = model.params.filter((param) => types.includes(param.type));
  const reference = referenceName(raw);

  const draft = (): ParamDraft => {
    const type = def.kind === "number" || def.kind === "int" || def.kind === "bool" || def.kind === "vec2" || def.kind === "color" ? def.kind : "number";
    const range = def.kind === "number" || def.kind === "int" ? sliderRange(def, typeof constant === "number" ? constant : def.default) : null;
    return {
      ...EMPTY_DRAFT,
      name: freshName(
        name,
        model.params.map((param) => param.name),
      ),
      label,
      type,
      value: typeof constant === "number" || typeof constant === "string" ? String(constant) : "",
      x: Array.isArray(constant) ? String(constant[0]) : "0.5",
      y: Array.isArray(constant) ? String(constant[1]) : "0.5",
      on: constant === true,
      min: range ? String(range[0]) : "",
      max: range ? String(range[1]) : "",
    };
  };

  return (
    <>
      <span ref={layer.setAnchor}>
        <Button
          variant="ghost"
          size="sm"
          iconEnd="chevron-down"
          aria-label="値の種類"
          aria-haspopup="menu"
          aria-expanded={layer.open}
          disabled={!editable}
          onClick={() => {
            setPage("kinds");
            layer.setOpen(!layer.open);
          }}
        >
          {KIND_LABELS[kind]}
        </Button>
      </span>
      {layer.open && (
        <Layer anchor={layer.anchor} align="end" onClose={close}>
          {page === "kinds" && (
            <div className="fx-menu" role="menu" aria-label="値の種類" style={{ width: 264 }}>
              {kinds.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="fx-menu__item"
                  role="menuitemradio"
                  aria-checked={item === kind}
                  onClick={() => {
                    if (item === "param") return setPage("params");
                    if (item !== kind) onPick(item, convertValue(def, raw, item, current));
                    close();
                  }}
                >
                  <span className="fx-grow">{KIND_MENU[item].label}</span>
                  <span className="fx-menu__hint">{item === "const" ? constantText : KIND_MENU[item].hint}</span>
                </button>
              ))}
            </div>
          )}
          {page === "params" && (
            <div className="fx-menu" role="menu" aria-label="つなぐ調整値" style={{ width: 288 }}>
              {candidates.length === 0 && <span className="fx-menu__note">つなげる調整値は、まだありません。</span>}
              {candidates.map((param) => (
                <button
                  key={param.name}
                  type="button"
                  className="fx-menu__item"
                  role="menuitemradio"
                  aria-checked={param.name === reference}
                  onClick={() => {
                    onPick("param", `$${param.name}`);
                    close();
                  }}
                >
                  <span className="fx-mono">${param.name}</span>
                  <span className="fx-grow">{param.label ?? ""}</span>
                  <span className="fx-menu__hint">{paramValueText(param)}</span>
                </button>
              ))}
              <span className="fx-menu__rule" />
              <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setPage("create")}>
                <Icon name="plus" size={16} />
                <span>新しい調整値を作る</span>
              </button>
            </div>
          )}
          {page === "create" && (
            <ParamForm
              mode="add"
              initial={draft()}
              used={model.params.map((param) => param.name)}
              onCancel={close}
              onSubmit={(result) => {
                const error = edit(addParamOp(result.name, { type: result.type, value: result.value, ...result.meta }, { node: view.id, key: name }));
                if (error === null) close();
                return error;
              }}
            />
          )}
        </Layer>
      )}
    </>
  );
}

/** つないである調整値。押すと、「調整」画面のその調整値へ移る。 */
function ReferenceChip({ name }: { name: string }): ReactNode {
  const { ui } = useEditor();
  const { model } = useSession();
  const param: ParamView | undefined = model.params.find((candidate) => candidate.name === name);
  return (
    <div className="fx-row" style={{ minHeight: 28 }}>
      <button type="button" className="fx-chip" onClick={() => ui.set({ screen: "tune", focusParam: name })}>
        <span className="fx-mono">${name}</span>
        {param?.label && <span>{param.label}</span>}
      </button>
      {param ? (
        <>
          {param.type === "color" && typeof param.value === "string" && <ColorSwatch color={param.value} small />}
          <span className="fx-value">= {paramValueText(param)}</span>
        </>
      ) : (
        <span className="fx-value">この調整値は、ありません。</span>
      )}
    </div>
  );
}

// ---- 動きの表示 ----

/** 数値と vec2 の動きを示す曲線。表示だけで、つまんで直すことはできない。 */
function Curve({ name, label, keyTimes }: { name: string; label: string; keyTimes?: readonly number[] }): ReactNode {
  const { compiled, canvas, time } = useField();
  const data = compiled && canvas ? sampleCurve(compiled, name, canvas) : null;
  if (!data || !compiled || !canvas) return <span className="fx-caption">検証を通ると、ここに動きを表示します。</span>;
  const x = curveX(time.t);
  const axes = data.series.length === 2 ? ["X", "Y"] : [""];
  const now = data.series.map((_, index) => {
    const value = valueAt(compiled, name, time);
    return typeof value === "number" ? value : Array.isArray(value) ? (value[index] as number) : Number.NaN;
  });
  const summary =
    data.series.length === 2
      ? `実線が X、破線が Y。${atTime(time)} X ${number2(now[0])}、Y ${number2(now[1])}`
      : `${atTime(time)} ${number2(now[0])}`;
  return (
    <>
      <svg
        className="fx-curve"
        viewBox={`0 0 ${CURVE_BOX.width} ${CURVE_BOX.height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label}の変化。${formatNumber(data.min, 2)} から ${formatNumber(data.max, 2)} の間で動く`}
      >
        <path d={`M ${x} 0 L ${x} ${CURVE_BOX.height}`} style={{ fill: "none", stroke: "var(--border-strong)", strokeWidth: 1 }} />
        {data.series.map((values, index) => (
          <path
            key={axes[index]}
            d={curvePath(values, data)}
            style={{ fill: "none", stroke: "var(--primary)", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", ...(index === 1 ? { strokeDasharray: "4 4" } : {}) }}
          />
        ))}
        {keyTimes?.flatMap((keyTime, keyIndex) =>
          data.series.map((_, index) => {
            const value = valueAt(compiled, name, timeOf(keyTime, canvas));
            const part = typeof value === "number" ? value : Array.isArray(value) ? (value[index] as number) : Number.NaN;
            if (!Number.isFinite(part)) return null;
            const cx = curveX(keyTime);
            const cy = curveY(part, data);
            return <path key={`${keyIndex}-${index}`} d={`M ${cx} ${cy - 4} L ${cx + 4} ${cy} L ${cx} ${cy + 4} L ${cx - 4} ${cy} Z`} style={{ fill: "var(--surface)", stroke: "var(--primary)", strokeWidth: 1.5, strokeLinejoin: "round" }} />;
          }),
        )}
        {now.map((value, index) => (Number.isFinite(value) ? <circle key={index} cx={x} cy={curveY(value, data)} r={3} style={{ fill: "var(--primary)", stroke: "none" }} /> : null))}
      </svg>
      <span className="fx-caption">{summary}</span>
    </>
  );
}

/** 色を、CSS で使える形にする。プリマルチプライドの RGBA から。 */
function cssOf(color: readonly number[] | undefined): string | null {
  return color && color.length === 4 ? colorToHex(color) : null;
}

/** 色の動きを示す帯。左端が t = 0、右端が t = 1。 */
function ColorBand({ name, label }: { name: string; label: string }): ReactNode {
  const { compiled, canvas, time } = useField();
  if (!compiled || !canvas) return <span className="fx-caption">検証を通ると、ここに動きを表示します。</span>;
  const steps = 24;
  const colors = Array.from({ length: steps + 1 }, (_, index) => cssOf(valueAt(compiled, name, timeOf(index / steps, canvas)) as number[] | undefined) ?? "transparent");
  const now = cssOf(valueAt(compiled, name, time) as number[] | undefined);
  return (
    <>
      <div className="fx-band fx-checker" role="img" aria-label={`${label}の変化。${colors[0]} から ${colors[steps]} へ`}>
        <span style={{ background: `linear-gradient(to right, ${colors.join(", ")})` }} />
        <span className="fx-band__mark" style={{ left: `${time.t * 100}%` }} />
      </div>
      <div className="fx-row">
        <ColorSwatch color={now} small />
        <span className="fx-caption">
          {atTime(time)} {now ?? "—"}
        </span>
      </div>
    </>
  );
}

// ---- 式 ----

function ExpressionEditor({ name, raw, label, id, write }: BodyProps): ReactNode {
  const { editable } = useSession();
  return (
    <>
      <CommitField
        id={id}
        fieldClassName="fx-mono"
        aria-label={`${label}の式`}
        value={numericText(raw)}
        disabled={!editable}
        spellCheck={false}
        onCommit={(text) => {
          if (text.trim() === "") return false;
          // 数値だけを書いても、式として（文字列のまま）書く。種類を「式」にしたままにするため。
          write(text.trim());
          return true;
        }}
      />
      <Curve name={name} label={label} />
    </>
  );
}

function ColorExpressionEditor({ name, raw, label, id, write }: BodyProps): ReactNode {
  const { editable } = useSession();
  const { resolved } = useField();
  const now = cssOf(resolved?.[name] as number[] | undefined);
  return (
    <>
      <CommitField
        id={id}
        fieldClassName="fx-mono"
        aria-label={`${label}の式`}
        value={typeof raw === "string" ? raw : ""}
        disabled={!editable}
        spellCheck={false}
        onCommit={(text) => {
          if (text.trim() === "") return false;
          write(text.trim());
          return true;
        }}
      />
      <div className="fx-row">
        <ColorSwatch color={now} />
        <span className="fx-value fx-mono">= {now ?? "—"}</span>
      </div>
    </>
  );
}

/** 行（キー、グラデーションの色）を消すボタン。 */
function RemoveButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }): ReactNode {
  return (
    <button type="button" className="fx-remove" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon name="x" size={16} />
    </button>
  );
}

// ---- トゥイーン ----

/** tween と keys のキーの並び。足すキーは、この順になる所に入れる。 */
const TWEEN_ORDER = ["from", "to", "start", "end", "ease"];
const KEYS_ORDER = ["keys", "ease"];

/** オブジェクトのキーを 1 つ書く。今ないキーは、order の順になる所に足す。 */
function withKey(object: JsonObject, order: readonly string[], key: string, value: JsonValue): JsonObject {
  if (Object.hasOwn(object, key)) return { ...object, [key]: value };
  const result: JsonObject = {};
  let placed = false;
  for (const [existing, current] of Object.entries(object)) {
    if (!placed && order.indexOf(existing) > order.indexOf(key)) {
      result[key] = value;
      placed = true;
    }
    result[existing] = current;
  }
  if (!placed) result[key] = value;
  return result;
}

/** 開始と終了の値、キーの値。color なら色、vec2 なら [x, y]、number なら数値か式。 */
function colorOf(expr: ValueExpr | undefined, pick: (expr: ValueExpr) => unknown): string | null {
  if (!expr) return null;
  const value = pick(expr);
  return Array.isArray(value) && value.length === 4 ? colorToHex(value as number[]) : null;
}

/** 色を書く欄。色の値、"$名前"、色の式を書ける。横に、計算した色を出す。 */
function ColorCell({ value, shown, label, disabled, onCommit }: { value: JsonValue | undefined; shown: string | null; label: string; disabled: boolean; onCommit: (text: string) => void }): ReactNode {
  const text = typeof value === "string" ? value : "";
  return (
    <>
      <ColorSwatch color={shown ?? (parseColor(text) ? text : null)} />
      <CommitField
        fieldClassName="fx-mono"
        aria-label={label}
        value={text}
        disabled={disabled}
        spellCheck={false}
        onCommit={(next) => {
          if (next.trim() === "") return false;
          onCommit(next.trim());
          return true;
        }}
      />
    </>
  );
}

function TweenEditor({ name, def, raw, label, write }: BodyProps & { raw: JsonObject }): ReactNode {
  const { editable } = useSession();
  const { compiled } = useField();
  const disabled = !editable;
  const expr = compiled?.params[name];
  const set = (key: string, value: JsonValue, fallback?: JsonValue): void => {
    // 書かれていないキーに、既定値と同じ値を選んだだけなら、何も書かない。
    if (!Object.hasOwn(raw, key) && value === fallback) return;
    write(withKey(raw, TWEEN_ORDER, key, value));
  };
  const numeric = (key: string, fallback?: number) => (text: string) => {
    if (text.trim() === "") return false;
    set(key, numericValue(text), fallback);
    return true;
  };
  const timing = (
    <div className="fx-row fx-row--top">
      <Select
        size="sm"
        fieldClassName="fx-flex2"
        label="イージング"
        options={EASE_NAMES}
        value={typeof raw.ease === "string" ? raw.ease : "linear"}
        disabled={disabled}
        onChange={(event) => set("ease", event.target.value, "linear")}
      />
      <CommitField label="始まり" value={numericText(raw.start ?? 0)} disabled={disabled} onCommit={numeric("start", 0)} />
      <CommitField label="終わり" value={numericText(raw.end ?? 1)} disabled={disabled} onCommit={numeric("end", 1)} />
    </div>
  );

  if (def.kind === "color") {
    return (
      <>
        <ColorBand name={name} label={label} />
        <div className="fx-columns">
          <span>開始の色</span>
          <span>終了の色</span>
        </div>
        <div className="fx-row">
          <ColorCell value={raw.from} shown={colorOf(expr, (e) => (e.kind === "tween" ? e.from : null))} label="開始の色" disabled={disabled} onCommit={(text) => set("from", text)} />
          <ColorCell value={raw.to} shown={colorOf(expr, (e) => (e.kind === "tween" ? e.to : null))} label="終了の色" disabled={disabled} onCommit={(text) => set("to", text)} />
        </div>
        {timing}
      </>
    );
  }

  if (def.kind === "vec2") {
    const from: JsonValue[] = Array.isArray(raw.from) ? raw.from : [0, 0];
    const to: JsonValue[] = Array.isArray(raw.to) ? raw.to : [0, 0];
    const part = (key: "from" | "to", source: JsonValue[], index: number) => (text: string) => {
      if (text.trim() === "") return false;
      set(
        key,
        source.map((item, i) => (i === index ? numericValue(text) : item)),
      );
      return true;
    };
    return (
      <>
        <Curve name={name} label={label} />
        <div className="fx-row fx-row--top">
          <CommitField label="開始 X" value={numericText(from[0])} disabled={disabled} onCommit={part("from", from, 0)} />
          <CommitField label="開始 Y" value={numericText(from[1])} disabled={disabled} onCommit={part("from", from, 1)} />
          <CommitField label="終了 X" value={numericText(to[0])} disabled={disabled} onCommit={part("to", to, 0)} />
          <CommitField label="終了 Y" value={numericText(to[1])} disabled={disabled} onCommit={part("to", to, 1)} />
        </div>
        {timing}
      </>
    );
  }

  return (
    <>
      <Curve name={name} label={label} />
      <div className="fx-row fx-row--top">
        <CommitField label="開始値" value={numericText(raw.from)} disabled={disabled} onCommit={numeric("from")} />
        <CommitField label="終了値" value={numericText(raw.to)} disabled={disabled} onCommit={numeric("to")} />
      </div>
      {timing}
    </>
  );
}

// ---- キー ----

function KeysEditor({ name, def, raw, label, write }: BodyProps & { raw: JsonObject }): ReactNode {
  const { editable } = useSession();
  const { compiled, canvas } = useField();
  const disabled = !editable;
  const keys: JsonValue[][] = Array.isArray(raw.keys) ? raw.keys.filter((key): key is JsonValue[] => Array.isArray(key)) : [];
  const expr = compiled?.params[name];
  const compiledKeys = expr?.kind === "keys" ? expr.keys : [];
  const baseEase = typeof raw.ease === "string" ? raw.ease : "linear";

  const setKeys = (next: JsonValue[][]): void => write(withKey(raw, KEYS_ORDER, "keys", next));
  const setKey = (index: number, slot: number, value: JsonValue): void => {
    setKeys(
      keys.map((key, i) => {
        if (i !== index) return key;
        const copy = [...key];
        copy[slot] = value;
        return copy;
      }),
    );
  };
  const numeric = (index: number, slot: number) => (text: string) => {
    if (text.trim() === "") return false;
    setKey(index, slot, numericValue(text));
    return true;
  };
  const vecPart = (index: number, axis: number) => (text: string) => {
    if (text.trim() === "") return false;
    const value: JsonValue[] = Array.isArray(keys[index]![1]) ? (keys[index]![1] as JsonValue[]) : [0, 0];
    setKey(
      index,
      1,
      value.map((item, i) => (i === axis ? numericValue(text) : item)),
    );
    return true;
  };

  /** キーを足す。最後のキーが t = 1 より前なら、t = 1 に足す。そうでなければ、最後の 2 つの間に足す。動きは変えない。 */
  const addKey = (): void => {
    const times = compiledKeys.map((key) => key[0]);
    const last = keys[keys.length - 1];
    const lastTime = times[times.length - 1];
    if (!last || lastTime === undefined) return;
    if (lastTime < 1) return setKeys([...keys, [1, last[1]!]]);
    const previous = times[times.length - 2] ?? 0;
    const time = round4((previous + lastTime) / 2);
    const current = compiled && canvas ? valueAt(compiled, name, timeOf(time, canvas)) : undefined;
    const value = current === undefined ? last[1]! : constantOf(def, current);
    setKeys([...keys.slice(0, -1), [time, value], last]);
  };

  /** キーを消す。キーは 1 個以上要るので、最後の 1 個は消せない。 */
  const remove = (index: number): ReactNode => (
    <RemoveButton label={`${ordinal(index)}のキーを削除`} disabled={disabled || keys.length <= 1} onClick={() => setKeys(keys.filter((_, i) => i !== index))} />
  );

  const ease = (index: number, width?: string): ReactNode =>
    index < keys.length - 1 ? (
      <Select
        size="sm"
        {...(width ? { fieldClassName: width } : {})}
        aria-label={`${ordinal(index)}のキーから次のキーまでの動き`}
        options={EASE_NAMES}
        value={typeof keys[index]![2] === "string" ? (keys[index]![2] as string) : baseEase}
        disabled={disabled}
        onChange={(event) => setKey(index, 2, event.target.value)}
      />
    ) : (
      <span className={width ?? "fx-grow"} style={width ? undefined : { flex: "1 1 0" }} />
    );

  const add = (
    <div className="fx-row">
      <Button variant="ghost" size="sm" iconStart="plus" disabled={disabled || compiledKeys.length === 0} onClick={addKey}>
        キーを追加
      </Button>
    </div>
  );

  if (def.kind === "color") {
    return (
      <>
        <ColorBand name={name} label={label} />
        <div className="fx-columns">
          <span className="fx-w52">時刻</span>
          <span>色</span>
          <span className="fx-w84">次のキーまでの動き</span>
          <span className="fx-w20" />
        </div>
        {keys.map((key, index) => (
          <div className="fx-row" key={index}>
            <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの時刻`} value={numericText(key[0])} disabled={disabled} onCommit={numeric(index, 0)} />
            <ColorCell
              value={key[1]}
              shown={colorOf(expr, (e) => (e.kind === "keys" ? e.keys[index]?.[1] : null))}
              label={`${ordinal(index)}のキーの色`}
              disabled={disabled}
              onCommit={(text) => setKey(index, 1, text)}
            />
            {ease(index, "fx-w84")}
            {remove(index)}
          </div>
        ))}
        {add}
      </>
    );
  }

  if (def.kind === "vec2") {
    return (
      <>
        <Curve name={name} label={label} keyTimes={compiledKeys.map((key) => key[0])} />
        <div className="fx-columns">
          <span className="fx-w52">時刻</span>
          <span className="fx-w52">X</span>
          <span className="fx-w52">Y</span>
          <span>次のキーまでの動き</span>
          <span className="fx-w20" />
        </div>
        {keys.map((key, index) => {
          const value: JsonValue[] = Array.isArray(key[1]) ? key[1] : [];
          return (
            <div className="fx-row" key={index}>
              <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの時刻`} value={numericText(key[0])} disabled={disabled} onCommit={numeric(index, 0)} />
              <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの X`} value={numericText(value[0])} disabled={disabled} onCommit={vecPart(index, 0)} />
              <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの Y`} value={numericText(value[1])} disabled={disabled} onCommit={vecPart(index, 1)} />
              {ease(index)}
              {remove(index)}
            </div>
          );
        })}
        {add}
      </>
    );
  }

  return (
    <>
      <Curve name={name} label={label} keyTimes={compiledKeys.map((key) => key[0])} />
      <div className="fx-columns">
        <span className="fx-w64">時刻</span>
        <span className="fx-w64">値</span>
        <span>次のキーまでの動き</span>
        <span className="fx-w20" />
      </div>
      {keys.map((key, index) => (
        <div className="fx-row" key={index}>
          <CommitField fieldClassName="fx-w64" aria-label={`${ordinal(index)}のキーの時刻`} value={numericText(key[0])} disabled={disabled} onCommit={numeric(index, 0)} />
          <CommitField fieldClassName="fx-w64" aria-label={`${ordinal(index)}のキーの値`} value={numericText(key[1])} disabled={disabled} onCommit={numeric(index, 1)} />
          {ease(index)}
          {remove(index)}
        </div>
      ))}
      {add}
    </>
  );
}

// ---- グラデーション ----

function GradientEditor({ name, def, raw, write }: BodyProps): ReactNode {
  const { editable } = useSession();
  const { compiled } = useField();
  const disabled = !editable;
  const source: JsonValue[] = Array.isArray(raw) ? raw : Array.isArray(def.default) ? def.default : [];
  // 色だけを並べた書き方（等間隔）か、[位置, 色] の書き方か。
  const paired = source.length > 0 && source.every((stop) => Array.isArray(stop));
  const stops: { pos: JsonValue; color: JsonValue }[] = source.map((stop, index) =>
    Array.isArray(stop) ? { pos: stop[0] ?? 0, color: stop[1] ?? "" } : { pos: source.length > 1 ? round4(index / (source.length - 1)) : 0, color: stop },
  );
  const expr = compiled?.params[name];
  const shown = expr?.kind === "gradient" ? expr.gradient.stops : [];

  const pairs = (): JsonValue[][] => stops.map((stop) => [stop.pos, stop.color]);
  const setColor = (index: number, color: string): void => {
    write(paired ? pairs().map((pair, i) => (i === index ? [pair[0]!, color] : pair)) : stops.map((stop, i) => (i === index ? color : stop.color)));
  };
  const setPosition = (index: number, pos: JsonValue): void => write(pairs().map((pair, i) => (i === index ? [pos, pair[1]!] : pair)));

  /** 色を足す。最後の 2 色の間に、その中間の色を入れる。グラデーションの見た目は変わらない。 */
  const addStop = (): void => {
    const before = shown[shown.length - 2];
    const last = shown[shown.length - 1];
    const lastPair = pairs()[stops.length - 1];
    if (!before || !last || !lastPair) return;
    const middle = last.color.map((value, channel) => (value + before.color[channel]!) / 2);
    write([...pairs().slice(0, -1), [round4((before.pos + last.pos) / 2), colorToHex(middle)], lastPair]);
  };

  /**
   * 色を消す。残りの色の位置は変えない。色だけを並べた書き方（等間隔）は、消した後も等間隔になるときだけ、そのまま。
   * そうでなければ、[位置, 色] の書き方に直す。色は 2 個以上要るので、最後の 2 個は消せない。
   */
  const removeStop = (index: number): void => {
    const rest = stops.filter((_, i) => i !== index);
    const even = !paired && rest.every((stop, i) => typeof stop.pos === "number" && Math.abs(stop.pos - (rest.length > 1 ? i / (rest.length - 1) : 0)) < 1e-6);
    write(even ? rest.map((stop) => stop.color) : rest.map((stop) => [stop.pos, stop.color]));
  };

  const css = shown.map((stop) => `${colorToHex(stop.color)} ${round4(stop.pos * 100)}%`).join(", ");
  return (
    <>
      <div className="fx-band fx-checker" role="img" aria-label="グラデーション">
        {shown.length > 0 && <span style={{ background: `linear-gradient(to right, ${css})` }} />}
      </div>
      <div className="fx-columns">
        <span className="fx-w64">位置</span>
        <span>色</span>
        <span className="fx-w20" />
      </div>
      {stops.map((stop, index) => (
        <div className="fx-row" key={index}>
          <CommitField
            fieldClassName="fx-w64"
            aria-label={`${ordinal(index)}の位置`}
            value={numericText(stop.pos)}
            disabled={disabled}
            onCommit={(text) => {
              if (text.trim() === "") return false;
              setPosition(index, numericValue(text));
              return true;
            }}
          />
          <ColorCell value={stop.color} shown={shown[index] ? colorToHex(shown[index].color) : null} label={`${ordinal(index)}の色`} disabled={disabled} onCommit={(text) => setColor(index, text)} />
          <RemoveButton label={`${ordinal(index)}の色を削除`} disabled={disabled || stops.length <= 2} onClick={() => removeStop(index)} />
        </div>
      ))}
      <div className="fx-row">
        <Button variant="ghost" size="sm" iconStart="plus" disabled={disabled || shown.length < 2} onClick={addStop}>
          色を追加
        </Button>
      </div>
    </>
  );
}

// ---- 画像のパス ----

function FileEditor({ raw, label, id, write }: BodyProps): ReactNode {
  const { editable } = useSession();
  const { doc } = useEditor();
  const path = typeof raw === "string" ? raw : "";
  const entry = doc.getState().images[path];
  return (
    <CommitField
      id={id}
      fieldClassName="fx-mono"
      aria-label={label}
      value={path}
      disabled={!editable}
      spellCheck={false}
      description="グラフファイルのあるフォルダからの相対パスで書きます。PNG だけを読めます。"
      error={entry && "error" in entry ? entry.error : undefined}
      onCommit={(text) => {
        if (text.trim() === "") return false;
        write(text.trim());
        return true;
      }}
    />
  );
}
