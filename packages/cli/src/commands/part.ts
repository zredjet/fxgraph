// 部品（parts）の一覧と別ファイルからの取り込み（`fxgraph part list` / `fxgraph part import`）。

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseJson, registry, suggest, validateText, type JsonObject, type JsonValue } from "@fxgraph/core";
import { EditError, importPart } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PartSummary {
  name: string;
  type: string;
  label: string;
  comment: string;
  inputs: string[];
  params: string[];
  nodes: number;
}

function readParts(text: string, file: string): PartSummary[] {
  const parsed = parseJson(text);
  if (!isObject(parsed.value)) {
    throw new CliError("E_PARSE", file, `${file} を JSON オブジェクトとして読めません。`, "`fxgraph validate` で構文エラーを確かめる。");
  }
  const rawParts = parsed.value.parts;
  if (rawParts === undefined) return [];
  if (!isObject(rawParts)) {
    throw new CliError("E_TYPE", `${file}:parts`, '"parts" がオブジェクトではありません。');
  }
  const result: PartSummary[] = [];
  for (const [name, raw] of Object.entries(rawParts)) {
    if (!isObject(raw)) continue;
    const label = typeof raw.label === "string" ? raw.label : name;
    const comment = typeof raw.comment === "string" ? raw.comment : "";
    const inputs = Array.isArray(raw.inputs) ? raw.inputs.filter((item): item is string => typeof item === "string") : [];
    const params = isObject(raw.params) ? Object.keys(raw.params) : [];
    const nodes = isObject(raw.nodes) ? Object.keys(raw.nodes).length : 0;
    result.push({ name, type: `part.${name}`, label, comment, inputs, params, nodes });
  }
  return result;
}

function runList(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: { json: { type: "boolean" } },
    allowPositionals: true,
  });
  const file = positionals[0];
  if (!file || positionals.length > 1) {
    throw new CliError("E_ARGS", "part list", "グラフファイルを 1 つ指定します。", "`fxgraph part list <file> [--json]` の形で実行する。");
  }
  const parts = readParts(readGraphFile(file), file);
  if (values.json) {
    console.log(JSON.stringify(parts, null, 2));
    return 0;
  }
  if (parts.length === 0) {
    console.log(`${file} に部品（parts）はありません。`);
    return 0;
  }
  console.log(
    formatTable([
      ["部品", "ラベル", "入力", "調整値", "ノード数", "説明"],
      ...parts.map((part) => [part.type, part.label, part.inputs.join("、") || "なし", part.params.join("、") || "なし", String(part.nodes), part.comment || "—"]),
    ]),
  );
  return 0;
}

function runImport(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: {
      as: { type: "string" },
      force: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const [target, source, partName] = positionals;
  if (!target || !source || !partName || positionals.length > 3) {
    throw new CliError(
      "E_ARGS",
      "part import",
      "取り込み先・取り込み元・部品名の 3 つを指定します。",
      "`fxgraph part import <target.fx.json> <source.fx.json> <partName> [--as <別名>] [--force]` の形で実行する。",
    );
  }
  const targetText = readGraphFile(target);
  const sourceText = readGraphFile(source);
  const sourceParts = readParts(sourceText, source);
  const normalizedName = partName.startsWith("part.") ? partName.slice("part.".length) : partName;
  if (!sourceParts.some((part) => part.name === normalizedName)) {
    const names = sourceParts.map((part) => part.name);
    const near = suggest(normalizedName, names);
    const list = names.length > 0 ? `あるのは ${names.join("、")} です。` : `${source} に部品はありません。`;
    throw new CliError("E_ARGS", partName, `${source} に部品 "${normalizedName}" がありません。${list}`, near ? `"${near}" を指定する。` : "`fxgraph part list <source>` で一覧を確かめる。");
  }

  let imported: { text: string; name: string; addedParams: string[] };
  try {
    imported = importPart(targetText, sourceText, normalizedName, {
      ...(values.as !== undefined ? { as: values.as } : {}),
      ...(values.force ? { overwrite: true } : {}),
    });
  } catch (error) {
    if (error instanceof EditError) {
      throw new CliError(error.code, target, error.message);
    }
    throw error;
  }

  const result = validateText(imported.text, registry, { image: new ImageStore(target).info });
  if (!result.ok) {
    for (const issue of result.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(result.issues);
    throw new CliError(
      "E_VALIDATE",
      target,
      `部品を取り込んだ後の検証でエラーが出たため、${target} は書き換えていません（エラー ${errors} 件、警告 ${warnings} 件）。`,
      "部品の定義や取り込み先ファイルのエラーを直してから再実行する。",
    );
  }

  try {
    writeFileSync(target, imported.text);
  } catch (error) {
    throw new CliError("E_WRITE", target, `ファイルを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }

  const renamed = imported.name !== normalizedName ? `（別名 part.${imported.name}）` : "";
  const extraParams = imported.addedParams.length > 0 ? `（依存 params も取り込み: ${imported.addedParams.join("、")}）` : "";
  console.log(`imported part.${normalizedName}${renamed} ← ${source} → ${target}${extraParams}`);
  console.log(`使い方: nodes に "type": "part.${imported.name}" のノードを足してつなぐ。`);
  return 0;
}

/** `fxgraph part <list|import> ...` */
export function runPart(args: string[]): number {
  const [sub, ...rest] = args;
  switch (sub) {
    case "list":
      return runList(rest);
    case "import":
      return runImport(rest);
    default:
      throw new CliError(
        "E_ARGS",
        sub ?? "part",
        sub ? `part に "${sub}" というサブコマンドはありません。` : "part のサブコマンド（list / import）を指定してください。",
        "`fxgraph part list <file>` または `fxgraph part import <target> <source> <partName>` を使う。",
      );
  }
}
