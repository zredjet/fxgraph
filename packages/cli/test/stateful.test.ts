// 状態を持つノードの描画（SPEC 14.2）。CLI と同じレンダラを、ヘッドレス Chromium で動かす。
//
// 状態を持つノード（particle.simulate、filter.trail）は、前のフレームの結果から、今のフレームを作る。
// それでも、あるフレームの絵は、グラフとフレーム番号だけで決まる（どの順に描いても同じ）ことを確かめる。

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileGraph, registry, traceGuides, type JsonValue } from "@fxgraph/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RenderSession } from "../src/browser";
import { root, runCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-stateful-"));
let session: RenderSession;
beforeAll(async () => {
  session = await RenderSession.launch();
});
afterAll(async () => {
  await session.close();
  rmSync(temp, { recursive: true, force: true });
});

function example(name: string): JsonValue {
  return JSON.parse(readFileSync(join(root, "examples", `${name}.fx.json`), "utf8")) as JsonValue;
}

/** グラフを開き直して（状態を捨てて）、order の順にフレームを描く。 */
async function render(graph: JsonValue, order: readonly number[], node?: string): Promise<Uint8Array[]> {
  await session.open(graph, node !== undefined ? { node } : {});
  const frames: Uint8Array[] = [];
  for (const frame of order) frames.push(await session.renderFrame(frame));
  return frames;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

/** 画素 (x, y) のアルファ。 */
function alphaAt(pixels: Uint8Array, width: number, x: number, y: number): number {
  return pixels[(y * width + x) * 4 + 3]!;
}

describe.each([
  ["sparks", 20],
  ["trail", 32],
  ["smoke", 24],
])("examples/%s.fx.json（状態を持つノードを使う）", (name, frameCount) => {
  const graph = example(name);
  const all = Array.from({ length: frameCount }, (_, frame) => frame);
  let sequential: Uint8Array[];

  beforeAll(async () => {
    sequential = await render(graph, all);
  });

  it("順に描いた絵は、開き直して描いても、バイト単位で一致する", async () => {
    const again = await render(graph, all);
    again.forEach((frame, i) => expect(same(frame, sequential[i]!), `フレーム ${i}`).toBe(true));
  });

  it("途中のフレームだけを描いても、順に描いたときと同じ絵になる", async () => {
    const middle = Math.floor(frameCount / 2);
    for (const frame of [frameCount - 1, middle, 0]) {
      const [alone] = await render(graph, [frame]);
      expect(same(alone!, sequential[frame]!), `フレーム ${frame}`).toBe(true);
    }
  });

  it("同じフレームを続けて描いても、戻っても、飛ばしても、同じ絵になる", async () => {
    const order = [3, 3, 4, 4, 2, 9, 10, 10, 0, 1, 1, frameCount - 1, 0];
    const frames = await render(graph, order);
    order.forEach((frame, i) => expect(same(frames[i]!, sequential[frame]!), `${i} 番目（フレーム ${frame}）`).toBe(true));
  });

  it("絵が、フレームごとに変わる（前のフレームのままではない）", () => {
    expect(same(sequential[2]!, sequential[3]!)).toBe(false);
    expect(same(sequential[3]!, sequential[4]!)).toBe(false);
  });
});

describe("ループ素材の継ぎ目", () => {
  it("先頭のフレームの前に空回しするので、先頭のフレームから粒が出ている", async () => {
    const [first] = await render(example("smoke"), [0]);
    let covered = 0;
    for (let i = 3; i < first!.length; i += 4) if (first![i]! > 0) covered++;
    expect(covered / (128 * 128)).toBeGreaterThan(0.05);
  });

  it("最後のフレームから先頭のフレームへの変化は、隣り合うフレームの変化と同じくらい", () => {
    const out = join(temp, "smoke");
    const result = runCli("render", "examples/smoke.fx.json", "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const stats = JSON.parse(readFileSync(join(out, "smoke.stats.json"), "utf8")) as { loopSeam?: { seam: number; typical: number } };
    expect(stats.loopSeam).toBeDefined();
    expect(stats.loopSeam!.seam).toBeLessThan(stats.loopSeam!.typical * 1.5);
  });
});

describe("途中のノードを描く（--node）", () => {
  it("状態を持つノードの出力も、どの順に描いても同じ", async () => {
    const graph = example("sparks");
    const sequential = await render(graph, [0, 1, 2, 3, 4, 5, 6], "tails");
    const [alone] = await render(graph, [6], "tails");
    expect(same(alone!, sequential[6]!)).toBe(true);
    // 状態を持つノードより前のノードを描くときは、状態を持つノードを実行しない。
    const [streak] = await render(graph, [6], "streak");
    expect(same(streak!, sequential[6]!)).toBe(false);
  });
});

describe("filter.trail", () => {
  /** 白い円が、4 フレームで左から右へ動く。1 フレームに進む距離（0.2）は、円の直径（0.1）より大きい。 */
  const moving = (trail: Record<string, JsonValue>): JsonValue => ({
    version: 1,
    canvas: { size: [100, 100], frames: 4 },
    nodes: {
      dot: { type: "shape.circle", center: { from: [0.2, 0.5], to: [0.8, 0.5] }, radius: 0.05, softness: 0 },
      trail: { type: "filter.trail", in: "dot", ...trail },
      out: { type: "output.spritesheet", in: "trail" },
    },
  });

  it("前のフレームの絵が、薄くなって残る。length の時間が過ぎると消える", async () => {
    const frames = await render(moving({ length: 0.5, substeps: 1 }), [0, 1, 2, 3]);
    // フレーム 1: 円は x = 0.4。フレーム 0 の位置（x = 0.2）に、残像がある。
    expect(alphaAt(frames[1]!, 100, 40, 50)).toBe(255);
    expect(alphaAt(frames[1]!, 100, 20, 50)).toBeGreaterThan(60);
    expect(alphaAt(frames[1]!, 100, 20, 50)).toBeLessThan(120);
    // フレーム 2: t が 0.67 進んだ。0.5 を過ぎたので、フレーム 0 の残像は消えている。
    expect(alphaAt(frames[2]!, 100, 20, 50)).toBe(0);
    expect(alphaAt(frames[2]!, 100, 40, 50)).toBeGreaterThan(60);
    // 最初のフレームには、残像がない。
    expect(alphaAt(frames[0]!, 100, 20, 50)).toBe(255);
    expect(alphaAt(frames[0]!, 100, 40, 50)).toBe(0);
  });

  it("substeps が 1 なら、残像は点々になる。増やすと、間がつながる", async () => {
    const dotted = await render(moving({ length: 1, substeps: 1 }), [0, 1]);
    const joined = await render(moving({ length: 1, substeps: 4 }), [0, 1]);
    // フレーム 0 と 1 の円の、ちょうど間（x = 0.3）。
    expect(alphaAt(dotted[1]!, 100, 30, 50)).toBe(0);
    expect(alphaAt(joined[1]!, 100, 30, 50)).toBeGreaterThan(100);
    // 区切っても、今の絵と、最初のフレームは同じ。
    expect(alphaAt(joined[1]!, 100, 40, 50)).toBe(255);
    expect(same(joined[0]!, dotted[0]!)).toBe(true);
  });

  it("drift で残像が流れ、blurPx で残像がぼける", async () => {
    const still: JsonValue = {
      version: 1,
      canvas: { size: [100, 100], frames: 5 },
      nodes: {
        dot: { type: "shape.circle", center: [0.5, 0.8], radius: 0.05, softness: 0 },
        blink: { type: "color.opacity", in: "dot", opacity: { keys: [[0, 1], [0.01, 0]] } },
        trail: { type: "filter.trail", in: "blink", length: 2, drift: [0, -1.6], blurPx: 12, substeps: 1 },
        out: { type: "output.spritesheet", in: "trail" },
      },
    };
    const frames = await render(still, [0, 1, 2]);
    // フレーム 0 にだけ出た円の残像が、1 フレームに 0.4 ずつ上へ流れる。
    expect(alphaAt(frames[0]!, 100, 50, 80)).toBe(255);
    expect(alphaAt(frames[1]!, 100, 50, 80)).toBe(0);
    expect(alphaAt(frames[1]!, 100, 50, 40)).toBeGreaterThan(40);
    expect(alphaAt(frames[2]!, 100, 50, 40)).toBe(0);
    // ぼけて、円の外（半径 0.05 の外）へ、にじんでいる。
    expect(alphaAt(frames[1]!, 100, 57, 40)).toBeGreaterThan(0);
  });
});

describe("particle.simulate", () => {
  it("重力で、粒が放物線を描く。上へ出した粒が、下へ落ちてくる", async () => {
    const graph: JsonValue = {
      version: 1,
      canvas: { size: [100, 100], frames: 21 },
      nodes: {
        dot: { type: "shape.circle", radius: 0.04, softness: 0 },
        // 上向きに速さ 1、重力 4。t = 0.25 で頂点（0.125 上）、t = 0.5 で元の高さ、t = 1 で 1.0 下。
        fall: { type: "particle.simulate", in: "dot", count: 1, origin: [0.5, 0.5], direction: -90, spread: 0, speed: 1, life: 1, stagger: 0, gravity: [0, 4], fadeIn: 0, fadeOut: 0 },
        out: { type: "output.spritesheet", in: "fall" },
      },
    };
    const frames = await render(graph, [0, 5, 10, 13]);
    expect(alphaAt(frames[0]!, 100, 50, 50)).toBe(255);
    // t = 0.25。頂点（y = 0.375）。
    expect(alphaAt(frames[1]!, 100, 50, 38)).toBe(255);
    expect(alphaAt(frames[1]!, 100, 50, 50)).toBe(0);
    // t = 0.5。元の高さへ戻る。
    expect(alphaAt(frames[2]!, 100, 50, 50)).toBe(255);
    // t = 0.65。y = 0.5 − 0.65 + 2 × 0.65² = 0.695。
    expect(alphaAt(frames[3]!, 100, 50, 69)).toBe(255);
    expect(alphaAt(frames[3]!, 100, 50, 50)).toBe(0);
  });
});

describe("粒の位置を、絵を描かずに求める（SPEC 14.4）", () => {
  /** 検証を通して、ノードの全フレームの粒の位置を求める。 */
  const trace = (graph: JsonValue, node: string, target?: string) => {
    const compiled = compileGraph(graph, registry, target !== undefined ? { target } : {}).graph;
    expect(compiled).not.toBeNull();
    return traceGuides(compiled!, registry, node)!;
  };
  /** 粒 1 つ（半径 4px の円）を、上へ出して、重力で落とす。残像が、1 フレームを 4 つに区切る。 */
  const fall: JsonValue = {
    version: 1,
    canvas: { size: [100, 100], frames: 21 },
    nodes: {
      dot: { type: "shape.circle", radius: 0.04, softness: 0 },
      fall: { type: "particle.simulate", in: "dot", count: 1, origin: [0.3, 0.5], direction: -60, spread: 0, speed: 1.2, life: 1, stagger: 0, gravity: [0, 4], drag: 0.5, fadeIn: 0, fadeOut: 0 },
      tail: { type: "filter.trail", in: "fall", length: 0.2, substeps: 4 },
      out: { type: "output.spritesheet", in: "tail" },
    },
  };
  /** 不透明な画素（今の粒。残像は、薄れている）の重心。 */
  const centroid = (pixels: Uint8Array): [number, number] => {
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) {
        if (alphaAt(pixels, 100, x, y) < 255) continue;
        sumX += x + 0.5;
        sumY += y + 0.5;
        count++;
      }
    }
    expect(count).toBeGreaterThan(20);
    return [sumX / count, sumY / count];
  };

  it("求めた位置が、描いた絵の粒の位置と合う。後ろの残像がフレームを区切っても、合う", async () => {
    const points = trace(fall, "fall");
    const frames = [0, 3, 7, 11];
    const final = await render(fall, frames);
    frames.forEach((frame, i) => {
      const [x, y] = centroid(final[i]!);
      const point = points.frames[frame]![0]!;
      expect(Math.abs(x - point.x * 100), `フレーム ${frame} の x`).toBeLessThan(0.75);
      expect(Math.abs(y - point.y * 100), `フレーム ${frame} の y`).toBeLessThan(0.75);
    });
  });

  it("途中のノードを描いても（--node）、粒は、最終の絵と同じ位置に出る", async () => {
    const points = trace(fall, "fall", "fall");
    expect(points).toEqual(trace(fall, "fall"));
    const [part] = await render(fall, [7], "fall");
    const [x, y] = centroid(part!);
    expect(Math.abs(x - points.frames[7]![0]!.x * 100)).toBeLessThan(0.75);
    expect(Math.abs(y - points.frames[7]![0]!.y * 100)).toBeLessThan(0.75);
  });

  it("見本（火花）: 粒の道筋を、フレームをまたいで結べる", () => {
    const points = trace(example("sparks"), "sparks");
    expect(points.frames).toHaveLength(20);
    expect(Math.max(...points.frames.map((frame) => frame.length))).toBeGreaterThan(20);
    for (const frame of points.frames) {
      for (const point of frame) {
        expect(Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.heading)).toBe(true);
        expect(point.opacity).toBeGreaterThan(0);
        expect(point.opacity).toBeLessThanOrEqual(1);
      }
    }
    // 隣り合うフレームに、同じ名前の粒がいる（線で結べる）。
    const now = new Set(points.frames[6]!.map((point) => point.key));
    expect(points.frames[7]!.filter((point) => now.has(point.key)).length).toBeGreaterThan(10);
    // 何度求めても、同じ結果。
    expect(trace(example("sparks"), "sparks")).toEqual(points);
  });

  it("見本（煙。ループ素材）: 先頭のフレームから粒が出ていて、継ぎ目をまたいで、同じ名前でつながる", () => {
    const points = trace(example("smoke"), "smoke");
    expect(points.frames).toHaveLength(24);
    expect(points.frames[0]!.length).toBeGreaterThan(10);
    const last = new Set(points.frames[23]!.map((point) => point.key));
    expect(points.frames[0]!.filter((point) => last.has(point.key)).length).toBeGreaterThan(10);
  });
});
