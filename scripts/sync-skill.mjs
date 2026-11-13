// スキルのレシピ（skills/fxgraph/recipes/）を、examples/ の recipe-*.fx.json から写す。
// 原本は examples/ 側。基準画像つきでテストされているのは examples/ のグラフなので、スキルにはその写しを置く。
//   pnpm skill:sync
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = join(root, "examples");
const to = join(root, "skills/fxgraph/recipes");

mkdirSync(to, { recursive: true });
for (const name of readdirSync(to)) {
  if (name.endsWith(".fx.json")) rmSync(join(to, name));
}
for (const name of readdirSync(from).sort()) {
  if (!name.startsWith("recipe-") || !name.endsWith(".fx.json")) continue;
  copyFileSync(join(from, name), join(to, name.replace(/^recipe-/, "")));
  console.log(`examples/${name} -> skills/fxgraph/recipes/${name.replace(/^recipe-/, "")}`);
}
