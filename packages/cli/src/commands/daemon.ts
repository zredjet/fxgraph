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
import type { JsonValue, OpenOptions } from "@fxgraph/core";
import { chromium, type Browser, type Page } from "playwright";
import { CHROMIUM_ARGS } from "../browser";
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

export async function pingDaemon(lock: DaemonLockInfo): Promise<{ ok: boolean; pid: number; renders: number; uptimeMs: number; bundleHash: string } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/health`, {
      headers: { "x-fxgraph-token": lock.token },
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return null;
    return (await res.json()) as { ok: boolean; pid: number; renders: number; uptimeMs: number; bundleHash: string };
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
async function runDaemonForeground(idleSec: number): Promise<number> {
  const bundleFile = findRendererBundle();
  const bundle = readFileSync(bundleFile, "utf8");
  const bundleHash = createHash("sha256").update(bundle).digest("hex").slice(0, 16);
  const token = randomBytes(24).toString("hex");
  const idleMs = Math.max(10, Math.min(86400, idleSec)) * 1000;
  const startedAt = Date.now();
  let lastActivity = startedAt;
  let renders = 0;

  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  } catch (error) {
    throw new CliError("E_BROWSER", "", `常駐 Chromium を起動できませんでした: ${error instanceof Error ? error.message : String(error)}`, undefined, 2);
  }

  const workers = new Map<string, Page>();
  let nextWorkerSeq = 1;

  const ensureWorker = async (workerId?: string): Promise<{ id: string; page: Page }> => {
    if (workerId && workers.has(workerId)) return { id: workerId, page: workers.get(workerId)! };
    const id = `w${nextWorkerSeq++}`;
    const page = await browser.newPage();
    await page.addScriptTag({ content: bundle });
    workers.set(id, page);
    return { id, page };
  };

  let shuttingDown = false;
  const lockFile = daemonLockPath();

  const server = createServer(async (req, res) => {
    if (req.headers["x-fxgraph-token"] !== token) {
      sendJson(res, 403, { ok: false, error: "unauthorized" });
      return;
    }
    lastActivity = Date.now();
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, { ok: true, pid: process.pid, renders, uptimeMs: Date.now() - startedAt, bundleHash, workers: workers.size });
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

    try {
      const body = await readJsonBody(req);
      if (pathname === "/worker/new") {
        const w = await ensureWorker();
        sendJson(res, 200, { ok: true, workerId: w.id });
        return;
      }
      const workerId = typeof body.workerId === "string" ? body.workerId : undefined;
      if (pathname === "/worker/close") {
        if (workerId && workers.has(workerId)) {
          const page = workers.get(workerId)!;
          workers.delete(workerId);
          await page.close().catch(() => undefined);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      const w = await ensureWorker(workerId);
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
        const result = await w.page.evaluate(() => globalThis.__fxgraph.renderAllLayers());
        sendJson(res, 200, { ok: true, result });
        return;
      }
      if (pathname === "/worker/node") {
        const result = await w.page.evaluate(([f, id]) => globalThis.__fxgraph.renderNode(f, id), [Number(body.frame ?? 0), String(body.nodeId ?? "")] as const);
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
      sendJson(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  const idleTimer = setInterval(() => {
    if (Date.now() - lastActivity >= idleMs) {
      void shutdown();
    }
  }, 5000);
  idleTimer.unref();

  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((r) => {
    resolveExit = r;
  });

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(idleTimer);
    try {
      const cur = readDaemonLock();
      if (cur && cur.pid === process.pid) rmSync(lockFile, { force: true });
    } catch {
      // ignore
    }
    await new Promise<void>((r) => server.close(() => r()));
    await browser.close().catch(() => undefined);
    resolveExit();
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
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
      foreground: { type: "boolean" },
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
            ...(running && lock ? { pid: lock.pid, port: lock.port, renders: health.renders, uptimeMs: health.uptimeMs } : {}),
          },
          null,
          2,
        ),
      );
    } else if (running && lock) {
      console.log(`fxgraph daemon 稼働中（PID ${lock.pid}・127.0.0.1:${lock.port}・描画 ${health.renders} 回・${fresh ? "最新バンドル" : "古いバンドル（再起動推奨）"}）`);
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
      throw new CliError("E_ARGS", "--idle", `--idle は 10〜86400（秒）で指定してください（実際は ${values.idle}）。`);
    }
    if (values.foreground) {
      return runDaemonForeground(idleSec);
    }
    const existing = readDaemonLock();
    const expectedHash = computeBundleHash();
    if (existing) {
      const health = await pingDaemon(existing);
      if (health?.ok && health.bundleHash === expectedHash) {
        if (asJson) console.log(JSON.stringify({ started: false, alreadyRunning: true, pid: existing.pid, port: existing.port }));
        else console.log(`fxgraph daemon はすでに稼働中です（PID ${existing.pid}・127.0.0.1:${existing.port}）。`);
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
    const child = spawn(process.execPath, [cliEntry, "daemon", "start", "--foreground", "--idle", String(Math.round(idleSec))], {
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();

    // 起動完了を最大 10 秒待つ
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      const lock = readDaemonLock();
      if (lock && lock.pid === child.pid) {
        const health = await pingDaemon(lock);
        if (health?.ok) {
          if (asJson) console.log(JSON.stringify({ started: true, pid: lock.pid, port: lock.port, idleSec: Math.round(idleSec) }));
          else console.log(`fxgraph daemon を起動しました（PID ${lock.pid}・127.0.0.1:${lock.port}・自動停止 ${Math.round(idleSec)} 秒）。`);
          return 0;
        }
      }
    }
    throw new CliError("E_BROWSER", "daemon", "fxgraph daemon の起動がタイムアウトしました。", "`fxgraph daemon start --foreground` でエラー内容を確認する。", 2);
  }

  throw new CliError("E_ARGS", action, `daemon に "${action}" という操作はありません。`, "`fxgraph daemon start`、`status`、または `stop` を使う。");
}
