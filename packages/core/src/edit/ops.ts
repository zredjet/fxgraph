// グラフファイルへの編集の操作。どれも「ファイルの文字列を受け取り、書き換えた文字列を返す」純粋な関数。
//
// GUI は、スライダーを動かす、線をつなぐ、ノードを足す、といった操作を、ここの関数の呼び出しに置き換える。
// 変えた値の文字だけを置き換えるので、変えていない行は 1 バイトも変わらない（SPEC 14.1）。
// 操作の結果が検証を通るとは限らない（必須の入力がまだつながっていないノードなど）。検証は validateText で別に行う。

import type { Registry } from "../graph/compile";
import type { JsonValue } from "../graph/types";
import type { NodeDef } from "../nodes/define";
import { findMember, parseCst, valueOf, type CstMember, type CstNode, type CstObject } from "./cst";
import { formatValue, insertMember, patchValue, removeMember, replaceValue } from "./patch";

export type EditErrorCode =
  /** ファイルが JSON として読めない、または、操作に要る部分（nodes など）がない。 */
  | "E_EDIT_FILE"
  /** 操作の対象（ノード、キー、params）がない、または、その操作では変えられない。 */
  | "E_EDIT_TARGET"
  /** 名前が規則に合わない、または、すでに使われている。 */
  | "E_EDIT_NAME"
  /** つなぐと循環になる。 */
  | "E_EDIT_CYCLE";

export class EditError extends Error {
  constructor(
    readonly code: EditErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EditError";
  }
}

const NAME = /^[a-z][a-zA-Z0-9_]*$/;
const TOP_ORDER = ["version", "description", "canvas", "params", "nodes", "layout"];
const CANVAS_ORDER = ["size", "frames", "fps", "loop"];
const PARAM_ORDER = ["type", "value", "min", "max", "label"];

function root(text: string): CstObject {
  const cst = parseCst(text);
  if (cst?.kind !== "object") throw new EditError("E_EDIT_FILE", "ファイルが JSON のオブジェクトとして読めません。");
  return cst;
}

function section(text: string, key: string): CstObject | undefined {
  const value = findMember(root(text), key)?.value;
  return value?.kind === "object" ? value : undefined;
}

function nodes(text: string): CstObject {
  const value = section(text, "nodes");
  if (!value) throw new EditError("E_EDIT_FILE", '"nodes" がありません。');
  return value;
}

function nodeMember(text: string, id: string): CstMember & { value: CstObject } {
  const member = findMember(nodes(text), id);
  if (member?.value.kind !== "object") throw new EditError("E_EDIT_TARGET", `ノード "${id}" がありません。`);
  return member as CstMember & { value: CstObject };
}

function stringAt(text: string, node: CstNode | undefined): string | undefined {
  return node?.kind === "string" ? (valueOf(text, node) as string) : undefined;
}

function defOf(text: string, registry: Registry, node: CstObject): NodeDef | undefined {
  const type = stringAt(text, findMember(node, "type")?.value);
  return type === undefined ? undefined : registry.get(type);
}

function isOutputType(type: string | undefined): boolean {
  return type !== undefined && type.startsWith("output.");
}

/** 並び順の決まっているキーを足す位置。order にないキーは、最後のキーの直前に置く。 */
function insertIndex(object: CstObject, order: readonly string[], key: string): number {
  const rank = (name: string): number => {
    const index = order.indexOf(name);
    return index < 0 ? order.length - 1.5 : index;
  };
  const mine = rank(key);
  const index = object.members.findIndex((member) => rank(member.key) > mine);
  return index < 0 ? object.members.length : index;
}

/** ノードの中のキーの順序（SPEC 14.1）。type、入力、パラメータ、comment。 */
function nodeKeyOrder(def: NodeDef | undefined): string[] {
  return ["type", ...Object.keys(def?.inputs ?? {}), ...Object.keys(def?.params ?? {}), "comment"];
}

function setMember(text: string, object: CstObject, order: readonly string[], key: string, value: JsonValue | undefined): string {
  const index = object.members.findLastIndex((member) => member.key === key);
  if (value === undefined) return index < 0 ? text : removeMember(text, object, index);
  if (index >= 0) return patchValue(text, object.members[index]!.value, value);
  return insertMember(text, object, key, value, { index: insertIndex(object, order, key) });
}

/** 位置の大きいほうから順に置き換える（前の置き換えで、後ろの位置がずれないように）。 */
function applyEdits(text: string, edits: { start: number; end: number; insert: string }[]): string {
  let result = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.insert + result.slice(edit.end);
  }
  return result;
}

// ---- ノード -------------------------------------------------------------------------------------

/**
 * ノードの入力、パラメータ、comment を書く。value が undefined なら、そのキーを消す（既定値に戻す）。
 * 新しく書くキーは、type、入力、パラメータ、comment の順になる位置に足す。
 */
export function setNodeValue(text: string, registry: Registry, nodeId: string, key: string, value: JsonValue | undefined): string {
  const node = nodeMember(text, nodeId).value;
  if (key === "type") throw new EditError("E_EDIT_TARGET", "ノードの type は変えられません。ノードを足し直してください。");
  const def = defOf(text, registry, node);
  const known = key === "comment" || def === undefined || Object.hasOwn(def.inputs, key) || Object.hasOwn(def.params, key);
  if (!known && value !== undefined) {
    throw new EditError("E_EDIT_TARGET", `${def!.type} に "${key}" というキーはありません。`);
  }
  return setMember(text, node, nodeKeyOrder(def), key, value);
}

/** nodeId が、from の上流（入力をたどった先）にあるか。 */
function dependsOn(text: string, registry: Registry, from: string, nodeId: string): boolean {
  const all = nodes(text);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === nodeId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = findMember(all, id)?.value;
    if (node?.kind !== "object") continue;
    const def = defOf(text, registry, node);
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = stringAt(text, findMember(node, input)?.value);
      if (source !== undefined) stack.push(source);
    }
  }
  return false;
}

/** 入力をつなぐ。sourceId が null なら、つなぎを外す。 */
export function connectInput(text: string, registry: Registry, nodeId: string, input: string, sourceId: string | null): string {
  const node = nodeMember(text, nodeId).value;
  const def = defOf(text, registry, node);
  if (!def || !Object.hasOwn(def.inputs, input)) {
    throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" に "${input}" という入力はありません。`);
  }
  if (sourceId === null) return setMember(text, node, nodeKeyOrder(def), input, undefined);
  const source = nodeMember(text, sourceId).value;
  if (isOutputType(stringAt(text, findMember(source, "type")?.value))) {
    throw new EditError("E_EDIT_TARGET", `"${sourceId}" は出力ノードなので、ほかのノードの入力にはつなげません。`);
  }
  if (dependsOn(text, registry, sourceId, nodeId)) {
    throw new EditError("E_EDIT_CYCLE", `"${sourceId}" を "${nodeId}" の ${input} につなぐと、循環になります。`);
  }
  return setMember(text, node, nodeKeyOrder(def), input, sourceId);
}

function checkNewName(kind: string, name: string, used: CstObject | undefined): void {
  if (!NAME.test(name)) {
    throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  }
  if (findMember(used, name)) throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は、すでに使われています。`);
}

/** 種類の名前から、まだ使われていないノード ID を作る（shape.ring なら ring、ring2、ring3…）。 */
function freshNodeId(type: string, used: CstObject): string {
  const base = type.slice(type.indexOf(".") + 1);
  if (!findMember(used, base)) return base;
  for (let n = 2; ; n++) {
    if (!findMember(used, `${base}${n}`)) return `${base}${n}`;
  }
}

export interface AddNodeOptions {
  /** ノード ID。省略すると、種類の名前から作る。 */
  id?: string;
  /** はじめから書いておく入力とパラメータ。 */
  values?: Record<string, JsonValue>;
}

/** ノードを足す。出力ノードより前（出力ノードがなければ末尾）に置く。 */
export function addNode(text: string, registry: Registry, type: string, options: AddNodeOptions = {}): { text: string; id: string } {
  const def = registry.get(type);
  if (!def) throw new EditError("E_EDIT_TARGET", `"${type}" という種類のノードはありません。`);
  const all = nodes(text);
  const id = options.id ?? freshNodeId(type, all);
  if (options.id !== undefined) checkNewName("ノード", id, all);

  const values = options.values ?? {};
  const order = nodeKeyOrder(def);
  for (const key of Object.keys(values)) {
    if (key === "type" || !order.includes(key)) throw new EditError("E_EDIT_TARGET", `${type} に "${key}" というキーはありません。`);
  }
  const node: Record<string, JsonValue> = { type };
  for (const key of order) {
    if (key !== "type" && Object.hasOwn(values, key)) node[key] = values[key]!;
  }

  let index = all.members.length;
  if (!isOutputType(type)) {
    const firstOutput = all.members.findIndex(
      (member) => member.value.kind === "object" && isOutputType(stringAt(text, findMember(member.value, "type")?.value)),
    );
    if (firstOutput >= 0) index = firstOutput;
  }
  return { text: insertMember(text, all, id, node, { index, multiline: true }), id };
}

/** ノードを消す。そのノードにつないでいた入力と、layout の位置も消す。 */
export function removeNode(text: string, registry: Registry, nodeId: string): string {
  const all = nodes(text);
  const index = all.members.findLastIndex((member) => member.key === nodeId);
  if (index < 0) throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" がありません。`);
  let result = removeMember(text, all, index);

  // このノードを入力にしていた所を外す。1 つ外すたびに位置がずれるので、読み直す。
  for (;;) {
    let changed = false;
    for (const member of nodes(result).members) {
      if (member.value.kind !== "object") continue;
      const def = defOf(result, registry, member.value);
      const input = Object.keys(def?.inputs ?? {}).find((name) => stringAt(result, findMember(member.value, name)?.value) === nodeId);
      if (input === undefined) continue;
      result = setMember(result, member.value, [], input, undefined);
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return removeLayoutEntry(result, nodeId);
}

/** ノード ID を変える。そのノードを入力にしている所と、layout のキーも変える。 */
export function renameNode(text: string, registry: Registry, oldId: string, newId: string): string {
  if (oldId === newId) return text;
  const all = nodes(text);
  const target = nodeMember(text, oldId);
  checkNewName("ノード", newId, all);

  const edits = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newId) }];
  for (const member of all.members) {
    if (member.value.kind !== "object") continue;
    const def = defOf(text, registry, member.value);
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      if (source && stringAt(text, source) === oldId) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(newId) });
    }
  }
  const position = findMember(section(text, "layout"), oldId);
  if (position) edits.push({ start: position.keyStart, end: position.keyEnd, insert: JSON.stringify(newId) });
  return applyEdits(text, edits);
}

// ---- params -------------------------------------------------------------------------------------

function paramMember(text: string, name: string): CstMember {
  const member = findMember(section(text, "params"), name);
  if (!member) throw new EditError("E_EDIT_TARGET", `params に "${name}" がありません。`);
  return member;
}

/** params の値を変える。長い書き方（type と value を持つ）なら、value だけを変える。 */
export function setGraphParamValue(text: string, name: string, value: JsonValue): string {
  const member = paramMember(text, name);
  if (member.value.kind !== "object") return patchValue(text, member.value, value);
  return setMember(text, member.value, PARAM_ORDER, "value", value);
}

/** params に 1 つ足す。definition は、値だけの短い書き方か、type と value を持つ長い書き方。 */
export function addGraphParam(text: string, name: string, definition: JsonValue): string {
  let result = text;
  if (!section(result, "params")) {
    const top = root(result);
    if (findMember(top, "params")) throw new EditError("E_EDIT_FILE", '"params" がオブジェクトではありません。');
    result = insertMember(result, top, "params", {}, { index: insertIndex(top, TOP_ORDER, "params"), multiline: true });
  }
  const params = section(result, "params")!;
  checkNewName("params ", name, params);
  return insertMember(result, params, name, definition, { multiline: true });
}

/** params から 1 つ消す。参照している式は直さない（検証でエラーになる）。空になった params は消す。 */
export function removeGraphParam(text: string, name: string): string {
  const params = section(text, "params");
  const index = params?.members.findLastIndex((member) => member.key === name) ?? -1;
  if (!params || index < 0) throw new EditError("E_EDIT_TARGET", `params に "${name}" がありません。`);
  if (params.members.length > 1) return removeMember(text, params, index);
  const top = root(text);
  return removeMember(
    text,
    top,
    top.members.findLastIndex((member) => member.key === "params"),
  );
}

/** params の設定のうち、GUI 用のもの。 */
export interface GraphParamMeta {
  label?: string;
  min?: number;
  max?: number;
}

/**
 * params の label、min、max を書く。meta にないキーは消す。
 * 値だけの短い書き方に設定を足すときは、type と value を持つ長い書き方に直す（型は値から決まる。SPEC 2.3）。
 */
export function setGraphParamMeta(text: string, name: string, meta: GraphParamMeta): string {
  const keys = ["min", "max", "label"] as const;
  const member = paramMember(text, name);
  if (member.value.kind !== "object") {
    if (keys.every((key) => meta[key] === undefined)) return text;
    const value = valueOf(text, member.value) as JsonValue;
    const type = typeof value === "number" ? "number" : typeof value === "boolean" ? "bool" : Array.isArray(value) ? "vec2" : "color";
    const definition: Record<string, JsonValue> = { type, value };
    for (const key of keys) if (meta[key] !== undefined) definition[key] = meta[key]!;
    return replaceValue(text, member.value, definition);
  }
  let result = text;
  for (const key of keys) {
    // 1 つ書くたびに位置がずれるので、読み直す。
    const current = paramMember(result, name).value as CstObject;
    result = setMember(result, current, PARAM_ORDER, key, meta[key]);
  }
  return result;
}

/**
 * params の参照（"$名前" と、式の中の $名前）を、今の値に置き換える。params そのものは残す。
 * params を消す前に呼ぶと、消した後も、グラフは同じ絵になる。
 */
export function inlineGraphParam(text: string, name: string): string {
  const member = paramMember(text, name);
  const valueNode = member.value.kind === "object" ? findMember(member.value, "value")?.value : member.value;
  if (!valueNode) throw new EditError("E_EDIT_TARGET", `params の "${name}" に value がありません。`);
  const value = valueOf(text, valueNode) as JsonValue;
  // 式の中に書くときの形。数値は、負のときだけかっこで囲む。色は、色の式の中にそのまま書ける。
  const inExpr = typeof value === "number" ? (value < 0 ? `(${value})` : String(value)) : typeof value === "string" ? value : null;

  const whole = "$" + name;
  const reference = new RegExp("\\$" + name + "(?![a-zA-Z0-9_])", "g");
  const strings: CstNode[] = [];
  collectStrings(nodes(text), strings);
  const edits: { start: number; end: number; insert: string }[] = [];
  for (const node of strings) {
    const before = valueOf(text, node) as string;
    if (before === whole) {
      edits.push({ start: node.start, end: node.end, insert: formatValue(value) });
    } else if (inExpr !== null) {
      const after = before.replace(reference, () => inExpr);
      if (after !== before) edits.push({ start: node.start, end: node.end, insert: JSON.stringify(after) });
    }
  }
  return applyEdits(text, edits);
}

/** nodes の中の文字列の値を、すべて集める。type と comment の値は除く。 */
function collectStrings(node: CstNode, out: CstNode[]): void {
  if (node.kind === "string") out.push(node);
  else if (node.kind === "array") for (const item of node.items) collectStrings(item, out);
  else if (node.kind === "object") {
    for (const member of node.members) {
      if (member.key !== "type" && member.key !== "comment") collectStrings(member.value, out);
    }
  }
}

/** params の名前を変える。ノードの中の参照（"$名前" と、式の中の $名前）も変える。 */
export function renameGraphParam(text: string, oldName: string, newName: string): string {
  if (oldName === newName) return text;
  const target = paramMember(text, oldName);
  checkNewName("params ", newName, section(text, "params"));

  const edits = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newName) }];
  const reference = new RegExp(`\\$${oldName}(?![a-zA-Z0-9_])`, "g");
  const strings: CstNode[] = [];
  collectStrings(nodes(text), strings);
  for (const node of strings) {
    const before = valueOf(text, node) as string;
    const after = before.replace(reference, `$${newName}`);
    if (after !== before) edits.push({ start: node.start, end: node.end, insert: JSON.stringify(after) });
  }
  return applyEdits(text, edits);
}

// ---- canvas、description ------------------------------------------------------------------------

/** canvas の値を変える。value が undefined なら、そのキーを消す（fps と loop は既定値に戻る）。 */
export function setCanvasValue(text: string, key: string, value: JsonValue | undefined): string {
  if (!CANVAS_ORDER.includes(key)) throw new EditError("E_EDIT_TARGET", `canvas に "${key}" というキーはありません。`);
  const canvas = section(text, "canvas");
  if (!canvas) throw new EditError("E_EDIT_FILE", '"canvas" がありません。');
  return setMember(text, canvas, CANVAS_ORDER, key, value);
}

/** description を変える。value が undefined なら消す。 */
export function setDescription(text: string, value: string | undefined): string {
  return setMember(text, root(text), TOP_ORDER, "description", value);
}

// ---- layout -------------------------------------------------------------------------------------

/** ノードの位置を書く。位置は整数に丸める。layout がなければ、ファイルの末尾に作る。 */
export function setLayout(text: string, positions: Readonly<Record<string, readonly [number, number]>>): string {
  let result = text;
  for (const [id, [x, y]] of Object.entries(positions)) {
    if (!section(result, "layout")) {
      const top = root(result);
      if (findMember(top, "layout")) throw new EditError("E_EDIT_FILE", '"layout" がオブジェクトではありません。');
      result = insertMember(result, top, "layout", {}, { index: insertIndex(top, TOP_ORDER, "layout"), multiline: true });
    }
    const layout = section(result, "layout")!;
    const position: JsonValue = [Math.round(x), Math.round(y)];
    const index = layout.members.findLastIndex((member) => member.key === id);
    result = index >= 0 ? replaceValue(result, layout.members[index]!.value, position) : insertMember(result, layout, id, position, { multiline: true });
  }
  return result;
}

function removeLayoutEntry(text: string, nodeId: string): string {
  const layout = section(text, "layout");
  const index = layout?.members.findLastIndex((member) => member.key === nodeId) ?? -1;
  if (!layout || index < 0) return text;
  if (layout.members.length > 1) return removeMember(text, layout, index);
  return clearLayout(text);
}

/** layout を消す（全ノードを自動配置に戻す）。 */
export function clearLayout(text: string): string {
  const top = root(text);
  const index = top.members.findLastIndex((member) => member.key === "layout");
  return index < 0 ? text : removeMember(text, top, index);
}
