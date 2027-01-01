import { describe, expect, it } from "vitest";
import { compileGraph, extractAllHitboxes, extractFrameHitbox, lintGraphText, registry, validateText, type Issue, type JsonObject, type JsonValue } from "../src/index";

/** 問題のない最小のグラフ。各テストはこれを 1 か所だけ壊す。 */
function base(): { version: number; canvas: JsonObject; params: JsonObject; nodes: Record<string, JsonObject> } {
  return {
    version: 1,
    canvas: { size: [32, 32], frames: 4 },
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
  if (!issue) throw new Error(`${code} が出ていません。出たのは: ${issues.map((candidate) => candidate.code).join(", ") || "なし"}`);
  return issue;
}

describe("問題のないグラフ", () => {
  it("最小のグラフは問題なし", () => {
    const result = compileGraph(base() as JsonValue, registry);
    expect(result.issues).toEqual([]);
    expect(result.graph?.order).toEqual(["circle"]);
    expect(result.graph?.canvas).toEqual({ width: 32, height: 32, frames: 4, fps: 24, loop: false, anchor: [0.5, 0.5] });
  });

  it("canvas.anchor を指定できる（0〜1 の UV）", () => {
    const graph = base();
    graph.canvas.anchor = [0.5, 0.85];
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    expect(result.graph?.canvas.anchor).toEqual([0.5, 0.85]);
  });

  it("canvas.anchor が範囲外や型違いなら E_CANVAS", () => {
    const badRange = base();
    badRange.canvas.anchor = [0.5, 1.2];
    expect(find(check(badRange), "E_CANVAS").path).toBe("canvas.anchor");
    const badType = base();
    badType.canvas.anchor = "bottom";
    expect(find(check(badType), "E_CANVAS").path).toBe("canvas.anchor");
  });

  it("省略したパラメータは既定値になる", () => {
    const graph = compileGraph(base() as JsonValue, registry).graph!;
    expect(graph.nodes.circle!.params).toEqual({
      center: { kind: "const", value: [0.5, 0.5] },
      radius: { kind: "const", value: 0.25 },
      softness: { kind: "const", value: 0.02 },
    });
    expect(graph.outputs[0]!.params.columns).toEqual({ kind: "const", value: 0 });
    expect(graph.source).toBe("circle");
  });

  it("評価順は依存の順。出力につながらないノードは含まない", () => {
    const graph = base();
    graph.nodes = {
      out: { type: "output.spritesheet", in: "mix" },
      mix: { type: "composite.blend", a: "fade", b: "noise" },
      fade: { type: "color.opacity", in: "circle" },
      noise: { type: "noise.fbm" },
      circle: { type: "shape.circle" },
      unused: { type: "shape.ring" },
    };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.graph?.order).toEqual(["circle", "fade", "noise", "mix"]);
    expect(result.issues.map((issue) => issue.code)).toEqual(["W_UNREACHABLE"]);
  });

  it("$ 参照は params の値に置き換わる。色はプリマルチプライドになる", () => {
    const graph = base();
    graph.params = { size: 0.4, tint: "#ff000080", from: { type: "number", value: 0.1 } };
    graph.nodes = {
      circle: { type: "shape.circle", radius: "$size", softness: { from: "$from", to: "$size" } },
      ramp: { type: "color.ramp", in: "circle", stops: ["#00000000", "$tint"] },
      out: { type: "output.spritesheet", in: "ramp" },
    };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    expect(result.graph!.nodes.circle!.params.radius).toEqual({ kind: "const", value: 0.4 });
    expect(result.graph!.nodes.circle!.params.softness).toEqual({ kind: "tween", from: 0.1, to: 0.4, start: 0, end: 1, ease: "linear" });
    const half = 0x80 / 255;
    expect(result.graph!.nodes.ramp!.params.stops).toEqual({
      kind: "gradient",
      gradient: { stops: [{ pos: 0, color: [0, 0, 0, 0] }, { pos: 1, color: [half, 0, 0, half] }] },
    });
  });

  it("int の params は number の場所にも渡せる", () => {
    const graph = base();
    graph.params = { count: { type: "int", value: 3 } };
    graph.nodes.circle = { type: "shape.circle", radius: "$count" };
    expect(check(graph).filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("layout の内容は見ない", () => {
    expect(check({ ...base(), layout: { anything: "goes", nope: [1, 2, 3] } })).toEqual([]);
  });

  it("gradient は [位置, 色] でも書ける。同じ位置を続けて書ける", () => {
    const graph = base();
    graph.nodes.ramp = { type: "color.ramp", in: "circle", stops: [[0, "#000"], [0.5, "#f00"], [0.5, "#0f0"], [1, "#fff"]] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    expect(check(graph)).toEqual([]);
  });
});

// SPEC 13 章: 検証エラーは、コードごとに「そのエラーを発生させる最小のグラフ」を 1 つずつ持つ。
describe("検証エラー（コードごとの最小のグラフ）", () => {
  it("E_PARSE: JSON として読めない", () => {
    const result = validateText('{ "version": 1, }', registry);
    expect(result.ok).toBe(false);
    expect(result.graph).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toEqual(["E_PARSE"]);
  });

  it("E_PARSE: ノード ID の重複", () => {
    const text = JSON.stringify(base()).replace('"out":', '"circle": { "type": "shape.ring" }, "out":');
    const result = validateText(text, registry);
    expect(result.ok).toBe(false);
    expect(find(result.issues, "E_PARSE").path).toBe("nodes.circle");
  });

  it("E_STRUCTURE: 全体がオブジェクトでない", () => {
    expect(find(check([]), "E_STRUCTURE").path).toBe("");
  });

  it("E_STRUCTURE: nodes がない", () => {
    const { nodes: _nodes, ...rest } = base();
    expect(find(check(rest), "E_STRUCTURE").path).toBe("nodes");
  });

  it("E_VERSION: version が未対応", () => {
    expect(find(check({ ...base(), version: 2 }), "E_VERSION")).toMatchObject({ path: "version", hint: '"version": 1 と書く。' });
  });

  it.each([
    ["frames が範囲外", { size: [32, 32], frames: 0 }, "canvas.frames"],
    ["size が範囲外", { size: [32, 4096], frames: 4 }, "canvas.size"],
    ["size の型が違う", { size: 32, frames: 4 }, "canvas.size"],
    ["fps が範囲外", { size: [32, 32], frames: 4, fps: 120 }, "canvas.fps"],
    ["loop の型が違う", { size: [32, 32], frames: 4, loop: "yes" }, "canvas.loop"],
  ])("E_CANVAS: %s", (_name, canvas, path) => {
    expect(find(check({ ...base(), canvas }), "E_CANVAS").path).toBe(path);
  });

  it("E_CANVAS: canvas がない", () => {
    const { canvas: _canvas, ...rest } = base();
    expect(find(check(rest), "E_CANVAS").path).toBe("canvas");
  });

  it("E_CANVAS: スプライトシートが上限を超える", () => {
    const graph = { ...base(), canvas: { size: [2048, 2048], frames: 256 } };
    expect(find(check(graph), "E_CANVAS")).toMatchObject({ path: "canvas" });
    expect(check({ ...base(), canvas: { size: [2048, 2048], frames: 16 } })).toEqual([]);
  });

  it("E_NAME: ノード ID が命名規則に合わない", () => {
    const graph = base();
    graph.nodes = { Circle: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "Circle" } };
    expect(find(check(graph), "E_NAME")).toMatchObject({ path: "nodes.Circle", hint: '"circle" にする。' });
  });

  it("E_NAME: params の名前が命名規則に合わない", () => {
    const graph = base();
    graph.params = { "glow-power": 1 };
    expect(find(check(graph), "E_NAME")).toMatchObject({ path: "params.glow-power", hint: '"glowpower" にする。' });
  });

  it("E_UNKNOWN_TYPE: type が未登録", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circel" };
    expect(find(check(graph), "E_UNKNOWN_TYPE")).toMatchObject({ path: "nodes.circle.type", hint: '"shape.circle" を使う。' });
  });

  it("E_UNKNOWN_TYPE: type がない", () => {
    const graph = base();
    graph.nodes.circle = { radius: 0.2 };
    expect(find(check(graph), "E_UNKNOWN_TYPE").path).toBe("nodes.circle.type");
  });

  it("E_UNKNOWN_KEY: ノードに定義のないキーがある（SPEC 10.1 の例）", () => {
    const graph = base();
    graph.nodes.glow = { type: "filter.glow", in: "circle", radius: 6 };
    graph.nodes.out = { type: "output.spritesheet", in: "glow" };
    expect(find(check(graph), "E_UNKNOWN_KEY")).toEqual({
      severity: "error",
      code: "E_UNKNOWN_KEY",
      path: "nodes.glow.radius",
      message: 'ノード "glow"（filter.glow）に "radius" というパラメータはありません。',
      hint: '"radiusPx" を使う。',
    });
  });

  it("E_UNKNOWN_KEY: トップレベルと canvas", () => {
    expect(find(check({ ...base(), param: {} }), "E_UNKNOWN_KEY")).toMatchObject({ path: "param", hint: '"params" を使う。' });
    expect(find(check({ ...base(), canvas: { size: [32, 32], frames: 4, frame: 4 } }), "E_UNKNOWN_KEY")).toMatchObject({ path: "canvas.frame", hint: '"frames" を使う。' });
  });

  it("E_MISSING_INPUT: 必須の入力がない", () => {
    const graph = base();
    graph.nodes.out = { type: "output.spritesheet" };
    expect(find(check(graph), "E_MISSING_INPUT")).toMatchObject({ path: "nodes.out.in", hint: '"in": "<接続元のノード ID>" を追加する。' });
  });

  it("E_BAD_REF: 入力が指すノードがない", () => {
    const graph = base();
    graph.nodes.out = { type: "output.spritesheet", in: "circl" };
    expect(find(check(graph), "E_BAD_REF")).toMatchObject({ path: "nodes.out.in", hint: '"circle" を使う。' });
  });

  it("E_BAD_REF: $ が指す params がない", () => {
    const graph = base();
    graph.params = { power: 1 };
    graph.nodes.circle = { type: "shape.circle", radius: "$powr" };
    expect(find(check(graph), "E_BAD_REF")).toMatchObject({ path: "nodes.circle.radius", hint: '"$power" を使う。' });
  });

  it("E_BAD_REF: 出力ノードを入力にしている", () => {
    const graph = base();
    graph.nodes.fade = { type: "color.opacity", in: "out" };
    expect(find(check(graph), "E_BAD_REF").path).toBe("nodes.fade.in");
  });

  it("E_CYCLE: 循環がある。経路を示す", () => {
    const graph = base();
    graph.nodes = {
      a: { type: "color.opacity", in: "c" },
      b: { type: "color.opacity", in: "a" },
      c: { type: "color.opacity", in: "b" },
      out: { type: "output.spritesheet", in: "c" },
    };
    const issues = check(graph);
    expect(issues.filter((issue) => issue.code === "E_CYCLE")).toHaveLength(1);
    expect(find(issues, "E_CYCLE").message).toContain("a → b → c → a");
  });

  it("E_CYCLE: 自分自身を入力にしている", () => {
    const graph = base();
    graph.nodes.fade = { type: "color.opacity", in: "fade" };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    expect(find(check(graph), "E_CYCLE").message).toContain("fade → fade");
  });

  it.each([
    ["数値の場所に色", { type: "shape.circle", radius: "#fff" }, "nodes.circle.radius", undefined],
    ["数値の場所に真偽値", { type: "shape.circle", radius: true }, "nodes.circle.radius", undefined],
    ["int の場所に小数の式", { type: "noise.fbm", octaves: "$detail + 0.5" }, "nodes.circle.octaves", "floor(...) や round(...) で整数にする。"],
    // color の場所には、色の式を書ける（SPEC 3.6）。その誤りは E_EXPR で、color-expr.test.ts で調べる。
    ["bool の場所に式", { type: "noise.fbm", tile: "$detail * 1" }, "nodes.circle.tile", undefined],
    ["color の場所に、$名前 だけを書いて型が違う", { type: "color.ramp", in: "circle", stops: ["#000", "$detail"] }, "nodes.circle.stops[1]", undefined],
    ["vec2 の場所に数値", { type: "shape.circle", center: 0.5 }, "nodes.circle.center", undefined],
    ["整数の場所に小数", { type: "noise.fbm", octaves: 2.5 }, "nodes.circle.octaves", undefined],
    ["アニメーション不可の値に tween", { type: "noise.fbm", seed: { from: 0, to: 9 } }, "nodes.circle.seed", "定数を書く。"],
    ["$ 参照の型が違う", { type: "shape.circle", radius: "$tint" }, "nodes.circle.radius", undefined],
    ["int の場所に number の params", { type: "noise.fbm", octaves: "$detail" }, "nodes.circle.octaves", 'params.detail を { "type": "int", "value": 5 } と書く。'],
  ])("E_TYPE: %s", (_name, node, path, hint) => {
    const graph = base();
    graph.params = { tint: "#ff0000", detail: 5 };
    graph.nodes.circle = node;
    const issue = find(check(graph), "E_TYPE");
    expect(issue.path).toBe(path);
    expect(issue.hint).toBe(hint);
  });

  it("E_TYPE: enum の選択肢にない", () => {
    const graph = base();
    graph.nodes.mix = { type: "composite.blend", a: "circle", b: "circle", mode: "additive" };
    graph.nodes.out = { type: "output.spritesheet", in: "mix" };
    expect(find(check(graph), "E_TYPE").path).toBe("nodes.mix.mode");
  });

  it("E_TYPE: 色の書き方が違う", () => {
    const graph = base();
    graph.nodes.ramp = { type: "color.ramp", in: "circle", stops: ["#00000000", "ffb347"] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    expect(find(check(graph), "E_TYPE")).toMatchObject({ path: "nodes.ramp.stops[1]", hint: '"#ffb347" と書く。' });
  });

  it("E_TYPE: params にアニメーションは書けない", () => {
    const graph = base();
    graph.params = { size: { from: 0, to: 1 } };
    expect(find(check(graph), "E_TYPE").path).toBe("params.size");
  });

  it("E_RANGE: hardMin、hardMax の外", () => {
    const graph = base();
    graph.nodes.fade = { type: "color.opacity", in: "circle", opacity: 1.5 };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    expect(find(check(graph), "E_RANGE").path).toBe("nodes.fade.opacity");
  });

  it("E_RANGE: tween の端の値、$ 参照の値も調べる", () => {
    const graph = base();
    graph.params = { big: 2 };
    graph.nodes.fade = { type: "color.opacity", in: "circle", opacity: { from: "$big", to: -1 } };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    expect(check(graph).filter((issue) => issue.code === "E_RANGE").map((issue) => issue.path)).toEqual(["nodes.fade.opacity.from", "nodes.fade.opacity.to"]);
  });

  it.each([
    ["時刻が昇順でない", { keys: [[0, 0], [0.6, 1], [0.4, 0]] }, "nodes.circle.radius.keys[2][0]"],
    ["時刻が 0〜1 の外", { keys: [[0, 0], [1.5, 1]] }, "nodes.circle.radius.keys[1][0]"],
    ["ease が未知", { from: 0, to: 1, ease: "easeOut" }, "nodes.circle.radius.ease"],
    ["from がない", { to: 1 }, "nodes.circle.radius"],
    ["from、to と keys を同時に書いた", { from: 0, to: 1, keys: [[0, 0]] }, "nodes.circle.radius"],
    ["start が end 以上", { from: 0, to: 1, start: 0.8, end: 0.2 }, "nodes.circle.radius"],
    ["tween に未知のキー", { from: 0, to: 1, easing: "linear" }, "nodes.circle.radius.easing"],
    ["キーの形が違う", { keys: [0, 1] }, "nodes.circle.radius.keys[0]"],
  ])("E_ANIM: %s", (_name, radius, path) => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius };
    expect(find(check(graph), "E_ANIM").path).toBe(path);
  });

  it("E_ANIM: ease の候補を示す", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: { from: 0, to: 1, ease: "outcubic" } };
    expect(find(check(graph), "E_ANIM").hint).toBe('"outCubic" を使う。');
  });

  it("E_OUTPUT: 出力ノードが 0 個", () => {
    const graph = base();
    graph.nodes = { circle: { type: "shape.circle" } };
    expect(find(check(graph), "E_OUTPUT").path).toBe("nodes");
  });

  it("E_OUTPUT: 同じ種類の出力ノードが 2 個以上", () => {
    const graph = base();
    graph.nodes.out2 = { type: "output.spritesheet", in: "circle" };
    const issue = find(check(graph), "E_OUTPUT");
    expect(issue.path).toBe("nodes.out2");
    expect(issue.message).toContain("output.spritesheet が 2 個");
  });

  it("E_OUTPUT: 出力ノードの in がそろっていない", () => {
    const graph = base();
    graph.nodes.fade = { type: "color.opacity", in: "circle" };
    graph.nodes.gif = { type: "output.gif", in: "fade" };
    const issue = find(check(graph), "E_OUTPUT");
    expect(issue.path).toBe("nodes.gif.in");
    expect(issue.message).toContain('"out" は "circle"、"gif" は "fade"');
  });

  it("出力ノードは、種類が違えば複数置ける（SPEC 2.4）", () => {
    const graph = base();
    graph.nodes.gif = { type: "output.gif", in: "circle" };
    graph.nodes.frames = { type: "output.sequence", in: "circle" };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues).toEqual([]);
    expect(result.graph?.outputs.map((output) => output.type)).toEqual(["output.spritesheet", "output.gif", "output.sequence"]);
    expect(result.graph?.source).toBe("circle");
  });

  it("target を指定すると、そのノードまでを評価する（render --node）", () => {
    const graph = base();
    graph.nodes.fade = { type: "color.opacity", in: "circle" };
    graph.nodes.out = { type: "output.spritesheet", in: "fade" };
    const result = compileGraph(graph as JsonValue, registry, { target: "circle" });
    // 後ろのノードが使われなくても、警告にしない。
    expect(result.issues).toEqual([]);
    expect(result.graph?.source).toBe("circle");
    expect(result.graph?.order).toEqual(["circle"]);
    expect(compileGraph(graph as JsonValue, registry, { target: "out" }).graph).toBeNull();
    expect(compileGraph(graph as JsonValue, registry, { target: "nope" }).graph).toBeNull();
  });

  it("W_RANGE: min、max の外。値はそのまま使う", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: 1.5 };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.issues.map((issue) => [issue.severity, issue.code, issue.path])).toEqual([["warning", "W_RANGE", "nodes.circle.radius"]]);
    expect(result.graph?.nodes.circle?.params.radius).toEqual({ kind: "const", value: 1.5 });
  });

  it("W_UNREACHABLE: 出力につながらないノード", () => {
    const graph = base();
    graph.nodes.extra = { type: "noise.fbm" };
    expect(check(graph).map((issue) => [issue.code, issue.path])).toEqual([["W_UNREACHABLE", "nodes.extra"]]);
  });

  it("W_UNUSED_PARAM: どこからも参照されない params", () => {
    const graph = base();
    graph.params = { power: 1 };
    expect(check(graph).map((issue) => [issue.code, issue.path])).toEqual([["W_UNUSED_PARAM", "params.power"]]);
  });

  it("エラーは最初の 1 件で止めず、すべて出す。エラーが先、警告が後", () => {
    const graph = base();
    graph.params = { unused: 1 };
    graph.nodes.circle = { type: "shape.circle", radius: "x", softnes: 0.1 };
    graph.nodes.fade = { type: "color.opacity", in: "nope", opacity: 3 };
    const result = compileGraph(graph as JsonValue, registry);
    expect(result.graph).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toEqual(["E_UNKNOWN_KEY", "E_EXPR", "E_BAD_REF", "E_RANGE", "W_UNUSED_PARAM"]);
  });
});

// Phase 0 の検証で、validate の出力だけでは修正方法が決まらなかった場合を固定する。
describe("メッセージだけで直せるようにする", () => {
  const codes = (graph: unknown): string[] => check(graph).map((issue) => issue.code);

  it("未知のキーに近い候補がなければ、使えるキーの一覧を出す", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.ring", thickness: 0.05 };
    const issue = find(check(graph), "E_UNKNOWN_KEY");
    expect(issue.message).toBe('ノード "circle"（shape.ring）に "thickness" というパラメータはありません。使えるのは center、radius、width、softness、arcStart、arcLength、taper、taperSide、comment、disabled です。');
    expect(issue.hint).toBeUndefined();
  });

  it("未知の type に近い候補がなければ、同じカテゴリの種類を出す", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.trapezoid" };
    expect(find(check(graph), "E_UNKNOWN_TYPE").message).toBe('"shape.trapezoid" というノードの種類はありません。"shape." で始まる種類は shape.circle、shape.ring、shape.arc、shape.crescent、shape.rect、shape.border、shape.polygon、shape.star、shape.line、shape.bolt、shape.curve、shape.crack、shape.spiral、shape.drop、shape.gear、shape.blob、shape.primitive3d、shape.rune です。');
  });

  it("途中までしか書いていない type にも候補を示す。出力ノードがないとは重ねて言わない", () => {
    const graph = base();
    graph.nodes.out = { type: "output.sprite", in: "circle" };
    const issues = check(graph);
    expect(issues.map((issue) => issue.code)).toEqual(["E_UNKNOWN_TYPE"]);
    expect(issues[0]?.hint).toBe('"output.spritesheet" を使う。');
  });

  it("type の候補が 1 つに決まるときは、その種類として内容も調べる", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circel", radius: { from: 0, to: 1, ease: "easeOutCubic" } };
    expect(check(graph).map((issue) => [issue.code, issue.path])).toEqual([
      ["E_UNKNOWN_TYPE", "nodes.circle.type"],
      ["E_ANIM", "nodes.circle.radius.ease"],
    ]);
  });

  it("エラーがあるときは W_UNREACHABLE を出さない（接続先の打ち間違いの連鎖で出るため）", () => {
    const graph = base();
    graph.nodes.noise = { type: "noise.fbm" };
    graph.nodes.warp = { type: "distort.displace", in: "circle", map: "nois" };
    graph.nodes.out = { type: "output.spritesheet", in: "warp" };
    expect(codes(graph)).toEqual(["E_BAD_REF"]);
  });

  it("canvas のキーの打ち間違いを、「ない」と重ねて言わない", () => {
    expect(codes({ ...base(), canvas: { size: [32, 32], frame: 4 } })).toEqual(["E_UNKNOWN_KEY"]);
  });

  it("canvas の必須のキーがないときは、ないと言う", () => {
    expect(find(check({ ...base(), canvas: { size: [32, 32] } }), "E_CANVAS").message).toBe("frames がありません。frames は 1〜256 の整数です。");
  });

  it("入力名の打ち間違いを、「つながっていない」と重ねて言わない", () => {
    const graph = base();
    graph.nodes.noise = { type: "noise.fbm" };
    graph.nodes.warp = { type: "distort.displace", in: "circle", mapp: "noise" };
    graph.nodes.out = { type: "output.spritesheet", in: "warp" };
    const issues = check(graph).filter((issue) => issue.severity === "error");
    expect(issues.map((issue) => [issue.code, issue.hint])).toEqual([["E_UNKNOWN_KEY", '"map" を使う。']]);
  });

  it("params の名前を直した後の名前で参照していても、「ない」と重ねて言わない", () => {
    const graph = base();
    graph.params = { Tint: "#ff0000" };
    graph.nodes.ramp = { type: "color.ramp", in: "circle", stops: ["#00000000", "$tint"] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    expect(codes(graph)).toEqual(["E_NAME"]);
  });

  it("ノード ID を直した後の名前で参照していても、「ない」と重ねて言わない", () => {
    const graph = base();
    graph.nodes = { Circle: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "circle" } };
    expect(codes(graph)).toEqual(["E_NAME"]);
  });

  it("アニメーションを書けないパラメータには、同じノードで動かせるパラメータを示す", () => {
    const graph = base();
    graph.nodes.circle = { type: "noise.fbm", seed: { from: 0, to: 10 } };
    expect(find(check(graph), "E_TYPE").message).toBe('"seed"（int）にはアニメーション（tween、keys）を書けません。このノードで動かせるのは scale、stretch、offset、evolve、depth です。');
  });

  it("色の書式を一覧で示す。色の名前には書き方を示す", () => {
    const graph = base();
    graph.nodes.ramp = { type: "color.ramp", in: "circle", stops: ["transparent", "#fff"] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    const issue = find(check(graph), "E_TYPE");
    expect(issue.message).toBe('"stops" には色（"#rgb"、"#rgba"、"#rrggbb"、"#rrggbbaa" のどれか）が必要です（実際は "transparent"）。');
    expect(issue.hint).toBe('"#00000000" と書く。');
  });

  it("キーの順序の誤りには、修正方法を出さない（並べ替えると値の流れが変わる）", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: { keys: [[0, 1], [0.6, 1], [0.5, 0]] } };
    const issue = find(check(graph), "E_ANIM");
    expect(issue.message).toBe("時刻が昇順に並んでいません（0.6 の後に 0.5）。キーは時刻（0〜1）の小さい順に書きます。");
    expect(issue.hint).toBeUndefined();
  });

  it("2 層出力（output.*.back）: back につながるノードも到達可能になり、共通の上流は 1 回だけ並べる", () => {
    const graph = base();
    graph.nodes.shared = { type: "shape.circle", radius: 0.3 };
    graph.nodes.front = { type: "color.fill", in: "shared", color: "#ff0000" };
    graph.nodes.back = { type: "color.fill", in: "shared", color: "#0000ff" };
    graph.nodes.out = { type: "output.spritesheet", in: "front", back: "back" };
    delete graph.nodes.circle;
    const compiled = compileGraph(graph, registry);
    expect(compiled.issues).toEqual([]);
    expect(compiled.graph).not.toBeNull();
    expect(compiled.graph!.source).toBe("front");
    expect(compiled.graph!.backSource).toBe("back");
    expect(compiled.graph!.order.filter((id) => id === "shared")).toHaveLength(1);
    expect(compiled.graph!.order).toEqual(expect.arrayContaining(["shared", "front", "back"]));
  });

  it("2 層出力: 複数の出力ノードの back が食い違えば E_OUTPUT、存在しない ID は E_BAD_REF", () => {
    const graph = base();
    graph.nodes.backNode = { type: "shape.rect" };
    graph.nodes.out = { type: "output.spritesheet", in: "circle", back: "backNode" };
    graph.nodes.gif = { type: "output.gif", in: "circle" };
    expect(codes(graph)).toEqual(["E_OUTPUT"]);

    graph.nodes.gif = { type: "output.gif", in: "circle", back: "backNode" };
    expect(codes(graph)).toEqual([]);

    graph.nodes.out = { type: "output.spritesheet", in: "circle", back: "missing" };
    graph.nodes.gif = { type: "output.gif", in: "circle", back: "missing" };
    expect(codes(graph)).toEqual(["E_BAD_REF", "E_BAD_REF"]);
  });

  it("color.paletteSwap: from と to の色数が合わないか 32 色を超えると E_RANGE", () => {
    const graph = base();
    graph.nodes.swap = { type: "color.paletteSwap", in: "circle", from: ["#ff0000", "#00ff00"], to: ["#0000ff", "#ffff00", "#ff00ff"] };
    graph.nodes.out = { type: "output.spritesheet", in: "swap" };
    const mismatch = find(check(graph), "E_RANGE");
    expect(mismatch.message).toContain("from（2 色）と to（3 色）");

    const many = Array.from({ length: 33 }, () => "#ffffff");
    graph.nodes.swap = { type: "color.paletteSwap", in: "circle", from: many, to: many };
    expect(codes(graph)).toEqual(["E_RANGE", "E_RANGE"]);

    // 正常: 色の式も to に書ける。
    graph.params = { accent: "#ee4466" };
    graph.nodes.swap = { type: "color.paletteSwap", in: "circle", from: ["#44cc66", "#228844"], to: ["$accent", "darken($accent, 0.3)"] };
    expect(codes(graph)).toEqual([]);
  });

  it("output.apng と image.load.cell の検証が通る", () => {
    const graph = base();
    graph.nodes.out = { type: "output.apng", in: "circle", scale: 2, repeat: false };
    expect(codes(graph)).toEqual([]);

    const sprite = {
      version: 1,
      canvas: { size: [16, 16], frames: 4 },
      nodes: {
        img: { type: "image.load", path: "hero.png", columns: 4, cell: "floor(pingpong(t * 2) * 3)" },
        out: { type: "output.apng", in: "img" },
      },
    };
    expect(compileGraph(sprite, registry).issues).toEqual([]);
  });

  it("Wave 11: events・variants・groups・frameDurations・disabled・output.*.normal を検証する", () => {
    const valid = {
      version: 1,
      canvas: { size: [64, 64], frames: 4, fps: 24, frameDurations: [1, 2, 1.5, 1] },
      params: { color: "#ff8800", power: 1 },
      variants: { ice: { color: "#38e8ff", power: 1.4 } },
      events: [
        { frame: 1, name: "hit", comment: "ヒット" },
        { frame: 3, name: "end" },
      ],
      groups: { core: { label: "中心", color: "#4f8cff", nodes: ["circle", "tint"] } },
      nodes: {
        circle: { type: "shape.circle" },
        tint: { type: "color.fill", in: "circle", color: "$color", disabled: true },
        glow: { type: "filter.glow", in: "tint", strength: "$power" },
        norm: { type: "filter.normalMap", in: "glow" },
        out: { type: "output.spritesheet", in: "glow", normal: "norm", dedupe: true, webp: true },
      },
    };
    const res = compileGraph(valid as JsonValue, registry);
    expect(res.issues).toEqual([]);
    expect(res.graph!.events).toEqual([
      { frame: 1, name: "hit", comment: "ヒット" },
      { frame: 3, name: "end" },
    ]);
    expect(res.graph!.variants).toEqual({ ice: { color: "#38e8ff", power: 1.4 } });
    expect(res.graph!.groups).toEqual([{ id: "core", label: "中心", color: "#4f8cff", nodes: ["circle", "tint"] }]);
    expect(res.graph!.canvas.frameDurations).toEqual([1, 2, 1.5, 1]);
    expect(res.graph!.nodes.tint!.disabled).toBe(true);
    expect(res.graph!.normalSource).toBe("norm");

    // 長さ違いの frameDurations と範囲外のイベントフレームはそれぞれエラー。
    expect(
      compileGraph(
        {
          ...valid,
          canvas: { size: [64, 64], frames: 4, frameDurations: [1, 1] },
        } as JsonValue,
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_CANVAS");
    expect(
      compileGraph(
        {
          ...valid,
          events: [{ frame: 4, name: "oob" }],
        } as JsonValue,
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_EVENT_FRAME");

    // 出力ノードへの disabled は未知のキーエラー。
    expect(
      compileGraph(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4 },
          nodes: {
            circle: { type: "shape.circle" },
            out: { type: "output.spritesheet", in: "circle", disabled: true },
          },
        },
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_UNKNOWN_KEY");

    // 存在しない param を上書きする variant はエラー。
    expect(
      compileGraph(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4 },
          params: { color: "#ff8800" },
          variants: { bad: { missing: 1 } },
          nodes: {
            circle: { type: "shape.circle" },
            tint: { type: "color.fill", in: "circle", color: "$color" },
            out: { type: "output.spritesheet", in: "tint" },
          },
        },
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_VARIANT_PARAM");
  });

  it("Wave 12: clips・spring・カスタム cubic-bezier の検証", () => {
    const valid = compileGraph(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 12 },
        clips: [
          { name: "intro", from: 0, to: 3 },
          { name: "loop", from: 4, to: 8, loop: true },
          { name: "outro", from: 9, to: 11 },
        ],
        nodes: {
          circle: {
            type: "shape.circle",
            radius: { from: 0.1, to: 0.4, ease: [0.22, 1, 0.36, 1] },
            softness: { keys: [[0, 0.01, "spring"], [1, 0.05]] },
          },
          out: { type: "output.spritesheet", in: "circle" },
        },
      },
      registry,
    );
    expect(valid.issues).toEqual([]);
    expect(valid.graph?.clips).toEqual([
      { name: "intro", from: 0, to: 3, loop: false },
      { name: "loop", from: 4, to: 8, loop: true },
      { name: "outro", from: 9, to: 11, loop: false },
    ]);

    // 範囲外・逆転・重複クリップ名・範囲外 cubic-bezier はエラー。
    expect(
      compileGraph(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 8 },
          clips: [{ name: "bad", from: 5, to: 3 }],
          nodes: { c: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "c" } },
        },
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_CLIP_RANGE");
    expect(
      compileGraph(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 8 },
          clips: [
            { name: "dup", from: 0, to: 3 },
            { name: "dup", from: 4, to: 7 },
          ],
          nodes: { c: { type: "shape.circle" }, out: { type: "output.spritesheet", in: "c" } },
        },
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_CLIP_DUPLICATE");
    expect(
      compileGraph(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 8 },
          nodes: {
            c: { type: "shape.circle", radius: { from: 0.1, to: 0.3, ease: [1.5, 0, 0.5, 1] } },
            out: { type: "output.spritesheet", in: "c" },
          },
        },
        registry,
      ).issues.map((i) => i.code),
    ).toContain("E_ANIM");
  });
});

describe("Wave 16: ヒットボックス抽出＆静的リント", () => {
  it("extractFrameHitbox / extractAllHitboxes が空フレーム・矩形・アンカー相対座標・重心・輝度を正確に算出する", () => {
    const empty = new Uint8Array(16 * 16 * 4);
    const emptyBox = extractFrameHitbox(empty, 16, 16, [0.5, 0.5], 0, 0.2);
    expect(emptyBox.empty).toBe(true);
    expect([emptyBox.w, emptyBox.h, emptyBox.coverage, emptyBox.peakLuma]).toEqual([0, 0, 0, 0]);

    const rgba = new Uint8Array(16 * 16 * 4);
    // (4,2)〜(9,5) に明るい矩形（幅 6 × 高さ 4）を描く。
    for (let y = 2; y <= 5; y++) {
      for (let x = 4; x <= 9; x++) {
        const o = (y * 16 + x) * 4;
        rgba[o] = 255;
        rgba[o + 1] = 200;
        rgba[o + 2] = 100;
        rgba[o + 3] = 255;
      }
    }
    const hb = extractFrameHitbox(rgba, 16, 16, [0.5, 0.5], 1, 0.2);
    expect(hb.empty).toBe(false);
    expect([hb.x, hb.y, hb.w, hb.h]).toEqual([4, 2, 6, 4]);
    // anchor=(8,8) 基準のオフセット: (4-8, 2-8) = (-4, -6)
    expect([hb.relX, hb.relY]).toEqual([-4, -6]);
    expect(hb.cx).toBeCloseTo(7, 4);
    expect(hb.cy).toBeCloseTo(4, 4);
    expect(hb.coverage).toBeCloseTo(24 / 256, 4);
    expect(hb.peakLuma).toBeGreaterThan(0.75);

    const all = extractAllHitboxes([empty, rgba], 16, 16, [0.5, 0.5], 0.2);
    expect(all).toHaveLength(2);
    expect(all[0]!.empty).toBe(true);
    expect(all[1]!.w).toBe(6);
  });

  it("lintGraphText がループ非周期式・params 範囲欠落・直書き色・未使用要素・空バリアントを検出する", () => {
    const messy = JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 8, loop: true },
      params: {
        power: { type: "number", value: 1 },
        unusedNum: { type: "number", value: 2, min: 0, max: 4 },
      },
      parts: {
        deadPart: { nodes: { c: { type: "shape.circle" } }, out: "c" },
      },
      variants: {
        emptyVar: {},
        badVar: { ghost: 1 },
      },
      nodes: {
        c: { type: "shape.circle", radius: "0.1 + 0.3 * t" },
        r: {
          type: "color.ramp",
          in: "c",
          stops: [[0, "#00000000"], [0.3, "#ff3344"], [0.6, "#33ccff"], [1, "#ffee44"]],
        },
        g: { type: "filter.glow", in: "r", strength: "$power" },
        out: { type: "output.spritesheet", in: "g" },
      },
    });
    const rep = lintGraphText(messy, registry);
    const codes = rep.issues.map((i) => i.code);
    expect(codes).toContain("L_LOOP_NON_PERIODIC");
    expect(codes).toContain("L_PARAM_NO_RANGE");
    expect(codes).toContain("L_UNUSED_PARAM");
    expect(codes).toContain("L_HARDCODED_COLORS");
    expect(codes).toContain("L_UNUSED_PART");
    expect(codes).toContain("L_EMPTY_VARIANT");
    expect(codes).toContain("L_UNKNOWN_VARIANT_PARAM");
    expect(rep.warnings).toBeGreaterThan(0);

    // クリーンなループグラフでは警告 0 件。
    const clean = JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 8, loop: true },
      params: {
        tint: { type: "color", value: "#38d8ff", label: "色" },
        rad: { type: "number", value: 0.25, min: 0.1, max: 0.4, label: "半径" },
      },
      nodes: {
        c: { type: "shape.circle", radius: "$rad + 0.02 * sin(TAU * t)" },
        f: { type: "color.fill", in: "c", color: "$tint" },
        out: { type: "output.spritesheet", in: "f" },
      },
    });
    const cleanRep = lintGraphText(clean, registry);
    expect(cleanRep.ok).toBe(true);
    expect(cleanRep.errors).toBe(0);
    expect(cleanRep.warnings).toBe(0);
  });
});
