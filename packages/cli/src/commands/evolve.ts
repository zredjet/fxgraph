// `fxgraph evolve <file> [--count 8] [--mutate 0.25] [--seed 1] [--only p1,p2] [--no-warnings] [--out <dir>] [--save-variants <k>] [--jobs <n>] [--json]`（Wave 14 / Wave 22）。
// グラフの params を決定的に変異させて複数案を一括描画・score 自動採点し、上位案を比較コンタクトシート＆JSON・variants へ出力する。

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  compileGraph,
  evaluateVisualScore,
  parseJson,
  registry,
  suggest,
  validateText,
  type JsonValue,
  type QualityBreakdown,
  type QualityGrade,
} from "@fxgraph/core";
import { collectMutableParams, mutateParamOverrides, removeVariant, setVariant, type MutableParamSpec } from "@fxgraph/core/edit";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { composeSweepSheet, compositeOver, type SweepRow } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import type { Override } from "../overrides";
import { encodePng } from "../png";
import { applyOverrides, graphName } from "./render";
import { parseScoreProfile } from "./score";

const USAGE =
  "`fxgraph evolve <file> [--count <1-24>] [--mutate <0.05-1>] [--seed <n>] [--only <p1,p2,...>] [--no-warnings] [--profile default|ui-glass|light-bg] [--out <dir>] [--save-variants <k>] [--jobs <n>] [--json]` の形で実行する。";

function parseOnlyOption(rawList: readonly string[] | undefined): string[] {
  if (!rawList || rawList.length === 0) return [];
  const names: string[] = [];
  for (const chunk of rawList) {
    for (const part of chunk.split(",")) {
      const trimmed = part.trim();
      if (trimmed && !names.includes(trimmed)) names.push(trimmed);
    }
  }
  if (names.length === 0) {
    throw new CliError("E_ARGS", "--only", "--only にパラメータ名を指定してください。", "`--only color,glow` のようにカンマ区切りで書く。");
  }
  return names;
}

function mutateCandidate(specs: readonly MutableParamSpec[], seed: number, candidateIndex: number, mutate: number): Override[] {
  const map = mutateParamOverrides(specs, seed, candidateIndex, mutate);
  return Object.entries(map).map(([name, value]) => ({
    name,
    value,
    text: typeof value === "string" ? value : String(value),
  }));
}

export interface EvolveCandidateReport {
  id: string;
  rank: number;
  isBaseline: boolean;
  score: number;
  grade: QualityGrade;
  breakdown: QualityBreakdown;
  warnings: string[];
  overrides: Record<string, JsonValue>;
}

export async function runEvolve(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      count: { type: "string" },
      mutate: { type: "string" },
      seed: { type: "string" },
      only: { type: "string", multiple: true },
      "no-warnings": { type: "boolean" },
      profile: { type: "string" },
      out: { type: "string" },
      "save-variants": { type: "string" },
      jobs: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "evolve", "探索するグラフファイルを 1 つ指定してください。", USAGE);
  }
  const file = positionals[0]!;
  const count = values.count !== undefined ? Number(values.count) : 6;
  if (!Number.isInteger(count) || count < 1 || count > 24) {
    throw new CliError("E_ARGS", "--count", `--count は 1〜24 の整数です（実際は ${values.count}）。`);
  }
  const mutate = values.mutate !== undefined ? Number(values.mutate) : 0.3;
  if (!Number.isFinite(mutate) || mutate <= 0 || mutate > 1) {
    throw new CliError("E_ARGS", "--mutate", `--mutate は 0 より大きく 1 以下の数値です（実際は ${values.mutate}）。`);
  }
  const seed = values.seed !== undefined ? Number(values.seed) : 1;
  if (!Number.isInteger(seed)) {
    throw new CliError("E_ARGS", "--seed", `--seed は整数です（実際は ${values.seed}）。`);
  }
  const saveVariantsCount = values["save-variants"] !== undefined ? Number(values["save-variants"]) : 0;
  if (!Number.isInteger(saveVariantsCount) || saveVariantsCount < 0 || saveVariantsCount > count) {
    throw new CliError("E_ARGS", "--save-variants", `--save-variants は 0〜${count} の整数です（実際は ${values["save-variants"]}）。`);
  }
  const onlyParams = parseOnlyOption(values.only);
  const noWarnings = values["no-warnings"] === true;
  const profile = parseScoreProfile(values.profile);
  const parallelJobs = parseJobsOption(values.jobs);
  const asJson = values.json === true;

  const originalText = readGraphFile(file);
  const images = new ImageStore(file);
  const validated = validateText(originalText, registry, { image: images.info });
  if (!validated.ok || !validated.graph || validated.json === undefined) {
    for (const issue of validated.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(validated.issues);
    console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
    return 1;
  }

  const parsed = parseJson(originalText);
  const rootJson = parsed.value ?? validated.json;
  const allMutableSpecs = collectMutableParams(rootJson);
  if (allMutableSpecs.length === 0) {
    throw new CliError(
      "E_ARGS",
      "evolve",
      `"${file}" には変異可能な number / int / color 型の params がありません。`,
      "先に `fxgraph parametrize` で主要パラメータを params へ昇格してください。",
    );
  }
  if (onlyParams.length > 0) {
    const availableNames = allMutableSpecs.map((s) => s.name);
    for (const pName of onlyParams) {
      if (!availableNames.includes(pName)) {
        const near = suggest(pName, availableNames);
        throw new CliError(
          "E_ARGS",
          "--only",
          `--only のパラメータ "${pName}" は "${file}" の変異可能な params にありません。使えるのは ${availableNames.join("、")} です。`,
          near ? `--only ${near} と書く。` : `変異可能な params（${availableNames.join(", ")}）から選ぶ。`,
        );
      }
    }
  }
  const mutableSpecs = onlyParams.length > 0 ? collectMutableParams(rootJson, { only: onlyParams }) : allMutableSpecs;

  const candidates: { id: string; isBaseline: boolean; overrides: Override[]; json: JsonValue }[] = [
    { id: "base", isBaseline: true, overrides: [], json: validated.json },
  ];
  for (let i = 1; i <= count; i++) {
    const overrides = mutateCandidate(mutableSpecs, seed, i, mutate);
    const nextJson = applyOverrides(validated.json, overrides);
    const compiled = compileGraph(nextJson, registry, { image: images.info });
    if (compiled.graph && !compiled.issues.some((iss) => iss.severity === "error")) {
      candidates.push({ id: `v${i}`, isBaseline: false, overrides, json: nextJson });
    }
  }

  const name = graphName(file);
  const outDir = values.out ?? join("out", `${name}-evolve`);
  const encodedImages = images.encoded();
  const { width, height, frames: frameCount, loop } = validated.graph.canvas;

  const session = await RenderSession.launch();
  let evaluated: {
    id: string;
    isBaseline: boolean;
    overrides: Override[];
    frames: Uint8Array[];
    evalRes: ReturnType<typeof evaluateVisualScore>;
  }[];
  try {
    evaluated = await runParallel(session, candidates, parallelJobs, async (worker, cand) => {
      await worker.open(cand.json, { images: encodedImages, keepCache: true });
      const all = await worker.renderAllLayers({ layers: ["front", "back"] });
      const frames = all.back ? all.front.map((front, i) => compositeOver(all.back![i]!, front)) : all.front;
      return {
        id: cand.id,
        isBaseline: cand.isBaseline,
        overrides: cand.overrides,
        frames,
        evalRes: evaluateVisualScore(frames, width, height, loop, { profile }),
      };
    });
  } finally {
    await session.close();
  }

  // 警告ゼロかつ高スコア順でランキング（--no-warnings 指定時は警告あり候補を除外し、ベースラインは先頭行として残す）。
  const baseEntry = evaluated[0]!;
  const allVariants = evaluated.slice(1);
  const excludedEntries = noWarnings ? allVariants.filter((item) => item.evalRes.warnings.length > 0) : [];
  const survivingVariants = noWarnings ? allVariants.filter((item) => item.evalRes.warnings.length === 0) : allVariants;
  const variantsRanked = survivingVariants.sort((a, b) => {
    const cleanA = a.evalRes.warnings.length === 0 ? 1 : 0;
    const cleanB = b.evalRes.warnings.length === 0 ? 1 : 0;
    return cleanB - cleanA || b.evalRes.score - a.evalRes.score || a.id.localeCompare(b.id);
  });
  const ordered = [baseEntry, ...variantsRanked];

  const rows: SweepRow[] = ordered.map((item, idx) => ({
    label: item.isBaseline
      ? `BASE ${item.evalRes.score}${item.evalRes.grade}`
      : `#${idx} ${item.id} ${item.evalRes.score}${item.evalRes.grade}`,
    frames: item.frames,
    warnings: item.evalRes.warnings,
  }));

  const sampleCount = Math.min(frameCount, 6);
  const sampleIndices =
    sampleCount <= 1
      ? [0]
      : Array.from({ length: sampleCount }, (_, i) => Math.round((i * (frameCount - 1)) / (sampleCount - 1)));

  mkdirSync(outDir, { recursive: true });
  const darkSheet = composeSweepSheet(rows, { frameWidth: width, frameHeight: height, sampleIndices, theme: "dark" });
  const lightSheet = composeSweepSheet(rows, { frameWidth: width, frameHeight: height, sampleIndices, theme: "light" });
  const darkPath = join(outDir, `${name}.evolve.contact.png`);
  const lightPath = join(outDir, `${name}.evolve.contact.light.png`);
  const jsonPath = join(outDir, `${name}.evolve.json`);
  writeFileSync(darkPath, encodePng(darkSheet.width, darkSheet.height, darkSheet.data));
  writeFileSync(lightPath, encodePng(lightSheet.width, lightSheet.height, lightSheet.data));

  const reports: EvolveCandidateReport[] = ordered.map((item, idx) => ({
    id: item.id,
    rank: idx,
    isBaseline: item.isBaseline,
    score: item.evalRes.score,
    grade: item.evalRes.grade,
    breakdown: item.evalRes.breakdown,
    warnings: item.evalRes.warnings,
    overrides: Object.fromEntries(item.overrides.map((o) => [o.name, o.value])),
  }));

  const savedVariants: string[] = [];
  if (saveVariantsCount > 0 && variantsRanked.length > 0) {
    let patched = originalText;
    // 前回の evolveN バリアントが中途半端に残らないよう、先に既存の evolve<数字> を整理してから上位案を書き込む。
    const existingVariants =
      rootJson && typeof rootJson === "object" && !Array.isArray(rootJson) && rootJson.variants && typeof rootJson.variants === "object" && !Array.isArray(rootJson.variants)
        ? Object.keys(rootJson.variants)
        : [];
    for (const oldName of existingVariants) {
      if (/^evolve\d+$/.test(oldName)) {
        patched = removeVariant(patched, oldName);
      }
    }
    const toSave = variantsRanked.slice(0, saveVariantsCount);
    toSave.forEach((item, idx) => {
      const vName = `evolve${idx + 1}`;
      const overridesObj: Record<string, JsonValue> = Object.fromEntries(item.overrides.map((o) => [o.name, o.value]));
      patched = setVariant(patched, vName, overridesObj);
      savedVariants.push(vName);
    });
    const recheck = validateText(patched, registry, { image: images.info });
    if (!recheck.ok) {
      throw new CliError("E_RENDER", file, `バリアント保存後の再検証に失敗しました: ${recheck.issues[0]?.message ?? ""}`);
    }
    writeFileSync(file, patched, "utf8");
  }

  const excludedByWarnings = excludedEntries.map((item) => ({
    id: item.id,
    score: item.evalRes.score,
    grade: item.evalRes.grade,
    warnings: item.evalRes.warnings,
    overrides: Object.fromEntries(item.overrides.map((o) => [o.name, o.value])),
  }));

  const payload = {
    version: 1,
    file,
    profile,
    seed,
    mutate,
    ...(onlyParams.length > 0 ? { only: onlyParams } : {}),
    noWarnings,
    count: variantsRanked.length,
    excludedCount: excludedByWarnings.length,
    ...(excludedByWarnings.length > 0 ? { excludedByWarnings } : {}),
    contactSheet: darkPath,
    contactSheetLight: lightPath,
    savedVariants,
    candidates: reports,
  };
  writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    const profileNote = profile !== "default" ? `・profile=${profile}` : "";
    const onlyNote = onlyParams.length > 0 ? `・only=${onlyParams.join(",")}` : "";
    const warnNote = noWarnings ? `・警告除外 ${excludedByWarnings.length} 案` : "";
    console.log(`evolve ${file}（${variantsRanked.length} 案採用・seed=${seed}・mutate=${mutate}${profileNote}${onlyNote}${warnNote}）`);
    console.log(`  ${darkPath}  比較シート（暗い背景）`);
    console.log(`  ${lightPath}  比較シート（明るい背景）`);
    console.log(`  ${jsonPath}  採点＆パラメータ一覧 JSON`);
    if (savedVariants.length > 0) {
      console.log(`  上位 ${savedVariants.length} 案を variants へ保存: ${savedVariants.join(", ")}`);
    } else if (saveVariantsCount > 0) {
      console.error(`  注意: 条件を満たす候補が 0 案のため、variants への保存は行いませんでした。`);
    }
    console.log("");
    console.log(
      formatTable([
        ["rank", "id", "score", "grade", "warnings", "overrides"],
        ...reports.map((r) => [
          r.isBaseline ? "BASE" : `#${r.rank}`,
          r.id,
          String(r.score),
          r.grade,
          r.warnings.join(", ") || "なし",
          Object.entries(r.overrides)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(", ") || "（既定）",
        ]),
      ]),
    );
  }
  return 0;
}
