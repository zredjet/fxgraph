// 式（SPEC 3.4）、区間ごとの ease、時刻への参照、スライダーの端での検査。

import { describe, expect, it } from "vitest";
import { compileGraph, evalAst, parseExpr, registry, resolveParams, type ExprScope, type Issue, type JsonObject, type JsonValue } from "../src/index";

const scope: ExprScope = {
  ref: (name) => (name === "size" ? 0.2 : name === "count" ? 3 : { pos: -1, message: `params に "${name}" はありません。` }),
  isParam: (name) => name === "size" || name === "count",
  locals: { numeric: ["radius", "width"], others: ["center"] },
};
const constantScope: ExprScope = { ...scope, locals: null };

function value(text: string, t = 0, locals: Record<string, number> = {}): number {
  const result = parseExpr(text, scope);
  if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join(" "));
  return evalAst(result.ast, { t, frame: Math.round(t * 8), frames: 8 }, (name) => locals[name] ?? NaN);
}

function problem(text: string, withScope: ExprScope = scope): { pos: number; message: string; hint?: string } {
  const result = parseExpr(text, withScope);
  if (result.ok) throw new Error(`"${text}" が読めてしまいました。`);
  return result.problems[0]!;
}

describe("式の評価", () => {
  it("四則演算と優先順位", () => {
    expect(value("1 + 2 * 3")).toBe(7);
    expect(value("(1 + 2) * 3")).toBe(9);
    expect(value("10 - 4 - 3")).toBe(3);
    expect(value("8 / 4 / 2")).toBe(1);
    expect(value("-2 * -3")).toBe(6);
    expect(value("2 - -3")).toBe(5);
    expect(value("+0.5")).toBe(0.5);
    expect(value(".5 + 1e-1")).toBeCloseTo(0.6);
  });

  it("$名前 は params の値になる", () => {
    expect(value("$size")).toBe(0.2);
    expect(value("$size * 0.3")).toBeCloseTo(0.06);
    expect(value("$size*$count")).toBeCloseTo(0.6);
  });

  it("t と、同じノードのパラメータ", () => {
    expect(value("t", 0.25)).toBe(0.25);
    expect(value("radius * 0.75", 0, { radius: 0.4 })).toBeCloseTo(0.3);
    expect(value("0.85 + 0.15 * sin(t * TAU * 3)", 1 / 12)).toBeCloseTo(1);
    // frame はフレーム番号、frames はフレーム数。
    expect(value("frame * 90", 0.25)).toBe(180);
    expect(value("frame / frames", 0.5)).toBe(0.5);
  });

  it("関数", () => {
    expect(value("min(3, 1, 2)")).toBe(1);
    expect(value("max(3, 1, 2)")).toBe(3);
    expect(value("clamp(5, 0, 1)")).toBe(1);
    expect(value("clamp(-5, 0, 1)")).toBe(0);
    expect(value("mix(10, 20, 0.25)")).toBe(12.5);
    expect(value("abs(-2)")).toBe(2);
    expect(value("sign(-2) + sign(0) + sign(5)")).toBe(0);
    expect(value("floor(1.7) + ceil(1.2)")).toBe(3);
    expect(value("round(2.5)")).toBe(3);
    expect(value("round(-2.5)")).toBe(-2);
    expect(value("fract(2.75)")).toBe(0.75);
    expect(value("mod(7, 3)")).toBe(1);
    expect(value("mod(-1, 3)")).toBe(2);
    expect(value("sqrt(9)")).toBe(3);
    expect(value("pow(2, 10)")).toBe(1024);
    expect(value("cos(PI)")).toBeCloseTo(-1);
    expect(value("sin(TAU / 4)")).toBeCloseTo(1);
    expect(value("step(0.5, 0.4) + step(0.5, 0.5)")).toBe(1);
    expect(value("smoothstep(0, 1, 0.5)")).toBe(0.5);
    expect(value("smoothstep(0.2, 0.4, 0.1)")).toBe(0);
    // Wave 7 追加関数: hash / remap / pingpong / atan2
    expect(value("remap(0.5, 0, 1, 10, 20)")).toBeCloseTo(15);
    expect(value("remap(0.25, 0.2, 0.7, 0, 100)")).toBeCloseTo(10);
    expect(value("pingpong(0)")).toBeCloseTo(0);
    expect(value("pingpong(0.5)")).toBeCloseTo(0.5);
    expect(value("pingpong(1)")).toBeCloseTo(1);
    expect(value("pingpong(1.5)")).toBeCloseTo(0.5);
    expect(value("pingpong(2)")).toBeCloseTo(0);
    expect(value("pingpong(-0.25)")).toBeCloseTo(0.25);
    expect(value("atan2(0, 1)")).toBeCloseTo(0);
    expect(value("atan2(1, 0)")).toBeCloseTo(Math.PI / 2);
    expect(value("atan2(0, -1)")).toBeCloseTo(Math.PI);
    // hash は 0 以上 1 未満の決定的な疑似乱数。同じ入力は常に同じ値、異なる整数は分散する。
    const h0 = value("hash(0)");
    const h1 = value("hash(1)");
    const h2 = value("hash(2)");
    expect(h0).toBe(value("hash(0.9)"));
    expect(h0).toBeGreaterThanOrEqual(0);
    expect(h0).toBeLessThan(1);
    expect(h1).not.toBe(h0);
    expect(h2).not.toBe(h1);
  });
});

describe("式の誤り", () => {
  it("構文の誤りは位置を示す", () => {
    expect(problem("1 +")).toMatchObject({ pos: 3, message: "式が途中で終わっています。" });
    expect(problem("(1 + 2")).toMatchObject({ pos: 6 });
    expect(problem("1 2").message).toContain("演算子");
    expect(problem("* 2").message).toContain("値がありません");
    expect(problem("").message).toBe("式が空です。");
    expect(problem("1 ? 2").message).toContain('"?" は式に書けません');
  });

  it("^ と % には、代わりの関数を示す", () => {
    expect(problem("2 ^ 3").hint).toBe("べき乗は pow(x, 指数) と書く。");
    expect(problem("7 % 3").hint).toBe("剰余は mod(x, 周期) と書く。");
  });

  it("未知の関数と、引数の数", () => {
    expect(problem("lerp(0, 1, t)").message).toContain("使える関数は min、max、clamp、mix");
    expect(problem("Sin(t)").hint).toBe('"sin" と書く。');
    expect(problem("clamp(t)").message).toContain("clamp(x, 下限, 上限)");
    expect(problem("sin").message).toContain("sin は関数です");
  });

  it("未知の名前には、使える名前を示す。$ の付け忘れには修正方法を示す", () => {
    expect(problem("height * 2").message).toContain("このノードで使える名前は t、frame、frames、radius、width です");
    expect(problem("size * 2").hint).toBe('"$size" と書く。');
    expect(problem("pi").hint).toBe('"PI" と書く（大文字）。');
    expect(problem("center * 2").message).toContain("数値のパラメータではない");
  });

  it("t と同じノードのパラメータ名は、使える場所でしか使えない", () => {
    expect(problem("t * 2", constantScope).message).toContain("ここでは t を使えません");
    expect(problem("frame * 2", constantScope).message).toContain("ここでは frame を使えません");
    expect(problem("radius * 2", constantScope).message).toContain('ここでは "radius" を使えません');
    expect(parseExpr("$size * 2 + PI", constantScope).ok).toBe(true);
  });

  it("$ が指す params の問題は、そのまま返す", () => {
    expect(problem("$nope * 2").message).toBe('params に "nope" はありません。');
  });
});

// ---- グラフの中での式 ----

function base(): { version: number; canvas: JsonObject; params: JsonObject; nodes: Record<string, JsonObject> } {
  return {
    version: 1,
    canvas: { size: [32, 32], frames: 5 },
    params: {},
    nodes: {
      circle: { type: "shape.circle" },
      out: { type: "output.spritesheet", in: "circle" },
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

describe("グラフの中の式（SPEC 3.4）", () => {
  it("t を含まない式は、検証の時点で定数になる", () => {
    const graph = base();
    graph.params = { size: 0.2 };
    graph.nodes.circle = { type: "shape.circle", radius: "$size * 1.5", softness: "0.1", center: ["0.5 - $size", 0.5] };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const params = result.graph!.nodes.circle!.params;
    expect(params.radius).toEqual({ kind: "const", value: 0.2 * 1.5 });
    expect(params.softness).toEqual({ kind: "const", value: 0.1 });
    expect(params.center).toEqual({ kind: "const", value: [0.3, 0.5] });
  });

  it("t を使う式は、フレームごとに評価する", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: "0.1 + 0.2 * t", center: ["0.5 + 0.25 * cos(t * TAU)", "0.5 + 0.25 * sin(t * TAU)"] };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const node = result.graph!.nodes.circle!;
    expect(node.params.radius!.kind).toBe("expr");
    expect(resolveParams(node, 0).radius).toBeCloseTo(0.1);
    expect(resolveParams(node, 0.5).radius).toBeCloseTo(0.2);
    const center = resolveParams(node, 0.25).center as number[];
    expect(center[0]).toBeCloseTo(0.5);
    expect(center[1]).toBeCloseTo(0.75);
  });

  it("同じノードの別のパラメータを参照できる。参照先が動けば、一緒に動く", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", softness: "radius * 0.5", radius: { from: 0.1, to: 0.3 } };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const node = result.graph!.nodes.circle!;
    expect(resolveParams(node, 0).softness).toBeCloseTo(0.05);
    expect(resolveParams(node, 1).softness).toBeCloseTo(0.15);
  });

  it("tween の from、to、start、end と、keys の時刻と値、gradient の位置にも書ける", () => {
    const graph = base();
    graph.params = { size: 0.2, speed: 0.5 };
    graph.nodes.circle = {
      type: "shape.circle",
      radius: { from: "$size * 0.5", to: "$size", start: 0, end: "$speed" },
      softness: { keys: [[0, 0], ["$speed", "$size / 2"], [1, 0]] },
      center: { from: ["0.5 - $size", 0.5], to: [0.5, 0.5] },
    };
    graph.nodes.tint = { type: "color.ramp", in: "circle", stops: [[0, "#00000000"], ["$speed", "#ff0000"], [1, "#ffffff"]] };
    graph.nodes.out = { type: "output.spritesheet", in: "tint" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const params = result.graph!.nodes.circle!.params;
    expect(params.radius).toEqual({ kind: "tween", from: 0.1, to: 0.2, start: 0, end: 0.5, ease: "linear" });
    expect(params.softness).toEqual({ kind: "keys", keys: [[0, 0], [0.5, 0.1], [1, 0]], ease: "linear" });
    expect(params.center).toMatchObject({ from: [0.3, 0.5] });
    const stops = result.graph!.nodes.tint!.params.stops!;
    expect(stops.kind === "gradient" && stops.gradient.stops.map((stop) => stop.pos)).toEqual([0, 0.5, 1]);
  });

  it("式の中で使った params は、使われていると数える", () => {
    const graph = base();
    graph.params = { size: 0.2 };
    graph.nodes.circle = { type: "shape.circle", radius: "$size * 1.5", comment: "$other は数えない" };
    expect(check(graph)).toEqual([]);
  });

  it.each([
    ["構文の誤り", { radius: "0.1 +" }, "nodes.circle.radius", "式が途中で終わっています"],
    ["tween の中の t", { radius: { from: 0, to: "t" } }, "nodes.circle.radius.to", "ここでは t を使えません"],
    ["keys の時刻に t", { radius: { keys: [["t", 0]] } }, "nodes.circle.radius.keys[0][0]", "ここでは t を使えません"],
    ["結果が数値にならない", { radius: "1 / 0" }, "nodes.circle.radius", "結果が数値になりません"],
    ["フレームによって数値にならない", { radius: "0.1 / (t - 0.5)" }, "nodes.circle.radius", "フレーム 2（t = 0.5）で数値になりません"],
    ["自分自身を参照", { radius: "radius * 2" }, "nodes.circle.radius", "式が循環しています: radius → radius"],
    ["互いに参照", { radius: "softness * 2", softness: "radius * 0.5" }, "nodes.circle.radius", "式が循環しています: radius → softness → radius"],
    ["数値でないパラメータを参照", { radius: "center * 2" }, "nodes.circle.radius", "数値のパラメータではない"],
  ])("E_EXPR: %s", (_name, params, path, message) => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", ...params };
    const issue = find(check(graph), "E_EXPR");
    expect(issue.path).toBe(path);
    expect(issue.message).toContain(message);
  });

  it("アニメーション不可のパラメータには、t を使う式を書けない", () => {
    const graph = base();
    graph.nodes.circle = { type: "noise.fbm", seed: "t" };
    const issue = find(check(graph), "E_EXPR");
    expect(issue.path).toBe("nodes.circle.seed");
    expect(issue.message).toContain("ここでは t を使えません");
  });

  it("E_RANGE: 式の値は、全フレームで調べる", () => {
    const graph = base();
    graph.nodes.fade = { type: "color.opacity", in: "circle", opacity: "1.5 - t" };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    const issue = find(check(graph), "E_RANGE");
    expect(issue.path).toBe("nodes.fade.opacity");
    expect(issue.message).toBe('"opacity" に書けるのは 0〜1 です（フレーム 0（t = 0）で 1.5）。');
    expect(issue.hint).toBe("式を clamp(式, 下限, 上限) で囲む。");
  });

  it("W_RANGE: 式の値が目安の外", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: "t * 2" };
    const issue = find(check(graph), "W_RANGE");
    expect(issue.message).toContain("フレーム 3（t = 0.75）で 1.5");
  });

  it("時刻が式でも、0〜1 と昇順を調べる", () => {
    const graph = base();
    graph.params = { speed: 0.8 };
    graph.nodes.circle = { type: "shape.circle", radius: { from: 0, to: 1, start: "$speed", end: "$speed * 0.5" } };
    expect(find(check(graph), "E_ANIM").message).toBe("start（0.8）は end（0.4）より小さくします。");
    graph.nodes.circle = { type: "shape.circle", radius: { from: 0, to: 1, end: "$speed * 2" } };
    expect(find(check(graph), "E_ANIM").message).toBe('end は 0〜1 の数値です（実際は "$speed * 2" = 1.6）。');
  });
});

describe("keys の区間ごとの ease（SPEC 3.3）", () => {
  it("キーの 3 つ目に、そのキーから次のキーまでの ease を書ける", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: { keys: [[0, 0, "outCubic"], [0.5, 1, "step"], [1, 0]], ease: "inQuad" } };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    const node = result.graph!.nodes.circle!;
    expect(node.params.radius).toEqual({ kind: "keys", keys: [[0, 0, "outCubic"], [0.5, 1, "step"], [1, 0]], ease: "inQuad" });
    // 最初の区間は outCubic。0.25 は区間の半分で、1 − 0.5³ = 0.875。
    expect(resolveParams(node, 0.25).radius).toBeCloseTo(0.875);
    // 次の区間は step。区間の終わりまで値を保つ。
    expect(resolveParams(node, 0.75).radius).toBe(1);
    expect(resolveParams(node, 1).radius).toBe(0);
  });

  it("未知の ease には候補を示す", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: { keys: [[0, 0, "outCubik"], [1, 1]] } };
    const issue = find(check(graph), "E_ANIM");
    expect(issue.path).toBe("nodes.circle.radius.keys[0][2]");
    expect(issue.hint).toBe('"outCubic" を使う。');
  });
});

describe("W_PARAM_RANGE: params をスライダーの端にしたときの検査", () => {
  it("max にするとエラーになる params を警告する", () => {
    const graph = base();
    graph.params = { power: { type: "number", value: 0.5, min: 0, max: 3 } };
    graph.nodes.fade = { type: "color.opacity", in: "circle", opacity: "$power" };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.graph).not.toBeNull();
    expect(result.issues.map((issue) => [issue.severity, issue.code, issue.path])).toEqual([["warning", "W_PARAM_RANGE", "nodes.fade.opacity"]]);
    expect(result.issues[0]!.message).toContain('params の "power" を 3（max）にすると、エラーになります: "opacity" に書けるのは 0〜1 です（実際は 3）。');
  });

  it("式の結果が範囲に収まるなら、警告しない", () => {
    const graph = base();
    graph.params = { power: { type: "number", value: 0.5, min: 0, max: 3 } };
    graph.nodes.fade = { type: "color.opacity", in: "circle", opacity: "clamp($power, 0, 1)" };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    expect(check(graph)).toEqual([]);
  });

  it("部品の出力をつないだノードでも、つなぎ方をエラーと見なさない", () => {
    const graph = base();
    graph.params = { power: { type: "number", value: 0.5, min: 0, max: 1 } };
    const nodes = { dot: { type: "shape.circle" }, rim: { type: "shape.ring" } };
    (graph as unknown as JsonObject).parts = { one: { nodes: { dot: nodes.dot }, out: "dot" }, two: { nodes, outputs: { body: "dot", edge: "rim" } } };
    graph.nodes = {
      a: { type: "part.one" },
      b: { type: "part.two" },
      first: { type: "composite.blend", a: "a", b: "b.edge", opacity: "$power" },
      fade: { type: "color.opacity", in: "first", opacity: "$power" },
      last: { type: "composite.blend", a: "fade", b: "b.body" },
      out: { type: "output.spritesheet", in: "last" },
    };
    expect(check(graph)).toEqual([]);
  });

  it("時刻に使った params も調べる。2 つの params の組み合わせでだけ起きる場合も見つける", () => {
    const graph = base();
    graph.params = {
      begin: { type: "number", value: 0.2, min: 0, max: 0.6 },
      finish: { type: "number", value: 0.8, min: 0.5, max: 1 },
    };
    graph.nodes.circle = { type: "shape.circle", radius: { from: 0, to: 0.3, start: "$begin", end: "$finish" } };
    const issues = check(graph);
    expect(issues.map((issue) => issue.code)).toEqual(["W_PARAM_RANGE"]);
    expect(issues[0]!.message).toContain('"begin" を 0.6（max）、"finish" を 0.5（min）');
  });

  it("min、max のない params と、範囲を外れない params は調べない", () => {
    const graph = base();
    graph.params = { size: 0.2, reach: { type: "number", value: 0.3, min: 0.1, max: 0.45 } };
    graph.nodes.circle = { type: "shape.circle", radius: "$reach", softness: "$size" };
    expect(check(graph)).toEqual([]);
  });
});
