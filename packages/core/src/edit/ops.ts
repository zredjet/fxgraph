// グラフファイルへの編集の操作。どれも「ファイルの文字列を受け取り、書き換えた文字列を返す」純粋な関数。
//
// GUI は、スライダーを動かす、線をつなぐ、ノードを追加する、といった操作を、ここの関数の呼び出しに置き換える。
// 変えた値の文字だけを置き換えるので、変えていない行は 1 バイトも変わらない（SPEC 14.1）。
// 操作の結果が検証を通るとは限らない（必須の入力がまだつながっていないノードなど）。検証は validateText で別に行う。

import type { Registry } from "../graph/compile";
import type { JsonObject, JsonValue } from "../graph/types";
import type { NodeDef } from "../nodes/define";
import { findMember, parseCst, valueOf, type CstArray, type CstMember, type CstNode, type CstObject } from "./cst";
import { appendItem, formatValue, insertMember, insertRawMember, lineIndent, patchValue, removeItem, removeMember, renameKey, replaceValue } from "./patch";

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
const VARIANT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const TOP_ORDER = ["version", "description", "canvas", "params", "variants", "events", "clips", "parts", "nodes", "groups", "layout"];
const CANVAS_ORDER = ["size", "refSize", "frames", "fps", "loop", "anchor", "frameDurations"];
const PARAM_ORDER = ["type", "value", "min", "max", "options", "label"];
const PART_ORDER = ["label", "comment", "inputs", "params", "nodes", "out", "outputs", "groups", "layout"];
/** 部品を使うノードの種類の、先頭（SPEC 2.6）。 */
const PART_PREFIX = "part.";
/** 部品の入力と調整値に、使えない名前。部品を使うノードのキーと、重複する（SPEC 2.6）。 */
const RESERVED = ["type", "comment", "disabled"];

/**
 * 書き換える場所。part を渡すと、その部品（SPEC 2.6）の中のノードと位置。渡さなければ、グラフのノードと位置。
 * 部品の中では、部品の入力の名前も、つなぐ元になる。出力ノードと、部品を使うノードは、置けない。
 */
export interface EditScope {
  part?: string;
}

function root(text: string): CstObject {
  const cst = parseCst(text);
  if (cst?.kind !== "object") throw new EditError("E_EDIT_FILE", "ファイルが JSON のオブジェクトとして読めません。");
  return cst;
}

function section(text: string, key: string): CstObject | undefined {
  const value = findMember(root(text), key)?.value;
  return value?.kind === "object" ? value : undefined;
}

function objectIn(parent: CstObject | undefined, key: string): CstObject | undefined {
  const value = findMember(parent, key)?.value;
  return value?.kind === "object" ? value : undefined;
}

function partObject(text: string, name: string): CstObject {
  const value = objectIn(section(text, "parts"), name);
  if (!value) throw new EditError("E_EDIT_TARGET", `部品 "${name}" がありません。`);
  return value;
}

/** 書き換える場所の、いちばん外のオブジェクト。グラフなら、ファイルの直下。部品なら、その部品。 */
function container(text: string, scope?: EditScope): CstObject {
  return scope?.part !== undefined ? partObject(text, scope.part) : root(text);
}

function nodes(text: string, scope?: EditScope): CstObject {
  const value = objectIn(container(text, scope), "nodes");
  if (!value) throw new EditError("E_EDIT_FILE", '"nodes" がありません。');
  return value;
}

function nodeMember(text: string, id: string, scope?: EditScope): CstMember & { value: CstObject } {
  const member = findMember(nodes(text, scope), id);
  if (member?.value.kind !== "object") throw new EditError("E_EDIT_TARGET", `ノード "${id}" がありません。`);
  return member as CstMember & { value: CstObject };
}

/** 部品の入力の名前。items は、名前と同じ並びの、配列の要素。 */
function partInputs(text: string, part: string): { array: CstArray | undefined; names: string[]; items: CstNode[] } {
  const value = findMember(partObject(text, part), "inputs")?.value;
  if (value?.kind !== "array") return { array: undefined, names: [], items: [] };
  const items = value.items.filter((item) => item.kind === "string");
  return { array: value, names: items.map((item) => valueOf(text, item) as string), items };
}

/** 部品の中で、つなぐ元にできる、部品の入力の名前。グラフでは、ない。 */
function scopeInputs(text: string, scope?: EditScope): string[] {
  return scope?.part !== undefined ? partInputs(text, scope.part).names : [];
}

/** 部品の中で、ノードの ID に使えない名前（部品の入力の名前と、別のノードを指す出力の名前。SPEC 2.6）。グラフでは、ない。 */
function reservedIds(text: string, scope?: EditScope): string[] {
  if (scope?.part === undefined) return [];
  const outputs = objectIn(partObject(text, scope.part), "outputs")?.members.filter((member) => stringAt(text, member.value) !== member.key) ?? [];
  return [...scopeInputs(text, scope), ...outputs.map((member) => member.key)];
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

/** 並び順の決まっているキーを追加する位置。order にないキーは、最後のキーの直前に置く。 */
function insertIndex(object: CstObject, order: readonly string[], key: string): number {
  const rank = (name: string): number => {
    const index = order.indexOf(name);
    return index < 0 ? order.length - 1.5 : index;
  };
  const mine = rank(key);
  const index = object.members.findIndex((member) => rank(member.key) > mine);
  return index < 0 ? object.members.length : index;
}

/** ノードの中のキーの順序（SPEC 14.1）。type、入力、パラメータ、disabled、comment。 */
function nodeKeyOrder(def: NodeDef | undefined): string[] {
  return ["type", ...Object.keys(def?.inputs ?? {}), ...Object.keys(def?.params ?? {}), "disabled", "comment"];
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
 * 新しく書くキーは、type、入力、パラメータ、comment の順になる位置に追加する。
 */
export function setNodeValue(text: string, registry: Registry, nodeId: string, key: string, value: JsonValue | undefined, scope?: EditScope): string {
  const node = nodeMember(text, nodeId, scope).value;
  if (key === "type") throw new EditError("E_EDIT_TARGET", "ノードの type は変えられません。ノードを追加し直してください。");
  const def = defOf(text, registry, node);
  const canDisable = def === undefined || def.impl.kind !== "output";
  const known = key === "comment" || (key === "disabled" && canDisable) || def === undefined || Object.hasOwn(def.inputs, key) || Object.hasOwn(def.params, key);
  if (!known && value !== undefined) {
    throw new EditError("E_EDIT_TARGET", `${def!.type} に "${key}" というキーはありません。`);
  }
  const normalized = key === "disabled" && value === false ? undefined : value;
  return setMember(text, node, nodeKeyOrder(def), key, normalized);
}

/** nodeId が、from の上流（入力をたどった先）にあるか。 */
function dependsOn(text: string, registry: Registry, from: string, nodeId: string, scope?: EditScope): boolean {
  const all = nodes(text, scope);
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

/** 入力をつなぐ。sourceId が null なら、つなぎを外す。部品の中では、sourceId に、部品の入力の名前も書ける。 */
export function connectInput(text: string, registry: Registry, nodeId: string, input: string, sourceId: string | null, scope?: EditScope): string {
  const node = nodeMember(text, nodeId, scope).value;
  const def = defOf(text, registry, node);
  if (!def || !Object.hasOwn(def.inputs, input)) {
    throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" に "${input}" という入力はありません。`);
  }
  if (sourceId === null) return setMember(text, node, nodeKeyOrder(def), input, undefined);
  // 部品の入力は、つなぐ元にしかならない。循環にはならない。
  if (scopeInputs(text, scope).includes(sourceId)) return setMember(text, node, nodeKeyOrder(def), input, sourceId);
  const baseSourceId = sourceId.includes(".") ? sourceId.slice(0, sourceId.indexOf(".")) : sourceId;
  const source = nodeMember(text, baseSourceId, scope).value;
  if (isOutputType(stringAt(text, findMember(source, "type")?.value))) {
    throw new EditError("E_EDIT_TARGET", `"${sourceId}" は出力ノードなので、ほかのノードの入力にはつなげません。`);
  }
  if (dependsOn(text, registry, baseSourceId, nodeId, scope)) {
    throw new EditError("E_EDIT_CYCLE", `"${sourceId}" を "${nodeId}" の ${input} につなぐと、循環になります。`);
  }
  return setMember(text, node, nodeKeyOrder(def), input, sourceId);
}

function checkNewName(kind: string, name: string, used: CstObject | undefined, reserved: readonly string[] = []): void {
  if (!NAME.test(name)) {
    throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  }
  if (findMember(used, name) || reserved.includes(name)) throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は、すでに使われています。`);
}

/** 種類の名前から、まだ使われていないノード ID を作る（shape.ring なら ring、ring2、ring3…）。reserved は、ほかに使えない名前。 */
function freshNodeId(type: string, used: CstObject, reserved: readonly string[] = []): string {
  const base = type.slice(type.indexOf(".") + 1);
  const taken = (id: string): boolean => findMember(used, id) !== undefined || reserved.includes(id);
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    if (!taken(`${base}${n}`)) return `${base}${n}`;
  }
}

export interface AddNodeOptions {
  /** ノード ID。省略すると、種類の名前から作る。 */
  id?: string;
  /** はじめから書いておく入力とパラメータ。 */
  values?: Record<string, JsonValue>;
}

/** ノードを追加する。出力ノードより前（出力ノードがなければ末尾）に置く。部品の中には、出力ノードと、部品を使うノードは追加できない。 */
export function addNode(text: string, registry: Registry, type: string, options: AddNodeOptions = {}, scope?: EditScope): { text: string; id: string } {
  const def = registry.get(type);
  if (!def) throw new EditError("E_EDIT_TARGET", `"${type}" という種類のノードはありません。`);
  if (scope?.part !== undefined && isOutputType(type)) {
    throw new EditError("E_EDIT_TARGET", "部品の中に、出力ノードは置けません。");
  }
  if (scope?.part !== undefined && type === `${PART_PREFIX}${scope.part}`) {
    throw new EditError("E_EDIT_CYCLE", `部品 "${scope.part}" の中に自分自身は置けません。`);
  }
  const all = nodes(text, scope);
  const reserved = reservedIds(text, scope);
  const id = options.id ?? freshNodeId(type, all, reserved);
  if (options.id !== undefined) checkNewName("ノード", id, all, reserved);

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
export function removeNode(text: string, registry: Registry, nodeId: string, scope?: EditScope): string {
  const all = nodes(text, scope);
  const index = all.members.findLastIndex((member) => member.key === nodeId);
  if (index < 0) throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" がありません。`);
  let result = removeMember(text, all, index);

  // このノードを入力にしていた箇所を外す。1 つ外すたびに位置がずれるので、読み直す。
  for (;;) {
    let changed = false;
    for (const member of nodes(result, scope).members) {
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
  return removeLayoutEntry(result, nodeId, scope);
}

/** ノード ID を変える。そのノードを入力にしている箇所と、layout のキーも変える。部品の中では、部品の出力（out）も変える。 */
export function renameNode(text: string, registry: Registry, oldId: string, newId: string, scope?: EditScope): string {
  if (oldId === newId) return text;
  const all = nodes(text, scope);
  const target = nodeMember(text, oldId, scope);
  checkNewName("ノード", newId, all, reservedIds(text, scope));

  const edits = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newId) }];
  for (const member of all.members) {
    if (member.value.kind !== "object") continue;
    const def = defOf(text, registry, member.value);
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      if (source && stringAt(text, source) === oldId) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(newId) });
    }
  }
  const top = container(text, scope);
  if (scope?.part !== undefined) {
    const out = findMember(top, "out")?.value;
    if (out && stringAt(text, out) === oldId) edits.push({ start: out.start, end: out.end, insert: JSON.stringify(newId) });
  }
  const position = findMember(objectIn(top, "layout"), oldId);
  if (position) edits.push({ start: position.keyStart, end: position.keyEnd, insert: JSON.stringify(newId) });
  return applyEdits(text, edits);
}

/**
 * 選んだノードを複製する。複数ノードをまとめて複製すると、選択内の配線は複製先どうしにつなぎ替え、
 * 外の上流ノードからの配線は元のまま引き継ぐ。出力ノードは複製できない。
 */
export function duplicateNodes(text: string, registry: Registry, nodeIds: readonly string[], scope?: EditScope): { text: string; ids: string[] } {
  const unique = [...new Set(nodeIds)];
  if (unique.length === 0) throw new EditError("E_EDIT_TARGET", "複製するノードを選んでください。");
  const all = nodes(text, scope);
  const selected = new Set(unique);
  for (const id of unique) {
    const member = nodeMember(text, id, scope);
    const type = stringAt(text, findMember(member.value, "type")?.value);
    if (isOutputType(type)) throw new EditError("E_EDIT_TARGET", `出力ノード（${id}）は複製できません。`);
  }
  const ordered = all.members.filter((member): member is CstMember & { value: CstObject } => selected.has(member.key) && member.value.kind === "object");

  const taken = new Set<string>([...all.members.map((member) => member.key), ...reservedIds(text, scope)]);
  const idMap = new Map<string, string>();
  for (const member of ordered) {
    const base = member.key.replace(/\d+$/, "") || member.key;
    let id = "";
    for (let n = 2; ; n++) {
      const candidate = `${base}${n}`;
      if (!taken.has(candidate)) {
        id = candidate;
        break;
      }
    }
    taken.add(id);
    idMap.set(member.key, id);
  }

  const built = ordered.map((member) => {
    const def = defOf(text, registry, member.value);
    const edits: Edit[] = [];
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      const sourceId = stringAt(text, source);
      const mapped = sourceId === undefined ? undefined : idMap.get(sourceId);
      if (source && mapped !== undefined) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(mapped) });
    }
    return {
      oldId: member.key,
      id: idMap.get(member.key)!,
      raw: sliceWithEdits(text, member.value.start, member.value.end, edits),
      indent: lineIndent(text, member.keyStart),
    };
  });

  // 最後の複製元の直後に置く。ただし出力ノードより前に収める。
  const lastSelectedIndex = all.members.reduce((last, member, index) => (selected.has(member.key) ? index : last), -1);
  const firstOutput = all.members.findIndex(
    (member) => member.value.kind === "object" && isOutputType(stringAt(text, findMember(member.value, "type")?.value)),
  );
  let index = lastSelectedIndex + 1;
  if (firstOutput >= 0 && index > firstOutput) index = firstOutput;

  let result = text;
  for (const entry of built) {
    result = insertRawMember(result, nodes(result, scope), entry.id, entry.raw, entry.indent, { index, multiline: true });
    index++;
  }

  // 元のノードに位置（layout）が書いてあれば、少しずらして置く。
  const layout = objectIn(container(text, scope), "layout");
  const positions: Record<string, [number, number]> = {};
  for (const entry of built) {
    const posNode = findMember(layout, entry.oldId)?.value;
    const value = posNode ? valueOf(text, posNode) : undefined;
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") {
      positions[entry.id] = [value[0] + 32, value[1] + 32];
    }
  }
  if (Object.keys(positions).length > 0) result = setLayout(result, positions, scope);
  return { text: result, ids: built.map((entry) => entry.id) };
}

/**
 * つながっている線（targetId の inputName）の間に、新しいノードを 1 つ挟む。
 * 元の接続元 → 新しいノードの主入力（in または先頭の入力） → targetId.inputName の順に張り替える。
 */
export function insertNodeOnEdge(
  text: string,
  registry: Registry,
  targetId: string,
  inputName: string,
  type: string,
  scope?: EditScope,
): { text: string; id: string } {
  const target = nodeMember(text, targetId, scope).value;
  const targetDef = defOf(text, registry, target);
  if (!targetDef || !Object.hasOwn(targetDef.inputs, inputName)) {
    throw new EditError("E_EDIT_TARGET", `ノード "${targetId}" に "${inputName}" という入力はありません。`);
  }
  const sourceId = stringAt(text, findMember(target, inputName)?.value);
  if (sourceId === undefined) {
    throw new EditError("E_EDIT_TARGET", `ノード "${targetId}" の "${inputName}" には線がつながっていません。`);
  }
  const newDef = registry.get(type);
  if (!newDef) throw new EditError("E_EDIT_TARGET", `"${type}" という種類のノードはありません。`);
  if (isOutputType(type)) throw new EditError("E_EDIT_TARGET", "出力ノードは線の間に挟めません。");
  if (scope?.part !== undefined && type.startsWith(PART_PREFIX)) {
    throw new EditError("E_EDIT_TARGET", "部品の中に、部品を使うノードは置けません。");
  }
  const newInput = Object.hasOwn(newDef.inputs, "in") ? "in" : Object.keys(newDef.inputs)[0];
  if (newInput === undefined) {
    throw new EditError("E_EDIT_TARGET", `"${type}" には入力がないため、線の間に挟めません。`);
  }

  // 両端の位置が layout に書かれていれば、中点に置く。
  const layout = objectIn(container(text, scope), "layout");
  const posOf = (id: string): [number, number] | null => {
    const posNode = findMember(layout, id)?.value;
    const value = posNode ? valueOf(text, posNode) : undefined;
    return Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number" ? [value[0], value[1]] : null;
  };
  const sourcePos = posOf(sourceId);
  const targetPos = posOf(targetId);

  const added = addNode(text, registry, type, { values: { [newInput]: sourceId } }, scope);
  let result = connectInput(added.text, registry, targetId, inputName, added.id, scope);
  if (sourcePos && targetPos) {
    result = setLayout(result, { [added.id]: [(sourcePos[0] + targetPos[0]) / 2, (sourcePos[1] + targetPos[1]) / 2] }, scope);
  }
  return { text: result, id: added.id };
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

/** params に 1 つ追加する。definition は、値だけの短い書き方か、type と value を持つ長い書き方。 */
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
  options?: string[];
}

/**
 * params の label、min、max、options を書く。meta にないキーは消す。
 * 値だけの短い書き方に設定を追加するときは、type と value を持つ長い書き方に直す（型は値から決まる。SPEC 2.3）。
 */
export function setGraphParamMeta(text: string, name: string, meta: GraphParamMeta): string {
  return setParamMeta(text, (current) => paramMember(current, name), meta);
}

function setParamMeta(text: string, find: (text: string) => CstMember, meta: GraphParamMeta): string {
  const keys = ["min", "max", "options", "label"] as const;
  const member = find(text);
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
    const current = find(result).value as CstObject;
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
  return applyEdits(text, inlineEdits(text, paramStrings(text, name), name, value));
}

/** 文字列の値の中の `$名前` を、値に置き換える編集。`"$名前"` だけの値は、値そのものにする。式の中の `$名前` は、値の文字にする。 */
function inlineEdits(text: string, strings: readonly CstNode[], name: string, value: JsonValue): { start: number; end: number; insert: string }[] {
  // 式の中に書くときの形。数値は、負のときだけかっこで囲む。色は、色の式の中にそのまま書ける。
  const inExpr = typeof value === "number" ? (value < 0 ? `(${value})` : String(value)) : typeof value === "string" ? value : null;
  const whole = "$" + name;
  const reference = new RegExp("\\$" + name + "(?![a-zA-Z0-9_])", "g");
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
  return edits;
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

/** 部品（SPEC 2.6）の一覧。名前、部品の調整値、中のノード。 */
function partSections(text: string): { name: string; params: CstObject | undefined; nodes: CstObject | undefined }[] {
  const result: { name: string; params: CstObject | undefined; nodes: CstObject | undefined }[] = [];
  for (const member of section(text, "parts")?.members ?? []) {
    if (member.value.kind !== "object") continue;
    const params = findMember(member.value, "params")?.value;
    const inner = findMember(member.value, "nodes")?.value;
    result.push({ name: member.key, params: params?.kind === "object" ? params : undefined, nodes: inner?.kind === "object" ? inner : undefined });
  }
  return result;
}

/**
 * グラフの params の `$名前` を書ける箇所の、文字列の値をすべて集める。グラフのノードと、部品の中のノード（SPEC 2.6）。
 * 部品が、同じ名前の調整値を持つなら、その部品の中の `$名前` は、部品の調整値を指す（グラフの params ではない）ので、除く。
 */
function paramStrings(text: string, name: string): CstNode[] {
  const out: CstNode[] = [];
  collectStrings(nodes(text), out);
  for (const part of partSections(text)) {
    if (part.nodes && !findMember(part.params, name)) collectStrings(part.nodes, out);
  }
  return out;
}

/** params の名前を変える。ノードの中の参照（"$名前" と、式の中の $名前）も変える。部品の中のノードの参照も変える。 */
export function renameGraphParam(text: string, oldName: string, newName: string): string {
  if (oldName === newName) return text;
  const target = paramMember(text, oldName);
  checkNewName("params ", newName, section(text, "params"));

  const edits = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newName) }];
  const reference = new RegExp(`\\$${oldName}(?![a-zA-Z0-9_])`, "g");
  // 部品の中で使っている名前を、その部品の調整値と同じ名前にすると、参照が、部品の調整値を指すようになる（意味が変わる）。拒否する。
  for (const part of partSections(text)) {
    if (!part.nodes || findMember(part.params, oldName) || !findMember(part.params, newName)) continue;
    const inner: CstNode[] = [];
    collectStrings(part.nodes, inner);
    if (inner.some((node) => (valueOf(text, node) as string).search(reference) >= 0)) {
      throw new EditError("E_EDIT_NAME", `params の名前 "${newName}" は、部品 "${part.name}" の調整値の名前です。その部品の中で "$${oldName}" を使っているので、この名前にはできません。`);
    }
  }
  const strings = paramStrings(text, oldName);
  for (const node of strings) {
    const before = valueOf(text, node) as string;
    const after = before.replace(reference, `$${newName}`);
    if (after !== before) edits.push({ start: node.start, end: node.end, insert: JSON.stringify(after) });
  }
  return applyEdits(text, edits);
}

// ---- 部品（SPEC 2.6、14.5） ---------------------------------------------------------------------

type Edit = { start: number; end: number; insert: string };

/** 部品を使っているノードの ID。ファイルの順。 */
export function partUses(text: string, part: string): string[] {
  const type = PART_PREFIX + part;
  return nodes(text).members.flatMap((member) => (member.value.kind === "object" && stringAt(text, findMember(member.value, "type")?.value) === type ? [member.key] : []));
}

/** 部品の label、comment を書く。value が undefined なら、消す。 */
export function setPartMeta(text: string, part: string, key: "label" | "comment", value: string | undefined): string {
  return setMember(text, partObject(text, part), PART_ORDER, key, value);
}

/** 部品の出力にするノード（out）を変える。 */
export function setPartOut(text: string, part: string, nodeId: string): string {
  const object = partObject(text, part);
  if (!findMember(objectIn(object, "nodes"), nodeId)) throw new EditError("E_EDIT_TARGET", `部品 "${part}" の中に、ノード "${nodeId}" がありません。`);
  return setMember(text, object, PART_ORDER, "out", nodeId);
}

function partParams(text: string, part: string): CstObject | undefined {
  return objectIn(partObject(text, part), "params");
}

function partParamMember(text: string, part: string, name: string): CstMember {
  const member = findMember(partParams(text, part), name);
  if (!member) throw new EditError("E_EDIT_TARGET", `部品 "${part}" の調整値に "${name}" がありません。`);
  return member;
}

/** 部品の中のノードの、文字列の値（type と comment を除く）。 */
function partStrings(text: string, part: string): CstNode[] {
  const out: CstNode[] = [];
  const inner = objectIn(partObject(text, part), "nodes");
  if (inner) collectStrings(inner, out);
  return out;
}

function referencesParam(text: string, strings: readonly CstNode[], name: string): boolean {
  const reference = new RegExp(`\\$${name}(?![a-zA-Z0-9_])`);
  return strings.some((node) => reference.test(valueOf(text, node) as string));
}

/** 部品の入力か、調整値に付ける、新しい名前を確認する（SPEC 2.6）。 */
function checkPartName(text: string, part: string, kind: string, name: string): void {
  if (!NAME.test(name)) throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  if (RESERVED.includes(name)) throw new EditError("E_EDIT_NAME", `${kind}の名前に "${name}" は使えません。部品を使うノードのキーと、重複します。`);
  if (findMember(partParams(text, part), name)) throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は、この部品の調整値で、すでに使われています。`);
  if (partInputs(text, part).names.includes(name)) throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は、この部品の入力で、すでに使われています。`);
}

/** 部品の調整値の名前が、中のノードの `$名前`（グラフの params の参照）と、重複しないことを確認する。重複すると、参照の意味が変わる。 */
function checkPartParamName(text: string, part: string, name: string): void {
  checkPartName(text, part, "部品の調整値", name);
  if (referencesParam(text, partStrings(text, part), name)) {
    throw new EditError("E_EDIT_NAME", `部品の中のノードが、グラフの調整値 "$${name}" を使っています。同じ名前の、部品の調整値を作ると、参照の意味が変わります。別の名前にしてください。`);
  }
}

function checkPartInputName(text: string, part: string, name: string): void {
  checkPartName(text, part, "部品の入力", name);
  if (findMember(nodes(text, { part }), name)) throw new EditError("E_EDIT_NAME", `部品の入力の名前 "${name}" は、この部品の中のノードで、すでに使われています。`);
}

/** 部品に、調整値を足す。definition は、値だけの短い書き方か、type と value を持つ長い書き方（値は、既定値）。 */
export function addPartParam(text: string, part: string, name: string, definition: JsonValue): string {
  checkPartParamName(text, part, name);
  let result = text;
  if (!partParams(result, part)) {
    const object = partObject(result, part);
    if (findMember(object, "params")) throw new EditError("E_EDIT_FILE", '部品の "params" がオブジェクトではありません。');
    result = insertMember(result, object, "params", {}, { index: insertIndex(object, PART_ORDER, "params"), multiline: true });
  }
  return insertMember(result, partParams(result, part)!, name, definition, { multiline: true });
}

/** 部品の調整値の、既定値を変える。長い書き方なら value だけを変える。 */
export function setPartParamValue(text: string, part: string, name: string, value: JsonValue): string {
  const member = partParamMember(text, part, name);
  if (member.value.kind !== "object") return patchValue(text, member.value, value);
  return setMember(text, member.value, PARAM_ORDER, "value", value);
}

/** 部品の調整値の label、min、max を書く。meta にないキーは消す（setGraphParamMeta と同じ）。 */
export function setPartParamMeta(text: string, part: string, name: string, meta: GraphParamMeta): string {
  return setParamMeta(text, (current) => partParamMember(current, part, name), meta);
}

/** 部品を使っているノードから、キーを消す（部品の調整値や入力を、消したとき）。 */
function removeUsageKey(text: string, part: string, key: string): string {
  let result = text;
  for (const id of partUses(text, part)) {
    const node = nodeMember(result, id).value;
    if (findMember(node, key)) result = setMember(result, node, [], key, undefined);
  }
  return result;
}

/**
 * 部品の調整値を消す。部品の中で使用箇所は、先に、既定値に置き換える。使っているノードに書いた、そのキーも消す。
 * 空になった params は、キーごと消す。
 */
export function removePartParam(text: string, part: string, name: string): string {
  const member = partParamMember(text, part, name);
  const valueNode = member.value.kind === "object" ? findMember(member.value, "value")?.value : member.value;
  if (!valueNode) throw new EditError("E_EDIT_TARGET", `部品の調整値 "${name}" に value がありません。`);
  const value = valueOf(text, valueNode) as JsonValue;
  let result = applyEdits(text, inlineEdits(text, partStrings(text, part), name, value));
  const params = partParams(result, part)!;
  if (params.members.length > 1) {
    result = removeMember(
      result,
      params,
      params.members.findLastIndex((entry) => entry.key === name),
    );
  } else {
    const object = partObject(result, part);
    result = removeMember(
      result,
      object,
      object.members.findLastIndex((entry) => entry.key === "params"),
    );
  }
  return removeUsageKey(result, part, name);
}

/** 部品の調整値の名前を変える。部品の中の `$名前` と、使っているノードのキーも変える。 */
export function renamePartParam(text: string, part: string, oldName: string, newName: string): string {
  if (oldName === newName) return text;
  const target = partParamMember(text, part, oldName);
  checkPartParamName(text, part, newName);
  const edits: Edit[] = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newName) }];
  const reference = new RegExp(`\\$${oldName}(?![a-zA-Z0-9_])`, "g");
  for (const node of partStrings(text, part)) {
    const before = valueOf(text, node) as string;
    const after = before.replace(reference, `$${newName}`);
    if (after !== before) edits.push({ start: node.start, end: node.end, insert: JSON.stringify(after) });
  }
  for (const id of partUses(text, part)) {
    const key = findMember(nodeMember(text, id).value, oldName);
    if (key) edits.push({ start: key.keyStart, end: key.keyEnd, insert: JSON.stringify(newName) });
  }
  return applyEdits(text, edits);
}

/** 部品に、入力を追加する。使っているノードには、何も書かない（つなぐまでは、その入力がない、という検証エラーになる）。 */
export function addPartInput(text: string, part: string, name: string): string {
  checkPartInputName(text, part, name);
  const object = partObject(text, part);
  const { array } = partInputs(text, part);
  if (array) return appendItem(text, array, name);
  if (findMember(object, "inputs")) throw new EditError("E_EDIT_FILE", '部品の "inputs" が配列ではありません。');
  return insertMember(text, object, "inputs", [name], { index: insertIndex(object, PART_ORDER, "inputs") });
}

/** 部品の入力を消す。中のノードの、その入力へのつなぎを外す。使っているノードの、そのキーも消す。空になった inputs は、キーごと消す。 */
export function removePartInput(text: string, registry: Registry, part: string, name: string): string {
  if (!partInputs(text, part).names.includes(name)) throw new EditError("E_EDIT_TARGET", `部品 "${part}" に "${name}" という入力はありません。`);
  let result = text;
  // 1 つ外すたびに位置がずれるので、読み直す。
  for (;;) {
    let changed = false;
    for (const member of nodes(result, { part }).members) {
      if (member.value.kind !== "object") continue;
      const def = defOf(result, registry, member.value);
      const input = Object.keys(def?.inputs ?? {}).find((key) => stringAt(result, findMember(member.value, key)?.value) === name);
      if (input === undefined) continue;
      result = setMember(result, member.value, [], input, undefined);
      changed = true;
      break;
    }
    if (!changed) break;
  }
  const current = partInputs(result, part);
  if (current.array && current.array.items.length > 1) {
    result = removeItem(result, current.array, current.array.items.indexOf(current.items[current.names.indexOf(name)]!));
  } else {
    const object = partObject(result, part);
    result = removeMember(
      result,
      object,
      object.members.findLastIndex((entry) => entry.key === "inputs"),
    );
  }
  return removeUsageKey(result, part, name);
}

/** 部品の入力の名前を変える。中のノードのつなぎと、使っているノードのキーも変える。 */
export function renamePartInput(text: string, registry: Registry, part: string, oldName: string, newName: string): string {
  if (oldName === newName) return text;
  const { names, items } = partInputs(text, part);
  const item = items[names.indexOf(oldName)];
  if (!item) throw new EditError("E_EDIT_TARGET", `部品 "${part}" に "${oldName}" という入力はありません。`);
  checkPartInputName(text, part, newName);
  const edits: Edit[] = [{ start: item.start, end: item.end, insert: JSON.stringify(newName) }];
  for (const member of nodes(text, { part }).members) {
    if (member.value.kind !== "object") continue;
    const def = defOf(text, registry, member.value);
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      if (source && stringAt(text, source) === oldName) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(newName) });
    }
  }
  for (const id of partUses(text, part)) {
    const key = findMember(nodeMember(text, id).value, oldName);
    if (key) edits.push({ start: key.keyStart, end: key.keyEnd, insert: JSON.stringify(newName) });
  }
  return applyEdits(text, edits);
}

/** 部品を消す。使われている間は、消せない。空になった parts は、キーごと消す。 */
export function removePart(text: string, name: string): string {
  const parts = section(text, "parts");
  const index = parts?.members.findLastIndex((member) => member.key === name) ?? -1;
  if (!parts || index < 0) throw new EditError("E_EDIT_TARGET", `部品 "${name}" がありません。`);
  const uses = partUses(text, name).length;
  if (uses > 0) throw new EditError("E_EDIT_TARGET", `${uses} か所で使われているので、消せません。使用箇所を、先に解くか、削除してください。`);
  if (parts.members.length > 1) return removeMember(text, parts, index);
  const top = root(text);
  return removeMember(
    text,
    top,
    top.members.findLastIndex((member) => member.key === "parts"),
  );
}

export interface ImportPartOptions {
  /** 取り込み先での部品名。省略すると元の名前を使う。 */
  as?: string;
  /** 同じ名前の部品がすでにあるとき、上書きする。 */
  overwrite?: boolean;
}

/**
 * 別ファイル（sourceText）の parts から指定した部品を、書式を保ったまま targetText の parts へ取り込む。
 * 部品内のノードが sourceText のグラフ params（`$名前`）を参照していて targetText にまだない場合は、
 * その params 定義も書式を保って取り込む（targetText に同名の params がすでにあれば上書きしない）。
 */
export function importPart(
  targetText: string,
  sourceText: string,
  partName: string,
  options: ImportPartOptions = {},
): { text: string; name: string; addedParams: string[] } {
  const sourceParts = section(sourceText, "parts");
  const sourceMember = findMember(sourceParts, partName);
  if (!sourceMember || sourceMember.value.kind !== "object") {
    throw new EditError("E_EDIT_TARGET", `取り込み元に部品 "${partName}" がありません。`);
  }
  const name = options.as ?? partName;
  if (!NAME.test(name)) {
    throw new EditError("E_EDIT_NAME", `部品の名前 "${name}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  }

  const raw = sourceText.slice(sourceMember.value.start, sourceMember.value.end);
  const indent = lineIndent(sourceText, sourceMember.keyStart);

  // 部品内のノードが参照しているグラフ params のうち、部品自身の params になく、
  // sourceText の params に定義されているものを集める。
  const ownPartParams = objectIn(sourceMember.value, "params");
  const partNodesObj = objectIn(sourceMember.value, "nodes");
  const referenced = new Set<string>();
  if (partNodesObj) {
    const strings: CstNode[] = [];
    collectStrings(partNodesObj, strings);
    const refPattern = /\$([a-zA-Z_][a-zA-Z0-9_]*)/g;
    for (const node of strings) {
      const str = valueOf(sourceText, node) as string;
      for (const match of str.matchAll(refPattern)) {
        const refName = match[1]!;
        if (!findMember(ownPartParams, refName)) referenced.add(refName);
      }
    }
  }

  let result = targetText;
  const addedParams: string[] = [];
  const sourceParams = section(sourceText, "params");
  if (sourceParams && referenced.size > 0) {
    for (const member of sourceParams.members) {
      if (!referenced.has(member.key)) continue;
      if (findMember(section(result, "params"), member.key)) continue;
      if (!section(result, "params")) {
        const top = root(result);
        if (findMember(top, "params")) throw new EditError("E_EDIT_FILE", '"params" がオブジェクトではありません。');
        result = insertMember(result, top, "params", {}, { index: insertIndex(top, TOP_ORDER, "params"), multiline: true });
      }
      const paramRaw = sourceText.slice(member.value.start, member.value.end);
      const paramIndent = lineIndent(sourceText, member.keyStart);
      result = insertRawMember(result, section(result, "params")!, member.key, paramRaw, paramIndent, { multiline: true });
      addedParams.push(member.key);
    }
  }

  if (!section(result, "parts")) {
    const top = root(result);
    if (findMember(top, "parts")) throw new EditError("E_EDIT_FILE", '"parts" がオブジェクトではありません。');
    result = insertMember(result, top, "parts", {}, { index: insertIndex(top, TOP_ORDER, "parts"), multiline: true });
  }
  const targetParts = section(result, "parts")!;
  const existingIndex = targetParts.members.findLastIndex((member) => member.key === name);
  if (existingIndex >= 0) {
    if (!options.overwrite) {
      throw new EditError("E_EDIT_NAME", `部品 "${name}" はすでにあります。別名（--as）を付けるか、上書き（--force）を指定してください。`);
    }
    result = removeMember(result, targetParts, existingIndex);
    result = insertRawMember(result, section(result, "parts")!, name, raw, indent, { index: existingIndex, multiline: true });
  } else {
    result = insertRawMember(result, targetParts, name, raw, indent, { multiline: true });
  }
  return { text: result, name, addedParams };
}

/** start〜end の文字列に、編集位置は、ファイルの中の位置）を適用したもの。 */
function sliceWithEdits(text: string, start: number, end: number, edits: readonly Edit[]): string {
  let result = text.slice(start, end);
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start - start) + edit.insert + result.slice(edit.end - start);
  }
  return result;
}

/** 選んだノードを部品にするときの、入力と出力（SPEC 14.5）。 */
export interface PartPlan {
  /** 部品の入力。source は、選んだノードがつないでいる、外のノード。name は、入力の名前（ふつうは、source と同じ）。 */
  inputs: { name: string; source: string }[];
  /** 部品の出力にするノード。 */
  out: string;
}

/**
 * 選んだノードを部品にできるかを調べて、入力と出力を決める。できなければ、理由を例外（EditError）にする。
 * - 出力は、選んだノードのうち、外のノードがつないでいるもの。なければ、選んだどのノードにもつながれていないもの。ちょうど 1 つのときだけ、部品にできる。
 * - 入力は、選んだノードがつないでいる、外のノード。外のノード 1 つにつき、入力 1 つ。
 * - 出力ノードと、部品を使っているノードは、部品に入れられない（SPEC 2.6）。
 * registry は、部品を使っているノードの入力も分かるもの（検証の結果の parts を追加した一覧）。
 */
export function partPlan(text: string, registry: Registry, nodeIds: readonly string[]): PartPlan {
  const all = nodes(text);
  const selected = new Set(nodeIds);
  if (selected.size === 0) throw new EditError("E_EDIT_TARGET", "ノードを選んでください。");
  for (const id of selected) {
    const type = stringAt(text, findMember(nodeMember(text, id).value, "type")?.value);
    if (isOutputType(type)) throw new EditError("E_EDIT_TARGET", `出力ノード（${id}）は、部品に入れられません。出力ノードを外して、選び直してください。`);
    if (type?.startsWith(PART_PREFIX)) throw new EditError("E_EDIT_TARGET", `部品を使っているノード（${id}）は、部品に入れられません。部品の中に、部品は置けません。`);
  }
  const sources: string[] = [];
  const external = new Set<string>();
  const internal = new Set<string>();
  for (const member of all.members) {
    if (member.value.kind !== "object") continue;
    const def = defOf(text, registry, member.value);
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = stringAt(text, findMember(member.value, input)?.value);
      if (source === undefined) continue;
      if (selected.has(member.key)) {
        if (selected.has(source)) internal.add(source);
        else if (!sources.includes(source)) sources.push(source);
      } else if (selected.has(source)) {
        external.add(source);
      }
    }
  }
  const order = all.members.map((member) => member.key).filter((id) => selected.has(id));
  const outs = external.size > 0 ? order.filter((id) => external.has(id)) : order.filter((id) => !internal.has(id));
  if (outs.length !== 1) {
    const what = external.size > 0 ? "外へつながるノード" : "どこにもつながれていないノード";
    throw new EditError("E_EDIT_TARGET", `${what}が ${outs.length} つあります（${outs.join("、")}）。部品の出力は 1 つです。1 つにまとまる位置まで選んでください。`);
  }
  // 入力の名前は、外のノードの ID。部品の入力に使えない名前（type、comment）と、選んだノードの ID は、避ける。
  const used = new Set<string>(selected);
  const inputs = sources.map((source) => {
    let name = source;
    for (let n = 1; RESERVED.includes(name) || used.has(name) || !NAME.test(name); n++) name = `in${n === 1 ? "" : n}`;
    used.add(name);
    return { name, source };
  });
  return { inputs, out: outs[0]! };
}

/**
 * 選んだノードを、部品にする（SPEC 14.5）。選んだ位置には、その部品を使うノードが 1 つ入る。
 * - 中の値は、書き方のまま移す。グラフの params の参照（`$名前`）は、部品の中からも読めるので、変えない。部品の調整値は、作らない。
 * - 部品を使うノードの ID は、部品の名前（すでにあれば、数字を追加する）。出力にしたノードをつないでいた箇所は、その ID に替える。
 * - 位置（layout）は、出力にしたノードの位置を、部品を使うノードが引き継ぐ。中のノードの位置は、部品の layout へ移す。
 */
export function createPart(text: string, registry: Registry, nodeIds: readonly string[], name: string, label?: string): { text: string; id: string } {
  const plan = partPlan(text, registry, nodeIds);
  if (!NAME.test(name)) throw new EditError("E_EDIT_NAME", `部品の名前 "${name}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  if (findMember(section(text, "parts"), name)) throw new EditError("E_EDIT_NAME", `部品の名前 "${name}" は、すでに使われています。`);
  const selected = new Set(nodeIds);
  const all = nodes(text);
  const inputName = new Map(plan.inputs.map((input) => [input.source, input.name]));

  // 選んだノードの内容を、書き方のまま取り出す。外のノードへのつなぎは、部品の入力の名前に替える。
  const moved = all.members.flatMap((member) => {
    if (!selected.has(member.key) || member.value.kind !== "object") return [];
    const def = defOf(text, registry, member.value);
    const edits: Edit[] = [];
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      const id = stringAt(text, source);
      const renamed = id === undefined ? undefined : inputName.get(id);
      if (source && renamed !== undefined && renamed !== id) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(renamed) });
    }
    return [{ id: member.key, raw: sliceWithEdits(text, member.value.start, member.value.end, edits), indent: lineIndent(text, member.keyStart) }];
  });
  const layout = section(text, "layout");
  const positions: Record<string, [number, number]> = {};
  for (const node of moved) {
    const position = findMember(layout, node.id)?.value;
    const value = position ? valueOf(text, position) : undefined;
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") positions[node.id] = [value[0], value[1]];
  }

  // 部品を使うノードの ID。選んだノードは、グラフからなくなるので、その ID は使える。
  const remaining = all.members.filter((member) => !selected.has(member.key)).map((member) => member.key);
  let id = name;
  for (let n = 2; remaining.includes(id); n++) id = `${name}${n}`;

  // 出力にしたノードをつないでいた箇所を、部品を使うノードに替える。
  let result = text;
  if (id !== plan.out) {
    const edits: Edit[] = [];
    for (const member of all.members) {
      if (selected.has(member.key) || member.value.kind !== "object") continue;
      const def = defOf(text, registry, member.value);
      for (const input of Object.keys(def?.inputs ?? {})) {
        const source = findMember(member.value, input)?.value;
        if (source && stringAt(text, source) === plan.out) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(id) });
      }
    }
    result = applyEdits(result, edits);
  }

  // 出力にしたノードの場所に、部品を使うノードを置く。ほかの選んだノードは、消す。
  for (const node of moved) {
    if (node.id === plan.out) continue;
    const current = nodes(result);
    result = removeMember(
      result,
      current,
      current.members.findLastIndex((member) => member.key === node.id),
    );
  }
  const usage: Record<string, JsonValue> = { type: PART_PREFIX + name };
  for (const input of plan.inputs) usage[input.name] = input.source;
  result = replaceValue(result, nodeMember(result, plan.out).value, usage);
  if (id !== plan.out) result = renameKey(result, nodeMember(result, plan.out), id);

  // 位置。
  const outPosition = positions[plan.out];
  for (const node of moved) result = removeLayoutEntry(result, node.id);
  if (outPosition) result = setLayout(result, { [id]: outPosition });

  // groups に抽出対象ノードが含まれていれば、古い ID を消して新しい部品インスタンス ID へ置き換える（W_GROUP_NODE 防止）。
  const groupsSec = section(result, "groups");
  if (groupsSec) {
    const groupIds = groupsSec.members.map((m) => m.key);
    for (const gid of groupIds) {
      const curGroups = section(result, "groups");
      const gm = findMember(curGroups, gid);
      if (!gm || gm.value.kind !== "object") continue;
      const gNodesMember = findMember(gm.value, "nodes");
      if (!gNodesMember || gNodesMember.value.kind !== "array") continue;
      const list = valueOf(result, gNodesMember.value);
      if (!Array.isArray(list)) continue;
      const touched = list.some((item) => typeof item === "string" && selected.has(item));
      if (!touched) continue;
      const nextList: string[] = [];
      let inserted = false;
      for (const item of list) {
        if (typeof item !== "string") continue;
        if (selected.has(item)) {
          if (!inserted) {
            nextList.push(id);
            inserted = true;
          }
        } else if (!nextList.includes(item)) {
          nextList.push(item);
        }
      }
      result = setMember(result, gm.value, ["label", "color", "nodes"], "nodes", nextList);
    }
  }

  // 部品を書く。要素ごとに改行する書き方にする。
  if (!section(result, "parts")) {
    const top = root(result);
    if (findMember(top, "parts")) throw new EditError("E_EDIT_FILE", '"parts" がオブジェクトではありません。');
    result = insertMember(result, top, "parts", {}, { index: insertIndex(top, TOP_ORDER, "parts"), multiline: true });
  }
  result = insertMember(result, section(result, "parts")!, name, {}, { multiline: true });
  const add = (key: string, value: JsonValue): void => {
    result = insertMember(result, partObject(result, name), key, value, { multiline: true });
  };
  if (label !== undefined && label !== "") add("label", label);
  if (plan.inputs.length > 0) add("inputs", plan.inputs.map((input) => input.name));
  add("nodes", {});
  for (const node of moved) result = insertRawMember(result, nodes(result, { part: name }), node.id, node.raw, node.indent, { multiline: true });
  add("out", plan.out);
  if (Object.keys(positions).length > 0) result = setLayout(result, positions, { part: name });
  return { text: result, id };
}

/** 部品の調整値を、式の中に書くときの文字。書けない値（真偽値、vec2）は null。 */
function exprPiece(value: JsonValue, numeric: boolean): string | null {
  if (typeof value === "number") return value < 0 ? `(${value})` : String(value);
  if (typeof value !== "string") return null;
  // "$名前" だけの値と、色（色の値、色の式）は、そのまま書ける。数値の式は、かっこで囲む。
  if (/^\$[a-zA-Z_][a-zA-Z0-9_]*$/.test(value) || !numeric) return value;
  return `(${value})`;
}

/**
 * 部品を解く（SPEC 14.5）。部品を使っているノードを、中のノードに置き換える。ほかの箇所と、部品そのものは、変えない。
 * - 中のノードの ID は `<ノード ID>_<中のノード ID>`（すでにあれば、数字を追加する）。
 * - 中の値の、部品の調整値の参照は、解くノードに書いた値（なければ、既定値）に置き換える。
 * - 部品の入力へのつなぎは、解くノードがつないでいたノードに替える（つないでいなければ、外す）。解くノードをつないでいた箇所は、出力のノードに替える。
 * - 位置は、書かない（自動配置に任せる）。
 * 返す ids は、置いたノードの ID。
 */
export function dissolvePart(text: string, registry: Registry, nodeId: string): { text: string; ids: string[] } {
  const usage = nodeMember(text, nodeId);
  const type = stringAt(text, findMember(usage.value, "type")?.value);
  if (type === undefined || !type.startsWith(PART_PREFIX)) throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" は、部品を使っていません。`);
  const part = type.slice(PART_PREFIX.length);
  const object = partObject(text, part);
  const inner = objectIn(object, "nodes");
  const out = stringAt(text, findMember(object, "out")?.value);
  if (!inner || out === undefined || !findMember(inner, out)) throw new EditError("E_EDIT_TARGET", `部品 "${part}" に、出力にするノードがありません。`);
  const inputs = partInputs(text, part).names;

  // 中のノードの、新しい ID。
  const all = nodes(text);
  const taken = new Set(all.members.map((member) => member.key));
  const ids = new Map<string, string>();
  for (const member of inner.members) {
    const base = `${nodeId}_${member.key}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
    taken.add(id);
    ids.set(member.key, id);
  }

  // 部品の調整値の、置き換える値。解くノードに書いた値。なければ、既定値。
  const values = new Map<string, { value: JsonValue; numeric: boolean }>();
  for (const member of partParams(text, part)?.members ?? []) {
    const valueNode = member.value.kind === "object" ? findMember(member.value, "value")?.value : member.value;
    if (!valueNode) continue;
    const fallback = valueOf(text, valueNode) as JsonValue;
    const declared = member.value.kind === "object" ? stringAt(text, findMember(member.value, "type")?.value) : undefined;
    const written = findMember(usage.value, member.key)?.value;
    values.set(member.key, {
      value: written ? (valueOf(text, written) as JsonValue) : fallback,
      numeric: declared !== undefined ? declared === "number" || declared === "int" : typeof fallback === "number",
    });
  }

  const reference = /\$([a-zA-Z_][a-zA-Z0-9_]*)/g;
  const built = inner.members.flatMap((member) => {
    if (member.value.kind !== "object") return [];
    const node = member.value;
    const def = defOf(text, registry, node);
    const inputKeys = Object.keys(def?.inputs ?? {});
    const edits: Edit[] = [];
    /** 部品の入力につないでいて、解くノードが、その入力をつないでいない箇所。置いた後で、外す。 */
    const dropped: string[] = [];
    for (const input of inputKeys) {
      const source = findMember(node, input)?.value;
      const id = stringAt(text, source);
      if (!source || id === undefined) continue;
      const renamed = ids.get(id);
      if (renamed !== undefined) {
        edits.push({ start: source.start, end: source.end, insert: JSON.stringify(renamed) });
      } else if (inputs.includes(id)) {
        const outer = stringAt(text, findMember(usage.value, id)?.value);
        if (outer !== undefined) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(outer) });
        else dropped.push(input);
      }
    }
    const strings: CstNode[] = [];
    for (const entry of node.members) {
      if (entry.key !== "type" && entry.key !== "comment" && !inputKeys.includes(entry.key)) collectStrings(entry.value, strings);
    }
    for (const string of strings) {
      const before = valueOf(text, string) as string;
      const whole = /^\$([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(before);
      const entry = whole ? values.get(whole[1]!) : undefined;
      if (entry) {
        edits.push({ start: string.start, end: string.end, insert: formatValue(entry.value) });
        continue;
      }
      const after = before.replace(reference, (match, name: string) => {
        const found = values.get(name);
        return (found ? exprPiece(found.value, found.numeric) : null) ?? match;
      });
      if (after !== before) edits.push({ start: string.start, end: string.end, insert: JSON.stringify(after) });
    }
    return [{ id: ids.get(member.key)!, raw: sliceWithEdits(text, node.start, node.end, edits), indent: lineIndent(text, member.keyStart), dropped }];
  });

  // 解くノードをつないでいた箇所を、出力のノードに替える。
  const outId = ids.get(out)!;
  const edits: Edit[] = [];
  for (const member of all.members) {
    if (member.key === nodeId || member.value.kind !== "object") continue;
    const def = defOf(text, registry, member.value);
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      if (source && stringAt(text, source) === nodeId) edits.push({ start: source.start, end: source.end, insert: JSON.stringify(outId) });
    }
  }
  let result = applyEdits(text, edits);

  // 解くノードの場所に、中のノードを置いて、解くノードを消す。
  let index = nodes(result).members.findIndex((member) => member.key === nodeId);
  for (const node of built) {
    result = insertRawMember(result, nodes(result), node.id, node.raw, node.indent, { index, multiline: true });
    index++;
  }
  const current = nodes(result);
  result = removeMember(
    result,
    current,
    current.members.findLastIndex((member) => member.key === nodeId),
  );
  for (const node of built) {
    for (const input of node.dropped) result = setMember(result, nodeMember(result, node.id).value, [], input, undefined);
  }
  return { text: removeLayoutEntry(result, nodeId), ids: built.map((node) => node.id) };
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

/** ノードの位置を書く。位置は整数に丸める。layout がなければ、ファイルの末尾（部品の中なら、その部品の末尾）に作る。 */
export function setLayout(text: string, positions: Readonly<Record<string, readonly [number, number]>>, scope?: EditScope): string {
  let result = text;
  for (const [id, [x, y]] of Object.entries(positions)) {
    if (!objectIn(container(result, scope), "layout")) {
      const top = container(result, scope);
      if (findMember(top, "layout")) throw new EditError("E_EDIT_FILE", '"layout" がオブジェクトではありません。');
      result = insertMember(result, top, "layout", {}, { index: insertIndex(top, scope?.part !== undefined ? PART_ORDER : TOP_ORDER, "layout"), multiline: true });
    }
    const layout = objectIn(container(result, scope), "layout")!;
    const position: JsonValue = [Math.round(x), Math.round(y)];
    const index = layout.members.findLastIndex((member) => member.key === id);
    result = index >= 0 ? replaceValue(result, layout.members[index]!.value, position) : insertMember(result, layout, id, position, { multiline: true });
  }
  return result;
}

function removeLayoutEntry(text: string, nodeId: string, scope?: EditScope): string {
  const layout = objectIn(container(text, scope), "layout");
  const index = layout?.members.findLastIndex((member) => member.key === nodeId) ?? -1;
  if (!layout || index < 0) return text;
  if (layout.members.length > 1) return removeMember(text, layout, index);
  return clearLayout(text, scope);
}

/** layout を消す（全ノードを自動配置に戻す）。 */
export function clearLayout(text: string, scope?: EditScope): string {
  const top = container(text, scope);
  const index = top.members.findLastIndex((member) => member.key === "layout");
  return index < 0 ? text : removeMember(text, top, index);
}

// ---- events、variants、groups -------------------------------------------------------------------

export interface EventEntryInput {
  frame: number;
  name: string;
  comment?: string;
}

/** events 配列を丸ごと設定する。空配列ならキーを消す。 */
export function setEvents(text: string, events: readonly EventEntryInput[]): string {
  if (events.length === 0) return setMember(text, root(text), TOP_ORDER, "events", undefined);
  const sorted = [...events]
    .sort((a, b) => a.frame - b.frame || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((event) => {
      const obj: Record<string, JsonValue> = { frame: Math.trunc(event.frame), name: event.name };
      if (event.comment && event.comment.trim() !== "") obj.comment = event.comment.trim();
      return obj;
    });
  return setMember(text, root(text), TOP_ORDER, "events", sorted);
}

/** 名前付きバリアントを追加または更新する。 */
export function setVariant(text: string, name: string, overrides: Readonly<Record<string, JsonValue>>): string {
  if (!VARIANT_NAME.test(name)) {
    throw new EditError("E_EDIT_NAME", `バリアント名 "${name}" は使えません。英数字で始め、英数字・ハイフン・アンダースコアだけにしてください。`);
  }
  let result = text;
  if (!objectIn(root(result), "variants")) {
    const top = root(result);
    if (findMember(top, "variants")) throw new EditError("E_EDIT_FILE", '"variants" がオブジェクトではありません。');
    result = insertMember(result, top, "variants", {}, { index: insertIndex(top, TOP_ORDER, "variants"), multiline: true });
  }
  const variants = objectIn(root(result), "variants")!;
  const obj: Record<string, JsonValue> = { ...overrides };
  const idx = variants.members.findLastIndex((m) => m.key === name);
  return idx >= 0 ? replaceValue(result, variants.members[idx]!.value, obj) : insertMember(result, variants, name, obj, { multiline: true });
}

/** 名前付きバリアントを消す。最後の 1 件なら variants キーごと消す。 */
export function removeVariant(text: string, name: string): string {
  const variants = objectIn(root(text), "variants");
  const idx = variants?.members.findLastIndex((m) => m.key === name) ?? -1;
  if (!variants || idx < 0) return text;
  if (variants.members.length > 1) return removeMember(text, variants, idx);
  return setMember(text, root(text), TOP_ORDER, "variants", undefined);
}

export interface GroupEntryInput {
  label: string;
  color?: string;
  nodes: readonly string[];
}

/** ノードグループを追加または更新する。 */
export function setGroup(text: string, id: string, group: GroupEntryInput, scope?: EditScope): string {
  if (!NAME.test(id)) {
    throw new EditError("E_EDIT_NAME", `グループ ID "${id}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  }
  let result = text;
  if (!objectIn(container(result, scope), "groups")) {
    const top = container(result, scope);
    if (findMember(top, "groups")) throw new EditError("E_EDIT_FILE", '"groups" がオブジェクトではありません。');
    result = insertMember(result, top, "groups", {}, { index: insertIndex(top, scope?.part !== undefined ? PART_ORDER : TOP_ORDER, "groups"), multiline: true });
  }
  const groups = objectIn(container(result, scope), "groups")!;
  const obj: Record<string, JsonValue> = {
    label: group.label,
    ...(group.color ? { color: group.color } : {}),
    nodes: [...group.nodes],
  };
  const idx = groups.members.findLastIndex((m) => m.key === id);
  return idx >= 0 ? replaceValue(result, groups.members[idx]!.value, obj) : insertMember(result, groups, id, obj, { multiline: true });
}

/** ノードグループを消す。最後の 1 件なら groups キーごと消す。 */
export function removeGroup(text: string, id: string, scope?: EditScope): string {
  const groups = objectIn(container(text, scope), "groups");
  const idx = groups?.members.findLastIndex((m) => m.key === id) ?? -1;
  if (!groups || idx < 0) return text;
  if (groups.members.length > 1) return removeMember(text, groups, idx);
  const top = container(text, scope);
  const keyIdx = top.members.findLastIndex((m) => m.key === "groups");
  return keyIdx < 0 ? text : removeMember(text, top, keyIdx);
}

// ---- Wave 12: clips、frameDurations、pasteNodes、cleanGraph --------------------------------------

export interface ClipEntryInput {
  name: string;
  from: number;
  to: number;
  loop?: boolean;
}

/** clips 配列を丸ごと設定する。空配列ならキーを消す。 */
export function setClips(text: string, clips: readonly ClipEntryInput[]): string {
  if (clips.length === 0) return setMember(text, root(text), TOP_ORDER, "clips", undefined);
  const entries = clips.map((clip) => {
    const obj: Record<string, JsonValue> = { name: clip.name, from: Math.trunc(clip.from), to: Math.trunc(clip.to) };
    if (clip.loop === true) obj.loop = true;
    return obj;
  });
  return setMember(text, root(text), TOP_ORDER, "clips", entries);
}

/** canvas.frameDurations を設定する。undefined または全要素が 1 ならキーを消す。 */
export function setFrameDurations(text: string, durations: readonly number[] | undefined): string {
  if (!durations || durations.length === 0 || durations.every((d) => Math.abs(d - 1) < 1e-6)) {
    return setCanvasValue(text, "frameDurations", undefined);
  }
  const rounded = durations.map((d) => Number(Math.max(0.05, Math.min(100, d)).toFixed(3)));
  return setCanvasValue(text, "frameDurations", rounded);
}

export interface PasteNodeInput {
  id: string;
  raw: JsonObject;
  position?: readonly [number, number];
}

/**
 * クリップボードのノード群を貼り付ける（同一ファイル内・別ファイル間どちらにも対応）。
 * 出力ノードは除外し、ID 衝突を自動回避、選択内の配線は新しい ID へつなぎ替える。
 */
export function pasteNodes(
  text: string,
  registry: Registry,
  items: readonly PasteNodeInput[],
  scope?: EditScope,
  offset: readonly [number, number] = [36, 36],
): { text: string; ids: string[] } {
  const localParts = new Set(section(text, "parts")?.members.map((member) => `${PART_PREFIX}${member.key}`) ?? []);
  const valid = items.filter((item) => {
    if (typeof item.raw.type !== "string" || isOutputType(item.raw.type)) return false;
    if (item.raw.type.startsWith(PART_PREFIX)) {
      if (scope?.part !== undefined) return false;
      return localParts.has(item.raw.type);
    }
    return registry.has(item.raw.type);
  });
  if (valid.length === 0) throw new EditError("E_EDIT_TARGET", "貼り付けできるノードがありません。");
  const all = nodes(text, scope);
  const taken = new Set<string>([...all.members.map((member) => member.key), ...reservedIds(text, scope)]);
  const idMap = new Map<string, string>();
  for (const item of valid) {
    const cleanBase = (NAME.test(item.id) ? item.id : "node").replace(/\d+$/, "") || "node";
    let candidate = NAME.test(item.id) && !taken.has(item.id) ? item.id : "";
    if (!candidate) {
      for (let n = 2; ; n++) {
        const next = `${cleanBase}${n}`;
        if (!taken.has(next)) {
          candidate = next;
          break;
        }
      }
    }
    taken.add(candidate);
    idMap.set(item.id, candidate);
  }

  const firstOutput = all.members.findIndex(
    (member) => member.value.kind === "object" && isOutputType(stringAt(text, findMember(member.value, "type")?.value)),
  );
  let index = firstOutput >= 0 ? firstOutput : all.members.length;
  let result = text;
  const positions: Record<string, [number, number]> = {};
  const existingIds = new Set<string>([...all.members.map((m) => m.key), ...scopeInputs(text, scope)]);

  for (const item of valid) {
    const newId = idMap.get(item.id)!;
    const type = String(item.raw.type);
    const def = registry.get(type);
    const inputKeys = new Set(
      def
        ? Object.keys(def.inputs)
        : type.startsWith(PART_PREFIX)
          ? partInputs(result, type.slice(PART_PREFIX.length)).names
          : [],
    );
    const cloned: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(item.raw)) {
      if (inputKeys.has(k) && typeof v === "string") {
        const mapped = idMap.get(v);
        if (mapped !== undefined) {
          cloned[k] = mapped;
        } else if (existingIds.has(v)) {
          cloned[k] = v;
        }
        // 別ファイル由来の存在しない上流 ID は未接続にする。
      } else {
        cloned[k] = v;
      }
    }
    result = insertMember(result, nodes(result, scope), newId, cloned, { index, multiline: true });
    index++;
    if (item.position) {
      positions[newId] = [Math.round(item.position[0] + offset[0]), Math.round(item.position[1] + offset[1])];
    }
  }
  if (Object.keys(positions).length > 0) result = setLayout(result, positions, scope);
  return { text: result, ids: valid.map((item) => idMap.get(item.id)!) };
}

export interface CleanGraphOptions {
  removeNodes?: readonly string[];
  removeParams?: readonly string[];
  pruneLayout?: boolean;
  pruneGroups?: boolean;
}

export interface CleanGraphResult {
  text: string;
  removedNodes: string[];
  removedParams: string[];
  removedLayout: string[];
  prunedGroups: string[];
}

/**
 * グラフの不要なノード・未使用 params・孤立 layout・孤立 groups 参照を CST 編集で安全に掃除する（`fxgraph clean` 用）。
 */
export function cleanGraphCst(text: string, registry: Registry, options: CleanGraphOptions): CleanGraphResult {
  let result = text;
  const removedNodes: string[] = [];
  const removedParams: string[] = [];
  const removedLayout: string[] = [];
  const prunedGroups: string[] = [];

  for (const id of options.removeNodes ?? []) {
    if (findMember(nodes(result), id)) {
      result = removeNode(result, registry, id);
      removedNodes.push(id);
    }
  }
  for (const name of options.removeParams ?? []) {
    if (findMember(section(result, "params"), name)) {
      result = removeGraphParam(result, name);
      removedParams.push(name);
    }
  }
  if (removedParams.length > 0) {
    const removedSet = new Set(removedParams);
    const variants = objectIn(root(result), "variants");
    if (variants) {
      const entries = variants.members.map((m) => ({
        name: m.key,
        raw: valueOf(result, m.value),
      }));
      for (const entry of entries) {
        if (!entry.raw || typeof entry.raw !== "object" || Array.isArray(entry.raw)) continue;
        const obj = entry.raw as JsonObject;
        const keptEntries = Object.entries(obj).filter(([k]) => !removedSet.has(k));
        if (keptEntries.length === Object.keys(obj).length) continue;
        if (keptEntries.length === 0) {
          result = removeVariant(result, entry.name);
        } else {
          result = setVariant(result, entry.name, Object.fromEntries(keptEntries));
        }
      }
    }
  }
  if (options.pruneLayout !== false) {
    const validIds = new Set(nodes(result).members.map((m) => m.key));
    const layout = objectIn(root(result), "layout");
    if (layout) {
      const stale = layout.members.map((m) => m.key).filter((id) => !validIds.has(id));
      for (const id of stale) {
        result = removeLayoutEntry(result, id);
        removedLayout.push(id);
      }
    }
  }
  if (options.pruneGroups !== false) {
    const validIds = new Set(nodes(result).members.map((m) => m.key));
    const groups = objectIn(root(result), "groups");
    if (groups) {
      const entries = groups.members.map((m) => ({
        id: m.key,
        raw: valueOf(result, m.value),
      }));
      for (const entry of entries) {
        if (!entry.raw || typeof entry.raw !== "object" || Array.isArray(entry.raw)) continue;
        const obj = entry.raw as JsonObject;
        if (!Array.isArray(obj.nodes)) continue;
        const kept = obj.nodes.filter((n): n is string => typeof n === "string" && validIds.has(n));
        if (kept.length === obj.nodes.length) continue;
        prunedGroups.push(entry.id);
        if (kept.length === 0) {
          result = removeGroup(result, entry.id);
        } else {
          result = setGroup(result, entry.id, {
            label: typeof obj.label === "string" ? obj.label : entry.id,
            ...(typeof obj.color === "string" ? { color: obj.color } : {}),
            nodes: kept,
          });
        }
      }
    }
  }
  return { text: result, removedNodes, removedParams, removedLayout, prunedGroups };
}

/**
 * 既存ノードの ID・位置・下流配線を保ったまま、別のノード種類へ差し替える（Wave 17）。
 * 入力配線は同名入力（見つからなければ最初の接続済み入力を新しい主入力）へ自動マッピングし、
 * 同名かつ同型のパラメータ・comment・disabled も可能な限り引き継ぐ。
 */
export function replaceNodeType(
  text: string,
  registry: Registry,
  nodeId: string,
  newType: string,
  scope?: EditScope,
): string {
  const member = nodeMember(text, nodeId, scope);
  const oldType = stringAt(text, findMember(member.value, "type")?.value);
  if (isOutputType(oldType)) {
    throw new EditError("E_EDIT_TARGET", `出力ノード "${nodeId}" は別種別へ差し替えできません。`);
  }
  if (isOutputType(newType)) {
    throw new EditError("E_EDIT_TARGET", `出力ノード "${newType}" へは差し替えできません。`);
  }
  if (scope?.part !== undefined && newType.startsWith(PART_PREFIX)) {
    throw new EditError("E_EDIT_TARGET", "部品の中では別の部品へ差し替えできません。");
  }
  const newDef = registry.get(newType);
  if (!newDef) {
    throw new EditError("E_EDIT_TARGET", `ノード種類 "${newType}" が見つかりません。`);
  }
  if (oldType === newType) return text;

  const oldDef = defOf(text, registry, member.value);
  const oldInputs = Object.keys(oldDef?.inputs ?? {});
  const newInputs = Object.keys(newDef.inputs);

  // 既存ノードの接続済み入力を集める。
  const connectedInputs = new Map<string, string>();
  for (const key of oldInputs) {
    const ref = stringAt(text, findMember(member.value, key)?.value);
    if (ref !== undefined) connectedInputs.set(key, ref);
  }
  const firstConnected = [...connectedInputs.values()][0];

  const nextObj: Record<string, JsonValue> = { type: newType };

  // 1. 入力配線の引き継ぎ（同名優先、blend(a/b) ↔ layers(in1/in2) の対称マッピング、なければ最初の接続済み入力を主入力へ）
  if (oldType === "composite.layers" && newType === "composite.blend") {
    const extraLayers = [...connectedInputs.keys()].filter((k) => k !== "in1" && k !== "in2");
    if (extraLayers.length > 0) {
      throw new EditError(
        "E_EDIT_TARGET",
        `composite.layers に 3 層以上（${extraLayers.join("、")}）が接続されているため、2 入力の composite.blend へは変換できません。`,
      );
    }
  }
  const aliasInputMap: Readonly<Record<string, readonly string[]>> =
    oldType === "composite.layers" && newType === "composite.blend"
      ? { a: ["in1"], b: ["in2"] }
      : oldType === "composite.blend" && newType === "composite.layers"
        ? { in1: ["a"], in2: ["b"] }
        : {};
  let mappedAny = false;
  for (const key of newInputs) {
    const exact = connectedInputs.get(key);
    if (exact !== undefined) {
      nextObj[key] = exact;
      mappedAny = true;
      continue;
    }
    const fallbacks = aliasInputMap[key];
    if (fallbacks) {
      for (const fb of fallbacks) {
        const ref = connectedInputs.get(fb);
        if (ref !== undefined) {
          nextObj[key] = ref;
          mappedAny = true;
          break;
        }
      }
    }
  }
  if (!mappedAny && firstConnected !== undefined && newInputs.length > 0) {
    const primary = newInputs.includes("in") ? "in" : newInputs[0]!;
    nextObj[primary] = firstConnected;
  }

  // 2. 同名・同型パラメータの引き継ぎ
  const oldParams = oldDef?.params ?? {};
  for (const [key, newParam] of Object.entries(newDef.params)) {
    const oldParam = oldParams[key];
    if (!oldParam || oldParam.kind !== newParam.kind) continue;
    const rawMember = findMember(member.value, key);
    if (!rawMember) continue;
    const rawVal = valueOf(text, rawMember.value) as JsonValue;
    if (newParam.kind === "enum") {
      if (typeof rawVal === "string") {
        if (/^\$[a-z][a-zA-Z0-9_]*$/.test(rawVal)) {
          nextObj[key] = rawVal;
          continue;
        }
        const canonical = newParam.options.includes(rawVal) ? rawVal : newParam.aliases?.[rawVal];
        if (canonical && newParam.options.includes(canonical)) nextObj[key] = canonical;
      }
      continue;
    }
    nextObj[key] = rawVal;
  }

  // 3. comment / disabled の引き継ぎ
  const commentVal = findMember(member.value, "comment");
  if (commentVal) nextObj.comment = valueOf(text, commentVal.value) as JsonValue;
  const disabledVal = findMember(member.value, "disabled");
  if (disabledVal) nextObj.disabled = valueOf(text, disabledVal.value) as JsonValue;

  return replaceValue(text, member.value, nextObj);
}
