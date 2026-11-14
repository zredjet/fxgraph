// 画面の操作を、編集の操作（@fxgraph/core/edit）の呼び出しに置き換える（SPEC 14.1「編集の操作」）。
//
// どれも「ファイルの中身を受け取り、書き換えた中身を返す」操作として作る。書き込みがぶつかったときに、
// 新しい中身に対して同じ操作をやり直せるようにするため（値ではなく、操作を覚えておく）。
//
// ノードの操作は、scope を渡すと、部品の中のノードを書き換える（SPEC 14.5）。渡さなければ、グラフのノード。

import type { JsonValue } from "@fxgraph/core";
import {
  addGraphParam,
  addNode,
  addPartInput,
  addPartParam,
  clearLayout,
  connectInput,
  createPart,
  dissolvePart,
  inlineGraphParam,
  removeGraphParam,
  removeNode,
  removePart,
  removePartInput,
  removePartParam,
  renameGraphParam,
  renameNode,
  renamePartInput,
  renamePartParam,
  setCanvasValue,
  setDescription,
  setGraphParamMeta,
  setGraphParamValue,
  setLayout,
  setNodeValue,
  setPartMeta,
  setPartOut,
  setPartParamMeta,
  setPartParamValue,
  type EditScope,
  type GraphParamMeta,
} from "@fxgraph/core/edit";
import type { EditOp } from "../sync/document";
import { registryFor } from "./parts";

/**
 * ノードの入力以外の値（パラメータ）を書く。value が undefined なら、既定値に戻す。
 * merge が false なら、前後の編集とまとめない（点をつまんで動かした 1 回が、元に戻す 1 回になる。SPEC 14.3）。
 */
export function nodeValueOp(node: string, key: string, label: string, value: JsonValue | undefined, merge = true, scope?: EditScope): EditOp {
  return {
    label: `${label}の変更`,
    node,
    ...(merge ? { mergeKey: `node:${scope?.part ?? ""}:${node}:${key}` } : {}),
    apply: (text) => setNodeValue(text, registryFor(text), node, key, value, scope),
  };
}

/** 入力をつなぐ。source が null なら、外す。 */
export function connectOp(node: string, input: string, source: string | null, scope?: EditScope): EditOp {
  return { label: "配線の変更", node, apply: (text) => connectInput(text, registryFor(text), node, input, source, scope) };
}

/** ノードを足す。ID は、今の中身から先に決めておく（足した後に、そのノードを選ぶため）。 */
export function addNodeOp(text: string, type: string, scope?: EditScope): { op: EditOp; id: string } {
  const { id } = addNode(text, registryFor(text), type, {}, scope);
  return { id, op: { label: `ノード ${id} の追加`, apply: (current) => addNode(current, registryFor(current), type, { id }, scope).text } };
}

/** ノードと線を、まとめて消す。まとめて 1 つの操作にするので、元に戻すときも 1 回になる。 */
export function removeOp(nodes: readonly string[], wires: readonly { node: string; input: string }[] = [], scope?: EditScope): EditOp {
  const label = nodes.length === 1 ? `${nodes[0]} の削除` : nodes.length > 1 ? `${nodes.length} 個のノードの削除` : "配線の変更";
  return {
    label,
    ...(nodes.length === 1 ? { node: nodes[0]! } : {}),
    apply: (text) => {
      let result = text;
      for (const id of nodes) result = removeNode(result, registryFor(result), id, scope);
      for (const wire of wires) result = connectInput(result, registryFor(result), wire.node, wire.input, null, scope);
      return result;
    },
  };
}

export function renameNodeOp(node: string, name: string, scope?: EditScope): EditOp {
  return { label: `${node} の名前の変更`, node, apply: (text) => renameNode(text, registryFor(text), node, name, scope) };
}

export function layoutOp(positions: Record<string, readonly [number, number]>, scope?: EditScope): EditOp {
  return { label: "ノードの位置の変更", apply: (text) => setLayout(text, positions, scope) };
}

export function clearLayoutOp(scope?: EditScope): EditOp {
  return { label: "自動配置", apply: (text) => clearLayout(text, scope) };
}

export function paramValueOp(name: string, label: string, value: JsonValue): EditOp {
  return { label: `${label}の変更`, mergeKey: `param:${name}`, apply: (text) => setGraphParamValue(text, name, value) };
}

/** ノードの値を、調整値につなぐ所。scope は、そのノードのある場所（部品の中なら、その部品）。 */
export interface ConnectTarget {
  node: string;
  key: string;
  scope?: EditScope | undefined;
}

/** 調整値を足す。connect を渡すと、同じ操作の中で、ノードの値をその調整値につなぐ。 */
export function addParamOp(name: string, definition: JsonValue, connect?: ConnectTarget): EditOp {
  return {
    label: `調整値 $${name} の追加`,
    ...(connect ? { node: connect.node } : {}),
    apply: (text) => {
      const added = addGraphParam(text, name, definition);
      return connect ? setNodeValue(added, registryFor(added), connect.node, connect.key, `$${name}`, connect.scope) : added;
    },
  };
}

/** 調整値の名前と設定（ラベル、範囲）を変える。 */
export function editParamOp(name: string, newName: string, meta: GraphParamMeta): EditOp {
  return {
    label: `調整値 $${name} の設定の変更`,
    apply: (text) => setGraphParamMeta(renameGraphParam(text, name, newName), newName, meta),
  };
}

/** 調整値を消す。使っている所は、先に今の値に置き換える（消した直後に、検証エラーにならないように）。 */
export function removeParamOp(name: string): EditOp {
  return { label: `調整値 $${name} の削除`, apply: (text) => removeGraphParam(inlineGraphParam(text, name), name) };
}

/** グラフの説明を変える。value が undefined なら、消す。 */
export function descriptionOp(value: string | undefined): EditOp {
  return { label: "説明の変更", apply: (text) => setDescription(text, value) };
}

export function canvasOp(key: string, label: string, value: JsonValue): EditOp {
  return { label: `${label}の変更`, mergeKey: `canvas:${key}`, apply: (text) => setCanvasValue(text, key, value) };
}

// ---- 部品（SPEC 14.5） ----

/**
 * 部品に、調整値を足す。connect を渡すと、同じ操作の中で、部品の中のノードの値を、その調整値につなぐ
 * （今の値を既定値にして作れば、使っている所の絵は、変わらない）。
 */
export function addPartParamOp(part: string, name: string, definition: JsonValue, connect?: { node: string; key: string }): EditOp {
  return {
    label: `部品の調整値 $${name} の追加`,
    apply: (text) => {
      const added = addPartParam(text, part, name, definition);
      return connect ? setNodeValue(added, registryFor(added), connect.node, connect.key, `$${name}`, { part }) : added;
    },
  };
}

/** 部品の調整値の、名前、既定値、設定（ラベル、範囲）を変える。 */
export function editPartParamOp(part: string, name: string, newName: string, value: JsonValue, meta: GraphParamMeta): EditOp {
  return {
    label: `部品の調整値 $${name} の設定の変更`,
    apply: (text) => setPartParamMeta(setPartParamValue(renamePartParam(text, part, name, newName), part, newName, value), part, newName, meta),
  };
}

/** 部品の調整値を消す。中で使っている所は、既定値に置き換わる。使っているノードに書いた値も、消える。 */
export function removePartParamOp(part: string, name: string): EditOp {
  return { label: `部品の調整値 $${name} の削除`, apply: (text) => removePartParam(text, part, name) };
}

export function addPartInputOp(part: string, name: string): EditOp {
  return { label: `部品の入力 ${name} の追加`, apply: (text) => addPartInput(text, part, name) };
}

export function renamePartInputOp(part: string, name: string, newName: string): EditOp {
  return { label: `部品の入力 ${name} の名前の変更`, apply: (text) => renamePartInput(text, registryFor(text), part, name, newName) };
}

export function removePartInputOp(part: string, name: string): EditOp {
  return { label: `部品の入力 ${name} の削除`, apply: (text) => removePartInput(text, registryFor(text), part, name) };
}

/** 部品の出力にするノードを変える。 */
export function partOutOp(part: string, node: string): EditOp {
  return { label: "部品の出力の変更", apply: (text) => setPartOut(text, part, node) };
}

/** 部品のラベル、コメントを変える。value が undefined なら、消す。 */
export function partMetaOp(part: string, key: "label" | "comment", value: string | undefined): EditOp {
  return { label: key === "label" ? "部品のラベルの変更" : "部品のコメントの変更", apply: (text) => setPartMeta(text, part, key, value) };
}

/**
 * 選んだノードを、部品にする。できなければ、理由を例外にする。
 * id は、選んだ所に入る、部品を使うノードの ID（今の中身から、先に決めておく）。
 */
export function createPartOp(text: string, nodes: readonly string[], name: string, label: string): { op: EditOp; id: string } {
  const { id } = createPart(text, registryFor(text), nodes, name, label);
  return { id, op: { label: `部品 ${name} の作成`, apply: (current) => createPart(current, registryFor(current), nodes, name, label).text } };
}

/** 部品を解く。ids は、グラフに出る、中のノードの ID（今の中身から、先に決めておく）。 */
export function dissolvePartOp(text: string, node: string): { op: EditOp; ids: string[] } {
  const { ids } = dissolvePart(text, registryFor(text), node);
  return { ids, op: { label: `${node} の部品を解く`, apply: (current) => dissolvePart(current, registryFor(current), node).text } };
}

/** 部品を消す。使われている間は、消せない。 */
export function removePartOp(name: string): EditOp {
  return { label: `部品 ${name} の削除`, apply: (text) => removePart(text, name) };
}
