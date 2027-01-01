import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registry, traceGuides, validateText } from "@fxgraph/core";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type EditorServer } from "../src/editor/server";
import { LEGEND, centerOf, changedLines, lineOf, shockwave, type Point } from "./editor-harness";
import { root, runCli } from "./helpers";

describe("エディタの画面（ヘッドレス Chromium: 曲線・ハンドル・補助線）", () => {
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
  const plotAt = async (field: string, t: number, value: number, min: number, max: number, compact = false): Promise<Point> => {
    const box = (await page.locator(`[data-field="${field}"] .fx-plot`).boundingBox())!;
    const [bottom, height] = compact ? [94, 80] : [120, 104];
    return { x: box.x + 8 + (box.width - 16) * t, y: box.y + bottom - height * ((value - min) / (max - min)) };
  };
  const dragTo = async (from: Point, to: Point, hold?: () => Promise<void>, modifier?: "Shift"): Promise<void> => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 3 });
    if (hold) await hold();
    await page.mouse.up();
    if (modifier) await page.keyboard.up(modifier);
  };
  const guideToggle = (scope: string) => page.locator(scope).getByRole("button", { name: "補助線", exact: true });
  const guidePoints = (scope: string): Promise<[string, number, number][]> =>
    page.evaluate(`(() => {
      const svg = document.querySelector(${JSON.stringify(scope)} + " .fx-guides");
      if (!svg) return [];
      const width = Number(svg.getAttribute("width"));
      const height = Number(svg.getAttribute("height"));
      return [...svg.querySelectorAll('[data-guide="point"]')]
        .map((point) => [point.dataset.key, Number(point.getAttribute("cx")) / width, Number(point.getAttribute("cy")) / height])
        .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    })()`);
  it("トゥイーンの点をドラッグして直す。ドラッグ中はファイルに書かず、指を離すと 1 回で書く。元に戻すのも 1 回（SPEC 14.3）", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="fade"]').click();
    const field = page.locator('[data-field="opacity"]');
    const start = field.getByRole("button", { name: /^始まりの点/ });
    const end = field.getByRole("button", { name: /^終わりの点/ });
    expect(await start.getAttribute("aria-label")).toBe("始まりの点。時刻 0.5、値 1");
    const mini = (): Promise<string> => page.evaluate('document.querySelector(".fx-mini__view canvas").toDataURL()');
    const before = await mini();

    // 始まりの点を、時刻 0.2（16 フレームの 4 フレーム目）、値 0.8 へ。横はフレームに、縦は 0.01 刻みに吸いつく。
    await dragTo(await centerOf(start), await plotAt("opacity", 0.21, 0.803, 0, 1), async () => {
      // ドラッグ中は、画面とプレビューだけが変わる。ファイルは変わらない。
      expect(readFileSync(file, "utf8")).toBe(shockwave);
      expect(await field.locator(".fx-plot__tip").textContent()).toBe("時刻 0.20　値 0.80");
      expect(await field.locator(".fx-plot__ghost").count()).toBe(1);
      expect(await field.getByText("フレーム 4（t = 0.20）に吸いついています").count()).toBe(1);
      expect(await page.getByLabel("始まり", { exact: true }).inputValue()).toBe("0.2");
      expect(await page.getByLabel("開始値").inputValue()).toBe("0.8");
      expect(await mini()).not.toBe(before);
    });
    let text = await saved();
    // 書いていなかった値は書かず、変えていない値（end の 1.0）は、書き方も変えない。
    expect(changedLines(shockwave, text)).toEqual(['    "fade":  { "type": "color.opacity", "in": "glow", "opacity": { "from": 0.8, "to": 0, "start": 0.2, "end": 1.0 } },']);
    expect(await field.locator(".fx-plot__tip").count()).toBe(0);

    // 元に戻すのは 1 回。やり直すのも 1 回。
    await button("元に戻す").click();
    expect(await saved()).toBe(shockwave);
    expect(await mini()).toBe(before);
    await button("やり直す").click();
    text = await saved();
    expect(lineOf(text, "fade")).toContain('"from": 0.8, "to": 0, "start": 0.2, "end": 1.0');

    // 終わりの点は、始まりより手前へは行かない。1 フレームより近くへも、寄せられない（0.2 + 1/15）。
    await dragTo(await centerOf(end), await plotAt("opacity", 0, 0, 0, 1));
    text = await saved();
    expect(lineOf(text, "fade")).toContain('"from": 0.8, "to": 0, "start": 0.2, "end": 0.2667');
    await button("元に戻す").click();
    await saved();

    // 押しただけ（動かしていない）では、何も書かない。
    const once = await centerOf(start);
    await page.mouse.click(once.x, once.y);
    expect(await start.getAttribute("aria-pressed")).toBe("true");
    expect(lineOf(await saved(), "fade")).toContain('"from": 0.8, "to": 0, "start": 0.2, "end": 1.0');

    // キーボード。左右の矢印で 1 フレーム、上下の矢印で 1 刻み。
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    text = await saved();
    expect(lineOf(text, "fade")).toContain('"from": 0.79, "to": 0, "start": 0.2667, "end": 1.0');

    // ドラッグしている途中で Esc を押すと、やめる（何も書かない）。
    await dragTo(await centerOf(start), await plotAt("opacity", 0.6, 0.3, 0, 1), async () => {
      await page.keyboard.press("Escape");
      expect(await field.locator(".fx-plot__tip").count()).toBe(0);
    });
    expect(await saved()).toBe(text);

    // 動きは、曲線の形を見て選ぶ。15 種類を、2 列に並べる。
    await field.getByRole("button", { name: /^動き/ }).click();
    expect(await page.locator(".fx-ease-menu [role=menuitemradio]").allTextContents()).toEqual([
      "linear",
      "step",
      "inQuad",
      "outQuad",
      "inCubic",
      "outCubic",
      "inExpo",
      "outExpo",
      "inOutQuad",
      "inOutCubic",
      "inBack",
      "outBack",
      "outElastic",
      "outBounce",
      "spring",
    ]);
    expect(await page.locator(".fx-ease-menu svg path").count()).toBe(15);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave7-ease.png` });
    await page.getByRole("menuitemradio", { name: "outCubic", exact: true }).click();
    text = await saved();
    // キーが増えるので、その値（opacity）の全体を書き直す。変わるのは、同じ 1 行。
    expect(lineOf(text, "fade")).toContain('"opacity": { "from": 0.79, "to": 0, "start": 0.2667, "end": 1, "ease": "outCubic" }');
    expect(changedLines(shockwave, text)).toHaveLength(1);
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-tween.png` });
  });

  it("キーの点をドラッグして直す。追加する、消す、隣のキーは追い越せない。Shift で吸いつきを外す（SPEC 14.3）", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="glow"]').click();
    const field = page.locator('[data-field="radiusPx"]');
    await field.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /キー/ }).click();
    let text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [1, 6]] }');
    const key = (index: number) => field.locator(`[data-point="key"][data-index="${index}"]`);
    expect(await field.locator('[data-point="key"]').count()).toBe(2);
    // 縦の範囲は、スライダーの範囲（0〜64 px）。
    expect(await field.locator(".fx-plot__text").allTextContents()).toEqual(["64", "0", "0", "0.5", "1"]);

    // 曲線の上をダブルクリックすると、その時刻（フレームに吸いつく）に、今の曲線の値で、キーを追加する。追加したキーを選ぶ。
    const empty = await plotAt("radiusPx", 0.41, 30, 0, 64);
    await page.mouse.dblclick(empty.x, empty.y);
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [0.4, 6], [1, 6]] }');
    expect(await field.getByText("選んでいるキー（2 つ目）").count()).toBe(1);
    expect(await key(1).getAttribute("aria-pressed")).toBe("true");
    const added = text;

    // 2 つ目のキーを、時刻 0.6、値 20 へ。縦は、スライダーの刻み（1 px）に吸いつく。
    await dragTo(await centerOf(key(1)), await plotAt("radiusPx", 0.61, 20.3, 0, 64), async () => {
      expect(readFileSync(file, "utf8")).toBe(added);
      expect(await field.locator(".fx-plot__tip").textContent()).toBe("時刻 0.60　値 20.00");
      expect(await field.getByText("フレーム 10（t = 0.60）に吸いついています").count()).toBe(1);
      // ドラッグ中は、ボタンと一覧の代わりに、吸いつきの説明を出す。
      expect(await field.getByText(/Shift を押している間は、吸いつきません/).count()).toBe(1);
      expect(await button("キーを追加").count()).toBe(0);
    });
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [0.6, 20], [1, 6]] }');
    expect(await page.getByLabel("時刻", { exact: true }).inputValue()).toBe("0.6");
    expect(await page.getByLabel("値", { exact: true }).inputValue()).toBe("20");
    await button("元に戻す").click();
    expect(await saved()).toBe(added);
    await button("やり直す").click();
    const moved = await saved();

    // 隣のキーは、追い越せない。同じ時刻までは寄せられる。厳密な範囲（0〜64）の外へも、引けない。
    await dragTo(await centerOf(key(2)), await plotAt("radiusPx", 0.2, 90, 0, 64));
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [0.6, 20], [0.6, 64]] }');
    await button("元に戻す").click();
    expect(await saved()).toBe(moved);

    // Shift を押している間は、吸いつかない。時刻は小数 3 桁。
    await dragTo(await centerOf(key(1)), await plotAt("radiusPx", 0.44, 20.4, 0, 64), undefined, "Shift");
    text = await saved();
    const free = /"keys": \[\[0, 6\], \[([0-9.]+), ([0-9.]+)\], \[1, 6\]\]/.exec(lineOf(text, "glow"))!;
    expect(Math.abs(Number(free[1]) - 0.44)).toBeLessThan(0.005);
    expect(free[1]!.length).toBeLessThanOrEqual(5);
    expect(Number(free[1])).not.toBe(0.4667);
    expect(Math.abs(Number(free[2]) - 20.4)).toBeLessThan(0.4);
    expect(Number.isInteger(Number(free[2]))).toBe(false);
    await button("元に戻す").click();
    expect(await saved()).toBe(moved);

    // キーボード。左右の矢印で 1 フレーム、上下の矢印で 1 刻み。
    await key(1).focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowUp");
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [0.5333, 21], [1, 6]] }');

    // 選んだキーの「次のキーまでの動き」。最後のキーには、動きがない。
    await field.getByRole("button", { name: /^次のキーまでの動き/ }).click();
    await page.getByRole("menuitemradio", { name: "outExpo", exact: true }).click();
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [0.5333, 21, "outExpo"], [1, 6]] }');
    const last = await centerOf(key(2));
    await page.mouse.click(last.x, last.y);
    expect(await field.getByText("選んでいるキー（3 つ目）").count()).toBe(1);
    expect(await field.getByRole("button", { name: /^次のキーまでの動き/ }).isDisabled()).toBe(true);

    // 追加したキーは、手前のキーの動きを引き継ぐ。
    const between = await plotAt("radiusPx", 0.8, 30, 0, 64);
    await page.mouse.dblclick(between.x, between.y);
    text = await saved();
    expect(lineOf(text, "glow")).toMatch(/\[0\.5333, 21, "outExpo"\], \[0\.8, [0-9.]+, "outExpo"\], \[1, 6\]\]/);

    // 選んだキーを消す。1 キー 1 行の並びは、折りたたんで残してある。
    await button("このキーを削除").click();
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"radiusPx": { "keys": [[0, 6], [0.5333, 21, "outExpo"], [1, 6]] }');
    expect(await page.locator(".fx-remove").count()).toBe(0);
    await button("キーの一覧（3 個）").click();
    expect(await page.locator(".fx-remove").count()).toBe(3);
    await page.getByLabel("2 つ目のキーの値").fill("12");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "glow")).toContain('[0.5333, 12, "outExpo"]');

    // 変わったのは、glow の 1 行だけ。書き戻したファイルは、検証を通る。
    expect(changedLines(shockwave, text)).toHaveLength(1);
    expect(text.split("\n")).toHaveLength(shockwave.split("\n").length);
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-keys.png` });
  });

  it("グラデーションのハンドルで、位置を変える、色を追加する、消す。色だけを並べた書き方は、動かした時に [位置, 色] に直す（SPEC 14.3）", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="tint"]').click();
    const field = page.locator('[data-field="stops"]');
    const handle = (index: number) => field.locator(`.fx-gradient__handle[data-index="${index}"]`);
    const band = field.locator(".fx-gradient__band");
    /** 帯の中の位置。 */
    const bandAt = async (pos: number, dy = 14): Promise<Point> => {
      const box = (await band.boundingBox())!;
      return { x: box.x + box.width * pos, y: box.y + dy };
    };
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(3);
    expect(await handle(1).getAttribute("aria-label")).toBe("2 つ目の色。位置 0.5。調整値 $color");
    // 調整値の色のハンドルの下に、「$」のマークを出す。
    expect(await field.locator(".fx-gradient__mark").allTextContents()).toEqual(["$"]);

    // 2 つ目のハンドルを、0.62 へ。ドラッグ中は、ファイルに書かない。動かす前の位置に、点線のハンドルを残す。
    const grab = await centerOf(handle(1));
    await dragTo(grab, { x: (await bandAt(0.62)).x, y: grab.y }, async () => {
      expect(readFileSync(file, "utf8")).toBe(shockwave);
      expect(await handle(1).getAttribute("aria-label")).toBe("2 つ目の色。位置 0.62。調整値 $color");
      expect(await field.locator(".fx-gradient__handle--still").count()).toBe(1);
      expect(await page.getByLabel("位置", { exact: true }).inputValue()).toBe("0.62");
    });
    let text = await saved();
    // 色だけを並べた書き方（等間隔）は、[位置, 色] の書き方に直す。変わるのは、そのグラデーションの 1 か所だけ。
    expect(changedLines(shockwave, text)).toEqual(['    "tint":  { "type": "color.ramp", "in": "warp", "stops": [[0, "#00000000"], [0.62, "$color"], [1, "#ffffff"]] },']);
    await button("元に戻す").click();
    expect(await saved()).toBe(shockwave);

    // 押しただけ（動かしていない）では、書き方を変えない。
    await page.mouse.click(grab.x, grab.y);
    expect(await handle(1).getAttribute("aria-pressed")).toBe("true");
    expect(await field.getByText("選んでいる色（2 つ目）").count()).toBe(1);
    expect(await saved()).toBe(shockwave);

    // バーの上にポインタを置くと、追加する位置と、その位置の今の色を出す。クリックすると、そこに追加する（絵は変わらない）。
    const over = await bandAt(0.25);
    await page.mouse.move(over.x, over.y);
    expect(await field.getByText("位置 0.25　#ffb34780").count()).toBe(1);
    expect(await field.locator(".fx-gradient__line").count()).toBe(1);
    await page.mouse.click(over.x, over.y);
    text = await saved();
    expect(lineOf(text, "tint")).toContain('"stops": [[0, "#00000000"], [0.25, "#ffb34780"], [0.5, "$color"], [1, "#ffffff"]]');
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(4);
    await page.mouse.move(over.x, over.y + 200);
    expect(await field.getByText("選んでいる色（2 つ目）").count()).toBe(1);
    expect(await page.getByLabel("色", { exact: true }).inputValue()).toBe("#ffb34780");

    // 隣のハンドルは、追い越せない。同じ位置までは寄せられる。
    const second = await centerOf(handle(1));
    await dragTo(second, { x: (await bandAt(0.8)).x, y: second.y });
    text = await saved();
    expect(lineOf(text, "tint")).toContain('"stops": [[0, "#00000000"], [0.5, "#ffb34780"], [0.5, "$color"], [1, "#ffffff"]]');
    await button("元に戻す").click();
    const four = await saved();

    // キーボード。左右の矢印で 0.01。
    await handle(1).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    text = await saved();
    expect(lineOf(text, "tint")).toContain('[0.27, "#ffb34780"]');
    await button("元に戻す").click();
    expect(await saved()).toBe(four);

    // ハンドルを、バーから下へ引き離すと、その色を消す。元に戻すのは 1 回。
    const away = await centerOf(handle(1));
    await dragTo(away, { x: away.x + 6, y: away.y + 70 }, async () => {
      expect(readFileSync(file, "utf8")).toBe(four);
      expect(await field.getByText("指を離すと、この色を削除します。").count()).toBe(1);
      expect(await handle(1).getAttribute("data-removing")).toBe("true");
    });
    text = await saved();
    expect(lineOf(text, "tint")).toContain('"stops": [[0, "#00000000"], [0.5, "$color"], [1, "#ffffff"]]');
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(3);
    await button("元に戻す").click();
    expect(await saved()).toBe(four);
    await button("やり直す").click();
    await saved();

    // 選んだ色の「位置」と「色」。「この色を削除」。色は 2 個より少なくできない（引き離しても、消えない）。
    await page.getByLabel("位置", { exact: true }).fill("0.4");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "tint")).toContain('"stops": [[0, "#00000000"], [0.4, "$color"], [1, "#ffffff"]]');
    await button("この色を削除").click();
    text = await saved();
    expect(lineOf(text, "tint")).toContain('"stops": [[0, "#00000000"], [1, "#ffffff"]]');
    expect(await button("この色を削除").isDisabled()).toBe(true);
    const lastTwo = await centerOf(handle(1));
    await dragTo(lastTwo, { x: lastTwo.x - 40, y: lastTwo.y + 70 });
    text = await saved();
    // 消えずに、位置だけが変わる（40px 左へ。帯の幅は 272px なので、0.85 前後）。
    expect(lineOf(text, "tint")).toMatch(/"stops": \[\[0, "#00000000"\], \[0\.8[0-9], "#ffffff"\]\]/);

    // 変わったのは、tint の 1 行だけ。書き戻したファイルは、検証を通る。
    expect(changedLines(shockwave, text)).toHaveLength(1);
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-gradient.png` });
  });

  it("vec2 のトゥイーンとキーの点をドラッグして直す。成分ごとに点があり、横に引くと、X と Y が一緒に動く（SPEC 14.3）", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // ---- トゥイーン（ring の中心） ----
    await page.locator('[data-node="ring"]').click();
    const center = page.locator('[data-field="center"]');
    await center.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /トゥイーン/ }).click();
    let text = await saved();
    expect(lineOf(text, "ring")).toContain('"center": { "from": [0.5, 0.5], "to": [0.5, 0.5] }');
    const converted = text;
    const end = (which: "start" | "end", axis: "x" | "y") => center.locator(`[data-point="${which}"][data-axis="${axis}"]`);
    // 丸い点が、成分ごとに 2 つ。低い枠で、目盛りの数字と、フレームの刻みは出さない。
    expect(await center.locator("[data-point]").count()).toBe(4);
    expect(await center.locator(".fx-plot--compact").count()).toBe(1);
    expect(await center.locator(".fx-plot__ticks").count()).toBe(0);
    expect(await end("end", "x").getAttribute("aria-label")).toBe("終わりの X の点。時刻 1、値 0.5");
    // X と Y が同じ値で重なるときは、横へずらして描く（どちらもドラッグできる）。
    const overlapX = await centerOf(end("start", "x"));
    const overlapY = await centerOf(end("start", "y"));
    expect(Math.abs(overlapX.y - overlapY.y)).toBeLessThan(1);
    expect(overlapY.x - overlapX.x).toBeGreaterThan(8);

    // 終わりの X の点を、時刻 0.8、値 0.85 へ。縦は、その成分の終了値。横は、終わりの時刻。
    // 重なっていて、横へずらして描いてある点は、ずらした量だけ、ポインタと時刻がずれる。動かす量で指定する（時刻 1 から 0.8 へ）。
    const grab = await centerOf(end("end", "x"));
    const plot = (await center.locator(".fx-plot").boundingBox())!;
    await dragTo(grab, { x: grab.x + (0.81 - 1) * (plot.width - 16), y: (await plotAt("center", 0.81, 0.853, 0, 1, true)).y }, async () => {
      expect(readFileSync(file, "utf8")).toBe(converted);
      expect(await center.locator(".fx-plot__tip").textContent()).toBe("時刻 0.80　X 0.85");
      // ring には、ほかにもトゥイーン（半径、太さ）があるので、中心の欄の中で探す。
      expect(await center.getByLabel("終了 X").inputValue()).toBe("0.85");
      expect(await center.getByLabel("終了 Y").inputValue()).toBe("0.5");
      expect(await center.getByLabel("終わり", { exact: true }).inputValue()).toBe("0.8");
    });
    text = await saved();
    expect(lineOf(text, "ring")).toContain('"center": { "from": [0.5, 0.5], "to": [0.85, 0.5], "end": 0.8 }');
    // 最後に触った点に、成分と値を出す。
    expect(await center.locator(".fx-plot__text").allTextContents()).toEqual(["終了 X 0.85"]);
    await button("元に戻す").click();
    expect(await saved()).toBe(converted);
    await button("やり直す").click();
    await saved();

    // 始まりの Y の点を、下へ。X は変わらない。時刻は、0 より前へは行かない。
    await dragTo(await centerOf(end("start", "y")), await plotAt("center", -0.2, 0.2, 0, 1, true));
    text = await saved();
    expect(lineOf(text, "ring")).toContain('"center": { "from": [0.5, 0.2], "to": [0.85, 0.5], "end": 0.8 }');

    // キーボード。上下の矢印で、その成分を 1 刻み。左右の矢印で 1 フレーム。
    await end("end", "y").focus();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowLeft");
    text = await saved();
    expect(lineOf(text, "ring")).toContain('"center": { "from": [0.5, 0.2], "to": [0.85, 0.51], "end": 0.7333 }');

    // ---- キー（noise の位置） ----
    await page.locator('[data-node="noise"]').click();
    const offset = page.locator('[data-field="offset"]');
    await offset.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /キー/ }).click();
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [1, [0, 0]]] }');
    const point = (index: number, axis: "x" | "y") => offset.locator(`[data-point="key"][data-index="${index}"][data-axis="${axis}"]`);
    // キーごとに、X の点と Y の点。縦の範囲は、既定値から決める（0〜1）。曲線に、X、Y の名前を出す。
    expect(await offset.locator('[data-point="key"]').count()).toBe(4);
    expect(await offset.locator(".fx-plot__text").allTextContents()).toEqual(["1", "0", "0", "0.5", "1", "X", "Y"]);
    expect(await offset.locator(".fx-plot__curve--dashed").count()).toBe(1);

    // ダブルクリックで、その時刻に、今の X と Y で、キーを追加する。
    const empty = await plotAt("offset", 0.41, 0.6, 0, 1);
    await page.mouse.dblclick(empty.x, empty.y);
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [0.4, [0, 0]], [1, [0, 0]]] }');
    expect(await offset.getByText("選んでいるキー（2 つ目）").count()).toBe(1);
    const added = text;

    // 2 つ目のキーの Y の点を、時刻 0.6、値 0.5 へ。X の点も、同じ時刻へ動く。X の値は変わらない。
    await dragTo(await centerOf(point(1, "y")), await plotAt("offset", 0.6, 0.5, 0, 1), async () => {
      expect(readFileSync(file, "utf8")).toBe(added);
      expect(await offset.locator(".fx-plot__tip").textContent()).toBe("時刻 0.60　Y 0.50");
      expect(await offset.getByText("フレーム 10（t = 0.60）に吸いついています").count()).toBe(1);
    });
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [0.6, [0, 0.5]], [1, [0, 0]]] }');
    expect(await point(1, "y").getAttribute("aria-pressed")).toBe("true");
    expect(await point(1, "x").getAttribute("aria-pressed")).toBe("false");
    const xAfter = await centerOf(point(1, "x"));
    const yAfter = await centerOf(point(1, "y"));
    expect(Math.abs(xAfter.x - yAfter.x)).toBeLessThan(1);
    await button("元に戻す").click();
    expect(await saved()).toBe(added);
    await button("やり直す").click();
    await saved();

    // X の点を、縦に。Y は変わらない。選んだキーの欄は、時刻、X、Y、動き。
    await dragTo(await centerOf(point(1, "x")), await plotAt("offset", 0.6, 0.25, 0, 1));
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [0.6, [0.25, 0.5]], [1, [0, 0]]] }');
    expect(await offset.getByLabel("時刻", { exact: true }).inputValue()).toBe("0.6");
    expect(await offset.getByLabel("X", { exact: true }).inputValue()).toBe("0.25");
    expect(await offset.getByLabel("Y", { exact: true }).inputValue()).toBe("0.5");
    expect(await offset.getByText("実線が X、破線が Y。t = 0.00 のとき X 0.00、Y 0.00").count()).toBe(1);

    // 隣のキーは、追い越せない。3 つ目のキーを、2 つ目より手前へ引くと、同じ時刻で止まる。
    await dragTo(await centerOf(point(2, "y")), await plotAt("offset", 0.2, 0.9, 0, 1));
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [0.6, [0.25, 0.5]], [0.6, [0, 0.9]]] }');
    await button("元に戻す").click();
    await saved();

    // キーボードと、動きのメニュー。
    await point(1, "y").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await offset.getByRole("button", { name: /^次のキーまでの動き/ }).click();
    await page.getByRole("menuitemradio", { name: "outQuad", exact: true }).click();
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [0.6667, [0.25, 0.49], "outQuad"], [1, [0, 0]]] }');

    // 選んだキーを消す。1 キー 1 行の並びは、折りたたんで残してある。
    await button("このキーを削除").click();
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [1, [0, 0]]] }');
    await button("キーの一覧（2 個）").click();
    await page.getByRole("textbox", { name: "2 つ目のキーの X" }).fill("0.5");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "noise")).toContain('"offset": { "keys": [[0, [0, 0]], [1, [0.5, 0]]] }');

    // 変わったのは、ring と noise の 2 行だけ。書き戻したファイルは、検証を通る。
    expect(changedLines(shockwave, text)).toHaveLength(2);
    expect(text.split("\n")).toHaveLength(shockwave.split("\n").length);
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-vec2.png` });
  });

  it("色のトゥイーンとキーのハンドルで、時刻を変える。色のキーは、バーの上で追加し、引き離して消す（SPEC 14.3）", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="glow"]').click();
    const field = page.locator('[data-field="color"]');
    const handle = (index: number) => field.locator(`.fx-gradient__handle[data-index="${index}"]`);
    const band = field.locator(".fx-gradient__band");
    const bandAt = async (pos: number, dy = 14): Promise<Point> => {
      const box = (await band.boundingBox())!;
      return { x: box.x + box.width * pos, y: box.y + dy };
    };

    // ---- トゥイーン ----
    await field.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /トゥイーン/ }).click();
    let text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "from": "#ffffff", "to": "#ffffff" }');
    const tween = text;
    // ハンドルは、始まりと終わりの 2 つ。追加することも、消すこともできない。
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(2);
    expect(await handle(0).getAttribute("aria-label")).toBe("始まり。時刻 0");
    expect(await handle(1).getAttribute("aria-label")).toBe("終わり。時刻 1");
    const over = await bandAt(0.5);
    await page.mouse.move(over.x, over.y);
    expect(await field.locator(".fx-gradient__handle--still").count()).toBe(0);
    await page.mouse.click(over.x, over.y);
    expect(await saved()).toBe(tween);

    // 始まりのハンドルを、時刻 0.4 へ。フレームの時刻に吸いつく。ドラッグ中は、ファイルに書かない。
    const first = await centerOf(handle(0));
    await dragTo(first, { x: (await bandAt(0.41)).x, y: first.y }, async () => {
      expect(readFileSync(file, "utf8")).toBe(tween);
      expect(await handle(0).getAttribute("aria-label")).toBe("始まり。時刻 0.4");
      expect(await page.getByLabel("始まり", { exact: true }).inputValue()).toBe("0.4");
    });
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "from": "#ffffff", "to": "#ffffff", "start": 0.4 }');
    await button("元に戻す").click();
    expect(await saved()).toBe(tween);
    await button("やり直す").click();
    await saved();

    // 終わりは、始まりより手前へは行かない。1 フレームより近くへも、寄せられない。下へ引き離しても、消えない。
    const last = await centerOf(handle(1));
    await dragTo(last, { x: (await bandAt(0)).x, y: last.y + 70 });
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "from": "#ffffff", "to": "#ffffff", "start": 0.4, "end": 0.4667 }');
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(2);

    // キーボード。左右の矢印で 1 フレーム。
    await handle(0).focus();
    await page.keyboard.press("ArrowLeft");
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"start": 0.3333, "end": 0.4667 }');

    // ---- キー ----
    await field.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /キー/ }).click();
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [1, "#ffffff"]] }');
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(2);
    expect(await field.getByText("選んでいるキー（1 つ目）").count()).toBe(1);

    // バーの上にポインタを置くと、追加する時刻（フレームに吸いつく）と、その時の色を出す。クリックで、キーを追加する。
    const at = await bandAt(0.61);
    await page.mouse.move(at.x, at.y);
    expect(await field.getByText("時刻 0.6　#ffffff").count()).toBe(1);
    await page.mouse.click(at.x, at.y);
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.6, "#ffffff"], [1, "#ffffff"]] }');
    await page.mouse.move(at.x, at.y + 300);
    expect(await field.getByText("選んでいるキー（2 つ目）").count()).toBe(1);

    // 選んだキーの色を、調整値にする。ハンドルの下に「$」のマークが出る。
    await page.getByLabel("色", { exact: true }).fill("$color");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.6, "$color"], [1, "#ffffff"]] }');
    expect(await field.locator(".fx-gradient__mark").allTextContents()).toEqual(["$"]);
    expect(await handle(1).getAttribute("aria-label")).toBe("2 つ目のキー。時刻 0.6。調整値 $color");
    const three = text;

    // ハンドルを、時刻 0.2 へ。隣のキーは、追い越せない。
    const second = await centerOf(handle(1));
    await dragTo(second, { x: (await bandAt(0.2)).x, y: second.y }, async () => {
      expect(readFileSync(file, "utf8")).toBe(three);
      expect(await handle(1).getAttribute("aria-label")).toBe("2 つ目のキー。時刻 0.2。調整値 $color");
      expect(await page.getByLabel("時刻", { exact: true }).inputValue()).toBe("0.2");
    });
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.2, "$color"], [1, "#ffffff"]] }');
    const third = await centerOf(handle(2));
    await dragTo(third, { x: (await bandAt(0)).x, y: third.y });
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.2, "$color"], [0.2, "#ffffff"]] }');
    await button("元に戻す").click();
    await saved();

    // 選んだキーの「次のキーまでの動き」。キーボードの矢印で 1 フレーム。
    await handle(1).focus();
    await page.keyboard.press("ArrowRight");
    await field.getByRole("button", { name: /^次のキーまでの動き/ }).click();
    await page.getByRole("menuitemradio", { name: "outQuad", exact: true }).click();
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.2667, "$color", "outQuad"], [1, "#ffffff"]] }');
    const eased = text;

    // ハンドルを、バーから下へ引き離すと、そのキーを消す。元に戻すのは 1 回。
    const away = await centerOf(handle(1));
    await dragTo(away, { x: away.x + 4, y: away.y + 70 }, async () => {
      expect(readFileSync(file, "utf8")).toBe(eased);
      expect(await field.getByText("指を離すと、このキーを削除します。").count()).toBe(1);
    });
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [1, "#ffffff"]] }');
    await button("元に戻す").click();
    expect(await saved()).toBe(eased);

    // 「このキーを削除」。キーは 1 個より少なくできない（引き離しても、消えない）。
    await button("このキーを削除").click();
    await button("このキーを削除").click();
    text = await saved();
    expect(lineOf(text, "glow")).toMatch(/"color": \{ "keys": \[\[[0-9.]+, "[^"]+"(, "outQuad")?\]\] \}/);
    expect(await button("このキーを削除").isDisabled()).toBe(true);
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(1);
    const only = await centerOf(handle(0));
    await dragTo(only, { x: only.x, y: only.y + 70 });
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(1);
    text = await saved();

    // 1 キー 1 行の並びは、折りたたんで残してある。変わったのは、glow の 1 行だけ。検証を通る。
    await button("キーの一覧（1 個）").click();
    expect(await page.locator(".fx-remove").count()).toBe(1);
    expect(changedLines(shockwave, text)).toHaveLength(1);
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-color-keys.png` });
  });


  it("粒の補助線を、プレビューに重ねる。出す、消すを切り替える。絵にも、ファイルにも入らない（SPEC 14.4）", async () => {
    await openEditor("sparks.fx.json");
    const original = readFileSync(file, "utf8");
    const trace = traceGuides(validateText(original, registry).graph!, registry, "sparks")!;
    const expected = (frame: number): [string, number, number][] => trace.frames[frame]!.map((point): [string, number, number] => [point.key, point.x, point.y]).sort((a, b) => (a[0] < b[0] ? -1 : 1));

    // 既定は、出さない。
    const toggle = guideToggle(".fx-stage");
    expect(await toggle.isDisabled()).toBe(false);
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator(".fx-guides").count()).toBe(0);
    await button("フレーム 9").click();
    const zoom = await page.getByLabel("拡大率").textContent();
    const picture = await preview();

    // 出す。粒ごとに、点、矢印、道筋。粒が出る位置に、十字。
    await toggle.click();
    expect(await toggle.getAttribute("aria-pressed")).toBe("true");
    const stage = (what: string) => page.locator(`.fx-stage [data-guide="${what}"]`);
    expect(trace.frames[8]!.length).toBeGreaterThan(20);
    expect(await stage("point").count()).toBe(trace.frames[8]!.length);
    expect(await stage("arrow").count()).toBe(trace.frames[8]!.length);
    expect(await stage("past").count()).toBe(1);
    expect(await stage("future").count()).toBe(1);
    expect(await stage("origin").count()).toBe(1);
    // 粒の絵（streak）は、中央に描いてある。ずれの線も、通知も出ない。読み方だけが出る。
    expect(await stage("offset").count()).toBe(0);
    expect(await page.locator(".fx-guide-note").count()).toBe(0);
    expect(await page.locator(".fx-stage .fx-guide-legend").textContent()).toBe(LEGEND);

    // 点は、core が求めた粒の位置（そのノードの出力での位置）に出る。
    const shown = await guidePoints(".fx-stage");
    const wanted = expected(8);
    expect(shown.map((point) => point[0])).toEqual(wanted.map((point) => point[0]));
    shown.forEach((point, index) => {
      expect(Math.abs(point[1] - wanted[index]![1])).toBeLessThan(0.001);
      expect(Math.abs(point[2] - wanted[index]![2])).toBeLessThan(0.001);
    });

    // 補助線は、絵と同じ大きさで重ね、絵の枠で切る（粒がキャンバスの外へ出ても、見出しや、読み方の文に重ならない）。
    const overlay = (scope: string): Promise<{ overflow: string; fits: boolean }> =>
      page.evaluate(`(() => {
        const svg = document.querySelector(${JSON.stringify(`${scope} .fx-guides`)});
        const frame = svg.parentElement.getBoundingClientRect();
        const box = svg.getBoundingClientRect();
        const near = (a, b) => Math.abs(a - b) < 0.5;
        return { overflow: getComputedStyle(svg).overflow, fits: near(box.left, frame.left) && near(box.top, frame.top) && near(box.width, frame.width) && near(box.height, frame.height) };
      })()`);
    expect(await overlay(".fx-stage")).toEqual({ overflow: "hidden", fits: true });

    // 絵には入らない（画面に重ねるだけ）。絵の大きさも、ファイルも変わらない。
    expect(await preview()).toBe(picture);
    expect(await page.getByLabel("拡大率").textContent()).toBe(zoom);
    expect(readFileSync(file, "utf8")).toBe(original);

    // フレームを変えると、そのフレームの粒になる。再生している間も出る。
    await button("フレーム 14").click();
    expect(await stage("point").count()).toBe(trace.frames[13]!.length);
    expect(trace.frames[13]!.length).not.toBe(trace.frames[8]!.length);
    await button("再生").click();
    await page.waitForTimeout(200);
    expect(await page.locator(".fx-stage .fx-guides").count()).toBe(1);
    await button("停止").click();

    // 「グラフ」画面の小さいプレビューにも、同じものが出る。切り替えは、どちらのボタンでもできる。
    await button("フレーム 9").click();
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await guideToggle(".fx-mini").getAttribute("aria-pressed")).toBe("true");
    const mini = await guidePoints(".fx-mini");
    expect(mini).toHaveLength(wanted.length);
    mini.forEach((point, index) => {
      expect(Math.abs(point[1] - wanted[index]![1])).toBeLessThan(0.001);
      expect(Math.abs(point[2] - wanted[index]![2])).toBeLessThan(0.001);
    });
    expect(await page.locator(".fx-mini .fx-guide-legend").count()).toBe(1);
    expect(await overlay(".fx-mini")).toEqual({ overflow: "hidden", fits: true });

    // 選んだ状態は、ブラウザに覚えておく。読み込み直しても、出たまま。
    await page.reload();
    await page.locator('.fx-app[data-phase="ready"]').waitFor();
    await page.locator(".fx-view__canvas").waitFor();
    expect(await guideToggle(".fx-stage").getAttribute("aria-pressed")).toBe("true");
    await page.locator(".fx-stage .fx-guides").waitFor();

    // 消す。
    await guideToggle(".fx-stage").click();
    expect(await page.locator(".fx-guides").count()).toBe(0);
    expect(await page.locator(".fx-guide-legend").count()).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    if (process.env.EDITOR_SCREENSHOT) {
      await guideToggle(".fx-stage").click();
      await button("フレーム 9").click();
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-guides.png` });
    }
  });

  it("粒の絵がずれているとき、後ろのノードが絵を動かすときに、プレビューの下で通知する（SPEC 14.4）", async () => {
    await openEditor("sparks.fx.json");
    const original = readFileSync(file, "utf8");
    await button("フレーム 9").click();
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await guideToggle(".fx-mini").click();
    const mini = (what: string) => page.locator(`.fx-mini [data-guide="${what}"]`);
    const points = await mini("point").count();
    expect(points).toBeGreaterThan(20);
    expect(await page.locator(".fx-guide-note").count()).toBe(0);

    // 粒の絵を、キャンバスの中央からずれた絵（flash。中心が [0.5, 0.6]）に替える。
    await page.locator('[data-node="sparks"]').click();
    await page.locator('[data-field="in"]').getByRole("button", { name: "つなぐノード" }).click();
    await page.getByRole("menuitemradio", { name: "flash shape.circle", exact: true }).click();
    let text = await saved();
    expect(lineOf(text, "sparks")).toBe('"sparks": {');
    expect(text).toContain('"in": "flash",');
    const note = page.locator('.fx-mini .fx-guide-note[data-kind="offset"]');
    await note.waitFor();
    expect(await note.locator(".fx-guide-note__title").textContent()).toBe("粒の絵（flash）が、中央から下へ 0.10 ずれています");
    expect(await note.locator(".fx-guide-note__body").textContent()).toBe("絵は、粒の位置からずれて出ます。align がオンなので、進む向きに合わせて、粒の位置のまわりを回ります。");
    // 粒の位置から、絵の中心まで、線を引く。絵の中心に、輪。
    expect(await mini("offset").count()).toBe(1);
    expect(await mini("center").count()).toBe(points);
    // 絵の中心は、粒の位置から、ずれ × 大きさ だけ離れている（0.10 × 大きさ。192px の絵で、数 px から 19px）。
    const gaps: number[] = await page.evaluate(`(() => {
      const svg = document.querySelector(".fx-mini .fx-guides");
      const at = (kind) => [...svg.querySelectorAll('[data-guide="' + kind + '"]')].map((node) => [Number(node.getAttribute("cx")), Number(node.getAttribute("cy"))]);
      const from = at("point");
      return at("center").map((center, index) => Math.hypot(center[0] - from[index][0], center[1] - from[index][1]));
    })()`);
    expect(Math.max(...gaps)).toBeLessThan(0.1 * 192 + 0.5);
    expect(Math.min(...gaps)).toBeGreaterThan(2);

    // align を外すと、絵は回らない。通知の 2 行目が変わる。
    await page.locator('[data-field="align"]').getByRole("switch").click();
    await saved();
    await page.locator(".fx-mini .fx-guide-note__body", { hasText: "そのずれの量だけずれて出ます" }).waitFor();
    expect(await note.locator(".fx-guide-note__body").textContent()).toBe("絵は、粒の位置から、そのずれの量だけずれて出ます。");
    // 「調整」画面のプレビューの下にも、同じ通知が出る。
    await button("調整").click();
    expect(await page.locator(".fx-stage .fx-guide-note__title").textContent()).toBe("粒の絵（flash）が、中央から下へ 0.10 ずれています");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // 元に戻すと、通知も、ずれの線も消える。
    await button("元に戻す").click();
    await button("元に戻す").click();
    expect(await saved()).toBe(original);
    await page.locator(".fx-mini .fx-guide-note").waitFor({ state: "detached" });
    expect(await mini("offset").count()).toBe(0);

    // 粒のノードの後ろに、絵を動かすノード（変形）を置く。出力につながらない粒のノードも、追加しておく。
    const moved = original
      .replace('"tails": { "type": "filter.trail", "in": "sparks",', '"shake": { "type": "transform.affine", "in": "sparks", "translate": [0.09, 0.05] },\n    "tails": { "type": "filter.trail", "in": "shake",')
      .replace('    "tails": {', '    "extra": { "type": "particle.simulate", "in": "streak", "count": 3, "seed": 2 },\n    "tails": {');
    expect(moved).toContain('"shake"');
    expect(moved).toContain('"extra"');
    writeFileSync(file, moved);
    const moving = page.locator('.fx-mini .fx-guide-note[data-kind="moving"]');
    await moving.waitFor();
    expect(await moving.locator(".fx-guide-note__title").textContent()).toBe("補助線は、絵とずれています");
    expect(await moving.locator(".fx-guide-note__body").textContent()).toBe("sparks の後ろの shake（transform.affine）が、絵を動かしています。補助線は、sparks の出力での位置です。");

    // 出すのは、出力につながる粒のノードの全部。粒のノードを選んでいる間は、そのノードだけ（出力につながっていなくても出す）。
    const nodes = (): Promise<(string | null)[]> => page.locator(".fx-mini [data-guide-node]").evaluateAll((groups) => groups.map((group) => group.getAttribute("data-guide-node")));
    await page.locator(".react-flow__pane").click({ position: { x: 20, y: 500 } });
    expect(await nodes()).toEqual(["sparks"]);
    await page.locator('[data-node="extra"]').click();
    expect(await nodes()).toEqual(["extra"]);
    expect(await page.locator(".fx-mini .fx-guide-note").count()).toBe(0);
    await page.locator('[data-node="tint"]').click();
    expect(await nodes()).toEqual(["sparks"]);

    // ここまで、画面からは何も書いていない（ファイルは、外部で書いた内容のまま）。
    expect(readFileSync(file, "utf8")).toBe(moved);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-guides-moving.png` });
  });

  it("連番をつないだ粒の補助線には、絵の中心のずれを出さない（SPEC 14.4、14.7）", async () => {
    await openEditor("flipbook-mist.fx.json");
    const { big, small } = Object.fromEntries(["big", "small"].map((id) => [id, traceGuides(validateText(readFileSync(file, "utf8"), registry).graph!, registry, id)!]));
    await button("フレーム 9").click();
    await guideToggle(".fx-stage").click();
    const stage = (what: string) => page.locator(`.fx-stage [data-guide="${what}"]`);
    await stage("point").first().waitFor();
    expect(await stage("point").count()).toBe(big!.frames[8]!.length + small!.frames[8]!.length);
    expect(await stage("offset").count()).toBe(0);
    expect(await page.locator('.fx-guide-note[data-kind="offset"]').count()).toBe(0);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-guides-flipbook.png` });
  });

  it("補助線を出せるノードがなければ、「補助線」を押せない", async () => {
    await openEditor("shockwave.fx.json");
    expect(await guideToggle(".fx-stage").isDisabled()).toBe(true);
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await guideToggle(".fx-mini").isDisabled()).toBe(true);
    expect(await page.locator(".fx-guides").count()).toBe(0);
  });

});
