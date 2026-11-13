import { spawnSync } from "node:child_process";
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
