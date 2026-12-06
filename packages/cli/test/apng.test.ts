import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { apngDelay, encodeApng } from "../src/apng";
import { decodePng, pngSize } from "../src/png";

interface Chunk {
  type: string;
  data: Buffer;
}

/** APNG のチャンク列を解析し、CRC もすべて検証する。 */
function parseChunks(buf: Buffer): Chunk[] {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.subarray(0, 8).equals(sig)).toBe(true);
  const chunks: Chunk[] = [];
  let pos = 8;
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const typeBuf = buf.subarray(pos + 4, pos + 8);
    const type = typeBuf.toString("latin1");
    const data = buf.subarray(pos + 8, pos + 8 + length);
    const expectedCrc = buf.readUInt32BE(pos + 8 + length);
    expect(crc32(data, crc32(typeBuf)), `${type} CRC`).toBe(expectedCrc);
    chunks.push({ type, data });
    pos += 12 + length;
  }
  return chunks;
}

function solidFrame(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    out[i * 4] = rgba[0];
    out[i * 4 + 1] = rgba[1];
    out[i * 4 + 2] = rgba[2];
    out[i * 4 + 3] = rgba[3];
  }
  return out;
}

describe("APNG エンコーダ（packages/cli/src/apng.ts）", () => {
  it("IHDR・acTL・fcTL・IDAT・fdAT・IEND を仕様通りの連番・CRC で書き出し、全フレームの半透明アルファを完全保持する", () => {
    const f0 = solidFrame(4, 3, [255, 128, 32, 180]);
    const f1 = solidFrame(4, 3, [40, 200, 255, 64]);
    const f2 = solidFrame(4, 3, [0, 0, 0, 0]);
    const apng = encodeApng({ width: 4, height: 3, frames: [f0, f1, f2], fps: 24, repeat: true });

    // 先頭フレームは標準 PNG デコーダでもそのまま読める。
    expect(pngSize(apng)).toEqual({ width: 4, height: 3 });
    const decoded0 = decodePng(apng);
    expect([...decoded0.data.subarray(0, 4)]).toEqual([255, 128, 32, 180]);

    const chunks = parseChunks(apng);
    expect(chunks.map((c) => c.type)).toEqual(["IHDR", "acTL", "fcTL", "IDAT", "fcTL", "fdAT", "fcTL", "fdAT", "IEND"]);

    // acTL: num_frames = 3, num_plays = 0（無限ループ）
    const actl = chunks[1]!.data;
    expect(actl.readUInt32BE(0)).toBe(3);
    expect(actl.readUInt32BE(4)).toBe(0);

    // シーケンス番号は fcTL と fdAT を通して 0, 1, 2, 3, 4 の厳密連番。
    const fctl0 = chunks[2]!.data;
    const fctl1 = chunks[4]!.data;
    const fdat1 = chunks[5]!.data;
    const fctl2 = chunks[6]!.data;
    const fdat2 = chunks[7]!.data;
    expect(fctl0.readUInt32BE(0)).toBe(0);
    expect(fctl1.readUInt32BE(0)).toBe(1);
    expect(fdat1.readUInt32BE(0)).toBe(2);
    expect(fctl2.readUInt32BE(0)).toBe(3);
    expect(fdat2.readUInt32BE(0)).toBe(4);

    // 各フレームの遅延は 1/24 秒、dispose=1（背景クリア）、blend=0（上書き）。
    for (const fctl of [fctl0, fctl1, fctl2]) {
      expect(fctl.readUInt16BE(20)).toBe(1);
      expect(fctl.readUInt16BE(22)).toBe(24);
      expect(fctl[24]).toBe(1);
      expect(fctl[25]).toBe(0);
    }

    // fdAT の画素を展開して半透明 RGBA が完全一致することを確認。
    const raw1 = inflateSync(fdat1.subarray(4));
    expect([...raw1.subarray(1, 5)]).toEqual([40, 200, 255, 64]);
    const raw2 = inflateSync(fdat2.subarray(4));
    expect([...raw2.subarray(1, 5)]).toEqual([0, 0, 0, 0]);
  });

  it("repeat: false は num_plays = 1、同じ入力からはバイト単位で完全一致する", () => {
    const frames = [solidFrame(2, 2, [10, 20, 30, 128]), solidFrame(2, 2, [40, 50, 60, 255])];
    const a = encodeApng({ width: 2, height: 2, frames, fps: 12.5, repeat: false });
    const b = encodeApng({ width: 2, height: 2, frames, fps: 12.5, repeat: false });
    expect(a.equals(b)).toBe(true);
    const chunks = parseChunks(a);
    expect(chunks[1]!.data.readUInt32BE(4)).toBe(1);
    expect(apngDelay(12.5)).toEqual({ num: 80, den: 1000 });
    expect(chunks[2]!.data.readUInt16BE(20)).toBe(80);
    expect(chunks[2]!.data.readUInt16BE(22)).toBe(1000);
  });
});
