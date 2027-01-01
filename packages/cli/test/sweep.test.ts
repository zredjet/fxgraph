import { describe, expect, it } from "vitest";
import type { JsonValue } from "@fxgraph/core";
import { expandSweepCases, formatSweepJson, parseSweepSpec, sampleFrameIndices } from "../src/sweep";

describe("parseSweepSpec", () => {
  it("bounds、列挙、整数範囲、刻み付き小数範囲、vec2 列挙を読める", () => {
    expect(parseSweepSpec("bounds")).toEqual({ kind: "bounds" });
    expect(parseSweepSpec("seed=0..3")).toEqual({
      kind: "axis",
      name: "seed",
      values: [
        { name: "seed", text: "0", value: 0 },
        { name: "seed", text: "1", value: 1 },
        { name: "seed", text: "2", value: 2 },
        { name: "seed", text: "3", value: 3 },
      ],
    });
    expect(parseSweepSpec("size=0.2..0.4:0.1")).toEqual({
      kind: "axis",
      name: "size",
      values: [
        { name: "size", text: "0.2", value: 0.2 },
        { name: "size", text: "0.3", value: 0.3 },
        { name: "size", text: "0.4", value: 0.4 },
      ],
    });
    expect(parseSweepSpec("color=#ff4040,#40a0ff")).toEqual({
      kind: "axis",
      name: "color",
      values: [
        { name: "color", text: "#ff4040", value: "#ff4040" },
        { name: "color", text: "#40a0ff", value: "#40a0ff" },
      ],
    });
    expect(parseSweepSpec("center=[0.3,0.5],[0.7,0.5]")).toEqual({
      kind: "axis",
      name: "center",
      values: [
        { name: "center", text: "0.3,0.5", value: [0.3, 0.5] },
        { name: "center", text: "0.7,0.5", value: [0.7, 0.5] },
      ],
    });
  });

  it("刻みのない小数範囲や上限超過は E_ARGS を投げる", () => {
    expect(() => parseSweepSpec("size=0.2..0.4")).toThrow(/刻みが必要/);
    expect(() => parseSweepSpec("seed=0..200")).toThrow(/上限の 100/);
    expect(() => parseSweepSpec("bad")).toThrow(/bounds/);
  });
});

describe("expandSweepCases", () => {
  const graph: JsonValue = {
    version: 1,
    canvas: { size: [64, 64], frames: 8 },
    params: {
      color: { type: "color", value: "#ff8000", label: "色" },
      size: { type: "number", value: 0.3, min: 0.15, max: 0.4, label: "大きさ" },
      flip: { type: "bool", value: false, label: "反転" },
      seed: { type: "int", value: 1, min: 0, max: 10, label: "種" },
    },
    nodes: {},
  };

  it("bounds は既定値・各数値の min/max・bool 反転・色相シフトを自動展開する", () => {
    const cases = expandSweepCases(graph, [{ kind: "bounds" }]);
    const labels = cases.map((c) => c.label);
    expect(labels[0]).toBe("default");
    expect(labels.some((l) => l.startsWith("color=#"))).toBe(true);
    expect(labels).toContain("size=0.15(min)");
    expect(labels).toContain("size=0.4(max)");
    expect(labels).toContain("flip=true");
    expect(labels).toContain("seed=0(min)");
    expect(labels).toContain("seed=10(max)");
  });

  it("複数軸の直積を展開し、存在しないパラメータは候補つきでエラーにする", () => {
    const cases = expandSweepCases(graph, [parseSweepSpec("size=0.2,0.4"), parseSweepSpec("seed=0..2")]);
    expect(cases.map((c) => c.label)).toEqual([
      "size=0.2 seed=0",
      "size=0.2 seed=1",
      "size=0.2 seed=2",
      "size=0.4 seed=0",
      "size=0.4 seed=1",
      "size=0.4 seed=2",
    ]);
    expect(() => expandSweepCases(graph, [parseSweepSpec("sise=0.2")])).toThrow(/size/);
  });
});

describe("sampleFrameIndices と formatSweepJson", () => {
  it("代表フレーム番号を決定的に選ぶ", () => {
    expect(sampleFrameIndices(4, 5)).toEqual([0, 1, 2, 3]);
    expect(sampleFrameIndices(16, 5)).toEqual([0, 4, 8, 11, 15]);
  });

  it("sweep.json は決定的な JSON を返す", () => {
    const text = formatSweepJson("spark.fx.json", [
      { label: "default", params: {}, error: null, peakCoverage: 0.2, peakSolid: 0.1, maxAlpha: 1, edgeFrames: [], loopSeam: null, warnings: [] },
    ]);
    expect(JSON.parse(text)).toEqual({
      source: "spark.fx.json",
      cases: [{ label: "default", params: {}, peakCoverage: 0.2, peakSolid: 0.1, maxAlpha: 1, edgeFrames: [], warnings: [] }],
    });
  });

  it("無効にしたノードがあるときだけ、sweep.json に disabled を書く", () => {
    expect(JSON.parse(formatSweepJson("spark.fx.json", [], ["glow", "ring"]))).toEqual({ source: "spark.fx.json", disabled: ["glow", "ring"], cases: [] });
    expect(formatSweepJson("spark.fx.json", [], [])).toBe(formatSweepJson("spark.fx.json", []));
    expect(JSON.parse(formatSweepJson("spark.fx.json", []))).not.toHaveProperty("disabled");
  });
});
