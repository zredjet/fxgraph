import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registry, validateText, type EncodedImage } from "@fxgraph/core";
import { addNode, autoLayout, clearLayout, removeNode, setGraphParamValue, setLayout, type LayoutNode } from "@fxgraph/core/edit";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type ChangeEvent, type EditorServer, type GraphResponse } from "../src/editor/server";
import { BLUE_WEBP, RED_WEBP, root, runCli } from "./helpers";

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

  it("ファイルの内容と、そのハッシュを返す", async () => {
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

  it("外部でファイルが変わると、数秒以内に通知する", async () => {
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

  it("自分の書き込みも通知する。内容が同じ書き込みは通知しない", async () => {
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

  it("古い内容を元にした書き込みは拒否し、今の内容を返す（外部の変更を上書きしない）", async () => {
    const graph = await getGraph(server);
    const external = setGraphParamValue(shockwave, "color", "#40a0ff");
    writeFileSync(file, external);
    const response = await put(server, { text: setGraphParamValue(graph.text, "power", 2), baseRevision: graph.revision });
    expect(response.status).toBe(409);
    const current = (await response.json()) as GraphResponse;
    expect(current.text).toBe(external);
    expect(readFileSync(file, "utf8")).toBe(external);

    // 返ってきた内容を元にやり直せば、書ける。
    const retried = await put(server, { text: setGraphParamValue(current.text, "power", 2), baseRevision: current.revision });
    expect(retried.status).toBe(200);
    expect(readFileSync(file, "utf8")).toContain('"value": "#40a0ff"');
    expect(readFileSync(file, "utf8")).toContain('"value": 2,');
  });

  it("JSON として読めない内容と、形の違う本文は書かない", async () => {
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

  it("別のサイトからの書き込みを拒否する", async () => {
    const { revision } = await getGraph(server);
    const response = await put(server, { text: setGraphParamValue(shockwave, "power", 2), baseRevision: revision }, { Origin: "http://evil.example" });
    expect(response.status).toBe(403);
    expect(readFileSync(file, "utf8")).toBe(shockwave);
    const own = await put(server, { text: setGraphParamValue(shockwave, "power", 2), baseRevision: revision }, { Origin: `http://127.0.0.1:${server.port}` });
    expect(own.status).toBe(200);
  });

  it("127.0.0.1 と localhost 以外の名前でのアクセスを拒否する", async () => {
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

  it("ファイルが消えると通知し、戻るとまた通知する", async () => {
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
    // スタイルは、外部のフォントやスタイルシートを読み込まない。
    expect(await style.text()).not.toMatch(/@import|url\(\s*["']?https?:/);
    expect((await fetch(`${server.url}nothing`)).status).toBe(404);
    expect((await fetch(`${server.url}fxgraph.js`)).status).toBe(404);

    // フォントのファイル（IBM Plex）。IBM が配っているものを、内容を変えずに渡す。ライセンス文も添える。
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
    // フォントの名前の形でも、置いていないファイルや、ほかのフォルダは渡さない。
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

  it("画像が変わると通知する。画像がなければ、理由を返す", async () => {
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

  it("WebP を同じ寸法の別の絵に差し替えても通知し、同じグラフの別の WebP と混同しない", async () => {
    const current = JSON.parse(readFileSync(join(dir, "sprite-hit.fx.json"), "utf8")) as { nodes: Record<string, unknown> };
    current.nodes.a = { type: "image.load", path: "assets/a.webp" };
    current.nodes.b = { type: "image.load", path: "assets/b.webp" };
    writeFileSync(join(dir, "assets/a.webp"), RED_WEBP);
    writeFileSync(join(dir, "assets/b.webp"), BLUE_WEBP);
    writeFileSync(join(dir, "webp.fx.json"), JSON.stringify(current));
    const webpServer = await startEditorServer({ file: join(dir, "webp.fx.json"), port: 0 });
    try {
      const events = await openEvents(webpServer);
      const first = await events.next();
      const contentOf = async (path: string): Promise<string | undefined> => {
        const entry = (await getGraph(webpServer)).images[path]!;
        if (!("key" in entry)) throw new Error("画像を読めていません。");
        const image = (await (await fetch(`${webpServer.url}api/image/${entry.key}`)).json()) as EncodedImage;
        return image.webpFrames?.[0]?.data;
      };
      expect(await contentOf("assets/a.webp")).toBe(RED_WEBP.toString("base64"));
      expect(await contentOf("assets/b.webp")).toBe(BLUE_WEBP.toString("base64"));

      writeFileSync(join(dir, "assets/a.webp"), BLUE_WEBP);
      const changed = await events.next();
      expect(changed.revision).toBe(first.revision);
      expect(changed.imagesRevision).not.toBe(first.imagesRevision);
      expect(await contentOf("assets/a.webp")).toBe(BLUE_WEBP.toString("base64"));
      await events.close();
    } finally {
      await webpServer.close();
    }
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

  it("使われているポートを指定すると、修正方法を示す", async () => {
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

  it("静的ファイルキャッシュは同一 mtime の内容差替でも古い内容を返さず、欠損フォントに 404 を返す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fxgraph-editor-cache-"));
    const bundleDir = join(dir, "dist");
    mkdirSync(bundleDir, { recursive: true });
    const file = join(dir, "shockwave.fx.json");
    writeFileSync(file, shockwave);
    const jsPath = join(bundleDir, "editor.js");
    writeFileSync(jsPath, "/* first */");
    const origStat = statSync(jsPath);
    const server = await startEditorServer({ file, port: 0, bundleDir });
    try {
      const r1 = await fetch(`${server.url}editor.js`);
      expect(r1.status).toBe(200);
      expect(await r1.text()).toBe("/* first */");

      // サイズが変わる書き換え後に mtime を元へ戻しても新内容が返る。
      writeFileSync(jsPath, "/* second-updated-bundle */");
      utimesSync(jsPath, origStat.atime, origStat.mtime);
      const r2 = await fetch(`${server.url}editor.js`);
      expect(r2.status).toBe(200);
      expect(await r2.text()).toBe("/* second-updated-bundle */");

      // 存在しないフォントは 0 バイトの 200 immutable ではなく 404 JSON を返す。
      const missingFont = await fetch(`${server.url}IBMPlexSansJP-Regular.woff2`);
      expect(missingFont.status).toBe(404);
      expect(missingFont.headers.get("cache-control")).not.toContain("immutable");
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

  it.each(files)("%s は、追加して消す、位置を書いて消す、で元の文字列に戻る", (name) => {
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
  let context: BrowserContext;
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
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  });

  afterAll(async () => {
    try {
      await context?.close();
    } finally {
      await browser?.close();
    }
  });

  /** examples のグラフをコピーして開く。text を渡すと、その内容で開く（example は、ファイルの名前）。 */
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
      // どのテストでも、ページは外部へ何も読みに行かず、エラーも発生させない。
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

  /** 書き込みが済むまで待って、ファイルの内容を返す。 */
  const saved = async (): Promise<string> => {
    await page.locator('.fx-app[data-sync="synced"]').waitFor();
    return readFileSync(file, "utf8");
  };
  /** before と after で、内容が違う行（after の側）。 */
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
    // フォントは、Aizome の IBM Plex。同じサーバーから読み込む（外部へは読みに行かない）。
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

  it("開いたままファイルが外部で変わると、数秒以内に反映し、何が変わったかを通知する。検証を通らない間は、直前の絵のまま", async () => {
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

    // 検証を通らない内容になった。件数と一覧を出し、絵は直前のまま。
    writeFileSync(file, edited.replace('"radiusPx": 6', '"radius": 6'));
    await page.locator('[data-testid="validation"]', { hasText: "エラー 1 件" }).waitFor({ timeout: REFLECT_MS });
    expect(await page.locator(".fx-view__note").textContent()).toBe("検証を通るまで、プレビューは直前に描けた絵を表示します。");
    expect(await preview()).toBe(after);
    await page.locator('[data-testid="validation"]').click();
    const problem = page.locator(".fx-problem");
    // コード、場所、メッセージ、修正方法の 4 点（`fxgraph validate` と同じ）。
    expect(await problem.locator(".fx-problem__code").textContent()).toBe("エラーE_UNKNOWN_KEY");
    expect(await problem.locator(".fx-problem__path").textContent()).toBe("nodes.glow.radius");
    expect(await problem.locator("p").allTextContents()).toEqual(['ノード "glow"（filter.glow）に "radius" というパラメータはありません。', '修正方法: "radiusPx" を使う。']);
    // そのノードを開く。「グラフ」画面へ移り、ノードに「エラー」のマークが付いている。
    await button("glow を開く").click();
    expect(await page.locator(".fx-inspector__title h2").textContent()).toBe("glow");
    expect(await page.locator('[data-node="glow"] .az-badge').textContent()).toBe("エラー");
    await button("調整").click();

    // JSON として読めない内容になった。場所を通知し、直前の内容を出したまま、編集を止める。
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
    expect(await page.locator(".fx-inspector__body legend").textContent()).toBe("にじみの合成方法（mode）");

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
    // 数値のトゥイーンには、点をドラッグして直せる曲線が出る（SPEC 14.3）。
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

  it("ノードを追加する、名前を変える、動かす、消す。動かしたノードの位置だけを、ファイルに書く", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();

    // 追加する。検索の欄と、種類別の一覧。
    await button("ノードを追加").click();
    expect(await page.locator(".fx-palette__item:not([data-library])").count()).toBe(registry.size);
    await page.getByLabel("ノードの種類を探す").fill("ぼかす");
    await page.locator(".fx-palette__item", { hasText: "filter.blur" }).click();
    let text = await saved();
    expect(changedLines(shockwave, text)).toEqual(['    "blur": { "type": "filter.blur" },']);
    // 追加したノードを選んでいる。必須の入力がまだつながっていないので、「エラー」のマークが付く。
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
    // 動かしたノードは、置いた位置にある。ほかのノードは、動かない（自動配置のまま）。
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

    // 色を追加して、消す。追加した色を消すと、グラデーションは元の見た目に戻る。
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

    // キーを追加して、消す。キーは 1 個以上要るので、最後の 1 個は消せない。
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

  // ---- 曲線とグラデーションを、ドラッグして直す（SPEC 14.3） ----

  it("複数のノードを、まとめて選ぶ、動かす、消す。消すのは 1 回の操作で、元に戻すのも 1 回", async () => {
    await openEditor("shockwave.fx.json");
    await button("グラフ").click();
    await page.locator('[data-node="out"] canvas').waitFor();
    const inspector = page.locator(".fx-side--inspector");

    // Ctrl（Mac は Cmd）を押しながら押すと、選択に追加する。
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

});
