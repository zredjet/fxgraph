import { describe, expect, it } from "vitest";
import { encodeGif } from "../src/gif";
import { decodeGif } from "../src/gif-decode";
import { encodeAnimatedWebp } from "../src/webp";
import { evaluateBudget, parseBudgetText } from "../src/budget";

function makeMinimalVp8lWebp(payloadBytes: readonly number[]): Uint8Array {
  const payload = Uint8Array.from(payloadBytes);
  const padded = payload.length + (payload.length & 1);
  const chunkSize = 8 + padded;
  const out = new Uint8Array(12 + chunkSize);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const riffSize = 4 + chunkSize;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >>> 8) & 0xff;
  out[6] = (riffSize >>> 16) & 0xff;
  out[7] = (riffSize >>> 24) & 0xff;
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  out[16] = payload.length & 0xff;
  out[17] = (payload.length >>> 8) & 0xff;
  out[18] = (payload.length >>> 16) & 0xff;
  out[19] = (payload.length >>> 24) & 0xff;
  out.set(payload, 20);
  return out;
}

describe("Wave 12 codecs & budget", () => {
  it("encodeAnimatedWebp: RIFF/WEBP/VP8X/ANIM/ANMF チャンクを正しく組み立てる", () => {
    const f1 = makeMinimalVp8lWebp([0x2f, 0x03, 0x00, 0x00, 0x10]);
    const f2 = makeMinimalVp8lWebp([0x2f, 0x03, 0x00, 0x00, 0x20]);
    const anim = encodeAnimatedWebp([f1, f2], 4, 4, [50, 120], true);
    const ascii = (offset: number, len = 4) => String.fromCharCode(...anim.slice(offset, offset + len));
    expect(ascii(0)).toBe("RIFF");
    expect(ascii(8)).toBe("WEBP");
    expect(ascii(12)).toBe("VP8X");
    // VP8X flags: ANIM (0x02) + ALPHA (0x10)
    expect(anim[20]! & 0x12).toBe(0x12);
    // width-1 = 3, height-1 = 3
    expect(anim[24]).toBe(3);
    expect(anim[27]).toBe(3);

    // ANIM chunk at offset 30
    expect(ascii(30)).toBe("ANIM");
    // loop=true => loopCount = 0
    expect(anim[30 + 8 + 4]).toBe(0);
    expect(anim[30 + 8 + 5]).toBe(0);

    // ANMF chunks follow
    const text = new TextDecoder("latin1").decode(anim);
    expect(text.split("ANMF").length - 1).toBe(2);

    // loop=false => loopCount = 1
    const once = encodeAnimatedWebp([f1], 4, 4, [80], false);
    expect(once[30 + 8 + 4]).toBe(1);
    expect(once[30 + 8 + 5]).toBe(0);
  });

  it("decodeGif: encodeGif で作った複数フレーム GIF を正確に復元する", () => {
    const w = 4;
    const h = 4;
    const frame0 = new Uint8Array(w * h * 4);
    const frame1 = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      // frame0: 左半分を赤、右半分を透明
      const x = i % w;
      if (x < 2) {
        frame0[i * 4] = 255;
        frame0[i * 4 + 1] = 40;
        frame0[i * 4 + 2] = 40;
        frame0[i * 4 + 3] = 255;
      }
      // frame1: 右半分を青、左半分を透明
      if (x >= 2) {
        frame1[i * 4] = 30;
        frame1[i * 4 + 1] = 120;
        frame1[i * 4 + 2] = 255;
        frame1[i * 4 + 3] = 255;
      }
    }
    const gifBytes = encodeGif({
      width: w,
      height: h,
      frames: [frame0, frame1],
      delayCs: 5,
      frameDelaysCs: [5, 10],
      repeat: true,
      background: null,
    });
    const decoded = decodeGif(gifBytes);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(decoded.frames).toHaveLength(2);
    expect(decoded.delaysMs).toEqual([50, 100]);
    expect(decoded.loop).toBe(true);
    // frame 0 左上は赤不透明、右上は透明
    expect(decoded.frames[0]![0]).toBeGreaterThan(200);
    expect(decoded.frames[0]![3]).toBe(255);
    expect(decoded.frames[0]![3 * 4 + 3]).toBe(0);
    // frame 1 左上は透明、右上は青不透明
    expect(decoded.frames[1]![3]).toBe(0);
    expect(decoded.frames[1]![3 * 4 + 2]).toBeGreaterThan(200);
    expect(decoded.frames[1]![3 * 4 + 3]).toBe(255);
  });

  it("parseBudgetText & evaluateBudget: 予算指定の解析と超過検出", () => {
    const spec = parseBudgetText("max-texture=512,max-vram=1MB,max-kb=100,max-frames=16,max-fill=4");
    expect(spec).toEqual({
      maxTextureSize: 512,
      maxVramMb: 1,
      maxFileKb: 100,
      maxFrames: 16,
      maxFillRate: 4,
    });
    const okReport = evaluateBudget(
      [{ name: "a", sheetWidth: 256, sheetHeight: 256, fileBytes: 40_000, frames: 8, avgCoverage: 0.25 }],
      spec,
    );
    expect(okReport.violations).toEqual([]);

    const badReport = evaluateBudget(
      [{ name: "heavy", sheetWidth: 1024, sheetHeight: 1024, fileBytes: 250_000, frames: 24, avgCoverage: 0.5 }],
      spec,
    );
    const metrics = badReport.violations.map((v) => v.metric);
    expect(metrics).toContain("maxTextureSize");
    expect(metrics).toContain("maxVramMb");
    expect(metrics).toContain("maxFileKb");
    expect(metrics).toContain("maxFrames");
    expect(metrics).toContain("maxFillRate");
  });

  it("decodeGif / encodeAnimatedWebp: 壊れた入力・範囲外サイズを安全に拒否する", () => {
    // 0×0 サイズの GIF
    const zeroDimGif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0x3b]);
    expect(() => decodeGif(zeroDimGif)).toThrow();
    // 途中で切れた GCT の GIF
    const truncGctGif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 4, 0, 4, 0, 0x87, 0, 0]);
    expect(() => decodeGif(truncGctGif)).toThrow();
    // ALPH チャンクのみで VP8/VP8L のない WebP
    const alphOnly = new Uint8Array(24);
    alphOnly.set([0x52, 0x49, 0x46, 0x46, 16, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
    alphOnly.set([0x41, 0x4c, 0x50, 0x48, 4, 0, 0, 0, 0, 0, 0, 0], 12);
    expect(() => encodeAnimatedWebp([alphOnly], 4, 4, [50], true)).toThrow();
    // 範囲外サイズ
    const valid = makeMinimalVp8lWebp([0x2f, 0x03, 0x00, 0x00, 0x10]);
    expect(() => encodeAnimatedWebp([valid], 0, 4, [50], true)).toThrow();
  });
});
