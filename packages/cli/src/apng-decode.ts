// 外部依存ゼロの純粋 TypeScript APNG デコーダ（Wave 18）。
// 既存の decodePng を利用し、acTL / fcTL / IDAT / fdAT チャンクをフレームごとの RGBA8 配列へ展開する。

import { crc32 } from "node:zlib";
import { decodePng, type DecodedPng } from "./png";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface DecodedApng {
  width: number;
  height: number;
  frames: Uint8Array[];
  delaysMs: number[];
  loop: boolean;
}

interface RawChunk {
  type: string;
  data: Buffer;
}

interface FrameControl {
  width: number;
  height: number;
  xOffset: number;
  yOffset: number;
  delayMs: number;
  disposeOp: number;
  blendOp: number;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(data, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, data, tail]);
}

function parseChunks(buf: Uint8Array): RawChunk[] {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 8 || !b.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("PNG/APNG のヘッダが正しくありません。");
  }
  const chunks: RawChunk[] = [];
  let offset = 8;
  while (offset + 12 <= b.length) {
    const len = b.readUInt32BE(offset);
    const type = b.toString("latin1", offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + len;
    if (end + 4 > b.length) break;
    chunks.push({ type, data: b.subarray(start, end) });
    offset = end + 4;
    if (type === "IEND") break;
  }
  return chunks;
}

/** バイト列がアニメーション PNG（acTL チャンクを持つ APNG）か判定する。 */
export function isApngBytes(buf: Uint8Array): boolean {
  if (buf.length < 32) return false;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!b.subarray(0, 8).equals(PNG_SIG)) return false;
  let offset = 8;
  while (offset + 12 <= b.length) {
    const len = b.readUInt32BE(offset);
    const type = b.toString("latin1", offset + 4, offset + 8);
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    offset += 12 + len;
  }
  return false;
}

function compositeOver(dst: Uint8Array, dstW: number, src: Uint8Array, srcW: number, srcH: number, ox: number, oy: number, blendOp: number): void {
  for (let y = 0; y < srcH; y++) {
    const dy = oy + y;
    for (let x = 0; x < srcW; x++) {
      const dx = ox + x;
      const so = (y * srcW + x) * 4;
      const doff = (dy * dstW + dx) * 4;
      const sr = src[so]!;
      const sg = src[so + 1]!;
      const sb = src[so + 2]!;
      const sa = src[so + 3]!;
      if (blendOp === 0) {
        // APNG_BLEND_OP_SOURCE
        dst[doff] = sr;
        dst[doff + 1] = sg;
        dst[doff + 2] = sb;
        dst[doff + 3] = sa;
      } else {
        // APNG_BLEND_OP_OVER
        const fa = sa / 255;
        const da = dst[doff + 3]! / 255;
        const outA = fa + da * (1 - fa);
        if (outA <= 1e-6) {
          dst[doff] = 0;
          dst[doff + 1] = 0;
          dst[doff + 2] = 0;
          dst[doff + 3] = 0;
        } else {
          dst[doff] = Math.round((sr * fa + dst[doff]! * da * (1 - fa)) / outA);
          dst[doff + 1] = Math.round((sg * fa + dst[doff + 1]! * da * (1 - fa)) / outA);
          dst[doff + 2] = Math.round((sb * fa + dst[doff + 2]! * da * (1 - fa)) / outA);
          dst[doff + 3] = Math.round(outA * 255);
        }
      }
    }
  }
}

function clearRect(dst: Uint8Array, dstW: number, ox: number, oy: number, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    const row = (oy + y) * dstW;
    for (let x = 0; x < w; x++) {
      const o = (row + ox + x) * 4;
      dst[o] = 0;
      dst[o + 1] = 0;
      dst[o + 2] = 0;
      dst[o + 3] = 0;
    }
  }
}

/** APNG（複数フレーム）または静止 PNG を全フレーム RGBA8 へデコードする。 */
export function decodeApng(buf: Uint8Array): DecodedApng {
  if (!isApngBytes(buf)) {
    const png: DecodedPng = decodePng(buf);
    return { width: png.width, height: png.height, frames: [png.data], delaysMs: [100], loop: false };
  }
  const chunks = parseChunks(buf);
  const ihdr = chunks.find((c) => c.type === "IHDR")?.data;
  const actl = chunks.find((c) => c.type === "acTL")?.data;
  if (!ihdr || ihdr.length < 13 || !actl || actl.length < 8) {
    throw new Error("APNG の IHDR または acTL チャンクが壊れています。");
  }
  const canvasW = ihdr.readUInt32BE(0);
  const canvasH = ihdr.readUInt32BE(4);
  const numPlays = actl.readUInt32BE(4);
  const sharedAncillary = chunks.filter((c) => c.type === "PLTE" || c.type === "tRNS").map((c) => makeChunk(c.type, c.data));

  const frameGroups: { ctrl: FrameControl; idats: Buffer[] }[] = [];
  let current: { ctrl: FrameControl; idats: Buffer[] } | null = null;
  let seenIdat = false;

  for (const c of chunks) {
    if (c.type === "fcTL" && c.data.length >= 26) {
      const width = c.data.readUInt32BE(4);
      const height = c.data.readUInt32BE(8);
      const xOffset = c.data.readUInt32BE(12);
      const yOffset = c.data.readUInt32BE(16);
      const delayNum = c.data.readUInt16BE(20);
      const delayDen = c.data.readUInt16BE(22) || 100;
      const disposeOp = c.data[24]!;
      const blendOp = c.data[25]!;
      const delayMs = Math.max(10, Math.round((delayNum / delayDen) * 1000));
      current = { ctrl: { width, height, xOffset, yOffset, delayMs, disposeOp, blendOp }, idats: [] };
      frameGroups.push(current);
    } else if (c.type === "IDAT") {
      seenIdat = true;
      if (current) current.idats.push(c.data);
    } else if (c.type === "fdAT" && c.data.length > 4) {
      if (current) current.idats.push(c.data.subarray(4));
    }
  }

  if (frameGroups.length === 0 || !seenIdat) {
    const png = decodePng(buf);
    return { width: png.width, height: png.height, frames: [png.data], delaysMs: [100], loop: false };
  }

  const canvas = new Uint8Array(canvasW * canvasH * 4);
  const frames: Uint8Array[] = [];
  const delaysMs: number[] = [];

  for (const group of frameGroups) {
    if (group.idats.length === 0) continue;
    const { ctrl } = group;
    const subIhdr = Buffer.from(ihdr);
    subIhdr.writeUInt32BE(ctrl.width, 0);
    subIhdr.writeUInt32BE(ctrl.height, 4);
    const miniPng = Buffer.concat([
      PNG_SIG,
      makeChunk("IHDR", subIhdr),
      ...sharedAncillary,
      ...group.idats.map((d) => makeChunk("IDAT", d)),
      makeChunk("IEND", Buffer.alloc(0)),
    ]);
    const decoded = decodePng(miniPng);
    const saved = ctrl.disposeOp === 2 ? new Uint8Array(canvas) : null;

    compositeOver(canvas, canvasW, decoded.data, ctrl.width, ctrl.height, ctrl.xOffset, ctrl.yOffset, ctrl.blendOp);
    frames.push(new Uint8Array(canvas));
    delaysMs.push(ctrl.delayMs);

    if (ctrl.disposeOp === 1) {
      clearRect(canvas, canvasW, ctrl.xOffset, ctrl.yOffset, ctrl.width, ctrl.height);
    } else if (ctrl.disposeOp === 2 && saved) {
      canvas.set(saved);
    }
  }

  return { width: canvasW, height: canvasH, frames, delaysMs, loop: numPlays === 0 };
}
