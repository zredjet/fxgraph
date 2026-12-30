import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type EditorServer } from "../src/editor/server";
import { REFLECT_MS, centerOf } from "./editor-harness";
import { root, runCli } from "./helpers";

describe("エディタの画面（ヘッドレス Chromium: Wave 12〜19）", () => {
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
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  it("Wave 12: Timeline v3（clips・コマ尺）、カスタムベジェ＆式補完、ミニマップ・負荷ヒートマップ・コピー＆貼付・共通部品ライブラリ取込・WebP 書き出し", async () => {
    const ribbonSrc = readFileSync(join(root, "examples/ribbon-slash.fx.json"), "utf8");
    await openEditor("ribbon-w12.fx.json", ribbonSrc);
    await page.locator(".fx-view__canvas").waitFor();

    // 1. Timeline v3: 既存 clips ピル（windup / slash / fade）で区間選択 → 区間外フィルムストリップがディム表示。
    await button("タイミング一覧").click();
    await page.locator('[data-testid="timeline-panel"]').waitFor();
    await page.locator('[data-testid="tl-clip-slash"]').click();
    await expect.poll(() => page.locator(".fx-frame--outside").count()).toBeGreaterThan(0);

    // クリップを新規追加して保存 → 1 Undo で元に戻る。
    await page.locator('[data-testid="tl-add-clip"]').click();
    await page.locator('[data-testid="tl-clip-name-input"]').fill("finish");
    await page.locator('[data-testid="tl-clip-save"]').click();
    expect(await saved()).toContain('"finish"');
    await button("元に戻す").click();
    expect(await saved()).toBe(ribbonSrc);
    await page.locator('[data-testid="tl-clip-all"]').click();

    // コマ尺 2× 設定 → フィルムストリップに 2× バッジが出て frameDurations が保存される。
    await page.locator('[data-testid="tl-dur-2"]').click();
    expect(await saved()).toContain('"frameDurations"');
    await expect.poll(() => page.locator(".fx-frame__dur").count()).toBeGreaterThan(0);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave12-tune.png` });
    }

    await page.locator('[data-testid="tl-dur-reset"]').click();
    expect(await saved()).toBe(ribbonSrc);

    // 2. WebP クイック書き出し API（POST /api/export kind: "webp"）がアニメーション WebP を返す。
    const webpExport = await page.evaluate(async () => {
      const docRef = (globalThis as unknown as { document: { createElement(tag: string): { width: number; height: number; getContext(id: string): { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void }; toDataURL(mime: string, q?: number): string } } }).document;
      const c = docRef.createElement("canvas");
      c.width = 4;
      c.height = 4;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "rgba(40, 200, 255, 0.8)";
      ctx.fillRect(0, 0, 4, 4);
      const dataUrl = c.toDataURL("image/webp", 0.92);
      const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "webp", width: 4, height: 4, fps: 12, loop: true, frameWebps: [b64, b64] }),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, riff: String.fromCharCode(...buf.slice(0, 4)), webp: String.fromCharCode(...buf.slice(8, 12)), vp8x: String.fromCharCode(...buf.slice(12, 16)) };
    });
    expect(webpExport).toEqual({ status: 200, riff: "RIFF", webp: "WEBP", vp8x: "VP8X" });

    // 3. グラフ画面: ミニマップ・ノード負荷ヒートマップ・コピー＆貼付・共通部品ライブラリ取込・式補完＆ライブ診断・カスタムベジェ。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // ミニマップ表示トグル。
    await page.locator('[data-testid="minimap-toggle"]').click();
    await page.locator(".fx-minimap").waitFor();

    // ノード負荷ヒートマップ（profileFrame）。
    await page.locator('[data-testid="profiler-toggle"]').click();
    await page.locator('[data-testid="prof-ribbon"]').waitFor();
    expect(await page.locator('[data-testid="prof-ribbon"]').textContent()).toContain("ms");

    // 共通部品ライブラリ（GET /api/parts-library）からワンクリック取込＋配置。
    await button("ノードを追加").click();
    const libBtn = page.locator('[data-testid="lib-part-glowCore"]');
    await libBtn.waitFor({ timeout: REFLECT_MS });
    await libBtn.click();
    const afterImport = await saved();
    expect(afterImport).toContain('"glowCore"');
    expect(afterImport).toContain('"part.glowCore"');
    await button("元に戻す").click();
    expect(await saved()).toBe(ribbonSrc);

    // Ctrl+C / Ctrl+V でノードをコピー＆貼り付け → 新規ノードが作成され 1 Undo で戻る。
    await page.locator('[data-node="ribbonRim"]').click();
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Control+v");
    await page.locator('[data-node="ribbonRim2"]').waitFor();
    expect(await saved()).toContain('"ribbonRim2"');
    await button("元に戻す").click();
    expect(await saved()).toBe(ribbonSrc);

    // 式オートコンプリート＋ライブ構文診断（ribbon.scroll は "t * 1.6"）。
    await page.locator('[data-node="ribbon"]').click();
    const scrollInput = page.locator('[data-field="scroll"] input');
    await scrollInput.click();
    await scrollInput.fill("smo");
    await page.locator('[data-testid="expr-ac-scroll"]').waitFor();
    expect(await page.locator('[data-testid="expr-ac-scroll"]').textContent()).toContain("smoothstep");
    // 不正な式でライブ診断エラーが出る。
    await scrollInput.fill("unknownFn(t)");
    await page.locator('[data-testid="expr-diag-scroll"]').waitFor();
    await scrollInput.press("Escape");

    // カスタム cubic-bezier イージング適用（ribbon.trimEnd の ease）。
    const trimEndField = page.locator('[data-field="trimEnd"]');
    await trimEndField.getByRole("button", { name: /^動き/ }).click();
    await page.locator('[data-testid="ease-bezier-apply"]').click();
    expect(await saved()).toContain("[0.22, 1, 0.36, 1]");

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave12-graph.png` });
    }

    await button("元に戻す").click();
    expect(await saved()).toBe(ribbonSrc);
  });

  it("Wave 13: バリアント同時比較マトリクス・色覚特性シミュレート・パレットバー・ノード整列・ワンクリック整理が動作する", async () => {
    await openEditor("shatter-flare.fx.json");
    const origSrc = readFileSync(file, "utf8");

    // 1. パレット一覧バーに主要カラーが表示される（UI 専用）。
    await page.locator('[data-testid="palette-bar"]').waitFor();
    expect(await page.locator('[data-testid="palette-chip-48d8ff"]').isVisible()).toBe(true);

    // 2. 色覚特性シミュレーション切替（UI 専用で .fx.json を書き換えない）。
    await page.locator('[data-testid="vision-toggle"]').click();
    await page.locator('[data-testid="vision-mode-protanopia"]').click();
    expect(await page.locator(".fx-view").getAttribute("data-vision-mode")).toBe("protanopia");
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    // 3. バリアント同時比較マトリクス表示（既定 + gold + crimson）。
    await page.locator('[data-testid="variant-matrix-toggle"]').click();
    await page.locator('[data-testid="variant-matrix"]').waitFor();
    expect(await page.locator('[data-testid="variant-matrix-cell-default"]').isVisible()).toBe(true);
    expect(await page.locator('[data-testid="variant-matrix-cell-gold"]').isVisible()).toBe(true);
    expect(await page.locator('[data-testid="variant-matrix-cell-crimson"]').isVisible()).toBe(true);

    if (process.env.EDITOR_SCREENSHOT) {
      await button("フレーム 3").click();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave13-tune.png` });
    }

    // セルクリックで対象バリアントを選択してマトリクスを閉じ、通常色覚に戻す。
    await page.locator('[data-testid="variant-matrix-cell-gold"]').click();
    await page.locator('[data-testid="variant-banner"]').waitFor();
    await page.locator('[data-testid="vision-toggle"]').click();
    await page.locator('[data-testid="vision-mode-normal"]').click();

    // 4. グラフ画面: 複数選択の自動整列バーと、未使用ノードのワンクリック整理。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // 未使用ノードを 1 つ追加して「整理（1）」ボタンが出ることを確認。
    await button("ノードを追加").click();
    await page.getByRole("button", { name: /shape\.rect/ }).click();
    const afterAdd = await saved();
    expect(afterAdd).toContain('"shape.rect"');
    await page.locator('[data-testid="graph-clean-btn"]').waitFor();

    // Ctrl/Cmd+クリックで 3 ノード選択 → 整列バー（8種ボタン）が表示され「上揃え」で layout が揃う。
    await page.locator('[data-node="crystal"]').click();
    await page.locator('[data-node="colored"]').click({ modifiers: ["ControlOrMeta"] });
    await page.locator('[data-node="glint"]').click({ modifiers: ["ControlOrMeta"] });
    await page.locator('[data-testid="graph-align-bar"]').waitFor();
    await page.locator('[data-testid="align-distributeH"]').waitFor();
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave13-graph.png` });
    }
    await page.locator('[data-testid="align-top"]').click();
    const afterAlign = await saved();
    const alignedLayout = (JSON.parse(afterAlign) as { layout?: Record<string, [number, number]> }).layout ?? {};
    expect(alignedLayout.crystal?.[1]).toBe(alignedLayout.colored?.[1]);
    expect(alignedLayout.crystal?.[1]).toBe(alignedLayout.glint?.[1]);

    // ワンクリック整理で追加した未使用ノードが安全に消え、検証も通る。
    await page.locator('[data-testid="graph-clean-btn"]').click();
    const afterClean = await saved();
    expect(afterClean).not.toContain('"shape.rect"');
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
  });

  it("Wave 14: GUI リカラー・ライブ品質スコア＆自動修正・試射（Playtest）モード・工程帯・$param 影響ハイライトが動作する", async () => {
    await openEditor("painterly-crescent.fx.json");
    const origSrc = readFileSync(file, "utf8");
    await page.locator(".fx-frame").nth(13).waitFor();
    await button("フレーム 3").click();

    // 1. ライブ品質スコアバッジ（S グレード）表示＆内訳ポップオーバー（UI 専用）。
    const scoreBadge = page.locator('[data-testid="score-badge"]');
    await scoreBadge.waitFor();
    await expect.poll(() => scoreBadge.textContent()).toMatch(/\d+S/);
    await scoreBadge.click();
    const scorePop = page.locator('[data-testid="score-popover"]');
    await scorePop.waitFor();
    expect(await scorePop.textContent()).toContain("明暗対比");
    expect(await scorePop.textContent()).toContain("時間リズム");
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave14-tune.png` });
    }
    await scoreBadge.click();

    // 2. GUI リカラー（10 テーマ切替→バリアント保存＆直接適用、どちらも 1 Undo で元に戻る）。
    await page.locator('[data-testid="recolor-toggle"]').click();
    await page.locator('[data-testid="recolor-popover"]').waitFor();
    await page.locator('[data-testid="recolor-theme-ice"]').click();
    await page.locator('[data-testid="recolor-save-variant"]').click();
    const withRecolorVar = await saved();
    expect(JSON.parse(withRecolorVar).variants.ice).toBeDefined();
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    await page.locator('[data-testid="recolor-toggle"]').click();
    await page.locator('[data-testid="recolor-theme-poison"]').click();
    await page.locator('[data-testid="recolor-apply"]').click();
    const afterRecolor = await saved();
    expect(afterRecolor).not.toBe(origSrc);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    // 3. 試射（Playtest）モード: クリック発射＆加算合成切替（UI 専用で .fx.json を汚さない）。
    await page.locator('[data-testid="playtest-toggle"]').click();
    await page.locator('[data-testid="playtest-stage"]').waitFor();
    const ptCanvas = page.locator('[data-testid="playtest-canvas"]');
    const ptBox = (await ptCanvas.boundingBox())!;
    await page.mouse.click(ptBox.x + ptBox.width * 0.42, ptBox.y + ptBox.height * 0.48);
    await page.mouse.click(ptBox.x + ptBox.width * 0.62, ptBox.y + ptBox.height * 0.54);
    await page.waitForTimeout(180);
    if (process.env.EDITOR_SCREENSHOT) {
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave14-playtest.png` });
    }
    await page.locator('[data-testid="playtest-additive"]').click();
    await page.locator('[data-testid="playtest-clear"]').click();
    expect(readFileSync(file, "utf8")).toBe(origSrc);
    await page.locator('[data-testid="playtest-toggle"]').click();

    // 4. グラフ画面: $param 影響ハイライトバー＆パイプライン工程帯（どちらも UI 専用）。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    await page.locator('[data-testid="graph-param-bar"]').waitFor();
    await page.locator('[data-testid="param-highlight-bladeColor"]').click();
    await expect.poll(() => page.locator('[data-node="colored"]').getAttribute("class")).toContain("fx-node--param-hit");
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    await page.locator('[data-testid="graph-pipeline-toggle"]').click();
    await page.locator('[data-testid="pipeline-strip"]').waitFor();
    await page.locator('[data-testid="pipeline-stage-crescent"]').waitFor();
    await page.locator('[data-testid="pipeline-stage-painted"]').waitFor();
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave14-graph.png` });
    }
    await page.locator('[data-testid="pipeline-stage-painted"]').click();
    await expect.poll(() => page.locator(".fx-inspector__title h2").textContent()).toBe("painted");
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    // 5. 警告グラフでのワンクリック自動修正（1 Undo で復元）。
    const clippedSrc = JSON.stringify(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 6, fps: 16, loop: false },
        nodes: {
          disc: { type: "shape.circle", center: [0.5, 0.5], radius: 0.49, softness: 0.005 },
          fill: { type: "color.fill", in: "disc", color: "#ffffff" },
          out: { type: "output.spritesheet", in: "fill" },
        },
      },
      null,
      2,
    );
    await openEditor("w14-clipped.fx.json", clippedSrc);
    await page.locator(".fx-frame").nth(5).waitFor();
    await page.locator('[data-testid="score-badge"]').click();
    const fixBtn = page.locator('[data-testid="score-autofix-btn"]');
    await fixBtn.waitFor();
    await fixBtn.click();
    const fixedText = await saved();
    expect(fixedText).not.toBe(clippedSrc);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(clippedSrc);
  });

  it("Wave 15: GUI Evolve 探索モーダル・$param ワンクリック昇格・ラベルドラッグスクラブが動作する", async () => {
    await openEditor("sdf-shock-aura.fx.json");
    const origSrc = readFileSync(file, "utf8");
    await page.locator(".fx-frame").nth(11).waitFor();
    await button("フレーム 4").click();

    // 1. GUI Evolve モーダル（6 候補の決定的変異＋ライブ自動採点ランキング・探索中は .fx.json 未変更）
    await page.locator('[data-testid="evolve-toggle"]').click();
    await page.locator('[data-testid="evolve-modal"]').waitFor();
    await page.locator('[data-testid="evolve-card-5"]').waitFor();
    expect(await page.locator('[data-testid^="evolve-card-"]').count()).toBe(6);
    await expect.poll(() => page.locator('[data-testid="evolve-score-0"]').textContent()).toMatch(/\d+[SABCD]/);
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    // 変異強さ変更・シード再抽選してもファイルは一切汚れない。
    await page.locator('[data-testid="evolve-mutate-0.55"]').click();
    await page.locator('[data-testid="evolve-reroll"]').click();
    expect(await page.locator('[data-testid="evolve-seed-label"]').textContent()).toBe("seed 2");
    await page.locator('[data-testid="evolve-card-5"]').waitFor();
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(180);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave15-evolve.png` });
    }

    // 1 クリックでバリアント保存 → 検証 OK → 閉じて Undo で元のファイルへ完全復元。
    await page.locator('[data-testid="evolve-save-0"]').click();
    const withSavedVar = await saved();
    await page.locator('[data-testid="evolve-notice"]').waitFor();
    const parsedVar = JSON.parse(withSavedVar) as { variants: Record<string, unknown> };
    expect(Object.keys(parsedVar.variants).some((k) => k.startsWith("evolve_s2_"))).toBe(true);
    expect(runCli("validate", file).status).toBe(0);
    await page.locator('[data-testid="evolve-close"]').click();
    await page.locator('[data-testid="evolve-modal"]').waitFor({ state: "detached" });
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    // 再度開いて 1 クリック適用 → params 更新＆モーダル自動クローズ → Undo で完全復元。
    await page.locator('[data-testid="evolve-toggle"]').click();
    await page.locator('[data-testid="evolve-card-0"]').waitFor();
    await page.locator('[data-testid="evolve-apply-0"]').click();
    await page.locator('[data-testid="evolve-modal"]').waitFor({ state: "detached" });
    const afterApply = await saved();
    expect(afterApply).not.toBe(origSrc);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    // 2. Tune 画面の調整値ラベル左右ドラッグスクラブ（ドラッグ中は未保存、離した瞬間に 1 Undo 確定）
    const reachLabel = page.locator('[data-testid="scrub-reachPx"]');
    await reachLabel.waitFor();
    const reachBox = (await reachLabel.boundingBox())!;
    await page.mouse.move(reachBox.x + reachBox.width / 2, reachBox.y + reachBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(reachBox.x + reachBox.width / 2 + 40, reachBox.y + reachBox.height / 2, { steps: 5 });
    expect(readFileSync(file, "utf8")).toBe(origSrc);
    await page.mouse.up();
    const afterTuneScrub = await saved();
    const nextReach = (JSON.parse(afterTuneScrub) as { params: { reachPx: { value: number } } }).params.reachPx.value;
    expect(nextReach).toBeGreaterThan(24);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    // 3. グラフ画面: インスペクタ「$↑」ワンクリック昇格＆数値ラベルドラッグスクラブ
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="ripples"]').click();
    const promoteBtn = page.locator('[data-testid="promote-param-levels"]');
    await promoteBtn.waitFor();
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave15-promote.png` });
    }
    await promoteBtn.click();
    const afterPromote = await saved();
    const parsedProm = JSON.parse(afterPromote) as {
      params: Record<string, { type: string; value: number }>;
      nodes: { ripples: { levels: string } };
    };
    expect(parsedProm.params.levels?.value).toBe(4);
    expect(parsedProm.nodes.ripples.levels).toBe("$levels");
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    // インスペクタ内の定数数値ラベル（thickness）を右へドラッグスクラブ → 1 Undo で復元。
    const thickLabel = page.locator('[data-testid="scrub-thickness"]');
    await thickLabel.waitFor();
    const thickBox = (await thickLabel.boundingBox())!;
    await page.mouse.move(thickBox.x + thickBox.width / 2, thickBox.y + thickBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(thickBox.x + thickBox.width / 2 + 48, thickBox.y + thickBox.height / 2, { steps: 5 });
    expect(readFileSync(file, "utf8")).toBe(origSrc);
    await page.mouse.up();
    const afterNodeScrub = await saved();
    const nextThick = (JSON.parse(afterNodeScrub) as { nodes: { ripples: { thickness: number } } }).nodes.ripples.thickness;
    expect(nextThick).toBeGreaterThan(0.16);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);
  });

  it("Wave 16: ヒットボックス枠オーバーレイ・波形スパークライン・Undo 履歴ポップオーバー多段ジャンプ・ノードピン留め・エッジ空白ドロップ追加＆自動配線が動作する", async () => {
    await openEditor("smear-slash.fx.json");
    const origSrc = readFileSync(file, "utf8");
    await page.locator(".fx-frame").nth(13).waitFor();
    await button("フレーム 4").click();

    // 1. プレビュー「判定枠」オーバーレイ＆タイムライン波形スパークライン（UI 専用・.fx.json 未変更）
    await page.locator('[data-testid="hitbox-toggle"]').click();
    await page.locator('[data-testid="hitbox-overlay"]').waitFor();
    await page.locator('[data-testid="hitbox-readout"]').waitFor();
    const readoutText = await page.locator('[data-testid="hitbox-readout"]').textContent();
    expect(readoutText).toMatch(/\d+×\d+px/);
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    await page.getByRole("button", { name: "タイミング一覧" }).click();
    await page.locator('[data-testid="timeline-sparkline"]').waitFor();
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave16-tune.png` });
    }

    await page.locator('[data-testid="hitbox-toggle"]').click();
    await page.locator('[data-testid="hitbox-overlay"]').waitFor({ state: "detached" });
    await page.getByRole("button", { name: "タイミング一覧" }).click();

    // 2. TopBar Undo 履歴ポップオーバーで複数段一括ジャンプ（異なる 2 編集 → 1 クリックで完全復元 → 1 クリックで再適用）
    const smearInput = page.getByLabel("スメアの長さの値");
    await smearInput.fill("0.15");
    await page.keyboard.press("Enter");
    const afterOne = await saved();
    expect(afterOne).toContain('"value": 0.15');

    const anchorX = page.getByLabel("基準点の X");
    await anchorX.fill("0.4");
    await page.keyboard.press("Enter");
    const afterTwo = await saved();
    expect(afterTwo).toContain('"anchor": [0.4, 0.5]');

    await page.locator('[data-testid="history-toggle"]').click();
    await page.locator('[data-testid="history-popover"]').waitFor();
    await page.locator('[data-testid="history-undo-1"]').click();
    expect(await saved()).toBe(origSrc);

    await page.locator('[data-testid="history-toggle"]').click();
    await page.locator('[data-testid="history-popover"]').waitFor();
    await page.locator('[data-testid="history-redo-1"]').click();
    expect(await saved()).toBe(afterTwo);

    await page.locator('[data-testid="history-toggle"]').click();
    await page.locator('[data-testid="history-undo-1"]').click();
    expect(await saved()).toBe(origSrc);

    // 3. グラフ画面: ノードピン留め（Pin Preview）— 下流ノードをピン固定したまま上流ノードを選択しても固定表示を維持
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-testid="node-pin-smeared"]').click();
    await page.locator('[data-testid="solo-label"]').waitFor();
    expect(await page.locator('[data-testid="solo-label"]').textContent()).toBe("📌 smeared");

    await page.locator('[data-node="blade"]').click();
    expect(await page.locator('[data-testid="solo-label"]').textContent()).toBe("📌 smeared");
    expect(readFileSync(file, "utf8")).toBe(origSrc);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave16-graph.png` });
    }

    await page.locator('[data-testid="mini-pin-toggle"]').click();
    expect(await page.locator('[data-testid="solo-label"]').textContent()).not.toContain("📌");

    // 4. グラフ画面: エッジ空白ドロップでクイックノード追加＆自動配線（1 Undo）
    const from = await centerOf(page.locator('[data-node="blade"] .react-flow__handle.source'));
    // .react-flow__pane 上で他ノード・ミニプレビューと重ならない空白座標を算出してドロップする。
    const dropPoint = (await page.evaluate(`(() => {
      const pane = document.querySelector(".react-flow__pane").getBoundingClientRect();
      const obstacles = [...document.querySelectorAll(".fx-node, .fx-mini, .fx-pipeline-strip, .react-flow__minimap")].map((el) =>
        el.getBoundingClientRect(),
      );
      for (let y = pane.bottom - 36; y >= pane.top + 36; y -= 24) {
        for (let x = pane.left + 40; x <= pane.right - 240; x += 32) {
          const hit = obstacles.some((r) => x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8);
          if (!hit) return { x, y };
        }
      }
      return { x: pane.left + 60, y: pane.bottom - 40 };
    })()`)) as { x: number; y: number };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(dropPoint.x, dropPoint.y, { steps: 10 });
    await page.mouse.up();

    await page.locator('[data-testid="drop-add-menu"]').waitFor();
    await page.locator('[data-testid="drop-add-search"]').fill("filter.glow");
    await page.locator('[data-testid="drop-add-item-filter.glow"]').click();
    await page.locator('[data-testid="drop-add-menu"]').waitFor({ state: "detached" });

    const afterDropAdd = await saved();
    const parsedDrop = JSON.parse(afterDropAdd) as { nodes: Record<string, { type: string; in?: string }> };
    const addedGlow = Object.values(parsedDrop.nodes).find((n) => n.type === "filter.glow" && n.in === "blade");
    expect(addedGlow).toBeDefined();
    expect(runCli("validate", file).status).toBe(0);

    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);
  });

  it("Wave 17: ループ継ぎ目チェック・3×3 タイル確認・ノード種別ワンクリック差し替え・ライブ静的リントパネル＆自動修正が動作する", async () => {
    await openEditor("gear-iridescence.fx.json");
    const origSrc = readFileSync(file, "utf8");
    await page.locator(".fx-frame").nth(11).waitFor();

    // 1. プレビュー「継ぎ目」チェック＆「タイル」3×3 確認（UI 専用で .fx.json 非変更）
    await page.locator('[data-testid="seam-check-toggle"]').click();
    await page.locator('[data-testid="seam-check-view"]').waitFor();
    await page.locator('[data-testid="seam-stats"]').waitFor();
    expect(await page.locator('[data-testid="seam-stats"]').textContent()).toContain("最終→先頭");
    expect(readFileSync(file, "utf8")).toBe(origSrc);
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave17-seam.png` });
    }

    await page.locator('[data-testid="tile-check-toggle"]').click();
    await page.locator('[data-testid="tile-check-view"]').waitFor();
    await page.locator('[data-testid="seam-check-view"]').waitFor({ state: "detached" });
    await page.locator('[data-testid="tile-grid-toggle"]').click();
    expect(readFileSync(file, "utf8")).toBe(origSrc);
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave17-tile.png` });
    }
    await page.locator('[data-testid="tile-check-toggle"]').click();
    await page.locator('[data-testid="tile-check-view"]').waitFor({ state: "detached" });

    // 2. グラフ画面: 単一ノード右クリック「別のノードに差し替え」（同カテゴリ優先・入出力維持・1 Undo）
    await button("グラフ").click();
    await page.locator('[data-node="irid"] canvas').waitFor();
    await page.locator('[data-node="irid"]').click({ button: "right" });
    await page.locator('[data-testid="menu-replace-node"]').click();
    await page.locator('[data-testid="replace-node-menu"]').waitFor();
    // 同じ filter.* カテゴリの候補が先頭に来る。
    const firstCandidate = await page.locator('[data-testid="replace-node-menu"] [data-testid^="replace-node-item-"]').first().getAttribute("data-testid");
    expect(firstCandidate).toMatch(/^replace-node-item-filter\./);
    await page.locator('[data-testid="replace-node-search"]').fill("filter.relight");
    await page.locator('[data-testid="replace-node-item-filter.relight"]').click();
    await page.locator('[data-testid="replace-node-menu"]').waitFor({ state: "detached" });

    const afterReplace = await saved();
    const parsedRep = JSON.parse(afterReplace) as {
      nodes: { irid: { type: string; in: string; normal?: string }; gearsRim: { in: string } };
    };
    expect(parsedRep.nodes.irid.type).toBe("filter.relight");
    expect(parsedRep.nodes.irid.in).toBe("gearShaded");
    expect(parsedRep.nodes.irid.normal).toBe("gearNorm");
    expect(parsedRep.nodes.gearsRim.in).toBe("irid");
    expect(runCli("validate", file).status).toBe(0);

    await button("元に戻す").click();
    expect(await saved()).toBe(origSrc);

    // 3. TopBar ライブ静的リントパネル（診断一覧＋「未使用を整理」「主要値を $param へ昇格」ワンクリック修正）
    await button("調整").click();
    const dirtyGraph = `${JSON.stringify(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 6, fps: 12, loop: true },
        params: { unusedVal: 1 },
        nodes: {
          c1: { type: "shape.circle", radius: "0.12 + 0.12 * t" },
          f1: { type: "color.fill", in: "c1", color: "#ff4466" },
          c2: { type: "shape.ring", radius: 0.34 },
          f2: { type: "color.fill", in: "c2", color: "#44aaff" },
          c3: { type: "shape.star", outerRadius: 0.2 },
          f3: { type: "color.fill", in: "c3", color: "#ffe044" },
          m: { type: "composite.layers", in1: "f1", in2: "f2", in3: "f3", mode: "normal" },
          out: { type: "output.spritesheet", in: "m" },
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(file, dirtyGraph);
    await expect
      .poll(async () => (await page.locator('[data-testid="lint-toggle"]').textContent()) ?? "", { timeout: REFLECT_MS })
      .toMatch(/リント\s*\d+/);

    await page.locator('[data-testid="lint-toggle"]').click();
    await page.locator('[data-testid="lint-popover"]').waitFor();
    const lintText = (await page.locator('[data-testid="lint-popover"]').textContent()) ?? "";
    expect(lintText).toContain("L_LOOP_NON_PERIODIC");
    expect(lintText).toContain("L_UNUSED_PARAM");
    expect(lintText).toContain("L_HARDCODED_COLORS");

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave17-lint.png` });
    }

    // ワンクリック「未使用を整理」で unusedVal を削除し、1 Undo で復元できる。
    await page.locator('[data-testid="lint-fix-clean"]').click();
    const afterClean = await saved();
    expect(afterClean).not.toContain("unusedVal");
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(dirtyGraph);

    // ワンクリック「主要値を $param へ昇格」で直書き色が params へ昇格し、1 Undo で復元できる。
    await page.locator('[data-testid="lint-toggle"]').click();
    await page.locator('[data-testid="lint-fix-parametrize"]').click();
    const afterParam = await saved();
    expect(Object.keys((JSON.parse(afterParam) as { params?: Record<string, unknown> }).params ?? {}).length).toBeGreaterThanOrEqual(3);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(dirtyGraph);
  });

  it("Wave 18: enum/gradient params・画風チェンジャー・レイヤー合成・AI 指示・手触り SE・エンジン書き出しモーダルが動作する", async () => {
    // 1. enum / gradient params を持つグラフで調整画面の操作＆1 Undo を確認
    await openEditor("nested-parts-params.fx.json");
    const origNested = readFileSync(file, "utf8");
    await page.locator('[data-param="blendMode"] select').waitFor();
    await page.locator('[data-testid="param-gradient-palette"]').waitFor();
    await page.locator('[data-param="blendMode"] select').selectOption("screen");
    const afterEnum = await saved();
    expect((JSON.parse(afterEnum) as { params: { blendMode: { value: string } } }).params.blendMode.value).toBe("screen");
    await button("元に戻す").click();
    expect(await saved()).toBe(origNested);

    // 2. 画風チェンジャー・レイヤー合成・AI 指示・手触り SE・ゲームエンジン書き出し
    await openEditor("orb.fx.json");
    const origOrb = readFileSync(file, "utf8");
    await page.locator(".fx-frame").nth(7).waitFor();

    // 画風チェンジャー（pixel 適用 → 1 Undo）
    await page.locator('[data-testid="style-mutate-toggle"]').click();
    await page.locator('[data-testid="style-mutate-popover"]').waitFor();
    await page.locator('[data-testid="style-apply-pixel"]').click();
    const afterStyle = await saved();
    expect(afterStyle).toContain("filter.pixelate");
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origOrb);

    // レイヤー合成（プリセット選択 → 合成 → 1 Undo）
    await page.locator('[data-testid="compose-toggle"]').click();
    await page.locator('[data-testid="compose-modal"]').waitFor();
    await page.locator('[data-testid="compose-submit"]:not(:disabled)').waitFor();
    await page.locator('[data-testid="compose-submit"]').click();
    await page.locator('[data-testid="compose-modal"]').waitFor({ state: "detached" });
    const afterCompose = await saved();
    expect(afterCompose).not.toBe(origOrb);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origOrb);

    // 手触りプレイテスト（SE / 画面揺れ / ヒットストップ：UI 専用で .fx.json 非変更）
    await page.locator('[data-testid="feel-toggle"]').click();
    await page.locator('[data-testid="feel-popover"]').waitFor();
    await page.locator('[data-testid="feel-sfx-select"]').selectOption("sparkle");
    expect(readFileSync(file, "utf8")).toBe(origOrb);
    await page.locator('[data-testid="feel-toggle"]').click();

    // AI 構造化レビュー指示コピー（UI 専用で .fx.json 非変更）
    await page.locator('[data-testid="ai-review-toggle"]').click();
    await page.locator('[data-testid="ai-review-popover"]').waitFor();
    await page.locator('[data-testid="ai-review-note"]').fill("外周のグローを少し抑えたい");
    const briefText = (await page.locator('[data-testid="ai-review-preview"]').textContent()) ?? "";
    expect(briefText).toContain("外周のグローを少し抑えたい");
    expect(briefText).toContain("orb.fx.json");
    expect(readFileSync(file, "utf8")).toBe(origOrb);
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave18-tune.png` });
    }
    await page.locator('[data-testid="ai-review-toggle"]').click();

    // ゲームエンジン向けフル書き出しモーダル（Godot + flow + runtime）
    await page.locator('[data-testid="quick-export-btn"]').click();
    await page.locator('[data-testid="export-engine-open"]').click();
    await page.locator('[data-testid="engine-export-modal"]').waitFor();
    await page.locator('[data-testid="engine-export-outdir"]').fill("wave18-exported");
    await page.locator('[data-testid="engine-export-flow"]').check();
    await page.locator('[data-testid="engine-export-submit"]').click();
    await page.locator('[data-testid="engine-export-result"]').waitFor({ timeout: 15_000 });
    const resText = (await page.locator('[data-testid="engine-export-result"]').textContent()) ?? "";
    expect(resText).toContain("flow.png");
    expect(resText).toContain("fxgraph_player.gd");
    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave18-export.png` });
    }
  });

  it("Wave 19: シェーダ書き出しモーダル・グラフ左パレット＆グループ折りたたみ・タイムライン展開式カーブエディタが動作する", async () => {
    // 1. シェーダ書き出しモーダル（color params uniform 化・Godot / Unity / GLSL 切替・UI 専用で .fx.json 非変更）
    await openEditor("emissive-shader.fx.json");
    const origEmissive = readFileSync(file, "utf8");
    await page.locator(".fx-view__canvas").waitFor();

    await page.locator('[data-testid="quick-export-btn"]').click();
    await page.locator('[data-testid="export-shader-open"]').click();
    await page.locator('[data-testid="shader-export-modal"]').waitFor();
    await page.locator('[data-testid="shader-uniform-primary"]').waitFor();
    await page.locator('[data-testid="shader-uniform-core"]').waitFor();
    const godotCode = (await page.locator('[data-testid="shader-export-code"]').textContent()) ?? "";
    expect(godotCode).toContain("uniform vec4 u_param_primary : source_color");
    expect(godotCode).toContain("uniform vec4 u_param_core : source_color");

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave19-shader.png` });
    }

    await page.locator('[data-testid="shader-target-unity"]').click();
    const unityCode = (await page.locator('[data-testid="shader-export-code"]').textContent()) ?? "";
    expect(unityCode).toContain('u_param_primary ("primary", Color)');

    await page.locator('[data-testid="shader-target-glsl"]').click();
    const glslCode = (await page.locator('[data-testid="shader-export-code"]').textContent()) ?? "";
    expect(glslCode).toContain("uniform vec4 u_param_primary;");

    await page.keyboard.press("Escape");
    await page.locator('[data-testid="shader-export-modal"]').waitFor({ state: "detached" });
    expect(readFileSync(file, "utf8")).toBe(origEmissive);

    // 2. タイムライン展開式カーブエディタ（curves-glint.fx.json の ring.radius tween を展開 → イージング変更 & 2D ドラッグ → 1 Undo）
    await openEditor("curves-glint.fx.json");
    const origCurves = readFileSync(file, "utf8");
    await page.locator(".fx-view__canvas").waitFor();

    await button("タイミング一覧").click();
    await page.locator('[data-testid="timeline-panel"]').waitFor();
    await page.locator('[data-testid="tl-curve-toggle-ring-radius"]').click();
    await page.locator('[data-testid="tl-curve-ring-radius"]').waitFor();

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(160);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave19-curve.png` });
    }

    // 補間（ease）を spring へ変更 → 保存 → 1 Undo で元へ戻る
    await page.locator('[data-testid="tl-curve-ease-ring-radius"]').selectOption("spring");
    const afterEase = await saved();
    expect(afterEase).toContain('"spring"');
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origCurves);

    // 終点ハンドルを 2D ドラッグ（横方向＆縦方向）→ 1 CST 保存 → 1 Undo で元へ戻る
    const endPt = page.locator('[data-testid="tl-curve-pt-ring-radius-1"]');
    const ptBox = (await endPt.boundingBox())!;
    await page.mouse.move(ptBox.x + ptBox.width / 2, ptBox.y + ptBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(ptBox.x + ptBox.width / 2 - 48, ptBox.y + ptBox.height / 2 + 18, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await saved();
    expect(afterDrag).not.toBe(origCurves);
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origCurves);

    // 3. グラフ画面: 左ノードパレットサイドバー（検索・カテゴリ・クリック配置＋1 Undo）＆ グループ折りたたみ＆展開（UI 専用で .fx.json 非変更）
    await openEditor("flow-metaball.fx.json");
    const origMeta = readFileSync(file, "utf8");
    await page.locator(".fx-view__canvas").waitFor();
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-testid="group-frame-blobs"]').waitFor();

    // 左パレットを開く（UI 専用）→ 検索＆クリックで shape.rune を配置 → 1 Undo で元へ戻る
    await page.locator('[data-testid="palette-toggle"]').click();
    await page.locator('[data-testid="node-palette"]').waitFor();
    expect(readFileSync(file, "utf8")).toBe(origMeta);

    await page.locator('[data-testid="palette-cat-sim"]').click();
    await page.locator('[data-testid="palette-item-sim.wave"]').waitFor();
    await page.locator('[data-testid="palette-item-sim.reaction"]').waitFor();

    await page.locator('[data-testid="palette-cat-all"]').click();
    await page.locator('[data-testid="palette-sidebar-search"]').fill("rune");
    await page.locator('[data-testid="palette-item-shape.rune"]').click();
    const afterPaletteAdd = await saved();
    expect(afterPaletteAdd).toContain('"shape.rune"');
    expect(runCli("validate", file).status).toBe(0);
    await button("元に戻す").click();
    expect(await saved()).toBe(origMeta);

    // 検索をクリアして、グループ blobs を折りたたみ（UI 専用で .fx.json 非変更）
    await page.locator('[data-testid="palette-sidebar-search"]').fill("");
    await page.locator('[data-testid="group-collapse-blobs"]').click();
    await page.locator('[data-testid="group-collapsed-blobs"]').waitFor();
    expect(await page.locator('[data-testid="group-frame-blobs"]').count()).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(origMeta);

    if (process.env.EDITOR_SCREENSHOT) {
      await page.waitForTimeout(180);
      await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave19-graph.png` });
    }

    // グループを展開して元のフレームに戻る（.fx.json 非変更）
    await page.locator('[data-testid="group-collapse-blobs"]').click();
    await page.locator('[data-testid="group-frame-blobs"]').waitFor();
    expect(await page.locator('[data-testid="group-collapsed-blobs"]').count()).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(origMeta);
  });

  it("Wave 22: sim.* デバッグ可視化・座標ピン留め AI レビュー・ShaderExport(WGSL/Pixi)・Evolve(--only/警告除外)が UI 専用で動作する", async () => {
    // テスト全体を通じて UI 専用操作で PUT（.fx.json 保存）が 1 回も発生しないことを監視する。
    let putRequests = 0;
    const onRequest = (req: { method(): string; url(): string }): void => {
      if (req.method() === "PUT" && req.url().includes("/api/doc")) putRequests++;
    };
    page.on("request", onRequest);
    try {
      const countCanvasAlpha = async (): Promise<number> =>
        (await page.evaluate(`(() => {
          const c = document.querySelector('[data-testid="sim-debug-overlay"]');
          if (!c) return 0;
          const ctx = c.getContext("2d");
          if (!ctx) return 0;
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          let count = 0;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] > 10) count++;
          }
          return count;
        })()`)) as number;

      // 1. sim.fluid グラフでデバッグ可視化オーバーレイを切替表示（UI 専用で .fx.json 非変更）
      await openEditor("fluid-smoke.fx.json");
      const origFluid = readFileSync(file, "utf8");
      await page.locator(".fx-frame").nth(7).waitFor();
      await button("フレーム 6").click();

      await page.locator('[data-testid="sim-debug-toggle"]').click();
      await page.locator('[data-testid="sim-debug-bar"]').waitFor();
      await page.locator('[data-testid="sim-debug-overlay"]').waitFor();
      expect(await page.locator('[data-testid="sim-debug-legend"]').textContent()).toContain("速度場");
      // 統合（all）だけでなく「場・速度」単体レイヤーでも実際に速度場オーバーレイが描画されること
      await expect.poll(countCanvasAlpha, { timeout: 5_000 }).toBeGreaterThan(20);
      if (process.env.EDITOR_SCREENSHOT) {
        await page.waitForTimeout(180);
        await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave22-sim-debug.png` });
      }
      await page.locator('[data-testid="sim-debug-layer-field"]').click();
      expect(await page.locator('[data-testid="sim-debug-overlay"]').getAttribute("data-sim-layer")).toBe("field");
      await expect.poll(countCanvasAlpha, { timeout: 5_000 }).toBeGreaterThan(20);

      // obstacle 未接続のグラフで障害物レイヤーへ切替えると古いピクセルが残らずクリアされること
      await page.locator('[data-testid="sim-debug-layer-obstacle"]').click();
      expect(await page.locator('[data-testid="sim-debug-overlay"]').getAttribute("data-sim-layer")).toBe("obstacle");
      await expect.poll(countCanvasAlpha, { timeout: 5_000 }).toBe(0);

      await page.locator('[data-testid="sim-debug-layer-source"]').click();
      expect(await page.locator('[data-testid="sim-debug-overlay"]').getAttribute("data-sim-layer")).toBe("source");
      await page.locator('[data-testid="sim-debug-close"]').click();
      await page.locator('[data-testid="sim-debug-overlay"]').waitFor({ state: "detached" });
      expect(readFileSync(file, "utf8")).toBe(origFluid);

      // 2. card-border-trace.fx.json で座標ピン留め AI レビュー指示・タブ往復保持・外部編集連動を確認
      await openEditor("card-border-trace.fx.json");
      const origCard = readFileSync(file, "utf8");
      await page.locator(".fx-frame").nth(7).waitFor();
      await button("フレーム 3").click();

      // ピン留めモードに入る前に下書きメモを記入し、ピン配置後も下書きが消えないことを確認
      await page.locator('[data-testid="ai-review-toggle"]').click();
      await page.locator('[data-testid="ai-review-popover"]').waitFor();
      await page.locator('[data-testid="ai-review-note"]').fill("全体のコントラストを整えたい");
      await page.locator('[data-testid="ai-review-pin-mode"]').click();
      await page.locator('[data-testid="review-pin-bar"]').waitFor();

      const previewBox = (await page.locator('[data-testid="preview-frame"]').boundingBox())!;
      // 上辺のトレース付近（UV ~ 0.35, 0.14）と右下角付近（UV ~ 0.84, 0.84）をクリック
      await page.mouse.click(previewBox.x + previewBox.width * 0.35, previewBox.y + previewBox.height * 0.14);
      await page.locator('[data-testid="review-pin-marker-0"]').waitFor();
      await button("フレーム 5").click();
      await page.mouse.click(previewBox.x + previewBox.width * 0.84, previewBox.y + previewBox.height * 0.84);
      await page.locator('[data-testid="review-pin-marker-1"]').waitFor();
      // 別フレームで同一座標にもう 1 本ピン留めできること
      await button("フレーム 7").click();
      await page.mouse.click(previewBox.x + previewBox.width * 0.84, previewBox.y + previewBox.height * 0.84);
      await page.locator('[data-testid="review-pin-marker-2"]').waitFor();
      await page.locator('[data-testid="review-pin-done"]').click();

      // AI 指示ポップオーバーを開き、下書き保持＆各ピンへコメント入力を確認
      await page.locator('[data-testid="ai-review-toggle"]').click();
      await page.locator('[data-testid="ai-review-pins-list"]').waitFor();
      expect(await page.locator('[data-testid="ai-review-note"]').inputValue()).toBe("全体のコントラストを整えたい");
      await page.locator('[data-testid="ai-review-pin-comment-0"]').fill("上辺の光帯を少し太くしたい");
      await page.locator('[data-testid="ai-review-pin-comment-1"]').fill("角の残光を弱めたい");
      // 3本目は削除して2件にする
      await page.locator('[data-testid="ai-review-pin-delete-2"]').click();
      const pinBrief = (await page.locator('[data-testid="ai-review-preview"]').textContent()) ?? "";
      expect(pinBrief).toContain("全体のコントラストを整えたい");
      expect(pinBrief).toContain("座標ピン留めコメント (2 件)");
      expect(pinBrief).toContain("上辺の光帯を少し太くしたい");
      expect(pinBrief).toContain("角の残光を弱めたい");
      expect(pinBrief).toContain("f2 / UV");
      expect(pinBrief).toContain("f4 / UV");
      expect(pinBrief).toContain("寄与候補:");
      expect(pinBrief).toContain("shape.border");
      expect(readFileSync(file, "utf8")).toBe(origCard);
      if (process.env.EDITOR_SCREENSHOT) {
        await page.waitForTimeout(180);
        await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave22-ai-pins.png` });
      }
      await page.locator('[data-testid="ai-review-toggle"]').click();

      // 調整 → グラフ → 調整 のタブ往復でピン留め・コメント・下書きが消えないこと
      await button("グラフ").click();
      await page.locator('[data-node="out"] canvas').waitFor();
      await button("調整").click();
      await page.locator('[data-testid="ai-review-toggle"]').click();
      await page.locator('[data-testid="ai-review-pins-list"]').waitFor();
      expect(await page.locator('[data-testid="ai-review-pin-comment-0"]').inputValue()).toBe("上辺の光帯を少し太くしたい");
      expect(await page.locator('[data-testid="ai-review-note"]').inputValue()).toBe("全体のコントラストを整えたい");
      await page.locator('[data-testid="ai-review-toggle"]').click();

      // 3. ShaderExportModal で WGSL / PixiJS v8 を切替＆5 ターゲットのラベルが通常幅・狭幅で切れないことを確認
      await page.locator('[data-testid="quick-export-btn"]').click();
      await page.locator('[data-testid="export-shader-open"]').click();
      await page.locator('[data-testid="shader-export-modal"]').waitFor();
      const checkNoTargetOverflow = async (): Promise<boolean> =>
        (await page.evaluate(`(() => {
          const modal = document.querySelector('[data-testid="shader-export-modal"]');
          if (!modal) return false;
          const mRect = modal.getBoundingClientRect();
          const btns = [...modal.querySelectorAll('[data-testid^="shader-target-"]')];
          if (btns.length !== 5) return false;
          return btns.every((b) => {
            const r = b.getBoundingClientRect();
            return b.scrollWidth <= b.clientWidth + 1 && r.right <= mRect.right + 1;
          });
        })()`)) as boolean;
      expect(await checkNoTargetOverflow()).toBe(true);
      await page.locator('[data-testid="shader-target-wgsl"]').click();
      expect((await page.locator('[data-testid="shader-export-code"]').textContent()) ?? "").toContain("struct FxUniforms");
      await page.locator('[data-testid="shader-target-pixi"]').click();
      expect((await page.locator('[data-testid="shader-export-code"]').textContent()) ?? "").toContain("out vec4 finalColor;");
      // 狭幅（360px）でも折り返してクリップしないこと
      const origViewport = page.viewportSize()!;
      await page.setViewportSize({ width: 360, height: 720 });
      await page.waitForTimeout(80);
      expect(await checkNoTargetOverflow()).toBe(true);
      await page.setViewportSize(origViewport);
      await page.keyboard.press("Escape");
      await page.locator('[data-testid="shader-export-modal"]').waitFor({ state: "detached" });

      // 4. EvolveModal でパラメータスコープ（--only）を確認（UI 専用で .fx.json 非変更）
      await page.locator('[data-testid="evolve-toggle"]').click();
      await page.locator('[data-testid="evolve-modal"]').waitFor();
      await page.locator('[data-testid="evolve-filters"]').waitFor();
      await page.locator('[data-testid="evolve-only-primaryColor"]').click();
      await page.locator('[data-testid="evolve-no-warnings"]').check();
      await page.locator('[data-testid="evolve-card-0"]').waitFor();
      const card0Chips = (await page.locator('[data-testid="evolve-card-0"] .fx-evolve__chips').textContent()) ?? "";
      expect(card0Chips).toContain("primaryColor:");
      expect(card0Chips).not.toContain("thickness:");
      if (process.env.EDITOR_SCREENSHOT) {
        await page.waitForTimeout(180);
        await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-wave22-evolve.png` });
      }
      await page.locator('[data-testid="evolve-close"]').click();
      expect(readFileSync(file, "utf8")).toBe(origCard);

      // 5. 警告多発グラフで EvolveModal の「警告候補を除外」が実際に警告候補を除外・件数表示することを確認
      const clipGraph = `${JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 6, fps: 12, loop: false },
          params: {
            radius: { type: "number", value: 0.48, min: 0.2, max: 0.65 },
          },
          nodes: {
            c: { type: "shape.circle", radius: { from: "$radius * 0.25", to: "$radius", ease: "outCubic" }, softness: 0.03 },
            f: { type: "color.fill", in: "c", color: "#55ccff" },
            fade: { type: "color.opacity", in: "f", opacity: { keys: [[0, 1], [0.65, 1], [1, 0]] } },
            out: { type: "output.spritesheet", in: "fade" },
          },
        },
        null,
        2,
      )}\n`;
      writeFileSync(file, clipGraph);
      await page.waitForTimeout(250);
      await page.locator('[data-testid="evolve-toggle"]').click();
      await page.locator('[data-testid="evolve-modal"]').waitFor();
      await page.locator('[data-testid="evolve-mutate-0.55"]').click();
      await page.locator('[data-testid="evolve-card-0"]').waitFor();
      await page.locator('[data-testid="evolve-no-warnings"]').check();
      await page.locator('[data-testid="evolve-excluded-count"]').waitFor();
      const visibleWarnBadges = await page.locator('[data-testid^="evolve-warnings-"]').count();
      expect(visibleWarnBadges).toBe(0);
      await page.locator('[data-testid="evolve-close"]').click();
      expect(readFileSync(file, "utf8")).toBe(clipGraph);

      expect(putRequests).toBe(0);
    } finally {
      page.off("request", onRequest);
    }
  });
});
