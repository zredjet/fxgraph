// 部品の設定（SPEC 14.5。設計キャンバスの「部品の中を直す 案 A」の、右の列）。
// 部品の中で、ノードを選んでいないときのインスペクタ。部品の調整値、入力、出力にするノード、使っている所、ラベル、コメント。

import { useState, type ReactNode } from "react";
import { Button, Select, TextField } from "../aizome/components";
import type { ParamView, PartView } from "../model/graph";
import { addPartInputOp, addPartParamOp, editPartParamOp, partMetaOp, partOutOp, removePartInputOp, removePartParamOp, renamePartInputOp } from "../model/ops";
import { PART_PREFIX } from "../model/parts";
import { CommitField, Layer, useLayer } from "./common";
import { EMPTY_DRAFT, ParamForm, nameProblem, type ParamDraft } from "./ParamForm";
import { useEditor, useSession } from "./state";
import { paramValueText } from "./TuneScreen";

/** 調整値の型、既定の値、範囲を、1 行にする（「number　既定 0　範囲 0〜1」）。 */
export function paramSummary(param: ParamView): string {
  const range =
    param.min !== undefined && param.max !== undefined
      ? `　範囲 ${param.min}〜${param.max}`
      : param.min !== undefined
        ? `　最小 ${param.min}`
        : param.max !== undefined
          ? `　最大 ${param.max}`
          : "";
  // 数値は、書いてある値のまま出す（「既定 0」「既定 0.05」）。
  return `${param.type}　既定 ${typeof param.value === "number" ? String(param.value) : paramValueText(param)}${range}`;
}

export function PartSettings(): ReactNode {
  const { ui } = useEditor();
  const { model, editable, edit } = useSession();
  const scope = model.scope;
  const part = scope ? model.parts.find((candidate) => candidate.name === scope.part) : undefined;
  const addParam = useLayer();
  const addInput = useLayer();
  if (!scope || !part) return null;

  /** 部品の調整値と入力に、もう使われている名前（同じ名前は、使えない。SPEC 2.6）。 */
  const names = [...part.params.map((param) => param.name), ...part.inputs];
  const inner = part.nodes.map((node) => node.id);
  // 出力にするノードが、まだ決まっていない、なくなっているときは、空の選択肢を出す。
  const outs = part.out !== null && inner.includes(part.out) ? inner : ["", ...inner];

  return (
    <aside className="fx-side fx-side--inspector" aria-label="インスペクタ">
      <div className="fx-inspector__head">
        <div className="fx-inspector__title fx-inspector__title--part">
          <h2>{part.label}</h2>
          <span className="fx-field__key">
            {PART_PREFIX}
            {part.name}
          </span>
        </div>
        <p className="fx-caption">部品の設定。ノードを選ぶと、そのノードの設定に替わります。</p>
      </div>

      <section className="fx-psec" aria-label="部品の調整値">
        <div className="fx-psec__head">
          <h3>部品の調整値</h3>
          <span className="fx-field__key">params</span>
          <span className="fx-grow" />
          <span ref={addParam.setAnchor}>
            <Button variant="ghost" size="sm" iconStart="plus" aria-label="部品の調整値を追加" disabled={!editable} onClick={() => addParam.setOpen(!addParam.open)} />
          </span>
          {addParam.open && (
            <Layer anchor={addParam.anchor} align="end" onClose={() => addParam.setOpen(false)}>
              <ParamForm
                mode="add"
                initial={EMPTY_DRAFT}
                used={names}
                valueLabel="既定の値"
                onCancel={() => addParam.setOpen(false)}
                onSubmit={(result) => {
                  const error = edit(addPartParamOp(part.name, result.name, { type: result.type, value: result.value, ...result.meta }));
                  if (error === null) addParam.setOpen(false);
                  return error;
                }}
              />
            </Layer>
          )}
        </div>
        {part.params.length === 0 ? (
          <span className="fx-caption fx-psec__note">調整値はありません。足すと、使う所ごとに、値を変えられます。</span>
        ) : (
          <div className="fx-psec__rows">
            {part.params.map((param) => (
              <PartParamRow key={param.name} part={part} param={param} used={names.filter((name) => name !== param.name)} />
            ))}
          </div>
        )}
      </section>

      <section className="fx-psec" aria-label="入力">
        <div className="fx-psec__head">
          <h3>入力</h3>
          <span className="fx-field__key">inputs</span>
          <span className="fx-grow" />
          <span ref={addInput.setAnchor}>
            <Button variant="ghost" size="sm" iconStart="plus" aria-label="入力を追加" disabled={!editable} onClick={() => addInput.setOpen(!addInput.open)} />
          </span>
          {addInput.open && (
            <Layer anchor={addInput.anchor} align="end" onClose={() => addInput.setOpen(false)}>
              <NameForm
                label="入力の名前"
                initial=""
                used={[...names, ...inner]}
                description="小文字で始まる半角の英数字と _ が使えます。使っている所では、つなぐまで、検証のエラーになります。"
                submit="追加"
                onCancel={() => addInput.setOpen(false)}
                onSubmit={(name) => {
                  const error = edit(addPartInputOp(part.name, name));
                  if (error === null) addInput.setOpen(false);
                  return error;
                }}
              />
            </Layer>
          )}
        </div>
        {part.inputs.length === 0 ? (
          <span className="fx-caption fx-psec__note">入力はありません。足すと、グラフの左端に、入力のノードが出ます。</span>
        ) : (
          <div className="fx-psec__rows">
            {part.inputs.map((name) => (
              <PartInputRow key={name} part={part} name={name} used={[...names, ...inner].filter((other) => other !== name)} />
            ))}
          </div>
        )}
      </section>

      <div className="fx-psec__rest">
        <Select size="sm" label="出力にするノード（out）" options={outs} value={part.out !== null && inner.includes(part.out) ? part.out : ""} disabled={!editable || inner.length === 0} onChange={(event) => event.target.value !== "" && void edit(partOutOp(part.name, event.target.value))} />
        <div className="fx-uses">
          <span className="fx-uses__label">使っている所</span>
          {part.uses.length === 0 ? (
            <span className="fx-caption">どこでも使っていません。絵は、既定の値で出しています。</span>
          ) : (
            <>
              <div className="fx-uses__list" role="group" aria-label="使っている所">
                {part.uses.map((id) => (
                  <Button key={id} variant={id === scope.site ? "secondary" : "ghost"} size="sm" className="fx-mono" aria-pressed={id === scope.site} onClick={() => ui.set({ openPart: { part: part.name, site: id } })}>
                    {id}
                  </Button>
                ))}
              </div>
              <span className="fx-caption">押すと、そのノードの値で、絵を出します。</span>
            </>
          )}
        </div>
        <CommitField label="ラベル（label）" value={part.rawLabel} disabled={!editable} onCommit={(text) => void edit(partMetaOp(part.name, "label", text.trim() === "" ? undefined : text.trim()))} />
        <CommitField label="コメント（comment）" value={part.comment} disabled={!editable} onCommit={(text) => void edit(partMetaOp(part.name, "comment", text.trim() === "" ? undefined : text.trim()))} />
      </div>
    </aside>
  );
}

/** 部品の調整値の 1 行。名前、`$名前`、操作のメニュー。その下に、型、既定の値、範囲。 */
function PartParamRow({ part, param, used }: { part: PartView; param: ParamView; used: readonly string[] }): ReactNode {
  const { editable, edit } = useSession();
  const menu = useLayer();
  const [editing, setEditing] = useState(false);
  const label = param.label ?? param.name;
  const initial: ParamDraft = {
    ...EMPTY_DRAFT,
    name: param.name,
    label: param.label ?? "",
    type: param.type,
    value: typeof param.value === "number" || typeof param.value === "string" ? String(param.value) : "",
    x: Array.isArray(param.value) && param.type === "vec2" ? String(param.value[0]) : "0.5",
    y: Array.isArray(param.value) && param.type === "vec2" ? String(param.value[1]) : "0.5",
    on: param.value === true,
    min: param.min === undefined ? "" : String(param.min),
    max: param.max === undefined ? "" : String(param.max),
    options: param.options ? param.options.join(", ") : EMPTY_DRAFT.options,
    gradient: param.type === "gradient" ? JSON.stringify(param.value) : EMPTY_DRAFT.gradient,
  };
  return (
    <div className="fx-psec__item" data-part-param={param.name}>
      <div className="fx-psec__row">
        <span className="fx-psec__label">{label}</span>
        <span className="fx-field__key">${param.name}</span>
        <span className="fx-grow" />
        <span ref={menu.setAnchor}>
          <Button
            variant="ghost"
            size="sm"
            iconStart="more"
            aria-label={`${label}の操作`}
            aria-haspopup="menu"
            aria-expanded={menu.open}
            disabled={!editable}
            onClick={() => {
              setEditing(false);
              menu.setOpen(!menu.open);
            }}
          />
        </span>
        {menu.open && (
          <Layer anchor={menu.anchor} align="end" onClose={() => menu.setOpen(false)}>
            {editing ? (
              <ParamForm
                mode="edit"
                editValue
                valueLabel="既定の値"
                initial={initial}
                used={used}
                onCancel={() => menu.setOpen(false)}
                onSubmit={(result) => {
                  const error = edit(editPartParamOp(part.name, param.name, result.name, result.value, result.meta));
                  if (error === null) menu.setOpen(false);
                  return error;
                }}
              />
            ) : (
              <div className="fx-menu" role="menu" aria-label={`${label}の操作`} style={{ width: 248 }}>
                <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setEditing(true)}>
                  名前、ラベル、既定の値、範囲を変える
                </button>
                <button
                  type="button"
                  className="fx-menu__item fx-menu__item--danger"
                  role="menuitem"
                  onClick={() => {
                    edit(removePartParamOp(part.name, param.name));
                    menu.setOpen(false);
                  }}
                >
                  削除する
                </button>
                <span className="fx-menu__note">部品の中で使っている所は、既定の値（{paramValueText(param)}）に置き換わります。使っている所に書いた値は、消えます。</span>
              </div>
            )}
          </Layer>
        )}
      </div>
      <span className="fx-caption">{paramSummary(param)}</span>
    </div>
  );
}

/** 部品の入力の 1 行。名前と、操作のメニュー。 */
function PartInputRow({ part, name, used }: { part: PartView; name: string; used: readonly string[] }): ReactNode {
  const { editable, edit } = useSession();
  const menu = useLayer();
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="fx-psec__row" data-part-input={name}>
      <span className="fx-psec__label fx-mono">{name}</span>
      <span className="fx-grow" />
      <span ref={menu.setAnchor}>
        <Button
          variant="ghost"
          size="sm"
          iconStart="more"
          aria-label={`入力 ${name} の操作`}
          aria-haspopup="menu"
          aria-expanded={menu.open}
          disabled={!editable}
          onClick={() => {
            setRenaming(false);
            menu.setOpen(!menu.open);
          }}
        />
      </span>
      {menu.open && (
        <Layer anchor={menu.anchor} align="end" onClose={() => menu.setOpen(false)}>
          {renaming ? (
            <NameForm
              label="入力の名前"
              initial={name}
              used={used}
              description="小文字で始まる半角の英数字と _ が使えます。中のつなぎと、使っている所のキーも、一緒に変わります。"
              submit="変更"
              onCancel={() => menu.setOpen(false)}
              onSubmit={(next) => {
                const error = next === name ? null : edit(renamePartInputOp(part.name, name, next));
                if (error === null) menu.setOpen(false);
                return error;
              }}
            />
          ) : (
            <div className="fx-menu" role="menu" aria-label={`入力 ${name} の操作`} style={{ width: 232 }}>
              <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setRenaming(true)}>
                名前を変える
              </button>
              <button
                type="button"
                className="fx-menu__item fx-menu__item--danger"
                role="menuitem"
                onClick={() => {
                  edit(removePartInputOp(part.name, name));
                  menu.setOpen(false);
                }}
              >
                削除する
              </button>
              <span className="fx-menu__note">中のノードの、この入力へのつなぎは、外れます。使っている所のつなぎも、消えます。</span>
            </div>
          )}
        </Layer>
      )}
    </div>
  );
}

/** 名前を 1 つ入れる入力。使えない名前には、欄の下に理由を出す（ノードの名前と同じ）。 */
function NameForm({
  label,
  initial,
  used,
  description,
  submit,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial: string;
  used: readonly string[];
  description: string;
  submit: string;
  onSubmit: (name: string) => string | null;
  onCancel: () => void;
}): ReactNode {
  const [name, setName] = useState(initial);
  const [failure, setFailure] = useState<string | null>(null);
  // 空で始めたときは、入れるまで、理由を出さない。
  const problem = name === "" && initial === "" ? null : (nameProblem(name, used) ?? failure);
  const ready = nameProblem(name, used) === null && failure === null;
  return (
    <form
      className="fx-pop"
      onSubmit={(event) => {
        event.preventDefault();
        if (nameProblem(name, used) === null) setFailure(onSubmit(name));
      }}
    >
      <TextField
        size="sm"
        fieldClassName="fx-mono"
        label={label}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setFailure(null);
        }}
        description={description}
        error={problem ?? undefined}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        onFocus={(event) => event.target.select()}
      />
      <div className="fx-pop__actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          キャンセル
        </Button>
        <Button variant={ready ? "primary" : "secondary"} size="sm" type="submit" disabled={!ready}>
          {submit}
        </Button>
      </div>
    </form>
  );
}
