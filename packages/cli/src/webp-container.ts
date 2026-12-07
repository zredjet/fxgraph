// 外部依存ゼロの純粋 TypeScript WebP（RIFF WEBP / VP8 / VP8L / VP8X + ANIM + ANMF）コンテナパーサ（Wave 18）。
// Node 側でブラウザを起動せずに寸法・フレーム数を高速に検証し、各フレームの単体 WebP バイナリを抽出する。
// ピクセル展開はブラウザ（Playwright Chromium / エディタ）のネイティブデコーダ（createImageBitmap）で安全に行う。

export interface WebpFrameChunk {
  x: number;
  y: number;
  width: number;
  height: number;
  durationMs: number;
  blend: boolean;
  dispose: boolean;
  /** 独立してデコード可能な単体静止 WebP バイナリ。 */
  webp: Uint8Array;
}

export interface ParsedWebp {
  width: number;
  height: number;
  frames: WebpFrameChunk[];
  loop: boolean;
}

function readU16LE(b: Uint8Array, o: number): number {
  return b[o]! | (b[o + 1]! << 8);
}

function readU24LE(b: Uint8Array, o: number): number {
  return b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16);
}

function readU32LE(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}

function writeU32LE(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}

function fourCC(b: Uint8Array, o: number): string {
  return String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);
}

function wrapRiffWebp(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeU32LE(out, 4, 4 + payload.length);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set(payload, 12);
  return out;
}

/** バイト列が RIFF WEBP か判定する。 */
export function isWebpBytes(buf: Uint8Array): boolean {
  return buf.length >= 16 && fourCC(buf, 0) === "RIFF" && fourCC(buf, 8) === "WEBP";
}

/** 静止 WebP またはアニメーション WebP（VP8X+ANIM+ANMF）の寸法・フレーム一覧を解析する。 */
export function parseWebpContainer(buf: Uint8Array): ParsedWebp {
  if (!isWebpBytes(buf)) throw new Error("WebP ファイルのヘッダ（RIFF/WEBP）が正しくありません。");
  let width = 0;
  let height = 0;
  let loop = false;
  const frames: WebpFrameChunk[] = [];

  let offset = 12;
  while (offset + 8 <= buf.length) {
    const tag = fourCC(buf, offset);
    const size = readU32LE(buf, offset + 4);
    const start = offset + 8;
    const end = start + size;
    const next = end + (size & 1);
    if (end > buf.length || next <= offset) break;

    if (tag === "VP8 " && size >= 10) {
      // Lossy keyframe header: bytes 3..5 = 0x9d 0x01 0x2a, bytes 6..7 = width & 0x3fff, 8..9 = height & 0x3fff
      if (buf[start + 3] === 0x9d && buf[start + 4] === 0x01 && buf[start + 5] === 0x2a) {
        width = readU16LE(buf, start + 6) & 0x3fff;
        height = readU16LE(buf, start + 8) & 0x3fff;
      }
    } else if (tag === "VP8L" && size >= 5 && buf[start] === 0x2f) {
      const bits = readU32LE(buf, start + 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (tag === "VP8X" && size >= 10) {
      width = readU24LE(buf, start + 4) + 1;
      height = readU24LE(buf, start + 7) + 1;
    } else if (tag === "ANIM" && size >= 6) {
      const loopCount = readU16LE(buf, start + 4);
      loop = loopCount === 0;
    } else if (tag === "ANMF" && size > 16) {
      const x = readU24LE(buf, start) * 2;
      const y = readU24LE(buf, start + 3) * 2;
      const fw = readU24LE(buf, start + 6) + 1;
      const fh = readU24LE(buf, start + 9) + 1;
      const durationMs = Math.max(10, readU24LE(buf, start + 12));
      const flags = buf[start + 15]!;
      const dispose = (flags & 0x01) !== 0;
      const blend = (flags & 0x02) === 0; // bit 1 == 0 means alpha blend
      const frameData = buf.subarray(start + 16, end);
      // 単体でデコード可能な RIFF WEBP に包む（ALPH がある場合は VP8X ヘッダを添える）
      let hasAlph = false;
      let inner = 0;
      while (inner + 8 <= frameData.length) {
        const subTag = fourCC(frameData, inner);
        const subSize = readU32LE(frameData, inner + 4);
        if (subTag === "ALPH") hasAlph = true;
        inner += 8 + subSize + (subSize & 1);
      }
      let singleWebp: Uint8Array;
      if (hasAlph) {
        const vp8x = new Uint8Array(18);
        vp8x.set([0x56, 0x50, 0x38, 0x58], 0); // VP8X
        writeU32LE(vp8x, 4, 10);
        vp8x[8] = 0x10; // ALPHA
        vp8x[12] = (fw - 1) & 0xff;
        vp8x[13] = ((fw - 1) >>> 8) & 0xff;
        vp8x[14] = ((fw - 1) >>> 16) & 0xff;
        vp8x[15] = (fh - 1) & 0xff;
        vp8x[16] = ((fh - 1) >>> 8) & 0xff;
        vp8x[17] = ((fh - 1) >>> 16) & 0xff;
        const combined = new Uint8Array(vp8x.length + frameData.length);
        combined.set(vp8x, 0);
        combined.set(frameData, vp8x.length);
        singleWebp = wrapRiffWebp(combined);
      } else {
        singleWebp = wrapRiffWebp(frameData);
      }
      frames.push({ x, y, width: fw, height: fh, durationMs, blend, dispose, webp: singleWebp });
    }
    offset = next;
  }

  if (width <= 0 || height <= 0) {
    throw new Error("WebP から画像サイズを読み取れませんでした。");
  }
  if (frames.length === 0) {
    frames.push({ x: 0, y: 0, width, height, durationMs: 100, blend: false, dispose: false, webp: new Uint8Array(buf) });
  }
  return { width, height, frames, loop };
}
