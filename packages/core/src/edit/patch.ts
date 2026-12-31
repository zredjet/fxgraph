// JSON の文字列の一部だけを書き換える。変えていない部分は 1 バイトも変えない（SPEC 14.1）。
//
// 新しく書く値の整形は固定する。オブジェクトは `{ "a": 1, "b": 2 }`、配列は `[1, 2]`、キーと値の間は `": "`。
// 追加する要素の置き方は、追加する先のオブジェクトの書き方に合わせる（要素ごとに改行しているなら、同じ字下げで 1 行追加する）。

import type { JsonValue } from "../graph/types";
import type { CstArray, CstMember, CstObject, CstNode } from "./cst";

/** 値を 1 行で書く。 */
export function formatValue(value: JsonValue): string {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`JSON に書けない数値です: ${value}`);
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  return `{ ${entries.map(([key, child]) => `${JSON.stringify(key)}: ${formatValue(child)}`).join(", ")} }`;
}

function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

/** pos を含む行の、行頭の空白。 */
function indentAt(text: string, pos: number): string {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  let end = lineStart;
  while (text[end] === " " || text[end] === "\t") end++;
  return text.slice(lineStart, end);
}

/** ファイルが使っている改行。 */
function newlineOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** 要素ごとに改行して書かれたオブジェクトか。 */
function isMultiline(text: string, object: CstObject): boolean {
  const first = object.members[0];
  return first !== undefined && text.slice(object.start, first.keyStart).includes("\n");
}

/** 値を置き換える。 */
export function replaceValue(text: string, node: CstNode, value: JsonValue): string {
  return splice(text, node.start, node.end, formatValue(value));
}

function collectPatches(text: string, node: CstNode, value: JsonValue, edits: { start: number; end: number; insert: string }[]): void {
  if (node.kind === "array") {
    if (Array.isArray(value) && value.length === node.items.length) {
      node.items.forEach((item, index) => collectPatches(text, item, value[index]!, edits));
      return;
    }
  } else if (node.kind === "object") {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const keys = Object.keys(value);
      if (keys.length === node.members.length && node.members.every((member, index) => member.key === keys[index])) {
        for (const member of node.members) collectPatches(text, member.value, value[member.key]!, edits);
        return;
      }
    }
  } else if (typeof value !== "object" || value === null) {
    // 同じ値なら、書き方（`1.0` など）を変えない。
    if (JSON.parse(text.slice(node.start, node.end)) === value) return;
  }
  edits.push({ start: node.start, end: node.end, insert: formatValue(value) });
}

/**
 * 値を書き換える。配列とオブジェクトは、形（要素の数、キーの並び）が同じなら、中の変わった値だけを置き換える。
 * トゥイーンの `from` だけ、グラデーションの 1 色だけ、を変えたときに、同じ値のほかの部分の書き方を変えないため。
 * 形が違えば、その値の全体を 1 行で書き直す。
 */
export function patchValue(text: string, node: CstNode, value: JsonValue): string {
  const edits: { start: number; end: number; insert: string }[] = [];
  collectPatches(text, node, value, edits);
  let result = text;
  // 位置の大きいほうから順に置き換える（前の置き換えで、後ろの位置がずれないように）。
  for (const edit of edits.sort((a, b) => b.start - a.start)) result = splice(result, edit.start, edit.end, edit.insert);
  return result;
}

/** キーの名前を変える。 */
export function renameKey(text: string, member: CstMember, key: string): string {
  return splice(text, member.keyStart, member.keyEnd, JSON.stringify(key));
}

export interface InsertOptions {
  /** 追加する位置（0 で先頭）。省略すると末尾。 */
  index?: number;
  /** 空のオブジェクトに追加するとき、要素ごとに改行する書き方にする。 */
  multiline?: boolean;
}

/**
 * オブジェクトに、1 つの要素（`"キー": 値` の文字列）を追加する。entry には、その要素を置く行の字下げを渡す
 * （値が複数の行にわたるときに、2 行目からの字下げを合わせるため）。
 */
function insertEntry(text: string, object: CstObject, entry: (indent: string) => string, options: InsertOptions): string {
  const count = object.members.length;
  const index = Math.min(options.index ?? count, count);
  const newline = newlineOf(text);

  if (count === 0) {
    const indent = indentAt(text, object.start);
    if (!options.multiline) return splice(text, object.start, object.end, `{ ${entry(indent)} }`);
    return splice(text, object.start, object.end, `{${newline}${indent}  ${entry(`${indent}  `)}${newline}${indent}}`);
  }

  if (isMultiline(text, object)) {
    if (index === count) {
      const last = object.members[count - 1]!;
      const indent = indentAt(text, last.keyStart);
      return splice(text, last.value.end, last.value.end, `,${newline}${indent}${entry(indent)}`);
    }
    const next = object.members[index]!;
    const indent = indentAt(text, next.keyStart);
    return splice(text, next.keyStart, next.keyStart, `${entry(indent)},${newline}${indent}`);
  }

  if (index === count) {
    const last = object.members[count - 1]!;
    return splice(text, last.value.end, last.value.end, `, ${entry(indentAt(text, last.keyStart))}`);
  }
  const next = object.members[index]!;
  return splice(text, next.keyStart, next.keyStart, `${entry(indentAt(text, next.keyStart))}, `);
}

/** オブジェクトに要素を追加する。 */
export function insertMember(text: string, object: CstObject, key: string, value: JsonValue, options: InsertOptions = {}): string {
  const entry = `${JSON.stringify(key)}: ${formatValue(value)}`;
  return insertEntry(text, object, () => entry, options);
}

/**
 * オブジェクトに要素を追加する。値は、すでに書かれている JSON の文字列（raw）を、書き方のまま使う。
 * ノードを、別の場所へ移すとき（部品にする、解く。SPEC 14.5）に、中の書き方（`1.0`、空白、改行）を変えないため。
 * raw が複数の行にわたるときは、2 行目からの字下げを、移した先に合わせる。fromIndent は、raw が元あった行の字下げ。
 */
export function insertRawMember(text: string, object: CstObject, key: string, raw: string, fromIndent: string, options: InsertOptions = {}): string {
  return insertEntry(
    text,
    object,
    (indent) => {
      const lines = raw.split("\n");
      const moved = lines.map((line, index) => (index > 0 && line.startsWith(fromIndent) ? indent + line.slice(fromIndent.length) : line));
      return `${JSON.stringify(key)}: ${moved.join("\n")}`;
    },
    options,
  );
}

/** pos を含む行の、行頭の空白（公開用）。値を、書き方のまま移すときに使う。 */
export function lineIndent(text: string, pos: number): string {
  return indentAt(text, pos);
}

/** 配列の末尾に、要素を追加する。すでにある要素の書き方は、変えない。 */
export function appendItem(text: string, array: CstArray, value: JsonValue): string {
  const last = array.items[array.items.length - 1];
  if (!last) return splice(text, array.start, array.end, `[${formatValue(value)}]`);
  const first = array.items[0]!;
  const multiline = text.slice(array.start, first.start).includes("\n");
  const separator = multiline ? `,${newlineOf(text)}${indentAt(text, last.start)}` : ", ";
  return splice(text, last.end, last.end, `${separator}${formatValue(value)}`);
}

/** 配列から、要素を消す。区切りのカンマも消す。最後の 1 つを消すと、空の配列になる。 */
export function removeItem(text: string, array: CstArray, index: number): string {
  const item = array.items[index];
  if (!item) return text;
  const count = array.items.length;
  if (count === 1) return splice(text, array.start, array.end, "[]");
  if (index < count - 1) return splice(text, item.start, array.items[index + 1]!.start, "");
  return splice(text, array.items[index - 1]!.end, item.end, "");
}

/** オブジェクトから要素を消す。区切りのカンマと、その要素だけの行も消す。 */
export function removeMember(text: string, object: CstObject, index: number): string {
  const member = object.members[index];
  if (!member) return text;
  const count = object.members.length;
  if (count === 1) return splice(text, object.start, object.end, "{}");
  if (index < count - 1) {
    // 次の要素の手前まで（カンマと、間の空白や改行を含めて）消す。
    return splice(text, member.keyStart, object.members[index + 1]!.keyStart, "");
  }
  // 最後の要素。前の要素の終わりから（カンマを含めて）消す。
  return splice(text, object.members[index - 1]!.value.end, member.value.end, "");
}
