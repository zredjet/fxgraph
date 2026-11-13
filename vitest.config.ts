import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    // 描画のテストはヘッドレス Chromium を起動するので、既定の 5 秒では足りない。
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
