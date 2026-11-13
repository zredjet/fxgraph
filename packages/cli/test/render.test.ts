// 描画のテスト（SPEC 13 章）。CLI と同じ経路（ビルド済みの CLI、ヘッドレス Chromium）で実行する。
//
// 基準画像を作り直すには: UPDATE_EXPECTED=1 pnpm test

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { diffImages, root, runCli } from "./helpers";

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
  frames: number;
  columns: number;
  rows: number;
  padding: number;
  margin: number;
  scale: number;
  premultiplied: boolean;
  rects: [number, number, number, number][];
}

describe.each(examples)("examples/%s.fx.json", (name) => {
  const first = join(temp, `${name}-1`);
  const second = join(temp, `${name}-2`);
  let elapsed = 0;
  let stdout = "";

  beforeAll(() => {
    const started = performance.now();
    const result = runCli("render", `examples/${name}.fx.json`, "--out", first);
    elapsed = performance.now() - started;
    stdout = result.stdout;
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(runCli("render", `examples/${name}.fx.json`, "--out", second).status).toBe(0);
  });

  it("コンタクトシート 2 枚、統計、スプライトシートを出力する（SPEC 11 章）", () => {
    const files = listFiles(first);
    for (const file of [`${name}.contact.png`, `${name}.contact.light.png`, `${name}.stats.json`, `${name}.sheet.png`, `${name}.sheet.json`]) {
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
    const meta = JSON.parse(readFileSync(join(first, `${name}.sheet.json`), "utf8")) as SheetMeta;
    const sheet = decodePng(readFileSync(join(first, `${name}.sheet.png`)));
    expect(meta.image).toBe(`${name}.sheet.png`);
    expect(meta.source).toBe(`${name}.fx.json`);
    expect(meta.size).toEqual([sheet.width, sheet.height]);
    expect(meta.columns * meta.rows).toBeGreaterThanOrEqual(meta.frames);
    expect(sheet.width).toBe(meta.margin * 2 + meta.columns * meta.frameSize[0] + (meta.columns - 1) * meta.padding);
    expect(sheet.height).toBe(meta.margin * 2 + meta.rows * meta.frameSize[1] + (meta.rows - 1) * meta.padding);
    // rects は、フレームごとの [x, y, 幅, 高さ]。シートの中に収まり、重ならない。
    expect(meta.rects).toHaveLength(meta.frames);
    meta.rects.forEach(([x, y, width, height], index) => {
      expect([width, height]).toEqual(meta.frameSize);
      expect(x).toBe(meta.margin + (index % meta.columns) * (meta.frameSize[0] + meta.padding));
      expect(y).toBe(meta.margin + Math.floor(index / meta.columns) * (meta.frameSize[1] + meta.padding));
      expect(x + width).toBeLessThanOrEqual(sheet.width);
      expect(y + height).toBeLessThanOrEqual(sheet.height);
    });
    const stats = JSON.parse(readFileSync(join(first, `${name}.stats.json`), "utf8")) as { frames: unknown[] };
    expect(stats.frames).toHaveLength(meta.frames);
  });

  it("基準画像と一致する（2 階調を超える差のある画素が 0.5% 以内）", () => {
    const actual = readFileSync(join(first, `${name}.sheet.png`));
    const expectedPath = join(expectedDir, `${name}.sheet.png`);
    if (process.env.UPDATE_EXPECTED) {
      mkdirSync(expectedDir, { recursive: true });
      writeFileSync(expectedPath, actual);
    }
    expect(existsSync(expectedPath), `基準画像がありません。UPDATE_EXPECTED=1 pnpm test で作る: ${expectedPath}`).toBe(true);
    const a = decodePng(actual);
    const b = decodePng(readFileSync(expectedPath));
    expect([a.width, a.height]).toEqual([b.width, b.height]);
    const diff = diffImages(a.data, b.data);
    expect(diff.badRatio, `最大の差 ${diff.maxDiff} 階調`).toBeLessThanOrEqual(0.005);
  });
});

describe("render のオプション", () => {
  it("--scale と --bg はコンタクトシートだけを変える。成果物は変わらない", () => {
    const base = join(temp, "orb-default");
    const out = join(temp, "orb-options");
    expect(runCli("render", "examples/orb.fx.json", "--out", base).status).toBe(0);
    const result = runCli("render", "examples/orb.fx.json", "--out", out, "--scale", "1", "--bg", "#ffffff");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const contact = decodePng(readFileSync(join(out, "orb.contact.png")));
    expect([contact.width, contact.height]).toEqual([4 * 96 + 3 * 4 + 8, 3 * 96 + 2 * 4 + 8]);
    // 1 コマ目の右下の隅。絵がないので、指定した背景色がそのまま出る。
    const corner = ((4 + 95) * contact.width + 4 + 95) * 4;
    expect([...contact.data.subarray(corner, corner + 4)]).toEqual([255, 255, 255, 255]);
    expect(readFileSync(join(out, "orb.sheet.png")).equals(readFileSync(join(base, "orb.sheet.png")))).toBe(true);
    expect(readFileSync(join(out, "orb.contact.png")).equals(readFileSync(join(base, "orb.contact.png")))).toBe(false);
  });

  it("明るい背景のコンタクトシートは、暗い背景のものと同じ大きさで、背景だけが違う", () => {
    const out = join(temp, "orb-default");
    const dark = decodePng(readFileSync(join(out, "orb.contact.png")));
    const light = decodePng(readFileSync(join(out, "orb.contact.light.png")));
    expect([light.width, light.height]).toEqual([dark.width, dark.height]);
    // 1 コマ目の右下の隅は絵がない。暗い市松と明るい市松の色になる。
    const corner = (dark.height > 0 ? (4 + 96 * 4 - 1) * dark.width + 4 + 96 * 4 - 1 : 0) * 4;
    expect(dark.data[corner]!).toBeLessThan(80);
    expect(light.data[corner]!).toBeGreaterThan(180);
  });

  it("--node は、途中のノードの出力を描く。成果物は書き出さない", () => {
    const out = join(temp, "shockwave-node");
    const result = runCli("render", "examples/shockwave.fx.json", "--out", out, "--node", "ring", "--node", "noise");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(listFiles(out)).toEqual([
      "shockwave.node.noise.contact.light.png",
      "shockwave.node.noise.contact.png",
      "shockwave.node.ring.contact.light.png",
      "shockwave.node.ring.contact.png",
    ]);
    expect(result.stdout).toContain('のノード "ring"（shape.ring）の出力');
    expect(result.stdout).toContain("成果物（スプライトシートなど）は書き出していません");
    // noise.fbm は不透明なので、全フレームで全面が埋まる。
    expect(result.stdout).toMatch(/\n\s+0\s+1\.0000\s+1\.0000/);
  });

  it("--set は、params を一時的に変えて描く。グラフファイルは変えず、成果物は書き出さない", () => {
    const out = join(temp, "shockwave-set");
    const before = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    const result = runCli("render", "examples/shockwave.fx.json", "--out", out, "--set", "power=0", "--set", "color=#40a0ff");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(listFiles(out)).toEqual(["shockwave.set.contact.light.png", "shockwave.set.contact.png"]);
    expect(result.stdout).toContain("--set power=0、color=#40a0ff");
    expect(result.stdout).toContain("グラフファイルは変えていません");
    expect(readFileSync(join(root, "examples/shockwave.fx.json"), "utf8")).toBe(before);
    // 色を変えたので、既定の絵とは違う。
    const base = join(temp, "shockwave-base");
    expect(runCli("render", "examples/shockwave.fx.json", "--out", base).status).toBe(0);
    expect(readFileSync(join(out, "shockwave.set.contact.png")).equals(readFileSync(join(base, "shockwave.contact.png")))).toBe(false);
  });

  it("--set の値も検証する。ない params、読めない値、範囲の外は終了コード 1", () => {
    const out = join(temp, "set-bad");
    const missing = runCli("render", "examples/shockwave.fx.json", "--out", out, "--set", "pwer=1");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('params に "pwer" はありません。あるのは color、power です。');
    expect(missing.stderr).toContain("直し方: --set power=… と書く。");
    expect(runCli("render", "examples/shockwave.fx.json", "--out", out, "--set", "power=strong").stderr).toContain("値 strong を読めません");
    expect(runCli("render", "examples/shockwave.fx.json", "--out", out, "--set", "power").stderr).toContain("「名前=値」の形");
    // 型が合わない値は、検証のエラーになる。
    const wrong = runCli("render", "examples/shockwave.fx.json", "--out", out, "--set", "color=3");
    expect(wrong.status).toBe(1);
    expect(wrong.stdout).toContain("error E_TYPE params.color.value");
    expect(existsSync(out)).toBe(false);
  });

  it("ループ素材では、継ぎ目の変化を出す", () => {
    const out = join(temp, "orb-default");
    const stats = JSON.parse(readFileSync(join(out, "orb.stats.json"), "utf8")) as { loopSeam?: { seam: number; typical: number } };
    expect(stats.loopSeam).toBeDefined();
    // つながっているループなので、継ぎ目の変化は、ふつうの変化の 2 倍に届かない。
    expect(stats.loopSeam!.seam).toBeLessThan(stats.loopSeam!.typical * 2);
    const shockwave = JSON.parse(readFileSync(join(temp, "shockwave-base/shockwave.stats.json"), "utf8")) as { loopSeam?: unknown };
    expect(shockwave.loopSeam).toBeUndefined();
  });

  it("--node に、ないノードや出力ノードを指定すると終了コード 1", () => {
    const missing = runCli("render", "examples/shockwave.fx.json", "--out", join(temp, "node-missing"), "--node", "rnig");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("error E_ARGS --node");
    expect(missing.stderr).toContain("直し方: --node ring と書く。");
    const output = runCli("render", "examples/shockwave.fx.json", "--out", join(temp, "node-output"), "--node", "out");
    expect(output.status).toBe(1);
    expect(output.stderr).toContain("出力ノードなので");
  });
});

describe("出力ノード（SPEC 8.3、11 章）", () => {
  const out = join(temp, "pixel-fire-outputs");
  let stdout = "";
  beforeAll(() => {
    const result = runCli("render", "examples/pixel-fire.fx.json", "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    stdout = result.stdout;
  });

  it("output.spritesheet: columns、paddingPx、marginPx、scale を反映する", () => {
    const meta = JSON.parse(readFileSync(join(out, "pixel-fire.sheet.json"), "utf8")) as SheetMeta;
    // 48×64 を 2 倍にした 96×128 のコマが横に 8 つ。間に 1px、外周に 1px。
    expect(meta).toMatchObject({ size: [1 + 8 * 96 + 7 + 1, 1 + 128 + 1], frameSize: [96, 128], columns: 8, rows: 1, padding: 1, margin: 1, scale: 2, premultiplied: false });
    expect(meta.rects[1]).toEqual([98, 1, 96, 128]);
    const sheet = decodePng(readFileSync(join(out, "pixel-fire.sheet.png")));
    // 外周の余白は透明。
    expect([...sheet.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  });

  it("output.sequence: フレームごとの PNG と、その一覧を書き出す", () => {
    const list = JSON.parse(readFileSync(join(out, "pixel-fire.frames.json"), "utf8")) as { frames: number; frameSize: number[]; files: string[] };
    expect(list.frames).toBe(8);
    expect(list.files[0]).toBe("pixel-fire.frames/pixel-fire_001.png");
    expect(list.files[7]).toBe("pixel-fire.frames/pixel-fire_008.png");
    expect(readdirSync(join(out, "pixel-fire.frames")).sort()).toEqual(list.files.map((file) => file.split("/")[1]));
    const frame = decodePng(readFileSync(join(out, list.files[0]!)));
    expect([frame.width, frame.height]).toEqual([48, 64]);
    expect(list.frameSize).toEqual([48, 64]);
  });

  it("output.sequence: フレーム数を減らして描き直すと、古い番号のファイルは消える", () => {
    const graph = JSON.parse(readFileSync(join(root, "examples/pixel-fire.fx.json"), "utf8")) as { canvas: { frames: number } };
    graph.canvas.frames = 4;
    const file = join(temp, "pixel-fire.fx.json");
    writeFileSync(file, JSON.stringify(graph));
    expect(runCli("render", file, "--out", out).status).toBe(0);
    expect(readdirSync(join(out, "pixel-fire.frames")).sort()).toEqual(["pixel-fire_001.png", "pixel-fire_002.png", "pixel-fire_003.png", "pixel-fire_004.png"]);
  });

  it("output.gif: GIF89a で、大きさは scale 倍", () => {
    const gif = readFileSync(join(out, "pixel-fire.gif"));
    expect(gif.toString("latin1", 0, 6)).toBe("GIF89a");
    expect([gif.readUInt16LE(6), gif.readUInt16LE(8)]).toEqual([48 * 4, 64 * 4]);
    expect(stdout).toContain("pixel-fire.gif");
  });
});
