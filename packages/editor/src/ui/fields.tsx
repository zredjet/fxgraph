// インスペクタの、パラメータ 1 つぶんの編集欄（SPEC 14.1「値の種類の切り替え」。キャンバスの「インスペクタ：値の種類」
// 「インスペクタ：色と vec2 の動き」）。どの欄を出すかは、ノード定義（ParamDef）と、ファイルに書かれた値から決める。

import { useId, useState, type ReactNode } from "react";
import { parseColor, type JsonObject, type JsonValue, type ParamDef, type ResolvedValue, type ValueExpr } from "@fxgraph/core";
import { Button, Icon, RadioGroup, Select, Switch } from "../aizome/components";
import { CURVE_BOX, KEYS_ORDER, curvePath, curveX, curveY, sampleCurve, timeOf, valueAt, withKey, withTweenKey } from "../model/curve";
import { colorKind, moveStop, readGradient, removeStop, toPairs } from "../model/gradient";
import { editScope, type ParamView } from "../model/graph";
import { ordinal, shortLabel } from "../model/labels";
import { addParamOp, addPartParamOp, nodeValueOp } from "../model/ops";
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
import { CommitField, Disclosure, FieldHead, Layer, useLayer } from "./common";
import { ColorKeysBand, ColorTweenBand } from "./ColorTimeline";
import { EaseField, KeysCurve, SnapHint, TweenCurve, rawKeys, scaleOf } from "./CurveEditor";
import { atTime, number2, useField } from "./field-context";
import { GradientBand } from "./GradientBand";
import type { BandHover } from "./StopBand";
import { EMPTY_DRAFT, ParamForm, freshName, type ParamDraft } from "./ParamForm";
import { useEditor, useSession } from "./state";
import { ColorSwatch, paramValueText } from "./TuneScreen";

export { FieldContext, type FieldContextValue } from "./field-context";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---- 1 つのパラメータ ----

export function ParamField({ name, def }: { name: string; def: ParamDef }): ReactNode {
  const { view, resolved } = useField();
  const { model, editable, edit, preview } = useSession();
  // 部品の中のノードなら、その部品の中を書き換える（SPEC 14.5）。
  const scope = editScope(model);
  const raw = view.raw[name];
  // 部品の調整値（SPEC 2.6）の名前は、部品に書いたラベルそのまま。ふつうのノードは、説明の最初の文から作る。
  const label = view.part !== null ? def.doc : shortLabel(def.doc);
  const kinds = kindsFor(def);
  const actual = classify(def, raw);
  // 「式」を選んだ直後は、値がまだ定数や調整値の形（"0.02"、"$power"）なので、選んだ種類を覚えておく。
  const [forced, setForced] = useState<ValueKind | null>(null);
  const kind = forced === "expr" && typeof raw === "string" ? "expr" : actual;
  const id = useId();
  const write = (value: JsonValue | undefined): void => void edit(nodeValueOp(view.id, name, label, value, true, scope));
  // 点をつまんで直す欄（SPEC 14.3）。つまんでいる間は、画面とプレビューだけを変える。指を離した時に、1 回で書く。
  const commit = (value: JsonValue | undefined): void => void edit(nodeValueOp(view.id, name, label, value, false, scope));
  const draft = (value: JsonValue | null): void => preview(value === null ? null : nodeValueOp(view.id, name, label, value, true, scope));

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
      <ParamBody name={name} def={def} raw={raw} kind={kind} label={label} id={id} write={write} commit={commit} preview={draft} />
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
  /** つまんで動かした結果を書く。元に戻す 1 回になる。 */
  commit: (value: JsonValue | undefined) => void;
  /** つまんでいる間。画面とプレビューだけを変える。null で、やめる。 */
  preview: (value: JsonValue | null) => void;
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
  /** メニューの中身。kinds: 種類の一覧、params: つなぐ調整値の一覧、create: 新しい調整値の入力（グラフに作る）、createPart: 部品に作る。 */
  const [page, setPage] = useState<"kinds" | "params" | "create" | "createPart">("kinds");
  const close = (): void => layer.setOpen(false);
  const constant = constantOf(def, current);
  const constantText = typeof constant === "string" ? constant : typeof constant === "boolean" ? (constant ? "オン" : "オフ") : Array.isArray(constant) ? constant.join(", ") : String(constant);
  const types = compatibleParamTypes(def);
  // 部品の中のノード（SPEC 14.5）。つなぐ先を、部品の調整値と、グラフの調整値に分ける。
  // 部品の中では、部品の調整値が先（SPEC 2.6）。同じ名前の、グラフの調整値は、出さない。
  const scope = editScope(model);
  const part = model.scope ? model.parts.find((candidate) => candidate.name === model.scope?.part) : undefined;
  const partCandidates = part ? part.params.filter((param) => types.includes(param.type)) : [];
  const shadowed = new Set(part?.params.map((param) => param.name) ?? []);
  const candidates = model.params.filter((param) => types.includes(param.type) && !shadowed.has(param.name));
  const reference = referenceName(raw);
  /** 新しい調整値に、使えない名前。 */
  const taken = [...model.params.map((param) => param.name), ...(part ? [...part.params.map((param) => param.name), ...part.inputs] : [])];

  const draft = (): ParamDraft => {
    const type = def.kind === "number" || def.kind === "int" || def.kind === "bool" || def.kind === "vec2" || def.kind === "color" ? def.kind : "number";
    const range = def.kind === "number" || def.kind === "int" ? sliderRange(def, typeof constant === "number" ? constant : def.default) : null;
    return {
      ...EMPTY_DRAFT,
      name: freshName(name, taken),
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
              {part && (
                <>
                  <span className="fx-menu__group">部品の調整値（使う所ごとに、値を変えられる）</span>
                  {partCandidates.map((param) => (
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
                    </button>
                  ))}
                  <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setPage("createPart")}>
                    <Icon name="plus" size={16} />
                    <span>部品に、新しい調整値を作る</span>
                  </button>
                  <span className="fx-menu__rule" />
                  <span className="fx-menu__group">グラフの調整値（どこでも、同じ値）</span>
                </>
              )}
              {!part && candidates.length === 0 && <span className="fx-menu__note">つなげる調整値は、まだありません。</span>}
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
              {!part && <span className="fx-menu__rule" />}
              <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setPage("create")}>
                <Icon name="plus" size={16} />
                <span>{part ? "グラフに、新しい調整値を作る" : "新しい調整値を作る"}</span>
              </button>
            </div>
          )}
          {page === "create" && (
            <ParamForm
              mode="add"
              initial={draft()}
              used={taken}
              onCancel={close}
              onSubmit={(result) => {
                const error = edit(addParamOp(result.name, { type: result.type, value: result.value, ...result.meta }, { node: view.id, key: name, scope }));
                if (error === null) close();
                return error;
              }}
            />
          )}
          {page === "createPart" && part && (
            // 今の値を、既定の値にして作り、その値を $名前 に替える。使っている所の絵は、変わらない（SPEC 14.5）。
            <ParamForm
              mode="add"
              initial={draft()}
              used={taken}
              valueLabel="既定の値"
              onCancel={close}
              onSubmit={(result) => {
                const error = edit(addPartParamOp(part.name, result.name, { type: result.type, value: result.value, ...result.meta }, { node: view.id, key: name }));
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
  // 部品の中では、部品の調整値を先に探す（SPEC 2.6）。押すと、部品の設定（ノードを選んでいないときのインスペクタ）へ移る。
  const part = model.scope ? model.parts.find((candidate) => candidate.name === model.scope?.part) : undefined;
  const own = part?.params.find((candidate) => candidate.name === name);
  const param: ParamView | undefined = own ?? model.params.find((candidate) => candidate.name === name);
  return (
    <div className="fx-row" style={{ minHeight: 28 }}>
      <button type="button" className="fx-chip" onClick={() => (own ? ui.set({ selection: [] }) : ui.set({ screen: "tune", focusParam: name }))}>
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

// ---- 式 ----

function ExpressionEditor({ name, raw, label, id, write }: BodyProps): ReactNode {
  const { editable } = useSession();
  const { view, resolved } = useField();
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
      {/* 部品の調整値は、時間で変わらない（定数の式だけ）。曲線は出さず、式の値だけを出す。 */}
      {view.part === null ? <Curve name={name} label={label} /> : <span className="fx-value fx-mono">= {typeof resolved?.[name] === "number" ? String(round4(resolved[name])) : "—"}</span>}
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

/**
 * 選んだ色の欄（色の帯の色、色のキー）。色の値なら、色を選ぶ窓を出す。
 * 式と調整値で書いた色は、欄を書き換えて変える（色を選ぶ窓は出さない）。欄の名前は、式なら「色の式」。
 */
function ChosenColor({ value, shown, disabled, onChange }: { value: JsonValue | undefined; shown: string | null; disabled: boolean; onChange: (text: string) => void }): ReactNode {
  const text = typeof value === "string" ? value : "";
  const kind = colorKind(text);
  return (
    <>
      {kind === "value" ? <ColorSwatch color={shown} label="色を選ぶ" disabled={disabled} onChange={onChange} /> : <ColorSwatch color={shown} />}
      <CommitField
        fieldClassName="fx-mono"
        label={kind === "expr" ? "色の式" : "色"}
        value={text}
        disabled={disabled}
        spellCheck={false}
        onCommit={(next) => {
          if (next.trim() === "") return false;
          onChange(next.trim());
          return true;
        }}
      />
    </>
  );
}

/** 帯の上にポインタを置いている間に出す、足す位置（時刻）と、その色。 */
function HoverInfo({ hover, unit, note }: { hover: BandHover; unit: string; note: string }): ReactNode {
  return (
    <div className="fx-slot__item">
      <div className="fx-row" style={{ minHeight: 28 }}>
        <ColorSwatch color={hover.color} />
        <span className="fx-value fx-mono">
          {unit} {hover.pos}　{hover.color}
        </span>
      </div>
      <span className="fx-caption">{note}</span>
    </div>
  );
}

function TweenEditor({ name, def, raw, label, write, commit, preview }: BodyProps & { raw: JsonObject }): ReactNode {
  const { editable } = useSession();
  const { compiled, resolved, time } = useField();
  const [dragging, setDragging] = useState(false);
  const disabled = !editable;
  const expr = compiled?.params[name];
  const set = (key: string, value: JsonValue, fallback?: JsonValue): void => {
    // 書かれていないキーに、既定値と同じ値を選んだだけなら、何も書かない。
    const next = withTweenKey(raw, key, value, fallback);
    if (next !== raw) write(next);
  };
  const numeric = (key: string, fallback?: number) => (text: string) => {
    if (text.trim() === "") return false;
    set(key, numericValue(text), fallback);
    return true;
  };
  const timing = (
    <div className="fx-row fx-row--top">
      <EaseField fieldClassName="fx-flex2" label="動き" name="動き" value={typeof raw.ease === "string" ? raw.ease : "linear"} disabled={disabled} onChange={(ease) => set("ease", ease, "linear")} />
      <CommitField label="始まり" value={numericText(raw.start ?? 0)} disabled={disabled} onCommit={numeric("start", 0)} />
      <CommitField label="終わり" value={numericText(raw.end ?? 1)} disabled={disabled} onCommit={numeric("end", 1)} />
    </div>
  );

  // 色。帯の下のつまみ（始まりと終わり）を、横に引いて、時刻を直せる（SPEC 14.3）。
  if (def.kind === "color") {
    return (
      <>
        <ColorTweenBand name={name} label={label} raw={raw} disabled={disabled} write={write} commit={commit} preview={preview} />
        <span className="fx-caption fx-tabular">
          {atTime(time)} {cssOf(resolved?.[name] as number[] | undefined) ?? "—"}
        </span>
        <div className="fx-columns">
          <span>開始の色</span>
          <span>終了の色</span>
        </div>
        <div className="fx-row">
          <ColorCell value={raw.from} shown={colorOf(expr, (e) => (e.kind === "tween" ? e.from : null))} label="開始の色" disabled={disabled} onCommit={(text) => set("from", text)} />
          <ColorCell value={raw.to} shown={colorOf(expr, (e) => (e.kind === "tween" ? e.to : null))} label="終了の色" disabled={disabled} onCommit={(text) => set("to", text)} />
        </div>
        {timing}
        <p className="fx-caption">つまみは、始まりと終わりの 2 つ。横に引くと、時刻が変わります。足すことも、消すこともできません。</p>
      </>
    );
  }

  // vec2。丸い点が、成分ごとに 2 つ（始まりと終わり）。つまんで直せる（SPEC 14.3）。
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
        <TweenCurve name={name} label={label} def={def} raw={raw} disabled={disabled} onDragging={setDragging} write={write} commit={commit} preview={preview} />
        <div className="fx-row fx-row--top">
          <CommitField label="開始 X" value={numericText(from[0])} disabled={disabled} onCommit={part("from", from, 0)} />
          <CommitField label="開始 Y" value={numericText(from[1])} disabled={disabled} onCommit={part("from", from, 1)} />
          <CommitField label="終了 X" value={numericText(to[0])} disabled={disabled} onCommit={part("to", to, 0)} />
          <CommitField label="終了 Y" value={numericText(to[1])} disabled={disabled} onCommit={part("to", to, 1)} />
        </div>
        {timing}
        {dragging ? (
          <SnapHint step={scaleOf(def).step} />
        ) : (
          <p className="fx-caption">丸い点を、縦に引くと、その成分の開始値か終了値が、横に引くと、始まりか終わりの時刻が変わります。</p>
        )}
      </>
    );
  }

  // 数値。丸い点（始まりと終わり）を、つまんで直せる（SPEC 14.3）。
  return (
    <>
      {def.kind === "number" ? (
        <TweenCurve name={name} label={label} def={def} raw={raw} disabled={disabled} onDragging={setDragging} write={write} commit={commit} preview={preview} />
      ) : (
        <Curve name={name} label={label} />
      )}
      <div className="fx-row fx-row--top">
        <CommitField label="開始値" value={numericText(raw.from)} disabled={disabled} onCommit={numeric("from")} />
        <CommitField label="終了値" value={numericText(raw.to)} disabled={disabled} onCommit={numeric("to")} />
      </div>
      {timing}
      {def.kind === "number" &&
        (dragging ? <SnapHint step={scaleOf(def).step} /> : <p className="fx-caption">丸い点を、横に引くと時刻（始まり、終わり）が、縦に引くと値（開始値、終了値）が変わります。</p>)}
    </>
  );
}

// ---- キー ----

function KeysEditor({ name, def, raw, label, write, commit, preview }: BodyProps & { raw: JsonObject }): ReactNode {
  const { editable } = useSession();
  const { compiled, canvas, resolved, time } = useField();
  /** 選んでいるキー。画面の状態で、ファイルには書かない。ノードを選び直すと、最初のキーに戻る。 */
  const [selected, setSelected] = useState(0);
  const [dragging, setDragging] = useState(false);
  /** 色のキーの帯の上で、足そうとしている時刻と色。 */
  const [hover, setHover] = useState<BandHover | null>(null);
  const [removing, setRemoving] = useState(false);
  const disabled = !editable;
  const keys = rawKeys(raw);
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

  /** キーを足す。最後のキーが t = 1 より前なら、t = 1 に足す。そうでなければ、最後の 2 つの間に足す。動きは変えない。足したキーを選ぶ。 */
  const addKey = (): void => {
    const times = compiledKeys.map((key) => key[0]);
    const last = keys[keys.length - 1];
    const lastTime = times[times.length - 1];
    if (!last || lastTime === undefined) return;
    if (lastTime < 1) {
      setKeys([...keys, [1, last[1]!]]);
      return setSelected(keys.length);
    }
    const previous = times[times.length - 2] ?? 0;
    const time = round4((previous + lastTime) / 2);
    const current = compiled && canvas ? valueAt(compiled, name, timeOf(time, canvas)) : undefined;
    const value = current === undefined ? last[1]! : constantOf(def, current);
    setKeys([...keys.slice(0, -1), [time, value], last]);
    setSelected(keys.length - 1);
  };

  /** キーを消す。キーは 1 個以上要るので、最後の 1 個は消せない。 */
  const removeKey = (index: number): void => {
    setKeys(keys.filter((_, i) => i !== index));
    if (selected >= index && selected > 0) setSelected(selected - 1);
  };
  const remove = (index: number): ReactNode => <RemoveButton label={`${ordinal(index)}のキーを削除`} disabled={disabled || keys.length <= 1} onClick={() => removeKey(index)} />;

  const easeOf = (index: number): string => (typeof keys[index]![2] === "string" ? (keys[index]![2] as string) : baseEase);
  const ease = (index: number, width?: string): ReactNode =>
    index < keys.length - 1 ? (
      <EaseField {...(width ? { fieldClassName: width } : {})} name={`${ordinal(index)}のキーから次のキーまでの動き`} value={easeOf(index)} disabled={disabled} onChange={(next) => setKey(index, 2, next)} />
    ) : (
      <span className={width ?? "fx-grow"} style={width ? undefined : { flex: "1 1 0" }} />
    );

  const chosen = Math.max(0, Math.min(selected, keys.length - 1));
  const key = keys[chosen];
  /** 選んだキーの、次のキーまでの動き。最後のキーには、ない。 */
  const chosenEase = (title?: string): ReactNode => (
    <EaseField {...(title ? { label: title } : {})} name="次のキーまでの動き" value={chosen < keys.length - 1 ? easeOf(chosen) : null} disabled={disabled} onChange={(next) => setKey(chosen, 2, next)} />
  );
  const buttons = (
    <div className="fx-row fx-row--tight">
      <Button variant="ghost" size="sm" iconStart="plus" disabled={disabled || compiledKeys.length === 0} onClick={addKey}>
        キーを追加
      </Button>
      <Button variant="ghost" size="sm" disabled={disabled || keys.length <= 1} onClick={() => removeKey(chosen)}>
        このキーを削除
      </Button>
    </div>
  );
  /** 1 キー 1 行の並び。折りたたんで残す。 */
  const list = (rows: ReactNode): ReactNode => <Disclosure label={`キーの一覧（${keys.length} 個）`}>{rows}</Disclosure>;

  // 色。色の帯と同じつまみ方（SPEC 14.3）。横が時間の帯の下に、キーごとのつまみ。
  if (def.kind === "color") {
    const hex = colorOf(expr, (e) => (e.kind === "keys" ? e.keys[chosen]?.[1] : null)) ?? (key && typeof key[1] === "string" && parseColor(key[1]) ? key[1] : null);
    return (
      <>
        <ColorKeysBand name={name} label={label} raw={raw} disabled={disabled} selected={chosen} onSelect={setSelected} onHover={setHover} onRemoving={setRemoving} write={write} commit={commit} preview={preview} />
        <span className="fx-caption fx-tabular">
          横が時間。{atTime(time)} {cssOf(resolved?.[name] as number[] | undefined) ?? "—"}
        </span>
        {key && (
          <div className="fx-slot">
            <div className="fx-slot__item" style={hover ? { visibility: "hidden" } : undefined}>
              <span className="fx-caption">{removing ? "指を離すと、このキーを削除します。" : `選んでいるキー（${ordinal(chosen)}）`}</span>
              <div className="fx-row fx-row--top">
                <CommitField fieldClassName="fx-w56" label="時刻" value={numericText(key[0])} disabled={disabled} onCommit={numeric(chosen, 0)} />
                <ChosenColor value={key[1]} shown={hex} disabled={disabled} onChange={(text) => setKey(chosen, 1, text)} />
              </div>
              {colorKind(key[1] ?? "") === "expr" && <span className="fx-caption fx-mono">= {hex ?? "—"}</span>}
            </div>
            {hover && <HoverInfo hover={hover} unit="時刻" note="クリックすると、この時刻に、この色でキーを足します。" />}
          </div>
        )}
        {chosenEase("次のキーまでの動き")}
        {buttons}
        <p className="fx-caption">色の帯と同じつまみ方です。つまみを横に引くと、キーの時刻が変わります（フレームの刻みに吸いつきます）。帯の上をクリックすると、その時刻に、その時の色でキーを足します。</p>
        {list(
          <>
            <div className="fx-columns">
              <span className="fx-w52">時刻</span>
              <span>色</span>
              <span className="fx-w84">次のキーまでの動き</span>
              <span className="fx-w20" />
            </div>
            {keys.map((item, index) => (
              <div className="fx-row" key={index}>
                <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの時刻`} value={numericText(item[0])} disabled={disabled} onCommit={numeric(index, 0)} />
                <ColorCell
                  value={item[1]}
                  shown={colorOf(expr, (e) => (e.kind === "keys" ? e.keys[index]?.[1] : null))}
                  label={`${ordinal(index)}のキーの色`}
                  disabled={disabled}
                  onCommit={(text) => setKey(index, 1, text)}
                />
                {ease(index, "fx-w84")}
                {remove(index)}
              </div>
            ))}
          </>,
        )}
      </>
    );
  }

  // vec2。キーごとに、X の点と Y の点がある。つまんで直せる（SPEC 14.3）。
  if (def.kind === "vec2") {
    const value: JsonValue[] = key && Array.isArray(key[1]) ? key[1] : [];
    return (
      <>
        <KeysCurve name={name} label={label} def={def} raw={raw} disabled={disabled} selected={chosen} onSelect={setSelected} onDragging={setDragging} write={write} commit={commit} preview={preview} />
        {key && (
          <>
            <span className="fx-caption">選んでいるキー（{ordinal(chosen)}）</span>
            <div className="fx-row fx-row--top">
              <CommitField fieldClassName="fx-w56" label="時刻" value={numericText(key[0])} disabled={disabled} onCommit={numeric(chosen, 0)} />
              <CommitField fieldClassName="fx-w56" label="X" value={numericText(value[0])} disabled={disabled} onCommit={vecPart(chosen, 0)} />
              <CommitField fieldClassName="fx-w56" label="Y" value={numericText(value[1])} disabled={disabled} onCommit={vecPart(chosen, 1)} />
              {chosenEase("動き")}
            </div>
          </>
        )}
        {dragging ? (
          <SnapHint step={scaleOf(def).step} />
        ) : (
          <>
            {buttons}
            <p className="fx-caption">キーごとに、X の点と Y の点があります。点を縦に引くと、その成分の値が変わります。横に引くと、キーの時刻が変わります（X と Y は、一緒に動きます）。</p>
            {list(
              <>
                <div className="fx-columns">
                  <span className="fx-w52">時刻</span>
                  <span className="fx-w52">X</span>
                  <span className="fx-w52">Y</span>
                  <span>次のキーまでの動き</span>
                  <span className="fx-w20" />
                </div>
                {keys.map((item, index) => {
                  const parts: JsonValue[] = Array.isArray(item[1]) ? item[1] : [];
                  return (
                    <div className="fx-row" key={index}>
                      <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの時刻`} value={numericText(item[0])} disabled={disabled} onCommit={numeric(index, 0)} />
                      <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの X`} value={numericText(parts[0])} disabled={disabled} onCommit={vecPart(index, 0)} />
                      <CommitField fieldClassName="fx-w52" aria-label={`${ordinal(index)}のキーの Y`} value={numericText(parts[1])} disabled={disabled} onCommit={vecPart(index, 1)} />
                      {ease(index)}
                      {remove(index)}
                    </div>
                  );
                })}
              </>,
            )}
          </>
        )}
      </>
    );
  }

  // 数値。ひし形の点を、つまんで直せる（SPEC 14.3）。1 キー 1 行の並びは、折りたたんで残す。
  const rows = (
    <>
      <div className="fx-columns">
        <span className="fx-w64">時刻</span>
        <span className="fx-w64">値</span>
        <span>次のキーまでの動き</span>
        <span className="fx-w20" />
      </div>
      {keys.map((item, index) => (
        <div className="fx-row" key={index}>
          <CommitField fieldClassName="fx-w64" aria-label={`${ordinal(index)}のキーの時刻`} value={numericText(item[0])} disabled={disabled} onCommit={numeric(index, 0)} />
          <CommitField fieldClassName="fx-w64" aria-label={`${ordinal(index)}のキーの値`} value={numericText(item[1])} disabled={disabled} onCommit={numeric(index, 1)} />
          {ease(index)}
          {remove(index)}
        </div>
      ))}
    </>
  );
  if (def.kind !== "number") {
    return (
      <>
        <Curve name={name} label={label} keyTimes={compiledKeys.map((item) => item[0])} />
        {rows}
        {buttons}
      </>
    );
  }
  return (
    <>
      <KeysCurve name={name} label={label} def={def} raw={raw} disabled={disabled} selected={chosen} onSelect={setSelected} onDragging={setDragging} write={write} commit={commit} preview={preview} />
      {key && (
        <>
          <span className="fx-caption">選んでいるキー（{ordinal(chosen)}）</span>
          <div className="fx-row fx-row--top">
            <CommitField fieldClassName="fx-w64" label="時刻" value={numericText(key[0])} disabled={disabled} onCommit={numeric(chosen, 0)} />
            <CommitField fieldClassName="fx-w64" label="値" value={numericText(key[1])} disabled={disabled} onCommit={numeric(chosen, 1)} />
            {chosenEase("次のキーまでの動き")}
          </div>
        </>
      )}
      {dragging ? (
        <SnapHint step={scaleOf(def).step} />
      ) : (
        <>
          {buttons}
          <p className="fx-caption">曲線の上をダブルクリックしても、キーを足せます。</p>
          {list(rows)}
        </>
      )}
    </>
  );
}

// ---- グラデーション ----

function GradientEditor({ name, def, raw, write, commit, preview }: BodyProps): ReactNode {
  const { editable } = useSession();
  const { compiled } = useField();
  /** 選んでいる色。画面の状態で、ファイルには書かない。ノードを選び直すと、最初の色に戻る。 */
  const [selected, setSelected] = useState(0);
  const [hover, setHover] = useState<BandHover | null>(null);
  const [removing, setRemoving] = useState(false);
  const disabled = !editable;
  const source: JsonValue[] = Array.isArray(raw) ? raw : Array.isArray(def.default) ? def.default : [];
  // 色だけを並べた書き方（等間隔）か、[位置, 色] の書き方か。
  const view = readGradient(source);
  const { paired, stops } = view;
  const expr = compiled?.params[name];
  const shown = expr?.kind === "gradient" ? expr.gradient.stops : [];
  const positions = shown.map((stop) => stop.pos);

  const pairs = (): JsonValue[][] => toPairs(stops);
  const setColor = (index: number, color: string): void => {
    write(paired ? pairs().map((pair, i) => (i === index ? [pair[0]!, color] : pair)) : stops.map((stop, i) => (i === index ? color : stop.color)));
  };
  const setPosition = (index: number, pos: JsonValue): void => write(pairs().map((pair, i) => (i === index ? [pos, pair[1]!] : pair)));

  /** 色を足す。最後の 2 色の間に、その中間の色を入れる。グラデーションの見た目は変わらない。足した色を選ぶ。 */
  const addStop = (): void => {
    const before = shown[shown.length - 2];
    const last = shown[shown.length - 1];
    const lastPair = pairs()[stops.length - 1];
    if (!before || !last || !lastPair) return;
    const middle = last.color.map((value, channel) => (value + before.color[channel]!) / 2);
    write([...pairs().slice(0, -1), [round4((before.pos + last.pos) / 2), colorToHex(middle)], lastPair]);
    setSelected(stops.length - 1);
  };

  /** 色を消す（規則は model/gradient の removeStop）。色は 2 個以上要るので、最後の 2 個は消せない。 */
  const remove = (index: number): void => {
    write(removeStop(view, index));
    if (selected >= index && selected > 0) setSelected(selected - 1);
  };

  const chosen = Math.max(0, Math.min(selected, stops.length - 1));
  const stop = stops[chosen];
  const text = stop && typeof stop.color === "string" ? stop.color : "";
  const hex = shown[chosen] ? colorToHex(shown[chosen].color) : parseColor(text) ? text : null;

  return (
    <>
      <GradientBand view={view} shown={shown} disabled={disabled} selected={chosen} onSelect={setSelected} onHover={setHover} onRemoving={setRemoving} write={write} commit={commit} preview={preview} />
      {stop && (
        <div className="fx-slot">
          <div className="fx-slot__item" style={hover ? { visibility: "hidden" } : undefined}>
            <span className="fx-caption">{removing ? "指を離すと、この色を削除します。" : `選んでいる色（${ordinal(chosen)}）`}</span>
            <div className="fx-row fx-row--top">
              <CommitField
                fieldClassName="fx-w64"
                label="位置"
                value={numericText(stop.pos)}
                disabled={disabled}
                onCommit={(next) => {
                  const pos = parseNumber(next);
                  if (pos === null) return false;
                  // 隣の色は、追い越せない。0〜1 の中。計算した位置が分からない間（検証を通っていない）は、書いたとおりに書く。
                  if (positions.length === stops.length) write(moveStop(stops, positions, chosen, Math.min(1, Math.max(0, pos))));
                  else setPosition(chosen, pos);
                  return true;
                }}
              />
              <ChosenColor value={stop.color} shown={hex} disabled={disabled} onChange={(color) => setColor(chosen, color)} />
            </div>
            {colorKind(stop.color) === "expr" && <span className="fx-caption fx-mono">= {hex ?? "—"}</span>}
          </div>
          {hover && <HoverInfo hover={hover} unit="位置" note="クリックすると、この位置に、この色を足します（絵は変わりません）。" />}
        </div>
      )}
      <div className="fx-row fx-row--tight">
        <Button variant="ghost" size="sm" iconStart="plus" disabled={disabled || shown.length < 2} onClick={addStop}>
          色を追加
        </Button>
        <Button variant="ghost" size="sm" disabled={disabled || stops.length <= 2} onClick={() => remove(chosen)}>
          この色を削除
        </Button>
      </div>
      <p className="fx-caption">つまみを横に引くと、位置が変わります。隣のつまみは、追い越せません。つまみを帯から下へ引き離すと、その色を削除します。</p>
      <Disclosure label={`色の一覧（${stops.length} 個）`}>
        <div className="fx-columns">
          <span className="fx-w64">位置</span>
          <span>色</span>
          <span className="fx-w20" />
        </div>
        {stops.map((item, index) => (
          <div className="fx-row" key={index}>
            <CommitField
              fieldClassName="fx-w64"
              aria-label={`${ordinal(index)}の位置`}
              value={numericText(item.pos)}
              disabled={disabled}
              onCommit={(next) => {
                if (next.trim() === "") return false;
                setPosition(index, numericValue(next));
                return true;
              }}
            />
            <ColorCell value={item.color} shown={shown[index] ? colorToHex(shown[index].color) : null} label={`${ordinal(index)}の色`} disabled={disabled} onCommit={(next) => setColor(index, next)} />
            <RemoveButton label={`${ordinal(index)}の色を削除`} disabled={disabled || stops.length <= 2} onClick={() => remove(index)} />
          </div>
        ))}
      </Disclosure>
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
