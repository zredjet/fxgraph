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

/** RGBA（ストレートアルファ、行 0 が上端）を PNG にする。 */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new Error(`PNG: 画素データの長さが ${width}×${height} と合いません。`);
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
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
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
