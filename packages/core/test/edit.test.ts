import { describe, expect, it } from "vitest";
import { registry, validateText } from "../src/index";
import {
  EditError,
  addGraphParam,
  addNode,
  autoLayout,
  clearLayout,
  connectInput,
  formatValue,
  inlineGraphParam,
  nodeAt,
  parseCst,
  patchValue,
  removeGraphParam,
  removeNode,
  renameGraphParam,
  renameNode,
  setCanvasValue,
  setDescription,
  setGraphParamMeta,
  setGraphParamValue,
  setLayout,
  setNodeValue,
  valueOf,
} from "../src/edit/index";

// SPEC 2.1 の例（examples/shockwave.fx.json と同じ書き方。ノードは 1 行に 1 つで、コロンの後ろを空白でそろえている）。
const SHOCKWAVE = `{
  "version": 1,
  "description": "中心から広がって消える衝撃波",
  "canvas": { "size": [128, 128], "frames": 16, "fps": 24, "loop": false },
  "params": {
    "color": { "type": "color", "value": "#ffb347", "label": "色" },
    "power": { "type": "number", "value": 1.0, "min": 0, "max": 3, "label": "光の強さ" }
  },
  "nodes": {
    "ring":  { "type": "shape.ring", "radius": { "from": 0.05, "to": 0.36, "ease": "outCubic" }, "width": { "from": 0.08, "to": 0.01 }, "softness": 0.02 },
    "noise": { "type": "noise.fbm", "scale": 6, "seed": 42 },
    "warp":  { "type": "distort.displace", "in": "ring", "map": "noise", "amount": 0.03 },
    "tint":  { "type": "color.ramp", "in": "warp", "stops": ["#00000000", "$color", "#ffffff"] },
    "glow":  { "type": "filter.glow", "in": "tint", "radiusPx": 6, "strength": "$power" },
    "fade":  { "type": "color.opacity", "in": "glow", "opacity": { "from": 1, "to": 0, "start": 0.5, "end": 1.0 } },
    "out":   { "type": "output.spritesheet", "in": "fade" }
  }
}
`;

/** before と after で、中身が違う行（after の側）を返す。行の数が変わったときは、増えた行か減った行も含む。 */
function changedLines(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const rest = new Map<string, number>();
  for (const line of a) rest.set(line, (rest.get(line) ?? 0) + 1);
  const changed: string[] = [];
  for (const line of b) {
    const count = rest.get(line) ?? 0;
    if (count > 0) rest.set(line, count - 1);
    else changed.push(line);
  }
  return changed;
}

function errorsOf(text: string): string[] {
  return validateText(text, registry)
    .issues.filter((issue) => issue.severity === "error")
    .map((issue) => `${issue.code} ${issue.path}`);
}

function expectEditError(run: () => unknown, code: string): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(EditError);
  expect((caught as EditError).code).toBe(code);
}

describe("parseCst", () => {
  it("値の位置を持つ", () => {
    const text = '{ "a": [1, { "b": "x" }], "c": true }';
    const cst = parseCst(text)!;
    const b = nodeAt(cst, ["a", 1, "b"])!;
    expect(text.slice(b.start, b.end)).toBe('"x"');
    expect(valueOf(text, nodeAt(cst, ["a"])!)).toEqual([1, { b: "x" }]);
    expect(nodeAt(cst, ["a", 5])).toBeUndefined();
    expect(nodeAt(cst, ["c", "d"])).toBeUndefined();
  });

  it("同じキーが 2 つあれば、後のものを指す（JSON の値と同じ）", () => {
    const text = '{ "a": 1, "a": 2 }';
    expect(valueOf(text, nodeAt(parseCst(text)!, ["a"])!)).toBe(2);
  });

  it.each(["", "{", '{ "a": 1, }', '{ "a": 1 } x', "{ 'a': 1 }", '{ "a": .5 }'])("JSON として読めない %j は null", (text) => {
    expect(parseCst(text)).toBeNull();
  });

  it("例のグラフを読める", () => {
    expect(parseCst(SHOCKWAVE)?.kind).toBe("object");
  });
});

describe("formatValue", () => {
  it("1 行で、決まった整形で書く", () => {
    expect(formatValue({ from: 0.05, to: 0.36, ease: "outCubic" })).toBe('{ "from": 0.05, "to": 0.36, "ease": "outCubic" }');
    expect(formatValue([[0, 1], [0.5, 0, "outExpo"]])).toBe('[[0, 1], [0.5, 0, "outExpo"]]');
    expect(formatValue({ label: "色", on: true, none: null, empty: {}, list: [] })).toBe('{ "label": "色", "on": true, "none": null, "empty": {}, "list": [] }');
  });

  it("JSON に書けない数値は例外", () => {
    expect(() => formatValue(Number.NaN)).toThrow();
  });
});

describe("setNodeValue", () => {
  it("値を変えると、その行だけが変わる", () => {
    const after = setNodeValue(SHOCKWAVE, registry, "glow", "radiusPx", 9);
    expect(changedLines(SHOCKWAVE, after)).toEqual(['    "glow":  { "type": "filter.glow", "in": "tint", "radiusPx": 9, "strength": "$power" },']);
    expect(errorsOf(after)).toEqual([]);
  });

  it("定数を tween に、tween を式に変えられる", () => {
    const tween = setNodeValue(SHOCKWAVE, registry, "warp", "amount", { from: 0.03, to: 0 });
    expect(changedLines(SHOCKWAVE, tween)).toEqual(['    "warp":  { "type": "distort.displace", "in": "ring", "map": "noise", "amount": { "from": 0.03, "to": 0 } },']);
    const expr = setNodeValue(tween, registry, "warp", "amount", "0.03 * (1 - t)");
    expect(changedLines(SHOCKWAVE, expr)).toEqual(['    "warp":  { "type": "distort.displace", "in": "ring", "map": "noise", "amount": "0.03 * (1 - t)" },']);
    expect(errorsOf(expr)).toEqual([]);
  });

  it("ないキーは、type、入力、パラメータ、comment の順になる位置に足す", () => {
    const def = registry.get("shape.ring")!;
    const order = ["type", ...Object.keys(def.inputs), ...Object.keys(def.params), "comment"];
    let text = setNodeValue(SHOCKWAVE, registry, "ring", "comment", "衝撃波の輪");
    for (const key of Object.keys(def.params)) {
      if (!["radius", "width", "softness"].includes(key)) text = setNodeValue(text, registry, "ring", key, def.params[key]!.default as never);
    }
    const written = Object.keys((JSON.parse(text) as { nodes: { ring: object } }).nodes.ring);
    expect(written).toEqual(order.filter((key) => written.includes(key)));
    expect(written.at(-1)).toBe("comment");
    expect(changedLines(SHOCKWAVE, text)).toHaveLength(1);
    expect(errorsOf(text)).toEqual([]);
  });

  it("undefined を渡すと消える。足して消すと、元の文字列に戻る", () => {
    const added = setNodeValue(SHOCKWAVE, registry, "noise", "comment", "ゆがみの元");
    expect(added).toContain('"seed": 42, "comment": "ゆがみの元" }');
    expect(setNodeValue(added, registry, "noise", "comment", undefined)).toBe(SHOCKWAVE);
    const removed = setNodeValue(SHOCKWAVE, registry, "noise", "scale", undefined);
    expect(changedLines(SHOCKWAVE, removed)).toEqual(['    "noise": { "type": "noise.fbm", "seed": 42 },']);
    expect(setNodeValue(SHOCKWAVE, registry, "noise", "octaves", undefined)).toBe(SHOCKWAVE);
  });

  it("定義にないキー、type、ないノードは断る", () => {
    expectEditError(() => setNodeValue(SHOCKWAVE, registry, "glow", "radius", 9), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue(SHOCKWAVE, registry, "glow", "type", "filter.blur"), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue(SHOCKWAVE, registry, "nothing", "radiusPx", 9), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue("{", registry, "glow", "radiusPx", 9), "E_EDIT_FILE");
  });

  it("要素ごとに改行したノードには、同じ字下げで 1 行足す", () => {
    const text = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "nodes": {
    "dot": {
      "type": "shape.circle",
      "radius": 0.2
    },
    "out": { "type": "output.spritesheet", "in": "dot" }
  }
}
`;
    const added = setNodeValue(text, registry, "dot", "comment", "点");
    expect(changedLines(text, added)).toEqual(['      "radius": 0.2,', '      "comment": "点"']);
    expect(setNodeValue(added, registry, "dot", "comment", undefined)).toBe(text);
    expect(setNodeValue(added, registry, "dot", "radius", undefined)).toContain('      "type": "shape.circle",\n      "comment": "点"\n    },');
  });

  it("改行が CRLF のファイルは、CRLF のまま", () => {
    const crlf = SHOCKWAVE.replaceAll("\n", "\r\n");
    const after = setLayout(setNodeValue(crlf, registry, "glow", "radiusPx", 9), { ring: [0, 0] });
    expect(after.replaceAll("\r\n", "")).not.toContain("\n");
    expect(errorsOf(after)).toEqual([]);
  });
});

describe("connectInput", () => {
  it("入力をつなぎ替える、外す", () => {
    const after = connectInput(SHOCKWAVE, registry, "tint", "in", "ring");
    expect(changedLines(SHOCKWAVE, after)).toEqual(['    "tint":  { "type": "color.ramp", "in": "ring", "stops": ["#00000000", "$color", "#ffffff"] },']);
    const removed = connectInput(SHOCKWAVE, registry, "tint", "in", null);
    expect(changedLines(SHOCKWAVE, removed)).toEqual(['    "tint":  { "type": "color.ramp", "stops": ["#00000000", "$color", "#ffffff"] },']);
    expect(errorsOf(removed)).toEqual(["E_MISSING_INPUT nodes.tint.in"]);
  });

  it("つないでいなかった入力は、type の次に足す", () => {
    const { text } = addNode(SHOCKWAVE, registry, "filter.blur");
    expect(connectInput(text, registry, "blur", "in", "ring")).toContain('"blur": { "type": "filter.blur", "in": "ring" },');
  });

  it("循環になるつなぎ方、自分自身、出力ノード、ない入力は断る", () => {
    expectEditError(() => connectInput(SHOCKWAVE, registry, "warp", "in", "fade"), "E_EDIT_CYCLE");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "warp", "in", "warp"), "E_EDIT_CYCLE");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "glow", "in", "out"), "E_EDIT_TARGET");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "glow", "mask", "ring"), "E_EDIT_TARGET");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "glow", "in", "nothing"), "E_EDIT_TARGET");
  });
});

describe("addNode、removeNode、renameNode", () => {
  it("ノードは出力ノードの前に足す。ID は種類の名前から作る", () => {
    const first = addNode(SHOCKWAVE, registry, "shape.ring");
    expect(first.id).toBe("ring2");
    expect(changedLines(SHOCKWAVE, first.text)).toEqual(['    "ring2": { "type": "shape.ring" },']);
    expect(first.text.indexOf('"ring2"')).toBeLessThan(first.text.indexOf('"out"'));
    expect(addNode(first.text, registry, "shape.ring").id).toBe("ring3");
    expect(errorsOf(first.text)).toEqual([]);
  });

  it("入力とパラメータを、はじめから書ける。順序は定義の順", () => {
    const { text, id } = addNode(SHOCKWAVE, registry, "filter.blur", { id: "soft", values: { comment: "ぼかし", radiusPx: 3, in: "tint" } });
    expect(id).toBe("soft");
    expect(text).toContain('    "soft": { "type": "filter.blur", "in": "tint", "radiusPx": 3, "comment": "ぼかし" },\n    "out":');
    expect(errorsOf(text)).toEqual([]);
  });

  it("出力ノードは末尾に足す", () => {
    const { text, id } = addNode(SHOCKWAVE, registry, "output.gif", { values: { in: "fade" } });
    expect(id).toBe("gif");
    expect(text).toContain('"out":   { "type": "output.spritesheet", "in": "fade" },\n    "gif": { "type": "output.gif", "in": "fade" }\n  }');
    expect(errorsOf(text)).toEqual([]);
  });

  it("足して消すと、元の文字列に戻る", () => {
    const { text, id } = addNode(SHOCKWAVE, registry, "shape.circle");
    expect(removeNode(text, registry, id)).toBe(SHOCKWAVE);
    const gif = addNode(SHOCKWAVE, registry, "output.gif", { values: { in: "fade" } });
    expect(removeNode(gif.text, registry, gif.id)).toBe(SHOCKWAVE);
  });

  it("ない種類、使えない名前、使われている名前、定義にないキーは断る", () => {
    expectEditError(() => addNode(SHOCKWAVE, registry, "shape.blob"), "E_EDIT_TARGET");
    expectEditError(() => addNode(SHOCKWAVE, registry, "shape.ring", { id: "Ring" }), "E_EDIT_NAME");
    expectEditError(() => addNode(SHOCKWAVE, registry, "shape.ring", { id: "glow" }), "E_EDIT_NAME");
    expectEditError(() => addNode(SHOCKWAVE, registry, "shape.ring", { values: { size: 1 } }), "E_EDIT_TARGET");
  });

  it("消すと、そのノードにつないでいた入力と、位置も消える", () => {
    const placed = setLayout(SHOCKWAVE, { ring: [0, 0], noise: [0, 160] });
    const after = removeNode(placed, registry, "noise");
    expect(after).not.toContain("noise");
    expect(after).toContain('"warp":  { "type": "distort.displace", "in": "ring", "amount": 0.03 },');
    expect(after).toContain('  "layout": {\n    "ring": [0, 0]\n  }');
    expect(errorsOf(after)).toEqual(["E_MISSING_INPUT nodes.warp.map"]);
    expect(removeNode(after, registry, "ring")).not.toContain("layout");
    expectEditError(() => removeNode(SHOCKWAVE, registry, "nothing"), "E_EDIT_TARGET");
  });

  it("名前を変えると、つないでいる側と位置のキーも変わる。ほかの行は変わらない", () => {
    const placed = setLayout(SHOCKWAVE, { ring: [0, 0], noise: [0, 160] });
    const after = renameNode(placed, registry, "noise", "wobble");
    expect(changedLines(placed, after)).toEqual([
      '    "wobble": { "type": "noise.fbm", "scale": 6, "seed": 42 },',
      '    "warp":  { "type": "distort.displace", "in": "ring", "map": "wobble", "amount": 0.03 },',
      '    "wobble": [0, 160]',
    ]);
    expect(errorsOf(after)).toEqual([]);
    expect(renameNode(after, registry, "wobble", "noise")).toBe(placed);
    expectEditError(() => renameNode(SHOCKWAVE, registry, "noise", "ring"), "E_EDIT_NAME");
    expectEditError(() => renameNode(SHOCKWAVE, registry, "noise", "2nd"), "E_EDIT_NAME");
    expectEditError(() => renameNode(SHOCKWAVE, registry, "nothing", "other"), "E_EDIT_TARGET");
  });
});

describe("params", () => {
  it("長い書き方は value だけ、短い書き方は値そのものを変える", () => {
    const long = setGraphParamValue(SHOCKWAVE, "power", 2.5);
    expect(changedLines(SHOCKWAVE, long)).toEqual(['    "power": { "type": "number", "value": 2.5, "min": 0, "max": 3, "label": "光の強さ" }']);
    const color = setGraphParamValue(SHOCKWAVE, "color", "#40a0ff");
    expect(changedLines(SHOCKWAVE, color)).toEqual(['    "color": { "type": "color", "value": "#40a0ff", "label": "色" },']);
    const short = addGraphParam(SHOCKWAVE, "reach", 0.36);
    expect(changedLines(short, setGraphParamValue(short, "reach", 0.4))).toEqual(['    "reach": 0.4']);
    expectEditError(() => setGraphParamValue(SHOCKWAVE, "nothing", 1), "E_EDIT_TARGET");
  });

  it("足す、消す。足して消すと元に戻る", () => {
    const added = addGraphParam(SHOCKWAVE, "reach", { type: "number", value: 0.36, min: 0.1, max: 0.45, label: "広がり" });
    expect(changedLines(SHOCKWAVE, added)).toEqual([
      '    "power": { "type": "number", "value": 1.0, "min": 0, "max": 3, "label": "光の強さ" },',
      '    "reach": { "type": "number", "value": 0.36, "min": 0.1, "max": 0.45, "label": "広がり" }',
    ]);
    expect(removeGraphParam(added, "reach")).toBe(SHOCKWAVE);
    expectEditError(() => addGraphParam(SHOCKWAVE, "power", 1), "E_EDIT_NAME");
    expectEditError(() => addGraphParam(SHOCKWAVE, "Power", 1), "E_EDIT_NAME");
    expectEditError(() => removeGraphParam(SHOCKWAVE, "nothing"), "E_EDIT_TARGET");
  });

  it("params がないファイルには、canvas の次に作る。空になったら消す", () => {
    const bare = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "nodes": {
    "dot": { "type": "shape.circle", "radius": 0.2 },
    "out": { "type": "output.spritesheet", "in": "dot" }
  }
}
`;
    const added = addGraphParam(bare, "size", 0.2);
    expect(added).toContain('  "canvas": { "size": [64, 64], "frames": 4 },\n  "params": {\n    "size": 0.2\n  },\n  "nodes": {');
    expect(errorsOf(setNodeValue(added, registry, "dot", "radius", "$size"))).toEqual([]);
    expect(removeGraphParam(added, "size")).toBe(bare);
  });

  it("名前を変えると、参照と式の中の名前も変わる。前方一致する別の名前と、comment は変えない", () => {
    let text = addGraphParam(SHOCKWAVE, "powerMax", 3);
    text = setNodeValue(text, registry, "glow", "strength", "$power * 0.5 + $powerMax * 0");
    text = setNodeValue(text, registry, "glow", "comment", "$power で強さを変える");
    text = setNodeValue(text, registry, "fade", "opacity", { from: "min($power, 1)", to: 0, start: 0.5, end: 1 });
    const after = renameGraphParam(text, "power", "boost");
    expect(after).toContain('"strength": "$boost * 0.5 + $powerMax * 0", "comment": "$power で強さを変える" }');
    // from だけが変わった。同じ値のままの end は、元の書き方（1.0）のまま。
    expect(after).toContain('"opacity": { "from": "min($boost, 1)", "to": 0, "start": 0.5, "end": 1.0 }');
    expect(after).toContain('    "boost": { "type": "number", "value": 1.0, "min": 0, "max": 3, "label": "光の強さ" },');
    expect(errorsOf(after)).toEqual([]);
    expect(changedLines(text, after)).toHaveLength(3);
    expect(renameGraphParam(after, "boost", "power")).toBe(text);
    expectEditError(() => renameGraphParam(text, "power", "color"), "E_EDIT_NAME");
  });

  it("label、min、max を書く、消す。短い書き方は、長い書き方に直す", () => {
    const widened = setGraphParamMeta(SHOCKWAVE, "power", { min: 0, max: 5, label: "強さ" });
    expect(changedLines(SHOCKWAVE, widened)).toEqual(['    "power": { "type": "number", "value": 1.0, "min": 0, "max": 5, "label": "強さ" }']);
    // meta にないキーは消す。
    expect(setGraphParamMeta(SHOCKWAVE, "power", { label: "光の強さ" })).toContain('"power": { "type": "number", "value": 1.0, "label": "光の強さ" }');
    // color に範囲を足すと、label の前に入る（type、value、min、max、label の順）。
    expect(setGraphParamMeta(SHOCKWAVE, "color", { min: 0, label: "色" })).toContain('"color": { "type": "color", "value": "#ffb347", "min": 0, "label": "色" }');

    const short = addGraphParam(SHOCKWAVE, "speed", 2);
    expect(setGraphParamMeta(short, "speed", {})).toBe(short);
    const long = setGraphParamMeta(short, "speed", { min: 0, max: 4, label: "速さ" });
    expect(long).toContain('    "speed": { "type": "number", "value": 2, "min": 0, "max": 4, "label": "速さ" }');
    expect(errorsOf(long)).toEqual([]);
    expect(setGraphParamMeta(addGraphParam(SHOCKWAVE, "tint2", "#ff0000"), "tint2", { label: "色 2" })).toContain('"tint2": { "type": "color", "value": "#ff0000", "label": "色 2" }');
    expectEditError(() => setGraphParamMeta(SHOCKWAVE, "nothing", { label: "x" }), "E_EDIT_TARGET");
  });

  it("参照を今の値に置き換えてから消すと、エラーにならず、同じ値のグラフになる", () => {
    let text = addGraphParam(SHOCKWAVE, "shift", -0.5);
    text = addGraphParam(text, "at", [0.25, 0.75]);
    text = setNodeValue(text, registry, "glow", "strength", "$power * 2 + $shift");
    text = setNodeValue(text, registry, "glow", "comment", "$power で強さを変える");
    text = setNodeValue(text, registry, "glow", "color", "darken($color, 0.5)");
    text = setNodeValue(text, registry, "ring", "center", "$at");
    text = setNodeValue(text, registry, "ring", "softness", "$power");
    expect(errorsOf(text)).toEqual([]);

    let inlined = text;
    for (const name of ["power", "shift", "color", "at"]) inlined = removeGraphParam(inlineGraphParam(inlined, name), name);
    expect(errorsOf(inlined)).toEqual([]);
    expect(inlined).not.toContain('"params"');
    // "$名前" だけの値は、値そのものになる。式の中の参照は、値の文字になる（負の数は、かっこで囲む）。
    expect(inlined).toContain('"center": [0.25, 0.75]');
    expect(inlined).toContain('"softness": 1 }');
    expect(inlined).toContain('"strength": "1 * 2 + (-0.5)"');
    expect(inlined).toContain('"color": "darken(#ffb347, 0.5)"');
    expect(inlined).toContain('"stops": ["#00000000", "#ffb347", "#ffffff"]');
    // comment の中は変えない。
    expect(inlined).toContain('"comment": "$power で強さを変える"');

    const before = validateText(text, registry).graph!;
    const after = validateText(inlined, registry).graph!;
    expect(after.nodes.glow!.params).toEqual(before.nodes.glow!.params);
    expect(after.nodes.ring!.params).toEqual(before.nodes.ring!.params);
    expect(after.nodes.tint!.params).toEqual(before.nodes.tint!.params);
    expectEditError(() => inlineGraphParam(SHOCKWAVE, "nothing"), "E_EDIT_TARGET");
  });
});

describe("patchValue（値の中の、変わった所だけを置き換える）", () => {
  // グラデーションを、色ごとに改行して書いたグラフ。Claude が書くファイルには、こういう書き方もある。
  const multiline = SHOCKWAVE.replace('"stops": ["#00000000", "$color", "#ffffff"]', '"stops": [\n      [0, "#00000000"],\n      [0.5,  "$color"],\n      [1.0, "#ffffff"]\n    ]');

  it("形が同じなら、変わった値の文字だけを置き換える。同じ値は、書き方を変えない", () => {
    expect(errorsOf(multiline)).toEqual([]);
    const after = setNodeValue(multiline, registry, "tint", "stops", [
      [0, "#00000000"],
      [0.4, "$color"],
      [1, "#ffffff"],
    ]);
    // 変わったのは 0.5 → 0.4 の 1 行だけ。そろえるための空白も、1.0 という書き方も、そのまま。
    expect(changedLines(multiline, after)).toEqual(['      [0.4,  "$color"],']);
    expect(after.length).toBe(multiline.length);

    const tween = setNodeValue(SHOCKWAVE, registry, "fade", "opacity", { from: 1, to: 0.2, start: 0.5, end: 1 });
    expect(tween).toContain('"opacity": { "from": 1, "to": 0.2, "start": 0.5, "end": 1.0 }');
    // 何も変わらない書き込みは、何も変えない。
    expect(setNodeValue(SHOCKWAVE, registry, "fade", "opacity", { from: 1, to: 0, start: 0.5, end: 1 })).toBe(SHOCKWAVE);
    expect(setGraphParamValue(SHOCKWAVE, "power", 1)).toBe(SHOCKWAVE);
  });

  it("形が違えば（要素の数、キーの並び）、その値の全体を 1 行で書き直す", () => {
    const added = setNodeValue(multiline, registry, "tint", "stops", [
      [0, "#00000000"],
      [0.5, "$color"],
      [0.75, "#ffe0a0"],
      [1, "#ffffff"],
    ]);
    expect(added).toContain('"stops": [[0, "#00000000"], [0.5, "$color"], [0.75, "#ffe0a0"], [1, "#ffffff"]]');
    expect(errorsOf(added)).toEqual([]);

    const eased = setNodeValue(SHOCKWAVE, registry, "fade", "opacity", { from: 1, to: 0, start: 0.5, end: 1, ease: "outQuad" });
    expect(eased).toContain('"opacity": { "from": 1, "to": 0, "start": 0.5, "end": 1, "ease": "outQuad" }');
    expect(patchValue('{ "a": [1, 2] }', nodeAt(parseCst('{ "a": [1, 2] }')!, ["a"])!, { x: 1 })).toBe('{ "a": { "x": 1 } }');
  });
});

describe("canvas、description", () => {
  it("canvas の値を変える、足す、消す", () => {
    const frames = setCanvasValue(SHOCKWAVE, "frames", 24);
    expect(changedLines(SHOCKWAVE, frames)).toEqual(['  "canvas": { "size": [128, 128], "frames": 24, "fps": 24, "loop": false },']);
    const noFps = setCanvasValue(SHOCKWAVE, "fps", undefined);
    expect(noFps).toContain('"canvas": { "size": [128, 128], "frames": 16, "loop": false }');
    expect(setCanvasValue(noFps, "fps", 24)).toBe(SHOCKWAVE);
    expectEditError(() => setCanvasValue(SHOCKWAVE, "width", 64), "E_EDIT_TARGET");
  });

  it("description を変える、消す、足す", () => {
    const removed = setDescription(SHOCKWAVE, undefined);
    expect(removed).toContain('  "version": 1,\n  "canvas"');
    expect(setDescription(removed, "中心から広がって消える衝撃波")).toBe(SHOCKWAVE);
  });
});

describe("layout", () => {
  it("ファイルの末尾に、1 ノード 1 行で書く。ノードの行は変わらない", () => {
    const after = setLayout(SHOCKWAVE, { ring: [0, 0], noise: [0.4, 159.6], warp: [260, 80] });
    expect(after.endsWith('    "out":   { "type": "output.spritesheet", "in": "fade" }\n  },\n  "layout": {\n    "ring": [0, 0],\n    "noise": [0, 160],\n    "warp": [260, 80]\n  }\n}\n')).toBe(true);
    expect(errorsOf(after)).toEqual([]);
    const moved = setLayout(after, { noise: [10, 200] });
    expect(changedLines(after, moved)).toEqual(['    "noise": [10, 200],']);
    expect(clearLayout(moved)).toBe(SHOCKWAVE);
    expect(clearLayout(SHOCKWAVE)).toBe(SHOCKWAVE);
  });
});

describe("何度も編集した結果", () => {
  it("検証を通り、触っていないノードの行は 1 バイトも変わらない", () => {
    let text = SHOCKWAVE;
    text = setGraphParamValue(text, "power", 2);
    text = addGraphParam(text, "reach", { type: "number", value: 0.36, min: 0.1, max: 0.45, label: "広がり" });
    text = setNodeValue(text, registry, "ring", "radius", { from: 0.05, to: "$reach", ease: "outCubic" });
    const blur = addNode(text, registry, "filter.blur", { values: { in: "glow", radiusPx: 2 } });
    text = connectInput(blur.text, registry, "fade", "in", blur.id);
    text = renameNode(text, registry, blur.id, "soften");
    text = setLayout(text, autoLayout([{ id: "ring", inputs: [] }]));
    expect(errorsOf(text)).toEqual([]);
    for (const untouched of ["noise", "warp", "tint", "glow", "out"]) {
      const line = SHOCKWAVE.split("\n").find((candidate) => candidate.includes(`"${untouched}":`))!;
      expect(text.split("\n")).toContain(line);
    }
    const graph = validateText(text, registry).graph!;
    expect(graph.nodes.fade!.inputs.in).toBe("soften");
  });
});

describe("autoLayout", () => {
  const shockwave = [
    { id: "ring", inputs: [] },
    { id: "noise", inputs: [] },
    { id: "warp", inputs: ["ring", "noise"] },
    { id: "tint", inputs: ["warp"] },
    { id: "glow", inputs: ["tint"] },
    { id: "fade", inputs: ["glow"] },
    { id: "out", inputs: ["fade"] },
  ];

  it("左から右への段組みにする（SPEC 2.5 の例と同じ位置になる）", () => {
    expect(autoLayout(shockwave)).toEqual({
      ring: [0, 0],
      noise: [0, 160],
      warp: [260, 80],
      tint: [520, 80],
      glow: [780, 80],
      fade: [1040, 80],
      out: [1300, 80],
    });
  });

  it("同じグラフからは同じ配置になる。重なるノードはない", () => {
    const nodes = [
      { id: "a", inputs: [] },
      { id: "b", inputs: [] },
      { id: "c", inputs: [] },
      { id: "ab", inputs: ["a", "b"] },
      { id: "bc", inputs: ["c", "b"] },
      { id: "mix", inputs: ["bc", "ab", "a"] },
      { id: "unused", inputs: ["c"] },
      { id: "out", inputs: ["mix"] },
      { id: "gif", inputs: ["mix"] },
    ];
    const first = autoLayout(nodes);
    expect(autoLayout(nodes)).toEqual(first);
    const seen = new Set(Object.values(first).map(([x, y]) => `${x},${y}`));
    expect(seen.size).toBe(nodes.length);
    // 入力は、つなぎ先より左にある。
    for (const node of nodes) for (const input of node.inputs) expect(first[input]![0]).toBeLessThan(first[node.id]![0]);
    // 使う側に近い段に置く（a は ab の 1 つ左）。
    expect(first.ab![0] - first.a![0]).toBe(260);
  });

  it("位置の決まっているノードは動かさない。ないノードは、自動配置の場所のまま", () => {
    const auto = autoLayout(shockwave);
    const fixed = { ring: [1000, 500], warp: [1300, 500] } as const;
    const result = autoLayout(shockwave, fixed);
    expect(result.ring).toEqual([1000, 500]);
    expect(result.warp).toEqual([1300, 500]);
    // 1 つ動かしても、ほかのノードはついて動かない（エディタは、動かしたノードの位置だけを書く）。
    for (const id of ["noise", "tint", "glow", "fade", "out"]) expect(result[id]).toEqual(auto[id]);
    expect(Object.keys(result)).toEqual(Object.keys(auto));
  });

  it("位置の決まっているノードが重なっても、ほかのノードは動かさない", () => {
    // ring を、warp の自動配置の場所（[260, 80]）へ動かした。warp は、そのまま。
    const auto = autoLayout(shockwave);
    const result = autoLayout(shockwave, { ring: [260.4, 79.6] });
    expect(result.ring).toEqual([260, 80]);
    expect(result.warp).toEqual(auto.warp);
    // layout にだけ残っているノード（Claude が消したノードなど）の位置は、無視する。
    expect(autoLayout(shockwave, { gone: [0, 0] })).toEqual(auto);
  });

  it("ないノードへの入力は無視する。循環があっても止まらない", () => {
    expect(autoLayout([{ id: "a", inputs: ["nothing", "a"] }])).toEqual({ a: [0, 0] });
    const cyclic = autoLayout([
      { id: "a", inputs: ["b"] },
      { id: "b", inputs: ["a"] },
    ]);
    expect(Object.keys(cyclic).sort()).toEqual(["a", "b"]);
  });

  it("大きさと間隔を変えられる", () => {
    const result = autoLayout(shockwave, {}, { size: (id) => (id === "ring" ? [300, 200] : [200, 100]), columnGap: 100, rowGap: 20 });
    expect(result.noise).toEqual([0, 220]);
    expect(result.warp![0]).toBe(400);
  });
});
