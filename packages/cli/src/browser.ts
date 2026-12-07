// ヘッドレス Chromium を起動し、core のレンダラ（ブラウザ用バンドル）を動かす（SPEC 10.2）。

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrowserApi, BrowserResult, JsonValue, OpenOptions, OpenResult } from "@fxgraph/core";
import { chromium, type Browser, type Page } from "playwright";
import { CliError } from "./errors";

declare global {
  // ページの中で、ブラウザ用バンドルが定義する。Node 側では page.evaluate に渡す関数の中だけで使う。
  var __fxgraph: BrowserApi;
}

/**
 * 起動フラグ。ソフトウェア描画（SwiftShader）を明示して、ホストの GPU で結果が変わらないようにする。
 * --enable-unsafe-swiftshader は信頼できる内容を描く前提のフラグなので、
 * ページにはローカルのバンドル以外を読み込まない。
 */
export const CHROMIUM_ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

function bundlePath(): string {
  // ビルド後は dist/fxgraph.js の隣。テストでソースから直接読み込んだときは ../dist。
  const candidates = [new URL("./renderer.js", import.meta.url), new URL("../dist/renderer.js", import.meta.url)];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate);
    if (existsSync(path)) return path;
  }
  throw new CliError("E_BROWSER", "", "レンダラのバンドル（renderer.js）がありません。", "`pnpm build` を実行する。", 2);
}

function unwrap<T>(result: BrowserResult<T>): T {
  if (result.ok) return result.value;
  throw new CliError(result.code, "", result.message, undefined, 2);
}

export interface RenderWorker {
  open(graph: JsonValue, options?: OpenOptions): Promise<OpenResult>;
  renderFrame(frame: number): Promise<Uint8Array>;
  renderLayers(frame: number): Promise<{ front: Uint8Array; back: Uint8Array | null; normal: Uint8Array | null }>;
  renderNode(frame: number, nodeId: string): Promise<Uint8Array | null>;
  encodeWebp(rgba: Uint8Array, width: number, height: number, quality?: number): Promise<Buffer>;
}

class PageWorker implements RenderWorker {
  constructor(protected readonly page: Page) {}

  async open(graph: JsonValue, options: OpenOptions = {}): Promise<OpenResult> {
    // グラフは文字列にして渡す。JsonValue は再帰する型なので、そのまま渡すと Playwright の型が展開しきれない。
    return unwrap(
      await this.page.evaluate(([text, openOptions]) => globalThis.__fxgraph.open(JSON.parse(text) as JsonValue, openOptions), [JSON.stringify(graph), options] as const),
    );
  }

  async renderFrame(frame: number): Promise<Uint8Array> {
    const base64 = unwrap(await this.page.evaluate((index) => globalThis.__fxgraph.renderFrame(index), frame));
    return new Uint8Array(Buffer.from(base64, "base64"));
  }

  async renderLayers(frame: number): Promise<{ front: Uint8Array; back: Uint8Array | null; normal: Uint8Array | null }> {
    const layers = unwrap(await this.page.evaluate((index) => globalThis.__fxgraph.renderLayers(index), frame));
    return {
      front: new Uint8Array(Buffer.from(layers.front, "base64")),
      back: layers.back !== null ? new Uint8Array(Buffer.from(layers.back, "base64")) : null,
      normal: layers.normal !== null ? new Uint8Array(Buffer.from(layers.normal, "base64")) : null,
    };
  }

  async renderNode(frame: number, nodeId: string): Promise<Uint8Array | null> {
    const base64 = unwrap(await this.page.evaluate(([f, id]) => globalThis.__fxgraph.renderNode(f, id), [frame, nodeId] as const));
    return base64 !== null ? new Uint8Array(Buffer.from(base64, "base64")) : null;
  }

  async encodeWebp(rgba: Uint8Array, width: number, height: number, quality = 0.95): Promise<Buffer> {
    const base64 = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).toString("base64");
    const encoded = unwrap(
      await this.page.evaluate(([data, w, h, q]) => globalThis.__fxgraph.encodeWebp(data, w, h, q), [base64, width, height, quality] as const),
    );
    return Buffer.from(encoded, "base64");
  }
}

export class RenderSession extends PageWorker {
  private constructor(
    private readonly browser: Browser,
    page: Page,
    private readonly bundle: string,
  ) {
    super(page);
  }

  /**
   * ownSignals を true にすると、Ctrl+C（SIGINT）などを、呼び出した側が受ける。呼び出した側は、終わるときに close を呼ぶ。
   * 既定では、Playwright が受けて、ブラウザを閉じ、プロセスを終了コード 130 で終わらせる。
   */
  static async launch(options: { ownSignals?: boolean } = {}): Promise<RenderSession> {
    const bundle = readFileSync(bundlePath(), "utf8");
    const signals = options.ownSignals ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {};
    let browser: Browser;
    try {
      browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS, ...signals });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const missing = message.includes("Executable doesn't exist");
      throw new CliError(
        "E_BROWSER",
        "",
        missing ? "ヘッドレス Chromium が入っていません。" : `ヘッドレス Chromium を起動できませんでした。\n${message.split("\n")[0]}`,
        missing ? "`pnpm --filter fxgraph exec playwright install --only-shell chromium` を実行する。" : undefined,
        2,
      );
    }
    try {
      // 空のページ（about:blank）に、ローカルのバンドルだけを読み込む。外部の URL は開かない。
      const page = await browser.newPage();
      await page.addScriptTag({ content: bundle });
      return new RenderSession(browser, page, bundle);
    } catch (error) {
      await browser.close();
      throw new CliError("E_BROWSER", "", `レンダラをページに読み込めませんでした。\n${error instanceof Error ? error.message : String(error)}`, undefined, 2);
    }
  }

  /** 同じ Chromium ブラウザ内に追加の独立 WebGL2 ワーカーページを作る（--jobs 並列描画用）。 */
  async openWorker(): Promise<{ worker: RenderWorker; close(): Promise<void> }> {
    const page = await this.browser.newPage();
    try {
      await page.addScriptTag({ content: this.bundle });
      return {
        worker: new PageWorker(page),
        close: () => page.close(),
      };
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}

/** `--jobs <n>` オプションを 1〜8 の整数へ検証・変換する。未指定は 1。 */
export function parseJobsOption(raw: string | undefined): number {
  if (raw === undefined) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 8) {
    throw new CliError("E_ARGS", "--jobs", `--jobs は 1〜8 の整数です（実際は ${raw}）。`, "`--jobs 4` のように指定する。");
  }
  return n;
}

/**
 * 単一の Chromium セッション内で最大 `jobs` 並列（上限 8）にタスクを実行し、
 * 入力配列と完全に同じ順序で結果配列を返す（100% 決定的順序保証）。
 */
export async function runParallel<T, R>(
  session: RenderSession,
  items: readonly T[],
  jobs: number,
  fn: (worker: RenderWorker, item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const workerCount = Math.max(1, Math.min(8, Math.trunc(jobs), items.length));
  if (workerCount === 1) {
    const results: R[] = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      results[i] = await fn(session, items[i]!, i);
    }
    return results;
  }

  const extras: { worker: RenderWorker; close(): Promise<void> }[] = [];
  try {
    for (let w = 1; w < workerCount; w++) {
      extras.push(await session.openWorker());
    }
    const workers: RenderWorker[] = [session, ...extras.map((e) => e.worker)];
    const results: R[] = new Array(items.length);
    let cursor = 0;
    const runWorker = async (worker: RenderWorker): Promise<void> => {
      while (true) {
        const idx = cursor++;
        if (idx >= items.length) return;
        results[idx] = await fn(worker, items[idx]!, idx);
      }
    };
    await Promise.all(workers.map((w) => runWorker(w)));
    return results;
  } finally {
    await Promise.allSettled(extras.map((e) => e.close()));
  }
}
