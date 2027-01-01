import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type EditorServer } from "../src/editor/server";
import { REFLECT_MS, centerOf, changedLines, lineOf, type Point } from "./editor-harness";
import { root, runCli } from "./helpers";

describe("エディタの画面（ヘッドレス Chromium: 2層・Wave 6〜11）", () => {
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
  it("キャラ重ね（--ref）と 2 層プレビュー（全体／手前／奥）を切り替えられる。ファイルもプレビュー画像も汚さない", async () => {
    const original = readFileSync(join(root, "examples/wrap-aura.fx.json"), "utf8");
    await openEditor("wrap-aura.fx.json", original, "silhouette");
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");

    // 起動時の --ref silhouette が反映され、奥と手前の 2 枚の canvas の間にシルエットが挟まる。
    await page.locator(".fx-view__back").waitFor();
    expect(await page.locator('.fx-view__frame [data-ref="silhouette"]').count()).toBe(1);
    const layerGroup = page.getByRole("group", { name: "表示する層" });
    expect(await layerGroup.getByRole("button").allTextContents()).toEqual(["全体", "手前", "奥"]);
    expect(await layerGroup.getByRole("button", { name: "全体" }).getAttribute("aria-pressed")).toBe("true");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wrap-tune.png` });

    // 層を 手前 → 奥 → 全体 と切り替えられる。
    await layerGroup.getByRole("button", { name: "手前" }).click();
    expect(await page.locator(".fx-view__back").count()).toBe(0);
    expect(await page.locator(".fx-view__canvas").count()).toBe(1);
    await layerGroup.getByRole("button", { name: "奥" }).click();
    expect(await page.locator(".fx-view__back").count()).toBe(1);
    expect(await page.locator(".fx-view__canvas").count()).toBe(0);
    await layerGroup.getByRole("button", { name: "全体" }).click();
    expect(await page.locator(".fx-view__back").count()).toBe(1);
    expect(await page.locator(".fx-view__canvas").count()).toBe(1);

    // キャラ重ねメニューで なし / シルエット を切り替えても、canvas の絵もグラフファイルも変わらない。
    const before = await preview();
    await page.getByRole("button", { name: "キャラ重ね" }).click();
    await page.getByRole("menuitemradio", { name: "なし" }).click();
    expect(await page.locator(".fx-view__frame .fx-ref").count()).toBe(0);
    expect(await preview()).toBe(before);
    await page.getByRole("button", { name: "キャラ重ね" }).click();
    await page.getByRole("menuitemradio", { name: "シルエット" }).click();
    expect(await page.locator('.fx-view__frame [data-ref="silhouette"]').count()).toBe(1);

    // 「グラフ」画面の小さいプレビューでも、2 層とキャラ重ね、層切り替えが出る。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator('.fx-mini [data-ref="silhouette"]').count()).toBe(1);
    expect(await page.locator(".fx-mini .fx-mini__back").count()).toBe(1);
    expect(await page.locator(".fx-mini").getByRole("group", { name: "表示する層" }).count()).toBe(1);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wrap-graph.png` });

    // 確認用の操作は一切ファイルに書き込まない（設計の柱 1）。
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("サーバーの --ref に PNG を渡すと、/api/ref/ から配信されカスタム参照キャラとして表示される", async () => {
    const original = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    await openEditor("shockwave.fx.json", original, join(root, "examples/assets/slime.png"));
    await page.locator('.fx-view__frame [data-ref="custom"] img').waitFor();
    await expect
      .poll(() => page.evaluate('(() => { const img = document.querySelector(\'.fx-view__frame [data-ref="custom"] img\'); return img !== null && img.complete && img.naturalWidth > 0; })()'))
      .toBe(true);
    // 1 層グラフなので「表示する層」切り替えは出ない。
    expect(await page.getByRole("group", { name: "表示する層" }).count()).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("スロー再生・キーボード操作・オニオンスキン・選択ノードのソロプレビュー・リアルタイム描画警告・基準点編集が動く（Wave 6）", async () => {
    const original = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    await openEditor("shockwave.fx.json", original);
    await page.locator(".fx-frame").nth(15).waitFor();

    // 1. キーボードショートカット（. / , / ArrowRight / End / Home / Space）。
    await page.locator(".fx-view").click();
    await page.keyboard.press(".");
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("2 / 16");
    await page.keyboard.press("ArrowRight");
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("3 / 16");
    await page.keyboard.press(",");
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("2 / 16");
    await page.keyboard.press("End");
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("16 / 16");
    await page.keyboard.press("Home");
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("1 / 16");
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "停止", exact: true }).waitFor();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "再生", exact: true }).waitFor();

    // 2. 再生速度（0.25× / 0.5× / 1×）を切り替えられる。
    await page.locator('[data-testid="speed"]').click();
    await page.getByRole("menuitemradio", { name: "0.25×（スロー）" }).click();
    expect(await page.locator('[data-testid="speed"]').textContent()).toBe("0.25×");

    // 3. オニオンスキン（「前後」）。オンにすると前後フレームの canvas が重なり、オフで消える。ファイルは汚さない。
    await page.keyboard.press("Home");
    await page.keyboard.press(".");
    await page.keyboard.press(".");
    expect(await page.locator(".fx-onion").count()).toBe(0);
    await page.getByRole("button", { name: "オニオンスキン" }).click();
    expect(await page.getByRole("button", { name: "オニオンスキン" }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".fx-onion").count()).toBe(2);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave6-tune.png` });
    await page.getByRole("button", { name: "オニオンスキン" }).click();
    expect(await page.locator(".fx-onion").count()).toBe(0);

    // 4. グラフ画面での選択ノードのソロプレビュー。
    await button("グラフ").click();
    await page.locator('[data-node="ring"] canvas').waitFor();
    const finalPic = await page.evaluate('document.querySelector(".fx-mini__frame canvas").toDataURL()');
    await page.locator('[data-node="ring"]').click();
    const soloGroup = page.getByRole("group", { name: "プレビュー対象" });
    await soloGroup.getByRole("button", { name: "選択" }).click();
    expect(await page.locator('[data-testid="solo-label"]').textContent()).toBe("ring の出力");
    const soloPic = await page.evaluate('document.querySelector(".fx-mini__frame canvas").toDataURL()');
    // ring は白いグレースケールのリングなので、色付け・グロー後の最終出力とは異なる。
    expect(soloPic).not.toBe(finalPic);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave6-solo.png` });
    await soloGroup.getByRole("button", { name: "最終" }).click();
    expect(await page.evaluate('document.querySelector(".fx-mini__frame canvas").toDataURL()')).toBe(finalPic);
    // ここまでの確認操作はすべて UI 状態のみ。ファイルは 1 バイトも変わらない。
    expect(readFileSync(file, "utf8")).toBe(original);

    // 5. 基準点（canvas.anchor）の編集とプレビュー上の十字マーカー。
    await button("調整").click();
    await page.locator(".fx-view__canvas").waitFor();
    expect(await page.locator('[data-anchor="true"]').count()).toBe(0);
    await page.getByLabel("基準点の Y").fill("0.85");
    await page.keyboard.press("Enter");
    const savedAnchor = await saved();
    expect(savedAnchor).toContain('"anchor": [0.5, 0.85]');
    await page.locator('[data-anchor="true"]').waitFor();
    await page.getByLabel("基準点の Y").fill("0.5");
    await page.keyboard.press("Enter");
    expect(await saved()).toBe(original);
    expect(await page.locator('[data-anchor="true"]').count()).toBe(0);

    // 6. リアルタイム描画警告（端切れ W_CLIPPED とフィルムストリップの端切れインジケータ）。
    const clippedGraph = readFileSync(join(root, "examples/trim-additive.fx.json"), "utf8").replace('"value": 0.27', '"value": 0.45');
    writeFileSync(file, clippedGraph);
    await page.locator('[data-testid="render-warnings"]').waitFor({ timeout: REFLECT_MS });
    expect(await page.locator('[data-clipped="true"]').count()).toBeGreaterThan(0);
    await page.locator('[data-testid="render-warnings"]').click();
    const dialog = page.getByRole("dialog", { name: "描画警告" });
    expect(await dialog.textContent()).toContain("W_CLIPPED");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave6-warnings.png` });
    // 警告内のフレームボタンを押すとそのフレームへジャンプして閉じる。
    const firstFrameBtn = dialog.locator(".fx-problem__frames button").first();
    const labelText = (await firstFrameBtn.textContent()) ?? "";
    const targetFrame = Number(labelText.replace(/\D+/g, ""));
    await firstFrameBtn.click();
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe(`${targetFrame} / 12`);
  });

  it("立体の断面の端切れ（W_SLICE_CLIPPED）が、描画警告に出る", async () => {
    // 断面の円が、フレーム 2 以降で断面の端に達する。画面では小さくして、キャンバスの端には達しないようにする。
    const graph = {
      version: 1,
      canvas: { size: [64, 64], frames: 4, loop: true },
      nodes: {
        disc: { type: "shape.circle", radius: "0.2 + 0.4 * step(1.5, frame)" },
        body: { type: "image.volume", in: "disc", slices: 8 },
        small: { type: "transform.affine", in: "body", scale: 0.4 },
        out: { type: "output.spritesheet", in: "small" },
      },
    };
    await openEditor("volume.fx.json", JSON.stringify(graph, null, 2));
    await page.locator('[data-testid="render-warnings"]').click();
    const dialog = page.getByRole("dialog", { name: "描画警告" });
    const text = (await dialog.textContent()) ?? "";
    expect(text).toContain("W_SLICE_CLIPPED");
    expect(text).not.toContain("W_CLIPPED");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-volume-warnings.png` });
    // 画面のフレーム番号は 1 始まり。
    await dialog.getByRole("button", { name: "フレーム 3", exact: true }).click();
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("3 / 4");
  });

  it("ノード複製・線の間へのノード挿入・フォルダ内ファイル切り替え・外部変更ビフォーアフター比較が動く（Wave 7）", async () => {
    const shockSrc = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    const orbSrc = readFileSync(join(root, "examples/orb.fx.json"), "utf8");
    writeFileSync(join(dir, "b-orb.fx.json"), orbSrc);
    await openEditor("a-shock.fx.json", shockSrc);
    const fileA = file;
    await page.locator(".fx-frame").nth(15).waitFor();

    // 1. フォルダ内に 2 ファイルあるので、TopBar にファイル切り替えメニューが出る。
    const switcher = page.getByRole("button", { name: "ファイルを切り替え" });
    expect(await switcher.textContent()).toContain("a-shock.fx.json");
    await switcher.click();
    await page.getByRole("menuitemradio", { name: "b-orb.fx.json" }).click();
    await expect.poll(async () => (await switcher.textContent())?.trim()).toBe("b-orb.fx.json");
    expect(await page.locator(".fx-frame").count()).toBe(12);
    // a-shock.fx.json に戻す。
    await switcher.click();
    await page.getByRole("menuitemradio", { name: "a-shock.fx.json" }).click();
    await expect.poll(async () => (await switcher.textContent())?.trim()).toBe("a-shock.fx.json");
    await page.locator(".fx-frame").nth(15).waitFor();

    // 2. 外部変更ビフォー・アフター比較。外部から色を青へ変えると「変更前」トグルが出現し、
    // プレビュー絵を切り替えられる（ファイルは変更後のまま）。
    await page.locator(".fx-frame").nth(4).click();
    const beforeCanvas = await page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()');
    const blueShock = shockSrc.replace("#ffb347", "#3090ff");
    writeFileSync(fileA, blueShock);
    await page.locator('[data-kind="external"]').waitFor({ timeout: REFLECT_MS });
    await expect.poll(() => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()')).not.toBe(beforeCanvas);
    const afterCanvas = await page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()');

    await page.getByRole("button", { name: "外部変更前と比較" }).click();
    await page.locator('[data-testid="compare-banner"]').waitFor();
    await expect.poll(() => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()')).toBe(beforeCanvas);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave7-compare.png` });
    // ファイル自体は変更後のまま（設計の柱 1）。
    expect(readFileSync(fileA, "utf8")).toBe(blueShock);
    await page.getByRole("button", { name: "変更後に戻す" }).click();
    await expect.poll(() => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()')).toBe(afterCanvas);
    expect(await page.locator('[data-testid="compare-banner"]').count()).toBe(0);

    // 3. グラフ画面でのノード複製 & 線の間へのノード挿入。
    await button("グラフ").click();
    await page.locator('[data-node="glow"] canvas').waitFor();
    await page.locator('[data-node="glow"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "複製する" }).click();
    await page.locator('[data-node="glow2"]').waitFor();
    expect(await saved()).toContain('"glow2":');

    // 線の右クリックメニューから「間にノードを挟む…」で tint → glow の間に color.hsv を挟む。
    const edgePath = page.locator('[data-id="tint>glow.in"] .react-flow__edge-interaction');
    await edgePath.click({ button: "right", force: true });
    await page.getByRole("menuitem", { name: "間にノードを挟む…" }).click();
    const insertDialog = page.getByRole("dialog", { name: "間に挟むノードを選ぶ" });
    await insertDialog.getByLabel("ノードの種類を探す").fill("color.hsv");
    await insertDialog.locator(".fx-palette__item").first().click();
    await page.locator('[data-node="hsv"]').waitFor();
    const afterInsert = await saved();
    expect(afterInsert).toContain('"hsv": { "type": "color.hsv", "in": "tint" }');
    expect(afterInsert).toContain('"in": "hsv"');
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave7-graph.png` });
    expect(runCli("validate", fileA).status).toBe(0);
  });

  it("ピクセル・UV スポイトと複数ノード・タイミング一覧（スクラブ・バー端ドラッグ・ノードへジャンプ）が動く（Wave 8）", async () => {
    const shockSrc = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    await openEditor("shockwave.fx.json", shockSrc);
    await page.locator(".fx-frame").nth(15).waitFor();

    // 1. スポイト（PixelProbe）。フレーム 4 の明るいリング上へカーソルを合わせてクリック固定する。
    await page.locator(".fx-frame").nth(4).click();
    await page.getByRole("button", { name: "色と座標を調べる" }).click();
    await page.locator('[data-testid="probe-bar"]').waitFor();
    const stageFrame = page.locator(".fx-view__frame");
    const frameBox = (await stageFrame.boundingBox())!;
    await page.mouse.move(frameBox.x + frameBox.width * 0.5, frameBox.y + frameBox.height * 0.5);
    await page.locator('[data-testid="probe-hex"]').waitFor();
    expect(await page.locator('[data-testid="probe-hex"]').textContent()).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
    expect(await page.locator('[data-testid="probe-px"]').textContent()).toMatch(/^px \(\d+, \d+\)$/);
    expect(await page.locator('[data-testid="probe-uv"]').textContent()).toMatch(/^UV \[[0-9.]+, [0-9.]+\]$/);
    // クリックで固定すると「固定中」バッジが出て、カーソルを離しても表示が保たれる。
    await page.mouse.click(frameBox.x + frameBox.width * 0.72, frameBox.y + frameBox.height * 0.5);
    await page.getByRole("button", { name: "固定中 ×" }).waitFor();
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave8-probe.png` });
    }
    // スポイト操作は UI 状態のみ。ファイルは 1 バイトも変わらない。
    expect(readFileSync(file, "utf8")).toBe(shockSrc);
    await page.getByRole("button", { name: "色と座標を調べる" }).click();

    // 2. 複数ノード・タイミング一覧（TimelinePanel）。
    await page.getByRole("button", { name: "タイミング一覧" }).click();
    await page.locator('[data-testid="timeline-panel"]').waitFor();
    await page.locator('[data-testid="tl-track-fade-opacity"]').waitFor();
    await page.locator('[data-testid="tl-track-ring-radius"]').waitFor();

    // ルーラーをクリックしてフレームをスクラブできる。
    const ruler = page.locator('[data-testid="tl-ruler"]');
    const rulerBox = (await ruler.boundingBox())!;
    await page.mouse.click(rulerBox.x + rulerBox.width * 0.5, rulerBox.y + rulerBox.height * 0.5);
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("9 / 16");

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave8-timeline.png` });
    }

    // fade.opacity の開始ハンドル（現在 0.5）を 0.2 付近へドラッグ。1 回の保存 & 1 回の Undo で戻る。
    const startHandle = page.locator('[data-testid="tl-handle-start-fade-opacity"]');
    const fromPt = await centerOf(startHandle);
    const lane = page.locator('[data-testid="tl-track-fade-opacity"] .fx-tl__lane');
    const laneBox = (await lane.boundingBox())!;
    await dragTo(fromPt, { x: laneBox.x + laneBox.width * 0.2, y: fromPt.y }, async () => {
      // ドラッグ中はファイルへ書かない。
      expect(readFileSync(file, "utf8")).toBe(shockSrc);
    });
    const afterDrag = await saved();
    expect(changedLines(shockSrc, afterDrag)).toHaveLength(1);
    expect(lineOf(afterDrag, "fade")).toContain('"start": 0.2');
    expect(runCli("validate", file).status).toBe(0);

    // 元に戻す 1 回で元のファイルへ完全に戻る。
    await button("元に戻す").click();
    expect(await saved()).toBe(shockSrc);

    // トラック名をクリックするとグラフ画面へ移り、そのノードが選ばれる。
    await page.locator('[data-testid="tl-track-fade-opacity"] .fx-tl__label').click();
    await expect.poll(() => page.locator(".fx-inspector__title h2").textContent()).toBe("fade");
  });

  it("2D ライト試照・Timeline v2（keys / particle ドラッグ）・ノード検索（Ctrl+K）・ショートカット（Ctrl+D / F / ?）が動く（Wave 9）", async () => {
    // 1. 2D ライト試照（normal-morph.fx.json）
    const normalSrc = readFileSync(join(root, "examples/normal-morph.fx.json"), "utf8");
    await openEditor("normal-morph.fx.json", normalSrc);
    await page.locator(".fx-frame").nth(11).waitFor();
    await page.locator(".fx-frame").nth(3).click();

    const unlit = await page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()');
    await page.getByRole("button", { name: "2D ライト試照" }).click();
    await page.locator('[data-testid="light-bar"]').waitFor();
    await expect.poll(() => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()')).not.toBe(unlit);

    const frameBox = (await page.locator(".fx-view__frame").boundingBox())!;
    await page.mouse.move(frameBox.x + frameBox.width * 0.25, frameBox.y + frameBox.height * 0.25);
    await page.mouse.click(frameBox.x + frameBox.width * 0.25, frameBox.y + frameBox.height * 0.25);
    const litPinned = await page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()');
    expect(litPinned).not.toBe(unlit);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave9-light.png` });
    }

    // Y 反転トグルで照明が切り替わる。ライト試照はファイルへ一切書き込まない（設計の柱 1）。
    await page.locator('[data-testid="light-bar"]').getByRole("button", { name: "Y 反転" }).click();
    await expect.poll(() => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()')).not.toBe(litPinned);
    expect(readFileSync(file, "utf8")).toBe(normalSrc);
    await page.getByRole("button", { name: "2D ライト試照" }).click();

    // 2. Timeline v2: particle.simulate の start ドラッグ（sparks.fx.json）
    const sparksSrc = readFileSync(join(root, "examples/sparks.fx.json"), "utf8");
    await openEditor("sparks.fx.json", sparksSrc);
    await page.locator(".fx-frame").nth(19).waitFor();
    await page.getByRole("button", { name: "タイミング一覧" }).click();
    await page.locator('[data-testid="timeline-panel"]').waitFor();
    const pHandle = page.locator('[data-testid="tl-handle-start-sparks-start"]');
    await pHandle.waitFor();
    const pFrom = await centerOf(pHandle);
    const pLane = (await page.locator('[data-testid="tl-track-sparks-start"] .fx-tl__lane').boundingBox())!;
    await dragTo(pFrom, { x: pLane.x + pLane.width * 0.26, y: pFrom.y }, async () => {
      expect(readFileSync(file, "utf8")).toBe(sparksSrc);
    });
    const afterParticle = await saved();
    expect(afterParticle).toContain('"start":');
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(sparksSrc);

    // 3. Timeline v2: keys のひし形ドラッグ（recipe-explosion.fx.json）
    const expSrc = readFileSync(join(root, "examples/recipe-explosion.fx.json"), "utf8");
    await openEditor("recipe-explosion.fx.json", expSrc);
    await page.locator(".fx-frame").nth(15).waitFor();
    await page.getByRole("button", { name: "タイミング一覧" }).click();
    await page.locator('[data-testid="timeline-panel"]').waitFor();
    const keyDiamond = page.locator('[data-testid="tl-key-fireShape-radius-1"]');
    await keyDiamond.waitFor();
    const kFrom = await centerOf(keyDiamond);
    const kLane = (await page.locator('[data-testid="tl-track-fireShape-radius"] .fx-tl__lane').boundingBox())!;
    await dragTo(kFrom, { x: kLane.x + kLane.width * 0.6, y: kFrom.y }, async () => {
      expect(readFileSync(file, "utf8")).toBe(expSrc);
    });
    const afterKey = await saved();
    expect(changedLines(expSrc, afterKey)).toHaveLength(1);
    expect(lineOf(afterKey, "fireShape")).toContain('[0.6, "$size"]');
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(expSrc);

    // 4. グラフ画面の高速 UX: Ctrl+K ノード検索ジャンプ、Ctrl+D 複製、F 全体表示、? ショートカット一覧
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    await page.keyboard.press("Control+k");
    const searchDialog = page.locator('[data-testid="node-search"]');
    await searchDialog.waitFor();
    await searchDialog.getByLabel("ノードを検索").fill("shock");
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave9-search.png` });
    }
    await page.keyboard.press("Enter");
    await expect.poll(() => searchDialog.count()).toBe(0);
    await expect.poll(() => page.locator(".fx-inspector__title h2").textContent()).toBe("shock");

    // Ctrl+D で選択中の shock ノードを複製。
    await page.keyboard.press("Control+d");
    await page.locator('[data-node="shock2"]').waitFor();
    expect(await saved()).toContain('"shock2":');
    await button("元に戻す").click();
    expect(await saved()).toBe(expSrc);

    // F で全体表示、? でショートカット一覧を開いて閉じる。
    await page.locator(".react-flow").click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("f");
    await page.keyboard.press("?");
    const shortcuts = page.locator('[data-testid="shortcuts-dialog"]');
    await shortcuts.waitFor();
    expect(await shortcuts.textContent()).toContain("Ctrl / Cmd + K");
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave9-shortcuts.png` });
    }
    await page.keyboard.press("Escape");
    await expect.poll(() => shortcuts.count()).toBe(0);
  });

  it("A/B スナップショット比較・補助グリッド・データフローハイライト・式クイック挿入・フォルダギャラリーが動く（Wave 10）", async () => {
    const sunburstSrc = readFileSync(join(root, "examples/sunburst-rim.fx.json"), "utf8");
    const debrisSrc = readFileSync(join(root, "examples/flipbook-debris.fx.json"), "utf8");
    writeFileSync(join(dir, "b-debris.fx.json"), debrisSrc);
    await openEditor("a-sunburst.fx.json", sunburstSrc);
    const fileA = file;
    await page.locator(".fx-frame").nth(11).waitFor();
    await page.locator(".fx-frame").nth(4).click();

    // 1. 補助グリッド（guides → grid → off）。ファイルには一切書き込まない（設計の柱 1）。
    const gridBtn = page.locator('[data-testid="grid-toggle"]');
    await gridBtn.click();
    await expect.poll(() => page.locator('[data-testid="grid-overlay"]').getAttribute("data-grid-mode")).toBe("guides");
    await gridBtn.click();
    await expect.poll(() => page.locator('[data-testid="grid-overlay"]').getAttribute("data-grid-mode")).toBe("grid");
    await gridBtn.click();
    await expect.poll(() => page.locator('[data-testid="grid-overlay"]').count()).toBe(0);
    expect(readFileSync(fileA, "utf8")).toBe(sunburstSrc);

    // 2. A/B スナップショット比較（A 記憶 → 色調整 → ワイプ比較 → 消去 → 元に戻す）。
    await page.locator('[data-testid="ab-capture"]').click();
    await page.locator('[data-testid="ab-bar"]').waitFor();
    // 調整値 color（光の色）を #38e8ff に変えて、金（A）とシアン（B）の差分を作る。
    const colorInput = page.getByLabel("光の色のコード");
    await colorInput.fill("#38e8ff");
    await colorInput.press("Enter");
    expect(await saved()).toContain('"#38e8ff"');

    // 補助ガイドも重ねてワイプ比較を表示。
    await gridBtn.click();
    await page.locator('[data-testid="ab-wipe-btn"]').click();
    await page.locator('[data-testid="ab-layer"]').waitFor();
    const wipe = page.locator('[data-testid="ab-wipe"]');
    await wipe.waitFor();
    expect(await wipe.getAttribute("aria-valuenow")).toBe("50");
    await wipe.focus();
    await page.keyboard.press("ArrowRight");
    expect(await wipe.getAttribute("aria-valuenow")).toBe("55");

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave10-ab.png` });
    }

    // ガイドと A/B 比較を解除し、元に戻すで元のファイルへ完全に戻す。
    await page.locator('[data-testid="ab-clear"]').click();
    await expect.poll(() => page.locator('[data-testid="ab-bar"]').count()).toBe(0);
    await gridBtn.click(); // grid
    await gridBtn.click(); // off
    await button("元に戻す").click();
    expect(await saved()).toBe(sunburstSrc);

    // 3. グラフ画面: 上流・下流データフローハイライト & 式のライブ評価・クイック挿入チップ。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    await page.locator('[data-node="burstAlpha"]').click();
    await expect.poll(() => page.locator('[data-node="burst"]').getAttribute("data-flow")).toBe("upstream");
    expect(await page.locator('[data-node="burstColor"]').getAttribute("data-flow")).toBe("upstream");
    expect(await page.locator('[data-node="burstFade"]').getAttribute("data-flow")).toBe("downstream");
    expect(await page.locator('[data-node="out"]').getAttribute("data-flow")).toBe("downstream");
    expect(await page.locator('[data-node="orbShape"]').getAttribute("data-flow")).toBe("dimmed");
    expect(await page.locator('[data-node="orbRim"]').getAttribute("data-flow")).toBe("dimmed");
    expect(await page.locator('[data-id="burst>burstColor.in"]').getAttribute("class")).toContain("fx-edge--active");
    expect(await page.locator('[data-id="orbShape>orbBase.in"]').getAttribute("class")).toContain("fx-edge--dimmed");

    // 数値式（burst.rotate = "36 * t"）のライブ評価とチップ挿入。
    await page.locator('[data-node="burst"]').click();
    const evalRotate = page.locator('[data-testid="expr-eval-rotate"]');
    await evalRotate.waitFor();
    expect(await evalRotate.textContent()).toContain("=");
    const chipsRotate = page.locator('[data-testid="expr-chips-rotate"]');
    await chipsRotate.waitFor();
    await chipsRotate.scrollIntoViewIfNeeded();
    expect(await chipsRotate.textContent()).toContain("$rays");

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave10-expr.png` });
    }

    await chipsRotate.getByRole("button", { name: "$rays", exact: true }).click();
    const afterChip = await saved();
    expect(afterChip).toContain('"(36 * t) * $rays"');
    expect(runCli("validate", fileA).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(sunburstSrc);

    // 色の式（orbBase.color = "darken($rimColor, 0.72)"）のライブ評価とチップ。
    await page.locator('[data-node="orbBase"]').click();
    await page.locator('[data-testid="expr-eval-color"]').waitFor();
    const chipsColor = page.locator('[data-testid="expr-chips-color"]');
    await chipsColor.waitFor();
    expect(await chipsColor.textContent()).toContain("$rimColor");
    expect(await chipsColor.textContent()).toContain("lighten");

    // 4. フォルダギャラリーオーバーレイ（TopBar「一覧」→ サムネイル描画 → クリックでファイル切替）。
    await page.locator('[data-testid="open-gallery"]').click();
    const gallery = page.locator('[data-testid="gallery-modal"]');
    await gallery.waitFor();
    await page.locator('[data-testid="gallery-card-a-sunburst.fx.json"] canvas').waitFor({ timeout: REFLECT_MS });
    await page.locator('[data-testid="gallery-card-b-debris.fx.json"] canvas').waitFor({ timeout: REFLECT_MS });

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave10-gallery.png` });
    }

    await page.locator('[data-testid="gallery-card-b-debris.fx.json"]').click();
    await expect.poll(() => gallery.count()).toBe(0);
    await expect.poll(async () => (await page.getByRole("button", { name: "ファイルを切り替え" }).textContent())?.trim()).toBe("b-debris.fx.json");
  });

  it("Wave 11: バリアント切替＆保存、タイムラインイベント追加、プレビューギズモ操作、ノード無効化（M）、グループフレーム、ギャラリー複製・書き出し API", async () => {
    const bloomSrc = readFileSync(join(root, "examples/tonemap-bloom.fx.json"), "utf8");
    const metaSrc = readFileSync(join(root, "examples/flow-metaball.fx.json"), "utf8");
    const fileMeta = join(dir, "b-metaball.fx.json");
    writeFileSync(fileMeta, metaSrc);
    await openEditor("a-bloom.fx.json", bloomSrc);
    const fileBloom = file;
    await page.locator(".fx-view__canvas").waitFor();
    await button("フレーム 5").click();

    // 1. バリアントバー: ice ピルでプレビューのみ切替（ファイル未変更）→ 保存で新バリアント追記。
    await page.locator('[data-testid="variant-pill-ice"]').click();
    await page.locator('[data-testid="variant-banner"]').waitFor();
    expect(readFileSync(fileBloom, "utf8")).toBe(bloomSrc);
    await page.locator('[data-testid="variant-pill-default"]').click();
    await expect.poll(() => page.locator('[data-testid="variant-banner"]').count()).toBe(0);

    await page.locator('[data-testid="variant-save-btn"]').click();
    await page.locator('[data-testid="variant-name-input"]').fill("emerald");
    await page.locator('[data-testid="variant-save-confirm"]').click();
    expect(await saved()).toContain('"emerald"');
    await button("元に戻す").click();
    expect(await saved()).toBe(bloomSrc);

    // 2. タイムライン: 既存イベント旗の表示と、現在フレームへの新規イベント追加。
    await button("タイミング一覧").click();
    await page.locator('[data-testid="timeline-panel"]').waitFor();
    await page.locator('[data-testid="tl-event-1"]').waitFor();
    await page.locator('[data-testid="tl-add-event"]').click();
    await page.locator('[data-testid="tl-event-name-input"]').fill("spark");
    await page.locator('[data-testid="tl-event-save"]').click();
    expect(await saved()).toContain('"spark"');
    await button("元に戻す").click();
    expect(await saved()).toBe(bloomSrc);

    // 3. プレビュー空間ギズモ: 基準点ハンドルをドラッグすると canvas.anchor が更新され 1 Undo で戻る。
    await page.locator('[data-testid="gizmo-toggle"]').click();
    const anchorHandle = page.locator('[data-testid="gizmo-anchor"]');
    await anchorHandle.waitFor();

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave11-tune.png` });
    }

    const box = (await anchorHandle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40, { steps: 5 });
    await page.mouse.up();
    const afterAnchor = await saved();
    expect(afterAnchor).toContain('"anchor"');
    await button("元に戻す").click();
    expect(await saved()).toBe(bloomSrc);
    await page.locator('[data-testid="gizmo-toggle"]').click();

    // 4. クイック書き出し API（POST /api/export）が有効な GIF / PNG バイナリを返す。
    const exportStatus = await page.evaluate(async () => {
      const px = new Uint8Array(4 * 4 * 4);
      px.fill(200);
      const b64 = btoa(String.fromCharCode(...px));
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "gif", width: 4, height: 4, fps: 12, loop: true, frames: [b64, b64] }),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, header: String.fromCharCode(...buf.slice(0, 6)) };
    });
    expect(exportStatus.status).toBe(200);
    expect(exportStatus.header).toBe("GIF89a");

    // 5. ギャラリーから b-metaball へ切替 → グラフ画面でグループフレーム & M キーによるノードバイパスを確認。
    await page.locator('[data-testid="open-gallery"]').click();
    await page.locator('[data-testid="gallery-card-b-metaball.fx.json"]').click();
    await expect.poll(async () => (await page.getByRole("button", { name: "ファイルを切り替え" }).textContent())?.trim()).toBe("b-metaball.fx.json");
    file = fileMeta;

    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-testid="group-frame-blobs"]').waitFor();
    await page.locator('[data-testid="group-frame-flow_layer"]').waitFor();

    // outlined ノードを選択して M キーでバイパス（無効化）→ disabled: true が書かれバッジが出る。
    await page.locator('[data-node="outlined"]').click();
    await page.keyboard.press("m");
    await page.locator('[data-node="outlined"][data-disabled="true"]').waitFor();
    const afterMute = await saved();
    expect(afterMute).toContain('"disabled": true');

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave11-graph.png` });
    }

    await button("元に戻す").click();
    expect(await saved()).toBe(metaSrc);

    // 6. ギャラリーから現在のファイルを複製して新規作成＆自動切替。
    await page.locator('[data-testid="open-gallery"]').click();
    await page.locator('[data-testid="gallery-new-btn"]').click();
    await page.locator('[data-testid="gallery-new-name"]').fill("c-cloned.fx.json");
    await page.locator('[data-testid="gallery-create-submit"]').click();
    await expect.poll(async () => (await page.getByRole("button", { name: "ファイルを切り替え" }).textContent())?.trim()).toBe("c-cloned.fx.json");
    expect(readFileSync(join(dir, "c-cloned.fx.json"), "utf8")).toBe(metaSrc);
  });

});
