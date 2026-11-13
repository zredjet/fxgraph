// 画面の操作を、編集の操作（@fxgraph/core/edit）の呼び出しに置き換える（SPEC 14.1「編集の操作」）。
//
// どれも「ファイルの中身を受け取り、書き換えた中身を返す」操作として作る。書き込みがぶつかったときに、
// 新しい中身に対して同じ操作をやり直せるようにするため（値ではなく、操作を覚えておく）。

import { registry, type JsonValue } from "@fxgraph/core";
import {
  addGraphParam,
  addNode,
  clearLayout,
  connectInput,
  inlineGraphParam,
  removeGraphParam,
  removeNode,
  renameGraphParam,
  renameNode,
  setCanvasValue,
  setGraphParamMeta,
  setGraphParamValue,
  setLayout,
  setNodeValue,
  type GraphParamMeta,
} from "@fxgraph/core/edit";
import type { EditOp } from "../sync/document";

/** ノードの入力以外の値（パラメータ）を書く。value が undefined なら、既定値に戻す。 */
export function nodeValueOp(node: string, key: string, label: string, value: JsonValue | undefined): EditOp {
  return {
    label: `${label}の変更`,
    node,
    mergeKey: `node:${node}:${key}`,
    apply: (text) => setNodeValue(text, registry, node, key, value),
  };
}

/** 入力をつなぐ。source が null なら、外す。 */
export function connectOp(node: string, input: string, source: string | null): EditOp {
  return { label: "配線の変更", node, apply: (text) => connectInput(text, registry, node, input, source) };
}

/** ノードを足す。ID は、今の中身から先に決めておく（足した後に、そのノードを選ぶため）。 */
export function addNodeOp(text: string, type: string): { op: EditOp; id: string } {
  const { id } = addNode(text, registry, type);
  return { id, op: { label: `ノード ${id} の追加`, apply: (current) => addNode(current, registry, type, { id }).text } };
}

export function removeNodeOp(node: string): EditOp {
  return { label: `${node} の削除`, node, apply: (text) => removeNode(text, registry, node) };
}

export function renameNodeOp(node: string, name: string): EditOp {
  return { label: `${node} の名前の変更`, node, apply: (text) => renameNode(text, registry, node, name) };
}

export function layoutOp(positions: Record<string, readonly [number, number]>): EditOp {
  return { label: "ノードの位置の変更", apply: (text) => setLayout(text, positions) };
}

export function clearLayoutOp(): EditOp {
  return { label: "自動配置", apply: clearLayout };
}

export function paramValueOp(name: string, label: string, value: JsonValue): EditOp {
  return { label: `${label}の変更`, mergeKey: `param:${name}`, apply: (text) => setGraphParamValue(text, name, value) };
}

/** 調整値を足す。connect を渡すと、同じ操作の中で、ノードの値をその調整値につなぐ。 */
export function addParamOp(name: string, definition: JsonValue, connect?: { node: string; key: string }): EditOp {
  return {
    label: `調整値 $${name} の追加`,
    ...(connect ? { node: connect.node } : {}),
    apply: (text) => {
      const added = addGraphParam(text, name, definition);
      return connect ? setNodeValue(added, registry, connect.node, connect.key, `$${name}`) : added;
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

export function canvasOp(key: string, label: string, value: JsonValue): EditOp {
  return { label: `${label}の変更`, mergeKey: `canvas:${key}`, apply: (text) => setCanvasValue(text, key, value) };
}
