// 部品（SPEC 2.6）。グラフファイルの parts と、それを使うノード（"type": "part.<名前>"）。ブラウザ不要。

import { describe, expect, it } from "vitest";
import { compileGraph, registry, resolveParams, traceGuides, type CompiledGraph, type Issue, type JsonObject, type JsonValue } from "../src/index";

/** 部品を 2 回使う、問題のないグラフ。各テストは、これを 1 か所だけ変える。 */
function base(): {
  version: number;
  canvas: JsonObject;
  params: Record<string, JsonValue>;
  parts: Record<string, { [key: string]: JsonValue; params: Record<string, JsonValue>; nodes: Record<string, JsonObject> }>;
  nodes: Record<string, JsonObject>;
} {
  return {
    version: 1,
    canvas: { size: [32, 32], frames: 4 },
    params: { reach: { type: "number", value: 0.3, min: 0.1, max: 0.4 } },
    parts: {
      orb: {
        label: "回る玉",
        params: { phase: { type: "number", value: 0, min: 0, max: 1 }, size: 0.05 },
        nodes: {
          ball: { type: "shape.circle", center: ["0.5 + $reach * cos(TAU * (t + $phase))", 0.5], radius: "$size" },
          soft: { type: "filter.blur", in: "ball", radiusPx: 1 },
        },
        out: "soft",
      },
    },
    nodes: {
      orbA: { type: "part.orb" },
      orbB: { type: "part.orb", phase: 0.5, size: "$reach * 0.2" },
      both: { type: "composite.layers", in1: "orbA", in2: "orbB" },
      out: { type: "output.spritesheet", in: "both" },
    },
  };
}

function check(graph: unknown): Issue[] {
  return compileGraph(graph as JsonValue, registry).issues;
}

function compile(graph: unknown, target?: string): CompiledGraph {
  const result = compileGraph(graph as JsonValue, registry, target !== undefined ? { target } : {});
  expect(result.issues).toEqual([]);
  return result.graph!;
}

function find(issues: Issue[], code: string): Issue {
  const issue = issues.find((candidate) => candidate.code === code);
  if (!issue) throw new Error(`${code} が出ていません。出たのは: ${issues.map((candidate) => `${candidate.code} ${candidate.path}`).join(", ") || "なし"}`);
  return issue;
}

describe("部品を使う", () => {
  it("使っているノードを、中のノードに展開する。ID は「<ノード ID>.<中のノード ID>」", () => {
    const graph = compile(base());
    expect(Object.keys(graph.nodes)).toEqual(["orbA.ball", "orbA.soft", "orbB.ball", "orbB.soft", "both", "out"]);
    expect(graph.order).toEqual(["orbA.ball", "orbA.soft", "orbB.ball", "orbB.soft", "both"]);
    // 中のつなぎは、展開した後の ID になる。部品を使っているノードへのつなぎは、部品の出力にするノードへ。
    expect(graph.nodes["orbB.soft"]!.inputs).toEqual({ in: "orbB.ball" });
    expect(graph.nodes.both!.inputs).toMatchObject({ in1: "orbA.soft", in2: "orbB.soft" });
    expect(graph.instances).toEqual({
      orbA: { part: "orb", out: "orbA.soft", nodes: ["orbA.ball", "orbA.soft"] },
      orbB: { part: "orb", out: "orbB.soft", nodes: ["orbB.ball", "orbB.soft"] },
    });
    expect(graph.nodes["orbA.ball"]!.type).toBe("shape.circle");
  });

  it("部品の調整値は、使う側に書いた値になる。書かなければ、既定値。グラフの調整値も、そのまま読める", () => {
    const graph = compile(base());
    const at = (id: string): Record<string, unknown> => resolveParams(graph.nodes[id]!, { t: 0, frame: 0, frames: 4 });
    // orbA は既定値（phase 0、size 0.05）。orbB は phase 0.5、size は $reach * 0.2 = 0.06。
    expect(at("orbA.ball").radius).toBeCloseTo(0.05, 12);
    expect(at("orbB.ball").radius).toBeCloseTo(0.06, 12);
    expect((at("orbA.ball").center as number[])[0]).toBeCloseTo(0.8, 12);
    expect((at("orbB.ball").center as number[])[0]).toBeCloseTo(0.2, 12);
  });

  it("部品の調整値は、同じ名前の params より優先になる", () => {
    const graph = base();
    graph.params.size = 0.2;
    graph.nodes.dim = { type: "color.opacity", in: "both", opacity: "$size" };
    graph.nodes.out = { type: "output.spritesheet", in: "dim" };
    const compiled = compile(graph);
    expect(resolveParams(compiled.nodes["orbA.ball"]!, 0).radius).toBeCloseTo(0.05, 12);
    expect(resolveParams(compiled.nodes.dim!, 0).opacity).toBeCloseTo(0.2, 12);
  });

  it("部品の入力に、つないだノードが入る。部品を、別の部品の入力にもつなげる", () => {
    const graph = base();
    graph.parts.shine = {
      inputs: ["in"],
      params: { strength: 1 },
      nodes: { glow: { type: "filter.glow", in: "in", strength: "$strength" } },
      out: "glow",
    };
    graph.nodes.lit = { type: "part.shine", in: "orbA", strength: 2 };
    graph.nodes.both = { type: "composite.layers", in1: "lit", in2: "orbB" };
    const compiled = compile(graph);
    expect(compiled.nodes["lit.glow"]!.inputs).toEqual({ in: "orbA.soft" });
    expect(resolveParams(compiled.nodes["lit.glow"]!, 0).strength).toBe(2);
    expect(compiled.nodes.both!.inputs).toMatchObject({ in1: "lit.glow" });
  });

  it("途中のノードを描くとき（target）は、部品を使っているノードの ID も、展開した後の ID も指定できる", () => {
    expect(compile(base(), "orbB").source).toBe("orbB.soft");
    expect(compile(base(), "orbB.ball").source).toBe("orbB.ball");
    expect(compile(base(), "orbB.ball").order).toEqual(["orbB.ball"]);
  });

  describe("部品を無効にする", () => {
    /** 入力の名前が in でない部品（fade）を、もう 1 つの部品（wrap）が、出力にしている。入力のない部品（disc、frame）も、同じ形。 */
    const nestedParts = (): ReturnType<typeof base> => {
      const graph = base();
      graph.params = {};
      graph.parts = {
        fade: { inputs: ["src"], params: {}, nodes: { dim: { type: "color.opacity", in: "src", opacity: 0.5 } }, out: "dim" },
        wrap: { inputs: ["src"], params: {}, nodes: { soft: { type: "filter.blur", in: "src" }, sub: { type: "part.fade", src: "soft" } }, out: "sub" },
        disc: { params: {}, nodes: { ball: { type: "shape.circle" } }, out: "ball" },
        frame: { params: {}, nodes: { sub: { type: "part.disc" } }, out: "sub" },
      };
      graph.nodes = {
        dot: { type: "shape.circle", radius: 0.2 },
        w: { type: "part.wrap", src: "dot" },
        f: { type: "part.frame" },
        both: { type: "composite.layers", in1: "w", in2: "f" },
        out: { type: "output.spritesheet", in: "both" },
      };
      return graph;
    };
    const disabledIds = (graph: CompiledGraph): string[] => Object.values(graph.nodes).flatMap((node) => (node.disabled ? [node.id] : []));

    it("出力が子部品でも、末端のノードまで無効になり、無効にした部品の入力を素通しする。入力がなければ、透明", () => {
      const graph = nestedParts();
      expect(disabledIds(compile(graph))).toEqual([]);
      graph.nodes.w!.disabled = true;
      graph.nodes.f!.disabled = true;
      const written = compile(graph);
      expect(disabledIds(written)).toEqual(["w.sub.dim", "f.sub.ball"]);
      expect(written.nodes["w.sub.dim"]!.inputs).toEqual({ in: "dot" });
      expect(written.nodes["f.sub.ball"]!.inputs).toEqual({});
      // 中のほかのノード（w.soft）は、描画に使われない。
      expect(written.order).toEqual(["dot", "w.sub.dim", "f.sub.ball", "both"]);

      // render --disable の指定も、グラフに書いたときと同じ。
      const flagged = compileGraph(nestedParts() as unknown as JsonValue, registry, { disabledNodes: new Set(["w", "f"]) });
      expect(flagged.issues).toEqual([]);
      expect(flagged.graph).toEqual(written);
    });

    it("3 段の入れ子と、名前付きの出力でも、末端のノードまで無効になる。出力でないノードは変わらない", () => {
      const graph = nestedParts();
      graph.parts.pair = {
        inputs: ["src"],
        params: {},
        nodes: { dim: { type: "part.fade", src: "src" }, ring: { type: "shape.ring" }, ringSoft: { type: "filter.blur", in: "ring" } },
        outputs: { front: "dim", back: "ringSoft" },
      } as unknown as (typeof graph.parts)[string];
      graph.parts.deep = {
        inputs: ["src"],
        params: {},
        nodes: { pair: { type: "part.pair", src: "src" } },
        outputs: { near: "pair.front", far: "pair.back" },
      } as unknown as (typeof graph.parts)[string];
      graph.nodes = {
        dot: { type: "shape.circle", radius: 0.2 },
        d: { type: "part.deep", src: "dot", disabled: true },
        out: { type: "output.spritesheet", in: "d.near", back: "d.far" },
      };
      const compiled = compileGraph(graph as unknown as JsonValue, registry);
      expect(compiled.issues.filter((issue) => issue.severity === "error")).toEqual([]);
      expect(disabledIds(compiled.graph!)).toEqual(["d.pair.dim.dim", "d.pair.ringSoft"]);
      expect(compiled.graph!.source).toBe("d.pair.dim.dim");
      expect(compiled.graph!.nodes["d.pair.dim.dim"]!.inputs).toEqual({ in: "dot" });
      expect(compiled.graph!.nodes["d.pair.ringSoft"]!.inputs).toEqual({ in: "dot" });
    });

    it("部品の定義の中で子部品を無効にすると、子部品の入力を素通しする。外側も無効なら、外側の入力を素通しする", () => {
      const graph = nestedParts();
      graph.parts.wrap!.nodes.sub!.disabled = true;
      const inner = compile(graph);
      expect(disabledIds(inner)).toEqual(["w.sub.dim"]);
      expect(inner.nodes["w.sub.dim"]!.inputs).toEqual({ in: "w.soft" });

      graph.nodes.w!.disabled = true;
      const outer = compile(graph);
      expect(disabledIds(outer)).toEqual(["w.sub.dim"]);
      expect(outer.nodes["w.sub.dim"]!.inputs).toEqual({ in: "dot" });
    });
  });

  it("部品の中の、状態を持つノードも、粒の位置を求められる", () => {
    const graph = base();
    graph.parts.burst = {
      params: { seed: { type: "int", value: 1 } },
      nodes: {
        dot: { type: "shape.circle", radius: 0.03 },
        fly: { type: "particle.simulate", in: "dot", count: 4, seed: "$seed", life: 1, stagger: 0, fadeIn: 0 },
      },
      out: "fly",
    };
    graph.nodes.sparks = { type: "part.burst", seed: 7 };
    graph.nodes.both = { type: "composite.layers", in1: "orbA", in2: "orbB", in3: "sparks" };
    const compiled = compile(graph);
    expect(compiled.pacers).toEqual(["sparks.fly"]);
    expect(traceGuides(compiled, registry, "sparks.fly")!.frames[1]).toHaveLength(4);
  });
});

describe("部品を、ノード定義の形で返す（エディタのインスペクタ用）", () => {
  it("入力と調整値を持つ。調整値の label が、説明になる。範囲は、スライダーの目安", () => {
    const graph = base();
    graph.parts.orb!.inputs = ["mask"];
    graph.parts.orb!.nodes.soft = { type: "composite.mask", in: "ball", mask: "mask" };
    graph.parts.orb!.params.phase = { type: "number", value: 0, min: 0, max: 1, label: "回り始める位置" };
    graph.nodes.orbA = { type: "part.orb", mask: "orbB" };
    graph.nodes.orbB = { type: "part.orb", mask: "orbA" };
    const { parts } = compileGraph(graph as unknown as JsonValue, registry);
    const def = parts.get("orb")!;
    expect(def.type).toBe("part.orb");
    expect(def.summary).toBe("回る玉");
    expect(Object.keys(def.inputs)).toEqual(["mask"]);
    expect(def.params.phase).toEqual({ kind: "number", default: 0, animatable: false, doc: "回り始める位置", min: 0, max: 1 });
    expect(def.params.size).toEqual({ kind: "number", default: 0.05, animatable: false, doc: "size" });
  });
});

describe("部品の定義の誤り", () => {
  it("E_PART: out がない", () => {
    const graph = base();
    delete graph.parts.orb!.out;
    const issue = find(check(graph), "E_PART");
    expect(issue.path).toBe("parts.orb.out");
    expect(issue.hint).toBe('"out": "soft" を追加する。');
  });

  it("E_BAD_REF: out が、中にないノードを指す", () => {
    const graph = base();
    graph.parts.orb!.out = "sofy";
    const issue = find(check(graph), "E_BAD_REF");
    expect(issue.path).toBe("parts.orb.out");
    expect(issue.hint).toBe('"soft" を使う。');
  });

  it("Wave 18: 部品の中で別部品をネスト利用できる。循環参照は E_CYCLE", () => {
    const nested = base();
    nested.parts.pair = {
      params: { spread: 0.25 },
      nodes: {
        one: { type: "part.orb", phase: 0 },
        two: { type: "part.orb", phase: "$spread" },
        mix: { type: "composite.layers", in1: "one", in2: "two" },
      },
      out: "mix",
    };
    nested.nodes = {
      duo: { type: "part.pair", spread: 0.5 },
      out: { type: "output.spritesheet", in: "duo" },
    };
    const compiled = compile(nested);
    expect(compiled.nodes["duo.one.ball"]?.type).toBe("shape.circle");
    expect(compiled.nodes["duo.two.ball"]?.type).toBe("shape.circle");
    expect(compiled.nodes["duo.mix"]?.inputs).toMatchObject({ in1: "duo.one.soft", in2: "duo.two.soft" });

    // 循環参照は E_CYCLE
    const cyclic = base();
    cyclic.parts.a = { params: {}, nodes: { b: { type: "part.b" } }, out: "b" };
    cyclic.parts.b = { params: {}, nodes: { a: { type: "part.a" } }, out: "a" };
    expect(find(check(cyclic), "E_CYCLE").path).toMatch(/^parts\./);
  });

  it("Wave 18: 部品の複数出力（outputs）を inst.outName で参照できる", () => {
    const graph = base();
    delete graph.parts.orb;
    delete graph.params.reach;
    graph.parts.dual = {
      params: {},
      nodes: {
        fg: { type: "shape.circle", radius: 0.15 },
        bg: { type: "shape.ring", radius: 0.3 },
      },
      out: "fg",
      outputs: { front: "fg", back: "bg" },
    };
    graph.nodes = {
      aura: { type: "part.dual" },
      out: { type: "output.spritesheet", in: "aura.front", back: "aura.back" },
    };
    const compiled = compile(graph);
    expect(compiled.source).toBe("aura.fg");
    expect(compiled.backSource).toBe("aura.bg");
    expect(compiled.instances.aura?.outputs).toEqual({ front: "aura.fg", back: "aura.bg" });
  });

  it("E_PART: 部品の中に、出力ノードを置く", () => {
    const graph = base();
    graph.parts.orb!.nodes.sheet = { type: "output.spritesheet", in: "soft" };
    expect(find(check(graph), "E_PART").path).toBe("parts.orb.nodes.sheet.type");
  });

  it("E_PART: 入力と、調整値や中のノードが、同じ名前", () => {
    const graph = base();
    graph.parts.orb!.inputs = ["phase", "ball"];
    const paths = check(graph)
      .filter((issue) => issue.code === "E_PART")
      .map((issue) => issue.path);
    expect(paths).toEqual(["parts.orb.params.phase", "parts.orb.nodes.ball"]);
  });

  it("E_PART: 出力の名前が、その出力にするノードではない、中のノードの ID と同じ", () => {
    const withOutputs = (outputs: JsonObject): Issue[] => {
      const graph = base();
      delete graph.parts.orb!.out;
      graph.parts.orb!.outputs = outputs;
      const first = `.${Object.keys(outputs)[0]}`;
      graph.nodes.both = { type: "composite.layers", in1: `orbA${first}`, in2: `orbB${first}` };
      // 使えない部品の出力につないだ箇所の E_BAD_REF は、数えない。
      return check(graph).filter((issue) => issue.severity === "error" && issue.code !== "E_BAD_REF");
    };
    // "orbA.ball" が、中のノードと出力のどちらを指すか、決まらない。
    const issues = withOutputs({ ball: "soft", edge: "soft" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "E_PART", path: "parts.orb.outputs.ball" });
    expect(issues[0]!.message).toContain('"ball"');
    expect(issues[0]!.hint).toBeTruthy();
    // 名前の入れ替えは、両方がエラー。
    expect(withOutputs({ ball: "soft", soft: "ball" }).map((issue) => issue.path)).toEqual(["parts.orb.outputs.ball", "parts.orb.outputs.soft"]);
    // 出力にするノードと同じ名前なら、使える。
    expect(withOutputs({ soft: "soft", core: "ball" })).toEqual([]);
  });

  it("E_PART: 出力の名前が、中で使っている別の部品の ID と同じ。その部品の、主ではない出力を指すときも", () => {
    const graph = base();
    graph.parts.pair = {
      params: {},
      nodes: { disc: { type: "shape.circle" }, ring: { type: "shape.ring" } },
      outputs: { front: "disc", back: "ring" },
    } as unknown as (typeof graph.parts)[string];
    const wrap = (outputs: JsonObject): Issue[] => {
      graph.parts.wrap = { params: {}, nodes: { sub: { type: "part.pair" } }, outputs } as unknown as (typeof graph.parts)[string];
      graph.nodes = { orbA: { type: "part.orb" }, w: { type: "part.wrap" }, both: { type: "composite.layers", in1: "orbA", in2: "w" }, out: { type: "output.spritesheet", in: "both" } };
      return check(graph).filter((issue) => issue.severity === "error");
    };
    expect(wrap({ sub: "sub.back" }).map((issue) => `${issue.code} ${issue.path}`)).toEqual(["E_PART parts.wrap.outputs.sub"]);
    expect(wrap({ sub: "sub" })).toEqual([]);
    expect(wrap({ near: "sub.front", far: "sub.back" })).toEqual([]);
  });

  it("E_NAME、E_UNKNOWN_KEY、E_STRUCTURE: 部品の名前、キー、形", () => {
    const graph = base() as unknown as { parts: Record<string, JsonValue>; nodes: Record<string, JsonObject> };
    graph.parts["Bad-name"] = { nodes: {}, out: "x" };
    graph.parts.list = [];
    (graph.parts.orb as JsonObject).output = "soft";
    const issues = check(graph);
    expect(find(issues, "E_NAME").path).toBe("parts.Bad-name");
    expect(find(issues, "E_STRUCTURE").path).toBe("parts.list");
    expect(find(issues, "E_UNKNOWN_KEY").hint).toBe('"outputs" を使う。');
  });

  it("中のノードの誤りは、定義の場所に、1 回だけ報告する（使っているノードの数だけ、重ねない）", () => {
    const graph = base();
    graph.parts.orb!.nodes.soft = { type: "filter.blur", in: "bal", radiusPx: 1 };
    const issues = check(graph).filter((issue) => issue.severity === "error");
    expect(issues.map((issue) => [issue.code, issue.path])).toEqual([["E_BAD_REF", "parts.orb.nodes.soft.in"]]);
    expect(issues[0]!.hint).toBe('"ball" を使う。');
  });

  it("中のノードは、部品の入力と、中のノードにだけつなげる（グラフのノードには、つなげない）", () => {
    const graph = base();
    graph.parts.orb!.nodes.soft = { type: "filter.blur", in: "both", radiusPx: 1 };
    expect(find(check(graph), "E_BAD_REF").path).toBe("parts.orb.nodes.soft.in");
  });

  it("E_CYCLE: 部品の中の循環", () => {
    const graph = base();
    graph.parts.orb!.nodes.ball = { type: "filter.blur", in: "soft" };
    const issue = find(check(graph), "E_CYCLE");
    expect(issue.path.startsWith("parts.orb.nodes.")).toBe(true);
  });

  it("W_UNUSED_PART、W_UNUSED_PARAM、W_UNREACHABLE: 使われていない部品、調整値、中のノード", () => {
    const graph = base();
    graph.parts.spare = { params: { extra: 1 }, nodes: { dot: { type: "shape.circle" }, lost: { type: "shape.ring" } }, out: "dot" };
    expect(check(graph).map((issue) => [issue.code, issue.path])).toEqual([
      ["W_UNREACHABLE", "parts.spare.nodes.lost"],
      ["W_UNUSED_PARAM", "parts.spare.params.extra"],
      ["W_UNUSED_PART", "parts.spare"],
    ]);
  });

  it("params を、部品の中だけで使っていても、W_UNUSED_PARAM にならない", () => {
    expect(check(base())).toEqual([]);
  });
});

describe("部品を使うノードの誤り", () => {
  it("E_UNKNOWN_TYPE: ない部品。近い名前を示す", () => {
    const graph = base();
    graph.nodes.orbB = { type: "part.orbb" };
    const issue = find(check(graph), "E_UNKNOWN_TYPE");
    expect(issue.path).toBe("nodes.orbB.type");
    expect(issue.message).toContain('このグラフの部品は "part.orb" です。');
    expect(issue.hint).toBe('"part.orb" を使う。');
  });

  it("E_UNKNOWN_KEY、E_TYPE: 部品にない調整値、型の違う値", () => {
    const graph = base();
    graph.nodes.orbA = { type: "part.orb", phaze: 0.2, size: "#ff0000" };
    const issues = check(graph);
    expect(find(issues, "E_UNKNOWN_KEY").hint).toBe('"phase" を使う。');
    expect(find(issues, "E_TYPE").path).toBe("nodes.orbA.size");
  });

  it("E_TYPE、E_EXPR: 部品の調整値に、動く値は書けない", () => {
    const tween = base();
    tween.nodes.orbA = { type: "part.orb", phase: { from: 0, to: 1 } };
    expect(find(check(tween), "E_TYPE").path).toBe("nodes.orbA.phase");
    const timed = base();
    timed.nodes.orbA = { type: "part.orb", phase: "t * 0.5" };
    expect(find(check(timed), "E_EXPR").path).toBe("nodes.orbA.phase");
  });

  it("E_MISSING_INPUT: 部品の入力を、つないでいない", () => {
    const graph = base();
    graph.parts.orb!.inputs = ["mask"];
    graph.parts.orb!.nodes.soft = { type: "composite.mask", in: "ball", mask: "mask" };
    graph.nodes.orbB = { type: "part.orb", mask: "orbA" };
    const issue = find(check(graph), "E_MISSING_INPUT");
    expect(issue.path).toBe("nodes.orbA.mask");
  });

  it("E_BAD_REF: 部品の中のノードには、外からつなげない", () => {
    const graph = base();
    graph.nodes.both = { type: "composite.layers", in1: "orbA.ball", in2: "orbB" };
    const issue = find(check(graph), "E_BAD_REF");
    expect(issue.path).toBe("nodes.both.in1");
    expect(issue.hint).toBe('"orbA" を使う（部品の出力につながる）。');
  });

  it("このノードに書いた値のときだけ起きる誤りは、使っているノードの場所に報告する", () => {
    const graph = base();
    // 既定値（size 0.05）では、ぼかしの半径は 5px で通る。半径は、厳密に 0〜64。
    graph.parts.orb!.nodes.soft = { type: "filter.glow", in: "ball", radiusPx: "$size * 100" };
    graph.nodes.orbB = { type: "part.orb", size: 0.9 };
    const errors = check(graph).filter((issue) => issue.severity === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe("nodes.orbB");
    expect(errors[0]!.message).toContain('部品 "orb" の中の "soft.radiusPx" が、このノードに書いた値では、エラーになります');
  });

  it("W_UNREACHABLE: 出力につながらない、部品を使っているノード。中のノードの数だけ、重ねない", () => {
    const graph = base();
    graph.nodes.orbC = { type: "part.orb", phase: 0.25 };
    expect(check(graph).map((issue) => [issue.code, issue.path])).toEqual([["W_UNREACHABLE", "nodes.orbC"]]);
  });

  it("W_UNREACHABLE: 出力（out）と名前付きの出力（outputs）のどれか 1 つでも使っている部品には、出さない", () => {
    const unreachable = (output: JsonObject, wrap: JsonObject = {}): string[] => {
      const graph = base();
      graph.parts.pair = {
        inputs: ["src"],
        params: {},
        nodes: { dim: { type: "color.opacity", in: "src" }, ring: { type: "shape.ring" }, edge: { type: "filter.blur", in: "ring" } },
        out: "dim",
        outputs: { front: "ring", back: "edge" },
      } as unknown as (typeof graph.parts)[string];
      graph.nodes = {
        orb: { type: "part.orb" },
        dot: { type: "shape.circle" },
        w: { type: "part.pair", src: "dot", ...wrap },
        out: { type: "output.spritesheet", in: "orb", ...output },
      };
      const issues = check(graph);
      expect(issues.filter((issue) => issue.code !== "W_UNREACHABLE")).toEqual([]);
      return issues.map((issue) => issue.path);
    };
    expect(unreachable({ back: "w" })).toEqual([]);
    expect(unreachable({ back: "w" }, { disabled: true })).toEqual([]);
    // dot を使うのは主出力だけ。それでも、部品の入力は省けないので、使っている部品につないだノードには出さない。
    expect(unreachable({ back: "w.front" })).toEqual([]);
    expect(unreachable({ back: "w.back" })).toEqual([]);
    // どの出力も使っていなければ、これまでどおり警告する。
    expect(unreachable({})).toEqual(["nodes.dot", "nodes.w"]);
  });

  it("W_UNREACHABLE: 無効にした部品の、素通ししない入力の上流には出さない。使っていない部品の上流には出す", () => {
    const graph = base();
    graph.parts.masked = {
      inputs: ["in", "mask"],
      params: {},
      nodes: { m: { type: "composite.mask", in: "in", mask: "mask" } },
      out: "m",
    } as unknown as (typeof graph.parts)[string];
    graph.nodes = {
      orb: { type: "part.orb" },
      ring: { type: "shape.ring" },
      cut: { type: "filter.blur", in: "ring" },
      inner: { type: "part.masked", in: "orb", mask: "cut" },
      w: { type: "part.masked", in: "orb", mask: "inner", disabled: true },
      // w2 は使っていない。名前の先頭が w と同じでも、取り違えない。lone は、w2 だけにつながる。
      lone: { type: "shape.circle" },
      w2: { type: "part.masked", in: "orb", mask: "lone" },
      out: { type: "output.spritesheet", in: "w" },
    };
    const { graph: compiled, issues } = compileGraph(graph as unknown as JsonValue, registry);
    expect(issues.map((issue) => `${issue.code} ${issue.path}`)).toEqual(["W_UNREACHABLE nodes.lone", "W_UNREACHABLE nodes.w2"]);
    // 描く順には、素通しする入力の上流だけが入る。
    expect(compiled!.order).toEqual(["orb.ball", "orb.soft", "w.m"]);
  });

  it("E_CYCLE: 部品をまたぐ循環", () => {
    const graph = base();
    graph.parts.orb!.inputs = ["mask"];
    graph.parts.orb!.nodes.soft = { type: "composite.mask", in: "ball", mask: "mask" };
    graph.nodes.orbA = { type: "part.orb", mask: "both" };
    graph.nodes.orbB = { type: "part.orb", mask: "orbA" };
    expect(find(check(graph), "E_CYCLE").message).toContain("循環があります");
  });
});
