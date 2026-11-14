import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registry, traceGuides, validateText } from "@fxgraph/core";
import { addNode, autoLayout, clearLayout, removeNode, setGraphParamValue, setLayout, type LayoutNode } from "@fxgraph/core/edit";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type ChangeEvent, type EditorServer, type GraphResponse } from "../src/editor/server";
import { root, runCli } from "./helpers";

const cli = fileURLToPath(new URL("../dist/fxgraph.js", import.meta.url));
const shockwave = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");

/** 「数秒以内に反映される」（ROADMAP の Phase 2 の完了条件）の上限。 */
const REFLECT_MS = 3000;

async function getGraph(server: EditorServer): Promise<GraphResponse> {
  const response = await fetch(`${server.url}api/graph`);
  expect(response.status).toBe(200);
  return (await response.json()) as GraphResponse;
}

function put(server: EditorServer, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${server.url}api/graph`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** /api/events を読む。next() は、次の通知が来るまで待つ。 */
async function openEvents(server: EditorServer): Promise<{ next(timeoutMs?: number): Promise<ChangeEvent>; close(): Promise<void> }> {
  const controller = new AbortController();
  const response = await fetch(`${server.url}api/events`, { signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const queue: ChangeEvent[] = [];
  let wake: (() => void) | undefined;
  const pump = (async () => {
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const data = buffer
            .slice(0, end)
            .split("\n")
            .find((line) => line.startsWith("data: "));
          buffer = buffer.slice(end + 2);
          if (data) {
            queue.push(JSON.parse(data.slice(6)) as ChangeEvent);
            wake?.();
          }
        }
      }
    } catch {
      // close() で中断した。
    }
  })();
  return {
    async next(timeoutMs = REFLECT_MS) {
      const deadline = Date.now() + timeoutMs;
      while (queue.length === 0) {
        const left = deadline - Date.now();
        if (left <= 0) throw new Error("変更の通知が来ませんでした。");
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, left);
        });
      }
      return queue.shift()!;
    },
    async close() {
      controller.abort();
      await pump;
    },
  };
}

describe("エディタのサーバー", () => {
  let dir: string;
  let file: string;
  let server: EditorServer;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "fxgraph-editor-"));
    file = join(dir, "shockwave.fx.json");
    writeFileSync(file, shockwave);
    server = await startEditorServer({ file, port: 0 });
  });

  afterEach(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("ファイルの中身と、そのハッシュを返す", async () => {
    const graph = await getGraph(server);
    expect(graph.text).toBe(shockwave);
    expect(graph.name).toBe("shockwave.fx.json");
    expect(graph.revision).toMatch(/^[0-9a-f]{16}$/);
    expect(graph.images).toEqual({});
  });

  it("書き戻すと、ファイルが変わる。変えていない行は変わらない", async () => {
    const graph = await getGraph(server);
    const edited = setGraphParamValue(graph.text, "power", 2);
    const response = await put(server, { text: edited, baseRevision: graph.revision });
    expect(response.status).toBe(200);
    const { revision } = (await response.json()) as { revision: string };
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect((await getGraph(server)).revision).toBe(revision);

    const before = shockwave.split("\n");
    const after = edited.split("\n");
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, index) => line !== before[index])).toEqual(['    "power": { "type": "number", "value": 2, "min": 0, "max": 3, "label": "光の強さ" }']);
    // 途中の書きかけのファイルを残さない。
    expect(readdirSync(dir)).toEqual(["shockwave.fx.json"]);
  });

  it("外部でファイルが変わると、数秒以内に知らせる", async () => {
    const events = await openEvents(server);
    const first = await events.next();
    expect(first.revision).toBe((await getGraph(server)).revision);

    const started = Date.now();
    writeFileSync(file, setGraphParamValue(shockwave, "power", 3));
    const changed = await events.next();
    expect(Date.now() - started).toBeLessThan(REFLECT_MS);
    expect(changed.revision).not.toBe(first.revision);
    expect((await getGraph(server)).revision).toBe(changed.revision);
    await events.close();
  });

  it("自分の書き込みも知らせる。中身が同じ書き込みは知らせない", async () => {
    const events = await openEvents(server);
    const first = await events.next();
    const edited = setGraphParamValue(shockwave, "power", 2);
    const response = await put(server, { text: edited, baseRevision: first.revision });
    const { revision } = (await response.json()) as { revision: string };
    expect((await events.next()).revision).toBe(revision);

    writeFileSync(file, edited);
    await expect(events.next(1500)).rejects.toThrow();
    await events.close();
  });

  it("古い中身を元にした書き込みは断り、今の中身を返す（外部の変更を上書きしない）", async () => {
    const graph = await getGraph(server);
    const external = setGraphParamValue(shockwave, "color", "#40a0ff");
    writeFileSync(file, external);
    const response = await put(server, { text: setGraphParamValue(graph.text, "power", 2), baseRevision: graph.revision });
    expect(response.status).toBe(409);
    const current = (await response.json()) as GraphResponse;
    expect(current.text).toBe(external);
    expect(readFileSync(file, "utf8")).toBe(external);

    // 返ってきた中身を元にやり直せば、書ける。
    const retried = await put(server, { text: setGraphParamValue(current.text, "power", 2), baseRevision: current.revision });
    expect(retried.status).toBe(200);
    expect(readFileSync(file, "utf8")).toContain('"value": "#40a0ff"');
    expect(readFileSync(file, "utf8")).toContain('"value": 2,');
  });

  it("JSON として読めない中身と、形の違う本文は書かない", async () => {
    const { revision } = await getGraph(server);
    expect((await put(server, { text: '{ "version": 1, ', baseRevision: revision })).status).toBe(422);
    expect((await put(server, { text: 5, baseRevision: revision })).status).toBe(400);
    expect((await put(server, { baseRevision: revision })).status).toBe(400);
    expect((await put(server, "{ broken")).status).toBe(400);
    expect((await put(server, { text: shockwave, baseRevision: revision }, { "Content-Type": "text/plain" })).status).toBe(415);
    expect(readFileSync(file, "utf8")).toBe(shockwave);
  });

  it("検証エラーのあるグラフは書ける（編集の途中の状態）", async () => {
    const { revision } = await getGraph(server);
    const broken = shockwave.replace('"in": "ring", ', "");
    expect((await put(server, { text: broken, baseRevision: revision })).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(broken);
  });

  it("別のサイトからの書き込みを断る", async () => {
    const { revision } = await getGraph(server);
    const response = await put(server, { text: setGraphParamValue(shockwave, "power", 2), baseRevision: revision }, { Origin: "http://evil.example" });
    expect(response.status).toBe(403);
    expect(readFileSync(file, "utf8")).toBe(shockwave);
    const own = await put(server, { text: setGraphParamValue(shockwave, "power", 2), baseRevision: revision }, { Origin: `http://127.0.0.1:${server.port}` });
    expect(own.status).toBe(200);
  });

  it("127.0.0.1 と localhost 以外の名前でのアクセスを断る", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = request({ host: "127.0.0.1", port: server.port, path: "/api/graph", headers: { Host: "evil.example" } }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      outgoing.on("error", reject);
      outgoing.end();
    });
    expect(status).toBe(403);
  });

  it("ファイルが消えると知らせ、戻るとまた知らせる", async () => {
    const events = await openEvents(server);
    const first = await events.next();
    rmSync(file);
    expect((await events.next()).revision).toBeNull();
    expect((await fetch(`${server.url}api/graph`)).status).toBe(404);
    writeFileSync(file, shockwave);
    expect((await events.next()).revision).toBe(first.revision);
    await events.close();
  });

  it("ページには、外部を読み込ませない設定を付ける", async () => {
    const page = await fetch(server.url);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    const html = await page.text();
    expect(html).not.toMatch(/https?:\/\//);
    // 画面のバンドル。ページが読み込むのは、この 2 つだけ。
    const script = await fetch(`${server.url}editor.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    const style = await fetch(`${server.url}editor.css`);
    expect(style.status).toBe(200);
    expect(style.headers.get("content-type")).toContain("text/css");
    // スタイルは、外部の書体やスタイルシートを読み込まない。
    expect(await style.text()).not.toMatch(/@import|url\(\s*["']?https?:/);
    expect((await fetch(`${server.url}nothing`)).status).toBe(404);
    expect((await fetch(`${server.url}fxgraph.js`)).status).toBe(404);

    // 書体のファイル（IBM Plex）。IBM が配っているものを、中身を変えずに渡す。ライセンス文も添える。
    const fonts = join(root, "packages/editor/src/aizome/fonts");
    for (const name of ["IBMPlexSansJP-Regular.woff2", "IBMPlexSansJP-Medium.woff2", "IBMPlexSansJP-SemiBold.woff2", "IBMPlexMono-Regular.woff2", "IBMPlexMono-Medium.woff2"]) {
      const font = await fetch(`${server.url}${name}`);
      expect(font.status, name).toBe(200);
      expect(font.headers.get("content-type")).toBe("font/woff2");
      expect(Buffer.from(await font.arrayBuffer()).equals(readFileSync(join(fonts, name))), name).toBe(true);
    }
    const license = await fetch(`${server.url}IBMPlex-LICENSE.txt`);
    expect(license.status).toBe(200);
    expect(await license.text()).toBe(readFileSync(join(fonts, "LICENSE.txt"), "utf8"));
    // 書体の名前の形でも、置いていないファイルや、ほかのフォルダは渡さない。
    expect((await fetch(`${server.url}IBMPlexSansJP-Nothing.woff2`)).status).toBe(404);
    expect((await fetch(`${server.url}..%2Feditor%2FIBMPlexSansJP-Regular.woff2`)).status).toBe(404);
  });
});

describe("エディタのサーバー: 画像", () => {
  let dir: string;
  let server: EditorServer;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "fxgraph-editor-"));
    cpSync(join(root, "examples/sprite-hit.fx.json"), join(dir, "sprite-hit.fx.json"));
    mkdirSync(join(dir, "assets"));
    cpSync(join(root, "examples/assets/slime-bounce.png"), join(dir, "assets/slime-bounce.png"));
    server = await startEditorServer({ file: join(dir, "sprite-hit.fx.json"), port: 0 });
  });

  afterEach(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("グラフが読み込む画像だけを渡す", async () => {
    const graph = await getGraph(server);
    const entry = graph.images["assets/slime-bounce.png"]!;
    expect(entry).toMatchObject({ width: 64, height: 16 });
    if (!("key" in entry)) throw new Error("画像を読めていません。");
    const image = (await (await fetch(`${server.url}api/image/${entry.key}`)).json()) as { width: number; height: number; data: string };
    expect(image.width).toBe(64);
    expect(Buffer.from(image.data, "base64")).toHaveLength(64 * 16 * 4);
    expect((await fetch(`${server.url}api/image/0000000000000000`)).status).toBe(404);
    expect((await fetch(`${server.url}api/image/..%2F..%2Fpackage.json`)).status).toBe(404);
  });

  it("画像が変わると知らせる。画像がなければ、理由を返す", async () => {
    const events = await openEvents(server);
    const first = await events.next();
    cpSync(join(root, "examples/assets/slime.png"), join(dir, "assets/slime-bounce.png"));
    const changed = await events.next();
    expect(changed.revision).toBe(first.revision);
    expect(changed.imagesRevision).not.toBe(first.imagesRevision);

    rmSync(join(dir, "assets/slime-bounce.png"));
    await events.next();
    const entry = (await getGraph(server)).images["assets/slime-bounce.png"]!;
    expect("error" in entry && entry.error).toContain("assets/slime-bounce.png");
    await events.close();
  });
});

describe("fxgraph editor", () => {
  it("引数の誤りを 4 点で示す", () => {
    const none = runCli("editor");
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("E_ARGS");
    const missing = runCli("editor", "out/nothing.fx.json");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("E_FILE");
    expect(missing.stderr).toContain("fxgraph new");
    const port = runCli("editor", "examples/shockwave.fx.json", "--port", "99999");
    expect(port.status).toBe(1);
    expect(port.stderr).toContain("--port");
  });

  it("起動して URL を表示し、Ctrl+C で終わる", async () => {
    const child = spawn(process.execPath, [cli, "editor", "examples/shockwave.fx.json", "--no-open"], { cwd: root });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    try {
      const deadline = Date.now() + 10_000;
      while (!/エディタ: (http:\/\/127\.0\.0\.1:\d+\/)/.test(stdout)) {
        if (Date.now() > deadline) throw new Error(`起動しませんでした。出力: ${stdout}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const url = /エディタ: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(stdout)![1]!;
      const graph = (await (await fetch(`${url}api/graph`)).json()) as GraphResponse;
      expect(graph.text).toBe(shockwave);
      expect(stdout).toContain("終了するには Ctrl+C");
    } finally {
      child.kill("SIGINT");
    }
    expect(await exit).toBe(0);
  });

  it("使われているポートを指定すると、直し方を示す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fxgraph-editor-"));
    writeFileSync(join(dir, "a.fx.json"), shockwave);
    const server = await startEditorServer({ file: join(dir, "a.fx.json"), port: 0 });
    try {
      const result = runCli("editor", "examples/shockwave.fx.json", "--no-open", "--port", String(server.port));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("E_PORT");
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** examples/ 以下のグラフファイル。フォルダの中も探す。 */
function graphFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return graphFiles(path);
    return entry.name.endsWith(".fx.json") ? [path] : [];
  });
}

describe("編集の操作: examples の全グラフ", () => {
  const files = [...graphFiles(join(root, "examples")), ...graphFiles(join(root, "skills"))].map((path) => path.slice(root.length));

  it.each(files)("%s は、足して消す、位置を書いて消す、で元の文字列に戻る", (name) => {
    const text = readFileSync(join(root, name), "utf8");
    const added = addNode(text, registry, "shape.circle", { values: { radius: 0.1 } });
    expect(added.text.split("\n").length).toBe(text.split("\n").length + 1);
    expect(removeNode(added.text, registry, added.id)).toBe(text);

    const json = JSON.parse(text) as { nodes: Record<string, Record<string, unknown>> };
    const nodes: LayoutNode[] = Object.entries(json.nodes).map(([id, node]) => ({
      id,
      inputs: Object.keys(registry.get(String(node.type))?.inputs ?? {}).flatMap((input) => (typeof node[input] === "string" ? [node[input] as string] : [])),
    }));
    const placed = setLayout(text, autoLayout(nodes));
    expect(Object.keys((JSON.parse(placed) as { layout: object }).layout)).toEqual(Object.keys(json.nodes));
    // ノードの行は、位置を書いても変わらない。
    expect(placed.startsWith(text.slice(0, text.lastIndexOf("}", text.lastIndexOf("}") - 1)))).toBe(true);
    expect(clearLayout(placed)).toBe(text);
  });
});

describe("エディタの画面（ヘッドレス Chromium）", () => {
  let browser: Browser;
  let dir: string;
  let file: string;
  let server: EditorServer;
  let page: Page;
  /** ページが、このサーバー以外へ出したリクエスト。 */
  let external: string[];
  /** ページの中で起きたエラー。 */
  let failures: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  });

  afterAll(async () => {
    await browser.close();
  });

  async function openEditor(example: string): Promise<void> {
    const text = readFileSync(join(root, "examples", example), "utf8");
    file = join(dir, example);
    writeFileSync(file, text);
    server = await startEditorServer({ file, port: 0 });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10_000);
    page.on("request", (outgoing) => {
      if (!outgoing.url().startsWith(server.url)) external.push(outgoing.url());
    });
    page.on("pageerror", (error) => failures.push(error.message));
    await page.goto(server.url);
    await page.locator('.fx-app[data-phase="ready"]').waitFor();
    await page.locator(".fx-view__canvas").waitFor();
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fxgraph-editor-"));
    external = [];
    failures = [];
  });

  afterEach(async () => {
    // どのテストでも、ページは外部へ何も読みに行かず、エラーも起こさない。
    expect(external).toEqual([]);
    expect(failures).toEqual([]);
    await page.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** 書き込みが済むまで待って、ファイルの中身を返す。 */
  const saved = async (): Promise<string> => {
    await page.locator('.fx-app[data-sync="synced"]').waitFor();
    return readFileSync(file, "utf8");
  };
  /** before と after で、中身が違う行（after の側）。 */
  const changedLines = (before: string, after: string): string[] => {
    const rest = before.split("\n");
    return after.split("\n").filter((line) => {
      const index = rest.indexOf(line);
      if (index < 0) return true;
      rest.splice(index, 1);
      return false;
    });
  };
  /** 「調整」画面のプレビューの絵。 */
  const preview = (): Promise<string> => page.evaluate('document.querySelector(".fx-view__canvas").toDataURL()');
  const button = (name: string) => page.getByRole("button", { name, exact: true });

  it("開くと「調整」画面を出す。調整値を変えると、プレビューが変わり、ファイルの、その値の行だけが変わる", async () => {
    await openEditor("shockwave.fx.json");
    expect(await page.title()).toBe("fxgraph editor");
    expect(await page.locator(".fx-bar__file").textContent()).toBe("shockwave.fx.json");
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    expect(await page.locator('[data-testid="sync"]').textContent()).toBe("ファイルと同期済み");
    expect(await page.evaluate('[document.querySelector(".fx-view__canvas").width, document.querySelector(".fx-view__canvas").height]')).toEqual([128, 128]);
    // 既定はダーク。
    expect(await page.evaluate("document.documentElement.dataset.theme")).toBe("dark");
    // 書体は、Aizome の IBM Plex。同じサーバーから読み込む（外部へは読みに行かない）。
    expect(
      await page.evaluate(`document.fonts.ready.then(() => [document.fonts.check('14px "IBM Plex Sans JP"'), document.fonts.check('600 14px "IBM Plex Sans JP"'), document.fonts.check('13px "IBM Plex Mono"')])`),
    ).toEqual([true, true, true]);
    expect(await page.locator(".fx-frame").count()).toBe(16);

    await button("フレーム 7").click();
    expect(await page.locator('[data-testid="frame-count"]').textContent()).toBe("7 / 16");
    const before = await preview();

    // 色を変える（色のコードの欄）。
    await page.getByLabel("色のコード").fill("#2060ff");
    await page.keyboard.press("Enter");
    let text = await saved();
    expect(changedLines(shockwave, text)).toEqual(['    "color": { "type": "color", "value": "#2060ff", "label": "色" },']);
    expect(await preview()).not.toBe(before);

    // 光の強さを変える（スライダー）。矢印キーで 1 刻み動かす。
    await page.getByLabel("光の強さ", { exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    text = await saved();
    expect(changedLines(shockwave, text)).toEqual([
      '    "color": { "type": "color", "value": "#2060ff", "label": "色" },',
      '    "power": { "type": "number", "value": 1.01, "min": 0, "max": 3, "label": "光の強さ" }',
    ]);

    // キャンバスの設定。
    await page.getByLabel("フレーム数").fill("12");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(text).toContain('"canvas": { "size": [128, 128], "frames": 12, "fps": 24, "loop": false }');
    await page.locator(".fx-frame").nth(11).waitFor();
    expect(await page.locator(".fx-frame").count()).toBe(12);

    // 元に戻す。3 回で、元のファイルと 1 バイトも違わなくなる。
    for (let i = 0; i < 3; i++) await button("元に戻す").click();
    expect(await saved()).toBe(shockwave);
    expect(await button("元に戻す").isDisabled()).toBe(true);

    // 明るい表示に切り替えられる。
    await button("明るい表示に切り替える").click();
    expect(await page.evaluate("document.documentElement.dataset.theme")).toBe("light");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-tune.png` });
  });

  it("開いたままファイルが外部で変わると、数秒以内に反映し、何が変わったかを知らせる。検証を通らない間は、直前の絵のまま", async () => {
    await openEditor("shockwave.fx.json");
    await button("フレーム 7").click();
    const before = await preview();

    // Claude がファイルを編集した、という想定。色を青に変える。
    const edited = setGraphParamValue(shockwave, "color", "#2060ff");
    const started = Date.now();
    writeFileSync(file, edited);
    await page.locator(".fx-notice").waitFor({ timeout: REFLECT_MS });
    expect(Date.now() - started).toBeLessThan(REFLECT_MS);
    expect(await page.locator(".fx-notice__title").textContent()).toBe("ファイルが外部で変更されました");
    expect(await page.locator(".fx-notice__line").allTextContents()).toEqual(["調整値「色」が #ffb347 から #2060ff になりました。"]);
    expect(await page.getByLabel("色のコード").inputValue()).toBe("#2060ff");
    const after = await preview();
    expect(after).not.toBe(before);

    // 検証を通らない中身になった。件数と一覧を出し、絵は直前のまま。
    writeFileSync(file, edited.replace('"radiusPx": 6', '"radius": 6'));
    await page.locator('[data-testid="validation"]', { hasText: "エラー 1 件" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-view__note").textContent()).toBe("検証を通るまで、プレビューは直前に描けた絵を表示します。");
    expect(await preview()).toBe(after);
    await page.locator('[data-testid="validation"]').click();
    const problem = page.locator(".fx-problem");
    // コード、場所、メッセージ、直し方の 4 点（`fxgraph validate` と同じ）。
    expect(await problem.locator(".fx-problem__code").textContent()).toBe("エラーE_UNKNOWN_KEY");
    expect(await problem.locator(".fx-problem__path").textContent()).toBe("nodes.glow.radius");
    expect(await problem.locator("p").allTextContents()).toEqual(['ノード "glow"（filter.glow）に "radius" というパラメータはありません。', '直し方: "radiusPx" を使う。']);
    // そのノードを開く。「グラフ」画面へ移り、ノードに「エラー」の印が付いている。
    await button("glow を開く").click();
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("glow");
    expect(await page.locator('[data-node="glow"] .az-badge').textContent()).toBe("エラー");
    await button("調整").click();

    // JSON として読めない中身になった。場所を知らせ、直前の内容を出したまま、編集を止める。
    writeFileSync(file, edited.replace('"version": 1,', '"version": 1,,'));
    await page.locator(".fx-banners .az-alert__title", { hasText: "ファイルを JSON として読めません" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-banners .az-alert__body").textContent()).toContain("2 行 16 列に構文エラーがあります。");
    expect(await page.getByLabel("色のコード").isDisabled()).toBe(true);
    expect(await page.locator('[data-testid="sync"]').textContent()).toBe("編集できません");
    expect(await preview()).toBe(after);

    // 直ると、読み直して、また描く。
    writeFileSync(file, shockwave);
    await page.locator(".fx-banners").waitFor({ state: "detached", timeout: REFLECT_MS });
    await page.locator('[data-testid="validation"]', { hasText: "検証は問題なし" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.getByLabel("色のコード").isDisabled()).toBe(false);
    expect(await preview()).toBe(before);
  });

  it("「グラフ」画面で、ノードのパラメータと配線を変えられる。差分に、関係のない行が出ない", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-node").count()).toBe(7);
    // どのノードにも、サムネイル（そのノードの出力）が描かれている。
    expect(await page.evaluate('[...document.querySelectorAll(".fx-node canvas")].every((canvas) => canvas.width > 1)')).toBe(true);

    // ノードを選ぶと、インスペクタに、ノード定義から作った欄が出る。
    await page.locator('[data-node="glow"]').click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("glowfilter.glow");
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["in", "radiusPx", "strength", "color", "comment"]);
    expect(await page.locator(".fx-inspector__body legend").textContent()).toBe("にじみの足し方（mode）");

    // パラメータを変える。
    await page.getByLabel("ぼかしの半径の値").fill("9");
    await page.keyboard.press("Enter");
    await page.getByLabel("behind").check();
    let text = await saved();
    expect(changedLines(shockwave, text)).toEqual(['    "glow":  { "type": "filter.glow", "in": "tint", "radiusPx": 9, "strength": "$power", "mode": "behind" },']);

    // 値の種類を変える。定数を、トゥイーンに。
    await page.locator('[data-field="radiusPx"]').getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /トゥイーン/ }).click();
    await page.getByLabel("終了値").fill("2");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(text).toContain('"radiusPx": { "from": 9, "to": 2 }');
    // 数値のトゥイーンには、点をつまんで直せる曲線が出る（SPEC 14.3）。
    expect(await page.locator('[data-field="radiusPx"] .fx-plot').count()).toBe(1);
    expect(await page.locator('[data-field="radiusPx"] [data-point]').count()).toBe(2);

    // 配線を変える。noise の出力から、tint の in へ線を引く。
    const from = (await page.locator('[data-node="noise"] .react-flow__handle.source').boundingBox())!;
    const to = (await page.locator('[data-node="tint"] .react-flow__handle.target').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + 20, { steps: 4 });
    // 引いている間、つなげる入力を強調する。自分自身や、循環になる入力は強調しない。
    expect(await page.locator('[data-node="tint"] .fx-handle--target').count()).toBe(1);
    expect(await page.locator('[data-node="noise"] .fx-handle--target').count()).toBe(0);
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
    await page.mouse.up();
    text = await saved();
    expect(text).toContain('"tint":  { "type": "color.ramp", "in": "noise", "stops": ["#00000000", "$color", "#ffffff"] },');
    // 変わったのは、glow と tint の 2 行だけ。
    expect(changedLines(shockwave, text)).toHaveLength(2);
    expect(text.split("\n")).toHaveLength(shockwave.split("\n").length);

    // 書き戻したファイルは、Claude がそのまま続きを編集できる（検証を通る）。
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-graph.png` });
  });

  it("ノードを足す、名前を変える、動かす、消す。動かしたノードの位置だけを、ファイルに書く", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // 足す。検索の欄と、種類別の一覧。
    await button("ノードを追加").click();
    expect(await page.locator(".fx-palette__item").count()).toBe(registry.size);
    await page.getByLabel("ノードの種類を探す").fill("ぼかす");
    await page.locator(".fx-palette__item", { hasText: "filter.blur" }).click();
    let text = await saved();
    expect(changedLines(shockwave, text)).toEqual(['    "blur": { "type": "filter.blur" },']);
    // 足したノードを選んでいる。必須の入力がまだつながっていないので、「エラー」の印が付く。
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("blur");
    expect(await page.locator('[data-node="blur"] .az-badge').textContent()).toBe("エラー");

    // 名前を変える。使えない名前には、理由を出す。
    await page.locator('[data-node="blur"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "名前を変える" }).click();
    await page.getByLabel("ノードの名前").fill("tint");
    expect(await page.locator(".fx-pop .az-field__error").textContent()).toBe("「tint」は、すでに使われています。別の名前にしてください。");
    expect(await button("変更").isDisabled()).toBe(true);
    await page.getByLabel("ノードの名前").fill("soften");
    await button("変更").click();
    text = await saved();
    expect(text).toContain('    "soften": { "type": "filter.blur" },');

    // 動かす。動かしたノードの位置だけが、layout に入る。
    const others = async (): Promise<unknown[]> => Promise.all(["ring", "noise", "warp", "fade", "out"].map((id) => page.locator(`[data-node="${id}"]`).boundingBox()));
    const placed = await others();
    const box = (await page.locator('[data-node="soften"]').boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 14);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + 80, { steps: 4 });
    await page.mouse.move(box.x + 0, box.y + 150, { steps: 4 });
    const dropped = (await page.locator('[data-node="soften"]').boundingBox())!;
    expect(dropped.y - box.y).toBeGreaterThan(100);
    await page.mouse.up();
    text = await saved();
    expect(Object.keys((JSON.parse(text) as { layout: object }).layout)).toEqual(["soften"]);
    // 動かしたノードは、置いた所にある。ほかのノードは、動かない（自動配置のまま）。
    expect(await page.locator('[data-node="soften"]').boundingBox()).toEqual(dropped);
    expect(await others()).toEqual(placed);

    // 消す。確認は出さない。layout の位置も消える。
    await page.locator('[data-node="soften"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "削除する" }).click();
    expect(await saved()).toBe(shockwave);
    expect(await page.locator(".fx-node").count()).toBe(7);

    // 元に戻すと、消したノードが、位置ごと戻る。
    await button("元に戻す").click();
    text = await saved();
    expect(text).toContain('"soften": { "type": "filter.blur" }');
    expect(text).toContain('"soften": [');
  });

  it("色とキーの行を消す。コメントと説明を直す", async () => {
    await openEditor("shockwave.fx.json");

    // 説明（description）。「調整」画面の列で直す。上部のバーにも出る。
    await page.getByLabel("グラフの説明").fill("広がって消える輪");
    await page.keyboard.press("Enter");
    let text = await saved();
    expect(changedLines(shockwave, text)).toEqual(['  "description": "広がって消える輪",']);
    expect(await page.locator(".fx-bar__desc").textContent()).toBe("広がって消える輪");
    await button("元に戻す").click();
    expect(await saved()).toBe(shockwave);

    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    await page.locator('[data-node="tint"]').click();

    // 色を足して、消す。足した色を消すと、グラデーションは元の見た目に戻る。
    await button("色を追加").click();
    text = await saved();
    expect(text).toContain('"stops": [[0, "#00000000"], [0.5, "$color"], [0.75, "#ffd9a3"], [1, "#ffffff"]]');
    // 1 色 1 行の並びは、折りたたんである（SPEC 14.3）。開いて、行のボタンで消す。
    expect(await page.locator(".fx-remove").count()).toBe(0);
    await button("色の一覧（4 個）").click();
    expect(await page.locator(".fx-remove").count()).toBe(4);
    await button("3 つ目の色を削除").click();
    text = await saved();
    expect(text).toContain('"stops": [[0, "#00000000"], [0.5, "$color"], [1, "#ffffff"]]');
    expect(validateText(text, registry).graph!.nodes.tint!.params.stops).toEqual(validateText(shockwave, registry).graph!.nodes.tint!.params.stops);
    // 残りの色の位置は変えない。色は 2 個以上要るので、最後の 2 個は消せない。
    await button("1 つ目の色を削除").click();
    text = await saved();
    expect(text).toContain('"stops": [[0.5, "$color"], [1, "#ffffff"]]');
    expect(await button("1 つ目の色を削除").isDisabled()).toBe(true);
    expect(await button("2 つ目の色を削除").isDisabled()).toBe(true);

    // コメント。空にすると、ファイルから消える。
    await page.getByLabel("コメント").fill("色を付ける");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(text).toContain('"stops": [[0.5, "$color"], [1, "#ffffff"]], "comment": "色を付ける" },');
    await page.getByLabel("コメント").fill("");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(text).not.toContain("comment");

    // キーを足して、消す。キーは 1 個以上要るので、最後の 1 個は消せない。
    await page.locator('[data-node="glow"]').click();
    await page.locator('[data-field="radiusPx"]').getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /キー/ }).click();
    await button("キーを追加").click();
    text = await saved();
    expect(text).toContain('"radiusPx": { "keys": [[0, 6], [0.5, 6], [1, 6]] }');
    await button("キーの一覧（3 個）").click();
    await button("2 つ目のキーを削除").click();
    await button("2 つ目のキーを削除").click();
    text = await saved();
    expect(text).toContain('"radiusPx": { "keys": [[0, 6]] }');
    expect(await button("1 つ目のキーを削除").isDisabled()).toBe(true);
    expect(runCli("validate", file).stdout).toContain("ok ");
  });

  // ---- 曲線と色の帯を、つまんで直す（SPEC 14.3） ----

  interface Point {
    x: number;
    y: number;
  }
  const centerOf = async (locator: ReturnType<Page["locator"]>): Promise<Point> => {
    const box = (await locator.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** 曲線の枠の中の位置。t は時刻、value は値。min と max は、縦の範囲。compact は、低い枠（vec2 のトゥイーン）。 */
  const plotAt = async (field: string, t: number, value: number, min: number, max: number, compact = false): Promise<Point> => {
    const box = (await page.locator(`[data-field="${field}"] .fx-plot`).boundingBox())!;
    const [bottom, height] = compact ? [94, 80] : [120, 104];
    return { x: box.x + 8 + (box.width - 16) * t, y: box.y + bottom - height * ((value - min) / (max - min)) };
  };
  /** つまんで動かす。hold は、指を離す前に確かめること。 */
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
  const lineOf = (text: string, id: string): string => text.split("\n").find((line) => line.includes(`"${id}":`))!.trim();

  it("トゥイーンの点をつまんで直す。つまんでいる間はファイルに書かず、指を離すと 1 回で書く。元に戻すのも 1 回（SPEC 14.3）", async () => {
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
      // つまんでいる間は、画面とプレビューだけが変わる。ファイルは変わらない。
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

    // つまんでいる途中で Esc を押すと、やめる（何も書かない）。
    await dragTo(await centerOf(start), await plotAt("opacity", 0.6, 0.3, 0, 1), async () => {
      await page.keyboard.press("Escape");
      expect(await field.locator(".fx-plot__tip").count()).toBe(0);
    });
    expect(await saved()).toBe(text);

    // 動きは、曲線の形を見て選ぶ。10 種類を、2 列に並べる。
    await field.getByRole("button", { name: /^動き/ }).click();
    expect(await page.locator(".fx-ease-menu [role=menuitemradio]").allTextContents()).toEqual(["linear", "step", "inQuad", "outQuad", "inCubic", "outCubic", "inExpo", "outExpo", "inOutQuad", "inOutCubic"]);
    expect(await page.locator(".fx-ease-menu svg path").count()).toBe(10);
    await page.getByRole("menuitemradio", { name: "outCubic", exact: true }).click();
    text = await saved();
    // キーが増えるので、その値（opacity）の全体を書き直す。変わるのは、同じ 1 行。
    expect(lineOf(text, "fade")).toContain('"opacity": { "from": 0.79, "to": 0, "start": 0.2667, "end": 1, "ease": "outCubic" }');
    expect(changedLines(shockwave, text)).toHaveLength(1);
    expect(runCli("validate", file).stdout).toContain("ok ");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-tween.png` });
  });

  it("キーの点をつまんで直す。足す、消す、隣のキーは追い越せない。Shift で吸いつきを外す（SPEC 14.3）", async () => {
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

    // 曲線の上をダブルクリックすると、その時刻（フレームに吸いつく）に、今の曲線の値で、キーを足す。足したキーを選ぶ。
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
      // つまんでいる間は、ボタンと一覧の代わりに、吸いつきの説明を出す。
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

    // 足したキーは、手前のキーの動きを引き継ぐ。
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

  it("色の帯のつまみで、位置を変える、色を足す、消す。色だけを並べた書き方は、動かした時に [位置, 色] に直す（SPEC 14.3）", async () => {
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
    // 調整値の色のつまみの下に、「$」の印を出す。
    expect(await field.locator(".fx-gradient__mark").allTextContents()).toEqual(["$"]);

    // 2 つ目のつまみを、0.62 へ。つまんでいる間は、ファイルに書かない。動かす前の位置に、点線のつまみを残す。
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

    // 帯の上にポインタを置くと、足す位置と、その位置の今の色を出す。クリックすると、そこに足す（絵は変わらない）。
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

    // 隣のつまみは、追い越せない。同じ位置までは寄せられる。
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

    // つまみを、帯から下へ引き離すと、その色を消す。元に戻すのは 1 回。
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

  it("vec2 のトゥイーンとキーの点をつまんで直す。成分ごとに点があり、横に引くと、X と Y が一緒に動く（SPEC 14.3）", async () => {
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
    // X と Y が同じ値で重なるときは、横へずらして描く（どちらもつまめる）。
    const overlapX = await centerOf(end("start", "x"));
    const overlapY = await centerOf(end("start", "y"));
    expect(Math.abs(overlapX.y - overlapY.y)).toBeLessThan(1);
    expect(overlapY.x - overlapX.x).toBeGreaterThan(8);

    // 終わりの X の点を、時刻 0.8、値 0.85 へ。縦は、その成分の終了値。横は、終わりの時刻。
    // 重なっていて、横へずらして描いてある点は、ずらした分だけ、ポインタと時刻がずれる。動かす量で指定する（時刻 1 から 0.8 へ）。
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

    // ダブルクリックで、その時刻に、今の X と Y で、キーを足す。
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

  it("色のトゥイーンとキーのつまみで、時刻を変える。色のキーは、帯の上で足し、引き離して消す（SPEC 14.3）", async () => {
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
    // つまみは、始まりと終わりの 2 つ。足すことも、消すこともできない。
    expect(await field.locator("button.fx-gradient__handle").count()).toBe(2);
    expect(await handle(0).getAttribute("aria-label")).toBe("始まり。時刻 0");
    expect(await handle(1).getAttribute("aria-label")).toBe("終わり。時刻 1");
    const over = await bandAt(0.5);
    await page.mouse.move(over.x, over.y);
    expect(await field.locator(".fx-gradient__handle--still").count()).toBe(0);
    await page.mouse.click(over.x, over.y);
    expect(await saved()).toBe(tween);

    // 始まりのつまみを、時刻 0.4 へ。フレームの時刻に吸いつく。つまんでいる間は、ファイルに書かない。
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

    // 帯の上にポインタを置くと、足す時刻（フレームに吸いつく）と、その時の色を出す。クリックで、キーを足す。
    const at = await bandAt(0.61);
    await page.mouse.move(at.x, at.y);
    expect(await field.getByText("時刻 0.6　#ffffff").count()).toBe(1);
    await page.mouse.click(at.x, at.y);
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.6, "#ffffff"], [1, "#ffffff"]] }');
    await page.mouse.move(at.x, at.y + 300);
    expect(await field.getByText("選んでいるキー（2 つ目）").count()).toBe(1);

    // 選んだキーの色を、調整値にする。つまみの下に「$」の印が出る。
    await page.getByLabel("色", { exact: true }).fill("$color");
    await page.keyboard.press("Enter");
    text = await saved();
    expect(lineOf(text, "glow")).toContain('"color": { "keys": [[0, "#ffffff"], [0.6, "$color"], [1, "#ffffff"]] }');
    expect(await field.locator(".fx-gradient__mark").allTextContents()).toEqual(["$"]);
    expect(await handle(1).getAttribute("aria-label")).toBe("2 つ目のキー。時刻 0.6。調整値 $color");
    const three = text;

    // つまみを、時刻 0.2 へ。隣のキーは、追い越せない。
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

    // つまみを、帯から下へ引き離すと、そのキーを消す。元に戻すのは 1 回。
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

  // ---- 粒の補助線（SPEC 14.4） ----

  const LEGEND = "点: 粒の位置　矢印: 進む向き　線: 道筋（実線は通った分、破線はこれから）";
  const guideToggle = (scope: string) => page.locator(scope).getByRole("button", { name: "補助線", exact: true });
  /** 重ねてある補助線の、点の位置（絵の大きさに対する割合）。粒の名前（key）の順。 */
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

    // 出す。粒ごとに、点、矢印、道筋。粒が出る所に、十字。
    await toggle.click();
    expect(await toggle.getAttribute("aria-pressed")).toBe("true");
    const stage = (what: string) => page.locator(`.fx-stage [data-guide="${what}"]`);
    expect(trace.frames[8]!.length).toBeGreaterThan(20);
    expect(await stage("point").count()).toBe(trace.frames[8]!.length);
    expect(await stage("arrow").count()).toBe(trace.frames[8]!.length);
    expect(await stage("past").count()).toBe(1);
    expect(await stage("future").count()).toBe(1);
    expect(await stage("origin").count()).toBe(1);
    // 粒の絵（streak）は、中央に描いてある。ずれの線も、知らせも出ない。読み方だけが出る。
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

  it("粒の絵がずれているとき、後ろのノードが絵を動かすときに、プレビューの下で知らせる（SPEC 14.4）", async () => {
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
    await page.getByRole("button", { name: "つなぐノード" }).click();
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

    // align を外すと、絵は回らない。知らせの 2 行目が変わる。
    await page.locator('[data-field="align"]').getByRole("switch").click();
    await saved();
    await page.locator(".fx-mini .fx-guide-note__body", { hasText: "その分だけずれて出ます" }).waitFor();
    expect(await note.locator(".fx-guide-note__body").textContent()).toBe("絵は、粒の位置から、その分だけずれて出ます。");
    // 「調整」画面のプレビューの下にも、同じ知らせが出る。
    await button("調整").click();
    expect(await page.locator(".fx-stage .fx-guide-note__title").textContent()).toBe("粒の絵（flash）が、中央から下へ 0.10 ずれています");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // 元に戻すと、知らせも、ずれの線も消える。
    await button("元に戻す").click();
    await button("元に戻す").click();
    expect(await saved()).toBe(original);
    await page.locator(".fx-mini .fx-guide-note").waitFor({ state: "detached" });
    expect(await mini("offset").count()).toBe(0);

    // 粒のノードの後ろに、絵を動かすノード（変形）を置く。出力につながらない粒のノードも、足しておく。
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

    // ここまで、画面からは何も書いていない（ファイルは、外部で書いた中身のまま）。
    expect(readFileSync(file, "utf8")).toBe(moved);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-guides-moving.png` });
  });

  it("補助線を出せるノードがなければ、「補助線」を押せない", async () => {
    await openEditor("shockwave.fx.json");
    expect(await guideToggle(".fx-stage").isDisabled()).toBe(true);
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await guideToggle(".fx-mini").isDisabled()).toBe(true);
    expect(await page.locator(".fx-guides").count()).toBe(0);
  });

  it("複数のノードを、まとめて選ぶ、動かす、消す。消すのは 1 回の操作で、元に戻すのも 1 回", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    const inspector = page.locator(".fx-side--inspector");

    // Ctrl（Mac は Cmd）を押しながら押すと、選択に足す。
    await page.locator('[data-node="ring"]').click();
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("ring");
    await page.locator('[data-node="noise"]').click({ modifiers: ["ControlOrMeta"] });
    await inspector.getByText("2 個のノードを選んでいます。").waitFor();
    expect(await page.locator(".react-flow__node.selected").count()).toBe(2);

    // どれか 1 つをつかんで動かすと、選んだ全部が動く。動かしたノードの位置だけを書く。
    const fixed = await page.locator('[data-node="warp"]').boundingBox();
    const box = (await page.locator('[data-node="ring"]').boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 14);
    await page.mouse.down();
    await page.mouse.move(box.x + 50, box.y + 150, { steps: 5 });
    await page.mouse.move(box.x + 60, box.y + 300, { steps: 5 });
    await page.mouse.up();
    let text = await saved();
    expect(Object.keys((JSON.parse(text) as { layout: object }).layout)).toEqual(["ring", "noise"]);
    expect(await page.locator('[data-node="warp"]').boundingBox()).toEqual(fixed);

    // まとめて消す（右クリックのメニュー）。layout の位置も消える。
    await page.locator('[data-node="ring"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "選んだ 2 個を削除する" }).click();
    text = await saved();
    expect(Object.keys((JSON.parse(text) as { nodes: object }).nodes)).toEqual(["warp", "tint", "glow", "fade", "out"]);
    expect(text).not.toContain("layout");
    await inspector.getByText("ノードを選ぶと、ここに設定を表示します。").waitFor();
    // 元に戻すのは 1 回。
    await button("元に戻す").click();
    text = await saved();
    expect(Object.keys((JSON.parse(text) as { nodes: object }).nodes)).toEqual(["ring", "noise", "warp", "tint", "glow", "fade", "out"]);

    // Shift を押しながら囲むと、囲んだノードを選ぶ。Delete で消す。
    await page.locator(".react-flow__pane").click({ position: { x: 600, y: 600 } });
    const first = (await page.locator('[data-node="tint"]').boundingBox())!;
    const last = (await page.locator('[data-node="out"]').boundingBox())!;
    await page.keyboard.down("Shift");
    await page.mouse.move(first.x - 12, first.y - 12);
    await page.mouse.down();
    await page.mouse.move(first.x + 200, first.y + 80, { steps: 4 });
    await page.mouse.move(last.x + last.width + 12, last.y + last.height + 12, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await inspector.getByText("4 個のノードを選んでいます。").waitFor();
    await page.keyboard.press("Delete");
    await page.locator(".fx-node").nth(3).waitFor({ state: "detached" });
    text = await saved();
    expect(Object.keys((JSON.parse(text) as { nodes: object }).nodes)).toEqual(["ring", "noise", "warp"]);
    // 囲んで消したのを戻し、動かしたのも戻すと、元のファイルと 1 バイトも違わない。
    await button("元に戻す").click();
    await button("元に戻す").click();
    expect(await saved()).toBe(shockwave);
    expect(await button("元に戻す").isDisabled()).toBe(true);
  });

  it("状態を持つノードのあるグラフ（火花）も、プレビューとサムネイルを描く。フレームを行き来しても、値を変えて戻しても、同じ絵になる（SPEC 14.2）", async () => {
    await openEditor("sparks.fx.json");
    const original = readFileSync(file, "utf8");
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    expect(await page.locator(".fx-frame").count()).toBe(20);

    // フレームを飛ばしても、戻っても、同じフレームは同じ絵になる。
    await button("フレーム 8").click();
    const eighth = await preview();
    await button("フレーム 3").click();
    const third = await preview();
    expect(third).not.toBe(eighth);
    await button("フレーム 8").click();
    expect(await preview()).toBe(eighth);
    await button("フレーム 1").click();
    await button("フレーム 3").click();
    expect(await preview()).toBe(third);

    // 調整値を変えると、粒を最初から計算し直して、絵が変わる。元に戻すと、元の絵になる。
    await button("フレーム 8").click();
    await page.getByLabel("散り方", { exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await saved()).toContain('"seed": { "type": "int", "value": 6,');
    expect(await preview()).not.toBe(eighth);
    await button("元に戻す").click();
    expect(await saved()).toBe(original);
    expect(await preview()).toBe(eighth);

    // 「グラフ」画面。状態を持つノードにも、サムネイルが出る。インスペクタは、ノード定義から作る。
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-node").count()).toBe(9);
    expect(await page.evaluate('[...document.querySelectorAll(".fx-node canvas")].every((canvas) => canvas.width > 1)')).toBe(true);
    await page.locator('[data-node="tails"]').click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("tailsfilter.trail");
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["in", "length", "drift", "scale", "center", "blurPx", "substeps", "comment"]);
    await page.locator('[data-node="sparks"]').click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("sparksparticle.simulate");
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toContain("gravity");

    // ノードの値を変えても、描き直す。
    await page.getByLabel("抵抗の値").fill("3");
    await page.keyboard.press("Enter");
    expect(await saved()).toContain('"drag": 3,');
    await page.locator('[data-node="out"] canvas').waitFor();
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-sparks.png` });
  });

  it("爆発のレシピ（23 ノード）が、1440×900 の「グラフ」画面に収まる", async () => {
    await openEditor("recipe-explosion.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    expect(await page.locator(".fx-node").count()).toBe(23);
    expect(await page.locator(".fx-head__count").first().textContent()).toBe("23 ノード");
    // 設計キャンバスの絵と同じ、76% の縮小。
    expect(await page.getByLabel("グラフの拡大率").textContent()).toBe("76%");
    const area = (await page.locator(".fx-graph").boundingBox())!;
    for (const node of await page.locator(".fx-node").all()) {
      const box = (await node.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(area.x);
      expect(box.y).toBeGreaterThanOrEqual(area.y);
      expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
      expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
    }
    // つないでいない任意の入力は、出さない（composite.layers は、つないである 4 つだけ）。
    expect(await page.locator('[data-node="light"] .fx-node__inputs span').allTextContents()).toEqual(["in1", "in2", "in3", "in4"]);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-explosion.png` });
  });
});
