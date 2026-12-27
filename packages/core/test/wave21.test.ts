// Wave 21 コア単体テスト:
// - High-1: canvas.refSize による *Px 自動スケーリング + shortSide/canvasWidth/canvasHeight 定数 + compile-shader 対応
// - Medium-1: evaluateVisualScore の --profile default / ui-glass / light-bg 評価軸
// - Medium-3: composite.blend("max") / composite.layers("lighten") 合成モードエイリアス + int パラメータ定数整数式
// - Low-2: L_HIGH_NODE_COUNT クラスタ提案（suggestPartClusters）と UI 透明プリズム部品推薦

import { describe, expect, it } from "vitest";
import {
  SCORE_PROFILES,
  canvasPxScale,
  compileGraph,
  evaluateVisualScore,
  exportGraphShader,
  lintGraphText,
  registry,
  scalePxParams,
  suggestPartClusters,
  validateText,
} from "../src/index";
import { composeGraphs, createPart, replaceNodeType, setCanvasValue } from "../src/edit/index";

function makeSolidFrame(width: number, height: number, r: number, g: number, b: number, a: number, radiusRatio = 0.25): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  const rad = Math.min(width, height) * radiusRatio;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= rad) {
        const i = (y * width + x) * 4;
        rgba[i] = r;
        rgba[i + 1] = g;
        rgba[i + 2] = b;
        rgba[i + 3] = a;
      }
    }
  }
  return rgba;
}

describe("Wave 21 High-1: canvas.refSize と shortSide 定数", () => {
  it("canvas.refSize を正しく検証し、canvasPxScale / scalePxParams で drawing ノードの px パラメータだけを比率スケールする", () => {
    const graph = {
      version: 1,
      canvas: { size: [512, 288], refSize: [256, 144], frames: 4, fps: 12, loop: false },
      nodes: {
        c: { type: "shape.circle", radius: 0.25 },
        g: { type: "filter.glow", in: "c", radiusPx: 10 },
        s: { type: "filter.dropShadow", in: "g", offsetPx: [4, -6], radiusPx: 8 },
        p: { type: "filter.pixelate", in: "s", sizePx: 3 },
        out: { type: "output.spritesheet", in: "p", paddingPx: 2, marginPx: 4 },
      },
    };
    const res = compileGraph(graph, registry);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(res.graph?.canvas.refSize).toEqual([256, 144]);
    expect(canvasPxScale(res.graph!.canvas)).toBe(2);

    const glowDef = registry.get("filter.glow")!;
    const scaledGlow = scalePxParams(glowDef, { radiusPx: 10, strength: 1, threshold: 0 }, 2);
    expect(scaledGlow.radiusPx).toBe(20);
    expect(scaledGlow.strength).toBe(1);

    const shadowDef = registry.get("filter.dropShadow")!;
    const scaledShadow = scalePxParams(shadowDef, { offsetPx: [4, -6], radiusPx: 8, opacity: 0.5 }, 2);
    expect(scaledShadow.offsetPx).toEqual([8, -12]);
    expect(scaledShadow.radiusPx).toBe(16);

    // 0 は「無効」のまま維持される（filter.outline.widthPx 等）
    const outlineDef = registry.get("filter.outline")!;
    const scaledOutlineZero = scalePxParams(outlineDef, { widthPx: 0 }, 2);
    expect(scaledOutlineZero.widthPx).toBe(0);

    // output ノードの paddingPx / marginPx はスケールしない
    const outDef = registry.get("output.spritesheet")!;
    const scaledOut = scalePxParams(outDef, { paddingPx: 2, marginPx: 4 }, 2);
    expect(scaledOut.paddingPx).toBe(2);
    expect(scaledOut.marginPx).toBe(4);

    // color.dither.pixelSize や int の px パラメータも hardMax で打ち切られずにスケールする
    const ditherDef = registry.get("color.dither")!;
    expect(scalePxParams(ditherDef, { pixelSize: 8 }, 3).pixelSize).toBe(24);
    const painterlyDef = registry.get("filter.painterly")!;
    expect(scalePxParams(painterlyDef, { radiusPx: 4 }, 2).radiusPx).toBe(8);
    const sortDef = registry.get("filter.pixelSort")!;
    expect(scalePxParams(sortDef, { lengthPx: 20 }, 2).lengthPx).toBe(40);
  });

  it("composeGraphs が同一 refSize を引き継ぎ、混在 refSize では px リテラルを焼き込む", () => {
    const g1 = JSON.stringify({
      version: 1,
      canvas: { size: [512, 288], refSize: [256, 144], frames: 4 },
      nodes: { c: { type: "shape.circle" }, g: { type: "filter.glow", in: "c", radiusPx: 10 }, out: { type: "output.spritesheet", in: "g" } },
    });
    const g2 = JSON.stringify({
      version: 1,
      canvas: { size: [512, 288], refSize: [256, 144], frames: 4 },
      nodes: { r: { type: "shape.ring" }, g: { type: "filter.glow", in: "r", radiusPx: 8 }, out: { type: "output.spritesheet", in: "g" } },
    });
    const sameRes = composeGraphs([{ name: "a", text: g1 }, { name: "b", text: g2 }], registry);
    expect(JSON.parse(sameRes.text).canvas.refSize).toEqual([256, 144]);

    const gNoRef = JSON.stringify({
      version: 1,
      canvas: { size: [512, 288], frames: 4 },
      nodes: { r: { type: "shape.ring" }, g: { type: "filter.glow", in: "r", radiusPx: 8 }, out: { type: "output.spritesheet", in: "g" } },
    });
    const mixedRes = composeGraphs([{ name: "a", text: g1 }, { name: "b", text: gNoRef }], registry);
    const mixedJson = JSON.parse(mixedRes.text) as { canvas: { refSize?: unknown }; nodes: Record<string, Record<string, unknown>> };
    expect(mixedJson.canvas.refSize).toBeUndefined();
    expect(mixedJson.nodes.a_g?.radiusPx).toBe(20);
    expect(mixedJson.nodes.b_g?.radiusPx).toBe(8);
  });

  it("canvas.refSize の不正な値（0 以下・配列長違い・文字列）は E_CANVAS エラーになる", () => {
    for (const bad of [[0, 128], [-64, 64], [128], "128x128"]) {
      const res = compileGraph(
        {
          version: 1,
          canvas: { size: [128, 128], refSize: bad, frames: 2 },
          nodes: { c: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "c" } },
        },
        registry,
      );
      expect(res.issues.some((i) => i.code === "E_CANVAS" && i.path === "canvas.refSize")).toBe(true);
    }
  });

  it("式の中で shortSide / canvasWidth / canvasHeight が参照でき、refSize 付き compile-shader で fx_pxScale() が生成される", () => {
    const graph = {
      version: 1,
      canvas: { size: [512, 256], refSize: [256, 128], frames: 4, fps: 12, loop: false },
      nodes: {
        c: { type: "shape.circle", radius: "shortSide / 1024", center: ["canvasWidth / 1024", "canvasHeight / 512"] },
        g: { type: "filter.glow", in: "c", radiusPx: "shortSide * 0.05" },
        out: { type: "output.spritesheet", in: "g" },
      },
    };
    const res = compileGraph(graph, registry);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(res.graph?.nodes.c?.params.radius).toEqual({ kind: "const", value: 0.25 });
    expect(res.graph?.nodes.c?.params.center).toEqual({ kind: "const", value: [0.5, 0.5] });
    expect(res.graph?.nodes.g?.params.radiusPx).toEqual({ kind: "const", value: 12.8 });

    const shaderWithRef = exportGraphShader(res.graph!, registry, "glsl");
    expect(shaderWithRef.ok).toBe(true);
    if (shaderWithRef.ok) {
      expect(shaderWithRef.code).toContain("fx_pxScale()");
      expect(shaderWithRef.code).toContain("fx_scalePx(");
    }

    // 兄弟パラメータの式（strength: "radiusPx * 0.1"）がスケール前の u_radiusPx を読む順序になっている
    const siblingGraph = compileGraph(
      {
        version: 1,
        canvas: { size: [512, 512], refSize: [256, 256], frames: 2 },
        nodes: {
          c: { type: "shape.circle", radius: 0.2 },
          g: { type: "filter.glow", in: "c", radiusPx: 8, strength: "radiusPx * 0.1" },
          s: { type: "filter.dropShadow", in: "g", offsetPx: [4, 4], radiusPx: 4 },
          b: { type: "filter.bloom", in: "s", radiusPx: 12, strength: 0.8 },
          p: { type: "filter.pixelate", in: "b", sizePx: 2 },
          h: { type: "filter.halftone", in: "p", sizePx: 4 },
          m: { type: "filter.morphology", in: "h", radiusPx: 2 },
          ps: { type: "filter.pixelSort", in: "m", lengthPx: 12 },
          out: { type: "output.spritesheet", in: "ps" },
        },
      },
      registry,
    );
    expect(siblingGraph.issues.filter((i) => i.severity === "error")).toEqual([]);
    const fullShader = exportGraphShader(siblingGraph.graph!, registry, "glsl");
    expect(fullShader.ok).toBe(true);
    if (fullShader.ok) {
      const strengthDeclIdx = fullShader.code.indexOf("float u_strength = (u_radiusPx * 0.1)");
      const scaleStmtIdx = fullShader.code.indexOf("u_radiusPx = fx_scalePx(u_radiusPx");
      expect(strengthDeclIdx).toBeGreaterThan(-1);
      expect(scaleStmtIdx).toBeGreaterThan(strengthDeclIdx);
      expect(fullShader.code).not.toContain("u_offset)");
      expect(fullShader.code).not.toContain("u_intensity");
      expect(fullShader.code).not.toContain("texelFetch(u_in");
    }

    // shortSide の大文字・小文字タイポで適切なヒントが出る
    const typo = compileGraph(
      {
        version: 1,
        canvas: { size: [128, 128], frames: 2 },
        nodes: { c: { type: "shape.circle", radius: "shortside / 512" }, out: { type: "output.spritesheet", in: "c" } },
      },
      registry,
    );
    const typoErr = typo.issues.find((i) => i.code === "E_EXPR");
    expect(typoErr?.hint).toContain("shortSide");

    // refSize 未指定時は fx_pxScale() を出力しない（既存シェーダ出力を不変に保つ）
    const noRefGraph = compileGraph(
      {
        version: 1,
        canvas: { size: [256, 256], frames: 4 },
        nodes: {
          c: { type: "shape.circle", radius: 0.25 },
          g: { type: "filter.glow", in: "c", radiusPx: 8 },
          out: { type: "output.spritesheet", in: "g" },
        },
      },
      registry,
    );
    const shaderNoRef = exportGraphShader(noRefGraph.graph!, registry, "glsl");
    expect(shaderNoRef.ok).toBe(true);
    if (shaderNoRef.ok) {
      expect(shaderNoRef.code).not.toContain("fx_pxScale()");
    }
  });

  it("setCanvasValue で canvas.refSize を設定・更新・解除できる", () => {
    const src = JSON.stringify(
      {
        version: 1,
        canvas: { size: [512, 288], frames: 8 },
        nodes: { c: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "c" } },
      },
      null,
      2,
    );
    const added = setCanvasValue(src, "refSize", [256, 144]);
    expect(JSON.parse(added).canvas.refSize).toEqual([256, 144]);
    expect(validateText(added, registry).issues.filter((i) => i.severity === "error")).toEqual([]);

    const removed = setCanvasValue(added, "refSize", undefined);
    expect(JSON.parse(removed).canvas.refSize).toBeUndefined();
    expect(validateText(removed, registry).issues.filter((i) => i.severity === "error")).toEqual([]);
  });
});

describe("Wave 21 Medium-3: 合成モードエイリアスと int 定数式", () => {
  it("composite.blend の mode: 'max' と composite.layers の mode: 'lighten' がエイリアスとして正規化される", () => {
    const graph = {
      version: 1,
      canvas: { size: [64, 64], frames: 2 },
      params: {
        blendMode: { type: "enum", value: "max", options: ["normal", "max", "screen"] },
      },
      nodes: {
        a: { type: "shape.circle", radius: 0.2 },
        b: { type: "shape.ring", radius: 0.3 },
        bl: { type: "composite.blend", a: "a", b: "b", mode: "max" },
        blParam: { type: "composite.blend", a: "a", b: "b", mode: "$blendMode" },
        ly: { type: "composite.layers", in1: "bl", in2: "blParam", mode: "lighten" },
        out: { type: "output.spritesheet", in: "ly" },
      },
    };
    const res = compileGraph(graph, registry);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    const blendOptions = (registry.get("composite.blend")!.params.mode as { options: readonly string[] }).options;
    const layersOptions = (registry.get("composite.layers")!.params.mode as { options: readonly string[] }).options;
    expect(res.graph?.nodes.bl?.params.mode).toEqual({ kind: "const", value: blendOptions.indexOf("lighten") });
    expect(res.graph?.nodes.blParam?.params.mode).toEqual({ kind: "const", value: blendOptions.indexOf("lighten") });
    expect(res.graph?.nodes.ly?.params.mode).toEqual({ kind: "const", value: layersOptions.indexOf("max") });

    // replaceNodeType でも別ノード種へ変換する際に両入力（in1/in2 ↔ a/b）・$param 参照・エイリアスが維持され検証に通る
    const src = JSON.stringify(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        nodes: {
          a: { type: "shape.circle" },
          b: { type: "shape.ring" },
          mix: { type: "composite.layers", in1: "a", in2: "b", mode: "max" },
          out: { type: "output.spritesheet", in: "mix" },
        },
      },
      null,
      2,
    );
    const replaced = replaceNodeType(src, registry, "mix", "composite.blend");
    const parsedRep = JSON.parse(replaced) as { nodes: { mix: Record<string, unknown> } };
    expect(parsedRep.nodes.mix).toMatchObject({ type: "composite.blend", a: "a", b: "b", mode: "lighten" });
    expect(validateText(replaced, registry).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 逆変換（blend → layers）と $param enum 参照の維持
    const srcParam = JSON.stringify(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        params: { m: { type: "enum", value: "max", options: ["normal", "max"] } },
        nodes: {
          a: { type: "shape.circle" },
          b: { type: "shape.ring" },
          mix: { type: "composite.blend", a: "a", b: "b", mode: "$m" },
          out: { type: "output.spritesheet", in: "mix" },
        },
      },
      null,
      2,
    );
    const backToLayers = replaceNodeType(srcParam, registry, "mix", "composite.layers");
    expect(JSON.parse(backToLayers).nodes.mix).toMatchObject({ type: "composite.layers", in1: "a", in2: "b", mode: "$m" });
    expect(validateText(backToLayers, registry).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 3 入力以上の composite.layers を 2 入力の composite.blend へ変換すると入力欠落を防ぐため拒否される
    const srcThree = JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 2 },
      nodes: {
        a: { type: "shape.circle" },
        b: { type: "shape.ring" },
        c: { type: "shape.rect" },
        mix: { type: "composite.layers", in1: "a", in2: "b", in3: "c" },
        out: { type: "output.spritesheet", in: "mix" },
      },
    });
    expect(() => replaceNodeType(srcThree, registry, "mix", "composite.blend")).toThrow();
  });

  it("int パラメータで '$seed + 13' や 'floor($scale * 2)' のような定数整数式が通り、小数や t 依存は拒否される", () => {
    const okGraph = {
      version: 1,
      canvas: { size: [128, 128], frames: 4 },
      params: {
        seed: { type: "int", value: 10, min: 0, max: 100 },
        scale: { type: "number", value: 2.6, min: 1, max: 4 },
      },
      nodes: {
        n1: { type: "noise.fbm", seed: "$seed + 13", octaves: "floor($scale * 2)" },
        n2: { type: "noise.voronoi", seed: "round(shortSide / 16) + $seed" },
        mix: { type: "composite.blend", a: "n1", b: "n2", mode: "max" },
        out: { type: "output.spritesheet", in: "mix" },
      },
    };
    const res = compileGraph(okGraph, registry);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(res.graph?.nodes.n1?.params.seed).toEqual({ kind: "const", value: 23 });
    expect(res.graph?.nodes.n1?.params.octaves).toEqual({ kind: "const", value: 5 });
    expect(res.graph?.nodes.n2?.params.seed).toEqual({ kind: "const", value: 18 });

    // 小数になる式は E_TYPE + ヒント
    const nonInt = compileGraph(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        params: { seed: { type: "int", value: 5 } },
        nodes: { n: { type: "noise.fbm", seed: "$seed + 0.5" }, out: { type: "output.spritesheet", in: "n" } },
      },
      registry,
    );
    const nonIntErr = nonInt.issues.find((i) => i.code === "E_TYPE" && i.path === "nodes.n.seed");
    expect(nonIntErr).toBeDefined();
    expect(nonIntErr?.hint).toContain("floor(...)");

    // 文字列の単一数値 "5" / "1e2" は引用符を外すヒント、前後空白付き "$num" は厳格型検査、安全整数超えは E_TYPE
    for (const rawLit of ["5", "1e2", "-1e2"]) {
      const quoted = compileGraph(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 2 },
          nodes: { n: { type: "noise.fbm", seed: rawLit }, out: { type: "output.spritesheet", in: "n" } },
        },
        registry,
      );
      expect(quoted.issues.some((i) => i.code === "E_TYPE" && i.path === "nodes.n.seed")).toBe(true);
    }
    const paddedRef = compileGraph(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        params: { num: 4 },
        nodes: { n: { type: "noise.fbm", seed: " $num " }, out: { type: "output.spritesheet", in: "n" } },
      },
      registry,
    );
    expect(paddedRef.issues.some((i) => i.code === "E_TYPE" && i.path === "nodes.n.seed")).toBe(true);

    const unsafeInt = compileGraph(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        nodes: { n: { type: "noise.fbm", seed: "pow(2, 53)" }, out: { type: "output.spritesheet", in: "n" } },
      },
      registry,
    );
    expect(unsafeInt.issues.some((i) => i.code === "E_TYPE" && i.path === "nodes.n.seed")).toBe(true);

    // t を使う式は E_EXPR で拒否
    const timeDep = compileGraph(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 4 },
        nodes: { n: { type: "noise.fbm", seed: "floor(t * 10)" }, out: { type: "output.spritesheet", in: "n" } },
      },
      registry,
    );
    expect(timeDep.issues.some((i) => i.code === "E_EXPR" && i.path === "nodes.n.seed")).toBe(true);
  });
});

describe("Wave 21 Medium-1: score --profile (default / ui-glass / light-bg)", () => {
  it("透明感のある淡いガラス・光演出で ui-glass / light-bg は default より不当な減点を抑え、無色・空白には厳しく採点する", () => {
    expect(SCORE_PROFILES).toEqual(["default", "ui-glass", "light-bg"]);

    // 透明感のある明るいパステルガラス表現（明度が高く default の輝度差基準では落ちるが、白背景上で色相視認性が高い）
    const glassFrames = [
      makeSolidFrame(64, 64, 0, 0, 0, 0),
      makeSolidFrame(64, 64, 150, 232, 255, 76, 0.16),
      makeSolidFrame(64, 64, 155, 228, 255, 102, 0.24),
      makeSolidFrame(64, 64, 178, 212, 255, 92, 0.28),
      makeSolidFrame(64, 64, 160, 230, 255, 58, 0.3),
      makeSolidFrame(64, 64, 0, 0, 0, 0),
    ];

    const defScore = evaluateVisualScore(glassFrames, 64, 64, false, { profile: "default" });
    const glassScore = evaluateVisualScore(glassFrames, 64, 64, false, { profile: "ui-glass" });
    const lightScore = evaluateVisualScore(glassFrames, 64, 64, false, { profile: "light-bg" });

    expect(defScore.profile).toBe("default");
    expect(glassScore.profile).toBe("ui-glass");
    expect(lightScore.profile).toBe("light-bg");

    // 既定プロファイルはオプション省略時と完全一致する
    const defOmitted = evaluateVisualScore(glassFrames, 64, 64, false);
    expect(defScore).toEqual(defOmitted);

    // 透明感フレームでは ui-glass / light-bg が高評価（S/A）かつ default よりコントラスト評価が高い
    expect(glassScore.breakdown.contrast).toBeGreaterThan(defScore.breakdown.contrast);
    expect(lightScore.breakdown.contrast).toBeGreaterThan(defScore.breakdown.contrast);
    expect(glassScore.score).toBeGreaterThanOrEqual(85);
    expect(lightScore.score).toBeGreaterThanOrEqual(80);

    // 敵対的ケース: 明背景と同色・極薄白・5% 黒・ほぼ不可視は light-bg / ui-glass で厳しく低スコアになる
    const sameAsLightBg = [
      makeSolidFrame(64, 64, 0, 0, 0, 0),
      makeSolidFrame(64, 64, 240, 242, 247, 128, 0.24),
      makeSolidFrame(64, 64, 240, 242, 247, 128, 0.26),
      makeSolidFrame(64, 64, 0, 0, 0, 0),
    ];
    expect(evaluateVisualScore(sameAsLightBg, 64, 64, false, { profile: "light-bg" }).score).toBeLessThan(30);
    expect(evaluateVisualScore(sameAsLightBg, 64, 64, false, { profile: "ui-glass" }).score).toBeLessThan(30);

    const washedWhiteFrames = [
      makeSolidFrame(64, 64, 0, 0, 0, 0),
      makeSolidFrame(64, 64, 255, 255, 255, 40, 0.24),
      makeSolidFrame(64, 64, 255, 255, 255, 40, 0.25),
      makeSolidFrame(64, 64, 0, 0, 0, 0),
    ];
    expect(evaluateVisualScore(washedWhiteFrames, 64, 64, false, { profile: "light-bg" }).score).toBeLessThan(40);
    expect(evaluateVisualScore(washedWhiteFrames, 64, 64, false, { profile: "ui-glass" }).score).toBeLessThan(40);

    const faintBlackFrames = [
      makeSolidFrame(64, 64, 0, 0, 0, 0),
      makeSolidFrame(64, 64, 0, 0, 0, 13, 0.24),
      makeSolidFrame(64, 64, 0, 0, 0, 13, 0.25),
      makeSolidFrame(64, 64, 0, 0, 0, 0),
    ];
    expect(evaluateVisualScore(faintBlackFrames, 64, 64, false, { profile: "light-bg" }).score).toBeLessThan(50);

    const solidBlackFrames = [
      makeSolidFrame(64, 64, 0, 0, 0, 0),
      makeSolidFrame(64, 64, 0, 0, 0, 255, 0.24),
      makeSolidFrame(64, 64, 0, 0, 0, 255, 0.25),
      makeSolidFrame(64, 64, 0, 0, 0, 0),
    ];
    expect(evaluateVisualScore(solidBlackFrames, 64, 64, false, { profile: "ui-glass" }).score).toBeLessThan(glassScore.score);
  });
});

describe("Wave 21 Low-2: L_HIGH_NODE_COUNT 自動パーツ化候補と UI 透明部品提案", () => {
  it("ノード数 35 以上の HD 透明演出グラフでクラスタ候補と common.fx.json 透明プリズム部品を提案する", () => {
    const nodes: Record<string, Record<string, unknown>> = {};
    // 1. ガラス光輪クラスタ（ring + ramp + iridescence + glint）
    nodes.h_ring = { type: "shape.ring", radius: 0.3, width: 0.03 };
    nodes.h_ramp = { type: "color.ramp", in: "h_ring", stops: [[0, "#00000000"], [1, "#66ddff"]] };
    nodes.h_irid = { type: "filter.iridescence", in: "h_ramp" };
    nodes.h_glint = { type: "filter.glint", in: "h_irid" };
    nodes.h_op = { type: "color.opacity", in: "h_glint", opacity: 0.8 };

    // 2. コースティクスクラスタ（caustics + mask + ramp + glow）
    nodes.c_pat = { type: "pattern.caustics", scale: 4 };
    nodes.c_mask = { type: "shape.circle", radius: 0.3 };
    nodes.c_clip = { type: "composite.mask", in: "c_pat", mask: "c_mask" };
    nodes.c_ramp = { type: "color.ramp", in: "c_clip", stops: [[0, "#00000000"], [1, "#99eeff"]] };
    nodes.c_glow = { type: "filter.glow", in: "c_ramp", radiusPx: 6 };

    // 3. 六角玉ボケ粒子クラスタ（polygon + fill + particle + bokeh）
    nodes.p_hex = { type: "shape.polygon", sides: 6, radius: 0.04 };
    nodes.p_fill = { type: "color.fill", in: "p_hex", color: "#88ccff" };
    nodes.p_sim = { type: "particle.simulate", in: "p_fill", count: 12 };
    nodes.p_bokeh = { type: "filter.bokeh", in: "p_sim", radiusPx: 3 };

    // さらにダミー装飾ブランチを追加して合計 35 ノード以上にする
    const branches: string[] = ["h_op", "c_glow", "p_bokeh"];
    for (let i = 0; i < 6; i++) {
      const a = `b${i}_s`;
      const b = `b${i}_f`;
      const c = `b${i}_g`;
      const d = `b${i}_o`;
      nodes[a] = { type: "shape.circle", radius: 0.08 };
      nodes[b] = { type: "color.fill", in: a, color: "#aaddff" };
      nodes[c] = { type: "filter.glow", in: b, radiusPx: 4 };
      nodes[d] = { type: "color.opacity", in: c, opacity: 0.4 };
      branches.push(d);
    }
    let acc = branches[0]!;
    for (let i = 1; i < branches.length; i++) {
      const id = `mix_${i}`;
      nodes[id] = { type: "composite.blend", a: acc, b: branches[i]!, mode: "max" };
      acc = id;
    }
    nodes.out = { type: "output.spritesheet", in: acc };

    const text = JSON.stringify({ version: 1, canvas: { size: [256, 256], frames: 8, loop: false }, nodes }, null, 2);
    const compiled = validateText(text, registry);
    expect(compiled.issues.filter((i) => i.severity === "error")).toEqual([]);

    const clusters = suggestPartClusters(nodes as Record<string, import("../src/index").JsonValue>, {}, registry);
    expect(clusters.length).toBeGreaterThanOrEqual(2);
    expect(clusters.every((c) => c.nodes.length >= 3 && c.out.length > 0)).toBe(true);
    // 先頭候補は外部入力 0〜1 個のクリーンな独立枝（途中打ち切りの多入力スライスではない）
    expect(clusters[0]!.inputs.length).toBeLessThanOrEqual(1);

    // createPart は groups のノード参照も新部品インスタンス ID へ追従更新し W_GROUP_NODE を出さず、shaderExport の $param uniform も維持する
    const groupedGraph = JSON.stringify(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        params: { r: { type: "number", value: 0.25, min: 0.1, max: 0.4 }, tint: "#66ccff" },
        groups: { hero: { label: "本体", nodes: ["c", "f", "g"] } },
        nodes: {
          c: { type: "shape.circle", radius: "$r" },
          f: { type: "color.fill", in: "c", color: "$tint" },
          g: { type: "filter.glow", in: "f", radiusPx: 4 },
          out: { type: "output.spritesheet", in: "g" },
        },
      },
      null,
      2,
    );
    const extracted = createPart(groupedGraph, registry, ["c", "f", "g"], "heroPart");
    const afterCheck = validateText(extracted.text, registry);
    expect(afterCheck.ok).toBe(true);
    expect(afterCheck.issues.some((i) => i.code === "W_GROUP_NODE")).toBe(false);
    const afterShader = exportGraphShader(afterCheck.graph!, registry, "glsl", { rawGraph: afterCheck.json });
    expect(afterShader.ok).toBe(true);
    if (afterShader.ok) {
      expect(afterShader.uniforms.map((u) => u.paramName)).toEqual(expect.arrayContaining(["r", "tint"]));
    }

    const lint = lintGraphText(text, registry);
    const highNode = lint.issues.find((i) => i.code === "L_HIGH_NODE_COUNT");
    expect(highNode).toBeDefined();
    expect(highNode?.hint).toContain("fxgraph part extract");
    expect(highNode?.hint).toContain("glassHalo");
    expect(highNode?.hint).toContain("hexBokehParticles");
    expect(highNode?.hint).toContain("prismCaustics");
  });
});
