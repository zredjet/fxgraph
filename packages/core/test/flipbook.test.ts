// 連番のノード（SPEC 14.7）の、検証、コンパイル、リント、警告。ブラウザ不要。

import { describe, expect, it } from "vitest";
import {
  cellWarnings,
  compileGraph,
  computeNodeFingerprints,
  drawnNodes,
  exportGraphShader,
  flipbookSheetSize,
  frameStats,
  lintGraphText,
  registry,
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

/** 塊 1 個（dot を soft でぼかす）を連番にして、粒で再生する、問題のないグラフ。各テストは、これを 1 か所だけ変える。 */
function base(): TestGraph {
  return {
    version: 1,
    canvas: { size: [64, 48], frames: 6 },
    params: {},
    nodes: {
      dot: { type: "shape.circle", radius: { from: 0.1, to: 0.3 } },
      soft: { type: "filter.blur", in: "dot", radiusPx: 2 },
      sheet: { type: "image.flipbook", in: "soft", cells: 5 },
      puffs: { type: "particle.simulate", in: "sheet", cellMode: "life", count: 3 },
      out: { type: "output.spritesheet", in: "puffs" },
    },
  };
}

const compile = (graph: TestGraph, target?: string): { graph: CompiledGraph | null; issues: Issue[] } =>
  compileGraph(graph as unknown as JsonValue, registry, target === undefined ? {} : { target });
const codes = (graph: TestGraph, target?: string): string[] => compile(graph, target).issues.map((issue) => `${issue.code} ${issue.path}`);

describe("連番のコンパイル", () => {
  it("上流は order から外れ、コマのキャンバスと一緒に flipbooks に入る", () => {
    const { graph, issues } = compile(base());
    expect(issues).toEqual([]);
    expect(graph!.order).toEqual(["sheet", "puffs"]);
    const book = graph!.flipbooks.get("sheet")!;
    expect(book).toMatchObject({ cells: 5, columns: 3, rows: 2, source: "soft", order: ["dot", "soft"] });
    // 既定の cellScale 0.5。refSize を書かないグラフでは、キャンバスの大きさを基準にする。
    expect(book.canvas).toMatchObject({ width: 32, height: 24, refSize: [64, 48], frames: 5, loop: false });
    expect(flipbookSheetSize(book)).toEqual({ width: 96, height: 48 });
    expect(drawnNodes(graph!).sort()).toEqual(["dot", "puffs", "sheet", "soft"]);
  });

  it("コマのキャンバスは、グラフの refSize を引き継ぎ、ループ素材でもループしない", () => {
    const graph = base();
    graph.canvas = { size: [128, 96], refSize: [64, 48], frames: 6, loop: true };
    expect(compile(graph).graph!.flipbooks.get("sheet")!.canvas).toMatchObject({ width: 64, height: 48, refSize: [64, 48], loop: false });
  });

  it("連番とほかのノードの両方につないだノードは、order と連番の両方に入る", () => {
    const graph = base();
    graph.nodes.both = { type: "composite.blend", a: "puffs", b: "dot" };
    graph.nodes.out = { type: "output.spritesheet", in: "both" };
    const compiled = compile(graph);
    expect(compiled.issues).toEqual([]);
    expect(compiled.graph!.order).toContain("dot");
    expect(compiled.graph!.order).not.toContain("soft");
    expect(compiled.graph!.flipbooks.get("sheet")!.order).toEqual(["dot", "soft"]);
  });

  it("状態を持つ上流は、連番の pacers に入り、グラフの pacers には入らない", () => {
    const graph = base();
    graph.nodes.soft = { type: "filter.trail", in: "dot", length: 0.4 };
    const { graph: compiled, issues } = compile(graph);
    expect(issues).toEqual([]);
    const pacerIds = (pacers: CompiledGraph["pacers"]): string => JSON.stringify(pacers);
    expect(pacerIds(compiled!.pacers)).not.toContain("soft");
    expect(pacerIds(compiled!.flipbooks.get("sheet")!.pacers)).toContain("soft");
  });

  it("disabled の連番は、入力をそのまま通すので、flipbooks に入らない", () => {
    const graph = base();
    graph.nodes.sheet!.disabled = true;
    const { graph: compiled, issues } = compile(graph);
    expect(issues).toEqual([]);
    expect(compiled!.flipbooks.size).toBe(0);
    expect(compiled!.order).toEqual(["dot", "soft", "sheet", "puffs"]);
  });

  it("部品の中に塊を置いても、部品の中に連番と粒を置いても、使える", () => {
    const lump = base();
    lump.parts = {
      lump: {
        params: { pattern: { type: "int", value: 1, min: 0, max: 99 } },
        nodes: { noise: { type: "noise.fbm", seed: "$pattern" }, dot: { type: "shape.circle" }, warp: { type: "distort.displace", in: "dot", map: "noise" } },
        out: "warp",
      },
    };
    lump.nodes.soft = { type: "part.lump", pattern: 4 };
    delete lump.nodes.dot;
    const outside = compile(lump);
    expect(outside.issues).toEqual([]);
    expect(outside.graph!.flipbooks.get("sheet")!.order).toEqual(["soft.noise", "soft.dot", "soft.warp"].sort((a, b) => outside.graph!.flipbooks.get("sheet")!.order.indexOf(a) - outside.graph!.flipbooks.get("sheet")!.order.indexOf(b)));

    const inner = base();
    const { out, ...nodes } = inner.nodes;
    inner.parts = { cloud: { nodes, out: "puffs" } };
    inner.nodes = { cloud: { type: "part.cloud" }, out: { ...out!, in: "cloud" } };
    const inside = compile(inner);
    expect(inside.issues).toEqual([]);
    expect(inside.graph!.order).toEqual(["cloud.sheet", "cloud.puffs"]);
    expect(inside.graph!.flipbooks.get("cloud.sheet")!.order).toEqual(["cloud.dot", "cloud.soft"]);
  });
});

describe("連番の検証", () => {
  it("粒の in 以外につなぐと E_FLIPBOOK。disabled でも、種類で判定する", () => {
    const direct = base();
    direct.nodes.out!.in = "sheet";
    delete direct.nodes.puffs;
    expect(codes(direct)).toEqual(["E_FLIPBOOK nodes.out.in"]);
    direct.nodes.sheet!.disabled = true;
    expect(codes(direct)).toEqual(["E_FLIPBOOK nodes.out.in"]);

    const sub = base();
    sub.nodes.puffs = { type: "particle.simulate", in: "dot", subIn: "sheet", subCount: 2 };
    expect(codes(sub)).toContain("E_FLIPBOOK nodes.puffs.subIn");
  });

  it("粒に cellCols か cellRows を書くと E_FLIPBOOK", () => {
    const graph = base();
    Object.assign(graph.nodes.puffs!, { cellCols: 3, cellRows: 2 });
    expect(codes(graph)).toEqual(["E_FLIPBOOK nodes.puffs.cellCols", "E_FLIPBOOK nodes.puffs.cellRows"]);
  });

  it("連番の入れ子は E_FLIPBOOK", () => {
    const graph = base();
    graph.nodes.outer = { type: "image.flipbook", in: "puffs", cells: 4 };
    graph.nodes.more = { type: "particle.emit", in: "outer", cellMode: "life" };
    graph.nodes.out!.in = "more";
    expect(codes(graph)).toEqual(["E_FLIPBOOK nodes.outer.in"]);
  });

  it("cellMode がないと W_FLIPBOOK_MODE。random と明記すれば出ない", () => {
    const graph = base();
    delete graph.nodes.puffs!.cellMode;
    expect(codes(graph)).toEqual(["W_FLIPBOOK_MODE nodes.puffs.cellMode"]);
    graph.nodes.puffs!.cellMode = "random";
    expect(codes(graph)).toEqual([]);
  });

  it("コマが小さすぎるか、シートが大きすぎると E_RANGE", () => {
    const small = base();
    small.nodes.sheet!.cellScale = 0.1;
    expect(codes(small)).toContain("E_RANGE nodes.sheet.cellScale");
    const large = base();
    large.canvas.size = [1024, 1024];
    Object.assign(large.nodes.sheet!, { cells: 64, cellScale: 1 });
    expect(codes(large)).toContain("E_RANGE nodes.sheet.cellScale");
  });

  it("上流だけで使うノードの値は、フレームではなく、コマの時刻で調べる", () => {
    // 半径が負になるのは 5 コマ目（番号 4）だけ。フレームは 4 枚（番号 0〜3）なので、フレームの時刻では見つからない。
    const graph = base();
    graph.canvas.frames = 4;
    graph.nodes.dot!.radius = "0.35 - frame * 0.1";
    const { issues } = compile(graph);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "W_RANGE", path: "nodes.dot.radius" });
    expect(issues[0]!.message).toContain("コマ 4");
    // 同じノードを、コマを 4 枚に減らして使えば、問題はない。
    graph.nodes.sheet!.cells = 4;
    expect(codes(graph)).toEqual([]);
  });
});

describe("連番の上流の、値の検査", () => {
  /** opacity が、コマ 0〜4 では 0〜1 に収まり、フレーム 5 以降では範囲を外れる塊。 */
  const fading = (): Record<string, JsonObject> => ({
    dot: { type: "shape.circle" },
    fade: { type: "color.opacity", in: "dot", opacity: "1 - frame / 4" },
  });
  /** 塊を部品 puff にして、連番につないだグラフ。 */
  const withPart = (): TestGraph => {
    const graph = base();
    graph.canvas = { size: [64, 48], frames: 12, loop: true };
    graph.parts = { puff: { nodes: fading(), out: "fade" } };
    graph.nodes = {
      lump: { type: "part.puff" },
      sheet: { type: "image.flipbook", in: "lump", cells: 5 },
      puffs: { type: "particle.simulate", in: "sheet", cellMode: "life" },
      out: { type: "output.spritesheet", in: "puffs" },
    };
    return graph;
  };

  it.each([0, 65, 1000, 4_294_967_296, 10_000_000_000])("範囲外の cells（%d）は E_RANGE で、上流の値は調べない", (cells) => {
    const graph = base();
    graph.nodes.dot = { type: "shape.circle", radius: "0.1 + t * 0.1" };
    // コマの数が決まらないので、フレームの時刻（この式では範囲外になる）でも調べない。
    graph.nodes.soft = { type: "color.opacity", in: "dot", opacity: "1 - frame / 4" };
    graph.nodes.sheet!.cells = cells;
    const found = codes(graph);
    expect(found).toContain("E_RANGE nodes.sheet.cells");
    expect(found.filter((code) => !code.includes("nodes.sheet."))).toEqual([]);
  });

  it("塊を部品にしても、コマの時刻だけで調べる", () => {
    expect(codes(withPart())).toEqual([]);
    const late = withPart();
    late.nodes.sheet!.cells = 9;
    expect(codes(late)).toEqual(["E_RANGE parts.puff.nodes.fade.opacity"]);
  });

  it("部品をほかのノードでも使えば、フレームの時刻でも調べる。どこでも使わなければ、値を調べない", () => {
    const shared = withPart();
    shared.nodes.lump2 = { type: "part.puff" };
    shared.nodes.mix = { type: "composite.blend", a: "puffs", b: "lump2" };
    shared.nodes.out = { type: "output.spritesheet", in: "mix" };
    expect(codes(shared)).toEqual(["E_RANGE parts.puff.nodes.fade.opacity"]);

    const unused = base();
    unused.parts = withPart().parts!;
    expect(codes(unused)).toEqual(["W_UNUSED_PART parts.puff"]);
    // 使っていない部品の中でだけ使う部品も、同じ。
    unused.parts!.burst = {
      nodes: { lump: { type: "part.puff" }, sheet: { type: "image.flipbook", in: "lump", cells: 5 }, puffs: { type: "particle.emit", in: "sheet", cellMode: "life" } },
      out: "puffs",
    };
    expect(codes(unused)).toEqual(["W_UNUSED_PART parts.puff", "W_UNUSED_PART parts.burst"]);
  });

  it("使う側で変えた調整値と、部品の既定値を混ぜて調べない", () => {
    // 部品の中の連番の、コマの数を変える。どちらの値でも、最後のコマで 0 になる。
    const inside = base();
    inside.canvas = { size: [64, 48], frames: 12 };
    const burst = (count: number, opacity: string): JsonObject => ({
      params: { n: { type: "int", value: count } },
      nodes: {
        dot: { type: "shape.circle" },
        fade: { type: "color.opacity", in: "dot", opacity },
        sheet: { type: "image.flipbook", in: "fade", cells: "$n" },
        puffs: { type: "particle.emit", in: "sheet", cellMode: "life" },
      },
      out: "puffs",
    });
    inside.nodes = { b: { type: "part.burst", n: 16 }, out: { type: "output.spritesheet", in: "b" } };
    inside.parts = { burst: burst(5, "1 - frame / ($n - 1)") };
    expect(codes(inside)).toEqual([]);
    // 既定値のコマの数でだけ範囲を外れる誤りは、定義の場所に出す。使う側の値でだけ外れる誤りは、使うノードに出す。
    inside.nodes.b!.n = 5;
    inside.parts = { burst: burst(8, "1 - frame / 4") };
    expect(codes(inside)).toEqual(["E_RANGE parts.burst.nodes.fade.opacity"]);
    inside.nodes.b!.n = 8;
    inside.parts = { burst: burst(5, "1 - frame / 4") };
    expect(codes(inside)).toEqual(["E_RANGE nodes.b"]);

    // 1 つの部品を、コマの数の違う 2 つの連番で使う。
    const twice = base();
    twice.canvas = { size: [64, 48], frames: 12 };
    twice.parts = {
      puff: {
        params: { length: { type: "int", value: 4 } },
        nodes: { dot: { type: "shape.circle" }, fade: { type: "color.opacity", in: "dot", opacity: "1 - frame / $length" } },
        out: "fade",
      },
    };
    twice.nodes = {
      a: { type: "part.puff" },
      b: { type: "part.puff", length: 8 },
      sheetA: { type: "image.flipbook", in: "a", cells: 5 },
      sheetB: { type: "image.flipbook", in: "b", cells: 9 },
      pa: { type: "particle.emit", in: "sheetA", cellMode: "life" },
      pb: { type: "particle.emit", in: "sheetB", cellMode: "life" },
      mix: { type: "composite.blend", a: "pa", b: "pb" },
      out: { type: "output.spritesheet", in: "mix" },
    };
    expect(codes(twice)).toEqual([]);
    // 単独で描くノード（--node）の時刻も、その場所の値で調べる。b は、12 フレームでは範囲を外れる。
    expect(codes(twice, "b")).toEqual(["E_RANGE nodes.b"]);
    twice.nodes.b!.length = 20;
    expect(codes(twice, "b")).toEqual([]);
    expect(codes(twice, "a")).toEqual(["E_RANGE parts.puff.nodes.fade.opacity"]);
  });

  it("部品の中の部品と、部品の中の連番でも、使う場所の時刻で調べる", () => {
    const nested = withPart();
    nested.parts!.outer = { nodes: { inner: { type: "part.puff" }, soft: { type: "filter.blur", in: "inner", radiusPx: 1 } }, out: "soft" };
    nested.nodes.lump = { type: "part.outer" };
    expect(codes(nested)).toEqual([]);

    const inside = withPart();
    inside.parts!.burst = {
      nodes: {
        lump: { type: "part.puff" },
        sheet: { type: "image.flipbook", in: "lump", cells: 5 },
        puffs: { type: "particle.simulate", in: "sheet", cellMode: "life" },
      },
      out: "puffs",
    };
    inside.nodes = { burst: { type: "part.burst" }, out: { type: "output.spritesheet", in: "burst" } };
    expect(codes(inside)).toEqual([]);
  });

  it("部品の調整値の端も、コマの時刻で調べる", () => {
    const graph = withPart();
    const slider = (max: number): JsonObject => ({ k: { type: "number", value: 1, min: 0.5, max } });
    graph.parts = { puff: { params: slider(1), nodes: { ...fading(), fade: { type: "color.opacity", in: "dot", opacity: "1 - $k * frame / 4" } }, out: "fade" } };
    expect(codes(graph)).toEqual([]);
    (graph.parts.puff as JsonObject).params = slider(2);
    expect(codes(graph)).toEqual(["W_PARAM_RANGE parts.puff.nodes.fade.opacity"]);
  });

  it("連番の塊に使う部品の、どこにもつないでいない名前付き出力は、値を調べない", () => {
    const graph = withPart();
    const puff = graph.parts!.puff as { nodes: Record<string, JsonObject>; out?: string; outputs?: JsonObject };
    delete puff.out;
    // 共有する上流（fade）は、どの時刻でも正しい。誤りになるのは、つないでいない出力のノードだけ。
    puff.nodes.fade!.opacity = 0.5;
    puff.nodes.glow = { type: "color.opacity", in: "fade", opacity: "1 - frame / 4" };
    puff.outputs = { body: "fade", halo: "glow" };
    graph.nodes.sheet!.in = "lump.body";
    expect(codes(graph)).toEqual([]);
    // 単独で描くとき（--node）は、フレームの時刻で調べる。
    expect(codes(graph, "lump.halo")).toEqual(["E_RANGE parts.puff.nodes.glow.opacity"]);
    expect(codes(graph, "lump.glow")).toEqual(["E_RANGE parts.puff.nodes.glow.opacity"]);

    // つなげば、使う場所の時刻で調べる。
    const used = JSON.parse(JSON.stringify(graph)) as TestGraph;
    used.nodes.mix = { type: "composite.blend", a: "puffs", b: "lump.halo" };
    used.nodes.out = { type: "output.spritesheet", in: "mix" };
    expect(codes(used)).toEqual(["E_RANGE parts.puff.nodes.glow.opacity"]);

    // 部品を連番に使っていなければ、使っていない出力も、これまでどおりフレームの時刻で調べる。
    const apart = JSON.parse(JSON.stringify(graph)) as TestGraph;
    apart.nodes.dot = { type: "shape.circle" };
    apart.nodes.sheet!.in = "dot";
    apart.nodes.mix = { type: "composite.blend", a: "puffs", b: "lump.body" };
    apart.nodes.out = { type: "output.spritesheet", in: "mix" };
    expect(codes(apart)).toEqual(["E_RANGE parts.puff.nodes.glow.opacity"]);
  });

  it("部品の中の連番より後ろの出力は、使っていなくても、フレームの時刻で調べる", () => {
    const graph = base();
    graph.canvas = { size: [64, 48], frames: 12 };
    graph.parts = {
      burst: {
        nodes: {
          ...fading(),
          sheet: { type: "image.flipbook", in: "fade", cells: 5 },
          puffs: { type: "particle.emit", in: "sheet", cellMode: "life" },
          after: { type: "color.opacity", in: "puffs", opacity: "1 - frame / 4" },
        },
        outputs: { main: "puffs", late: "after" },
      },
    };
    graph.nodes = { b: { type: "part.burst" }, out: { type: "output.spritesheet", in: "b.main" } };
    expect(codes(graph)).toEqual(["E_RANGE parts.burst.nodes.after.opacity"]);
  });

  describe("描かない出力と、調べる時刻", () => {
    const dot = { type: "shape.circle" };
    const mass = { type: "color.opacity", in: "dot", opacity: "1 - frame / 4" };
    const book = (input: string): JsonObject => ({ type: "image.flipbook", in: input, cells: 5 });
    const emit = { type: "particle.emit", in: "sheet", cellMode: "life" };
    const graphOf = (parts: JsonObject, nodes: Record<string, JsonObject>): TestGraph => ({ ...base(), canvas: { size: [64, 48], frames: 12 }, parts, nodes });
    const output = (input: string): JsonObject => ({ type: "output.spritesheet", in: input });

    it("塊の絵を受け取る部品に、つないでいない出力があっても、塊をフレームの時刻では調べない", () => {
      const look = {
        inputs: ["spray", "body"],
        nodes: { glow: { type: "filter.glow", in: "spray" }, solo: { type: "filter.blur", in: "body", radiusPx: 1 } },
        outputs: { main: "glow", solo: "solo" },
      };
      const nodes = { dot, mass, sheet: book("mass"), puffs: emit, look: { type: "part.look", spray: "puffs", body: "mass" }, out: output("look.main") };
      expect(codes(graphOf({ look }, nodes))).toEqual([]);
      // つなげば、フレームの時刻でも描く。
      expect(codes(graphOf({ look }, { ...nodes, out: output("look.solo") }))).toContain("E_RANGE nodes.mass.opacity");
    });

    it("連番より後ろの、つないでいない出力が塊も使うとき、塊をフレームの時刻では調べない", () => {
      const nodes = { dot, mass, sheet: book("mass"), puffs: emit, check: { type: "composite.blend", a: "puffs", b: "mass" } };
      const burst = { nodes, outputs: { main: "puffs", check: "check" } };
      expect(codes(graphOf({ burst }, { b: { type: "part.burst" }, out: output("b.main") }))).toEqual([]);
      expect(codes(graphOf({ burst }, { b: { type: "part.burst" }, out: output("b.check") }))).toEqual(["E_RANGE parts.burst.nodes.mass.opacity"]);
    });

    it("つないでいない出力だけが使う入力の上流も、値を調べない", () => {
      const puff = { inputs: ["extra"], nodes: { dot, soft: { type: "filter.blur", in: "extra" } }, outputs: { body: "dot", halo: "soft" } };
      const nodes = { dot, mass, lump: { type: "part.puff", extra: "mass" }, sheet: book("lump.body"), puffs: emit };
      // 部品の入力は省けないので、つないだノードを W_UNREACHABLE にもしない（SPEC 12 章）。
      expect(codes(graphOf({ puff }, { ...nodes, out: output("puffs") }))).toEqual([]);
      expect(codes(graphOf({ puff, burst: { nodes, out: "puffs" } }, { b: { type: "part.burst" }, out: output("b") }))).toEqual([]);
    });

    it("連番の塊に使わない部品の出力は、つないでいなくても、フレームの時刻で調べる", () => {
      // 連番を中に持つ部品の、塊ではない出力。
      const burst = { nodes: { dot, sheet: book("dot"), puffs: emit, extra: mass }, outputs: { main: "puffs", extra: "extra" } };
      expect(codes(graphOf({ burst }, { b: { type: "part.burst" }, out: output("b.main") }))).toEqual(["E_RANGE parts.burst.nodes.extra.opacity"]);
      // 連番と並べて使う、別の部品。
      const other = { nodes: { dot, mass }, outputs: { body: "dot", halo: "mass" } };
      const outer = {
        nodes: { dot, sheet: book("dot"), puffs: emit, side: { type: "part.other" }, mix: { type: "composite.blend", a: "puffs", b: "side.body" } },
        out: "mix",
      };
      expect(codes(graphOf({ other, outer }, { o: { type: "part.outer" }, out: output("o") }))).toEqual(["E_RANGE parts.other.nodes.mass.opacity"]);
    });

    it("書いた値の誤りで展開できない部品の上流には、誤りを重ねて出さない", () => {
      const play = { inputs: ["in"], params: { c: { type: "int", value: 5 } }, nodes: { sheet: { ...book("in"), cells: "$c" }, puffs: emit }, out: "puffs" };
      const nodes = { dot, mass, p: { type: "part.play", in: "mass", c: 4.5 }, out: output("p") };
      expect(codes(graphOf({ play }, nodes))).toEqual(["E_TYPE nodes.p.c"]);
      // 上流の部品の、つないでいない出力も同じ。
      const puff = { nodes: { dot, mass }, outputs: { body: "dot", halo: "mass" } };
      expect(codes(graphOf({ play, puff }, { lump: { type: "part.puff" }, p: { ...nodes.p, in: "lump.body" }, out: nodes.out }))).toEqual(["E_TYPE nodes.p.c"]);
      // 連番の type の書き間違い。候補が 1 つに決まるので、上流は連番として調べる。
      const typo = { dot, mass, sheet: { ...book("mass"), type: "image.flipbok" }, puffs: emit, out: output("puffs") };
      expect(codes(graphOf({}, typo))).toEqual(["E_UNKNOWN_TYPE nodes.sheet.type"]);
    });

    it("塊に使う部品でも、出力につながらない孤立したノードは、フレームの時刻で調べる", () => {
      const puff = { nodes: { dot, mass }, out: "dot" };
      const graph = graphOf({ puff }, { lump: { type: "part.puff" }, sheet: book("lump"), puffs: emit, out: output("puffs") });
      expect(codes(graph)).toEqual(["E_RANGE parts.puff.nodes.mass.opacity", "W_UNREACHABLE parts.puff.nodes.mass"]);
    });
  });

  describe("コマの数を params にしたときの、スライダーの端（W_PARAM_RANGE）", () => {
    /** 値が 0 になるコマが式 opacity で決まる塊を、cells の数だけのコマで描くグラフ。 */
    const sliding = (opacity: string, cells: string | number, max = 16): TestGraph => {
      const graph = base();
      graph.canvas = { size: [64, 48], frames: 12 };
      graph.params = { n: { type: "int", value: 8, min: 4, max } };
      graph.nodes.soft = { type: "color.opacity", in: "dot", opacity };
      graph.nodes.sheet!.cells = cells;
      return graph;
    };

    it("コマの数も、端の値に合わせて調べる", () => {
      expect(codes(sliding("1 - frame / ($n - 1)", "$n"))).toEqual([]);
      expect(codes(sliding("1 - frame / $n", "$n + 1"))).toEqual([]);
      // コマの数が n に依らなければ、n だけが変わる。
      expect(codes(sliding("1 - frame / ($n - 1)", 8))).toEqual(["W_PARAM_RANGE nodes.soft.opacity"]);
    });

    it("コマの数だけに使う params の端で起きる誤りも、上流のノードに出す", () => {
      const graph = sliding("1 - frame / 7", "$n");
      expect(codes(graph)).toEqual(["W_PARAM_RANGE nodes.soft.opacity"]);
      expect(compile(graph).issues[0]!.message).toContain('params の "n" を 16（max）にすると、エラーになります');
      expect(compile(graph).issues[0]!.message).toContain("コマ 8");
      // 端の cells が範囲を外れるときは、連番のノードにだけ出す。
      expect(codes(sliding("1 - frame / 63", "$n", 65))).toEqual(["W_PARAM_RANGE nodes.sheet.cells"]);
    });

    it("部品の中でも、部品の調整値とコマの数の関係を、使う場所に合わせて調べる", () => {
      const puff = (opacity: string): JsonObject => ({
        params: { m: { type: "int", value: 8, min: 4, max: 16 } },
        nodes: { dot: { type: "shape.circle" }, fade: { type: "color.opacity", in: "dot", opacity } },
        out: "fade",
      });
      // 塊の調整値 m と、連番のコマの数に、同じ params を渡す。片方だけが変わることはない。
      const tied = sliding("1", "$n");
      tied.parts = { puff: puff("1 - frame / ($m - 1)") };
      tied.nodes = {
        lump: { type: "part.puff", m: "$n" },
        sheet: { type: "image.flipbook", in: "lump", cells: "$n" },
        puffs: { type: "particle.emit", in: "sheet", cellMode: "life" },
        out: { type: "output.spritesheet", in: "puffs" },
      };
      expect(codes(tied)).toEqual([]);
      // コマの数を決める params が、部品の中の式と合わなければ、定義の場所に出す。
      tied.parts = { puff: puff("1 - frame / 7 + $m * 0") };
      tied.nodes.lump = { type: "part.puff" };
      expect(codes(tied)).toEqual(["W_PARAM_RANGE parts.puff.nodes.fade.opacity"]);

      // 連番も部品の中に置く。連番を別の部品にしても同じ。
      const inside = sliding("1", 8);
      const burst = (book: Record<string, JsonObject>, out: string, opacity: string): JsonObject => {
        const { params, nodes } = puff(opacity) as { params: JsonObject; nodes: Record<string, JsonObject> };
        return { params, nodes: { ...nodes, ...book }, out };
      };
      const direct = { sheet: { type: "image.flipbook", in: "fade", cells: "$m" }, puffs: { type: "particle.emit", in: "sheet", cellMode: "life" } };
      const through = { puffs: { type: "part.play", in: "fade", c: "$m" } };
      const play: JsonObject = {
        inputs: ["in"],
        params: { c: { type: "int", value: 6 } },
        nodes: { sheet: { type: "image.flipbook", in: "in", cells: "$c" }, puffs: { type: "particle.emit", in: "sheet", cellMode: "life" } },
        out: "puffs",
      };
      inside.params = {};
      inside.nodes = { b: { type: "part.burst" }, out: { type: "output.spritesheet", in: "b" } };
      for (const [book, extra] of [[direct, {}], [through, { play }]] as const) {
        inside.parts = { burst: burst(book, "puffs", "1 - frame / ($m - 1)"), ...extra };
        expect(codes(inside)).toEqual([]);
        inside.parts = { burst: burst(book, "puffs", "1 - frame / 7"), ...extra };
        expect(codes(inside)).toEqual(["W_PARAM_RANGE parts.burst.nodes.fade.opacity"]);
      }
      // 使う側が別の params を渡すと、コマの数はその params で決まる。
      inside.params = { n: { type: "int", value: 8, min: 4, max: 16 } };
      inside.nodes.b = { type: "part.burst", m: "$n" };
      inside.parts = { burst: burst(through, "puffs", "1 - frame / ($n - 1)"), play };
      expect(codes(inside)).toEqual([]);
      // 誤りは、値を渡している場所に出す。
      inside.parts = { burst: burst(through, "puffs", "1 - frame / 7"), play };
      expect(codes(inside)).toEqual(["W_PARAM_RANGE nodes.b"]);
      // 部品の中の連番の上流は、既定値のコマの数でも調べる。既定の 8 コマのまま n だけを 4 にすると、定義が誤りになる。
      inside.parts = { burst: burst(direct, "puffs", "1 - frame / ($n - 1)") };
      expect(codes(inside)).toEqual(["W_PARAM_RANGE parts.burst.nodes.fade.opacity"]);
      inside.params = { n: { type: "int", value: 4 } };
      expect(codes(inside)).toEqual(["E_RANGE parts.burst.nodes.fade.opacity"]);
    });

    describe("部品を通したときも、値を書き換えて検証した結果と一致する", () => {
      const eight: JsonObject = { type: "int", value: 8, min: 4, max: 16 };
      const dot = { type: "shape.circle" };
      const fade = (opacity: string, input = "dot"): JsonObject => ({ type: "color.opacity", in: input, opacity });
      const book = (input: string, cells: string | number): JsonObject => ({ type: "image.flipbook", in: input, cells });
      const emit = { type: "particle.emit", in: "sheet", cellMode: "life" };
      const out = (input: string): JsonObject => ({ type: "output.spritesheet", in: input });
      const play = (c: JsonObject): JsonObject => ({ inputs: ["in"], params: { c }, nodes: { sheet: book("in", "$c"), puffs: emit }, out: "puffs" });
      const graphOf = (params: JsonObject, parts: JsonObject, nodes: Record<string, JsonObject>): TestGraph => ({
        ...base(),
        canvas: { size: [64, 48], frames: 12 },
        params,
        parts,
        nodes,
      });

      it("グラフの params と部品の調整値が同じ名前でも、区別する", () => {
        const puff = { params: { n: { type: "int", value: 8 } }, nodes: { dot, fade: fade("1 - frame / ($n - 1)") }, out: "fade" };
        const nodes = { lump: { type: "part.puff" }, sheet: book("lump", "$n"), puffs: emit, out: out("puffs") };
        expect(codes(graphOf({ n: eight }, { puff }, nodes))).toEqual(["W_PARAM_RANGE parts.puff.nodes.fade.opacity"]);
      });

      it("部品の調整値で決まるコマの数を、部品の外や、部品の中の部品にある塊にも使う", () => {
        const outside = graphOf({}, { play: play(eight) }, { dot, fade: fade("1 - frame / 7"), p: { type: "part.play", in: "fade" }, out: out("p") });
        expect(codes(outside)).toEqual(["W_PARAM_RANGE nodes.fade.opacity"]);
        expect(compile(outside).issues[0]!.message).toContain('params の "c"（部品 "play"）を 16（max）にすると、エラーになります');

        const puff = { nodes: { dot, fade: fade("1 - frame / 7") }, out: "fade" };
        const burst = { params: { m: eight }, nodes: { lump: { type: "part.puff" }, sheet: book("lump", "$m"), puffs: emit }, out: "puffs" };
        expect(codes(graphOf({}, { puff, burst }, { b: { type: "part.burst" }, out: out("b") }))).toEqual(["W_PARAM_RANGE parts.puff.nodes.fade.opacity"]);
      });

      it("端の値がコマの数として正しくなければ、その値を渡している場所にだけ出す", () => {
        const nodes = (c: string): Record<string, JsonObject> => ({ dot, fade: fade("1 - frame / 7"), p: { type: "part.play", in: "fade", c }, out: out("p") });
        const parts = { play: play({ type: "int", value: 8 }) };
        // 整数にならない。部品の既定値のコマの数では調べない。
        expect(codes(graphOf({ n: { type: "int", value: 8, max: 9 } }, parts, nodes("$n / 2")))).toEqual(["W_PARAM_RANGE nodes.p.c"]);
        // cells の範囲（64 まで）を外れる。
        expect(codes(graphOf({ n: { type: "int", value: 8, max: 65 } }, parts, nodes("$n")))).toEqual(["W_PARAM_RANGE nodes.p"]);
        // 部品の調整値の端なら、定義の中の連番に出す。名前付き出力のつなぎ先には出さない。
        const named = { ...play({ type: "int", value: 8, max: 65 }), outputs: { main: "puffs" } } as JsonObject;
        delete named.out;
        expect(codes(graphOf({}, { play: named }, { dot, p: { type: "part.play", in: "dot" }, out: out("p.main") }))).toEqual(["W_PARAM_RANGE parts.play.nodes.sheet.cells"]);
        // 範囲を外れたコマの数と、ほかの params を組み合わせた警告は出さない。
        const scaled = graphOf({ n: { type: "int", value: 8, max: 65 }, s: { type: "number", value: 0.5, max: 1 } }, {}, { dot, sheet: { ...book("dot", "$n"), cellScale: "$s" }, puffs: emit, out: out("puffs") });
        scaled.canvas = { size: [512, 512], frames: 12 };
        expect(codes(scaled)).toEqual(["W_PARAM_RANGE nodes.sheet.cells"]);
      });

      it("グラフの params を、塊に使う部品の調整値に渡しても、端を調べる", () => {
        const k: JsonObject = { type: "number", value: 1, min: 0.5, max: 2 };
        const puff = { params: { k }, nodes: { dot, fade: fade("1 - $k * frame / 4") }, out: "fade" };
        const rest = { sheet: book("lump", 5), puffs: emit };
        expect(codes(graphOf({ q: k }, { puff }, { lump: { type: "part.puff", k: "$q" }, ...rest, out: out("puffs") }))).toEqual(["W_PARAM_RANGE nodes.lump"]);
        expect(codes(graphOf({ q: { ...k, max: 1 } }, { puff }, { lump: { type: "part.puff", k: "$q" }, ...rest, out: out("puffs") }))).toEqual([]);
        // 部品の中で、外側の部品の調整値を渡すとき。
        const burst = { params: { m: k }, nodes: { lump: { type: "part.puff", k: "$m" }, ...rest }, out: "puffs" };
        expect(codes(graphOf({}, { puff, burst }, { b: { type: "part.burst" }, out: out("b") }))).toEqual(["W_PARAM_RANGE parts.burst.nodes.lump"]);
        // 既定値と同じ値を書いた場所も、端に動かす。
        expect(codes(graphOf({}, { play: play(eight) }, { dot, fade: fade("1 - frame / 7"), p: { type: "part.play", in: "fade", c: 8 }, out: out("p") }))).toEqual([
          "W_PARAM_RANGE nodes.fade.opacity",
        ]);
      });

      it("コマの数と一緒に部品の調整値が変わるときも、部品の中で使うほかの params との組み合わせを調べる", () => {
        const puff = { params: { m: { type: "int", value: 8 } }, nodes: { dot, fade: fade("1 - $k * frame / (4 + $m / 2)") }, out: "fade" };
        const params = { n: { type: "int", value: 8, max: 12 }, k: { type: "number", value: 0.5, max: 1 } };
        const graph = graphOf(params, { puff }, { lump: { type: "part.puff", m: "$n" }, sheet: book("lump", "$n"), puffs: emit, out: out("puffs") });
        expect(codes(graph)).toEqual(["W_PARAM_RANGE nodes.lump"]);
        expect(compile(graph).issues[0]!.message).toMatch(/"n" を 12（max）/);
        expect(compile(graph).issues[0]!.message).toMatch(/"k" を 1（max）/);
      });

      it("組み合わせのエラーは、ほかの組み合わせや、無関係な params の検査を止めない", () => {
        const four: JsonObject = { type: "int", value: 4, min: 3, max: 5 };
        const nodes = { dot, a: fade("($n + $m - 7) / 4"), b: fade("($n - $m + 1) / 4", "a"), sheet: book("b", "$n + $m"), puffs: emit, out: out("puffs") };
        // a は n と m の両方が最小のとき、b は n が最小、m が最大のときだけ、範囲を外れる。
        expect(codes(graphOf({ n: four, m: four }, {}, nodes))).toEqual(["W_PARAM_RANGE nodes.a.opacity", "W_PARAM_RANGE nodes.b.opacity"]);

        // 別々の params でコマの数が決まる連番を、3 個並べる。組み合わせは、連番ごとに調べる。
        const params: JsonObject = {};
        const many: Record<string, JsonObject> = { dot };
        let last = "dot";
        for (const index of [0, 1, 2]) {
          params[`a${index}`] = { type: "int", value: 4, max: 10 };
          params[`b${index}`] = { type: "int", value: 4, max: 10 };
          many[`sheet${index}`] = book("dot", `$a${index} * $b${index}`);
          many[`puffs${index}`] = { ...emit, in: `sheet${index}` };
          many[`mix${index}`] = { type: "composite.blend", a: last, b: `puffs${index}` };
          last = `mix${index}`;
        }
        expect(codes(graphOf(params, {}, { ...many, out: out(last) }))).toEqual([0, 1, 2].map((index) => `W_PARAM_RANGE nodes.sheet${index}.cells`));
      });

      it("同じ部品を複数の場所で使うとき、同時には起きない調整値の組み合わせでは警告しない", () => {
        const a: JsonObject = { type: "number", value: 0.3, max: 0.6 };
        const puff = { params: { a, b: a }, nodes: { dot, fade: fade("$a + $b + 0.01 * t") }, out: "fade" };
        const nodes = { left: { type: "part.puff", a: "$x" }, right: { type: "part.puff", b: "$x" }, mix: { type: "composite.blend", a: "left", b: "right" } };
        const graph = graphOf({ x: { type: "number", value: 0.3 } }, { puff }, { ...nodes, sheet: book("mix", 8), puffs: emit, out: out("puffs") });
        expect(codes(graph)).toEqual([]);
      });

      it("コマの数を決める params があっても、ほかの params の組み合わせを調べる", () => {
        const number = (value: number, min: number, max: number): JsonObject => ({ type: "number", value, min, max });
        const params = { a: number(0.2, 0, 0.6), b: number(0.8, 0.5, 1), c: number(1, 0.5, 1), d: number(0, 0, 0.5), n: eight };
        const curve = { type: "color.opacity", in: "dot", opacity: { from: "$c", to: "$d", start: "$a", end: "$b" } };
        expect(codes(graphOf(params, {}, { dot, curve, sheet: book("curve", "$n"), puffs: emit, out: out("puffs") }))).toEqual(["W_PARAM_RANGE nodes.curve.opacity"]);
        // コマの数と、ほかの params を同時に端にしたときだけ起きる誤り。
        const both = graphOf({ n: { type: "int", value: 8, max: 12 }, k: number(0.5, 0.5, 1) }, {}, { dot, fade: fade("1 - $k * frame / 8"), sheet: book("fade", "$n"), puffs: emit, out: out("puffs") });
        expect(codes(both)).toEqual(["W_PARAM_RANGE nodes.fade.opacity"]);
        expect(compile(both).issues[0]!.message).toContain('"n" を 12（max）、"k" を 1（max）にすると');
      });

      it("部品の調整値に式を渡していても、連番に関係がなければ、連番のないグラフと同じ警告を出す", () => {
        const dim = { inputs: ["in"], params: { k: { type: "number", value: 1, min: 0, max: 2 } }, nodes: { fade: fade("1 - $k * t", "in") }, out: "fade" };
        const params = { power: { type: "number", value: 1, min: 0, max: 2 } };
        const plain = { dot, d: { type: "part.dim", in: "dot", k: "$power" } };
        const flipbook = { sheet: book("dot", 4), puffs: emit, mix: { type: "composite.blend", a: "d", b: "puffs" } };
        expect(codes(graphOf(params, { dim }, { ...plain, out: out("d") }))).toEqual(["W_PARAM_RANGE parts.dim.nodes.fade.opacity"]);
        expect(codes(graphOf(params, { dim }, { ...plain, ...flipbook, out: out("mix") }))).toEqual(["W_PARAM_RANGE parts.dim.nodes.fade.opacity"]);
      });

      it("部品を深く入れ子にしても、検証の時間が指数で増えない", () => {
        // 1 段ごとに、調整値 2 個を、外側の 2 個から求める。経路の数は 2 の 20 乗になる。
        const own = { a: { type: "int", value: 4, max: 5 }, b: { type: "int", value: 4 } };
        const depth = 20;
        const parts: JsonObject = {};
        for (let level = 0; level < depth; level++) {
          const nodes: JsonObject = level === depth - 1 ? { sheet: book("in", "$a + $b"), last: emit } : { last: { type: `part.level${level + 1}`, in: "in", a: "$a + $b - 4", b: "$b + $a - $a" } };
          parts[`level${level}`] = { inputs: ["in"], params: own, nodes, out: "last" };
        }
        const graph = graphOf({}, parts, { dot, fade: fade("1 - t"), x: { type: "part.level0", in: "fade" }, out: out("x") });
        let checks = 0;
        const counting = new Map([...registry].map(([type, def]) => [type, type === "image.flipbook" ? { ...def, check: (...args: Parameters<NonNullable<typeof def.check>>) => (checks++, def.check?.(...args) ?? []) } : def]));
        expect(compileGraph(graph as unknown as JsonValue, counting).issues).toEqual([]);
        // 端にするのは a の最大だけなので、検証し直すのは 1 段に 1 回まで。1 回の検証で、連番のノードを調べるのは数回。
        expect(checks).toBeLessThan(10 * (depth + 1));
      });
    });
  });

  it("連番のないグラフでは、部品の定義を、これまでどおりフレームの時刻で調べる", () => {
    const graph = withPart();
    graph.nodes = { lump: { type: "part.puff" }, out: { type: "output.spritesheet", in: "lump" } };
    expect(codes(graph)).toEqual(["E_RANGE parts.puff.nodes.fade.opacity"]);
  });

  it("塊の部品も、連番を受け取る部品も、disabled にできる", () => {
    const lump = withPart();
    lump.nodes.lump!.disabled = true;
    expect(codes(lump)).toEqual([]);

    const burst = base();
    burst.parts = {
      burst: { inputs: ["in"], nodes: { p: { type: "particle.emit", in: "in", cellMode: "life" }, glow: { type: "filter.glow", in: "p" } }, out: "glow" },
    };
    burst.nodes.puffs = { type: "part.burst", in: "sheet" };
    expect(codes(burst)).toEqual([]);
    burst.nodes.puffs.disabled = true;
    expect(codes(burst)).toEqual([]);

    // 連番を受け取れない部品は、disabled にしても誤りのまま（部品でないノードと同じ）。
    burst.parts = { burst: { inputs: ["in"], nodes: { glow: { type: "filter.glow", in: "in" } }, out: "glow" } };
    expect(codes(burst)).toEqual(["E_FLIPBOOK nodes.puffs"]);
  });

  it("disabled の部品を通って連番が入れ子になるときも E_FLIPBOOK", () => {
    // plain は入力を使わない円。disabled にすると、どの出力も入力（sheet）をそのまま通すので、second の上流に sheet が入る。
    const graph = base();
    graph.parts = {
      split: {
        inputs: ["in"],
        nodes: { plainDot: { type: "shape.circle" }, p: { type: "particle.emit", in: "in", cellMode: "life" } },
        outputs: { plain: "plainDot", effect: "p" },
      },
    };
    graph.nodes.split = { type: "part.split", in: "sheet" };
    graph.nodes.second = { type: "image.flipbook", in: "split.plain", cells: 4 };
    graph.nodes.puffs = { type: "particle.emit", in: "second", cellMode: "life" };
    expect(codes(graph).filter((code) => code.startsWith("E_"))).toEqual([]);
    graph.nodes.split.disabled = true;
    expect(codes(graph).filter((code) => code.startsWith("E_"))).toEqual(["E_FLIPBOOK nodes.second.in"]);
  });
});

describe("連番のハッシュ", () => {
  const hashOf = (change: (graph: TestGraph) => void): string => {
    const graph = base();
    graph.params = { tint: "#ff0000", pattern: { type: "int", value: 3 } };
    graph.nodes.noise = { type: "noise.fbm", seed: "$pattern" };
    graph.nodes.warp = { type: "distort.displace", in: "soft", map: "noise" };
    graph.nodes.sheet!.in = "warp";
    graph.nodes.color = { type: "color.fill", in: "puffs", color: "$tint" };
    graph.nodes.out!.in = "color";
    change(graph);
    const { graph: compiled, issues } = compile(graph);
    expect(issues.filter((issue) => issue.severity === "error")).toEqual([]);
    return computeNodeFingerprints(compiled!, registry).get("sheet")!;
  };
  const original = hashOf(() => undefined);

  it("粒を重ねた後の色、粒の設定、フレーム数を変えても、同じ", () => {
    expect(hashOf((graph) => (graph.params.tint = "#00ff00"))).toBe(original);
    expect(hashOf((graph) => (graph.nodes.puffs!.count = 9))).toBe(original);
    expect(hashOf((graph) => Object.assign(graph.canvas, { frames: 12, fps: 30, loop: true }))).toBe(original);
  });

  it("上流、コマの数、コマの解像度を変えると、変わる", () => {
    const changed = [
      hashOf((graph) => (graph.params.pattern = { type: "int", value: 4 })),
      hashOf((graph) => (graph.nodes.sheet!.cells = 8)),
      hashOf((graph) => (graph.nodes.sheet!.cellScale = 1)),
      hashOf((graph) => (graph.canvas.size = [128, 96])),
    ];
    expect(new Set([original, ...changed]).size).toBe(5);
  });
});

describe("連番の警告", () => {
  it("W_CELL_CLIPPED は、端に達したコマの番号を示す", () => {
    const cell = (x: number): Uint8Array => {
      const pixels = new Uint8Array(8 * 8 * 4);
      pixels.fill(255, (3 * 8 + x) * 4, (3 * 8 + x) * 4 + 4);
      return pixels;
    };
    const stats = [cell(3), cell(0), cell(7), cell(4)].map((pixels, index) => frameStats(index, pixels, 8, 8));
    const [warning, ...rest] = cellWarnings("sheet", stats);
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({ code: "W_CELL_CLIPPED" });
    expect(warning!.message).toContain('"sheet"');
    expect(warning!.message).toContain("1〜2");
    // frames は、フレームの番号を書くキー。コマの番号とは混ぜない。
    expect(warning!.frames).toBeUndefined();
    expect(cellWarnings("sheet", stats.slice(0, 1))).toEqual([]);
  });

  const lint = (graph: TestGraph): string[] =>
    lintGraphText(JSON.stringify(graph), registry)
      .issues.filter((issue) => issue.code === "L_FLIPBOOK_SHADE" || issue.code === "L_LOOP_NON_PERIODIC")
      .map((issue) => `${issue.code} ${issue.path}`);

  it("連番に陰影を入れて粒を回すと L_FLIPBOOK_SHADE", () => {
    const graph = base();
    graph.nodes.soft = { type: "filter.shade", in: "dot" };
    expect(lint(graph)).toEqual([]);
    graph.nodes.puffs!.spin = 90;
    expect(lint(graph)).toEqual(["L_FLIPBOOK_SHADE nodes.soft"]);
    graph.nodes.puffs!.spin = 0;
    graph.nodes.puffs!.align = true;
    expect(lint(graph)).toEqual(["L_FLIPBOOK_SHADE nodes.soft"]);
  });

  it("連番の上流だけで使うノードは、ループの周期の検査から外す", () => {
    const graph = base();
    graph.canvas.loop = true;
    graph.nodes.noise = { type: "noise.fbm", evolve: { from: 0, to: 0.7 } };
    graph.nodes.soft = { type: "distort.displace", in: "dot", map: "noise" };
    expect(lint(graph)).toEqual([]);
    graph.nodes.both = { type: "composite.blend", a: "puffs", b: "noise" };
    graph.nodes.out!.in = "both";
    expect(lint(graph)).toEqual(["L_LOOP_NON_PERIODIC nodes.noise.evolve"]);
  });

  it("compile-shader は、連番のノードを、変換できないノードとして報告する", () => {
    const graph = base();
    graph.nodes.puffs = { type: "particle.emit", in: "sheet", cellMode: "life" };
    const { graph: compiled } = compile(graph);
    const result = exportGraphShader(compiled!, registry, "glsl", { name: "test" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.unsupportedNodes).toContainEqual(expect.objectContaining({ id: "sheet", reason: expect.stringContaining("連番") as string }));
  });
});
