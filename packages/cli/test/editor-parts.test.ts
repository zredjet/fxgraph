import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registry, traceGuides, validateText } from "@fxgraph/core";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type EditorServer } from "../src/editor/server";
import { REFLECT_MS, centerOf, changedLines, lineOf, shockwave } from "./editor-harness";
import { root, runCli } from "./helpers";

describe("エディタの画面（ヘッドレス Chromium: 部品）", () => {
  let browser: Browser;
  let context: BrowserContext;
  let dir: string;
  let file: string;
  let server: EditorServer;
  let page: Page;
  let external: string[];
  let failures: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  });

  afterAll(async () => {
    try {
      await context?.close();
    } finally {
      await browser?.close();
    }
  });

  async function openEditor(example: string, text = readFileSync(join(root, "examples", example), "utf8"), ref?: string): Promise<void> {
    if (page && !page.isClosed()) await page.close();
    if (server) await server.close();
    file = join(dir, example);
    writeFileSync(file, text);
    const currentServer = await startEditorServer({ file, port: 0, ref });
    server = currentServer;
    page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("request", (outgoing) => {
      if (!outgoing.url().startsWith(currentServer.url)) external.push(outgoing.url());
    });
    page.on("pageerror", (error) => failures.push(error.message));
    await page.goto(currentServer.url, { waitUntil: "domcontentloaded" });
    await page.locator('.fx-app[data-phase="ready"]').waitFor();
    await page.locator(".fx-view__canvas").waitFor();
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fxgraph-editor-"));
    external = [];
    failures = [];
  });

  afterEach(async () => {
    try {
      expect(external).toEqual([]);
      expect(failures).toEqual([]);
    } finally {
      try {
        if (page && !page.isClosed()) await page.close();
      } finally {
        try {
          if (server) await server.close();
        } finally {
          if (dir) rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  });

  const saved = async (): Promise<string> => {
    await page.locator('.fx-app[data-sync="synced"]').waitFor();
    return readFileSync(file, "utf8");
  };
  const preview = (): Promise<string> => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()');
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const guideToggle = (scope: string) => page.locator(scope).getByRole("button", { name: "補助線", exact: true });
  it("部品のあるグラフを開く。部品を使っているノードは、1 つのノードとして出る。部品の調整値を変えると、そのノードの行だけが変わる（SPEC 2.6）", async () => {
    await openEditor("parts.fx.json");
    const original = readFileSync(file, "utf8");

    // 「調整」画面は、今までどおり。部品の中だけで使っている調整値（回る半径）を変えると、絵が変わる。
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    expect(await page.locator(".fx-frame").count()).toBe(24);
    await button("フレーム 5").click();
    const picture = await preview();
    await page.getByLabel("回る半径の値").fill("0.2");
    await page.keyboard.press("Enter");
    let text = await saved();
    expect(changedLines(original, text)).toEqual(['    "reach": { "type": "number", "value": 0.2, "min": 0.15, "max": 0.36, "label": "回る半径" },']);
    expect(await preview()).not.toBe(picture);
    await button("元に戻す").click();
    expect(await saved()).toBe(original);
    expect(await preview()).toBe(picture);

    // 「グラフ」画面。部品を使っているノードは、1 つのノード。種類の行に、部品の名前を出す。中のノードは、出さない。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-node").count()).toBe(8);
    expect(await page.locator(".fx-head__count").first().textContent()).toBe("8 ノード");
    const partNodes = (): Promise<unknown> =>
      page.locator(".fx-node[data-part]").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-node"), node.getAttribute("data-part"), node.querySelector(".fx-node__type")!.textContent]));
    expect(await partNodes()).toEqual([
      ["orbA", "orb", "部品 回る玉"],
      ["orbB", "orb", "部品 回る玉"],
      ["orbC", "orb", "部品 回る玉"],
    ]);
    expect(await page.locator('[data-node="orbs"] .fx-node__type').textContent()).toBe("composite.layers");
    expect(await page.locator('[data-node^="orbB."]').count()).toBe(0);
    // サムネイルは、部品の出力の絵。使うノードごとに、違う絵（玉の位置と大きさが違う）。
    const thumbnail = (id: string): Promise<{ url: string; lit: number }> =>
      page.evaluate(`(() => {
        const canvas = document.querySelector('[data-node="${id}"] canvas');
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let lit = 0;
        for (let index = 0; index < data.length; index += 4) if (data[index] + data[index + 1] + data[index + 2] > 0) lit++;
        return { url: canvas.toDataURL(), lit };
      })()`);
    const thumbnails = { a: await thumbnail("orbA"), b: await thumbnail("orbB"), c: await thumbnail("orbC") };
    expect(thumbnails.a.lit).toBeGreaterThan(0);
    expect(thumbnails.b.lit).toBeGreaterThan(0);
    expect(thumbnails.a.lit).toBeGreaterThan(thumbnails.b.lit);
    expect(new Set([thumbnails.a.url, thumbnails.b.url, thumbnails.c.url]).size).toBe(3);

    // インスペクタ。欄は、部品の調整値（ラベルが、欄の名前）。中を直せないことを、1 行で出す。
    await page.locator('[data-node="orbB"]').click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("orbBpart.orb中を開く");
    expect(await page.locator(".fx-inspector__head .fx-caption").allTextContents()).toEqual(["だ円の上を 1 周する玉と、そのまわりの輪。奥（上）へ回ると、小さくなる。"]);
    // 欄の下に、入れられる値の説明と、使用箇所の数（設計キャンバスの絵のとおり）。
    expect(await page.locator(".fx-part-notes .fx-caption").allTextContents()).toEqual([
      "部品の調整値に入れられるのは、定数、グラフの調整値、時間を使わない式です。動きは、部品の中で付けます。",
      "部品「回る玉」は、3 か所で使われています。",
    ]);
    // カードを 2 枚重ねた形（影で、後ろのカードを描く）。ふつうのノードには、ない。
    const shadow = (id: string): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector('[data-node="${id}"]')).boxShadow`);
    expect((await shadow("orbA")).split("4px 4px").length - 1).toBe(2);
    expect(await shadow("orbs")).toBe("none");
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["phase", "size", "comment"]);
    expect(await page.locator(".fx-inspector__body .fx-field__name label").allTextContents()).toEqual(["回り始める位置", "玉の大きさ", "コメント"]);
    expect(await page.getByLabel("玉の大きさの値").inputValue()).toBe("0.040");
    // 値の種類は、定数、調整値、式。部品の調整値に、アニメーションは書けない。
    await page.locator('[data-field="size"]').getByLabel("値の種類").click();
    const kinds = await page.getByRole("menuitemradio").allTextContents();
    expect(kinds).toHaveLength(3);
    expect(kinds.join(" ")).not.toMatch(/トゥイーン|キー/);
    await page.keyboard.press("Escape");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-parts.png` });

    // 部品の調整値を変える。そのノードの行だけが変わる。そのノードのサムネイルと、プレビューが変わる。
    await page.getByLabel("玉の大きさの値").fill("0.07");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(changedLines(original, text)).toEqual(['    "orbB": { "type": "part.orb", "phase": 0.333, "size": 0.07 },']);
    expect((await thumbnail("orbB")).lit).toBeGreaterThan(thumbnails.b.lit);
    expect((await thumbnail("orbA")).url).toBe(thumbnails.a.url);
    // 値の種類を変えても、書いてあった値を引き継ぐ（部品の既定値 0.05 には戻らない）。式は、計算した値を下に出す。
    await page.locator('[data-field="size"]').getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /^式/ }).click();
    text = await saved();
    expect(lineOf(text, "orbB")).toBe('"orbB": { "type": "part.orb", "phase": 0.333, "size": "0.07" },');
    await page.getByLabel("玉の大きさの式").fill("$reach * 0.2");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "orbB")).toBe('"orbB": { "type": "part.orb", "phase": 0.333, "size": "$reach * 0.2" },');
    expect(await page.locator('[data-field="size"] .fx-value').textContent()).toBe("= 0.06");
    // 部品の調整値は、時間で変わらない。動きの曲線は、出さない。
    expect(await page.locator('[data-field="size"] svg.fx-curve, [data-field="size"] .fx-plot').count()).toBe(0);
    await page.locator('[data-field="size"]').getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /^定数/ }).click();
    text = await saved();
    expect(changedLines(original, text)).toEqual(['    "orbB": { "type": "part.orb", "phase": 0.333, "size": 0.06 },']);
    // 書かれていない値（既定値のまま）を書くと、そのキーが、部品の調整値の順に追加される。
    await page.locator('[data-node="orbA"]').click();
    await page.getByLabel("玉の大きさの値").fill("0.03");
    await page.keyboard.press("Enter");
    await page.getByLabel("回り始める位置の値").fill("0.5");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "orbA")).toBe('"orbA": { "type": "part.orb", "phase": 0.5, "size": 0.03 },');
    expect(changedLines(original, text)).toHaveLength(2);
    // 調整値につなぐ。部品を使っているノードの値には、グラフの調整値を書ける。
    await page.locator('[data-field="size"]').getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /調整値/ }).click();
    await page.getByRole("menuitemradio", { name: /尾の長さ/ }).click();
    text = await saved();
    expect(lineOf(text, "orbA")).toBe('"orbA": { "type": "part.orb", "phase": 0.5, "size": "$tail" },');
    await button("元に戻す").click();
    const edited = await saved();
    expect(runCli("validate", file).stdout).toContain("ok ");

    // 追加する。「ノードを追加」の一覧に、このグラフの部品も出る（非同期読込の共通部品ライブラリ項目は除く）。
    await button("ノードを追加").click();
    expect(await page.locator(".fx-palette__item:not([data-library])").count()).toBe(registry.size + 1);
    await page.getByLabel("ノードの種類を探す").fill("回る玉");
    // 部品の行は、上に部品のラベル、下に種類の名前と、使用箇所の数。
    expect(await page.locator(".fx-palette__item").allTextContents()).toEqual(["回る玉part.orb　3 か所"]);
    await page.locator(".fx-palette__item", { hasText: "part.orb" }).click();
    text = await saved();
    expect(changedLines(edited, text)).toEqual(['    "orb": { "type": "part.orb" },']);
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("orbpart.orb中を開く");
    expect(await page.locator('[data-node="orb"]').getAttribute("data-part")).toBe("orb");
    expect(await page.locator('[data-node="orb"] .fx-node__type').textContent()).toBe("部品 回る玉");
    expect(await page.locator('[data-testid="part-uses"]').textContent()).toBe("部品「回る玉」は、4 か所で使われています。");
    // 入力のない部品なので、追加しただけで描ける。サムネイルが出る。
    expect(await page.locator('[data-node="orb"] .az-badge').count()).toBe(0);
    await expect.poll(async () => (await thumbnail("orb")).lit).toBeGreaterThan(0);

    // つなぐ。追加したノードの出力から、orbs の 4 つ目の入力へ線を引く。
    const from = await centerOf(page.locator('[data-node="orb"] .react-flow__handle.source'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 10, { steps: 4 });
    // 引いている間は、つないでいない入力も 1 つ出る。
    const target = page.locator('[data-node="orbs"] .react-flow__handle.target').nth(3);
    await target.waitFor();
    const to = await centerOf(target);
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    text = await saved();
    expect(lineOf(text, "orbs")).toBe('"orbs": { "type": "composite.layers", "in1": "orbA", "in2": "orbB", "in3": "orbC", "in4": "orb", "mode": "max" },');

    // 名前を変える。つないでいる側も変わる。部品の定義（"orb"）は、変わらない。
    await page.locator('[data-node="orb"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "名前を変える" }).click();
    await page.getByLabel("ノードの名前").fill("orbD");
    await button("変更").click();
    text = await saved();
    expect(text).toContain('    "orbD": { "type": "part.orb" },');
    expect(text).toContain('"in4": "orbD"');
    expect(text).toContain('    "orb": {\n      "label": "回る玉",');

    // 動かす。動かしたノードの位置だけを、layout に書く。
    const box = (await page.locator('[data-node="orbD"]').boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 14);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 60, { steps: 4 });
    await page.mouse.move(box.x + 80, box.y + 110, { steps: 4 });
    await page.mouse.up();
    text = await saved();
    expect(Object.keys((JSON.parse(text) as { layout: object }).layout)).toEqual(["orbD"]);
    expect(runCli("validate", file).stdout).toContain("ok ");

    // 消す。つないでいた入力と、位置も消える。追加する前の内容に戻る。
    await page.locator('[data-node="orbD"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "削除する" }).click();
    expect(await saved()).toBe(edited);
    expect(await page.locator(".fx-node").count()).toBe(8);
  });

  /** 「グラフ」画面の、ノードのサムネイル。lit は、黒でない画素の数。 */
  const thumbnailOf = (id: string): Promise<{ url: string; lit: number }> =>
    page.evaluate(`(() => {
      const canvas = document.querySelector('[data-node="${id}"] canvas');
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let lit = 0;
      for (let index = 0; index < data.length; index += 4) if (data[index] + data[index + 1] + data[index + 2] > 0) lit++;
      return { url: canvas.toDataURL(), lit };
    })()`);
  /** 「グラフ」画面の、小さいプレビューの絵。 */
  const miniPicture = (): Promise<string> => page.evaluate('document.querySelector(".fx-mini__frame canvas").toDataURL()');

  it("部品の中を開く。「グラフ」画面が、部品の中のノードに替わる。絵は、開いた使用箇所の値で出す。部品の中を直すと、部品の定義の行だけが変わる（SPEC 14.5）", async () => {
    await openEditor("parts.fx.json");
    const original = readFileSync(file, "utf8");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="orbB"]').click();
    await button("中を開く").click();
    await page.locator('[data-node="body"] canvas').waitFor();

    // パンくずと、帯。
    expect(await page.locator(".fx-crumbs").textContent()).toBe("グラフ›orbB の中");
    expect(await page.locator(".fx-head .fx-head__count").textContent()).toBe("部品「回る玉」　4 ノード");
    const band = page.locator('[data-testid="part-band"] > span').first();
    expect(await band.textContent()).toBe("この部品は、3 か所で使われています。ここで変更すると、すべての使用箇所に反映されます。絵は、orbB の値で出しています。");
    // 中のノード。作りは、「グラフ」画面と同じ。出力にするノードに、マーク。
    const inner = (): Promise<unknown> => page.locator(".fx-node").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-node"), node.querySelector(".fx-node__type")!.textContent]));
    expect(await inner()).toEqual([
      ["ball", "shape.circle"],
      ["halo", "shape.ring"],
      ["haloDim", "color.opacity"],
      ["body", "composite.layers"],
    ]);
    expect(await page.locator('[data-testid="part-out"]').count()).toBe(1);
    expect(await page.locator('[data-node="body"] [data-testid="part-out"]').textContent()).toBe("出力");
    expect(await page.locator(".react-flow__edge").count()).toBe(3);
    // サムネイルは、開いた使用箇所（orbB）で展開したノードの絵。
    const ballB = await thumbnailOf("ball");
    expect(ballB.lit).toBeGreaterThan(0);
    expect((await thumbnailOf("body")).lit).toBeGreaterThan(ballB.lit);

    // ノードを選んでいないときのインスペクタは、部品の設定。
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("回る玉part.orb");
    expect(await page.locator(".fx-inspector__head .fx-caption").textContent()).toBe("部品の設定。ノードを選ぶと、そのノードの設定に替わります。");
    expect(await page.locator("[data-part-param]").evaluateAll((rows) => rows.map((row) => row.textContent))).toEqual(["回り始める位置$phasenumber　既定 0　範囲 0〜1", "玉の大きさ$sizenumber　既定 0.05　範囲 0.02〜0.08"]);
    expect(await page.locator(".fx-psec__note").textContent()).toBe("入力はありません。追加すると、グラフの左端に、入力のノードが出ます。");
    expect(await page.getByLabel("出力にするノード（out）").inputValue()).toBe("body");
    const uses = page.getByRole("group", { name: "使用箇所" });
    expect(await uses.getByRole("button").allTextContents()).toEqual(["orbA", "orbB", "orbC"]);
    expect(await uses.getByRole("button", { name: "orbB" }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByLabel("ラベル（label）").inputValue()).toBe("回る玉");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-part-inside.png` });

    // 使用箇所を替えると、その値で、絵を出す（orbC は、玉が小さい）。ファイルは、変わらない。
    await uses.getByRole("button", { name: "orbC" }).click();
    await expect.poll(async () => band.textContent()).toBe("この部品は、3 か所で使われています。ここで変更すると、すべての使用箇所に反映されます。絵は、orbC の値で出しています。");
    expect(await page.locator(".fx-crumbs").textContent()).toBe("グラフ›orbC の中");
    await expect.poll(async () => (await thumbnailOf("ball")).lit).toBeLessThan(ballB.lit);
    expect(readFileSync(file, "utf8")).toBe(original);

    // 中のノードを選ぶと、そのノードの設定。値は、開いた使用箇所の値で求める。値を変えると、部品の定義の、その行だけが変わる。
    const before = await miniPicture();
    await page.locator('[data-node="haloDim"]').click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("haloDimcolor.opacity");
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["in", "opacity", "comment"]);
    const opacity = page.locator('[data-field="opacity"]');
    await opacity.getByRole("textbox").fill("0.9");
    await page.keyboard.press("Enter");
    let text = await saved();
    expect(changedLines(original, text)).toEqual(['        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": 0.9 },']);
    // すべての使用箇所に反映される（最終の絵が変わる）。
    await expect.poll(miniPicture).not.toBe(before);

    // 値を調整値につなぐ一覧は、部品の調整値と、グラフの調整値に分かれる。
    await opacity.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /調整値/ }).click();
    const menu = page.getByRole("menu", { name: "つなぐ調整値" });
    expect(await menu.locator(".fx-menu__group").allTextContents()).toEqual(["部品の調整値（使用箇所ごとに、値を変えられる）", "グラフの調整値（どこでも、同じ値）"]);
    expect(await menu.getByRole("menuitemradio").evaluateAll((items) => items.map((item) => item.querySelector(".fx-mono")!.textContent))).toEqual(["$phase", "$size", "$reach", "$flat", "$tail"]);
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["部品に、新しい調整値を作る", "グラフに、新しい調整値を作る"]);
    // 部品に、新しい調整値を作る。今の値が、既定の値になる。使用箇所の絵は、変わらない。
    const dimmed = await miniPicture();
    await menu.getByRole("menuitem", { name: "部品に、新しい調整値を作る" }).click();
    expect(await page.getByLabel("名前").inputValue()).toBe("opacity");
    expect(await page.getByLabel("既定の値").inputValue()).toBe("0.9");
    await page.getByLabel("名前").fill("ringGain");
    await page.getByLabel("ラベル").fill("輪の濃さ");
    await button("追加").click();
    text = await saved();
    expect(text).toContain('        "ringGain": { "type": "number", "value": 0.9, "min": 0, "max": 1, "label": "輪の濃さ" }');
    expect(text).toContain('        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": "$ringGain" },');
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    expect(await miniPicture()).toBe(dimmed);
    // つないである調整値を押すと、部品の設定へ移る。
    await opacity.locator(".fx-chip").click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("回る玉part.orb");
    expect(await page.locator("[data-part-param]").count()).toBe(3);

    // 部品の調整値の、名前、既定の値、範囲を変える。中の参照も変わる。
    await button("輪の濃さの操作").click();
    await page.getByRole("menuitem", { name: "名前、ラベル、既定の値、範囲を変える" }).click();
    await page.getByLabel("名前").fill("gain");
    await page.getByLabel("既定の値").fill("0.5");
    await button("変更").click();
    text = await saved();
    expect(text).toContain('        "gain": { "type": "number", "value": 0.5, "min": 0, "max": 1, "label": "輪の濃さ" }');
    expect(text).toContain('"opacity": "$gain" },');
    expect(await page.locator('[data-part-param="gain"] .fx-caption').textContent()).toBe("number　既定 0.5　範囲 0〜1");
    // 使えない名前には、理由を出す。
    await button("輪の濃さの操作").click();
    await page.getByRole("menuitem", { name: "名前、ラベル、既定の値、範囲を変える" }).click();
    await page.getByLabel("名前").fill("size");
    expect(await page.locator(".fx-pop .az-field__error").textContent()).toBe("「size」は、すでに使われています。別の名前にしてください。");
    await page.getByLabel("名前").fill("reach");
    await button("変更").click();
    expect(await page.locator(".fx-pop .az-field__error").textContent()).toContain('部品の中のノードが、グラフの調整値 "$reach" を使っています。');
    await button("キャンセル").click();
    // 消すと、中の参照は、既定の値に置き換わる。
    await button("輪の濃さの操作").click();
    await page.getByRole("menuitem", { name: "削除する" }).click();
    text = await saved();
    expect(changedLines(original, text)).toEqual(['        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": 0.5 },']);
    const plain = text;

    // 入力を追加する。入力だけのノードが、左端に出る。使用箇所は、つなぐまで、検証のエラーになる。
    await button("入力を追加").click();
    await page.getByLabel("入力の名前").fill("ball");
    expect(await page.locator(".fx-pop .az-field__error").textContent()).toBe("「ball」は、すでに使われています。別の名前にしてください。");
    await page.getByLabel("入力の名前").fill("src");
    await button("追加").click();
    text = await saved();
    expect(changedLines(plain, text)).toEqual(['      "inputs": ["src"],']);
    await page.locator('[data-node="src"][data-input]').waitFor();
    expect(await page.locator('[data-node="src"] .fx-node__type').textContent()).toBe("入力");
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("エラー 3 件");
    expect(await page.locator(".fx-head .fx-head__count").textContent()).toBe("部品「回る玉」　4 ノード");
    const srcBox = (await page.locator('[data-node="src"]').boundingBox())!;
    for (const id of ["ball", "halo", "haloDim", "body"]) expect((await page.locator(`[data-node="${id}"]`).boundingBox())!.x).toBeGreaterThanOrEqual(srcBox.x);
    // 入力のノードから、中のノードへ、線を引ける。
    const from = await centerOf(page.locator('[data-node="src"] .react-flow__handle.source'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 10, { steps: 4 });
    const spare = page.locator('[data-node="body"] .react-flow__handle.target').nth(2);
    await spare.waitFor();
    const to = await centerOf(spare);
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    text = await saved();
    expect(text).toContain('"body": { "type": "composite.layers", "in1": "haloDim", "in2": "ball", "in3": "src", "mode": "max" }');
    // 入力のノードは、選べない。右クリックのメニューも、出ない。
    const port = await centerOf(page.locator('[data-node="src"]'));
    await page.mouse.click(port.x, port.y);
    await page.mouse.click(port.x, port.y, { button: "right" });
    expect(await page.getByRole("menu").count()).toBe(0);
    expect(await page.locator(".react-flow__node.selected").count()).toBe(0);
    await page.locator(".react-flow__pane").click({ position: { x: 40, y: 500 } });
    // 名前を変える。中のつなぎも変わる。
    await button("入力 src の操作").click();
    await page.getByRole("menuitem", { name: "名前を変える" }).click();
    await page.getByLabel("入力の名前").fill("back");
    await button("変更").click();
    text = await saved();
    expect(text).toContain('      "inputs": ["back"],');
    expect(text).toContain('"in3": "back"');
    // 消す。中のつなぎが外れ、inputs ごと消える。追加する前の内容に戻る。
    await button("入力 back の操作").click();
    await page.getByRole("menuitem", { name: "削除する" }).click();
    expect(await saved()).toBe(plain);
    await page.locator('[data-node="back"]').waitFor({ state: "detached" });
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");

    // 出力にするノード、ラベルを変える。
    await page.getByLabel("出力にするノード（out）").selectOption("ball");
    text = await saved();
    expect(text).toContain('      "out": "ball"');
    await page.locator('[data-node="ball"] [data-testid="part-out"]').waitFor();
    await page.getByLabel("出力にするノード（out）").selectOption("body");
    expect(await saved()).toBe(plain);
    await page.getByLabel("ラベル（label）").fill("玉");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(changedLines(plain, text)).toEqual(['      "label": "玉",']);
    expect(await page.locator(".fx-head .fx-head__count").textContent()).toBe("部品「玉」　4 ノード");

    // 中のノードを、追加する、名前を変える、動かす、消す。一覧には、出力ノードと、部品は出ない。
    await button("ノードを追加").click();
    const outputs = [...registry.keys()].filter((type) => type.startsWith("output.")).length;
    expect(await page.locator(".fx-palette__item").count()).toBe(registry.size - outputs);
    expect(await page.locator(".fx-palette__part").count()).toBe(0);
    await page.getByLabel("ノードの種類を探す").fill("ぼかす");
    await page.locator(".fx-palette__item", { hasText: "filter.blur" }).click();
    text = await saved();
    expect(text).toContain('        "body": { "type": "composite.layers", "in1": "haloDim", "in2": "ball", "mode": "max" },\n        "blur": { "type": "filter.blur" }\n      },');
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("blur");
    await page.locator('[data-node="blur"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "名前を変える" }).click();
    await page.getByLabel("ノードの名前").fill("soften");
    await button("変更").click();
    const box = (await page.locator('[data-node="soften"]').boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 14);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 60, { steps: 4 });
    await page.mouse.move(box.x + 80, box.y + 110, { steps: 4 });
    await page.mouse.up();
    text = await saved();
    // 位置は、部品の layout に書く。グラフの layout は、できない。
    const json = JSON.parse(text) as { layout?: object; parts: { orb: { layout: object } } };
    expect(Object.keys(json.parts.orb.layout)).toEqual(["soften"]);
    expect(json.layout).toBeUndefined();
    await page.locator('[data-node="soften"]').click({ button: "right" });
    // 部品の中では、部品にする、解くは、出さない。
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(["名前を変える", "別のノードに差し替え", "無効化する（M）", "コピー（Ctrl+C）", "複製する", "削除する"]);
    await page.getByRole("menuitem", { name: "削除する" }).click();
    text = await saved();
    expect(changedLines(plain, text)).toEqual(['      "label": "玉",']);
    expect(runCli("validate", file).stdout).toContain("ok ");

    // グラフに戻る。開いた使用箇所のノードを、選んでいる。
    await button("グラフに戻る").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-node").count()).toBe(8);
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("orbC");
    expect(await page.locator('[data-node="orbC"] .fx-node__type').textContent()).toBe("部品 玉");
    // 右クリックのメニューからも、開ける。パンくずの「グラフ」でも、戻れる。
    await page.locator('[data-node="orbA"]').click({ button: "right" });
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(["中を開く", "名前を変える", "無効化する（M）", "コピー（Ctrl+C）", "複製する", "部品を解く", "削除する"]);
    await page.getByRole("menuitem", { name: "中を開く" }).click();
    await page.locator('[data-node="body"] canvas').waitFor();
    expect(await page.locator(".fx-crumbs").textContent()).toBe("グラフ›orbA の中");
    await page.locator(".fx-crumbs__link").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("orbA");
  });

  it("選んだノードを、部品にする。部品を解く。使われていない部品を開く、消す（SPEC 14.5）", async () => {
    await openEditor("shockwave.fx.json");
    await button("フレーム 7").click();
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    const picture = await miniPicture();

    // 3 つ選んで、右クリックのメニューから、部品にする。
    await page.locator('[data-node="ring"]').click();
    await page.locator('[data-node="noise"]').click({ modifiers: ["ControlOrMeta"] });
    await page.locator('[data-node="warp"]').click({ modifiers: ["ControlOrMeta"] });
    await page.locator('[data-node="warp"]').click({ button: "right" });
    expect(await page.getByRole("menuitem").allTextContents()).toEqual([
      "選んだ 3 個を無効化する",
      "選んだ 3 個をコピー（Ctrl+C）",
      "選んだ 3 個を複製する",
      "グループにまとめる",
      "選んだ 3 個を、部品にする",
      "選んだ 3 個を削除する",
    ]);
    await page.getByRole("menuitem", { name: "選んだ 3 個を、部品にする" }).click();
    const dialog = page.getByRole("dialog", { name: "部品にする" });
    expect(await dialog.locator(".fx-pop__title").textContent()).toBe("3 個のノードを、部品にする");
    // 入力と出力は、選んだノードと外との線から決まる。
    expect(await dialog.locator(".fx-pop__facts").textContent()).toBe("入力なし出力warp");
    // 名前の欄は、空で始める。空の間は、押せない。使えない名前には、理由を出す。
    expect(await dialog.getByLabel("名前").inputValue()).toBe("");
    expect(await button("部品にする").isDisabled()).toBe(true);
    await dialog.getByLabel("名前").fill("Wave");
    expect(await dialog.locator(".az-field__error").textContent()).toBe("小文字で始まる半角の英数字と _ だけが使えます。");
    await dialog.getByLabel("名前").fill("wave");
    await dialog.getByLabel("ラベル").fill("波");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-part-make.png` });
    await button("部品にする").click();
    let text = await saved();
    expect(text).toContain('  "parts": {\n    "wave": {\n      "label": "波",\n      "nodes": {\n        "ring": {');
    expect(text).toContain('    "wave":  { "type": "part.wave" },\n    "tint":  { "type": "color.ramp", "in": "wave",');
    // 選んだ位置には、部品を使うノードが 1 つ入る。絵は、変わらない。
    expect(await page.locator(".fx-node").count()).toBe(5);
    expect(await page.locator('[data-node="wave"] .fx-node__type').textContent()).toBe("部品 波");
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("wavepart.wave中を開く");
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    await expect.poll(miniPicture).toBe(picture);
    expect(runCli("validate", file).stdout).toContain("ok ");
    const made = text;

    // 部品にできないときは、理由を出して、拒否する。
    await page.locator('[data-node="tint"]').click();
    await page.locator('[data-node="fade"]').click({ modifiers: ["ControlOrMeta"] });
    await page.locator('[data-node="fade"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "選んだ 2 個を、部品にする" }).click();
    const refused = page.getByRole("dialog", { name: "部品にできません" });
    expect(await refused.locator(".fx-pop__text").textContent()).toBe("外へつながるノードが 2 つあります（tint、fade）。部品の出力は 1 つです。1 つにまとまる位置まで選んでください。");
    await button("閉じる").click();
    expect(await saved()).toBe(made);

    // 「ノードを追加」の一覧の、部品の行。使われている間は、消せない。
    await button("ノードを追加").click();
    await page.getByLabel("ノードの種類を探す").fill("波");
    const row = page.locator('.fx-palette__part[data-part="wave"]');
    expect(await row.locator(".fx-palette__item").textContent()).toBe("波part.wave　1 か所");
    expect(await row.getByRole("button", { name: "消す" }).isDisabled()).toBe(true);
    expect(await row.locator(".fx-palette__part-note").textContent()).toBe("1 か所で使われているので、消せません。使用箇所を、先に解くか、削除してください。");
    await page.keyboard.press("Escape");
    await page.locator(".react-flow__pane").click({ position: { x: 40, y: 600 } });

    // 部品を解く。中のノードが、wave_ring のような名前で、グラフに出る。出たノードを、選んでいる。絵は、変わらない。
    await page.locator('[data-node="wave"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "部品を解く" }).click();
    text = await saved();
    expect(Object.keys((JSON.parse(text) as { nodes: object }).nodes)).toEqual(["wave_ring", "wave_noise", "wave_warp", "tint", "glow", "fade", "out"]);
    expect(text).toContain('"tint":  { "type": "color.ramp", "in": "wave_warp",');
    await page.locator(".fx-side--inspector").getByText("3 個のノードを選んでいます。").waitFor();
    await expect.poll(miniPicture).toBe(picture);
    // 部品そのものは、残る（使われていない、という警告が出る）。
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("警告 1 件");
    const solved = text;

    // 使われていない部品を、一覧から開く。絵は、既定の値で出す。ファイルは、変わらない。
    await button("ノードを追加").click();
    await page.getByLabel("ノードの種類を探す").fill("波");
    expect(await row.locator(".fx-palette__item").textContent()).toBe("波part.wave　0 か所");
    await row.getByRole("button", { name: "中を開く" }).click();
    await page.locator('[data-node="warp"] canvas').waitFor();
    expect(await page.locator(".fx-crumbs").textContent()).toBe("グラフ›wave の中");
    expect(await page.locator('[data-testid="part-band"] > span').first().textContent()).toBe("この部品は、どこでも使われていません。絵は、既定の値で出しています。");
    await expect.poll(async () => (await thumbnailOf("warp")).lit).toBeGreaterThan(0);
    expect((await thumbnailOf("ring")).lit).toBeGreaterThan(0);
    expect(await page.locator(".fx-uses .fx-caption").textContent()).toBe("どこでも使っていません。絵は、既定の値で出しています。");
    expect(readFileSync(file, "utf8")).toBe(solved);
    // 中の値を変えると、サムネイルが変わる。最終の絵は、変わらない（どこでも使っていない）。
    const ringBefore = await thumbnailOf("ring");
    await page.locator('[data-node="ring"]').click();
    await page.locator('[data-field="softness"]').getByRole("textbox").fill("0.2");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(changedLines(solved, text)).toHaveLength(1);
    await expect.poll(async () => (await thumbnailOf("ring")).url).not.toBe(ringBefore.url);
    expect(await miniPicture()).toBe(picture);
    await button("元に戻す").click();
    expect(await saved()).toBe(solved);
    await button("グラフに戻る").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // 使われていない部品は、消せる。元に戻すと、戻る。
    await button("ノードを追加").click();
    await page.getByLabel("ノードの種類を探す").fill("波");
    await row.getByRole("button", { name: "消す" }).click();
    text = await saved();
    expect(text).not.toContain('"parts"');
    await row.waitFor({ state: "detached" });
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    await page.keyboard.press("Escape");
    await button("元に戻す").click();
    expect(await saved()).toBe(solved);
    // 部品にする、解く、も、元に戻すのは 1 回ずつ。
    await button("元に戻す").click();
    expect(await saved()).toBe(made);
    await button("元に戻す").click();
    expect(await saved()).toBe(shockwave);
  });

  it("部品の中の粒のノードにも、補助線を出す。部品の入力をつなぎ替えられる。部品の定義に誤りがあると、使っているノードの全部にマークを付ける（SPEC 2.6、14.4）", async () => {
    // 中に粒のノードがある部品（入力が 1 つ）を、2 回使う。
    const burst = `{
  "version": 1,
  "description": "部品の中の粒",
  "canvas": { "size": [64, 64], "frames": 8 },
  "parts": {
    "burst": {
      "label": "はじける粒",
      "inputs": ["in"],
      "params": { "seed": { "type": "int", "value": 1, "min": 0, "max": 99, "label": "散り方" } },
      "nodes": {
        "sim": { "type": "particle.simulate", "in": "in", "count": 4, "speed": 1, "life": 1, "seed": "$seed" }
      },
      "out": "sim"
    }
  },
  "nodes": {
    "dot": { "type": "shape.circle", "radius": 0.05 },
    "star": { "type": "shape.polygon", "sides": 5, "radius": 0.05 },
    "a": { "type": "part.burst", "in": "dot" },
    "b": { "type": "part.burst", "in": "dot", "seed": 7 },
    "mix": { "type": "composite.layers", "in1": "a", "in2": "b", "in3": "star", "mode": "max" },
    "out": { "type": "output.spritesheet", "in": "mix" }
  }
}
`;
    await openEditor("burst.fx.json", burst);
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    const graph = validateText(burst, registry).graph!;
    const expected = (id: string, frame: number): string[] => traceGuides(graph, registry, id)!.frames[frame]!.map((point) => point.key).sort();
    const shown = (scope: string, id: string): Promise<string[]> =>
      page.locator(`${scope} [data-guide-node="${id}"] [data-guide="point"]`).evaluateAll((points) => points.map((point) => point.getAttribute("data-key")!).sort());

    // 「調整」画面。補助線は、部品の中の粒のノード（展開した後の ID）の補助線を、全部出す。
    await button("フレーム 4").click();
    expect(await guideToggle(".fx-stage").isDisabled()).toBe(false);
    await guideToggle(".fx-stage").click();
    await page.locator(".fx-stage .fx-guides").waitFor();
    const guideNodes = (scope: string): Promise<(string | null)[]> => page.locator(`${scope} [data-guide-node]`).evaluateAll((groups) => groups.map((group) => group.getAttribute("data-guide-node")));
    expect(await guideNodes(".fx-stage")).toEqual(["a.sim", "b.sim"]);
    expect(expected("a.sim", 3).length).toBeGreaterThan(0);
    expect(await shown(".fx-stage", "a.sim")).toEqual(expected("a.sim", 3));
    expect(await shown(".fx-stage", "b.sim")).toEqual(expected("b.sim", 3));

    // 「グラフ」画面。部品を使っているノードを選ぶと、その中の粒のノードの補助線だけを出す。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-node").count()).toBe(6);
    expect(await page.locator(".fx-mini [data-guide-node]").count()).toBe(2);
    await page.locator('[data-node="b"]').click();
    expect(await guideNodes(".fx-mini")).toEqual(["b.sim"]);
    expect(await shown(".fx-mini", "b.sim")).toEqual(expected("b.sim", 3));

    // 部品の入力は、ふつうの入力と同じ。ノードに入力の点が出て、インスペクタでつなぎ替えられる。
    expect(await page.locator('[data-node="b"] .fx-node__inputs span').allTextContents()).toEqual(["in"]);
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["in", "seed", "comment"]);
    await page.getByRole("button", { name: "つなぐノード" }).click();
    // 自分自身と、つなぐと循環になるノード（mix）、出力ノードは、出ない。
    expect(await page.getByRole("menuitemradio").allTextContents()).toEqual(["dotshape.circle", "starshape.polygon", "apart.burst", "つながない"]);
    await page.getByRole("menuitemradio", { name: "star shape.polygon", exact: true }).click();
    let text = await saved();
    expect(changedLines(burst, text)).toEqual(['    "b": { "type": "part.burst", "in": "star", "seed": 7 },']);
    // 線でもつなげる。dot の出力から、b の入力へ。
    const from = await centerOf(page.locator('[data-node="dot"] .react-flow__handle.source'));
    const to = await centerOf(page.locator('[data-node="b"] .react-flow__handle.target'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 10, { steps: 4 });
    expect(await page.locator('[data-node="b"] .fx-handle--target').count()).toBe(1);
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    expect(await saved()).toBe(burst);

    // 部品の定義に誤りがある。場所は、部品の中。使っているノードの全部に「エラー」のマークが付く。絵は、直前のまま。
    writeFileSync(file, burst.replace('"count": 4', '"cnt": 4'));
    await page.locator('[data-testid="validation"]', { hasText: "エラー 1 件" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-node--error").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-node")))).toEqual(["a", "b"]);
    expect(await page.locator('[data-node="a"] .az-badge').textContent()).toBe("エラー");
    await page.locator('[data-testid="validation"]').click();
    expect(await page.locator(".fx-problem__path").textContent()).toBe("parts.burst.nodes.sim.cnt");
    // 部品の中の問題。押すと、その部品の中を開いて、そのノードを選ぶ（SPEC 14.5）。
    await button("部品「はじける粒」の中を開く").click();
    await page.locator('[data-node="sim"]').waitFor();
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("sim");
    expect(await page.locator('[data-node="sim"] .az-badge').textContent()).toBe("エラー");
    await button("グラフに戻る").click();
    await page.locator('[data-node="mix"]').waitFor();

    // ない部品を使っているノード。部品の名前をそのまま出し、インスペクタで通知する。
    writeFileSync(file, burst.replace('"b": { "type": "part.burst", "in": "dot", "seed": 7 }', '"b": { "type": "part.nothing" }'));
    await page.locator('[data-node="b"] .fx-node__type', { hasText: "部品 nothing" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-node--error").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-node")))).toEqual(["b"]);
    await page.locator('[data-node="b"]').click();
    expect(await page.locator(".fx-side--inspector .fx-empty").textContent()).toBe("「nothing」という部品は、使えません（ないか、定義に誤りがあります）。問題の一覧を確認してください。");

    // 直ると、また描く。
    writeFileSync(file, burst);
    await page.locator('[data-testid="validation"]', { hasText: "検証は問題なし" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-node--error").count()).toBe(0);

    // 入力のある部品の中を開く（SPEC 14.5）。入力は、入力だけのノード。絵は、開いた使用箇所で、つないである絵。
    await page.locator('[data-node="b"]').click();
    await button("中を開く").click();
    await page.locator('[data-node="sim"] canvas').waitFor();
    expect(await page.locator(".fx-node").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-node"), node.querySelector(".fx-node__type")!.textContent, node.hasAttribute("data-input")]))).toEqual([
      ["in", "入力", true],
      ["sim", "particle.simulate", false],
    ]);
    expect(await page.locator(".react-flow__edge").count()).toBe(1);
    await expect.poll(async () => (await thumbnailOf("in")).lit, { timeout: 5000 }).toBeGreaterThan(0);
    expect(await page.locator("[data-part-input]").allTextContents()).toEqual(["in"]);
    // 部品の中で、粒のノードを選んでいる間は、開いた使用箇所の、そのノードの補助線だけを出す。
    expect(await guideNodes(".fx-mini")).toEqual(["a.sim", "b.sim"]);
    await page.locator('[data-node="sim"]').click();
    expect(await guideNodes(".fx-mini")).toEqual(["b.sim"]);
    // つなぐノードの一覧に、部品の入力も出る。
    await page.locator('[data-field="in"]').getByRole("button", { name: "つなぐノード" }).click();
    expect(await page.getByRole("menuitemradio").allTextContents()).toEqual(["in入力", "つながない"]);
    await page.keyboard.press("Escape");
    // 開いている部品が、外部の変更でなくなったら、グラフに戻る。
    writeFileSync(file, burst.replace(/  "parts": \{[\s\S]*?\n  \},\n/, "").replace('"a": { "type": "part.burst", "in": "dot" }', '"a": { "type": "filter.blur", "in": "dot" }').replace('"b": { "type": "part.burst", "in": "dot", "seed": 7 }', '"b": { "type": "filter.blur", "in": "dot" }'));
    await page.locator('[data-node="mix"]').waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-crumbs").count()).toBe(0);
    expect(await page.locator(".fx-head__count").first().textContent()).toBe("6 ノード");
  });

});
