import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

/** リポジトリのルート。 */
export const root = fileURLToPath(new URL("../../../", import.meta.url));
/** ビルド済みの CLI。`pnpm test` はテストの前にビルドする。 */
const cli = fileURLToPath(new URL("../dist/fxgraph.js", import.meta.url));

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** CLI を別プロセスで実行する。作業ディレクトリはリポジトリのルート。 */
export function runCli(...args: string[]): CliResult {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** CLI を、別の作業ディレクトリで実行する。出力先の既定（out/<名前>/）が、そのフォルダの下になる。 */
export function runCliIn(cwd: string, ...args: string[]): CliResult {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export interface RunningCli {
  child: ChildProcess;
  /** ここまでの標準出力と標準エラー。 */
  output(): string;
  /** 出力が条件を満たすまで待つ。満たさなければ、出力を付けて失敗する。 */
  waitFor(done: (output: string) => boolean, timeoutMs?: number): Promise<void>;
  /** 合図を送って、終わるのを待つ。終了コードを返す（合図で止められたら null）。 */
  stop(signal?: NodeJS.Signals): Promise<number | null>;
}

/** CLI を、終わるのを待たずに実行する（render --watch のように、動き続けるコマンド用）。 */
export function startCliIn(cwd: string, ...args: string[]): RunningCli {
  const child = spawn(process.execPath, [cli, ...args], { cwd });
  let text = "";
  child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return {
    child,
    output: () => text,
    async waitFor(done, timeoutMs = 20_000) {
      const started = Date.now();
      while (!done(text)) {
        if (Date.now() - started > timeoutMs) throw new Error(`待っている出力が、出ませんでした。ここまでの出力:\n${text}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    stop(signal = "SIGINT") {
      child.kill(signal);
      return exited;
    },
  };
}

export interface ImageDiff {
  /** プリマルチプライドにした各チャンネルの差の最大値（階調）。 */
  maxDiff: number;
  /** 許容差を超える差のある画素の割合。 */
  badRatio: number;
}

/**
 * 2 枚の RGBA（ストレートアルファ）を比べる（SPEC 13 章）。
 * プリマルチプライドにしてから比べる。ほぼ透明な画素の色は見た目に影響しないので、差に数えない。
 */
export function diffImages(a: Uint8Array, b: Uint8Array, tolerance = 2): ImageDiff {
  if (a.length !== b.length) throw new Error("画像の大きさが違います。");
  let maxDiff = 0;
  let bad = 0;
  for (let i = 0; i < a.length; i += 4) {
    const alphaA = a[i + 3]!;
    const alphaB = b[i + 3]!;
    let worst = Math.abs(alphaA - alphaB);
    for (let c = 0; c < 3; c++) {
      worst = Math.max(worst, Math.abs((a[i + c]! * alphaA) / 255 - (b[i + c]! * alphaB) / 255));
    }
    maxDiff = Math.max(maxDiff, worst);
    if (worst > tolerance) bad++;
  }
  return { maxDiff, badRatio: bad / (a.length / 4) };
}
