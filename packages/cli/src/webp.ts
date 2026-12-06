// アニメーション WebP（RIFF WEBP Extended File Format: VP8X + ANIM + ANMF）のアセンブラ（Wave 12）。
// 外部依存ゼロ。Chromium でエンコードした 1 フレームずつの WebP から VP8 / VP8L / ALPH チャンクを抽出し、
// 完全決定的・フルアルファ・フレーム別尺（frameDurations）対応のアニメーション WebP を組み立てる。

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
      if (tag === "VP8L") hasAlpha = true;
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
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 0x1000000 || height > 0x1000000) {
    throw new Error(`アニメーション WebP のサイズ（${width}×${height}）が範囲外です。`);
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
