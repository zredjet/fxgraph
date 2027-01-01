// `fxgraph snapshot` / `fxgraph verify`（Wave 12）。
// ユーザープロジェクト向けのビジュアル回帰テスト基盤。
// snapshot で全エフェクトの基準シート PNG と統計マニフェストを保存し、
// verify で現在結果とのピクセル差分・警告悪化・予算違反を検出して自己完結 HTML レポートを生成する。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { registry, sheetLayout, validateText, type CompiledGraph, type JsonValue } from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel, type RenderWorker } from "../browser";
import { evaluateBudget, hasBudget, parseBudgetText, type BudgetReport, type BudgetSpec, type BudgetSubject } from "../budget";
import { composeDiffSheet, composeSheet, compositeOver, frameDiffStats, padFrameCenter } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { decodePng, encodePng } from "../png";
import { frameStats, loopSeam, nodeWarnings, renderWarnings } from "../stats";
import { expandPaths, graphName } from "./render";

const SNAPSHOT_USAGE = "`fxgraph snapshot <file または フォルダ>... [--dir <フォルダ>] [--json]` の形で実行する。";
const VERIFY_USAGE =
  "`fxgraph verify <file または フォルダ>... [--dir <フォルダ>] [--out <レポート先>] [--report <file.html>] [--markdown <file.md>] [--update] [--threshold <許容割合%>] [--budget <spec>] [--json]` の形で実行する。";

function buildVerifyMarkdown(
  results: readonly VerifyEntryResult[],
  thresholdPercent: number,
  budget?: BudgetReport,
  updated?: number,
): string {
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.length - passed;
  const statusIcon = failed === 0 && (budget?.violations.length ?? 0) === 0 ? "PASS" : "FAIL";
  const lines = [
    `## fxgraph ビジュアル回帰検証レポート（${statusIcon}）`,
    "",
    `- 対象: **${results.length} 件**（合格 ${passed} / 不一致・異常 ${failed}、許容差分 ${thresholdPercent}%）`,
    ...(updated && updated > 0 ? [`- 基準スナップショット更新: **${updated} 件**（\`--update\`）`] : []),
    ...(budget
      ? [
          `- 予算計測: 推定 VRAM 合計 **${budget.totalVramMb.toFixed(2)} MB** / PNG 合計 **${budget.totalFileKb.toFixed(1)} KB**（違反 ${budget.violations.length} 件）`,
        ]
      : []),
    "",
    "| グラフ | 判定 | 差分率 | 最大差 | 警告 | 備考 |",
    "|---|---|---:|---:|---|---|",
    ...results.map(
      (r) =>
        `| \`${r.name}\` | **${r.status.toUpperCase()}** | ${r.changedPercent.toFixed(2)}% | ${r.maxDiff} | ${r.afterWarnings.join(", ") || "なし"} | ${r.reason ?? "一致"} |`,
    ),
  ];
  if (budget && budget.violations.length > 0) {
    lines.push("", "### 予算違反", "", ...budget.violations.map((v) => `- \`W_BUDGET\` ${v.message}`));
  }
  lines.push("");
  return lines.join("\n");
}

export interface SnapshotManifestEntry {
  name: string;
  source: string;
  image: string;
  frameSize: [number, number];
  frames: number;
  sheetSize: [number, number];
  warnings: string[];
  /** 絵がコマの端で切れている連番（W_CELL_CLIPPED）のノード ID。なければ書かない。 */
  clippedFlipbooks?: string[];
  /** 絵が断面の端で切れている立体（W_SLICE_CLIPPED）のノード ID。なければ書かない。 */
  clippedVolumes?: string[];
  vramBytes: number;
  fileBytes: number;
}

export interface SnapshotManifest {
  version: 1;
  entries: SnapshotManifestEntry[];
}

export interface VerifyEntryResult {
  name: string;
  file: string;
  status: "pass" | "diff" | "missing" | "warn" | "error";
  changedPercent: number;
  maxDiff: number;
  beforeWarnings: string[];
  afterWarnings: string[];
  diffImage?: string;
  reason?: string;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildVerifyHtml(results: readonly VerifyEntryResult[], diffDataUris: ReadonlyMap<string, string>, budget?: BudgetReport): string {
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.length - passed;
  const cards = results
    .map((r) => {
      const uri = diffDataUris.get(r.name);
      const badgeClass = r.status === "pass" ? "ok" : "fail";
      return `<article class="card card--${badgeClass}">
  <div class="head">
    <strong>${escapeHtml(r.name)}</strong>
    <span class="badge badge--${badgeClass}">${escapeHtml(r.status.toUpperCase())}</span>
  </div>
  <div class="meta">
    差分率: ${r.changedPercent.toFixed(2)}% / 最大差: ${r.maxDiff} / 警告: ${escapeHtml(r.afterWarnings.join(", ") || "なし")}
    ${r.reason ? `<div class="reason">${escapeHtml(r.reason)}</div>` : ""}
  </div>
  ${uri ? `<img src="${uri}" alt="${escapeHtml(r.name)} 差分シート">` : ""}
</article>`;
    })
    .join("\n");

  const budgetHtml =
    budget && budget.violations.length > 0
      ? `<section class="budget"><h2>予算違反（${budget.violations.length} 件）</h2><ul>${budget.violations.map((v) => `<li>${escapeHtml(v.message)}</li>`).join("")}</ul></section>`
      : "";

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<title>fxgraph ビジュアル回帰検証レポート</title>
<style>
  body { margin: 0; padding: 20px; background: #0e131e; color: #e6ecf5; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  .summary { margin-bottom: 16px; color: #93a0b8; }
  .budget { margin-bottom: 16px; padding: 12px 16px; border: 1px solid #f5b942; border-radius: 8px; background: rgba(245,185,66,0.1); }
  .budget h2 { margin: 0 0 6px; font-size: 14px; color: #f5b942; }
  .grid { display: flex; flex-direction: column; gap: 12px; }
  .card { background: #151b29; border: 1px solid #2a344a; border-radius: 8px; padding: 12px; }
  .card--fail { border-color: #f87171; }
  .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
  .badge { padding: 1px 8px; border-radius: 99px; font-size: 11px; font-weight: 700; }
  .badge--ok { background: rgba(71,201,133,0.18); color: #47c985; }
  .badge--fail { background: rgba(248,113,113,0.18); color: #f87171; }
  .meta { color: #93a0b8; font-size: 12px; margin-bottom: 8px; }
  .reason { color: #fca5a5; margin-top: 4px; }
  img { max-width: 100%; height: auto; border-radius: 4px; image-rendering: pixelated; background: #000; }
</style>
</head>
<body>
<h1>fxgraph ビジュアル回帰検証レポート</h1>
<div class="summary">全 ${results.length} 件 / 合格 ${passed} 件 / 不一致・異常 ${failed} 件</div>
${budgetHtml}
<div class="grid">${cards}</div>
</body>
</html>
`;
}

async function renderSheetForSnapshot(
  session: RenderWorker,
  graph: CompiledGraph,
  json: JsonValue,
  images: ImageStore,
): Promise<{
  frames: Uint8Array[];
  sheetRgba: Uint8Array;
  sheetPng: Uint8Array;
  sheetWidth: number;
  sheetHeight: number;
  warnings: string[];
  clippedFlipbooks: string[];
  clippedVolumes: string[];
  avgCoverage: number;
}> {
  const { width, height, frames: count, loop } = graph.canvas;
  await session.open(json, { images: images.encoded() });
  const all = await session.renderAllLayers({ layers: ["front", "back"] });
  const front = all.front;
  const back = all.back;
  const combined = back ? front.map((f, i) => compositeOver(back[i]!, f)) : front;
  const stats = combined.map((f, i) => frameStats(i, f, width, height));
  const avgCoverage = stats.length > 0 ? stats.reduce((s, st) => s + st.coverage, 0) / stats.length : 0;
  const seam = loop ? loopSeam(combined) : null;
  const nodeIssues = await nodeWarnings(session, graph);
  const warnings = [...renderWarnings(stats, loop, seam), ...nodeIssues].map((w) => w.code);
  const clippedNodes = (code: string): string[] => nodeIssues.flatMap((w) => (w.code === code && w.node !== undefined ? [w.node] : []));
  const layout = sheetLayout(count, width, height, {});
  const sheet = composeSheet(combined, width, height, layout, false, false);
  const sheetPng = encodePng(sheet.width, sheet.height, sheet.data);
  return {
    frames: combined,
    sheetRgba: sheet.data,
    sheetPng,
    sheetWidth: sheet.width,
    sheetHeight: sheet.height,
    warnings,
    clippedFlipbooks: clippedNodes("W_CELL_CLIPPED"),
    clippedVolumes: clippedNodes("W_SLICE_CLIPPED"),
    avgCoverage,
  };
}

/** `fxgraph snapshot`: 全対象グラフの基準スナップショットとマニフェストを保存する。 */
export async function runSnapshot(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      jobs: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "snapshot", "基準を保存するグラフファイルかフォルダを指定してください。", SNAPSHOT_USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "snapshot", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, SNAPSHOT_USAGE);
  }

  const snapDir = resolve(values.dir ?? ".fxgraph-snapshots");
  const parallelJobs = parseJobsOption(values.jobs);
  const asJson = values.json === true;

  const jobs: { file: string; name: string; graph: CompiledGraph; json: JsonValue; images: ImageStore }[] = [];
  const seenNames = new Set<string>();
  let hadError = false;
  for (const file of files) {
    const text = readGraphFile(file);
    const images = new ImageStore(file);
    const validated = validateText(text, registry, { image: images.info });
    if (!validated.ok || !validated.graph || validated.json === undefined) {
      for (const issue of validated.issues) console.error(formatIssue(issue));
      const { errors, warnings } = countIssues(validated.issues);
      console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
      hadError = true;
      continue;
    }
    const name = graphName(file);
    if (seenNames.has(name)) {
      throw new CliError("E_ARGS", "snapshot", `同じ名前 "${name}" のグラフが複数あります。`);
    }
    seenNames.add(name);
    jobs.push({ file, name, graph: validated.graph, json: validated.json, images });
  }
  if (hadError) return 1;

  mkdirSync(snapDir, { recursive: true });
  const entries: SnapshotManifestEntry[] = [];
  const session = await RenderSession.launch();
  try {
    const renderedList = await runParallel(session, jobs, parallelJobs, async (worker, job) => {
      const rendered = await renderSheetForSnapshot(worker, job.graph, job.json, job.images);
      return { job, rendered };
    });
    for (const { job, rendered } of renderedList) {
      const imageName = `${job.name}.snap.png`;
      writeFileSync(join(snapDir, imageName), rendered.sheetPng);
      entries.push({
        name: job.name,
        source: basename(job.file),
        image: imageName,
        frameSize: [job.graph.canvas.width, job.graph.canvas.height],
        frames: job.graph.canvas.frames,
        sheetSize: [rendered.sheetWidth, rendered.sheetHeight],
        warnings: rendered.warnings,
        ...(rendered.clippedFlipbooks.length > 0 ? { clippedFlipbooks: rendered.clippedFlipbooks } : {}),
        ...(rendered.clippedVolumes.length > 0 ? { clippedVolumes: rendered.clippedVolumes } : {}),
        vramBytes: rendered.sheetWidth * rendered.sheetHeight * 4,
        fileBytes: rendered.sheetPng.length,
      });
    }
  } finally {
    await session.close();
  }

  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const manifest: SnapshotManifest = { version: 1, entries };
  writeFileSync(join(snapDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ dir: snapDir, ...manifest }, null, 2)}\n`);
  } else {
    console.log(`snapshot ${entries.length} 件の基準を保存しました → ${snapDir}`);
    console.log(
      formatTable([
        ["name", "frames", "sheet", "size", "warnings"],
        ...entries.map((e) => [
          e.name,
          `${e.frameSize[0]}×${e.frameSize[1]}×${e.frames}`,
          `${e.sheetSize[0]}×${e.sheetSize[1]}`,
          `${(e.fileBytes / 1024).toFixed(1)} KB`,
          e.warnings.join(", ") || "なし",
        ]),
      ]),
    );
  }
  return 0;
}

/** `fxgraph verify`: 現在の描画結果を保存済みスナップショットと比較し、差分があれば HTML レポートを出力する。 */
export async function runVerify(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      out: { type: "string" },
      report: { type: "string" },
      markdown: { type: "string" },
      update: { type: "boolean" },
      threshold: { type: "string" },
      budget: { type: "string" },
      jobs: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "verify", "検証するグラフファイルかフォルダを指定してください。", VERIFY_USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "verify", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, VERIFY_USAGE);
  }

  const snapDir = resolve(values.dir ?? ".fxgraph-snapshots");
  const reportDir = resolve(values.out ?? "out/verify");
  const updateSnapshots = values.update === true;
  const parallelJobs = parseJobsOption(values.jobs);
  const asJson = values.json === true;
  const thresholdPercent = values.threshold !== undefined ? Number(values.threshold) : 0.5;
  if (!Number.isFinite(thresholdPercent) || thresholdPercent < 0 || thresholdPercent > 100) {
    throw new CliError("E_ARGS", "--threshold", `--threshold は 0〜100 の数値（%）です（実際は ${values.threshold}）。`);
  }
  const budgetSpec: BudgetSpec | undefined = values.budget ? parseBudgetText(values.budget) : undefined;

  const manifestPath = join(snapDir, "manifest.json");
  let manifest: SnapshotManifest;
  if (!existsSync(manifestPath)) {
    if (!updateSnapshots) {
      throw new CliError(
        "E_ARGS",
        snapDir,
        `スナップショットのマニフェスト "${manifestPath}" が見つかりません。`,
        `先に \`fxgraph snapshot ${positionals.join(" ")} --dir ${values.dir ?? ".fxgraph-snapshots"}\` を実行して基準を保存する。`,
      );
    }
    manifest = { version: 1, entries: [] };
  } else {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        (parsed as { version?: unknown }).version !== 1 ||
        !Array.isArray((parsed as { entries?: unknown }).entries)
      ) {
        throw new Error("version: 1 と entries 配列が必要です。");
      }
      manifest = parsed as SnapshotManifest;
    } catch (error) {
      throw new CliError(
        "E_STRUCTURE",
        manifestPath,
        `スナップショットのマニフェスト "${manifestPath}" が壊れています（${error instanceof Error ? error.message : String(error)}）。`,
        `\`fxgraph snapshot ${positionals.join(" ")} --dir ${values.dir ?? ".fxgraph-snapshots"}\` で作り直す。`,
      );
    }
  }
  const expectedByName = new Map(manifest.entries.map((e) => [e.name, e]));
  const updatedEntries = new Map(manifest.entries.map((e) => [e.name, e]));
  let updatedCount = 0;

  const results: VerifyEntryResult[] = [];
  const diffDataUris = new Map<string, string>();
  const budgetSubjects: BudgetSubject[] = [];

  const session = await RenderSession.launch();
  try {
    const prepped = files.map((file) => {
      const name = graphName(file);
      const expected = expectedByName.get(name);
      const text = readGraphFile(file);
      const images = new ImageStore(file);
      const validated = validateText(text, registry, { image: images.info });
      return { file, name, expected, images, validated };
    });
    const validOnes = prepped.filter((p) => p.validated.ok && p.validated.graph && p.validated.json !== undefined);
    const renderedByFile = new Map<string, Awaited<ReturnType<typeof renderSheetForSnapshot>>>();
    const renderedList = await runParallel(session, validOnes, parallelJobs, async (worker, item) => {
      const rendered = await renderSheetForSnapshot(worker, item.validated.graph!, item.validated.json!, item.images);
      return { file: item.file, rendered };
    });
    for (const item of renderedList) renderedByFile.set(item.file, item.rendered);

    for (const { file, name, expected, validated } of prepped) {
      if (!validated.ok || !validated.graph || validated.json === undefined) {
        results.push({
          name,
          file,
          status: "error",
          changedPercent: 100,
          maxDiff: 255,
          beforeWarnings: expected?.warnings ?? [],
          afterWarnings: [],
          reason: validated.issues[0]?.message ?? "検証エラー",
        });
        continue;
      }

      const rendered = renderedByFile.get(file)!;
      budgetSubjects.push({
        name,
        sheetWidth: rendered.sheetWidth,
        sheetHeight: rendered.sheetHeight,
        fileBytes: rendered.sheetPng.length,
        frames: validated.graph.canvas.frames,
        avgCoverage: rendered.avgCoverage,
      });

      const recordUpdate = (): void => {
        if (!updateSnapshots) return;
        mkdirSync(snapDir, { recursive: true });
        const imageName = `${name}.snap.png`;
        writeFileSync(join(snapDir, imageName), rendered.sheetPng);
        updatedEntries.set(name, {
          name,
          source: basename(file),
          image: imageName,
          frameSize: [validated.graph!.canvas.width, validated.graph!.canvas.height],
          frames: validated.graph!.canvas.frames,
          sheetSize: [rendered.sheetWidth, rendered.sheetHeight],
          warnings: rendered.warnings,
          ...(rendered.clippedFlipbooks.length > 0 ? { clippedFlipbooks: rendered.clippedFlipbooks } : {}),
          ...(rendered.clippedVolumes.length > 0 ? { clippedVolumes: rendered.clippedVolumes } : {}),
          vramBytes: rendered.sheetWidth * rendered.sheetHeight * 4,
          fileBytes: rendered.sheetPng.length,
        });
        updatedCount++;
      };
      if (!expected || !existsSync(join(snapDir, expected.image))) {
        recordUpdate();
        results.push({
          name,
          file,
          status: updateSnapshots ? "pass" : "missing",
          changedPercent: updateSnapshots ? 0 : 100,
          maxDiff: updateSnapshots ? 0 : 255,
          beforeWarnings: [],
          afterWarnings: rendered.warnings,
          reason: updateSnapshots
            ? "基準スナップショットを新規登録しました（--update）"
            : "基準スナップショットが存在しません（fxgraph snapshot で登録してください）",
        });
        continue;
      }

      const baseImg = decodePng(readFileSync(join(snapDir, expected.image)));
      recordUpdate();
      const cmpW = Math.max(baseImg.width, rendered.sheetWidth);
      const cmpH = Math.max(baseImg.height, rendered.sheetHeight);
      const beforePad = padFrameCenter(baseImg.data, baseImg.width, baseImg.height, cmpW, cmpH);
      const afterPad = padFrameCenter(rendered.sheetRgba, rendered.sheetWidth, rendered.sheetHeight, cmpW, cmpH);
      const diff = frameDiffStats(beforePad, afterPad, cmpW, cmpH);
      const changedPercent = Number((diff.changedRatio * 100).toFixed(3));
      // 連番と立体の警告は、どのノードかまで比べる。コードだけでは、別のノードで新しく出たことが分からない。
      const newWarnings = [
        ...rendered.warnings.filter((w) => w !== "W_CELL_CLIPPED" && w !== "W_SLICE_CLIPPED" && !expected.warnings.includes(w)),
        ...rendered.clippedFlipbooks.filter((id) => !expected.clippedFlipbooks?.includes(id)).map((id) => `W_CELL_CLIPPED（連番 "${id}"）`),
        ...rendered.clippedVolumes.filter((id) => !expected.clippedVolumes?.includes(id)).map((id) => `W_SLICE_CLIPPED（立体 "${id}"）`),
      ];

      let status: VerifyEntryResult["status"] = "pass";
      let reason: string | undefined;
      if (changedPercent > thresholdPercent) {
        status = updateSnapshots ? "pass" : "diff";
        reason = updateSnapshots
          ? `ピクセル差分 ${changedPercent.toFixed(2)}% を基準へ反映しました（--update）`
          : `ピクセル差分 ${changedPercent.toFixed(2)}% が許容値 ${thresholdPercent}% を超えています`;
      } else if (newWarnings.length > 0) {
        status = updateSnapshots ? "pass" : "warn";
        reason = updateSnapshots
          ? `警告変化（${newWarnings.join(", ")}）を含め基準を更新しました（--update）`
          : `新しい警告が発生しました: ${newWarnings.join(", ")}`;
      }

      let diffImagePath: string | undefined;
      if (status === "diff" || status === "warn") {
        mkdirSync(reportDir, { recursive: true });
        const diffSheet = composeDiffSheet([{ frame: 0, before: beforePad, after: afterPad, ...diff }], cmpW, cmpH, { scale: 1 });
        const diffPng = encodePng(diffSheet.width, diffSheet.height, diffSheet.data);
        diffImagePath = join(reportDir, `${name}.diff.png`);
        writeFileSync(diffImagePath, diffPng);
        diffDataUris.set(name, `data:image/png;base64,${Buffer.from(diffPng).toString("base64")}`);
      }

      results.push({
        name,
        file,
        status,
        changedPercent,
        maxDiff: diff.maxDiff,
        beforeWarnings: expected.warnings,
        afterWarnings: rendered.warnings,
        ...(diffImagePath ? { diffImage: diffImagePath } : {}),
        ...(reason ? { reason } : {}),
      });
    }
  } finally {
    await session.close();
  }

  if (updateSnapshots && updatedCount > 0) {
    mkdirSync(snapDir, { recursive: true });
    const nextEntries = [...updatedEntries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    writeFileSync(manifestPath, `${JSON.stringify({ version: 1, entries: nextEntries }, null, 2)}\n`, "utf8");
  }

  const budgetReport = hasBudget(budgetSpec) ? evaluateBudget(budgetSubjects, budgetSpec) : undefined;
  const failedCount = results.filter((r) => r.status !== "pass").length;
  const budgetFailed = (budgetReport?.violations.length ?? 0) > 0;
  let reportHtmlPath: string | undefined;
  if (failedCount > 0 || budgetFailed || values.report) {
    reportHtmlPath = values.report ? resolve(values.report) : join(reportDir, "report.html");
    mkdirSync(dirname(reportHtmlPath), { recursive: true });
    writeFileSync(reportHtmlPath, buildVerifyHtml(results, diffDataUris, budgetReport), "utf8");
  }
  let reportMarkdownPath: string | undefined;
  if (values.markdown) {
    reportMarkdownPath = resolve(values.markdown);
    mkdirSync(dirname(reportMarkdownPath), { recursive: true });
    writeFileSync(reportMarkdownPath, buildVerifyMarkdown(results, thresholdPercent, budgetReport, updatedCount), "utf8");
  }

  const payload = {
    version: 1,
    ok: failedCount === 0 && !budgetFailed,
    thresholdPercent,
    passed: results.length - failedCount,
    failed: failedCount,
    ...(updateSnapshots ? { updated: updatedCount } : {}),
    ...(reportHtmlPath ? { reportHtml: reportHtmlPath } : {}),
    ...(reportMarkdownPath ? { reportMarkdown: reportMarkdownPath } : {}),
    ...(budgetReport ? { budget: budgetReport } : {}),
    results,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    console.log(
      `verify ${results.length} 件（合格 ${payload.passed} 件 / 不一致 ${failedCount} 件、許容差分 ${thresholdPercent}%${updateSnapshots ? `、更新 ${updatedCount} 件` : ""}）`,
    );
    console.log(
      formatTable([
        ["name", "status", "changed%", "maxDiff", "warnings", "note"],
        ...results.map((r) => [
          r.name,
          r.status.toUpperCase(),
          `${r.changedPercent.toFixed(2)}%`,
          String(r.maxDiff),
          r.afterWarnings.join(", ") || "なし",
          r.reason ?? "一致",
        ]),
      ]),
    );
    if (budgetReport) {
      console.log(`予算計測: 推定 VRAM 合計 ${budgetReport.totalVramMb.toFixed(2)} MB / PNG 合計 ${budgetReport.totalFileKb.toFixed(1)} KB`);
      for (const v of budgetReport.violations) console.log(`  warning W_BUDGET: ${v.message}`);
    }
    if (reportHtmlPath) {
      console.log(`差分レポート HTML: ${reportHtmlPath}`);
    }
    if (reportMarkdownPath) {
      console.log(`差分レポート Markdown: ${reportMarkdownPath}`);
    }
  }

  return failedCount === 0 && !budgetFailed ? 0 : 1;
}
