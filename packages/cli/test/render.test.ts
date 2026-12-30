// 描画のテスト（SPEC 13 章）。CLI と同じ経路（ビルド済みの CLI、ヘッドレス Chromium）で実行する。
//
// 基準画像を作り直すには: UPDATE_EXPECTED=1 pnpm test

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { diffImages, mapPool, root, runCliAsync } from "./helpers";

const examples = readdirSync(join(root, "examples"))
  .filter((file) => file.endsWith(".fx.json"))
  .map((file) => file.replace(/\.fx\.json$/, ""));
const expectedDir = join(root, "examples/expected");
const temp = mkdtempSync(join(tmpdir(), "fxgraph-render-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** フォルダの中のファイルを、下のフォルダも含めて並べる。 */
function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir)
    .flatMap((entry) => (statSync(join(dir, entry)).isDirectory() ? listFiles(join(dir, entry), `${prefix}${entry}/`) : [`${prefix}${entry}`]))
    .sort();
}

interface SheetMeta {
  image: string;
  source: string;
  size: [number, number];
  frameSize: [number, number];
  anchor?: [number, number];
  frames: number;
  columns: number;
  rows: number;
  padding: number;
  margin: number;
  scale: number;
  premultiplied: boolean;
  additive?: boolean;
  trimmed?: boolean;
  fps: number;
  rects: [number, number, number, number][];
  sourceRects?: [number, number, number, number][];
}

interface ExampleRender {
  first: string;
  second: string;
  elapsed: number;
  stdout: string;
  firstStatus: number | null;
  firstErr: string;
  secondStatus: number | null;
  secondErr: string;
}

const exampleCache = new Map<string, Promise<ExampleRender>>();

function ensureExample(name: string): Promise<ExampleRender> {
  let promise = exampleCache.get(name);
  if (!promise) {
    promise = (async () => {
      const first = join(temp, `${name}-1`);
      const second = join(temp, `${name}-2`);
      const started = performance.now();
      const firstResult = await runCliAsync("render", `examples/${name}.fx.json`, "--out", first);
      const wallMs = performance.now() - started;
      const reported = firstResult.stdout.match(/所要時間:\s*([\d.]+)\s*秒/);
      const elapsed = reported ? Number(reported[1]) * 1000 : wallMs;
      const secondResult = await runCliAsync("render", `examples/${name}.fx.json`, "--out", second);
      return {
        first,
        second,
        elapsed,
        stdout: firstResult.stdout,
        firstStatus: firstResult.status,
        firstErr: firstResult.stdout + firstResult.stderr,
        secondStatus: secondResult.status,
        secondErr: secondResult.stdout + secondResult.stderr,
      };
    })();
    exampleCache.set(name, promise);
  }
  return promise;
}

describe("examples の描画と基準画像", () => {
  beforeAll(async () => {
    // 77 本の見本（×2 回決定性チェック）を常駐マルチブラウザデーモンへ他ファイルと競合しない並列度で流す。
    // 低コア環境や非デーモン実行時は 1 並列へ落とし、CPU 過負荷によるタイムアウトを防ぐ。
    const concurrency = process.env.FXGRAPH_NO_DAEMON === "1" || cpus().length <= 4 ? 1 : Math.max(2, Math.min(3, Math.floor(cpus().length / 5)));
    await mapPool(examples, concurrency, ensureExample);
  }, Math.max(180_000, examples.length * 4_000));

  describe.each(examples)("examples/%s.fx.json", (name) => {
    const first = join(temp, `${name}-1`);
    const second = join(temp, `${name}-2`);
    let elapsed = 0;
    let stdout = "";

    beforeAll(async () => {
      const rendered = await ensureExample(name);
      elapsed = rendered.elapsed;
      stdout = rendered.stdout;
      expect(rendered.firstStatus, rendered.firstErr).toBe(0);
      expect(rendered.secondStatus, rendered.secondErr).toBe(0);
    });

    const sheetStems = (): string[] => (listFiles(first).includes(`${name}-back.sheet.png`) ? [`${name}-front`, `${name}-back`] : [name]);

    it("コンタクトシート 2 枚、統計、スプライトシートを出力する（SPEC 11 章）", () => {
      const files = listFiles(first);
      const expectedFiles = [`${name}.contact.png`, `${name}.contact.light.png`, `${name}.stats.json`];
      const stems = sheetStems();
      if (stems.length === 2) expectedFiles.push(`${name}-front.contact.png`, `${name}-back.contact.png`);
      for (const stem of stems) expectedFiles.push(`${stem}.sheet.png`, `${stem}.sheet.json`);
      for (const file of expectedFiles) {
        expect(files).toContain(file);
        expect(stdout).toContain(join(first, file));
      }
    });

    it("2 回描画して、出力がバイト単位で一致する", () => {
      const files = listFiles(first);
      expect(listFiles(second)).toEqual(files);
      for (const file of files) {
        expect(readFileSync(join(first, file)).equals(readFileSync(join(second, file))), file).toBe(true);
      }
    });

    it("render 1 回が 10 秒以内", () => {
      expect(elapsed).toBeLessThan(10_000);
    });

    it("シートの大きさとメタデータが合っている", () => {
      const stats = JSON.parse(readFileSync(join(first, `${name}.stats.json`), "utf8")) as { frames: unknown[] };
      for (const stem of sheetStems()) {
        const meta = JSON.parse(readFileSync(join(first, `${stem}.sheet.json`), "utf8")) as SheetMeta;
        const sheet = decodePng(readFileSync(join(first, `${stem}.sheet.png`)));
        expect(meta.image).toBe(`${stem}.sheet.png`);
        expect(meta.source).toBe(`${name}.fx.json`);
        expect(meta.size).toEqual([sheet.width, sheet.height]);
        expect(meta.rects).toHaveLength(meta.frames);
        if (meta.trimmed) {
          expect(meta.sourceRects).toHaveLength(meta.frames);
          meta.rects.forEach(([x, y, width, height], index) => {
            const [sx, sy, sw, sh] = meta.sourceRects![index]!;
            expect([width, height]).toEqual([sw, sh]);
            expect(x).toBeGreaterThanOrEqual(meta.margin);
            expect(y).toBeGreaterThanOrEqual(meta.margin);
            expect(x + width).toBeLessThanOrEqual(sheet.width - meta.margin);
            expect(y + height).toBeLessThanOrEqual(sheet.height - meta.margin);
            expect(sx + sw).toBeLessThanOrEqual(meta.frameSize[0]);
            expect(sy + sh).toBeLessThanOrEqual(meta.frameSize[1]);
          });
        } else {
          expect(meta.columns * meta.rows).toBeGreaterThanOrEqual(meta.frames);
          expect(sheet.width).toBe(meta.margin * 2 + meta.columns * meta.frameSize[0] + (meta.columns - 1) * meta.padding);
          expect(sheet.height).toBe(meta.margin * 2 + meta.rows * meta.frameSize[1] + (meta.rows - 1) * meta.padding);
          // rects は、フレームごとの [x, y, 幅, 高さ]。シートの中に収まり、重ならない。
          meta.rects.forEach(([x, y, width, height], index) => {
            expect([width, height]).toEqual(meta.frameSize);
            expect(x).toBe(meta.margin + (index % meta.columns) * (meta.frameSize[0] + meta.padding));
            expect(y).toBe(meta.margin + Math.floor(index / meta.columns) * (meta.frameSize[1] + meta.padding));
            expect(x + width).toBeLessThanOrEqual(sheet.width);
            expect(y + height).toBeLessThanOrEqual(sheet.height);
          });
        }
        expect(stats.frames).toHaveLength(meta.frames);
      }
    });

    it("基準画像と一致する（2 階調を超える差のある画素が 0.5% 以内）", () => {
      for (const stem of sheetStems()) {
        const actual = readFileSync(join(first, `${stem}.sheet.png`));
        const expectedPath = join(expectedDir, `${stem}.sheet.png`);
        if (process.env.UPDATE_EXPECTED) {
          mkdirSync(expectedDir, { recursive: true });
          writeFileSync(expectedPath, actual);
        }
        expect(existsSync(expectedPath), `基準画像がありません。UPDATE_EXPECTED=1 pnpm test で作る: ${expectedPath}`).toBe(true);
        const a = decodePng(actual);
        const b = decodePng(readFileSync(expectedPath));
        expect([a.width, a.height]).toEqual([b.width, b.height]);
        const diff = diffImages(a.data, b.data);
        expect(diff.badRatio, `${stem}: 最大の差 ${diff.maxDiff} 階調`).toBeLessThanOrEqual(0.005);
      }
    });
  });
});

