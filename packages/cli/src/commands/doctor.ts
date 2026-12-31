// `fxgraph doctor [--json]`（Wave 10）。
// Node・バンドル・Chromium・WebGL2 / RGBA16F・ノード登録・フォントアセットの状態を一発診断する。

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { registry } from "@fxgraph/core";
import { RenderSession } from "../browser";
import { CliError } from "../errors";
import { formatTable } from "../format";

export type CheckStatus = "ok" | "warn" | "error";

export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

const PROBE_GRAPH = {
  version: 1,
  canvas: { size: [16, 16], frames: 1, fps: 12 },
  nodes: {
    c: { type: "shape.circle", radius: 0.3 },
    out: { type: "output.spritesheet", in: "c" },
  },
};

function resolveDistDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  if (existsSync(join(here, "renderer.js"))) return here;
  const dist = join(here, "..", "..", "dist");
  if (existsSync(join(dist, "renderer.js"))) return dist;
  return here;
}

export async function runDoctor(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (positionals.length > 0) {
    throw new CliError("E_ARGS", "doctor", `doctor に余分な引数があります（${positionals.join(" ")}）。`, "`fxgraph doctor [--json]` の形で実行する。");
  }

  const checks: DoctorCheck[] = [];

  // 1. Node.js バージョン
  const major = Number(process.versions.node.split(".")[0] ?? 0);
  checks.push({
    name: "node",
    status: major >= 20 ? "ok" : "warn",
    detail: `v${process.versions.node} (${process.platform}/${process.arch})`,
    ...(major < 20 ? { hint: "Node.js 20 以上を推奨します。" } : {}),
  });

  // 2. ノードレジストリ
  checks.push({
    name: "registry",
    status: registry.size > 0 ? "ok" : "error",
    detail: `登録ノード ${registry.size} 種`,
  });

  // 3. ビルド成果物（バンドル）
  const distDir = resolveDistDir();
  const requiredBundles = ["fxgraph.js", "renderer.js", "editor.js", "editor.css"];
  const missingBundles = requiredBundles.filter((f) => !existsSync(join(distDir, f)));
  checks.push({
    name: "bundles",
    status: missingBundles.length === 0 ? "ok" : "error",
    detail: missingBundles.length === 0 ? `全 ${requiredBundles.length} ファイルあり（${distDir}）` : `不足: ${missingBundles.join(", ")}`,
    ...(missingBundles.length > 0 ? { hint: "`pnpm build` を実行する。" } : {}),
  });

  // 4. フォントファイル（IBM Plex）
  const fontFiles = ["IBMPlexSansJP-Regular.woff2", "IBMPlexMono-Regular.woff2"];
  const hasFonts = fontFiles.every((f) => existsSync(join(distDir, f)));
  checks.push({
    name: "fonts",
    status: hasFonts ? "ok" : "warn",
    detail: hasFonts ? "IBM Plex 同梱フォントあり" : "同梱フォントが dist に見つかりません（代替フォントで表示されます）",
    ...(!hasFonts ? { hint: "`pnpm build` を実行する。" } : {}),
  });

  // 5. ヘッドレス Chromium & WebGL2 / RGBA16F 描画確認
  if (missingBundles.includes("renderer.js")) {
    checks.push({
      name: "webgl2",
      status: "error",
      detail: "renderer.js がないため描画診断をスキップしました",
      hint: "`pnpm build` を実行してから再試行する。",
    });
  } else {
    let session: RenderSession | null = null;
    try {
      const t0 = performance.now();
      session = await RenderSession.launch();
      const opened = await session.open(PROBE_GRAPH);
      const frame = await session.renderFrame(0);
      const ms = Math.round(performance.now() - t0);
      const nonZero = frame.some((b) => b > 0);
      checks.push({
        name: "chromium",
        status: nonZero ? "ok" : "error",
        detail: `起動・描画 OK（${ms} ms） / ${opened.renderer}`,
      });
      checks.push({
        name: "float_texture",
        status: opened.floatTargets ? "ok" : "warn",
        detail: opened.floatTargets ? "RGBA16F（HDR 浮動小数点テクスチャ）対応" : "RGBA8 フォールバック（1.0 超の明るさが切り詰められます）",
      });
    } catch (error) {
      checks.push({
        name: "chromium",
        status: "error",
        detail: error instanceof Error ? error.message.split("\n")[0]! : String(error),
        hint: "`pnpm --filter fxgraph exec playwright install --only-shell chromium` を実行する。",
      });
    } finally {
      await session?.close();
    }
  }

  const ok = !checks.some((c) => c.status === "error");
  const report: DoctorReport = { ok, checks };

  if (values.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`fxgraph doctor — ${ok ? "すべて正常です" : "問題が見つかりました"}`);
    console.log(
      formatTable([
        ["check", "status", "detail"],
        ...checks.map((c) => [c.name, c.status.toUpperCase(), c.detail]),
      ]),
    );
    const hints = checks.filter((c) => c.hint);
    if (hints.length > 0) {
      console.log("");
      for (const item of hints) console.log(`  [${item.name}] 対処: ${item.hint}`);
    }
  }
  return ok ? 0 : 1;
}
