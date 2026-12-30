// 型検査。場所ごとに使える API が違うので、tsconfig を分けて並列実行する。
//   packages/core/tsconfig.json         graph と nodes。DOM も Node の API も使えない
//   packages/core/tsconfig.render.json  render。DOM を使える。Node の API は使えない
//   packages/cli/tsconfig.json          CLI。Node の API を使える
//   packages/editor/tsconfig.json       エディタの画面。DOM と JSX を使える。Node の API は使えない
//   packages/editor/tsconfig.test.json  エディタのテスト。Node の API も使える
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tsc = join(root, "node_modules/.bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
const projects = [
  "packages/core/tsconfig.json",
  "packages/core/tsconfig.render.json",
  "packages/cli/tsconfig.json",
  "packages/editor/tsconfig.json",
  "packages/editor/tsconfig.test.json",
];

/** 1 つの tsconfig を非同期で型検査し、出力が他プロジェクトと混ざらないようにバッファして返す。 */
function checkProject(project, signal) {
  return new Promise((resolveDone) => {
    if (signal?.aborted) {
      resolveDone({ project, ok: false, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
      return;
    }
    const child = spawn(tsc, ["--noEmit", "-p", project], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    const out = [];
    const err = [];
    const onAbort = () => {
      child.kill("SIGTERM");
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      resolveDone({
        project,
        ok: code === 0 && !signal?.aborted,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err),
      });
    });
    child.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      resolveDone({
        project,
        ok: false,
        stdout: Buffer.alloc(0),
        stderr: Buffer.from(`${error.message}\n`),
      });
    });
  });
}

export async function runTypecheck(signal) {
  const results = await Promise.all(projects.map((project) => checkProject(project, signal)));
  let failed = false;
  for (const result of results) {
    if (result.stdout.length > 0) process.stdout.write(result.stdout);
    if (result.stderr.length > 0) process.stderr.write(result.stderr);
    if (!result.ok) failed = true;
  }
  return !failed;
}

function isDirectEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isDirectEntrypoint()) {
  const ok = await runTypecheck();
  if (!ok) process.exitCode = 1;
}
