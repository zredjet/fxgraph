// 選んだノードのインスペクタ（SPEC 14.1。キャンバスの「C 画面を切り替える（グラフ）」の右の列）。
// 欄は、ノード定義（入力とパラメータ）から作る。ノードごとの手書きの画面は持たない（設計の柱 4）。

import { useId, useMemo, type ReactNode } from "react";
import { resolveParams, timeAt } from "@fxgraph/core";
import { connectInput } from "@fxgraph/core/edit";
import { Button } from "../aizome/components";
import { compiledId, editScope, type NodeView } from "../model/graph";
import { shortLabel, shortSummary } from "../model/labels";
import { connectOp, nodeValueOp } from "../model/ops";
import { partValues, registryFor } from "../model/parts";
import { CommitField, FieldHead, Layer, useLayer } from "./common";
import { FieldContext, ParamField, type FieldContextValue } from "./fields";
import { PartSettings } from "./PartSettings";
import { useDoc, useEditor, useSession, useUi } from "./state";

export function Inspector({ selection }: { selection: readonly string[] }): ReactNode {
  const { ui } = useEditor();
  const { model } = useSession();
  const { frame } = useUi();
  // 設定を出すのは、1 つだけ選んでいるとき。
  const selected = selection.length === 1 ? selection[0] : null;
  const view = model.nodes.find((node) => node.id === selected);
  // 部品の中のノードは、表示対象の使用箇所で展開したノード（SPEC 14.5）。値は、その使用箇所の値で求める。
  const target = view ? compiledId(model, view.id) : null;
  const compiled = target !== null ? model.compiled?.nodes[target] : undefined;
  const canvas = model.compiled?.canvas;

  const context = useMemo<FieldContextValue | null>(() => {
    if (!view) return null;
    const frames = canvas?.frames ?? model.canvas.frames;
    const time = timeAt(Math.min(frame, frames - 1), { frames, loop: canvas?.loop ?? model.canvas.loop });
    let resolved: FieldContextValue["resolved"] = null;
    if (compiled) {
      try {
        resolved = resolveParams(compiled, time);
      } catch {
        resolved = null;
      }
    } else if (view.part !== null && view.def) {
      // 部品を使っているノード（SPEC 2.6）は、展開されて、検証を通ったグラフには残らない。今の値は、書いてある値から求める。
      resolved = partValues(view.def, view.raw, model.params);
    }
    return { view, compiled, canvas, resolved, time };
  }, [view, compiled, canvas, frame, model.canvas.frames, model.canvas.loop, model.params]);

  if (!view || !context) {
    // 部品の中で、ノードを選んでいないときは、部品の設定（SPEC 14.5）。
    if (model.scope && selection.length === 0) return <PartSettings />;
    return (
      <aside className="fx-side fx-side--inspector" aria-label="インスペクタ">
        <p className="fx-empty">
          {selection.length > 1
            ? `${selection.length} 個のノードを選んでいます。まとめて動かす、消すことができます。設定を変更するには、1 つだけ選んでください。`
            : "ノードを選ぶと、ここに設定を表示します。"}
        </p>
      </aside>
    );
  }

  const { def } = view;
  // 部品を使っているノード（SPEC 2.6）。欄は、部品の調整値と入力から、ふつうのノードと同じ仕組みで作る。
  const part = view.part !== null ? model.parts.find((candidate) => candidate.name === view.part) : undefined;
  return (
    <aside className="fx-side fx-side--inspector" aria-label="インスペクタ">
      <div className="fx-inspector__head">
        <div className="fx-inspector__title">
          <h2>{view.id}</h2>
          <span className="fx-field__key">{view.type}</span>
          {part && (
            <>
              <span className="fx-grow" />
              {/* 部品の中を開く。絵は、このノードの値で出す（SPEC 14.5）。 */}
              <Button variant="secondary" size="sm" onClick={() => ui.set({ openPart: { part: part.name, site: view.id }, selection: [] })}>
                中を開く
              </Button>
            </>
          )}
        </div>
        {part ? part.comment !== "" && <p className="fx-caption">{part.comment.replace(/。$/, "")}。</p> : def && <p className="fx-caption">{shortSummary(def.summary)}。</p>}
      </div>
      {def ? (
        <FieldContext.Provider value={context}>
          {/* ノードを切り替えたら、欄の中の状態（選んだ種類など）を持ち越さない。 */}
          <div className="fx-inspector__body" key={view.id}>
            {Object.entries(def.inputs).map(([name, input]) => (
              <InputField key={name} view={view} name={name} label={shortLabel(input.doc)} optional={input.optional} />
            ))}
            {Object.entries(def.params).map(([name, param]) => (
              <ParamField key={name} name={name} def={param} />
            ))}
            <CommentField view={view} />
            {part && (
              <div className="fx-part-notes">
                <p className="fx-caption">部品の調整値に入れられるのは、定数、グラフの調整値、時間を使わない式です。動きは、部品の中で付けます。</p>
                <p className="fx-caption" data-testid="part-uses">
                  部品「{part.label}」は、{model.nodes.filter((node) => node.part === part.name).length} か所で使われています。
                </p>
              </div>
            )}
          </div>
        </FieldContext.Provider>
      ) : (
        <p className="fx-empty">
          {view.part !== null ? `「${view.part}」という部品は、使えません（ないか、定義に誤りがあります）。` : `「${view.type}」という種類のノードはありません。`}問題の一覧を確認してください。
        </p>
      )}
    </aside>
  );
}

/** ノードのコメント（意図を書く文字列。評価には使わない）。空にすると、ファイルから消す。 */
function CommentField({ view }: { view: NodeView }): ReactNode {
  const { model, editable, edit } = useSession();
  const scope = editScope(model);
  const id = useId();
  return (
    <div className="fx-field">
      <FieldHead label="コメント" name="comment" htmlFor={id} />
      <CommitField
        id={id}
        value={typeof view.raw.comment === "string" ? view.raw.comment : ""}
        placeholder="このノードの役割"
        disabled={!editable}
        onCommit={(text) => void edit(nodeValueOp(view.id, "comment", "コメント", text.trim() === "" ? undefined : text.trim(), true, scope))}
      />
    </div>
  );
}

/** 入力。つなぐノードを、一覧から選ぶ。 */
function InputField({ view, name, label, optional }: { view: NodeView; name: string; label: string; optional: boolean }): ReactNode {
  const { model, editable, edit } = useSession();
  const { text } = useDoc();
  const layer = useLayer();
  const scope = editScope(model);
  const source = view.inputs[name] ?? null;

  // つなげるノード。出力ノード、自分自身、つなぐと循環になるノードは除く。
  const candidates = layer.open
    ? model.nodes.filter((node) => {
        if (node.id === source) return true;
        try {
          connectInput(text, registryFor(text), view.id, name, node.id, scope);
          return true;
        } catch {
          return false;
        }
      })
    : [];
  const pick = (id: string | null): void => {
    if (id !== source) edit(connectOp(view.id, name, id, scope));
    layer.setOpen(false);
  };

  return (
    <div className="fx-field" data-field={name}>
      <FieldHead label={label} name={name} />
      <div className="fx-row">
        <span ref={layer.setAnchor}>
          <Button variant="secondary" size="sm" iconEnd="chevron-down" aria-label="つなぐノード" aria-haspopup="menu" aria-expanded={layer.open} disabled={!editable} onClick={() => layer.setOpen(!layer.open)}>
            <span className="fx-mono">{source ?? "なし"}</span>
          </Button>
        </span>
      </div>
      {layer.open && (
        <Layer anchor={layer.anchor} onClose={() => layer.setOpen(false)}>
          <div className="fx-menu" role="menu" aria-label="つなぐノード" style={{ minWidth: 200 }}>
            {candidates.map((node) => (
              <button key={node.id} type="button" className="fx-menu__item" role="menuitemradio" aria-checked={node.id === source} onClick={() => pick(node.id)}>
                <span className="fx-mono fx-grow">{node.id}</span>
                <span className="fx-menu__hint">{node.kind === "input" ? "入力" : node.type}</span>
              </button>
            ))}
            {(optional || source !== null) && (
              <>
                <span className="fx-menu__rule" />
                <button type="button" className="fx-menu__item" role="menuitemradio" aria-checked={source === null} onClick={() => pick(null)}>
                  つながない
                </button>
              </>
            )}
          </div>
        </Layer>
      )}
    </div>
  );
}
