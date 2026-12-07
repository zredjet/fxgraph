// `fxgraph audit <file または フォルダ>... [--bounds] [--strict] [--json]`（Wave 10）。
// 単一の Chromium セッションでプロジェクト内の全グラフを一括監査し、検証警告・描画警告・
// 境界スイープ（--bounds）・トリミング容量削減見込みを集計する。

import { parseArgs } from "node:util";
import { compileGraph, constParams, frameTrimBox, parseJson, registry, validateText, type CompiledGraph, type JsonValue } from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel, type RenderWorker } from "../browser";
import { evaluateBudget, hasBudget, parseBudgetText, type BudgetReport, type BudgetSpec, type BudgetSubject } from "../budget";
import { compositeOver } from "../contact";
import { CliError } from "../errors";
import { formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { frameStats, loopSeam, renderWarnings } from "../stats";
import { expandSweepCases } from "../sweep";
import { applyOverrides, buildSheet, expandPaths, extractGraphVariants, graphName } from "./render";

const USAGE = "`fxgraph audit <file または フォルダ>... [--bounds] [--budget <spec>] [--jobs <n>] [--strict] [--json]` の形で実行する。";

export interface AuditFileReport {
  file: string;
  ok: boolean;
  validationErrors: number;
  validationWarnings: string[];
  renderWarnings: string[];
  boundsTotal?: number;
  boundsWarnings?: number;
  variantsTotal?: number;
  variantsWarnings?: number;
  frames: number;
  size: [number, number];
  sheetSize?: [number, number];
  estimatedVramKb?: number;
  fileKb?: number;
  avgCoverage?: number;
  rawPixels: number;
  trimmedPixels: number;
  trimSavingsPercent: number;
  error?: string;
}

export interface AuditReport {
  version: 1;
  boundsChecked: boolean;
  total: number;
  clean: number;
  warned: number;
  failed: number;
  totalRawPixels: number;
  totalTrimmedPixels: number;
  totalTrimSavingsPercent: number;
  budget?: BudgetReport;
  files: AuditFileReport[];
}

function percentSaved(raw: number, trimmed: number): number {
  if (raw <= 0) return 0;
  return Math.max(0, Math.round(((raw - trimmed) / raw) * 1000) / 10);
}

/** 単一グラフを描画して描画警告とトリミング削減量・シート予算指標を集計する。 */
async function renderAndMeasure(
  session: RenderWorker,
  graph: CompiledGraph,
  json: JsonValue,
  images: ImageStore,
  name: string,
  measureSheet: boolean,
): Promise<{
  warnings: string[];
  rawPixels: number;
  trimmedPixels: number;
  avgCoverage: number;
  sheetWidth: number;
  sheetHeight: number;
  fileBytes?: number;
}> {
  const { width, height, frames: frameCount, loop } = graph.canvas;
  const opened = await session.open(json, { images: images.encoded() });
  const frontFrames: Uint8Array[] = [];
  const backFrames: Uint8Array[] | null = opened.hasBack ? [] : null;
  for (let i = 0; i < frameCount; i++) {
    if (backFrames !== null) {
      const layers = await session.renderLayers(i);
      frontFrames.push(layers.front);
      backFrames.push(layers.back!);
    } else {
      frontFrames.push(await session.renderFrame(i));
    }
  }
  const combined = backFrames ? frontFrames.map((f, i) => compositeOver(backFrames[i]!, f)) : frontFrames;
  const stats = combined.map((frame, i) => frameStats(i, frame, width, height));
  const avgCoverage = stats.length > 0 ? stats.reduce((s, st) => s + st.coverage, 0) / stats.length : 0;
  const seam = loop ? loopSeam(combined) : null;
  const warnings = renderWarnings(stats, loop, seam).map((w) => w.code);
  if (!opened.floatTargets) warnings.push("W_NO_FLOAT");

  let rawPixels = 0;
  let trimmedPixels = 0;
  const allLayers = backFrames ? [frontFrames, backFrames] : [frontFrames];
  for (const layer of allLayers) {
    for (const frame of layer) {
      rawPixels += width * height;
      const [x0, y0, x1, y1] = frameTrimBox(frame, width, height, false);
      trimmedPixels += Math.max(1, x1 - x0) * Math.max(1, y1 - y0);
    }
  }

  let sheetWidth = width * Math.ceil(Math.sqrt(frameCount));
  let sheetHeight = height * Math.ceil(frameCount / Math.ceil(Math.sqrt(frameCount)));
  let fileBytes: number | undefined;
  if (measureSheet) {
    const sheetNode = graph.outputs.find((o) => o.type === "output.spritesheet");
    const params = sheetNode ? constParams(sheetNode.params) : {};
    const built = buildSheet({ params, frames: frontFrames, canvas: graph.canvas, events: graph.events, clips: graph.clips, name });
    sheetWidth = built.sheet.width;
    sheetHeight = built.sheet.height;
    fileBytes = built.sheet.png.length;
  }
  return { warnings, rawPixels, trimmedPixels, avgCoverage, sheetWidth, sheetHeight, ...(fileBytes !== undefined ? { fileBytes } : {}) };
}

export async function runAudit(args: string[]): Promise<number> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    options: {
      bounds: { type: "boolean" },
      budget: { type: "string" },
      "max-texture": { type: "string" },
      "max-vram": { type: "string" },
      "max-kb": { type: "string" },
      "max-frames": { type: "string" },
      "max-fill": { type: "string" },
      jobs: { type: "string" },
      strict: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "audit", "監査するグラフファイルかフォルダを指定してください。", USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "audit", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const budgetSpec: BudgetSpec = values.budget ? parseBudgetText(values.budget) : {};
  const parsePos = (text: string | undefined, flag: string): number | undefined => {
    if (text === undefined) return undefined;
    const n = Number(text.trim().replace(/(mb|kb|px)$/i, ""));
    if (!Number.isFinite(n) || n <= 0) throw new CliError("E_ARGS", flag, `${flag} は正の数値です（実際は ${text}）。`);
    return n;
  };
  const optTex = parsePos(values["max-texture"], "--max-texture");
  const optVram = parsePos(values["max-vram"], "--max-vram");
  const optKb = parsePos(values["max-kb"], "--max-kb");
  const optFrames = parsePos(values["max-frames"], "--max-frames");
  const optFill = parsePos(values["max-fill"], "--max-fill");
  if (optTex !== undefined) budgetSpec.maxTextureSize = optTex;
  if (optVram !== undefined) budgetSpec.maxVramMb = optVram;
  if (optKb !== undefined) budgetSpec.maxFileKb = optKb;
  if (optFrames !== undefined) budgetSpec.maxFrames = optFrames;
  if (optFill !== undefined) budgetSpec.maxFillRate = optFill;
  const checkBudget = hasBudget(budgetSpec);

  const checkBounds = values.bounds === true;
  const strict = values.strict === true;
  const asJson = values.json === true;

  interface ValidJob {
    file: string;
    graph: CompiledGraph;
    json: JsonValue;
    images: ImageStore;
    validationWarnings: string[];
  }
  const validJobs: ValidJob[] = [];
  const reportsByFile = new Map<string, AuditFileReport>();

  for (const file of files) {
    const text = readGraphFile(file);
    const images = new ImageStore(file);
    const validated = validateText(text, registry, { image: images.info });
    const errors = validated.issues.filter((i) => i.severity === "error");
    const warnings = validated.issues.filter((i) => i.severity === "warning").map((i) => i.code);
    if (!validated.ok || !validated.graph || validated.json === undefined) {
      reportsByFile.set(file, {
        file,
        ok: false,
        validationErrors: errors.length,
        validationWarnings: warnings,
        renderWarnings: [],
        frames: 0,
        size: [0, 0],
        rawPixels: 0,
        trimmedPixels: 0,
        trimSavingsPercent: 0,
        error: errors[0]?.message ?? "検証エラー",
      });
      continue;
    }
    validJobs.push({ file, graph: validated.graph, json: validated.json, images, validationWarnings: warnings });
  }

  const budgetSubjects: BudgetSubject[] = [];
  const parallelJobs = parseJobsOption(values.jobs);
  if (validJobs.length > 0) {
    const session = await RenderSession.launch();
    try {
      const measuredList = await runParallel(session, validJobs, parallelJobs, async (worker, job) => {
        const { width, height, frames } = job.graph.canvas;
        const name = graphName(job.file);
        const measured = await renderAndMeasure(worker, job.graph, job.json, job.images, name, checkBudget);
        const subject: BudgetSubject = {
          name: job.file,
          sheetWidth: measured.sheetWidth,
          sheetHeight: measured.sheetHeight,
          ...(measured.fileBytes !== undefined ? { fileBytes: measured.fileBytes } : {}),
          frames,
          avgCoverage: measured.avgCoverage,
        };

        let boundsTotal: number | undefined;
        let boundsWarnings: number | undefined;
        if (checkBounds) {
          const parsed = parseJson(readGraphFile(job.file));
          const cases = parsed.value ? expandSweepCases(parsed.value, [{ kind: "bounds" }]) : [];
          boundsTotal = cases.length;
          boundsWarnings = 0;
          for (const item of cases) {
            if (item.overrides.length === 0) {
              if (measured.warnings.length > 0) boundsWarnings++;
              continue;
            }
            const nextJson = applyOverrides(job.json, item.overrides);
            const compiled = compileGraph(nextJson, registry, { image: job.images.info });
            if (!compiled.graph || compiled.issues.some((i) => i.severity === "error")) {
              boundsWarnings++;
              continue;
            }
            const sub = await renderAndMeasure(worker, compiled.graph, nextJson, job.images, name, false);
            if (sub.warnings.length > 0) boundsWarnings++;
          }
        }

        let variantsTotal: number | undefined;
        let variantsWarnings: number | undefined;
        const graphVariants = extractGraphVariants(job.file);
        if (graphVariants.length > 0) {
          variantsTotal = graphVariants.length;
          variantsWarnings = 0;
          for (const variant of graphVariants) {
            const nextJson = applyOverrides(job.json, variant.overrides);
            const compiled = compileGraph(nextJson, registry, { image: job.images.info });
            if (!compiled.graph || compiled.issues.some((i) => i.severity === "error")) {
              variantsWarnings++;
              continue;
            }
            const sub = await renderAndMeasure(worker, compiled.graph, nextJson, job.images, `${name}-${variant.name}`, false);
            if (sub.warnings.length > 0) variantsWarnings++;
          }
        }
        return { job, width, height, frames, measured, subject, boundsTotal, boundsWarnings, variantsTotal, variantsWarnings };
      });

      for (const { job, width, height, frames, measured, subject, boundsTotal, boundsWarnings, variantsTotal, variantsWarnings } of measuredList) {
        budgetSubjects.push(subject);

        const hasWarnings =
          job.validationWarnings.length > 0 ||
          measured.warnings.length > 0 ||
          (boundsWarnings !== undefined && boundsWarnings > 0) ||
          (variantsWarnings !== undefined && variantsWarnings > 0);
        reportsByFile.set(job.file, {
          file: job.file,
          ok: !hasWarnings || !strict,
          validationErrors: 0,
          validationWarnings: job.validationWarnings,
          renderWarnings: measured.warnings,
          ...(boundsTotal !== undefined ? { boundsTotal, boundsWarnings } : {}),
          ...(variantsTotal !== undefined ? { variantsTotal, variantsWarnings } : {}),
          frames,
          size: [width, height],
          ...(checkBudget
            ? {
                sheetSize: [measured.sheetWidth, measured.sheetHeight],
                estimatedVramKb: Math.round((measured.sheetWidth * measured.sheetHeight * 4) / 1024),
                ...(measured.fileBytes !== undefined ? { fileKb: Number((measured.fileBytes / 1024).toFixed(1)) } : {}),
              }
            : {}),
          avgCoverage: Number(measured.avgCoverage.toFixed(4)),
          rawPixels: measured.rawPixels,
          trimmedPixels: measured.trimmedPixels,
          trimSavingsPercent: percentSaved(measured.rawPixels, measured.trimmedPixels),
        });
      }
    } finally {
      await session.close();
    }
  }

  const budgetReport = checkBudget ? evaluateBudget(budgetSubjects, budgetSpec) : undefined;
  if (budgetReport && budgetReport.violations.length > 0) {
    for (const v of budgetReport.violations) {
      const target = reportsByFile.get(v.subject);
      if (target && !target.renderWarnings.includes("W_BUDGET")) {
        target.renderWarnings.push("W_BUDGET");
        if (strict) target.ok = false;
      }
    }
  }

  const ordered = files.map((f) => reportsByFile.get(f)!);
  const failed = ordered.filter((r) => r.validationErrors > 0).length;
  const warned = ordered.filter(
    (r) =>
      r.validationErrors === 0 &&
      (r.validationWarnings.length > 0 ||
        r.renderWarnings.length > 0 ||
        (r.boundsWarnings !== undefined && r.boundsWarnings > 0) ||
        (r.variantsWarnings !== undefined && r.variantsWarnings > 0)),
  ).length;
  const clean = ordered.length - failed - warned;
  const totalRawPixels = ordered.reduce((sum, r) => sum + r.rawPixels, 0);
  const totalTrimmedPixels = ordered.reduce((sum, r) => sum + r.trimmedPixels, 0);

  const report: AuditReport = {
    version: 1,
    boundsChecked: checkBounds,
    total: ordered.length,
    clean,
    warned,
    failed,
    totalRawPixels,
    totalTrimmedPixels,
    totalTrimSavingsPercent: percentSaved(totalRawPixels, totalTrimmedPixels),
    ...(budgetReport ? { budget: budgetReport } : {}),
    files: ordered,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const elapsed = ((performance.now() - started) / 1000).toFixed(2);
    console.log(`audit ${ordered.length} 個のグラフ${checkBounds ? "（--bounds 端値検査あり）" : ""}${checkBudget ? "（--budget 予算検査あり）" : ""}（${elapsed} 秒）`);
    console.log(
      formatTable([
        ["file", "status", "size", "warnings", ...(checkBounds ? ["bounds"] : []), "trim削減見込"],
        ...ordered.map((r) => {
          const allWarns = [...new Set([...r.validationWarnings, ...r.renderWarnings])];
          const status = r.validationErrors > 0 ? `ERR(${r.validationErrors})` : allWarns.length > 0 || (r.boundsWarnings ?? 0) > 0 ? "WARN" : "OK";
          return [
            r.file,
            status,
            r.frames > 0 ? `${r.size[0]}×${r.size[1]}×${r.frames}` : "-",
            r.validationErrors > 0 ? (r.error ?? "検証エラー") : allWarns.length > 0 ? allWarns.join(", ") : "なし",
            ...(checkBounds ? [r.boundsTotal !== undefined ? `${r.boundsTotal - (r.boundsWarnings ?? 0)}/${r.boundsTotal}` : "-"] : []),
            r.rawPixels > 0 ? `-${r.trimSavingsPercent.toFixed(1)}%` : "-",
          ];
        }),
      ]),
    );
    console.log("");
    console.log(
      `集計: 正常 ${clean} 件 / 警告あり ${warned} 件 / エラー ${failed} 件（--trim 全体削減見込: -${report.totalTrimSavingsPercent.toFixed(1)}%）`,
    );
    if (budgetReport) {
      console.log(`予算計測: 推定 VRAM 合計 ${budgetReport.totalVramMb.toFixed(2)} MB / シート PNG 合計 ${budgetReport.totalFileKb.toFixed(1)} KB`);
      for (const v of budgetReport.violations) {
        console.log(`  warning W_BUDGET: ${v.message}`);
      }
    }
  }

  if (failed > 0) return 1;
  if (strict && (warned > 0 || (budgetReport !== undefined && budgetReport.violations.length > 0))) return 1;
  return 0;
}
