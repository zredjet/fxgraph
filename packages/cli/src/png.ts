// PNG の読み書き。
// 書くのは 8 ビット RGBA、インターレースなし、フィルタなしだけ。
// 自前で持つ理由: 成果物を RGBA のバイト列から直接書くため（SPEC 10.2）と、
// 出力をバイト単位で決定的にするため（時刻などの付加情報を一切書かない）。
// 読むのは、インターレースなしの全カラータイプと全ビット深度（既存のスプライト画像を読み込むため）。
// 読んだ結果は常に 8 ビット RGBA。色空間のチャンク（gAMA、sRGB、iCCP など）は読まず、値をそのまま返す。

import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(data, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, data, tail]);
}

/** RGBA（ストレートアルファ、行 0 が上端）を PNG にする。成果物は既定の level=9、確認用コンタクトシートは level=6 を指定可。 */
export function encodePng(width: number, height: number, rgba: Uint8Array, level = 9): Buffer {
  if (rgba.length !== width * height * 4) throw new Error(`PNG: 画素データの長さが ${width}×${height} と合いません。`);
  if (!Number.isInteger(level) || level < 0 || level > 9) {
    throw new RangeError(`PNG: 圧縮レベル level は 0〜9 の整数です（実際は ${String(level)}）。`);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // ビット深度
  header[9] = 6; // カラータイプ: RGBA
  // 圧縮方式、フィルタ方式、インターレースは 0。

  // 各行の先頭にフィルタ種別を置く。種別は 0（なし）に固定する。
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level })), chunk("IEND", Buffer.alloc(0))]);
}

interface ColorEntry {
  r: number;
  g: number;
  b: number;
  a: number;
  count: number;
}

/**
 * 決定的メディアンカット 4D（RGBA）パレット減色による 8 ビットインデックス PNG（PLTE + tRNS）エンコーダ（Wave 16）。
 * 完全透明画素は常にスロット 0 `[0,0,0,0]` へ集約し、色数が maxColors 以下ならロスレスのままインデックス化する。
 */
export function encodeIndexedPng(width: number, height: number, rgba: Uint8Array, maxColors = 256): Buffer {
  if (rgba.length !== width * height * 4) throw new Error(`PNG: 画素データの長さが ${width}×${height} と合いません。`);
  const limit = Math.max(2, Math.min(256, Math.trunc(maxColors)));
  const pixels = width * height;

  // 1. ヒストグラム集計（キーは 32bit RGBA、完全透明はすべて 0 へ統一）。
  const hist = new Map<number, number>();
  let hasTransparent = false;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]!;
    if (a === 0) {
      hasTransparent = true;
      continue;
    }
    const key = (((rgba[i]! << 24) >>> 0) | (rgba[i + 1]! << 16) | (rgba[i + 2]! << 8) | a) >>> 0;
    hist.set(key, (hist.get(key) ?? 0) + 1);
  }

  const entries: ColorEntry[] = [];
  for (const [key, count] of hist) {
    entries.push({
      r: (key >>> 24) & 0xff,
      g: (key >>> 16) & 0xff,
      b: (key >>> 8) & 0xff,
      a: key & 0xff,
      count,
    });
  }
  // 決定的な順序へ固定。
  entries.sort((a, b) => a.a - b.a || a.r - b.r || a.g - b.g || a.b - b.b);

  const palette: [number, number, number, number][] = [];
  if (hasTransparent) palette.push([0, 0, 0, 0]);
  const colorSlots = Math.max(1, limit - palette.length);

  if (entries.length <= colorSlots) {
    for (const e of entries) palette.push([e.r, e.g, e.b, e.a]);
  } else {
    // 4D メディアンカット（重み付き分散が最大のボックスを最長軸で二分割）。
    interface Box {
      items: ColorEntry[];
      range: number;
      axis: 0 | 1 | 2 | 3;
      weight: number;
    }
    const makeBox = (items: ColorEntry[]): Box => {
      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0, minA = 255, maxA = 0;
      let weight = 0;
      for (const it of items) {
        if (it.r < minR) minR = it.r;
        if (it.r > maxR) maxR = it.r;
        if (it.g < minG) minG = it.g;
        if (it.g > maxG) maxG = it.g;
        if (it.b < minB) minB = it.b;
        if (it.b > maxB) maxB = it.b;
        if (it.a < minA) minA = it.a;
        if (it.a > maxA) maxA = it.a;
        weight += it.count;
      }
      const dR = (maxR - minR) * 1.0;
      const dG = (maxG - minG) * 1.25;
      const dB = (maxB - minB) * 0.85;
      const dA = (maxA - minA) * 1.35;
      let axis: 0 | 1 | 2 | 3 = 0;
      let range = dR;
      if (dG > range) { range = dG; axis = 1; }
      if (dB > range) { range = dB; axis = 2; }
      if (dA > range) { range = dA; axis = 3; }
      return { items, range, axis, weight };
    };

    const boxes: Box[] = [makeBox(entries)];
    while (boxes.length < colorSlots) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i]!;
        if (b.items.length < 2 || b.range <= 0) continue;
        const score = b.range * Math.sqrt(b.weight);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      const target = boxes.splice(bestIdx, 1)[0]!;
      const axis = target.axis;
      const sorted = [...target.items].sort((x, y) => {
        const dx = axis === 0 ? x.r - y.r : axis === 1 ? x.g - y.g : axis === 2 ? x.b - y.b : x.a - y.a;
        return dx || x.r - y.r || x.g - y.g || x.b - y.b || x.a - y.a;
      });
      const half = target.weight / 2;
      let acc = 0;
      let split = 1;
      for (let i = 0; i < sorted.length - 1; i++) {
        acc += sorted[i]!.count;
        split = i + 1;
        if (acc >= half) break;
      }
      boxes.push(makeBox(sorted.slice(0, split)), makeBox(sorted.slice(split)));
    }

    for (const b of boxes) {
      let sr = 0, sg = 0, sb = 0, sa = 0, w = 0;
      for (const it of b.items) {
        sr += it.r * it.count;
        sg += it.g * it.count;
        sb += it.b * it.count;
        sa += it.a * it.count;
        w += it.count;
      }
      palette.push([
        Math.round(sr / Math.max(1, w)),
        Math.round(sg / Math.max(1, w)),
        Math.round(sb / Math.max(1, w)),
        Math.round(sa / Math.max(1, w)),
      ]);
    }
  }
  if (palette.length === 0) palette.push([0, 0, 0, 0]);

  // 2. 各画素を最近傍パレット番号へ写像（キー単位でキャッシュして高速化）。
  const mapCache = new Map<number, number>();
  const startSearch = hasTransparent ? 1 : 0;
  const indices = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) {
    const o = p * 4;
    const a = rgba[o + 3]!;
    if (a === 0 && hasTransparent) {
      indices[p] = 0;
      continue;
    }
    const r = rgba[o]!;
    const g = rgba[o + 1]!;
    const b = rgba[o + 2]!;
    const key = (((r << 24) >>> 0) | (g << 16) | (b << 8) | a) >>> 0;
    const cached = mapCache.get(key);
    if (cached !== undefined) {
      indices[p] = cached;
      continue;
    }
    let best = startSearch < palette.length ? startSearch : 0;
    let bestD = Infinity;
    for (let i = startSearch; i < palette.length; i++) {
      const c = palette[i]!;
      const dr = r - c[0];
      const dg = g - c[1];
      const db = b - c[2];
      const da = a - c[3];
      const d = dr * dr + dg * dg * 1.2 + db * db * 0.8 + da * da * 1.8;
      if (d < bestD) {
        bestD = d;
        best = i;
        if (d === 0) break;
      }
    }
    mapCache.set(key, best);
    indices[p] = best;
  }

  // 3. IHDR (colorType = 3, bitDepth = 8) + PLTE + 必要なら tRNS + IDAT + IEND。
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 3; // パレットインデックス

  const plte = Buffer.alloc(palette.length * 3);
  let lastAlphaIdx = -1;
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i]!;
    plte[i * 3] = c[0];
    plte[i * 3 + 1] = c[1];
    plte[i * 3 + 2] = c[2];
    if (c[3] < 255) lastAlphaIdx = i;
  }

  const chunks: Buffer[] = [SIGNATURE, chunk("IHDR", header), chunk("PLTE", plte)];
  if (lastAlphaIdx >= 0) {
    const trns = Buffer.alloc(lastAlphaIdx + 1);
    for (let i = 0; i <= lastAlphaIdx; i++) trns[i] = palette[i]![3];
    chunks.push(chunk("tRNS", trns));
  }

  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  chunks.push(chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

export interface DecodedPng {
  width: number;
  height: number;
  data: Uint8Array;
}

interface Header {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  /** 1 画素のサンプル数。 */
  channels: number;
}

/** カラータイプごとの、1 画素のサンプル数と、使えるビット深度。 */
const COLOR_TYPES: ReadonlyMap<number, { channels: number; depths: readonly number[] }> = new Map([
  [0, { channels: 1, depths: [1, 2, 4, 8, 16] }], // グレースケール
  [2, { channels: 3, depths: [8, 16] }], // RGB
  [3, { channels: 1, depths: [1, 2, 4, 8] }], // パレット
  [4, { channels: 2, depths: [8, 16] }], // グレースケール＋アルファ
  [6, { channels: 4, depths: [8, 16] }], // RGBA
]);

/** シグネチャと IHDR（8 + 25 バイト）の長さ。 */
const HEADER_LENGTH = 33;

function toBuffer(file: Uint8Array): Buffer {
  return Buffer.from(file.buffer, file.byteOffset, file.byteLength);
}

/** シグネチャと IHDR を読んで確かめる。 */
function readHeader(buffer: Buffer): Header {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("PNG ではありません。");
  // IHDR は必ず最初のチャンクで、中身は 13 バイト。
  if (buffer.length < 16 || buffer.toString("latin1", 12, 16) !== "IHDR") throw new Error("PNG: IHDR チャンクがありません。");
  if (buffer.readUInt32BE(8) !== 13) throw new Error(`PNG: IHDR チャンクの長さ ${buffer.readUInt32BE(8)} は不正です。`);
  if (buffer.length < HEADER_LENGTH) throw new Error("PNG: ファイルが IHDR チャンクの途中で切れています。");
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const bitDepth = buffer[24]!;
  const colorType = buffer[25]!;
  if (width === 0 || height === 0) throw new Error(`PNG: 大きさが 0 です（${width}×${height}）。`);
  if (width > 0x7fffffff || height > 0x7fffffff) throw new Error(`PNG: 大きさが不正です（${width}×${height}）。`);
  const kind = COLOR_TYPES.get(colorType);
  if (kind === undefined) throw new Error(`PNG: カラータイプ ${colorType} は不正です。`);
  if (!kind.depths.includes(bitDepth)) throw new Error(`PNG: カラータイプ ${colorType} にビット深度 ${bitDepth} は使えません。`);
  if (buffer[26] !== 0) throw new Error(`PNG: 圧縮方式 ${buffer[26]} は不正です。`);
  if (buffer[27] !== 0) throw new Error(`PNG: フィルタ方式 ${buffer[27]} は不正です。`);
  if (buffer[28] === 1) throw new Error("PNG: インターレースの PNG は読めません。インターレースなしで保存し直してください。");
  if (buffer[28] !== 0) throw new Error(`PNG: インターレース方式 ${buffer[28]} は不正です。`);
  return { width, height, bitDepth, colorType, channels: kind.channels };
}

/**
 * PNG の大きさだけを読む。画像データは展開しない。
 * ヘッダ（IHDR）は decodePng と同じように確かめるので、decodePng が読めない形式（インターレースなど）はここで例外になる。
 */
export function pngSize(file: Uint8Array): { width: number; height: number } {
  const { width, height } = readHeader(toBuffer(file));
  return { width, height };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * 各行のフィルタを外す。返すのは、フィルタ種別のバイトを除いた行を並べたもの。
 * bpp は「左の画素」までのバイト数。1 バイト未満の画素では 1。
 */
function unfilter(raw: Buffer, rowBytes: number, height: number, bpp: number): Uint8Array {
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)]!;
    const rowStart = y * (rowBytes + 1) + 1;
    const outStart = y * rowBytes;
    if (filter > 4) throw new Error(`PNG: フィルタ種別 ${filter} は不正です。`);
    if (filter === 0) {
      out.set(raw.subarray(rowStart, rowStart + rowBytes), outStart);
      continue;
    }
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= bpp ? out[outStart + x - bpp]! : 0;
      const up = y > 0 ? out[outStart + x - rowBytes]! : 0;
      const upLeft = x >= bpp && y > 0 ? out[outStart + x - rowBytes - bpp]! : 0;
      let predicted: number;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else predicted = paeth(left, up, upLeft);
      out[outStart + x] = (raw[rowStart + x]! + predicted) & 0xff;
    }
  }
  return out;
}

/** 行の中の index 番目のサンプルを読む。16 ビットはビッグエンディアン。8 ビット未満は、バイトの上位ビットから順に詰めてある。 */
function sampleAt(lines: Uint8Array, rowStart: number, index: number, bitDepth: number): number {
  if (bitDepth === 8) return lines[rowStart + index]!;
  if (bitDepth === 16) return (lines[rowStart + index * 2]! << 8) | lines[rowStart + index * 2 + 1]!;
  const bit = index * bitDepth;
  return (lines[rowStart + (bit >> 3)]! >> (8 - bitDepth - (bit & 7))) & ((1 << bitDepth) - 1);
}

/** フィルタを外した行を、8 ビット RGBA にする。 */
function toRgba(lines: Uint8Array, header: Header, rowBytes: number, palette: Buffer | null, transparency: Buffer | null): Uint8Array {
  const { width, height, bitDepth, colorType, channels } = header;
  const mask = (1 << bitDepth) - 1;
  // サンプルを 8 ビットにする。16 ビットは上位 8 ビットを採る。8 ビット未満は 0〜255 に引き伸ばす（倍率は 255、85、17）。
  const scale = bitDepth < 8 ? 255 / mask : 1;
  const to8 = (value: number): number => (bitDepth === 16 ? value >> 8 : value * scale);
  // tRNS の透明色（タイプ 0 と 2）。16 ビットで書いてあり、ビット深度が浅ければ下位ビットだけを使う。
  // 比べるのは 8 ビットにする前の値なので、16 ビットの画像では 16 ビットすべてが一致した画素だけが透明になる。
  const key = transparency !== null && (colorType === 0 || colorType === 2) ? transparency : null;
  const keyR = key !== null ? key.readUInt16BE(0) & mask : -1;
  const keyG = key !== null && colorType === 2 ? key.readUInt16BE(2) & mask : -1;
  const keyB = key !== null && colorType === 2 ? key.readUInt16BE(4) & mask : -1;
  const paletteCount = palette !== null ? palette.length / 3 : 0;

  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 3 && palette !== null) {
        const index = sampleAt(lines, row, x, bitDepth);
        if (index >= paletteCount) throw new Error(`PNG: パレットにない色番号 ${index} があります（パレットは ${paletteCount} 色）。`);
        out[o] = palette[index * 3]!;
        out[o + 1] = palette[index * 3 + 1]!;
        out[o + 2] = palette[index * 3 + 2]!;
        out[o + 3] = transparency !== null && index < transparency.length ? transparency[index]! : 255;
      } else if (colorType === 0 || colorType === 4) {
        const gray = sampleAt(lines, row, x * channels, bitDepth);
        out[o] = out[o + 1] = out[o + 2] = to8(gray);
        if (colorType === 4) out[o + 3] = to8(sampleAt(lines, row, x * channels + 1, bitDepth));
        else out[o + 3] = gray === keyR ? 0 : 255;
      } else {
        const r = sampleAt(lines, row, x * channels, bitDepth);
        const g = sampleAt(lines, row, x * channels + 1, bitDepth);
        const b = sampleAt(lines, row, x * channels + 2, bitDepth);
        out[o] = to8(r);
        out[o + 1] = to8(g);
        out[o + 2] = to8(b);
        if (colorType === 6) out[o + 3] = to8(sampleAt(lines, row, x * channels + 3, bitDepth));
        else out[o + 3] = r === keyR && g === keyG && b === keyB ? 0 : 255;
      }
    }
  }
  return out;
}

/**
 * PNG を RGBA（8 ビット、ストレートアルファ、行 0 が上端）にする。
 * カラータイプ 0、2、3、4、6 と、それぞれに使えるビット深度、tRNS を読める。インターレースは読めない（例外）。
 * チャンクの CRC は検査しない。
 */
export function decodePng(file: Uint8Array): DecodedPng {
  const buffer = toBuffer(file);
  const header = readHeader(buffer);
  const { width, height, bitDepth, colorType, channels } = header;

  let palette: Buffer | null = null;
  let transparency: Buffer | null = null;
  const parts: Buffer[] = [];
  let ended = false;
  for (let offset = HEADER_LENGTH; offset < buffer.length && !ended; ) {
    if (offset + 12 > buffer.length) throw new Error("PNG: ファイルが途中で切れています（チャンクが最後まで入っていません）。");
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    if (offset + 12 + length > buffer.length) throw new Error("PNG: ファイルが途中で切れています（チャンクが最後まで入っていません）。");
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "PLTE") palette = data;
    else if (type === "tRNS") transparency = data;
    else if (type === "IDAT") parts.push(data);
    else if (type === "IEND") ended = true;
    offset += 12 + length;
  }
  if (!ended) throw new Error("PNG: ファイルが途中で切れています（IEND チャンクがありません）。");
  if (parts.length === 0) throw new Error("PNG: 画像データ（IDAT チャンク）がありません。");

  if (colorType === 3) {
    if (palette === null) throw new Error("PNG: パレット（PLTE チャンク）がありません。");
    if (palette.length === 0 || palette.length % 3 !== 0 || palette.length > 768) throw new Error(`PNG: パレット（PLTE チャンク）の長さ ${palette.length} は不正です。`);
    if (transparency !== null && transparency.length > palette.length / 3) throw new Error(`PNG: tRNS チャンクの長さ ${transparency.length} が、パレットの色数 ${palette.length / 3} を超えています。`);
  } else if (transparency !== null && (colorType === 0 || colorType === 2)) {
    // タイプ 0 は 2 バイト（グレー）、タイプ 2 は 6 バイト（R、G、B）。タイプ 4 と 6 の tRNS は規格外なので無視する。
    const expected = colorType === 0 ? 2 : 6;
    if (transparency.length !== expected) throw new Error(`PNG: tRNS チャンクの長さ ${transparency.length} は不正です（カラータイプ ${colorType} では ${expected}）。`);
  }

  const bitsPerPixel = channels * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(parts));
  } catch (error) {
    throw new Error(`PNG: 画像データを展開できません（${error instanceof Error ? error.message : String(error)}）。`);
  }
  // 出力を確保する前に確かめる。ヘッダの大きさだけが巨大な、壊れたファイルで大量のメモリを取らないため。
  const expected = (rowBytes + 1) * height;
  if (raw.length < expected) throw new Error(`PNG: 画像データが足りません（必要 ${expected} バイト、実際 ${raw.length} バイト）。`);

  const lines = unfilter(raw, rowBytes, height, bpp);
  // 8 ビット RGBA なら、フィルタを外した行がそのまま結果になる。
  const data = colorType === 6 && bitDepth === 8 ? lines : toRgba(lines, header, rowBytes, palette, transparency);
  return { width, height, data };
}
