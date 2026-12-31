import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodePng, encodeIndexedPng, encodePng, pngSize } from "../src/png";

/** 再現できる適当な画素データ。 */
function pattern(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  let state = 12345;
  for (let i = 0; i < data.length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    data[i] = state >>> 24;
  }
  return data;
}

describe("PNG", () => {
  it("書いて読むと元に戻る", () => {
    const data = pattern(37, 21);
    const decoded = decodePng(encodePng(37, 21, data));
    expect(decoded.width).toBe(37);
    expect(decoded.height).toBe(21);
    expect(Buffer.from(decoded.data).equals(Buffer.from(data))).toBe(true);
  });

  it("同じ入力からは同じバイト列ができる", () => {
    const data = pattern(16, 16);
    expect(encodePng(16, 16, data).equals(encodePng(16, 16, data))).toBe(true);
  });

  it("シグネチャと IHDR が正しい", () => {
    const png = encodePng(3, 2, new Uint8Array(24));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.toString("latin1", 12, 16)).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(3);
    expect(png.readUInt32BE(20)).toBe(2);
    expect([png[24], png[25]]).toEqual([8, 6]);
    expect(png.toString("latin1", png.length - 8, png.length - 4)).toBe("IEND");
  });

  it("画素データの長さが合わなければ例外", () => {
    expect(() => encodePng(2, 2, new Uint8Array(15))).toThrow("PNG");
  });

  it("PNG でないものは読まない", () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow("PNG ではありません");
  });

  it("フィルタ付きの行（Sub、Up、Average、Paeth）を読める", () => {
    // 2×5 の画像を、行ごとに違うフィルタで手作りする。元の画素は全行とも [10,20,30,40, 50,60,70,80]。
    const row = [10, 20, 30, 40, 50, 60, 70, 80];
    const none = [0, ...row];
    const sub = [1, 10, 20, 30, 40, 40, 40, 40, 40];
    const up = [2, 0, 0, 0, 0, 0, 0, 0, 0];
    const average = [3, 5, 10, 15, 20, 20, 20, 20, 20];
    const paeth = [4, 0, 0, 0, 0, 0, 0, 0, 0];
    const raw = Buffer.from([...none, ...sub, ...up, ...average, ...paeth]);
    const template = encodePng(2, 5, new Uint8Array(40));
    // IHDR までは流用し、IDAT を差し替える。CRC は読み手が検査しないので 0 のままにする。
    const length = Buffer.alloc(4);
    const data = deflateSync(raw);
    length.writeUInt32BE(data.length, 0);
    const png = Buffer.concat([template.subarray(0, 33), length, Buffer.from("IDAT", "latin1"), data, Buffer.alloc(4), template.subarray(template.length - 12)]);
    const decoded = decodePng(png);
    for (let y = 0; y < 5; y++) expect([...decoded.data.subarray(y * 8, y * 8 + 8)], `行 ${y}`).toEqual(row);
  });
});

// ---- ここから下は、8 ビット RGBA 以外の読み込み ----

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** チャンクを作る。CRC も正しく付ける。 */
function chunk(type: string, data: readonly number[] | Uint8Array = []): Buffer {
  const body = Buffer.from(data);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, body, tail]);
}

function ihdr(width: number, height: number, bitDepth: number, colorType: number, interlace = 0): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = bitDepth;
  data[9] = colorType;
  data[12] = interlace;
  return chunk("IHDR", data);
}

/** カラータイプごとの、1 画素のサンプル数。 */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** 1 行分のサンプル値をバイト列に詰める。16 ビットはビッグエンディアン、8 ビット未満は上位ビットから。 */
function packRow(samples: readonly number[], bitDepth: number): number[] {
  if (bitDepth === 8) return [...samples];
  if (bitDepth === 16) return samples.flatMap((value) => [value >> 8, value & 0xff]);
  const bytes = new Array<number>(Math.ceil((samples.length * bitDepth) / 8)).fill(0);
  samples.forEach((value, index) => {
    const bit = index * bitDepth;
    bytes[bit >> 3]! |= value << (8 - bitDepth - (bit & 7));
  });
  return bytes;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** 1 行にフィルタを掛ける（PNG の仕様どおり。previous は 1 つ上の行で、最初の行では null）。 */
function filterRow(filter: number, row: readonly number[], previous: readonly number[] | null, bpp: number): number[] {
  return row.map((value, x) => {
    const left = x >= bpp ? row[x - bpp]! : 0;
    const up = previous !== null ? previous[x]! : 0;
    const upLeft = previous !== null && x >= bpp ? previous[x - bpp]! : 0;
    const predicted = [0, left, up, (left + up) >> 1, paethPredictor(left, up, upLeft)][filter]!;
    return (value - predicted) & 0xff;
  });
}

interface PngSpec {
  bitDepth: number;
  colorType: number;
  /** 行ごとのサンプル値。左の画素から順に、1 画素に複数のサンプルがあれば続けて並べる。 */
  rows: readonly (readonly number[])[];
  /** 行ごとのフィルタ種別。数を 1 つだけ渡すと全行に使う。省略すると 0。 */
  filters?: readonly number[] | number;
  /** PLTE の内容（R、G、B の並び）。 */
  palette?: readonly number[];
  /** tRNS の内容。 */
  transparency?: readonly number[];
  interlace?: number;
  /** IDAT をこのバイト数ごとに分ける。省略すると 1 つ。 */
  idatSize?: number;
  /** IHDR の直後に挟むチャンク。 */
  extra?: readonly Buffer[];
}

/** 任意のカラータイプとビット深度の PNG を作る。大きさは rows から決める。 */
function makePng(spec: PngSpec): Buffer {
  const channels = CHANNELS[spec.colorType]!;
  const width = spec.rows[0]!.length / channels;
  const bpp = Math.max(1, (channels * spec.bitDepth) >> 3);
  const packed = spec.rows.map((row) => packRow(row, spec.bitDepth));
  const raw = packed.flatMap((row, y) => {
    const filter = typeof spec.filters === "number" ? spec.filters : (spec.filters?.[y] ?? 0);
    return [filter, ...filterRow(filter, row, y > 0 ? packed[y - 1]! : null, bpp)];
  });
  const compressed = deflateSync(Buffer.from(raw));
  const idatSize = spec.idatSize ?? compressed.length;
  const idats: Buffer[] = [];
  for (let offset = 0; offset < compressed.length; offset += idatSize) idats.push(chunk("IDAT", compressed.subarray(offset, offset + idatSize)));
  return Buffer.concat([
    SIGNATURE,
    ihdr(width, spec.rows.length, spec.bitDepth, spec.colorType, spec.interlace),
    ...(spec.extra ?? []),
    ...(spec.palette !== undefined ? [chunk("PLTE", spec.palette)] : []),
    ...(spec.transparency !== undefined ? [chunk("tRNS", spec.transparency)] : []),
    ...idats,
    chunk("IEND"),
  ]);
}

/** 画素を [R, G, B, A] の並びにして返す。 */
function pixels(png: Uint8Array): number[][] {
  const { data } = decodePng(png);
  const result: number[][] = [];
  for (let i = 0; i < data.length; i += 4) result.push([...data.subarray(i, i + 4)]);
  return result;
}

/** 再現できる適当なサンプル値（0 以上 limit 未満）。 */
function samples(count: number, limit: number, seed: number): number[] {
  const values: number[] = [];
  let state = seed;
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    values.push((state >>> 8) % limit);
  }
  return values;
}

describe("PNG の読み込み: カラータイプとビット深度", () => {
  it("グレースケール 1 ビット。行の端数のビットは読み飛ばす", () => {
    const png = makePng({
      bitDepth: 1,
      colorType: 0,
      rows: [
        [1, 0, 1, 1, 0, 0, 1, 0, 1, 1],
        [0, 1, 0, 0, 1, 1, 0, 1, 0, 0],
      ],
    });
    const decoded = decodePng(png);
    expect([decoded.width, decoded.height]).toEqual([10, 2]);
    const gray = (value: number): number[] => [value * 255, value * 255, value * 255, 255];
    expect(pixels(png)).toEqual([1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0].map(gray));
  });

  it("グレースケール 2 ビットと 4 ビットは 0〜255 に引き伸ばす", () => {
    expect(pixels(makePng({ bitDepth: 2, colorType: 0, rows: [[0, 1, 2, 3, 2]] })).map((p) => p[0])).toEqual([0, 85, 170, 255, 170]);
    expect(pixels(makePng({ bitDepth: 4, colorType: 0, rows: [[0, 1, 7, 8, 15]] })).map((p) => p[0])).toEqual([0, 17, 119, 136, 255]);
  });

  it("グレースケール 8 ビット", () => {
    expect(pixels(makePng({ bitDepth: 8, colorType: 0, rows: [[0, 100], [200, 255]] }))).toEqual([
      [0, 0, 0, 255],
      [100, 100, 100, 255],
      [200, 200, 200, 255],
      [255, 255, 255, 255],
    ]);
  });

  it("グレースケール 16 ビットは上位 8 ビットを採る", () => {
    expect(pixels(makePng({ bitDepth: 16, colorType: 0, rows: [[0x0000, 0x1234, 0x80ff, 0xffff]] }))).toEqual([
      [0x00, 0x00, 0x00, 255],
      [0x12, 0x12, 0x12, 255],
      [0x80, 0x80, 0x80, 255],
      [0xff, 0xff, 0xff, 255],
    ]);
  });

  it("RGB 8 ビットと 16 ビット", () => {
    expect(pixels(makePng({ bitDepth: 8, colorType: 2, rows: [[10, 20, 30, 255, 0, 128]] }))).toEqual([
      [10, 20, 30, 255],
      [255, 0, 128, 255],
    ]);
    expect(pixels(makePng({ bitDepth: 16, colorType: 2, rows: [[0x1234, 0x5678, 0x9abc, 0xffff, 0x00ff, 0x0100]] }))).toEqual([
      [0x12, 0x56, 0x9a, 255],
      [0xff, 0x00, 0x01, 255],
    ]);
  });

  it("パレット 1、2、4、8 ビット", () => {
    const palette = [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30];
    const colors = [
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [10, 20, 30, 255],
    ];
    expect(pixels(makePng({ bitDepth: 1, colorType: 3, palette, rows: [[1, 0, 0], [0, 1, 1]] }))).toEqual([1, 0, 0, 0, 1, 1].map((i) => colors[i]));
    for (const bitDepth of [2, 4, 8]) {
      const rows = [[3, 2, 1, 0, 3], [0, 0, 2, 2, 1]];
      expect(pixels(makePng({ bitDepth, colorType: 3, palette, rows })), `${bitDepth} ビット`).toEqual(rows.flat().map((i) => colors[i]));
    }
  });

  it("グレースケール＋アルファ 8 ビットと 16 ビット", () => {
    expect(pixels(makePng({ bitDepth: 8, colorType: 4, rows: [[100, 255, 200, 0, 7, 128]] }))).toEqual([
      [100, 100, 100, 255],
      [200, 200, 200, 0],
      [7, 7, 7, 128],
    ]);
    expect(pixels(makePng({ bitDepth: 16, colorType: 4, rows: [[0x1234, 0xffff, 0xabcd, 0x7f80]] }))).toEqual([
      [0x12, 0x12, 0x12, 0xff],
      [0xab, 0xab, 0xab, 0x7f],
    ]);
  });

  it("RGBA 8 ビットと 16 ビット", () => {
    expect(pixels(makePng({ bitDepth: 8, colorType: 6, rows: [[1, 2, 3, 4], [250, 251, 252, 253]] }))).toEqual([
      [1, 2, 3, 4],
      [250, 251, 252, 253],
    ]);
    expect(pixels(makePng({ bitDepth: 16, colorType: 6, rows: [[0x0102, 0x0304, 0x0506, 0x0708, 0xfffe, 0xfdfc, 0xfbfa, 0xf9f8]] }))).toEqual([
      [0x01, 0x03, 0x05, 0x07],
      [0xff, 0xfd, 0xfb, 0xf9],
    ]);
  });

  it("IDAT が分かれていても、関係のないチャンクが挟まっていても読める", () => {
    const rows = [samples(5 * 3, 256, 1), samples(5 * 3, 256, 2), samples(5 * 3, 256, 3)];
    const plain = makePng({ bitDepth: 8, colorType: 2, rows });
    const split = makePng({ bitDepth: 8, colorType: 2, rows, idatSize: 7, extra: [chunk("gAMA", [0, 0, 0xb1, 0x8f]), chunk("tEXt", Buffer.from("Comment\0test", "latin1"))] });
    expect(split.length).toBeGreaterThan(plain.length + 12 * 3);
    expect(pixels(split)).toEqual(pixels(plain));
    expect(pixels(plain)[0]).toEqual([...rows[0]!.slice(0, 3), 255]);
  });

  it("バッファの途中から始まる Uint8Array も読める", () => {
    const png = makePng({ bitDepth: 8, colorType: 0, rows: [[1, 2, 3]] });
    const padded = new Uint8Array(png.length + 10);
    padded.set(png, 5);
    expect(pixels(padded.subarray(5, 5 + png.length)).map((p) => p[0])).toEqual([1, 2, 3]);
  });
});

describe("PNG の読み込み: tRNS", () => {
  it("パレットのアルファ。tRNS にない色番号は不透明", () => {
    const palette = [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30];
    expect(pixels(makePng({ bitDepth: 2, colorType: 3, palette, transparency: [0, 128], rows: [[0, 1, 2, 3]] }))).toEqual([
      [255, 0, 0, 0],
      [0, 255, 0, 128],
      [0, 0, 255, 255],
      [10, 20, 30, 255],
    ]);
  });

  it("グレースケールの透明色。色は残し、アルファだけ 0 にする", () => {
    expect(pixels(makePng({ bitDepth: 8, colorType: 0, transparency: [0, 100], rows: [[99, 100, 101]] }))).toEqual([
      [99, 99, 99, 255],
      [100, 100, 100, 0],
      [101, 101, 101, 255],
    ]);
    expect(pixels(makePng({ bitDepth: 2, colorType: 0, transparency: [0, 2], rows: [[0, 1, 2, 3]] })).map((p) => p[3])).toEqual([255, 255, 0, 255]);
    expect(pixels(makePng({ bitDepth: 1, colorType: 0, transparency: [0, 0], rows: [[0, 1, 1, 0]] })).map((p) => p[3])).toEqual([0, 255, 255, 0]);
  });

  it("16 ビットの透明色は、16 ビットすべてが一致した画素だけ", () => {
    // 0x1234 と 0x1235 は、8 ビットにすると同じ 0x12 になる。
    expect(pixels(makePng({ bitDepth: 16, colorType: 0, transparency: [0x12, 0x34], rows: [[0x1234, 0x1235, 0x3412]] }))).toEqual([
      [0x12, 0x12, 0x12, 0],
      [0x12, 0x12, 0x12, 255],
      [0x34, 0x34, 0x34, 255],
    ]);
    const transparency = [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc];
    expect(pixels(makePng({ bitDepth: 16, colorType: 2, transparency, rows: [[0x1234, 0x5678, 0x9abc, 0x1234, 0x5678, 0x9abd]] }))).toEqual([
      [0x12, 0x56, 0x9a, 0],
      [0x12, 0x56, 0x9a, 255],
    ]);
  });

  it("RGB の透明色は、3 つとも一致した画素だけ", () => {
    const transparency = [0, 10, 0, 20, 0, 30];
    expect(pixels(makePng({ bitDepth: 8, colorType: 2, transparency, rows: [[10, 20, 30, 10, 20, 31, 30, 20, 10]] }))).toEqual([
      [10, 20, 30, 0],
      [10, 20, 31, 255],
      [30, 20, 10, 255],
    ]);
  });

  it("アルファを持つカラータイプ（4 と 6）の tRNS は無視する", () => {
    expect(pixels(makePng({ bitDepth: 8, colorType: 4, transparency: [0, 100], rows: [[100, 200]] }))).toEqual([[100, 100, 100, 200]]);
    expect(pixels(makePng({ bitDepth: 8, colorType: 6, transparency: [0, 1, 0, 2, 0, 3], rows: [[1, 2, 3, 200]] }))).toEqual([[1, 2, 3, 200]]);
  });
});

describe("PNG の読み込み: フィルタ", () => {
  // [カラータイプ, ビット深度, フィルタが見る「左の画素」までのバイト数]
  const formats: [number, number, number][] = [
    [0, 1, 1],
    [0, 4, 1],
    [0, 8, 1],
    [0, 16, 2],
    [2, 8, 3],
    [2, 16, 6],
    [3, 2, 1],
    [3, 8, 1],
    [4, 8, 2],
    [4, 16, 4],
    [6, 8, 4],
    [6, 16, 8],
  ];
  const width = 9;
  const height = 7;

  it.each(formats)("カラータイプ %i、%i ビット（bpp %i）で、フィルタ 1〜4 を外せる", (colorType, bitDepth) => {
    const limit = 2 ** bitDepth;
    const rows = Array.from({ length: height }, (_, y) => samples(width * CHANNELS[colorType]!, limit, 100 + y));
    const palette = colorType === 3 ? samples(limit * 3, 256, 7) : undefined;
    // フィルタなしで読んだ結果を基準にする（フィルタなしの読み方は、上の describe で確認してある）。
    const expected = pixels(makePng({ bitDepth, colorType, palette, rows }));
    expect(expected.length).toBe(width * height);
    for (const filter of [1, 2, 3, 4]) {
      expect(pixels(makePng({ bitDepth, colorType, palette, rows, filters: filter })), `フィルタ ${filter}`).toEqual(expected);
    }
    // 行ごとに違うフィルタ。
    expect(pixels(makePng({ bitDepth, colorType, palette, rows, filters: [4, 3, 2, 1, 0, 3, 4] })), "混在").toEqual(expected);
  });

  it("フィルタを外した 8 ビット RGBA は、元のサンプル値そのもの", () => {
    const rows = Array.from({ length: height }, (_, y) => samples(width * 4, 256, 200 + y));
    const decoded = decodePng(makePng({ bitDepth: 8, colorType: 6, rows, filters: [1, 2, 3, 4, 1, 3, 4] }));
    expect([...decoded.data]).toEqual(rows.flat());
  });

  it("フィルタ種別が 5 以上なら例外", () => {
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 0, rows: [[1, 2]], filters: 5 }))).toThrow("PNG: フィルタ種別 5 は不正です。");
  });
});

describe("pngSize", () => {
  it("大きさを返す", () => {
    expect(pngSize(encodePng(37, 21, new Uint8Array(37 * 21 * 4)))).toEqual({ width: 37, height: 21 });
    expect(pngSize(makePng({ bitDepth: 1, colorType: 3, palette: [0, 0, 0, 255, 255, 255], rows: [[0, 1, 0], [1, 0, 1]] }))).toEqual({ width: 3, height: 2 });
  });

  it("ヘッダしか読まない。IHDR より後ろがなくても、大きさは分かる", () => {
    const png = encodePng(5, 4, new Uint8Array(80));
    expect(pngSize(png.subarray(0, 33))).toEqual({ width: 5, height: 4 });
  });

  it("decodePng が読めないヘッダは、同じメッセージの例外", () => {
    expect(() => pngSize(new Uint8Array([1, 2, 3]))).toThrow("PNG ではありません。");
    expect(() => pngSize(SIGNATURE)).toThrow("PNG: IHDR チャンクがありません。");
    expect(() => pngSize(Buffer.concat([SIGNATURE, ihdr(0, 4, 8, 6)]))).toThrow("PNG: 大きさが 0 です");
    expect(() => pngSize(Buffer.concat([SIGNATURE, ihdr(4, 4, 8, 6, 1)]))).toThrow("PNG: インターレースの PNG は読めません。");
    expect(() => pngSize(Buffer.concat([SIGNATURE, ihdr(4, 4, 4, 2)]))).toThrow("PNG: カラータイプ 2 にビット深度 4 は使えません。");
  });
});

describe("PNG の読み込み: 壊れたファイル", () => {
  const idat = chunk("IDAT", deflateSync(Buffer.from([0, 1, 2, 3, 4])));

  it("インターレースは読めない", () => {
    const png = makePng({ bitDepth: 8, colorType: 6, rows: [[1, 2, 3, 4]], interlace: 1 });
    expect(() => decodePng(png)).toThrow(new Error("PNG: インターレースの PNG は読めません。インターレースなしで保存し直してください。"));
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 6, rows: [[1, 2, 3, 4]], interlace: 2 }))).toThrow("PNG: インターレース方式 2 は不正です。");
  });

  it("IHDR がない", () => {
    expect(() => decodePng(SIGNATURE)).toThrow("PNG: IHDR チャンクがありません。");
    expect(() => decodePng(Buffer.concat([SIGNATURE, idat, chunk("IEND")]))).toThrow("PNG: IHDR チャンクがありません。");
    expect(() => decodePng(Buffer.concat([SIGNATURE, chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0]), idat, chunk("IEND")]))).toThrow("PNG: IHDR チャンクの長さ 12 は不正です。");
  });

  it("カラータイプとビット深度の組み合わせが不正", () => {
    const invalid: [number, number][] = [
      [0, 3],
      [0, 32],
      [2, 1],
      [2, 4],
      [3, 16],
      [4, 4],
      [6, 2],
      [6, 0],
    ];
    for (const [colorType, bitDepth] of invalid) {
      const png = Buffer.concat([SIGNATURE, ihdr(1, 1, bitDepth, colorType), idat, chunk("IEND")]);
      expect(() => decodePng(png), `タイプ ${colorType}、${bitDepth} ビット`).toThrow(`PNG: カラータイプ ${colorType} にビット深度 ${bitDepth} は使えません。`);
    }
    for (const colorType of [1, 5, 7]) {
      const png = Buffer.concat([SIGNATURE, ihdr(1, 1, 8, colorType), idat, chunk("IEND")]);
      expect(() => decodePng(png), `タイプ ${colorType}`).toThrow(`PNG: カラータイプ ${colorType} は不正です。`);
    }
  });

  it("大きさが 0", () => {
    expect(() => decodePng(Buffer.concat([SIGNATURE, ihdr(0, 3, 8, 6), idat, chunk("IEND")]))).toThrow("PNG: 大きさが 0 です（0×3）。");
    expect(() => decodePng(Buffer.concat([SIGNATURE, ihdr(3, 0, 8, 6), idat, chunk("IEND")]))).toThrow("PNG: 大きさが 0 です（3×0）。");
  });

  it("画像データが足りない", () => {
    // 2×2 の RGBA には (2 × 4 + 1) × 2 = 18 バイト要るが、idat を展開しても 5 バイトしかない。
    expect(() => decodePng(Buffer.concat([SIGNATURE, ihdr(2, 2, 8, 6), idat, chunk("IEND")]))).toThrow("PNG: 画像データが足りません（必要 18 バイト、実際 5 バイト）。");
    expect(() => decodePng(Buffer.concat([SIGNATURE, ihdr(2, 2, 8, 6), chunk("IEND")]))).toThrow("PNG: 画像データ（IDAT チャンク）がありません。");
    // ヘッダの大きさだけが巨大でも、メモリを確保する前に気付く。
    expect(() => decodePng(Buffer.concat([SIGNATURE, ihdr(0x7fffffff, 0x7fffffff, 16, 6), idat, chunk("IEND")]))).toThrow("PNG: 画像データが足りません");
  });

  it("画像データを展開できない", () => {
    const broken = chunk("IDAT", [1, 2, 3, 4, 5, 6, 7, 8]);
    expect(() => decodePng(Buffer.concat([SIGNATURE, ihdr(1, 1, 8, 0), broken, chunk("IEND")]))).toThrow("PNG: 画像データを展開できません");
  });

  it("途中で切れたファイルは、どこで切れていても PNG の例外になる", () => {
    const png = makePng({ bitDepth: 8, colorType: 2, rows: [samples(12, 256, 1), samples(12, 256, 2)], idatSize: 10 });
    expect(() => decodePng(png)).not.toThrow();
    for (let length = 0; length < png.length; length++) {
      expect(() => decodePng(png.subarray(0, length)), `${length} バイトで切る`).toThrow(/^PNG(: | ではありません。)/);
    }
    expect(() => decodePng(png.subarray(0, png.length - 12))).toThrow("PNG: ファイルが途中で切れています（IEND チャンクがありません）。");
    expect(() => decodePng(png.subarray(0, png.length - 1))).toThrow("PNG: ファイルが途中で切れています（チャンクが最後まで入っていません）。");
  });

  it("パレットがない、長さが不正、色番号がパレットにない", () => {
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 3, rows: [[0]] }))).toThrow("PNG: パレット（PLTE チャンク）がありません。");
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 3, palette: [1, 2, 3, 4], rows: [[0]] }))).toThrow("PNG: パレット（PLTE チャンク）の長さ 4 は不正です。");
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 3, palette: [1, 2, 3, 4, 5, 6], rows: [[0, 1, 2]] }))).toThrow("PNG: パレットにない色番号 2 があります（パレットは 2 色）。");
  });

  it("tRNS の長さが不正", () => {
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 3, palette: [1, 2, 3], transparency: [0, 0], rows: [[0]] }))).toThrow("PNG: tRNS チャンクの長さ 2 が、パレットの色数 1 を超えています。");
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 0, transparency: [0], rows: [[0]] }))).toThrow("PNG: tRNS チャンクの長さ 1 は不正です（カラータイプ 0 では 2）。");
    expect(() => decodePng(makePng({ bitDepth: 8, colorType: 2, transparency: [0, 0], rows: [[0, 0, 0]] }))).toThrow("PNG: tRNS チャンクの長さ 2 は不正です（カラータイプ 2 では 6）。");
  });
});

describe("Wave 16: 決定的 4D メディアンカット索引色 PNG (encodeIndexedPng)", () => {
  it("少数パレットはロスレスで往復でき、透明画素のアルファも保たれる", () => {
    const w = 8;
    const h = 4;
    const rgba = new Uint8Array(w * h * 4);
    const palette: [number, number, number, number][] = [
      [0, 0, 0, 0],
      [255, 80, 30, 255],
      [40, 210, 255, 255],
      [255, 255, 160, 128],
    ];
    for (let i = 0; i < w * h; i++) {
      const c = palette[i % palette.length]!;
      rgba[i * 4] = c[0];
      rgba[i * 4 + 1] = c[1];
      rgba[i * 4 + 2] = c[2];
      rgba[i * 4 + 3] = c[3];
    }
    const png = encodeIndexedPng(w, h, rgba, 16);
    // colorType=3（索引色）、PLTE と tRNS を含む。
    expect(png[25]).toBe(3);
    expect(png.includes(Buffer.from("PLTE", "latin1"))).toBe(true);
    expect(png.includes(Buffer.from("tRNS", "latin1"))).toBe(true);
    const decoded = decodePng(png);
    expect([decoded.width, decoded.height]).toEqual([w, h]);
    expect(Buffer.from(decoded.data).equals(Buffer.from(rgba))).toBe(true);
  });

  it("多色グラデーションを減色すると決定的かつ RGBA8 より小さくなる", () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const dx = (x - 32) / 30;
        const dy = (y - 32) / 30;
        const r = Math.hypot(dx, dy);
        if (r > 1) {
          rgba[o + 3] = 0;
        } else {
          rgba[o] = Math.round(255 * (1 - r * 0.6));
          rgba[o + 1] = Math.round(60 + 180 * (x / w));
          rgba[o + 2] = Math.round(40 + 200 * (y / h));
          rgba[o + 3] = Math.round(255 * (1 - r * 0.5));
        }
      }
    }
    const rgbaPng = encodePng(w, h, rgba);
    const idxPng1 = encodeIndexedPng(w, h, rgba, 32);
    const idxPng2 = encodeIndexedPng(w, h, rgba, 32);
    expect(idxPng1.equals(idxPng2)).toBe(true);
    expect(idxPng1.length).toBeLessThan(rgbaPng.length);
    const decoded = decodePng(idxPng1);
    expect([decoded.width, decoded.height]).toEqual([w, h]);
    // 角の完全透明画素は透明（alpha=0）のまま保たれる。
    expect(decoded.data[3]).toBe(0);
  });

  it("encodePng は圧縮レベル 6/9 で決定的かつ画素完全一致し、範囲外 level を拒否する", () => {
    const rgba = new Uint8Array([255, 80, 10, 255, 0, 128, 255, 180, 10, 20, 30, 0, 200, 200, 200, 255]);
    const lv9a = encodePng(2, 2, rgba, 9);
    const lv9b = encodePng(2, 2, rgba);
    const lv6a = encodePng(2, 2, rgba, 6);
    const lv6b = encodePng(2, 2, rgba, 6);
    expect(lv9a.equals(lv9b)).toBe(true);
    expect(lv6a.equals(lv6b)).toBe(true);
    expect(Buffer.from(decodePng(lv6a).data).equals(Buffer.from(rgba))).toBe(true);
    expect(Buffer.from(decodePng(lv9a).data).equals(Buffer.from(rgba))).toBe(true);
    for (const bad of [-1, 10, 1.5, Number.NaN]) {
      expect(() => encodePng(2, 2, rgba, bad)).toThrow(RangeError);
    }
  });
});
