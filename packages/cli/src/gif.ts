// アニメーション GIF（GIF89a）のエンコーダ。確認用の GIF を書き出すために使う。
// 自前で持つ理由: 依存パッケージを増やさないためと、出力をバイト単位で決定的にするため。
// - カラーテーブルは、全フレーム共通のグローバルカラーテーブル 1 つ。色は 0xRRGGBB の値の昇順に並べる。
// - 色数が上限（256 色。透明な GIF では 255 色）に収まれば、その色をそのまま使う。
//   超えたらメディアンカットで減色し、各画素を最も近いパレット色に置き換える。ディザリングはしない。
// - フレームは毎回全体を書く（前のフレームとの差分にしない）。

export interface GifOptions {
  width: number;
  height: number;
  /** 各フレームは RGBA（8 ビット、ストレートアルファ、行 0 が上端）。長さは width × height × 4。1 枚以上。 */
  frames: readonly Uint8Array[];
  /** 1 フレームの表示時間（1/100 秒）。1 以上の整数。 */
  delayCs: number;
  /** フレームごとの表示時間（1/100 秒、長さ frames.length）。省略時はすべて delayCs。 */
  frameDelaysCs?: readonly number[];
  /** true なら繰り返し再生（NETSCAPE2.0 拡張、ループ回数 0）。false なら 1 回だけ（拡張を書かない）。 */
  repeat: boolean;
  /**
   * 背景色（RGB、0〜255）。フレームをこの色に重ねて、不透明な GIF にする（色空間の変換はしない。
   * `Math.round((c * a + bg * (255 - a)) / 255)`）。
   * null なら透明な GIF。アルファが 128 以上の画素を不透明（色はそのまま）、それ以外を透明として扱う。
   */
  background: readonly [number, number, number] | null;
}

/** 透明な画素のキー。色のキーは 0xRRGGBB（0 以上）なので、ぶつからない。 */
const TRANSPARENT = -1;

/** LZW のコードの上限（12 ビット）。 */
const MAX_CODES = 4096;

function checkOptions(options: GifOptions): void {
  const { width, height, frames, delayCs, background } = options;
  const isU16 = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 0xffff;
  if (!isU16(width) || !isU16(height)) throw new Error(`GIF: 幅と高さは 1〜65535 の整数にしてください（指定は ${width}×${height}）。`);
  if (frames.length === 0) throw new Error("GIF: フレームが 1 枚もありません。");
  frames.forEach((frame, index) => {
    if (frame.length !== width * height * 4) throw new Error(`GIF: フレーム ${index} の画素データの長さ ${frame.length} が ${width}×${height} と合いません。`);
  });
  if (!isU16(delayCs)) throw new Error(`GIF: delayCs は 1〜65535 の整数にしてください（指定は ${delayCs}）。`);
  if (background !== null && (background.length !== 3 || background.some((c) => !Number.isInteger(c) || c < 0 || c > 255))) {
    throw new Error(`GIF: background は 0〜255 の整数 3 つか、null にしてください（指定は ${JSON.stringify(background)}）。`);
  }
}

/** アルファ a の色 c を、背景色 bg に重ねる。値はどれも 0〜255。色空間の変換はしない。 */
function over(c: number, a: number, bg: number): number {
  return Math.round((c * a + bg * (255 - a)) / 255);
}

/** 全フレームの画素をキー（色なら 0xRRGGBB、透明なら TRANSPARENT）にして、フレーム順に 1 本に並べる。 */
function toKeys(options: GifOptions): Int32Array {
  const { width, height, frames, background } = options;
  const pixelCount = width * height;
  const keys = new Int32Array(frames.length * pixelCount);
  let n = 0;
  for (const frame of frames) {
    for (let i = 0; i < pixelCount * 4; i += 4) {
      const r = frame[i]!;
      const g = frame[i + 1]!;
      const b = frame[i + 2]!;
      const a = frame[i + 3]!;
      if (background === null) {
        // 透明な GIF。アルファが 128 以上なら不透明として色をそのまま使い、それ以外は透明にする。
        keys[n++] = a >= 128 ? (r << 16) | (g << 8) | b : TRANSPARENT;
      } else {
        keys[n++] = (over(r, a, background[0]) << 16) | (over(g, a, background[1]) << 8) | over(b, a, background[2]);
      }
    }
  }
  return keys;
}

interface ColorCounts {
  /** 使われている色。値の昇順。透明は含まない。 */
  colors: Int32Array;
  /** 色ごとの画素数。 */
  counts: Float64Array;
}

/** 使われている色を値の昇順に並べ、色ごとの画素数を数える。 */
function countColors(keys: Int32Array): ColorCounts {
  // 並べ替えてから数える。同じ色が隣り合うので、表を引かずに済む。透明（−1）は先頭に集まる。
  const sorted = keys.slice().sort();
  let first = 0;
  while (first < sorted.length && sorted[first] === TRANSPARENT) first++;
  let distinct = 0;
  for (let i = first; i < sorted.length; i++) if (i === first || sorted[i] !== sorted[i - 1]) distinct++;
  const colors = new Int32Array(distinct);
  const counts = new Float64Array(distinct);
  let n = -1;
  for (let i = first; i < sorted.length; i++) {
    if (i === first || sorted[i] !== sorted[i - 1]) colors[++n] = sorted[i]!;
    counts[n]! += 1;
  }
  return { colors, counts };
}

/** メディアンカットの箱。order（色の番号の並び）の中の、ひと続きの範囲で表す。 */
interface Box {
  start: number;
  end: number;
  /** 箱の中の画素数。 */
  population: number;
  /** 最も長い辺の軸（キーの中のビット位置。R は 16、G は 8、B は 0）と、その軸での値の最小と最大。 */
  shift: number;
  min: number;
  max: number;
  /** 分割の優先度。画素数 ×（最も長い辺の長さ）²。色が 1 つだけの箱は 0。 */
  score: number;
}

/**
 * メディアンカットで、maxColors 色のパレットを作る。返すのは値の昇順に並べた色。
 * colors の色数は maxColors より多いこと。
 *
 * 決めごと（和と積は 2^53 未満の整数で、割り算は最後に平均を出す 1 回だけなので、結果は実行環境によらない）:
 * - 最初の箱は、使われている色すべて。箱の辺は、中にある色の最小から最大まで（8 ビットのまま。ヒストグラムに丸めない）。
 * - 分割する箱は、優先度（画素数 ×（最も長い辺の長さ）²）が最大のもの。同点なら先に作った箱。
 *   箱を分けたとき、下側は元の箱の位置に置き、上側は末尾に足す。
 * - 分割する軸は、最も長い辺。同点なら G、R、B の順で先のもの。
 * - 切る位置は、その軸の値の小さい方から画素数を足していき、初めて全体の半分以上になった値 v。
 *   v 以下の色が下側、v より大きい色が上側。v が箱の最大値なら、最大値の色だけを上側にする（上側を空にしないため）。
 * - 箱の色は、中の画素の平均（チャンネルごとに Math.round）。
 * - 最後に、色を値の昇順に並べる。箱どうしは必ずどれかの軸で離れているので、同じ色が 2 つできることはない。
 */
function medianCut({ colors, counts }: ColorCounts, maxColors: number): Int32Array {
  const order = new Int32Array(colors.length);
  for (let i = 0; i < order.length; i++) order[i] = i;

  const measure = (start: number, end: number): Box => {
    let population = 0;
    let rMin = 255;
    let rMax = 0;
    let gMin = 255;
    let gMax = 0;
    let bMin = 255;
    let bMax = 0;
    for (let i = start; i < end; i++) {
      const index = order[i]!;
      const color = colors[index]!;
      const r = color >> 16;
      const g = (color >> 8) & 255;
      const b = color & 255;
      population += counts[index]!;
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (g < gMin) gMin = g;
      if (g > gMax) gMax = g;
      if (b < bMin) bMin = b;
      if (b > bMax) bMax = b;
    }
    let shift = 8;
    let min = gMin;
    let max = gMax;
    if (rMax - rMin > max - min) {
      shift = 16;
      min = rMin;
      max = rMax;
    }
    if (bMax - bMin > max - min) {
      shift = 0;
      min = bMin;
      max = bMax;
    }
    return { start, end, population, shift, min, max, score: population * (max - min) * (max - min) };
  };

  const boxes: Box[] = [measure(0, order.length)];
  const along = new Float64Array(256);
  while (boxes.length < maxColors) {
    let target = 0;
    for (let i = 1; i < boxes.length; i++) if (boxes[i]!.score > boxes[target]!.score) target = i;
    const box = boxes[target]!;
    // 色が maxColors より多いので、色を 2 つ以上持つ箱（優先度が 1 以上）が必ず残っている。念のための打ち切り。
    if (box.score === 0) break;

    // 軸に沿って画素数を数え、中央で切る。
    along.fill(0);
    for (let i = box.start; i < box.end; i++) {
      const index = order[i]!;
      along[(colors[index]! >> box.shift) & 255]! += counts[index]!;
    }
    let cut = box.min;
    let below = along[cut]!;
    while (below * 2 < box.population) below += along[++cut]!;
    if (cut === box.max) cut--;

    // 範囲の中を、cut 以下の色と、cut より大きい色に分ける。
    let low = box.start;
    let high = box.end - 1;
    while (low <= high) {
      const index = order[low]!;
      if (((colors[index]! >> box.shift) & 255) <= cut) {
        low++;
      } else {
        order[low] = order[high]!;
        order[high] = index;
        high--;
      }
    }
    boxes[target] = measure(box.start, low);
    boxes.push(measure(low, box.end));
  }

  const palette = new Int32Array(boxes.length);
  boxes.forEach((box, n) => {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = box.start; i < box.end; i++) {
      const index = order[i]!;
      const color = colors[index]!;
      const count = counts[index]!;
      r += (color >> 16) * count;
      g += ((color >> 8) & 255) * count;
      b += (color & 255) * count;
    }
    palette[n] = (Math.round(r / box.population) << 16) | (Math.round(g / box.population) << 8) | Math.round(b / box.population);
  });
  return palette.sort();
}

/**
 * colors の各色を、最も近いパレット色の番号にする。
 * 近さは RGB の差の 2 乗和。同点なら番号が小さいもの。colors も palette も値の昇順であること。
 */
function nearestIndices(colors: Int32Array, palette: Int32Array): Uint8Array {
  const result = new Uint8Array(colors.length);
  // パレットは値の昇順なので、R の昇順でもある。R が近いところから両側へ調べ、
  // R の差だけで今の最良より遠くなったら、その先は調べない。
  let pivot = 0;
  for (let n = 0; n < colors.length; n++) {
    const color = colors[n]!;
    const r = color >> 16;
    const g = (color >> 8) & 255;
    const b = color & 255;
    // pivot は、R が r 以上の最初のパレット色。colors も昇順なので、戻ることはない。
    while (pivot < palette.length && palette[pivot]! >> 16 < r) pivot++;
    let best = Infinity;
    let bestIndex = 0;
    for (let i = pivot; i < palette.length; i++) {
      const entry = palette[i]!;
      const dr = (entry >> 16) - r;
      if (dr * dr > best) break;
      const dg = ((entry >> 8) & 255) - g;
      const db = (entry & 255) - b;
      const distance = dr * dr + dg * dg + db * db;
      if (distance < best) {
        best = distance;
        bestIndex = i;
      }
    }
    // こちらは番号が小さくなる向きに調べるので、同点でも採る。
    for (let i = pivot - 1; i >= 0; i--) {
      const entry = palette[i]!;
      const dr = (entry >> 16) - r;
      if (dr * dr > best) break;
      const dg = ((entry >> 8) & 255) - g;
      const db = (entry & 255) - b;
      const distance = dr * dr + dg * dg + db * db;
      if (distance <= best) {
        best = distance;
        bestIndex = i;
      }
    }
    result[n] = bestIndex;
  }
  return result;
}

/** 末尾に書き足していくバイト列。 */
class ByteWriter {
  private data = new Uint8Array(1 << 16);
  private length = 0;

  byte(value: number): void {
    this.reserve(1);
    this.data[this.length++] = value;
  }

  bytes(values: ArrayLike<number>): void {
    this.reserve(values.length);
    this.data.set(values, this.length);
    this.length += values.length;
  }

  /** 16 ビット、リトルエンディアン。 */
  u16(value: number): void {
    this.byte(value & 0xff);
    this.byte(value >> 8);
  }

  ascii(text: string): void {
    for (let i = 0; i < text.length; i++) this.byte(text.charCodeAt(i));
  }

  toBuffer(): Buffer {
    return Buffer.from(this.data.subarray(0, this.length));
  }

  private reserve(extra: number): void {
    if (this.length + extra <= this.data.length) return;
    let capacity = this.data.length * 2;
    while (capacity < this.length + extra) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(this.data.subarray(0, this.length));
    this.data = grown;
  }
}

/**
 * 1 フレームの画像データを書く。最小コードサイズ、LZW で圧縮したデータ（255 バイト以下のサブブロックに分ける）、終端の 0。
 * table は LZW の辞書（[前のコード << 8 | 次の番号] → コード。0 は未登録）。フレームごとに確保し直さないよう、外から渡す。
 */
function writeImageData(out: ByteWriter, indices: Uint8Array, minCodeSize: number, table: Uint16Array): void {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let next = end + 1; // 次に登録するコード
  let codeSize = minCodeSize + 1;

  out.byte(minCodeSize);
  const block = new Uint8Array(255);
  let blockLength = 0;
  let bits = 0; // まだ書いていないビット。下位から詰める。
  let bitCount = 0;
  const emit = (code: number): void => {
    bits |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      block[blockLength++] = bits & 0xff;
      bits >>>= 8;
      bitCount -= 8;
      if (blockLength === 255) {
        out.byte(255);
        out.bytes(block);
        blockLength = 0;
      }
    }
  };

  table.fill(0);
  emit(clear);
  let prefix = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const index = indices[i]!;
    const key = (prefix << 8) | index;
    const code = table[key]!;
    if (code !== 0) {
      prefix = code;
      continue;
    }
    emit(prefix);
    if (next === MAX_CODES) {
      // 辞書がいっぱい。Clear コードを出して作り直す。
      emit(clear);
      table.fill(0);
      next = end + 1;
      codeSize = minCodeSize + 1;
    } else {
      // 読み手は、コードを 1 つ読むたびに辞書へ 1 つ登録し、次のコードが今の幅に収まらなくなったら幅を広げる。それに合わせる。
      if (next === 1 << codeSize) codeSize++;
      table[key] = next++;
    }
    prefix = index;
  }
  emit(prefix);
  // 最後のコードの後も、読み手は辞書に 1 つ登録する。終了コードの幅をそれに合わせる。
  if (next < MAX_CODES && next === 1 << codeSize) codeSize++;
  emit(end);
  if (bitCount > 0) block[blockLength++] = bits & 0xff;
  if (blockLength > 0) {
    out.byte(blockLength);
    out.bytes(block.subarray(0, blockLength));
  }
  out.byte(0);
}

/** RGBA のフレーム列を、アニメーション GIF にする。同じ入力からは、同じバイト列ができる。 */
export function encodeGif(options: GifOptions): Buffer {
  checkOptions(options);
  const { width, height, frames, delayCs, repeat } = options;
  const transparent = options.background === null;
  const pixelCount = width * height;

  // パレットを作る。
  const keys = toKeys(options);
  const colorCounts = countColors(keys);
  const { colors } = colorCounts;
  const maxColors = transparent ? 255 : 256;
  const palette = colors.length <= maxColors ? colors : medianCut(colorCounts, maxColors);
  const indexOfColor = nearestIndices(colors, palette);
  // 透明な GIF では、色のすぐ後ろの番号を透明色にする。
  const transparentIndex = palette.length;
  // カラーテーブルの大きさは 2 のべき乗（2〜256）。
  let tableBits = 1;
  while (1 << tableBits < palette.length + (transparent ? 1 : 0)) tableBits++;

  const out = new ByteWriter();
  out.ascii("GIF89a");
  // 論理画面記述子。
  out.u16(width);
  out.u16(height);
  out.byte(0x80 | (7 << 4) | (tableBits - 1)); // グローバルカラーテーブルあり、色の解像度 8 ビット、並べ替えなし、テーブルの大きさ
  out.byte(transparent ? transparentIndex : 0); // 背景色の番号
  out.byte(0); // 画素の縦横比は指定しない
  // グローバルカラーテーブル。余りは黒。
  const table = new Uint8Array(3 << tableBits);
  palette.forEach((color, n) => {
    table[n * 3] = color >> 16;
    table[n * 3 + 1] = (color >> 8) & 255;
    table[n * 3 + 2] = color & 255;
  });
  out.bytes(table);
  if (repeat) {
    // NETSCAPE2.0 拡張。ループ回数 0 は、無限に繰り返す。
    out.bytes([0x21, 0xff, 0x0b]);
    out.ascii("NETSCAPE2.0");
    out.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);
  }

  const minCodeSize = Math.max(2, tableBits);
  const dictionary = new Uint16Array(MAX_CODES << 8);
  const indices = new Uint8Array(pixelCount);
  for (let frame = 0; frame < frames.length; frame++) {
    // 画素を番号にする。色は colors を二分探索して引く。同じ色が続くことが多いので、直前の結果を使い回す。
    let lastKey = TRANSPARENT;
    let lastIndex = transparentIndex;
    for (let i = 0; i < pixelCount; i++) {
      const key = keys[frame * pixelCount + i]!;
      if (key !== lastKey) {
        lastKey = key;
        if (key === TRANSPARENT) {
          lastIndex = transparentIndex;
        } else {
          let low = 0;
          let high = colors.length - 1;
          while (low < high) {
            const middle = (low + high) >> 1;
            if (colors[middle]! < key) low = middle + 1;
            else high = middle;
          }
          lastIndex = indexOfColor[low]!;
        }
      }
      indices[i] = lastIndex;
    }

    // Graphic Control Extension。透明な GIF は、次のフレームの前に消す（disposal 2）。不透明なら、そのまま残す（disposal 1）。
    out.bytes([0x21, 0xf9, 0x04, transparent ? (2 << 2) | 1 : 1 << 2]);
    const frameDelay = options.frameDelaysCs?.[frame] ?? delayCs;
    out.u16(Math.max(1, Math.min(0xffff, Math.round(frameDelay))));
    out.byte(transparent ? transparentIndex : 0); // 透明色の番号
    out.byte(0);
    // 画像記述子。画面全体。ローカルカラーテーブルなし、インターレースなし。
    out.byte(0x2c);
    out.u16(0);
    out.u16(0);
    out.u16(width);
    out.u16(height);
    out.byte(0);
    writeImageData(out, indices, minCodeSize, dictionary);
  }
  out.byte(0x3b);
  return out.toBuffer();
}
