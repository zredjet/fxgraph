// バンドルを 3 本作る。
//   packages/cli/dist/renderer.js  ブラウザ用。core のレンダラ（SPEC 10.2 の手順 1）
//   packages/cli/dist/fxgraph.js   Node 用。CLI 本体
//   packages/cli/dist/editor.js    ブラウザ用。エディタの画面（SPEC 14.1）。スタイルは editor.css に出る。
//                                  フォントのファイル（IBMPlex*.woff2）と、そのライセンス文も、同じ場所にコピーする
//
// --if-stale を付けると、ソースがバンドルより新しいときだけ作り直す。
// --typecheck を付けると、esbuild バンドルと並列に全 tsconfig の型検査を実行する。
import { build } from "esbuild";
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensToCss } from "./aizome-tokens.mjs";
import { runTypecheck } from "./typecheck.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "packages/cli/dist");
const outputs = [join(dist, "renderer.js"), join(dist, "fxgraph.js"), join(dist, "editor.js"), join(dist, "editor.css")];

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
    newestIn(join(root, "packages/editor/src")),
    newestIn(join(root, "scripts")),
    statSync(join(root, "pnpm-lock.yaml")).mtimeMs,
  );
  return sources > built;
}

const withTypecheck = process.argv.includes("--typecheck");
const typecheckAbort = new AbortController();
const typecheckPromise = withTypecheck ? runTypecheck(typecheckAbort.signal) : Promise.resolve(true);

if (process.argv.includes("--if-stale") && !isStale()) {
  const ok = await typecheckPromise;
  if (!ok) process.exitCode = 1;
} else {

// FXGRAPH_EDITOR_DEV=1 を付けると、エディタの画面を、圧縮せずに、React の開発用の検査つきでまとめる（不具合を調べるとき用）。
const editorDev = process.env.FXGRAPH_EDITOR_DEV === "1";

const common = {
  bundle: true,
  absWorkingDir: root,
  // サードパーティ（React・React Flow・D3 等）の著作権表示をバンドル末尾に残す。
  legalComments: "eof",
  logLevel: "warning",
};

/**
 * `aizome-tokens.css` を、Aizome の tokens.json から作る。
 * 色、余白、角丸などの値を手で転記しないため（scripts/aizome-tokens.mjs）。
 */
const aizomeTokens = {
  name: "aizome-tokens",
  setup(builder) {
    const source = join(root, "packages/editor/src/aizome/tokens.json");
    builder.onResolve({ filter: /^aizome-tokens\.css$/ }, () => ({ path: source, namespace: "aizome-tokens" }));
    builder.onLoad({ filter: /.*/, namespace: "aizome-tokens" }, () => ({
      contents: tokensToCss(readFileSync(source, "utf8")),
      loader: "css",
      watchFiles: [source],
    }));
  },
};

try {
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
    build({
      ...common,
      entryPoints: ["packages/editor/src/main.tsx"],
      outfile: outputs[2],
      format: "iife",
      platform: "browser",
      target: "es2022",
      jsx: "automatic",
      minify: !editorDev,
      // React は、この値で開発用の検査を外す。ページは外部から何も読み込めないので、ここで 1 本にまとめる。
      define: { "process.env.NODE_ENV": editorDev ? '"development"' : '"production"' },
      plugins: [aizomeTokens],
      // フォントのファイルは、内容も名前も変えずに、バンドルの隣へコピーする（ライセンスの条件。SPEC 14.1）。
      loader: { ".woff2": "file" },
      assetNames: "[name]",
    }),
  ]);

  // フォントを配るときは、著作権表示とライセンス文を添える（SIL Open Font License 1.1）。
  copyFileSync(join(root, "packages/editor/src/aizome/fonts/LICENSE.txt"), join(dist, "IBMPlex-LICENSE.txt"));
} catch (error) {
  typecheckAbort.abort();
  await typecheckPromise.catch(() => undefined);
  throw error;
}

const typecheckOk = await typecheckPromise;
if (!typecheckOk) process.exitCode = 1;
}
