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
    // .fx.json がないフォルダを指定しても E_FILE で親切に示す（Wave 7）。
    const emptyDir = mkdtempSync(join(tmpdir(), "fxgraph-empty-"));
    try {
      const empty = runCli("editor", emptyDir);
      expect(empty.status).toBe(1);
      expect(empty.stderr).toContain("E_FILE");
      expect(empty.stderr).toContain(".fx.json ファイルがありません");
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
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

  /** examples のグラフを写して開く。text を渡すと、その中身で開く（example は、ファイルの名前）。 */
  async function openEditor(example: string, text = readFileSync(join(root, "examples", example), "utf8"), ref?: string): Promise<void> {
    if (page && !page.isClosed()) await page.close();
    if (server) await server.close();
    file = join(dir, example);
    writeFileSync(file, text);
    const currentServer = await startEditorServer({ file, port: 0, ref });
    server = currentServer;
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10_000);
    page.on("request", (outgoing) => {
      if (!outgoing.url().startsWith(currentServer.url)) external.push(outgoing.url());
    });
    page.on("pageerror", (error) => failures.push(error.message));
    await page.goto(currentServer.url);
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
    if (page && !page.isClosed()) await page.close();
    if (server) await server.close();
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
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["in", "radiusPx", "strength", "threshold", "color", "comment"]);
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
    expect(await page.locator(".fx-palette__item:not([data-library])").count()).toBe(registry.size);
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
    await page.getByLabel("抵抗の値", { exact: true }).fill("3");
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
    // 欄の下に、入れられる値の説明と、使っている所の数（設計キャンバスの絵のとおり）。
    expect(await page.locator(".fx-part-notes .fx-caption").allTextContents()).toEqual([
      "部品の調整値に入れられるのは、定数、グラフの調整値、時間を使わない式です。動きは、部品の中で付けます。",
      "部品「回る玉」は、3 か所で使われています。",
    ]);
    // 札を 2 枚重ねた形（影で、後ろの札を描く）。ふつうのノードには、ない。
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
    // 書かれていない値（既定値のまま）を書くと、そのキーが、部品の調整値の順に足される。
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

    // 足す。「ノードを追加」の一覧に、このグラフの部品も出る。
    await button("ノードを追加").click();
    expect(await page.locator(".fx-palette__item").count()).toBe(registry.size + 1);
    await page.getByLabel("ノードの種類を探す").fill("回る玉");
    // 部品の行は、上に部品のラベル、下に種類の名前と、使っている所の数。
    expect(await page.locator(".fx-palette__item").allTextContents()).toEqual(["回る玉part.orb　3 か所"]);
    await page.locator(".fx-palette__item", { hasText: "part.orb" }).click();
    text = await saved();
    expect(changedLines(edited, text)).toEqual(['    "orb": { "type": "part.orb" },']);
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("orbpart.orb中を開く");
    expect(await page.locator('[data-node="orb"]').getAttribute("data-part")).toBe("orb");
    expect(await page.locator('[data-node="orb"] .fx-node__type').textContent()).toBe("部品 回る玉");
    expect(await page.locator('[data-testid="part-uses"]').textContent()).toBe("部品「回る玉」は、4 か所で使われています。");
    // 入力のない部品なので、足しただけで描ける。サムネイルが出る。
    expect(await page.locator('[data-node="orb"] .az-badge').count()).toBe(0);
    await expect.poll(async () => (await thumbnail("orb")).lit).toBeGreaterThan(0);

    // つなぐ。足したノードの出力から、orbs の 4 つ目の入力へ線を引く。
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

    // 消す。つないでいた入力と、位置も消える。足す前の中身に戻る。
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

  it("部品の中を開く。「グラフ」画面が、部品の中のノードに替わる。絵は、開いた所の値で出す。部品の中を直すと、部品の定義の行だけが変わる（SPEC 14.5）", async () => {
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
    expect(await band.textContent()).toBe("この部品は、3 か所で使われています。ここで直すと、全部に効きます。絵は、orbB の値で出しています。");
    // 中のノード。作りは、「グラフ」画面と同じ。出力にするノードに、印。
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
    // サムネイルは、開いた所（orbB）で展開したノードの絵。
    const ballB = await thumbnailOf("ball");
    expect(ballB.lit).toBeGreaterThan(0);
    expect((await thumbnailOf("body")).lit).toBeGreaterThan(ballB.lit);

    // ノードを選んでいないときのインスペクタは、部品の設定。
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("回る玉part.orb");
    expect(await page.locator(".fx-inspector__head .fx-caption").textContent()).toBe("部品の設定。ノードを選ぶと、そのノードの設定に替わります。");
    expect(await page.locator("[data-part-param]").evaluateAll((rows) => rows.map((row) => row.textContent))).toEqual(["回り始める位置$phasenumber　既定 0　範囲 0〜1", "玉の大きさ$sizenumber　既定 0.05　範囲 0.02〜0.08"]);
    expect(await page.locator(".fx-psec__note").textContent()).toBe("入力はありません。足すと、グラフの左端に、入力のノードが出ます。");
    expect(await page.getByLabel("出力にするノード（out）").inputValue()).toBe("body");
    const uses = page.getByRole("group", { name: "使っている所" });
    expect(await uses.getByRole("button").allTextContents()).toEqual(["orbA", "orbB", "orbC"]);
    expect(await uses.getByRole("button", { name: "orbB" }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByLabel("ラベル（label）").inputValue()).toBe("回る玉");
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-part-inside.png` });

    // 使っている所を替えると、その値で、絵を出す（orbC は、玉が小さい）。ファイルは、変わらない。
    await uses.getByRole("button", { name: "orbC" }).click();
    await expect.poll(async () => band.textContent()).toBe("この部品は、3 か所で使われています。ここで直すと、全部に効きます。絵は、orbC の値で出しています。");
    expect(await page.locator(".fx-crumbs").textContent()).toBe("グラフ›orbC の中");
    await expect.poll(async () => (await thumbnailOf("ball")).lit).toBeLessThan(ballB.lit);
    expect(readFileSync(file, "utf8")).toBe(original);

    // 中のノードを選ぶと、そのノードの設定。値は、開いた所の値で求める。値を変えると、部品の定義の、その行だけが変わる。
    const before = await miniPicture();
    await page.locator('[data-node="haloDim"]').click();
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("haloDimcolor.opacity");
    expect(await page.locator(".fx-inspector__body .fx-field__key").allTextContents()).toEqual(["in", "opacity", "comment"]);
    const opacity = page.locator('[data-field="opacity"]');
    await opacity.getByRole("textbox").fill("0.9");
    await page.keyboard.press("Enter");
    let text = await saved();
    expect(changedLines(original, text)).toEqual(['        "haloDim": { "type": "color.opacity", "in": "halo", "opacity": 0.9 },']);
    // 全部の所に効く（最終の絵が変わる）。
    await expect.poll(miniPicture).not.toBe(before);

    // 値を調整値につなぐ一覧は、部品の調整値と、グラフの調整値に分かれる。
    await opacity.getByLabel("値の種類").click();
    await page.getByRole("menuitemradio", { name: /調整値/ }).click();
    const menu = page.getByRole("menu", { name: "つなぐ調整値" });
    expect(await menu.locator(".fx-menu__group").allTextContents()).toEqual(["部品の調整値（使う所ごとに、値を変えられる）", "グラフの調整値（どこでも、同じ値）"]);
    expect(await menu.getByRole("menuitemradio").evaluateAll((items) => items.map((item) => item.querySelector(".fx-mono")!.textContent))).toEqual(["$phase", "$size", "$reach", "$flat", "$tail"]);
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["部品に、新しい調整値を作る", "グラフに、新しい調整値を作る"]);
    // 部品に、新しい調整値を作る。今の値が、既定の値になる。使っている所の絵は、変わらない。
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

    // 入力を足す。入力だけのノードが、左端に出る。使っている所は、つなぐまで、検証のエラーになる。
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
    // 消す。中のつなぎが外れ、inputs ごと消える。足す前の中身に戻る。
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

    // 中のノードを、足す、名前を変える、動かす、消す。一覧には、出力ノードと、部品は出ない。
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

    // グラフに戻る。開いていた所のノードを、選んでいる。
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
    // 選んだ所には、部品を使うノードが 1 つ入る。絵は、変わらない。
    expect(await page.locator(".fx-node").count()).toBe(5);
    expect(await page.locator('[data-node="wave"] .fx-node__type').textContent()).toBe("部品 波");
    expect(await page.locator(".fx-inspector__title").textContent()).toBe("wavepart.wave中を開く");
    expect(await page.locator('[data-testid="validation"]').textContent()).toBe("検証は問題なし");
    await expect.poll(miniPicture).toBe(picture);
    expect(runCli("validate", file).stdout).toContain("ok ");
    const made = text;

    // 部品にできないときは、理由を出して、断る。
    await page.locator('[data-node="tint"]').click();
    await page.locator('[data-node="fade"]').click({ modifiers: ["ControlOrMeta"] });
    await page.locator('[data-node="fade"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "選んだ 2 個を、部品にする" }).click();
    const refused = page.getByRole("dialog", { name: "部品にできません" });
    expect(await refused.locator(".fx-pop__text").textContent()).toBe("外へつながるノードが 2 つあります（tint、fade）。部品の出力は 1 つです。1 つにまとまる所まで選んでください。");
    await button("閉じる").click();
    expect(await saved()).toBe(made);

    // 「ノードを追加」の一覧の、部品の行。使われている間は、消せない。
    await button("ノードを追加").click();
    await page.getByLabel("ノードの種類を探す").fill("波");
    const row = page.locator('.fx-palette__part[data-part="wave"]');
    expect(await row.locator(".fx-palette__item").textContent()).toBe("波part.wave　1 か所");
    expect(await row.getByRole("button", { name: "消す" }).isDisabled()).toBe(true);
    expect(await row.locator(".fx-palette__part-note").textContent()).toBe("1 か所で使われているので、消せません。使っている所を、先に解くか、削除してください。");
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

  it("部品の中の粒のノードにも、補助線を出す。部品の入力をつなぎ替えられる。部品の定義に誤りがあると、使っているノードの全部に印を付ける（SPEC 2.6、14.4）", async () => {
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

    // 「調整」画面。補助線は、部品の中の粒のノード（展開した後の ID）の分を、全部出す。
    await button("フレーム 4").click();
    expect(await guideToggle(".fx-stage").isDisabled()).toBe(false);
    await guideToggle(".fx-stage").click();
    await page.locator(".fx-stage .fx-guides").waitFor();
    const guideNodes = (scope: string): Promise<(string | null)[]> => page.locator(`${scope} [data-guide-node]`).evaluateAll((groups) => groups.map((group) => group.getAttribute("data-guide-node")));
    expect(await guideNodes(".fx-stage")).toEqual(["a.sim", "b.sim"]);
    expect(expected("a.sim", 3).length).toBeGreaterThan(0);
    expect(await shown(".fx-stage", "a.sim")).toEqual(expected("a.sim", 3));
    expect(await shown(".fx-stage", "b.sim")).toEqual(expected("b.sim", 3));

    // 「グラフ」画面。部品を使っているノードを選ぶと、その中の粒のノードの分だけを出す。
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

    // 部品の定義に誤りがある。場所は、部品の中。使っているノードの全部に「エラー」の印が付く。絵は、直前のまま。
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

    // ない部品を使っているノード。部品の名前をそのまま出し、インスペクタで知らせる。
    writeFileSync(file, burst.replace('"b": { "type": "part.burst", "in": "dot", "seed": 7 }', '"b": { "type": "part.nothing" }'));
    await page.locator('[data-node="b"] .fx-node__type', { hasText: "部品 nothing" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-node--error").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-node")))).toEqual(["b"]);
    await page.locator('[data-node="b"]').click();
    expect(await page.locator(".fx-side--inspector .fx-empty").textContent()).toBe("「nothing」という部品は、使えません（ないか、定義に誤りがあります）。問題の一覧を確かめてください。");

    // 直ると、また描く。
    writeFileSync(file, burst);
    await page.locator('[data-testid="validation"]', { hasText: "検証は問題なし" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-node--error").count()).toBe(0);

    // 入力のある部品の中を開く（SPEC 14.5）。入力は、入力だけのノード。絵は、開いた所で、つないである絵。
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
    // 部品の中で、粒のノードを選んでいる間は、開いた所の、そのノードの分だけを出す。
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

    // 1. スポイト（PixelProbe）。フレーム 4 の明るいリング上へカーソルを当ててクリック固定する。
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
});
