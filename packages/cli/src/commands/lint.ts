// `fxgraph lint <file または フォルダ>... [--strict] [--json]`（Wave 16）。
// ブラウザを起動せず、検証・ループ周期性・直書きカラー・params の min/max 欠落・未使用要素を静的診断する。

import { parseArgs } from "node:util";
import { lintGraphText, registry, type LintIssue } from "@fxgraph/core";
import { CliError } from "../errors";
import { formatTable, readGraphFile } from "../format";
import { expandPaths } from "./render";

const USAGE = "`fxgraph lint <file または フォルダ>... [--strict] [--json]` の形で実行する。";

export interface LintFileResult {
  file: string;
  ok: boolean;
  errors: number;
  warnings: number;
  infos: number;
  issues: LintIssue[];
}

export async function runLint(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      strict: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "lint", "リントするグラフファイルかフォルダを指定してください。", USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "lint", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const strict = values.strict === true;
  const asJson = values.json === true;
  const results: LintFileResult[] = [];
  let totalErrors = 0;
  let totalWarnings = 0;
  let totalInfos = 0;

  for (const file of files) {
    const text = readGraphFile(file);
    const report = lintGraphText(text, registry);
    const ok = report.errors === 0 && (!strict || report.warnings === 0);
    results.push({ file, ok, errors: report.errors, warnings: report.warnings, infos: report.infos, issues: report.issues });
    totalErrors += report.errors;
    totalWarnings += report.warnings;
    totalInfos += report.infos;
  }

  const allOk = totalErrors === 0 && (!strict || totalWarnings === 0);
  const payload = {
    version: 1,
    ok: allOk,
    totalFiles: results.length,
    errors: totalErrors,
    warnings: totalWarnings,
    infos: totalInfos,
    files: results,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    console.log(`lint ${results.length} 件（エラー ${totalErrors} / 警告 ${totalWarnings} / 提案 ${totalInfos}）`);
    for (const r of results) {
      if (r.issues.length === 0) continue;
      console.log(`\n${r.file}:`);
      for (const issue of r.issues) {
        const tag = issue.severity === "error" ? "error" : issue.severity === "warning" ? "warn " : "info ";
        console.log(`  ${tag} ${issue.code} (${issue.path}): ${issue.message}`);
        if (issue.hint) console.log(`        ヒント: ${issue.hint}`);
      }
    }
    if (results.length > 1) {
      console.log("");
      console.log(
        formatTable([
          ["file", "errors", "warnings", "infos", "status"],
          ...results.map((r) => [r.file, String(r.errors), String(r.warnings), String(r.infos), r.ok ? "OK" : "NG"]),
        ]),
      );
    }
  }
  return allOk ? 0 : 1;
}
