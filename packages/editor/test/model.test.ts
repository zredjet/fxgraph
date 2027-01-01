import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EASE_NAMES, evalExpr, gradientLut, isAnimatable, registry, timeAt, validateText, type GuidePoint, type JsonValue, type ParamDef } from "@fxgraph/core";
import { RECOLOR_THEMES, setNodeValue } from "@fxgraph/core/edit";
import { tokensToCss } from "../../../scripts/aizome-tokens.mjs";
import { DEFAULT_NORMAL_LIGHT, shadeNormalMapImage } from "../src/model/normalLight";
import { alignNodePositions, extractGraphPalette, findDroppedEdgeTarget, findParamConsumerNodes, traceUpstreamChain } from "../src/model/palette";
import {
  addNodeConnectedOp,
  autoFixOp,
  cleanGraphOp,
  composeGraphOp,
  mutateStyleOp,
  parametrizeGraphOp,
  promoteNodeParamOp,
  recolorGraphOp,
  replaceHexOp,
  replaceNodeTypeOp,
  spliceExistingNodeOnEdgeOp,
} from "../src/model/ops";
import { createBrowserTransport } from "../src/sync/browserTransport";
import { buildAiReviewBrief } from "../src/ui/Wave18Tools";
import { collectSimDebugNodes } from "../src/ui/Wave22Tools";
import { formatUvArray, samplePixel } from "../src/model/probe";
import {
  applyKeysCurvePoint,
  applyTrackEase,
  applyTweenCurvePoint,
  applyTweenTiming,
  evaluateTrackCurve,
  extractCurveControlPoints,
  extractTimelineTracks,
  frameToNormTime,
  moveTimelineKey,
  normTimeToFrame,
  shiftParticleStart,
  shiftTimelineSpan,
} from "../src/model/timeline";
import {
  EASE_MENU,
  KEYS_ORDER,
  colorHexAt,
  colorSamples,
  curvePath,
  curvePoints,
  curveSeries,
  curveX,
  curveY,
  easeIconPath,
  frameAt,
  frameSpan,
  insertKey,
  isEaseName,
  moveKey,
  plotBox,
  plotPath,
  plotRange,
  plotTime,
  plotValue,
  plotX,
  plotY,
  sampleCurve,
  seriesPoints,
  snapTime,
  snapValue,
  timeOf,
  valueAt,
  vec2Range,
  withKey,
  withTweenKey,
} from "../src/model/curve";
import { colorKind, gradientAt, gradientHexAt, insertStop, moveStop, readGradient, removeStop, toPairs } from "../src/model/gradient";
import { buildModel, compiledId, editScope, issueInner, issueNode, issuePart, relatedNodeIds, scopeModel } from "../src/model/graph";
import {
  MOVING_CATEGORIES,
  OFFSET_THRESHOLD,
  buildGuides,
  guideAlign,
  guideOrigin,
  guideTargets,
  guideTracks,
  hasGuideNodes,
  movingNodeAfter,
  movingNote,
  offsetDirection,
  offsetLength,
  offsetNote,
  pictureCenter,
  pictureOffset,
  splitTrack,
} from "../src/model/guides";
import { categoryLabel, sentences, shortLabel, shortSummary } from "../src/model/labels";
import { addNodeOp, addPartParamOp, applyVariantOp, connectOp, createPartOp, dissolvePartOp, layoutOp, nodeValueOp, removeGroupOp, removeOp, removePartOp, removeVariantOp, renameNodeOp, setEventsOp, setGroupOp, setVariantOp, toggleDisableOp } from "../src/model/ops";
import { extractGizmos, gizmoEditOp } from "../src/model/gizmo";
import { PART_PREFIX, partName, partValues, registryFor, shadowText } from "../src/model/parts";
import {
  classify,
  colorToHex,
  compatibleParamTypes,
  convertValue,
  cssColor,
  decimalsOf,
  formatNumber,
  kindsFor,
  numericValue,
  referenceName,
  sliderRange,
  sliderStep,
  type ValueKind,
} from "../src/model/values";

type NumberParam = Extract<ParamDef, { kind: "number" }>;

const root = fileURLToPath(new URL("../../../", import.meta.url));
const shockwave = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");
const explosion = readFileSync(`${root}examples/recipe-explosion.fx.json`, "utf8");

describe("画面に出す名前（ノード定義の説明文から作る）", () => {
  it("パラメータの名前は、説明の最初の文から、末尾のかっこ書きを除いたもの", () => {
    const glow = registry.get("filter.glow")!;
    expect(shortLabel(glow.params.radiusPx!.doc)).toBe("ぼかしの半径");
    expect(shortLabel(glow.params.strength!.doc)).toBe("光の強さ");
    expect(shortLabel(glow.params.color!.doc)).toBe("にじみに掛ける色");
    expect(shortLabel(glow.inputs.in!.doc)).toBe("元の画像");
    const ring = registry.get("shape.ring")!;
    expect(shortLabel(ring.params.center!.doc)).toBe("中心");
    expect(shortLabel(ring.params.softness!.doc)).toBe("縁のぼかし幅");
    // かっこの中の「。」では分けない。
    expect(sentences("ぼかす（強い。広い）。次の文")).toEqual(["ぼかす（強い。広い）", "次の文"]);
  });

  it("ノードの種類の説明は、出力の形の説明より前の文（設計キャンバスの一覧と同じ）", () => {
    const summary = (type: string): string => shortSummary(registry.get(type)!.summary);
    expect(summary("shape.circle")).toBe("円");
    expect(summary("shape.ring")).toBe("リング。弧にもできる");
    expect(summary("shape.rect")).toBe("長方形。角を丸められ、回せる");
    expect(summary("shape.polygon")).toBe("正多角形と星形");
    expect(summary("shape.line")).toBe("2 点を結ぶ線分。両端は丸い");
    expect(summary("gradient.linear")).toBe("直線のグラデーション");
    expect(summary("gradient.angular")).toBe("中心のまわりを 1 周するグラデーション");
    expect(summary("filter.glow")).toBe("ぼかした像（にじみ）を元の像に足して光らせる");
  });

  it("全ノードの、全部の入力とパラメータに、空でない名前が付く。分類にも名前がある", () => {
    for (const def of registry.values()) {
      expect(shortSummary(def.summary), def.type).not.toBe("");
      expect(categoryLabel(def.category), def.type).not.toBe(def.category);
      for (const [name, input] of Object.entries(def.inputs)) expect(shortLabel(input.doc), `${def.type}.${name}`).not.toBe("");
      for (const [name, param] of Object.entries(def.params)) expect(shortLabel(param.doc), `${def.type}.${name}`).not.toBe("");
    }
  });

  it("名前は、全角 12 文字までに収まる（半角は 0.5 文字）。インスペクタの 1 行に入る長さ（SPEC 7 章）", () => {
    const width = (label: string): number => [...label].reduce((sum, char) => sum + (char.charCodeAt(0) < 0x2000 ? 0.5 : 1), 0);
    const long: string[] = [];
    for (const def of registry.values()) {
      for (const [name, item] of [...Object.entries(def.inputs), ...Object.entries(def.params)]) {
        const label = shortLabel(item.doc);
        if (width(label) > 12) long.push(`${def.type}.${name}: ${label}`);
      }
    }
    expect(long).toEqual([]);
  });

  it("オンとオフのパラメータの名前は、オンのときにすることか、オンにする形式の名前。「true なら」で始めない", () => {
    for (const def of registry.values()) {
      for (const [name, param] of Object.entries(def.params)) {
        if (param.kind === "bool") expect(shortLabel(param.doc), `${def.type}.${name}`).not.toMatch(/^(true|false)\b/);
      }
    }
    // 「アルファを掛けて書き出す」では、アルファの値を指定して掛ける機能に読める。形式の名前にする（SPEC 16 章）。
    expect(shortLabel(registry.get("output.spritesheet")!.params.premultiplied!.doc)).toBe("乗算済みアルファ");
    expect(shortLabel(registry.get("output.sequence")!.params.premultiplied!.doc)).toBe("乗算済みアルファ");
    expect(shortLabel(registry.get("output.spritesheet")!.params.powerOfTwo!.doc)).toBe("2 のべき乗に切り上げる");
  });
});

describe("ファイルの内容から、画面用の形を作る", () => {
  it("調整値、ノード、キャンバスを読む", () => {
    const model = buildModel(shockwave)!;
    expect(model.description).toBe("中心から広がって消える衝撃波");
    expect(model.canvas).toEqual({ width: 128, height: 128, frames: 16, fps: 24, loop: false, anchor: [0.5, 0.5] });
    expect(model.params).toEqual([
      { name: "color", type: "color", value: "#ffb347", label: "色" },
      { name: "power", type: "number", value: 1, min: 0, max: 3, label: "光の強さ" },
    ]);
    expect(model.nodes.map((node) => node.id)).toEqual(["ring", "noise", "warp", "tint", "glow", "fade", "out"]);
    expect(model.nodes[2]!.inputs).toEqual({ in: "ring", map: "noise" });
    expect(model.nodes[6]!.isOutput).toBe(true);
    expect(model.errors).toEqual([]);
    expect(model.compiled).not.toBeNull();
    expect(buildModel(explosion)!.nodes).toHaveLength(23);
  });

  it("短い書き方の調整値は、値から型を決める", () => {
    const text = shockwave.replace('"power": { "type": "number", "value": 1.0, "min": 0, "max": 3, "label": "光の強さ" }', '"power": 1.5, "on": true, "at": [0.2, 0.8], "tone": "#336699"');
    expect(buildModel(text)!.params.slice(1)).toEqual([
      { name: "power", type: "number", value: 1.5 },
      { name: "on", type: "bool", value: true },
      { name: "at", type: "vec2", value: [0.2, 0.8] },
      { name: "tone", type: "color", value: "#336699" },
    ]);
  });

  it("検証を通らないグラフも開ける。問題から、ノードを取り出せる", () => {
    const broken = shockwave.replace('"radiusPx": 6', '"radius": 6');
    const model = buildModel(broken)!;
    expect(model.compiled).toBeNull();
    expect(model.errors.map((issue) => issue.code)).toEqual(["E_UNKNOWN_KEY"]);
    expect(issueNode(model.errors[0]!)).toBe("glow");
    expect(model.nodes).toHaveLength(7);
    expect(issueNode({ severity: "error", code: "E_CANVAS", path: "canvas.size", message: "" })).toBeNull();
    // JSON として読めなければ、作れない。
    expect(buildModel("{ nodes: ")).toBeNull();
  });
});

describe("値の種類", () => {
  const ring = registry.get("shape.ring")!;
  const glow = registry.get("filter.glow")!;
  const fbm = registry.get("noise.fbm")!;

  it("ファイルに書かれた値から、種類を決める", () => {
    expect(classify(ring.params.softness!, undefined)).toBe("const");
    expect(classify(ring.params.softness!, 0.02)).toBe("const");
    expect(classify(ring.params.softness!, "$power")).toBe("param");
    expect(classify(ring.params.softness!, "radius * 0.75")).toBe("expr");
    expect(classify(ring.params.softness!, "0.02")).toBe("expr");
    expect(classify(ring.params.radius!, { from: 0.05, to: 0.36 })).toBe("tween");
    expect(classify(ring.params.radius!, { keys: [[0, 0]] })).toBe("keys");
    expect(classify(ring.params.center!, ["0.5 + $x", 0.5])).toBe("const");
    expect(classify(glow.params.color!, "#ffffff")).toBe("const");
    expect(classify(glow.params.color!, "$color")).toBe("param");
    expect(classify(glow.params.color!, "darken($color, 0.6)")).toBe("expr");
    expect(referenceName("$color")).toBe("color");
    expect(referenceName("$color * 2")).toBeNull();
  });

  it("選べる種類は、型と、アニメーションを書けるかで決まる", () => {
    expect(kindsFor(ring.params.radius!)).toEqual(["const", "param", "tween", "keys", "expr"]);
    expect(kindsFor(ring.params.center!)).toEqual(["const", "param", "tween", "keys"]);
    expect(kindsFor(glow.params.color!)).toEqual(["const", "param", "tween", "keys", "expr"]);
    expect(kindsFor(glow.params.mode!)).toEqual(["const", "param"]);
    // seed は int。アニメーションを書けない number には、tween と keys を出さない。
    expect(kindsFor(fbm.params.seed!)).toEqual(["const", "param", "expr"]);
    expect(classify(fbm.params.seed!, "$seed + 13")).toBe("expr");
    for (const def of registry.values()) {
      for (const param of Object.values(def.params)) {
        const kinds = kindsFor(param);
        expect(kinds.includes("tween")).toBe(isAnimatable(param));
        if (param.kind === "file") expect(kinds).toEqual([]);
        if (param.kind === "enum" || param.kind === "gradient") expect(kinds).toEqual(["const", "param"]);
      }
    }
    expect(compatibleParamTypes(ring.params.radius!)).toEqual(["number", "int"]);
    expect(compatibleParamTypes(fbm.params.seed!)).toEqual(["int"]);
  });

  it("種類を変えて書いた値は、どれも検証を通る。今のフレームでの値を引き継ぐ", () => {
    const graph = validateText(shockwave, registry).graph!;
    const cases: [string, string, ValueKind[]][] = [
      ["ring", "softness", ["tween", "keys", "expr", "const"]],
      ["ring", "radius", ["const", "keys", "expr"]],
      ["ring", "center", ["tween", "keys", "const"]],
      ["glow", "color", ["tween", "keys", "expr", "const"]],
      ["glow", "strength", ["tween", "keys", "const"]],
    ];
    for (const [node, key, kinds] of cases) {
      const def = registry.get(graph.nodes[node]!.type)!.params[key]!;
      const raw = (JSON.parse(shockwave) as { nodes: Record<string, Record<string, JsonValue>> }).nodes[node]![key];
      const current = valueAt(graph.nodes[node]!, key, timeAt(6, graph.canvas));
      for (const kind of kinds) {
        const value = convertValue(def, raw, kind, current);
        const text = setNodeValue(shockwave, registry, node, key, value);
        const errors = validateText(text, registry).issues.filter((issue) => issue.severity === "error");
        expect(errors, `${node}.${key} → ${kind}: ${JSON.stringify(value)}`).toEqual([]);
        if (kind !== "expr") expect(classify(def, value)).toBe(kind);
      }
    }
    // radius は、フレーム 6（t = 0.4）で 0.2931。定数にすると、その値になる。
    const radius = registry.get("shape.ring")!.params.radius!;
    expect(convertValue(radius, { from: 0.05, to: 0.36, ease: "outCubic" }, "const", valueAt(graph.nodes.ring!, "radius", timeAt(6, graph.canvas)))).toBeCloseTo(0.293, 3);
    // 調整値につないでいた値は、動きに変えても、つないだまま。
    expect(convertValue(glow.params.strength!, "$power", "tween", 1)).toEqual({ from: "$power", to: "$power" });
    expect(convertValue(glow.params.strength!, "$power", "expr", 1)).toBe("$power");
    expect(convertValue(ring.params.softness!, 0.02, "expr", 0.02)).toBe("0.02");
  });

  it("色を、ファイルに書く形にする", () => {
    expect(colorToHex([1, 0.7, 0.28, 1])).toBe("#ffb347");
    // プリマルチプライドから戻す。透明度があれば、8 桁で書く。
    expect(colorToHex([0.5, 0.25, 0, 0.5])).toBe("#ff800080");
    expect(colorToHex([0, 0, 0, 0])).toBe("#00000000");
    expect(cssColor("#fa0")).toBe("#ffaa00ff");
    expect(cssColor("white")).toBeNull();
  });

  it("スライダーの範囲と刻みを、ノード定義から決める", () => {
    // 設計キャンバスの絵と同じ刻み。0〜0.5 と 0〜3 は 0.01、0〜64 は 1。
    expect(sliderStep(0, 0.5, false)).toBe(0.01);
    expect(sliderStep(0, 3, false)).toBe(0.01);
    expect(sliderStep(0, 64, false)).toBe(1);
    expect(sliderStep(0, 8, true)).toBe(1);
    expect(decimalsOf(0.01)).toBe(2);
    expect(decimalsOf(1)).toBe(0);
    expect(formatNumber(1, 2)).toBe("1.00");
    expect(formatNumber(0.0235, 2)).toBe("0.0235");
    expect(formatNumber(6, 0)).toBe("6");
    const numberParam = (def: ParamDef | undefined): NumberParam => {
      if (def?.kind !== "number") throw new Error("number のパラメータではありません。");
      return def;
    };
    expect(sliderRange(numberParam(ring.params.softness), 0.02)).toEqual([0, 0.5]);
    expect(sliderRange(numberParam(glow.params.radiusPx), 6)).toEqual([0, 64]);
    // 範囲のない角度は、0〜360。値が外にあれば、値まで広げる。
    expect(sliderRange(numberParam(ring.params.arcStart), 0)).toEqual([0, 360]);
    expect(sliderRange(numberParam(ring.params.arcStart), -120)).toEqual([-120, 360]);
    expect(numericValue(" 0.5 ")).toBe(0.5);
    expect(numericValue("$size * 0.3")).toBe("$size * 0.3");
  });
});

describe("動きを示す曲線", () => {
  const graph = validateText(shockwave, registry).graph!;

  it("トゥイーンの値を、t = 0〜1 で並べる", () => {
    const data = sampleCurve(graph.nodes.ring!, "radius", graph.canvas, 10)!;
    expect(data.series).toHaveLength(1);
    expect(data.series[0]).toHaveLength(11);
    expect(data.min).toBeCloseTo(0.05);
    expect(data.max).toBeCloseTo(0.36);
    // outCubic。はじめは速く、あとはゆっくり。
    expect(data.series[0]![5]!).toBeGreaterThan((0.05 + 0.36) / 2);
    // 枠の左下から右上へ。
    expect(curvePath(data.series[0]!, data).startsWith("M 6 50 L")).toBe(true);
    expect(curvePath(data.series[0]!, data).endsWith("282 6")).toBe(true);
    expect(curveX(0.4)).toBeCloseTo(116.4);
    expect(curveY(1, { min: 1, max: 1 })).toBe(28);
  });

  it("vec2 は 2 本。色やグラデーションは、曲線にしない", () => {
    expect(sampleCurve(graph.nodes.ring!, "center", graph.canvas, 4)!.series).toHaveLength(2);
    expect(sampleCurve(graph.nodes.glow!, "color", graph.canvas, 4)).toBeNull();
    expect(sampleCurve(graph.nodes.tint!, "stops", graph.canvas, 4)).toBeNull();
    // t から、フレーム番号を逆算する（ループでなければ、最後のフレームで t = 1）。
    expect(timeOf(1, graph.canvas)).toEqual({ t: 1, frame: 15, frames: 16 });
    expect(timeOf(0.5, { frames: 16, loop: true })).toEqual({ t: 0.5, frame: 8, frames: 16 });
  });
});

describe("Aizome のトークン", () => {
  const css = tokensToCss(readFileSync(`${root}packages/editor/src/aizome/tokens.json`, "utf8"));

  it("tokens.json の値を、そのまま CSS 変数にする。ダークが既定で、ライトに切り替えられる", () => {
    expect(css).toContain("--ai-800: #13316d;");
    expect(css).toContain("--radius-md: 6px;");
    expect(css).toContain("--control-sm: 28px;");
    expect(css).toContain("--space-4: 16px;");
    const dark = css.slice(css.indexOf(':root,\n[data-theme="dark"]'), css.indexOf('[data-theme="light"] {'));
    const light = css.slice(css.indexOf('[data-theme="light"] {'));
    expect(dark).toContain("--bg: var(--sumi-950);");
    expect(dark).toContain("--primary: var(--ai-300);");
    expect(dark).toContain("--shadow-md: 0 8px 20px -4px #000000a6;");
    expect(light).toContain("--bg: var(--sumi-50);");
    expect(light).toContain("--primary: var(--ai-800);");
    // ページは外部から何も読み込めない。フォントは、代替のフォントまで書いてある。
    expect(css).toContain('--font-sans: "IBM Plex Sans JP", "Hiragino Sans"');
    expect(css).not.toContain("http");
  });

  it("部品のスタイルは、外部から何も読み込まない", () => {
    // フォントは、同じフォルダのファイルだけを読む。IBM が配っているファイルを、名前を変えずに置き、ライセンス文を添えてある。
    const fonts = readFileSync(`${root}packages/editor/src/aizome/fonts.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const urls = [...fonts.matchAll(/url\("([^"]+)"\)/g)].map((match) => match[1]!);
    expect(urls).toEqual([
      "./fonts/IBMPlexSansJP-Regular.woff2",
      "./fonts/IBMPlexSansJP-Medium.woff2",
      "./fonts/IBMPlexSansJP-SemiBold.woff2",
      "./fonts/IBMPlexMono-Regular.woff2",
      "./fonts/IBMPlexMono-Medium.woff2",
    ]);
    for (const url of urls) {
      // woff2 のファイルは、先頭が "wOF2"。
      expect(readFileSync(`${root}packages/editor/src/aizome/${url.slice(2)}`).subarray(0, 4).toString("latin1"), url).toBe("wOF2");
    }
    const license = readFileSync(`${root}packages/editor/src/aizome/fonts/LICENSE.txt`, "utf8");
    expect(license).toContain('Copyright © 2017 IBM Corp. with Reserved Font Name "Plex"');
    expect(license).toContain("SIL OPEN FONT LICENSE Version 1.1");

    // コメントは除いて調べる（外した @import のことを、コメントに書いてある）。
    const rules = (file: string): string => readFileSync(`${root}packages/editor/src/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules("aizome/components.css")).not.toMatch(/@import|url\(|https?:/);
    expect(rules("styles.css")).not.toMatch(/@import|url\(|https?:/);
  });
});

describe("曲線の点を、ドラッグして直す（SPEC 14.3）", () => {
  const canvas = { frames: 16, loop: false };
  const loop = { frames: 16, loop: true };

  it("横は、フレームの時刻に吸いつく。小数 4 桁に丸める。Shift（free）は、吸いつけずに 3 桁", () => {
    // 16 フレームの 6 フレーム目（0 始まりで 5）は、5 / 15。
    expect(snapTime(0.34, canvas)).toBe(0.3333);
    expect(snapTime(0.2, canvas)).toBe(0.2);
    expect(snapTime(0.99, canvas)).toBe(1);
    expect(snapTime(-0.2, canvas)).toBe(0);
    expect(snapTime(1.5, canvas)).toBe(1);
    // ループは、t が 1 になる手前までがフレーム（1 / 16 刻み）。
    expect(snapTime(0.34, loop)).toBe(0.3125);
    expect(snapTime(0.34321, canvas, true)).toBe(0.343);
    expect(frameSpan(canvas)).toBe(15);
    expect(frameSpan(loop)).toBe(16);
    expect(frameSpan({ frames: 1, loop: false })).toBe(1);
  });

  it("吸いついた時刻から、フレームの番号が分かる", () => {
    expect(frameAt(0.3333, canvas)).toBe(5);
    expect(frameAt(0, canvas)).toBe(0);
    expect(frameAt(1, canvas)).toBe(15);
    expect(frameAt(0.343, canvas)).toBeNull();
    expect(frameAt(1, loop)).toBe(16);
  });

  it("縦は、刻みに吸いつく。厳密な範囲の外へは出ない", () => {
    expect(snapValue(0.8034, 0.01, false)).toBe(0.8);
    expect(snapValue(20.3, 1, false)).toBe(20);
    expect(snapValue(0.12345678, 0.01, true)).toBe(0.1235);
    expect(snapValue(1.2, 0.01, false, { hardMin: 0, hardMax: 1 })).toBe(1);
    expect(snapValue(-3, 1, false, { hardMin: 0 })).toBe(0);
    // 刻みの小数の桁で丸める（0.1 + 0.2 のような誤差を、ファイルに書かない）。
    expect(snapValue(0.1 + 0.2, 0.1, false)).toBe(0.3);
    expect(snapValue(0.30000000000000004, 0.001, false)).toBe(0.3);
  });

  it("縦の範囲は、スライダーの範囲を、曲線が通る値まで広げたもの", () => {
    expect(plotRange([0, 1], [0.2, 0.9])).toEqual({ min: 0, max: 1 });
    expect(plotRange([0, 1], [-0.5, 2])).toEqual({ min: -0.5, max: 2 });
    expect(plotRange([3, 3], [3])).toEqual({ min: 2.5, max: 3.5 });
    const box = plotBox(288);
    expect(box).toEqual({ width: 288, height: 140, left: 8, right: 280, top: 16, bottom: 120 });
    expect(plotX(0.5, box)).toBe(144);
    expect(plotY(1, { min: 0, max: 1 }, box)).toBe(16);
    expect(plotY(0, { min: 0, max: 1 }, box)).toBe(120);
    expect(plotTime(144, box)).toBe(0.5);
    expect(plotTime(-20, box)).toBe(0);
    expect(plotValue(68, { min: 0, max: 64 }, box)).toBe(32);
    expect(plotValue(500, { min: 0, max: 64 }, box)).toBe(0);
  });

  it("キーは、隣のキーを追い越せない。隣と同じ時刻までは寄せられる", () => {
    const keys = [[0, 0], [0.2, 1, "outQuad"], [1, 0]];
    const times = [0, 0.2, 1];
    expect(moveKey(keys, times, 1, 0.3333, 0.8)).toEqual([[0, 0], [0.3333, 0.8, "outQuad"], [1, 0]]);
    expect(moveKey(keys, times, 1, 1.4, null)).toEqual([[0, 0], [1, 1, "outQuad"], [1, 0]]);
    expect(moveKey(keys, times, 2, 0.1, null)).toEqual([[0, 0], [0.2, 1, "outQuad"], [0.2, 0]]);
    expect(moveKey(keys, times, 0, -1, null)[0]).toEqual([0, 0]);
    // 値だけ、時刻だけを変えられる（式で書いた側は、変えない）。
    expect(moveKey([[0, "$power"], [1, 0]], [0, 1], 0, 0.4, null)).toEqual([[0.4, "$power"], [1, 0]]);
    expect(moveKey([["$speed", 1], [1, 0]], [0.5, 1], 0, null, 0.3)).toEqual([["$speed", 0.3], [1, 0]]);
    // 元の並びは、書き換えない。
    expect(keys[1]).toEqual([0.2, 1, "outQuad"]);
  });

  it("キーを追加する。時刻の順に入れ、その区間の動きを引き継ぐ。同じ時刻のキーがあれば、追加しない", () => {
    const keys = [[0, 0, "outExpo"], [0.5, 1], [1, 0]];
    const times = [0, 0.5, 1];
    expect(insertKey(keys, times, 0.2, 0.7)).toEqual({ keys: [[0, 0, "outExpo"], [0.2, 0.7, "outExpo"], [0.5, 1], [1, 0]], index: 1, added: true });
    // 手前のキーに動きを書いていなければ（全体の ease を使う）、追加するキーにも書かない。
    expect(insertKey(keys, times, 0.8, 0.4).keys).toEqual([[0, 0, "outExpo"], [0.5, 1], [0.8, 0.4], [1, 0]]);
    expect(insertKey(keys, times, 0.5, 9)).toEqual({ keys, index: 1, added: false });
    // 最初のキーより前、最後のキーより後にも追加できる。
    expect(insertKey([[0.3, 1], [0.6, 0]], [0.3, 0.6], 0.1, 1)).toMatchObject({ keys: [[0.1, 1], [0.3, 1], [0.6, 0]], index: 0 });
    expect(insertKey([[0.3, 1, "step"], [0.6, 0]], [0.3, 0.6], 0.9, 0)).toMatchObject({ keys: [[0.3, 1, "step"], [0.6, 0], [0.9, 0]], index: 2 });
  });

  it("曲線の点の並びに、角になる時刻を入れる。値が跳ぶ位置は、縦の線になる", () => {
    const fade = validateText(setNodeValue(shockwave, registry, "fade", "opacity", { keys: [[0, 0], [0.5, 1], [0.5, 0.2], [1, 0]] }), registry).graph!.nodes.fade!;
    const points = curvePoints(fade, "opacity", canvas, [0, 0.5, 0.5, 1])!;
    expect(points[0]).toEqual([0, 0]);
    expect(points.at(-1)).toEqual([1, 0]);
    const at = (t: number): number => points.find((point) => point[0] === t)![1];
    // 同じ時刻のキーでは、後のキーの値になる。その直前は、前のキーの値。
    expect(at(0.5)).toBe(0.2);
    expect(points.find((point) => point[0] < 0.5 && point[0] > 0.4999)![1]).toBeCloseTo(1, 4);
    const range = plotRange([0, 1], points.map((point) => point[1]));
    expect(plotPath(points, range, plotBox(288)).startsWith("M 8 120 L ")).toBe(true);
    // 数値でないパラメータには、曲線を出さない。
    expect(curvePoints(validateText(shockwave, registry).graph!.nodes.tint!, "stops", canvas)).toBeNull();
  });

  it("動きのメニューは、14 種類を、入りと出が横に並ぶ順に出す。形は、core の ease から描く", () => {
    expect([...EASE_MENU].sort()).toEqual([...EASE_NAMES].sort());
    expect(EASE_MENU.slice(0, 4)).toEqual(["linear", "step", "inQuad", "outQuad"]);
    expect(easeIconPath("linear")).toBe("M 3 21 L 37 3");
    expect(easeIconPath("step")).toBe("M 3 21 L 37 21 L 37 3");
    for (const name of EASE_MENU) {
      const path = easeIconPath(name);
      expect(path.startsWith("M 3 21 "), name).toBe(true);
      expect(path.endsWith(" 37 3"), name).toBe(true);
    }
    expect(isEaseName("outExpo")).toBe(true);
    expect(isEaseName("bounce")).toBe(false);
  });

  it("tween のキーは、決まった順に追加する。既定値と同じ値は、書かない", () => {
    const tween = { from: 1, to: 0 };
    expect(withTweenKey(tween, "start", 0, 0)).toBe(tween);
    expect(Object.keys(withTweenKey(tween, "start", 0.2, 0))).toEqual(["from", "to", "start"]);
    expect(Object.keys(withTweenKey({ from: 1, to: 0, ease: "outQuad" }, "end", 0.8, 1))).toEqual(["from", "to", "end", "ease"]);
    expect(withTweenKey({ from: 1, to: 0, start: 0.5 }, "start", 0, 0)).toEqual({ from: 1, to: 0, start: 0 });
    expect(Object.keys(withKey({ ease: "linear" }, KEYS_ORDER, "keys", []))).toEqual(["keys", "ease"]);
  });
});

describe("グラデーションを、ハンドルで直す（SPEC 14.3）", () => {
  const stopsOf = (text: string) => {
    const expr = validateText(text, registry).graph!.nodes.tint!.params.stops!;
    if (expr.kind !== "gradient") throw new Error("gradient ではありません");
    return expr.gradient.stops;
  };

  it("色だけを並べた書き方と、[位置, 色] の書き方を読む。色の種類を見分ける", () => {
    expect(readGradient(["#00000000", "$color", "#ffffff"])).toEqual({
      paired: false,
      stops: [
        { pos: 0, color: "#00000000" },
        { pos: 0.5, color: "$color" },
        { pos: 1, color: "#ffffff" },
      ],
    });
    const paired = readGradient([[0, "#000"], [0.3, "darken($color, 0.4)"]]);
    expect(paired.paired).toBe(true);
    expect(toPairs(paired.stops)).toEqual([[0, "#000"], [0.3, "darken($color, 0.4)"]]);
    expect(colorKind("#ff5500")).toBe("value");
    expect(colorKind("$color")).toBe("param");
    expect(colorKind("darken($color, 0.4)")).toBe("expr");
    expect(colorKind("alpha($color, 0.5)")).toBe("expr");
  });

  it("ある位置の色は、プリマルチプライドで補間した色（core の表と同じ）", () => {
    const stops = stopsOf(shockwave);
    // 透明（位置 0）と #ffb347（位置 0.5）の間。色はそのままで、アルファだけが半分になる。
    expect(gradientHexAt(stops, 0.25)).toBe("#ffb34780");
    expect(gradientHexAt(stops, 0)).toBe("#00000000");
    expect(gradientHexAt(stops, 0.5)).toBe("#ffb347");
    expect(gradientHexAt(stops, 2)).toBe("#ffffff");
    const lut = gradientLut({ stops }, 256);
    for (const index of [0, 37, 128, 200, 255]) {
      const color = gradientAt(stops, index / 255);
      for (let channel = 0; channel < 4; channel++) expect(color[channel]).toBeCloseTo(lut[index * 4 + channel]!, 5);
    }
  });

  it("色を動かすと、[位置, 色] の書き方になる。隣の色は、追い越せない", () => {
    const { stops } = readGradient(["#00000000", "$color", "#ffffff"]);
    const positions = [0, 0.5, 1];
    expect(moveStop(stops, positions, 1, 0.62)).toEqual([[0, "#00000000"], [0.62, "$color"], [1, "#ffffff"]]);
    expect(moveStop(stops, positions, 1, 1.4)).toEqual([[0, "#00000000"], [1, "$color"], [1, "#ffffff"]]);
    expect(moveStop(stops, positions, 2, 0.1)).toEqual([[0, "#00000000"], [0.5, "$color"], [0.5, "#ffffff"]]);
    expect(moveStop(stops, positions, 0, -0.3)).toEqual([[0, "#00000000"], [0.5, "$color"], [1, "#ffffff"]]);
  });

  it("色を追加する。位置の順に入れる。追加しても、絵は変わらない", () => {
    const view = readGradient(["#00000000", "$color", "#ffffff"]);
    const before = stopsOf(shockwave);
    const result = insertStop(view.stops, [0, 0.5, 1], 0.75, gradientHexAt(before, 0.75));
    expect(result).toEqual({ stops: [[0, "#00000000"], [0.5, "$color"], [0.75, "#ffd9a3"], [1, "#ffffff"]], index: 2 });
    const after = stopsOf(setNodeValue(shockwave, registry, "tint", "stops", result.stops));
    const a = gradientLut({ stops: before }, 64);
    const b = gradientLut({ stops: after }, 64);
    // 追加した色は 8 ビットに丸めるので、丸め誤差（1 階調の半分）だけの差は出る。
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i]! - b[i]!)).toBeLessThan(1 / 255);
    // 同じ位置に追加すると、その色の後ろに入る。
    expect(insertStop(view.stops, [0, 0.5, 1], 0.5, "#123456").index).toBe(2);
  });

  it("色を消す。残りの色の位置は変えない", () => {
    expect(removeStop(readGradient([[0, "#000"], [0.25, "#111"], [0.5, "#222"], [1, "#fff"]]), 1)).toEqual([[0, "#000"], [0.5, "#222"], [1, "#fff"]]);
    // 色だけを並べた書き方は、消した後も等間隔になるときだけ、そのまま。
    expect(removeStop(readGradient(["#000", "#888", "#fff"]), 1)).toEqual(["#000", "#fff"]);
    expect(removeStop(readGradient(["#000", "#888", "#fff"]), 0)).toEqual([[0.5, "#888"], [1, "#fff"]]);
  });
});

describe("vec2 と色の動きを、ドラッグして直す（SPEC 14.3）", () => {
  const canvas = { frames: 16, loop: false };
  const withCenter = (value: JsonValue) => validateText(setNodeValue(shockwave, registry, "ring", "center", value), registry).graph!.nodes.ring!;
  const withColor = (value: JsonValue) => validateText(setNodeValue(shockwave, registry, "glow", "color", value), registry).graph!.nodes.glow!;

  it("vec2 の縦の範囲は、既定値から決める（スライダーの範囲がないときと同じ決め方）", () => {
    expect(vec2Range([0.5, 0.5])).toEqual([0, 1]);
    expect(vec2Range([0, 0])).toEqual([0, 1]);
    expect(vec2Range([1, 1])).toEqual([0, 2]);
    expect(vec2Range([0.5, 3])).toEqual([0, 6]);
    expect(vec2Range([-1, 0.2])).toEqual([-2, 1]);
  });

  it("vec2 のトゥイーンは、低い枠に描く", () => {
    expect(plotBox(288, true)).toEqual({ width: 288, height: 110, left: 8, right: 280, top: 14, bottom: 94 });
    expect(plotY(0.5, { min: 0, max: 1 }, plotBox(288, true))).toBe(54);
  });

  it("vec2 の曲線は、X と Y の 2 本。数値の曲線は 1 本", () => {
    const ring = withCenter({ keys: [[0, [0.5, 0.6]], [0.5, [0.5, 0.3]], [1, [0.5, 0.6]]] });
    const data = curveSeries(ring, "center", canvas, [0, 0.5, 1])!;
    expect(data.series).toHaveLength(2);
    expect(data.series[0]!.every((x) => x === 0.5)).toBe(true);
    const y = seriesPoints(data, 1);
    expect(y[0]).toEqual([0, 0.6]);
    expect(y.find((point) => point[0] === 0.5)).toEqual([0.5, 0.3]);
    expect(y.at(-1)).toEqual([1, 0.6]);
    // 数値だけの形は、vec2 を受け付けない。
    expect(curvePoints(ring, "center", canvas)).toBeNull();
    expect(curveSeries(validateText(shockwave, registry).graph!.nodes.fade!, "opacity", canvas)!.series).toHaveLength(1);
    expect(curveSeries(validateText(shockwave, registry).graph!.nodes.tint!, "stops", canvas)).toBeNull();
  });

  it("vec2 のキーは、成分ごとに値を変える。時刻は、X と Y で 1 つ", () => {
    const keys = [[0, [0.5, 0.6]], [0.5, [0.5, 0.3], "outQuad"], [1, [0.5, 0.6]]];
    expect(moveKey(keys, [0, 0.5, 1], 1, 0.6, [0.5, 0.15])).toEqual([[0, [0.5, 0.6]], [0.6, [0.5, 0.15], "outQuad"], [1, [0.5, 0.6]]]);
    expect(insertKey(keys, [0, 0.5, 1], 0.8, [0.5, 0.48])).toMatchObject({ keys: [[0, [0.5, 0.6]], [0.5, [0.5, 0.3], "outQuad"], [0.8, [0.5, 0.48], "outQuad"], [1, [0.5, 0.6]]], index: 2 });
  });

  it("色の動きは、時刻と色の並びにして、横が時間のバーに描く。ある時刻の色は、その時の色", () => {
    const glow = withColor({ keys: [[0, "#ffffff"], [0.3, "$color"], [1, "#ffb34700"]] });
    const samples = colorSamples(glow, "color", canvas, [0, 0.3, 1])!;
    expect(samples[0]).toEqual([0, "#ffffff"]);
    expect(samples.find((sample) => sample[0] === 0.3)).toEqual([0.3, "#ffb347"]);
    expect(samples.at(-1)).toEqual([1, "#00000000"]);
    // 時刻の順に並ぶ。
    expect(samples.every((sample, index) => index === 0 || sample[0] > samples[index - 1]![0])).toBe(true);
    // 設計キャンバスの絵と同じ値（t = 0.4 で、#ffb347 が少し透ける）。
    expect(colorHexAt(glow, "color", 0.4, canvas)).toBe("#ffb347db");
    expect(colorHexAt(withColor({ from: "#ffffff", to: "$color" }), "color", 0.4, canvas)).toBe("#ffe1b5");
    // 色でないパラメータには、帯を出さない。
    expect(colorSamples(glow, "radiusPx", canvas)).toBeNull();
    expect(colorHexAt(glow, "radiusPx", 0, canvas)).toBeNull();
  });
});

describe("粒の補助線（SPEC 14.4）", () => {
  const sparks = readFileSync(`${root}examples/sparks.fx.json`, "utf8");
  const graphOf = (text: string) => validateText(text, registry).graph!;
  const point = (key: string, x = 0.5, y = 0.5): GuidePoint => ({ key, x, y, heading: 0, angle: 0, size: 1, opacity: 1 });
  /** 縮めた絵。dots は、不透明な画素の位置。 */
  const picture = (width: number, height: number, dots: [number, number][]) => {
    const data = new Uint8Array(width * height * 4);
    for (const [x, y] of dots) data[(y * width + x) * 4 + 3] = 255;
    return { width, height, data };
  };

  it("補助線を出せるノードは、ノード定義の guides で見分ける。出すのは、出力につながるノードの全部", () => {
    const graph = graphOf(sparks);
    expect(hasGuideNodes(graph, registry)).toBe(true);
    expect(hasGuideNodes(graphOf(shockwave), registry)).toBe(false);
    expect(guideTargets(graph, registry)).toEqual(["sparks"]);
    // 出力につながらない粒のノードは、選んだときだけ出す。補助線を出せないノードを選んでいるときは、全部。
    const extra = graphOf(sparks.replace('    "tails": {', '    "extra": { "type": "particle.simulate", "in": "streak", "count": 3 },\n    "tails": {'));
    expect(guideTargets(extra, registry)).toEqual(["sparks"]);
    expect(guideTargets(extra, registry, "extra")).toEqual(["extra"]);
    expect(guideTargets(extra, registry, "tint")).toEqual(["sparks"]);
    expect(guideTargets(extra, registry, "nothing")).toEqual(["sparks"]);
  });

  it("道筋は、同じ粒の点を、フレームの順に結ぶ。出たフレームから、消えるフレームまで", () => {
    const frames = [[point("a")], [point("a"), point("b")], [point("b")], []];
    expect(guideTracks(frames, false)).toEqual([
      { key: "a", frames: [0, 1] },
      { key: "b", frames: [1, 2] },
    ]);
    // 同じ粒が、間を空けてもう一度出るときは、道筋を分ける。
    expect(guideTracks([[point("a")], [], [point("a")]], false)).toEqual([
      { key: "a", frames: [0] },
      { key: "a", frames: [2] },
    ]);
  });

  it("ループ素材では、最終フレームと先頭のフレームも、同じ粒ならつなぐ", () => {
    const frames = [[point("a")], [point("a")], [], [point("a")]];
    expect(guideTracks(frames, true)).toEqual([{ key: "a", frames: [3, 0, 1] }]);
    expect(guideTracks(frames, false)).toEqual([
      { key: "a", frames: [0, 1] },
      { key: "a", frames: [3] },
    ]);
    // 一周ずっと見えている粒は、先頭のフレームから。
    expect(guideTracks([[point("a")], [point("a")], [point("a")]], true)).toEqual([{ key: "a", frames: [0, 1, 2] }]);
  });

  it("道筋を、通過済み（今のフレームまで）と、未通過に分ける", () => {
    const track = { key: "a", frames: [2, 3, 4, 5] };
    expect(splitTrack(track, 4, 10, false)).toEqual({ past: [2, 3, 4], future: [4, 5] });
    expect(splitTrack(track, 2, 10, false)).toEqual({ past: [2], future: [2, 3, 4, 5] });
    // 今のフレームに、その粒がいない。前の道筋は通過済み、後の道筋は未通過。
    expect(splitTrack(track, 8, 10, false)).toEqual({ past: [2, 3, 4, 5], future: [] });
    expect(splitTrack(track, 0, 10, false)).toEqual({ past: [], future: [2, 3, 4, 5] });
    // ループ素材の、継ぎ目をまたぐ道筋。
    const wrapped = { key: "a", frames: [8, 9, 0, 1] };
    expect(splitTrack(wrapped, 0, 10, true)).toEqual({ past: [8, 9, 0], future: [0, 1] });
    expect(splitTrack(wrapped, 2, 10, true)).toEqual({ past: [8, 9, 0, 1], future: [] });
    expect(splitTrack(wrapped, 7, 10, true)).toEqual({ past: [], future: [8, 9, 0, 1] });
  });

  it("粒の絵の中心は、不透明度の重心。キャンバスの中央からのずれを、短辺を 1.0 とする長さで返す", () => {
    // 20×20 の絵の、中央の 4 画素。ずれは 0。
    expect(pictureOffset(picture(20, 20, [[9, 9], [10, 9], [9, 10], [10, 10]]))).toEqual({ x: 0, y: 0 });
    // 2 画素だけ下。ずれは 0.10。
    const down = pictureOffset(picture(20, 20, [[9, 11], [10, 11], [9, 12], [10, 12]]))!;
    expect(down.x).toBeCloseTo(0, 6);
    expect(down.y).toBeCloseTo(0.1, 6);
    expect(offsetLength(down)).toBeGreaterThan(OFFSET_THRESHOLD);
    expect(offsetDirection(down)).toBe("下");
    // 横長の絵でも、短辺を 1.0 とする。
    expect(pictureOffset(picture(40, 20, [[29, 9], [30, 9], [29, 10], [30, 10]]))).toEqual({ x: 0.5, y: 0 });
    // 絵が空なら、求めない。
    expect(pictureOffset(picture(20, 20, []))).toBeNull();
    // 向きは、8 つ。
    expect([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([x, y]) => offsetDirection({ x: x!, y: y! }))).toEqual(["右", "右下", "下", "左下", "左", "左上", "上", "右上"]);
    expect(offsetDirection({ x: 0.1, y: -0.02 })).toBe("右");
  });

  it("粒ごとの絵の中心は、粒の位置 + ずれ × 大きさ を、絵の向きだけ回した位置", () => {
    const square = { width: 128, height: 128 };
    const at = (angle: number, size = 1) => pictureCenter({ ...point("a"), angle, size }, { x: 0, y: 0.1 }, square).map((value) => Number(value.toFixed(4)));
    // 絵が回っていなければ、そのまま下へ。上へ進む粒（-90 度）では、右へ出る。下へ進む粒（90 度）では、左へ。
    expect(at(0)).toEqual([0.5, 0.6]);
    expect(at(-90)).toEqual([0.6, 0.5]);
    expect(at(90)).toEqual([0.4, 0.5]);
    expect(at(0, 0.5)).toEqual([0.5, 0.55]);
    // 横長のキャンバスでは、短辺（縦）を 1.0 とする長さを、UV へ直す。
    expect(pictureCenter({ ...point("a"), angle: -90 }, { x: 0, y: 0.1 }, { width: 256, height: 128 }).map((value) => Number(value.toFixed(4)))).toEqual([0.55, 0.5]);
  });

  it("粒のノードの後ろで、絵を動かすノード（変形、ゆがみ、粒）を見つける", () => {
    expect(movingNodeAfter(graphOf(sparks), registry, "sparks")).toBeNull();
    const shaken = graphOf(
      sparks.replace('"tails": { "type": "filter.trail", "in": "sparks",', '"shake": { "type": "transform.affine", "in": "sparks", "translate": [0.09, 0.05] },\n    "tails": { "type": "filter.trail", "in": "shake",'),
    );
    expect(movingNodeAfter(shaken, registry, "sparks")?.id).toBe("shake");
    // 粒のノードより前のノード、出力につながらないノードは、数えない。
    const before = graphOf(sparks.replace('"in": "streak",', '"in": "turned",').replace('    "sparks": {', '    "turned": { "type": "transform.affine", "in": "streak", "rotate": 10 },\n    "sparks": {'));
    expect(movingNodeAfter(before, registry, "sparks")).toBeNull();
    const aside = graphOf(sparks.replace('    "tails": {', '    "aside": { "type": "transform.affine", "in": "sparks" },\n    "tails": {'));
    expect(movingNodeAfter(aside, registry, "sparks")).toBeNull();
    expect(MOVING_CATEGORIES).toEqual(["transform", "distort", "particle"]);
  });

  it("補助線の内容を、全フレームぶん作る。粒が出る位置、絵を回すかどうかも、今の値から求める", () => {
    const graph = graphOf(sparks);
    const [set] = buildGuides(graph, registry);
    expect(set!.node.id).toBe("sparks");
    expect(set!.frames).toHaveLength(20);
    expect(set!.picture).toBe("streak");
    expect(set!.moving).toBeNull();
    // 36 個の粒が、それぞれ 1 本の道筋を持つ（火花は、1 回だけ出る）。
    expect(set!.tracks).toHaveLength(36);
    expect(new Set(set!.tracks.map((track) => track.key)).size).toBe(36);
    expect(set!.points[8]!.size).toBe(set!.frames[8]!.length);
    expect(guideOrigin(set!.node, graph.canvas, 8)).toEqual([0.5, 0.6]);
    expect(guideAlign(set!.node, graph.canvas, 8)).toBe(true);
    expect(guideOrigin(graph.nodes.tint!, graph.canvas, 0)).toBeNull();
    expect(buildGuides(graphOf(shockwave), registry)).toEqual([]);
  });

  it("連番をつないだ粒では、絵の中心のずれを求めない。粒の位置と道筋は、ほかの粒と同じ", () => {
    const text = readFileSync(`${root}samples/burst-water-flipbook.fx.json`, "utf8");
    const sets = buildGuides(graphOf(text), registry);
    // シートは、コマを並べた絵。全体の中心は、粒の絵の中心ではない。
    expect(sets.map((set) => [set.node.id, set.picture])).toEqual([
      ["lobesBig", null],
      ["lobesSmall", null],
      ["drops", "drop"],
      ["spray", "drop"],
    ]);
    expect(sets.every((set) => set.tracks.length > 0)).toBe(true);
    // 連番を無効にすると、入力の絵をそのまま表示するので、ずれを求める。
    const off = JSON.parse(text) as { nodes: Record<string, Record<string, unknown>> };
    off.nodes.sheetA!.disabled = true;
    expect(buildGuides(graphOf(JSON.stringify(off)), registry, "lobesBig").map((set) => set.picture)).toEqual(["sheetA"]);
  });

  it("通知の文言", () => {
    expect(offsetNote("sparks", "flash", { x: 0, y: 0.1 }, true)).toEqual({
      kind: "offset",
      node: "sparks",
      title: "粒の絵（flash）が、中央から下へ 0.10 ずれています",
      body: "絵は、粒の位置からずれて出ます。align がオンなので、進む向きに合わせて、粒の位置のまわりを回ります。",
    });
    expect(offsetNote("sparks", "flash", { x: -0.05, y: -0.05 }, false)).toMatchObject({ title: "粒の絵（flash）が、中央から左上へ 0.07 ずれています", body: "絵は、粒の位置から、そのずれの量だけずれて出ます。" });
    const shaken = graphOf(
      sparks.replace('"tails": { "type": "filter.trail", "in": "sparks",', '"shake": { "type": "transform.affine", "in": "sparks", "translate": [0.09, 0.05] },\n    "tails": { "type": "filter.trail", "in": "shake",'),
    );
    expect(movingNote("sparks", shaken.nodes.shake!)).toEqual({
      kind: "moving",
      node: "sparks",
      title: "補助線は、絵とずれています",
      body: "sparks の後ろの shake（transform.affine）が、絵を動かしています。補助線は、sparks の出力での位置です。",
    });
  });
});

describe("部品（SPEC 2.6）を使っているノードを、1 つのノードとして扱う", () => {
  const parts = readFileSync(`${root}examples/parts.fx.json`, "utf8");
  // 入力のある部品。lit が、部品 glowing を使っている。
  const LIT = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8 },
  "params": { "soft": 2 },
  "parts": {
    "glowing": {
      "label": "光らせる",
      "inputs": ["in"],
      "params": {
        "soft": { "type": "number", "value": 1, "label": "ぼかし" },
        "amount": { "type": "number", "value": 1, "min": 0, "max": 1, "label": "強さ" }
      },
      "nodes": {
        "blur": { "type": "filter.blur", "in": "in", "radiusPx": "$soft * 2" },
        "bright": { "type": "color.opacity", "in": "blur", "opacity": "$amount" }
      },
      "out": "bright"
    }
  },
  "nodes": {
    "dot": { "type": "shape.circle", "radius": 0.3 },
    "pre": { "type": "filter.blur", "in": "dot", "radiusPx": 1 },
    "lit": { "type": "part.glowing", "in": "pre", "soft": "$soft" },
    "out": { "type": "output.spritesheet", "in": "lit" }
  }
}
`;
  // 中に粒のノードがある部品を、2 回使う。
  const BURST = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8 },
  "parts": {
    "burst": {
      "label": "はじける粒",
      "params": { "seed": { "type": "int", "value": 1, "label": "散り方" } },
      "nodes": {
        "dot": { "type": "shape.circle", "radius": 0.03 },
        "sim": { "type": "particle.simulate", "in": "dot", "count": 4, "speed": 1, "life": 1, "seed": "$seed" }
      },
      "out": "sim"
    }
  },
  "nodes": {
    "a": { "type": "part.burst" },
    "b": { "type": "part.burst", "seed": 7 },
    "mix": { "type": "composite.layers", "in1": "a", "in2": "b", "mode": "max" },
    "out": { "type": "output.spritesheet", "in": "mix" }
  }
}
`;
  const errorsOf = (text: string): string[] => validateText(text, registry).issues.flatMap((issue) => (issue.severity === "error" ? [`${issue.code} ${issue.path}`] : []));
  const changedLines = (before: string, after: string): string[] => after.split("\n").filter((line) => !before.split("\n").includes(line));

  it("種類の名前から、部品の名前が分かる", () => {
    expect(PART_PREFIX).toBe("part.");
    expect(partName("part.orb")).toBe("orb");
    expect(partName("shape.circle")).toBeNull();
  });

  it("ノード定義の一覧に、そのファイルの部品を追加する。部品のないファイルでは、ふつうの一覧そのもの", () => {
    expect(registryFor(shockwave)).toBe(registry);
    const merged = registryFor(parts);
    expect(merged.size).toBe(registry.size + 1);
    // 部品は、ノード定義の形で入る。調整値の label が、欄の説明になる。アニメーションは書けない。
    const orb = merged.get("part.orb")!;
    expect(orb.category).toBe("part");
    expect(categoryLabel(orb.category)).toBe("部品");
    expect(orb.summary).toBe("回る玉");
    expect(Object.keys(orb.inputs)).toEqual([]);
    expect(Object.entries(orb.params).map(([name, param]) => [name, param.kind, param.doc, isAnimatable(param)])).toEqual([
      ["phase", "number", "回り始める位置", false],
      ["size", "number", "玉の大きさ", false],
    ]);
    expect(Object.keys(registryFor(LIT).get("part.glowing")!.inputs)).toEqual(["in"]);
    // 同じ内容なら、作り直さない。
    expect(registryFor(parts)).toBe(merged);
    // JSON として読めない内容でも、止まらない。
    expect(registryFor('{ "parts": ')).toBe(registry);
    // ふつうのノード定義の一覧には、追加しない。
    expect(registry.has("part.orb")).toBe(false);
  });

  it("画面用の形。部品の一覧と、部品を使っているノード。欄は、部品の調整値と入力", () => {
    const model = buildModel(parts)!;
    expect(model.errors).toEqual([]);
    expect(model.parts.map((part) => [part.name, part.label, part.comment, part.def?.type])).toEqual([["orb", "回る玉", "だ円の上を 1 周する玉と、そのまわりの輪。奥（上）へ回ると、小さくなる", "part.orb"]]);
    expect(model.nodes.map((node) => [node.id, node.part])).toEqual([
      ["orbA", "orb"],
      ["orbB", "orb"],
      ["orbC", "orb"],
      ["orbs", null],
      ["tails", null],
      ["tint", null],
      ["aura", null],
      ["out", null],
    ]);
    const orbB = model.nodes[1]!;
    expect(orbB.def?.type).toBe("part.orb");
    expect(orbB.raw).toEqual({ type: "part.orb", phase: 0.333, size: 0.04 });
    expect(orbB.isOutput).toBe(false);
    // 部品の出力にするノード（展開した後の ID）。サムネイルは、その絵。
    expect(model.compiled!.instances.orbB).toEqual({ part: "orb", out: "orbB.body", nodes: ["orbB.ball", "orbB.halo", "orbB.haloDim", "orbB.body"] });
    // 部品の入力も、ふつうの入力と同じに読む。
    expect(buildModel(LIT)!.nodes.map((node) => [node.id, node.inputs])).toEqual([
      ["dot", {}],
      ["pre", { in: "dot" }],
      ["lit", { in: "pre" }],
      ["out", { in: "lit", back: null, normal: null, flow: null, emissive: null }],
    ]);
  });

  it("部品の中の誤りは、部品の名前で引ける。ない部品を使っているノードは、定義がない", () => {
    const broken = buildModel(parts.replace('"type": "shape.circle"', '"type": "shape.circl"'))!;
    expect(broken.compiled).toBeNull();
    expect(broken.errors.map((issue) => [issue.code, issue.path, issueNode(issue), issuePart(issue)])).toEqual([["E_UNKNOWN_TYPE", "parts.orb.nodes.ball.type", null, "orb"]]);
    // 中に誤りがあっても、欄（部品の調整値）は出せる。
    expect(broken.nodes.slice(0, 3).map((node) => node.def?.type)).toEqual(["part.orb", "part.orb", "part.orb"]);

    const unknown = buildModel(parts.replace('"orbA": { "type": "part.orb" }', '"orbA": { "type": "part.nothing" }'))!;
    expect(unknown.errors.map((issue) => [issue.code, issueNode(issue), issuePart(issue)])).toEqual([["E_UNKNOWN_TYPE", "orbA", null]]);
    expect([unknown.nodes[0]!.part, unknown.nodes[0]!.def]).toEqual(["nothing", undefined]);
    expect(issuePart({ severity: "error", code: "E_CANVAS", path: "canvas.size", message: "" })).toBeNull();
  });

  it("値を書く、つなぐ、追加する、消す、名前を変える。どれも、ふつうのノードと同じ操作で、そのノードの行だけが変わる", () => {
    // 値。部品の調整値の順（soft、amount）に追加する。部品にないキーは拒否する。
    const valued = nodeValueOp("lit", "amount", "強さ", 0.5).apply(LIT);
    expect(changedLines(LIT, valued)).toEqual(['    "lit": { "type": "part.glowing", "in": "pre", "soft": "$soft", "amount": 0.5 },']);
    expect(errorsOf(valued)).toEqual([]);
    expect(nodeValueOp("lit", "amount", "強さ", undefined).apply(valued)).toBe(LIT);
    expect(() => nodeValueOp("lit", "nothing", "x", 1).apply(LIT)).toThrow('part.glowing に "nothing" というキーはありません。');

    // つなぐ。部品の入力をたどって、循環を見つける（pre → lit → pre）。
    expect(changedLines(LIT, connectOp("lit", "in", "dot").apply(LIT))).toEqual(['    "lit": { "type": "part.glowing", "in": "dot", "soft": "$soft" },']);
    expect(() => connectOp("pre", "in", "lit").apply(LIT)).toThrow('"lit" を "pre" の in につなぐと、循環になります。');
    expect(() => connectOp("lit", "mask", "dot").apply(LIT)).toThrow('ノード "lit" に "mask" という入力はありません。');

    // 追加する。ID は、部品の名前から作る。
    const added = addNodeOp(LIT, "part.glowing");
    expect(added.id).toBe("glowing");
    expect(changedLines(LIT, added.op.apply(LIT))).toEqual(['    "glowing": { "type": "part.glowing" },']);
    expect(addNodeOp(added.op.apply(LIT), "part.glowing").id).toBe("glowing2");
    expect(removeOp(["glowing"], []).apply(added.op.apply(LIT))).toBe(LIT);
    expect(() => addNodeOp(LIT, "part.nothing")).toThrow('"part.nothing" という種類のノードはありません。');

    // 消す。部品を使っているノードにつないでいた入力も、外す。
    expect(changedLines(LIT, removeOp(["pre"], []).apply(LIT))).toEqual(['    "lit": { "type": "part.glowing", "soft": "$soft" },']);
    expect(changedLines(LIT, removeOp(["lit"], []).apply(LIT))).toEqual(['    "out": { "type": "output.spritesheet" }']);

    // 名前を変える。つないでいる側も変わる。部品の中は、変わらない。
    const renamed = renameNodeOp("pre", "before").apply(LIT);
    expect(changedLines(LIT, renamed)).toEqual(['    "before": { "type": "filter.blur", "in": "dot", "radiusPx": 1 },', '    "lit": { "type": "part.glowing", "in": "before", "soft": "$soft" },']);
    expect(errorsOf(renamed)).toEqual([]);
    expect(changedLines(LIT, renameNodeOp("lit", "shine").apply(LIT))).toEqual(['    "shine": { "type": "part.glowing", "in": "pre", "soft": "$soft" },', '    "out": { "type": "output.spritesheet", "in": "shine" }']);
    // 部品の中のノードと同じ名前（blur）を、グラフのノードに付けられる。部品の中のノードは、変わらない。
    const same = renameNodeOp("pre", "blur").apply(LIT);
    expect(errorsOf(same)).toEqual([]);
    expect(same).toContain('"blur": { "type": "filter.blur", "in": "in", "radiusPx": "$soft * 2" }');
  });

  it("部品を使っているノードに書いた値から、今の値を求める。値の種類を変えるときに、今の値を引き継ぐ", () => {
    const orb = registryFor(parts).get("part.orb")!;
    const params = buildModel(parts)!.params;
    // 書いてある定数。書かれていない値は、部品の調整値の既定値。
    expect(partValues(orb, { type: "part.orb", phase: 0.333, size: 0.04 }, params)).toEqual({ phase: 0.333, size: 0.04 });
    expect(partValues(orb, { type: "part.orb" }, params)).toEqual({ phase: 0, size: 0.05 });
    // "$名前" は、グラフの調整値の値。定数の式は、計算した値。
    expect(partValues(orb, { type: "part.orb", phase: "$tail", size: "$reach * 0.2" }, params)).toEqual({ phase: 0.22, size: 0.3 * 0.2 });
    // 求められない値（ない調整値、時間を使う式）は、入れない。
    expect(partValues(orb, { type: "part.orb", phase: "$nothing", size: "t * 0.1" }, params)).toEqual({});
    // 式から定数に変えると、計算した値になる。定数から式に変えると、書いてあった値の文字になる。
    const size = orb.params.size!;
    expect(convertValue(size, "$reach * 0.2", "const", partValues(orb, { size: "$reach * 0.2" }, params).size)).toBe(0.06);
    expect(convertValue(size, 0.04, "expr", partValues(orb, { size: 0.04 }, params).size)).toBe("0.04");

    // 色。値を求めた後の形は、プリマルチプライド。色の式も求める。
    const tinted = parts.replace('"size": { "type": "number", "value": 0.05,', '"tone": { "type": "color", "value": "#ff000080", "label": "色" },\n        "size": { "type": "number", "value": 0.05,');
    const tone = registryFor(tinted).get("part.orb")!;
    expect(Object.keys(tone.params)).toEqual(["phase", "tone", "size"]);
    const half = 128 / 255;
    expect(partValues(tone, {}, params).tone).toEqual([half, 0, 0, half]);
    expect(partValues(tone, { tone: "#00ff00" }, params).tone).toEqual([0, 1, 0, 1]);
    expect(colorToHex(partValues(tone, { tone: "$color" }, params).tone as number[])).toBe("#6fd0ff");
    expect(colorToHex(partValues(tone, { tone: "alpha($color, 0.5)" }, params).tone as number[])).toBe("#6fd0ff80");
    expect(convertValue(tone.params.tone!, "$color", "const", partValues(tone, { tone: "$color" }, params).tone)).toBe("#6fd0ff");
  });

  it("部品の中を見るときの形。中のノードと、入力だけのノード。表示対象の使用箇所から、展開した後の ID が決まる（SPEC 14.5）", () => {
    const model = buildModel(parts)!;
    const orb = model.parts[0]!;
    expect([orb.rawLabel, orb.inputs, orb.params.map((param) => [param.name, param.value, param.min, param.max, param.label]), orb.out, orb.nodes.map((node) => node.id), orb.uses]).toEqual([
      "回る玉",
      [],
      [
        ["phase", 0, 0, 1, "回り始める位置"],
        ["size", 0.05, 0.02, 0.08, "玉の大きさ"],
      ],
      "body",
      ["ball", "halo", "haloDim", "body"],
      ["orbA", "orbB", "orbC"],
    ]);
    expect(model.scope).toBeNull();
    expect(compiledId(model, "orbs")).toBe("orbs");
    expect(editScope(model)).toBeUndefined();

    // 部品の中。nodes は、中のノード。編集の操作は、その部品の中を書き換える。
    const inside = scopeModel(model, orb, "orbB", null);
    expect(inside.nodes.map((node) => [node.id, node.kind, node.def?.type])).toEqual([
      ["ball", "node", "shape.circle"],
      ["halo", "node", "shape.ring"],
      ["haloDim", "node", "color.opacity"],
      ["body", "node", "composite.layers"],
    ]);
    expect(inside.scope).toEqual({ part: "orb", site: "orbB", unused: false, sources: {} });
    expect(editScope(inside)).toEqual({ part: "orb" });
    // 中のノードの値は、表示対象の使用箇所で展開したノードから求める。
    expect(compiledId(inside, "ball")).toBe("orbB.ball");
    expect(inside.compiled!.nodes[compiledId(inside, "ball")!]!.type).toBe("shape.circle");
    // 存在しない使用箇所を渡したら、表示対象の使用箇所は、ない。
    expect(scopeModel(model, orb, "nothing", null).scope!.site).toBeNull();
    expect(compiledId(scopeModel(model, orb, "nothing", null), "ball")).toBeNull();

    // 入力のある部品。入力は、入力だけのノードとして、先頭に並べる。絵は、表示対象の使用箇所で、つないであるノードの絵。
    const lit = buildModel(LIT)!;
    const litInside = scopeModel(lit, lit.parts[0]!, "lit", null);
    expect(litInside.nodes.map((node) => [node.id, node.kind, node.inputs])).toEqual([
      ["in", "input", {}],
      ["blur", "node", { in: "in" }],
      ["bright", "node", { in: "blur" }],
    ]);
    expect(litInside.scope!.sources).toEqual({ in: "pre" });

    // 問題の場所から、中のノードを取り出す。
    const issue = (path: string) => ({ severity: "error" as const, code: "E_RANGE", path, message: "" });
    expect(issueInner(issue("parts.orb.nodes.ball.radius"), "orb")).toBe("ball");
    expect(issueInner(issue("parts.orb.nodes.ball.radius"), "other")).toBeNull();
    expect(issueInner(issue("parts.orb.out"), "orb")).toBeNull();
    expect(issueInner(issue("nodes.orbB"), "orb")).toBeNull();
  });

  it("どこでも使っていない部品は、部品を使うノードを仮に追加して、絵を出す。最終の絵は、変わらない（SPEC 14.5）", () => {
    const unused = LIT.replace('    "lit": { "type": "part.glowing", "in": "pre", "soft": "$soft" },\n', "").replace('"in": "lit"', '"in": "pre"');
    const model = buildModel(unused)!;
    expect(model.errors).toEqual([]);
    const part = model.parts[0]!;
    expect(part.uses).toEqual([]);

    // 仮の内容。部品を使うノードを 1 つ追加して、入力に、透明な絵をつなぐ。
    const stand = shadowText(unused, "glowing", part.inputs)!;
    expect([stand.site, stand.sources]).toEqual(["glowing", { in: "circle" }]);
    const shadow = buildModel(stand.text)!;
    expect(shadow.errors).toEqual([]);
    expect(Object.keys(shadow.compiled!.nodes).sort()).toEqual(["circle", "dot", "glowing.blur", "glowing.bright", "out", "pre"]);
    // 透明な絵は、半径 0 の円。
    expect(shadow.compiled!.nodes["glowing.blur"]!.inputs).toEqual({ in: "circle" });
    // 追加したノードは、出力につながらない。最終の絵を作るノードは、同じ。
    expect(shadow.compiled!.order).toEqual(model.compiled!.order);

    const inside = scopeModel(model, part, null, { part: "glowing", site: stand.site, sources: stand.sources, compiled: shadow.compiled });
    expect(inside.scope).toEqual({ part: "glowing", site: "glowing", unused: true, sources: { in: "circle" } });
    expect(compiledId(inside, "blur")).toBe("glowing.blur");
    expect(inside.compiled).toBe(shadow.compiled);
    // 別の部品の仮のグラフは、使わない。使っている部品には、仮のグラフを使わない。
    expect(scopeModel(model, part, null, { part: "other", site: "x", sources: {}, compiled: null }).scope!.site).toBeNull();
    const used = buildModel(LIT)!;
    expect(scopeModel(used, used.parts[0]!, "lit", { part: "glowing", site: "x", sources: {}, compiled: null }).scope!.site).toBe("lit");
    // ない部品は、作れない。
    expect(shadowText(unused, "nothing", [])).toBeNull();
  });

  it("部品の中のノードの操作と、部品にする、解く、消すを、画面の操作から組み立てる（SPEC 14.5）", () => {
    const orb = { part: "orb" };
    // 部品の中のノード。書き換えるのは、部品の定義の、その行だけ。
    expect(changedLines(parts, nodeValueOp("haloDim", "opacity", "不透明度", 0.8, true, orb).apply(parts))).toEqual(['        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": 0.8 },']);
    // 元に戻すときに、グラフの同じ名前のノードの変更と、まとめない。
    expect(nodeValueOp("ball", "radius", "半径", 1, true, orb).mergeKey).not.toBe(nodeValueOp("ball", "radius", "半径", 1).mergeKey);
    expect(changedLines(parts, connectOp("body", "in3", "halo", orb).apply(parts))).toHaveLength(1);
    const added = addNodeOp(parts, "filter.blur", orb);
    expect(added.id).toBe("blur");
    expect(removeOp(["blur"], [], orb).apply(added.op.apply(parts))).toBe(parts);
    expect(renameNodeOp("body", "whole", orb).apply(parts)).toContain('"out": "whole"');
    expect((JSON.parse(layoutOp({ ball: [10, 20] }, orb).apply(parts)) as { layout?: object; parts: { orb: { layout: object } } }).parts.orb.layout).toEqual({ ball: [10, 20] });

    // 部品に、新しい調整値を作って、中の値をつなぐ。今の値を既定値にするので、絵は変わらない。
    const linked = addPartParamOp("orb", "ringGain", { type: "number", value: 0.55, label: "輪の濃さ" }, { node: "haloDim", key: "opacity" }).apply(parts);
    expect(linked).toContain('"opacity": "$ringGain" },');
    expect(errorsOf(linked)).toEqual([]);
    const opacity = (text: string): unknown => validateText(text, registry).graph!.nodes["orbB.haloDim"]!.params.opacity;
    expect(evalExpr(validateText(linked, registry).graph!.nodes["orbB.haloDim"]!.params.opacity!, 0)).toBe(0.55);
    expect(opacity(parts)).toEqual({ kind: "const", value: 0.55 });

    // 部品にする。部品を使うノードの ID を、先に決める。解くと、中のノードが、グラフに出る。
    const made = createPartOp(shockwave, ["ring", "noise", "warp"], "wave", "波");
    expect(made.id).toBe("wave");
    const text = made.op.apply(shockwave);
    expect(errorsOf(text)).toEqual([]);
    expect(buildModel(text)!.parts.map((part) => [part.name, part.label, part.uses])).toEqual([["wave", "波", ["wave"]]]);
    expect(() => createPartOp(shockwave, ["ring", "noise"], "pair", "")).toThrow("外へつながるノードが 2 つあります（ring、noise）。");
    const solved = dissolvePartOp(text, "wave");
    expect(solved.ids).toEqual(["wave_ring", "wave_noise", "wave_warp"]);
    const after = solved.op.apply(text);
    expect(errorsOf(after)).toEqual([]);
    // 使われている間は、消せない。使われていなければ、消せる。
    expect(() => removePartOp("wave").apply(text)).toThrow("1 か所で使われているので、消せません。");
    expect(removePartOp("wave").apply(after)).not.toContain('"parts"');
  });

  it("粒の補助線は、部品の中の粒のノード（展開した後の ID）にも出す。部品を使っているノードを選ぶと、その中の補助線だけ", () => {
    const graph = validateText(BURST, registry).graph!;
    expect(hasGuideNodes(graph, registry)).toBe(true);
    expect(guideTargets(graph, registry)).toEqual(["a.sim", "b.sim"]);
    expect(guideTargets(graph, registry, "a")).toEqual(["a.sim"]);
    expect(guideTargets(graph, registry, "b")).toEqual(["b.sim"]);
    // 粒のノードのない部品を選んでいるとき、ほかのノードを選んでいるときは、全部。
    expect(guideTargets(graph, registry, "mix")).toEqual(["a.sim", "b.sim"]);
    expect(guideTargets(validateText(parts, registry).graph!, registry, "orbA")).toEqual([]);

    const sets = buildGuides(graph, registry, "b");
    expect(sets.map((set) => [set.node.id, set.frames.length, set.picture, set.moving])).toEqual([["b.sim", 8, "b.dot", null]]);
    expect(sets[0]!.frames.some((points) => points.length > 0)).toBe(true);
    // 使うノードごとに、調整値（seed）が違うので、粒の位置も違う。
    const all = buildGuides(graph, registry);
    expect(all.map((set) => set.node.id)).toEqual(["a.sim", "b.sim"]);
    expect(all[0]!.frames).not.toEqual(all[1]!.frames);
  });
});

describe("複数ノード・タイミング一覧とピクセルスポイト（Wave 8）", () => {
  it("extractTimelineTracks は tween / keys / particle ノードの動作区間を抽出し、shiftTimelineSpan と applyTweenTiming が正しく丸める", () => {
    const model = buildModel(shockwave)!;
    const tracks = extractTimelineTracks(model);
    expect(tracks.map((t) => [t.nodeId, t.paramName, t.kind, t.start, t.end, t.editable])).toEqual([
      ["ring", "radius", "tween", 0, 1, true],
      ["ring", "width", "tween", 0, 1, true],
      ["fade", "opacity", "tween", 0.5, 1, true],
    ]);

    const canvas = { frames: 16, loop: false };
    expect(frameToNormTime(0, canvas)).toBe(0);
    expect(frameToNormTime(15, canvas)).toBe(1);
    expect(normTimeToFrame(0.5, canvas)).toBe(8);
    // start を左へドラッグするとフレーム刻みに吸着し、end を追い越さない。
    expect(shiftTimelineSpan(0.5, 1, "start", 0.21, 0, canvas)).toEqual([0.2, 1]);
    expect(shiftTimelineSpan(0.5, 1, "start", 1.2, 0, canvas)[0]).toBeLessThan(1);
    // move は長さを保って移動する。
    expect(shiftTimelineSpan(0, 0.4, "move", 0.4, 0.2, canvas)).toEqual([0.2, 0.6]);
    // applyTweenTiming は既存の ease などを保ったまま start/end を更新する。
    expect(applyTweenTiming({ from: 1, to: 0, start: 0.5, end: 1 }, 0.2, 0.8)).toEqual({ from: 1, to: 0, start: 0.2, end: 0.8 });
    // 既定値のままの start=0 / end=1 は余計に増やさない。
    expect(applyTweenTiming({ from: 0.05, to: 0.36, ease: "outCubic" }, 0, 1)).toEqual({ from: 0.05, to: 0.36, ease: "outCubic" });

    // keys と particle.emit の両方を抽出できる。
    const mixed = buildModel(
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 12 },
        nodes: {
          dot: { type: "shape.circle", radius: { keys: [[0.1, 0.1], [0.5, 0.2], [0.9, 0.05]] } },
          emit: { type: "particle.emit", in: "dot", count: 6, start: 0.2, life: 0.4, stagger: 0.15 },
          out: { type: "output.spritesheet", in: "emit" },
        },
      }),
    )!;
    const mixedTracks = extractTimelineTracks(mixed);
    expect(mixedTracks.map((t) => [t.nodeId, t.kind, t.start, t.end, t.keyTimes])).toEqual([
      ["dot", "keys", 0.1, 0.9, [0.1, 0.5, 0.9]],
      ["emit", "particle", 0.2, 0.75, []],
    ]);
  });

  it("samplePixel は RGBA・HEX・アルファ%・UV 中心座標を正確に返す", () => {
    // 4×2 の画像。(2, 1) に半透明赤、(0, 0) に不透明青。
    const data = new Uint8Array(4 * 2 * 4);
    data.set([0x10, 0x80, 0xff, 0xff], 0);
    data.set([0xff, 0x20, 0x40, 0x80], (1 * 4 + 2) * 4);
    const opaque = samplePixel({ width: 4, height: 2, data }, 0, 0)!;
    expect(opaque).toEqual({ x: 0, y: 0, u: 0.125, v: 0.25, r: 16, g: 128, b: 255, a: 255, hex: "#1080ff", alphaPercent: 100 });
    const semi = samplePixel({ width: 4, height: 2, data }, 2, 1)!;
    expect(semi).toEqual({ x: 2, y: 1, u: 0.625, v: 0.75, r: 255, g: 32, b: 64, a: 128, hex: "#ff204080", alphaPercent: 50 });
    expect(formatUvArray(semi.u, semi.v)).toBe("[0.625, 0.75]");
  });
});

describe("Timeline v2（keys / particle 直接ドラッグ）と 2D ライト試照（Wave 9）", () => {
  it("keys と particle トラックは editable=true になり、moveTimelineKey と shiftParticleStart が正しく動作する", () => {
    const mixed = buildModel(
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 16 },
        nodes: {
          dot: { type: "shape.circle", radius: { keys: [[0.1, 0.1], [0.5, 0.2], [0.9, 0.05]] } },
          emit: { type: "particle.emit", in: "dot", count: 6, start: 0.2, life: 0.4, stagger: 0.1 },
          out: { type: "output.spritesheet", in: "emit" },
        },
      }),
    )!;
    const tracks = extractTimelineTracks(mixed);
    expect(tracks.map((t) => [t.nodeId, t.kind, t.editable, t.particleSpan])).toEqual([
      ["dot", "keys", true, undefined],
      ["emit", "particle", true, 0.5],
    ]);

    const canvas = { frames: 16, loop: false };
    // 中央のキー（0.5）を 0.4 へ移動。隣（0.1 / 0.9）は追い越さない。
    const moved = moveTimelineKey(tracks[0]!.rawKeys!, tracks[0]!.keyTimes, 1, 0.41, canvas);
    expect(moved.nextTimes).toEqual([0.1, 0.4, 0.9]);
    const clamped = moveTimelineKey(tracks[0]!.rawKeys!, tracks[0]!.keyTimes, 1, 0.99, canvas);
    expect(clamped.nextTimes[1]).toBe(0.9);

    // パーティクルの start を 0.3333 へシフトすると、end は start + span（0.8333）になる。
    expect(shiftParticleStart(0.5, 0.34, 0, canvas)).toEqual([0.3333, 0.8333]);
    expect(shiftParticleStart(0.5, 0.8, 0, canvas)).toEqual([0.8, 1]);
  });

  it("shadeNormalMapImage は法線方向に応じて上縁・下縁の明暗を計算し、invertY で上下が反転し、透明画素を保つ", () => {
    // 3×3 の法線マップ: 上中央=(128, 255, 180) [+Y 上向き斜面], 下中央=(128, 0, 180) [-Y 下向き斜面], 隅=透明。
    const data = new Uint8ClampedArray(3 * 3 * 4);
    const setPx = (x: number, y: number, rgba: [number, number, number, number]) => {
      data.set(rgba, (y * 3 + x) * 4);
    };
    setPx(1, 0, [128, 240, 190, 255]); // 上斜面 (+Y)
    setPx(1, 1, [128, 128, 255, 255]); // 平坦 (+Z)
    setPx(1, 2, [128, 16, 190, 255]); // 下斜面 (-Y)

    // ライトを上中央（0.5, 0.0）に置くと、OpenGL +Y 上向きの上斜面の方が下斜面より明るい。
    const lit = shadeNormalMapImage(
      { width: 3, height: 3, data },
      { ...DEFAULT_NORMAL_LIGHT, lightX: 0.5, lightY: 0.0, lightZ: 0.35, color: [1, 1, 1], invertY: false },
    );
    const luma = (buf: Uint8ClampedArray, x: number, y: number) => {
      const i = (y * 3 + x) * 4;
      return buf[i]! + buf[i + 1]! + buf[i + 2]!;
    };
    expect(luma(lit, 1, 0)).toBeGreaterThan(luma(lit, 1, 2) + 80);
    // 透明な隅 (0, 0) は透明のまま。
    expect(lit[3]).toBe(0);

    // invertY: true にすると G の解釈が反転するため、下斜面側の方が明るくなる。
    const litInv = shadeNormalMapImage(
      { width: 3, height: 3, data },
      { ...DEFAULT_NORMAL_LIGHT, lightX: 0.5, lightY: 0.0, lightZ: 0.35, color: [1, 1, 1], invertY: true },
    );
    expect(luma(litInv, 1, 2)).toBeGreaterThan(luma(litInv, 1, 0) + 80);
  });
});

describe("グラフデータフローハイライト（Wave 10）", () => {
  it("relatedNodeIds は選択ノードの上流・下流を再帰的にたどり、無関係な枝を除外する", () => {
    const model = buildModel(readFileSync(`${root}examples/sunburst-rim.fx.json`, "utf8"))!;
    // 選択なしはすべて空。
    const empty = relatedNodeIds(model.nodes, []);
    expect(empty.related.size).toBe(0);

    // burstAlpha を選択: 上流は burst / burstColor、下流は burstFade / combined / bloom / out。
    // 別枝の orbShape / orbBase / orbRim / orbFade は含まれない。
    const flow = relatedNodeIds(model.nodes, ["burstAlpha"]);
    expect([...flow.upstream].sort()).toEqual(["burst", "burstColor"]);
    expect([...flow.downstream].sort()).toEqual(["bloom", "burstFade", "combined", "out"]);
    expect(flow.related.has("burstAlpha")).toBe(true);
    for (const unrelated of ["orbShape", "orbBase", "orbRim", "orbFade"]) {
      expect(flow.related.has(unrelated), unrelated).toBe(false);
    }

    // 複数選択（burst と orbRim）: 両方の上流・下流を合算する。
    const multi = relatedNodeIds(model.nodes, ["burst", "orbRim"]);
    expect(multi.upstream.has("orbShape")).toBe(true);
    expect(multi.upstream.has("orbBase")).toBe(true);
    expect(multi.downstream.has("burstColor")).toBe(true);
    expect(multi.downstream.has("orbFade")).toBe(true);
    expect(multi.downstream.has("out")).toBe(true);
  });
});

describe("Wave 11: ギズモ・バイパス・イベント・バリアント・グループモデル", () => {
  it("extractGizmos はノード定義の gizmos から点・半径・曲線・床・基準点と編集可否を生成し、gizmoEditOp が CST 編集を返す", () => {
    const curveGraph = readFileSync(`${root}examples/curve-slash.fx.json`, "utf8");
    const curveModel = buildModel(curveGraph)!;
    const curveNode = curveModel.nodes.find((n) => n.type === "shape.curve")!;
    const gizmos = extractGizmos(curveModel, curveNode.id, 4, { includeAnchor: true });
    expect(gizmos.some((g) => g.kind === "anchor")).toBe(true);
    const bezier = gizmos.find((g) => g.kind === "bezier");
    expect(bezier).toBeDefined();
    if (bezier && bezier.kind === "bezier") {
      expect(bezier.points).toHaveLength(4);
      const nextText = gizmoEditOp(bezier.targets[1], [0.4, 0.25]).apply(curveGraph);
      expect(validateText(nextText, registry).ok).toBe(true);
    }

    // 基準点の移動は canvas.anchor を更新し、[0.5, 0.5] で既定値へ戻す。
    const anchor = gizmos.find((g) => g.kind === "anchor")!;
    const movedAnchor = gizmoEditOp(anchor.target, [0.5, 0.85]).apply(curveGraph);
    expect(buildModel(movedAnchor)!.canvas.anchor).toEqual([0.5, 0.85]);
    const resetAnchor = gizmoEditOp(anchor.target, [0.5, 0.5]).apply(movedAnchor);
    expect(buildModel(resetAnchor)!.canvas.anchor).toEqual([0.5, 0.5]);
  });

  it("buildModel は events・variants・groups・frameDurations・disabled を読み込み、各 EditOp で往復できる", () => {
    const src = readFileSync(`${root}examples/tonemap-bloom.fx.json`, "utf8");
    const model = buildModel(src)!;
    expect(model.events.map((e) => e.name)).toEqual(["charge", "hit", "dissipate"]);
    expect(model.variants.map((v) => v.name)).toEqual(["ice", "holy", "void"]);
    expect(model.canvas.frameDurations).toHaveLength(16);

    const muted = toggleDisableOp(["bloom"], true).apply(src);
    expect(buildModel(muted)!.nodes.find((n) => n.id === "bloom")!.disabled).toBe(true);
    const unmuted = toggleDisableOp(["bloom"], false).apply(muted);
    expect(buildModel(unmuted)!.nodes.find((n) => n.id === "bloom")!.disabled).toBe(false);

    const applied = applyVariantOp("ice", model.variants[0]!.overrides).apply(src);
    expect(buildModel(applied)!.params.find((p) => p.name === "color")!.value).toBe("#26c6ff");

    const saved = setVariantOp("emerald", { color: "#34d399" }).apply(src);
    expect(buildModel(saved)!.variants.some((v) => v.name === "emerald")).toBe(true);
    const removed = removeVariantOp("emerald").apply(saved);
    expect(buildModel(removed)!.variants.some((v) => v.name === "emerald")).toBe(false);

    const grouped = setGroupOp("g1", { label: "発光", color: "#4f8cff", nodes: ["bloom", "mapped"] }).apply(src);
    expect(buildModel(grouped)!.groups).toEqual([{ id: "g1", label: "発光", color: "#4f8cff", nodes: ["bloom", "mapped"] }]);
    const ungrouped = removeGroupOp("g1").apply(grouped);
    expect(buildModel(ungrouped)!.groups).toEqual([]);

    const editedEvents = setEventsOp([{ frame: 5, name: "boom" }]).apply(src);
    expect(buildModel(editedEvents)!.events).toEqual([{ frame: 5, name: "boom" }]);
  });
});

describe("Wave 13: パレット抽出・ノード整列・エッジ上ドロップ挿入・ワンクリック整理", () => {
  it("extractGraphPalette は params とノードの色を重複排除して抽出する", () => {
    const src = readFileSync(`${root}examples/shatter-flare.fx.json`, "utf8");
    const model = buildModel(src)!;
    const swatches = extractGraphPalette(model);
    expect(swatches.some((s) => s.hex === "#48d8ff" && s.source.kind === "param")).toBe(true);
    expect(swatches.some((s) => s.hex === "#9ae8ff" && s.source.kind === "param")).toBe(true);
    expect(new Set(swatches.map((s) => s.hex)).size).toBe(swatches.length);
  });

  it("alignNodePositions は 8 モード（揃え 6 種＋均等 2 種）の座標を正しく算出する", () => {
    const boxes = [
      { id: "a", x: 10, y: 20, width: 100, height: 60 },
      { id: "b", x: 250, y: 140, width: 100, height: 80 },
      { id: "c", x: 90, y: 300, width: 100, height: 60 },
    ];
    expect(alignNodePositions(boxes, "left")).toEqual({ a: [10, 20], b: [10, 140], c: [10, 300] });
    expect(alignNodePositions(boxes, "right")).toEqual({ a: [250, 20], b: [250, 140], c: [250, 300] });
    expect(alignNodePositions(boxes, "top")).toEqual({ a: [10, 20], b: [250, 20], c: [90, 20] });
    expect(alignNodePositions(boxes, "bottom")).toEqual({ a: [10, 300], b: [250, 280], c: [90, 300] });
    expect(alignNodePositions(boxes, "centerX").a?.[0]).toBe(130);
    expect(alignNodePositions(boxes, "centerY").a?.[1]).toBe(160);
    const distH = alignNodePositions(boxes, "distributeH");
    expect(distH.a?.[0]).toBe(10);
    expect(distH.c?.[0]).toBe(130);
    expect(distH.b?.[0]).toBe(250);
    const distV = alignNodePositions(boxes, "distributeV");
    expect(distV.a?.[1]).toBe(20);
    expect(distV.b?.[1]).toBe(150);
    expect(distV.c?.[1]).toBe(300);
  });

  it("findDroppedEdgeTarget と spliceExistingNodeOnEdgeOp が浮遊ノードを既存エッジへ割り込み接続する", () => {
    const boxes = new Map([
      ["a", { id: "a", x: 0, y: 100, width: 160, height: 80 }],
      ["b", { id: "b", x: 400, y: 100, width: 160, height: 80 }],
      ["mid", { id: "mid", x: 200, y: 100, width: 160, height: 80 }],
    ]);
    const hit = findDroppedEdgeTarget(boxes.get("mid")!, [{ source: "a", target: "b", input: "in" }], boxes);
    expect(hit).toEqual({ source: "a", target: "b", input: "in" });
    // 接続先ノード本体の上に置いただけでは誤ってエッジ割り込みしない。
    const miss = findDroppedEdgeTarget({ id: "mid", x: 380, y: 100, width: 160, height: 80 }, [{ source: "a", target: "b", input: "in" }], boxes);
    expect(miss).toBeNull();

    const graph = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "nodes": {
    "a": { "type": "shape.circle" },
    "mid": { "type": "filter.blur" },
    "out": { "type": "output.spritesheet", "in": "a" }
  }
}`;
    const spliced = spliceExistingNodeOnEdgeOp("mid", "in", "a", "out", "in", [200, 100]).apply(graph);
    expect(validateText(spliced, registry).ok).toBe(true);
    const parsed = JSON.parse(spliced) as { nodes: { mid: { in?: string }; out: { in?: string } }; layout: { mid?: [number, number] } };
    expect(parsed.nodes.mid.in).toBe("a");
    expect(parsed.nodes.out.in).toBe("mid");
    expect(parsed.layout.mid).toEqual([200, 100]);
  });

  it("cleanGraphOp は未使用ノードと連鎖未使用パラメータを 1 回で掃除する", () => {
    const dirty = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "params": { "deadR": 0.3 },
  "nodes": {
    "a": { "type": "shape.circle" },
    "dead": { "type": "shape.circle", "radius": "$deadR" },
    "out": { "type": "output.spritesheet", "in": "a" }
  }
}`;
    const cleaned = cleanGraphOp().apply(dirty);
    expect(validateText(cleaned, registry).ok).toBe(true);
    const parsed = JSON.parse(cleaned) as { nodes: Record<string, unknown>; params?: unknown };
    expect("dead" in parsed.nodes).toBe(false);
    expect(parsed.params).toBeUndefined();
  });

  it("cleanGraphOp は、使っている部品の入力につないだノードを、描画に使われなくても消さない", () => {
    const source = (wrap: object): string =>
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [32, 32], frames: 2 },
          parts: {
            masked: { inputs: ["in", "mask"], nodes: { m: { type: "composite.mask", in: "in", mask: "mask" }, disc: { type: "shape.circle" } }, out: "m", outputs: { plain: "disc" } },
          },
          nodes: {
            dot: { type: "shape.circle" },
            cut: { type: "shape.ring" },
            w: { type: "part.masked", in: "dot", mask: "cut", ...wrap },
            dead: { type: "shape.circle" },
            out: { type: "output.spritesheet", in: "disabled" in wrap ? "w" : "w.plain" },
          },
        },
        null,
        2,
      );
    for (const wrap of [{ disabled: true }, {}]) {
      const expected = JSON.parse(source(wrap)) as { nodes: Record<string, unknown> };
      delete expected.nodes.dead;
      const cleaned = cleanGraphOp().apply(source(wrap));
      expect(JSON.parse(cleaned)).toEqual(expected);
      expect(validateText(cleaned, registry).issues).toEqual([]);
    }
  });
});

describe("Wave 14: 工程帯チェーン・$param 参照特定・リカラー／色置換／自動修正操作", () => {
  it("traceUpstreamChain は選択ノードまでの主要上流チェーンを上流→下流の順で返す", () => {
    const src = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");
    const model = buildModel(src)!;
    expect(traceUpstreamChain(model, "glow")).toEqual(["ring", "warp", "tint", "glow"]);
    expect(traceUpstreamChain(model, null)).toEqual(["ring", "warp", "tint", "glow", "fade", "out"]);
  });

  it("findParamConsumerNodes は指定 $param を参照しているノード集合を正確に返す", () => {
    const src = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");
    const model = buildModel(src)!;
    expect([...findParamConsumerNodes(model, "color")]).toEqual(["tint"]);
    expect([...findParamConsumerNodes(model, "power")]).toEqual(["glow"]);
    expect([...findParamConsumerNodes(model, "unknown")]).toEqual([]);
  });

  it("recolorGraphOp・replaceHexOp・autoFixOp が有効な CST 編集として 1 Undo で適用できる", () => {
    const src = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");
    const themed = recolorGraphOp(RECOLOR_THEMES.ice!, "氷テーマ適用").apply(src);
    expect(validateText(themed, registry).ok).toBe(true);
    expect(themed).not.toBe(src);

    const variantSaved = recolorGraphOp(RECOLOR_THEMES.fire!, "炎バリアント保存", "blaze").apply(src);
    expect(validateText(variantSaved, registry).ok).toBe(true);
    expect(buildModel(variantSaved)!.variants.some((v) => v.name === "blaze")).toBe(true);

    const replaced = replaceHexOp("#ffb347", "#38e8ff").apply(src);
    expect(validateText(replaced, registry).ok).toBe(true);
    expect(replaced).toContain("#38e8ff");

    const clipped = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 6, "fps": 16, "loop": false },
  "nodes": {
    "c": { "type": "shape.circle", "radius": 0.48 },
    "f": { "type": "color.fill", "in": "c", "color": "#ffffff" },
    "out": { "type": "output.spritesheet", "in": "f" }
  }
}`;
    const fixed = autoFixOp(["W_CLIPPED", "W_ENDS_VISIBLE"]).apply(clipped);
    expect(validateText(fixed, registry).ok).toBe(true);
    expect(fixed).not.toBe(clipped);
  });
});

describe("Wave 15: $param ワンクリック昇格操作", () => {
  it("promoteNodeParamOp は直書き定数をトップレベル params へ昇格し 1 回の CST 編集で完結する", () => {
    const src = readFileSync(`${root}examples/sdf-shock-aura.fx.json`, "utf8");
    const promoted = promoteNodeParamOp("ripples", "levels", "等高線の本数").apply(src);
    expect(validateText(promoted, registry).ok).toBe(true);
    const parsed = JSON.parse(promoted) as {
      params: Record<string, { type: string; value: number }>;
      nodes: { ripples: { levels: string } };
    };
    expect(parsed.params.levels).toBeDefined();
    expect(parsed.params.levels?.type).toBe("number");
    expect(parsed.params.levels?.value).toBe(4);
    expect(parsed.nodes.ripples.levels).toBe("$levels");
  });
});

describe("Wave 16: エッジ空白ドロップ自動接続追加 (addNodeConnectedOp)", () => {
  it("addNodeConnectedOp は 1 回の CST 編集でノード追加・自動配線・座標保存を行う", () => {
    const src = readFileSync(`${root}examples/smear-slash.fx.json`, "utf8");
    let createdId = "";
    const op = addNodeConnectedOp("filter.glow", "blade", "in", [340, 180], undefined, (id) => {
      createdId = id;
    });
    const next = op.apply(src);
    expect(createdId).toBe("glow");
    expect(validateText(next, registry).ok).toBe(true);
    const parsed = JSON.parse(next) as {
      nodes: Record<string, { type: string; in?: string }>;
      layout?: Record<string, [number, number]>;
    };
    expect(parsed.nodes[createdId]).toEqual({ type: "filter.glow", in: "blade" });
    expect(parsed.layout?.[createdId]).toEqual([340, 180]);
  });
});

describe("Wave 17: ノード種別差し替え＆リント一括昇格操作", () => {
  it("replaceNodeTypeOp は 1 回の CST 編集で種別を差し替え入出力配線を維持し、parametrizeGraphOp は主要直書き値を params へ昇格する", () => {
    const src = readFileSync(`${root}examples/gear-iridescence.fx.json`, "utf8");
    const swapped = replaceNodeTypeOp("irid", "filter.relight").apply(src);
    expect(validateText(swapped, registry).ok).toBe(true);
    const parsed = JSON.parse(swapped) as {
      nodes: { irid: { type: string; in: string; normal?: string }; gearsRim: { in: string } };
    };
    expect(parsed.nodes.irid.type).toBe("filter.relight");
    expect(parsed.nodes.irid.in).toBe("gearShaded");
    expect(parsed.nodes.irid.normal).toBe("gearNorm");
    expect(parsed.nodes.gearsRim.in).toBe("irid");

    const raw = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 6 },
  "nodes": {
    "a": { "type": "shape.circle", "radius": 0.25 },
    "ca": { "type": "color.fill", "in": "a", "color": "#ff4466" },
    "b": { "type": "shape.ring", "radius": 0.35 },
    "cb": { "type": "color.fill", "in": "b", "color": "#44aaff" },
    "m": { "type": "composite.layers", "in1": "ca", "in2": "cb", "mode": "normal" },
    "out": { "type": "output.spritesheet", "in": "m" }
  }
}`;
    const promoted = parametrizeGraphOp().apply(raw);
    expect(validateText(promoted, registry).ok).toBe(true);
    const pJson = JSON.parse(promoted) as { params?: Record<string, unknown> };
    expect(Object.keys(pJson.params ?? {}).length).toBeGreaterThanOrEqual(2);
  });
});

describe("Wave 18: enum/gradient params・画風/合成操作・AI 指示・Web Playground Transport", () => {
  it("buildModel は enum/gradient params・ネスト parts・複数 outputs を正しく読み込み、mutateStyleOp / composeGraphOp が有効なグラフを返す", () => {
    const nestedSrc = readFileSync(`${root}examples/nested-parts-params.fx.json`, "utf8");
    const model = buildModel(nestedSrc)!;
    expect(model.errors).toEqual([]);
    const blendParam = model.params.find((p) => p.name === "blendMode");
    expect(blendParam?.type).toBe("enum");
    expect(blendParam?.options).toEqual(["add", "screen", "normal"]);
    const palParam = model.params.find((p) => p.name === "palette");
    expect(palParam?.type).toBe("gradient");
    const auraPart = model.parts.find((p) => p.name === "auraLayers");
    expect(auraPart?.outputs).toEqual({ front: "frontSigil", back: "backHalo" });
    expect(auraPart?.nodes.find((n) => n.id === "core")?.def).toBeDefined();

    // relatedNodeIds は "sigil.front" のような複数出力参照からも sigil を上流としてたどる。
    const flow = relatedNodeIds(model.nodes, ["out"]);
    expect([...flow.upstream]).toContain("sigil");

    // mutateStyleOp（画風変換）が 1 回の CST 編集で有効なグラフを返す。
    const styled = mutateStyleOp("pixel").apply(readFileSync(`${root}examples/orb.fx.json`, "utf8"));
    expect(validateText(styled, registry).ok).toBe(true);
    expect(styled).toContain("filter.pixelate");

    // composeGraphOp（レイヤー合成）が 2 つのグラフを有効に合成する。
    const baseText = readFileSync(`${root}examples/orb.fx.json`, "utf8");
    const otherText = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");
    const composed = composeGraphOp("orb.fx.json", "shockwave.fx.json", otherText, { mode: "screen", delay: 2 }).apply(baseText);
    expect(validateText(composed, registry).ok).toBe(true);
  });

  it("buildAiReviewBrief はフレーム範囲・UV 領域・params・選択ノード・リントを構造化 Markdown で生成する", () => {
    const src = readFileSync(`${root}examples/orb.fx.json`, "utf8");
    const model = buildModel(src)!;
    const brief = buildAiReviewBrief({
      fileName: "orb.fx.json",
      filePath: "examples/orb.fx.json",
      model,
      text: src,
      fromFrame: 2,
      toFrame: 6,
      selection: ["glow"],
      uvBox: [0.25, 0.25, 0.75, 0.75],
      score: null,
      warnings: [],
      note: "中盤の光を抑えたい",
    });
    expect(brief).toContain("examples/orb.fx.json");
    expect(brief).toContain("f2〜f6");
    expect(brief).toContain("[0.25, 0.25] 〜 [0.75, 0.75]");
    expect(brief).toContain("`glow`");
    expect(brief).toContain("中盤の光を抑えたい");

    // Wave 22: 座標ピン留めコメント（フレーム・UV・上流ノード候補・現在値）を構造化添付する
    const pinnedBrief = buildAiReviewBrief({
      fileName: "orb.fx.json",
      filePath: "examples/orb.fx.json",
      model,
      text: src,
      fromFrame: 2,
      toFrame: 6,
      selection: [],
      uvBox: null,
      pins: [
        {
          id: "p1",
          frame: 3,
          uv: [0.512, 0.488],
          comment: "中心のハイライトを抑える",
          contributors: [
            { id: "core", type: "shape.circle", alphaPercent: 98, params: [{ name: "radius", value: "$size" }] },
          ],
        },
      ],
      score: null,
      warnings: [],
      note: "",
    });
    expect(pinnedBrief).toContain("### 座標ピン留めコメント (1 件)");
    expect(pinnedBrief).toContain("**#1** f3 / UV [0.5120, 0.4880]: 中心のハイライトを抑える");
    expect(pinnedBrief).toContain("`core` (shape.circle, α≈98%) — radius=$size");

    // Wave 22 回帰: バリアント適用中・比較表示中・範囲外/未取得ピンステータス・4桁UV精度
    const variantGraphText = JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 6, fps: 12, loop: false },
      params: {
        tint: { type: "color", value: "#44aaff" },
        size: { type: "number", value: 0.3, min: 0.1, max: 0.5 },
      },
      variants: {
        crimson: { tint: "#ff3355" },
      },
      nodes: {
        c: { type: "shape.circle", radius: "$size" },
        f: { type: "color.fill", in: "c", color: "$tint" },
        out: { type: "output.spritesheet", in: "f" },
      },
    });
    const variantModel = buildModel(variantGraphText)!;
    const extendedBrief = buildAiReviewBrief({
      fileName: "var.fx.json",
      filePath: "var.fx.json",
      model: variantModel,
      text: variantGraphText,
      fromFrame: 0,
      toFrame: 5,
      selection: [],
      uvBox: null,
      activeVariant: "crimson",
      compareBefore: true,
      pins: [
        { id: "p-oor", frame: 10, uv: [0.25, 0.75], comment: "旧フレーム", contributors: [], status: "out-of-range" },
        { id: "p-unavail", frame: 1, uv: [0.5, 0.5], comment: "待機中", contributors: [], status: "unavailable" },
      ],
      score: null,
      warnings: [],
      note: "",
    });
    expect(extendedBrief).toContain("プレビュー中のバリアント: `crimson`");
    expect(extendedBrief).toContain("外部変更前との比較表示中");
    expect(extendedBrief).toContain('`$tint` (color): `"#ff3355"` （既定: `"#44aaff"`）');
    expect(extendedBrief).toContain("**#1** f10 [範囲外] / UV [0.2500, 0.7500]: 旧フレーム");
    expect(extendedBrief).toContain("現在のフレーム数 6 の範囲外");
    expect(extendedBrief).toContain("グラフ未コンパイルまたは描画待機中");

    // Wave 22 回帰: collectSimDebugNodes は無効 sim.* を除外し、parts 展開後の sim.* も検出する
    const partSimText = JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 4 },
      parts: {
        puff: {
          nodes: {
            e: { type: "shape.circle", radius: 0.1 },
            fl: { type: "sim.fluid", source: "e" },
          },
          out: "fl",
        },
      },
      nodes: {
        p: { type: "part.puff" },
        w: { type: "sim.wave", in: "p", disabled: true },
        out: { type: "output.spritesheet", in: "w" },
      },
    });
    const partSimModel = buildModel(partSimText)!;
    expect(partSimModel.errors).toEqual([]);
    const simNodes = collectSimDebugNodes(partSimModel.compiled);
    expect(simNodes.map((n) => n.id)).toEqual(["p.fl"]);
    expect(simNodes[0]?.type).toBe("sim.fluid");
  });

  it("createBrowserTransport はプリセット読込・編集保存・ファイル作成・presetText 取得をサーバーレスで完結できる", async () => {
    const orbText = readFileSync(`${root}examples/orb.fx.json`, "utf8");
    const shockText = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");
    const ctrl = createBrowserTransport({
      presets: [
        { kind: "preset", name: "orb", description: "光の玉", text: orbText },
        { kind: "preset", name: "shockwave", description: "衝撃波", text: shockText },
      ],
      defaultFile: "orb.fx.json",
    });
    const first = await ctrl.transport.get();
    expect(first?.name).toBe("orb.fx.json");
    expect(first?.files).toEqual(["orb.fx.json", "shockwave.fx.json"]);

    const putRes = await ctrl.transport.put(orbText.replace("光の玉", "更新済み"), first!.revision);
    expect(putRes.kind).toBe("ok");
    expect(ctrl.getCurrent().text).toContain("更新済み");

    const fetched = await ctrl.transport.presetText!({ name: "preset:shockwave" });
    expect(fetched.name).toBe("shockwave");
    expect(fetched.text).toBe(shockText);

    const created = await ctrl.transport.createFile!({ name: "copy", source: "current" });
    expect(created.name).toBe("copy.fx.json");
    const gallery = await ctrl.transport.gallery!();
    expect(gallery.files.length).toBe(3);
  });
});

describe("Wave 19 エディタモデル（ノード配置位置付き追加・タイムラインカーブエディタ）", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));

  it("addNodeOp に position を渡すと 1 操作でノード追加と layout 座標保存を同時に行う", () => {
    const src = readFileSync(`${root}examples/orb.fx.json`, "utf8");
    const { op, id } = addNodeOp(src, "shape.rune", undefined, [240, 120]);
    const next = op.apply(src);
    expect(validateText(next, registry).ok).toBe(true);
    const parsed = JSON.parse(next) as { nodes: Record<string, { type: string }>; layout?: Record<string, [number, number]> };
    expect(parsed.nodes[id]?.type).toBe("shape.rune");
    expect(parsed.layout?.[id]).toEqual([240, 120]);
  });

  it("数値 tween / keys トラックで isNumericCurve が立ち、カーブ評価・2D 制御点移動・ease 変更が純粋に計算できる", () => {
    const graphText = JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 11, fps: 24, loop: false },
      nodes: {
        c: {
          type: "shape.circle",
          radius: { from: 0.1, to: 0.4, start: 0.1, end: 0.9, ease: "outCubic" },
        },
        op: {
          type: "color.opacity",
          in: "c",
          alpha: { keys: [[0, 0], [0.5, 1], [1, 0]], ease: "inOutQuad" },
        },
        out: { type: "output.spritesheet", in: "op" },
      },
    });
    const model = buildModel(graphText)!;
    const tracks = extractTimelineTracks(model);
    const tweenTrack = tracks.find((t) => t.id === "c:radius")!;
    const keysTrack = tracks.find((t) => t.id === "op:alpha")!;
    expect(tweenTrack.isNumericCurve).toBe(true);
    expect(keysTrack.isNumericCurve).toBe(true);

    // 制御点抽出＆サンプリング
    const tweenPts = extractCurveControlPoints(tweenTrack.rawTween!, "tween");
    expect(tweenPts).toEqual([
      { t: 0.1, v: 0.1 },
      { t: 0.9, v: 0.4 },
    ]);
    const sampledTween = evaluateTrackCurve(tweenTrack.rawTween!, "tween", 20);
    expect(sampledTween[0]).toEqual([0, 0.1]);
    expect(sampledTween[sampledTween.length - 1]).toEqual([1, 0.4]);

    // 2D ドラッグ更新（tween の終点を時刻 0.8、値 0.35 へ）
    const nextTween = applyTweenCurvePoint(tweenTrack.rawTween!, "end", 0.8, 0.35, model.canvas, 0.01, false, { hardMin: 0 });
    expect(nextTween.end).toBe(0.8);
    expect(nextTween.to).toBe(0.35);

    // 2D ドラッグ更新（keys の中点を時刻 0.6、値 0.8 へ）
    const movedKeys = applyKeysCurvePoint(keysTrack.rawKeys!, keysTrack.keyTimes, 1, 0.6, 0.8, model.canvas, 0.01, false, { hardMin: 0, hardMax: 1 });
    expect(movedKeys.nextTimes).toEqual([0, 0.6, 1]);
    const k1 = (movedKeys.nextRaw.keys as number[][])[1]!;
    expect(k1[1]).toBe(0.8);

    // ease 変更
    const eased = applyTrackEase(tweenTrack.rawTween!, "tween", "spring");
    expect(eased.ease).toBe("spring");
    const sampledKeys = evaluateTrackCurve(movedKeys.nextRaw, "keys", 20);
    expect(sampledKeys.some(([, v]) => Math.abs(v - 0.8) < 1e-6)).toBe(true);
  });
});
