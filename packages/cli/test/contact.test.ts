import { sheetCell, sheetLayout } from "@fxgraph/core";
import { describe, expect, it } from "vitest";
import { buildSilhouette, composeContactSheet, composeSheet, contactLayout, premultiplyFrame, scaleFrame } from "../src/contact";

function solid(width: number, height: number, rgba: [number, number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4);
  return data;
}

function pixel(image: { width: number; data: Uint8Array }, x: number, y: number): number[] {
  return [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
}

describe("sheetLayout", () => {
  it("columns が 0 なら、フレーム数の平方根の切り上げ", () => {
    expect(sheetLayout(16, 128, 128)).toMatchObject({ columns: 4, rows: 4, width: 512, height: 512, cellWidth: 128, cellHeight: 128 });
    expect(sheetLayout(10, 32, 16)).toMatchObject({ columns: 4, rows: 3, width: 128, height: 48 });
    expect(sheetLayout(1, 32, 32)).toMatchObject({ columns: 1, rows: 1, width: 32, height: 32 });
  });

  it("余白はフレームの間だけ。外周には付かない", () => {
    expect(sheetLayout(12, 96, 96, { columns: 6, padding: 2 })).toMatchObject({ columns: 6, rows: 2, width: 586, height: 194 });
  });

  it("フレーム数より多い列数は切り詰める", () => {
    expect(sheetLayout(3, 10, 10, { columns: 8 })).toMatchObject({ columns: 3, rows: 1, width: 30, height: 10 });
  });

  it("margin は外周に付く。scale はフレームだけを拡大し、余白は拡大しない", () => {
    const layout = sheetLayout(4, 10, 8, { columns: 2, padding: 1, margin: 3, scale: 2 });
    expect(layout).toMatchObject({ columns: 2, rows: 2, cellWidth: 20, cellHeight: 16, width: 3 + 20 + 1 + 20 + 3, height: 3 + 16 + 1 + 16 + 3 });
    expect([0, 1, 2, 3].map((index) => sheetCell(layout, index))).toEqual([[3, 3], [24, 3], [3, 20], [24, 20]]);
  });

  it("powerOfTwo は、幅と高さをそれぞれ 2 のべき乗に切り上げる", () => {
    expect(sheetLayout(5, 48, 48, { powerOfTwo: true })).toMatchObject({ columns: 3, rows: 2, width: 256, height: 128 });
    expect(sheetLayout(4, 64, 64, { powerOfTwo: true })).toMatchObject({ width: 128, height: 128 });
  });
});

describe("composeSheet", () => {
  it("左から右、上から下へ並べる。空いたコマと余白は透明", () => {
    const frames = [solid(2, 2, [255, 0, 0, 255]), solid(2, 2, [0, 255, 0, 255]), solid(2, 2, [0, 0, 255, 255])];
    const layout = sheetLayout(3, 2, 2, { columns: 2, padding: 1 });
    const sheet = composeSheet(frames, 2, 2, layout);
    expect([sheet.width, sheet.height]).toEqual([5, 5]);
    expect(pixel(sheet, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(sheet, 2, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(sheet, 3, 1)).toEqual([0, 255, 0, 255]);
    expect(pixel(sheet, 1, 2)).toEqual([0, 0, 0, 0]);
    expect(pixel(sheet, 1, 4)).toEqual([0, 0, 255, 255]);
    expect(pixel(sheet, 4, 4)).toEqual([0, 0, 0, 0]);
  });

  it("scale で拡大し、margin の分だけずらして置く。premultiplied で色にアルファを掛ける", () => {
    const frames = [solid(1, 1, [200, 100, 50, 128])];
    const layout = sheetLayout(1, 1, 1, { margin: 1, scale: 2 });
    const sheet = composeSheet(frames, 1, 1, layout, true);
    expect([sheet.width, sheet.height]).toEqual([4, 4]);
    expect(pixel(sheet, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(sheet, 1, 1)).toEqual([100, 50, 25, 128]);
    expect(pixel(sheet, 2, 2)).toEqual([100, 50, 25, 128]);
    expect(pixel(sheet, 3, 3)).toEqual([0, 0, 0, 0]);
  });
});

describe("scaleFrame、premultiplyFrame", () => {
  it("最近傍で整数倍に拡大する", () => {
    const frame = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]); // 2×1
    const scaled = scaleFrame(frame, 2, 1, 2);
    expect([...scaled]).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 7, 8, 5, 6, 7, 8, 1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 7, 8, 5, 6, 7, 8]);
    expect(scaleFrame(frame, 2, 1, 1)).toBe(frame);
  });

  it("色にアルファを掛ける。アルファはそのまま", () => {
    expect([...premultiplyFrame(new Uint8Array([255, 128, 0, 255, 255, 128, 0, 51, 9, 9, 9, 0]))]).toEqual([255, 128, 0, 255, 51, 26, 0, 51, 0, 0, 0, 0]);
  });
});

describe("contactLayout", () => {
  it("既定の拡大率は、長辺が 1568px 以下に収まる最大の整数", () => {
    expect(contactLayout(16, 128, 128)).toEqual({ columns: 4, rows: 4, scale: 3, width: 1556, height: 1556 });
    expect(contactLayout(12, 96, 96)).toMatchObject({ columns: 4, rows: 3, scale: 4, width: 1556 });
    expect(contactLayout(1, 64, 64)).toMatchObject({ scale: 24, width: 1544 });
  });

  it("収まらないほど大きくても、1 倍より小さくはしない", () => {
    expect(contactLayout(4, 2048, 2048)).toMatchObject({ columns: 2, rows: 2, scale: 1 });
  });

  it("拡大率を指定できる", () => {
    expect(contactLayout(16, 128, 128, 1)).toMatchObject({ scale: 1, width: 4 * 128 + 3 * 4 + 8 });
  });
});

describe("composeContactSheet", () => {
  it("不透明な画像を返す。コマは最近傍で拡大される", () => {
    const frames = [solid(16, 16, [255, 0, 0, 255]), solid(16, 16, [0, 0, 255, 255])];
    const contact = composeContactSheet(frames, 16, 16, { scale: 4 });
    expect([contact.width, contact.height]).toEqual([8 + 2 * 64 + 4, 8 + 64]);
    for (let i = 3; i < contact.data.length; i += 4) expect(contact.data[i]).toBe(255);
    // 1 コマ目の右下と、2 コマ目の右下。
    expect(pixel(contact, 4 + 63, 4 + 63)).toEqual([255, 0, 0, 255]);
    expect(pixel(contact, 4 + 64 + 4 + 63, 4 + 63)).toEqual([0, 0, 255, 255]);
  });

  it("半透明の画素は背景に重ねる。背景色を指定できる", () => {
    const contact = composeContactSheet([solid(8, 8, [255, 255, 255, 51])], 8, 8, { scale: 2, background: [0, 100, 200] });
    // 255 * 0.2 + 背景 * 0.8
    expect(pixel(contact, 4 + 15, 4 + 15)).toEqual([51, 131, 211, 255]);
  });

  it("既定の背景は市松模様", () => {
    const contact = composeContactSheet([solid(16, 16, [0, 0, 0, 0])], 16, 16, { scale: 1 });
    expect(pixel(contact, 4 + 15, 4 + 15)).not.toEqual(pixel(contact, 4 + 15, 4 + 7));
  });

  it("各コマの左上にフレーム番号を描く", () => {
    const frames = Array.from({ length: 11 }, () => solid(32, 32, [0, 0, 0, 0]));
    const contact = composeContactSheet(frames, 32, 32, { scale: 4 });
    const white = (frameIndex: number): number => {
      const left = 4 + (frameIndex % 4) * (128 + 4);
      const top = 4 + Math.floor(frameIndex / 4) * (128 + 4);
      let count = 0;
      for (let y = 0; y < 20; y++) {
        for (let x = 0; x < 40; x++) if (pixel(contact, left + x, top + y).join() === "255,255,255,255") count++;
      }
      return count;
    };
    // 「1」は 5×7 のうち 10 画素、「0」は 19 画素。2 倍に拡大されるので、それぞれ 4 倍。
    expect(white(1)).toBe(10 * 4);
    expect(white(0)).toBe(19 * 4);
    expect(white(10)).toBe((10 + 19) * 4);
  });

  it("同じ入力からは同じ画像ができる", () => {
    const frames = [solid(8, 8, [10, 20, 30, 40])];
    expect(Buffer.from(composeContactSheet(frames, 8, 8).data).equals(Buffer.from(composeContactSheet(frames, 8, 8).data))).toBe(true);
  });

  it("2 層と参照キャラは 背景 → 奥(back) → 参照キャラ(ref) → 手前(front) の順に重ねる", () => {
    // 1 コマ 8×8、背景黒、奥は赤(不透明)、参照キャラは緑(半透明 50%)、手前は青(半透明 50%)。
    // 期待値（おおよそ）: back=[255,0,0] → ref over back=[128,128,0] → front over that=[64,64,128]。
    const back = [solid(8, 8, [255, 0, 0, 255])];
    const ref = { width: 8, height: 8, data: solid(8, 8, [0, 255, 0, 128]) };
    const front = [solid(8, 8, [0, 0, 255, 128])];
    const contact = composeContactSheet(front, 8, 8, { scale: 2, background: [0, 0, 0], backFrames: back, ref });
    const [r, g, b, a] = pixel(contact, 4 + 15, 4 + 15);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(55);
    expect(r).toBeLessThan(75);
    expect(g).toBeGreaterThan(55);
    expect(g).toBeLessThan(75);
    expect(b).toBeGreaterThan(120);
    expect(b).toBeLessThan(136);
  });
});

describe("buildSilhouette", () => {
  it("同じサイズから同じ人型シルエットを作る。中央に不透明画素があり、外周は透明", () => {
    const a = buildSilhouette(64, 64);
    const b = buildSilhouette(64, 64);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    // 左上隅は透明、胴体中央（32, 32）と頭（32, 20）は不透明。
    expect(a.data[3]).toBe(0);
    expect(a.data[(32 * 64 + 32) * 4 + 3]).toBeGreaterThan(200);
    expect(a.data[(20 * 64 + 32) * 4 + 3]).toBeGreaterThan(200);
  });
});
