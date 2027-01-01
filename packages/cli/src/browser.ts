// ヘッドレス Chromium を起動し、core のレンダラ（ブラウザ用バンドル）を動かす（SPEC 10.2 + Wave 18 常駐デーモン & 一括転送）。

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrowserApi, BrowserResult, ClippedSlices, CompiledFlipbook, JsonValue, OpenOptions, OpenResult, RenderAllLayersOptions, RenderLayerName, ShaderVerifyRequest, ShaderVerifyResponse } from "@fxgraph/core";
import type { Browser, Page } from "playwright";
import { computeBundleHash, pingDaemon, readDaemonLock, type DaemonLockInfo } from "./commands/daemon";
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
export const CHROMIUM_ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu"];

/** ネットワーク通信ゼロのまま 127.0.0.1 セキュアコンテキストを Playwright ルートで用意し、WebGL2 + WebGPU（WGSL 実コンパイル）を有効化する。 */
export async function initRunnerPage(page: Page, bundle: string): Promise<void> {
  await page.route("http://127.0.0.1/fxgraph-runner", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>",
    }),
  );
  await page.goto("http://127.0.0.1/fxgraph-runner", { waitUntil: "domcontentloaded" });
  await page.addScriptTag({ content: bundle });
}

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

export interface RenderedLayers {
  front: Uint8Array;
  back: Uint8Array | null;
  normal: Uint8Array | null;
  flow: Uint8Array | null;
  emissive: Uint8Array | null;
}

export interface RenderedAllLayers {
  front: Uint8Array[];
  back: Uint8Array[] | null;
  normal: Uint8Array[] | null;
  flow: Uint8Array[] | null;
  emissive: Uint8Array[] | null;
}

export interface RenderAllRequestOptions {
  /** 取得する層。省略時はグラフが持つ全層を取得する。 */
  layers?: readonly RenderLayerName[];
  /** 1 回の IPC 往復で転送する生 RGBA バイト上限（テスト用の任意上書き。既定 32 MiB）。 */
  maxBatchBytes?: number;
}

export interface RenderWorker {
  open(graph: JsonValue, options?: OpenOptions): Promise<OpenResult>;
  renderFrame(frame: number): Promise<Uint8Array>;
  renderLayers(frame: number): Promise<RenderedLayers>;
  renderAllLayers(options?: RenderAllRequestOptions): Promise<RenderedAllLayers>;
  renderNode(frame: number, nodeId: string): Promise<Uint8Array | null>;
  /** 連番のノードの全コマを、コマの解像度の RGBA で返す（SPEC 14.7）。 */
  renderFlipbook(nodeId: string, book: CompiledFlipbook): Promise<Uint8Array[]>;
  /** 描画に使う立体（image.volume）の、絵が断面の端に達しているフレームと断面。 */
  clippedSlices(): Promise<ClippedSlices[]>;
  encodeWebp(rgba: Uint8Array, width: number, height: number, quality?: number): Promise<Buffer>;
  verifyShader(req: ShaderVerifyRequest): Promise<ShaderVerifyResponse>;
}

/** 1 回の IPC 往復で転送する生 RGBA バイト上限（32 MiB ≒ base64 約 42.7 MB。V8 文字列上限・HTTP 64 MB 上限を安全に下回る）。 */
export const DEFAULT_MAX_BATCH_RAW_BYTES = 32 * 1024 * 1024;

function splitFrames(packedBase64: string, width: number, height: number, frames: number): Uint8Array[] {
  const all = new Uint8Array(Buffer.from(packedBase64, "base64"));
  const stride = width * height * 4;
  const expectedBytes = stride * frames;
  if (all.byteLength !== expectedBytes) {
    throw new CliError("E_RENDER", "", `フレーム一括転送のサイズが不正です（期待 ${expectedBytes} バイト、実際 ${all.byteLength} バイト）。`, undefined, 2);
  }
  const list: Uint8Array[] = new Array(frames);
  for (let i = 0; i < frames; i++) {
    list[i] = all.slice(i * stride, (i + 1) * stride);
  }
  return list;
}

/** 大容量グラフ（高解像度・多フレーム・多層）でも V8 文字列上限を超えないよう、フレーム範囲を自動分割して一括取得する。 */
async function renderAllLayersBatched(
  meta: OpenResult,
  options: RenderAllRequestOptions | undefined,
  fetchRange: (rangeOptions?: RenderAllLayersOptions) => Promise<{ front: string; back: string | null; normal: string | null; flow: string | null; emissive: string | null }>,
): Promise<RenderedAllLayers> {
  const { width, height, frames, hasBack, hasNormal, hasFlow, hasEmissive } = meta;
  const want = options?.layers ? new Set(options.layers) : null;
  const wantBack = hasBack && (want === null || want.has("back"));
  const wantNormal = hasNormal && (want === null || want.has("normal"));
  const wantFlow = hasFlow && (want === null || want.has("flow"));
  const wantEmissive = hasEmissive && (want === null || want.has("emissive"));
  const activeLayerCount = 1 + (wantBack ? 1 : 0) + (wantNormal ? 1 : 0) + (wantFlow ? 1 : 0) + (wantEmissive ? 1 : 0);
  const bytesPerFrame = Math.max(1, width * height * 4 * activeLayerCount);
  const maxBytes = options?.maxBatchBytes ?? DEFAULT_MAX_BATCH_RAW_BYTES;
  const framesPerBatch = Math.max(1, Math.floor(maxBytes / bytesPerFrame));

  if (frames <= framesPerBatch) {
    const reqOpts: RenderAllLayersOptions | undefined = options?.layers ? { layers: options.layers } : undefined;
    const all = await fetchRange(reqOpts);
    return {
      front: splitFrames(all.front, width, height, frames),
      back: all.back !== null ? splitFrames(all.back, width, height, frames) : null,
      normal: all.normal !== null ? splitFrames(all.normal, width, height, frames) : null,
      flow: all.flow !== null ? splitFrames(all.flow, width, height, frames) : null,
      emissive: all.emissive !== null ? splitFrames(all.emissive, width, height, frames) : null,
    };
  }

  const front: Uint8Array[] = [];
  const back: Uint8Array[] | null = wantBack ? [] : null;
  const normal: Uint8Array[] | null = wantNormal ? [] : null;
  const flow: Uint8Array[] | null = wantFlow ? [] : null;
  const emissive: Uint8Array[] | null = wantEmissive ? [] : null;

  for (let startFrame = 0; startFrame < frames; startFrame += framesPerBatch) {
    const endFrame = Math.min(frames, startFrame + framesPerBatch);
    const count = endFrame - startFrame;
    const chunk = await fetchRange({
      startFrame,
      endFrame,
      ...(options?.layers ? { layers: options.layers } : {}),
    });
    front.push(...splitFrames(chunk.front, width, height, count));
    if (back) {
      if (chunk.back === null) throw new CliError("E_RENDER", "", `フレーム ${startFrame}..${endFrame} の奥の層（back）が欠落しています。`, undefined, 2);
      back.push(...splitFrames(chunk.back, width, height, count));
    }
    if (normal) {
      if (chunk.normal === null) throw new CliError("E_RENDER", "", `フレーム ${startFrame}..${endFrame} の法線層（normal）が欠落しています。`, undefined, 2);
      normal.push(...splitFrames(chunk.normal, width, height, count));
    }
    if (flow) {
      if (chunk.flow === null) throw new CliError("E_RENDER", "", `フレーム ${startFrame}..${endFrame} のフロー層（flow）が欠落しています。`, undefined, 2);
      flow.push(...splitFrames(chunk.flow, width, height, count));
    }
    if (emissive) {
      if (chunk.emissive === null) throw new CliError("E_RENDER", "", `フレーム ${startFrame}..${endFrame} の発光層（emissive）が欠落しています。`, undefined, 2);
      emissive.push(...splitFrames(chunk.emissive, width, height, count));
    }
  }
  return { front, back, normal, flow, emissive };
}

/** 連番のコマを、1 回の転送の上限に収まる数ずつ取得する。 */
async function renderFlipbookBatched(
  nodeId: string,
  { cells, canvas: { width, height } }: CompiledFlipbook,
  fetchRange: (from: number, to: number) => Promise<string | null>,
): Promise<Uint8Array[]> {
  const perBatch = Math.max(1, Math.floor(DEFAULT_MAX_BATCH_RAW_BYTES / (width * height * 4)));
  const result: Uint8Array[] = [];
  for (let from = 0; from < cells; from += perBatch) {
    const to = Math.min(cells, from + perBatch);
    const packed = await fetchRange(from, to);
    if (packed === null) throw new CliError("E_RENDER", `nodes.${nodeId}`, `ノード "${nodeId}" の連番のコマを取得できませんでした。`, undefined, 2);
    result.push(...splitFrames(packed, width, height, to - from));
  }
  return result;
}

class PageWorker implements RenderWorker {
  protected meta: OpenResult | null = null;
  constructor(protected readonly page: Page) {}

  async open(graph: JsonValue, options: OpenOptions = {}): Promise<OpenResult> {
    // グラフは文字列にして渡す。JsonValue は再帰する型なので、そのまま渡すと Playwright の型が展開しきれない。
    const res = unwrap(
      await this.page.evaluate(([text, openOptions]) => globalThis.__fxgraph.open(JSON.parse(text) as JsonValue, openOptions), [JSON.stringify(graph), options] as const),
    );
    this.meta = res;
    return res;
  }

  async renderFrame(frame: number): Promise<Uint8Array> {
    const base64 = unwrap(await this.page.evaluate((index) => globalThis.__fxgraph.renderFrame(index), frame));
    return new Uint8Array(Buffer.from(base64, "base64"));
  }

  async renderLayers(frame: number): Promise<RenderedLayers> {
    const layers = unwrap(await this.page.evaluate((index) => globalThis.__fxgraph.renderLayers(index), frame));
    return {
      front: new Uint8Array(Buffer.from(layers.front, "base64")),
      back: layers.back !== null ? new Uint8Array(Buffer.from(layers.back, "base64")) : null,
      normal: layers.normal !== null ? new Uint8Array(Buffer.from(layers.normal, "base64")) : null,
      flow: layers.flow !== null ? new Uint8Array(Buffer.from(layers.flow, "base64")) : null,
      emissive: layers.emissive !== null ? new Uint8Array(Buffer.from(layers.emissive, "base64")) : null,
    };
  }

  async renderAllLayers(options?: RenderAllRequestOptions): Promise<RenderedAllLayers> {
    if (!this.meta) throw new CliError("E_RENDER", "", "グラフを開く前に描画しようとしました。", undefined, 2);
    return renderAllLayersBatched(this.meta, options, async (rangeOpts) =>
      unwrap(await this.page.evaluate((opts) => globalThis.__fxgraph.renderAllLayers(opts), rangeOpts)),
    );
  }

  async renderNode(frame: number, nodeId: string): Promise<Uint8Array | null> {
    const base64 = unwrap(await this.page.evaluate(([f, id]) => globalThis.__fxgraph.renderNode(f, id), [frame, nodeId] as const));
    return base64 !== null ? new Uint8Array(Buffer.from(base64, "base64")) : null;
  }

  async renderFlipbook(nodeId: string, book: CompiledFlipbook): Promise<Uint8Array[]> {
    return renderFlipbookBatched(nodeId, book, async (from, to) =>
      unwrap(await this.page.evaluate(([id, a, b]) => globalThis.__fxgraph.renderFlipbook(id, a, b), [nodeId, from, to] as const)),
    );
  }

  async clippedSlices(): Promise<ClippedSlices[]> {
    return unwrap(await this.page.evaluate(() => globalThis.__fxgraph.clippedSlices()));
  }

  async encodeWebp(rgba: Uint8Array, width: number, height: number, quality = 0.95): Promise<Buffer> {
    const base64 = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).toString("base64");
    const encoded = unwrap(
      await this.page.evaluate(([data, w, h, q]) => globalThis.__fxgraph.encodeWebp(data, w, h, q), [base64, width, height, quality] as const),
    );
    return Buffer.from(encoded, "base64");
  }

  async verifyShader(req: ShaderVerifyRequest): Promise<ShaderVerifyResponse> {
    return unwrap(
      await this.page.evaluate((payload) => globalThis.__fxgraph.verifyShader(payload), req),
    );
  }
}

/** 常駐 `fxgraph daemon` へ HTTP RPC で接続する軽量ワーカー（起動待ちゼロ・出力は完全決定的）。 */
class DaemonWorker implements RenderWorker {
  private meta: OpenResult | null = null;
  constructor(
    private readonly lock: DaemonLockInfo,
    private workerId: string,
  ) {}

  private async rpc<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${this.lock.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-fxgraph-token": this.lock.token },
      body: JSON.stringify({ ...body, workerId: this.workerId }),
    });
    const json = (await res.json()) as { ok: boolean; workerId?: string; result?: BrowserResult<T>; error?: string };
    if (json.workerId) this.workerId = json.workerId;
    if (!res.ok || !json.ok || !json.result) {
      throw new CliError("E_BROWSER", "", `常駐デーモン描画エラー: ${json.error ?? res.statusText}`, undefined, 2);
    }
    return unwrap(json.result);
  }

  async open(graph: JsonValue, options: OpenOptions = {}): Promise<OpenResult> {
    const res = await this.rpc<OpenResult>("/worker/open", { graph, options });
    this.meta = res;
    return res;
  }

  async renderFrame(frame: number): Promise<Uint8Array> {
    const base64 = await this.rpc<string>("/worker/frame", { frame });
    return new Uint8Array(Buffer.from(base64, "base64"));
  }

  async renderLayers(frame: number): Promise<RenderedLayers> {
    const layers = await this.rpc<{ front: string; back: string | null; normal: string | null; flow: string | null; emissive: string | null }>("/worker/layers", { frame });
    return {
      front: new Uint8Array(Buffer.from(layers.front, "base64")),
      back: layers.back !== null ? new Uint8Array(Buffer.from(layers.back, "base64")) : null,
      normal: layers.normal !== null ? new Uint8Array(Buffer.from(layers.normal, "base64")) : null,
      flow: layers.flow !== null ? new Uint8Array(Buffer.from(layers.flow, "base64")) : null,
      emissive: layers.emissive !== null ? new Uint8Array(Buffer.from(layers.emissive, "base64")) : null,
    };
  }

  async renderAllLayers(options?: RenderAllRequestOptions): Promise<RenderedAllLayers> {
    if (!this.meta) throw new CliError("E_RENDER", "", "グラフを開く前に描画しようとしました。", undefined, 2);
    return renderAllLayersBatched(this.meta, options, (rangeOpts) =>
      this.rpc<{ front: string; back: string | null; normal: string | null; flow: string | null; emissive: string | null }>("/worker/all", rangeOpts ? { options: rangeOpts } : {}),
    );
  }

  async renderNode(frame: number, nodeId: string): Promise<Uint8Array | null> {
    const base64 = await this.rpc<string | null>("/worker/node", { frame, nodeId });
    return base64 !== null ? new Uint8Array(Buffer.from(base64, "base64")) : null;
  }

  async renderFlipbook(nodeId: string, book: CompiledFlipbook): Promise<Uint8Array[]> {
    return renderFlipbookBatched(nodeId, book, (from, to) => this.rpc<string | null>("/worker/flipbook", { nodeId, from, to }));
  }

  async clippedSlices(): Promise<ClippedSlices[]> {
    return this.rpc<ClippedSlices[]>("/worker/clipped-slices", {});
  }

  async encodeWebp(rgba: Uint8Array, width: number, height: number, quality = 0.95): Promise<Buffer> {
    const data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).toString("base64");
    const encoded = await this.rpc<string>("/worker/webp", { data, width, height, quality });
    return Buffer.from(encoded, "base64");
  }

  async verifyShader(req: ShaderVerifyRequest): Promise<ShaderVerifyResponse> {
    return this.rpc<ShaderVerifyResponse>("/worker/shader-verify", { req });
  }

  async close(): Promise<void> {
    await fetch(`http://127.0.0.1:${this.lock.port}/worker/close`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-fxgraph-token": this.lock.token },
      body: JSON.stringify({ workerId: this.workerId }),
    }).catch(() => undefined);
  }
}

export class RenderSession implements RenderWorker {
  private constructor(
    private readonly primary: RenderWorker,
    private readonly extraFactory: () => Promise<{ worker: RenderWorker; close(): Promise<void> }>,
    private readonly closer: () => Promise<void>,
  ) {}

  open(graph: JsonValue, options?: OpenOptions): Promise<OpenResult> {
    return this.primary.open(graph, options);
  }
  renderFrame(frame: number): Promise<Uint8Array> {
    return this.primary.renderFrame(frame);
  }
  renderLayers(frame: number): Promise<RenderedLayers> {
    return this.primary.renderLayers(frame);
  }
  renderAllLayers(options?: RenderAllRequestOptions): Promise<RenderedAllLayers> {
    return this.primary.renderAllLayers(options);
  }
  renderNode(frame: number, nodeId: string): Promise<Uint8Array | null> {
    return this.primary.renderNode(frame, nodeId);
  }
  renderFlipbook(nodeId: string, book: CompiledFlipbook): Promise<Uint8Array[]> {
    return this.primary.renderFlipbook(nodeId, book);
  }
  clippedSlices(): Promise<ClippedSlices[]> {
    return this.primary.clippedSlices();
  }
  encodeWebp(rgba: Uint8Array, width: number, height: number, quality?: number): Promise<Buffer> {
    return this.primary.encodeWebp(rgba, width, height, quality);
  }
  verifyShader(req: ShaderVerifyRequest): Promise<ShaderVerifyResponse> {
    return this.primary.verifyShader(req);
  }

  /**
   * ownSignals を true にすると、Ctrl+C（SIGINT）などを、呼び出した側が受ける。呼び出した側は、終わるときに close を呼ぶ。
   * 常駐 `fxgraph daemon` が最新バンドルで稼働中なら透過的に再利用し、そうでなければヘッドレス Chromium を起動する。
   */
  static async launch(options: { ownSignals?: boolean } = {}): Promise<RenderSession> {
    if (process.env.FXGRAPH_NO_DAEMON !== "1") {
      const lock = readDaemonLock();
      if (lock) {
        const expectedHash = computeBundleHash();
        const health = await pingDaemon(lock);
        if (health?.ok && health.bundleHash === expectedHash) {
          const createWorker = async (): Promise<DaemonWorker> => {
            const res = await fetch(`http://127.0.0.1:${lock.port}/worker/new`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-fxgraph-token": lock.token },
              body: "{}",
            });
            const json = (await res.json()) as { ok: boolean; workerId?: string };
            if (!res.ok || !json.ok || !json.workerId) throw new Error("failed to create daemon worker");
            return new DaemonWorker(lock, json.workerId);
          };
          try {
            const primary = await createWorker();
            return new RenderSession(
              primary,
              async () => {
                const w = await createWorker();
                return { worker: w, close: () => w.close() };
              },
              () => primary.close(),
            );
          } catch {
            // デーモン接続に失敗した場合は通常のローカル起動へフォールバック
          }
        }
      }
    }

    const bundle = readFileSync(bundlePath(), "utf8");
    const signals = options.ownSignals ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {};
    let browser: Browser;
    try {
      // playwright はローカル Chromium を起動するときだけ遅延読み込みする（validate 等やデーモン経由の起動を高速化）。
      const { chromium } = await import("playwright");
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
      // 外部通信ゼロのローカル 127.0.0.1 セキュアページへバンドルを読み込む（WebGL2 + WebGPU WGSL 実コンパイル対応）。
      const page = await browser.newPage();
      await initRunnerPage(page, bundle);
      const primary = new PageWorker(page);
      return new RenderSession(
        primary,
        async () => {
          const extraPage = await browser.newPage();
          try {
            await initRunnerPage(extraPage, bundle);
            return { worker: new PageWorker(extraPage), close: () => extraPage.close() };
          } catch (error) {
            await extraPage.close();
            throw error;
          }
        },
        () => browser.close(),
      );
    } catch (error) {
      await browser.close();
      throw new CliError("E_BROWSER", "", `レンダラをページに読み込めませんでした。\n${error instanceof Error ? error.message : String(error)}`, undefined, 2);
    }
  }

  /** 同じ Chromium セッション内に追加の独立 WebGL2 ワーカーを作る（--jobs 並列描画用）。 */
  openWorker(): Promise<{ worker: RenderWorker; close(): Promise<void> }> {
    return this.extraFactory();
  }

  close(): Promise<void> {
    return this.closer();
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
