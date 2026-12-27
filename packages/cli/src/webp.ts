// アニメーション WebP（RIFF WEBP Extended File Format: VP8X + ANIM + ANMF）のアセンブラ（Wave 12）
// および WebP 品質・圧縮モード制御・背景合成・軽量化ガイド（Wave 21）。
// 外部依存ゼロ。Chromium でエンコードした 1 フレームずつの WebP から VP8 / VP8L / ALPH チャンクを抽出し、
// 完全決定的・フルアルファ・フレーム別尺（frameDurations）対応のアニメーション WebP を組み立てる。

import { frameTrimBox, suggest } from "@fxgraph/core";
import { CliError } from "./errors";

export const WEBP_MODES = ["lossy", "near-lossless", "lossless"] as const;
export type WebpMode = (typeof WEBP_MODES)[number];

export function parseWebpQualityOption(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > 100) {
    throw new CliError("E_ARGS", "--webp-quality", `--webp-quality は 1〜100 の整数です（実際は ${text}）。`, "`--webp-quality 80` のように指定する。");
  }
  return n;
}

export function parseWebpModeOption(text: string | undefined): WebpMode | undefined {
  if (text === undefined) return undefined;
  const found = WEBP_MODES.find((m) => m === text);
  if (found) return found;
  const near = suggest(text, WEBP_MODES);
  throw new CliError(
    "E_ARGS",
    "--webp-mode",
    `--webp-mode に "${text}" はありません。使えるのは ${WEBP_MODES.join("、")} です。`,
    near ? `--webp-mode ${near} と書く。` : "`--webp-mode lossy`、`--webp-mode near-lossless`、`--webp-mode lossless` のいずれかを指定する。",
  );
}

/** 出力ノードの enum インデックス（0/1/2）または文字列から WebpMode を返す。 */
export function resolveWebpMode(raw: unknown, fallback: WebpMode = "lossy"): WebpMode {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw < WEBP_MODES.length) {
    return WEBP_MODES[raw]!;
  }
  if (typeof raw === "string" && (WEBP_MODES as readonly string[]).includes(raw)) {
    return raw as WebpMode;
  }
  return fallback;
}

/**
 * WebP 品質（1〜100）と圧縮方式（lossy / near-lossless / lossless）に応じて、
 * Chromium エンコーダへ渡す RGBA と quality（0.01〜1.0）を決定的に準備する。
 * 既定（quality=95, mode="lossy"）は入力そのまま・quality=0.95 となり既存出力と完全バイト一致する。
 */
export function prepareWebpEncode(rgba: Uint8Array, quality = 95, mode: WebpMode = "lossy"): { rgba: Uint8Array; quality: number } {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  if (mode === "lossless") {
    return { rgba, quality: 1 };
  }
  if (mode === "near-lossless") {
    // 透明画素の RGB をゼロクリアし、RGB チャンネルのみ品質に応じた穏やかな量子化を施したうえで
    // VP8L（quality=1.0）へ渡すことで 4:2:0 色滲みなしに高圧縮化する（アルファ値は劣化させずそのまま保持）。
    const rgbStep = q >= 95 ? 2 : q >= 85 ? 4 : q >= 70 ? 6 : 8;
    const out = new Uint8Array(rgba.length);
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3]!;
      if (a === 0) {
        out[i] = 0;
        out[i + 1] = 0;
        out[i + 2] = 0;
        out[i + 3] = 0;
        continue;
      }
      out[i] = Math.min(255, Math.round(rgba[i]! / rgbStep) * rgbStep);
      out[i + 1] = Math.min(255, Math.round(rgba[i + 1]! / rgbStep) * rgbStep);
      out[i + 2] = Math.min(255, Math.round(rgba[i + 2]! / rgbStep) * rgbStep);
      out[i + 3] = a;
    }
    return { rgba: out, quality: 1 };
  }
  // lossy: 100 のとき Chromium がロスレスへ切り替わらないよう 0.99 に収め、既定 95 はそのまま 0.95。
  return { rgba, quality: q >= 100 ? 0.99 : q / 100 };
}

/**
 * ストレートアルファ RGBA フレームを指定した背景色（プリマルチプライド RGBA 0〜1）の上へ合成する。
 * 背景アルファが 0（既定の #00000000）なら元のフレームをそのまま返す（完全バイト互換）。
 */
export function flattenFrameOnBackground(rgba: Uint8Array, bgPremul: readonly number[] | undefined): Uint8Array {
  if (!bgPremul || bgPremul.length < 4) return rgba;
  const bgA = Math.max(0, Math.min(1, bgPremul[3] ?? 0));
  if (bgA <= 0) return rgba;
  const bgR = Math.min(1, (bgPremul[0] ?? 0) / bgA);
  const bgG = Math.min(1, (bgPremul[1] ?? 0) / bgA);
  const bgB = Math.min(1, (bgPremul[2] ?? 0) / bgA);
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const srcA = rgba[i + 3]! / 255;
    const invSrcA = 1 - srcA;
    const outA = srcA + bgA * invSrcA;
    if (outA <= 1e-6) continue;
    const srcR = rgba[i]! / 255;
    const srcG = rgba[i + 1]! / 255;
    const srcB = rgba[i + 2]! / 255;
    const r = (srcR * srcA + bgR * bgA * invSrcA) / outA;
    const g = (srcG * srcA + bgG * bgA * invSrcA) / outA;
    const b = (srcB * srcA + bgB * bgA * invSrcA) / outA;
    out[i] = Math.round(Math.min(1, Math.max(0, r)) * 255);
    out[i + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255);
    out[i + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255);
    out[i + 3] = Math.round(Math.min(1, Math.max(0, outA)) * 255);
  }
  return out;
}

/** フレーム群の余白トリムによる面積削減率（0〜100%）を見積もる。 */
export function estimateTrimSavingsPercent(frames: readonly Uint8Array[], width: number, height: number, additive = false): number {
  if (frames.length === 0 || width <= 0 || height <= 0) return 0;
  const rawArea = frames.length * width * height;
  let trimmedArea = 0;
  for (const frame of frames) {
    const [x0, y0, x1, y1] = frameTrimBox(frame, width, height, additive);
    trimmedArea += Math.max(1, x1 - x0) * Math.max(1, y1 - y0);
  }
  return Math.max(0, Math.round((1 - trimmedArea / rawArea) * 100));
}

export interface ByteGuideInput {
  label: string;
  bytes: number;
  trimmed: boolean;
  trimSavingsPercent?: number;
  deduped?: boolean;
  webpQuality?: number;
  webpMode?: WebpMode;
  isPack?: boolean;
  /** アニメーション WebP（output.webp）のように dedupe 対象外の場合は true。 */
  isAnimated?: boolean;
}

/** 高解像度 PNG / WebP が 256 KB を超え、軽量化余地がある場合に具体的な案内文を返す。 */
export function formatByteReductionGuide(input: ByteGuideInput): string | null {
  if (input.bytes < 256 * 1024) return null;
  const tips: string[] = [];
  if (!input.trimmed && (input.trimSavingsPercent ?? 0) >= 15) {
    tips.push(
      input.isPack
        ? `--trim --packer maxrects（余白削減 約 ${input.trimSavingsPercent}%）`
        : `trim: true・packer: "maxrects"（余白削減 約 ${input.trimSavingsPercent}%）`,
    );
  }
  if (input.webpMode === "lossless" || input.webpMode === "near-lossless") {
    const modeNote = input.webpMode === "lossless" ? "lossless" : `near-lossless q=${input.webpQuality ?? 95}`;
    tips.push(
      input.isPack
        ? `--webp-mode lossy --webp-quality 80（現在 ${modeNote}）`
        : `webpMode: "lossy"・webpQuality: 80 または --webp-mode lossy --webp-quality 80（現在 ${modeNote}）`,
    );
  } else if (input.webpQuality !== undefined && input.webpQuality >= 85) {
    tips.push(
      input.isPack
        ? `--webp-quality 78（現在 q=${input.webpQuality}）`
        : `webpQuality: 78 または --webp-quality 78（現在 q=${input.webpQuality}）`,
    );
  }
  if (!input.isAnimated && !input.deduped) {
    tips.push(input.isPack ? "--dedupe（重複コマ共有）" : "dedupe: true（重複コマ共有）");
  }
  if (tips.length === 0) return null;
  const kb = Math.round(input.bytes / 1024);
  return `軽量化ガイド: ${input.label} が ${kb} KB です。${tips.join(" / ")} の併用で容量を大幅に抑えられます。`;
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16) | (buf[offset + 3]! << 24)) >>> 0;
}

function writeU16LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeU24LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
}

function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function fourCC(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(buf[offset]!, buf[offset + 1]!, buf[offset + 2]!, buf[offset + 3]!);
}

function makeChunk(tag: string, payload: Uint8Array): Uint8Array {
  const padded = payload.length + (payload.length & 1);
  const out = new Uint8Array(8 + padded);
  for (let i = 0; i < 4; i++) out[i] = tag.charCodeAt(i);
  writeU32LE(out, 4, payload.length);
  out.set(payload, 8);
  return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** 静止 WebP コンテナから ANMF 内に入れられるフレームペイロード（[ALPH] + VP8/VP8L チャンク列）を抽出する。 */
function extractFrameBitstream(webp: Uint8Array): { payload: Uint8Array; hasAlpha: boolean } {
  if (webp.length < 12 || fourCC(webp, 0) !== "RIFF" || fourCC(webp, 8) !== "WEBP") {
    throw new Error("有効な WebP ヘッダ（RIFF/WEBP）ではありません。");
  }
  const parts: Uint8Array[] = [];
  let hasAlpha = false;
  let hasImage = false;
  let offset = 12;
  while (offset + 8 <= webp.length) {
    const tag = fourCC(webp, offset);
    const size = readU32LE(webp, offset + 4);
    const chunkEnd = offset + 8 + size;
    const next = chunkEnd + (size & 1);
    if (chunkEnd > webp.length || next <= offset) break;
    if (tag === "ALPH") {
      hasAlpha = true;
      parts.push(makeChunk(tag, webp.subarray(offset + 8, chunkEnd)));
    } else if (tag === "VP8 " || tag === "VP8L") {
      hasImage = true;
      // VP8L ヘッダ（payload[0]=0x2f, payload[1..4]=u32 LE）の bit 28（payload[4] bit 4 = 0x10）が alpha_is_used。
      if (tag === "VP8L") {
        const vp8lPayload = webp.subarray(offset + 8, chunkEnd);
        if (vp8lPayload.length >= 5 && vp8lPayload[0] === 0x2f) {
          if ((vp8lPayload[4]! & 0x10) !== 0) hasAlpha = true;
        } else {
          hasAlpha = true;
        }
      }
      parts.push(makeChunk(tag, webp.subarray(offset + 8, chunkEnd)));
    }
    offset = next;
  }
  if (!hasImage || parts.length === 0) {
    throw new Error("WebP から画像ビットストリーム（VP8 / VP8L）を抽出できませんでした。");
  }
  return { payload: concatBytes(parts), hasAlpha };
}

/**
 * 1 フレームずつの静止 WebP 配列から、アニメーション WebP（RIFF WEBP / VP8X / ANIM / ANMF）を生成する。
 * @param frameWebps 各フレームの静止 WebP バイト列（同じ幅・高さ）
 * @param width キャンバス幅（1〜16777216）
 * @param height キャンバス高さ（1〜16777216）
 * @param durationsMs 各フレームの表示時間（ミリ秒。整数に丸めて最低 10ms）
 * @param loop true で無限ループ（loopCount=0）、false で 1 回再生（loopCount=1）
 */
export function encodeAnimatedWebp(
  frameWebps: readonly Uint8Array[],
  width: number,
  height: number,
  durationsMs: readonly number[],
  loop: boolean,
): Uint8Array {
  if (frameWebps.length === 0) throw new Error("アニメーション WebP には 1 フレーム以上が必要です。");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16383 || height > 16383) {
    throw new Error(`アニメーション WebP のサイズ（${width}×${height}）が WebP 上限（1〜16383 px）を超えています。`);
  }
  const extracted = frameWebps.map((raw) => extractFrameBitstream(raw));
  const anyAlpha = extracted.some((entry) => entry.hasAlpha);

  // VP8X チャンク（10 バイト）: flags (ANIM=0x02 | ALPHA=0x10), reserved 3B, width-1 (3B), height-1 (3B)
  const vp8xPayload = new Uint8Array(10);
  vp8xPayload[0] = 0x02 | (anyAlpha ? 0x10 : 0x00);
  writeU24LE(vp8xPayload, 4, Math.max(0, width - 1));
  writeU24LE(vp8xPayload, 7, Math.max(0, height - 1));

  // ANIM チャンク（6 バイト）: BGRA 背景色（完全透明黒 0x00000000）+ loopCount (u16 LE)
  const animPayload = new Uint8Array(6);
  writeU16LE(animPayload, 4, loop ? 0 : 1);

  const chunks: Uint8Array[] = [makeChunk("VP8X", vp8xPayload), makeChunk("ANIM", animPayload)];
  for (let i = 0; i < extracted.length; i++) {
    const { payload } = extracted[i]!;
    const duration = Math.max(10, Math.min(0xffffff, Math.round(durationsMs[i] ?? 42)));
    const anmf = new Uint8Array(16 + payload.length);
    // X=0 (3B), Y=0 (3B), width-1 (3B), height-1 (3B), duration (3B), flags (1B)
    writeU24LE(anmf, 6, Math.max(0, width - 1));
    writeU24LE(anmf, 9, Math.max(0, height - 1));
    writeU24LE(anmf, 12, duration);
    // bit 1 (0x02): Do not blend (上書き), bit 0 (0x01): Dispose to background color
    anmf[15] = 0x03;
    anmf.set(payload, 16);
    chunks.push(makeChunk("ANMF", anmf));
  }

  const body = concatBytes(chunks);
  const riff = new Uint8Array(12 + body.length);
  riff[0] = 0x52; // R
  riff[1] = 0x49; // I
  riff[2] = 0x46; // F
  riff[3] = 0x46; // F
  writeU32LE(riff, 4, 4 + body.length);
  riff[8] = 0x57; // W
  riff[9] = 0x45; // E
  riff[10] = 0x42; // B
  riff[11] = 0x50; // P
  riff.set(body, 12);
  return riff;
}
