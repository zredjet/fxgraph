// ファイルが外部で変わったときに、どのノードの何が変わったかを文にする（SPEC 14.1「外部の変更の通知」）。

import type { JsonObject, JsonValue } from "@fxgraph/core";
import { shortLabel } from "../model/labels";
import { partName, registryFor } from "../model/parts";

export interface Changes {
  /** 知らせに出す文。 */
  lines: string[];
  /** 変わったノード（足されたノードを含む。なくなったノードは含まない）。 */
  nodes: string[];
}

/** 知らせに出す文の数の上限。これを超えた分は、件数だけを出す。 */
const MAX_LINES = 4;

const CANVAS_LABELS: Record<string, string> = { size: "大きさ", frames: "フレーム数", fps: "再生の速さ", loop: "ループ" };

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function section(root: JsonObject, key: string): JsonObject {
  const value = root[key];
  return isObject(value) ? value : {};
}

function same(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 短く書ける値（数値、文字列、真偽値、数値 2 個の配列）なら、その表記。書けなければ null。 */
function brief(value: JsonValue | undefined): string | null {
  if (typeof value === "number") return String(Number(value.toFixed(4)));
  if (typeof value === "boolean") return value ? "オン" : "オフ";
  if (typeof value === "string") return value.length <= 24 ? value : null;
  if (Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === "number")) return `${value[0]}×${value[1]}`;
  return null;
}

/** 「A が X から Y になりました。」。値を短く書けなければ「A が変わりました。」。 */
function changed(subject: string, before: JsonValue | undefined, after: JsonValue | undefined): string {
  const from = brief(before);
  const to = brief(after);
  return from !== null && to !== null ? `${subject}が ${from} から ${to} になりました。` : `${subject}が変わりました。`;
}

/** params の値。長い書き方なら value。 */
function paramValue(entry: JsonValue | undefined): JsonValue | undefined {
  return isObject(entry) ? entry.value : entry;
}

/** 2 つの中身（どちらも JSON として読めるもの）を比べる。 */
export function describeChanges(beforeText: string, afterText: string): Changes {
  let before: JsonValue;
  let after: JsonValue;
  try {
    before = JSON.parse(beforeText) as JsonValue;
    after = JSON.parse(afterText) as JsonValue;
  } catch {
    return { lines: [], nodes: [] };
  }
  if (!isObject(before) || !isObject(after)) return { lines: [], nodes: [] };

  const lines: string[] = [];
  const nodes: string[] = [];

  // ノード。
  const oldNodes = section(before, "nodes");
  const newNodes = section(after, "nodes");
  for (const [id, node] of Object.entries(newNodes)) {
    const old = oldNodes[id];
    if (old === undefined) {
      lines.push(`ノード ${id} が追加されました。`);
      nodes.push(id);
      continue;
    }
    if (same(old, node) || !isObject(old) || !isObject(node)) {
      if (!same(old, node)) nodes.push(id);
      continue;
    }
    nodes.push(id);
    if (old.type !== node.type) {
      lines.push(`${id} の種類が ${String(old.type)} から ${String(node.type)} になりました。`);
      continue;
    }
    // 部品を使っているノード（SPEC 2.6）の欄の名前は、部品の定義（新しい中身）から引く。
    const def = registryFor(afterText).get(String(node.type));
    for (const key of new Set([...Object.keys(old), ...Object.keys(node)])) {
      if (same(old[key], node[key])) continue;
      if (key === "comment") {
        lines.push(`${id} のコメントが変わりました。`);
        continue;
      }
      const input = def?.inputs[key];
      const param = def?.params[key];
      // 部品の調整値の名前は、部品に書いたラベルそのまま。
      const label = input ? shortLabel(input.doc) : param ? (partName(String(node.type)) !== null ? param.doc : shortLabel(param.doc)) : key;
      if (input) {
        const from = typeof old[key] === "string" ? old[key] : "なし";
        const to = typeof node[key] === "string" ? node[key] : "なし";
        lines.push(`${id} の${label}（${key}）のつなぎ先が ${from} から ${to} になりました。`);
        continue;
      }
      // 書かれていない値は、既定値。
      const fallback = param?.default as JsonValue | undefined;
      lines.push(changed(`${id} の${label}`, old[key] ?? fallback, node[key] ?? fallback));
    }
  }
  for (const id of Object.keys(oldNodes)) {
    if (newNodes[id] === undefined) lines.push(`ノード ${id} がなくなりました。`);
  }

  // 部品。中が変わったら、その部品を使っているノードにも、変更の印を付ける。
  const oldParts = section(before, "parts");
  const newParts = section(after, "parts");
  const partLabel = (name: string, part: JsonValue | undefined): string => (isObject(part) && typeof part.label === "string" ? `部品「${part.label}」` : `部品 ${name} `);
  for (const [name, part] of Object.entries(newParts)) {
    const old = oldParts[name];
    if (same(old, part)) continue;
    lines.push(old === undefined ? `${partLabel(name, part)}が追加されました。` : `${partLabel(name, part)}の中が変わりました。`);
    for (const [id, node] of Object.entries(newNodes)) {
      if (isObject(node) && partName(String(node.type)) === name && !nodes.includes(id)) nodes.push(id);
    }
  }
  for (const name of Object.keys(oldParts)) {
    if (newParts[name] === undefined) lines.push(`${partLabel(name, oldParts[name])}がなくなりました。`);
  }

  // 調整値。
  const oldParams = section(before, "params");
  const newParams = section(after, "params");
  for (const [name, entry] of Object.entries(newParams)) {
    const old = oldParams[name];
    const label = isObject(entry) && typeof entry.label === "string" ? `調整値「${entry.label}」` : `調整値 $${name}`;
    if (old === undefined) lines.push(`${label}が追加されました。`);
    else if (!same(paramValue(old), paramValue(entry))) lines.push(changed(label, paramValue(old), paramValue(entry)));
    else if (!same(old, entry)) lines.push(`${label}の設定が変わりました。`);
  }
  for (const name of Object.keys(oldParams)) {
    if (newParams[name] === undefined) lines.push(`調整値 $${name} がなくなりました。`);
  }

  // キャンバスと説明。
  const oldCanvas = section(before, "canvas");
  const newCanvas = section(after, "canvas");
  for (const key of new Set([...Object.keys(oldCanvas), ...Object.keys(newCanvas)])) {
    if (!same(oldCanvas[key], newCanvas[key])) lines.push(changed(`キャンバスの${CANVAS_LABELS[key] ?? key}`, oldCanvas[key], newCanvas[key]));
  }
  if (!same(before.description, after.description)) lines.push("説明が変わりました。");
  if (lines.length === 0 && !same(before.layout, after.layout)) lines.push("ノードの位置が変わりました。");
  if (lines.length === 0) lines.push("書き方だけが変わりました。グラフの内容は同じです。");

  if (lines.length > MAX_LINES) {
    const rest = lines.length - (MAX_LINES - 1);
    lines.splice(MAX_LINES - 1, rest, `ほかに ${rest} 件の変更があります。`);
  }
  return { lines, nodes };
}
