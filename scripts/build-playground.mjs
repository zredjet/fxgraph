// 静的ビルド版「ゼロインストール Web プレイグラウンド」（out/playground/）を生成する（Wave 18）。
// 外部 URL・CDN を一切参照せず、GitHub Pages 等の静的ホスティングへそのまま配置できる。
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensToCss } from "./aizome-tokens.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "out/playground");
mkdirSync(outDir, { recursive: true });

function readPresetsFromDir(dir, kind, filterFn = () => true) {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir)
    .filter((f) => f.endsWith(".fx.json") && filterFn(f))
    .sort((a, b) => a.localeCompare(b));
  const out = [];
  for (const file of entries) {
    const text = readFileSync(join(dir, file), "utf8");
    // 外部画像参照（image.load）を持つファイルは静的バンドル対象から外す
    if (text.includes('"image.load"')) continue;
    let description = "";
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed.description === "string") description = parsed.description;
    } catch {
      continue;
    }
    out.push({
      kind,
      name: file.replace(/\.fx\.json$/, ""),
      description,
      text,
    });
  }
  return out;
}

function readPartsLibrary() {
  const path = join(root, "skills/fxgraph/parts/common.fx.json");
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8");
  const parsed = JSON.parse(text);
  const rawParts = parsed.parts && typeof parsed.parts === "object" ? parsed.parts : {};
  const parts = Object.entries(rawParts).map(([name, entry]) => ({
    name,
    label: typeof entry.label === "string" && entry.label ? entry.label : name,
    comment: typeof entry.comment === "string" ? entry.comment : "",
    source: "skills/fxgraph/parts/common.fx.json",
    inputs: Array.isArray(entry.inputs) ? entry.inputs.filter((x) => typeof x === "string") : [],
    params: entry.params && typeof entry.params === "object" ? Object.keys(entry.params) : [],
    sourceText: text,
  }));
  return { parts };
}

const presets = [
  ...readPresetsFromDir(join(root, "samples"), "preset"),
  ...readPresetsFromDir(join(root, "examples"), "recipe", (f) => f.startsWith("recipe-")),
  ...readPresetsFromDir(join(root, "examples"), "sprite", (f) => f.startsWith("sprite-")),
];

const partsLibrary = readPartsLibrary();
const defaultFile = presets.some((p) => p.name === "burst-fire") ? "burst-fire.fx.json" : presets[0] ? `${presets[0].name}.fx.json` : undefined;

const aizomeTokens = {
  name: "aizome-tokens",
  setup(builder) {
    const source = join(root, "packages/editor/src/aizome/tokens.json");
    builder.onResolve({ filter: /^aizome-tokens\.css$/ }, () => ({ path: source, namespace: "aizome-tokens" }));
    builder.onLoad({ filter: /.*/, namespace: "aizome-tokens" }, () => ({
      contents: tokensToCss(readFileSync(source, "utf8")),
      loader: "css",
    }));
  },
};

await build({
  bundle: true,
  absWorkingDir: root,
  legalComments: "eof",
  logLevel: "warning",
  entryPoints: ["packages/editor/src/playground.tsx"],
  outfile: join(outDir, "playground.js"),
  format: "iife",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [aizomeTokens],
  loader: { ".woff2": "file" },
  assetNames: "[name]",
});

copyFileSync(join(root, "packages/editor/src/aizome/fonts/LICENSE.txt"), join(outDir, "IBMPlex-LICENSE.txt"));

const bundleData = { presets, ...(partsLibrary ? { partsLibrary } : {}), ...(defaultFile ? { defaultFile } : {}) };
writeFileSync(join(outDir, "playground-data.js"), `window.__FXGRAPH_PLAYGROUND__ = ${JSON.stringify(bundleData)};\n`, "utf8");

const html = `<!doctype html>
<html lang="ja" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>fxgraph — Web Playground</title>
  <link rel="stylesheet" href="./playground.css" />
</head>
<body>
  <div id="root"></div>
  <script src="./playground-data.js"></script>
  <script src="./playground.js"></script>
</body>
</html>
`;
writeFileSync(join(outDir, "index.html"), html, "utf8");

console.log(`Built fxgraph Web Playground to out/playground/ (${presets.length} presets bundled, zero external URLs)`);
