import { describe, expect, it } from "vitest";
import { compileGraph, exportGraphShader, registry, type JsonValue } from "../src/index";

describe("Wave 19 コア機能（新 6 ノード・emissive 出力・color uniform シェーダ変換）", () => {
  it("新 6 ノード（sim.wave / sim.reaction / shape.rune / color.curves / filter.glint / distort.mosaic）がすべて検証・コンパイルを通る", () => {
    const graph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 8, fps: 24, loop: true },
      nodes: {
        rune: {
          type: "shape.rune",
          radius: 0.4,
          rings: 2,
          sides: 6,
          starStep: 2,
          glyphs: 12,
          seed: 7,
        },
        wave: {
          type: "sim.wave",
          in: "rune",
          speed: 0.4,
          damping: 0.96,
          outputMode: "caustics",
        },
        react: {
          type: "sim.reaction",
          in: "rune",
          preset: "coral",
          steps: 6,
        },
        mosaic: {
          type: "distort.mosaic",
          in: "react",
          cells: 12,
          refract: 0.03,
          edgeMode: "highlight",
        },
        curves: {
          type: "color.curves",
          in: "mosaic",
          look: "cyber",
          contrast: 1.25,
          highlight: 0.15,
        },
        glint: {
          type: "filter.glint",
          in: "curves",
          spikes: 6,
          lengthPx: 20,
          chromatic: 0.3,
        },
        mix: {
          type: "composite.blend",
          a: "glint",
          b: "wave",
          mode: "screen",
        },
        out: {
          type: "output.spritesheet",
          in: "mix",
          emissive: "glint",
        },
      },
    };
    const res = compileGraph(graph, registry);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(res.graph).not.toBeNull();
    expect(res.graph!.emissiveSource).toBe("glint");
    expect(res.graph!.order).toContain("rune");
    expect(res.graph!.order).toContain("wave");
    expect(res.graph!.order).toContain("react");
    expect(res.graph!.order).toContain("mosaic");
    expect(res.graph!.order).toContain("curves");
    expect(res.graph!.order).toContain("glint");
  });

  it("output.spritesheet / output.sequence の emissive 入力が未接続の上流も評価順に含め、複数出力間の不一致は E_OUTPUT にする", () => {
    const okGraph: JsonValue = {
      version: 1,
      canvas: { size: [32, 32], frames: 4 },
      nodes: {
        body: { type: "shape.circle", radius: 0.3 },
        core: { type: "shape.circle", radius: 0.12 },
        coreCol: { type: "color.fill", in: "core", color: "#ffee88" },
        outSheet: { type: "output.spritesheet", in: "body", emissive: "coreCol" },
        outSeq: { type: "output.sequence", in: "body", emissive: "coreCol" },
      },
    };
    const okRes = compileGraph(okGraph, registry);
    expect(okRes.issues).toEqual([]);
    expect(okRes.graph!.emissiveSource).toBe("coreCol");
    expect(okRes.graph!.order).toContain("core");
    expect(okRes.graph!.order).toContain("coreCol");

    const mismatchGraph: JsonValue = {
      version: 1,
      canvas: { size: [32, 32], frames: 4 },
      nodes: {
        body: { type: "shape.circle", radius: 0.3 },
        core: { type: "shape.circle", radius: 0.12 },
        outSheet: { type: "output.spritesheet", in: "body", emissive: "core" },
        outSeq: { type: "output.sequence", in: "body" },
      },
    };
    const badRes = compileGraph(mismatchGraph, registry);
    expect(badRes.issues.some((i) => i.code === "E_OUTPUT")).toBe(true);
  });

  it("exportGraphShader は color 型 params を Godot source_color / Unity Color / GLSL vec4 uniform として出力し、新単一パス 4 ノードを全ターゲットへ変換できる", () => {
    const rawGraph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 12, fps: 24, loop: true },
      params: {
        accent: "#ff66cc",
        core: { type: "color", value: "#fff2cc", label: "芯の色" },
        cells: { type: "number", value: 10, min: 4, max: 24 },
      },
      nodes: {
        rune: { type: "shape.rune", radius: 0.38, sides: 5, starStep: 2 },
        ramp: {
          type: "color.ramp",
          in: "rune",
          stops: [
            [0, "#00000000"],
            [0.45, "$accent"],
            [1, "$core"],
          ],
        },
        tint: {
          type: "color.fill",
          in: "rune",
          color: "mix($accent, $core, 0.4)",
        },
        blend: { type: "composite.blend", a: "ramp", b: "tint", mode: "screen" },
        mosaic: { type: "distort.mosaic", in: "blend", cells: "$cells", refract: 0.02 },
        curves: { type: "color.curves", in: "mosaic", look: "arcane", contrast: 1.2 },
        glint: { type: "filter.glint", in: "curves", spikes: 4, lengthPx: 18, chromatic: 0.2 },
        out: { type: "output.spritesheet", in: "glint" },
      },
    };

    const compiled = compileGraph(rawGraph, registry);
    expect(compiled.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(compiled.graph).not.toBeNull();

    // Godot 4
    const godot = exportGraphShader(compiled.graph!, registry, "godot", { name: "rune_fx", rawGraph });
    expect(godot.ok).toBe(true);
    if (godot.ok) {
      expect(godot.code).toContain("uniform vec4 u_param_accent : source_color");
      expect(godot.code).toContain("uniform vec4 u_param_core : source_color");
      expect(godot.code).toContain("uniform float u_param_cells");
      expect(godot.code).toContain("fx_premul(u_param_accent)");
      expect(godot.uniforms.find((u) => u.paramName === "accent")?.isColor).toBe(true);
      expect(godot.uniforms.find((u) => u.paramName === "core")?.isColor).toBe(true);
    }

    // Unity URP
    const unity = exportGraphShader(compiled.graph!, registry, "unity", { name: "rune_fx", rawGraph });
    expect(unity.ok).toBe(true);
    if (unity.ok) {
      expect(unity.code).toContain('u_param_accent ("accent", Color)');
      expect(unity.code).toContain('u_param_core ("core", Color)');
      expect(unity.code).toContain("float4 u_param_accent;");
      expect(unity.code).toContain("fx_premul(u_param_core)");
    }

    // GLSL ES 3.00
    const glsl = exportGraphShader(compiled.graph!, registry, "glsl", { name: "rune_fx", rawGraph });
    expect(glsl.ok).toBe(true);
    if (glsl.ok) {
      expect(glsl.code).toContain("uniform vec4 u_param_accent;");
      expect(glsl.code).toContain("uniform vec4 u_param_core;");
      expect(glsl.code).toContain("uniform float u_param_cells;");
    }
  });

  it("exportGraphShader はステートフルな sim.wave / sim.reaction を明示エラーで弾く", () => {
    const rawGraph: JsonValue = {
      version: 1,
      canvas: { size: [32, 32], frames: 6 },
      nodes: {
        src: { type: "shape.circle", radius: 0.2 },
        w: { type: "sim.wave", in: "src" },
        out: { type: "output.spritesheet", in: "w" },
      },
    };
    const compiled = compileGraph(rawGraph, registry);
    expect(compiled.graph).not.toBeNull();
    const out = exportGraphShader(compiled.graph!, registry, "godot", { rawGraph });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.unsupportedNodes.map((n) => n.type)).toEqual(["sim.wave"]);
    }
  });
});
