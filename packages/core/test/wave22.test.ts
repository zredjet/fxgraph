// Wave 22 単体テスト（@fxgraph/core）
import { describe, expect, it } from "vitest";
import { compileGraph, computeNodeFingerprints, exportGraphShader, lintGraphText, registry, validateWgslStructure, type JsonValue } from "../src";
import { collectMutableParams, generateEvolveCandidates } from "../src/edit";

describe("Wave 22-A1: computeNodeFingerprints（ノード単位差分キャッシュ用ハッシュ）", () => {
  const baseGraph = (glowRadius = 12, trailSubsteps = 2): JsonValue => ({
    version: 1,
    canvas: { size: [128, 128], frames: 12, loop: false },
    nodes: {
      dot: { type: "shape.circle", center: { from: [0.2, 0.5], to: [0.8, 0.5] }, radius: 0.08 },
      trail: { type: "filter.trail", in: "dot", length: 0.5, substeps: trailSubsteps },
      glow: { type: "filter.glow", in: "trail", radiusPx: glowRadius },
      out: { type: "output.spritesheet", in: "glow" },
    },
  });

  it("下流ノードのパラメータ変更では上流ノード（状態ノード含む）のフィンガープリントが変わらない", () => {
    const g1 = compileGraph(baseGraph(12, 2), registry).graph!;
    const g2 = compileGraph(baseGraph(24, 2), registry).graph!;
    const fp1 = computeNodeFingerprints(g1, registry);
    const fp2 = computeNodeFingerprints(g2, registry);
    expect(fp1.get("dot")).toBe(fp2.get("dot"));
    expect(fp1.get("trail")).toBe(fp2.get("trail"));
    expect(fp1.get("glow")).not.toBe(fp2.get("glow"));
  });

  it("状態ノードの substeps 変更でフレーム分割が変わると状態ノード自身のフィンガープリントも変わる", () => {
    const g1 = compileGraph(baseGraph(12, 2), registry).graph!;
    const g2 = compileGraph(baseGraph(12, 4), registry).graph!;
    const fp1 = computeNodeFingerprints(g1, registry);
    const fp2 = computeNodeFingerprints(g2, registry);
    expect(fp1.get("dot")).toBe(fp2.get("dot"));
    expect(fp1.get("trail")).not.toBe(fp2.get("trail"));
    expect(fp1.get("glow")).not.toBe(fp2.get("glow"));
  });

  it("画像リビジョンが変わると image.load および下流ノードのフィンガープリントが更新される", () => {
    const g = compileGraph(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 4 },
        nodes: {
          img: { type: "image.load", path: "hero.png" },
          tint: { type: "color.fill", in: "img", color: "#ff8844" },
          out: { type: "output.spritesheet", in: "tint" },
        },
      },
      registry,
      { image: () => ({ width: 32, height: 32 }) },
    ).graph!;
    const fp1 = computeNodeFingerprints(g, registry, new Map([["hero.png", 1]]));
    const fp2 = computeNodeFingerprints(g, registry, new Map([["hero.png", 2]]));
    expect(fp1.get("img")).not.toBe(fp2.get("img"));
    expect(fp1.get("tint")).not.toBe(fp2.get("tint"));
  });

  it("disabled 切替でノードのフィンガープリントが変化する", () => {
    const g1 = compileGraph(baseGraph(12, 2), registry).graph!;
    const g2 = compileGraph(baseGraph(12, 2), registry, { disabledNodes: new Set(["glow"]) }).graph!;
    const fp1 = computeNodeFingerprints(g1, registry);
    const fp2 = computeNodeFingerprints(g2, registry);
    expect(fp1.get("trail")).toBe(fp2.get("trail"));
    expect(fp1.get("glow")).not.toBe(fp2.get("glow"));
  });

  it("canonicalStringify は -0 と +0 を別フィンガープリントとして区別する", () => {
    const makeSignedZero = (v: number): JsonValue => ({
      version: 1,
      canvas: { size: [32, 32], frames: 2 },
      nodes: {
        c: { type: "shape.circle", radius: 0.3, center: [0.5, v] },
        out: { type: "output.spritesheet", in: "c" },
      },
    });
    const gPos = compileGraph(makeSignedZero(0), registry).graph!;
    const gNeg = compileGraph(makeSignedZero(-0), registry).graph!;
    expect(computeNodeFingerprints(gPos, registry).get("c")).not.toBe(computeNodeFingerprints(gNeg, registry).get("c"));
  });

  it("別ブランチの状態ノードの substeps 変更は共通サブステップ刻みに影響するため他ブランチの状態ノードのフィンガープリントも更新される", () => {
    const makeTwoBranch = (substepsB: number): JsonValue => ({
      version: 1,
      canvas: { size: [64, 64], frames: 8, loop: false },
      nodes: {
        dotA: { type: "shape.circle", center: { from: [0.2, 0.3], to: [0.8, 0.3] }, radius: 0.08 },
        trailA: { type: "filter.trail", in: "dotA", length: 0.5, substeps: 2 },
        dotB: { type: "shape.circle", center: { from: [0.2, 0.7], to: [0.8, 0.7] }, radius: 0.08 },
        trailB: { type: "filter.trail", in: "dotB", length: 0.5, substeps: substepsB },
        merged: { type: "composite.layers", in1: "trailA", in2: "trailB", mode: "add" },
        out: { type: "output.spritesheet", in: "merged" },
      },
    });
    const fp1 = computeNodeFingerprints(compileGraph(makeTwoBranch(2), registry).graph!, registry);
    const fp2 = computeNodeFingerprints(compileGraph(makeTwoBranch(4), registry).graph!, registry);
    expect(fp1.get("dotA")).toBe(fp2.get("dotA"));
    expect(fp1.get("trailA")).not.toBe(fp2.get("trailA"));
    expect(fp1.get("trailB")).not.toBe(fp2.get("trailB"));
  });
});

describe("Wave 22-B3: shape.border のループ周期リント検査", () => {
  const makeBorderLoop = (traceStart: JsonValue, copies: number): string =>
    JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 8, fps: 16, loop: true },
      nodes: {
        b: { type: "shape.border", traceStart, traceLength: 0.3, copies },
        out: { type: "output.spritesheet", in: "b" },
      },
    });

  it("traceStart が copies 対称周期の整数倍でない場合は L_LOOP_NON_PERIODIC を警告する", () => {
    const partial = lintGraphText(makeBorderLoop({ from: 0, to: 0.5 }, 1), registry);
    expect(partial.issues.some((i) => i.code === "L_LOOP_NON_PERIODIC")).toBe(true);

    // copies: 2 なら 0.5 進行で対称一致するため周期的
    const symmetric = lintGraphText(makeBorderLoop({ from: 0, to: 0.5 }, 2), registry);
    expect(symmetric.issues.some((i) => i.code === "L_LOOP_NON_PERIODIC")).toBe(false);

    // 1 周（0→1 / "t"）なら copies: 1 でも周期的
    const full = lintGraphText(makeBorderLoop("t", 1), registry);
    expect(full.issues.some((i) => i.code === "L_LOOP_NON_PERIODIC")).toBe(false);
  });
});

describe("Wave 22-D7: compile-shader の WGSL / PixiJS v8 ターゲット", () => {
  const borderGraph: JsonValue = {
    version: 1,
    canvas: { size: [128, 128], refSize: [128, 128], frames: 16, fps: 20, loop: true },
    params: {
      mainColor: { type: "color", value: "#6ee7ff" },
      thickness: { type: "number", value: 4, min: 1, max: 12 },
      pulse: { type: "bool", value: true },
    },
    nodes: {
      border: {
        type: "shape.border",
        width: 0.75,
        height: 0.75,
        cornerRadiusPx: 14,
        thicknessPx: "$thickness",
        traceStart: "t",
        traceLength: 0.35,
        copies: 2,
        taper: 0.7,
        taperSide: "start",
      },
      noise: { type: "noise.fbm", scale: 5, seed: 7 },
      warp: { type: "distort.displace", in: "border", map: "noise", amount: 0.01 },
      ramp: { type: "color.ramp", in: "warp", keepAlpha: "$pulse", stops: [[0, "#00000000"], [0.6, "$mainColor"], [1, "#ffffff"]] },
      glow: { type: "filter.glow", in: "ramp", radiusPx: 6, strength: 1.1 },
      out: { type: "output.spritesheet", in: "glow" },
    },
  };

  it("WebGPU WGSL を生成し、構造・uniform・禁止 GLSL 残存ゼロの静的検証を通過する", () => {
    const compiled = compileGraph(borderGraph, registry);
    expect(compiled.issues).toEqual([]);
    const res = exportGraphShader(compiled.graph!, registry, "wgsl", { name: "card_trace", rawGraph: borderGraph });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.code).toContain("struct FxUniforms");
    expect(res.code).toContain("@group(0) @binding(0) var<uniform> u: FxUniforms;");
    expect(res.code).toContain("@fragment");
    expect(res.code).toContain("fn fs_main(");
    expect(res.code).toContain("fn fx_pxScale()");
    const check = validateWgslStructure(res.code, res.uniforms);
    expect(check.errors).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.uniformsChecked).toBe(res.uniforms.length);
  });

  it("PixiJS v8 Filter 用 GLSL ES 3.00 を生成し、vTextureCoord / finalColor / uTexture / プリマルチプライ出力を持つ", () => {
    const compiled = compileGraph(borderGraph, registry);
    const res = exportGraphShader(compiled.graph!, registry, "pixi", { name: "card_trace", rawGraph: borderGraph });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.code.startsWith("#version 300 es")).toBe(true);
    expect(res.code).toContain("in vec2 vTextureCoord;");
    expect(res.code).toContain("out vec4 finalColor;");
    expect(res.code).toContain("uniform sampler2D uTexture;");
    expect(res.code).toContain("uniform vec4 uInputSize;");
    expect(res.code).toContain("uniform float u_blendWithInput;");
    expect(res.code).toContain("u_param_mainColor");
    expect(res.code).toContain("u_param_thickness");
  });

  it("兄弟パラメータ参照式（float / int / enum）をトポロジカル順・float() キャスト付きで全ターゲット出力する", () => {
    const siblingGraph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 8, fps: 16, loop: true },
      nodes: {
        // width が後定義の height を参照し、outerRadius が int の points を参照する
        box: { type: "shape.rect", width: "height * 0.8", height: "0.4 + 0.1 * sin(t * TAU)" },
        star: { type: "shape.star", outerRadius: "points * 0.05", points: 6 },
        merged: { type: "composite.layers", in1: "box", in2: "star", mode: "add" },
        out: { type: "output.spritesheet", in: "merged" },
      },
    };
    const compiled = compileGraph(siblingGraph, registry);
    expect(compiled.issues).toEqual([]);
    for (const target of ["glsl", "pixi", "wgsl", "godot", "unity"] as const) {
      const res = exportGraphShader(compiled.graph!, registry, target, { name: "sibling_expr", rawGraph: siblingGraph });
      expect(res.ok, target).toBe(true);
      if (!res.ok) continue;
      // height が width より前に宣言され、int パラメータ points が float/f32 に明示変換される
      const heightIdx = res.code.search(/\bu_height\b/);
      const widthIdx = res.code.search(/\bu_width\b/);
      expect(heightIdx, `${target}: u_height should precede u_width`).toBeGreaterThan(-1);
      expect(widthIdx, `${target}: u_width should exist`).toBeGreaterThan(heightIdx);
      if (target === "wgsl") {
        expect(res.code).toContain("f32(u_points)");
        expect(validateWgslStructure(res.code, res.uniforms).errors).toEqual([]);
      } else {
        expect(res.code).toContain("float(u_points)");
      }
    }
  });

  it("color 式で $param + 時間変数を使う場合は uniform を維持し、コンパイル不能な色式では未使用 uniform を漏らさない", () => {
    const colorExprGraph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 8, fps: 16, loop: true },
      params: {
        primary: { type: "color", value: "#44ccff" },
        unusedTint: { type: "color", value: "#ff4488" },
      },
      nodes: {
        c: { type: "shape.circle", radius: 0.35 },
        fill: { type: "color.fill", in: "c", color: "mix($primary, #ffffff, t)" },
        out: { type: "output.spritesheet", in: "fill" },
      },
    };
    const compiled = compileGraph(colorExprGraph, registry);
    expect(compiled.issues.filter((i) => i.severity === "error")).toEqual([]);
    const glsl = exportGraphShader(compiled.graph!, registry, "glsl", { name: "col_expr", rawGraph: colorExprGraph });
    expect(glsl.ok).toBe(true);
    if (!glsl.ok) return;
    expect(glsl.uniforms.map((u) => u.name)).toContain("u_param_primary");
    expect(glsl.uniforms.map((u) => u.name)).not.toContain("u_param_unusedTint");
    expect(glsl.code).toContain("u_param_primary");
    expect(glsl.code).not.toContain("u_param_unusedTint");

    // Unity HLSL 変換でスカラー 1 引数ベクトル構築とネスト括弧付き atan(y, x) が有効な HLSL になる
    const unityGraph: JsonValue = {
      version: 1,
      canvas: { size: [64, 64], frames: 8, fps: 16, loop: true },
      nodes: {
        r: { type: "shape.arc", innerRadius: 0.25, outerRadius: 0.35, startAngle: "t * 360", sweepAngle: 180 },
        n: { type: "noise.fbm", scale: 4 },
        m: { type: "composite.layers", in1: "r", in2: "n", mode: "add" },
        out: { type: "output.spritesheet", in: "m" },
      },
    };
    const uCompiled = compileGraph(unityGraph, registry);
    expect(uCompiled.issues).toEqual([]);
    const uRes = exportGraphShader(uCompiled.graph!, registry, "unity", { name: "hlsl_check", rawGraph: unityGraph });
    expect(uRes.ok).toBe(true);
    if (!uRes.ok) return;
    expect(uRes.code).not.toMatch(/\bfloat[234]\(\s*0\.0\s*\)/);
    expect(uRes.code).not.toMatch(/\batan\(/);
  });

  it("validateWgslStructure は不正な複数スウィズル代入・bvec・C 配列宣言を検出する", () => {
    const baseValid = `struct FxUniforms {\n  u_time: f32,\n}\n@group(0) @binding(0) var<uniform> u: FxUniforms;\n@fragment\nfn fs_main(@location(0) v_uv: vec2<f32>) -> @location(0) vec4<f32> {\n`;
    const badSwizzle = validateWgslStructure(`${baseValid}  var c: vec4<f32> = vec4<f32>(1.0);\n  c.rgb *= 0.5;\n  return c;\n}\n`, []);
    expect(badSwizzle.ok).toBe(false);

    const badBvec = validateWgslStructure(`${baseValid}  let b = bvec3(true, false, true);\n  return vec4<f32>(f32(b.x));\n}\n`, []);
    expect(badBvec.ok).toBe(false);

    const badArr = validateWgslStructure(`${baseValid}  var arr[4]: vec4<f32>;\n  return arr[0];\n}\n`, []);
    expect(badArr.ok).toBe(false);
  });
});

describe("Wave 22-D9: evolve の --only スコープ絞り込み", () => {
  const sampleGraph: JsonValue = {
    version: 1,
    canvas: { size: [64, 64], frames: 8 },
    params: {
      color: { type: "color", value: "#ff8800" },
      size: { type: "number", value: 0.3, min: 0.1, max: 0.45 },
      count: { type: "int", value: 4, min: 1, max: 8 },
    },
    nodes: {
      c: { type: "shape.circle", radius: "$size" },
      out: { type: "output.spritesheet", in: "c" },
    },
  };

  it("only を指定すると対象パラメータのみ収集・変異し、未指定パラメータには触れない", () => {
    const scoped = collectMutableParams(sampleGraph, { only: ["color", "count"] });
    expect(scoped.map((s) => s.name)).toEqual(["color", "count"]);

    const cands = generateEvolveCandidates(sampleGraph, { count: 4, mutate: 0.4, seed: 3, only: ["size"] });
    expect(cands).toHaveLength(4);
    for (const c of cands) {
      expect(Object.keys(c.overrides)).toEqual(["size"]);
    }
    // 決定的であること
    expect(generateEvolveCandidates(sampleGraph, { count: 4, mutate: 0.4, seed: 3, only: ["size"] })).toEqual(cands);
  });
});
