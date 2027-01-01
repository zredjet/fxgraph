import { describe, expect, it } from "vitest";
import { compileGraph, createRegistry, defineNode, isAnimatable, p, registry, type JsonValue } from "../src/index";
import { fragmentSource, uniformDeclarations } from "../src/nodes/glsl";

describe("レジストリ", () => {
  it("全 112 ノードが登録されている（SPEC 8 章 + Wave 18〜22、14.7 の連番、断面を積む立体）", () => {
    expect([...registry.keys()]).toEqual([
      "shape.circle",
      "shape.ring",
      "shape.arc",
      "shape.crescent",
      "shape.rect",
      "shape.border",
      "shape.polygon",
      "shape.star",
      "shape.line",
      "shape.bolt",
      "shape.curve",
      "shape.crack",
      "shape.spiral",
      "shape.drop",
      "shape.gear",
      "shape.blob",
      "shape.primitive3d",
      "shape.rune",
      "gradient.linear",
      "gradient.radial",
      "gradient.angular",
      "noise.fbm",
      "noise.voronoi",
      "noise.curl",
      "noise.ridged",
      "noise.warp",
      "pattern.grid",
      "pattern.rays",
      "pattern.caustics",
      "pattern.truchet",
      "pattern.speedlines",
      "pattern.ripple",
      "pattern.sparkle",
      "image.load",
      "image.atlas",
      "image.flipbook",
      "image.volume",
      "transform.affine",
      "transform.radial",
      "transform.tile",
      "transform.mirror",
      "distort.displace",
      "distort.flow",
      "distort.ribbon",
      "distort.refract",
      "distort.shatter",
      "distort.smear",
      "distort.bend",
      "distort.polar",
      "distort.swirl",
      "distort.pinch",
      "distort.wave",
      "distort.perspective",
      "distort.glitch",
      "distort.mosaic",
      "particle.emit",
      "particle.simulate",
      "sim.fluid",
      "sim.wave",
      "sim.reaction",
      "filter.glow",
      "filter.bloom",
      "filter.lensFlare",
      "filter.glint",
      "filter.godRays",
      "filter.innerGlow",
      "filter.blur",
      "filter.bokeh",
      "filter.motionBlur",
      "filter.outline",
      "filter.edge",
      "filter.contour",
      "filter.sdf",
      "filter.dropShadow",
      "filter.bevel",
      "filter.halftone",
      "filter.painterly",
      "filter.crt",
      "filter.pixelSort",
      "filter.threshold",
      "filter.metaball",
      "filter.dissolve",
      "filter.pixelate",
      "filter.pixelClean",
      "filter.chromatic",
      "filter.shade",
      "filter.relight",
      "filter.iridescence",
      "filter.normalMap",
      "filter.morphology",
      "filter.trail",
      "filter.echo",
      "color.ramp",
      "color.opacity",
      "color.fill",
      "color.hsv",
      "color.levels",
      "color.curves",
      "color.tonemap",
      "color.quantize",
      "color.dither",
      "color.paletteSwap",
      "color.channel",
      "composite.blend",
      "composite.layers",
      "composite.mask",
      "composite.sdf",
      "output.spritesheet",
      "output.gif",
      "output.sequence",
      "output.apng",
      "output.webp",
    ]);
  });

  it("gizmos 宣言があるノードはすべて実在するパラメータ名を参照する", () => {
    let gizmoNodes = 0;
    for (const def of registry.values()) {
      if (!def.gizmos || def.gizmos.length === 0) continue;
      gizmoNodes++;
      for (const g of def.gizmos) {
        if (g.kind === "point" || g.kind === "hline") {
          expect(def.params[g.param], `${def.type}.${g.param}`).toBeDefined();
        } else if (g.kind === "radius") {
          expect(def.params[g.param], `${def.type}.${g.param}`).toBeDefined();
          if (g.center) expect(def.params[g.center], `${def.type}.${g.center}`).toBeDefined();
        } else if (g.kind === "line") {
          expect(def.params[g.start], `${def.type}.${g.start}`).toBeDefined();
          expect(def.params[g.end], `${def.type}.${g.end}`).toBeDefined();
        } else if (g.kind === "bezier") {
          expect(def.params[g.start], `${def.type}.${g.start}`).toBeDefined();
          expect(def.params[g.control1], `${def.type}.${g.control1}`).toBeDefined();
          expect(def.params[g.control2], `${def.type}.${g.control2}`).toBeDefined();
          expect(def.params[g.end], `${def.type}.${g.end}`).toBeDefined();
        }
      }
    }
    expect(gizmoNodes).toBeGreaterThanOrEqual(14);
  });

  it("全ノードに summary があり、全パラメータと全入力に doc がある", () => {
    for (const def of registry.values()) {
      expect(def.summary.length, def.type).toBeGreaterThan(0);
      for (const [name, param] of Object.entries(def.params)) expect(param.doc.length, `${def.type}.${name}`).toBeGreaterThan(0);
      for (const [name, input] of Object.entries(def.inputs)) expect(input.doc.length, `${def.type}.${name}`).toBeGreaterThan(0);
    }
  });

  it("出力ノードは 5 種類", () => {
    const outputs = [...registry.values()].filter((def) => def.impl.kind === "output").map((def) => def.type);
    expect(outputs).toEqual(["output.spritesheet", "output.gif", "output.sequence", "output.apng", "output.webp"]);
  });

  it("seed はアニメーション不可。int、enum、gradient は常に不可", () => {
    expect(isAnimatable(registry.get("noise.fbm")!.params.seed!)).toBe(false);
    expect(isAnimatable(registry.get("noise.fbm")!.params.octaves!)).toBe(false);
    expect(isAnimatable(registry.get("noise.fbm")!.params.scale!)).toBe(true);
    expect(isAnimatable(registry.get("composite.blend")!.params.mode!)).toBe(false);
    expect(isAnimatable(registry.get("color.ramp")!.params.stops!)).toBe(false);
  });

  it("出力ノード以外の全ノードに使用例（example）があり、どれも検証を通る", () => {
    for (const def of registry.values()) {
      if (def.impl.kind === "output") continue;
      expect(def.example, def.type).toBeDefined();
      const inputs = Object.fromEntries(Object.keys(def.inputs).map((name) => [name, "source"]));
      const graph = {
        version: 1,
        canvas: { size: [32, 32], frames: 4 },
        nodes: {
          ...(Object.keys(inputs).length > 0 ? { source: { type: "shape.circle" } } : {}),
          // 使用例に入力の仮の名前（"<2 枚目のノード ID>" など）が書かれていても、実在するノードにつなぐ。
          target: { type: def.type, ...def.example, ...inputs },
          // 連番のノードは、粒の in にだけつなげる（SPEC 14.7）。
          ...(def.impl.kind === "flipbook" ? { grains: { type: "particle.simulate", in: "target", cellMode: "life" } } : {}),
          out: { type: "output.spritesheet", in: def.impl.kind === "flipbook" ? "grains" : "target" },
        },
      };
      expect(compileGraph(graph as JsonValue, registry).issues, def.type).toEqual([]);
    }
  });

  it("状態を持つノードは 6 種類（SPEC 14.2 + Wave 18 sim.fluid + Wave 19 sim.wave / sim.reaction）", () => {
    expect([...registry.values()].filter((def) => def.stateful).map((def) => def.type)).toEqual([
      "particle.simulate",
      "sim.fluid",
      "sim.wave",
      "sim.reaction",
      "filter.trail",
      "filter.echo",
    ]);
    // 出る時刻を決めるパラメータは、動かせない。動かすと、出る時刻そのものがフレームごとに変わる。
    for (const name of ["start", "life", "lifeJitter", "stagger", "subLife"]) expect(isAnimatable(registry.get("particle.simulate")!.params[name]!), name).toBe(false);
    expect(isAnimatable(registry.get("particle.simulate")!.params.origin!)).toBe(true);
  });

  it("distort.displace の map は折り返しで読む", () => {
    // 繰り返しで読むと、周期的でない map の端と端がつながらず、ずらした先がキャンバスの端をまたぐ位置
    // （x = 0.63、y = 0.39）にまっすぐな段差が出る。Phase 0 の検証で見つかった。
    expect(registry.get("distort.displace")!.inputs.map!.wrap).toBe("mirror");
  });

  it("同じ type を 2 回登録できない", () => {
    const def = registry.get("shape.circle")!;
    expect(() => createRegistry([def, def])).toThrow("shape.circle");
  });
});

describe("defineNode", () => {
  const fragment = "vec4 node(vec2 uv) { return vec4(0.0); }";

  it("入力の既定は、必須、端は延長、線形補間", () => {
    const def = defineNode({ type: "test.node", summary: "テスト", inputs: { in: { doc: "入力" } }, params: {}, fragment });
    expect(def.inputs.in).toEqual({ doc: "入力", optional: false, wrap: "clamp", filter: "linear", sheet: null });
    expect(def.category).toBe("test");
  });

  it.each([
    ["type の形が違う", () => defineNode({ type: "nodot", summary: "x", inputs: {}, params: {}, fragment })],
    ["summary が空", () => defineNode({ type: "test.node", summary: " ", inputs: {}, params: {}, fragment })],
    ["予約された名前", () => defineNode({ type: "test.node", summary: "x", inputs: {}, params: { size: p.number({ default: 1, doc: "x" }) }, fragment })],
    ["予約された名前（組み込みの uniform u_loop に重複する）", () => defineNode({ type: "test.node", summary: "x", inputs: {}, params: { loop: p.bool({ default: false, doc: "x" }) }, fragment })],
    ["入力とパラメータが同じ名前", () => defineNode({ type: "test.node", summary: "x", inputs: { amount: { doc: "x" } }, params: { amount: p.number({ default: 1, doc: "x" }) }, fragment })],
    ["既定値が厳密な範囲の外", () => defineNode({ type: "test.node", summary: "x", inputs: {}, params: { amount: p.number({ default: 2, hardMax: 1, doc: "x" }) }, fragment })],
    ["enum の既定値が選択肢にない", () => defineNode({ type: "test.node", summary: "x", inputs: {}, params: { mode: p.enum({ default: "c", options: ["a", "b"], doc: "x" }) }, fragment })],
    ["output. で始まるのに出力ノードでない", () => defineNode({ type: "output.thing", summary: "x", inputs: {}, params: {}, fragment })],
    ["状態を持たないノードに state がある", () => defineNode({ type: "test.node", summary: "x", inputs: { in: { doc: "x" } }, params: {}, state: () => 0, render: (ctx) => ctx.inputs.in })],
  ])("定義の誤りは例外にする: %s", (_name, define) => {
    expect(define).toThrow("ノード定義");
  });
});

describe("状態を持つノードの定義（SPEC 14.2）", () => {
  it("stateful を付けると、状態を持つノードになる。state は、状態の初期値を作る", () => {
    const def = defineNode({
      type: "test.counter",
      summary: "テスト",
      inputs: { in: { doc: "入力" } },
      params: { substeps: p.int({ default: 2, doc: "x" }) },
      stateful: true,
      state: () => ({ count: 0 }),
      substeps: (params) => params.substeps,
      render(ctx) {
        ctx.setState({ count: ctx.state.count + 1 });
        return ctx.previous ?? ctx.inputs.in;
      },
    });
    expect(def.stateful).toBe(true);
    expect(def.impl.kind === "render" && def.impl.state?.()).toEqual({ count: 0 });
    expect(def.impl.kind === "render" && def.impl.substeps?.({ substeps: 3 })).toBe(3);
  });

  it("付けなければ、状態を持たない", () => {
    const def = defineNode({ type: "test.plain", summary: "テスト", inputs: { in: { doc: "入力" } }, params: {}, render: (ctx) => ctx.inputs.in });
    expect(def.stateful).toBe(false);
    expect(registry.get("filter.glow")!.stateful).toBe(false);
    expect(registry.get("shape.circle")!.stateful).toBe(false);
  });
});

describe("シェーダーの枠組み", () => {
  it("定義から uniform の宣言を作る", () => {
    const def = defineNode({
      type: "test.all",
      summary: "テスト",
      inputs: { in: { doc: "入力" } },
      params: {
        amount: p.number({ default: 1, doc: "x" }),
        count: p.int({ default: 1, doc: "x" }),
        flip: p.bool({ default: false, doc: "x" }),
        center: p.vec2({ default: [0, 0], doc: "x" }),
        tint: p.color({ default: "#fff", doc: "x" }),
        blendMode: p.enum({ default: "add", options: ["add", "softLight"], doc: "x" }),
        stops: p.gradient({ default: ["#000", "#fff"], doc: "x" }),
      },
      fragment: "vec4 node(vec2 uv) { return vec4(0.0); }",
    });
    expect(uniformDeclarations(def).split("\n")).toEqual([
      "uniform sampler2D u_in;",
      "uniform float u_amount;",
      "uniform int u_count;",
      "uniform bool u_flip;",
      "uniform vec2 u_center;",
      "uniform vec4 u_tint;",
      "uniform int u_blendMode;",
      "const int BLEND_MODE_ADD = 0;",
      "const int BLEND_MODE_SOFT_LIGHT = 1;",
      "uniform sampler2D u_stops;",
    ]);
  });

  it("決定性の規則: GLSL で sin を使った疑似乱数を使わない（SPEC 6 章）", () => {
    for (const def of registry.values()) {
      if (def.impl.kind !== "fragment") continue;
      const source = fragmentSource(def.impl.fragment, uniformDeclarations(def));
      expect(source, def.type).not.toMatch(/fract\s*\(\s*sin/);
      expect(source.startsWith("#version 300 es"), def.type).toBe(true);
    }
  });
});
