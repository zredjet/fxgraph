// 状態を持つノードの描画（SPEC 14.2）。CLI と同じレンダラを、ヘッドレス Chromium で動かす。
//
// 状態を持つノード（particle.simulate、filter.trail）は、前のフレームの結果から、今のフレームを作る。
// それでも、あるフレームの絵は、グラフとフレーム番号だけで決まる（どの順に描いても同じ）ことを確認する。

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { compileGraph, registry, traceGuides, type JsonValue } from "@fxgraph/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RenderSession, type RenderWorker } from "../src/browser";
import { mapPool, root, runCliAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-stateful-"));
const MAX_WORKERS = cpus().length <= 4 ? 1 : 2;

let session: RenderSession | undefined;
const idleWorkers: RenderWorker[] = [];
const extraClosers: (() => Promise<void>)[] = [];
let createdWorkers = 0;
const waiters: ((worker: RenderWorker) => void)[] = [];

async function acquireWorker(): Promise<RenderWorker> {
  const pooled = idleWorkers.pop();
  if (pooled) return pooled;
  if (createdWorkers < MAX_WORKERS) {
    const slot = createdWorkers++;
    if (slot === 0) return session!;
    try {
      const extra = await session!.openWorker();
      extraClosers.push(extra.close);
      return extra.worker;
    } catch (error) {
      createdWorkers--;
      throw error;
    }
  }
  return new Promise<RenderWorker>((resolve) => {
    waiters.push(resolve);
  });
}

function releaseWorker(worker: RenderWorker): void {
  const next = waiters.shift();
  if (next) next(worker);
  else idleWorkers.push(worker);
}

/** 独立した WebGL2 ワーカーを 1 本排他利用して処理を実行する（最大 MAX_WORKERS 並列）。 */
async function withWorker<T>(fn: (worker: RenderWorker) => Promise<T>): Promise<T> {
  const worker = await acquireWorker();
  try {
    return await fn(worker);
  } finally {
    releaseWorker(worker);
  }
}

beforeAll(async () => {
  session = await RenderSession.launch();
});
afterAll(async () => {
  try {
    await Promise.allSettled(extraClosers.map((close) => close()));
    await session?.close();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

function example(name: string): JsonValue {
  return JSON.parse(readFileSync(join(root, "examples", `${name}.fx.json`), "utf8")) as JsonValue;
}

/** グラフを開き直して（状態を捨てて）、order の順にフレームを描く。 */
async function render(graph: JsonValue, order: readonly number[], node?: string): Promise<Uint8Array[]> {
  return withWorker(async (worker) => {
    const opened = await worker.open(graph, node !== undefined ? { node } : {});
    // 全フレームを 0..N-1 の昇順で描く場合は 1 回の IPC 往復（renderAllLayers）で一括取得する。
    if (order.length === opened.frames && order.every((f, i) => f === i)) {
      return (await worker.renderAllLayers()).front;
    }
    const frames: Uint8Array[] = [];
    for (const frame of order) frames.push(await worker.renderFrame(frame));
    return frames;
  });
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

/** 画素 (x, y) のアルファ。 */
function alphaAt(pixels: Uint8Array, width: number, x: number, y: number): number {
  return pixels[(y * width + x) * 4 + 3]!;
}

const STATEFUL_EXAMPLES: readonly (readonly [string, number])[] = [
  ["wrap-aura", 16],
  ["fluid-smoke", 16],
  ["trail", 32],
  ["smoke", 24],
  ["sparks", 20],
  ["rain-splash", 20],
  ["firework", 20],
  ["bounce", 20],
  ["vortex", 16],
  ["bolt", 16],
  ["swirl", 16],
  ["color-sparks", 16],
  ["echo-mask", 16],
];

interface StatefulRunResult {
  sequential: Uint8Array[];
  again: Uint8Array[];
  aloneChecks: { frame: number; pixels: Uint8Array }[];
  order: readonly number[];
  randomFrames: Uint8Array[];
}

interface WrapAuraLayersResult {
  hasBack: boolean;
  seqFront: Uint8Array[];
  seqBack: Uint8Array[] | null;
  randomChecks: { frame: number; front: Uint8Array; back: Uint8Array | null }[];
}

interface WaveRipplesResult {
  hasEmissive: boolean;
  seqFront: Uint8Array[];
  seqEmissive: Uint8Array[] | null;
  randomChecks: { frame: number; front: Uint8Array; emissive: Uint8Array | null }[];
}

interface ReactionCoralResult {
  seq: Uint8Array[];
  rand: Uint8Array[];
}

const statefulRunCache = new Map<string, Promise<StatefulRunResult>>();
let wrapAuraLayersCache: Promise<WrapAuraLayersResult> | null = null;
let waveRipplesCache: Promise<WaveRipplesResult> | null = null;
let reactionCoralCache: Promise<ReactionCoralResult> | null = null;

function runWrapAuraLayers(): Promise<WrapAuraLayersResult> {
  if (!wrapAuraLayersCache) {
    wrapAuraLayersCache = withWorker(async (worker) => {
      const graph = example("wrap-aura");
      const open = await worker.open(graph);
      const all = await worker.renderAllLayers();
      await worker.open(graph);
      const randomChecks: { frame: number; front: Uint8Array; back: Uint8Array | null }[] = [];
      for (const frame of [15, 7, 0, 7]) {
        const layers = await worker.renderLayers(frame);
        randomChecks.push({ frame, front: layers.front, back: layers.back });
      }
      return { hasBack: open.hasBack, seqFront: all.front, seqBack: all.back, randomChecks };
    });
  }
  return wrapAuraLayersCache;
}

function runWaveRipples(): Promise<WaveRipplesResult> {
  if (!waveRipplesCache) {
    waveRipplesCache = withWorker(async (worker) => {
      const graph = example("wave-ripples");
      const open = await worker.open(graph);
      const all = await worker.renderAllLayers();
      await worker.open(graph);
      const randomChecks: { frame: number; front: Uint8Array; emissive: Uint8Array | null }[] = [];
      for (const frame of [14, 8, 0, 8]) {
        const layers = await worker.renderLayers(frame);
        randomChecks.push({ frame, front: layers.front, emissive: layers.emissive });
      }
      return { hasEmissive: open.hasEmissive, seqFront: all.front, seqEmissive: all.emissive, randomChecks };
    });
  }
  return waveRipplesCache;
}

function runReactionCoral(): Promise<ReactionCoralResult> {
  if (!reactionCoralCache) {
    reactionCoralCache = withWorker(async (worker) => {
      const graph = example("reaction-coral");
      await worker.open(graph);
      const seq: Uint8Array[] = [];
      for (const f of [0, 4, 8, 12]) seq.push(await worker.renderFrame(f));
      await worker.open(graph);
      const rand: Uint8Array[] = [];
      for (const f of [12, 4, 0, 8, 4]) rand.push(await worker.renderFrame(f));
      return { seq, rand };
    });
  }
  return reactionCoralCache;
}

function runStatefulChecks(name: string, frameCount: number): Promise<StatefulRunResult> {
  let cached = statefulRunCache.get(name);
  if (!cached) {
    cached = withWorker(async (worker) => {
      const graph = example(name);
      // 同一ワーカー上で 4 検証を連続実行し、コンパイル済みシェーダーを 100% 再利用する。
      await worker.open(graph, {});
      const sequential = (await worker.renderAllLayers()).front;

      await worker.open(graph, {});
      const again = (await worker.renderAllLayers()).front;

      const middle = Math.floor(frameCount / 2);
      const aloneChecks: { frame: number; pixels: Uint8Array }[] = [];
      for (const frame of [frameCount - 1, middle, 0]) {
        await worker.open(graph, {});
        aloneChecks.push({ frame, pixels: await worker.renderFrame(frame) });
      }

      const order = [3, 3, 4, 4, 2, 9, 10, 10, 0, 1, 1, frameCount - 1, 0];
      await worker.open(graph, {});
      const randomFrames: Uint8Array[] = [];
      for (const frame of order) randomFrames.push(await worker.renderFrame(frame));

      return { sequential, again, aloneChecks, order, randomFrames };
    });
    statefulRunCache.set(name, cached);
  }
  return cached;
}

describe("状態を持つノードの examples（並列決定性検証）", () => {
  beforeAll(async () => {
    // 重い見本（wrap-aura 2 層・reaction-coral・wave-ripples を含む全 16 本）を LPT 順で最大 MAX_WORKERS 並列先行描画する。
    // 1 件の失敗で他スイート全体がフックエラーに巻き込まれないよう、ここではエラーを吸収し各 it() で個別に検証する。
    const jobs: (() => Promise<unknown>)[] = [
      () => runWrapAuraLayers(),
      () => runReactionCoral(),
      () => runWaveRipples(),
      ...STATEFUL_EXAMPLES.map(([name, frameCount]) => () => runStatefulChecks(name, frameCount)),
    ];
    await mapPool(jobs, MAX_WORKERS, (job) => job().catch(() => undefined));
  }, 240_000);

  describe.each(STATEFUL_EXAMPLES)("examples/%s.fx.json（状態を持つノードを使う）", (name, frameCount) => {
    it("順に描いた絵は、開き直して描いても、バイト単位で一致する", async () => {
      const { sequential, again } = await runStatefulChecks(name, frameCount);
      again.forEach((frame, i) => expect(same(frame, sequential[i]!), `フレーム ${i}`).toBe(true));
    });

    it("途中のフレームだけを描いても、順に描いたときと同じ絵になる", async () => {
      const { sequential, aloneChecks } = await runStatefulChecks(name, frameCount);
      for (const { frame, pixels } of aloneChecks) {
        expect(same(pixels, sequential[frame]!), `フレーム ${frame}`).toBe(true);
      }
    });

    it("同じフレームを続けて描いても、戻っても、飛ばしても、同じ絵になる", async () => {
      const { sequential, order, randomFrames } = await runStatefulChecks(name, frameCount);
      order.forEach((frame, i) => expect(same(randomFrames[i]!, sequential[frame]!), `${i} 番目（フレーム ${frame}）`).toBe(true));
    });

    it("絵が、フレームごとに変わる（前のフレームのままではない）", async () => {
      const { sequential } = await runStatefulChecks(name, frameCount);
      expect(same(sequential[2]!, sequential[3]!)).toBe(false);
      expect(same(sequential[3]!, sequential[4]!)).toBe(false);
    });
  });
});

describe.concurrent("ループ素材の継ぎ目", () => {
  it("先頭のフレームの前に空回しするので、先頭のフレームから粒が出ている", async () => {
    const [first] = await render(example("smoke"), [0]);
    let covered = 0;
    for (let i = 3; i < first!.length; i += 4) if (first![i]! > 0) covered++;
    expect(covered / (128 * 128)).toBeGreaterThan(0.05);
  });

  it("最後のフレームから先頭のフレームへの変化は、隣り合うフレームの変化と同じくらい", async () => {
    const out = join(temp, "smoke");
    const result = await runCliAsync("render", "examples/smoke.fx.json", "--out", out);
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

  it("vortex と bounce: 描いた絵の位置が、求めた補助線の位置と合う", async () => {
    const orbit: JsonValue = {
      version: 1,
      canvas: { size: [100, 100], frames: 21 },
      nodes: {
        dot: { type: "shape.circle", radius: 0.04, softness: 0 },
        sim: { type: "particle.simulate", in: "dot", count: 1, origin: [0.8, 0.5], speed: 0, life: 1, stagger: 0, attractor: [0.5, 0.5], vortex: 360, fadeIn: 0, fadeOut: 0 },
        out: { type: "output.spritesheet", in: "sim" },
      },
    };
    const frames = await render(orbit, [0, 5, 10]);
    expect(alphaAt(frames[0]!, 100, 80, 50)).toBe(255);
    expect(alphaAt(frames[1]!, 100, 50, 80)).toBe(255);
    expect(alphaAt(frames[2]!, 100, 20, 50)).toBe(255);

    const bounceGraph: JsonValue = {
      version: 1,
      canvas: { size: [100, 100], frames: 21 },
      nodes: {
        dot: { type: "shape.circle", radius: 0.04, softness: 0 },
        sim: { type: "particle.simulate", in: "dot", count: 1, origin: [0.5, 0.5], speed: 0, life: 1, stagger: 0, gravity: [0, 4], bounce: 0.7, floorY: 0.75, fadeIn: 0, fadeOut: 0 },
        out: { type: "output.spritesheet", in: "sim" },
      },
    };
    const bounced = await render(bounceGraph, [9, 12]);
    // 跳ね返っているので、床より下（y = 90）には落ちず、床より上にある。
    expect(alphaAt(bounced[0]!, 100, 50, 90)).toBe(0);
    expect(alphaAt(bounced[1]!, 100, 50, 90)).toBe(0);
    const compiled = compileGraph(bounceGraph, registry).graph!;
    const points = traceGuides(compiled, registry, "sim")!;
    const p9 = points.frames[9]![0]!;
    expect(alphaAt(bounced[0]!, 100, Math.round(p9.x * 100), Math.round(p9.y * 100))).toBe(255);
  });

  it("edgeFade: 端へ飛び出す粒でも、最外周の 1px が透明になる（particle.simulate と particle.emit）", async () => {
    const makeGraph = (type: "particle.simulate" | "particle.emit", edgeFade: number): JsonValue => ({
      version: 1,
      canvas: { size: [64, 64], frames: 5 },
      nodes: {
        dot: { type: "shape.circle", radius: 0.12, softness: 0 },
        p:
          type === "particle.simulate"
            ? { type, in: "dot", count: 1, origin: [0.95, 0.5], speed: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, edgeFade }
            : { type, in: "dot", count: 1, origin: [0.95, 0.5], distance: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, edgeFade },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    for (const type of ["particle.simulate", "particle.emit"] as const) {
      const [clipped] = await render(makeGraph(type, 0), [1]);
      const [faded] = await render(makeGraph(type, 0.12), [1]);
      // 右端（x = 63, y = 32）が、edgeFade = 0 なら不透明、edgeFade > 0 なら透明。
      expect(alphaAt(clipped!, 64, 63, 32), `${type} clipped`).toBe(255);
      expect(alphaAt(faded!, 64, 63, 32), `${type} faded edge`).toBe(0);
      // 少し内側（x = 58, y = 32）は、薄く残っている。
      expect(alphaAt(faded!, 64, 58, 32), `${type} faded inner`).toBeGreaterThan(20);
    }
  });

  it("hueJitter と valueJitter: 粒ごとに色と明度が変わる（particle.simulate と particle.emit）", async () => {
    const makeGraph = (type: "particle.simulate" | "particle.emit"): JsonValue => ({
      version: 1,
      canvas: { size: [64, 64], frames: 3 },
      nodes: {
        dot: { type: "shape.circle", radius: 0.08, softness: 0 },
        red: { type: "color.fill", in: "dot", color: "#ff4040" },
        p:
          type === "particle.simulate"
            ? { type, in: "red", count: 8, origin: [0.5, 0.5], area: [0.6, 0.6], speed: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, hueJitter: 120, valueJitter: 0.5, seed: 3 }
            : { type, in: "red", count: 8, origin: [0.5, 0.5], area: [0.6, 0.6], distance: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, hueJitter: 120, valueJitter: 0.5, seed: 3 },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    for (const type of ["particle.simulate", "particle.emit"] as const) {
      const [frame] = await render(makeGraph(type), [1]);
      // 赤だけだった粒から、緑・青が勝つ粒（色相がずれた粒）と、暗い粒が出る。
      let shifted = 0;
      for (let i = 0; i < frame!.length; i += 4) {
        if (frame![i + 3]! > 200 && (frame![i + 1]! > frame![i]! + 20 || frame![i + 2]! > frame![i]! + 20)) shifted++;
      }
      expect(shifted, type).toBeGreaterThan(10);
    }
  });

  it("colorOverLife: 白い粒が年齢に応じて赤から青へ変色する（particle.simulate と particle.emit）", async () => {
    const makeGraph = (type: "particle.simulate" | "particle.emit"): JsonValue => ({
      version: 1,
      canvas: { size: [64, 64], frames: 11 },
      nodes: {
        dot: { type: "shape.circle", radius: 0.14, softness: 0 },
        p:
          type === "particle.simulate"
            ? { type, in: "dot", count: 1, origin: [0.5, 0.5], speed: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, colorOverLife: ["#ff0000", "#0000ff"] }
            : { type, in: "dot", count: 1, origin: [0.5, 0.5], distance: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, colorOverLife: ["#ff0000", "#0000ff"] },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    for (const type of ["particle.simulate", "particle.emit"] as const) {
      const frames = await render(makeGraph(type), [0, 9]);
      const idx = (32 * 64 + 32) * 4;
      // 年齢 0: 赤、年齢 0.9: 青優勢。
      expect(frames[0]![idx]!, `${type} start R`).toBeGreaterThan(240);
      expect(frames[0]![idx + 2]!, `${type} start B`).toBeLessThan(15);
      expect(frames[1]![idx + 2]!, `${type} end B`).toBeGreaterThan(200);
      expect(frames[1]![idx]!, `${type} end R`).toBeLessThan(40);
    }
  });

  it("サブエミッタ（subIn、subTrigger = floor）: 親が床で消えて、別色の subIn が着弾点から広がる", async () => {
    const graph: JsonValue = {
      version: 1,
      canvas: { size: [100, 100], frames: 21 },
      nodes: {
        dropShape: { type: "shape.circle", radius: 0.04, softness: 0 },
        drop: { type: "color.fill", in: "dropShape", color: "#4080ff" },
        splashShape: { type: "shape.circle", radius: 0.05, softness: 0 },
        splash: { type: "color.fill", in: "splashShape", color: "#ff5050" },
        sim: {
          type: "particle.simulate",
          in: "drop",
          subIn: "splash",
          count: 1,
          origin: [0.5, 0.4],
          direction: 90,
          spread: 0,
          speed: 1,
          life: 1,
          stagger: 0,
          floorY: 0.7,
          fadeIn: 0,
          fadeOut: 0,
          subCount: 1,
          subTrigger: "floor",
          subDirection: -90,
          subSpread: 0,
          subSpeed: 0,
          subLife: 0.4,
          subScaleStart: 1,
          subScaleEnd: 1,
        },
        out: { type: "output.spritesheet", in: "sim" },
      },
    };
    const frames = await render(graph, [4, 7]);
    // フレーム 4（t = 0.2）: まだ青い親粒が落下中（y = 0.6）。床（y = 0.7）は空。
    expect(frames[0]![(60 * 100 + 50) * 4 + 2]!).toBeGreaterThan(200);
    expect(alphaAt(frames[0]!, 100, 50, 70)).toBe(0);
    // フレーム 7（t = 0.35）: 親は消え、床（y = 0.7）に赤い subIn の子粒が出ている。
    expect(alphaAt(frames[1]!, 100, 50, 60)).toBe(0);
    expect(frames[1]![(70 * 100 + 50) * 4]!).toBeGreaterThan(200);
    expect(frames[1]![(70 * 100 + 50) * 4 + 2]!).toBeLessThan(100);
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

describe.concurrent("2 層出力（output.*.back）の状態と決定性", () => {
  it("examples/wrap-aura.fx.json: front と back が同じフレーム計算から得られ、順不同に描いてもバイト一致する", async () => {
    const { hasBack, seqFront, seqBack, randomChecks } = await runWrapAuraLayers();
    expect(hasBack).toBe(true);
    expect(seqBack).not.toBeNull();
    // 同じフレームで front と back は別の絵になっている。
    expect(same(seqFront[4]!, seqBack![4]!)).toBe(false);
    // 開き直して順不同（15 → 7 → 0 → 7）で描いても、両方ともバイト一致する。
    for (const { frame, front, back } of randomChecks) {
      expect(same(front, seqFront[frame]!), `front frame ${frame}`).toBe(true);
      expect(same(back!, seqBack![frame]!), `back frame ${frame}`).toBe(true);
    }
  });
});

describe("Wave 11: filter.echo・emitMask の動作と決定性", () => {
  it("filter.echo は遅延フレームの明確な分身を残し、filter.trail と混在しても順不同描画でバイト一致する", async () => {
    const graph: JsonValue = {
      version: 1,
      canvas: { size: [100, 100], frames: 6 },
      nodes: {
        dot: { type: "shape.circle", center: { from: [0.2, 0.5], to: [0.8, 0.5] }, radius: 0.05, softness: 0 },
        echo: { type: "filter.echo", in: "dot", copies: 2, delay: 1, decay: 0.6, mode: "normal" },
        trail: { type: "filter.trail", in: "echo", length: 0.2, substeps: 3 },
        out: { type: "output.spritesheet", in: "trail" },
      },
    };
    const seq = await render(graph, [0, 1, 2, 3, 4, 5]);
    // フレーム 2 で現在位置（x=44）と過去分身位置（x=32, x=20）にアルファがある。
    expect(alphaAt(seq[2]!, 100, 44, 50)).toBe(255);
    expect(alphaAt(seq[2]!, 100, 32, 50)).toBeGreaterThan(100);
    expect(alphaAt(seq[2]!, 100, 20, 50)).toBeGreaterThan(40);
    // ランダム順で再描画しても 1 バイトも変わらない。
    const rand = await render(graph, [5, 2, 0, 4, 2]);
    expect(same(rand[0]!, seq[5]!)).toBe(true);
    expect(same(rand[1]!, seq[2]!)).toBe(true);
    expect(same(rand[2]!, seq[0]!)).toBe(true);
    expect(same(rand[3]!, seq[4]!)).toBe(true);
    expect(same(rand[4]!, seq[2]!)).toBe(true);
  });

  it("emitMask は非透明領域からのみパーティクルを放出する（particle.emit・particle.simulate）", async () => {
    const make = (type: "particle.emit" | "particle.simulate"): JsonValue => ({
      version: 1,
      canvas: { size: [64, 64], frames: 4 },
      nodes: {
        rightMask: { type: "shape.rect", center: [0.8, 0.5], width: 0.2, height: 0.6, softness: 0 },
        dot: { type: "shape.circle", radius: 0.04, softness: 0 },
        p:
          type === "particle.emit"
            ? { type, in: "dot", emitMask: "rightMask", count: 16, distance: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, seed: 5 }
            : { type, in: "dot", emitMask: "rightMask", count: 16, speed: 0, life: 1, stagger: 0, fadeIn: 0, fadeOut: 0, seed: 5 },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    for (const type of ["particle.emit", "particle.simulate"] as const) {
      const [frame] = await render(make(type), [1]);
      let leftLit = 0;
      let rightLit = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          if (alphaAt(frame!, 64, x, y) > 20) {
            if (x < 32) leftLit++;
            else rightLit++;
          }
        }
      }
      expect(leftLit, `${type} left`).toBe(0);
      expect(rightLit, `${type} right`).toBeGreaterThan(20);
    }
  });
});

describe.concurrent("Wave 19: sim.wave・sim.reaction の決定性・障害物反射・emissive 同期出力", () => {
  it("examples/wave-ripples.fx.json: sim.wave は順不同描画でも front・emissive ともにバイト一致する", async () => {
    const { hasEmissive, seqFront, seqEmissive, randomChecks } = await runWaveRipples();
    expect(hasEmissive).toBe(true);
    expect(seqEmissive).not.toBeNull();
    // 中盤フレームでは非空かつ front と emissive が異なる（caustics 成分のみが emissive）。
    expect(same(seqFront[8]!, seqEmissive![8]!)).toBe(false);
    // 開き直して順不同（14 → 8 → 0 → 8）で描いても 1 バイトも変わらない。
    for (const { frame, front, emissive } of randomChecks) {
      expect(same(front, seqFront[frame]!), `wave front frame ${frame}`).toBe(true);
      expect(same(emissive!, seqEmissive![frame]!), `wave emissive frame ${frame}`).toBe(true);
    }
  });

  it("examples/reaction-coral.fx.json: sim.reaction はフレームごとに成長し、順不同描画でもバイト一致する", async () => {
    const { seq, rand } = await runReactionCoral();
    expect(same(seq[1]!, seq[3]!)).toBe(false);
    expect(same(rand[0]!, seq[3]!)).toBe(true);
    expect(same(rand[1]!, seq[1]!)).toBe(true);
    expect(same(rand[2]!, seq[0]!)).toBe(true);
    expect(same(rand[3]!, seq[2]!)).toBe(true);
    expect(same(rand[4]!, seq[1]!)).toBe(true);
  });
});
