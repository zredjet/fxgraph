// `fxgraph draft <out.fx.json> --from-ref <gif|png>`（Wave 16 + Wave 18 全プリセット照合 & 参照フィッティング）。
// 参考 GIF / スプライトシートを analyze で解析し、全組み込みプリセットから最適候補をスコア選定したうえ、
// 尺・FPS・パレット転写（recolor）・イベント配置・任意で参照エネルギー曲線へのパラメータ自動フィッティング（--fit）を行う。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { evaluateVisualScore, frameStats, parseColor, registry, rgbToHsv, suggest, validateText } from "@fxgraph/core";
import { generateEvolveCandidates, recolorGraphText, setCanvasValue, setDescription, setEvents, setGraphParamValue } from "@fxgraph/core/edit";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { CliError } from "../errors";
import { formatTable } from "../format";
import { analyzeReferenceFile, type AnalyzeReport } from "./analyze";
import { loadPresets, type PresetEntry } from "./presets";

const USAGE =
  "`fxgraph draft <out.fx.json> --from-ref <file.gif|file.png> [--preset <名前>] [--fit] [--fit-count <2-12>] [--jobs <1-8>] [--cols <n>] [--rows <n>] [--fps <n>] [--size <W>x<H>] [--force] [--json]` の形で実行する。";

function parsePositiveInt(text: string | undefined, flag: string, max: number): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new CliError("E_ARGS", flag, `${flag} は 1〜${max} の整数です（実際は ${text}）。`);
  }
  return n;
}

function parseSizeOption(text: string | undefined): [number, number] | undefined {
  if (text === undefined) return undefined;
  const m = text.trim().match(/^(\d+)x(\d+)$/i);
  if (!m) throw new CliError("E_ARGS", "--size", `--size は "幅x高さ"（例: 128x128）で指定してください（実際は ${text}）。`);
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (w < 16 || h < 16 || w > 1024 || h > 1024) {
    throw new CliError("E_ARGS", "--size", `--size の各辺は 16〜1024 px です（実際は ${text}）。`);
  }
  return [w, h];
}

/** パレットの代表色から属性（fire / water / ice / thunder / wind / earth / poison / light / dark / plain）との色相親和性を算出する。 */
const ELEMENT_HUES: Record<string, { hue: number; sat: number }> = {
  fire: { hue: 22, sat: 0.85 },
  water: { hue: 205, sat: 0.75 },
  ice: { hue: 192, sat: 0.5 },
  thunder: { hue: 54, sat: 0.85 },
  wind: { hue: 145, sat: 0.45 },
  earth: { hue: 32, sat: 0.5 },
  poison: { hue: 285, sat: 0.75 },
  light: { hue: 46, sat: 0.45 },
  dark: { hue: 270, sat: 0.55 },
  plain: { hue: 0, sat: 0.08 },
};

function dominantHueSat(report: AnalyzeReport): { hue: number; sat: number; luma: number } {
  let wSum = 0;
  let sinSum = 0;
  let cosSum = 0;
  let satSum = 0;
  let lumaSum = 0;
  for (const c of report.palette) {
    const rgba = parseColor(c.hex);
    if (!rgba) continue;
    const [h, s] = rgbToHsv(rgba[0], rgba[1], rgba[2]);
    const w = c.weight * (0.3 + s);
    sinSum += Math.sin((h * Math.PI) / 180) * w;
    cosSum += Math.cos((h * Math.PI) / 180) * w;
    satSum += s * c.weight;
    lumaSum += c.luma * c.weight;
    wSum += c.weight;
  }
  if (wSum <= 1e-6) return { hue: 0, sat: 0, luma: 0.5 };
  const hue = ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360;
  return { hue, sat: satSum / wSum, luma: lumaSum / wSum };
}

function scorePresetMatch(preset: PresetEntry, report: AnalyzeReport, dom: { hue: number; sat: number; luma: number }): number {
  let score = 0;
  // 1. ループ一致（最重要）
  if (preset.loop === report.loopLikely) score += 35;
  else score -= 15;

  // 2. モーション種別一致
  const motionPrefix = preset.name.split("-")[0] ?? "";
  if (report.loopLikely) {
    if (motionPrefix === "linger" || motionPrefix === "spin") score += 28;
    else if (motionPrefix === "rise") score += 10;
  } else {
    const map: Record<AnalyzeReport["motionKind"], string[]> = {
      expand: ["burst", "spin"],
      linear: ["line"],
      rise: ["rise"],
      fall: ["fall"],
      static: ["gather", "burst", "linger"],
    };
    const preferred = map[report.motionKind] ?? ["burst"];
    const rank = preferred.indexOf(motionPrefix);
    if (rank === 0) score += 32;
    else if (rank > 0) score += 16;
  }

  // 3. 色相・彩度の属性親和性
  const elem = preset.name.split("-")[1] ?? "";
  const target = ELEMENT_HUES[elem];
  if (target) {
    if (dom.sat < 0.16) {
      if (elem === "plain" || elem === "light" || elem === "dark") score += 14;
    } else {
      const dh = Math.min(Math.abs(dom.hue - target.hue), 360 - Math.abs(dom.hue - target.hue));
      score += Math.max(0, 18 * (1 - dh / 120));
    }
  }

  // 4. フレーム数の近さ
  const frameDiff = Math.abs(preset.frames - report.frames);
  score += Math.max(0, 10 - frameDiff * 0.4);

  // 5. ピーク位置の適合性（序盤ピークは burst/line、終盤ピークは gather）
  const peakFrac = report.frames > 1 ? report.peakFrame / (report.frames - 1) : 0.5;
  if (peakFrac > 0.65 && motionPrefix === "gather") score += 10;
  if (peakFrac < 0.45 && motionPrefix === "burst") score += 6;

  return score;
}

function choosePreset(presets: readonly PresetEntry[], report: AnalyzeReport, requested?: string): { picked: PresetEntry; topCandidates: { name: string; score: number }[] } {
  const onlyPresets = presets.filter((p) => p.kind === "preset");
  if (onlyPresets.length === 0) {
    throw new CliError("E_ARGS", "draft", "組み込みプリセットが見つかりませんでした。");
  }
  if (requested) {
    const exact = presets.find((p) => p.name === requested);
    if (!exact) {
      const near = suggest(requested, presets.map((p) => p.name));
      throw new CliError("E_ARGS", "--preset", `プリセット "${requested}" が見つかりません。`, near ? `--preset ${near} と書く。` : "`fxgraph presets` で一覧を確認する。");
    }
    return { picked: exact, topCandidates: [{ name: exact.name, score: 100 }] };
  }
  const dom = dominantHueSat(report);
  const scored = onlyPresets
    .map((preset) => ({ preset, score: Math.round(scorePresetMatch(preset, report, dom) * 10) / 10 }))
    .sort((a, b) => b.score - a.score || (a.preset.name < b.preset.name ? -1 : 1));
  return {
    picked: scored[0]!.preset,
    topCandidates: scored.slice(0, 5).map((s) => ({ name: s.preset.name, score: s.score })),
  };
}

/** 候補フレーム列と参考アニメ解析レポート（エネルギー曲線・ピーク位置・カバレッジ）の一致度（0〜100）を算出する。 */
function computeReferenceFitScore(
  candFrames: readonly Uint8Array[],
  width: number,
  height: number,
  loop: boolean,
  refReport: AnalyzeReport,
): { fitScore: number; visualScore: number; curveSimilarity: number; peakMatch: number } {
  const stats = candFrames.map((f, i) => frameStats(i, f, width, height));
  const vis = evaluateVisualScore(candFrames, width, height, loop);
  const n = stats.length;
  const m = refReport.frameMetrics.length;

  // 正規化時刻でのカバレッジ推移 L1 一致度
  const refMaxCov = Math.max(1e-4, ...refReport.frameMetrics.map((x) => x.coverage));
  const candMaxCov = Math.max(1e-4, ...stats.map((x) => x.coverage));
  let covErr = 0;
  let absCovErr = 0;
  let candPeak = 0;
  let candPeakVal = -1;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0;
    const ri = Math.min(m - 1, Math.round(t * Math.max(0, m - 1)));
    const refNorm = (refReport.frameMetrics[ri]?.coverage ?? 0) / refMaxCov;
    const candNorm = stats[i]!.coverage / candMaxCov;
    covErr += Math.abs(refNorm - candNorm);
    absCovErr += Math.abs((refReport.frameMetrics[ri]?.coverage ?? 0) - stats[i]!.coverage);
    const energy = stats[i]!.coverage * 0.6 + stats[i]!.solid * 0.4;
    if (energy > candPeakVal) {
      candPeakVal = energy;
      candPeak = i;
    }
  }
  const curveSimilarity = Math.max(0, Math.min(100, Math.round((1 - covErr / Math.max(1, n)) * 100)));
  const scaleMatch = Math.max(0, Math.min(100, Math.round((1 - Math.min(1, (absCovErr / Math.max(1, n)) * 2.5)) * 100)));
  const refPeakT = m > 1 ? refReport.peakFrame / (m - 1) : 0.5;
  const candPeakT = n > 1 ? candPeak / (n - 1) : 0.5;
  const peakMatch = Math.max(0, Math.min(100, Math.round((1 - Math.abs(refPeakT - candPeakT) * 1.4) * 100)));

  const fitScore = Math.round(curveSimilarity * 0.35 + scaleMatch * 0.2 + peakMatch * 0.2 + vis.score * 0.25);
  return { fitScore, visualScore: vis.score, curveSimilarity, peakMatch };
}

export async function runDraft(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      "from-ref": { type: "string" },
      preset: { type: "string" },
      fit: { type: "boolean" },
      "fit-count": { type: "string" },
      jobs: { type: "string" },
      cols: { type: "string" },
      rows: { type: "string" },
      fps: { type: "string" },
      size: { type: "string" },
      force: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "draft", "出力先の .fx.json パスを 1 つ指定してください。", USAGE);
  }
  const outFile = positionals[0]!;
  const refFile = values["from-ref"];
  if (!refFile) {
    throw new CliError("E_ARGS", "--from-ref", "参考にする GIF または PNG を --from-ref <file> で指定してください。", USAGE);
  }
  if (existsSync(outFile) && values.force !== true) {
    throw new CliError("E_ARGS", outFile, `"${outFile}" はすでに存在します。`, "上書きするときは --force を付ける。");
  }

  const cols = parsePositiveInt(values.cols, "--cols", 128);
  const rows = parsePositiveInt(values.rows, "--rows", 128);
  const fpsOpt = parsePositiveInt(values.fps, "--fps", 60);
  const fitCount = parsePositiveInt(values["fit-count"], "--fit-count", 12) ?? 6;
  const parallelJobs = parseJobsOption(values.jobs);
  const sizeOpt = parseSizeOption(values.size);
  const asJson = values.json === true;
  const doFit = values.fit === true || values["fit-count"] !== undefined;

  const report = analyzeReferenceFile(refFile, {
    ...(cols !== undefined ? { cols } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(fpsOpt !== undefined ? { fps: fpsOpt } : {}),
  });

  const presets = loadPresets();
  const { picked: basePreset, topCandidates } = choosePreset(presets, report, values.preset);
  let text = readFileSync(basePreset.path, "utf8");

  // 1. キャンバス寸法・フレーム数・FPS を参考アニメに合わせて調整。
  const targetSize: [number, number] = sizeOpt ?? [
    Math.max(32, Math.min(512, report.frameSize[0])),
    Math.max(32, Math.min(512, report.frameSize[1])),
  ];
  const targetFrames = Math.max(4, Math.min(64, report.frames));
  const targetFps = Math.max(4, Math.min(60, report.fps));

  text = setCanvasValue(text, "size", targetSize);
  text = setCanvasValue(text, "frames", targetFrames);
  text = setCanvasValue(text, "fps", targetFps);
  text = setDescription(
    text,
    `${basename(refFile)}（${report.motionKind}・${report.loopLikely ? "ループ" : "単発"}）を参考に ${basePreset.name} から自動生成したたたき台`,
  );

  // 2. 参考画像から抽出したパレットを明度順リマッピングで転写。
  const paletteHexes = report.palette.map((c) => c.hex);
  let recoloredCount = 0;
  if (paletteHexes.length >= 2) {
    try {
      const rec = recolorGraphText(text, registry, paletteHexes);
      text = rec.text;
      recoloredCount = rec.changes.length;
    } catch {
      // パレット転写不可のプリセットでもそのまま続行する。
    }
  }

  // 3. ピーク検出から推奨フレームイベントを反映。
  const events = report.suggestedEvents
    .filter((ev) => ev.frame >= 0 && ev.frame < targetFrames)
    .map((ev) => ({ frame: ev.frame, name: ev.name }));
  if (events.length > 0) {
    text = setEvents(text, events);
  }

  // 4. --fit 指定時は参照エネルギー曲線・ピーク位置へ決定的パラメータ自動フィッティングを実行（Wave 18）。
  let fitSummary: { baselineFitScore: number; bestFitScore: number; evaluated: number; appliedOverrides: Record<string, unknown> } | null = null;
  if (doFit) {
    const parsedForFit = validateText(text, registry).json;
    const mutated = parsedForFit
      ? generateEvolveCandidates(parsedForFit, { count: Math.max(2, fitCount), mutate: 0.35, seed: 1 })
      : [];
    const candidates: { label: string; text: string; overrides: Record<string, unknown> }[] = [
      { label: "baseline", text, overrides: {} },
      ...mutated.map((c, idx) => {
        let patched = text;
        for (const [k, v] of Object.entries(c.overrides)) {
          try {
            patched = setGraphParamValue(patched, k, v);
          } catch {
            // ignore uneditable param
          }
        }
        return { label: `fit-${idx + 1}`, text: patched, overrides: c.overrides };
      }),
    ].filter((c) => validateText(c.text, registry).ok);

    if (candidates.length > 0) {
      const session = await RenderSession.launch();
      try {
        const evals = await runParallel(session, candidates, parallelJobs, async (worker, cand) => {
          const validated = validateText(cand.text, registry);
          const graph = validated.graph!;
          await worker.open(validated.json!);
          const all = await worker.renderAllLayers();
          const metrics = computeReferenceFitScore(all.front, graph.canvas.width, graph.canvas.height, graph.canvas.loop, report);
          return { cand, ...metrics };
        });
        const baselineFitScore = evals[0]!.fitScore;
        const best = [...evals].sort((a, b) => b.fitScore - a.fitScore || b.visualScore - a.visualScore)[0]!;
        text = best.cand.text;
        fitSummary = {
          baselineFitScore,
          bestFitScore: best.fitScore,
          evaluated: evals.length,
          appliedOverrides: best.cand.overrides,
        };
      } finally {
        await session.close();
      }
    }
  }

  const check = validateText(text, registry);
  if (!check.ok) {
    throw new CliError("E_INTERNAL", outFile, `生成した下書きが検証を通りませんでした: ${check.issues[0]?.message ?? ""}`);
  }

  const absOut = resolve(outFile);
  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, text, "utf8");

  const payload = {
    version: 1,
    out: outFile,
    ref: basename(refFile),
    preset: basePreset.name,
    topPresetCandidates: topCandidates,
    motionKind: report.motionKind,
    loop: basePreset.loop,
    size: targetSize,
    frames: targetFrames,
    fps: targetFps,
    palette: paletteHexes,
    recoloredChanges: recoloredCount,
    events,
    ...(fitSummary ? { fit: fitSummary } : {}),
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    console.log(`draft 生成しました → ${outFile}（ベース: ${basePreset.name}、参考: ${basename(refFile)}）`);
    const rows = [
      ["項目", "値"],
      ["推定モーション", `${report.motionKind}（${report.loopLikely ? "ループ傾向" : "単発傾向"}）`],
      ["上位プリセット候補", topCandidates.map((c) => `${c.name}(${c.score})`).join("、")],
      ["キャンバス", `${targetSize[0]}×${targetSize[1]} / ${targetFrames} フレーム / ${targetFps} fps`],
      ["転写パレット", paletteHexes.join("  ") || "なし"],
      ["配置イベント", events.map((e) => `f${e.frame}:${e.name}`).join("、") || "なし"],
    ];
    if (fitSummary) {
      rows.push(["参照フィッティング", `${fitSummary.baselineFitScore} → ${fitSummary.bestFitScore} 点（${fitSummary.evaluated} 候補評価）`]);
    }
    console.log(formatTable(rows));
  }
  return 0;
}
