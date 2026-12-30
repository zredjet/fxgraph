import { cpus } from "node:os";
import { defineConfig } from "vitest/config";

const CLI_UNIT_TESTS = [
  "packages/cli/test/apng.test.ts",
  "packages/cli/test/contact.test.ts",
  "packages/cli/test/export.test.ts",
  "packages/cli/test/gif.test.ts",
  "packages/cli/test/png.test.ts",
  "packages/cli/test/stats.test.ts",
  "packages/cli/test/sweep.test.ts",
  "packages/cli/test/wave12-codecs.test.ts",
];

// 各プロジェクトの負荷特性（純粋 TS / SwiftShader 常駐デーモン / フル画面エディタ Chromium）に合わせて
// 同時ワーカー数と実行グループを分離し、CPU 過負荷によるスラッシングとタイムアウトを防ぐ。
const CORE_COUNT = cpus().length;
const UNIT_WORKERS = Math.max(2, Math.min(8, CORE_COUNT));
const RENDER_WORKERS = CORE_COUNT <= 2 ? 1 : Math.max(2, Math.min(6, Math.floor(CORE_COUNT / 2)));
const EDITOR_WORKERS = CORE_COUNT <= 2 ? 1 : Math.max(2, Math.min(5, Math.floor(CORE_COUNT / 3)));

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/core/test/**/*.test.ts", "packages/editor/test/**/*.test.ts", ...CLI_UNIT_TESTS],
          maxWorkers: UNIT_WORKERS,
          sequence: { groupOrder: 0 },
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: "cli",
          include: ["packages/cli/test/cli.test.ts"],
          maxWorkers: UNIT_WORKERS,
          maxConcurrency: 8,
          sequence: { groupOrder: 0 },
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: "render",
          include: ["packages/cli/test/**/*.test.ts"],
          exclude: [...CLI_UNIT_TESTS, "packages/cli/test/cli.test.ts", "packages/cli/test/editor*.test.ts"],
          globalSetup: ["./packages/cli/test/global-setup.ts"],
          setupFiles: ["./packages/cli/test/setup-daemon-env.ts"],
          maxWorkers: RENDER_WORKERS,
          maxConcurrency: 2,
          sequence: { groupOrder: 1 },
          // 描画のテストはヘッドレス Chromium を起動するので、既定の 5 秒では足りない。
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: "editor",
          include: ["packages/cli/test/editor*.test.ts"],
          maxWorkers: EDITOR_WORKERS,
          sequence: { groupOrder: 2 },
          expect: { poll: { timeout: 5_000 } },
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
