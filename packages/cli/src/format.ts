import { readFileSync } from "node:fs";
import type { Issue } from "@fxgraph/core";
import { CliError } from "./errors";

/** 問題 1 件を表示用の文字列にする（SPEC 10.1）。 */
export function formatIssue(issue: { severity: string; code: string; path: string; message: string; hint?: string }): string {
  const lines = [`${issue.severity} ${issue.code} ${issue.path}`.trimEnd()];
  for (const line of issue.message.split("\n")) lines.push(`  ${line}`);
  if (issue.hint) lines.push(`  直し方: ${issue.hint}`);
  return lines.join("\n");
}

export function countIssues(issues: readonly Issue[]): { errors: number; warnings: number } {
  const errors = issues.filter((issue) => issue.severity === "error").length;
  return { errors, warnings: issues.length - errors };
}

export function readGraphFile(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new CliError("E_FILE", file, "ファイルがありません。", "パスを確かめる。");
    if (code === "EISDIR") throw new CliError("E_FILE", file, "ファイルではなくディレクトリです。", "`.fx.json` のファイルを指定する。");
    throw new CliError("E_FILE", file, `ファイルを読めません（${code ?? String(error)}）。`);
  }
}

/** オブジェクトも配列も 1 行で書く JSON。`{ "from": 0, "to": 1 }`、`[0.5, 0.5]` のように、SPEC の書き方に合わせる。 */
export function inlineJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inlineJson).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    return entries.length === 0 ? "{}" : `{ ${entries.map(([key, item]) => `${JSON.stringify(key)}: ${inlineJson(item)}`).join(", ")} }`;
  }
  return JSON.stringify(value);
}

/**
 * グラフをファイルに書く形にする。params とノードを 1 行に 1 つずつ書く（examples/ と同じ書き方）。
 * 差分が読みやすく、Claude が 1 行単位で直せる。
 */
export function formatGraph(graph: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(graph)) {
    if ((key === "params" || key === "nodes" || key === "layout") && typeof value === "object" && value !== null) {
      const entries = Object.entries(value).map(([name, item]) => `    ${JSON.stringify(name)}: ${inlineJson(item)}`);
      lines.push(entries.length === 0 ? `  ${JSON.stringify(key)}: {}` : `  ${JSON.stringify(key)}: {\n${entries.join(",\n")}\n  }`);
    } else {
      lines.push(`  ${JSON.stringify(key)}: ${inlineJson(value)}`);
    }
  }
  return `{\n${lines.join(",\n")}\n}\n`;
}

/** 端末での表示幅。全角の文字を 2 と数える。 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1;
  return width;
}

export function padEnd(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

/** 表を、列の幅をそろえて文字列にする。最後の列は詰めない。 */
export function formatTable(rows: readonly (readonly string[])[], indent = "  "): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, displayWidth(cell));
    });
  }
  return rows
    .map((row) => indent + row.map((cell, i) => (i === row.length - 1 ? cell : padEnd(cell, widths[i]!))).join("  ").trimEnd())
    .join("\n");
}

/** 連続する番号をまとめる。[9, 10, 11, 12, 15] → "9〜12、15"。 */
export function formatFrameRanges(frames: readonly number[]): string {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < frames.length; i++) {
    if (i + 1 < frames.length && frames[i + 1] === frames[i]! + 1) continue;
    parts.push(start === i ? `${frames[i]}` : `${frames[start]}〜${frames[i]}`);
    start = i + 1;
  }
  return parts.join("、");
}
