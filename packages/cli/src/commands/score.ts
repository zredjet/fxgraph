// `fxgraph score <file または フォルダ>... [--min-score <0-100>] [--json]`（Wave 13）。
// 描画結果から 5 つの定量ビジュアル品質指標（明暗コントラスト・時間リズム・シルエット明瞭度・余白バランス・終端/ループ連続性）
// を 0〜100 点で算出し、ランク（S/A/B/C/D）と具体的な改善ヒントを返す。AI レビューと CI 品質ゲートの双方で使う。

import { parseArgs } from "node:util";
import { registry, validateText, type CompiledGraph, type JsonValue } from "@fxgraph/core";
import { RenderSession } from "../browser";
import { compositeOver } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { frameStats, loopSeam, renderWarnings } from "../stats";
import { expandPaths } from "./render";

const USAGE = "`fxgraph score <file または フォルダ>... [--min-score <0-100>] [--json]` の形で実行する。";

export interface QualityBreakdown {
  contrast: number;
  rhythm: number;
  clarity: number;
  framing: number;
  continuity: number;
}

export interface ScoreFileReport {
  file: string;
  ok: boolean;
  score: number;
  grade: "S" | "A" | "B" | "C" | "D";
  breakdown: QualityBreakdown;
  warnings: string[];
  suggestions: string[];
  error?: string;
}

function clamp100(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

function gradeOf(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 90) return "S";
  if (score >= 80) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  return "D";
}

function pixelLuma(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** 描画済みフレーム列から 5 指標と総合スコア・改善ヒントを算出する（純粋関数・100% 決定的）。 */
export function evaluateVisualScore(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  loop: boolean,
): { score: number; grade: "S" | "A" | "B" | "C" | "D"; breakdown: QualityBreakdown; warnings: string[]; suggestions: string[] } {
  const stats = frames.map((f, i) => frameStats(i, f, width, height));
  const seam = loop ? loopSeam(frames) : null;
  const warnings = renderWarnings(stats, loop, seam).map((w) => w.code);
  const suggestions: string[] = [];

  if (warnings.includes("W_EMPTY") || frames.length === 0) {
    return {
      score: 0,
      grade: "D",
      breakdown: { contrast: 0, rhythm: 0, clarity: 0, framing: 0, continuity: 0 },
      warnings,
      suggestions: ["全フレームがほぼ透明です。図形の大きさ・opacity・接続を確認してください。"],
    };
  }

  // 1. コントラスト（暗背景 #0e131e 輝度 ~0.07、明背景 #f0f2f7 輝度 ~0.95 の両方での実効視認性）
  const activeIndices = stats.filter((s) => s.coverage >= 0.004).map((s) => s.frame);
  const sampleIndices = activeIndices.length > 0 ? activeIndices : [0];
  let darkVisSum = 0;
  let lightVisSum = 0;
  let maxBlown = 0;
  let edgeEnergySum = 0;
  let opaquePixSum = 0;

  for (const fi of sampleIndices) {
    const buf = frames[fi]!;
    const st = stats[fi]!;
    if (st.white > maxBlown) maxBlown = st.white;

    let lumaSum = 0;
    let alphaSum = 0;
    let darkDiffSum = 0;
    let lightDiffSum = 0;
    let frameEdge = 0;
    let frameOpaque = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const a = buf[idx + 3]! / 255;
        if (a > 0.05) {
          const lum = pixelLuma(buf[idx]!, buf[idx + 1]!, buf[idx + 2]!);
          lumaSum += lum * a;
          alphaSum += a;
          // 暗背景・明背景に合成した時の輝度差
          const onDark = lum * a + 0.07 * (1 - a);
          const onLight = lum * a + 0.95 * (1 - a);
          darkDiffSum += Math.abs(onDark - 0.07);
          lightDiffSum += Math.abs(onLight - 0.95);
          frameOpaque++;
          if (x + 1 < width && y + 1 < height) {
            const idxR = (y * width + (x + 1)) * 4;
            const idxD = ((y + 1) * width + x) * 4;
            const dA = Math.abs(a - buf[idxR + 3]! / 255) + Math.abs(a - buf[idxD + 3]! / 255);
            const dL =
              Math.abs(lum - pixelLuma(buf[idxR]!, buf[idxR + 1]!, buf[idxR + 2]!)) +
              Math.abs(lum - pixelLuma(buf[idxD]!, buf[idxD + 1]!, buf[idxD + 2]!));
            frameEdge += dA * 0.65 + dL * 0.35;
          }
        }
      }
    }
    if (alphaSum > 0) {
      darkVisSum += darkDiffSum / alphaSum;
      lightVisSum += lightDiffSum / alphaSum;
      void lumaSum;
    }
    edgeEnergySum += frameEdge;
    opaquePixSum += frameOpaque;
  }

  const avgDarkVis = darkVisSum / sampleIndices.length;
  const avgLightVis = lightVisSum / sampleIndices.length;
  const dualVis = Math.min(1, avgDarkVis / 0.38) * 55 + Math.min(1, avgLightVis / 0.28) * 45;
  const blownPenalty = warnings.includes("W_BLOWN_OUT") ? Math.min(30, maxBlown * 180) : maxBlown > 0.04 ? 8 : 0;
  const contrast = clamp100(dualVis - blownPenalty);
  if (avgLightVis < 0.14) {
    suggestions.push("明背景での視認性が弱めです。濃い色の縁取り（filter.outline / filter.edge）や彩度のある中間色を加えると映えます。");
  }
  if (warnings.includes("W_BLOWN_OUT")) {
    suggestions.push("白飛び（W_BLOWN_OUT）が出ています。color.tonemap（aces）や filter.glow.strength の調整を検討してください。");
  }

  // 2. 時間リズム（立ち上がり→ピーク→余韻のダイナミクス / ループ時の安定脈動）
  const covs = stats.map((s) => s.coverage);
  const maxCov = Math.max(...covs);
  const minCov = Math.min(...covs);
  const meanCov = covs.reduce((a, b) => a + b, 0) / covs.length;
  let rhythm: number;
  if (frames.length === 1) {
    rhythm = maxCov > 0.02 ? 85 : 50;
  } else if (loop) {
    const activeRatio = activeIndices.length / frames.length;
    const variation = meanCov > 0 ? (maxCov - minCov) / meanCov : 0;
    // ループ素材は全コマ安定して存在しつつ、わずかな揺らぎ（0.05〜1.2）があると自然
    const presenceScore = activeRatio * 75;
    const motionScore = variation < 0.01 ? 10 : variation <= 1.5 ? 25 : Math.max(10, 25 - (variation - 1.5) * 8);
    rhythm = clamp100(presenceScore + motionScore);
    if (activeRatio < 0.8) suggestions.push("ループ素材に空白フレームがあります。途切れなく繋げるか loop: false を検討してください。");
  } else {
    const peakIdx = stats.reduce((best, s) => (s.coverage * (0.4 + s.maxAlpha) > stats[best]!.coverage * (0.4 + stats[best]!.maxAlpha) ? s.frame : best), 0);
    const dynamicRatio = maxCov > 0 ? (maxCov - minCov) / maxCov : 0;
    const peakPos = frames.length > 1 ? peakIdx / (frames.length - 1) : 0.5;
    // 理想的なワンショットは序盤〜中盤（0.05〜0.75）にピークがあり、変化幅が大きい
    const peakPosScore = peakPos >= 0.05 && peakPos <= 0.78 ? 35 : 22;
    const rangeScore = Math.min(65, dynamicRatio * 70);
    rhythm = clamp100(peakPosScore + rangeScore);
    if (dynamicRatio < 0.35) {
      suggestions.push("時間変化（メリハリ）が少なめです。序盤の急速な立ち上がりと終盤の余韻・減衰を付けると気持ちよく見えます。");
    }
  }

  // 3. シルエット明瞭度（適度なエッジ密度と不透明度の締まり）
  const edgeDensity = opaquePixSum > 0 ? edgeEnergySum / opaquePixSum : 0;
  // 0.06〜0.55 の範囲が明瞭なシルエット。低すぎるとぼやけ過多、高すぎると砂嵐ノイズ過多。
  let clarity: number;
  if (edgeDensity < 0.06) {
    clarity = clamp100(55 + (edgeDensity / 0.06) * 40);
    suggestions.push("輪郭がややぼんやりしています。softness を下げるか core 層・filter.edge / outline を足すと締まります。");
  } else if (edgeDensity <= 0.65) {
    clarity = clamp100(95 - Math.abs(edgeDensity - 0.24) * 28);
  } else {
    clarity = clamp100(Math.max(45, 92 - (edgeDensity - 0.65) * 65));
    suggestions.push("細かいノイズ成分が多めです。ノイズの scale を下げるか filter.metaball / threshold で塊感を整理すると読みやすくなります。");
  }

  // 4. フレーム余白バランス（端切れゼロ＆健全な画面占有率）
  const clippedFrames = stats.filter((s) => s.touchesEdge).length;
  let framing = 100;
  if (clippedFrames > 0) {
    framing -= Math.min(45, 18 + (clippedFrames / frames.length) * 32);
    suggestions.push(`キャンバスの端切れ（W_CLIPPED）が ${clippedFrames} フレームあります。radius 縮小や edgeFade、または \`fxgraph fix\` を検討してください。`);
  }
  if (maxCov < 0.015) {
    framing -= 30;
    suggestions.push("絵がキャンバスに対してかなり小さいです（最大被覆率 1.5% 未満）。サイズを上げるかキャンバスを小さくすると効率的です。");
  } else if (maxCov > 0.85) {
    framing -= 20;
    suggestions.push("キャンバスの 85% 以上を埋めており余白が窮屈です。少し余白を残すと端切れを防げます。");
  }
  framing = clamp100(framing);

  // 5. 終端／ループ連続性
  let continuity = 100;
  if (loop) {
    if (seam && seam.typical > 0) {
      const ratio = seam.seam / seam.typical;
      if (ratio > 1.3) {
        continuity = clamp100(100 - (ratio - 1.3) * 35);
      }
      if (warnings.includes("W_LOOP_SEAM")) {
        suggestions.push("ループの継ぎ目（W_LOOP_SEAM）が目立ちます。evolveLoop / phase の整数周回や tile: true を確認してください。");
      }
    }
  } else {
    const lastCov = stats[stats.length - 1]!.coverage;
    if (warnings.includes("W_ENDS_VISIBLE")) {
      continuity = clamp100(Math.max(30, 82 - (lastCov / Math.max(maxCov, 1e-4)) * 55));
      suggestions.push("最終フレームに絵が残っています（W_ENDS_VISIBLE）。終端へ color.opacity フェードアウトを入れると綺麗に消えます。");
    } else if (maxCov > 0 && lastCov > maxCov * 0.12) {
      continuity = clamp100(92 - (lastCov / maxCov) * 40);
    }
  }

  const score = clamp100(contrast * 0.2 + rhythm * 0.2 + clarity * 0.2 + framing * 0.2 + continuity * 0.2);
  return {
    score,
    grade: gradeOf(score),
    breakdown: { contrast, rhythm, clarity, framing, continuity },
    warnings,
    suggestions,
  };
}

export async function runScore(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      "min-score": { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "score", "採点するグラフファイルかフォルダを指定してください。", USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "score", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const minScore = values["min-score"] !== undefined ? Number(values["min-score"]) : undefined;
  if (minScore !== undefined && (!Number.isFinite(minScore) || minScore < 0 || minScore > 100)) {
    throw new CliError("E_ARGS", "--min-score", `--min-score は 0〜100 の数値です（実際は ${values["min-score"]}）。`);
  }
  const asJson = values.json === true;

  const jobs: { file: string; graph: CompiledGraph; json: JsonValue; images: ImageStore }[] = [];
  const reports: ScoreFileReport[] = [];
  let hadFailure = false;

  for (const file of files) {
    const text = readGraphFile(file);
    const images = new ImageStore(file);
    const validated = validateText(text, registry, { image: images.info });
    if (!validated.ok || !validated.graph || validated.json === undefined) {
      hadFailure = true;
      if (!asJson) {
        for (const issue of validated.issues) console.error(formatIssue(issue));
        const { errors, warnings } = countIssues(validated.issues);
        console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
      }
      reports.push({
        file,
        ok: false,
        score: 0,
        grade: "D",
        breakdown: { contrast: 0, rhythm: 0, clarity: 0, framing: 0, continuity: 0 },
        warnings: [],
        suggestions: [],
        error: validated.issues.find((i) => i.severity === "error")?.message ?? "検証エラー",
      });
      continue;
    }
    jobs.push({ file, graph: validated.graph, json: validated.json, images });
  }

  if (jobs.length > 0) {
    const session = await RenderSession.launch();
    try {
      for (const job of jobs) {
        const opened = await session.open(job.json, { images: job.images.encoded() });
        const frames: Uint8Array[] = [];
        for (let i = 0; i < job.graph.canvas.frames; i++) {
          if (opened.hasBack) {
            const layers = await session.renderLayers(i);
            frames.push(compositeOver(layers.back!, layers.front));
          } else {
            frames.push(await session.renderFrame(i));
          }
        }
        const evalRes = evaluateVisualScore(frames, job.graph.canvas.width, job.graph.canvas.height, job.graph.canvas.loop);
        const passed = minScore === undefined || evalRes.score >= minScore;
        if (!passed) hadFailure = true;
        reports.push({
          file: job.file,
          ok: passed,
          ...evalRes,
        });
      }
    } finally {
      await session.close();
    }
  }

  const avgScore = reports.length > 0 ? Math.round(reports.reduce((s, r) => s + r.score, 0) / reports.length) : 0;

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ version: 1, averageScore: avgScore, ...(minScore !== undefined ? { minScore } : {}), files: reports }, null, 2)}\n`);
  } else {
    console.log(`score ${reports.length} 件（平均 ${avgScore} 点 / 100${minScore !== undefined ? `、合格基準 ${minScore} 点` : ""}）`);
    console.log(
      formatTable([
        ["file", "score", "grade", "contrast", "rhythm", "clarity", "framing", "continuity", "warnings"],
        ...reports.map((r) => [
          r.file,
          r.error ? "ERR" : `${r.score}`,
          r.grade,
          `${r.breakdown.contrast}`,
          `${r.breakdown.rhythm}`,
          `${r.breakdown.clarity}`,
          `${r.breakdown.framing}`,
          `${r.breakdown.continuity}`,
          r.error ? r.error : r.warnings.join(", ") || "なし",
        ]),
      ]),
    );
    for (const r of reports) {
      if (r.suggestions.length > 0) {
        console.log(`\n${r.file} の改善ヒント:`);
        for (const tip of r.suggestions) console.log(`  - ${tip}`);
      }
    }
  }

  return hadFailure ? 1 : 0;
}
