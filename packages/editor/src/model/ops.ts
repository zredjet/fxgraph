// 画面の操作を、編集の操作（@fxgraph/core/edit）の呼び出しに置き換える（SPEC 14.1「編集の操作」）。
//
// どれも「ファイルの中身を受け取り、書き換えた中身を返す」操作として作る。書き込みがぶつかったときに、
// 新しい中身に対して同じ操作をやり直せるようにするため（値ではなく、操作を覚えておく）。
//
// ノードの操作は、scope を渡すと、部品の中のノードを書き換える（SPEC 14.5）。渡さなければ、グラフのノード。

import { validateText, type JsonValue } from "@fxgraph/core";
import {
  addGraphParam,
  addNode,
  addPartInput,
  addPartParam,
  applyQuickFixes,
  cleanGraphCst,
  clearLayout,
  composeGraphs,
  connectInput,
  createPart,
  dissolvePart,
  duplicateNodes,
  importPart,
  inlineGraphParam,
  insertNodeOnEdge,
  mutateStyleGraphText,
  parametrizeGraph,
  pasteNodes,
  promoteNodeParamToGraphParam,
  recolorGraphText,
  removeGraphParam,
  removeGroup,
  removeNode,
  removePart,
  removePartInput,
  removePartParam,
  removeVariant,
  renameGraphParam,
  renameNode,
  renamePartInput,
  renamePartParam,
  replaceHexAcrossGraph,
  replaceNodeType,
  setCanvasValue,
  setClips,
  setDescription,
  setEvents,
  setFrameDurations,
  setGraphParamMeta,
  setGraphParamValue,
  setGroup,
  setLayout,
  setNodeValue,
  setPartMeta,
  setPartOut,
  setPartParamMeta,
  setPartParamValue,
  setVariant,
  type ClipEntryInput,
  type ComposeOptions,
  type EditScope,
  type EventEntryInput,
  type GraphParamMeta,
  type GroupEntryInput,
  type PasteNodeInput,
  type StylePresetName,
  STYLE_PRESETS,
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

/** ノードを足す。ID は、今の中身から先に決めておく（足した後に、そのノードを選ぶため）。position を渡すと 1 Undo で配置も保存する。 */
export function addNodeOp(
  text: string,
  type: string,
  scope?: EditScope,
  position?: readonly [number, number],
): { op: EditOp; id: string } {
  const { id } = addNode(text, registryFor(text), type, {}, scope);
  return {
    id,
    op: {
      label: `ノード ${id} の追加`,
      apply: (current) => {
        const added = addNode(current, registryFor(current), type, { id }, scope);
        return position ? setLayout(added.text, { [added.id]: position }, scope) : added.text;
      },
    },
  };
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

/** 選んだノードを複製する。ID は今の中身から先に決めておく（複製後に選択するため）。 */
export function duplicateNodesOp(text: string, nodeIds: readonly string[], scope?: EditScope): { op: EditOp; ids: string[] } {
  const { ids } = duplicateNodes(text, registryFor(text), nodeIds, scope);
  const label = nodeIds.length === 1 ? `${nodeIds[0]} の複製` : `${nodeIds.length} 個のノードの複製`;
  return { ids, op: { label, apply: (current) => duplicateNodes(current, registryFor(current), nodeIds, scope).text } };
}

/** 線の間にノードを 1 つ挟む。ID は今の中身から先に決めておく（挟んだ後に選択するため）。 */
export function insertNodeOnEdgeOp(text: string, target: string, input: string, type: string, scope?: EditScope): { op: EditOp; id: string } {
  const { id } = insertNodeOnEdge(text, registryFor(text), target, input, type, scope);
  return {
    id,
    op: {
      label: `線の間に ${id} を挟む`,
      node: target,
      apply: (current) => insertNodeOnEdge(current, registryFor(current), target, input, type, scope).text,
    },
  };
}

export function layoutOp(positions: Record<string, readonly [number, number]>, scope?: EditScope): EditOp {
  return { label: "ノードの位置の変更", apply: (text) => setLayout(text, positions, scope) };
}

export function clearLayoutOp(scope?: EditScope): EditOp {
  return { label: "自動配置", apply: (text) => clearLayout(text, scope) };
}

export function paramValueOp(name: string, label: string, value: JsonValue, merge = true): EditOp {
  return { label: `${label}の変更`, ...(merge ? { mergeKey: `param:${name}` } : {}), apply: (text) => setGraphParamValue(text, name, value) };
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

export function canvasOp(key: string, label: string, value: JsonValue | undefined, merge = true): EditOp {
  return { label: `${label}の変更`, ...(merge ? { mergeKey: `canvas:${key}` } : {}), apply: (text) => setCanvasValue(text, key, value) };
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

// ---- 無効化（バイパス）、events、variants、groups ----

/** 1 つ以上のノードの disabled をまとめて切り替える。false のときはキーを消す。 */
export function toggleDisableOp(nodeIds: readonly string[], disabled: boolean, scope?: EditScope): EditOp {
  const label =
    nodeIds.length === 1
      ? `${nodeIds[0]} を${disabled ? "無効化" : "有効化"}`
      : `${nodeIds.length} 個のノードを${disabled ? "無効化" : "有効化"}`;
  return {
    label,
    ...(nodeIds.length === 1 ? { node: nodeIds[0]! } : {}),
    apply: (text) => {
      let result = text;
      for (const id of nodeIds) {
        result = setNodeValue(result, registryFor(result), id, "disabled", disabled ? true : undefined, scope);
      }
      return result;
    },
  };
}

/** タイムラインのフレームイベント配列を更新する。 */
export function setEventsOp(events: readonly EventEntryInput[], label = "イベントの変更"): EditOp {
  return { label, apply: (text) => setEvents(text, events) };
}

/** 名前付きバリアントを保存（追加または更新）する。 */
export function setVariantOp(name: string, overrides: Readonly<Record<string, JsonValue>>): EditOp {
  return { label: `バリアント ${name} の保存`, apply: (text) => setVariant(text, name, overrides) };
}

/** 名前付きバリアントを削除する。 */
export function removeVariantOp(name: string): EditOp {
  return { label: `バリアント ${name} の削除`, apply: (text) => removeVariant(text, name) };
}

/** バリアントの上書き値を params へまとめて適用する（1 回の Undo で戻せる）。 */
export function applyVariantOp(name: string, overrides: Readonly<Record<string, JsonValue>>): EditOp {
  return {
    label: `バリアント ${name} の適用`,
    apply: (text) => {
      let result = text;
      for (const [paramName, value] of Object.entries(overrides)) {
        result = setGraphParamValue(result, paramName, value);
      }
      return result;
    },
  };
}

/** ノードグループを作成・更新する。 */
export function setGroupOp(id: string, group: GroupEntryInput, scope?: EditScope): EditOp {
  return { label: `グループ「${group.label}」の更新`, apply: (text) => setGroup(text, id, group, scope) };
}

/** ノードグループを解除する。 */
export function removeGroupOp(id: string, scope?: EditScope): EditOp {
  return { label: `グループ ${id} の解除`, apply: (text) => removeGroup(text, id, scope) };
}

// ---- Wave 12: clips、frameDurations、ノード貼付、共通部品ライブラリ取込 ----

/** クリップ区間配列を更新する。 */
export function setClipsOp(clips: readonly ClipEntryInput[], label = "クリップの変更"): EditOp {
  return { label, apply: (text) => setClips(text, clips) };
}

/** フレームごとの表示時間倍率（canvas.frameDurations）を更新する。 */
export function setFrameDurationsOp(durations: readonly number[] | undefined, label = "コマ尺の変更"): EditOp {
  return { label, apply: (text) => setFrameDurations(text, durations) };
}

/** クリップボードのノード群を貼り付ける（1 回の Undo で戻せる）。 */
export function pasteNodesOp(
  text: string,
  items: readonly PasteNodeInput[],
  scope?: EditScope,
  offset: readonly [number, number] = [36, 36],
): { op: EditOp; ids: string[] } {
  const { ids } = pasteNodes(text, registryFor(text), items, scope, offset);
  return {
    ids,
    op: {
      label: ids.length === 1 ? `${ids[0]} の貼り付け` : `${ids.length} 個のノードの貼り付け`,
      apply: (current) => pasteNodes(current, registryFor(current), items, scope, offset).text,
    },
  };
}

/** 共通部品ライブラリから部品を取り込み、同時にその部品を使うノードを 1 つ配置する（1 回の Undo で戻せる）。 */
export function importPartAndAddOp(
  text: string,
  sourceText: string,
  partName: string,
  alreadyExists: boolean,
  position?: readonly [number, number],
): { op: EditOp; id: string } {
  const apply = (current: string): { text: string; id: string } => {
    const withPart = alreadyExists ? current : importPart(current, sourceText, partName).text;
    const added = addNode(withPart, registryFor(withPart), `part.${partName}`);
    return position ? { text: setLayout(added.text, { [added.id]: position }), id: added.id } : added;
  };
  const { id } = apply(text);
  return {
    id,
    op: {
      label: `部品 ${partName} の追加`,
      node: id,
      apply: (current) => apply(current).text,
    },
  };
}

// ---- Wave 13: グラフ画面ワンクリック掃除、エッジ上ドロップ割り込み接続 ----

/** 未使用ノード・未使用 params・孤立 layout / groups を収束するまで掃除する（1 回の Undo で戻せる）。 */
export function cleanGraphOp(label = "未使用要素の整理"): EditOp {
  return {
    label,
    apply: (current) => {
      let text = current;
      for (let pass = 0; pass < 4; pass++) {
        const reg = registryFor(text);
        const validated = validateText(text, reg);
        if (!validated.ok) break;
        const removeNodes = validated.issues
          .filter((i) => i.code === "W_UNREACHABLE" && i.path.startsWith("nodes."))
          .map((i) => i.path.slice("nodes.".length))
          .filter((id) => !id.includes("."));
        const removeParams = validated.issues
          .filter((i) => i.code === "W_UNUSED_PARAM" && i.path.startsWith("params."))
          .map((i) => i.path.slice("params.".length))
          .filter((name) => !name.includes("."));
        const cleaned = cleanGraphCst(text, reg, { removeNodes, removeParams, pruneLayout: true, pruneGroups: true });
        if (cleaned.text === text) break;
        text = cleaned.text;
      }
      return text;
    },
  };
}

/** 既存の浮遊ノードを既存エッジ（source -> target.targetInput）の途中に割り込み接続し、移動先座標も保存する（1 回の Undo）。 */
export function spliceExistingNodeOnEdgeOp(
  nodeId: string,
  nodeInput: string,
  edgeSource: string,
  edgeTarget: string,
  edgeTargetInput: string,
  position: readonly [number, number],
  scope?: EditScope,
): EditOp {
  return {
    label: `${nodeId} を ${edgeSource} → ${edgeTarget} に挿入`,
    node: nodeId,
    apply: (current) => {
      const reg = registryFor(current);
      let next = connectInput(current, reg, nodeId, nodeInput, edgeSource, scope);
      next = connectInput(next, registryFor(next), edgeTarget, edgeTargetInput, nodeId, scope);
      return setLayout(next, { [nodeId]: position }, scope);
    },
  };
}

// ---- Wave 14: GUI リカラー・パレット一括置換・品質自動修正 ----

/** テーマまたは任意パレットでグラフ全体をリカラー（またはバリアント保存）する（1 回の Undo）。 */
export function recolorGraphOp(paletteHexes: readonly string[], label: string, variantName?: string): EditOp {
  return {
    label,
    apply: (current) => recolorGraphText(current, registryFor(current), paletteHexes, variantName).text,
  };
}

/** グラフ内の特定 HEX 色をすべての参照箇所（params・ノード・グラデーション）で一括置換する（1 回の Undo）。 */
export function replaceHexOp(fromHex: string, toHex: string): EditOp {
  return {
    label: `色 ${fromHex} → ${toHex} の一括置換`,
    apply: (current) => replaceHexAcrossGraph(current, registryFor(current), fromHex, toHex).text,
  };
}

/** 描画警告（W_CLIPPED / W_BLOWN_OUT / W_ENDS_VISIBLE）に対する安全な CST 自動修正を一括適用する（1 回の Undo）。 */
export function autoFixOp(warningCodes: readonly string[]): EditOp {
  return {
    label: "描画警告の自動修正",
    apply: (current) => applyQuickFixes(current, registryFor(current), warningCodes).text,
  };
}

// ---- Wave 15: インスペクタからの $param 昇格 ----

/** ノードの直書き定数パラメータをトップレベル `params` へ昇格し `$param` 参照へ切り替える（1 回の Undo）。 */
export function promoteNodeParamOp(nodeId: string, paramName: string, label: string, scope?: EditScope): EditOp {
  return {
    label: `${label}を $param へ昇格`,
    node: nodeId,
    apply: (current) => promoteNodeParamToGraphParam(current, registryFor(current), nodeId, paramName, scope).text,
  };
}

// ---- Wave 16: エッジ空白ドロップからのノード追加＆自動配線 ----

/** 指定ノードの出力から新しいノードを追加して自動接続する（1 回の Undo）。 */
export function addNodeConnectedOp(
  type: string,
  sourceId: string,
  inputName: string,
  position?: readonly [number, number],
  scope?: EditScope,
  onCreated?: (id: string) => void,
): EditOp {
  return {
    label: `${type} を追加して接続`,
    apply: (current) => {
      const reg = registryFor(current);
      const added = addNode(current, reg, type, {}, scope);
      let next = connectInput(added.text, registryFor(added.text), added.id, inputName, sourceId, scope);
      if (position) next = setLayout(next, { [added.id]: position }, scope);
      onCreated?.(added.id);
      return next;
    },
  };
}

// ---- Wave 17: ノード種別差し替え＆静的リントからの一括 $param 昇格 ----

/** 既存ノードの ID・位置・下流配線を保ったまま別ノード種別へ差し替える（1 回の Undo）。 */
export function replaceNodeTypeOp(nodeId: string, newType: string, scope?: EditScope): EditOp {
  return {
    label: `${nodeId} を ${newType} へ差し替え`,
    node: nodeId,
    apply: (current) => replaceNodeType(current, registryFor(current), nodeId, newType, scope),
  };
}

/** グラフ内の直書き色・主要数値・シードをまとめてトップレベル `params` へ昇格する（1 回の Undo）。 */
export function parametrizeGraphOp(): EditOp {
  return {
    label: "主要パラメータを $params へ自動昇格",
    apply: (current) => parametrizeGraph(current, registryFor(current)).text,
  };
}

// ---- Wave 18: 画風チェンジャー（mutate-style）＆ GUI レイヤー合成（compose） ----

/** 現在のグラフ出力直前に画風変換チェーンを組み込む（1 回の Undo）。 */
export function mutateStyleOp(style: StylePresetName): EditOp {
  const def = STYLE_PRESETS[style];
  return {
    label: `画風変換「${def.label}」`,
    apply: (current) => mutateStyleGraphText(current, registryFor(current), style).text,
  };
}

/** 現在のグラフと別のグラフ（プリセットまたは同フォルダ別ファイル）をレイヤー合成する（1 回の Undo）。 */
export function composeGraphOp(
  currentName: string,
  otherName: string,
  otherText: string,
  options: ComposeOptions & { delay?: number } = {},
): EditOp {
  const { delay = 0, ...composeOptions } = options;
  return {
    label: `「${otherName}」をレイヤー合成`,
    apply: (current) =>
      composeGraphs(
        [
          { name: currentName.replace(/\.fx\.json$/, "") || "base", text: current, delay: 0 },
          { name: otherName.replace(/\.fx\.json$/, "") || "layer", text: otherText, delay },
        ],
        registryFor(current),
        composeOptions,
      ).text,
  };
}
