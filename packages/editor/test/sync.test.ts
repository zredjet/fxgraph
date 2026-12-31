import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { registry, type ChangeEvent, type GraphResponse } from "@fxgraph/core";
import { removeNode, setGraphParamValue, setNodeValue } from "@fxgraph/core/edit";
import { addNodeOp, connectOp, descriptionOp, nodeValueOp, paramValueOp, removeOp, removeParamOp } from "../src/model/ops";
import { describeChanges } from "../src/sync/diff";
import { DocumentStore } from "../src/sync/document";
import type { PutResult, Transport } from "../src/sync/transport";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const shockwave = readFileSync(`${root}examples/shockwave.fx.json`, "utf8");

/** サーバーの代わり。ファイルの内容を持ち、書き込みには、元にした内容のハッシュを確認する（SPEC 14.1「サーバー」と同じ規則）。 */
class FakeServer implements Transport {
  text: string | null;
  private version = 1;
  private listener: ((event: ChangeEvent) => void) | null = null;
  /** 書き込みを受けた回数。 */
  puts = 0;
  /** 書き込みを、ここで止める（外部の変更を、書き込みの途中に挟むため）。 */
  gate: Promise<void> | null = null;
  offline = false;

  constructor(text: string | null) {
    this.text = text;
  }

  get revision(): string {
    return `r${this.version}`;
  }

  private file(): GraphResponse | null {
    return this.text === null ? null : { name: "shockwave.fx.json", path: "/tmp/shockwave.fx.json", text: this.text, revision: this.revision, images: {} };
  }

  /** 外部でファイルが変わった。通知も送る。 */
  external(text: string | null): void {
    this.text = text;
    this.version++;
    this.notify();
  }

  notify(): void {
    this.listener?.({ revision: this.text === null ? null : this.revision, imagesRevision: "" });
  }

  async get(): Promise<GraphResponse | null> {
    if (this.offline) throw new Error("offline");
    return this.file();
  }

  async put(text: string, baseRevision: string | null): Promise<PutResult> {
    this.puts++;
    if (this.gate) await this.gate;
    if (this.offline) return { kind: "offline", message: "offline" };
    if (this.text === null || baseRevision !== this.revision) return { kind: "conflict", file: this.file() };
    this.text = text;
    this.version++;
    // サーバーは、自分の書き込みも通知する。通知は、応答より先に届くことがある。
    this.notify();
    return { kind: "ok", revision: this.revision };
  }

  async image(): Promise<never> {
    throw new Error("画像はありません。");
  }

  subscribe(onChange: (event: ChangeEvent) => void): () => void {
    this.listener = onChange;
    this.notify();
    return () => {
      this.listener = null;
    };
  }
}

async function open(text: string | null = shockwave): Promise<{ server: FakeServer; doc: DocumentStore; clock: { now: number } }> {
  const server = new FakeServer(text);
  const clock = { now: 0 };
  const doc = new DocumentStore(server, { now: () => clock.now, retryMs: 5 });
  await doc.start();
  await doc.settled();
  return { server, doc, clock };
}

const radius = (value: number) => nodeValueOp("glow", "radiusPx", "ぼかしの半径", value);

describe("開いているファイルと、その編集", () => {
  it("読み込む。編集すると、すぐに画面の内容が変わり、ファイルへ書き戻す", async () => {
    const { server, doc } = await open();
    expect(doc.getState()).toMatchObject({ phase: "ready", name: "shockwave.fx.json", text: shockwave, editable: true, sync: "synced", canUndo: false });

    doc.edit(radius(9));
    // 書き込みが済む前に、画面の内容は変わっている。
    expect(doc.getState().text).toBe(setNodeValue(shockwave, registry, "glow", "radiusPx", 9));
    expect(doc.getState().sync).toBe("saving");
    await doc.settled();
    expect(server.text).toBe(doc.getState().text);
    expect(doc.getState()).toMatchObject({ sync: "synced", canUndo: true, notices: [] });
    // 自分の書き込みの通知では、読み直さない（通知も出さない）。
    expect(doc.getState().changedNodes).toEqual([]);
  });

  it("続けて動かしたスライダーは、書き込みをまとめ、元に戻すときも 1 回になる", async () => {
    const { server, doc, clock } = await open();
    for (let value = 7; value <= 30; value++) {
      clock.now += 16;
      doc.edit(radius(value));
    }
    await doc.settled();
    expect(server.text).toContain('"radiusPx": 30');
    // 書き込みは 1 つずつ。動かしている間の値は、まとめて送る。
    expect(server.puts).toBeLessThan(6);

    clock.now += 5000;
    doc.edit(paramValueOp("power", "光の強さ", 2));
    await doc.settled();

    doc.undo();
    await doc.settled();
    expect(server.text).toContain('"radiusPx": 30');
    expect(server.text).toContain('"value": 1.0');
    doc.undo();
    await doc.settled();
    // スライダーを動かす前に戻る。元のファイルと、1 バイトも違わない。
    expect(server.text).toBe(shockwave);
    expect(doc.getState()).toMatchObject({ canUndo: false, canRedo: true });

    doc.redo();
    await doc.settled();
    expect(server.text).toContain('"radiusPx": 30');
    doc.redo();
    await doc.settled();
    expect(server.text).toContain('"value": 2');
    expect(doc.getState()).toMatchObject({ canUndo: true, canRedo: false });
  });

  it("外部でファイルが変わったら読み直し、どのノードの何が変わったかを通知する。それより前には戻れない", async () => {
    const { server, doc } = await open();
    doc.edit(paramValueOp("power", "光の強さ", 2));
    await doc.settled();
    expect(doc.getState().canUndo).toBe(true);

    server.external(setNodeValue(server.text!, registry, "glow", "radiusPx", 9));
    await doc.settled();
    const state = doc.getState();
    expect(state.text).toBe(server.text);
    expect(state.notices).toEqual([{ id: expect.any(Number), kind: "external", lines: ["glow のぼかしの半径が 6 から 9 になりました。"] }]);
    expect(state.changedNodes).toEqual(["glow"]);
    expect(state.canUndo).toBe(false);

    // 通知を閉じると、「変更」のマークも消える。
    doc.dismissNotice(state.notices[0]!.id);
    expect(doc.getState()).toMatchObject({ notices: [], changedNodes: [] });
  });

  it("書き込みが競合したら、返ってきた内容に対して、操作をやり直す（外部の変更を上書きしない）", async () => {
    const { server, doc } = await open();
    let release = (): void => undefined;
    server.gate = new Promise((done) => (release = done));
    doc.edit(radius(9));
    // 書き込みの途中で、Claude が別の部分を変えた。
    server.text = setGraphParamValue(shockwave, "color", "#2060ff");
    server.external(server.text);
    server.gate = null;
    release();
    await doc.settled();

    // 両方の変更が入っている。
    expect(server.text).toContain('"value": "#2060ff"');
    expect(server.text).toContain('"radiusPx": 9');
    expect(doc.getState().text).toBe(server.text);
    expect(doc.getState().notices.map((notice) => notice.kind)).toEqual(["external"]);
    expect(doc.getState().sync).toBe("synced");
  });

  it("やり直せなかった操作は捨てて、書き込めなかったことと、その理由を通知する", async () => {
    const { server, doc } = await open();
    let release = (): void => undefined;
    server.gate = new Promise((done) => (release = done));
    doc.edit(radius(9));
    // 書き込みの途中で、Claude が glow を消した。
    const withoutGlow = removeNode(shockwave, registry, "glow");
    server.external(withoutGlow);
    server.gate = null;
    release();
    await doc.settled();

    expect(server.text).toBe(withoutGlow);
    expect(doc.getState().text).toBe(withoutGlow);
    const conflict = doc.getState().notices.find((notice) => notice.kind === "conflict")!;
    expect(conflict.lines.join("")).toBe("同じときに、ファイルが外部で変更されました。glow がなくなったため、ぼかしの半径の変更は取り消しました。");
  });

  it("ファイルを JSON として読めない間は、直前に読めた内容を出したまま、編集を止める。直ったら読み直す", async () => {
    const { server, doc } = await open();
    server.external(shockwave.replace('"version": 1,', '"version": 1,,'));
    await doc.settled();
    expect(doc.getState()).toMatchObject({ phase: "ready", broken: { line: 2, column: 16 }, editable: false, text: shockwave });

    // 編集はできない。
    doc.edit(radius(9));
    expect(doc.getState().text).toBe(shockwave);
    expect(server.puts).toBe(0);

    const fixed = setNodeValue(shockwave, registry, "glow", "radiusPx", 12);
    server.external(fixed);
    await doc.settled();
    expect(doc.getState()).toMatchObject({ broken: null, editable: true, text: fixed });
    expect(doc.getState().notices[0]).toMatchObject({ kind: "external", lines: ["glow のぼかしの半径が 6 から 12 になりました。"] });
  });

  it("ファイルがなくなったら通知し、戻ったら読み直す。はじめからなければ、ないと分かる", async () => {
    const { server, doc } = await open();
    server.external(null);
    await doc.settled();
    expect(doc.getState()).toMatchObject({ phase: "missing", editable: false, text: shockwave });
    server.external(shockwave);
    await doc.settled();
    expect(doc.getState()).toMatchObject({ phase: "ready", editable: true });

    const none = await open(null);
    expect(none.doc.getState()).toMatchObject({ phase: "missing", text: "", editable: false });
  });

  it("サーバーに届かない間は、操作を捨てずに持っておき、届くようになったら書き込む", async () => {
    const { server, doc } = await open();
    server.offline = true;
    doc.edit(radius(9));
    await new Promise((done) => setTimeout(done, 20));
    expect(doc.getState().sync).toBe("offline");
    expect(doc.getState().text).toContain('"radiusPx": 9');
    expect(server.text).toBe(shockwave);

    server.offline = false;
    await new Promise((done) => setTimeout(done, 30));
    await doc.settled();
    expect(server.text).toContain('"radiusPx": 9');
    expect(doc.getState().sync).toBe("synced");
  });

  it("できない操作は、例外になり、何も変えない", async () => {
    const { server, doc } = await open();
    expect(() => doc.edit(nodeValueOp("nothing", "radiusPx", "ぼかしの半径", 9))).toThrow();
    expect(doc.getState()).toMatchObject({ text: shockwave, canUndo: false, sync: "synced" });
    expect(server.puts).toBe(0);
  });

  it("ノードを追加する、調整値を消す、を 1 回の操作として書く", async () => {
    const { server, doc } = await open();
    const { op, id } = addNodeOp(doc.getState().text, "filter.blur");
    expect(id).toBe("blur");
    doc.edit(op);
    doc.edit(removeParamOp("power"));
    await doc.settled();
    expect(server.text).toContain('    "blur": { "type": "filter.blur" },');
    // 調整値を消すと、使用箇所は、今の値になる。
    expect(server.text).toContain('"strength": 1 }');
    expect(server.text).not.toContain("power");
    doc.undo();
    doc.undo();
    await doc.settled();
    expect(server.text).toBe(shockwave);
  });

  it("外部の変更が届くと変更前スナップショットを保持し、編集または通知を閉じると消える（Wave 7）", async () => {
    const { server, doc } = await open();
    expect(doc.getState().beforeExternalText).toBeNull();
    const modified = setNodeValue(shockwave, registry, "glow", "radiusPx", 12);
    server.external(modified);
    await doc.settled();
    expect(doc.getState().text).toBe(modified);
    expect(doc.getState().beforeExternalText).toBe(shockwave);

    // 外部変更の通知を閉じるとスナップショットも消える。
    const noticeId = doc.getState().notices.find((n) => n.kind === "external")!.id;
    doc.dismissNotice(noticeId);
    expect(doc.getState().beforeExternalText).toBeNull();

    // もう一度外部変更 → 自分で編集しても消える。
    const modified2 = setNodeValue(modified, registry, "glow", "radiusPx", 16);
    server.external(modified2);
    await doc.settled();
    expect(doc.getState().beforeExternalText).toBe(modified);
    doc.edit(radius(18));
    expect(doc.getState().beforeExternalText).toBeNull();
    await doc.settled();
  });

  it("Wave 16: undoLabels / redoLabels と jumpHistory で複数段の Undo/Redo を一括ジャンプできる", async () => {
    const { server, doc } = await open();
    doc.edit(nodeValueOp("glow", "radiusPx", "ぼかしの半径", 10));
    doc.edit(nodeValueOp("glow", "strength", "にじみの強さ", 2));
    doc.edit(nodeValueOp("ring", "softness", "ぼかし幅", 0.05));
    await doc.settled();
    expect(doc.getState().undoLabels).toHaveLength(3);
    expect(doc.getState().redoLabels).toEqual([]);
    const afterThree = doc.getState().text;

    // 2 段まとめて戻る → 1 回目の編集直後の状態へ。
    doc.jumpHistory(-2);
    await doc.settled();
    expect(doc.getState().undoLabels).toHaveLength(1);
    expect(doc.getState().redoLabels).toHaveLength(2);
    expect(server.text).toContain('"radiusPx": 10');
    expect(server.text).not.toContain('"softness": 0.05');

    // 2 段まとめてやり直す → 3 回目の編集後へ完全復元。
    doc.jumpHistory(2);
    await doc.settled();
    expect(doc.getState().undoLabels).toHaveLength(3);
    expect(doc.getState().redoLabels).toEqual([]);
    expect(server.text).toBe(afterThree);

    // 3 段まとめて戻る → 元のファイルと 1 バイトも違わない。
    doc.jumpHistory(-3);
    await doc.settled();
    expect(server.text).toBe(shockwave);
    expect(doc.getState().canUndo).toBe(false);
    expect(doc.getState().redoLabels).toHaveLength(3);
  });
});

describe("まとめて行う操作", () => {
  it("ノードと線を、1 回の操作で消す。元に戻すのも 1 回", async () => {
    const { server, doc } = await open();
    // noise と ring を消し、tint への線（warp → tint）も外す。
    doc.edit(removeOp(["ring", "noise"], [{ node: "tint", input: "in" }]));
    await doc.settled();
    const nodes = (JSON.parse(server.text!) as { nodes: Record<string, Record<string, unknown>> }).nodes;
    expect(Object.keys(nodes)).toEqual(["warp", "tint", "glow", "fade", "out"]);
    // 消したノードにつないでいた入力も、外れている。
    expect(nodes.warp).toEqual({ type: "distort.displace", amount: 0.03 });
    expect(nodes.tint).toEqual({ type: "color.ramp", stops: ["#00000000", "$color", "#ffffff"] });
    expect(server.puts).toBe(1);
    doc.undo();
    await doc.settled();
    expect(server.text).toBe(shockwave);
    expect(doc.getState().canUndo).toBe(false);

    // 書き込めなかったときに出す名前。
    expect(removeOp(["glow"]).label).toBe("glow の削除");
    expect(removeOp(["glow", "fade"]).label).toBe("2 個のノードの削除");
    expect(removeOp([], [{ node: "tint", input: "in" }]).label).toBe("配線の変更");
  });

  it("説明を変える、消す", async () => {
    const { server, doc } = await open();
    doc.edit(descriptionOp("広がって消える輪"));
    await doc.settled();
    expect(server.text).toContain('  "description": "広がって消える輪",');
    doc.edit(descriptionOp(undefined));
    await doc.settled();
    expect(server.text).not.toContain("description");
    doc.undo();
    doc.undo();
    await doc.settled();
    expect(server.text).toBe(shockwave);
  });
});

describe("外部の変更を、文にする", () => {
  const change = (edit: (text: string) => string): string[] => describeChanges(shockwave, edit(shockwave)).lines;

  it("ノードの値、つなぎ先、追加と削除", () => {
    expect(change((text) => setNodeValue(text, registry, "glow", "radiusPx", 9))).toEqual(["glow のぼかしの半径が 6 から 9 になりました。"]);
    // 書かれていなかった値は、既定値から変わったものとして書く。
    expect(change((text) => setNodeValue(text, registry, "glow", "mode", "behind"))).toEqual(["glow のにじみの合成方法が add から behind になりました。"]);
    // 短く書けない値（トゥイーンなど）は、変わったことだけを書く。
    expect(change((text) => setNodeValue(text, registry, "ring", "radius", { from: 0.1, to: 0.4 }))).toEqual(["ring の中心線の半径が変わりました。"]);
    expect(change((text) => text.replace('"in": "tint"', '"in": "warp"'))).toEqual(["glow の元の画像（in）のつなぎ先が tint から warp になりました。"]);
    const removed = describeChanges(shockwave, removeNode(shockwave, registry, "noise"));
    expect(removed.lines).toEqual(["warp のずらし量の元になる画像（map）のつなぎ先が noise から なし になりました。", "ノード noise がなくなりました。"]);
    expect(removed.nodes).toEqual(["warp"]);
    const added = describeChanges(shockwave, addNodeOp(shockwave, "filter.blur").op.apply(shockwave));
    expect(added).toEqual({ lines: ["ノード blur が追加されました。"], nodes: ["blur"] });
  });

  it("調整値、キャンバス、説明、位置", () => {
    expect(change((text) => setGraphParamValue(text, "power", 2))).toEqual(["調整値「光の強さ」が 1 から 2 になりました。"]);
    expect(change((text) => text.replace('"max": 3', '"max": 5'))).toEqual(["調整値「光の強さ」の設定が変わりました。"]);
    expect(change((text) => text.replace("[128, 128]", "[256, 128]"))).toEqual(["キャンバスの大きさが 128×128 から 256×128 になりました。"]);
    expect(change((text) => text.replace('"frames": 16', '"frames": 24'))).toEqual(["キャンバスのフレーム数が 16 から 24 になりました。"]);
    expect(change((text) => text.replace("衝撃波", "波"))).toEqual(["説明が変わりました。"]);
    // 内容が同じで、書き方だけが違う。
    expect(change((text) => text.replace('"value": 1.0', '"value": 1'))).toEqual(["書き方だけが変わりました。グラフの内容は同じです。"]);
  });

  it("部品（SPEC 2.6）を使っているノードの値は、部品の調整値の名前で書く。部品の中が変わったら、使っているノードの全部にマークを付ける", () => {
    const parts = readFileSync(`${root}examples/parts.fx.json`, "utf8");
    expect(describeChanges(parts, nodeValueOp("orbB", "size", "玉の大きさ", 0.06).apply(parts))).toEqual({ lines: ["orbB の玉の大きさが 0.04 から 0.06 になりました。"], nodes: ["orbB"] });
    // 書かれていなかった値は、部品の調整値の既定値から変わったものとして書く。
    expect(describeChanges(parts, nodeValueOp("orbA", "phase", "回り始める位置", 0.5).apply(parts)).lines).toEqual(["orbA の回り始める位置が 0 から 0.5 になりました。"]);
    expect(describeChanges(parts, addNodeOp(parts, "part.orb").op.apply(parts))).toEqual({ lines: ["ノード orb が追加されました。"], nodes: ["orb"] });
    // 部品の中。
    expect(describeChanges(parts, parts.replace('"opacity": 0.55', '"opacity": 0.8'))).toEqual({ lines: ["部品「回る玉」の中が変わりました。"], nodes: ["orbA", "orbB", "orbC"] });
    const renamed = parts.replace('"orb": {', '"ball2": {').replaceAll("part.orb", "part.ball2");
    expect(describeChanges(parts, renamed).lines).toEqual([
      "orbA の種類が part.orb から part.ball2 になりました。",
      "orbB の種類が part.orb から part.ball2 になりました。",
      "orbC の種類が part.orb から part.ball2 になりました。",
      "ほかに 2 件の変更があります。",
    ]);
    // 部品の入力のつなぎ先。
    const lit = parts
      .replace('"params": {\n        "phase"', '"inputs": ["in"],\n      "params": {\n        "phase"')
      .replace('"in1": "haloDim"', '"in1": "in", "in3": "haloDim"')
      .replace('"orbB": { "type": "part.orb",', '"orbB": { "type": "part.orb", "in": "orbA",')
      .replace('"orbC": { "type": "part.orb",', '"orbC": { "type": "part.orb", "in": "orbA",')
      .replace('"orbA": { "type": "part.orb" }', '"dot": { "type": "shape.circle" },\n    "orbA": { "type": "part.orb", "in": "dot" }');
    expect(describeChanges(lit, connectOp("orbC", "in", "orbB").apply(lit)).lines).toEqual(["orbC の部品の入力（in）のつなぎ先が orbA から orbB になりました。"]);
  });

  it("変更が多いときは、件数にまとめる", () => {
    let text = shockwave;
    for (const [node, key, value] of [
      ["glow", "radiusPx", 9],
      ["ring", "softness", 0.1],
      ["noise", "scale", 3],
      ["warp", "amount", 0.1],
      ["noise", "seed", 7],
    ] as const) {
      text = setNodeValue(text, registry, node, key, value);
    }
    const { lines, nodes } = describeChanges(shockwave, text);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe("ほかに 2 件の変更があります。");
    expect(nodes.sort()).toEqual(["glow", "noise", "ring", "warp"]);
  });
});
