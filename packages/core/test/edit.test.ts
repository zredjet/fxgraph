import { describe, expect, it } from "vitest";
import { registry, resolveParams, timeAt, validateText, type NodeDef } from "../src/index";
import {
  EditError,
  RECOLOR_THEMES,
  STYLE_PRESET_NAMES,
  addGraphParam,
  addNode,
  addPartInput,
  addPartParam,
  applyQuickFixes,
  cleanGraphCst,
  collectMutableParams,
  composeGraphs,
  createPart,
  dissolvePart,
  duplicateNodes,
  generateEvolveCandidates,
  importPart,
  insertNodeOnEdge,
  mutateStyleGraphText,
  parametrizeGraph,
  partPlan,
  partUses,
  pasteNodes,
  promoteNodeParamToGraphParam,
  proposeQuickFixes,
  recolorGraphText,
  removePart,
  removePartInput,
  removePartParam,
  renamePartInput,
  renamePartParam,
  replaceHexAcrossGraph,
  replaceNodeType,
  setClips,
  setFrameDurations,
  setPartMeta,
  setPartOut,
  setPartParamMeta,
  setPartParamValue,
  autoLayout,
  clearLayout,
  connectInput,
  formatValue,
  inlineGraphParam,
  nodeAt,
  parseCst,
  patchValue,
  removeGraphParam,
  removeGroup,
  removeNode,
  removeVariant,
  renameGraphParam,
  renameNode,
  setCanvasValue,
  setDescription,
  setEvents,
  setGraphParamMeta,
  setGraphParamValue,
  setGroup,
  setLayout,
  setNodeValue,
  setVariant,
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

/** before と after で、内容が違う行（after の側）を返す。行の数が変わったときは、増えた行か減った行も含む。 */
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

  it("ないキーは、type、入力、パラメータ、comment の順になる位置に追加する", () => {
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

  it("undefined を渡すと消える。追加して消すと、元の文字列に戻る", () => {
    const added = setNodeValue(SHOCKWAVE, registry, "noise", "comment", "ゆがみの元");
    expect(added).toContain('"seed": 42, "comment": "ゆがみの元" }');
    expect(setNodeValue(added, registry, "noise", "comment", undefined)).toBe(SHOCKWAVE);
    const removed = setNodeValue(SHOCKWAVE, registry, "noise", "scale", undefined);
    expect(changedLines(SHOCKWAVE, removed)).toEqual(['    "noise": { "type": "noise.fbm", "seed": 42 },']);
    expect(setNodeValue(SHOCKWAVE, registry, "noise", "octaves", undefined)).toBe(SHOCKWAVE);
  });

  it("定義にないキー、type、ないノードは拒否する", () => {
    expectEditError(() => setNodeValue(SHOCKWAVE, registry, "glow", "radius", 9), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue(SHOCKWAVE, registry, "glow", "type", "filter.blur"), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue(SHOCKWAVE, registry, "nothing", "radiusPx", 9), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue("{", registry, "glow", "radiusPx", 9), "E_EDIT_FILE");
  });

  it("要素ごとに改行したノードには、同じ字下げで 1 行追加する", () => {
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

  it("つないでいなかった入力は、type の次に追加する", () => {
    const { text } = addNode(SHOCKWAVE, registry, "filter.blur");
    expect(connectInput(text, registry, "blur", "in", "ring")).toContain('"blur": { "type": "filter.blur", "in": "ring" },');
  });

  it("循環になるつなぎ方、自分自身、出力ノード、ない入力は拒否する", () => {
    expectEditError(() => connectInput(SHOCKWAVE, registry, "warp", "in", "fade"), "E_EDIT_CYCLE");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "warp", "in", "warp"), "E_EDIT_CYCLE");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "glow", "in", "out"), "E_EDIT_TARGET");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "glow", "mask", "ring"), "E_EDIT_TARGET");
    expectEditError(() => connectInput(SHOCKWAVE, registry, "glow", "in", "nothing"), "E_EDIT_TARGET");
  });
});

describe("addNode、removeNode、renameNode", () => {
  it("ノードは出力ノードの前に追加する。ID は種類の名前から作る", () => {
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

  it("追加して消すと、元の文字列に戻る", () => {
    const { text, id } = addNode(SHOCKWAVE, registry, "shape.circle");
    expect(removeNode(text, registry, id)).toBe(SHOCKWAVE);
    const gif = addNode(SHOCKWAVE, registry, "output.gif", { values: { in: "fade" } });
    expect(removeNode(gif.text, registry, gif.id)).toBe(SHOCKWAVE);
  });

  it("ない種類、使えない名前、使われている名前、定義にないキーは拒否する", () => {
    expectEditError(() => addNode(SHOCKWAVE, registry, "shape.nonexistent"), "E_EDIT_TARGET");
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

  it("追加する、消す。追加して消すと元に戻る", () => {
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
    // color に範囲を追加すると、label の前に入る（type、value、min、max、label の順）。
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

describe("部品（SPEC 2.6）のあるグラフの params", () => {
  // 部品 glowing は、グラフの params と同じ名前の調整値（soft）を持つ。中の $soft は、部品の調整値。中の $reach は、グラフの params。
  const LIT = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8 },
  "params": {
    "reach": { "type": "number", "value": 0.3, "label": "半径" },
    "soft": 2
  },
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
        "bright": { "type": "color.opacity", "in": "blur", "opacity": "min($reach * 2 * $amount, 1)" }
      },
      "out": "bright"
    }
  },
  "nodes": {
    "dot": { "type": "shape.circle", "radius": "$reach" },
    "lit": { "type": "part.glowing", "in": "dot", "soft": "$soft" },
    "out": { "type": "output.spritesheet", "in": "lit" }
  }
}
`;

  it("名前を変えると、部品の中のノードの参照も変わる。部品が同じ名前の調整値を持つなら、その部品の中は変えない", () => {
    expect(errorsOf(LIT)).toEqual([]);
    const renamed = renameGraphParam(LIT, "reach", "radius");
    expect(changedLines(LIT, renamed)).toEqual([
      '    "radius": { "type": "number", "value": 0.3, "label": "半径" },',
      '        "bright": { "type": "color.opacity", "in": "blur", "opacity": "min($radius * 2 * $amount, 1)" }',
      '    "dot": { "type": "shape.circle", "radius": "$radius" },',
    ]);
    expect(errorsOf(renamed)).toEqual([]);
    expect(renameGraphParam(renamed, "radius", "reach")).toBe(LIT);

    // 部品の中の $soft は、部品の調整値。グラフの soft の名前を変えても、変えない。使う側のノードに書いた "$soft" は、グラフの params なので、変える。
    const other = renameGraphParam(LIT, "soft", "blurry");
    expect(changedLines(LIT, other)).toEqual(['    "blurry": 2', '    "lit": { "type": "part.glowing", "in": "dot", "soft": "$blurry" },']);
    expect(errorsOf(other)).toEqual([]);
  });

  it("部品の中で使っている名前を、その部品の調整値と同じ名前には変えられない（参照の意味が変わる）", () => {
    expectEditError(() => renameGraphParam(LIT, "reach", "amount"), "E_EDIT_NAME");
    // 部品の中で使っていない名前なら、部品の調整値と同じ名前にできる（部品の中からは、部品の調整値が見える。SPEC 2.6）。
    const unused = LIT.replace('"min($reach * 2 * $amount, 1)"', '"$amount"');
    expect(errorsOf(renameGraphParam(unused, "reach", "amount"))).toEqual([]);
  });

  it("参照を今の値に置き換えてから消すと、部品の中の参照も値になり、同じ値のグラフになる", () => {
    const before = validateText(LIT, registry).graph!;
    const inlined = removeGraphParam(inlineGraphParam(LIT, "reach"), "reach");
    expect(changedLines(LIT, inlined)).toEqual([
      '        "bright": { "type": "color.opacity", "in": "blur", "opacity": "min(0.3 * 2 * $amount, 1)" }',
      '    "dot": { "type": "shape.circle", "radius": 0.3 },',
    ]);
    expect(errorsOf(inlined)).toEqual([]);
    const after = validateText(inlined, registry).graph!;
    expect(after.nodes["lit.bright"]!.params).toEqual(before.nodes["lit.bright"]!.params);
    expect(after.nodes.dot!.params).toEqual(before.nodes.dot!.params);

    // グラフの soft を消す。部品の中の $soft（部品の調整値）は、そのまま。
    const both = removeGraphParam(inlineGraphParam(inlined, "soft"), "soft");
    expect(both).not.toContain('"reach"');
    expect(both).toContain('"lit": { "type": "part.glowing", "in": "dot", "soft": 2 },');
    expect(both).toContain('"radiusPx": "$soft * 2"');
    expect(errorsOf(both)).toEqual([]);
    expect(validateText(both, registry).graph!.nodes["lit.blur"]!.params).toEqual(before.nodes["lit.blur"]!.params);
    // params がなくなったファイルに追加すると、parts の前に作る（version、description、canvas、params、parts、nodes、layout の順）。
    const again = addGraphParam(both, "speed", 2);
    expect(again.indexOf('"params"')).toBeGreaterThan(again.indexOf('"canvas"'));
    expect(again.indexOf('"params"')).toBeLessThan(again.indexOf('"parts"'));
    expect(errorsOf(again)).toEqual([]);
  });
});

describe("部品の中と、部品そのものを書き換える（SPEC 14.5）", () => {
  // examples/parts.fx.json と同じ内容（core のテストは、ファイルを読まない）。
  const PARTS = `{
  "version": 1,
  "description": "まわりを回る 3 つの光の玉。同じ玉を、回り始める位置と大きさを変えて、3 回使う。ループ素材。parts（部品）の例",
  "canvas": { "size": [128, 128], "frames": 24, "fps": 24, "loop": true },
  "params": {
    "color": { "type": "color", "value": "#6fd0ff", "label": "色" },
    "reach": { "type": "number", "value": 0.3, "min": 0.15, "max": 0.36, "label": "回る半径" },
    "flat": { "type": "number", "value": 0.45, "min": 0.2, "max": 1, "label": "輪のつぶし（見下ろす角度）" },
    "tail": { "type": "number", "value": 0.22, "min": 0, "max": 0.4, "label": "尾の長さ" }
  },
  "parts": {
    "orb": {
      "label": "回る玉",
      "comment": "だ円の上を 1 周する玉と、そのまわりの輪。奥（上）へ回ると、小さくなる",
      "params": {
        "phase": { "type": "number", "value": 0, "min": 0, "max": 1, "label": "回り始める位置" },
        "size": { "type": "number", "value": 0.05, "min": 0.02, "max": 0.08, "label": "玉の大きさ" }
      },
      "nodes": {
        "ball": {
          "type": "shape.circle",
          "center": ["0.5 + $reach * cos(TAU * (t + $phase))", "0.5 + $reach * $flat * sin(TAU * (t + $phase))"],
          "radius": "$size * (0.8 + 0.2 * sin(TAU * (t + $phase)))",
          "softness": "radius * 0.5"
        },
        "halo": {
          "type": "shape.ring",
          "center": ["0.5 + $reach * cos(TAU * (t + $phase))", "0.5 + $reach * $flat * sin(TAU * (t + $phase))"],
          "radius": "$size * 1.7 * (0.8 + 0.2 * sin(TAU * (t + $phase)))",
          "width": "$size * 0.25",
          "softness": "width"
        },
        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": 0.55 },
        "body": { "type": "composite.layers", "in1": "haloDim", "in2": "ball", "mode": "max" }
      },
      "out": "body"
    }
  },
  "nodes": {
    "orbA": { "type": "part.orb" },
    "orbB": { "type": "part.orb", "phase": 0.333, "size": 0.04 },
    "orbC": { "type": "part.orb", "phase": 0.667, "size": 0.03 },
    "orbs": { "type": "composite.layers", "in1": "orbA", "in2": "orbB", "in3": "orbC", "mode": "max" },
    "tails": { "type": "filter.trail", "in": "orbs", "length": "$tail", "mode": "max", "comment": "玉の通った跡が、尾になる" },
    "tint": { "type": "color.ramp", "in": "tails", "stops": [[0, "#00000000"], [0.15, "darken($color, 0.55)"], [0.5, "$color"], [1, "lighten($color, 0.9)"]] },
    "aura": { "type": "filter.glow", "in": "tint", "radiusPx": 4, "strength": 0.8, "color": "$color", "mode": "behind" },
    "out": { "type": "output.spritesheet", "in": "aura" }
  }
}
`;
  // 入力のある部品。部品の調整値 soft は、グラフの params と同じ名前。
  const GLOW = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8 },
  "params": {
    "reach": { "type": "number", "value": 0.3, "label": "半径" },
    "soft": 2
  },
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
        "bright": { "type": "color.opacity", "in": "blur", "opacity": "min($reach * 2 * $amount, 1)" }
      },
      "out": "bright"
    }
  },
  "nodes": {
    "dot": { "type": "shape.circle", "radius": "$reach" },
    "pre": { "type": "filter.blur", "in": "dot", "radiusPx": 1 },
    "lit": { "type": "part.glowing", "in": "pre", "soft": "$soft" },
    "out": { "type": "output.spritesheet", "in": "lit" }
  }
}
`;
  const orb = { part: "orb" };
  /** ふつうのノード定義に、そのファイルの部品を追加した一覧（部品を使っているノードを扱う操作に渡す）。 */
  const withParts = (source: string): Map<string, NodeDef> => new Map([...registry, ...[...validateText(source, registry).parts.values()].map((def): [string, NodeDef] => [def.type, def])]);
  /** あるノードの、全フレームでの値。2 つのグラフで、同じ絵になるかを比べる。 */
  const valuesOf = (source: string, id: string): unknown[] => {
    const graph = validateText(source, registry).graph!;
    return Array.from({ length: graph.canvas.frames }, (_, frame) => resolveParams(graph.nodes[id]!, timeAt(frame, graph.canvas)));
  };

  it("見本は、検証を通る", () => {
    expect(errorsOf(PARTS)).toEqual([]);
    expect(errorsOf(GLOW)).toEqual([]);
    expect(partUses(PARTS, "orb")).toEqual(["orbA", "orbB", "orbC"]);
    expect(partUses(GLOW, "glowing")).toEqual(["lit"]);
  });

  it("部品の中のノードの値と、つなぎを変える。変わるのは、その行だけ。グラフのノードは、見ない", () => {
    const dimmed = setNodeValue(PARTS, registry, "haloDim", "opacity", 0.8, orb);
    expect(changedLines(PARTS, dimmed)).toEqual(['        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": 0.8 },']);
    expect(setNodeValue(dimmed, registry, "haloDim", "opacity", 0.55, orb)).toBe(PARTS);
    // グラフには、haloDim というノードはない。部品の中には、orbs というノードはない。
    expectEditError(() => setNodeValue(PARTS, registry, "haloDim", "opacity", 0.8), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue(PARTS, registry, "orbs", "mode", "add", orb), "E_EDIT_TARGET");
    expectEditError(() => setNodeValue(PARTS, registry, "ball", "radius", 0.1, { part: "nothing" }), "E_EDIT_TARGET");

    const wired = connectInput(PARTS, registry, "body", "in3", "halo", orb);
    expect(changedLines(PARTS, wired)).toEqual(['        "body": { "type": "composite.layers", "in1": "haloDim", "in2": "ball", "in3": "halo", "mode": "max" }']);
    expect(connectInput(wired, registry, "body", "in3", null, orb)).toBe(PARTS);
    expectEditError(() => connectInput(PARTS, registry, "haloDim", "in", "body", orb), "E_EDIT_CYCLE");
    // グラフのノードには、つなげない（部品の入力を通す。SPEC 2.6）。
    expectEditError(() => connectInput(PARTS, registry, "haloDim", "in", "orbs", orb), "E_EDIT_TARGET");
    // 部品の入力の名前は、つなぐ元になる。
    expect(changedLines(GLOW, connectInput(GLOW, registry, "bright", "in", "in", { part: "glowing" }))).toEqual([
      '        "bright": { "type": "color.opacity", "in": "in", "opacity": "min($reach * 2 * $amount, 1)" }',
    ]);
  });

  it("部品の中に、ノードを追加する、消す、名前を変える。追加して消すと、元の文字列に戻る", () => {
    const added = addNode(PARTS, registry, "filter.blur", {}, orb);
    expect(added.id).toBe("blur");
    expect(changedLines(PARTS, added.text)).toEqual(['        "body": { "type": "composite.layers", "in1": "haloDim", "in2": "ball", "mode": "max" },', '        "blur": { "type": "filter.blur" }']);
    expect(removeNode(added.text, registry, "blur", orb)).toBe(PARTS);
    // 部品の中に、出力ノードと自分自身の部品は置けない。部品の入力と同じ名前のノードも、置けない。
    expectEditError(() => addNode(PARTS, registry, "output.spritesheet", {}, orb), "E_EDIT_TARGET");
    expectEditError(() => addNode(PARTS, withParts(PARTS), "part.orb", {}, orb), "E_EDIT_CYCLE");
    expectEditError(() => addNode(GLOW, registry, "filter.blur", { id: "in" }, { part: "glowing" }), "E_EDIT_NAME");
    // ID は、部品の中のノードと、部品の入力を避けて作る（グラフのノードの ID は、関係ない）。
    expect(addNode(GLOW, registry, "filter.blur", {}, { part: "glowing" }).id).toBe("blur2");
    expect(addNode(PARTS, registry, "composite.layers", {}, orb).id).toBe("layers");

    // 消すと、そのノードにつないでいた入力も外れる。
    expect(changedLines(PARTS, removeNode(PARTS, registry, "halo", orb))).toEqual(['        "haloDim": { "type": "color.opacity", "opacity": 0.55 },']);

    // 名前を変えると、つないでいる箇所と、部品の出力（out）も変わる。
    const renamed = renameNode(PARTS, registry, "body", "whole", orb);
    expect(changedLines(PARTS, renamed)).toEqual(['        "whole": { "type": "composite.layers", "in1": "haloDim", "in2": "ball", "mode": "max" }', '      "out": "whole"']);
    expect(errorsOf(renamed)).toEqual([]);
    expect(renameNode(renamed, registry, "whole", "body", orb)).toBe(PARTS);
    expect(changedLines(PARTS, renameNode(PARTS, registry, "halo", "shine", orb)).map((line) => line.trim().split(":")[0])).toEqual(['"shine"', '"haloDim"']);
    expectEditError(() => renameNode(PARTS, registry, "halo", "ball", orb), "E_EDIT_NAME");
    expectEditError(() => renameNode(GLOW, registry, "blur", "in", { part: "glowing" }), "E_EDIT_NAME");
    // グラフのノードと同じ名前は、付けられる（展開した後の ID は、<ノード ID>.<中の ID>）。
    expect(errorsOf(renameNode(PARTS, registry, "halo", "orbs", orb))).toEqual([]);
  });

  it("部品の中のノードの ID に、別のノードを指す、部品の出力の名前を使わない（E_PART になるため）", () => {
    const halo = { part: "halo" };
    const source = `{
  "version": 1,
  "canvas": { "size": [32, 32], "frames": 2 },
  "parts": {
    "halo": {
      "inputs": ["src"],
      "nodes": {
        "glow": { "type": "filter.glow", "in": "src" },
        "disc": { "type": "shape.circle" },
        "soft": { "type": "filter.blur", "in": "disc" }
      },
      "outputs": { "ring": "soft", "blur": "disc", "glow": "glow", "glow2": "soft" }
    }
  },
  "nodes": {
    "dot": { "type": "shape.circle" },
    "aura": { "type": "part.halo", "src": "dot" },
    "both": { "type": "composite.layers", "in1": "aura.ring", "in2": "aura.glow", "in3": "aura.blur", "in4": "aura.glow2" },
    "out": { "type": "output.spritesheet", "in": "both" }
  }
}
`;
    expect(errorsOf(source)).toEqual([]);

    // 自動で作る ID は、出力の名前を避ける。
    const added = addNode(source, registry, "shape.ring", {}, halo);
    expect(added.id).toBe("ring2");
    expect(errorsOf(added.text)).toEqual([]);
    const inserted = insertNodeOnEdge(source, registry, "soft", "in", "filter.blur", halo);
    expect(inserted.id).toBe("blur2");
    expect(errorsOf(inserted.text)).toEqual([]);
    const copied = duplicateNodes(source, registry, ["glow"], halo);
    expect(copied.ids).toEqual(["glow3"]);
    expect(errorsOf(copied.text)).toEqual([]);
    const pasted = pasteNodes(source, registry, [{ id: "ring", raw: { type: "filter.blur", in: "src" } }], halo);
    expect(pasted.ids).toEqual(["ring2"]);
    expect(pasted.text).toContain('"ring2": { "type": "filter.blur", "in": "src" }');
    expect(errorsOf(pasted.text)).toEqual([]);

    // 人が書いた ID は、エラーにする。
    expectEditError(() => addNode(source, registry, "shape.ring", { id: "ring" }, halo), "E_EDIT_NAME");
    expectEditError(() => renameNode(source, registry, "disc", "ring", halo), "E_EDIT_NAME");

    // 出力の名前は、つなぐ元にはならない。部品の入力の名前は、これまでどおり、つなぐ元になる。
    expectEditError(() => connectInput(source, registry, "soft", "in", "ring", halo), "E_EDIT_TARGET");
    expect(connectInput(source, registry, "soft", "in", "src", halo)).toContain('"soft": { "type": "filter.blur", "in": "src" }');
    // 貼り付けるノードが、出力の名前につないでいても、つながない。
    expect(pasteNodes(source, registry, [{ id: "fresh", raw: { type: "filter.blur", in: "ring" } }], halo).text).toContain('"fresh": { "type": "filter.blur" }');

    // 出力の名前と、指すノードの ID が同じなら使える。消したノードを、同じ ID で追加し直せる。
    const removed = removeNode(source, registry, "glow", halo);
    expect(addNode(removed, registry, "filter.glow", { values: { in: "src" } }, halo).id).toBe("glow");
    // グラフのノードの ID は、部品の出力の名前と関係ない。
    expect(addNode(source, registry, "shape.ring").id).toBe("ring");
  });

  it("部品の中のノードの位置は、部品の layout に書く。グラフの layout は、変えない", () => {
    const placed = setLayout(PARTS, { ball: [10.4, 20], body: [300, 40] }, orb);
    expect(changedLines(PARTS, placed)).toEqual(['      "out": "body",', '      "layout": {', '        "ball": [10, 20],', '        "body": [300, 40]', "      }"]);
    expect(errorsOf(placed)).toEqual([]);
    expect(placed).not.toMatch(/^  "layout"/m);
    // 名前を変える、消すと、位置のキーも変わる、消える。全部消えると、layout ごと消える。
    expect(renameNode(placed, registry, "ball", "dot", orb)).toContain('        "dot": [10, 20],');
    const one = removeNode(placed, registry, "ball", orb);
    expect(one).toContain('      "layout": {\n        "body": [300, 40]\n      }');
    expect(clearLayout(placed, orb)).toBe(PARTS);
    expect(setLayout(setLayout(PARTS, { orbA: [5, 5] }), { ball: [1, 2] }, orb)).toContain('  "layout": {\n    "orbA": [5, 5]\n  }');
  });

  it("部品の調整値を、追加する、既定値と設定を変える、消す。追加して消すと、元の文字列に戻る", () => {
    const added = addPartParam(PARTS, "orb", "ringGain", { type: "number", value: 0.5, min: 0, max: 1, label: "輪の濃さ" });
    expect(changedLines(PARTS, added)).toEqual([
      '        "size": { "type": "number", "value": 0.05, "min": 0.02, "max": 0.08, "label": "玉の大きさ" },',
      '        "ringGain": { "type": "number", "value": 0.5, "min": 0, "max": 1, "label": "輪の濃さ" }',
    ]);
    expect(removePartParam(added, "orb", "ringGain")).toBe(PARTS);
    // 使えない名前。すでにある、部品の入力と同じ、type と comment、中のノードが使っているグラフの params と同じ。
    expectEditError(() => addPartParam(PARTS, "orb", "phase", 1), "E_EDIT_NAME");
    expectEditError(() => addPartParam(GLOW, "glowing", "in", 1), "E_EDIT_NAME");
    expectEditError(() => addPartParam(PARTS, "orb", "type", 1), "E_EDIT_NAME");
    expectEditError(() => addPartParam(PARTS, "orb", "reach", 1), "E_EDIT_NAME");
    // 中のノードが使っていない、グラフの params と同じ名前は、付けられる。
    expect(errorsOf(addPartParam(PARTS, "orb", "tail", 0.1))).toEqual([]);

    expect(changedLines(PARTS, setPartParamValue(PARTS, "orb", "size", 0.06))).toEqual(['        "size": { "type": "number", "value": 0.06, "min": 0.02, "max": 0.08, "label": "玉の大きさ" }']);
    expect(changedLines(PARTS, setPartParamMeta(PARTS, "orb", "size", { min: 0.01, max: 0.08, label: "大きさ" }))).toEqual(['        "size": { "type": "number", "value": 0.05, "min": 0.01, "max": 0.08, "label": "大きさ" }']);
    expectEditError(() => setPartParamValue(PARTS, "orb", "nothing", 1), "E_EDIT_TARGET");

    // params のない部品に追加すると、nodes の前に作る。最後の 1 つを消すと、params ごと消える。
    const bare = removePartParam(removePartParam(PARTS, "orb", "phase"), "orb", "size");
    expect(bare).not.toContain('"phase"');
    expect(bare).toContain('"comment": "だ円の上を 1 周する玉と、そのまわりの輪。奥（上）へ回ると、小さくなる",\n      "nodes": {');
    expect(errorsOf(bare)).toEqual([]);
    const again = addPartParam(bare, "orb", "phase", 0.25);
    expect(again).toContain('      "params": {\n        "phase": 0.25\n      },\n      "nodes": {');
    expect(removePartParam(again, "orb", "phase")).toBe(bare);
  });

  it("部品の調整値を消すと、中の参照は既定値になり、使っているノードのキーも消える。絵は、既定値で使用箇所では変わらない", () => {
    const removed = removePartParam(PARTS, "orb", "size");
    expect(removed).toContain('"radius": "0.05 * (0.8 + 0.2 * sin(TAU * (t + $phase)))"');
    expect(removed).toContain('"width": "0.05 * 0.25"');
    expect(removed).toContain('    "orbA": { "type": "part.orb" },\n    "orbB": { "type": "part.orb", "phase": 0.333 },\n    "orbC": { "type": "part.orb", "phase": 0.667 },');
    expect(errorsOf(removed)).toEqual([]);
    // orbA は、既定値（0.05）で使っていた。
    for (const id of ["orbA.ball", "orbA.halo"]) expect(valuesOf(removed, id)).toEqual(valuesOf(PARTS, id));
  });

  it("部品の調整値の名前を変えると、中の参照と、使っているノードのキーも変わる。変えて戻すと、元の文字列に戻る", () => {
    const renamed = renamePartParam(PARTS, "orb", "phase", "start");
    expect(renamed).toContain('        "start": { "type": "number", "value": 0, "min": 0, "max": 1, "label": "回り始める位置" },');
    expect(renamed).toContain('"radius": "$size * (0.8 + 0.2 * sin(TAU * (t + $start)))"');
    expect(renamed).toContain('    "orbB": { "type": "part.orb", "start": 0.333, "size": 0.04 },');
    expect(renamed).not.toContain("$phase");
    // 変わるのは、調整値の行、中の 2 ノードの center と radius の行、使っている 2 ノード（orbA は、書いていない）。
    expect(changedLines(PARTS, renamed)).toHaveLength(7);
    expect(errorsOf(renamed)).toEqual([]);
    expect(renamePartParam(renamed, "orb", "start", "phase")).toBe(PARTS);
    for (const id of ["orbB.ball", "orbC.halo"]) expect(valuesOf(renamed, id)).toEqual(valuesOf(PARTS, id));
    // 中のノードが使っている、グラフの params と同じ名前には、できない（参照の意味が変わる）。
    expectEditError(() => renamePartParam(PARTS, "orb", "phase", "reach"), "E_EDIT_NAME");
    expectEditError(() => renamePartParam(PARTS, "orb", "phase", "size"), "E_EDIT_NAME");
    expectEditError(() => renamePartParam(PARTS, "orb", "nothing", "x"), "E_EDIT_TARGET");
  });

  it("部品の入力を、追加する、名前を変える、消す。追加して消すと、元の文字列に戻る", () => {
    // 入力のない部品に追加すると、inputs を作る。
    const first = addPartInput(PARTS, "orb", "in");
    expect(changedLines(PARTS, first)).toEqual(['      "inputs": ["in"],']);
    expect(first).toContain('奥（上）へ回ると、小さくなる",\n      "inputs": ["in"],\n      "params": {');
    expect(removePartInput(first, registry, "orb", "in")).toBe(PARTS);
    // 入力のある部品に追加すると、並びの最後に追加する。
    const second = addPartInput(GLOW, "glowing", "mask");
    expect(changedLines(GLOW, second)).toEqual(['      "inputs": ["in", "mask"],']);
    expect(removePartInput(second, registry, "glowing", "mask")).toBe(GLOW);
    for (const name of ["in", "blur", "soft", "comment", "Mask"]) expectEditError(() => addPartInput(GLOW, "glowing", name), "E_EDIT_NAME");

    // 名前を変えると、中のつなぎと、使っているノードのキーも変わる。
    const renamed = renamePartInput(GLOW, registry, "glowing", "in", "src");
    expect(changedLines(GLOW, renamed)).toEqual([
      '      "inputs": ["src"],',
      '        "blur": { "type": "filter.blur", "in": "src", "radiusPx": "$soft * 2" },',
      '    "lit": { "type": "part.glowing", "src": "pre", "soft": "$soft" },',
    ]);
    expect(errorsOf(renamed)).toEqual([]);
    expect(renamePartInput(renamed, registry, "glowing", "src", "in")).toBe(GLOW);
    expectEditError(() => renamePartInput(GLOW, registry, "glowing", "in", "bright"), "E_EDIT_NAME");

    // 消すと、中のつなぎが外れ、使っているノードのキーも消える。最後の 1 つなら、inputs ごと消える。
    const removed = removePartInput(GLOW, registry, "glowing", "in");
    expect(removed).not.toContain('"inputs"');
    expect(changedLines(GLOW, removed)).toEqual(['        "blur": { "type": "filter.blur", "radiusPx": "$soft * 2" },', '    "lit": { "type": "part.glowing", "soft": "$soft" },']);
    expectEditError(() => removePartInput(GLOW, registry, "glowing", "mask"), "E_EDIT_TARGET");
  });

  it("部品のラベル、コメント、出力にするノードを変える。使われていない部品を消す", () => {
    expect(changedLines(PARTS, setPartMeta(PARTS, "orb", "label", "玉"))).toEqual(['      "label": "玉",']);
    const bare = setPartMeta(PARTS, "orb", "comment", undefined);
    expect(bare.split("\n")).toHaveLength(PARTS.split("\n").length - 1);
    // 追加する位置は、label の次。
    expect(setPartMeta(bare, "orb", "comment", "だ円の上を 1 周する玉と、そのまわりの輪。奥（上）へ回ると、小さくなる")).toBe(PARTS);

    expect(changedLines(PARTS, setPartOut(PARTS, "orb", "ball"))).toEqual(['      "out": "ball"']);
    expectEditError(() => setPartOut(PARTS, "orb", "orbs"), "E_EDIT_TARGET");

    // 使われている間は、消せない。
    expectEditError(() => removePart(PARTS, "orb"), "E_EDIT_TARGET");
    let unused = PARTS;
    for (const id of ["orbA", "orbB", "orbC"]) unused = removeNode(unused, withParts(unused), id);
    const gone = removePart(unused, "orb");
    expect(gone).not.toContain('"parts"');
    expect(gone).toContain('"label": "尾の長さ" }\n  },\n  "nodes": {');
    expectEditError(() => removePart(gone, "orb"), "E_EDIT_TARGET");
    // 部品が 2 つあれば、消した部品だけが消える。
    const two = createPart(SHOCKWAVE, registry, ["ring"], "a").text;
    const both = createPart(two, withParts(two), ["noise"], "b").text;
    let rest = removeNode(both, withParts(both), "b");
    rest = removePart(rest, "b");
    expect(Object.keys((JSON.parse(rest) as { parts: object }).parts)).toEqual(["a"]);
  });

  it("選んだノードを部品にする。中の値は、書き方のまま移す。選んだ位置には、部品を使うノードが 1 つ入る", () => {
    expect(partPlan(SHOCKWAVE, registry, ["ring", "noise", "warp"])).toEqual({ inputs: [], out: "warp" });
    const made = createPart(SHOCKWAVE, registry, ["ring", "noise", "warp"], "wave", "波");
    expect(made.id).toBe("wave");
    expect(made.text).toContain(`  "parts": {
    "wave": {
      "label": "波",
      "nodes": {
        "ring": { "type": "shape.ring", "radius": { "from": 0.05, "to": 0.36, "ease": "outCubic" }, "width": { "from": 0.08, "to": 0.01 }, "softness": 0.02 },
        "noise": { "type": "noise.fbm", "scale": 6, "seed": 42 },
        "warp": { "type": "distort.displace", "in": "ring", "map": "noise", "amount": 0.03 }
      },
      "out": "warp"
    }
  },
  "nodes": {
    "wave":  { "type": "part.wave" },
    "tint":  { "type": "color.ramp", "in": "wave", "stops": ["#00000000", "$color", "#ffffff"] },`);
    expect(errorsOf(made.text)).toEqual([]);
    // 絵は、変わらない。
    for (const id of ["ring", "noise", "warp"]) expect(valuesOf(made.text, `wave.${id}`)).toEqual(valuesOf(SHOCKWAVE, id));
    expect(validateText(made.text, registry).graph!.nodes["wave.warp"]!.inputs).toEqual({ in: "wave.ring", map: "wave.noise" });
    // 触っていないノードの行は、1 バイトも変わらない（tint は、つなぎ先だけが変わる）。
    for (const id of ["glow", "fade", "out"]) expect(made.text).toContain(SHOCKWAVE.split("\n").find((line) => line.includes(`"${id}":`))!);
  });

  it("部品にするとき、外のノードへのつなぎは、部品の入力になる。位置は、部品の layout へ移す", () => {
    expect(partPlan(SHOCKWAVE, registry, ["tint", "glow"])).toEqual({ inputs: [{ name: "warp", source: "warp" }], out: "glow" });
    const placed = setLayout(SHOCKWAVE, { ring: [10, 20], tint: [400, 40], glow: [600, 40], fade: [800, 40] });
    const made = createPart(placed, registry, ["tint", "glow"], "shine");
    expect(made.text).toContain(`    "shine": {
      "inputs": ["warp"],
      "nodes": {
        "tint": { "type": "color.ramp", "in": "warp", "stops": ["#00000000", "$color", "#ffffff"] },
        "glow": { "type": "filter.glow", "in": "tint", "radiusPx": 6, "strength": "$power" }
      },
      "out": "glow",
      "layout": {
        "tint": [400, 40],
        "glow": [600, 40]
      }
    }`);
    // 部品を使うノードは、出力にしたノード（glow）の場所に入る。キーの後ろの空白は、元のまま。
    expect(made.text).toContain('    "shine":  { "type": "part.shine", "warp": "warp" },\n    "fade":  { "type": "color.opacity", "in": "shine",');
    // グラフの layout。部品を使うノードは、出力にしたノードの位置を引き継ぐ。
    expect((JSON.parse(made.text) as { layout: object }).layout).toEqual({ ring: [10, 20], fade: [800, 40], shine: [600, 40] });
    expect(errorsOf(made.text)).toEqual([]);
    for (const id of ["tint", "glow"]) expect(valuesOf(made.text, `shine.${id}`)).toEqual(valuesOf(SHOCKWAVE, id));

    // 部品を使うノードの ID は、部品の名前。残っているノードと重複すれば、数字を追加する。選んだノードの ID は、使える。
    expect(createPart(SHOCKWAVE, registry, ["tint", "glow"], "fade").id).toBe("fade2");
    expect(createPart(SHOCKWAVE, registry, ["tint", "glow"], "tint").id).toBe("tint");
    expect(errorsOf(createPart(SHOCKWAVE, registry, ["tint", "glow"], "tint").text)).toEqual([]);
    expect(errorsOf(createPart(SHOCKWAVE, registry, ["tint", "glow"], "glow").text)).toEqual([]);
    // 部品があるファイルでは、parts の最後に追加する。
    const second = createPart(PARTS, withParts(PARTS), ["tails", "tint"], "streak");
    expect(Object.keys((JSON.parse(second.text) as { parts: object }).parts)).toEqual(["orb", "streak"]);
    expect(errorsOf(second.text)).toEqual([]);
  });

  it("部品にできないときは、理由を返す", () => {
    const reason = (ids: string[], source = SHOCKWAVE): string => {
      try {
        partPlan(source, withParts(source), ids);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    expect(reason(["ring", "noise"])).toBe("外へつながるノードが 2 つあります（ring、noise）。部品の出力は 1 つです。1 つにまとまる位置まで選んでください。");
    expect(reason(["fade", "out"])).toBe("出力ノード（out）は、部品に入れられません。出力ノードを外して、選び直してください。");
    expect(reason(["orbA", "orbs"], PARTS)).toBe("部品を使っているノード（orbA）は、部品に入れられません。部品の中に、部品は置けません。");
    // どこにもつながっていないノードが 2 つ。
    const loose = addNode(addNode(SHOCKWAVE, registry, "shape.circle").text, registry, "shape.rect").text;
    expect(reason(["circle", "rect"], loose)).toBe("どこにもつながれていないノードが 2 つあります（circle、rect）。部品の出力は 1 つです。1 つにまとまる位置まで選んでください。");
    expectEditError(() => partPlan(SHOCKWAVE, registry, ["nothing"]), "E_EDIT_TARGET");
    expectEditError(() => createPart(SHOCKWAVE, registry, ["ring"], "Wave"), "E_EDIT_NAME");
    expectEditError(() => createPart(PARTS, withParts(PARTS), ["tails"], "orb"), "E_EDIT_NAME");
  });

  it("部品を解く。中のノードが、<ノード ID>_<中の ID> の名前で、グラフに出る。部品の調整値は、そのノードの値に置き換わる", () => {
    const solved = dissolvePart(PARTS, withParts(PARTS), "orbB");
    expect(solved.ids).toEqual(["orbB_ball", "orbB_halo", "orbB_haloDim", "orbB_body"]);
    expect(solved.text).toContain(`    "orbA": { "type": "part.orb" },
    "orbB_ball": {
      "type": "shape.circle",`.split("\n").slice(0, 1).join("\n"));
    expect(solved.text).toContain('"radius": "0.04 * (0.8 + 0.2 * sin(TAU * (t + 0.333)))"');
    expect(solved.text).toContain('"center": ["0.5 + $reach * cos(TAU * (t + 0.333))", "0.5 + $reach * $flat * sin(TAU * (t + 0.333))"]');
    expect(solved.text).toContain('    "orbB_haloDim": { "type": "color.opacity", "in": "orbB_halo", "opacity": 0.55 },');
    expect(solved.text).toContain('    "orbB_body": { "type": "composite.layers", "in1": "orbB_haloDim", "in2": "orbB_ball", "mode": "max" },');
    expect(solved.text).toContain('"in1": "orbA", "in2": "orbB_body", "in3": "orbC"');
    expect(errorsOf(solved.text)).toEqual([]);
    // ほかの箇所と、部品そのものは、変わらない。絵も、変わらない。
    expect(partUses(solved.text, "orb")).toEqual(["orbA", "orbC"]);
    expect(solved.text.slice(0, solved.text.indexOf('  "nodes": {\n    "orbA"'))).toBe(PARTS.slice(0, PARTS.indexOf('  "nodes": {\n    "orbA"')));
    for (const id of ["ball", "halo", "haloDim", "body"]) expect(valuesOf(solved.text, `orbB_${id}`)).toEqual(valuesOf(PARTS, `orbB.${id}`));
    // 既定値で使用箇所を解くと、既定値に置き換わる。
    expect(dissolvePart(PARTS, withParts(PARTS), "orbA").text).toContain('"radius": "0.05 * (0.8 + 0.2 * sin(TAU * (t + 0)))"');
    // 位置は、書かない。解くノードの位置は、消える。
    const placed = setLayout(PARTS, { orbB: [10, 20], orbs: [300, 40] });
    expect((JSON.parse(dissolvePart(placed, withParts(placed), "orbB").text) as { layout: object }).layout).toEqual({ orbs: [300, 40] });
    expectEditError(() => dissolvePart(PARTS, withParts(PARTS), "orbs"), "E_EDIT_TARGET");
  });

  it("部品を解くとき、入力へのつなぎは、つないでいたノードに替わる。式で書いた値は、かっこで囲んで入れる", () => {
    const solved = dissolvePart(GLOW, withParts(GLOW), "lit");
    expect(changedLines(GLOW, solved.text)).toEqual([
      // 部品の調整値 soft には、グラフの "$soft" を書いていた。amount は、既定値（1）。
      '    "lit_blur": { "type": "filter.blur", "in": "pre", "radiusPx": "$soft * 2" },',
      '    "lit_bright": { "type": "color.opacity", "in": "lit_blur", "opacity": "min($reach * 2 * 1, 1)" },',
      '    "out": { "type": "output.spritesheet", "in": "lit_bright" }',
    ]);
    expect(errorsOf(solved.text)).toEqual([]);
    expect(valuesOf(solved.text, "lit_blur")).toEqual(valuesOf(GLOW, "lit.blur"));
    expect(valuesOf(solved.text, "lit_bright")).toEqual(valuesOf(GLOW, "lit.bright"));

    // 式で書いた値。
    const expr = setNodeValue(GLOW, withParts(GLOW), "lit", "soft", "$soft + 1");
    const viaExpr = dissolvePart(expr, withParts(expr), "lit");
    expect(viaExpr.text).toContain('"radiusPx": "($soft + 1) * 2"');
    expect(valuesOf(viaExpr.text, "lit_blur")).toEqual(valuesOf(expr, "lit.blur"));
    // "$名前" だけの値は、値そのものになる。
    const whole = GLOW.replace('"radiusPx": "$soft * 2"', '"radiusPx": "$soft"');
    expect(dissolvePart(whole, withParts(whole), "lit").text).toContain('"lit_blur": { "type": "filter.blur", "in": "pre", "radiusPx": "$soft" }');
    expect(dissolvePart(setNodeValue(whole, withParts(whole), "lit", "soft", 3), withParts(whole), "lit").text).toContain('"radiusPx": 3 }');
    // つないでいなかった入力は、キーごと消える。すでにある ID は、避ける。
    const open = connectInput(GLOW, withParts(GLOW), "lit", "in", null);
    expect(dissolvePart(open, withParts(open), "lit").text).toContain('    "lit_blur": { "type": "filter.blur", "radiusPx": "$soft * 2" },');
    const taken = renameNode(GLOW, withParts(GLOW), "pre", "lit_blur");
    expect(dissolvePart(taken, withParts(taken), "lit").ids).toEqual(["lit_blur2", "lit_bright"]);
  });
});

describe("patchValue（値の中の、変わった箇所だけを置き換える）", () => {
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
  it("canvas の値を変える、追加する、消す", () => {
    const frames = setCanvasValue(SHOCKWAVE, "frames", 24);
    expect(changedLines(SHOCKWAVE, frames)).toEqual(['  "canvas": { "size": [128, 128], "frames": 24, "fps": 24, "loop": false },']);
    const noFps = setCanvasValue(SHOCKWAVE, "fps", undefined);
    expect(noFps).toContain('"canvas": { "size": [128, 128], "frames": 16, "loop": false }');
    expect(setCanvasValue(noFps, "fps", 24)).toBe(SHOCKWAVE);
    expectEditError(() => setCanvasValue(SHOCKWAVE, "width", 64), "E_EDIT_TARGET");
  });

  it("description を変える、消す、追加する", () => {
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

describe("canvas.anchor の書き換え", () => {
  it("anchor を追加・変更・削除でき、他の行を変えない", () => {
    const added = setCanvasValue(SHOCKWAVE, "anchor", [0.5, 0.85]);
    expect(changedLines(SHOCKWAVE, added)).toEqual(['  "canvas": { "size": [128, 128], "frames": 16, "fps": 24, "loop": false, "anchor": [0.5, 0.85] },']);
    expect(errorsOf(added)).toEqual([]);
    const removed = setCanvasValue(added, "anchor", undefined);
    expect(removed).toBe(SHOCKWAVE);
  });
});

describe("ノードの複製・線の間への挿入・別ファイル部品の取り込み（Wave 7）", () => {
  it("duplicateNodes: 単一ノードの複製は他行を変えず、レイアウトがあればずらして配置する", () => {
    const withLayout = setLayout(SHOCKWAVE, { glow: [400, 120] });
    const { text, ids } = duplicateNodes(withLayout, registry, ["glow"]);
    expect(ids).toEqual(["glow2"]);
    expect(errorsOf(text)).toEqual([]);
    const parsed = JSON.parse(text) as { nodes: Record<string, { in: string; radiusPx: number }>; layout: Record<string, [number, number]> };
    expect(parsed.nodes.glow2).toEqual(parsed.nodes.glow);
    expect(parsed.layout.glow2).toEqual([432, 152]);
    // 出力ノードは複製できない。
    expect(() => duplicateNodes(SHOCKWAVE, registry, ["out"])).toThrow(EditError);
  });

  it("duplicateNodes: 複数ノードの複製は内部配線を複製先どうしに張り替え、外部入力は維持する", () => {
    const { text, ids } = duplicateNodes(SHOCKWAVE, registry, ["tint", "glow"]);
    expect(ids).toEqual(["tint2", "glow2"]);
    expect(errorsOf(text)).toEqual([]);
    const parsed = JSON.parse(text) as { nodes: Record<string, { in?: string }> };
    // tint2 の上流（選択外の warp）はそのまま。glow2 の上流（選択内の tint）は tint2 に張り替わる。
    expect(parsed.nodes.tint2!.in).toBe("warp");
    expect(parsed.nodes.glow2!.in).toBe("tint2");
    // 元の fade は元の glow につながったまま。
    expect(parsed.nodes.fade!.in).toBe("glow");
  });

  it("insertNodeOnEdge: 既存の線の間にノードを 1 つ挟み、接続元→新ノード→接続先に張り替える", () => {
    const withLayout = setLayout(SHOCKWAVE, { tint: [200, 100], glow: [400, 200] });
    const { text, id } = insertNodeOnEdge(withLayout, registry, "glow", "in", "color.hsv");
    expect(id).toBe("hsv");
    expect(errorsOf(text)).toEqual([]);
    const parsed = JSON.parse(text) as { nodes: Record<string, { type: string; in?: string }>; layout: Record<string, [number, number]> };
    expect(parsed.nodes.hsv).toEqual({ type: "color.hsv", in: "tint" });
    expect(parsed.nodes.glow!.in).toBe("hsv");
    expect(parsed.layout.hsv).toEqual([300, 150]);
    // 入力を持たないノードや出力ノードは挟めない。
    expect(() => insertNodeOnEdge(SHOCKWAVE, registry, "glow", "in", "shape.circle")).toThrow(EditError);
    expect(() => insertNodeOnEdge(SHOCKWAVE, registry, "glow", "in", "output.gif")).toThrow(EditError);
  });

  it("importPart: 別ファイルの parts を書式を保って取り込み、別名・上書き制御ができる", () => {
    const source = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "parts": {
    "badge": {
      "label": "光る丸",
      "params": { "r": 0.2 },
      "nodes": {
        "dot": { "type": "shape.circle", "radius": "$r" }
      },
      "out": "dot"
    }
  },
  "nodes": {
    "a": { "type": "part.badge" },
    "out": { "type": "output.spritesheet", "in": "a" }
  }
}`;
    const first = importPart(SHOCKWAVE, source, "badge");
    expect(first.name).toBe("badge");
    expect(errorsOf(first.text)).toEqual([]);
    const parsed = JSON.parse(first.text) as { parts: Record<string, { label: string; out: string }> };
    expect(parsed.parts.badge).toMatchObject({ label: "光る丸", out: "dot" });

    // 同名は既定で拒否。--as または overwrite で解決できる。
    expect(() => importPart(first.text, source, "badge")).toThrow(EditError);
    const aliased = importPart(first.text, source, "badge", { as: "badgeCopy" });
    expect(aliased.name).toBe("badgeCopy");
    expect(errorsOf(aliased.text)).toEqual([]);

    const updatedSource = source.replace("光る丸", "光る丸 v2");
    const overwritten = importPart(first.text, updatedSource, "badge", { overwrite: true });
    expect((JSON.parse(overwritten.text) as { parts: { badge: { label: string } } }).parts.badge.label).toBe("光る丸 v2");
  });

  it("Wave 11: setEvents・setVariant/removeVariant・setGroup/removeGroup・disabled の CST 編集が書式を保ち検証を通る", () => {
    // events 追加・ソート・削除。
    const withEvents = setEvents(SHOCKWAVE, [
      { frame: 8, name: "fade" },
      { frame: 3, name: "hit", comment: "着弾" },
    ]);
    expect(errorsOf(withEvents)).toEqual([]);
    expect((JSON.parse(withEvents) as { events: unknown[] }).events).toEqual([
      { frame: 3, name: "hit", comment: "着弾" },
      { frame: 8, name: "fade" },
    ]);
    const clearedEvents = setEvents(withEvents, []);
    expect("events" in (JSON.parse(clearedEvents) as object)).toBe(false);

    // variants 追加・更新・削除。
    const withVar = setVariant(SHOCKWAVE, "ice", { color: "#45d4ff", power: 1.5 });
    expect(errorsOf(withVar)).toEqual([]);
    expect((JSON.parse(withVar) as { variants: Record<string, unknown> }).variants).toEqual({ ice: { color: "#45d4ff", power: 1.5 } });
    const removedVar = removeVariant(withVar, "ice");
    expect("variants" in (JSON.parse(removedVar) as object)).toBe(false);

    // groups 追加・削除。
    const withGroup = setGroup(SHOCKWAVE, "core", { label: "中心部", color: "#4f8cff", nodes: ["ring", "warp"] });
    expect(errorsOf(withGroup)).toEqual([]);
    expect((JSON.parse(withGroup) as { groups: Record<string, unknown> }).groups).toEqual({
      core: { label: "中心部", color: "#4f8cff", nodes: ["ring", "warp"] },
    });
    const removedGroup = removeGroup(withGroup, "core");
    expect("groups" in (JSON.parse(removedGroup) as object)).toBe(false);

    // disabled 設定・解除。
    const muted = setNodeValue(SHOCKWAVE, registry, "glow", "disabled", true);
    expect(errorsOf(muted)).toEqual([]);
    expect((JSON.parse(muted) as { nodes: { glow: { disabled?: boolean } } }).nodes.glow.disabled).toBe(true);
    const unmuted = setNodeValue(muted, registry, "glow", "disabled", undefined);
    expect("disabled" in (JSON.parse(unmuted) as { nodes: { glow: object } }).nodes.glow).toBe(false);
  });

  it("Wave 12: setClips・setFrameDurations・pasteNodes・cleanGraphCst の CST 編集", () => {
    const withClips = setClips(SHOCKWAVE, [
      { name: "intro", from: 0, to: 3 },
      { name: "loop", from: 4, to: 11, loop: true },
    ]);
    expect(errorsOf(withClips)).toEqual([]);
    expect((JSON.parse(withClips) as { clips: unknown[] }).clips).toEqual([
      { name: "intro", from: 0, to: 3 },
      { name: "loop", from: 4, to: 11, loop: true },
    ]);
    expect("clips" in (JSON.parse(setClips(withClips, [])) as object)).toBe(false);

    const durs = Array.from({ length: 16 }, (_, i) => (i === 2 ? 2 : 1));
    const withDurs = setFrameDurations(SHOCKWAVE, durs);
    expect(errorsOf(withDurs)).toEqual([]);
    expect((JSON.parse(withDurs) as { canvas: { frameDurations: number[] } }).canvas.frameDurations[2]).toBe(2);
    expect("frameDurations" in (JSON.parse(setFrameDurations(withDurs, undefined)) as { canvas: object }).canvas).toBe(false);

    // pasteNodes: クロスファイル相当の貼り付け（内部配線再接続＋ID衝突回避＋出力ノード除外）。
    const pasted = pasteNodes(SHOCKWAVE, registry, [
      { id: "tint", raw: { type: "color.fill", in: "ring", color: "#ff00ff" }, position: [100, 100] },
      { id: "glow", raw: { type: "filter.glow", in: "tint", radiusPx: 8 }, position: [300, 100] },
      { id: "out", raw: { type: "output.spritesheet", in: "glow" } },
    ]);
    expect(pasted.ids).toEqual(["tint2", "glow2"]);
    const pastedJson = JSON.parse(pasted.text) as { nodes: Record<string, { in?: string }>; layout: Record<string, [number, number]> };
    expect(pastedJson.nodes.tint2?.in).toBe("ring");
    expect(pastedJson.nodes.glow2?.in).toBe("tint2");
    expect(pastedJson.layout.tint2).toEqual([136, 136]);

    // cleanGraphCst: 未接続ノード・未使用 param・孤立 layout/groups を安全に掃除。
    const dirty = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "params": {
    "usedColor": "#ff8800",
    "unusedParam": 0.5
  },
  "nodes": {
    "c": { "type": "shape.circle" },
    "orphan": { "type": "shape.rect" },
    "tint": { "type": "color.fill", "in": "c", "color": "$usedColor" },
    "out": { "type": "output.spritesheet", "in": "tint" }
  },
  "groups": {
    "g1": { "label": "孤立", "nodes": ["orphan", "ghost"] }
  },
  "layout": {
    "c": [0, 0],
    "ghost": [50, 50]
  }
}`;
    const cleaned = cleanGraphCst(dirty, registry, {
      removeNodes: ["orphan"],
      removeParams: ["unusedParam"],
      pruneLayout: true,
      pruneGroups: true,
    });
    expect(cleaned.removedNodes).toEqual(["orphan"]);
    expect(cleaned.removedParams).toEqual(["unusedParam"]);
    expect(cleaned.removedLayout).toContain("ghost");
    expect(cleaned.prunedGroups).toEqual(["g1"]);
    expect(errorsOf(cleaned.text)).toEqual([]);
  });

  it("Wave 12 回帰: pasteNodes（部品スコープの入力ポート保持・part.* / 未知型除外）と cleanGraphCst（variants 掃除）", () => {
    const withPart = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "parts": {
    "aura": {
      "label": "オーラ",
      "inputs": ["src"],
      "nodes": {
        "g": { "type": "filter.glow", "in": "src", "radiusPx": 6 }
      },
      "out": "g"
    }
  },
  "nodes": {
    "c": { "type": "shape.circle" },
    "a": { "type": "part.aura", "src": "c" },
    "out": { "type": "output.spritesheet", "in": "a" }
  }
}`;
    // 部品内貼り付け: part.* と未知型は除外され、部品の入力ポート "src" への配線は保持される。
    const pastedInPart = pasteNodes(
      withPart,
      registry,
      [
        { id: "g", raw: { type: "filter.glow", in: "src", radiusPx: 10 } },
        { id: "nested", raw: { type: "part.aura", src: "src" } },
        { id: "unknown", raw: { type: "nonexistent.node" } },
      ],
      { part: "aura" },
    );
    expect(pastedInPart.ids).toEqual(["g2"]);
    const parsedPart = JSON.parse(pastedInPart.text) as { parts: { aura: { nodes: Record<string, { in?: string }> } } };
    expect(parsedPart.parts.aura.nodes.g2?.in).toBe("src");
    expect(errorsOf(pastedInPart.text)).toEqual([]);

    // cleanGraphCst: 未使用パラメータ削除時に variants 側の参照も掃除し、空になったバリアントも消す。
    const withVariants = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "params": {
    "usedColor": "#ff8800",
    "unusedScale": 1.0
  },
  "variants": {
    "onlyUnused": { "unusedScale": 2.0 },
    "mixed": { "usedColor": "#00ccff", "unusedScale": 1.5 }
  },
  "nodes": {
    "c": { "type": "shape.circle" },
    "fill": { "type": "color.fill", "in": "c", "color": "$usedColor" },
    "out": { "type": "output.spritesheet", "in": "fill" }
  }
}`;
    const cleaned = cleanGraphCst(withVariants, registry, { removeParams: ["unusedScale"] });
    expect(errorsOf(cleaned.text)).toEqual([]);
    const parsedClean = JSON.parse(cleaned.text) as { variants: Record<string, Record<string, unknown>> };
    expect(parsedClean.variants).toEqual({ mixed: { usedColor: "#00ccff" } });
  });

  it("Wave 14: recolorGraphText / replaceHexAcrossGraph / proposeQuickFixes / composeGraphs / parametrizeGraph", () => {
    // 1. recolorGraphText（テーマ切替とバリアント追記）
    const icePalette = RECOLOR_THEMES.ice!;
    const recolored = recolorGraphText(SHOCKWAVE, registry, icePalette);
    expect(recolored.changes.length).toBeGreaterThan(0);
    expect(errorsOf(recolored.text)).toEqual([]);
    const asVariant = recolorGraphText(SHOCKWAVE, registry, icePalette, "ice");
    expect(errorsOf(asVariant.text)).toEqual([]);
    expect((JSON.parse(asVariant.text) as { variants: Record<string, unknown> }).variants.ice).toBeDefined();

    // 2. replaceHexAcrossGraph（グラフ全体の色一括置換）
    const replaced = replaceHexAcrossGraph(SHOCKWAVE, registry, "#ffb347", "#22ccff");
    expect(replaced.changes.length).toBeGreaterThan(0);
    expect(replaced.text).toContain("#22ccff");
    expect(errorsOf(replaced.text)).toEqual([]);

    // 3. proposeQuickFixes & applyQuickFixes（警告ワンクリック自動修正）
    const clippedGraph = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8, "fps": 16, "loop": false },
  "nodes": {
    "disc": { "type": "shape.circle", "center": [0.5, 0.5], "radius": 0.48 },
    "fill": { "type": "color.fill", "in": "disc", "color": "#ffffff" },
    "out": { "type": "output.spritesheet", "in": "fill" }
  }
}`;
    const proposals = proposeQuickFixes(clippedGraph, registry, ["W_CLIPPED", "W_BLOWN_OUT", "W_ENDS_VISIBLE"]);
    expect(proposals.map((p) => p.code)).toEqual(["W_CLIPPED", "W_BLOWN_OUT", "W_ENDS_VISIBLE"]);
    const fixed = applyQuickFixes(clippedGraph, registry, ["W_CLIPPED", "W_BLOWN_OUT", "W_ENDS_VISIBLE"]);
    expect(fixed.applied).toHaveLength(3);
    expect(errorsOf(fixed.text)).toEqual([]);
    const parsedFixed = JSON.parse(fixed.text) as { nodes: Record<string, { type: string; radius?: number }> };
    expect(parsedFixed.nodes.disc!.radius!).toBeLessThan(0.45);
    expect(Object.values(parsedFixed.nodes).some((n) => n.type === "color.tonemap")).toBe(true);
    expect(Object.values(parsedFixed.nodes).some((n) => n.type === "color.opacity")).toBe(true);

    // 4. composeGraphs（複数グラフを遅延・合成モード付きで安全合成）
    const gA = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8, "fps": 20, "loop": false },
  "params": { "color": { "type": "color", "value": "#ff6600" } },
  "events": [{ "frame": 2, "name": "hit_a" }],
  "nodes": {
    "c": { "type": "shape.circle", "radius": { "from": 0.05, "to": 0.3 } },
    "f": { "type": "color.fill", "in": "c", "color": "$color" },
    "out": { "type": "output.spritesheet", "in": "f" }
  }
}`;
    const gB = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8, "fps": 20, "loop": false },
  "params": { "color": { "type": "color", "value": "#33bbff" } },
  "events": [{ "frame": 1, "name": "hit_b" }],
  "nodes": {
    "c": { "type": "shape.ring", "radius": { "from": 0.1, "to": 0.35 } },
    "f": { "type": "color.fill", "in": "c", "color": "$color" },
    "out": { "type": "output.spritesheet", "in": "f" }
  }
}`;
    const composed = composeGraphs(
      [
        { name: "flash", text: gA, delay: 0 },
        { name: "ring", text: gB, delay: 4 },
      ],
      registry,
      { mode: "add" },
    );
    expect(errorsOf(composed.text)).toEqual([]);
    expect(composed.frames).toBe(12);
    const parsedComp = JSON.parse(composed.text) as {
      params: Record<string, unknown>;
      events: { frame: number; name: string }[];
      nodes: Record<string, { type: string }>;
    };
    expect(Object.keys(parsedComp.params).length).toBe(2);
    expect(parsedComp.events).toEqual([
      { frame: 2, name: "hit_a" },
      { frame: 5, name: "hit_b" },
    ]);
    expect(Object.values(parsedComp.nodes).some((n) => n.type === "composite.layers" || n.type === "composite.blend")).toBe(true);

    // 5. parametrizeGraph（直書きの色・数値・シードを params へ昇格）
    const hardcoded = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 8 },
  "nodes": {
    "n": { "type": "noise.fbm", "scale": 4, "seed": 7 },
    "c": { "type": "shape.circle", "radius": 0.3 },
    "fill": { "type": "color.fill", "in": "c", "color": "#ff5500" },
    "out": { "type": "output.spritesheet", "in": "fill" }
  }
}`;
    const promoted = parametrizeGraph(hardcoded, registry);
    expect(promoted.promoted.length).toBeGreaterThanOrEqual(2);
    expect(errorsOf(promoted.text)).toEqual([]);
    expect(promoted.text).toContain('"$');
    const parsedProm = JSON.parse(promoted.text) as { params: Record<string, unknown> };
    expect(Object.keys(parsedProm.params).length).toBe(promoted.promoted.length);
  });

  it("Wave 15: generateEvolveCandidates の決定性・範囲拘束と promoteNodeParamToGraphParam の単発 $param 昇格", () => {
    // 1. collectMutableParams & generateEvolveCandidates
    const root = JSON.parse(SHOCKWAVE) as Record<string, unknown>;
    const specs = collectMutableParams(root as never);
    expect(specs.map((s) => s.name)).toEqual(["color", "power"]);
    const candA = generateEvolveCandidates(root as never, { count: 6, mutate: 0.35, seed: 3 });
    const candB = generateEvolveCandidates(root as never, { count: 6, mutate: 0.35, seed: 3 });
    expect(candA).toHaveLength(6);
    expect(candA).toEqual(candB);
    for (const c of candA) {
      expect(typeof c.overrides.color).toBe("string");
      expect(String(c.overrides.color)).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
      const pw = c.overrides.power as number;
      expect(pw).toBeGreaterThanOrEqual(0);
      expect(pw).toBeLessThanOrEqual(3);
    }
    const candDifferentSeed = generateEvolveCandidates(root as never, { count: 6, mutate: 0.35, seed: 4 });
    expect(candDifferentSeed).not.toEqual(candA);

    // 2. promoteNodeParamToGraphParam（直書き number / int / color / vec2 / bool を params へ昇格）
    const pNum = promoteNodeParamToGraphParam(SHOCKWAVE, registry, "ring", "softness");
    expect(pNum.paramName).toBe("softness");
    expect(pNum.value).toBe(0.02);
    expect(errorsOf(pNum.text)).toEqual([]);
    const parsedNum = JSON.parse(pNum.text) as { params: Record<string, { value: unknown }>; nodes: { ring: { softness: string } } };
    expect(parsedNum.params.softness?.value).toBe(0.02);
    expect(parsedNum.nodes.ring.softness).toBe("$softness");

    // 既に同名 param がある場合は nodeId_paramName に衝突回避する。
    const pSeed = promoteNodeParamToGraphParam(pNum.text, registry, "noise", "seed");
    expect(pSeed.paramName).toBe("seed");
    expect(errorsOf(pSeed.text)).toEqual([]);

    // 非定数（式や $param 参照やトゥイーン）は昇格を拒否する。
    expect(() => promoteNodeParamToGraphParam(SHOCKWAVE, registry, "ring", "radius")).toThrow();
    expect(() => promoteNodeParamToGraphParam(pNum.text, registry, "ring", "softness")).toThrow();

    // 部品内ノードの昇格では、部品の params と同名になってシャドーイングしないよう回避する。
    const pPart = promoteNodeParamToGraphParam(
      `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 4 },
  "parts": {
    "orb": {
      "params": { "radius": 0.2 },
      "nodes": {
        "dot": { "type": "shape.circle", "radius": 0.15 }
      },
      "out": "dot"
    }
  },
  "nodes": {
    "o": { "type": "part.orb" },
    "out": { "type": "output.spritesheet", "in": "o" }
  }
}`,
      registry,
      "dot",
      "radius",
      { part: "orb" },
    );
    expect(pPart.paramName).toBe("dot_radius");
    expect(errorsOf(pPart.text)).toEqual([]);
  });
});

describe("Wave 17: replaceNodeType と mutateStyleGraphText", () => {
  it("replaceNodeType は ID・下流配線・互換入力・同種共通パラメータ・comment/disabled を維持しつつ種別を差し替える", () => {
    const src = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 6 },
  "nodes": {
    "base": { "type": "shape.circle", "center": [0.45, 0.55], "radius": 0.25, "softness": 0.02, "comment": "主形" },
    "fx": { "type": "filter.glow", "in": "base", "radiusPx": 6, "strength": 1.4, "disabled": true },
    "out": { "type": "output.spritesheet", "in": "fx" }
  },
  "layout": {
    "base": [40, 80],
    "fx": [280, 80],
    "out": [520, 80]
  }
}
`;
    // shape.circle -> shape.blob: center / radius / softness / comment と layout・下流接続を維持。
    const swappedShape = replaceNodeType(src, registry, "base", "shape.blob");
    expect(errorsOf(swappedShape)).toEqual([]);
    const parsedShape = JSON.parse(swappedShape) as {
      nodes: { base: Record<string, unknown>; fx: { in: string } };
      layout: Record<string, [number, number]>;
    };
    expect(parsedShape.nodes.base.type).toBe("shape.blob");
    expect(parsedShape.nodes.base.center).toEqual([0.45, 0.55]);
    expect(parsedShape.nodes.base.radius).toBe(0.25);
    expect(parsedShape.nodes.base.softness).toBe(0.02);
    expect(parsedShape.nodes.base.comment).toBe("主形");
    expect(parsedShape.nodes.fx.in).toBe("base");
    expect(parsedShape.layout.base).toEqual([40, 80]);

    // filter.glow -> filter.blur: in と radiusPx と disabled を維持し、非互換 strength はドロップ。
    const swappedFilter = replaceNodeType(swappedShape, registry, "fx", "filter.blur");
    expect(errorsOf(swappedFilter)).toEqual([]);
    const parsedFilter = JSON.parse(swappedFilter) as { nodes: { fx: Record<string, unknown> } };
    expect(parsedFilter.nodes.fx.type).toBe("filter.blur");
    expect(parsedFilter.nodes.fx.in).toBe("base");
    expect(parsedFilter.nodes.fx.radiusPx).toBe(6);
    expect(parsedFilter.nodes.fx.disabled).toBe(true);
    expect(parsedFilter.nodes.fx.strength).toBeUndefined();

    // 出力ノードは差し替えを拒否する。
    expectEditError(() => replaceNodeType(src, registry, "out", "filter.blur"), "E_EDIT_TARGET");
    expectEditError(() => replaceNodeType(src, registry, "base", "output.spritesheet"), "E_EDIT_TARGET");
  });

  it("mutateStyleGraphText は 5 スタイルすべてで検証を通る変換グラフを返し、複数出力をまとめて再配線する", () => {
    const dualOut = `{
  "version": 1,
  "canvas": { "size": [64, 64], "frames": 6 },
  "nodes": {
    "c": { "type": "shape.circle", "radius": 0.25 },
    "col": { "type": "color.fill", "in": "c", "color": "#55c8ff" },
    "out": { "type": "output.spritesheet", "in": "col" },
    "gif": { "type": "output.gif", "in": "col" }
  }
}
`;
    expect(STYLE_PRESET_NAMES).toEqual(["pixel", "anime", "painterly", "holo", "ink"]);
    for (const style of STYLE_PRESET_NAMES) {
      const res = mutateStyleGraphText(dualOut, registry, style);
      expect(errorsOf(res.text), style).toEqual([]);
      expect(res.addedNodes.length, style).toBeGreaterThanOrEqual(2);
      expect(res.rewiredOutputs, style).toEqual(["out", "gif"]);
      const parsed = JSON.parse(res.text) as { nodes: Record<string, { in?: string }> };
      const lastId = res.addedNodes[res.addedNodes.length - 1]!;
      expect(parsed.nodes.out?.in).toBe(lastId);
      expect(parsed.nodes.gif?.in).toBe(lastId);
    }

    // 連続適用しても ID 衝突せず検証を通る。
    const once = mutateStyleGraphText(dualOut, registry, "pixel");
    const twice = mutateStyleGraphText(once.text, registry, "pixel");
    expect(errorsOf(twice.text)).toEqual([]);
    expect(twice.addedNodes[0]).not.toBe(once.addedNodes[0]);
  });
});
