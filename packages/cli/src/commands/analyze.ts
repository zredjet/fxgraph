// `fxgraph analyze <file.png|file.gif> [--cols <n>] [--rows <n>] [--fps <n>] [--json]`（Wave 12）。
// 参考 GIF / スプライトシート PNG から、フレーム数・FPS・実効サイズ・重心軌跡・主要カラーパレット（color.ramp 候補）・
// 輝度ピーク（events 候補）・ループ連続性を決定的に定量抽出し、AI や人間のグラフ設計ブリーフとして出力する。

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { frameStats, loopSeam } from "@fxgraph/core";
import { CliError } from "../errors";
import { formatTable } from "../format";
import { decodeGif, isGifBytes } from "../gif-decode";
import { decodePng } from "../png";
import { sliceSpriteSheet } from "../ref";

const USAGE = "`fxgraph analyze <file.png|file.gif> [--cols <n>] [--rows <n>] [--fps <n>] [--json]` の形で実行する。";

export interface PaletteColor {
  hex: string;
  weight: number;
  luma: number;
}

export interface AnalyzeReport {
  version: 1;
  file: string;
  format: "gif" | "png";
  frameSize: [number, number];
  frames: number;
  fps: number;
  loopLikely: boolean;
  seamDiff: number | null;
  typicalDiff: number | null;
  peakFrame: number;
  peakBrightness: number;
  activeRange: [number, number];
  overallBbox: [number, number, number, number] | null;
  centroidStart: [number, number] | null;
  centroidPeak: [number, number] | null;
  centroidEnd: [number, number] | null;
  motionKind: "static" | "expand" | "linear" | "rise" | "fall";
  palette: PaletteColor[];
  suggestedRamp: [number, string][];
  suggestedEvents: { frame: number; name: string; reason: string }[];
  frameMetrics: { frame: number; coverage: number; peakBrightness: number; meanLuma: number }[];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

function lumaOf(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** 決定的 k-means（明度分位点初期化）で不透明画素から主要カラー k 色を抽出する。 */
export function extractPalette(frames: readonly Uint8Array[], k = 5): PaletteColor[] {
  const samples: [number, number, number, number][] = [];
  const totalPixels = frames.reduce((s, f) => s + f.length / 4, 0);
  const stride = Math.max(1, Math.floor(totalPixels / 12000));
  let idx = 0;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i += 4) {
      if (idx++ % stride !== 0) continue;
      const a = frame[i + 3]!;
      if (a < 24) continue;
      const r = frame[i]!;
      const g = frame[i + 1]!;
      const b = frame[i + 2]!;
      samples.push([r, g, b, lumaOf(r, g, b)]);
    }
  }
  if (samples.length === 0) return [];
  const sorted = [...samples].sort((a, b) => a[3] - b[3]);
  const clusters = Math.min(k, Math.max(1, sorted.length));
  const centroids: [number, number, number][] = [];
  for (let c = 0; c < clusters; c++) {
    const pick = sorted[Math.floor(((c + 0.5) / clusters) * sorted.length)]!;
    centroids.push([pick[0], pick[1], pick[2]]);
  }

  const counts = new Int32Array(clusters);
  for (let iter = 0; iter < 8; iter++) {
    const sumR = new Float64Array(clusters);
    const sumG = new Float64Array(clusters);
    const sumB = new Float64Array(clusters);
    counts.fill(0);
    for (const [r, g, b] of samples) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < clusters; c++) {
        const dr = r - centroids[c]![0];
        const dg = g - centroids[c]![1];
        const db = b - centroids[c]![2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      sumR[best]! += r;
      sumG[best]! += g;
      sumB[best]! += b;
      counts[best]! += 1;
    }
    for (let c = 0; c < clusters; c++) {
      if (counts[c]! > 0) {
        centroids[c] = [sumR[c]! / counts[c]!, sumG[c]! / counts[c]!, sumB[c]! / counts[c]!];
      }
    }
  }

  const result: PaletteColor[] = [];
  for (let c = 0; c < clusters; c++) {
    if (counts[c]! <= 0) continue;
    const [r, g, b] = centroids[c]!;
    result.push({
      hex: rgbToHex(r, g, b),
      weight: Number((counts[c]! / samples.length).toFixed(3)),
      luma: Number(lumaOf(r, g, b).toFixed(3)),
    });
  }
  // 暗い色→明るい色の順で color.ramp にそのまま並べられる形へ。
  result.sort((a, b) => a.luma - b.luma);
  return result;
}

function frameCentroidAndLuma(rgba: Uint8Array, width: number, height: number): { centroid: [number, number] | null; meanLuma: number; peakLuma: number } {
  let wSum = 0;
  let xSum = 0;
  let ySum = 0;
  let lumaSum = 0;
  let peakLuma = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3]! / 255;
      if (a <= 0.04) continue;
      const luma = lumaOf(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
      if (luma * a > peakLuma) peakLuma = luma * a;
      wSum += a;
      xSum += ((x + 0.5) / width) * a;
      ySum += ((y + 0.5) / height) * a;
      lumaSum += luma * a;
    }
  }
  if (wSum <= 0) return { centroid: null, meanLuma: 0, peakLuma: 0 };
  return {
    centroid: [Number((xSum / wSum).toFixed(3)), Number((ySum / wSum).toFixed(3))],
    meanLuma: Number((lumaSum / wSum).toFixed(3)),
    peakLuma: Number(peakLuma.toFixed(3)),
  };
}

function parseOptionalInt(text: string | undefined, flag: string): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > 128) {
    throw new CliError("E_ARGS", flag, `${flag} は 1〜128 の整数です（実際は ${text}）。`);
  }
  return n;
}

/** 参考 GIF / スプライトシート PNG を解析し定量レポートを返す（`analyze` と `draft` で共有）。 */
export function analyzeReferenceFile(
  file: string,
  options: { cols?: number; rows?: number; fps?: number } = {},
): AnalyzeReport {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(file));
  } catch (error) {
    throw new CliError("E_IMAGE", file, `ファイル "${file}" を読めませんでした（${error instanceof Error ? error.message : String(error)}）。`);
  }

  const colsOpt = options.cols;
  const rowsOpt = options.rows;
  const fpsOpt = options.fps;

  let format: "gif" | "png";
  let width: number;
  let height: number;
  let frames: Uint8Array[];
  let fps: number;
  let gifLoopHint = false;

  if (isGifBytes(bytes)) {
    format = "gif";
    let decoded;
    try {
      decoded = decodeGif(bytes);
    } catch (error) {
      throw new CliError(
        "E_IMAGE",
        file,
        `GIF としてデコードできませんでした（${error instanceof Error ? error.message : String(error)}）。`,
        "有効な GIF87a / GIF89a、または PNG ファイルを指定する。",
      );
    }
    width = decoded.width;
    height = decoded.height;
    frames = decoded.frames;
    const avgMs = decoded.delaysMs.reduce((s, d) => s + d, 0) / Math.max(1, decoded.delaysMs.length);
    fps = fpsOpt ?? Math.max(1, Math.min(60, Math.round(1000 / Math.max(16, avgMs))));
    gifLoopHint = decoded.loop;
  } else {
    format = "png";
    let decoded;
    try {
      decoded = decodePng(bytes);
    } catch (error) {
      throw new CliError("E_IMAGE", file, `PNG/GIF として読めませんでした（${error instanceof Error ? error.message : String(error)}）。`);
    }
    let cols = colsOpt ?? 1;
    let rows = rowsOpt ?? 1;
    if (colsOpt === undefined && rowsOpt === undefined) {
      if (decoded.width > decoded.height && decoded.width % decoded.height === 0 && decoded.width / decoded.height <= 64) {
        cols = decoded.width / decoded.height;
        rows = 1;
      } else if (decoded.width === decoded.height && decoded.width >= 256 && decoded.width % 64 === 0) {
        cols = 1;
        rows = 1;
      }
    }
    const sliced = sliceSpriteSheet(decoded, cols, rows);
    width = sliced[0]!.width;
    height = sliced[0]!.height;
    frames = sliced.map((s) => s.data);
    fps = fpsOpt ?? 24;
  }

  const stats = frames.map((f, i) => frameStats(i, f, width, height));
  const extra = frames.map((f) => frameCentroidAndLuma(f, width, height));
  const seam = frames.length >= 3 ? loopSeam(frames) : null;
  const loopLikely =
    frames.length >= 3 &&
    (gifLoopHint || (seam !== null && seam.typical > 0 && seam.seam <= seam.typical * 1.6 && stats[0]!.coverage > 0.01 && stats[stats.length - 1]!.coverage > 0.01));

  let peakFrame = 0;
  let peakScore = -1;
  let firstActive = -1;
  let lastActive = -1;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < stats.length; i++) {
    const st = stats[i]!;
    const score = st.coverage * (0.5 + extra[i]!.meanLuma);
    if (score > peakScore) {
      peakScore = score;
      peakFrame = i;
    }
    if (st.coverage > 0.002) {
      if (firstActive < 0) firstActive = i;
      lastActive = i;
    }
    if (st.bbox) {
      minX = Math.min(minX, st.bbox[0]);
      minY = Math.min(minY, st.bbox[1]);
      maxX = Math.max(maxX, st.bbox[2]);
      maxY = Math.max(maxY, st.bbox[3]);
    }
  }
  const activeRange: [number, number] = firstActive >= 0 ? [firstActive, lastActive] : [0, Math.max(0, frames.length - 1)];
  const overallBbox: [number, number, number, number] | null = maxX >= 0 ? [minX, minY, maxX, maxY] : null;

  const centroidStart = extra[activeRange[0]]?.centroid ?? null;
  const centroidPeak = extra[peakFrame]?.centroid ?? null;
  const centroidEnd = extra[activeRange[1]]?.centroid ?? null;

  let motionKind: AnalyzeReport["motionKind"] = "static";
  if (centroidStart && centroidEnd) {
    const dx = centroidEnd[0] - centroidStart[0];
    const dy = centroidEnd[1] - centroidStart[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 0.08) {
      const startCov = stats[activeRange[0]]?.coverage ?? 0;
      const peakCov = stats[peakFrame]?.coverage ?? 0;
      motionKind = peakCov > startCov * 1.5 ? "expand" : "static";
    } else if (Math.abs(dy) > Math.abs(dx) * 1.4) {
      motionKind = dy < 0 ? "rise" : "fall";
    } else {
      motionKind = "linear";
    }
  }

  const palette = extractPalette(frames, 5);
  const suggestedRamp: [number, string][] =
    palette.length >= 2
      ? [
          [0, "#00000000"],
          ...palette.map((c, idx): [number, string] => [Number((0.15 + (0.85 * idx) / (palette.length - 1)).toFixed(2)), c.hex]),
        ]
      : palette.length === 1
        ? [
            [0, "#00000000"],
            [1, palette[0]!.hex],
          ]
        : [];

  const suggestedEvents: AnalyzeReport["suggestedEvents"] = [];
  if (frames.length >= 4) {
    if (peakFrame > 0 && peakFrame < frames.length - 1) {
      suggestedEvents.push({ frame: Math.max(0, Math.floor(peakFrame * 0.4)), name: "charge", reason: "ピーク前の立ち上がり" });
    }
    suggestedEvents.push({ frame: peakFrame, name: "hit", reason: "面積×輝度が最大になるピークフレーム" });
    if (activeRange[1] > peakFrame) {
      suggestedEvents.push({ frame: Math.min(frames.length - 1, Math.round((peakFrame + activeRange[1]) / 2)), name: "dissipate", reason: "減衰・余韻フェーズ" });
    }
  }

  return {
    version: 1,
    file: basename(file),
    format,
    frameSize: [width, height],
    frames: frames.length,
    fps,
    loopLikely,
    seamDiff: seam ? Number(seam.seam.toFixed(4)) : null,
    typicalDiff: seam ? Number(seam.typical.toFixed(4)) : null,
    peakFrame,
    peakBrightness: extra[peakFrame]?.peakLuma ?? 0,
    activeRange,
    overallBbox,
    centroidStart,
    centroidPeak,
    centroidEnd,
    motionKind,
    palette,
    suggestedRamp,
    suggestedEvents,
    frameMetrics: stats.map((s, i) => ({
      frame: i,
      coverage: Number(s.coverage.toFixed(4)),
      peakBrightness: extra[i]!.peakLuma,
      meanLuma: extra[i]!.meanLuma,
    })),
  };
}

export async function runAnalyze(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      cols: { type: "string" },
      rows: { type: "string" },
      fps: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "analyze", "解析する PNG または GIF ファイルを 1 つ指定してください。", USAGE);
  }
  const file = positionals[0]!;
  const colsOpt = parseOptionalInt(values.cols, "--cols");
  const rowsOpt = parseOptionalInt(values.rows, "--rows");
  const fpsOpt = parseOptionalInt(values.fps, "--fps");
  const asJson = values.json === true;

  const report = analyzeReferenceFile(file, {
    ...(colsOpt !== undefined ? { cols: colsOpt } : {}),
    ...(rowsOpt !== undefined ? { rows: rowsOpt } : {}),
    ...(fpsOpt !== undefined ? { fps: fpsOpt } : {}),
  });
  const [width, height] = report.frameSize;
  const { format, fps, loopLikely, motionKind, peakFrame, activeRange, overallBbox, palette, suggestedRamp, suggestedEvents } = report;

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`analyze ${basename(file)}（${format.toUpperCase()}、${width}×${height}、${report.frames} フレーム、推定 ${fps} fps）`);
    console.log(
      formatTable([
        ["項目", "値"],
        ["ループ傾向", loopLikely ? `ループ向き（seam ${report.seamDiff ?? "-"} / typical ${report.typicalDiff ?? "-"}）` : `ワンショット向き（seam ${report.seamDiff ?? "-"}）`],
        ["動きの分類", motionKind],
        ["ピークフレーム", `f${peakFrame}（peakBrightness ${report.peakBrightness}）`],
        ["有効フレーム区間", `f${activeRange[0]}〜f${activeRange[1]}`],
        ["全体 bbox", overallBbox ? overallBbox.join(", ") : "空"],
        ["主要パレット（暗→明）", palette.map((c) => `${c.hex}(${Math.round(c.weight * 100)}%)`).join("  ") || "—"],
        ["推奨 events", suggestedEvents.map((e) => `f${e.frame}:${e.name}`).join("、") || "—"],
      ]),
    );
    if (suggestedRamp.length > 0) {
      console.log("");
      console.log(`color.ramp 候補: ${JSON.stringify(suggestedRamp)}`);
    }
  }
  return 0;
}
