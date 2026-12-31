// スキル（skills/fxgraph/）の中のコピーを、原本から作り直す。
//   pnpm skill:sync            作り直す
//   node scripts/sync-skill.mjs --check   作り直さずに、原本と合っているかだけを調べる（合っていなければ、終了コード 1）
//
// - レシピ（recipes/）: examples/ の recipe-*.fx.json のコピー。基準画像つきでテストされているのは examples/ のグラフ。
// - プリセット（presets/）: samples/（サンプル集）のコピー。一覧（presets.md）は、グラフの内容から作る。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const skill = join(root, "skills/fxgraph");
const check = process.argv.includes("--check");

/** 動きの型と、属性。名前と、並べる順（docs/ROADMAP.md の「サンプル集」）。 */
const KINDS = { burst: "放射", gather: "収束", line: "線", rise: "上昇", fall: "落下", spin: "回転", linger: "滞留" };
const ELEMENTS = { fire: "火", water: "水", ice: "氷", thunder: "雷", wind: "風", earth: "土", poison: "毒", light: "光", dark: "闇", plain: "無" };

/** コピーするファイルの一覧。[原本のパス, コピーの名前]。 */
function sources(dir, keep, rename = (name) => name) {
  return readdirSync(join(root, dir))
    .filter((name) => name.endsWith(".fx.json") && keep(name))
    .sort()
    .map((name) => [join(dir, name), rename(name)]);
}

/** プリセットを、型の順、属性の順に並べる。 */
function presetOrder(name) {
  const [kind, element] = name.replace(/\.fx\.json$/, "").split("-");
  return Object.keys(KINDS).indexOf(kind) * 100 + Object.keys(ELEMENTS).indexOf(element);
}

/** プリセットの一覧（presets.md）。グラフの description、canvas、params から作る。 */
function presetIndex(files) {
  const rows = [...files]
    .sort(([, a], [, b]) => presetOrder(a) - presetOrder(b) || a.localeCompare(b))
    .map(([source, name]) => {
      const graph = JSON.parse(readFileSync(join(root, source), "utf8"));
      const [kind, element] = name.replace(/\.fx\.json$/, "").split("-");
      // description は、「題材。絵の説明。用途。サンプル集の「型 × 属性」」の順に書いてある。
      const sentences = String(graph.description ?? "")
        .split("。")
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence && !sentence.startsWith("サンプル集の"));
      const [subject = "", ...rest] = sentences;
      const { size, frames, fps, loop } = graph.canvas;
      const params = Object.entries(graph.params ?? {}).map(([id, param]) => `\`${id}\`${param && typeof param === "object" && param.label ? ` ${param.label}` : ""}`);
      return `| \`${name}\` | ${KINDS[kind] ?? kind} × ${ELEMENTS[element] ?? element} | ${subject} | ${rest.join("。")} | ${size[0]}×${size[1]}、${frames} フレーム、${fps} fps、${loop ? "ループ" : "1 回きり"} | ${params.join("、")} |`;
    });
  return [
    "# プリセットの一覧",
    "",
    "`presets/` にある、仕上がったエフェクト。動きの型と、属性の組み合わせで並べてある。使い方は、`SKILL.md` の「プリセット」。",
    "この一覧は、プリセットのグラフから作っている。手で書き換えない。",
    "",
    "- 型: 放射（中心から外へ）、収束（外から中心へ）、線（一方向に走る）、上昇（下から上へ）、落下（上から下へ）、回転（中心のまわりを回る）、滞留（その場に留まる。ループ素材）。",
    "- 調整値は、`--set <名前>=<値>` で、ファイルを変えずに試せる。",
    "",
    "| ファイル | 型 × 属性 | 題材 | 絵と、用途 | 大きさ、時間 | 調整値 |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

const problems = [];

/** フォルダの中の `*.fx.json` を、原本のコピーにそろえる。 */
function syncFolder(to, files) {
  const dir = join(skill, to);
  const wanted = new Set(files.map(([, name]) => name));
  const present = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".fx.json")) : [];
  if (check) {
    for (const name of present) if (!wanted.has(name)) problems.push(`skills/fxgraph/${to}/${name} は、原本がない`);
    for (const [source, name] of files) {
      const copy = join(dir, name);
      if (!existsSync(copy)) problems.push(`skills/fxgraph/${to}/${name} がない（原本は ${source}）`);
      else if (readFileSync(copy, "utf8") !== readFileSync(join(root, source), "utf8")) problems.push(`skills/fxgraph/${to}/${name} が、原本（${source}）と違う`);
    }
    return;
  }
  mkdirSync(dir, { recursive: true });
  for (const name of present) rmSync(join(dir, name));
  for (const [source, name] of files) {
    copyFileSync(join(root, source), join(dir, name));
    console.log(`${source} -> skills/fxgraph/${to}/${name}`);
  }
}

const recipes = sources(
  "examples",
  (name) => name.startsWith("recipe-"),
  (name) => name.replace(/^recipe-/, ""),
);
const presets = sources("samples", () => true);
syncFolder("recipes", recipes);
syncFolder("presets", presets);

const index = presetIndex(presets);
const indexPath = join(skill, "presets.md");
if (check) {
  if (!existsSync(indexPath) || readFileSync(indexPath, "utf8") !== index) problems.push("skills/fxgraph/presets.md が、プリセットのグラフと合っていない");
} else {
  writeFileSync(indexPath, index);
  console.log(`samples/*.fx.json -> skills/fxgraph/presets.md（${presets.length} 個）`);
}

if (check) {
  for (const problem of problems) console.log(problem);
  console.log(problems.length === 0 ? "ok スキルのコピーは、原本と合っている。" : "ng `pnpm skill:sync` で、作り直す。");
  process.exitCode = problems.length === 0 ? 0 : 1;
}
