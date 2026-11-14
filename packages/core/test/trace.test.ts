// 粒の位置を、絵を描かずに求める（SPEC 14.4）。ブラウザ不要。

import { describe, expect, it } from "vitest";
import { compileGraph, frameMoments, frameSlices, frameStep, registry, traceGuides, type CompiledGraph, type JsonValue } from "../src/index";
import { EMPTY_STATE, advance, type SimSettings } from "../src/nodes/particle/physics";

function compile(json: JsonValue, target?: string): CompiledGraph {
  const { graph, issues } = compileGraph(json, registry, target !== undefined ? { target } : {});
  expect(issues.filter((issue) => issue.severity === "error")).toEqual([]);
  return graph!;
}

/** 状態を持つノードのないグラフ。 */
const plain: JsonValue = {
  version: 1,
  canvas: { size: [32, 32], frames: 4 },
  nodes: { dot: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "dot" } },
};

/** 粒 1 つを、上へ出して、重力で落とす。trail を付けると、1 フレームを 4 つに区切る。 */
const fall = (trail: boolean, loop = false): JsonValue => ({
  version: 1,
  canvas: { size: [100, 100], frames: 21, loop },
  nodes: {
    dot: { type: "shape.circle", radius: 0.04, softness: 0 },
    fall: { type: "particle.simulate", in: "dot", count: 1, origin: [0.5, 0.5], direction: -90, spread: 0, speed: 1, life: 1, stagger: 0, gravity: [0, 4], fadeIn: 0, fadeOut: 0 },
    ...(trail ? { tail: { type: "filter.trail", in: "fall", length: 0.2, substeps: 4 } } : {}),
    out: { type: "output.spritesheet", in: trail ? "tail" : "fall" },
  },
});

describe("区切りの決め方（graph/pace.ts）", () => {
  it("状態を持つノードがなければ、区切らない。出力につながる、状態を持つノードを、評価順に覚えておく", () => {
    expect(compile(plain).pacers).toEqual([]);
    expect(compile(fall(true)).pacers).toEqual(["fall", "tail"]);
    expect(frameSlices(compile(plain), registry, 3)).toBe(1);
  });

  it("filter.trail が、1 フレームを substeps 個に区切る。ループでない素材の先頭のフレームは、区切らない", () => {
    const graph = compile(fall(true));
    expect(frameSlices(graph, registry, 0)).toBe(1);
    expect(frameSlices(graph, registry, 1)).toBe(4);
    expect(frameSlices(compile(fall(false)), registry, 1)).toBe(1);
    // ループ素材は、先頭のフレームも区切る（前の周から続く）。
    expect(frameSlices(compile(fall(true, true)), registry, 0)).toBe(4);
  });

  it("途中のノードを描くときも、出力につながるノードから、区切りを決める（最終の絵のときと、同じ区切り）", () => {
    const whole = compile(fall(true));
    const part = compile(fall(true), "fall");
    expect(part.source).toBe("fall");
    expect(part.order).toEqual(["dot", "fall"]);
    expect(part.pacers).toEqual(whole.pacers);
    expect(frameSlices(part, registry, 5)).toBe(4);
  });

  it("区切りの時刻は、前のフレームとの間を等分する。最後の 1 つが、フレームの時刻", () => {
    const graph = compile(fall(true));
    const moments = frameMoments(graph.canvas, 5, 4);
    expect(moments.map((moment) => moment.time.frame)).toEqual([4.25, 4.5, 4.75, 5]);
    expect(moments.map((moment) => moment.last)).toEqual([false, false, false, true]);
    expect(moments.map((moment) => moment.continuing)).toEqual([false, true, true, true]);
    for (const moment of moments) expect(moment.dt).toBeCloseTo(frameStep(graph.canvas) / 4, 12);
    expect(moments[3]!.time.t).toBeCloseTo(0.25, 12);
    // ループ素材の先頭のフレームの手前は、最終フレームの後ろ。
    const looped = frameMoments(compile(fall(true, true)).canvas, 0, 4);
    expect(looped.map((moment) => moment.time.frame)).toEqual([20.25, 20.5, 20.75, 0]);
    expect(looped[0]!.time.t).toBeCloseTo(20.25 / 21, 12);
  });
});

describe("traceGuides", () => {
  it("粒の位置を返せないノードと、グラフにないノードは null", () => {
    const graph = compile(fall(true));
    expect(traceGuides(graph, registry, "dot")).toBeNull();
    expect(traceGuides(graph, registry, "tail")).toBeNull();
    expect(traceGuides(graph, registry, "nothing")).toBeNull();
    expect([...registry.values()].filter((def) => def.guides).map((def) => def.type)).toEqual(["particle.simulate"]);
  });

  it("全フレームの、粒の位置と向きを返す。位置は UV", () => {
    const trace = traceGuides(compile(fall(false)), registry, "fall")!;
    expect(trace.node).toBe("fall");
    expect(trace.frames).toHaveLength(21);
    // 上向きに速さ 1、重力 4。t = 0.25 で頂点（0.125 上）、t = 0.5 で元の高さ。
    expect(trace.frames[0]).toHaveLength(1);
    expect(trace.frames[0]![0]).toMatchObject({ x: 0.5, y: 0.5, size: 1, opacity: 1 });
    expect(trace.frames[5]![0]!.y).toBeCloseTo(0.375, 9);
    expect(trace.frames[10]![0]!.y).toBeCloseTo(0.5, 9);
    expect(trace.frames[10]![0]!.x).toBeCloseTo(0.5, 12);
    // 昇っている間は上（−90）、落ちている間は下（90）を向く。
    expect(trace.frames[2]![0]!.heading).toBeCloseTo(-90, 6);
    expect(trace.frames[12]![0]!.heading).toBeCloseTo(90, 6);
    // 同じ粒は、どのフレームでも同じ名前。最後のフレーム（t = 1）には、粒が残らない。
    expect(new Set(trace.frames.slice(0, 20).map((points) => points[0]!.key)).size).toBe(1);
    expect(trace.frames[20]).toEqual([]);
  });

  it("後ろの filter.trail がフレームを区切るときは、同じ区切りで進めた位置になる（描いた絵の粒と合う）", () => {
    const graph = compile(fall(true));
    const trace = traceGuides(graph, registry, "fall")!;
    // 同じ粒を、1 フレームを 4 つに区切って、手で進める。
    const settings: SimSettings = {
      count: 1, origin: [0.5, 0.5], area: [0, 0], direction: -90, spread: 0, speed: 1, speedJitter: 0, start: 0, life: 1, lifeJitter: 0,
      stagger: 0, gravity: [0, 4], drag: 0, turbulence: 0, turbulenceScale: 3, seed: 0, loop: false,
    };
    const dt = 1 / 20;
    let state = advance(EMPTY_STATE, settings, { t: 0, dt });
    for (let frame = 1; frame <= 8; frame++) {
      for (let j = 1; j <= 4; j++) state = advance(state, settings, { t: (frame - 1 + j / 4) * dt, dt: dt / 4 });
    }
    expect(trace.frames[8]![0]!.y).toBeCloseTo(state.particles[0]!.y, 12);
    // 重力と抵抗による動きは、式で正確に求めるので、区切らないときと、同じ道筋になる（丸めの誤差だけ違う）。
    const whole = traceGuides(compile(fall(false)), registry, "fall")!;
    expect(trace.frames[8]![0]!.y).toBeCloseTo(whole.frames[8]![0]!.y, 9);
    // 途中のノードを描くために検証したグラフでも、同じ位置になる。
    expect(traceGuides(compile(fall(true), "fall"), registry, "fall")).toEqual(trace);
  });
});
