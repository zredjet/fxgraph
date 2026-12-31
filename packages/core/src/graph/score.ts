// 5 軸定量ビジュアル品質評価（純粋関数・100% 決定的・Node 非依存）。
// CLI (`fxgraph score`) と GUI エディタ (`TuneScreen` ライブ品質バッジ) の両方で共有する。

import { frameStats, loopSeam, renderWarnings } from "./stats";

export type QualityGrade = "S" | "A" | "B" | "C" | "D";

export const SCORE_PROFILES = ["default", "ui-glass", "light-bg"] as const;
export type ScoreProfile = (typeof SCORE_PROFILES)[number];

export interface VisualScoreOptions {
  /** 評価プロファイル。default は戦闘 VFX 向け、ui-glass は透明感・ガラス UI 向け、light-bg は白・明背景 UI 向け。 */
  profile?: ScoreProfile;
}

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
  profile: ScoreProfile;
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

// 暗背景 #0e131e / 明背景 #f0f2f7 の正規化 RGB
const DARK_BG: readonly [number, number, number] = [0x0e / 255, 0x13 / 255, 0x1e / 255];
const LIGHT_BG: readonly [number, number, number] = [0xf0 / 255, 0xf2 / 255, 0xf7 / 255];

/** 描画済みフレーム列から 5 指標と総合スコア・改善ヒントを算出する（純粋関数・100% 決定的）。 */
export function evaluateVisualScore(
  frames: readonly (Uint8Array | Uint8ClampedArray)[],
  width: number,
  height: number,
  loop: boolean,
  options: VisualScoreOptions = {},
): VisualScoreResult {
  const profile: ScoreProfile = options.profile ?? "default";
  const byteFrames: Uint8Array[] = frames.map((f) => (f instanceof Uint8Array ? f : new Uint8Array(f.buffer, f.byteOffset, f.byteLength)));
  const stats = byteFrames.map((f, i) => frameStats(i, f, width, height));
  const seam = loop ? loopSeam(byteFrames) : null;
  const warnings = renderWarnings(stats, loop, seam).map((w) => w.code);
  const suggestions: string[] = [];

  if (warnings.includes("W_EMPTY") || byteFrames.length === 0) {
    return {
      score: 0,
      grade: "D",
      profile,
      breakdown: { contrast: 0, rhythm: 0, clarity: 0, framing: 0, continuity: 0 },
      warnings,
      suggestions: ["全フレームがほぼ透明です。図形の大きさ・opacity・接続を確認してください。"],
    };
  }

  // 1. コントラスト（暗背景 #0e131e 輝度 ~0.07、明背景 #f0f2f7 輝度 ~0.95 での実効視認性）
  const activeIndices = stats.filter((s) => s.coverage >= 0.004).map((s) => s.frame);
  const sampleIndices = activeIndices.length > 0 ? activeIndices : [0];
  let darkVisSum = 0;
  let lightVisSum = 0;
  let darkCompVisSum = 0;
  let lightCompVisSum = 0;
  let maxBlown = 0;
  let edgeEnergySum = 0;
  let glassEdgeEnergySum = 0;
  let lightEdgeEnergySum = 0;
  let opaquePixSum = 0;
  let translucentPixSum = 0;
  let alphaPresenceSum = 0;

  for (const fi of sampleIndices) {
    const buf = byteFrames[fi]!;
    const st = stats[fi]!;
    if (st.white > maxBlown) maxBlown = st.white;

    let alphaSum = 0;
    let darkDiffSum = 0;
    let lightDiffSum = 0;
    let darkCompDiffSum = 0;
    let lightCompDiffSum = 0;
    let frameEdge = 0;
    let frameGlassEdge = 0;
    let frameLightEdge = 0;
    let frameOpaque = 0;
    let frameTranslucent = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const a = buf[idx + 3]! / 255;
        if (a > 0.05) {
          const r = buf[idx]! / 255;
          const g = buf[idx + 1]! / 255;
          const b = buf[idx + 2]! / 255;
          const lum = pixelLuma(buf[idx]!, buf[idx + 1]!, buf[idx + 2]!);
          alphaSum += a;
          const onDark = lum * a + 0.07 * (1 - a);
          const onLight = lum * a + 0.95 * (1 - a);
          const darkLumaDiff = Math.abs(onDark - 0.07);
          const lightLumaDiff = Math.abs(onLight - 0.95);
          darkDiffSum += darkLumaDiff;
          lightDiffSum += lightLumaDiff;

          // 実効合成 RGB 視認差（alpha を相殺せず、背景へ合成した後の最大チャンネル差・輝度差で評価）
          const dDarkMax = Math.max(Math.abs(r - DARK_BG[0]), Math.abs(g - DARK_BG[1]), Math.abs(b - DARK_BG[2])) * a;
          const dLightMax = Math.max(Math.abs(r - LIGHT_BG[0]), Math.abs(g - LIGHT_BG[1]), Math.abs(b - LIGHT_BG[2])) * a;
          darkCompDiffSum += Math.max(darkLumaDiff, dDarkMax * 1.15);
          lightCompDiffSum += Math.max(lightLumaDiff, dLightMax * 1.15);

          frameOpaque++;
          if (a < 0.72) frameTranslucent++;

          if (x + 1 < width && y + 1 < height) {
            const idxR = (y * width + (x + 1)) * 4;
            const idxD = ((y + 1) * width + x) * 4;
            const aR = buf[idxR + 3]! / 255;
            const aD = buf[idxD + 3]! / 255;
            const dA = Math.abs(a - aR) + Math.abs(a - aD);
            const dL =
              Math.abs(lum - pixelLuma(buf[idxR]!, buf[idxR + 1]!, buf[idxR + 2]!)) +
              Math.abs(lum - pixelLuma(buf[idxD]!, buf[idxD + 1]!, buf[idxD + 2]!));
            frameEdge += dA * 0.65 + dL * 0.35;

            // 明背景・暗背景へ実際に合成した RGB の隣接勾配（背景と同化した白・極薄輪郭に不当な高得点を防ぐ）
            const cLr = r * a + LIGHT_BG[0] * (1 - a);
            const cLg = g * a + LIGHT_BG[1] * (1 - a);
            const cLb = b * a + LIGHT_BG[2] * (1 - a);
            const cLrR = (buf[idxR]! / 255) * aR + LIGHT_BG[0] * (1 - aR);
            const cLgR = (buf[idxR + 1]! / 255) * aR + LIGHT_BG[1] * (1 - aR);
            const cLbR = (buf[idxR + 2]! / 255) * aR + LIGHT_BG[2] * (1 - aR);
            const cLrD = (buf[idxD]! / 255) * aD + LIGHT_BG[0] * (1 - aD);
            const cLgD = (buf[idxD + 1]! / 255) * aD + LIGHT_BG[1] * (1 - aD);
            const cLbD = (buf[idxD + 2]! / 255) * aD + LIGHT_BG[2] * (1 - aD);
            const dLightComp =
              Math.max(Math.abs(cLr - cLrR), Math.abs(cLg - cLgR), Math.abs(cLb - cLbR)) +
              Math.max(Math.abs(cLr - cLrD), Math.abs(cLg - cLgD), Math.abs(cLb - cLbD));

            const cDr = r * a + DARK_BG[0] * (1 - a);
            const cDg = g * a + DARK_BG[1] * (1 - a);
            const cDb = b * a + DARK_BG[2] * (1 - a);
            const cDrR = (buf[idxR]! / 255) * aR + DARK_BG[0] * (1 - aR);
            const cDgR = (buf[idxR + 1]! / 255) * aR + DARK_BG[1] * (1 - aR);
            const cDbR = (buf[idxR + 2]! / 255) * aR + DARK_BG[2] * (1 - aR);
            const cDrD = (buf[idxD]! / 255) * aD + DARK_BG[0] * (1 - aD);
            const cDgD = (buf[idxD + 1]! / 255) * aD + DARK_BG[1] * (1 - aD);
            const cDbD = (buf[idxD + 2]! / 255) * aD + DARK_BG[2] * (1 - aD);
            const dDarkComp =
              Math.max(Math.abs(cDr - cDrR), Math.abs(cDg - cDgR), Math.abs(cDb - cDbR)) +
              Math.max(Math.abs(cDr - cDrD), Math.abs(cDg - cDgD), Math.abs(cDb - cDbD));

            frameGlassEdge += Math.max(dLightComp, dDarkComp * 0.7) * 1.4;
            frameLightEdge += dLightComp * 1.5;
          }
        }
      }
    }
    if (alphaSum > 0) {
      darkVisSum += darkDiffSum / alphaSum;
      lightVisSum += lightDiffSum / alphaSum;
    }
    if (frameOpaque > 0) {
      darkCompVisSum += darkCompDiffSum / frameOpaque;
      lightCompVisSum += lightCompDiffSum / frameOpaque;
      alphaPresenceSum += alphaSum / frameOpaque;
    }
    edgeEnergySum += frameEdge;
    glassEdgeEnergySum += frameGlassEdge;
    lightEdgeEnergySum += frameLightEdge;
    opaquePixSum += frameOpaque;
    translucentPixSum += frameTranslucent;
  }

  const avgDarkVis = darkVisSum / sampleIndices.length;
  const avgLightVis = lightVisSum / sampleIndices.length;
  const avgDarkCompVis = darkCompVisSum / sampleIndices.length;
  const avgLightCompVis = lightCompVisSum / sampleIndices.length;
  const avgAlpha = alphaPresenceSum / sampleIndices.length;
  const alphaGate = Math.min(1, avgAlpha / 0.14);
  const translucentRatio = opaquePixSum > 0 ? translucentPixSum / opaquePixSum : 0;

  let contrast: number;
  if (profile === "ui-glass") {
    // 透明感・ガラス UI プロファイル:
    // 実効合成 RGB 視認差（alpha 相殺なし）で評価し、半透明グラデーション層を保ったまま映える演出を高評価にする。
    if (opaquePixSum === 0) {
      contrast = 0;
    } else {
      const lightPart = Math.min(1, (avgLightCompVis * alphaGate) / 0.13) * 54;
      const darkPart = Math.min(1, (avgDarkCompVis * alphaGate) / 0.18) * 34;
      // 半透明帯（0.20 以上）かつ白背景で最低限見えているときだけガラス質感ボーナス +12 点（不透明ベタ塗りは控えめ）
      const visOk = avgLightCompVis >= 0.04;
      const glassBonus = !visOk ? 0 : translucentRatio >= 0.2 ? 12 : translucentRatio > 0.08 ? 6 : 0;
      const blownPenalty = warnings.includes("W_BLOWN_OUT") ? Math.min(24, maxBlown * 140) : maxBlown > 0.1 ? 6 : 0;
      contrast = clamp100(lightPart + darkPart + glassBonus - blownPenalty);
    }
    if (avgLightCompVis * alphaGate < 0.07) {
      suggestions.push("白背景 UI 上での色差・透明ハイライトが弱めです。filter.iridescence や filter.chromatic、彩度のあるプリズム層を追加すると透明感を保ったまま映えます。");
    }
    if (warnings.includes("W_BLOWN_OUT")) {
      suggestions.push("白飛び（W_BLOWN_OUT）が強すぎます。color.tonemap（aces）や bloom の strength を抑えるとガラスの階調が残ります。");
    }
  } else if (profile === "light-bg") {
    // ライト背景 UI プロファイル: 明背景へ実際に合成した RGB 視認差を主軸に評価（背景同化・極薄表現は厳しく減点）。
    if (opaquePixSum === 0) {
      contrast = 0;
    } else {
      const lightScore = Math.min(1, (avgLightCompVis * alphaGate) / 0.14) * 100;
      const blownPenalty = warnings.includes("W_BLOWN_OUT") ? Math.min(25, maxBlown * 150) : maxBlown > 0.08 ? 6 : 0;
      contrast = clamp100(lightScore - blownPenalty);
    }
    if (avgLightCompVis * alphaGate < 0.08) {
      suggestions.push("ライト背景（白 UI）に溶け込んでいます。彩度のある中間色・プリズム色収差、または少し濃いアクセント層を追加すると視認性が上がります。");
    }
    if (warnings.includes("W_BLOWN_OUT")) {
      suggestions.push("白飛び（W_BLOWN_OUT）が出ています。ライト背景上では白い光が背景と同化しやすいため、彩度を残すか color.tonemap を挟んでください。");
    }
  } else {
    const dualVis = Math.min(1, avgDarkVis / 0.38) * 55 + Math.min(1, avgLightVis / 0.28) * 45;
    const blownPenalty = warnings.includes("W_BLOWN_OUT") ? Math.min(30, maxBlown * 180) : maxBlown > 0.04 ? 8 : 0;
    contrast = clamp100(dualVis - blownPenalty);
    if (avgLightVis < 0.14) {
      suggestions.push("明背景での視認性が弱めです。濃い色の縁取り（filter.outline / filter.edge）や彩度のある中間色を加えると映えます。");
    }
    if (warnings.includes("W_BLOWN_OUT")) {
      suggestions.push("白飛び（W_BLOWN_OUT）が出ています。color.tonemap（aces）や filter.glow.strength の調整を検討してください。");
    }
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
    const peakAlphaBias = profile === "ui-glass" ? 0.25 : 0.4;
    const peakIdx = stats.reduce(
      (best, s) => (s.coverage * (peakAlphaBias + s.maxAlpha) > stats[best]!.coverage * (peakAlphaBias + stats[best]!.maxAlpha) ? s.frame : best),
      0,
    );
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
  let clarity: number;
  if (profile === "ui-glass") {
    if (opaquePixSum === 0) {
      clarity = 0;
    } else {
      const edgeDensity = glassEdgeEnergySum / opaquePixSum;
      if (edgeDensity < 0.025) {
        clarity = clamp100((edgeDensity / 0.025) * 90);
        suggestions.push("光の輪郭・ハイライト芯がやや淡すぎます。細いプリズム光輪・filter.glint・針粒子を加えると透明感とキレが両立します。");
      } else if (edgeDensity <= 0.62) {
        clarity = clamp100(96 - Math.abs(edgeDensity - 0.18) * 20);
      } else {
        clarity = clamp100(Math.max(50, 92 - (edgeDensity - 0.62) * 55));
        suggestions.push("細かいノイズ成分が多めです。コースティクスやノイズの scale を少し下げるとガラスの透明感が際立ちます。");
      }
    }
  } else if (profile === "light-bg") {
    if (opaquePixSum === 0) {
      clarity = 0;
    } else {
      const edgeDensity = lightEdgeEnergySum / opaquePixSum;
      if (edgeDensity < 0.03) {
        clarity = clamp100((edgeDensity / 0.03) * 90);
        suggestions.push("明背景での輪郭がやや淡めです。色相コントラストのあるエッジやハイライト芯を加えると締まります。");
      } else if (edgeDensity <= 0.65) {
        clarity = clamp100(95 - Math.abs(edgeDensity - 0.22) * 24);
      } else {
        clarity = clamp100(Math.max(45, 92 - (edgeDensity - 0.65) * 60));
        suggestions.push("細かいノイズ成分が多めです。ノイズの scale を下げるか塊感を整理すると読みやすくなります。");
      }
    }
  } else {
    const edgeDensity = opaquePixSum > 0 ? edgeEnergySum / opaquePixSum : 0;
    if (edgeDensity < 0.06) {
      clarity = clamp100(55 + (edgeDensity / 0.06) * 40);
      suggestions.push("輪郭がややぼんやりしています。softness を下げるか core 層・filter.edge / outline を追加すると締まります。");
    } else if (edgeDensity <= 0.65) {
      clarity = clamp100(95 - Math.abs(edgeDensity - 0.24) * 28);
    } else {
      clarity = clamp100(Math.max(45, 92 - (edgeDensity - 0.65) * 65));
      suggestions.push("細かいノイズ成分が多めです。ノイズの scale を下げるか filter.metaball / threshold で塊感を整理すると読みやすくなります。");
    }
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

  let score = clamp100(contrast * 0.2 + rhythm * 0.2 + clarity * 0.2 + framing * 0.2 + continuity * 0.2);
  // UI 向けプロファイルでは、対象背景上で事実上見えない・同化している演出へ高ランク（A/S）が付かないよう視認性上限を掛ける。
  if (profile === "light-bg" && contrast < 45) {
    score = Math.min(score, clamp100(contrast * 1.15 + 10));
  } else if (profile === "ui-glass") {
    if (contrast < 45 || avgLightCompVis * alphaGate < 0.04) {
      const visCap = clamp100(Math.min(contrast, (avgLightCompVis * alphaGate / 0.08) * 60) * 1.15 + 12);
      score = Math.min(score, visCap);
    } else if (translucentRatio < 0.05) {
      // 不透明ベタ塗り単体はガラス透明感スコアの上限を抑え、半透明プリズム表現を優位に保つ
      score = Math.min(score, 85);
    }
  }
  return {
    score,
    grade: gradeOfScore(score),
    profile,
    breakdown: { contrast, rhythm, clarity, framing, continuity },
    warnings,
    suggestions,
  };
}
