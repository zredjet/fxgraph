// APNG（アニメーション PNG）の書き出し。
// 8 ビット RGBA（ストレートアルファ）、フィルタなし、インターレースなし、圧縮レベル 9 に固定して
// バイト単位の決定性を保つ（時刻や付加チャンクは一切書かない）。
// 先頭フレームは IDAT に書くので、APNG 非対応のビューワでも 1 枚目の静止 PNG として読める。

import { crc32, deflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(data, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, data, tail]);
}

function compressRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new Error(`APNG: 画素データの長さが ${width}×${height} と合いません。`);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return deflateSync(raw, { level: 9 });
}

/** fps から APNG の分数遅延（delay_num / delay_den 秒、各 uint16）を求める。 */
export function apngDelay(fps: number): { num: number; den: number } {
  const safe = Number.isFinite(fps) && fps > 0 ? fps : 24;
  if (Number.isInteger(safe) && safe >= 1 && safe <= 65535) {
    return { num: 1, den: safe };
  }
  const den = 1000;
  const num = Math.max(1, Math.min(65535, Math.round(den / safe)));
  return { num, den };
}

export interface EncodeApngOptions {
  width: number;
  height: number;
  /** 各フレームの RGBA（ストレートアルファ、行 0 が上端）。1 枚以上。 */
  frames: readonly Uint8Array[];
  fps: number;
  /** true なら無限ループ（num_plays = 0）、false なら 1 回だけ（num_plays = 1）。 */
  repeat: boolean;
  /** フレームごとの表示時間倍率（長さ frames.length）。省略時はすべて 1。 */
  frameDurations?: readonly number[];
}

/** フルカラー・フルアルファの APNG を作る。 */
export function encodeApng({ width, height, frames, fps, repeat, frameDurations }: EncodeApngOptions): Buffer {
  if (width < 1 || height < 1 || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new Error(`APNG: 大きさが不正です（${width}×${height}）。`);
  }
  if (frames.length === 0) throw new Error("APNG: フレームが 1 枚もありません。");

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // ビット深度: 8
  ihdr[9] = 6; // カラータイプ: RGBA

  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  actl.writeUInt32BE(repeat ? 0 : 1, 4);

  const baseDelay = apngDelay(fps);
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const parts: Buffer[] = [SIGNATURE, chunk("IHDR", ihdr), chunk("acTL", actl)];
  let seq = 0;

  const makeFctl = (frameIndex: number): Buffer => {
    const mult = frameDurations?.[frameIndex];
    let delayNum = baseDelay.num;
    let delayDen = baseDelay.den;
    if (mult !== undefined && mult !== 1) {
      delayDen = 1000;
      delayNum = Math.max(1, Math.min(65535, Math.round((1000 * mult) / safeFps)));
    }
    const data = Buffer.alloc(26);
    data.writeUInt32BE(seq++, 0);
    data.writeUInt32BE(width, 4);
    data.writeUInt32BE(height, 8);
    data.writeUInt32BE(0, 12); // x_offset
    data.writeUInt32BE(0, 16); // y_offset
    data.writeUInt16BE(delayNum, 20);
    data.writeUInt16BE(delayDen, 22);
    data[24] = 1; // dispose_op: APNG_DISPOSE_OP_BACKGROUND（次フレーム前に透明クリア）
    data[25] = 0; // blend_op: APNG_BLEND_OP_SOURCE（上書き）
    return chunk("fcTL", data);
  };

  for (let i = 0; i < frames.length; i++) {
    parts.push(makeFctl(i));
    const compressed = compressRgba(width, height, frames[i]!);
    if (i === 0) {
      parts.push(chunk("IDAT", compressed));
    } else {
      const seqBuf = Buffer.alloc(4);
      seqBuf.writeUInt32BE(seq++, 0);
      parts.push(chunk("fdAT", Buffer.concat([seqBuf, compressed])));
    }
  }

  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}
