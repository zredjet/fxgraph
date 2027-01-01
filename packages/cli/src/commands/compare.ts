// `fxgraph compare <file|dir>... --out <grid.png> [--mode peak|strip] [--all-variants] [--cols <n>] [--scale <n>] [--jobs <n>] [--json]`（Wave 19）。
// 複数グラフ（およびバリアント）のピークフレームまたは代表 4 コマを 1 枚の決定的比較グリッド PNG に並べ、
// 全エフェクトの統一感・サイズ感・スコアを一望できるようにする。

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { parseArgs } from "node:util";
import {
  compileGraph,
  evaluateVisualScore,
  parseJson,
  registry,
  validateText,
  type CompiledGraph,
  type JsonValue,
} from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { composeCompareGrid, composeSweepSheet, compositeOver, padFrameCenter, type CompareTile, type SweepRow } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { encodePng } from "../png";
import { flipbookWarnings, frameStats, loopSeam, renderWarnings } from "../stats";
import type { VariantSpec } from "../variants";
import { applyOverrides, expandPaths, extractGraphVariants, graphName } from "./render";
import { parseScoreProfile } from "./score";

const USAGE =
  "`fxgraph compare <file または フォルダ>... --out <grid.png> [--mode peak|strip] [--all-variants] [--profile default|ui-glass|light-bg] [--cols <n>] [--scale <n>] [--jobs <n>] [--json]` の形で実行する。";

interface CompareJob {
  label: string;
  file: string;
  graph: CompiledGraph;
  json: JsonValue;
  images: ImageStore;
}

function selectStripIndices(frameCount: number, peakFrame: number): [number, number, number, number] {
  if (frameCount <= 1) return [0, 0, 0, 0];
  const last = frameCount - 1;
  const early = Math.min(last, Math.max(0, Math.round(peakFrame * 0.45)));
  const tail = Math.min(last, Math.max(peakFrame, Math.round(peakFrame + (last - peakFrame) * 0.6)));
  return [0, early, peakFrame, tail];
}

function lightPathOf(outPath: string): string {
  const ext = extname(outPath);
  if (ext) return `${outPath.slice(0, -ext.length)}.light${ext}`;
  return `${outPath}.light.png`;
}

function jsonPathOf(outPath: string): string {
  const ext = extname(outPath);
  if (ext) return `${outPath.slice(0, -ext.length)}.json`;
  return `${outPath}.json`;
}

export async function runCompare(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      mode: { type: "string" },
      "all-variants": { type: "boolean" },
      profile: { type: "string" },
      cols: { type: "string" },
      scale: { type: "string" },
      jobs: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "compare", "比較するグラフファイルまたはフォルダを 1 つ以上指定してください。", USAGE);
  }
  const mode = (values.mode ?? "peak").trim().toLowerCase();
  if (mode !== "peak" && mode !== "strip") {
    throw new CliError("E_ARGS", "--mode", `--mode に "${values.mode}" はありません。peak または strip を指定してください。`, USAGE);
  }
  const outPath = values.out?.trim() || "out/compare.png";
  const allVariants = values["all-variants"] === true;
  const profile = parseScoreProfile(values.profile);
  const asJson = values.json === true;
  const jobsCount = parseJobsOption(values.jobs);

  let cols: number | undefined;
  if (values.cols !== undefined) {
    const n = Number(values.cols);
    if (!Number.isInteger(n) || n < 1 || n > 16) {
      throw new CliError("E_ARGS", "--cols", `--cols は 1〜16 の整数で指定してください（実際は "${values.cols}"）。`);
    }
    cols = n;
  }
  let scale: number | undefined;
  if (values.scale !== undefined) {
    const n = Number(values.scale);
    if (!Number.isInteger(n) || n < 1 || n > 8) {
      throw new CliError("E_ARGS", "--scale", `--scale は 1〜8 の整数で指定してください（実際は "${values.scale}"）。`);
    }
    scale = n;
  }

  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "compare", "指定した場所に *.fx.json がありません。", USAGE);
  }

  const jobs: CompareJob[] = [];
  for (const file of files) {
    const base = graphName(file);
    const text = readGraphFile(file);
    const variants: (VariantSpec | null)[] = allVariants ? [null, ...extractGraphVariants(file)] : [null];
    for (const variant of variants) {
      const label = variant ? `${base}:${variant.name}` : base;
      const images = new ImageStore(file);
      let validated;
      if (variant && variant.overrides.length > 0) {
        const parsed = parseJson(text);
        if (parsed.value !== undefined) {
          const overridden = applyOverrides(parsed.value, variant.overrides);
          const compiled = compileGraph(overridden, registry, { image: images.info });
          validated = { ok: compiled.graph !== null, graph: compiled.graph, issues: compiled.issues, json: overridden };
        } else {
          validated = validateText(text, registry, { image: images.info });
        }
      } else {
        validated = validateText(text, registry, { image: images.info });
      }
      const { errors } = countIssues(validated.issues);
      if (errors > 0 || !validated.graph || validated.json === undefined) {
        for (const issue of validated.issues) console.error(formatIssue(issue));
        return 1;
      }
      jobs.push({ label, file, graph: validated.graph, json: validated.json, images });
    }
  }

  const session = await RenderSession.launch();
  try {
    const rendered = await runParallel(session, jobs, jobsCount, async (worker, job) => {
      await worker.open(job.json, { images: job.images.encoded() });
      const all = await worker.renderAllLayers();
      const { width, height, loop, fps } = job.graph.canvas;
      const combined = all.back ? all.front.map((f, i) => compositeOver(all.back![i]!, f)) : all.front;
      const stats = combined.map((frame, i) => frameStats(i, frame, width, height));
      const seam = loop ? loopSeam(combined) : null;
      const warnings = [...renderWarnings(stats, loop, seam), ...(await flipbookWarnings(worker, job.graph))];
      const score = evaluateVisualScore(combined, width, height, loop, { profile });
      let peakFrame = 0;
      let bestMetric = -1;
      for (const st of stats) {
        const m = st.solid * 2 + st.coverage;
        if (m > bestMetric) {
          bestMetric = m;
          peakFrame = st.frame;
        }
      }
      return {
        label: job.label,
        file: basename(job.file),
        width,
        height,
        framesCount: combined.length,
        fps,
        loop,
        peakFrame,
        score: score.score,
        grade: score.grade,
        warnings: warnings.map((w) => w.code),
        combined,
        clipped: new Set(stats.filter((s) => s.touchesEdge).map((s) => s.frame)),
      };
    });

    const maxW = Math.max(...rendered.map((r) => r.width));
    const maxH = Math.max(...rendered.map((r) => r.height));

    mkdirSync(dirname(outPath), { recursive: true });
    const lightPath = lightPathOf(outPath);

    let gridW = 0;
    let gridH = 0;
    if (mode === "peak") {
      const tiles: CompareTile[] = rendered.map((r) => ({
        label: r.label,
        sublabel: `${r.width}X${r.height} F${r.peakFrame}/${r.framesCount} ${r.score}${r.grade}${r.warnings.length > 0 ? ` !${r.warnings.length}` : ""}`,
        frame: r.combined[r.peakFrame]!,
        width: r.width,
        height: r.height,
        warned: r.warnings.length > 0,
      }));
      const dark = composeCompareGrid(tiles, { cellWidth: maxW, cellHeight: maxH, ...(cols !== undefined ? { columns: cols } : {}), ...(scale !== undefined ? { scale } : {}), theme: "dark" });
      const light = composeCompareGrid(tiles, { cellWidth: maxW, cellHeight: maxH, ...(cols !== undefined ? { columns: cols } : {}), ...(scale !== undefined ? { scale } : {}), theme: "light" });
      writeFileSync(outPath, encodePng(dark.width, dark.height, dark.data));
      writeFileSync(lightPath, encodePng(light.width, light.height, light.data));
      gridW = dark.width;
      gridH = dark.height;
    } else {
      // strip モード: 各グラフから 4 代表コマ（開始・立ち上がり・ピーク・余韻）を抽出して 1 行に並べる
      const rows: SweepRow[] = rendered.map((r) => {
        const idx4 = selectStripIndices(r.framesCount, r.peakFrame);
        const stripFrames = idx4.map((fi) =>
          r.width === maxW && r.height === maxH ? r.combined[fi]! : padFrameCenter(r.combined[fi]!, r.width, r.height, maxW, maxH),
        );
        const clipped = new Set<number>();
        idx4.forEach((fi, col) => {
          if (r.clipped.has(fi)) clipped.add(col);
        });
        return {
          label: `${r.label}  ${r.score}${r.grade}  ${r.width}x${r.height}`,
          frames: stripFrames,
          clippedFrames: clipped,
          warnings: r.warnings,
        };
      });
      const sampleIndices = [0, 1, 2, 3];
      const dark = composeSweepSheet(rows, { frameWidth: maxW, frameHeight: maxH, sampleIndices, ...(scale !== undefined ? { scale } : {}), theme: "dark" });
      const light = composeSweepSheet(rows, { frameWidth: maxW, frameHeight: maxH, sampleIndices, ...(scale !== undefined ? { scale } : {}), theme: "light" });
      writeFileSync(outPath, encodePng(dark.width, dark.height, dark.data));
      writeFileSync(lightPath, encodePng(light.width, light.height, light.data));
      gridW = dark.width;
      gridH = dark.height;
    }

    const summary = {
      mode,
      profile,
      out: outPath,
      light: lightPath,
      size: [gridW, gridH],
      cellSize: [maxW, maxH],
      count: rendered.length,
      items: rendered.map((r) => ({
        label: r.label,
        file: r.file,
        size: [r.width, r.height],
        frames: r.framesCount,
        fps: r.fps,
        loop: r.loop,
        peakFrame: r.peakFrame,
        score: r.score,
        grade: r.grade,
        warnings: r.warnings,
      })),
    };
    const metaPath = jsonPathOf(outPath);
    writeFileSync(metaPath, `${JSON.stringify(summary, null, 2)}\n`);

    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      const profileNote = profile !== "default" ? `、profile=${profile}` : "";
      console.log(`compared ${rendered.length} 件（mode=${mode}${profileNote}、${gridW}×${gridH}）`);
      console.log(`  暗背景: ${outPath}`);
      console.log(`  明背景: ${lightPath}`);
      console.log(`  一覧 JSON: ${metaPath}\n`);
      console.log(
        formatTable([
          ["名前", "解像度", "コマ", "ピーク", "スコア", "警告"],
          ...rendered.map((r) => [
            r.label,
            `${r.width}×${r.height}`,
            `${r.framesCount}f`,
            `f${r.peakFrame}`,
            `${r.score} ${r.grade}`,
            r.warnings.length > 0 ? r.warnings.join(",") : "なし",
          ]),
        ]),
      );
    }
    return 0;
  } finally {
    await session.close();
  }
}
