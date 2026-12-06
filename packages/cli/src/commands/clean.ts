// `fxgraph clean <file または フォルダ>... [--write] [--no-layout] [--no-groups] [--json]`（Wave 12）。
// 未使用ノード（W_UNREACHABLE）・未使用 params（W_UNUSED_PARAM）・孤立 layout / groups 参照を
// CST 編集で安全に掃除する。既定はドライラン（変更内容の報告のみ）、--write で検証後に書き戻す。

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { registry, validateText } from "@fxgraph/core";
import { cleanGraphCst } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { expandPaths } from "./render";

const USAGE = "`fxgraph clean <file または フォルダ>... [--write] [--no-layout] [--no-groups] [--json]` の形で実行する。";

export interface CleanFileReport {
  file: string;
  changed: boolean;
  written: boolean;
  removedNodes: string[];
  removedParams: string[];
  removedLayout: string[];
  prunedGroups: string[];
  error?: string;
}

export async function runClean(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      write: { type: "boolean" },
      "no-layout": { type: "boolean" },
      "no-groups": { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "clean", "整理するグラフファイルかフォルダを指定してください。", USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "clean", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const doWrite = values.write === true;
  const pruneLayout = values["no-layout"] !== true;
  const pruneGroups = values["no-groups"] !== true;
  const asJson = values.json === true;

  const reports: CleanFileReport[] = [];
  let hadError = false;

  for (const file of files) {
    const text = readGraphFile(file);
    const images = new ImageStore(file);
    const validated = validateText(text, registry, { image: images.info });
    if (!validated.ok) {
      hadError = true;
      const err = validated.issues.find((i) => i.severity === "error");
      if (!asJson) {
        for (const issue of validated.issues) console.error(formatIssue(issue));
      }
      reports.push({
        file,
        changed: false,
        written: false,
        removedNodes: [],
        removedParams: [],
        removedLayout: [],
        prunedGroups: [],
        error: err?.message ?? "検証エラー",
      });
      continue;
    }

    let current = text;
    const removedNodes: string[] = [];
    const removedParams: string[] = [];
    const removedLayout: string[] = [];
    const prunedGroups: string[] = [];
    let currentValidation = validated;

    // 未接続ノード削除により新たに未使用となる params も連鎖的に掃除するため、収束するまで最大 4 パス回す。
    for (let pass = 0; pass < 4; pass++) {
      const unreachableNodes = currentValidation.issues
        .filter((i) => i.code === "W_UNREACHABLE" && i.path.startsWith("nodes."))
        .map((i) => i.path.slice("nodes.".length))
        .filter((id) => !id.includes("."));
      const unusedParams = currentValidation.issues
        .filter((i) => i.code === "W_UNUSED_PARAM" && i.path.startsWith("params."))
        .map((i) => i.path.slice("params.".length))
        .filter((name) => !name.includes("."));

      const cleaned = cleanGraphCst(current, registry, {
        removeNodes: unreachableNodes,
        removeParams: unusedParams,
        pruneLayout,
        pruneGroups,
      });
      removedNodes.push(...cleaned.removedNodes);
      removedParams.push(...cleaned.removedParams);
      removedLayout.push(...cleaned.removedLayout);
      prunedGroups.push(...cleaned.prunedGroups);
      if (cleaned.text === current) break;
      current = cleaned.text;
      currentValidation = validateText(current, registry, { image: images.info });
      if (!currentValidation.ok) break;
    }

    const changed = current !== text;
    let written = false;

    if (changed && doWrite) {
      const recheck = currentValidation;
      if (!recheck.ok) {
        hadError = true;
        const firstErr = recheck.issues.find((i) => i.severity === "error");
        reports.push({
          file,
          changed: false,
          written: false,
          removedNodes: [],
          removedParams: [],
          removedLayout: [],
          prunedGroups: [],
          error: `掃除後の再検証に失敗したため保存しませんでした: ${firstErr?.message ?? "検証エラー"}`,
        });
        continue;
      }
      writeFileSync(file, current, "utf8");
      written = true;
    }

    reports.push({
      file,
      changed,
      written,
      removedNodes,
      removedParams,
      removedLayout,
      prunedGroups,
    });
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ version: 1, write: doWrite, files: reports }, null, 2)}\n`);
  } else {
    const changedCount = reports.filter((r) => r.changed).length;
    console.log(
      `clean ${reports.length} 件（${doWrite ? "書き戻しモード" : "確認のみ — 適用するには --write を付ける"}、対象 ${changedCount} 件）`,
    );
    console.log(
      formatTable([
        ["file", "status", "unused nodes", "unused params", "layout/groups"],
        ...reports.map((r) => [
          r.file,
          r.error ? "ERR" : r.written ? "CLEANED" : r.changed ? "CANDIDATE" : "CLEAN",
          r.removedNodes.join(", ") || "—",
          r.removedParams.join(", ") || "—",
          [...r.removedLayout.map((id) => `layout:${id}`), ...r.prunedGroups.map((g) => `group:${g}`)].join(", ") || "—",
        ]),
      ]),
    );
  }

  return hadError ? 1 : 0;
}
