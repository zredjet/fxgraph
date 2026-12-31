// 色の式（SPEC 3.6）。構文、評価、エラーの文面、グラフの中での扱い。

import { describe, expect, it } from "vitest";
import {
  compileGraph,
  evalColorAst,
  parseColor,
  parseColorExpr,
  parseExpr,
  premultiply,
  registry,
  resolveParams,
  type ColorExprScope,
  type Issue,
  type JsonObject,
  type JsonValue,
  type Rgba,
} from "../src/index";

const orange = premultiply(parseColor("#ff8000")!);
const glass = premultiply(parseColor("#4080ff80")!);

const scope: ColorExprScope = {
  ref: (name) => (name === "size" ? 0.2 : { pos: -1, message: `ここには数値が必要です。"$${name}" は color の params です。` }),
  colorRef: (name) => (name === "color" ? orange : name === "glass" ? glass : { pos: -1, message: `ここには色が必要です。"$${name}" は number の params です。` }),
  isParam: (name) => ["size", "color", "glass"].includes(name),
  locals: { numeric: ["strength"], others: ["mode"] },
};
const constantScope: ColorExprScope = { ...scope, locals: null };

function color(text: string, t = 0, locals: Record<string, number> = {}): Rgba {
  const result = parseColorExpr(text, scope);
  if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join(" "));
  return evalColorAst(result.ast, { t, frame: 0, frames: 1 }, (name) => locals[name] ?? NaN);
}

function problem(text: string, withScope: ColorExprScope = scope): { pos: number; message: string; hint?: string } {
  const result = parseColorExpr(text, withScope);
  if (result.ok) throw new Error(`"${text}" が読めてしまいました。`);
  return result.problems[0]!;
}

function expectColor(actual: Rgba, expected: readonly number[]): void {
  expect(actual).toHaveLength(4);
  actual.forEach((value, i) => expect(value, `成分 ${i}`).toBeCloseTo(expected[i]!, 10));
}

describe("色の式の評価", () => {
  it("色の値と $名前 は、式の最も単純な形", () => {
    expect(color("#ff8000")).toEqual(orange);
    expect(color("$color")).toEqual(orange);
    expect(color("#f00")).toEqual([1, 0, 0, 1]);
    // 色はプリマルチプライドで持つ。
    expect(color("#ffffff80")).toEqual(premultiply([1, 1, 1, 0x80 / 255]));
  });

  it("darken は黒へ寄せる。アルファは変えない", () => {
    expectColor(color("darken($color, 0.25)"), [0.75, (0x80 / 255) * 0.75, 0, 1]);
    expect(color("darken($color, 0)")).toEqual(orange);
    expect(color("darken($color, 1)")).toEqual([0, 0, 0, 1]);
    // 半透明の色でも、アルファはそのまま。ストレートアルファの RGB が 0.5 倍になる。
    const [r, g, b, a] = glass;
    expectColor(color("darken($glass, 0.5)"), [r * 0.5, g * 0.5, b * 0.5, a]);
  });

  it("lighten は白へ寄せる。アルファは変えない", () => {
    expectColor(color("lighten($color, 0.5)"), [1, (0x80 / 255 + 1) / 2, 0.5, 1]);
    expect(color("lighten($color, 0)")).toEqual(orange);
    expect(color("lighten($color, 1)")).toEqual([1, 1, 1, 1]);
    // 半透明の色を白へ寄せきると、同じアルファの白になる。
    const a = 0x80 / 255;
    expectColor(color("lighten($glass, 1)"), [a, a, a, a]);
  });

  it("alpha はアルファに倍率を掛ける。色は変えない", () => {
    expectColor(color("alpha($color, 0.5)"), [0.5, (0x80 / 255) * 0.5, 0, 0.5]);
    expect(color("alpha($color, 1)")).toEqual(orange);
    expect(color("alpha($color, 0)")).toEqual([0, 0, 0, 0]);
    // すでに半透明の色には、さらに掛かる。
    expect(color("alpha($glass, 0.5)")[3]).toBeCloseTo(0x80 / 255 / 2, 10);
  });

  it("mix は、プリマルチプライドの色を線形に補間する（gradient、tween と同じ）", () => {
    expectColor(color("mix(#000000, #ffffff, 0.25)"), [0.25, 0.25, 0.25, 1]);
    expect(color("mix($color, #0000ff, 0)")).toEqual(orange);
    expectColor(color("mix($color, #0000ff, 1)"), [0, 0, 1, 1]);
    // 透明な色との間に、暗い縁が出ない。透明な黒と透明な白は、同じ結果になる。
    expectColor(color("mix(#00000000, #ffffff, 0.5)"), [0.5, 0.5, 0.5, 0.5]);
    expect(color("mix(#ffffff00, #ffffff, 0.5)")).toEqual(color("mix(#00000000, #ffffff, 0.5)"));
  });

  it("量、割合、倍率は 0〜1 に丸める", () => {
    expect(color("darken($color, 2)")).toEqual([0, 0, 0, 1]);
    expect(color("darken($color, -1)")).toEqual(orange);
    expect(color("lighten($color, 9)")).toEqual([1, 1, 1, 1]);
    expect(color("alpha($color, 3)")).toEqual(orange);
    expect(color("alpha($color, -0.5)")).toEqual([0, 0, 0, 0]);
    expect(color("mix(#000000, #ffffff, 1.5)")).toEqual([1, 1, 1, 1]);
  });

  it("hue は色相を回す。アルファと明度は変えない。度は丸めない", () => {
    // 正で、赤 → 黄 → 緑 → 青の向き。
    expectColor(color("hue(#ff0000, 60)"), [1, 1, 0, 1]);
    expectColor(color("hue(#ff0000, 120)"), [0, 1, 0, 1]);
    expectColor(color("hue(#ff0000, -120)"), [0, 0, 1, 1]);
    expectColor(color("hue(#ff0000, 240)"), [0, 0, 1, 1]);
    // 何周でも回る。360 で元に戻る。
    expectColor(color("hue(#ff0000, 360 * 3 + 120)"), [0, 1, 0, 1]);
    expectColor(color("hue($color, 360)"), orange);
    expectColor(color("hue($color, 0)"), orange);
    // #c08040 の色相は 30 度。+30 で黄（赤と緑が同じ）、−30 で赤（緑と青が同じ）になる。明度（最大値）と彩度は変わらない。
    expectColor(color("hue(#c08040, 30)"), [0xc0 / 255, 0xc0 / 255, 0x40 / 255, 1]);
    expectColor(color("hue(#c08040, -30)"), [0xc0 / 255, 0x40 / 255, 0x40 / 255, 1]);
    // 半透明の色でも、アルファはそのまま。
    const turned = color("hue($glass, 180)");
    expect(turned[3]).toBe(glass[3]);
    expectColor(turned, premultiply([1, 0xbf / 255, 0x40 / 255, 0x80 / 255]));
    // 灰色と、透明な色は変わらない。
    expectColor(color("hue(#808080, 90)"), [0x80 / 255, 0x80 / 255, 0x80 / 255, 1]);
    expect(color("hue(#00000000, 90)")).toEqual([0, 0, 0, 0]);
  });

  it("saturate は彩度に倍率を掛ける。アルファと明度は変えない。倍率は丸めず、彩度を 0〜1 に切り詰める", () => {
    // #c08040 の彩度は 2/3。半分にすると #c0a080、1.5 倍で上限（1）に届いて #c06000。
    expectColor(color("saturate(#c08040, 0.5)"), [0xc0 / 255, 0xa0 / 255, 0x80 / 255, 1]);
    expectColor(color("saturate(#c08040, 1.5)"), [0xc0 / 255, 0x60 / 255, 0, 1]);
    expectColor(color("saturate(#c08040, 1)"), [0xc0 / 255, 0x80 / 255, 0x40 / 255, 1]);
    // 上限に届いたら、それ以上は変わらない。
    expect(color("saturate(#c08040, 9)")).toEqual(color("saturate(#c08040, 1.5)"));
    // 0 で、明度と同じ明るさの灰色。負の倍率は、0 と同じ。
    expectColor(color("saturate(#c08040, 0)"), [0xc0 / 255, 0xc0 / 255, 0xc0 / 255, 1]);
    expect(color("saturate(#c08040, -2)")).toEqual(color("saturate(#c08040, 0)"));
    expectColor(color("saturate($color, 0)"), [1, 1, 1, 1]);
    // 半透明の色でも、アルファはそのまま。
    const a = 0x80 / 255;
    expectColor(color("saturate($glass, 0)"), [a, a, a, a]);
    // 灰色と、透明な色は変わらない。
    expectColor(color("saturate(#808080, 3)"), [0x80 / 255, 0x80 / 255, 0x80 / 255, 1]);
    expect(color("saturate(#00000000, 3)")).toEqual([0, 0, 0, 0]);
  });

  it("hue と saturate の値が数値にならなければ、結果も数値にならない（検証でエラーにする）", () => {
    expect(color("hue($color, 1 / 0)").every(Number.isNaN)).toBe(true);
    expect(color("saturate($color, sqrt(-1))").every(Number.isNaN)).toBe(true);
    expect(color("hue(#00000000, 1 / 0)").every(Number.isNaN)).toBe(true);
  });

  it("影の色: 色相を回し、彩度を上げてから暗くする", () => {
    // 結晶のレシピの影。#58b8ff から、手で決めてあった #1c3f8c に近い色になる。
    const shade = color("darken(saturate(hue(#58b8ff, 16), 1.22), 0.45)").map((value) => Math.round(value * 255));
    expect(shade).toEqual([0x1c, 0x3f, 0x8c, 255]);
  });

  it("入れ子にできる。数値の引数には、数値の式を書ける", () => {
    expectColor(color("alpha(darken($color, 0.5), 0.5)"), [0.25, (0x80 / 255) * 0.25, 0, 0.5]);
    expectColor(color("mix(darken($color, 1), lighten($color, 1), $size * 2.5)"), [0.5, 0.5, 0.5, 1]);
    expectColor(color("darken($color, min(0.25, $size * 4))"), [0.75, (0x80 / 255) * 0.75, 0, 1]);
    // 数値の引数の中の mix は、数値の mix。
    expectColor(color("darken($color, mix(0, 1, 0.25))"), [0.75, (0x80 / 255) * 0.75, 0, 1]);
    expect(color(" ( darken( $color , 0.25 ) ) ")).toEqual(color("darken($color, 0.25)"));
  });

  it("t と、同じノードの数値のパラメータを使える", () => {
    expectColor(color("alpha($color, 1 - t)", 0.25), [0.75, (0x80 / 255) * 0.75, 0, 0.75]);
    expectColor(color("mix(#000000, #ffffff, strength / 4)", 0, { strength: 2 }), [0.5, 0.5, 0.5, 1]);
  });

  it("rgb と hsl は数値から色を作る（Wave 9）。0〜1 へ丸め、hsl の度数は循環する", () => {
    expectColor(color("rgb(1, 0.5, 0)"), [1, 0.5, 0, 1]);
    expectColor(color("rgb(-0.5, 0.25, 2)"), [0, 0.25, 1, 1]);
    expectColor(color("hsl(0, 1, 0.5)"), [1, 0, 0, 1]);
    expectColor(color("hsl(120, 1, 0.5)"), [0, 1, 0, 1]);
    expectColor(color("hsl(240, 1, 0.5)"), [0, 0, 1, 1]);
    expectColor(color("hsl(-120, 1, 0.5)"), [0, 0, 1, 1]);
    expectColor(color("hsl(360 * 2 + 60, 1, 0.5)"), [1, 1, 0, 1]);
    // 彩度 0 は明度の灰色、明度 0 は黒、明度 1 は白。
    expectColor(color("hsl(180, 0, 0.4)"), [0.4, 0.4, 0.4, 1]);
    expectColor(color("hsl(180, 1, 0)"), [0, 0, 0, 1]);
    expectColor(color("hsl(180, 1, 1)"), [1, 1, 1, 1]);
    // 入れ子・時間 t との組み合わせ。
    expectColor(color("alpha(hsl(120 * t, 1, 0.5), 0.5)", 1), [0, 0.5, 0, 0.5]);
    expectColor(color("mix(rgb(1, 0, 0), hsl(240, 1, 0.5), 0.5)"), [0.5, 0, 0.5, 1]);
    // NaN / Infinity は色にならない。
    expect(color("rgb(1 / 0, 0, 0)").every(Number.isNaN)).toBe(true);
    expect(color("hsl(sqrt(-1), 1, 0.5)").every(Number.isNaN)).toBe(true);
  });

  it("量が数値にならなければ、結果も数値にならない（検証でエラーにする）", () => {
    expect(color("alpha($color, 1 / 0)").every(Number.isNaN)).toBe(true);
    expect(color("darken($color, sqrt(-1))").slice(0, 3).every(Number.isNaN)).toBe(true);
  });
});

describe("色の式の誤り", () => {
  it("引数の数が違う", () => {
    expect(problem("darken($color)")).toMatchObject({ pos: 0, message: "darken の引数の数が違います（1 個）。darken(色, 量) と書きます。" });
    expect(problem("darken($color, 0.2, 0.3)").message).toBe("darken の引数の数が違います（3 個）。darken(色, 量) と書きます。");
    expect(problem("mix($color, #fff)").message).toBe("mix の引数の数が違います（2 個）。mix(色, 色, 割合) と書きます。");
    expect(problem("mix($color, #fff, 0.5, min(1, 2))").message).toContain("（4 個）");
    expect(problem("alpha()").message).toBe("alpha の引数の数が違います（0 個）。alpha(色, 倍率) と書きます。");
    expect(problem("hue($color)").message).toBe("hue の引数の数が違います（1 個）。hue(色, 度) と書きます。");
    expect(problem("saturate($color, 1, 2)").message).toBe("saturate の引数の数が違います（3 個）。saturate(色, 倍率) と書きます。");
    expect(problem("rgb(1, 0.5)").message).toBe("rgb の引数の数が違います（2 個）。rgb(赤, 緑, 青) と書きます。");
    expect(problem("hsl(120, 1)").message).toBe("hsl の引数の数が違います（2 個）。hsl(度, 彩度, 明度) と書きます。");
  });

  it("未知の関数には、色の関数の一覧を示す", () => {
    const unknown = problem("brighten($color, 0.2)");
    expect(unknown.pos).toBe(0);
    expect(unknown.message).toBe('"brighten" という色の関数はありません。色の関数は mix(色, 色, 割合)、darken(色, 量)、lighten(色, 量)、alpha(色, 倍率)、hue(色, 度)、saturate(色, 倍率)、rgb(赤, 緑, 青)、hsl(度, 彩度, 明度) です。');
    // よくある別の呼び名には、修正方法を示す。
    expect(unknown.hint).toBe('"lighten" と書く。');
    expect(problem("saturation($color, 0.5)").hint).toBe('"saturate" と書く。');
    expect(problem("constructor($color, 0.5)").hint).toBeUndefined();
    expect(problem("Darken($color, 0.2)").hint).toBe('"darken" と書く。');
    expect(problem("darken").message).toBe("darken は関数です。darken(色, 量) と書きます。");
  });

  it("色の場所に数値", () => {
    expect(problem("darken(0.5, 0.2)")).toMatchObject({ pos: 7 });
    expect(problem("darken(0.5, 0.2)").message).toContain("ここには色が必要です（数値が書かれています）。");
    expect(problem("darken(0.5, 0.2)").message).toContain('色は、色の値（"#rgb"、"#rgba"、"#rrggbb"、"#rrggbbaa"）、$名前（color の params）、色の関数（mix(色, 色, 割合)、darken(色, 量)、lighten(色, 量)、alpha(色, 倍率)、hue(色, 度)、saturate(色, 倍率)、rgb(赤, 緑, 青)、hsl(度, 彩度, 明度)）のどれかで書きます。');
    expect(problem("0.5").message).toContain("ここには色が必要です");
    expect(problem("-$size").message).toContain('ここには色が必要です（"-" が書かれています）');
    expect(problem("sin(t)").message).toContain("sin は数値の関数です。ここには色が必要です。");
    expect(problem("mix(t, #fff, 0.5)").message).toContain('ここには色が必要です（"t" は色ではありません）');
    // `$名前` の型が合わないときは、その位置を示す。
    expect(problem("darken($size, 0.2)")).toEqual({ pos: 7, message: 'ここには色が必要です。"$size" は number の params です。' });
  });

  it("数値の場所に色", () => {
    expect(problem("darken($color, #fff)")).toEqual({ pos: 15, message: 'ここには数値が必要です（色 "#fff" が書かれています）。' });
    expect(problem("darken($color, $glass)")).toEqual({ pos: 15, message: 'ここには数値が必要です。"$glass" は color の params です。' });
    expect(problem("alpha($color, darken($color, 0.5))").message).toBe("darken は色の関数です。ここには数値が必要です。");
  });

  it("色に演算子は使えない。代わりの関数を示す", () => {
    const message = problem("$color * 0.5").message;
    expect(message).toBe('色に "*" は使えません。暗くするには darken(色, 量)、明るくするには lighten(色, 量)、薄くするには alpha(色, 倍率)、2 色を混ぜるには mix(色, 色, 割合) を使います。');
    expect(problem("$color * 0.5").pos).toBe(7);
    expect(problem("#fff + #000").message).toContain('色に "+" は使えません');
    expect(problem("darken($color * 0.5, 0.2)").message).toContain('色に "*" は使えません');
    expect(problem("$color $glass").message).toContain("色の式が終わっています");
  });

  it("色の値の書き損じ、色の名前、$ の付け忘れ", () => {
    expect(problem("darken(#12345, 0.2)").message).toBe('色 "#12345" の書き方が違います。"#rgb"、"#rgba"、"#rrggbb"、"#rrggbbaa" のどれかで書きます。');
    expect(problem("darken(white, 0.2)").hint).toBe('"#ffffff" と書く。');
    expect(problem("darken(color, 0.2)").hint).toBe('"$color" と書く。');
  });

  it("構文の誤りは位置を示す", () => {
    expect(problem("darken($color, 0.2")).toMatchObject({ pos: 18, message: 'darken( のかっこが閉じていません。")" が必要です。' });
    expect(problem("darken($color,")).toMatchObject({ pos: 14, message: "式が途中で終わっています。" });
    expect(problem("").message).toBe("式が空です。");
    expect(problem("darken($color, 2 ^ 3)").hint).toBe("べき乗は pow(x, 指数) と書く。");
  });

  it("t と同じノードのパラメータ名は、使える場所でしか使えない", () => {
    expect(problem("alpha($color, t)", constantScope).message).toContain("ここでは t を使えません");
    expect(problem("alpha($color, strength)", constantScope).message).toContain('ここでは "strength" を使えません');
    expect(problem("alpha($color, mode)").message).toContain("数値のパラメータではない");
    expect(parseColorExpr("alpha($color, $size)", constantScope).ok).toBe(true);
  });

  it("数値の式の中に、色は書けない", () => {
    const numeric = { ref: scope.ref, isParam: scope.isParam, locals: scope.locals };
    const first = (text: string): string => {
      const result = parseExpr(text, numeric);
      return result.ok ? "" : result.problems[0]!.message;
    };
    expect(first("darken(#fff, 0.5)")).toBe("darken は色の関数です。ここには数値が必要です。");
    expect(first("$size * #fff")).toBe('ここには数値が必要です（色 "#fff" が書かれています）。');
    expect(first("alpha")).toBe("alpha は色の関数です。ここには数値が必要です。");
    // mix は数値にも色にもある。数値の場所では、数値の mix。
    expect(parseExpr("mix(0, 1, 0.5)", numeric).ok).toBe(true);
    expect(first("mix(#000, #fff, 0.5)")).toContain("ここには数値が必要です");
  });
});

// ---- グラフの中での色の式 ----

function base(): { version: number; canvas: JsonObject; params: JsonObject; nodes: Record<string, JsonObject> } {
  return {
    version: 1,
    canvas: { size: [32, 32], frames: 5 },
    params: { tint: "#ff8000", size: { type: "number", value: 0.2, min: 0, max: 3 } },
    nodes: {
      circle: { type: "shape.circle", radius: "$size" },
      glow: { type: "filter.glow", in: "circle", color: "$tint" },
      out: { type: "output.spritesheet", in: "glow" },
    },
  };
}

function check(graph: unknown): Issue[] {
  return compileGraph(graph as JsonValue, registry).issues;
}

function find(issues: Issue[], code: string): Issue {
  const issue = issues.find((candidate) => candidate.code === code);
  if (!issue) throw new Error(`${code} が出ていません。出たのは: ${issues.map((candidate) => `${candidate.code} ${candidate.message}`).join(", ") || "なし"}`);
  return issue;
}

describe("グラフの中の色の式（SPEC 3.6）", () => {
  it("t を含まない色の式は、検証の時点で色になる", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "darken($tint, 0.25)" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const param = result.graph!.nodes.glow!.params.color!;
    expect(param.kind).toBe("const");
    expectColor((param.kind === "const" ? param.value : []) as Rgba, [0.75, (0x80 / 255) * 0.75, 0, 1]);
  });

  it("色の値と $名前 は、これまでと同じ値になる", () => {
    const graph = base();
    graph.nodes.edge = { type: "filter.outline", in: "glow", color: "#ff8000" };
    graph.nodes.out = { type: "output.spritesheet", in: "edge" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    expect(result.graph!.nodes.glow!.params.color).toEqual({ kind: "const", value: orange });
    expect(result.graph!.nodes.edge!.params.color).toEqual({ kind: "const", value: orange });
  });

  it("tween の from と to、keys の値、gradient の停止点、出力ノードの背景色に書ける", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: { from: "lighten($tint, 0.5)", to: "darken($tint, 0.5)" } };
    graph.nodes.edge = { type: "filter.outline", in: "glow", color: { keys: [[0, "alpha($tint, 0.5)"], [1, "$tint"]] } };
    graph.nodes.ramp = { type: "color.ramp", in: "edge", stops: ["#00000000", "darken($tint, $size * 2)", "$tint", "mix($tint, #ffffff, 0.75)"] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    graph.nodes.gif = { type: "output.gif", in: "ramp", background: "darken($tint, 0.75)" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const nodes = result.graph!.nodes;
    const tween = nodes.glow!.params.color!;
    expectColor((tween.kind === "tween" ? tween.from : []) as Rgba, [1, (0x80 / 255 + 1) / 2, 0.5, 1]);
    expectColor((tween.kind === "tween" ? tween.to : []) as Rgba, [0.5, (0x80 / 255) * 0.5, 0, 1]);
    const keys = nodes.edge!.params.color!;
    expectColor((keys.kind === "keys" ? keys.keys[0]![1] : []) as Rgba, [0.5, (0x80 / 255) * 0.5, 0, 0.5]);
    const stops = nodes.ramp!.params.stops!;
    const colors = stops.kind === "gradient" ? stops.gradient.stops.map((stop) => stop.color) : [];
    expectColor(colors[1]!, [0.6, (0x80 / 255) * 0.6, 0, 1]);
    expectColor(colors[3]!, [1, 0x80 / 255 + (1 - 0x80 / 255) * 0.75, 0.75, 1]);
    const background = result.graph!.outputs.find((node) => node.type === "output.gif")!.params.background!;
    expectColor((background.kind === "const" ? background.value : []) as Rgba, [0.25, (0x80 / 255) * 0.25, 0, 1]);
  });

  it("t を使う色の式は、フレームごとに評価する", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "alpha($tint, 1 - t)" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const node = result.graph!.nodes.glow!;
    expect(node.params.color!.kind).toBe("colorExpr");
    expect(resolveParams(node, 0).color).toEqual(orange);
    expectColor(resolveParams(node, 0.5).color as Rgba, [0.5, (0x80 / 255) * 0.5, 0, 0.5]);
    expect(resolveParams(node, 1).color).toEqual([0, 0, 0, 0]);
  });

  it("同じノードの数値のパラメータを参照できる。参照先が動けば、一緒に動く", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", strength: { from: 0, to: 2 }, color: "mix(#000000, $tint, strength / 2)" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const node = result.graph!.nodes.glow!;
    expect(resolveParams(node, 0).color).toEqual([0, 0, 0, 1]);
    expectColor(resolveParams(node, 0.5).color as Rgba, [0.5, (0x80 / 255) * 0.5, 0, 1]);
    expectColor(resolveParams(node, 1).color as Rgba, orange);
  });

  it("hue と saturate は、度と倍率を丸めない。params をスライダーの端にしても、エラーにならない", () => {
    const graph = base();
    // size の max は 3。saturate の倍率 3 も、hue の 1080 度も、そのまま計算する。
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "saturate(hue($tint, $size * 360), $size)" };
    expect(check(graph)).toEqual([]);
    // t を使う式にも書ける。
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "hue($tint, t * 360)" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const node = result.graph!.nodes.glow!;
    // #ff8000 の色相は 30 度ほど。120 度回すと、緑の側（緑が最大、青が 2 番目）になる。
    const third = resolveParams(node, 1 / 3).color as Rgba;
    expect(third[1]).toBeCloseTo(1, 10);
    expect(third[0]).toBeCloseTo(0, 10);
    expect(third[2]).toBeCloseTo(0x80 / 255, 10);
  });

  it("色の式の中で使った params は、使われていると数える", () => {
    const graph = base();
    graph.params.shadow = 0.4;
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "darken($tint, $shadow)" };
    expect(check(graph)).toEqual([]);
  });

  it("量は 0〜1 に丸めるので、params をスライダーの端にしてもエラーにならない（W_PARAM_RANGE が出ない）", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "darken($tint, $size)" };
    expect(check(graph)).toEqual([]);
  });

  it.each([
    ["数値の場所に、色の関数", "circle", { type: "shape.circle", radius: "darken($tint, 0.2)" }, "nodes.circle.radius", '式 "darken($tint, 0.2)" の 1 文字目: darken は色の関数です。ここには数値が必要です。'],
    ["数値の式の中に、色の値", "circle", { type: "shape.circle", radius: "$size * #fff" }, "nodes.circle.radius", '式 "$size * #fff" の 9 文字目: ここには数値が必要です（色 "#fff" が書かれています）。'],
    ["色の場所に、数値の式", "glow", { type: "filter.glow", in: "circle", color: "$size * 2" }, "nodes.glow.color", '式 "$size * 2" の 1 文字目: ここには色が必要です。"$size" は number の params です。'],
    ["色に演算子", "glow", { type: "filter.glow", in: "circle", color: "$tint * 2" }, "nodes.glow.color", '式 "$tint * 2" の 7 文字目: 色に "*" は使えません。'],
    ["色の引数に、数値の params", "glow", { type: "filter.glow", in: "circle", color: "darken($size, 0.2)" }, "nodes.glow.color", '式 "darken($size, 0.2)" の 8 文字目: ここには色が必要です。"$size" は number の params です。'],
    ["数値の引数に、色の params", "glow", { type: "filter.glow", in: "circle", color: "darken($tint, $tint)" }, "nodes.glow.color", '式 "darken($tint, $tint)" の 15 文字目: ここには数値が必要です。"$tint" は color の params です。'],
    ["未知の関数", "glow", { type: "filter.glow", in: "circle", color: "shade($tint, 0.2)" }, "nodes.glow.color", '式 "shade($tint, 0.2)" の 1 文字目: "shade" という色の関数はありません。'],
    ["引数の数", "glow", { type: "filter.glow", in: "circle", color: "mix($tint, #fff)" }, "nodes.glow.color", '式 "mix($tint, #fff)" の 1 文字目: mix の引数の数が違います（2 個）。mix(色, 色, 割合) と書きます。'],
    ["tween の中の t", "glow", { type: "filter.glow", in: "circle", color: { from: "alpha($tint, t)", to: "$tint" } }, "nodes.glow.color.from", "ここでは t を使えません"],
    ["gradient の停止点の中の t", "glow", { type: "color.ramp", in: "circle", stops: ["#00000000", "alpha($tint, t)"] }, "nodes.glow.stops[1]", "ここでは t を使えません"],
    ["結果が色にならない", "glow", { type: "filter.glow", in: "circle", color: "alpha($tint, 1 / 0)" }, "nodes.glow.color", '式 "alpha($tint, 1 / 0)" の結果が色になりません。'],
    ["hue の度が数値にならない", "glow", { type: "filter.glow", in: "circle", color: "hue($tint, 1 / 0)" }, "nodes.glow.color", '式 "hue($tint, 1 / 0)" の結果が色になりません。'],
    ["数値の場所に hue", "circle", { type: "shape.circle", radius: "hue($tint, 30)" }, "nodes.circle.radius", '式 "hue($tint, 30)" の 1 文字目: hue は色の関数です。ここには数値が必要です。'],
    ["フレームによって色にならない", "glow", { type: "filter.glow", in: "circle", color: "alpha($tint, 0.1 / (t - 0.5))" }, "nodes.glow.color", '"color" の式の結果が、フレーム 2（t = 0.5）で数値になりません。'],
  ])("E_EXPR: %s", (_name, id, node, path, message) => {
    const graph = base();
    graph.nodes[id] = node;
    const issues = check(graph).filter((issue) => issue.severity === "error");
    expect(issues.map((issue) => issue.code)).toEqual(["E_EXPR"]);
    expect(issues[0]!.path).toBe(path);
    expect(issues[0]!.message).toContain(message);
  });

  it("アニメーション不可の色（出力ノードの背景色）には、t を使う式を書けない", () => {
    const graph = base();
    graph.nodes.gif = { type: "output.gif", in: "glow", background: "alpha(#202228, t)" };
    const issue = find(check(graph), "E_EXPR");
    expect(issue.path).toBe("nodes.gif.background");
    expect(issue.message).toContain("ここでは t を使えません");
  });

  it("式の中の $名前 が指す params がなければ E_BAD_REF", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "darken($tnt, 0.2)" };
    const issues = check(graph).filter((issue) => issue.severity === "error");
    expect(issues.map((issue) => [issue.code, issue.path, issue.hint])).toEqual([["E_BAD_REF", "nodes.glow.color", '"$tint" を使う。']]);
  });

  it("色の値の書き損じと、$名前 だけを書いたときの型の違いは、これまでどおり E_TYPE", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "white" };
    expect(find(check(graph), "E_TYPE")).toMatchObject({ path: "nodes.glow.color", hint: '"#ffffff" と書く。' });
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "#12345" };
    expect(find(check(graph), "E_TYPE").message).toContain('"#rgb"、"#rgba"、"#rrggbb"、"#rrggbbaa" のどれか');
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: "$size" };
    expect(find(check(graph), "E_TYPE").message).toBe('"$size" の型は number ですが、ここには color が必要です。');
    graph.nodes.glow = { type: "filter.glow", in: "circle", color: 3 };
    expect(find(check(graph), "E_TYPE").path).toBe("nodes.glow.color");
  });

  it("params の値には書けない（params は定数。SPEC 2.3）", () => {
    const graph = base();
    graph.params.shade = "darken(#ff8000, 0.5)";
    const short = find(check(graph), "E_TYPE");
    expect(short.path).toBe("params.shade");
    expect(short.message).toBe('params の値に、"$名前" や式は書けません（実際は "darken(#ff8000, 0.5)"）。params は定数です。');
    expect(short.hint).toBe("値を直接書く。計算は、ノードのパラメータの側に式で書く。");
    graph.params.shade = { type: "color", value: "darken(#ff8000, 0.5)" };
    const long = find(check(graph), "E_TYPE");
    expect(long.path).toBe("params.shade.value");
    expect(long.message).toContain("params の値に、色の式は書けません");
    expect(long.hint).toBe("色の値を直接書く。色の式は、ノードのパラメータの側に書く。");
  });
});
