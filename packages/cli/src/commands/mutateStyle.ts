// `fxgraph mutate-style <file> --style pixel|anime|painterly|holo|ink [--out <file> | --write] [--json]`（Wave 17）。
// 既存グラフの出力直前に検証済みポストプロセス段を CST 編集で組み込み、画風を自動変換する。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { registry, validateText } from "@fxgraph/core";
import { STYLE_PRESETS, STYLE_PRESET_NAMES, mutateStyleGraphText, type StylePresetName } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";

const USAGE = "`fxgraph mutate-style <file> --style pixel|anime|painterly|holo|ink [--out <file> | --write] [--json]` の形で実行する。";

export async function runMutateStyle(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      style: { type: "string" },
      out: { type: "string" },
      write: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "mutate-style", "変換するグラフファイルを 1 つ指定してください。", USAGE);
  }
  const styleRaw = values.style?.trim();
  if (!styleRaw || !STYLE_PRESET_NAMES.includes(styleRaw as StylePresetName)) {
    throw new CliError(
      "E_ARGS",
      "--style",
      `--style には ${STYLE_PRESET_NAMES.join(" / ")} のいずれかを指定してください。`,
      USAGE,
    );
  }
  const style = styleRaw as StylePresetName;
  const doWrite = values.write === true;
  const outPath = values.out;
  const asJson = values.json === true;
  if (doWrite && outPath) {
    throw new CliError("E_ARGS", "--out", "--out と --write は同時に指定できません。");
  }

  const file = positionals[0]!;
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
    result = mutateStyleGraphText(originalText, registry, style);
  } catch (error) {
    throw new CliError("E_RENDER", file, error instanceof Error ? error.message : String(error));
  }

  const dest = outPath ?? (doWrite ? file : null);
  let savedTo: string | null = null;
  if (dest) {
    const recheck = validateText(result.text, registry, { image: images.info });
    if (!recheck.ok) {
      throw new CliError("E_RENDER", dest, `再検証に失敗したため保存を中止しました: ${recheck.issues[0]?.message ?? ""}`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, result.text, "utf8");
    savedTo = dest;
  }

  const def = STYLE_PRESETS[style];
  if (asJson) {
    process.stdout.write(
      `${JSON.stringify(
        {
          version: 1,
          file,
          style,
          label: def.label,
          addedNodes: result.addedNodes,
          rewiredOutputs: result.rewiredOutputs,
          savedTo,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    console.log(
      `mutate-style ${file}: "${style}"（${def.label}）を適用${savedTo ? ` → ${savedTo} へ保存` : "（ドライラン。--out または --write で保存）"}`,
    );
    console.log(
      formatTable([
        ["項目", "値"],
        ["スタイル", `${style}（${def.description}）`],
        ["追加ノード", result.addedNodes.join(" -> ")],
        ["再配線出力", result.rewiredOutputs.join(", ")],
      ]),
    );
  }
  return 0;
}
