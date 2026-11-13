// JSON の文字列の一部だけを書き換える。変えていない部分は 1 バイトも変えない（SPEC 14.1）。
//
// 新しく書く値の整形は固定する。オブジェクトは `{ "a": 1, "b": 2 }`、配列は `[1, 2]`、キーと値の間は `": "`。
// 足す要素の置き方は、足す先のオブジェクトの書き方に合わせる（要素ごとに改行しているなら、同じ字下げで 1 行足す）。

import type { JsonValue } from "../graph/types";
import type { CstMember, CstObject, CstNode } from "./cst";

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
  /** 足す位置（0 で先頭）。省略すると末尾。 */
  index?: number;
  /** 空のオブジェクトに足すとき、要素ごとに改行する書き方にする。 */
  multiline?: boolean;
}

/** オブジェクトに要素を足す。 */
export function insertMember(text: string, object: CstObject, key: string, value: JsonValue, options: InsertOptions = {}): string {
  const entry = `${JSON.stringify(key)}: ${formatValue(value)}`;
  const count = object.members.length;
  const index = Math.min(options.index ?? count, count);
  const newline = newlineOf(text);

  if (count === 0) {
    if (!options.multiline) return splice(text, object.start, object.end, `{ ${entry} }`);
    const indent = indentAt(text, object.start);
    return splice(text, object.start, object.end, `{${newline}${indent}  ${entry}${newline}${indent}}`);
  }

  if (isMultiline(text, object)) {
    if (index === count) {
      const last = object.members[count - 1]!;
      return splice(text, last.value.end, last.value.end, `,${newline}${indentAt(text, last.keyStart)}${entry}`);
    }
    const next = object.members[index]!;
    return splice(text, next.keyStart, next.keyStart, `${entry},${newline}${indentAt(text, next.keyStart)}`);
  }

  if (index === count) {
    const last = object.members[count - 1]!;
    return splice(text, last.value.end, last.value.end, `, ${entry}`);
  }
  const next = object.members[index]!;
  return splice(text, next.keyStart, next.keyStart, `${entry}, `);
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
