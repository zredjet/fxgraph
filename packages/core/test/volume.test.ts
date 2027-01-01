// 立体のノード（image.volume）と、式の z、noise.fbm の depth の、検証とコンパイル。ブラウザ不要。

import { describe, expect, it } from "vitest";
import {
  compileGraph,
  computeNodeFingerprints,
  drawnNodes,
  exportGraphShader,
  lintGraphText,
  registry,
  resolveParams,
  sliceWarnings,
  sliceZ,
  type CompiledGraph,
  type Issue,
  type JsonObject,
  type JsonValue,
} from "../src/index";

interface TestGraph {
  version: number;
  canvas: JsonObject;
  params: JsonObject;
  parts?: JsonObject;
  nodes: Record<string, JsonObject>;
}

/** 球を積んで描く、問題のないグラフ。各テストは、これを 1 か所だけ変える。 */
function base(): TestGraph {
  return {
    version: 1,
    canvas: { size: [64, 48], frames: 6 },
    params: {},
    nodes: {
      disc: { type: "shape.circle", radius: "0.3 * sqrt(1 - pow(2 * z - 1, 2))" },
      heat: { type: "shape.circle", radius: "0.1 * z + 0.1 * t" },
      body: { type: "image.volume", in: "disc", glow: "heat", slices: 12 },
      out: { type: "output.spritesheet", in: "body" },
    },
  };
}

const compile = (graph: TestGraph, target?: string): { graph: CompiledGraph | null; issues: Issue[] } =>
  compileGraph(graph as unknown as JsonValue, registry, target === undefined ? {} : { target });
const codes = (graph: TestGraph, target?: string): string[] => compile(graph, target).issues.map((issue) => `${issue.code} ${issue.path}`);

describe("立体のコンパイル", () => {
  it("上流は order から外れ、断面のキャンバスと一緒に volumes に入る", () => {
    const { graph, issues } = compile(base());
    expect(issues).toEqual([]);
    expect(graph!.order).toEqual(["body"]);
    const volume = graph!.volumes.get("body")!;
    expect(volume).toMatchObject({ slices: 12, columns: 4, rows: 3, source: "disc", glow: "heat" });
    expect([...volume.order].sort()).toEqual(["disc", "heat"]);
    // 大きさだけが変わる。フレーム数とループは、グラフのまま。
    expect(volume.canvas).toMatchObject({ width: 32, height: 24, refSize: [64, 48], frames: 6 });
    expect(drawnNodes(graph!).sort()).toEqual(["body", "disc", "heat"]);
  });

  it("disabled の立体は、入力を z = 0.5 の絵のまま通す", () => {
    const graph = base();
    graph.nodes.body!.disabled = true;
    const result = compile(graph);
    expect(result.issues.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(result.graph!.volumes.size).toBe(0);
    expect(result.graph!.order).toContain("disc");
  });

  it("z は、断面の高さ。渡さなければ 0.5 になる", () => {
    const { graph } = compile(base());
    const radius = (z?: number): unknown => resolveParams(graph!.nodes.heat!, { t: 0, frame: 0, frames: 6, ...(z === undefined ? {} : { z }) }).radius;
    expect(radius()).toBeCloseTo(0.05);
    expect(radius(sliceZ(0, 12))).toBeCloseTo(0.1 / 24);
    expect(radius(sliceZ(11, 12))).toBeCloseTo(2.3 / 24);
  });

  it("断面が小さすぎるとき、シートが大きすぎるときは E_RANGE", () => {
    const small = base();
    small.nodes.body!.sliceScale = 0.0625;
    expect(codes(small).filter((code) => code.startsWith("E_"))).toEqual(["E_RANGE nodes.body.sliceScale"]);
    const large = base();
    large.canvas.size = [1024, 1024];
    Object.assign(large.nodes.body!, { sliceScale: 1, slices: 32 });
    expect(codes(large)).toEqual(["E_RANGE nodes.body.sliceScale"]);
  });

  it("特定の高さだけで値が範囲を外れる式も、検証で見つける", () => {
    const graph = base();
    graph.nodes.disc!.radius = "0.3 / (z - 0.9921875)";
    const issues = compile(graph).issues.filter(({ severity }) => severity === "error");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path).toBe("nodes.disc.radius");
    expect(issues[0]!.message).toContain("z = ");
  });
});

describe("立体の接続の規則（E_VOLUME）", () => {
  it("z を使うノードを、立体を通さずに出力へつなげない", () => {
    const graph = base();
    graph.nodes.mix = { type: "composite.blend", a: "body", b: "disc" };
    graph.nodes.out!.in = "mix";
    expect(codes(graph)).toEqual(["E_VOLUME nodes.disc"]);
    // 途中のノードとしては描ける。
    expect(codes(graph, "disc").filter((code) => code.startsWith("E_"))).toEqual([]);
  });

  it("色の式の z も調べる", () => {
    const graph = base();
    graph.nodes.tint = { type: "color.fill", in: "body", color: "mix(#f00, #ff0, z)" };
    graph.nodes.out!.in = "tint";
    expect(codes(graph)).toEqual(["E_VOLUME nodes.tint"]);
  });

  it.each([
    ["状態を持つノード", { inner: { type: "filter.trail", in: "disc" } }],
    ["連番", { book: { type: "image.flipbook", in: "disc" }, inner: { type: "particle.emit", in: "book", cellMode: "life" } }],
    ["別の立体", { inner: { type: "image.volume", in: "disc" } }],
  ] as const)("上流に %s を置けない", (_name, extra) => {
    const graph = base();
    Object.assign(graph.nodes, extra);
    graph.nodes.body!.in = "inner";
    expect(codes(graph)).toContain("E_VOLUME nodes.body");
  });

  it("連番の上流に立体を置けない", () => {
    const graph = base();
    graph.nodes.book = { type: "image.flipbook", in: "body" };
    graph.nodes.grains = { type: "particle.simulate", in: "book", cellMode: "life" };
    graph.nodes.out!.in = "grains";
    expect(codes(graph)).toContain("E_VOLUME nodes.book");
  });
});

describe("立体の警告", () => {
  it("W_SLICE_CLIPPED は、立体ごとに 1 つ出し、フレームと断面の番号をまとめて示す", () => {
    expect(sliceWarnings([])).toEqual([]);
    const warnings = sliceWarnings([
      { node: "body", frame: 4, slices: [7, 8] },
      { node: "smoke", frame: 0, slices: [3] },
      { node: "body", frame: 5, slices: [6, 7, 11] },
    ]);
    expect(warnings).toMatchObject([
      { code: "W_SLICE_CLIPPED", node: "body", frames: [4, 5] },
      { code: "W_SLICE_CLIPPED", node: "smoke", frames: [0] },
    ]);
    expect(warnings[0]!.message).toContain('立体 "body" のフレーム 4〜5 で、断面 6〜8、11（0 が一番下）');
    expect(warnings[0]!.hint).toContain("余白");
  });

  it("ループ素材の spin は、始点と終点が違っても警告しない。height は警告する", () => {
    const lint = (params: JsonObject): string[] => {
      const graph = base();
      graph.canvas.loop = true;
      graph.nodes.heat!.radius = "0.1 * z";
      Object.assign(graph.nodes.body!, params);
      return lintGraphText(JSON.stringify(graph), registry)
        .issues.filter(({ code }) => code === "L_LOOP_NON_PERIODIC")
        .map(({ path }) => path);
    };
    expect(lint({ spin: { from: 0, to: 360 } })).toEqual([]);
    expect(lint({ height: { from: 0.3, to: 0.6 } })).toEqual(["nodes.body.height"]);
    // ほかのノードの spin は、粒や破片ごとにばらつくので、これまでどおり警告する。
    const graph = base();
    graph.canvas.loop = true;
    graph.nodes.heat!.radius = "0.1 * z";
    graph.nodes.broken = { type: "distort.shatter", in: "body", spin: { from: 0, to: 360 } };
    graph.nodes.out!.in = "broken";
    expect(lintGraphText(JSON.stringify(graph), registry).issues.map(({ path }) => path)).toContain("nodes.broken.spin");
  });
});

describe("立体とほかの機能", () => {
  it("ハッシュは、上流の変更と自分のパラメータの変更で変わる", () => {
    const hash = (change: (graph: TestGraph) => void): string => {
      const graph = base();
      change(graph);
      return computeNodeFingerprints(compile(graph).graph!, registry).get("body")!;
    };
    const first = hash(() => undefined);
    expect(hash(() => undefined)).toBe(first);
    expect(hash((graph) => (graph.nodes.disc!.softness = 0.1))).not.toBe(first);
    expect(hash((graph) => (graph.nodes.heat!.softness = 0.1))).not.toBe(first);
    expect(hash((graph) => (graph.nodes.body!.tilt = 45))).not.toBe(first);
    expect(hash((graph) => (graph.nodes.body!.slices = 13))).not.toBe(first);
  });

  it("単一シェーダには変換できない", () => {
    const result = exportGraphShader(compile(base()).graph!, registry, "glsl");
    expect(JSON.stringify(result)).toContain("image.volume");
  });
});
