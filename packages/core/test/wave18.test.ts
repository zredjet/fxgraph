// Wave 18 コア機能テスト: enum/gradient params, optical flow, native shader export, animated image.load

import { describe, expect, it } from "vitest";
import {
  compileGraph,
  computeOpticalFlowFrames,
  exportGraphShader,
  generateFlowBlendShader,
  registry,
  resolveParams,
  type JsonValue,
} from "../src/index";

describe("Wave 18: params 型拡張（enum / gradient）", () => {
  it("enum と gradient の params をノードから $ 参照でき、variants でも上書きできる", () => {
    const graph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 4 },
      params: {
        blendMode: { type: "enum", value: "add", options: ["normal", "add", "screen"], label: "合成" },
        rampPalette: { type: "gradient", value: ["#00000000", "#ff6600", "#ffffff"], label: "炎の帯" },
      },
      variants: {
        ice: {
          blendMode: "screen",
          rampPalette: ["#00000000", "#40b0ff", "#e8fbff"],
        },
      },
      nodes: {
        a: { type: "shape.circle", radius: 0.2 },
        b: { type: "shape.ring", radius: 0.3 },
        mix: { type: "composite.blend", a: "a", b: "b", mode: "$blendMode" },
        col: { type: "color.ramp", in: "mix", stops: "$rampPalette" },
        out: { type: "output.spritesheet", in: "col" },
      },
    };
    const res = compileGraph(graph, registry);
    expect(res.issues).toEqual([]);
    expect(res.graph).not.toBeNull();
    const mixResolved = resolveParams(res.graph!.nodes.mix!, 0);
    // composite.blend options: ["normal", "add", "screen", ...] → "add" is index 1
    expect(mixResolved.mode).toBe(1);
    const colResolved = resolveParams(res.graph!.nodes.col!, 0);
    expect((colResolved.stops as { stops: unknown[] }).stops).toHaveLength(3);
  });

  it("enum params で選択肢外の値や、不正な variant 上書きをエラーにする", () => {
    const bad: JsonValue = {
      version: 1,
      canvas: { size: [32, 32], frames: 2 },
      params: {
        mode: { type: "enum", value: "invalid", options: ["normal", "add"] },
      },
      nodes: {
        c: { type: "shape.circle" },
        out: { type: "output.spritesheet", in: "c" },
      },
    };
    const res = compileGraph(bad, registry);
    expect(res.issues.some((i) => i.code === "E_TYPE" && i.path === "params.mode.value")).toBe(true);
  });
});

describe("Wave 18: image.load のアニメ画像対応（GIF / APNG / WebP）", () => {
  it("PNG に加えて GIF・APNG・WebP を受け付け、frames を FileRef に保持する", () => {
    for (const ext of ["gif", "apng", "webp"]) {
      const graph: JsonValue = {
        version: 1,
        canvas: { size: [32, 32], frames: 4 },
        nodes: {
          img: { type: "image.load", path: `sprites/walk.${ext}` },
          out: { type: "output.spritesheet", in: "img" },
        },
      };
      const res = compileGraph(graph, registry, {
        image: () => ({ width: 128, height: 32, frames: 4 }),
      });
      expect(res.issues).toEqual([]);
      const expr = res.graph!.nodes.img!.params.path!;
      expect(expr.kind).toBe("file");
      if (expr.kind === "file") {
        expect(expr.file.frames).toBe(4);
      }
    }
  });
});

describe("Wave 18: オプティカルフロー推定＆補間シェーダ生成", () => {
  it("右へ移動する白い点から +X 方向のフローマップを決定的に推定する", () => {
    const w = 32;
    const h = 32;
    const makeDot = (cx: number, cy: number): Uint8Array => {
      const buf = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const d = Math.hypot(x - cx, y - cy);
          const a = Math.max(0, Math.min(1, (5 - d) / 3));
          const o = (y * w + x) * 4;
          buf[o] = 255;
          buf[o + 1] = 255;
          buf[o + 2] = 255;
          buf[o + 3] = Math.round(a * 255);
        }
      }
      return buf;
    };
    const frames = [makeDot(12, 16), makeDot(16, 16), makeDot(20, 16)];
    const r1 = computeOpticalFlowFrames(frames, w, h, false, 8);
    const r2 = computeOpticalFlowFrames(frames, w, h, false, 8);
    expect(r1.frames).toHaveLength(3);
    // 完全決定的
    expect(r1.frames[0]).toEqual(r2.frames[0]);
    // 移動中のフレーム 0 中央付近は +X（R > 128）を向く
    const centerR = r1.frames[0]![(16 * w + 14) * 4]!;
    expect(centerR).toBeGreaterThan(132);
    // 最終フレーム（非ループ）は静止（128）
    expect(r1.frames[2]![(16 * w + 16) * 4]).toBe(128);

    // 3 エンジン向け補間シェーダテンプレート
    expect(generateFlowBlendShader("godot")).toContain("shader_type canvas_item;");
    expect(generateFlowBlendShader("unity")).toContain('Shader "FxGraph/FlipbookFlowBlend"');
    expect(generateFlowBlendShader("glsl")).toContain("#version 300 es");
  });
});

describe("Wave 18: ステートレスグラフのネイティブシェーダ書き出し", () => {
  it("shockwave 相当のグラフを Godot 4 / GLSL / Unity HLSL へ展開し params を uniform 化する", () => {
    const rawGraph: JsonValue = {
      version: 1,
      canvas: { size: [128, 128], frames: 16, fps: 24, loop: false },
      params: {
        power: { type: "number", value: 1.5, min: 0, max: 3 },
      },
      nodes: {
        ring: { type: "shape.ring", radius: { from: 0.05, to: 0.36, ease: "outCubic" }, width: 0.05 },
        noise: { type: "noise.fbm", scale: 6, seed: 42 },
        warp: { type: "distort.displace", in: "ring", map: "noise", amount: 0.03 },
        tint: { type: "color.ramp", in: "warp", stops: ["#00000000", "#ffb347", "#ffffff"] },
        glow: { type: "filter.glow", in: "tint", radiusPx: 6, strength: "$power" },
        out: { type: "output.spritesheet", in: "glow" },
      },
    };
    const { graph, issues } = compileGraph(rawGraph, registry);
    expect(issues).toEqual([]);

    const gd = exportGraphShader(graph!, registry, "godot", { name: "shockwave", rawGraph });
    expect(gd.ok).toBe(true);
    if (gd.ok) {
      expect(gd.code).toContain("shader_type canvas_item;");
      expect(gd.code).toContain("uniform float u_param_power : hint_range(0.0, 3.0) = 1.5;");
      expect(gd.uniforms.map((u) => u.paramName)).toEqual(["power"]);
      expect(gd.fusedNodes).toBe(5);
    }

    const glsl = exportGraphShader(graph!, registry, "glsl", { name: "shockwave", rawGraph });
    expect(glsl.ok).toBe(true);
    if (glsl.ok) expect(glsl.code).toContain("#version 300 es");

    const unity = exportGraphShader(graph!, registry, "unity", { name: "shockwave", rawGraph });
    expect(unity.ok).toBe(true);
    if (unity.ok) expect(unity.code).toContain('Shader "FxGraph/shockwave"');
  });

  it("状態を持つノード（sim.fluid 等）を含むグラフは明快な理由付きで拒否する", () => {
    const rawGraph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 8 },
      nodes: {
        src: { type: "shape.circle", radius: 0.12 },
        fl: { type: "sim.fluid", source: "src" },
        out: { type: "output.spritesheet", in: "fl" },
      },
    };
    const { graph } = compileGraph(rawGraph, registry);
    const res = exportGraphShader(graph!, registry, "godot", { rawGraph });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.unsupportedNodes[0]?.type).toBe("sim.fluid");
    }
  });
});
