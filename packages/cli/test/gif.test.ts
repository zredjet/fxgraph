import { describe, expect, it } from "vitest";
import { encodeGif, type GifOptions } from "../src/gif";

// ---- 確認用の小さな GIF デコーダ ----
// encodeGif が書くはずの形（グローバルカラーテーブル 1 つ、フレームごとに Graphic Control Extension、
// ローカルカラーテーブルなし、インターレースなし）だけを読み、それ以外は例外にする。

interface GifFrame {
  /** 表示時間（1/100 秒）。 */
  delay: number;
  disposal: number;
  /** 透明色の番号。透明色フラグが立っていなければ null。 */
  transparentIndex: number | null;
  left: number;
  top: number;
  width: number;
  height: number;
  minCodeSize: number;
  /** サブブロックの長さの並び（終端の 0 は含まない）。 */
  blocks: number[];
  /** LZW の Clear コードの数（先頭の 1 つを含む）。 */
  clears: number;
  /** 使われたコードの幅の最大（ビット）。 */
  maxCodeSize: number;
  /** 画素ごとの、カラーテーブルの番号。 */
  indices: Uint8Array;
}

interface Gif {
  width: number;
  height: number;
  /** グローバルカラーテーブル（R、G、B の並び）。 */
  table: Uint8Array;
  backgroundIndex: number;
  /** NETSCAPE2.0 拡張のループ回数。拡張がなければ null。 */
  loop: number | null;
  frames: GifFrame[];
}

/** LZW を伸長する。データがちょうど pixelCount 画素分で、終了コードで終わっていなければ例外。 */
function unlzw(data: Uint8Array, minCodeSize: number, pixelCount: number): { indices: Uint8Array; clears: number; maxCodeSize: number } {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  // 辞書。コード c の文字列は、コード prefix[c] の文字列に suffix[c] を追加したもの。
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4096);
  const indices = new Uint8Array(pixelCount);
  let written = 0;
  let codeSize = minCodeSize + 1;
  let maxCodeSize = codeSize;
  let next = end + 1;
  let previous = -1;
  let previousFirst = 0;
  let clears = 0;
  let position = 0;
  let bits = 0;
  let bitCount = 0;
  for (;;) {
    while (bitCount < codeSize) {
      if (position >= data.length) throw new Error("LZW: 終了コードの前にデータが終わりました。");
      bits |= data[position++]! << bitCount;
      bitCount += 8;
    }
    const code = bits & ((1 << codeSize) - 1);
    bits >>>= codeSize;
    bitCount -= codeSize;
    maxCodeSize = Math.max(maxCodeSize, codeSize);
    if (code === clear) {
      clears++;
      codeSize = minCodeSize + 1;
      next = end + 1;
      previous = -1;
      continue;
    }
    if (code === end) break;
    if (code > next || (code === next && previous < 0)) throw new Error(`LZW: まだ登録されていないコード ${code} が出ました。`);

    // コードの文字列を、後ろから stack に積む。
    let top = 0;
    let current = code;
    if (code === next) {
      // まだ登録されていないコードは、直前の文字列に、その先頭の文字を追加したもの。
      stack[top++] = previousFirst;
      current = previous;
    }
    while (current > end) {
      stack[top++] = suffix[current]!;
      current = prefix[current]!;
    }
    const first = current;
    stack[top++] = first;
    if (written + top > pixelCount) throw new Error("LZW: 画素が多すぎます。");
    while (top > 0) indices[written++] = stack[--top]!;

    // 直前の文字列に、今の文字列の先頭を追加したものを登録する。
    if (previous >= 0 && next < 4096) {
      prefix[next] = previous;
      suffix[next] = first;
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    previous = code;
    previousFirst = first;
  }
  if (written !== pixelCount) throw new Error(`LZW: 画素が足りません（${written} / ${pixelCount}）。`);
  if (position !== data.length || bits !== 0) throw new Error("LZW: 終了コードの後ろに余分なデータがあります。");
  return { indices, clears, maxCodeSize };
}

function decodeGif(file: Uint8Array): Gif {
  const text = (start: number, end: number): string => String.fromCharCode(...file.subarray(start, end));
  const u16 = (at: number): number => file[at]! | (file[at + 1]! << 8);
  if (text(0, 6) !== "GIF89a") throw new Error("GIF89a ではありません。");
  const width = u16(6);
  const height = u16(8);
  const flags = file[10]!;
  if ((flags & 0x80) === 0) throw new Error("グローバルカラーテーブルがありません。");
  const backgroundIndex = file[11]!;
  let offset = 13;
  const table = file.slice(offset, offset + (2 << (flags & 7)) * 3);
  offset += table.length;

  /** サブブロックの並びを読み、終端の 0 の次まで進む。 */
  const readBlocks = (): { data: Uint8Array; sizes: number[] } => {
    const parts: Uint8Array[] = [];
    const sizes: number[] = [];
    for (;;) {
      const size = file[offset++];
      if (size === undefined) throw new Error("サブブロックの途中でファイルが終わりました。");
      if (size === 0) break;
      sizes.push(size);
      parts.push(file.subarray(offset, offset + size));
      offset += size;
    }
    return { data: Buffer.concat(parts), sizes };
  };

  let loop: number | null = null;
  let control: Pick<GifFrame, "delay" | "disposal" | "transparentIndex"> | null = null;
  const frames: GifFrame[] = [];
  for (;;) {
    const marker = file[offset++];
    if (marker === 0x3b) break;
    if (marker === 0x21 && file[offset] === 0xf9) {
      // Graphic Control Extension。
      if (file[offset + 1] !== 4 || file[offset + 6] !== 0) throw new Error("Graphic Control Extension の形が不正です。");
      const packed = file[offset + 2]!;
      control = { delay: u16(offset + 3), disposal: (packed >> 2) & 7, transparentIndex: (packed & 1) !== 0 ? file[offset + 5]! : null };
      offset += 7;
    } else if (marker === 0x21 && file[offset] === 0xff) {
      // Application Extension。
      if (file[offset + 1] !== 11 || text(offset + 2, offset + 13) !== "NETSCAPE2.0") throw new Error("知らない Application Extension です。");
      if (frames.length > 0 || loop !== null) throw new Error("NETSCAPE2.0 拡張は、最初のフレームの前に 1 つだけのはずです。");
      offset += 13;
      const { data } = readBlocks();
      if (data.length !== 3 || data[0] !== 1) throw new Error("NETSCAPE2.0 拡張の形が不正です。");
      loop = data[1]! | (data[2]! << 8);
    } else if (marker === 0x2c) {
      if (control === null) throw new Error("Graphic Control Extension のないフレームがあります。");
      if (file[offset + 8] !== 0) throw new Error("ローカルカラーテーブルもインターレースも使わないはずです。");
      const frame = { left: u16(offset), top: u16(offset + 2), width: u16(offset + 4), height: u16(offset + 6) };
      offset += 9;
      const minCodeSize = file[offset++]!;
      const { data, sizes } = readBlocks();
      frames.push({ ...control, ...frame, minCodeSize, blocks: sizes, ...unlzw(data, minCodeSize, frame.width * frame.height) });
      control = null;
    } else {
      throw new Error(`知らないブロックです（位置 ${offset - 1}）。`);
    }
  }
  if (offset !== file.length) throw new Error("トレーラの後ろに余分なデータがあります。");
  return { width, height, table, backgroundIndex, loop, frames };
}

/** フレームを RGBA に戻す。透明色の画素は [0, 0, 0, 0]。 */
function toRgba(gif: Gif, frame: GifFrame): Uint8Array {
  const data = new Uint8Array(frame.indices.length * 4);
  frame.indices.forEach((index, i) => {
    if (index === frame.transparentIndex) return;
    data.set(gif.table.subarray(index * 3, index * 3 + 3), i * 4);
    data[i * 4 + 3] = 255;
  });
  return data;
}

// ---- 入力を作る ----

type Rgba = readonly [number, number, number, number];

function image(width: number, height: number, pixel: (x: number, y: number) => Rgba): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return data;
}

/** 整数ハッシュ。ノイズ状の画像を、毎回同じ内容で作るために使う。 */
function hash(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function options(width: number, height: number, frames: readonly Uint8Array[], rest: Partial<GifOptions> = {}): GifOptions {
  return { width, height, frames, delayCs: 5, repeat: true, background: [0, 0, 0], ...rest };
}

/** 1 フレームの GIF を作って読み戻す。 */
function roundTrip(width: number, height: number, frame: Uint8Array, rest: Partial<GifOptions> = {}): { gif: Gif; frame: GifFrame; rgba: Uint8Array } {
  const gif = decodeGif(encodeGif(options(width, height, [frame], rest)));
  expect(gif.frames.length).toBe(1);
  const decoded = gif.frames[0]!;
  return { gif, frame: decoded, rgba: toRgba(gif, decoded) };
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

/** カラーテーブルの中で color に最も近い色の番号（RGB の差の 2 乗和が最小。同点なら番号が小さいもの）。 */
function nearestInTable(table: Uint8Array, color: ArrayLike<number>): number {
  let best = Infinity;
  let bestIndex = -1;
  for (let i = 0; i < table.length / 3; i++) {
    const distance = (table[i * 3]! - color[0]!) ** 2 + (table[i * 3 + 1]! - color[1]!) ** 2 + (table[i * 3 + 2]! - color[2]!) ** 2;
    if (distance < best) {
      best = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/** 64×64 のグラデーション。色は 4096 色で、どれも 1 画素ずつ。 */
const gradient = image(64, 64, (x, y) => [x * 4, y * 4, (x + y) * 2, 255]);

describe("GIF: 形式", () => {
  it("ヘッダ、大きさ、カラーテーブル、終端が正しい", () => {
    const colors: Rgba[] = [
      [200, 10, 10, 255],
      [10, 200, 10, 255],
      [10, 10, 200, 255],
    ];
    const file = encodeGif(options(3, 2, [image(3, 2, (x) => colors[x]!)]));
    expect(file.toString("latin1", 0, 6)).toBe("GIF89a");
    expect([file.readUInt16LE(6), file.readUInt16LE(8)]).toEqual([3, 2]);
    // グローバルカラーテーブルあり、色の解像度 8 ビット、テーブルは 4 色。背景色の番号 0、縦横比 0。
    expect([file[10], file[11], file[12]]).toEqual([0xf1, 0, 0]);
    expect(file[file.length - 1]).toBe(0x3b);

    const gif = decodeGif(file);
    expect([gif.width, gif.height]).toEqual([3, 2]);
    // 色は 0xRRGGBB の値の昇順。余りは黒。
    expect([...gif.table]).toEqual([10, 10, 200, 10, 200, 10, 200, 10, 10, 0, 0, 0]);
    const frame = gif.frames[0]!;
    expect([frame.left, frame.top, frame.width, frame.height]).toEqual([0, 0, 3, 2]);
    expect(frame.minCodeSize).toBe(2);
    expect([...frame.indices]).toEqual([2, 1, 0, 2, 1, 0]);
  });

  it("カラーテーブルの大きさは 2 のべき乗に切り上げる。最小コードサイズは 2 以上", () => {
    const sizes = [1, 2, 3, 4, 5, 16, 17, 100, 128, 129, 256].map((count) => {
      const { gif, frame } = roundTrip(count, 1, image(count, 1, (x) => [x, 0, 0, 255]));
      return [count, gif.table.length / 3, frame.minCodeSize];
    });
    expect(sizes).toEqual([
      [1, 2, 2],
      [2, 2, 2],
      [3, 4, 2],
      [4, 4, 2],
      [5, 8, 3],
      [16, 16, 4],
      [17, 32, 5],
      [100, 128, 7],
      [128, 128, 7],
      [129, 256, 8],
      [256, 256, 8],
    ]);
  });

  it("フレームの数、順番、遅延が正しい", () => {
    const frames = [0, 1, 2, 3, 4].map((n) => image(4, 3, (x, y) => [n * 50, x * 60, y * 100, 255]));
    const gif = decodeGif(encodeGif(options(4, 3, frames, { delayCs: 7 })));
    expect(gif.frames.length).toBe(5);
    gif.frames.forEach((frame, n) => {
      expect(frame.delay, `フレーム ${n}`).toBe(7);
      expect([frame.left, frame.top, frame.width, frame.height]).toEqual([0, 0, 4, 3]);
      expect(equal(toRgba(gif, frame), frames[n]!), `フレーム ${n}`).toBe(true);
    });
    expect(decodeGif(encodeGif(options(4, 3, frames, { delayCs: 65535 }))).frames[4]!.delay).toBe(65535);
  });

  it("repeat が true なら NETSCAPE2.0 拡張（ループ回数 0）を書き、false なら書かない", () => {
    const frame = image(2, 2, () => [1, 2, 3, 255]);
    const repeating = encodeGif(options(2, 2, [frame], { repeat: true }));
    const once = encodeGif(options(2, 2, [frame], { repeat: false }));
    expect(decodeGif(repeating).loop).toBe(0);
    expect(decodeGif(once).loop).toBeNull();
    expect(repeating.includes("NETSCAPE2.0")).toBe(true);
    expect(once.includes("NETSCAPE2.0")).toBe(false);
    // 拡張は 19 バイト。
    expect(repeating.length - once.length).toBe(19);
  });

  it("同じ入力からは同じバイト列ができる。入力は書き換えない", () => {
    const make = (): Uint8Array[] => [0, 1, 2].map((n) => image(64, 64, (x, y) => [x * 4, y * 4, (x + y + n * 20) & 255, hash(y * 64 + x + n) & 255]));
    const frames = make();
    for (const background of [null, [40, 50, 60]] as const) {
      const first = encodeGif(options(64, 64, frames, { background }));
      const second = encodeGif(options(64, 64, make(), { background }));
      expect(first.equals(second)).toBe(true);
    }
    make().forEach((frame, n) => expect(equal(frame, frames[n]!)).toBe(true));
  });
});

describe("GIF: 色", () => {
  it("256 色以内なら、色がそのまま残る", () => {
    // 256 色すべてが違う色。
    const frame = image(16, 16, (x, y) => [y * 16 + x, 255 - (y * 16 + x), ((y * 16 + x) * 37) & 255, 255]);
    const { gif, rgba } = roundTrip(16, 16, frame);
    expect(gif.table.length).toBe(256 * 3);
    expect(equal(rgba, frame)).toBe(true);
    // カラーテーブルは値の昇順。
    const keys = Array.from({ length: 256 }, (_, i) => (gif.table[i * 3]! << 16) | (gif.table[i * 3 + 1]! << 8) | gif.table[i * 3 + 2]!);
    expect(keys).toEqual([...keys].sort((a, b) => a - b));
  });

  it("全フレームの色を合わせて 256 色以内なら、どのフレームもそのまま残る", () => {
    const frames = [0, 1, 2, 3].map((n) => image(8, 8, (x, y) => [n * 64 + y * 8 + x, x * 30, y * 30, 255]));
    const gif = decodeGif(encodeGif(options(8, 8, frames)));
    gif.frames.forEach((frame, n) => expect(equal(toRgba(gif, frame), frames[n]!), `フレーム ${n}`).toBe(true));
  });

  it("背景色に重ねた結果が、式どおりになる", () => {
    const background = [30, 60, 200] as const;
    const frame = image(16, 8, (x, y) => [x * 17, 255 - y * 36, (x * y * 5) & 255, (y * 16 + x) * 2 + (y & 1)]);
    const { frame: decoded, rgba } = roundTrip(16, 8, frame, { background });
    for (let i = 0; i < frame.length; i += 4) {
      const alpha = frame[i + 3]!;
      const expected = [0, 1, 2].map((c) => Math.round((frame[i + c]! * alpha + background[c]! * (255 - alpha)) / 255));
      expect([...rgba.subarray(i, i + 4)], `画素 ${i / 4}`).toEqual([...expected, 255]);
    }
    // 不透明な GIF。透明色フラグは立てず、前のフレームを残す（disposal 1）。
    expect(decoded.transparentIndex).toBeNull();
    expect(decoded.disposal).toBe(1);
  });

  it("アルファが 0 の画素は背景色に、255 の画素は元の色になる", () => {
    const frame = image(2, 1, (x) => [200, 100, 50, x * 255]);
    expect([...roundTrip(2, 1, frame, { background: [1, 2, 3] }).rgba]).toEqual([1, 2, 3, 255, 200, 100, 50, 255]);
  });

  it("透明な GIF では、アルファが 128 以上の画素だけが残り、色は変わらない", () => {
    const alphas = [0, 1, 127, 128, 129, 255];
    const frame = image(6, 2, (x, y) => [100 + x, 50 + y, 200, alphas[x]!]);
    const { gif, frame: decoded, rgba } = roundTrip(6, 2, frame, { background: null });
    for (let i = 0; i < frame.length; i += 4) {
      const expected = frame[i + 3]! >= 128 ? [frame[i]!, frame[i + 1]!, frame[i + 2]!, 255] : [0, 0, 0, 0];
      expect([...rgba.subarray(i, i + 4)], `画素 ${i / 4}`).toEqual(expected);
    }
    // 色は 6 色。透明色はそのすぐ後ろの番号 6 で、カラーテーブルは 8 色。
    expect(decoded.transparentIndex).toBe(6);
    expect(gif.backgroundIndex).toBe(6);
    expect(gif.table.length).toBe(8 * 3);
    // 次のフレームの前に消す（disposal 2）。
    expect(decoded.disposal).toBe(2);
  });

  it("透明な GIF は、透明な画素がなくても透明色の番号を確保する", () => {
    const { gif, frame } = roundTrip(4, 1, image(4, 1, (x) => [x, 0, 0, 255]), { background: null });
    expect(frame.transparentIndex).toBe(4);
    expect(frame.disposal).toBe(2);
    expect(gif.table.length).toBe(8 * 3);
    expect([...frame.indices]).toEqual([0, 1, 2, 3]);
  });

  it("全画素が透明でも書ける", () => {
    const { gif, frame, rgba } = roundTrip(3, 3, new Uint8Array(36), { background: null });
    expect(frame.transparentIndex).toBe(0);
    expect(gif.table.length).toBe(2 * 3);
    expect([...rgba]).toEqual(new Array(36).fill(0));
  });

  it("256 色を超えたら減色する。各画素は、最も近いパレット色になる", () => {
    const { gif, frame, rgba } = roundTrip(64, 64, gradient);
    expect(gif.table.length).toBe(256 * 3);
    // パレットは 256 色すべて違う色で、値の昇順。
    const keys = Array.from({ length: 256 }, (_, i) => (gif.table[i * 3]! << 16) | (gif.table[i * 3 + 1]! << 8) | gif.table[i * 3 + 2]!);
    expect(new Set(keys).size).toBe(256);
    expect(keys).toEqual([...keys].sort((a, b) => a - b));

    let worst = 0;
    let total = 0;
    for (let i = 0; i < gradient.length; i += 4) {
      expect(frame.indices[i / 4], `画素 ${i / 4}`).toBe(nearestInTable(gif.table, gradient.subarray(i, i + 3)));
      for (let c = 0; c < 3; c++) {
        const difference = Math.abs(rgba[i + c]! - gradient[i + c]!);
        worst = Math.max(worst, difference);
        total += difference;
      }
    }
    // 4096 色を 256 色にするので、1 色が受け持つのは 16 色ほど（1 チャンネルあたり 4 段階 = 幅 12 ほど）。
    // 今の実装では、最大 6、平均 3.5。
    expect(worst).toBeLessThanOrEqual(12);
    expect(total / (64 * 64 * 3)).toBeLessThan(5);
  });

  it("メディアンカットの規則どおりに減色される（手で追える例）", () => {
    // (2i, 0, 0) と (2i, 255, 0)（i = 0〜127）の 256 色は、どの 2 色も 2 以上離れている。そこへ (1, 0, 0) を追加して 257 色にする。
    // 256 色にするには 1 組だけをまとめることになり、最後まで分割されずに残るのは、優先度（画素数 × 辺の長さ²）が最も低い箱。
    const base: Rgba[] = [];
    for (let i = 0; i < 128; i++) base.push([i * 2, 0, 0, 255], [i * 2, 255, 0, 255]);
    base.push([1, 0, 0, 255]);
    const decode = (colors: readonly Rgba[]): number[][] => {
      const { rgba } = roundTrip(colors.length, 1, image(colors.length, 1, (x) => colors[x]!));
      return colors.map((_, x) => [...rgba.subarray(x * 4, x * 4 + 4)]);
    };

    // どの色も 1 画素ずつ。R = 0、1、2 の箱は、中央の 1 で切れて {0, 1} と {2} になる。
    // 残った {0, 1} の平均は 0.5 で、四捨五入して (1, 0, 0)。(0, 0, 0) の画素は (1, 0, 0) になる。
    expect(decode(base)).toEqual(base.map((color) => (color[0] === 0 && color[1] === 0 ? [1, 0, 0, 255] : [...color])));

    // (0, 0, 0) を 3 画素にする。R = 0、1、2 の箱（5 画素）は、0 だけで半分を超えるので {0} と {1, 2} になる。
    // 残った {1, 2} の平均は 1.5 で、四捨五入して (2, 0, 0)。(1, 0, 0) の画素は、(0, 0, 0) と (2, 0, 0) が同じ近さなので、
    // 番号の小さい (0, 0, 0) になる。
    const weighted: Rgba[] = [...base, [0, 0, 0, 255], [0, 0, 0, 255]];
    expect(decode(weighted)).toEqual(weighted.map((color) => (color[0] === 1 ? [0, 0, 0, 255] : [...color])));
  });

  it("透明な GIF で 255 色を超えたら、255 色と透明色にする", () => {
    const frame = image(64, 64, (x, y) => [x * 4, y * 4, (x + y) * 2, x >= 24 && x < 40 && y >= 24 && y < 40 ? 0 : 255]);
    const { gif, frame: decoded, rgba } = roundTrip(64, 64, frame, { background: null });
    expect(gif.table.length).toBe(256 * 3);
    expect(decoded.transparentIndex).toBe(255);
    let worst = 0;
    for (let i = 0; i < frame.length; i += 4) {
      if (frame[i + 3] === 0) {
        expect([...rgba.subarray(i, i + 4)]).toEqual([0, 0, 0, 0]);
        continue;
      }
      expect(rgba[i + 3]).toBe(255);
      // 透明色の番号（カラーテーブル上は黒）は、色としては選ばれない。
      expect(decoded.indices[i / 4]).toBe(nearestInTable(gif.table.subarray(0, 255 * 3), frame.subarray(i, i + 3)));
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(rgba[i + c]! - frame[i + c]!));
    }
    expect(worst).toBeLessThanOrEqual(12);
  });

  it("減色するときも、パレットは全フレーム共通", () => {
    const frames = [0, 1, 2].map((n) => image(32, 32, (x, y) => [x * 8, y * 8, n * 100, 255]));
    const gif = decodeGif(encodeGif(options(32, 32, frames)));
    expect(gif.frames.length).toBe(3);
    gif.frames.forEach((frame, n) => {
      const rgba = toRgba(gif, frame);
      let worst = 0;
      for (let i = 0; i < rgba.length; i++) worst = Math.max(worst, Math.abs(rgba[i]! - frames[n]![i]!));
      expect(worst, `フレーム ${n}`).toBeLessThanOrEqual(16);
    });
  });
});

describe("GIF: LZW", () => {
  it("辞書があふれる大きさのノイズでも、元に戻る", () => {
    // 200×200、256 色のノイズ。ほとんど圧縮できないので、辞書がすぐにいっぱいになる。
    const frame = image(200, 200, (x, y) => {
      const h = hash(y * 200 + x);
      return [h & 255, 255 - (h & 255), ((h & 255) * 7) & 255, 255];
    });
    const { frame: decoded, rgba } = roundTrip(200, 200, frame);
    expect(equal(rgba, frame)).toBe(true);
    expect(decoded.minCodeSize).toBe(8);
    expect(decoded.maxCodeSize).toBe(12);
    expect(decoded.clears).toBeGreaterThan(5);
    // サブブロックは、最後の 1 つを除いて 255 バイト。
    expect(decoded.blocks.length).toBeGreaterThan(100);
    expect(decoded.blocks.slice(0, -1).every((size) => size === 255)).toBe(true);
    expect(decoded.blocks.at(-1)).toBeGreaterThan(0);
  });

  it("2 色のノイズ（最小コードサイズ 2）でも、コードの幅が 3 から 12 ビットまで広がって、元に戻る", () => {
    const frame = image(256, 256, (x, y) => ((hash(y * 256 + x) & 1) === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const { frame: decoded, rgba } = roundTrip(256, 256, frame);
    expect(equal(rgba, frame)).toBe(true);
    expect(decoded.minCodeSize).toBe(2);
    expect(decoded.maxCodeSize).toBe(12);
    expect(decoded.clears).toBeGreaterThan(1);
  });

  it("単色の大きな画像（同じ文字列が伸び続ける場合）でも、元に戻る", () => {
    const frame = image(300, 300, () => [12, 34, 56, 255]);
    const { frame: decoded, rgba } = roundTrip(300, 300, frame);
    expect(equal(rgba, frame)).toBe(true);
    expect(decoded.clears).toBe(1);
    // よく圧縮できる。
    expect(decoded.blocks.reduce((sum, size) => sum + size, 0)).toBeLessThan(1000);
  });

  it("どの長さで終わっても、終了コードまで正しく読める", () => {
    // 画素数を 1 ずつ変えて、コードの幅が広がる境目や、辞書があふれる境目で終わる場合を通す。
    const colors: Rgba[] = [
      [0, 0, 0, 255],
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
    ];
    for (let width = 1; width <= 700; width++) {
      const frame = image(width, 1, (x) => colors[hash(x) & 3]!);
      const { rgba } = roundTrip(width, 1, frame);
      expect(equal(rgba, frame), `幅 ${width}`).toBe(true);
    }
    // 辞書があふれる前後。256 色のノイズでは、およそ 1 画素に 1 つコードが登録される。
    const clears = new Set<number>();
    for (let width = 3850; width <= 4050; width++) {
      const frame = image(width, 1, (x) => [hash(x) & 255, 0, 0, 255]);
      const { frame: decoded, rgba } = roundTrip(width, 1, frame);
      expect(equal(rgba, frame), `幅 ${width}`).toBe(true);
      clears.add(decoded.clears);
    }
    // あふれる前（Clear は先頭の 1 つ）と、あふれた後（2 つ）の両方を通っている。
    expect([...clears].sort()).toEqual([1, 2]);
  });
});

describe("GIF: 不正な引数", () => {
  const frame = new Uint8Array(2 * 2 * 4);

  it("フレームが 0 枚", () => {
    expect(() => encodeGif(options(2, 2, []))).toThrow("GIF: フレームが 1 枚もありません。");
  });

  it("画素データの長さが合わない", () => {
    expect(() => encodeGif(options(2, 2, [frame, new Uint8Array(15)]))).toThrow("GIF: フレーム 1 の画素データの長さ 15 が 2×2 と合いません。");
    expect(() => encodeGif(options(3, 2, [frame]))).toThrow("GIF: フレーム 0 の画素データの長さ 16 が 3×2 と合いません。");
  });

  it("delayCs が 1 未満、整数でない、大きすぎる", () => {
    for (const delayCs of [0, -1, 1.5, 65536, Number.NaN]) {
      expect(() => encodeGif(options(2, 2, [frame], { delayCs })), `delayCs ${delayCs}`).toThrow("GIF: delayCs は 1〜65535 の整数にしてください");
    }
    expect(() => encodeGif(options(2, 2, [frame], { delayCs: 1 }))).not.toThrow();
  });

  it("幅か高さが 1〜65535 の整数でない", () => {
    expect(() => encodeGif(options(0, 2, [new Uint8Array(0)]))).toThrow("GIF: 幅と高さは 1〜65535 の整数にしてください（指定は 0×2）。");
    expect(() => encodeGif(options(2, 1.5, [new Uint8Array(12)]))).toThrow("GIF: 幅と高さは 1〜65535 の整数にしてください");
    expect(() => encodeGif(options(65536, 1, [new Uint8Array(65536 * 4)]))).toThrow("GIF: 幅と高さは 1〜65535 の整数にしてください");
  });

  it("background が 0〜255 の整数 3 つでない", () => {
    expect(() => encodeGif(options(2, 2, [frame], { background: [0, 0, 256] }))).toThrow("GIF: background は 0〜255 の整数 3 つか、null にしてください");
    expect(() => encodeGif(options(2, 2, [frame], { background: [0, 0.5, 0] }))).toThrow("GIF: background");
    expect(() => encodeGif(options(2, 2, [frame], { background: [-1, 0, 0] }))).toThrow("GIF: background");
  });
});
