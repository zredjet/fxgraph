// 5 軸定量ビジュアル品質評価（純粋関数・100% 決定的・Node 非依存）。
// CLI (`fxgraph score`) と GUI エディタ (`TuneScreen` ライブ品質バッジ) の両方で共有する。

import { frameStats, loopSeam, renderWarnings } from "./stats";

export type QualityGrade = "S" | "A" | "B" | "C" | "D";

export interface QualityBreakdown {
  contrast: number;
  rhythm: number;
  clarity: number;
  framing: number;
  continuity: number;
}

export interface VisualScoreResult {
  score: number;
  grade: QualityGrade;
  breakdown: QualityBreakdown;
  warnings: string[];
  suggestions: string[];
}

function clamp100(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

export function gradeOfScore(score: number): QualityGrade {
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
  frames: readonly (Uint8Array | Uint8ClampedArray)[],
  width: number,
  height: number,
  loop: boolean,
): VisualScoreResult {
  const byteFrames: Uint8Array[] = frames.map((f) => (f instanceof Uint8Array ? f : new Uint8Array(f.buffer, f.byteOffset, f.byteLength)));
  const stats = byteFrames.map((f, i) => frameStats(i, f, width, height));
  const seam = loop ? loopSeam(byteFrames) : null;
  const warnings = renderWarnings(stats, loop, seam).map((w) => w.code);
  const suggestions: string[] = [];

  if (warnings.includes("W_EMPTY") || byteFrames.length === 0) {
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
    const buf = byteFrames[fi]!;
    const st = stats[fi]!;
    if (st.white > maxBlown) maxBlown = st.white;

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
          alphaSum += a;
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
  if (byteFrames.length === 1) {
    rhythm = maxCov > 0.02 ? 85 : 50;
  } else if (loop) {
    const activeRatio = activeIndices.length / byteFrames.length;
    const variation = meanCov > 0 ? (maxCov - minCov) / meanCov : 0;
    const presenceScore = activeRatio * 75;
    const motionScore = variation < 0.01 ? 10 : variation <= 1.5 ? 25 : Math.max(10, 25 - (variation - 1.5) * 8);
    rhythm = clamp100(presenceScore + motionScore);
    if (activeRatio < 0.8) suggestions.push("ループ素材に空白フレームがあります。途切れなく繋げるか loop: false を検討してください。");
  } else {
    const peakIdx = stats.reduce((best, s) => (s.coverage * (0.4 + s.maxAlpha) > stats[best]!.coverage * (0.4 + stats[best]!.maxAlpha) ? s.frame : best), 0);
    const dynamicRatio = maxCov > 0 ? (maxCov - minCov) / maxCov : 0;
    const peakPos = byteFrames.length > 1 ? peakIdx / (byteFrames.length - 1) : 0.5;
    const peakPosScore = peakPos >= 0.05 && peakPos <= 0.78 ? 35 : 22;
    const rangeScore = Math.min(65, dynamicRatio * 70);
    rhythm = clamp100(peakPosScore + rangeScore);
    if (dynamicRatio < 0.35) {
      suggestions.push("時間変化（メリハリ）が少なめです。序盤の急速な立ち上がりと終盤の余韻・減衰を付けると気持ちよく見えます。");
    }
  }

  // 3. シルエット明瞭度（適度なエッジ密度と不透明度の締まり）
  const edgeDensity = opaquePixSum > 0 ? edgeEnergySum / opaquePixSum : 0;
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
    framing -= Math.min(45, 18 + (clippedFrames / byteFrames.length) * 32);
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
    grade: gradeOfScore(score),
    breakdown: { contrast, rhythm, clarity, framing, continuity },
    warnings,
    suggestions,
  };
}
