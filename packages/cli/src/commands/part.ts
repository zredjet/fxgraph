// 部品（parts）の一覧・別ファイルからの取り込み・既存ノード群の部品抽出（`fxgraph part list|import|extract`）。

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseJson, registry, suggest, suggestPartClusters, validateText, type JsonObject, type JsonValue, type NodeDef } from "@fxgraph/core";
import { EditError, createPart, importPart, partPlan } from "@fxgraph/core/edit";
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
    throw new CliError("E_PARSE", file, `${file} を JSON オブジェクトとして読めません。`, "`fxgraph validate` で構文エラーを確認する。");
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
    throw new CliError("E_ARGS", partName, `${source} に部品 "${normalizedName}" がありません。${list}`, near ? `"${near}" を指定する。` : "`fxgraph part list <source>` で一覧を確認する。");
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
      "部品の定義や取り込み先ファイルのエラーを修正してから再実行する。",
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
  console.log(`使い方: nodes に "type": "part.${imported.name}" のノードを追加してつなぐ。`);
  return 0;
}

function runExtract(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: {
      nodes: { type: "string" },
      auto: { type: "boolean" },
      label: { type: "string" },
      write: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const file = positionals[0];
  let partName = positionals[1];
  const usage = "`fxgraph part extract <file.fx.json> [partName] (--nodes <id1,id2,...> | --auto) [--label <表示名>] [--write] [--json]` の形で実行する。";
  if (!file || positionals.length > 2) {
    throw new CliError("E_ARGS", "part extract", "対象ファイルと（任意の）部品名を指定してください。", usage);
  }
  const auto = values.auto === true;
  const rawNodeArg = values.nodes?.trim();
  if (!auto && !rawNodeArg) {
    throw new CliError("E_ARGS", "part extract", "--nodes <id1,id2,...> または --auto のどちらかを指定してください。", usage);
  }
  if (auto && rawNodeArg) {
    throw new CliError("E_ARGS", "part extract", "--nodes と --auto は同時には使えません。", "どちらか一方を指定する。");
  }

  const original = readGraphFile(file);
  const parsed = parseJson(original);
  if (!isObject(parsed.value) || !isObject(parsed.value.nodes)) {
    throw new CliError("E_PARSE", file, `${file} を有効なグラフ JSON として読めません。`, "`fxgraph validate` で構文エラーを確認する。");
  }
  const rawNodes = parsed.value.nodes;
  const rawParts = isObject(parsed.value.parts) ? parsed.value.parts : {};
  const images = new ImageStore(file);
  const preValidated = validateText(original, registry, { image: images.info });
  if (!preValidated.ok) {
    for (const issue of preValidated.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(preValidated.issues);
    throw new CliError(
      "E_VALIDATE",
      file,
      `元のグラフに検証エラーがあるため部品抽出できません（エラー ${errors} 件、警告 ${warnings} 件）。`,
      "先に `fxgraph validate` のエラーを修正してから `part extract` を実行する。",
    );
  }
  const extendedRegistry = new Map<string, NodeDef>(registry);
  for (const [name, def] of preValidated.parts) extendedRegistry.set(`part.${name}`, def);

  let selectedIds: string[];
  if (auto) {
    const clusters = suggestPartClusters(rawNodes, rawParts, extendedRegistry);
    if (clusters.length === 0) {
      throw new CliError(
        "E_ARGS",
        file,
        "自動抽出できる単一出口の連結ノード群（3〜10 ノード）が見つかりませんでした。",
        "`--nodes <id1,id2,...>` で抽出したいノード ID を明示指定する。",
      );
    }
    const chosen = clusters[0]!;
    selectedIds = chosen.nodes;
    if (!partName) partName = chosen.name;
  } else {
    selectedIds = [
      ...new Set(
        rawNodeArg!
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
      ),
    ];
    if (selectedIds.length === 0) {
      throw new CliError("E_ARGS", "--nodes", "--nodes に 1 つ以上のノード ID をカンマ区切りで指定してください。", usage);
    }
    if (!partName) {
      const base = selectedIds[selectedIds.length - 1]!.replace(/[^a-zA-Z0-9_]/g, "");
      const head = base ? base[0]!.toLowerCase() + base.slice(1) : "subfx";
      const safeHead = /^[a-z]/.test(head) ? head : `part_${head}`;
      partName = `${safeHead}Part`;
      for (let i = 2; partName in rawParts; i++) partName = `${safeHead}Part${i}`;
    }
  }
  if (partName.startsWith("part.")) partName = partName.slice("part.".length);

  let plan: ReturnType<typeof partPlan>;
  let extracted: { text: string; id: string };
  try {
    plan = partPlan(original, extendedRegistry, selectedIds);
    extracted = createPart(original, extendedRegistry, selectedIds, partName, values.label);
  } catch (error) {
    if (error instanceof EditError) {
      throw new CliError(error.code, file, error.message, "単一出口のノード群（出力ノード除外）と有効な英小文字始まりの部品名を指定する。");
    }
    throw error;
  }

  const afterValidated = validateText(extracted.text, registry, { image: images.info });
  if (!afterValidated.ok) {
    for (const issue of afterValidated.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(afterValidated.issues);
    throw new CliError(
      "E_VALIDATE",
      file,
      `部品抽出後の検証でエラーが出たため、${file} は書き換えていません（エラー ${errors} 件、警告 ${warnings} 件）。`,
      "抽出するノードの組み合わせを見直してから再実行する。",
    );
  }

  const afterParsed = parseJson(extracted.text);
  const afterNodesCount =
    isObject(afterParsed.value) && isObject(afterParsed.value.nodes)
      ? Object.keys(afterParsed.value.nodes).length
      : Object.keys(rawNodes).length - selectedIds.length + 1;

  const doWrite = values.write === true;
  if (doWrite) {
    try {
      writeFileSync(file, extracted.text, "utf8");
    } catch (error) {
      throw new CliError("E_WRITE", file, `ファイルを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, "出力先の書き込み権限を確認する。", 2);
    }
  }

  const report = {
    file,
    written: doWrite,
    partName,
    partType: `part.${partName}`,
    instanceId: extracted.id,
    extractedNodes: selectedIds,
    inputs: plan.inputs,
    out: plan.out,
    topLevelNodesBefore: Object.keys(rawNodes).length,
    topLevelNodesAfter: afterNodesCount,
  };
  if (values.json === true) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  const verb = doWrite ? "extracted" : "dry-run extract";
  console.log(
    `${verb} part.${partName}（${selectedIds.length} ノード → 1 ノード "${extracted.id}"、トップレベル ${report.topLevelNodesBefore} → ${report.topLevelNodesAfter}）`,
  );
  console.log(`  抽出ノード: ${selectedIds.join(", ")}`);
  console.log(`  入力: ${plan.inputs.length > 0 ? plan.inputs.map((i) => `${i.name} ← ${i.source}`).join("、") : "なし"} / 出力: ${plan.out}`);
  if (!doWrite) {
    console.log(`  適用するには --write を付けて再実行してください。`);
  }
  return 0;
}

/** `fxgraph part <list|import|extract> ...` */
export function runPart(args: string[]): number {
  const [sub, ...rest] = args;
  switch (sub) {
    case "list":
      return runList(rest);
    case "import":
      return runImport(rest);
    case "extract":
      return runExtract(rest);
    default:
      throw new CliError(
        "E_ARGS",
        sub ?? "part",
        sub ? `part に "${sub}" というサブコマンドはありません。` : "part のサブコマンド（list / import / extract）を指定してください。",
        "`fxgraph part list <file>`、`fxgraph part import <target> <source> <partName>`、または `fxgraph part extract <file> --auto --write` を使う。",
      );
  }
}
