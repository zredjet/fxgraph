// Vitest globalSetup: 描画テスト群（render / stateful / wave18〜21）全体で共有する隔離された常駐 Chromium デーモンを起動・停止する。
// - 各テストファイルが個別に Chromium を起動・シェーダー再コンパイルするオーバーヘッドを解消する。
// - 専用の FXGRAPH_DAEMON_LOCK を使うため、開発者が起動中のデーモンや wave18 のデーモン単体テストとは一切干渉しない。

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

interface LockInfo {
  pid: number;
  port: number;
  token: string;
}

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = fileURLToPath(new URL("../dist/fxgraph.js", import.meta.url));

async function isHealthy(lock: LockInfo): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/health`, {
      headers: { "x-fxgraph-token": lock.token },
      signal: AbortSignal.timeout(500),
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { ok?: boolean };
    return json.ok === true;
  } catch {
    return false;
  }
}

function readLock(lockPath: string): LockInfo | null {
  if (!existsSync(lockPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<LockInfo>;
    if (typeof raw.pid === "number" && typeof raw.port === "number" && typeof raw.token === "string") {
      return raw as LockInfo;
    }
  } catch {
    return null;
  }
  return null;
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  if (process.env.FXGRAPH_NO_DAEMON === "1" || !existsSync(cli)) {
    return async () => undefined;
  }

  const lockPath = join(tmpdir(), `fxgraph-vitest-daemon-${process.pid}-${Date.now()}.json`);
  const coreCount = cpus().length;
  const browsers = coreCount <= 2 ? 1 : Math.max(2, Math.min(8, Math.floor(coreCount / 2)));

  let child: ChildProcess | null = null;
  let exited = false;
  let cleaned = false;
  let stderr = "";

  const killChildTree = (signal: NodeJS.Signals): void => {
    if (!child?.pid || exited) return;
    if (process.platform !== "win32") {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {
        // fallback to direct kill
      }
    }
    try {
      child.kill(signal);
    } catch {
      // already exited
    }
  };

  child = spawn(
    process.execPath,
    [cli, "daemon", "start", "--foreground", "--exit-on-stdin-eof", "--idle", "60", "--browsers", String(browsers)],
    {
      cwd: root,
      detached: process.platform !== "win32",
      stdio: ["pipe", "ignore", "pipe"],
      env: { ...process.env, FXGRAPH_DAEMON_LOCK: lockPath },
    },
  );
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const exitPromise = new Promise<void>((resolve) => {
    child?.once("error", (err) => {
      stderr += `${err.message}\n`;
      exited = true;
      resolve();
    });
    child?.once("exit", () => {
      exited = true;
      resolve();
    });
  });

  // Vitest が異常終了（SIGTERM 等）して teardown を飛ばした場合でも同期的にデーモンと Chromium 群を回収する。
  const emergencyCleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      child?.stdin?.end();
    } catch {
      // ignore
    }
    killChildTree("SIGTERM");
    rmSync(lockPath, { force: true });
  };
  process.once("exit", emergencyCleanup);

  const terminateChild = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    process.off("exit", emergencyCleanup);
    try {
      child?.stdin?.end();
    } catch {
      // ignore
    }
    const lock = readLock(lockPath);
    if (lock) {
      await fetch(`http://127.0.0.1:${lock.port}/shutdown`, {
        method: "POST",
        headers: { "x-fxgraph-token": lock.token },
        signal: AbortSignal.timeout(1500),
      }).catch(() => undefined);
    }
    if (!exited) {
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 3000))]);
      if (!exited) {
        killChildTree("SIGTERM");
        await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 1500))]);
      }
      if (!exited) {
        killChildTree("SIGKILL");
        await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 500))]);
      }
    }
    rmSync(lockPath, { force: true });
  };

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline && !exited) {
    const lock = readLock(lockPath);
    if (lock && lock.pid === child.pid && (await isHealthy(lock))) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  if (!ready) {
    await terminateChild();
    const detail = stderr.trim() || (exited ? "プロセスが早期終了しました" : "15 秒以内に応答がありませんでした");
    console.warn(`[fxgraph-test-daemon] 常駐デーモンの起動に失敗したため通常起動へフォールバックします: ${detail}`);
    return async () => undefined;
  }

  project.provide("fxgraphDaemonLock", lockPath);

  return terminateChild;
}
