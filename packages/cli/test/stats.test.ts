import { describe, expect, it } from "vitest";
import { formatFrameRanges } from "../src/format";
import { formatStatsJson, frameDifference, frameStats, loopSeam, renderWarnings, type FrameStats } from "../src/stats";

/** 10×10 の透明な画像に、矩形を 1 つ描く。 */
function frameWith(rect: [number, number, number, number] | null, alpha = 255): Uint8Array {
  const data = new Uint8Array(10 * 10 * 4);
  if (rect) {
    for (let y = rect[1]; y < rect[3]; y++) {
      for (let x = rect[0]; x < rect[2]; x++) data[(y * 10 + x) * 4 + 3] = alpha;
    }
  }
  return data;
}

function stat(frame: number, coverage: number, touchesEdge = false, white = 0): FrameStats {
  return { frame, coverage, solid: coverage, white, bbox: coverage > 0 ? [0, 0, 1, 1] : null, maxAlpha: coverage > 0 ? 1 : 0, touchesEdge };
}

describe("frameStats", () => {
  it("coverage、bbox、maxAlpha を求める。bbox の x1、y1 は含まない", () => {
    expect(frameStats(3, frameWith([2, 3, 6, 5], 128), 10, 10)).toEqual({
      frame: 3,
      coverage: 0.08,
      solid: 0.08,
      white: 0,
      bbox: [2, 3, 6, 5],
      maxAlpha: 0.502,
      touchesEdge: false,
    });
  });

  it("何もなければ bbox は null", () => {
    expect(frameStats(0, frameWith(null), 10, 10)).toEqual({ frame: 0, coverage: 0, solid: 0, white: 0, bbox: null, maxAlpha: 0, touchesEdge: false });
  });

  it("solid はアルファ 0.5 以上の画素、white はそのうち RGB がどれも 250 以上の画素の割合", () => {
    const data = new Uint8Array(10 * 10 * 4);
    data.set([255, 255, 255, 255], 0); // 白く飛んだ画素
    data.set([250, 250, 250, 128], 4); // 白く飛んだ画素（アルファがちょうど 0.5）
    data.set([255, 255, 249, 255], 8); // 青が足りない
    data.set([255, 255, 255, 127], 12); // 薄い
    expect(frameStats(0, data, 10, 10)).toMatchObject({ coverage: 0.04, solid: 0.03, white: 0.02 });
  });

  it.each([
    ["左", [0, 4, 2, 6]],
    ["上", [4, 0, 6, 2]],
    ["右", [8, 4, 10, 6]],
    ["下", [4, 8, 6, 10]],
  ] as const)("%s端に達していれば touchesEdge", (_name, rect) => {
    expect(frameStats(0, frameWith([...rect]), 10, 10).touchesEdge).toBe(true);
  });

  it("端の画素がごく薄い（アルファ 0.05 未満）なら、達しているとは見なさない", () => {
    expect(frameStats(0, frameWith([0, 0, 10, 10], 12), 10, 10)).toMatchObject({ coverage: 1, touchesEdge: false });
    expect(frameStats(0, frameWith([0, 0, 10, 10], 13), 10, 10).touchesEdge).toBe(true);
  });
});

describe("renderWarnings", () => {
  it("問題がなければ警告なし", () => {
    expect(renderWarnings([stat(0, 0.1), stat(1, 0.3), stat(2, 0)], false)).toEqual([]);
  });

  it("W_EMPTY: 全フレームが空", () => {
    expect(renderWarnings([stat(0, 0), stat(1, 0)], false).map((warning) => warning.code)).toEqual(["W_EMPTY"]);
  });

  it("W_CLIPPED: 端に達したフレームを、連続する範囲にまとめて示す", () => {
    const stats = [stat(0, 0.1), stat(1, 0.2, true), stat(2, 0.2, true), stat(3, 0.2, true), stat(4, 0.1), stat(5, 0.1, true), stat(6, 0)];
    const warning = renderWarnings(stats, false).find((candidate) => candidate.code === "W_CLIPPED")!;
    expect(warning.frames).toEqual([1, 2, 3, 5]);
    expect(warning.message).toContain("フレーム 1〜3、5 で");
  });

  it("W_ENDS_VISIBLE: loop が false で、最終フレームの coverage が最大値の 20% を超える", () => {
    expect(renderWarnings([stat(0, 0.5), stat(1, 0.11)], false).map((warning) => warning.code)).toEqual(["W_ENDS_VISIBLE"]);
    expect(renderWarnings([stat(0, 0.5), stat(1, 0.1)], false)).toEqual([]);
  });

  it("W_BLOWN_OUT: 見えるフレームの 3 分の 1 を超えて、8 割以上が白く飛んでいる", () => {
    const blown = (frame: number): FrameStats => stat(frame, 0.2, false, 0.18);
    const fine = (frame: number): FrameStats => stat(frame, 0.2, false, 0.1);
    const warning = renderWarnings([blown(0), blown(1), fine(2), fine(3), stat(4, 0)], false).find((candidate) => candidate.code === "W_BLOWN_OUT")!;
    expect(warning.frames).toEqual([0, 1]);
    expect(warning.hint).toContain("filter.glow");
    // 最初の閃光だけ（見える 4 フレームのうち 1 フレーム）なら出さない。
    expect(renderWarnings([blown(0), fine(1), fine(2), fine(3), stat(4, 0)], false)).toEqual([]);
    // 小さすぎる絵（1% 未満）は数えない。
    expect(renderWarnings([stat(0, 0.005, false, 0.005), stat(1, 0)], false)).toEqual([]);
  });

  it("W_LOOP_SEAM: ループの継ぎ目の変化が、ふつうの変化の 2 倍を超える", () => {
    const stats = [stat(0, 0.1), stat(1, 0.1), stat(2, 0.1)];
    const warning = renderWarnings(stats, true, { seam: 12, typical: 4 }).find((candidate) => candidate.code === "W_LOOP_SEAM")!;
    expect(warning.message).toContain("変化（12）が、隣り合うフレームのふつうの変化（4）の 3 倍");
    expect(warning.frames).toEqual([2, 0]);
    // 同じくらいなら出さない。loop が false でも出さない。ほぼ動かない絵の、わずかな差にも出さない。
    expect(renderWarnings(stats, true, { seam: 5, typical: 4 })).toEqual([]);
    expect(renderWarnings(stats, false, { seam: 12, typical: 4 }).map((candidate) => candidate.code)).not.toContain("W_LOOP_SEAM");
    expect(renderWarnings(stats, true, { seam: 0.4, typical: 0.1 })).toEqual([]);
  });

  it("W_ENDS_VISIBLE: loop が true なら出さない", () => {
    expect(renderWarnings([stat(0, 0.5), stat(1, 0.5)], true)).toEqual([]);
  });
});

describe("loopSeam", () => {
  it("フレームの違いは、プリマルチプライドにした差の平均（階調）", () => {
    expect(frameDifference(frameWith([0, 0, 10, 10]), frameWith(null))).toBe(255);
    expect(frameDifference(frameWith([0, 0, 5, 10]), frameWith(null))).toBe(127.5);
    expect(frameDifference(frameWith([0, 0, 5, 10]), frameWith([0, 0, 5, 10]))).toBe(0);
  });

  it("最後→最初の変化と、隣り合うフレームの変化の中央値を返す", () => {
    // 矩形が 1 列ずつ広がる。隣り合うフレームの差は 10 画素ぶん。最後から最初へは、30 画素ぶん戻る。
    const frames = [1, 2, 3, 4].map((width) => frameWith([0, 0, width, 10]));
    expect(loopSeam(frames)).toEqual({ seam: 76.5, typical: 25.5 });
    // 行って戻る動きなら、継ぎ目もふつうの変化と同じ。
    const back = [1, 2, 3, 2].map((width) => frameWith([0, 0, width, 10]));
    expect(loopSeam(back)).toEqual({ seam: 25.5, typical: 25.5 });
    expect(loopSeam(frames.slice(0, 2))).toBeNull();
  });
});

describe("formatStatsJson", () => {
  it("JSON として読め、SPEC 11 章の形になる", () => {
    const stats = [frameStats(0, frameWith([2, 3, 6, 5]), 10, 10), frameStats(1, frameWith(null), 10, 10)];
    const warnings = [{ code: "W_CLIPPED", message: "テスト", frames: [0] }];
    const text = formatStatsJson(stats, warnings);
    expect(JSON.parse(text)).toEqual({ frames: stats, warnings });
    expect(text.endsWith("}\n")).toBe(true);
    // フレーム 1 つが 1 行。
    expect(text.split("\n").filter((line) => line.includes('"frame":'))).toHaveLength(2);
  });

  it("警告がなければ空の配列", () => {
    expect(JSON.parse(formatStatsJson([], []))).toEqual({ frames: [], warnings: [] });
  });

  it("ループ素材なら、継ぎ目の変化も入る", () => {
    expect(JSON.parse(formatStatsJson([], [], { seam: 3.5, typical: 3.1 }))).toEqual({ frames: [], loopSeam: { seam: 3.5, typical: 3.1 }, warnings: [] });
  });
});

describe("formatFrameRanges", () => {
  it("連続する番号をまとめる", () => {
    expect(formatFrameRanges([9, 10, 11, 12])).toBe("9〜12");
    expect(formatFrameRanges([0, 2, 3, 7])).toBe("0、2〜3、7");
    expect(formatFrameRanges([5])).toBe("5");
  });
});
