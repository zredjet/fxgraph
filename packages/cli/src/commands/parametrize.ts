// `fxgraph parametrize <file> [--write | --out <file>] [--json]`（Wave 14）。
// グラフ内の直書き色・主要サイズ・強度・seed を解析し、人間が GUI スライダーで調整しやすい `params` へ安全昇格する。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { registry, validateText } from "@fxgraph/core";
import { parametrizeGraph } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";

const USAGE = "`fxgraph parametrize <file> [--write | --out <file>] [--json]` の形で実行する。";

export async function runParametrize(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      write: { type: "boolean" },
      out: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "parametrize", "params へ自動昇格するグラフファイルを 1 つ指定してください。", USAGE);
  }
  const file = positionals[0]!;
  const doWrite = values.write === true;
  const outPath = values.out;
  const asJson = values.json === true;
  if (doWrite && outPath) {
    throw new CliError("E_ARGS", "--out", "--out と --write は同時に指定できません。");
  }

  const originalText = readGraphFile(file);
  const images = new ImageStore(file);
  const validated = validateText(originalText, registry, { image: images.info });
  if (!validated.ok) {
    for (const issue of validated.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(validated.issues);
    console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
    return 1;
  }

  let result;
  try {
    result = parametrizeGraph(originalText, registry);
  } catch (error) {
    throw new CliError("E_RENDER", file, error instanceof Error ? error.message : String(error));
  }

  const dest = outPath ?? (doWrite ? file : null);
  let savedTo: string | null = null;
  if (dest && result.promoted.length > 0) {
    const recheck = validateText(result.text, registry, { image: images.info });
    if (!recheck.ok) {
      throw new CliError("E_RENDER", dest, `再検証に失敗したため保存を中止しました: ${recheck.issues[0]?.message ?? ""}`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, result.text, "utf8");
    savedTo = dest;
  }

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({ version: 1, file, promotedCount: result.promoted.length, savedTo, promoted: result.promoted }, null, 2)}\n`,
    );
  } else if (result.promoted.length === 0) {
    console.log(`parametrize ${file}: 昇格対象の直書きパラメータはありません（すでに params 化済み）。`);
  } else {
    console.log(
      `parametrize ${file}: ${result.promoted.length} 件の調整パラメータを抽出${savedTo ? ` → ${savedTo} へ保存` : "（ドライラン。--write または --out で保存）"}`,
    );
    console.log(
      formatTable([
        ["param", "type", "value", "label", "targets"],
        ...result.promoted.map((p) => [`$${p.name}`, p.type, String(p.value), p.label, p.targets.join(", ")]),
      ]),
    );
  }
  return 0;
}
