// インスペクタの、パラメータ 1 つぶんの編集欄（SPEC 14.1「値の種類の切り替え」。キャンバスの「インスペクタ：値の種類」
// 「インスペクタ：色と vec2 の動き」）。どの欄を出すかは、ノード定義（ParamDef）と、ファイルに書かれた値から決める。

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  COLOR_EXPR_FUNCTIONS,
  COLOR_SIGNATURES,
  EXPR_CONSTANTS,
  EXPR_FUNCTIONS,
  isEaseSpec,
  parseColor,
  parseColorExpr,
  parseExpr,
  type ColorExprScope,
  type EaseSpec,
  type ExprFunction,
  type ExprScope,
  type JsonObject,
  type JsonValue,
  type ParamDef,
  type ResolvedValue,
  type ValueExpr,
} from "@fxgraph/core";
import { Button, Icon, RadioGroup, Select, Switch } from "../aizome/components";
import { CURVE_BOX, KEYS_ORDER, curvePath, curveX, curveY, sampleCurve, timeOf, valueAt, withKey, withTweenKey } from "../model/curve";
import { colorKind, moveStop, readGradient, removeStop, toPairs } from "../model/gradient";
import { editScope, type ParamView } from "../model/graph";
import { ordinal, shortLabel } from "../model/labels";
import { addParamOp, addPartParamOp, nodeValueOp, promoteNodeParamOp } from "../model/ops";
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
import { CommitField, Disclosure, FieldHead, Layer, useLayer, type ScrubConfig } from "./common";
import { ColorKeysBand, ColorTweenBand } from "./ColorTimeline";
import { EaseField, KeysCurve, SnapHint, TweenCurve, rawKeys, scaleOf } from "./CurveEditor";
import { atTime, number2, useField } from "./field-context";
import { GradientBand } from "./GradientBand";
import type { BandHover } from "./StopBand";
import { EMPTY_DRAFT, ParamForm, freshName, type ParamDraft } from "./ParamForm";
import { useEditor, useSession } from "./state";
import { ColorSwatch, paramValueText } from "./TuneScreen";

export { FieldContext, type FieldContextValue } from "./field-context";

function easeToJson(spec: EaseSpec): JsonValue {
  return typeof spec === "string" ? spec : [spec[0], spec[1], spec[2], spec[3]];
}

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
  // 点をドラッグして直す欄（SPEC 14.3）。ドラッグ中は、画面とプレビューだけを変える。指を離した時に、1 回で書く。
  const commit = (value: JsonValue | undefined): void => void edit(nodeValueOp(view.id, name, label, value, false, scope));
  const draft = (value: JsonValue | null): void => preview(value === null ? null : nodeValueOp(view.id, name, label, value, true, scope));

  // 選択肢は、ラジオボタンの見出しに名前を出す（キャンバスの「にじみの合成方法（mode）」）。
  // Wave 18: enum も $param 参照へ切り替えられるように KindMenu を併設する。
  if (def.kind === "enum") {
    const kindMenuNode = (
      <KindMenu
        def={def}
        name={name}
        label={label}
        raw={raw}
        kind={kind}
        kinds={kinds}
        current={resolved?.[name]}
        onPick={(_next, value) => {
          setForced(null);
          write(value);
        }}
      />
    );
    if (kind === "param") {
      return (
        <div className="fx-field" data-field={name} title={def.doc}>
          <FieldHead label={label} name={name} htmlFor={id} doc={def.doc}>
            <span className="fx-field__tools">{kindMenuNode}</span>
          </FieldHead>
          <ReferenceChip name={referenceName(raw) ?? ""} />
        </div>
      );
    }
    const value = typeof raw === "string" ? (def.options.includes(raw) ? raw : (def.aliases?.[raw] ?? raw)) : def.default;
    if (def.options.length > 4) {
      return (
        <div className="fx-field" data-field={name} title={def.doc}>
          <FieldHead label={label} name={name} htmlFor={id}>
            <span className="fx-field__tools">{kindMenuNode}</span>
          </FieldHead>
          <Select id={id} size="sm" options={def.options} value={value} disabled={!editable} onChange={(event) => write(event.target.value)} />
        </div>
      );
    }
    return (
      <div className="fx-enum-radio" data-field={name} title={def.doc}>
        <div className="fx-enum-radio__body">
          <RadioGroup label={`${label}（${name}）`} options={def.options} value={value} disabled={!editable} onChange={write} />
        </div>
        <span className="fx-enum-radio__kind">{kindMenuNode}</span>
      </div>
    );
  }

  // 定数の数値・整数はラベルの左右ドラッグでスクラブできる（Wave 15）。
  let scrub: ScrubConfig | undefined;
  if (kind === "const" && (def.kind === "number" || def.kind === "int")) {
    const numVal = typeof raw === "number" ? raw : def.default;
    const [minR, maxR] = sliderRange(def, numVal);
    const integer = def.kind === "int";
    scrub = {
      value: numVal,
      step: integer ? 1 : sliderStep(minR, maxR, false),
      min: def.hardMin,
      max: def.hardMax,
      integer,
      disabled: !editable,
      onPreview: (next) => draft(next),
      onCommit: (next) => commit(next),
    };
  }

  // 非出力ノードの直書き定数パラメータは 1 クリックでトップレベル $param へ昇格できる（Wave 15）。
  const canPromote =
    editable &&
    view.part === null &&
    !view.isOutput &&
    kind === "const" &&
    (def.kind === "number" || def.kind === "int" || def.kind === "vec2" || def.kind === "color" || def.kind === "bool");

  return (
    <div className="fx-field" data-field={name}>
      <FieldHead label={label} name={name} htmlFor={id} doc={def.doc} scrub={scrub}>
        <span className="fx-field__tools">
          {canPromote && (
            <button
              type="button"
              className="fx-promote-btn"
              data-testid={`promote-param-${name}`}
              title="この値を調整値（$param）へ昇格（1 Undo）"
              aria-label={`${label}を $param へ昇格`}
              onClick={() => void edit(promoteNodeParamOp(view.id, name, label, scope))}
            >
              $↑
            </button>
          )}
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
        </span>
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
  /** ドラッグして動かした結果を書く。元に戻す 1 回になる。 */
  commit: (value: JsonValue | undefined) => void;
  /** ドラッグ中。画面とプレビューだけを変える。null で、やめる。 */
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
      if (kind === "expr") return <ExpressionEditor {...props} />;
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
  /** メニューの内容。kinds: 種類の一覧、params: つなぐ調整値の一覧、create: 新しい調整値の入力（グラフに作る）、createPart: 部品に作る。 */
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
    const type =
      def.kind === "number" ||
      def.kind === "int" ||
      def.kind === "bool" ||
      def.kind === "vec2" ||
      def.kind === "color" ||
      def.kind === "enum" ||
      def.kind === "gradient"
        ? def.kind
        : "number";
    const range = def.kind === "number" || def.kind === "int" ? sliderRange(def, typeof constant === "number" ? constant : def.default) : null;
    return {
      ...EMPTY_DRAFT,
      name: freshName(name, taken),
      label,
      type,
      value: typeof constant === "number" || typeof constant === "string" ? String(constant) : "",
      x: Array.isArray(constant) && def.kind === "vec2" ? String(constant[0]) : "0.5",
      y: Array.isArray(constant) && def.kind === "vec2" ? String(constant[1]) : "0.5",
      on: constant === true,
      min: range ? String(range[0]) : "",
      max: range ? String(range[1]) : "",
      options: def.kind === "enum" ? def.options.join(", ") : EMPTY_DRAFT.options,
      gradient: def.kind === "gradient" ? JSON.stringify(constant) : EMPTY_DRAFT.gradient,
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
                  <span className="fx-menu__group">部品の調整値（使用箇所ごとに、値を変えられる）</span>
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
            // 今の値を、既定の値にして作り、その値を $名前 に替える。使用箇所の絵は、変わらない（SPEC 14.5）。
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

/** 数値と vec2 の動きを示す曲線。表示だけで、ドラッグして直すことはできない。 */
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

interface ExprChip {
  label: string;
  kind: "param" | "token" | "wrap";
  value: string;
}

/** 式のクイック挿入チップを現在の式に適用する。常に有効な式を返す。 */
function applyExprChip(current: string, chip: ExprChip, isColor: boolean): string {
  const trimmed = current.trim();
  if (chip.kind === "wrap") {
    const inner = trimmed || (isColor ? "#ffffff" : "t");
    return chip.value.replace("$expr", inner);
  }
  if (isColor) return chip.value;
  if (trimmed === "" || /^[+-]?\d+(\.\d+)?$/.test(trimmed) || trimmed === "t" || /^\$[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) {
    return chip.value;
  }
  if (/[+\-*/(,]\s*$/.test(trimmed)) return `${trimmed}${chip.value}`;
  if (chip.kind === "param") return `(${trimmed}) * ${chip.value}`;
  return chip.value;
}

const NUMBER_EXPR_CHIPS: readonly ExprChip[] = [
  { label: "t", kind: "token", value: "t" },
  { label: "sin(t * TAU)", kind: "token", value: "sin(t * TAU)" },
  { label: "smoothstep", kind: "token", value: "smoothstep(0, 1, t)" },
  { label: "clamp(…, 0, 1)", kind: "wrap", value: "clamp($expr, 0, 1)" },
  { label: "1 - (…)", kind: "wrap", value: "1 - ($expr)" },
];

const COLOR_EXPR_CHIPS: readonly ExprChip[] = [
  { label: "darken", kind: "wrap", value: "darken($expr, 0.4)" },
  { label: "lighten", kind: "wrap", value: "lighten($expr, 0.4)" },
  { label: "alpha", kind: "wrap", value: "alpha($expr, 0.5)" },
  { label: "hue", kind: "wrap", value: "hue($expr, 20)" },
  { label: "hsl(t)", kind: "token", value: "hsl(360 * t, 0.9, 0.6)" },
];

/** 式の中で参照できる調整値名の一覧（部品の中では部品の調整値を優先）。 */
function scopedExprParams(model: ReturnType<typeof useSession>["model"], types: readonly string[]): string[] {
  const part = model.scope ? model.parts.find((candidate) => candidate.name === model.scope?.part) : undefined;
  const partNames = part ? part.params.filter((param) => types.includes(param.type)).map((param) => param.name) : [];
  const shadowed = new Set(part?.params.map((param) => param.name) ?? []);
  const graphNames = model.params.filter((param) => types.includes(param.type) && !shadowed.has(param.name)).map((param) => param.name);
  return [...partNames, ...graphNames];
}

const EXPR_SIGNATURES: Record<ExprFunction, string> = {
  min: "min(a, b, ...)",
  max: "max(a, b, ...)",
  clamp: "clamp(x, min, max)",
  mix: "mix(a, b, t)",
  remap: "remap(x, a0, a1, b0, b1)",
  abs: "abs(x)",
  sign: "sign(x)",
  floor: "floor(x)",
  ceil: "ceil(x)",
  round: "round(x)",
  fract: "fract(x)",
  mod: "mod(x, period)",
  pingpong: "pingpong(x)",
  sqrt: "sqrt(x)",
  pow: "pow(x, exp)",
  sin: "sin(rad)",
  cos: "cos(rad)",
  atan2: "atan2(y, x)",
  step: "step(edge, x)",
  smoothstep: "smoothstep(e0, e1, x)",
  hash: "hash(x)",
};

interface ExprCompletion {
  label: string;
  insert: string;
  hint: string;
  kind: "param" | "fn" | "const" | "local";
}

/** 入力欄のカーソル直前のトークン（`$foo` や `smo` など）を取り出す。 */
function tokenBeforeCursor(text: string, cursor: number): { start: number; text: string } | null {
  const before = text.slice(0, cursor);
  const match = /(\$[A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
  if (!match) return null;
  return { start: cursor - match[0].length, text: match[0] };
}

/** 式のオートコンプリート＋ライブ構文診断付き入力欄（Wave 12）。 */
function ExprAutocompleteInput({
  id,
  name,
  ariaLabel,
  value,
  disabled,
  mode,
  allowTime,
  numericParams,
  colorParams,
  allParams,
  localNumeric,
  localOthers,
  onCommit,
}: {
  id: string;
  name: string;
  ariaLabel: string;
  value: string;
  disabled: boolean;
  mode: "number" | "color";
  allowTime: boolean;
  numericParams: readonly string[];
  colorParams: readonly string[];
  allParams: readonly string[];
  localNumeric: readonly string[];
  localOthers: readonly string[];
  onCommit: (text: string) => boolean;
}): ReactNode {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const [cursor, setCursor] = useState(value.length);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipNextBlur = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const completions = useMemo<readonly ExprCompletion[]>(() => {
    const list: ExprCompletion[] = [];
    if (mode === "color") {
      for (const param of colorParams) list.push({ label: `$${param}`, insert: `$${param}`, hint: "色パラメータ", kind: "param" });
      for (const param of numericParams) list.push({ label: `$${param}`, insert: `$${param}`, hint: "数値パラメータ", kind: "param" });
      for (const fn of COLOR_EXPR_FUNCTIONS) list.push({ label: fn, insert: `${fn}(`, hint: COLOR_SIGNATURES[fn], kind: "fn" });
    } else {
      for (const param of numericParams) list.push({ label: `$${param}`, insert: `$${param}`, hint: "調整値", kind: "param" });
    }
    if (allowTime) {
      list.push({ label: "t", insert: "t", hint: "正規化時間 0〜1", kind: "const" });
      list.push({ label: "frame", insert: "frame", hint: "現在のフレーム番号", kind: "const" });
      list.push({ label: "frames", insert: "frames", hint: "総フレーム数", kind: "const" });
    }
    for (const c of EXPR_CONSTANTS) list.push({ label: c, insert: c, hint: c === "PI" ? "円周率 π" : "2π", kind: "const" });
    list.push({ label: "shortSide", insert: "shortSide", hint: "キャンバス短辺（px）", kind: "const" });
    list.push({ label: "canvasWidth", insert: "canvasWidth", hint: "キャンバス幅（px）", kind: "const" });
    list.push({ label: "canvasHeight", insert: "canvasHeight", hint: "キャンバス高さ（px）", kind: "const" });
    for (const fn of EXPR_FUNCTIONS) {
      if (mode === "color" && fn === "mix") continue;
      list.push({ label: fn, insert: `${fn}(`, hint: EXPR_SIGNATURES[fn], kind: "fn" });
    }
    if (allowTime) {
      for (const local of localNumeric) list.push({ label: local, insert: local, hint: "同ノードの値", kind: "local" });
    }
    return list;
  }, [mode, allowTime, numericParams, colorParams, localNumeric]);

  const token = focused && !dismissed ? tokenBeforeCursor(draft, cursor) : null;
  const suggestions = useMemo(() => {
    if (!token) return [];
    const needle = token.text.toLowerCase();
    return completions
      .filter((item) => {
        const lower = item.label.toLowerCase();
        if (lower === needle) return false;
        return lower.startsWith(needle) || (needle.startsWith("$") ? lower.startsWith(needle) : lower.includes(needle));
      })
      .slice(0, 8);
  }, [token, completions]);

  const clampedActive = Math.min(activeIndex, Math.max(0, suggestions.length - 1));

  // ライブ構文診断（編集中・変更済みの式を core のパーサで即座にチェック）。
  const diagnostic = useMemo<string | null>(() => {
    const trimmed = draft.trim();
    if (trimmed === "") return null;
    const numSet = new Set(numericParams);
    const colSet = new Set(colorParams);
    const allSet = new Set(allParams);
    const locals = allowTime ? { numeric: localNumeric, others: localOthers } : null;
    const scope: ExprScope = {
      ref: (paramName) => (numSet.has(paramName) ? 1 : { pos: -1, message: `$${paramName} は数値の調整値に見つかりません。` }),
      isParam: (paramName) => allSet.has(paramName),
      locals,
      constants: { shortSide: 128, canvasWidth: 128, canvasHeight: 128 },
    };
    if (mode === "color") {
      const colorScope: ColorExprScope = {
        ...scope,
        colorRef: (paramName) => (colSet.has(paramName) ? [1, 1, 1, 1] : { pos: -1, message: `$${paramName} は色の調整値に見つかりません。` }),
      };
      const result = parseColorExpr(trimmed, colorScope);
      if (result.ok) return null;
      const first = result.problems[0];
      return first ? (first.hint ? `${first.message}（${first.hint}）` : first.message) : "色の式に誤りがあります。";
    }
    const result = parseExpr(trimmed, scope);
    if (result.ok) return null;
    const first = result.problems[0];
    return first ? (first.hint ? `${first.message}（${first.hint}）` : first.message) : "式に誤りがあります。";
  }, [draft, mode, allowTime, numericParams, colorParams, allParams, localNumeric, localOthers]);

  const applySuggestion = (item: ExprCompletion): void => {
    if (!token) return;
    const next = draft.slice(0, token.start) + item.insert + draft.slice(cursor);
    const nextCursor = token.start + item.insert.length;
    setDraft(next);
    setCursor(nextCursor);
    setActiveIndex(0);
    setDismissed(false);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const finishCommit = (): void => {
    if (draft === value) return;
    if (!onCommit(draft)) setDraft(value);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((i) => (i + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && suggestions[clampedActive])) {
        event.preventDefault();
        applySuggestion(suggestions[clampedActive]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      skipNextBlur.current = true;
      finishCommit();
      inputRef.current?.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      skipNextBlur.current = true;
      setDraft(value);
      setDismissed(true);
      inputRef.current?.blur();
    }
  };

  return (
    <div className="fx-expr-box">
      <div className={`az-input az-input--sm fx-mono${diagnostic ? " az-input--error" : ""}`}>
        <input
          ref={inputRef}
          id={id}
          type="text"
          className="az-input__control"
          aria-label={ariaLabel}
          aria-invalid={diagnostic ? true : undefined}
          aria-autocomplete="list"
          value={draft}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          onFocus={(event) => {
            setFocused(true);
            setDismissed(false);
            setCursor(event.currentTarget.selectionStart ?? draft.length);
          }}
          onBlur={() => {
            setFocused(false);
            if (skipNextBlur.current) {
              skipNextBlur.current = false;
              return;
            }
            finishCommit();
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            setCursor(event.target.selectionStart ?? event.target.value.length);
            setActiveIndex(0);
            setDismissed(false);
          }}
          onClick={(event) => setCursor(event.currentTarget.selectionStart ?? draft.length)}
          onKeyUp={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              setCursor(event.currentTarget.selectionStart ?? draft.length);
            }
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {suggestions.length > 0 && (
        <div className="fx-expr-ac" role="listbox" aria-label="式の補完候補" data-testid={`expr-ac-${name}`}>
          {suggestions.map((item, index) => (
            <button
              key={`${item.kind}:${item.label}`}
              type="button"
              role="option"
              aria-selected={index === clampedActive}
              className={`fx-expr-ac__item${index === clampedActive ? " fx-expr-ac__item--active" : ""}`}
              onMouseDown={(event) => {
                // blur より先に候補を挿入する。
                event.preventDefault();
                applySuggestion(item);
              }}
            >
              <span className="fx-mono fx-expr-ac__label">{item.label}</span>
              <span className="fx-expr-ac__hint">{item.hint}</span>
            </button>
          ))}
        </div>
      )}
      {diagnostic && (
        <p className="fx-expr-err" role="status" data-testid={`expr-diag-${name}`}>
          {diagnostic}
        </p>
      )}
    </div>
  );
}

function ExpressionEditor({ name, raw, label, id, write }: BodyProps): ReactNode {
  const { model, editable } = useSession();
  const { view, compiled, canvas, resolved, time } = useField();
  const rawText = numericText(raw);
  const currentValue = compiled && canvas && view.part === null ? valueAt(compiled, name, time) : resolved?.[name];
  const evalText = typeof currentValue === "number" && Number.isFinite(currentValue) ? String(round4(currentValue)) : "—";
  const numericParams = useMemo(() => scopedExprParams(model, ["number", "int"]), [model]);
  const allParams = useMemo(() => scopedExprParams(model, ["number", "int", "bool", "vec2", "color"]), [model]);
  const { localNumeric, localOthers } = useMemo(() => {
    const num: string[] = [];
    const others: string[] = [];
    for (const [paramName, def] of Object.entries(view.def?.params ?? {})) {
      if (paramName === name) continue;
      if (def.kind === "number" || def.kind === "int") num.push(paramName);
      else others.push(paramName);
    }
    return { localNumeric: num, localOthers: others };
  }, [view.def, name]);
  const paramChips: ExprChip[] = numericParams.map((param) => ({
    label: `$${param}`,
    kind: "param",
    value: `$${param}`,
  }));
  const chips: readonly ExprChip[] = [...paramChips, ...(view.part === null ? NUMBER_EXPR_CHIPS : [])];

  return (
    <>
      <ExprAutocompleteInput
        id={id}
        name={name}
        ariaLabel={`${label}の式`}
        value={rawText}
        disabled={!editable}
        mode="number"
        allowTime={view.part === null}
        numericParams={numericParams}
        colorParams={[]}
        allParams={allParams}
        localNumeric={localNumeric}
        localOthers={localOthers}
        onCommit={(text) => {
          if (text.trim() === "") return false;
          // 数値だけを書いても、式として（文字列のまま）書く。種類を「式」にしたままにするため。
          write(text.trim());
          return true;
        }}
      />
      <div className="fx-value fx-expr-eval fx-mono fx-tabular" data-testid={`expr-eval-${name}`}>
        {view.part === null ? `${atTime(time)} ${evalText}` : `= ${evalText}`}
      </div>
      {editable && chips.length > 0 && (
        <div className="fx-expr-chips" data-testid={`expr-chips-${name}`} role="group" aria-label={`${label}のクイック挿入`}>
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className={`fx-expr-chip${chip.kind === "param" ? " fx-expr-chip--param" : ""}`}
              onClick={() => write(applyExprChip(rawText, chip, false))}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}
      {/* 部品の調整値は、時間で変わらない（定数の式だけ）。曲線は出さない。 */}
      {view.part === null && <Curve name={name} label={label} />}
    </>
  );
}

function ColorExpressionEditor({ name, raw, label, id, write }: BodyProps): ReactNode {
  const { model, editable } = useSession();
  const { view, resolved, time } = useField();
  const rawText = typeof raw === "string" ? raw : "";
  const now = cssOf(resolved?.[name] as number[] | undefined);
  const colorParams = useMemo(() => scopedExprParams(model, ["color"]), [model]);
  const numericParams = useMemo(() => scopedExprParams(model, ["number", "int"]), [model]);
  const allParams = useMemo(() => scopedExprParams(model, ["number", "int", "bool", "vec2", "color"]), [model]);
  const { localNumeric, localOthers } = useMemo(() => {
    const num: string[] = [];
    const others: string[] = [];
    for (const [paramName, def] of Object.entries(view.def?.params ?? {})) {
      if (paramName === name) continue;
      if (def.kind === "number" || def.kind === "int") num.push(paramName);
      else others.push(paramName);
    }
    return { localNumeric: num, localOthers: others };
  }, [view.def, name]);
  const paramChips: ExprChip[] = colorParams.map((param) => ({
    label: `$${param}`,
    kind: "param",
    value: `$${param}`,
  }));
  const chips: readonly ExprChip[] = [...paramChips, ...COLOR_EXPR_CHIPS];

  return (
    <>
      <ExprAutocompleteInput
        id={id}
        name={name}
        ariaLabel={`${label}の式`}
        value={rawText}
        disabled={!editable}
        mode="color"
        allowTime={view.part === null}
        numericParams={numericParams}
        colorParams={colorParams}
        allParams={allParams}
        localNumeric={localNumeric}
        localOthers={localOthers}
        onCommit={(text) => {
          if (text.trim() === "") return false;
          write(text.trim());
          return true;
        }}
      />
      <div className="fx-row" data-testid={`expr-eval-${name}`}>
        <ColorSwatch color={now} />
        <span className="fx-value fx-mono fx-tabular">
          {atTime(time)} {now ?? "—"}
        </span>
      </div>
      {editable && (
        <div className="fx-expr-chips" data-testid={`expr-chips-${name}`} role="group" aria-label={`${label}の色のクイック挿入`}>
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className={`fx-expr-chip${chip.kind === "param" ? " fx-expr-chip--param" : ""}`}
              onClick={() => write(applyExprChip(rawText, chip, true))}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}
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
 * 選んだ色の欄（グラデーションの色、色のキー）。色の値なら、色を選ぶダイアログを出す。
 * 式と調整値で書いた色は、欄を書き換えて変える（色を選ぶダイアログは出さない）。欄の名前は、式なら「色の式」。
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

/** バーの上にポインタを置いている間に出す、追加する位置（時刻）と、その色。 */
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
  const rawEase: EaseSpec = isEaseSpec(raw.ease) ? raw.ease : "linear";
  const timing = (
    <div className="fx-row fx-row--top">
      <EaseField
        fieldClassName="fx-flex2"
        label="動き"
        name="動き"
        value={rawEase}
        disabled={disabled}
        onChange={(ease) => set("ease", easeToJson(ease), "linear")}
      />
      <CommitField label="始まり" value={numericText(raw.start ?? 0)} disabled={disabled} onCommit={numeric("start", 0)} />
      <CommitField label="終わり" value={numericText(raw.end ?? 1)} disabled={disabled} onCommit={numeric("end", 1)} />
    </div>
  );

  // 色。バーの下のハンドル（始まりと終わり）を、横に引いて、時刻を直せる（SPEC 14.3）。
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
        <p className="fx-caption">ハンドルは、始まりと終わりの 2 つ。横に引くと、時刻が変わります。追加することも、消すこともできません。</p>
      </>
    );
  }

  // vec2。丸い点が、成分ごとに 2 つ（始まりと終わり）。ドラッグして直せる（SPEC 14.3）。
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

  // 数値。丸い点（始まりと終わり）を、ドラッグして直せる（SPEC 14.3）。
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
  /** 色のキーのバーの上で、追加しようとしている時刻と色。 */
  const [hover, setHover] = useState<BandHover | null>(null);
  const [removing, setRemoving] = useState(false);
  const disabled = !editable;
  const keys = rawKeys(raw);
  const expr = compiled?.params[name];
  const compiledKeys = expr?.kind === "keys" ? expr.keys : [];
  const baseEase: EaseSpec = isEaseSpec(raw.ease) ? raw.ease : "linear";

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

  /** キーを追加する。最後のキーが t = 1 より前なら、t = 1 に追加する。そうでなければ、最後の 2 つの間に追加する。動きは変えない。追加したキーを選ぶ。 */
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

  const easeOf = (index: number): EaseSpec => (isEaseSpec(keys[index]![2]) ? (keys[index]![2] as EaseSpec) : baseEase);
  const ease = (index: number, width?: string): ReactNode =>
    index < keys.length - 1 ? (
      <EaseField
        {...(width ? { fieldClassName: width } : {})}
        name={`${ordinal(index)}のキーから次のキーまでの動き`}
        value={easeOf(index)}
        disabled={disabled}
        onChange={(next) => setKey(index, 2, easeToJson(next))}
      />
    ) : (
      <span className={width ?? "fx-grow"} style={width ? undefined : { flex: "1 1 0" }} />
    );

  const chosen = Math.max(0, Math.min(selected, keys.length - 1));
  const key = keys[chosen];
  /** 選んだキーの、次のキーまでの動き。最後のキーには、ない。 */
  const chosenEase = (title?: string): ReactNode => (
    <EaseField {...(title ? { label: title } : {})} name="次のキーまでの動き" value={chosen < keys.length - 1 ? easeOf(chosen) : null} disabled={disabled} onChange={(next) => setKey(chosen, 2, easeToJson(next))} />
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

  // 色。グラデーションと同じ操作方法（SPEC 14.3）。横が時間のバーの下に、キーごとのハンドル。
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
            {hover && <HoverInfo hover={hover} unit="時刻" note="クリックすると、この時刻に、この色でキーを追加します。" />}
          </div>
        )}
        {chosenEase("次のキーまでの動き")}
        {buttons}
        <p className="fx-caption">グラデーションと同じ操作方法です。ハンドルを横に引くと、キーの時刻が変わります（フレームの刻みに吸いつきます）。バーの上をクリックすると、その時刻に、その時の色でキーを追加します。</p>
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

  // vec2。キーごとに、X の点と Y の点がある。ドラッグして直せる（SPEC 14.3）。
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

  // 数値。ひし形の点を、ドラッグして直せる（SPEC 14.3）。1 キー 1 行の並びは、折りたたんで残す。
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
          <p className="fx-caption">曲線の上をダブルクリックしても、キーを追加できます。</p>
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

  /** 色を追加する。最後の 2 色の間に、その中間の色を入れる。グラデーションの見た目は変わらない。追加した色を選ぶ。 */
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
          {hover && <HoverInfo hover={hover} unit="位置" note="クリックすると、この位置に、この色を追加します（絵は変わりません）。" />}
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
      <p className="fx-caption">ハンドルを横に引くと、位置が変わります。隣のハンドルは、追い越せません。ハンドルをバーから下へ引き離すと、その色を削除します。</p>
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
      description="グラフファイルのあるフォルダからの相対パスで書きます。PNG / APNG / GIF / WebP を読めます。"
      error={entry && "error" in entry ? entry.error : undefined}
      onCommit={(text) => {
        if (text.trim() === "") return false;
        write(text.trim());
        return true;
      }}
    />
  );
}
