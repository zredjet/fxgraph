import { describe, expect, it } from "vitest";
import { extrudeRectPixels, frameTrimBox, packAtlasPages, packAtlasRects, packTrimmedSheet, sheetCell, sheetLayout } from "../src/index";

function makeFrame(width: number, height: number, rect: [number, number, number, number] | null, rgba: readonly [number, number, number, number] = [255, 200, 100, 255]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  if (rect) {
    for (let y = rect[1]; y < rect[3]; y++) {
      for (let x = rect[0]; x < rect[2]; x++) {
        const i = (y * width + x) * 4;
        data[i] = rgba[0];
        data[i + 1] = rgba[1];
        data[i + 2] = rgba[2];
        data[i + 3] = rgba[3];
      }
    }
  }
  return data;
}

describe("frameTrimBox", () => {
  it("通常はアルファが 0 より大きい画素の最小矩形を返す", () => {
    const data = makeFrame(16, 16, [3, 4, 10, 12], [200, 100, 50, 1]);
    expect(frameTrimBox(data, 16, 16, false)).toEqual([3, 4, 10, 12]);
  });

  it("空のフレームは 0 サイズにならず [0, 0, 1, 1] を返す", () => {
    const empty = makeFrame(16, 16, null);
    expect(frameTrimBox(empty, 16, 16, false)).toEqual([0, 0, 1, 1]);
  });

  it("additive: true のときは不透明黒（RGB=0, A=255）を余白として切り詰める", () => {
    const data = new Uint8Array(16 * 16 * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    for (let y = 5; y < 9; y++) {
      for (let x = 2; x < 7; x++) data[(y * 16 + x) * 4] = 180;
    }
    expect(frameTrimBox(data, 16, 16, true)).toEqual([2, 5, 7, 9]);
  });
});

describe("packTrimmedSheet", () => {
  const boxes: [number, number, number, number][] = [
    [10, 10, 30, 30], // 20×20
    [2, 4, 52, 64], // 50×60
    [0, 0, 1, 1], // 1×1（空）
    [8, 12, 48, 52], // 40×40
    [16, 20, 46, 56], // 30×36
  ];

  it("自動棚詰め（columns: 0）は決定的に重なりなく収まり、フレーム順の rects と sourceRects を返す", () => {
    const a = packTrimmedSheet(boxes, 64, 64, { padding: 2, margin: 4, scale: 2 });
    const b = packTrimmedSheet(boxes, 64, 64, { padding: 2, margin: 4, scale: 2 });
    expect(a).toEqual(b);
    expect(a.cellWidth).toBe(128);
    expect(a.cellHeight).toBe(128);
    expect(a.rects).toHaveLength(boxes.length);
    expect(a.sourceRects).toEqual([
      [20, 20, 40, 40],
      [4, 8, 100, 120],
      [0, 0, 2, 2],
      [16, 24, 80, 80],
      [32, 40, 60, 72],
    ]);
    // すべてシート内に収まり、互いに重ならない。
    for (let i = 0; i < a.rects.length; i++) {
      const [x, y, w, h] = a.rects[i]!;
      expect(x).toBeGreaterThanOrEqual(4);
      expect(y).toBeGreaterThanOrEqual(4);
      expect(x + w).toBeLessThanOrEqual(a.width - 4);
      expect(y + h).toBeLessThanOrEqual(a.height - 4);
      expect([w, h]).toEqual([a.sourceRects[i]![2], a.sourceRects[i]![3]]);
      for (let j = i + 1; j < a.rects.length; j++) {
        const [bx, by, bw, bh] = a.rects[j]!;
        const overlap = x < bx + bw && x + w > bx && y < by + bh && y + h > by;
        expect(overlap).toBe(false);
      }
    }
  });

  it("columns 指定時はフレーム順で列数ごとに並べ、powerOfTwo で 2 のべき乗へ切り上げる", () => {
    const packed = packTrimmedSheet(boxes, 64, 64, { columns: 2, padding: 1, margin: 2, powerOfTwo: true });
    expect(packed.columns).toBe(2);
    expect(packed.rows).toBe(3);
    // 1 行目: フレーム 0（20×20）とフレーム 1（50×60）。
    expect(packed.rects[0]).toEqual([2, 2, 20, 20]);
    expect(packed.rects[1]).toEqual([2 + 20 + 1, 2, 50, 60]);
    // 2 行目: y = 2 + 60 + 1 = 63。
    expect(packed.rects[2]).toEqual([2, 63, 1, 1]);
    expect(packed.rects[3]).toEqual([2 + 1 + 1, 63, 40, 40]);
    // 幅と高さは 2 のべき乗。
    expect(packed.width & (packed.width - 1)).toBe(0);
    expect(packed.height & (packed.height - 1)).toBe(0);
  });
});

describe("packAtlasRects（Wave 9）", () => {
  it("異なるサイズの矩形群を決定的に重なりなく棚詰めし、powerOfTwo で 2 のべき乗へ切り上げる", () => {
    const sizes: [number, number][] = [
      [128, 64],
      [32, 32],
      [64, 96],
      [48, 48],
      [16, 16],
      [96, 64],
    ];
    const a = packAtlasRects(sizes, { padding: 2, margin: 4 });
    const b = packAtlasRects(sizes, { padding: 2, margin: 4 });
    expect(a).toEqual(b);
    expect(a.rects).toHaveLength(sizes.length);
    for (let i = 0; i < a.rects.length; i++) {
      const [x, y, w, h] = a.rects[i]!;
      expect([w, h]).toEqual(sizes[i]);
      expect(x).toBeGreaterThanOrEqual(4);
      expect(y).toBeGreaterThanOrEqual(4);
      expect(x + w).toBeLessThanOrEqual(a.width - 4);
      expect(y + h).toBeLessThanOrEqual(a.height - 4);
      for (let j = i + 1; j < a.rects.length; j++) {
        const [bx, by, bw, bh] = a.rects[j]!;
        expect(x < bx + bw + 2 && x + w + 2 > bx && y < by + bh + 2 && y + h + 2 > by).toBe(false);
      }
    }

    const pot = packAtlasRects(sizes, { padding: 1, margin: 0, powerOfTwo: true });
    expect(pot.width & (pot.width - 1)).toBe(0);
    expect(pot.height & (pot.height - 1)).toBe(0);
    expect(pot.width).toBeGreaterThanOrEqual(a.width - 8);
  });

  it("空配列でも壊れず最小サイズを返す", () => {
    expect(packAtlasRects([], { margin: 2 })).toEqual({ width: 4, height: 4, rects: [] });
    expect(packAtlasRects([], { margin: 0, powerOfTwo: true })).toEqual({ width: 1, height: 1, rects: [] });
  });
});

describe("packAtlasPages（Wave 11）", () => {
  it("maxSize に収まらない矩形群を複数ページへ決定的に分割し、各ページ内で重なりがない", () => {
    const sizes: [number, number][] = Array.from({ length: 12 }, () => [128, 128]);
    const a = packAtlasPages(sizes, { maxSize: 256, padding: 0, margin: 0 })!;
    const b = packAtlasPages(sizes, { maxSize: 256, padding: 0, margin: 0 })!;
    expect(a).not.toBeNull();
    expect(a).toEqual(b);
    expect(a.pages.length).toBe(3);
    const seen = new Set<number>();
    for (const page of a.pages) {
      expect(page.width).toBeLessThanOrEqual(256);
      expect(page.height).toBeLessThanOrEqual(256);
      for (let i = 0; i < page.placements.length; i++) {
        const pi = page.placements[i]!;
        seen.add(pi.index);
        for (let j = i + 1; j < page.placements.length; j++) {
          const pj = page.placements[j]!;
          const [x, y, w, h] = pi.rect;
          const [bx, by, bw, bh] = pj.rect;
          expect(x < bx + bw && x + w > bx && y < by + bh && y + h > by).toBe(false);
        }
      }
    }
    expect(seen.size).toBe(12);
  });

  it("1 ページに収まる場合は pages.length === 1 を返す", () => {
    const res = packAtlasPages([[64, 64], [64, 64]], { maxSize: 512, padding: 2 })!;
    expect(res.pages.length).toBe(1);
    expect(res.pages[0]!.placements).toHaveLength(2);
  });
});

describe("Wave 14: extrude（エッジ押し出し）と MaxRects パッキング", () => {
  it("extrudeRectPixels: 四辺と四隅に端ピクセルを複製し内部は変更しない", () => {
    // 8×8 シートの中央 [2, 2, 4, 4] に色違いの四隅・四辺を持つ小矩形を配置し、extrude=2 を適用。
    const sheet = new Uint8Array(8 * 8 * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
      const i = (y * 8 + x) * 4;
      sheet[i] = r;
      sheet[i + 1] = g;
      sheet[i + 2] = b;
      sheet[i + 3] = a;
    };
    const getPx = (x: number, y: number): [number, number, number, number] => {
      const i = (y * 8 + x) * 4;
      return [sheet[i]!, sheet[i + 1]!, sheet[i + 2]!, sheet[i + 3]!];
    };
    for (let y = 2; y < 6; y++) {
      for (let x = 2; x < 6; x++) {
        setPx(x, y, x * 30, y * 40, 128, 255);
      }
    }
    extrudeRectPixels(sheet, 8, 8, 2, 2, 4, 4, 2);
    // 左上角 (0,0) は (2,2) と一致、右下角 (7,7) は (5,5) と一致。
    expect(getPx(0, 0)).toEqual(getPx(2, 2));
    expect(getPx(7, 7)).toEqual(getPx(5, 5));
    // 上辺 (3,0) は (3,2) と一致、左辺 (1,4) は (2,4) と一致。
    expect(getPx(3, 0)).toEqual(getPx(3, 2));
    expect(getPx(1, 4)).toEqual(getPx(2, 4));
    // 内部 (3,3) は元のまま。
    expect(getPx(3, 3)).toEqual([90, 120, 128, 255]);
  });

  it("sheetLayout / sheetCell: extrude 指定時に押し出し分だけセル間隔と位置が確保される", () => {
    const layout = sheetLayout(4, 16, 16, { columns: 2, padding: 2, margin: 1, extrude: 2 });
    expect(layout.extrude).toBe(2);
    // 各スロットは 16 + 4 = 20。2 列: margin(2) + 2*20 + padding(2) = 44。
    expect(layout.width).toBe(44);
    expect(layout.height).toBe(44);
    expect(sheetCell(layout, 0)).toEqual([3, 3]);
    expect(sheetCell(layout, 1)).toEqual([25, 3]);
  });

  it("packAtlasRects / packAtlasPages (maxrects): 決定的・重なりゼロ・extrude 考慮・shelf 以下の面積", () => {
    const sizes: [number, number][] = [
      [120, 40],
      [40, 110],
      [64, 64],
      [32, 80],
      [80, 32],
      [48, 48],
      [24, 96],
      [56, 40],
      [36, 36],
      [72, 28],
    ];
    const shelf = packAtlasRects(sizes, { padding: 2, margin: 2, extrude: 1, packer: "shelf" });
    const mrA = packAtlasRects(sizes, { padding: 2, margin: 2, extrude: 1, packer: "maxrects" });
    const mrB = packAtlasRects(sizes, { padding: 2, margin: 2, extrude: 1, packer: "maxrects" });
    expect(mrA).toEqual(mrB);
    expect(mrA.rects).toHaveLength(sizes.length);
    // 重なり（extrude=1 と padding=2 の分離距離 2*1 + 2 = 4px）を検査。
    for (let i = 0; i < mrA.rects.length; i++) {
      const [x, y, w, h] = mrA.rects[i]!;
      expect([w, h]).toEqual(sizes[i]);
      expect(x).toBeGreaterThanOrEqual(3);
      expect(y).toBeGreaterThanOrEqual(3);
      expect(x + w).toBeLessThanOrEqual(mrA.width - 3);
      expect(y + h).toBeLessThanOrEqual(mrA.height - 3);
      for (let j = i + 1; j < mrA.rects.length; j++) {
        const [bx, by, bw, bh] = mrA.rects[j]!;
        expect(x < bx + bw + 4 && x + w + 4 > bx && y < by + bh + 4 && y + h + 4 > by).toBe(false);
      }
    }
    expect(mrA.width * mrA.height).toBeLessThanOrEqual(shelf.width * shelf.height);

    // マルチページ MaxRects。
    const pages = packAtlasPages(sizes, { maxSize: 160, padding: 2, margin: 2, extrude: 1, packer: "maxrects" })!;
    expect(pages).not.toBeNull();
    expect(pages.pages.length).toBeGreaterThanOrEqual(2);
    const seen = new Set<number>();
    for (const p of pages.pages) {
      expect(p.width).toBeLessThanOrEqual(160);
      expect(p.height).toBeLessThanOrEqual(160);
      for (const pl of p.placements) seen.add(pl.index);
    }
    expect(seen.size).toBe(sizes.length);

    // packTrimmedSheet with maxrects + extrude。
    const frames = [
      makeFrame(32, 32, [4, 4, 24, 16]),
      makeFrame(32, 32, [8, 2, 18, 28]),
      makeFrame(32, 32, [2, 10, 26, 22]),
    ];
    const boxes = frames.map((f) => frameTrimBox(f, 32, 32));
    const trimmed = packTrimmedSheet(boxes, 32, 32, { padding: 2, margin: 2, extrude: 2, packer: "maxrects" });
    expect(trimmed.extrude).toBe(2);
    expect(trimmed.rects).toHaveLength(3);
    for (const rect of trimmed.rects) {
      expect(rect[0]).toBeGreaterThanOrEqual(4);
      expect(rect[1]).toBeGreaterThanOrEqual(4);
    }
  });
});
