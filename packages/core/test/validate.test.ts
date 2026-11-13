import { describe, expect, it } from "vitest";
import { compileGraph, registry, validateText, type Issue, type JsonObject, type JsonValue } from "../src/index";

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
    expect(result.graph?.canvas).toEqual({ width: 32, height: 32, frames: 4, fps: 24, loop: false });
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

  it("layout の中身は見ない", () => {
    expect(check({ ...base(), layout: { anything: "goes", nope: [1, 2, 3] } })).toEqual([]);
  });

  it("gradient は [位置, 色] でも書ける。同じ位置を続けて書ける", () => {
    const graph = base();
    graph.nodes.ramp = { type: "color.ramp", in: "circle", stops: [[0, "#000"], [0.5, "#f00"], [0.5, "#0f0"], [1, "#fff"]] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    expect(check(graph)).toEqual([]);
  });
});

// SPEC 13 章: 検証エラーは、コードごとに「そのエラーを起こす最小のグラフ」を 1 つずつ持つ。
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
    expect(find(check(graph), "E_MISSING_INPUT")).toMatchObject({ path: "nodes.out.in", hint: '"in": "<接続元のノード ID>" を足す。' });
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
    ["int の場所に式", { type: "noise.fbm", octaves: "$detail + 1" }, "nodes.circle.octaves", undefined],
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

// Phase 0 の検証で、validate の出力だけでは直し方が決まらなかった場合を固定する。
describe("メッセージだけで直せるようにする", () => {
  const codes = (graph: unknown): string[] => check(graph).map((issue) => issue.code);

  it("未知のキーに近い候補がなければ、使えるキーの一覧を出す", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.ring", thickness: 0.05 };
    const issue = find(check(graph), "E_UNKNOWN_KEY");
    expect(issue.message).toBe('ノード "circle"（shape.ring）に "thickness" というパラメータはありません。使えるのは center、radius、width、softness、arcStart、arcLength、taper、comment です。');
    expect(issue.hint).toBeUndefined();
  });

  it("未知の type に近い候補がなければ、同じカテゴリの種類を出す", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.blob" };
    expect(find(check(graph), "E_UNKNOWN_TYPE").message).toBe('"shape.blob" というノードの種類はありません。"shape." で始まる種類は shape.circle、shape.ring、shape.rect、shape.polygon、shape.line です。');
  });

  it("途中までしか書いていない type にも候補を示す。出力ノードがないとは重ねて言わない", () => {
    const graph = base();
    graph.nodes.out = { type: "output.sprite", in: "circle" };
    const issues = check(graph);
    expect(issues.map((issue) => issue.code)).toEqual(["E_UNKNOWN_TYPE"]);
    expect(issues[0]?.hint).toBe('"output.spritesheet" を使う。');
  });

  it("type の候補が 1 つに決まるときは、その種類として中身も調べる", () => {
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
    expect(find(check(graph), "E_TYPE").message).toBe('"seed"（int）にはアニメーション（tween、keys）を書けません。このノードで動かせるのは scale、stretch、offset、evolve です。');
  });

  it("色の書式を一覧で示す。色の名前には書き方を示す", () => {
    const graph = base();
    graph.nodes.ramp = { type: "color.ramp", in: "circle", stops: ["transparent", "#fff"] };
    graph.nodes.out = { type: "output.spritesheet", in: "ramp" };
    const issue = find(check(graph), "E_TYPE");
    expect(issue.message).toBe('"stops" には色（"#rgb"、"#rgba"、"#rrggbb"、"#rrggbbaa" のどれか）が必要です（実際は "transparent"）。');
    expect(issue.hint).toBe('"#00000000" と書く。');
  });

  it("キーの順序の誤りには、直し方を出さない（並べ替えると値の流れが変わる）", () => {
    const graph = base();
    graph.nodes.circle = { type: "shape.circle", radius: { keys: [[0, 1], [0.6, 1], [0.5, 0]] } };
    const issue = find(check(graph), "E_ANIM");
    expect(issue.message).toBe("時刻が昇順に並んでいません（0.6 の後に 0.5）。キーは時刻（0〜1）の小さい順に書きます。");
    expect(issue.hint).toBeUndefined();
  });
});
