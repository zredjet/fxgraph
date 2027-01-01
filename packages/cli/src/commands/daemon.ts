// `fxgraph daemon start|stop|status`（Wave 18）。
// ヘッドレス Chromium（SwiftShader）を 127.0.0.1 に常駐させ、AI や連続 render の起動待ちを解消する。
// バンドルの SHA-256 ハッシュとランダム認証トークンで安全性を保ち、アイドル時間経過で自動終了する。

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { JsonValue, OpenOptions, RenderAllLayersOptions, ShaderVerifyRequest } from "@fxgraph/core";
import type { Browser, Page } from "playwright";
import { CHROMIUM_ARGS, initRunnerPage } from "../browser";
import { CliError } from "../errors";

export interface DaemonLockInfo {
  pid: number;
  port: number;
  token: string;
  bundleHash: string;
  startedAt: number;
  idleMs: number;
}

export function daemonLockPath(): string {
  return process.env.FXGRAPH_DAEMON_LOCK ?? join(tmpdir(), "fxgraph-daemon.json");
}

function findRendererBundle(): string {
  for (const candidate of [new URL("../renderer.js", import.meta.url), new URL("../../dist/renderer.js", import.meta.url), new URL("./renderer.js", import.meta.url)]) {
    const path = fileURLToPath(candidate);
    if (existsSync(path)) return path;
  }
  throw new CliError("E_BROWSER", "", "レンダラのバンドル（renderer.js）がありません。", "`pnpm build` を実行する。", 2);
}

export function computeBundleHash(): string {
  const path = findRendererBundle();
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);
}

export function readDaemonLock(): DaemonLockInfo | null {
  const path = daemonLockPath();
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<DaemonLockInfo>;
    if (typeof raw.pid === "number" && typeof raw.port === "number" && typeof raw.token === "string" && typeof raw.bundleHash === "string") {
      return raw as DaemonLockInfo;
    }
  } catch {
    return null;
  }
  return null;
}

export interface DaemonHealth {
  ok: boolean;
  pid: number;
  renders: number;
  uptimeMs: number;
  bundleHash: string;
  workers?: number;
  browsers?: number;
  browserCap?: number;
  pooledPages?: number;
}

export async function pingDaemon(lock: DaemonLockInfo): Promise<DaemonHealth | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/health`, {
      headers: { "x-fxgraph-token": lock.token },
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return null;
    return (await res.json()) as DaemonHealth;
  } catch {
    return null;
  }
}

function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("リクエストサイズ上限を超えました。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolvePromise(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(payload);
}

/** フォアグラウンドで常駐レンダリングサーバーを起動する。 */
async function runDaemonForeground(idleSec: number, maxBrowsers: number, exitOnStdinEof = false): Promise<number> {
  const bundleFile = findRendererBundle();
  const bundle = readFileSync(bundleFile, "utf8");
  const bundleHash = createHash("sha256").update(bundle).digest("hex").slice(0, 16);
  const token = randomBytes(24).toString("hex");
  const idleMs = Math.max(10, Math.min(86400, idleSec)) * 1000;
  const browserCap = Math.max(1, Math.min(8, Math.trunc(maxBrowsers)));
  const startedAt = Date.now();
  let lastActivity = startedAt;
  let renders = 0;

  interface BrowserSlot {
    browser: Browser;
    idlePages: Page[];
    activeCount: number;
  }
  interface ActiveWorker {
    id: string;
    page: Page;
    slot: BrowserSlot;
    lastUsed: number;
    inFlight: number;
    closed: boolean;
  }

  let chromiumMod: typeof import("playwright").chromium;
  try {
    ({ chromium: chromiumMod } = await import("playwright"));
  } catch (error) {
    throw new CliError("E_BROWSER", "", `Playwright を読み込めませんでした: ${error instanceof Error ? error.message : String(error)}`, undefined, 2);
  }

  const slots: BrowserSlot[] = [];
  const pendingLaunches = new Set<Promise<BrowserSlot | null>>();
  const activeWorkers = new Map<string, ActiveWorker>();
  const crashedPages = new WeakSet<Page>();
  let nextWorkerSeq = 1;
  let inFlightRequests = 0;
  let shuttingDown = false;
  let serverListening = false;
  const lockFile = daemonLockPath();

  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((r) => {
    resolveExit = r;
  });

  const removeDeadSlot = (slot: BrowserSlot): void => {
    const idx = slots.indexOf(slot);
    if (idx >= 0) slots.splice(idx, 1);
    for (const page of slot.idlePages.splice(0)) {
      crashedPages.add(page);
      void page.close().catch(() => undefined);
    }
    for (const [id, worker] of [...activeWorkers]) {
      if (worker.slot === slot) {
        worker.closed = true;
        activeWorkers.delete(id);
      }
    }
  };

  const pruneDisconnectedSlots = (): void => {
    for (const slot of [...slots]) {
      if (!slot.browser.isConnected()) removeDeadSlot(slot);
    }
  };

  const createWarmPage = async (browser: Browser): Promise<Page> => {
    const page = await browser.newPage();
    page.on("crash", () => {
      crashedPages.add(page);
      for (const s of slots) {
        const idx = s.idlePages.indexOf(page);
        if (idx >= 0) s.idlePages.splice(idx, 1);
      }
    });
    try {
      await initRunnerPage(page, bundle);
      if (crashedPages.has(page) || page.isClosed()) {
        throw new Error("page crashed during initialization");
      }
      return page;
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }
  };

  const launchSlot = async (): Promise<BrowserSlot> => {
    const browser = await chromiumMod.launch({ headless: true, args: CHROMIUM_ARGS });
    if (shuttingDown) {
      await browser.close().catch(() => undefined);
      throw new Error("daemon shutting down");
    }
    try {
      const page = await createWarmPage(browser);
      const slot: BrowserSlot = { browser, idlePages: [page], activeCount: 0 };
      browser.on("disconnected", () => removeDeadSlot(slot));
      if (shuttingDown || !browser.isConnected()) {
        await browser.close().catch(() => undefined);
        throw new Error(shuttingDown ? "daemon shutting down" : "browser disconnected during launch");
      }
      return slot;
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw error;
    }
  };

  let idleTimer: ReturnType<typeof setInterval> | null = null;
  const server = createServer(async (req, res) => {
    if (req.headers["x-fxgraph-token"] !== token) {
      sendJson(res, 403, { ok: false, error: "unauthorized" });
      return;
    }
    if (shuttingDown) {
      sendJson(res, 503, { ok: false, error: "daemon shutting down" });
      return;
    }
    lastActivity = Date.now();
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    if (req.method === "GET" && pathname === "/health") {
      pruneDisconnectedSlots();
      const pooledPages = slots.reduce((sum, s) => sum + s.idlePages.length, 0);
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        renders,
        uptimeMs: Date.now() - startedAt,
        bundleHash,
        workers: activeWorkers.size,
        browsers: slots.length,
        browserCap,
        pooledPages,
      });
      return;
    }
    if (req.method === "POST" && pathname === "/shutdown") {
      sendJson(res, 200, { ok: true });
      void shutdown();
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }

    const KNOWN_WORKER_ROUTES = new Set(["/worker/new", "/worker/close", "/worker/open", "/worker/frame", "/worker/layers", "/worker/all", "/worker/node", "/worker/flipbook", "/worker/clipped-slices", "/worker/webp", "/worker/shader-verify"]);
    if (!KNOWN_WORKER_ROUTES.has(pathname)) {
      sendJson(res, 404, { ok: false, error: "not found" });
      return;
    }

    try {
      const body = await readJsonBody(req);
      if (pathname === "/worker/new") {
        const w = await acquireWorker();
        sendJson(res, 200, { ok: true, workerId: w.id });
        return;
      }
      const workerId = typeof body.workerId === "string" ? body.workerId : undefined;
      if (pathname === "/worker/close") {
        if (workerId) await releaseWorker(workerId);
        sendJson(res, 200, { ok: true });
        return;
      }

      const isWorkerLive = (w: ActiveWorker | undefined): w is ActiveWorker =>
        w !== undefined && !w.closed && !w.page.isClosed() && !crashedPages.has(w.page) && w.slot.browser.isConnected();

      let w: ActiveWorker;
      if (pathname === "/worker/open") {
        const existing = workerId ? activeWorkers.get(workerId) : undefined;
        if (isWorkerLive(existing)) {
          w = existing;
        } else {
          if (workerId && existing) await releaseWorker(workerId);
          w = await acquireWorker();
        }
      } else {
        const existing = workerId ? activeWorkers.get(workerId) : undefined;
        if (!isWorkerLive(existing)) {
          if (workerId && existing) await releaseWorker(workerId);
          sendJson(res, 410, { ok: false, code: "E_WORKER_EXPIRED", error: "描画ワーカーが期限切れまたは終了済みです。" });
          return;
        }
        w = existing;
      }

      w.inFlight++;
      inFlightRequests++;
      w.lastUsed = Date.now();
      try {
        if (pathname === "/worker/open") {
          const graph = body.graph as JsonValue;
          const options = (body.options ?? {}) as OpenOptions;
          const result = await w.page.evaluate(
            ([text, openOptions]) => globalThis.__fxgraph.open(JSON.parse(text) as JsonValue, openOptions),
            [JSON.stringify(graph), options] as const,
          );
          sendJson(res, 200, { ok: true, workerId: w.id, result });
          return;
        }
        if (pathname === "/worker/frame") {
          renders++;
          const result = await w.page.evaluate((idx) => globalThis.__fxgraph.renderFrame(idx), Number(body.frame ?? 0));
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/layers") {
          renders++;
          const result = await w.page.evaluate((idx) => globalThis.__fxgraph.renderLayers(idx), Number(body.frame ?? 0));
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/all") {
          renders++;
          const allOptions = (body.options ?? undefined) as RenderAllLayersOptions | undefined;
          const result = await w.page.evaluate((opts) => globalThis.__fxgraph.renderAllLayers(opts), allOptions);
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/node") {
          const result = await w.page.evaluate(([f, id]) => globalThis.__fxgraph.renderNode(f, id), [Number(body.frame ?? 0), String(body.nodeId ?? "")] as const);
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/flipbook") {
          const result = await w.page.evaluate(
            ([id, from, to]) => globalThis.__fxgraph.renderFlipbook(id, from, to),
            [String(body.nodeId ?? ""), Number(body.from ?? 0), Number(body.to ?? 0)] as const,
          );
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/clipped-slices") {
          const result = await w.page.evaluate(() => globalThis.__fxgraph.clippedSlices());
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/webp") {
          const result = await w.page.evaluate(
            ([data, width, height, quality]) => globalThis.__fxgraph.encodeWebp(data, width, height, quality),
            [String(body.data ?? ""), Number(body.width ?? 0), Number(body.height ?? 0), Number(body.quality ?? 0.95)] as const,
          );
          sendJson(res, 200, { ok: true, result });
          return;
        }
        if (pathname === "/worker/shader-verify") {
          const raw = body.req as Partial<ShaderVerifyRequest> | undefined;
          const validTarget = raw?.target === "glsl" || raw?.target === "pixi" || raw?.target === "wgsl";
          const validDims =
            typeof raw?.width === "number" &&
            typeof raw?.height === "number" &&
            Number.isInteger(raw.width) &&
            Number.isInteger(raw.height) &&
            raw.width >= 1 &&
            raw.height >= 1 &&
            raw.width <= 4096 &&
            raw.height <= 4096;
          const validFrames =
            typeof raw?.frames === "number" &&
            Number.isInteger(raw.frames) &&
            raw.frames >= 1 &&
            raw.frames <= 4096 &&
            Array.isArray(raw.sampleFrames) &&
            raw.sampleFrames.length >= 1 &&
            raw.sampleFrames.length <= 64 &&
            raw.sampleFrames.every((f) => Number.isInteger(f) && f >= 0 && f < raw.frames!);
          const validCode = typeof raw?.code === "string" && raw.code.length > 0 && raw.code.length <= 2 * 1024 * 1024;
          const validUniforms = Array.isArray(raw?.uniforms) && raw.uniforms.length <= 256;
          const validTexCount = !raw?.textures || (typeof raw.textures === "object" && Object.keys(raw.textures).length <= 12);
          if (!validTarget || !validDims || !validFrames || !validCode || !validUniforms || !validTexCount) {
            sendJson(res, 400, { ok: false, error: "invalid shader-verify payload" });
            return;
          }
          const reqPayload = raw as ShaderVerifyRequest;
          const result = await w.page.evaluate((payload) => globalThis.__fxgraph.verifyShader(payload), reqPayload);
          sendJson(res, 200, { ok: true, result });
          return;
        }
      } finally {
        w.inFlight--;
        inFlightRequests--;
        const now = Date.now();
        w.lastUsed = now;
        lastActivity = now;
        if (w.closed && w.inFlight === 0) {
          w.slot.activeCount = Math.max(0, w.slot.activeCount - 1);
          void w.page.close().catch(() => undefined);
        }
      }
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  });

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (idleTimer) clearInterval(idleTimer);
    try {
      const cur = readDaemonLock();
      if (cur && cur.pid === process.pid) rmSync(lockFile, { force: true });
    } catch {
      // ignore
    }
    // 進行中の描画があれば最大 500 ms だけ完了を待ってから全ブラウザと接続を強制終了する（無限待機を防ぐ）。
    if (inFlightRequests > 0) {
      const graceDeadline = Date.now() + 500;
      while (inFlightRequests > 0 && Date.now() < graceDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    for (const worker of activeWorkers.values()) worker.closed = true;
    activeWorkers.clear();
    const toClose = [...slots];
    slots.length = 0;
    await Promise.allSettled(toClose.map((slot) => slot.browser.close()));
    if (serverListening) {
      serverListening = false;
      const closeDone = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections?.();
      await Promise.race([closeDone, new Promise<void>((r) => setTimeout(r, 1000))]);
    }
    resolveExit();
  };

  // 初回 launchSlot の前にシグナル・親プロセス切断ハンドラを登録し、起動中の中断でも Chromium を孤立させない。
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  if (exitOnStdinEof) {
    process.stdin.resume();
    process.stdin.once("end", () => void shutdown());
    process.stdin.once("close", () => void shutdown());
  }

  const popUsableIdlePage = (slot: BrowserSlot): Page | null => {
    while (slot.idlePages.length > 0) {
      const page = slot.idlePages.pop()!;
      if (!page.isClosed() && !crashedPages.has(page)) return page;
    }
    return null;
  };

  const acquireWorker = async (attempt = 0): Promise<ActiveWorker> => {
    if (shuttingDown) throw new Error("daemon shutting down");
    pruneDisconnectedSlots();

    // 1. 完全に空いている接続済みブラウザ（SwiftShader の GPU プロセス競合なし）を最優先で再利用。
    let chosen: BrowserSlot | null = null;
    for (const slot of slots) {
      if (slot.activeCount === 0 && slot.idlePages.length > 0) {
        chosen = slot;
        break;
      }
    }
    if (!chosen) {
      for (const slot of slots) {
        if (slot.activeCount === 0) {
          chosen = slot;
          break;
        }
      }
    }
    // 2. 空きがなければ、上限までオンデマンドで独立 Chromium（独立 GPU プロセス）を増やす。
    if (!chosen && slots.length + pendingLaunches.size < browserCap) {
      const launchPromise = (async (): Promise<BrowserSlot | null> => {
        const slot = await launchSlot();
        if (shuttingDown) {
          await slot.browser.close().catch(() => undefined);
          return null;
        }
        slots.push(slot);
        return slot;
      })();
      pendingLaunches.add(launchPromise);
      try {
        const slot = await launchPromise;
        if (shuttingDown || !slot) throw new Error("daemon shutting down");
        chosen = slot;
      } catch (error) {
        pruneDisconnectedSlots();
        // すでに稼働中のブラウザが 1 台以上あれば、追加起動失敗時は既存スロットへフォールバックする。
        if (shuttingDown || slots.length === 0) throw error;
      } finally {
        pendingLaunches.delete(launchPromise);
      }
    } else if (!chosen && pendingLaunches.size > 0) {
      // 起動中ブラウザがある場合は完了を待って負荷分散する（slot[0] への集中を防ぐ）。
      await Promise.race(pendingLaunches).catch(() => undefined);
      if (shuttingDown) throw new Error("daemon shutting down");
      pruneDisconnectedSlots();
      for (const slot of slots) {
        if (slot.activeCount === 0) {
          chosen = slot;
          break;
        }
      }
    }
    // 3. 既存ブラウザの中で最も負荷の低いスロットを選ぶ（全滅していたら新規起動で復旧）。
    if (!chosen) {
      pruneDisconnectedSlots();
      if (slots.length === 0) {
        const slot = await launchSlot();
        if (shuttingDown) {
          await slot.browser.close().catch(() => undefined);
          throw new Error("daemon shutting down");
        }
        slots.push(slot);
        chosen = slot;
      } else {
        chosen = slots.reduce((best, cur) => (cur.activeCount < best.activeCount ? cur : best), slots[0]!);
      }
    }

    chosen.activeCount++;
    let page = popUsableIdlePage(chosen);
    if (!page) {
      try {
        page = await createWarmPage(chosen.browser);
      } catch (error) {
        chosen.activeCount = Math.max(0, chosen.activeCount - 1);
        if (!chosen.browser.isConnected()) {
          removeDeadSlot(chosen);
          if (!shuttingDown && attempt < 1) return acquireWorker(attempt + 1);
        }
        throw error;
      }
    }
    if (shuttingDown) {
      chosen.activeCount = Math.max(0, chosen.activeCount - 1);
      await page.close().catch(() => undefined);
      throw new Error("daemon shutting down");
    }
    const id = `w${nextWorkerSeq++}`;
    const worker: ActiveWorker = { id, page, slot: chosen, lastUsed: Date.now(), inFlight: 0, closed: false };
    activeWorkers.set(id, worker);
    return worker;
  };

  const releaseWorker = async (workerId: string): Promise<void> => {
    const worker = activeWorkers.get(workerId);
    if (!worker) return;
    activeWorkers.delete(workerId);
    worker.closed = true;
    // 実行中の RPC がある場合は、完了後の汚染を防ぐためプールへ戻さずページを破棄する（activeCount は RPC 完了時に戻す）。
    if (worker.inFlight > 0) {
      await worker.page.close().catch(() => undefined);
      return;
    }
    try {
      const canPool = (): boolean =>
        !shuttingDown &&
        worker.slot.browser.isConnected() &&
        !worker.page.isClosed() &&
        !crashedPages.has(worker.page) &&
        worker.slot.idlePages.length < 2;
      if (canPool()) {
        try {
          // グラフ状態・LUT・ソース画像だけ解放し、コンパイル済み WebGL2 シェーダーを温存してプールへ戻す。
          await worker.page.evaluate(() => globalThis.__fxgraph.reset());
          // 非同期 reset 完了後に再度プール上限・接続状態を確認し、同時返却による上限超過を防ぐ。
          if (canPool()) {
            worker.slot.idlePages.push(worker.page);
            return;
          }
        } catch {
          // リセット失敗時は壊れたページをプールへ戻さず破棄する。
        }
      }
      await worker.page.close().catch(() => undefined);
    } finally {
      worker.slot.activeCount = Math.max(0, worker.slot.activeCount - 1);
    }
  };

  try {
    // 最初の 1 ブラウザ + ウォームページ 1 枚を起動時に用意し、初回描画の待ち時間をなくす。
    slots.push(await launchSlot());
  } catch (error) {
    if (shuttingDown) return 0;
    throw new CliError("E_BROWSER", "", `常駐 Chromium を起動できませんでした: ${error instanceof Error ? error.message : String(error)}`, undefined, 2);
  }

  idleTimer = setInterval(() => {
    const now = Date.now();
    // クライアント異常終了等で閉じ忘れたアイドルワーカーのみ回収する（実行中 inFlight > 0 は絶対に回収しない）。
    for (const [id, worker] of [...activeWorkers]) {
      if (worker.inFlight === 0 && now - worker.lastUsed >= 120_000) {
        void releaseWorker(id);
      }
    }
    if (inFlightRequests === 0 && now - lastActivity >= idleMs) {
      void shutdown();
    }
  }, 5000);
  idleTimer.unref();

  if (shuttingDown) {
    await exitPromise;
    return 0;
  }

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      serverListening = true;
      resolveListen();
    });
  });
  if (shuttingDown) {
    server.close();
    server.closeAllConnections?.();
    await exitPromise;
    return 0;
  }
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const lock: DaemonLockInfo = { pid: process.pid, port, token, bundleHash, startedAt, idleMs };
  writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`, { mode: 0o600 });

  await exitPromise;
  return 0;
}

export async function runDaemon(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      idle: { type: "string" },
      browsers: { type: "string" },
      foreground: { type: "boolean" },
      "exit-on-stdin-eof": { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  const action = positionals[0] ?? "status";
  const asJson = values.json === true;

  if (action === "status") {
    const lock = readDaemonLock();
    const health = lock ? await pingDaemon(lock) : null;
    const running = health !== null && health.ok;
    const expectedHash = computeBundleHash();
    const fresh = running && health.bundleHash === expectedHash;
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            running,
            fresh,
            lockPath: daemonLockPath(),
            ...(running && lock
              ? {
                  pid: lock.pid,
                  port: lock.port,
                  renders: health.renders,
                  uptimeMs: health.uptimeMs,
                  ...(health.browsers !== undefined ? { browsers: health.browsers } : {}),
                  ...(health.browserCap !== undefined ? { browserCap: health.browserCap } : {}),
                  ...(health.pooledPages !== undefined ? { pooledPages: health.pooledPages } : {}),
                }
              : {}),
          },
          null,
          2,
        ),
      );
    } else if (running && lock) {
      const capText = health.browserCap !== undefined ? `・ブラウザ ${health.browsers ?? 0}/${health.browserCap}` : "";
      console.log(`fxgraph daemon 稼働中（PID ${lock.pid}・127.0.0.1:${lock.port}${capText}・描画 ${health.renders} 回・${fresh ? "最新バンドル" : "古いバンドル（再起動推奨）"}）`);
    } else {
      console.log("fxgraph daemon は停止しています。`fxgraph daemon start` で起動できます。");
    }
    return 0;
  }

  if (action === "stop") {
    const lock = readDaemonLock();
    if (!lock) {
      if (asJson) console.log(JSON.stringify({ stopped: false, reason: "not running" }));
      else console.log("fxgraph daemon は起動していません。");
      return 0;
    }
    try {
      await fetch(`http://127.0.0.1:${lock.port}/shutdown`, {
        method: "POST",
        headers: { "x-fxgraph-token": lock.token },
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // already gone
    }
    rmSync(daemonLockPath(), { force: true });
    if (asJson) console.log(JSON.stringify({ stopped: true, pid: lock.pid }));
    else console.log(`fxgraph daemon（PID ${lock.pid}）を停止しました。`);
    return 0;
  }

  if (action === "start") {
    const idleSec = values.idle ? Number(values.idle) : 300;
    if (!Number.isFinite(idleSec) || idleSec < 10 || idleSec > 86400) {
      throw new CliError("E_ARGS", "--idle", `--idle は 10〜86400（秒）で指定してください（実際は ${values.idle}）。`, "`fxgraph daemon start --idle 300` のように指定する。");
    }
    const envBrowsers = process.env.FXGRAPH_DAEMON_BROWSERS?.trim();
    const fromArg = values.browsers !== undefined;
    const rawBrowsers = fromArg ? values.browsers : envBrowsers && envBrowsers.length > 0 ? envBrowsers : undefined;
    const browserSource = fromArg ? "--browsers" : "FXGRAPH_DAEMON_BROWSERS";
    const maxBrowsers = rawBrowsers !== undefined ? Number(rawBrowsers) : 1;
    if (rawBrowsers !== undefined && (!/^\d+$/.test(rawBrowsers.trim()) || !Number.isInteger(maxBrowsers) || maxBrowsers < 1 || maxBrowsers > 8)) {
      throw new CliError(
        "E_ARGS",
        browserSource,
        `${browserSource} は 1〜8 の整数で指定してください（実際は ${rawBrowsers}）。`,
        "`fxgraph daemon start --browsers 2` のように 1〜8 の整数を指定する。",
      );
    }
    if (values.foreground) {
      return runDaemonForeground(idleSec, maxBrowsers, values["exit-on-stdin-eof"] === true);
    }
    const existing = readDaemonLock();
    const expectedHash = computeBundleHash();
    if (existing) {
      const health = await pingDaemon(existing);
      if (health?.ok && health.bundleHash === expectedHash) {
        const capMismatch = fromArg && health.browserCap !== undefined && health.browserCap !== maxBrowsers;
        if (asJson) {
          console.log(
            JSON.stringify({
              started: false,
              alreadyRunning: true,
              pid: existing.pid,
              port: existing.port,
              ...(health.browserCap !== undefined ? { browserCap: health.browserCap } : {}),
              ...(capMismatch ? { requestedBrowsers: maxBrowsers } : {}),
            }),
          );
        } else if (capMismatch) {
          console.log(
            `fxgraph daemon はすでに稼働中です（PID ${existing.pid}・127.0.0.1:${existing.port}・ブラウザ上限 ${health.browserCap}）。--browsers ${maxBrowsers} を反映するには \`fxgraph daemon stop\` 後に再起動してください。`,
          );
        } else {
          console.log(`fxgraph daemon はすでに稼働中です（PID ${existing.pid}・127.0.0.1:${existing.port}）。`);
        }
        return 0;
      }
      // 古いバンドルのデーモンなら一度止める
      await fetch(`http://127.0.0.1:${existing.port}/shutdown`, {
        method: "POST",
        headers: { "x-fxgraph-token": existing.token },
        signal: AbortSignal.timeout(1000),
      }).catch(() => undefined);
      rmSync(daemonLockPath(), { force: true });
    }

    const cliEntry = process.argv[1]!;
    const child = spawn(
      process.execPath,
      [cliEntry, "daemon", "start", "--foreground", "--idle", String(Math.round(idleSec)), "--browsers", String(maxBrowsers)],
      {
        detached: true,
        stdio: "ignore",
        env: process.env,
      },
    );
    child.unref();

    // 起動完了を最大 10 秒待つ
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
      const lock = readDaemonLock();
      if (lock && lock.pid === child.pid) {
        const health = await pingDaemon(lock);
        if (health?.ok) {
          if (asJson) console.log(JSON.stringify({ started: true, pid: lock.pid, port: lock.port, idleSec: Math.round(idleSec), browsers: maxBrowsers }));
          else console.log(`fxgraph daemon を起動しました（PID ${lock.pid}・127.0.0.1:${lock.port}・自動停止 ${Math.round(idleSec)} 秒）。`);
          return 0;
        }
      }
    }
    throw new CliError("E_BROWSER", "daemon", "fxgraph daemon の起動がタイムアウトしました。", "`fxgraph daemon start --foreground` でエラー内容を確認する。", 2);
  }

  throw new CliError("E_ARGS", action, `daemon に "${action}" という操作はありません。`, "`fxgraph daemon start`、`status`、または `stop` を使う。");
}
