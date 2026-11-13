// 型検査。場所ごとに使える API が違うので、tsconfig を分けて順に実行する。
//   packages/core/tsconfig.json         graph と nodes。DOM も Node の API も使えない
//   packages/core/tsconfig.render.json  render。DOM を使える。Node の API は使えない
//   packages/cli/tsconfig.json          CLI。Node の API を使える
//   packages/editor/tsconfig.json       エディタの画面。DOM と JSX を使える。Node の API は使えない
//   packages/editor/tsconfig.test.json  エディタのテスト。Node の API も使える
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tsc = join(root, "node_modules/.bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
const projects = [
  "packages/core/tsconfig.json",
  "packages/core/tsconfig.render.json",
  "packages/cli/tsconfig.json",
  "packages/editor/tsconfig.json",
  "packages/editor/tsconfig.test.json",
];

let failed = false;
for (const project of projects) {
  const result = spawnSync(tsc, ["--noEmit", "-p", project], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
