import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isAnimatable, registry, timeAt, validateText, type JsonValue, type ParamDef } from "@fxgraph/core";
import { setNodeValue } from "@fxgraph/core/edit";
import { tokensToCss } from "../../../scripts/aizome-tokens.mjs";
import { curvePath, curveX, curveY, sampleCurve, timeOf, valueAt } from "../src/model/curve";
import { buildModel, issueNode } from "../src/model/graph";
import { categoryLabel, sentences, shortLabel, shortSummary } from "../src/model/labels";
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

describe("ファイルの中身から、画面用の形を作る", () => {
  it("調整値、ノード、キャンバスを読む", () => {
    const model = buildModel(shockwave)!;
    expect(model.description).toBe("中心から広がって消える衝撃波");
    expect(model.canvas).toEqual({ width: 128, height: 128, frames: 16, fps: 24, loop: false });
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
    expect(kindsFor(glow.params.mode!)).toEqual([]);
    // seed は int。アニメーションを書けない number には、tween と keys を出さない。
    expect(kindsFor(fbm.params.seed!)).toEqual(["const", "param"]);
    for (const def of registry.values()) {
      for (const param of Object.values(def.params)) {
        const kinds = kindsFor(param);
        expect(kinds.includes("tween")).toBe(isAnimatable(param));
        if (param.kind === "enum" || param.kind === "gradient" || param.kind === "file") expect(kinds).toEqual([]);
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
    // ページは外部から何も読み込めない。書体は、代替の書体まで書いてある。
    expect(css).toContain('--font-sans: "IBM Plex Sans JP", "Hiragino Sans"');
    expect(css).not.toContain("http");
  });

  it("部品のスタイルは、外部から何も読み込まない", () => {
    // 書体は、同じフォルダのファイルだけを読む。IBM が配っているファイルを、名前を変えずに置き、ライセンス文を添えてある。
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
