// エディタ画面（ヘッドレス Chromium）テスト群の共通定数・純粋ヘルパー。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { root } from "./helpers";

export const shockwave = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");

/** 「数秒以内に反映される」（ROADMAP の Phase 2 の完了条件）の上限。 */
export const REFLECT_MS = 3000;

export interface Point {
  x: number;
  y: number;
}

/** before と after で、中身が違う行（after の側）。 */
export const changedLines = (before: string, after: string): string[] => {
  const rest = before.split("\n");
  return after.split("\n").filter((line) => {
    const index = rest.indexOf(line);
    if (index < 0) return true;
    rest.splice(index, 1);
    return false;
  });
};

export const lineOf = (text: string, id: string): string => text.split("\n").find((line) => line.includes(`"${id}":`))!.trim();

export const centerOf = async (locator: ReturnType<Page["locator"]>): Promise<Point> => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

export const LEGEND = "点: 粒の位置　矢印: 進む向き　線: 道筋（実線は通った分、破線はこれから）";
