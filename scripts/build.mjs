// バンドルを 2 本作る。
//   packages/cli/dist/renderer.js  ブラウザ用。core のレンダラ（SPEC 10.2 の手順 1）
//   packages/cli/dist/fxgraph.js   Node 用。CLI 本体
//
// --if-stale を付けると、ソースがバンドルより新しいときだけ作り直す。
import { build } from "esbuild";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "packages/cli/dist");
const outputs = [join(dist, "renderer.js"), join(dist, "fxgraph.js")];

/** ディレクトリ以下で最も新しい更新時刻（ミリ秒）。 */
function newestIn(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestIn(path) : statSync(path).mtimeMs);
  }
  return newest;
}

function isStale() {
  if (!outputs.every((path) => existsSync(path))) return true;
  const built = Math.min(...outputs.map((path) => statSync(path).mtimeMs));
  const sources = Math.max(
    newestIn(join(root, "packages/core/src")),
    newestIn(join(root, "packages/cli/src")),
    statSync(fileURLToPath(import.meta.url)).mtimeMs,
    statSync(join(root, "pnpm-lock.yaml")).mtimeMs,
  );
  return sources > built;
}

if (process.argv.includes("--if-stale") && !isStale()) process.exit(0);

const common = {
  bundle: true,
  absWorkingDir: root,
  legalComments: "none",
  logLevel: "warning",
};

await Promise.all([
  build({
    ...common,
    entryPoints: ["packages/core/src/render/browser-entry.ts"],
    outfile: outputs[0],
    format: "iife",
    platform: "browser",
    target: "es2022",
  }),
  build({
    ...common,
    entryPoints: ["packages/cli/src/main.ts"],
    outfile: outputs[1],
    format: "esm",
    platform: "node",
    target: "node22",
    external: ["playwright"],
    banner: { js: "#!/usr/bin/env node" },
  }),
]);
