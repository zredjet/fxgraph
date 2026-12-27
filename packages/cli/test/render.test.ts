// 描画のテスト（SPEC 13 章）。CLI と同じ経路（ビルド済みの CLI、ヘッドレス Chromium）で実行する。
//
// 基準画像を作り直すには: UPDATE_EXPECTED=1 pnpm test

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { diffImages, root, runCli, runCliIn, startCliIn, type RunningCli } from "./helpers";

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
    // 途中のノードは、最後のフレームまで絵が残っていて当たり前なので、W_ENDS_VISIBLE は出さない。端で切れていることは出す。
    expect(result.stdout).not.toContain("W_ENDS_VISIBLE");
    expect(result.stdout).toContain("warning W_CLIPPED");
  });

  it("--node には、部品を使っているノードの ID も、部品の中のノード（展開した後の ID）も書ける（SPEC 2.6）", () => {
    const out = join(temp, "parts-node");
    const result = runCli("render", "examples/parts.fx.json", "--out", out, "--node", "orbB", "--node", "orbB.halo");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(listFiles(out)).toEqual([
      "parts.node.orbB.contact.light.png",
      "parts.node.orbB.contact.png",
      "parts.node.orbB.halo.contact.light.png",
      "parts.node.orbB.halo.contact.png",
    ]);
    expect(result.stdout).toContain('のノード "orbB"（part.orb）の出力');
    expect(result.stdout).toContain('のノード "orbB.halo"（shape.ring）の出力');
    // ない ID には、部品を使っているノードの ID も、候補に出す。
    const missing = runCli("render", "examples/parts.fx.json", "--out", out, "--node", "orbD");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("orbA.ball");
    expect(missing.stderr).toContain("orbA、orbB、orbC です。");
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

describe("色の式（SPEC 3.6）", () => {
  // 画面いっぱいの長方形を、色の式の色で塗る。中央の画素が、式の結果の色になる。
  const graph = {
    version: 1,
    canvas: { size: [16, 16], frames: 2 },
    params: { color: "#ff8000" },
    nodes: {
      area: { type: "shape.rect", width: 1, height: 1, softness: 0 },
      // フレーム 0（t = 0）は darken($color, 0.5) そのまま。フレーム 1（t = 1）は、それを白へ半分寄せた色。
      paint: { type: "color.fill", in: "area", color: "lighten(darken($color, 0.5), t * 0.5)" },
      out: { type: "output.spritesheet", in: "paint" },
    },
  };
  const file = join(temp, "color-expr.fx.json");
  const centerOf = (image: { width: number; data: Uint8Array }, x: number, y: number): number[] => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
  const near = (actual: number[], expected: number[]): void => {
    actual.forEach((value, i) => expect(Math.abs(value - expected[i]!), `成分 ${i}: ${actual.join(",")}`).toBeLessThanOrEqual(1));
  };

  it("式の結果の色で描く。時間を使う色の式は、フレームごとに変わる", () => {
    writeFileSync(file, JSON.stringify(graph));
    const out = join(temp, "color-expr-out");
    const result = runCli("render", file, "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const sheet = decodePng(readFileSync(join(out, "color-expr.sheet.png")));
    // sRGB の値のまま計算する。#ff8000 を黒へ半分寄せると (127.5, 64, 0)。
    near(centerOf(sheet, 8, 8), [128, 64, 0, 255]);
    // フレーム 1 は、白へ半分寄せるので (191, 160, 128)。
    near(centerOf(sheet, 16 + 8, 8), [191, 160, 128, 255]);
  });

  it("--set で色の params を変えると、式で作った色も追従する", () => {
    const out = join(temp, "color-expr-set");
    const result = runCli("render", file, "--out", out, "--set", "color=#0080ff", "--scale", "1", "--bg", "#000000");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    // コンタクトシートは、外周に 4px の余白がある。1 コマ目の中央。
    const contact = decodePng(readFileSync(join(out, "color-expr.set.contact.png")));
    near(centerOf(contact, 4 + 8, 4 + 8), [0, 64, 128, 255]);
  });
});

describe("色の式の hue、saturate と、ノードの color.hsv（SPEC 3.6）", () => {
  it("同じ色に、同じ角度と倍率を使うと、同じ結果になる", () => {
    // 左半分は、色の式で作った色で塗る。右半分は、元の色で塗ってから color.hsv に通す。
    // フレームごとに、色相を 40 度ずつ回し、彩度の倍率を 0 から 2 まで 0.25 ずつ上げる。
    const graph = {
      version: 1,
      canvas: { size: [16, 8], frames: 9 },
      params: { color: "#3fa8d8" },
      nodes: {
        left: { type: "shape.rect", center: [0.25, 0.5], width: 1, height: 1, softness: 0 },
        right: { type: "shape.rect", center: [0.75, 0.5], width: 1, height: 1, softness: 0 },
        byExpr: { type: "color.fill", in: "left", color: "saturate(hue($color, frame * 40), frame * 0.25)" },
        plain: { type: "color.fill", in: "right", color: "$color" },
        byNode: { type: "color.hsv", in: "plain", hue: "frame * 40", saturation: "frame * 0.25" },
        both: { type: "composite.layers", in1: "byExpr", in2: "byNode" },
        out: { type: "output.spritesheet", in: "both" },
      },
    };
    const file = join(temp, "hue-saturate.fx.json");
    writeFileSync(file, JSON.stringify(graph));
    const out = join(temp, "hue-saturate-out");
    const result = runCli("render", file, "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const sheet = decodePng(readFileSync(join(out, "hue-saturate.sheet.png")));
    const meta = JSON.parse(readFileSync(join(out, "hue-saturate.sheet.json"), "utf8")) as SheetMeta;
    const pixel = (x: number, y: number): number[] => [...sheet.data.subarray((y * sheet.width + x) * 4, (y * sheet.width + x) * 4 + 4)];
    const colors = meta.rects.map(([x, y]) => ({ expr: pixel(x + 4, y + 4), node: pixel(x + 12, y + 4) }));
    // 式は倍精度、ノードは GPU の単精度で計算する。8 ビットにして、1 階調までの差を許す。
    colors.forEach(({ expr, node }, frame) => {
      expr.forEach((value, i) => expect(Math.abs(value - node[i]!), `フレーム ${frame} の成分 ${i}: 式 ${expr.join(",")}、ノード ${node.join(",")}`).toBeLessThanOrEqual(1));
    });
    // フレーム 0 は彩度 0 なので灰色（明度は元の色の最大値 0xd8）。フレーム 4 は倍率 1 で、色相だけが 160 度回る。
    expect(colors[0]!.expr).toEqual([0xd8, 0xd8, 0xd8, 255]);
    expect(colors[4]!.expr).not.toEqual(colors[0]!.expr);
    expect(Math.max(...colors[4]!.expr.slice(0, 3))).toBe(0xd8);
    // フレームごとに、違う色になっている。
    expect(new Set(colors.map(({ expr }) => expr.join(","))).size).toBe(9);
  });
});

describe("particle.emit（SPEC 8.4）", () => {
  interface Stats {
    frames: { coverage: number; bbox: [number, number, number, number] | null }[];
    loopSeam?: { seam: number; typical: number };
    warnings: { code: string }[];
  }

  /** 粒だけのグラフ。小さな円を、足元の横長の範囲から、真上へ出す。9 フレームなので、loop: false なら t は 1/8 刻み。 */
  function render(name: string, loop: boolean, emit: Record<string, unknown> = {}): { stats: Stats; sheet: Buffer } {
    const graph = {
      version: 1,
      canvas: { size: [64, 64], frames: 9, loop },
      nodes: {
        dot: { type: "shape.circle", radius: 0.06, softness: 0 },
        emit: { type: "particle.emit", in: "dot", count: 8, origin: [0.5, 0.85], area: [0.6, 0], spread: 0, distance: 0.6, life: 0.5, stagger: 1, fadeIn: 0, fadeOut: 0, seed: 5, ...emit },
        out: { type: "output.spritesheet", in: "emit" },
      },
    };
    const file = join(temp, `${name}.fx.json`);
    writeFileSync(file, JSON.stringify(graph));
    const out = join(temp, `${name}-out`);
    const result = runCli("render", file, "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return { stats: JSON.parse(readFileSync(join(out, `${name}.stats.json`), "utf8")) as Stats, sheet: readFileSync(join(out, `${name}.sheet.png`)) };
  }

  it("loop: false なら、最初の粒は t = 0 で出て、最後の粒も t = 1 までに消える（最終フレームだけが空）", () => {
    const { stats } = render("emit-once", false);
    const visible = stats.frames.map((frame) => frame.coverage > 0);
    expect(visible).toEqual([true, true, true, true, true, true, true, true, false]);
  });

  it("stagger が 0 なら、全部が t = 0 で出て、life の長さだけ見えている。絵は、粒の位置へ動く", () => {
    const { stats } = render("emit-together", false, { stagger: 0 });
    // life が 0.5 なので、t = 0〜0.375（フレーム 0〜3）で見え、t = 0.5（フレーム 4）からは消えている。
    expect(stats.frames.map((frame) => frame.coverage > 0)).toEqual([true, true, true, true, false, false, false, false, false]);
    // 真上（direction −90、spread 0）へ昇るので、絵の上端は、フレームごとに上がる。
    const tops = stats.frames.slice(0, 4).map((frame) => frame.bbox![1]);
    expect(tops[0]!).toBeGreaterThan(tops[1]!);
    expect(tops[1]!).toBeGreaterThan(tops[2]!);
    expect(tops[2]!).toBeGreaterThan(tops[3]!);
  });

  it("loop: true なら、どのフレームにも粒があり、継ぎ目がつながる", () => {
    const { stats } = render("emit-loop", true);
    expect(stats.frames.every((frame) => frame.coverage > 0)).toBe(true);
    // 白い円のままなので W_BLOWN_OUT は出る。継ぎ目の警告が出ないことを確かめる。
    expect(stats.warnings.map((warning) => warning.code)).not.toContain("W_LOOP_SEAM");
    expect(stats.loopSeam!.seam).toBeLessThan(stats.loopSeam!.typical * 2);
  });

  it("start: loop: false なら、その時刻より前は何も出ない。stagger が 0 なら、その時刻に一斉に出る", () => {
    // t = 0.5（フレーム 4）に一斉に出て、life 0.375 の間（フレーム 4〜6）見えている。
    const { stats } = render("emit-start", false, { start: 0.5, stagger: 0, life: 0.375 });
    expect(stats.frames.map((frame) => frame.coverage > 0)).toEqual([false, false, false, false, true, true, true, false, false]);
    // 出た瞬間（フレーム 4）は、どの粒も出る位置（足元の横一列）にある。その後、上へ昇る。
    const tops = stats.frames.slice(4, 7).map((frame) => frame.bbox![1]);
    expect(tops[0]!).toBeGreaterThan(tops[1]!);
    expect(tops[1]!).toBeGreaterThan(tops[2]!);
  });

  it("start: stagger の幅は、残りの時間（start〜1 − life）に対して決まる", () => {
    // start 0.25、life 0.5 なので、出る時刻は 0.25〜0.5。最初の粒が t = 0.25（フレーム 2）に出て、最後の粒は t = 1 の手前で消える。
    const { stats } = render("emit-start-stagger", false, { start: 0.25, stagger: 1, life: 0.5 });
    expect(stats.frames.map((frame) => frame.coverage > 0)).toEqual([false, false, true, true, true, true, true, true, false]);
  });

  it("start + life が 1 を超えるときは、life を 1 − start に縮める。エラーにせず、最終フレームは空になる", () => {
    // life 1 は 0.5 に縮む。stagger 1 でも、出せる時間が残らないので、全部が t = 0.5 に出る。
    const long = render("emit-start-long", false, { start: 0.5, stagger: 1, life: 1 });
    expect(long.stats.frames.map((frame) => frame.coverage > 0)).toEqual([false, false, false, false, true, true, true, true, false]);
    // life を、縮めた後の値（0.5）で書いたものと、同じ絵になる。
    expect(render("emit-start-fit", false, { start: 0.5, stagger: 0, life: 0.5 }).sheet.equals(long.sheet)).toBe(true);
    // start が 1 なら、何も出ない。
    expect(render("emit-start-end", false, { start: 1 }).stats.frames.every((frame) => frame.coverage === 0)).toBe(true);
  });

  it("start: loop: true なら、出る時刻の全体が、その分だけ後ろへずれる（継ぎ目はつながったまま）", () => {
    const base = render("emit-loop-base", true).stats;
    // 9 フレームなので、1/3 周は 3 フレーム分。フレーム f の絵は、start が 0 のときのフレーム f − 3 と同じになる。
    const shifted = render("emit-loop-shifted", true, { start: "1 / 3" }).stats;
    shifted.frames.forEach((frame, index) => {
      const same = base.frames[(index + 6) % 9]!;
      // 時刻の引き算の丸めが違うので、バイト単位では一致しない。画素数と、絵を囲む矩形（1px まで）で比べる。
      expect(Math.abs(frame.coverage - same.coverage), `フレーム ${index}`).toBeLessThan(0.002);
      frame.bbox!.forEach((value, i) => expect(Math.abs(value - same.bbox![i]!), `フレーム ${index} の bbox`).toBeLessThanOrEqual(1));
    });
    expect(shifted.warnings.map((warning) => warning.code)).not.toContain("W_LOOP_SEAM");
  });

  it("同じ seed なら同じ絵、seed を変えると別の絵", () => {
    const first = render("emit-seed-a", false);
    expect(render("emit-seed-b", false).sheet.equals(first.sheet)).toBe(true);
    expect(render("emit-seed-c", false, { seed: 6 }).sheet.equals(first.sheet)).toBe(false);
  });

  it("examples の例は、loop: false なら最終フレームが空、loop: true なら継ぎ目がつながる", () => {
    const stats = (name: string): Stats => JSON.parse(readFileSync(join(temp, `${name}-1/${name}.stats.json`), "utf8")) as Stats;
    for (const name of ["emit-rise", "emit-burst"]) {
      const { frames } = stats(name);
      expect(frames[frames.length - 1]!.coverage, name).toBe(0);
      expect(frames[frames.length - 2]!.coverage, name).toBeGreaterThan(0);
    }
    const bubbles = stats("emit-bubbles");
    expect(bubbles.warnings).toEqual([]);
    expect(bubbles.loopSeam!.seam).toBeLessThan(bubbles.loopSeam!.typical * 2);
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

describe("ゲームへの書き出し（--export。SPEC 14.6）", () => {
  const out = join(temp, "export-out");
  const game = join(temp, "game");
  const assets = join(game, "assets", "fx");
  const sheetPng = (): Buffer => readFileSync(join(out, "pixel-fire.sheet.png"));
  const meta = (): SheetMeta => JSON.parse(readFileSync(join(out, "pixel-fire.sheet.json"), "utf8")) as SheetMeta;
  const render = (...args: string[]): ReturnType<typeof runCli> => runCli("render", "examples/pixel-fire.fx.json", "--out", out, ...args);

  beforeAll(() => {
    mkdirSync(game, { recursive: true });
    writeFileSync(join(game, "project.godot"), "");
  });

  it("texturepacker: 絵と JSON の 2 つだけを置く。絵は、出力ノードのシートと同じ。位置は、sheet.json と同じ", () => {
    const dir = join(temp, "export-web");
    const result = render("--export", dir, "--format", "texturepacker");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    // 確認用の画像、統計、GIF、連番は置かない。
    expect(listFiles(dir)).toEqual(["pixel-fire.json", "pixel-fire.png"]);
    expect(readFileSync(join(dir, "pixel-fire.png")).equals(sheetPng())).toBe(true);
    const atlas = JSON.parse(readFileSync(join(dir, "pixel-fire.json"), "utf8")) as {
      frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
      animations: Record<string, string[]>;
      meta: { image: string; size: { w: number; h: number }; fps: number; loop: boolean };
    };
    const { rects, size } = meta();
    expect(Object.values(atlas.frames).map(({ frame }) => [frame.x, frame.y, frame.w, frame.h])).toEqual(rects);
    expect(atlas.animations["pixel-fire"]).toEqual(Object.keys(atlas.frames));
    expect(atlas.meta).toMatchObject({ image: "pixel-fire.png", size: { w: size[0], h: size[1] }, fps: 10, loop: true });
    expect(result.stdout).toContain("ゲーム用（texturepacker）");
    // --out の出力は、今までどおり全部出る。
    expect(existsSync(join(out, "pixel-fire.contact.png"))).toBe(true);
  });

  it("godot: 絵と SpriteFrames を置く。絵は、プロジェクトのフォルダからの res:// のパスで参照する", () => {
    const result = render("--export", assets, "--format", "godot");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(listFiles(assets)).toEqual(["pixel-fire.png", "pixel-fire.tres"]);
    expect(readFileSync(join(assets, "pixel-fire.png")).equals(sheetPng())).toBe(true);
    const text = readFileSync(join(assets, "pixel-fire.tres"), "utf8");
    expect(text).toContain('path="res://assets/fx/pixel-fire.png"');
    const regions = [...text.matchAll(/region = Rect2\((\d+), (\d+), (\d+), (\d+)\)/g)].map((match) => match.slice(1).map(Number));
    expect(regions).toEqual(meta().rects);
    expect(text).toContain('"loop": 1,');
    expect(text).toContain('"speed": 10.0');
  });

  it("--format を省くと sheet。出力ノードの成果物と同じ 2 つを置く", () => {
    const dir = join(temp, "export-sheet");
    expect(render("--export", dir).status).toBe(0);
    expect(listFiles(dir)).toEqual(["pixel-fire.sheet.json", "pixel-fire.sheet.png"]);
    for (const file of listFiles(dir)) expect(readFileSync(join(dir, file)).equals(readFileSync(join(out, file))), file).toBe(true);
  });

  it("2 回書き出して、バイト単位で一致する", () => {
    const before = listFiles(assets).map((file) => readFileSync(join(assets, file)));
    expect(render("--export", assets, "--format", "godot").status).toBe(0);
    listFiles(assets).forEach((file, index) => expect(readFileSync(join(assets, file)).equals(before[index]!), file).toBe(true));
  });

  it("引数の誤りは終了コード 1。描画しない", () => {
    const alone = render("--format", "godot");
    expect(alone.status).toBe(1);
    expect(alone.stderr).toContain("E_ARGS --format");
    const unknown = render("--export", join(temp, "export-none"), "--format", "gogot");
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("sheet、texturepacker、godot");
    expect(unknown.stderr).toContain("--format godot と書く。");
    const confirming = render("--export", join(temp, "export-none"), "--node", "tint");
    expect(confirming.status).toBe(1);
    expect(confirming.stderr).toContain("E_ARGS --export");
    expect(existsSync(join(temp, "export-none"))).toBe(false);
  });

  it("godot: 書き出し先が Godot のプロジェクトの中になければ E_EXPORT", () => {
    const dir = join(temp, "export-outside");
    const result = render("--export", dir, "--format", "godot");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("E_EXPORT --export");
    expect(result.stderr).toContain("project.godot");
    expect(existsSync(dir)).toBe(false);
  });

  it("output.spritesheet のないグラフは E_EXPORT。検証エラーのあるグラフは、何も書き出さない", () => {
    const graph = JSON.parse(readFileSync(join(root, "examples/pixel-fire.fx.json"), "utf8")) as { nodes: Record<string, { type: string; in?: string }> };
    delete graph.nodes.sheet;
    const noSheet = join(temp, "no-sheet.fx.json");
    writeFileSync(noSheet, JSON.stringify(graph));
    const dir = join(temp, "export-no-sheet");
    const missing = runCli("render", noSheet, "--out", join(temp, "no-sheet-out"), "--export", dir);
    expect(missing.status).toBe(1);
    // 場所は、グラフファイル。複数のグラフを描くときに、どのグラフかが分かる。
    expect(missing.stderr).toContain(`E_EXPORT ${noSheet}`);

    graph.nodes.frames!.in = "nowhere";
    const broken = join(temp, "broken.fx.json");
    writeFileSync(broken, JSON.stringify(graph));
    expect(runCli("render", broken, "--out", join(temp, "broken-out"), "--export", dir).status).toBe(1);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("複数のグラフ、フォルダ（SPEC 10.2）", () => {
  const work = join(temp, "multi");
  const example = (name: string): string => join(root, "examples", `${name}.fx.json`);

  beforeAll(() => {
    mkdirSync(join(work, "fx"), { recursive: true });
    copyFileSync(example("shockwave"), join(work, "fx", "shockwave.fx.json"));
    copyFileSync(example("pixel-fire"), join(work, "fx", "pixel-fire.fx.json"));
  });

  it("フォルダを指定すると、直下のグラフを全部描く。出力先は out/<名前>/。絵は、1 つずつ描いたときと同じ", () => {
    const result = runCliIn(work, "render", "fx", "--export", "assets", "--format", "texturepacker");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("2 個のグラフのうち、2 個を描きました。");
    // ブラウザは、1 回だけ起動する。
    expect(result.stdout.match(/ブラウザの起動/g)).toHaveLength(1);
    expect(result.stdout).toContain("ブラウザは起動済み");
    expect(listFiles(join(work, "assets"))).toEqual(["pixel-fire.json", "pixel-fire.png", "shockwave.json", "shockwave.png"]);
    const single = join(temp, "multi-single");
    for (const name of ["shockwave", "pixel-fire"]) {
      expect(runCli("render", example(name), "--out", join(single, name)).status).toBe(0);
      for (const file of [`${name}.sheet.png`, `${name}.sheet.json`, `${name}.contact.png`, `${name}.stats.json`]) {
        expect(readFileSync(join(work, "out", name, file)).equals(readFileSync(join(single, name, file))), file).toBe(true);
      }
    }
  });

  it("ファイルを並べても描ける。1 つが失敗しても、残りを描く。終了コードは 1", () => {
    writeFileSync(join(work, "broken.fx.json"), "{ broken");
    rmSync(join(work, "out"), { recursive: true, force: true });
    const result = runCliIn(work, "render", "broken.fx.json", "fx/shockwave.fx.json", "nowhere.fx.json");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ng broken.fx.json");
    expect(result.stderr).toContain("E_FILE nowhere.fx.json");
    expect(result.stdout).toContain("3 個のグラフのうち、1 個を描きました（2 個は、エラー）。");
    expect(existsSync(join(work, "out", "shockwave", "shockwave.sheet.png"))).toBe(true);
  });

  it("--out、--node、--set は、グラフが 1 つのときだけ。同じ名前のグラフ、グラフのないフォルダは、エラー", () => {
    const out = runCliIn(work, "render", "fx", "--out", "elsewhere");
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("E_ARGS --out");
    const node = runCliIn(work, "render", "fx/shockwave.fx.json", "fx/pixel-fire.fx.json", "--node", "ring");
    expect(node.status).toBe(1);
    expect(node.stderr).toContain("E_ARGS --node");
    mkdirSync(join(work, "other"), { recursive: true });
    copyFileSync(example("shockwave"), join(work, "other", "shockwave.fx.json"));
    const same = runCliIn(work, "render", "fx", "other");
    expect(same.status).toBe(1);
    expect(same.stderr).toContain("出力するファイルの名前（shockwave）が同じになるものが、2 つあります");
    mkdirSync(join(work, "empty"), { recursive: true });
    const empty = runCliIn(work, "render", "empty");
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("グラフファイル（*.fx.json）がありません");
    expect(existsSync(join(work, "elsewhere"))).toBe(false);
  });
});

describe("見張って、描き直す（--watch。SPEC 14.6）", () => {
  const work = join(temp, "watch");
  const graph = join(work, "fx", "shockwave.fx.json");
  const sprite = join(work, "fx", "sprite-recolor.fx.json");
  const atlas = (): { meta: { fps: number } } => JSON.parse(readFileSync(join(work, "assets", "shockwave.json"), "utf8")) as { meta: { fps: number } };
  const count = (output: string, pattern: RegExp): number => output.match(pattern)?.length ?? 0;
  let running: RunningCli | null = null;

  beforeAll(() => {
    mkdirSync(join(work, "fx", "assets"), { recursive: true });
    copyFileSync(join(root, "examples", "shockwave.fx.json"), graph);
    copyFileSync(join(root, "examples", "sprite-recolor.fx.json"), sprite);
    copyFileSync(join(root, "examples", "assets", "slime.png"), join(work, "fx", "assets", "slime.png"));
  });
  afterAll(async () => {
    await running?.stop("SIGKILL");
  });

  it("最初に全部を描く。グラフ、読み込む画像が変わると、そのグラフだけを描き直す。壊れたグラフでは、前の書き出しを残す。Ctrl+C で、終了コード 0", async () => {
    running = startCliIn(work, "render", "fx", "--watch", "--export", "assets", "--format", "texturepacker");
    const cli = running;
    await cli.waitFor((output) => count(output, / rendered /g) === 2);
    expect(cli.output()).toContain("見張っています: fx。");
    expect(atlas().meta.fps).toBe(24);
    expect(listFiles(join(work, "assets"))).toEqual(["shockwave.json", "shockwave.png", "sprite-recolor.json", "sprite-recolor.png"]);

    // グラフを書き換える（エディタが書き戻したときと同じ）。そのグラフだけを描き直す。
    const text = readFileSync(graph, "utf8");
    expect(text).toContain('"fps": 24');
    writeFileSync(graph, text.replace('"fps": 24', '"fps": 12'));
    await cli.waitFor((output) => count(output, / rendered fx\/shockwave\.fx\.json /g) === 2);
    expect(atlas().meta.fps).toBe(12);
    expect(count(cli.output(), / rendered fx\/sprite-recolor\.fx\.json /g)).toBe(1);

    // 読み込む画像を書き換える。その画像を読むグラフを描き直す。
    const before = readFileSync(join(work, "assets", "sprite-recolor.png"));
    copyFileSync(join(root, "examples", "assets", "slime-bounce.png"), join(work, "fx", "assets", "slime.png"));
    await cli.waitFor((output) => count(output, / (rendered|ng) fx\/sprite-recolor\.fx\.json/g) === 2);
    expect(count(cli.output(), / rendered fx\/shockwave\.fx\.json /g)).toBe(2);
    copyFileSync(join(root, "examples", "assets", "slime.png"), join(work, "fx", "assets", "slime.png"));
    await cli.waitFor((output) => count(output, / (rendered|ng) fx\/sprite-recolor\.fx\.json/g) === 3);
    expect(readFileSync(join(work, "assets", "sprite-recolor.png")).equals(before)).toBe(true);

    // 壊れたグラフ。エラーを出して、前に書き出したファイルを残す。見張りは続く。
    writeFileSync(graph, "{ broken");
    await cli.waitFor((output) => output.includes("ng fx/shockwave.fx.json"));
    expect(cli.output()).toContain("前に書き出したファイルは、そのままです。");
    expect(atlas().meta.fps).toBe(12);
    writeFileSync(graph, text);
    await cli.waitFor((output) => count(output, / rendered fx\/shockwave\.fx\.json /g) === 3);
    expect(atlas().meta.fps).toBe(24);

    // 足したグラフも描く。消したグラフは、書き出したファイルを残す。
    copyFileSync(join(root, "examples", "pixel-fire.fx.json"), join(work, "fx", "pixel-fire.fx.json"));
    await cli.waitFor((output) => output.includes(" rendered fx/pixel-fire.fx.json "));
    rmSync(join(work, "fx", "pixel-fire.fx.json"));
    await cli.waitFor((output) => output.includes("fx/pixel-fire.fx.json がなくなりました。"));
    expect(existsSync(join(work, "assets", "pixel-fire.png"))).toBe(true);

    expect(await cli.stop("SIGINT")).toBe(0);
    running = null;
    expect(cli.output()).toContain("見張りを終わります。");
  });

  it("--node、--set とは、一緒に使えない", () => {
    const result = runCliIn(work, "render", "fx/shockwave.fx.json", "--watch", "--set", "power=2");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("E_ARGS --set");
  });
});

describe("画像ごとに描く（--image。SPEC 14.6「一括適用」）", () => {
  const work = join(temp, "batch");
  const graph = join(work, "fx", "sprite-recolor.fx.json");
  const meta = (name: string): SheetMeta => JSON.parse(readFileSync(join(work, "out", name, `${name}.sheet.json`), "utf8")) as SheetMeta;
  let running: RunningCli | null = null;

  beforeAll(() => {
    mkdirSync(join(work, "fx", "assets"), { recursive: true });
    mkdirSync(join(work, "sprites"), { recursive: true });
    copyFileSync(join(root, "examples", "sprite-recolor.fx.json"), graph);
    copyFileSync(join(root, "examples", "shockwave.fx.json"), join(work, "fx", "shockwave.fx.json"));
    copyFileSync(join(root, "examples", "assets", "slime.png"), join(work, "fx", "assets", "slime.png"));
    // 16×16（グラフに書いてある画像と同じ絵）と、64×16。
    copyFileSync(join(root, "examples", "assets", "slime.png"), join(work, "sprites", "slime.png"));
    copyFileSync(join(root, "examples", "assets", "slime-bounce.png"), join(work, "sprites", "wide.png"));
  });
  afterAll(async () => {
    await running?.stop("SIGKILL");
  });

  it("フォルダの PNG ごとに、1 つのグラフを描く。名前は <画像>-<グラフ>。キャンバスは、画像の大きさの差だけ変わる。グラフファイルは変えない", () => {
    const before = readFileSync(graph);
    const result = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "sprites", "--export", "assets", "--format", "texturepacker");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("2 枚の画像のうち、2 枚を描きました。");
    expect(result.stdout).toContain("rendered fx/sprite-recolor.fx.json（画像 sprites/wide.png）");
    expect(listFiles(join(work, "assets"))).toEqual(["slime-sprite-recolor.json", "slime-sprite-recolor.png", "wide-sprite-recolor.json", "wide-sprite-recolor.png"]);
    // グラフのキャンバスは 18×18 で、画像は 16×16（上下左右に 1px の余白）。出力は 4 倍。
    expect(meta("slime-sprite-recolor")).toMatchObject({ frameSize: [72, 72], frames: 4, source: "sprite-recolor.fx.json" });
    // 64×16 の画像では、キャンバスが 66×18 になる。余白は 1px のまま。
    expect(meta("wide-sprite-recolor")).toMatchObject({ frameSize: [264, 72], frames: 4 });
    expect(readFileSync(graph).equals(before)).toBe(true);

    // 同じ絵の画像なら、グラフをそのまま描いたときと、同じ絵になる。
    expect(runCliIn(work, "render", "fx/sprite-recolor.fx.json").status).toBe(0);
    const plain = readFileSync(join(work, "out", "sprite-recolor", "sprite-recolor.sheet.png"));
    expect(readFileSync(join(work, "out", "slime-sprite-recolor", "slime-sprite-recolor.sheet.png")).equals(plain)).toBe(true);
    // 余白は透明、絵は余白の内側。
    const wide = decodePng(readFileSync(join(work, "out", "wide-sprite-recolor", "wide-sprite-recolor.sheet.png")));
    expect([wide.width, wide.height]).toEqual([264 * 4, 72]);
    expect([...wide.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  });

  it("PNG を 1 つずつ並べても描ける。読めない画像は、その 1 枚だけが失敗する", () => {
    writeFileSync(join(work, "sprites", "broken.png"), "not a png");
    const result = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "sprites/broken.png", "--image", "sprites/wide.png");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("E_IMAGE");
    expect(result.stdout).toContain("2 枚の画像のうち、1 枚を描きました（1 枚は、エラー）。");
    rmSync(join(work, "sprites", "broken.png"));
  });

  it("引数の誤りは終了コード 1", () => {
    const twoGraphs = runCliIn(work, "render", "fx", "--image", "sprites");
    expect(twoGraphs.status).toBe(1);
    expect(twoGraphs.stderr).toContain("E_ARGS --image");
    const noLoader = runCliIn(work, "render", "fx/shockwave.fx.json", "--image", "sprites");
    expect(noLoader.status).toBe(1);
    expect(noLoader.stderr).toContain("image.load のノードがありません");
    const noNode = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "sprites", "--image-node", "sprit");
    expect(noNode.status).toBe(1);
    expect(noNode.stderr).toContain("E_ARGS --image-node");
    expect(noNode.stderr).toContain("--image-node sprite と書く。");
    const alone = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image-node", "sprite");
    expect(alone.status).toBe(1);
    expect(alone.stderr).toContain("--image-node は、--image と一緒に使います。");
    const withSet = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "sprites", "--set", "step=45");
    expect(withSet.status).toBe(1);
    expect(withSet.stderr).toContain("E_ARGS --set");
    mkdirSync(join(work, "none"), { recursive: true });
    const empty = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "none");
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("PNG がありません");
  });

  it("--image-node で、差し替えるノードを選べる", () => {
    const result = runCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "sprites/wide.png", "--image-node", "sprite");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(meta("wide-sprite-recolor").frameSize).toEqual([264, 72]);
  });

  it("--watch と一緒に使える。足した画像を描き、グラフが変わると、全部の画像を描き直す", async () => {
    running = startCliIn(work, "render", "fx/sprite-recolor.fx.json", "--image", "sprites", "--watch");
    const cli = running;
    const count = (pattern: RegExp): number => cli.output().match(pattern)?.length ?? 0;
    await cli.waitFor(() => count(/ rendered /g) === 2);
    copyFileSync(join(root, "examples", "assets", "slime.png"), join(work, "sprites", "extra.png"));
    await cli.waitFor((output) => output.includes("（画像 sprites/extra.png）"));
    expect(count(/ rendered /g)).toBe(3);
    const text = readFileSync(graph, "utf8");
    writeFileSync(graph, text.replace('"fps": 4', '"fps": 8'));
    await cli.waitFor(() => count(/ rendered /g) === 6);
    expect(meta("extra-sprite-recolor").fps).toBe(8);
    writeFileSync(graph, text);
    await cli.waitFor(() => count(/ rendered /g) === 9);
    rmSync(join(work, "sprites", "extra.png"));
    await cli.waitFor((output) => output.includes("（画像 sprites/extra.png） がなくなりました。"));
    expect(await cli.stop("SIGINT")).toBe(0);
    running = null;
  });
});

describe("Wave 2 の図形とゆがみ（shape.bolt、distort.swirl、shape.polygon の jitter）", () => {
  function renderGraph(name: string, graph: Record<string, unknown>) {
    const file = join(temp, `${name}.fx.json`);
    const out = join(temp, name);
    writeFileSync(file, JSON.stringify(graph));
    const result = runCli("render", file, "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return decodePng(readFileSync(join(out, `${name}.sheet.png`)));
  }

  function alphaAt(img: { width: number; data: Uint8Array }, x: number, y: number): number {
    return img.data[(y * img.width + x) * 4 + 3]!;
  }

  it("shape.bolt: 始点と終点が動かず、jag で折れ曲がり、evolve で形が変わる", () => {
    const straight = renderGraph("bolt-straight", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        b: { type: "shape.bolt", start: [0.5, 0.1], end: [0.5, 0.9], segments: 6, jag: 0, width: 0.08, softness: 0, seed: 3 },
        out: { type: "output.spritesheet", in: "b" },
      },
    });
    const jagged = renderGraph("bolt-jagged", {
      version: 1,
      canvas: { size: [64, 64], frames: 2 },
      nodes: {
        b: { type: "shape.bolt", start: [0.5, 0.1], end: [0.5, 0.9], segments: 6, jag: 0.2, width: 0.08, softness: 0, evolve: "frame", seed: 3 },
        out: { type: "output.spritesheet", in: "b" },
      },
    });
    // 始点（32, 6）と終点（32, 58）はどちらも不透明。
    expect(alphaAt(straight, 32, 6)).toBe(255);
    expect(alphaAt(straight, 32, 58)).toBe(255);
    expect(alphaAt(jagged, 32, 6)).toBe(255);
    expect(alphaAt(jagged, 32, 58)).toBe(255);
    // jag > 0 なら中心線から外れた画素に絵があり、evolve が変わると 2 コマ目の形も変わる。
    let offAxis = 0;
    let diff = 0;
    for (let y = 12; y < 52; y++) {
      for (let x = 0; x < 64; x++) {
        if (Math.abs(x - 32) > 6 && alphaAt(jagged, x, y) > 128) offAxis++;
        if (alphaAt(jagged, x, y) !== alphaAt(jagged, 64 + x, y)) diff++;
      }
    }
    expect(offAxis).toBeGreaterThan(20);
    expect(diff).toBeGreaterThan(40);
  });

  it("distort.swirl: 中心付近を時計回りにねじり、radius の外は変えない", () => {
    const plain = renderGraph("swirl-plain", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        line: { type: "shape.line", start: [0.5, 0.05], end: [0.5, 0.5], width: 0.08, softness: 0 },
        s: { type: "distort.swirl", in: "line", center: [0.5, 0.5], radius: 0.35, angle: 0 },
        out: { type: "output.spritesheet", in: "s" },
      },
    });
    const twisted = renderGraph("swirl-cw", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        line: { type: "shape.line", start: [0.5, 0.05], end: [0.5, 0.5], width: 0.08, softness: 0 },
        s: { type: "distort.swirl", in: "line", center: [0.5, 0.5], radius: 0.35, angle: 180, falloff: 1 },
        out: { type: "output.spritesheet", in: "s" },
      },
    });
    // radius の外（y = 5 は r = 0.42 > 0.35）はねじれない。
    expect(alphaAt(plain, 32, 5)).toBe(255);
    expect(alphaAt(twisted, 32, 5)).toBe(255);
    // 中心から右（r = 0.175、角度 k = 0.5 → 90 度時計回り）へ上の線が回ってくる。
    expect(alphaAt(plain, 43, 32)).toBe(0);
    expect(alphaAt(twisted, 43, 32)).toBe(255);
  });

  it("shape.polygon の jitter: 不規則な形になり、seed を変えると別の形になる", () => {
    const a = renderGraph("poly-jitter-a", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        p: { type: "shape.polygon", radius: 0.35, sides: 6, jitter: 0.8, softness: 0, seed: 1 },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    const b = renderGraph("poly-jitter-b", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        p: { type: "shape.polygon", radius: 0.35, sides: 6, jitter: 0.8, softness: 0, seed: 2 },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    // 中心は必ず塗りつぶされている（自己交差による穴あきがない）。
    expect(alphaAt(a, 32, 32)).toBe(255);
    expect(alphaAt(b, 32, 32)).toBe(255);
    // 左右非対称になり、seed ごとに異なる形。
    let asym = 0;
    let diff = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        if (alphaAt(a, x, y) !== alphaAt(a, 63 - x, y)) asym++;
        if (alphaAt(a, x, y) !== alphaAt(b, x, y)) diff++;
      }
    }
    expect(asym).toBeGreaterThan(50);
    expect(diff).toBeGreaterThan(50);
  });

  it("shape.curve: ベジェ曲線を描き、trimEnd と taperSide が効く", () => {
    const full = renderGraph("curve-full", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        c: { type: "shape.curve", start: [0.15, 0.8], control1: [0.2, 0.1], control2: [0.8, 0.1], end: [0.85, 0.8], width: 0.1, softness: 0 },
        out: { type: "output.spritesheet", in: "c" },
      },
    });
    const trimmed = renderGraph("curve-half", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        c: { type: "shape.curve", start: [0.15, 0.8], control1: [0.2, 0.1], control2: [0.8, 0.1], end: [0.85, 0.8], width: 0.1, softness: 0, trimEnd: 0.45 },
        out: { type: "output.spritesheet", in: "c" },
      },
    });
    // 始点（10, 51）は両方不透明、終点（54, 51）は full のみ不透明、中央上（32, 18）へ湾曲している。
    expect(alphaAt(full, 10, 51)).toBe(255);
    expect(alphaAt(full, 54, 51)).toBe(255);
    expect(alphaAt(full, 32, 18)).toBe(255);
    expect(alphaAt(trimmed, 10, 51)).toBe(255);
    expect(alphaAt(trimmed, 54, 51)).toBe(0);
  });

  it("shape.line と shape.ring の taperSide: 片側だけ細くなる", () => {
    const lineEnd = renderGraph("line-taper-end", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        l: { type: "shape.line", start: [0.15, 0.5], end: [0.85, 0.5], width: 0.2, softness: 0, taper: 0.9, taperSide: "end" },
        out: { type: "output.spritesheet", in: "l" },
      },
    });
    const countCol = (img: { width: number; data: Uint8Array }, x: number) => {
      let n = 0;
      for (let y = 0; y < 64; y++) if (alphaAt(img, x, y) > 128) n++;
      return n;
    };
    // taperSide = end: 左端（始点寄り x = 14）は太く、右端（終点寄り x = 52）は細い。
    expect(countCol(lineEnd, 14)).toBeGreaterThan(countCol(lineEnd, 52) + 5);
  });

  it("distort.perspective: tiltX > 0 で上側が狭まり下側が広がる", () => {
    const tilted = renderGraph("persp-tilt", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.5, height: 0.5, softness: 0 },
        p: { type: "distort.perspective", in: "r", tiltX: 55, fov: 1.4, pivot: [0.5, 0.5] },
        out: { type: "output.spritesheet", in: "p" },
      },
    });
    const rowWidth = (y: number) => {
      let n = 0;
      for (let x = 0; x < 64; x++) if (alphaAt(tilted, x, y) > 128) n++;
      return n;
    };
    // 上の行（y = 26）より下の行（y = 38）のほうが横に広い台形になる。
    expect(rowWidth(38)).toBeGreaterThan(rowWidth(26) + 4);
  });

  it("distort.pinch と distort.wave: 膨張・収縮と正弦波ゆがみが効く", () => {
    const baseCircle = (extra: Record<string, unknown>, name: string) =>
      renderGraph(name, {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          c: { type: "shape.circle", radius: 0.2, softness: 0 },
          d: { in: "c", ...extra },
          out: { type: "output.spritesheet", in: "d" },
        },
      });
    const countAlpha = (img: { data: Uint8Array }) => {
      let n = 0;
      for (let i = 3; i < img.data.length; i += 4) if (img.data[i]! > 128) n++;
      return n;
    };
    const bulge = baseCircle({ type: "distort.pinch", radius: 0.45, strength: 0.7 }, "pinch-bulge");
    const shrink = baseCircle({ type: "distort.pinch", radius: 0.45, strength: -0.7 }, "pinch-shrink");
    expect(countAlpha(bulge)).toBeGreaterThan(countAlpha(shrink) + 200);

    const wave0 = baseCircle({ type: "distort.wave", mode: "linear", amplitude: 0, frequency: 4 }, "wave-0");
    const wave1 = baseCircle({ type: "distort.wave", mode: "linear", amplitude: 0.08, frequency: 4 }, "wave-1");
    let diff = 0;
    for (let i = 3; i < wave0.data.length; i += 4) if (wave0.data[i]! !== wave1.data[i]!) diff++;
    expect(diff).toBeGreaterThan(80);
  });

  it("filter.chromatic: 白い図形の縁で R と B が分離する", () => {
    const img = renderGraph("chromatic-test", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        c: { type: "shape.circle", radius: 0.22, softness: 0 },
        ch: { type: "filter.chromatic", in: "c", mode: "linear", amount: 0.06, angle: 0 },
        out: { type: "output.spritesheet", in: "ch" },
      },
    });
    // 左縁付近（青が左へずれる）と右縁付近（赤が右へずれる）で R/B 差が出る。
    let redDominant = 0;
    let blueDominant = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      if (img.data[i + 3]! < 128) continue;
      if (img.data[i]! > img.data[i + 2]! + 100) redDominant++;
      if (img.data[i + 2]! > img.data[i]! + 100) blueDominant++;
    }
    expect(redDominant).toBeGreaterThan(40);
    expect(blueDominant).toBeGreaterThan(40);
  });

  it("filter.shade: 光源側（左上）が明るく反対側（右下）が暗くなる", () => {
    const img = renderGraph("shade-test", {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: {
        c: { type: "shape.circle", radius: 0.35, softness: 0 },
        fill: { type: "color.fill", in: "c", color: "#909090" },
        sh: { type: "filter.shade", in: "fill", lightAngle: -135, bevelPx: 8, strength: 2.5, highlight: 0.8, shadow: 0.8, steps: 3 },
        out: { type: "output.spritesheet", in: "sh" },
      },
    });
    const luma = (x: number, y: number) => {
      const i = (y * 64 + x) * 4;
      return img.data[i]! + img.data[i + 1]! + img.data[i + 2]!;
    };
    // 左上の縁付近（19, 19）は明るく、右下の縁付近（45, 45）は暗い。
    expect(luma(19, 19)).toBeGreaterThan(luma(45, 45) + 150);
  });
});

describe("キャラ重ね（--ref）と 2 層出力（output.*.back）", () => {
  it("--ref silhouette と PNG はコンタクトシートだけを変える。成果物と統計は変わらない", () => {
    const base = join(temp, "ref-base");
    const sil = join(temp, "ref-sil");
    const png = join(temp, "ref-png");
    expect(runCli("render", "examples/wrap-aura.fx.json", "--out", base).status).toBe(0);
    const rSil = runCli("render", "examples/wrap-aura.fx.json", "--ref", "silhouette", "--out", sil);
    expect(rSil.status, rSil.stdout + rSil.stderr).toBe(0);
    expect(rSil.stdout).toContain("キャラ重ね（シルエット）");
    const rPng = runCli("render", "examples/wrap-aura.fx.json", "--ref", "examples/assets/slime.png", "--out", png);
    expect(rPng.status, rPng.stdout + rPng.stderr).toBe(0);
    expect(rPng.stdout).toContain("キャラ重ね（slime.png）");

    // 合成コンタクトシートはそれぞれ変わるが、成果物（front/back）と統計、層別コンタクトシートはバイト一致。
    expect(readFileSync(join(sil, "wrap-aura.contact.png")).equals(readFileSync(join(base, "wrap-aura.contact.png")))).toBe(false);
    expect(readFileSync(join(png, "wrap-aura.contact.png")).equals(readFileSync(join(base, "wrap-aura.contact.png")))).toBe(false);
    expect(readFileSync(join(png, "wrap-aura.contact.png")).equals(readFileSync(join(sil, "wrap-aura.contact.png")))).toBe(false);
    for (const file of ["wrap-aura-front.sheet.png", "wrap-aura-back.sheet.png", "wrap-aura.stats.json", "wrap-aura-front.contact.png", "wrap-aura-back.contact.png"]) {
      expect(readFileSync(join(sil, file)).equals(readFileSync(join(base, file))), `sil ${file}`).toBe(true);
      expect(readFileSync(join(png, file)).equals(readFileSync(join(base, file))), `png ${file}`).toBe(true);
    }

    // 存在しない画像パスは終了コード 1。
    const bad = runCli("render", "examples/shockwave.fx.json", "--ref", "examples/assets/missing.png", "--out", join(temp, "ref-missing"));
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("E_IMAGE");
    expect(existsSync(join(temp, "ref-missing"))).toBe(false);
  });

  it("2 層出力の --export は sheet / texturepacker / godot すべてで -front と -back の組を書き出す", () => {
    const out = join(temp, "dual-export-out");
    const dirSheet = join(temp, "dual-export-sheet");
    const dirTp = join(temp, "dual-export-tp");
    const godotRoot = join(temp, "dual-godot");
    const dirGodot = join(godotRoot, "assets", "fx");
    mkdirSync(godotRoot, { recursive: true });
    writeFileSync(join(godotRoot, "project.godot"), "");

    expect(runCli("render", "examples/wrap-aura.fx.json", "--out", out, "--export", dirSheet, "--format", "sheet").status).toBe(0);
    expect(listFiles(dirSheet)).toEqual(["wrap-aura-back.sheet.json", "wrap-aura-back.sheet.png", "wrap-aura-front.sheet.json", "wrap-aura-front.sheet.png"]);

    expect(runCli("render", "examples/wrap-aura.fx.json", "--out", out, "--export", dirTp, "--format", "texturepacker").status).toBe(0);
    expect(listFiles(dirTp)).toEqual(["wrap-aura-back.json", "wrap-aura-back.png", "wrap-aura-front.json", "wrap-aura-front.png"]);

    const rGodot = runCli("render", "examples/wrap-aura.fx.json", "--out", out, "--export", dirGodot, "--format", "godot");
    expect(rGodot.status, rGodot.stdout + rGodot.stderr).toBe(0);
    expect(listFiles(dirGodot)).toEqual(["wrap-aura-back.png", "wrap-aura-back.tres", "wrap-aura-front.png", "wrap-aura-front.tres"]);
    expect(readFileSync(join(dirGodot, "wrap-aura-back.tres"), "utf8")).toContain('path="res://assets/fx/wrap-aura-back.png"');
    expect(readFileSync(join(dirGodot, "wrap-aura-front.tres"), "utf8")).toContain('path="res://assets/fx/wrap-aura-front.png"');
  });

  it("2 層出力の output.sequence と output.gif: sequence は front/back 別々、gif は合成 1 本を出す", () => {
    const graph = {
      version: 1,
      canvas: { size: [32, 32], frames: 3, fps: 12 },
      nodes: {
        f: { type: "shape.circle", center: [0.35, 0.5], radius: 0.2 },
        fc: { type: "color.fill", in: "f", color: "#ff3030" },
        b: { type: "shape.circle", center: [0.65, 0.5], radius: 0.2 },
        bc: { type: "color.fill", in: "b", color: "#3060ff" },
        seq: { type: "output.sequence", in: "fc", back: "bc" },
        gif: { type: "output.gif", in: "fc", back: "bc", scale: 2 },
      },
    };
    const file = join(temp, "dual-multi.fx.json");
    const out = join(temp, "dual-multi-out");
    writeFileSync(file, JSON.stringify(graph));
    const result = runCli("render", file, "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const files = listFiles(out);
    expect(files).toContain("dual-multi-front.frames.json");
    expect(files).toContain("dual-multi-back.frames.json");
    expect(files).toContain("dual-multi-front.frames/dual-multi-front_00.png");
    expect(files).toContain("dual-multi-back.frames/dual-multi-back_00.png");
    expect(files).toContain("dual-multi.gif");
    expect(readFileSync(join(out, "dual-multi.gif")).toString("latin1", 0, 6)).toBe("GIF89a");
  });
});

describe("anchor・trim・additive と --sweep（Wave 6）", () => {
  it("trim + additive + anchor の出力と各エンジン向け書き出し（sheet / texturepacker / godot）が正しく揃う", () => {
    const out = join(temp, "trim-add-out");
    const dirTp = join(temp, "trim-add-tp");
    const godotRoot = join(temp, "trim-add-godot");
    const dirGodot = join(godotRoot, "fx");
    mkdirSync(godotRoot, { recursive: true });
    writeFileSync(join(godotRoot, "project.godot"), "");

    const rTp = runCli("render", "examples/trim-additive.fx.json", "--out", out, "--export", dirTp, "--format", "texturepacker");
    expect(rTp.status, rTp.stdout + rTp.stderr).toBe(0);
    const sheetPng = decodePng(readFileSync(join(out, "trim-additive.sheet.png")));
    // additive: true なので全画素が不透明（A=255）。
    for (let i = 3; i < sheetPng.data.length; i += 4) {
      expect(sheetPng.data[i]).toBe(255);
    }
    // トリミングにより、元の 4 列×3 行（518×388）より十分小さい。
    expect(sheetPng.width * sheetPng.height).toBeLessThan(518 * 388 * 0.6);

    const tp = JSON.parse(readFileSync(join(dirTp, "trim-additive.json"), "utf8")) as {
      frames: Record<string, { trimmed: boolean; anchor: { x: number; y: number }; spriteSourceSize: { w: number; h: number }; sourceSize: { w: number; h: number } }>;
      meta: { additive: boolean };
    };
    expect(tp.meta.additive).toBe(true);
    expect(tp.frames["trim-additive_00"]!.trimmed).toBe(true);
    expect(tp.frames["trim-additive_00"]!.anchor).toEqual({ x: 0.5, y: 0.83 });
    expect(tp.frames["trim-additive_00"]!.sourceSize).toEqual({ w: 128, h: 128 });
    expect(tp.frames["trim-additive_00"]!.spriteSourceSize.w).toBeLessThan(128);

    const rGodot = runCli("render", "examples/trim-additive.fx.json", "--out", out, "--export", dirGodot, "--format", "godot");
    expect(rGodot.status, rGodot.stdout + rGodot.stderr).toBe(0);
    const tres = readFileSync(join(dirGodot, "trim-additive.tres"), "utf8");
    expect(tres).toContain("margin = Rect2(");
    expect(tres).toContain("metadata/fxgraph_anchor = Vector2(0.5, 0.83)");
    expect(tres).toContain("metadata/fxgraph_offset = Vector2(");
    expect(tres).toContain("metadata/fxgraph_additive = true");
  });

  it("output.sequence の additive: true は不透明黒背景の連番 PNG と frames.json を書き出す", () => {
    const graph = {
      version: 1,
      canvas: { size: [32, 32], frames: 2, fps: 12, anchor: [0.5, 0.75] },
      nodes: {
        c: { type: "shape.circle", radius: 0.2 },
        out: { type: "output.sequence", in: "c", additive: true },
      },
    };
    const file = join(temp, "seq-add.fx.json");
    const out = join(temp, "seq-add-out");
    writeFileSync(file, JSON.stringify(graph));
    const result = runCli("render", file, "--out", out);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const meta = JSON.parse(readFileSync(join(out, "seq-add.frames.json"), "utf8")) as { additive: boolean; anchor: [number, number] };
    expect(meta.additive).toBe(true);
    expect(meta.anchor).toEqual([0.5, 0.75]);
    const frame0 = decodePng(readFileSync(join(out, "seq-add.frames", "seq-add_00.png")));
    // 左上の隅（絵のない場所）が不透明な黒 [0, 0, 0, 255]。
    expect([...frame0.data.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
  });

  it("--sweep bounds と --sweep seed=0..2 が決定的に比較シートと JSON を出力する。--export や --node と併用するとエラー", () => {
    const out1 = join(temp, "sweep-1");
    const out2 = join(temp, "sweep-2");
    const before = readFileSync(join(root, "examples/trim-additive.fx.json"), "utf8");

    const r1 = runCli("render", "examples/trim-additive.fx.json", "--sweep", "bounds", "--out", out1);
    expect(r1.status, r1.stdout + r1.stderr).toBe(0);
    expect(r1.stdout).toContain("8 通りのうち 8 通りが警告なし");
    expect(listFiles(out1)).toEqual(["trim-additive.sweep.contact.light.png", "trim-additive.sweep.contact.png", "trim-additive.sweep.json"]);
    expect(readFileSync(join(root, "examples/trim-additive.fx.json"), "utf8")).toBe(before);

    const r2 = runCli("render", "examples/trim-additive.fx.json", "--sweep", "bounds", "--out", out2);
    expect(r2.status).toBe(0);
    for (const file of listFiles(out1)) {
      expect(readFileSync(join(out1, file)).equals(readFileSync(join(out2, file))), file).toBe(true);
    }

    // 端切れを起こす値を混ぜると W_CLIPPED が記録される。
    const outClip = join(temp, "sweep-clip");
    const rClip = runCli("render", "examples/trim-additive.fx.json", "--sweep", "size=0.25,0.45", "--out", outClip);
    expect(rClip.status, rClip.stdout + rClip.stderr).toBe(0);
    const report = JSON.parse(readFileSync(join(outClip, "trim-additive.sweep.json"), "utf8")) as { cases: { label: string; warnings: string[] }[] };
    expect(report.cases[0]!.warnings).toEqual([]);
    expect(report.cases[1]!.warnings).toContain("W_CLIPPED");

    // 併用不可の組み合わせは E_ARGS。
    const badExport = runCli("render", "examples/trim-additive.fx.json", "--sweep", "bounds", "--export", join(temp, "no"));
    expect(badExport.status).toBe(1);
    expect(badExport.stderr).toContain("E_ARGS");
    const badNode = runCli("render", "examples/trim-additive.fx.json", "--sweep", "bounds", "--node", "tint");
    expect(badNode.status).toBe(1);
    expect(badNode.stderr).toContain("E_ARGS");
  });

  it("color.paletteSwap は指定色だけを置換し、輪郭と目の色を変えない。image.load.cell でコマ止めできる（Wave 7）", () => {
    const dir = join(temp, "swap-cell");
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(root, "examples/assets/slime-bounce.png"), join(dir, "slime-bounce.png"));
    const graph = {
      version: 1,
      canvas: { size: [16, 16], frames: 2, fps: 8 },
      nodes: {
        sprite: { type: "image.load", path: "slime-bounce.png", columns: 4, cell: 3 },
        swap: {
          type: "color.paletteSwap",
          in: "sprite",
          from: ["#8fe08f", "#4fc04f", "#2f8f3f"],
          to: ["#ff99aa", "#ee2244", "#881122"],
          tolerance: 0.05,
          softness: 0,
        },
        out: { type: "output.spritesheet", in: "swap", columns: 2 },
        apng: { type: "output.apng", in: "swap", scale: 2, repeat: true },
      },
    };
    const file = join(dir, "test.fx.json");
    const out = join(dir, "out");
    writeFileSync(file, JSON.stringify(graph));
    const res = runCli("render", file, "--out", out);
    expect(res.status, res.stdout + res.stderr).toBe(0);

    // cell: 3 に固定したので、フレーム 0 とフレーム 1 は完全に同一。
    const sheet = decodePng(readFileSync(join(out, "test.sheet.png")));
    const frame0: number[] = [];
    const frame1: number[] = [];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const i0 = (y * sheet.width + x) * 4;
        const i1 = (y * sheet.width + x + 16) * 4;
        frame0.push(...sheet.data.subarray(i0, i0 + 4));
        frame1.push(...sheet.data.subarray(i1, i1 + 4));
      }
    }
    expect(frame1).toEqual(frame0);

    // 出現色を確認: 緑系 (#4fc04f) は消えて赤系 (#ee2244) に変わり、輪郭 (#1b2a3a) と白目 (#ffffff) はそのまま。
    const hexes = new Set<string>();
    for (let i = 0; i < frame0.length; i += 4) {
      if (frame0[i + 3]! > 0) {
        hexes.add(`#${frame0[i]!.toString(16).padStart(2, "0")}${frame0[i + 1]!.toString(16).padStart(2, "0")}${frame0[i + 2]!.toString(16).padStart(2, "0")}`);
      }
    }
    expect(hexes.has("#ee2244")).toBe(true);
    expect(hexes.has("#4fc04f")).toBe(false);
    expect(hexes.has("#1b2a3a")).toBe(true);
    expect(hexes.has("#ffffff")).toBe(true);

    // APNG が 2 倍サイズ（32×32）で出力され、先頭フレームは PNG として読める。
    const apng = readFileSync(join(out, "test.apng"));
    const decodedApng = decodePng(apng);
    expect([decodedApng.width, decodedApng.height]).toEqual([32, 32]);
  });

  it("output.apng は 2 層出力（back あり）を合成して 1 本のフルアルファ APNG に書き出す（Wave 7）", () => {
    const file = join(temp, "two-layer-apng.fx.json");
    const out = join(temp, "two-layer-apng-out");
    const graph = {
      version: 1,
      canvas: { size: [32, 32], frames: 2, fps: 12 },
      nodes: {
        frontShape: { type: "shape.circle", radius: 0.2 },
        frontColor: { type: "color.fill", in: "frontShape", color: "#ff4466" },
        front: { type: "color.opacity", in: "frontColor", opacity: 0.5 },
        backShape: { type: "shape.rect", width: 0.6, height: 0.6 },
        backColor: { type: "color.fill", in: "backShape", color: "#2244aa" },
        back: { type: "color.opacity", in: "backColor", opacity: 0.5 },
        apng: { type: "output.apng", in: "front", back: "back", scale: 1 },
      },
    };
    writeFileSync(file, JSON.stringify(graph));
    const res = runCli("render", file, "--out", out);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(listFiles(out)).toContain("two-layer-apng.apng");
    const frame0 = decodePng(readFileSync(join(out, "two-layer-apng.apng")));
    // 中央は半透明 2 層が合成されて 0 < alpha < 255、隅は透明 alpha === 0。
    expect(frame0.data[3]).toBe(0);
    const centerAlpha = frame0.data[(16 * 32 + 16) * 4 + 3]!;
    expect(centerAlpha).toBeGreaterThan(150);
    expect(centerAlpha).toBeLessThan(250);
  });
});

describe("Wave 8（transform.mirror / filter.normalMap / filter.morphology / diff / --strict / aseprite / --manifest）", () => {
  it("transform.mirror（horizontal / kaleidoscope）はピクセル単位で対称になる", () => {
    const file = join(temp, "mirror-test.fx.json");
    const out = join(temp, "mirror-test-out");
    const graph = {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        dot: { type: "shape.circle", center: [0.25, 0.4], radius: 0.1, softness: 0.01 },
        mir: { type: "transform.mirror", in: "dot", mode: "horizontal" },
        out: { type: "output.spritesheet", in: "mir" },
      },
    };
    writeFileSync(file, JSON.stringify(graph));
    const res = runCli("render", file, "--out", out);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    const png = decodePng(readFileSync(join(out, "mirror-test.sheet.png")));
    const alphaAt = (x: number, y: number): number => png.data[(y * 64 + x) * 4 + 3]!;
    // 左側 (16, 25) に円があり、左右対称コピーされた右側 (47, 25) も同じ不透明度。
    expect(alphaAt(16, 25)).toBeGreaterThan(240);
    expect(alphaAt(47, 25)).toBeGreaterThan(240);
    expect(Math.abs(alphaAt(16, 25) - alphaAt(47, 25))).toBeLessThanOrEqual(4);
    expect(alphaAt(32, 25)).toBe(0);
  });

  it("filter.normalMap は平坦部 #8080ff、上縁 G>128、右縁 R>128 を出力し、invertY で G を反転、keepAlpha:false で背景を平坦法線で埋める", () => {
    const runNormal = (name: string, extra: Record<string, unknown>) => {
      const file = join(temp, `${name}.fx.json`);
      const out = join(temp, `${name}-out`);
      const graph = {
        version: 1,
        canvas: { size: [64, 64], frames: 1, fps: 12 },
        nodes: {
          c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.3, softness: 0.01 },
          n: { type: "filter.normalMap", in: "c", bevelPx: 4, strength: 1.5, channel: "alpha", ...extra },
          out: { type: "output.spritesheet", in: "n" },
        },
      };
      writeFileSync(file, JSON.stringify(graph));
      const res = runCli("render", file, "--out", out);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      return decodePng(readFileSync(join(out, `${name}.sheet.png`)));
    };

    const px = (png: ReturnType<typeof decodePng>, x: number, y: number) => [...png.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
    const std = runNormal("nm-std", { invertY: false, keepAlpha: true });
    // 中央 (32, 32) は平坦な法線 ≈ (128, 128, 255, 255)。
    const center = px(std, 32, 32);
    expect(Math.abs(center[0]! - 128)).toBeLessThanOrEqual(3);
    expect(Math.abs(center[1]! - 128)).toBeLessThanOrEqual(3);
    expect(center[2]).toBeGreaterThanOrEqual(250);
    expect(center[3]).toBe(255);
    // 上縁 (32, 14) は OpenGL +Y 上向きなので G > 140、右縁 (50, 32) は +X 右向きなので R > 140。
    expect(px(std, 32, 14)[1]).toBeGreaterThan(150);
    expect(px(std, 50, 32)[0]).toBeGreaterThan(150);
    // 外側の隅 (0, 0) は keepAlpha: true なので透明。
    expect(px(std, 0, 0)[3]).toBe(0);

    // invertY: true で上縁の G が 128 未満へ反転、keepAlpha: false で隅が平坦法線 (128, 128, 255, 255)。
    const inv = runNormal("nm-inv", { invertY: true, keepAlpha: false });
    expect(px(inv, 32, 14)[1]).toBeLessThan(110);
    const corner = px(inv, 0, 0);
    expect(Math.abs(corner[0]! - 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(corner[1]! - 128)).toBeLessThanOrEqual(2);
    expect(corner[2]).toBe(255);
    expect(corner[3]).toBe(255);
  });

  it("filter.morphology の dilate は領域を広げ、erode は領域を縮め、どちらも内部の色を保つ", () => {
    const countOpaqueAndCenter = (mode: "none" | "dilate" | "erode") => {
      const file = join(temp, `morph-${mode}.fx.json`);
      const out = join(temp, `morph-${mode}-out`);
      const nodes: Record<string, unknown> = {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.25, softness: 0 },
        col: { type: "color.fill", in: "c", color: "#33aaee" },
      };
      if (mode === "none") {
        nodes.out = { type: "output.spritesheet", in: "col" };
      } else {
        nodes.m = { type: "filter.morphology", in: "col", mode, radiusPx: 3, shape: "circle" };
        nodes.out = { type: "output.spritesheet", in: "m" };
      }
      writeFileSync(file, JSON.stringify({ version: 1, canvas: { size: [64, 64], frames: 1, fps: 12 }, nodes }));
      const res = runCli("render", file, "--out", out);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      const png = decodePng(readFileSync(join(out, `morph-${mode}.sheet.png`)));
      let count = 0;
      for (let i = 3; i < png.data.length; i += 4) if (png.data[i]! > 128) count++;
      const center = [...png.data.subarray((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4)];
      return { count, center };
    };
    const base = countOpaqueAndCenter("none");
    const dilated = countOpaqueAndCenter("dilate");
    const eroded = countOpaqueAndCenter("erode");
    expect(dilated.count).toBeGreaterThan(base.count * 1.25);
    expect(eroded.count).toBeLessThan(base.count * 0.75);
    expect(dilated.center).toEqual(base.center);
    expect(eroded.center).toEqual(base.center);
  });

  it("fxgraph diff は --set 差分・2 ファイル差分・完全一致・--json・決定性を正しく出力する", () => {
    const out1 = join(temp, "diff-set-1");
    const out2 = join(temp, "diff-set-2");
    const r1 = runCli("diff", "examples/shockwave.fx.json", "--set", "color=#3090ff", "--out", out1, "--json");
    expect(r1.status, r1.stderr).toBe(0);
    const report1 = JSON.parse(r1.stdout) as { identical: boolean; changedFrames: number; maxDiff: number; frames: { frame: number }[] };
    expect(report1.identical).toBe(false);
    expect(report1.changedFrames).toBeGreaterThan(0);
    expect(report1.maxDiff).toBeGreaterThan(50);
    expect(report1.frames).toHaveLength(16);
    expect(listFiles(out1)).toEqual(["diff.contact.light.png", "diff.contact.png", "diff.json"]);

    // 同じ条件で再実行すると全ファイルがバイト一致。
    const r2 = runCli("diff", "examples/shockwave.fx.json", "--set", "color=#3090ff", "--out", out2);
    expect(r2.status, r2.stderr).toBe(0);
    for (const file of listFiles(out1)) {
      expect(readFileSync(join(out1, file)).equals(readFileSync(join(out2, file))), file).toBe(true);
    }

    // 同一ファイル比較は identical: true。
    const outSame = join(temp, "diff-same");
    const rSame = runCli("diff", "examples/orb.fx.json", "examples/orb.fx.json", "--out", outSame, "--json");
    expect(rSame.status, rSame.stderr).toBe(0);
    const same = JSON.parse(rSame.stdout) as { identical: boolean; changedFrames: number; maxDiff: number };
    expect(same).toMatchObject({ identical: true, changedFrames: 0, maxDiff: 0 });
  });

  it("render --strict は警告ゼロで 0、警告あり（単体・--sweep）で終了コード 1 を返す", () => {
    const cleanOut = join(temp, "strict-clean");
    const rClean = runCli("render", "examples/mirror-crest.fx.json", "--out", cleanOut, "--strict");
    expect(rClean.status, rClean.stdout + rClean.stderr).toBe(0);

    // 端切れを起こす --set を付けた描画は --strict で終了コード 1。
    const clipOut = join(temp, "strict-clip");
    const rClip = runCli("render", "examples/trim-additive.fx.json", "--set", "size=0.45", "--out", clipOut, "--strict");
    expect(rClip.status).toBe(1);
    expect(rClip.stdout).toContain("W_CLIPPED");
    expect(rClip.stdout).toContain("--strict");

    // --sweep bounds --strict はクリーンなら 0、端切れ入りなら 1。
    const sweepOk = runCli("render", "examples/trim-additive.fx.json", "--sweep", "bounds", "--out", join(temp, "strict-sw-ok"), "--strict");
    expect(sweepOk.status, sweepOk.stdout + sweepOk.stderr).toBe(0);
    const sweepNg = runCli("render", "examples/trim-additive.fx.json", "--sweep", "size=0.25,0.45", "--out", join(temp, "strict-sw-ng"), "--strict");
    expect(sweepNg.status).toBe(1);
    expect(sweepNg.stdout).toContain("--strict");
  });

  it("render --export --format aseprite --manifest で一括書き出しとマニフェスト JSON が生成される", () => {
    const exportDir = join(temp, "export-aseprite");
    const manifestPath = join(temp, "export-aseprite", "manifest.json");
    const res = runCli("render", "examples/orb.fx.json", "examples/mirror-crest.fx.json", "--export", exportDir, "--format", "aseprite", "--manifest", manifestPath);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(existsSync(join(exportDir, "orb.png"))).toBe(true);
    expect(existsSync(join(exportDir, "orb.json"))).toBe(true);
    expect(existsSync(join(exportDir, "mirror-crest.png"))).toBe(true);
    expect(existsSync(join(exportDir, "mirror-crest.json"))).toBe(true);

    const ase = JSON.parse(readFileSync(join(exportDir, "orb.json"), "utf8")) as {
      frames: Record<string, { duration: number }>;
      meta: { frameTags: { name: string }[]; slices: { name: string }[] };
    };
    expect(Object.keys(ase.frames)).toHaveLength(12);
    expect(ase.meta.frameTags[0]!.name).toBe("orb");
    expect(ase.meta.slices[0]!.name).toBe("anchor");

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      version: number;
      format: string;
      count: number;
      assets: { name: string; image: string; data: string; frames: number }[];
    };
    expect(manifest.version).toBe(1);
    expect(manifest.format).toBe("aseprite");
    expect(manifest.count).toBe(2);
    expect(manifest.assets.map((a) => a.name)).toEqual(["mirror-crest", "orb"]);
    expect(manifest.assets[0]!.data).toBe("mirror-crest.json");
  });
});

describe("Wave 9（新 5 ノード / blend 4 種 / hsl 式 / --show-anchor / pack / preview）", () => {
  const renderOne = (name: string, graph: Record<string, unknown>) => {
    const file = join(temp, `${name}.fx.json`);
    const out = join(temp, `${name}-out`);
    writeFileSync(file, JSON.stringify(graph));
    const res = runCli("render", file, "--out", out);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    return decodePng(readFileSync(join(out, `${name}.sheet.png`)));
  };

  it("color.dither は Bayer ディザリングを行い、alphaDither: true でアルファを 0 か 255 に二値化する", () => {
    const img = renderOne("w9-dither", {
      version: 1,
      canvas: { size: [32, 32], frames: 1, fps: 12 },
      nodes: {
        g: { type: "shape.circle", center: [0.5, 0.5], radius: 0.32, softness: 0.2 },
        r: { type: "color.ramp", in: "g", stops: ["#00000000", "#ff8020", "#ffffff"] },
        d: { type: "color.dither", in: "r", levels: 4, matrix: "4x4", spread: 1, alphaDither: true },
        out: { type: "output.spritesheet", in: "d" },
      },
    });
    let zero = 0;
    let full = 0;
    for (let i = 3; i < img.data.length; i += 4) {
      const a = img.data[i]!;
      expect(a === 0 || a === 255).toBe(true);
      if (a === 0) zero++;
      else full++;
    }
    expect(zero).toBeGreaterThan(50);
    expect(full).toBeGreaterThan(50);
  });

  it("pattern.grid は checker / hex / dots で明暗パターンを生成する", () => {
    for (const mode of ["checker", "hex", "dots"]) {
      const img = renderOne(`w9-grid-${mode}`, {
        version: 1,
        canvas: { size: [32, 32], frames: 1, fps: 12 },
        nodes: {
          p: { type: "pattern.grid", mode, scale: 6, thickness: 0.25, softness: 0.02 },
          out: { type: "output.spritesheet", in: "p" },
        },
      });
      let bright = 0;
      let dark = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i]! > 180) bright++;
        if (img.data[i]! < 40) dark++;
      }
      expect(bright, mode).toBeGreaterThan(20);
      expect(dark, mode).toBeGreaterThan(20);
    }
  });

  it("filter.dropShadow はオフセット位置に影を描画し、only: true では元画像を省く", () => {
    const withFg = renderOne("w9-shadow", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.4, 0.4], radius: 0.16, softness: 0 },
        fill: { type: "color.fill", in: "c", color: "#ffdd44" },
        sh: { type: "filter.dropShadow", in: "fill", offsetPx: [10, 10], radiusPx: 0, color: "#112244", opacity: 0.9 },
        out: { type: "output.spritesheet", in: "sh" },
      },
    });
    const px = (img: ReturnType<typeof decodePng>, x: number, y: number) => [...img.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
    // 元図形の中心 (26, 26) は黄色、オフセット先の (38, 38) 付近は影色。
    expect(px(withFg, 26, 26)[0]).toBeGreaterThan(220);
    expect(px(withFg, 38, 38)[3]).toBeGreaterThan(150);
    expect(px(withFg, 38, 38)[0]).toBeLessThan(80);

    const shadowOnly = renderOne("w9-shadow-only", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.4, 0.4], radius: 0.16, softness: 0 },
        fill: { type: "color.fill", in: "c", color: "#ffdd44" },
        sh: { type: "filter.dropShadow", in: "fill", offsetPx: [10, 10], radiusPx: 0, color: "#112244", opacity: 0.9, only: true },
        out: { type: "output.spritesheet", in: "sh" },
      },
    });
    // only: true なので元図形の左上 (20, 20) は透明で、影のオフセット先 (38, 38) は影色。
    expect(px(shadowOnly, 20, 20)[3]).toBe(0);
    expect(px(shadowOnly, 38, 38)[3]).toBeGreaterThan(150);
  });

  it("distort.glitch は水平スライスずれと RGB 分離を決定的に適用する", () => {
    const base = renderOne("w9-glitch-base", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.4, height: 0.6, softness: 0 },
        out: { type: "output.spritesheet", in: "r" },
      },
    });
    const glitched = renderOne("w9-glitch-on", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.4, height: 0.6, softness: 0 },
        g: { type: "distort.glitch", in: "r", slices: 10, amount: 0.12, density: 0.8, rgbSplitPx: 3, scanlines: 0.3, seed: 42 },
        out: { type: "output.spritesheet", in: "g" },
      },
    });
    // RGB 分離により R と B が異なる画素が出現し、元画像とも明確に変化する。
    let splitPixels = 0;
    for (let i = 0; i < glitched.data.length; i += 4) {
      if (Math.abs(glitched.data[i]! - glitched.data[i + 2]!) > 30) splitPixels++;
    }
    expect(splitPixels).toBeGreaterThan(20);
    expect(Buffer.from(glitched.data).equals(Buffer.from(base.data))).toBe(false);
  });

  it("filter.motionBlur は directional / radial で残像を伸ばし、composite.blend の新 4 モードと hsl() 式が動作する", () => {
    const dirBlur = renderOne("w9-mblur-dir", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.08, softness: 0 },
        b: { type: "filter.motionBlur", in: "c", mode: "directional", amount: 0.25, angle: 0, samples: 15, centered: true },
        out: { type: "output.spritesheet", in: "b" },
      },
    });
    // 水平方向 (angle=0) に伸びているため、右 (42, 32) は不透明寄り、上 (32, 20) は透明。
    expect(dirBlur.data[(32 * 64 + 42) * 4 + 3]).toBeGreaterThan(20);
    expect(dirBlur.data[(20 * 64 + 32) * 4 + 3]).toBe(0);

    // composite.blend の subtract / overlay / darken / lighten + hsl() 式。
    const blendModePx = (mode: string) => {
      const img = renderOne(`w9-blend-${mode}`, {
        version: 1,
        canvas: { size: [16, 16], frames: 1, fps: 12 },
        nodes: {
          aShape: { type: "shape.rect", width: 1, height: 1, softness: 0 },
          a: { type: "color.fill", in: "aShape", color: "rgb(0.8, 0.4, 0.2)" },
          bShape: { type: "shape.rect", width: 1, height: 1, softness: 0 },
          b: { type: "color.fill", in: "bShape", color: "hsl(240, 1, 0.5)" }, // #0000ff
          m: { type: "composite.blend", a: "a", b: "b", mode },
          out: { type: "output.spritesheet", in: "m" },
        },
      });
      return [...img.data.subarray((8 * 16 + 8) * 4, (8 * 16 + 8) * 4 + 4)];
    };
    // subtract: a(0.8, 0.4, 0.2) - b(0, 0, 1) -> (0.8, 0.4, 0)
    const sub = blendModePx("subtract");
    expect(sub[0]).toBeGreaterThan(180);
    expect(sub[2]).toBeLessThan(10);
    // lighten: max(a, b) -> (0.8, 0.4, 1.0)
    const lit = blendModePx("lighten");
    expect(lit[0]).toBeGreaterThan(180);
    expect(lit[2]).toBeGreaterThan(240);
    // darken: min(a, b) -> (0, 0, 0.2)
    const drk = blendModePx("darken");
    expect(drk[0]).toBeLessThan(10);
    expect(drk[2]).toBeGreaterThan(40);
    // overlay: a(0.8,0.4,0.2) over b(0,0,1) -> R が高く、B も高い
    const ovl = blendModePx("overlay");
    expect(ovl[0]).toBeGreaterThan(140);
    expect(ovl[3]).toBe(255);
  });

  it("render --show-anchor はコンタクトシートのみ基準点十字を描画し、シート PNG と統計 JSON は 1 バイトも変えない", () => {
    const base = join(temp, "anchor-base");
    const shown = join(temp, "anchor-shown");
    expect(runCli("render", "examples/dither-flame.fx.json", "--out", base).status).toBe(0);
    const res = runCli("render", "examples/dither-flame.fx.json", "--out", shown, "--show-anchor");
    expect(res.status, res.stdout + res.stderr).toBe(0);

    expect(readFileSync(join(shown, "dither-flame.contact.png")).equals(readFileSync(join(base, "dither-flame.contact.png")))).toBe(false);
    expect(readFileSync(join(shown, "dither-flame.contact.light.png")).equals(readFileSync(join(base, "dither-flame.contact.light.png")))).toBe(false);
    expect(readFileSync(join(shown, "dither-flame.sheet.png")).equals(readFileSync(join(base, "dither-flame.sheet.png")))).toBe(true);
    expect(readFileSync(join(shown, "dither-flame.stats.json")).equals(readFileSync(join(base, "dither-flame.stats.json")))).toBe(true);
  });

  it("fxgraph pack は複数グラフを 1 枚の統合アトラスへ決定的に詰め、4 形式と --manifest を出力する", () => {
    const outTp1 = join(temp, "pack-tp-1");
    const outTp2 = join(temp, "pack-tp-2");
    const manifestPath = join(outTp1, "manifest.json");
    const r1 = runCli(
      "pack",
      "examples/hex-glitch.fx.json",
      "examples/dither-flame.fx.json",
      "--out",
      outTp1,
      "--name",
      "bundle",
      "--format",
      "texturepacker",
      "--trim",
      "--pot",
      "--manifest",
      manifestPath,
    );
    expect(r1.status, r1.stdout + r1.stderr).toBe(0);
    const png1 = decodePng(readFileSync(join(outTp1, "bundle.png")));
    expect(png1.width & (png1.width - 1)).toBe(0);
    expect(png1.height & (png1.height - 1)).toBe(0);
    const tp = JSON.parse(readFileSync(join(outTp1, "bundle.json"), "utf8")) as {
      frames: Record<string, unknown>;
      animations: Record<string, string[]>;
    };
    expect(Object.keys(tp.animations).sort()).toEqual(["dither-flame", "hex-glitch"]);
    expect(Object.keys(tp.frames)).toHaveLength(24);
    const man = JSON.parse(readFileSync(manifestPath, "utf8")) as { count: number; assets: { name: string }[] };
    expect(man.count).toBe(2);

    // 決定性チェック: 2 回目の出力がバイト一致。
    const r2 = runCli(
      "pack",
      "examples/hex-glitch.fx.json",
      "examples/dither-flame.fx.json",
      "--out",
      outTp2,
      "--name",
      "bundle",
      "--format",
      "texturepacker",
      "--trim",
      "--pot",
    );
    expect(r2.status, r2.stderr).toBe(0);
    expect(readFileSync(join(outTp1, "bundle.png")).equals(readFileSync(join(outTp2, "bundle.png")))).toBe(true);
    expect(readFileSync(join(outTp1, "bundle.json")).equals(readFileSync(join(outTp2, "bundle.json")))).toBe(true);

    // aseprite と godot 形式も正しく書き出せる。
    const outAse = join(temp, "pack-ase");
    expect(runCli("pack", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", outAse, "--name", "ase", "--format", "aseprite").status).toBe(0);
    const ase = JSON.parse(readFileSync(join(outAse, "ase.json"), "utf8")) as { meta: { frameTags: { name: string }[] } };
    expect(ase.meta.frameTags.map((t) => t.name)).toEqual(["dither-flame", "orb"]);

    const godotRoot = join(temp, "pack-godot-proj");
    const outGodot = join(godotRoot, "vfx");
    mkdirSync(godotRoot, { recursive: true });
    writeFileSync(join(godotRoot, "project.godot"), "");
    expect(runCli("pack", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", outGodot, "--name", "g", "--format", "godot").status).toBe(0);
    const tres = readFileSync(join(outGodot, "g.tres"), "utf8");
    expect(tres).toContain('path="res://vfx/g.png"');
    expect(tres).toContain('"name": &"dither-flame"');
    expect(tres).toContain('"name": &"orb"');
  });

  it("fxgraph preview は外部 URL ゼロの自己完結 HTML ギャラリーを決定的に生成する", () => {
    const html1 = join(temp, "gallery-1.html");
    const html2 = join(temp, "gallery-2.html");
    const r1 = runCli("preview", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", html1, "--title", "テストギャラリー");
    expect(r1.status, r1.stdout + r1.stderr).toBe(0);
    const content1 = readFileSync(html1, "utf8");
    expect(content1).toContain("<!doctype html>");
    expect(content1).toContain("default-src 'none'");
    expect(content1).toContain("テストギャラリー");
    expect(content1).toContain("dither-flame");
    expect(content1).toContain("orb");
    expect(content1).toContain("data:image/png;base64,");
    expect(content1).not.toMatch(/https?:\/\//);

    const r2 = runCli("preview", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", html2, "--title", "テストギャラリー");
    expect(r2.status, r2.stderr).toBe(0);
    expect(readFileSync(html2, "utf8")).toBe(content1);
  });

  it("pattern.rays / filter.innerGlow / color.channel / filter.glow.threshold がピクセル仕様通りに描画される（Wave 10）", () => {
    const px = (png: ReturnType<typeof decodePng>, x: number, y: number): [number, number, number, number] => {
      const i = (y * png.width + x) * 4;
      return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!, png.data[i + 3]!];
    };

    // 1. pattern.rays: 中心穴（innerRadius）は透明で、外側の円周上で明暗が分かれる。
    const raysFile = join(temp, "w10-rays.fx.json");
    const raysOut = join(temp, "w10-rays-out");
    writeFileSync(
      raysFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 1, fps: 12 },
        nodes: {
          r: { type: "pattern.rays", count: 8, width: 0.3, innerRadius: 0.15, outerRadius: 0.45, jitter: 0, softness: 0.05 },
          out: { type: "output.spritesheet", in: "r", paddingPx: 0 },
        },
      }),
    );
    const rRays = runCli("render", raysFile, "--out", raysOut);
    expect(rRays.status, rRays.stdout + rRays.stderr).toBe(0);
    const raysPng = decodePng(readFileSync(join(raysOut, "w10-rays.sheet.png")));
    expect(px(raysPng, 32, 32)[3]).toBe(0); // 中心は innerRadius の内側なので透明。
    let maxA = 0;
    let minA = 255;
    for (let k = 0; k < 32; k++) {
      const ang = (k / 32) * Math.PI * 2;
      const a = px(raysPng, Math.round(32 + Math.cos(ang) * 18), Math.round(32 + Math.sin(ang) * 18))[3];
      if (a > maxA) maxA = a;
      if (a < minA) minA = a;
    }
    expect(maxA).toBeGreaterThan(150);
    expect(minA).toBeLessThan(30);

    // 2. filter.innerGlow: 内側の縁（r≈20）は明るく、中心（r=0）は暗く、外（r=28）は透明（only: true）。
    const rimFile = join(temp, "w10-rim.fx.json");
    const rimOut = join(temp, "w10-rim-out");
    writeFileSync(
      rimFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 1, fps: 12 },
        nodes: {
          c: { type: "shape.circle", radius: 0.35, softness: 0.005 },
          rim: { type: "filter.innerGlow", in: "c", radiusPx: 6, strength: 1.5, color: "#44e0ff", mode: "only" },
          out: { type: "output.spritesheet", in: "rim", paddingPx: 0 },
        },
      }),
    );
    const rRim = runCli("render", rimFile, "--out", rimOut);
    expect(rRim.status, rRim.stdout + rRim.stderr).toBe(0);
    const rimPng = decodePng(readFileSync(join(rimOut, "w10-rim.sheet.png")));
    const edgePx = px(rimPng, 32 + 21, 32);
    const centerPx = px(rimPng, 32, 32);
    const outPx = px(rimPng, 4, 4);
    expect(edgePx[3]).toBeGreaterThan(120);
    expect(edgePx[2]).toBeGreaterThan(150);
    expect(centerPx[3]).toBeLessThan(40);
    expect(outPx[3]).toBe(0);

    // 3. color.channel（lumaToAlpha）: 不透明な黒背景が透明になり、明るい白い円は不透明のまま残る。
    const chFile = join(temp, "w10-ch.fx.json");
    const chOut = join(temp, "w10-ch-out");
    writeFileSync(
      chFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [32, 32], frames: 1, fps: 12 },
        nodes: {
          bgMask: { type: "shape.rect", width: 1, height: 1, softness: 0 },
          bg: { type: "color.fill", in: "bgMask", color: "#000000" },
          dot: { type: "shape.circle", radius: 0.25, softness: 0.01 },
          mix: { type: "composite.blend", a: "bg", b: "dot", mode: "add" },
          ch: { type: "color.channel", in: "mix", mode: "lumaToAlpha", gain: 1 },
          out: { type: "output.spritesheet", in: "ch", paddingPx: 0 },
        },
      }),
    );
    const rCh = runCli("render", chFile, "--out", chOut);
    expect(rCh.status, rCh.stdout + rCh.stderr).toBe(0);
    const chPng = decodePng(readFileSync(join(chOut, "w10-ch.sheet.png")));
    expect(px(chPng, 2, 2)[3]).toBe(0);
    expect(px(chPng, 16, 16)[3]).toBeGreaterThan(220);

    // 4. filter.glow.threshold: 左の暗い円（輝度 ~0.2）は発光せず、右の明るい円（輝度 ~1.0）だけ周囲が発光する。
    const thFile = join(temp, "w10-th.fx.json");
    const thOut = join(temp, "w10-th-out");
    writeFileSync(
      thFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 1, fps: 12 },
        nodes: {
          dimShape: { type: "shape.circle", center: [0.25, 0.5], radius: 0.09, softness: 0.005 },
          dim: { type: "color.fill", in: "dimShape", color: "#333333" },
          hiShape: { type: "shape.circle", center: [0.75, 0.5], radius: 0.09, softness: 0.005 },
          hi: { type: "color.fill", in: "hiShape", color: "#ffffff" },
          both: { type: "composite.blend", a: "dim", b: "hi", mode: "normal" },
          gl: { type: "filter.glow", in: "both", radiusPx: 8, strength: 2.5, threshold: 0.6, color: "#ff4400", mode: "behind" },
          out: { type: "output.spritesheet", in: "gl", paddingPx: 0 },
        },
      }),
    );
    const rTh = runCli("render", thFile, "--out", thOut);
    expect(rTh.status, rTh.stdout + rTh.stderr).toBe(0);
    const thPng = decodePng(readFileSync(join(thOut, "w10-th.sheet.png")));
    // 暗い円の外側 2px（x=16, y=24）には発光がなく、明るい円の外側 2px（x=48, y=24）には赤い発光がある。
    expect(px(thPng, 16, 24)[3]).toBeLessThan(5);
    expect(px(thPng, 48, 24)[3]).toBeGreaterThan(50);
    expect(px(thPng, 48, 24)[0]).toBeGreaterThan(150);
  });

  it("particle.emit と particle.simulate のマルチセル（cellCols/cellRows/cellMode=life）で寿命に応じて異なるセルが描かれる（Wave 10）", () => {
    const px = (png: ReturnType<typeof decodePng>, x: number, y: number): [number, number, number, number] => {
      const i = (y * png.width + x) * 4;
      return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!, png.data[i + 3]!];
    };
    const buildFlipGraph = (nodeType: "particle.emit" | "particle.simulate") => ({
      version: 1,
      canvas: { size: [32, 32], frames: 4, fps: 12 },
      nodes: {
        // 2×2 スプライトシート: 左上=赤、右上=緑、左下=青、右下=黄。
        q0s: { type: "shape.rect", center: [0.25, 0.25], width: 0.46, height: 0.46, softness: 0 },
        q0: { type: "color.fill", in: "q0s", color: "#ff0000" },
        q1s: { type: "shape.rect", center: [0.75, 0.25], width: 0.46, height: 0.46, softness: 0 },
        q1: { type: "color.fill", in: "q1s", color: "#00ff00" },
        q2s: { type: "shape.rect", center: [0.25, 0.75], width: 0.46, height: 0.46, softness: 0 },
        q2: { type: "color.fill", in: "q2s", color: "#0000ff" },
        q3s: { type: "shape.rect", center: [0.75, 0.75], width: 0.46, height: 0.46, softness: 0 },
        q3: { type: "color.fill", in: "q3s", color: "#ffff00" },
        topRow: { type: "composite.blend", a: "q0", b: "q1", mode: "normal" },
        botRow: { type: "composite.blend", a: "q2", b: "q3", mode: "normal" },
        atlas: { type: "composite.blend", a: "topRow", b: "botRow", mode: "normal" },
        p: {
          type: nodeType,
          in: "atlas",
          count: 1,
          ...(nodeType === "particle.emit"
            ? { distance: 0, distanceJitter: 0 }
            : { speed: 0, speedJitter: 0, lifeJitter: 0 }),
          life: 1,
          stagger: 0,
          scaleStart: 0.6,
          scaleEnd: 0.6,
          scaleJitter: 0,
          fadeIn: 0,
          fadeOut: 0,
          cellCols: 2,
          cellRows: 2,
          cellMode: "life",
          seed: 1,
        },
        out: { type: "output.spritesheet", in: "p", columns: 4, paddingPx: 0 },
      },
    });

    for (const nodeType of ["particle.emit", "particle.simulate"] as const) {
      const f = join(temp, `w10-flip-${nodeType}.fx.json`);
      const out = join(temp, `w10-flip-${nodeType}-out`);
      writeFileSync(f, JSON.stringify(buildFlipGraph(nodeType)));
      const res = runCli("render", f, "--out", out);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      const sheet = decodePng(readFileSync(join(out, `w10-flip-${nodeType}.sheet.png`)));
      // frame 0（age=0）はセル 0（赤）、frame 1（age=0.33）はセル 1（緑）、frame 2（age=0.67）はセル 2（青）。
      const c0 = px(sheet, 16, 16);
      const c1 = px(sheet, 32 + 16, 16);
      const c2 = px(sheet, 64 + 16, 16);
      expect(c0[0], `${nodeType} f0 R`).toBeGreaterThan(200);
      expect(c0[1], `${nodeType} f0 G`).toBeLessThan(30);
      expect(c1[1], `${nodeType} f1 G`).toBeGreaterThan(200);
      expect(c1[0], `${nodeType} f1 R`).toBeLessThan(30);
      expect(c2[2], `${nodeType} f2 B`).toBeGreaterThan(200);
      expect(c2[0], `${nodeType} f2 R`).toBeLessThan(30);
    }
  });

  it("render / pack の --variant・--codegen（ts / gd）と audit・doctor が決定的に動作する（Wave 10）", () => {
    // 1. render --variant --export --codegen ts
    const expDir = join(temp, "w10-render-var-export");
    const rVar = runCli(
      "render",
      "examples/sunburst-rim.fx.json",
      "--variant",
      "gold:color=#ffd24a",
      "--variant",
      "cyber:color=#38e8ff,rimColor=#ff44cc",
      "--export",
      expDir,
      "--format",
      "texturepacker",
      "--codegen",
      "ts",
    );
    expect(rVar.status, rVar.stdout + rVar.stderr).toBe(0);
    expect(existsSync(join(expDir, "sunburst-rim-gold.png"))).toBe(true);
    expect(existsSync(join(expDir, "sunburst-rim-cyber.png"))).toBe(true);
    expect(readFileSync(join(expDir, "sunburst-rim-gold.png")).equals(readFileSync(join(expDir, "sunburst-rim-cyber.png")))).toBe(false);
    const tsCode = readFileSync(join(expDir, "fxgraph-catalog.ts"), "utf8");
    expect(tsCode).toContain('"sunburst-rim-cyber"');
    expect(tsCode).toContain('"sunburst-rim-gold"');

    // 2. pack --variant --codegen gd（Godot 4）
    const gdRoot = join(temp, "w10-pack-gd");
    const gdDir = join(gdRoot, "vfx");
    mkdirSync(gdRoot, { recursive: true });
    writeFileSync(join(gdRoot, "project.godot"), "");
    const pGd = runCli(
      "pack",
      "examples/sunburst-rim.fx.json",
      "--variant",
      "gold:color=#ffd24a",
      "--variant",
      "ice:color=#70e0ff",
      "--out",
      gdDir,
      "--name",
      "orbs",
      "--format",
      "godot",
      "--trim",
      "--codegen",
      "gd",
    );
    expect(pGd.status, pGd.stdout + pGd.stderr).toBe(0);
    const gdCode = readFileSync(join(gdDir, "orbs_catalog.gd"), "utf8");
    expect(gdCode).toContain("extends RefCounted");
    expect(gdCode).toContain('"sunburst-rim-gold"');
    expect(gdCode).toContain('"sunburst-rim-ice"');
    expect(gdCode).toContain("res://vfx/orbs.tres");

    // 3. fxgraph audit（正常 + --json + --strict で警告を落とす）
    const auditOk = runCli("audit", "examples/sunburst-rim.fx.json", "examples/flipbook-debris.fx.json", "--strict", "--json");
    expect(auditOk.status, auditOk.stderr).toBe(0);
    const report = JSON.parse(auditOk.stdout) as {
      total: number;
      clean: number;
      warned: number;
      failed: number;
      totalTrimSavingsPercent: number;
      files: { file: string; ok: boolean; renderWarnings: string[] }[];
    };
    expect(report.total).toBe(2);
    expect(report.clean).toBe(2);
    expect(report.warned).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.totalTrimSavingsPercent).toBeGreaterThan(20);
    expect(report.files.every((f) => f.ok)).toBe(true);

    const clipped = join(temp, "w10-audit-clip.fx.json");
    writeFileSync(clipped, readFileSync(join(root, "examples/trim-additive.fx.json"), "utf8").replace('"value": 0.27', '"value": 0.45'));
    const auditWarn = runCli("audit", clipped, "--strict", "--json");
    expect(auditWarn.status).toBe(1);
    const warnReport = JSON.parse(auditWarn.stdout) as { warned: number; files: { ok: boolean; renderWarnings: string[] }[] };
    expect(warnReport.warned).toBe(1);
    expect(warnReport.files[0]!.ok).toBe(false);
    expect(warnReport.files[0]!.renderWarnings).toContain("W_CLIPPED");

    // 4. fxgraph doctor --json
    const docRes = runCli("doctor", "--json");
    expect(docRes.status, docRes.stderr).toBe(0);
    const docJson = JSON.parse(docRes.stdout) as { ok: boolean; checks: { name: string; status: string; detail: string }[] };
    expect(docJson.ok).toBe(true);
    const byName = Object.fromEntries(docJson.checks.map((c) => [c.name, c]));
    expect(byName.registry?.detail).toContain("109");
    expect(byName.chromium?.status).toBe("ok");
    expect(byName.float_texture?.status).toBe("ok");
  });
});

describe("Wave 11（4 軸一括機能：events / variants / build キャッシュ / dedupe・max-size・webp・normal 同期 / diagnose / disable / sprite-presets / 共通部品）", () => {
  it("render --all-variants --export --format godot --codegen ts・--webp・normal 同期ペア・dedupe が決定的に動作する", () => {
    const work = join(temp, "wave11-export");
    const exportDir = join(work, "godot");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, "project.godot"), 'config_version=5\n');

    // 1. tonemap-bloom: --all-variants + --webp + --format godot + --codegen ts（events & frameDurations 反映）
    const res1 = runCliIn(
      work,
      "render",
      join(root, "examples/tonemap-bloom.fx.json"),
      "--all-variants",
      "--show-events",
      "--webp",
      "--export",
      exportDir,
      "--format",
      "godot",
      "--codegen",
      "ts",
    );
    expect(res1.status, res1.stderr).toBe(0);
    // 3 バリアント（ice, holy, void）が書き出され、WebP も有効な RIFF/WEBP ヘッダを持つ。
    for (const v of ["ice", "holy", "void"]) {
      const tres = readFileSync(join(exportDir, `tonemap-bloom-${v}.tres`), "utf8");
      expect(tres).toContain('metadata/fxgraph_events');
      expect(tres).toContain('"hit"');
      expect(tres).toContain('"duration": 2.2');
      const webp = readFileSync(join(exportDir, `tonemap-bloom-${v}.webp`));
      expect(webp.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(webp.subarray(8, 12).toString("ascii")).toBe("WEBP");
    }
    const tsCode = readFileSync(join(exportDir, "fxgraph-catalog.ts"), "utf8");
    expect(tsCode).toContain('"tonemap-bloom-ice"');
    expect(tsCode).toContain('events: [{ frame: 2, name: "charge" }');
    expect(tsCode).toContain("frameDurations:");

    // 2. echo-mask: dedupe + normal 同期ペア + Godot 4 CanvasTexture 自動紐づけ
    const echoExport = join(work, "godot-echo");
    mkdirSync(echoExport, { recursive: true });
    writeFileSync(join(echoExport, "project.godot"), 'config_version=5\n');
    const res2 = runCliIn(
      work,
      "render",
      join(root, "examples/echo-mask.fx.json"),
      "--export",
      echoExport,
      "--format",
      "godot",
    );
    expect(res2.status, res2.stderr).toBe(0);
    expect(existsSync(join(echoExport, "echo-mask.png"))).toBe(true);
    expect(existsSync(join(echoExport, "echo-mask-normal.png"))).toBe(true);
    const echoTres = readFileSync(join(echoExport, "echo-mask.tres"), "utf8");
    expect(echoTres).toContain('type="CanvasTexture"');
    expect(echoTres).toContain("normal_texture");
  });

  it("render --disable・--diagnose、pack --dedupe --max-size --webp、fxgraph build キャッシュ、info --mermaid subgraph が動作する", () => {
    const work = join(temp, "wave11-tools");
    mkdirSync(work, { recursive: true });

    // 1. render --disable でノードをバイパスすると出力が変わる（確認用 *.disable.contact.png）。
    const normalOut = join(work, "normal");
    const disabledOut = join(work, "disabled");
    expect(runCli("render", "examples/shockwave.fx.json", "--out", normalOut).status).toBe(0);
    expect(runCli("render", "examples/shockwave.fx.json", "--disable", "glow", "--out", disabledOut).status).toBe(0);
    expect(
      Buffer.compare(
        readFileSync(join(normalOut, "shockwave.contact.png")),
        readFileSync(join(disabledOut, "shockwave.disable.contact.png")),
      ),
    ).not.toBe(0);

    // 2. render --diagnose が W_CLIPPED の原因ノードを自動特定し *.diagnose.json を出す。
    const clippedFile = join(work, "clipped.fx.json");
    writeFileSync(
      clippedFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 4, loop: true },
        nodes: {
          small: { type: "shape.circle", radius: 0.2 },
          huge: { type: "shape.circle", radius: 0.65 },
          mix: { type: "composite.layers", in1: "small", in2: "huge", mode: "max" },
          out: { type: "output.spritesheet", in: "mix" },
        },
      }),
    );
    const diagOut = join(work, "diag");
    const diagRes = runCli("render", clippedFile, "--out", diagOut, "--diagnose");
    expect(diagRes.status, diagRes.stderr).toBe(0);
    expect(diagRes.stdout).toContain("huge");
    const diagJson = JSON.parse(readFileSync(join(diagOut, "clipped.diagnose.json"), "utf8")) as {
      diagnostics: { warning: string; nodeId: string; nodeType: string }[];
    };
    expect(diagJson.diagnostics.some((d) => d.warning === "W_CLIPPED" && d.nodeId === "huge")).toBe(true);

    // 3. pack --all-variants --dedupe --max-size 512 --webp でマルチページ分割 & WebP 書き出し。
    const packDir = join(work, "atlas");
    const packRes = runCli(
      "pack",
      "examples/tonemap-bloom.fx.json",
      "--all-variants",
      "--out",
      packDir,
      "--name",
      "bursts",
      "--format",
      "texturepacker",
      "--trim",
      "--dedupe",
      "--max-size",
      "512",
      "--webp",
    );
    expect(packRes.status, packRes.stderr).toBe(0);
    const packFiles = listFiles(packDir);
    expect(packFiles.some((f) => f.endsWith(".png"))).toBe(true);
    expect(packFiles.some((f) => f.endsWith(".webp"))).toBe(true);
    expect(packFiles.some((f) => /^bursts-\d+\.png$/.test(f))).toBe(true);

    // 4. fxgraph build: 1 回目で描画＋キャッシュ保存、2 回目はキャッシュ 100% ヒット（ブラウザ未起動）。
    const buildDir = join(work, "proj");
    mkdirSync(buildDir, { recursive: true });
    const cfgPath = join(buildDir, "fxgraph.config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        cacheDir: ".fxgraph-cache",
        targets: [
          {
            name: "web",
            kind: "pack",
            inputs: [join(root, "examples/shockwave.fx.json")],
            out: "dist/web",
            format: "texturepacker",
            atlas: "fx",
            trim: true,
            dedupe: true,
          },
        ],
      }),
    );
    const build1 = runCli("build", cfgPath);
    expect(build1.status, build1.stderr).toBe(0);
    expect(existsSync(join(buildDir, "dist/web/fx.png"))).toBe(true);
    expect(existsSync(join(buildDir, ".fxgraph-cache"))).toBe(true);

    const build2 = runCli("build", cfgPath);
    expect(build2.status, build2.stderr).toBe(0);
    expect(build2.stdout).toContain("キャッシュヒット 1 件");
    expect(build2.stdout).toContain("再描画 0 件");

    // 5. info --mermaid で groups が subgraph として出力される。
    const infoRes = runCli("info", "examples/flow-metaball.fx.json", "--mermaid");
    expect(infoRes.status, infoRes.stderr).toBe(0);
    expect(infoRes.stdout).toContain("subgraph blobs");
    expect(infoRes.stdout).toContain("融合する液滴");

    // 6. スプライト加工プリセット & 共通部品ライブラリ。
    const presetsRes = runCli("presets", "sprite", "--json");
    expect(presetsRes.status, presetsRes.stderr).toBe(0);
    const spriteList = JSON.parse(presetsRes.stdout) as { name: string; kind: string }[];
    expect(spriteList.filter((p) => p.kind === "sprite").length).toBeGreaterThanOrEqual(6);

    const customSprite = join(work, "my-freeze.fx.json");
    const newRes = runCli("new", customSprite, "--from", "sprite-freeze", "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
    expect(newRes.status, newRes.stderr).toBe(0);
    expect(runCli("validate", customSprite).status).toBe(0);

    const partList = runCli("part", "list", "skills/fxgraph/parts/common.fx.json");
    expect(partList.status, partList.stderr).toBe(0);
    expect(partList.stdout).toContain("glowCore");
    expect(partList.stdout).toContain("bloomFinish");
  });

  it("Wave 12: output.webp・clips 多段書き出し・budget ガード・preview --interactive・アニメ --ref・fix / snapshot / verify / analyze", () => {
    const work = join(temp, "wave12");
    mkdirSync(work, { recursive: true });

    // 1. output.webp: フルアルファアニメーション WebP（RIFF WEBP / VP8X / ANIM / ANMF × 12）。
    const webpOut = join(work, "halftone");
    const webpRes = runCli("render", "examples/halftone-pop.fx.json", "--out", webpOut);
    expect(webpRes.status, webpRes.stderr).toBe(0);
    const webpBuf = readFileSync(join(webpOut, "halftone-pop.webp"));
    expect(webpBuf.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(webpBuf.subarray(8, 12).toString("ascii")).toBe("WEBP");
    expect(webpBuf.subarray(12, 16).toString("ascii")).toBe("VP8X");
    expect(webpBuf.toString("latin1").split("ANMF").length - 1).toBe(12);

    // 2. clips の Godot 4 / Aseprite / --codegen 書き出し。
    const godotDir = join(work, "godot-clips");
    mkdirSync(godotDir, { recursive: true });
    writeFileSync(join(godotDir, "project.godot"), "");
    const gdRes = runCli("render", "examples/refract-crystal.fx.json", "--export", godotDir, "--format", "godot", "--codegen", "gd");
    expect(gdRes.status, gdRes.stderr).toBe(0);
    const tres = readFileSync(join(godotDir, "refract-crystal.tres"), "utf8");
    expect(tres).toContain('"name": &"intro"');
    expect(tres).toContain('"name": &"loop"');
    expect(tres).toContain('"name": &"outro"');
    const gdCat = readFileSync(join(godotDir, "fxgraph_catalog.gd"), "utf8");
    expect(gdCat).toContain('"clips"');

    // 3. audit --budget ガード（フレーム上限超過で失敗、許容内なら成功）。
    const budgetFail = runCli("audit", "examples/ribbon-slash.fx.json", "--budget", "max-frames=8", "--strict");
    expect(budgetFail.status).toBe(1);
    expect(budgetFail.stdout).toContain("W_BUDGET");
    expect(budgetFail.stdout).toContain("フレーム数 16 が上限 8");
    const budgetPass = runCli("audit", "examples/ribbon-slash.fx.json", "--budget", "max-frames=32,max-texture=1024", "--strict");
    expect(budgetPass.status, budgetPass.stderr).toBe(0);

    // 4. preview --interactive: 外部 URL ゼロ＋プレイグラウンド HTML。
    const htmlPath = join(work, "playground.html");
    const prevRes = runCli("preview", "examples/ribbon-slash.fx.json", "--interactive", "--out", htmlPath);
    expect(prevRes.status, prevRes.stderr).toBe(0);
    const html = readFileSync(htmlPath, "utf8");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("プレイグラウンド");
    expect(html).toContain("pg-canvas");
    expect(html).toContain("slash_hit");

    // 5. アニメーション --ref（GIF と --ref-grid PNG シート）＋ fxgraph analyze。
    const sampleOut = join(work, "sample-gif");
    const sampleGifRes = runCli("render", "samples/burst-plain-comic.fx.json", "--out", sampleOut);
    expect(sampleGifRes.status, sampleGifRes.stderr).toBe(0);
    const gifPath = join(sampleOut, "burst-plain-comic.gif");
    const sheetPath = join(sampleOut, "burst-plain-comic.sheet.png");

    const animRefOut = join(work, "anim-ref");
    const animRefRes = runCli("render", "examples/ribbon-slash.fx.json", "--ref", gifPath, "--out", animRefOut);
    expect(animRefRes.status, animRefRes.stderr).toBe(0);
    expect(existsSync(join(animRefOut, "ribbon-slash.contact.png"))).toBe(true);

    const gridRefOut = join(work, "grid-ref");
    const gridRefRes = runCli("render", "examples/ribbon-slash.fx.json", "--ref", sheetPath, "--ref-grid", "4x3", "--out", gridRefOut);
    expect(gridRefRes.status, gridRefRes.stderr).toBe(0);
    expect(existsSync(join(gridRefOut, "ribbon-slash.contact.png"))).toBe(true);

    const analyzeGif = runCli("analyze", gifPath, "--json");
    expect(analyzeGif.status, analyzeGif.stderr).toBe(0);
    const aJson = JSON.parse(analyzeGif.stdout) as { frames: number; palette: { hex: string }[]; suggestedRamp: unknown[]; suggestedEvents: { frame: number }[]; peakFrame: number };
    expect(aJson.frames).toBe(12);
    expect(aJson.palette.length).toBeGreaterThanOrEqual(2);
    expect(aJson.suggestedRamp.length).toBeGreaterThanOrEqual(2);
    expect(aJson.suggestedEvents.length).toBeGreaterThanOrEqual(1);
    expect(aJson.peakFrame).toBeGreaterThanOrEqual(0);

    const analyzeSheet = runCli("analyze", sheetPath, "--cols", "4", "--rows", "3", "--json");
    expect(analyzeSheet.status, analyzeSheet.stderr).toBe(0);
    expect((JSON.parse(analyzeSheet.stdout) as { frames: number }).frames).toBe(12);

    // 6. fxgraph fix: 警告グラフを自動診断＆--apply で修復し前後比較シートを出力。
    const fixGraph = join(work, "warn-fix.fx.json");
    writeFileSync(
      fixGraph,
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 6, fps: 12, loop: false },
          nodes: {
            big: { type: "shape.circle", radius: 0.65 },
            tint: { type: "color.fill", in: "big", color: "#ff7722" },
            out: { type: "output.spritesheet", in: "tint" },
          },
        },
        null,
        2,
      ),
    );
    const fixDry = runCli("fix", fixGraph, "--json");
    expect(fixDry.status, fixDry.stderr).toBe(0);
    const fixDryJson = JSON.parse(fixDry.stdout) as { beforeWarnings: string[]; proposals: { action: string }[] };
    expect(fixDryJson.beforeWarnings).toContain("W_CLIPPED");
    expect(fixDryJson.proposals.length).toBeGreaterThan(0);

    const fixOutDir = join(work, "fix-out");
    const fixApply = runCli("fix", fixGraph, "--apply", "--out", fixOutDir, "--json");
    expect(fixApply.status, fixApply.stderr).toBe(0);
    const fixAfterJson = JSON.parse(fixApply.stdout) as { applied: boolean; afterWarnings: string[]; diffSheet?: string };
    expect(fixAfterJson.applied).toBe(true);
    expect(fixAfterJson.afterWarnings.length).toBeLessThan(fixDryJson.beforeWarnings.length);
    expect(fixAfterJson.diffSheet && existsSync(fixAfterJson.diffSheet)).toBe(true);
    expect(runCli("validate", fixGraph).status).toBe(0);

    // 6b. fxgraph fix: $param 式を含む半径パラメータを壊さずに式ごとスケーリングする。
    const exprFixGraph = join(work, "expr-fix.fx.json");
    writeFileSync(
      exprFixGraph,
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4, fps: 12, loop: false },
          params: { baseR: 0.65 },
          nodes: {
            big: { type: "shape.circle", radius: "$baseR" },
            tint: { type: "color.fill", in: "big", color: "#ff7722" },
            out: { type: "output.spritesheet", in: "tint" },
          },
        },
        null,
        2,
      ),
    );
    const exprFixApply = runCli("fix", exprFixGraph, "--apply", "--out", join(work, "expr-fix-out"), "--json");
    expect(exprFixApply.status, exprFixApply.stderr).toBe(0);
    const exprPatched = JSON.parse(readFileSync(exprFixGraph, "utf8")) as { nodes: { big: { radius: unknown } } };
    expect(String(exprPatched.nodes.big.radius)).toContain("$baseR");
    expect(runCli("validate", exprFixGraph).status).toBe(0);

    // 7. fxgraph snapshot & verify: 一致で成功、改変で失敗＋外部 URL ゼロの HTML 差分レポート。
    const snapGraph = join(work, "snap-target.fx.json");
    writeFileSync(snapGraph, readFileSync(join(root, "examples/ribbon-slash.fx.json"), "utf8"));
    const snapDir = join(work, "snaps");
    const snapRes = runCli("snapshot", snapGraph, "--dir", snapDir);
    expect(snapRes.status, snapRes.stderr).toBe(0);

    const verifyPass = runCli("verify", snapGraph, "--dir", snapDir);
    expect(verifyPass.status, verifyPass.stderr).toBe(0);

    // 変更して verify が回帰を検出し HTML レポートを出すことを確認。
    writeFileSync(snapGraph, readFileSync(snapGraph, "utf8").replace("#1ecbff", "#ff2255"));
    const reportHtml = join(work, "verify-report.html");
    const verifyFail = runCli("verify", snapGraph, "--dir", snapDir, "--report", reportHtml);
    expect(verifyFail.status).toBe(1);
    const reportContent = readFileSync(reportHtml, "utf8");
    expect(reportContent).not.toMatch(/https?:\/\//);
    expect(reportContent).toContain("snap-target");
  });

  it("Wave 13: 新 6 ノード（arc / star / shatter / lensFlare / edge / crt）と forceMap のピクセル検証", () => {
    const work = join(temp, "w13-nodes");
    mkdirSync(work, { recursive: true });
    const graphs: Record<string, unknown> = {
      "w13-arc": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          a: { type: "shape.arc", center: [0.5, 0.5], innerRadius: 0.1, outerRadius: 0.4, startAngle: -45, sweepAngle: 90, softness: 0 },
          out: { type: "output.spritesheet", in: "a" },
        },
      },
      "w13-star": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          s: { type: "shape.star", center: [0.5, 0.5], points: 4, outerRadius: 0.42, innerRadius: 0.1, sharpness: 0.5, softness: 0 },
          out: { type: "output.spritesheet", in: "s" },
        },
      },
      "w13-shatter0": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          c: { type: "shape.circle", radius: 0.25, softness: 0 },
          sh: { type: "distort.shatter", in: "c", cells: 5, progress: 0, edgeGap: 0, spread: 0.3, seed: 2 },
          out: { type: "output.spritesheet", in: "sh" },
        },
      },
      "w13-shatter6": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          c: { type: "shape.circle", radius: 0.25, softness: 0 },
          sh: { type: "distort.shatter", in: "c", cells: 5, progress: 0.6, edgeGap: 0.05, spread: 0.3, fade: 0.2, seed: 2 },
          out: { type: "output.spritesheet", in: "sh" },
        },
      },
      "w13-flare": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          c: { type: "shape.circle", radius: 0.08, softness: 0.01 },
          f: { type: "filter.lensFlare", in: "c", threshold: 0.4, intensity: 2.0, streakLength: 0.35, streakAngle: 0, rays: 0, ghosts: 0, tint: "#80e8ff" },
          out: { type: "output.spritesheet", in: "f" },
        },
      },
      "w13-edge": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          bg: { type: "shape.rect", width: 0.7, height: 0.7, softness: 0 },
          bgFill: { type: "color.fill", in: "bg", color: "#3060a0" },
          inner: { type: "shape.circle", radius: 0.18, softness: 0 },
          innerFill: { type: "color.fill", in: "inner", color: "#ffe040" },
          comp: { type: "composite.blend", a: "bgFill", b: "innerFill", mode: "normal" },
          e: { type: "filter.edge", in: "comp", mode: "color", threshold: 0.15, softness: 0.05, thicknessPx: 1.2, color: "#ffffff", only: true },
          out: { type: "output.spritesheet", in: "e" },
        },
      },
      "w13-crt": {
        version: 1,
        canvas: { size: [64, 64], frames: 1 },
        nodes: {
          r: { type: "shape.rect", width: 0.55, height: 0.55, softness: 0 },
          c: { type: "filter.crt", in: "r", scanlines: 0.7, lineDensity: 1, curvature: 0, chromatic: 2, vignette: 0, flicker: 0 },
          out: { type: "output.spritesheet", in: "c" },
        },
      },
      "w13-force0": {
        version: 1,
        canvas: { size: [64, 64], frames: 4, fps: 12, loop: false },
        nodes: {
          dot: { type: "shape.circle", radius: 0.12, softness: 0 },
          fieldBg: { type: "shape.rect", width: 1, height: 1, softness: 0 },
          field: { type: "color.fill", in: "fieldBg", color: "#ff8000" },
          sim: {
            type: "particle.simulate",
            in: "dot",
            forceMap: "field",
            forceStrength: 0,
            forceMode: "direction",
            count: 6,
            origin: [0.35, 0.5],
            area: [0, 0],
            speed: 0,
            life: 0.9,
            stagger: 0,
            scaleStart: 0.4,
            scaleEnd: 0.4,
            seed: 1,
          },
          out: { type: "output.spritesheet", in: "sim", columns: 4 },
        },
      },
      "w13-force1": {
        version: 1,
        canvas: { size: [64, 64], frames: 4, fps: 12, loop: false },
        nodes: {
          dot: { type: "shape.circle", radius: 0.12, softness: 0 },
          fieldBg: { type: "shape.rect", width: 1, height: 1, softness: 0 },
          field: { type: "color.fill", in: "fieldBg", color: "#ff8000" },
          sim: {
            type: "particle.simulate",
            in: "dot",
            forceMap: "field",
            forceStrength: 1.5,
            forceMode: "direction",
            count: 6,
            origin: [0.35, 0.5],
            area: [0, 0],
            speed: 0,
            life: 0.9,
            stagger: 0,
            scaleStart: 0.4,
            scaleEnd: 0.4,
            seed: 1,
          },
          out: { type: "output.spritesheet", in: "sim", columns: 4 },
        },
      },
    };
    for (const [name, graph] of Object.entries(graphs)) {
      writeFileSync(join(work, `${name}.fx.json`), JSON.stringify(graph, null, 2));
    }
    const batch = runCliIn(work, "render", ".");
    expect(batch.status, batch.stdout + batch.stderr).toBe(0);
    const loadImg = (name: string) => decodePng(readFileSync(join(work, "out", name, `${name}.sheet.png`)));
    const alphaAt = (img: { width: number; data: Uint8Array }, x: number, y: number): number => img.data[(y * img.width + x) * 4 + 3]!;

    // 1. shape.arc: 塗りつぶし扇形（右半分 -45°〜+45° のみ不透明、左半分は透明）
    const arcImg = loadImg("w13-arc");
    expect(alphaAt(arcImg, 48, 32)).toBe(255); // 右側扇の中
    expect(alphaAt(arcImg, 32, 32)).toBe(0); // innerRadius の内側穴
    expect(alphaAt(arcImg, 16, 32)).toBe(0); // 反対側（左）は透明

    // 2. shape.star: 4芒星（先端は不透明、斜め 45° の谷の外は透明）
    const starImg = loadImg("w13-star");
    expect(alphaAt(starImg, 32, 32)).toBe(255);
    expect(alphaAt(starImg, 50, 32)).toBe(255); // 右の鋭角先端（innerRadius=6.4px より十分外側）
    expect(alphaAt(starImg, 46, 46)).toBe(0); // 斜め 45° 方向はへこんで透明

    // 3. distort.shatter: progress=0 は元図形一致、progress=0.6 で破片が外へ飛散
    const shatter0 = loadImg("w13-shatter0");
    const shatter6 = loadImg("w13-shatter6");
    expect(alphaAt(shatter0, 32, 32)).toBe(255);
    expect(alphaAt(shatter0, 56, 32)).toBe(0);
    let outerPixels = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        if (Math.hypot(x - 32, y - 32) > 19 && alphaAt(shatter6, x, y) > 20) outerPixels++;
      }
    }
    expect(outerPixels).toBeGreaterThan(20);

    // 4. filter.lensFlare: 中央の高輝度点から水平アナモルフィック光条が左右へ伸びる
    const flareImg = loadImg("w13-flare");
    expect(alphaAt(flareImg, 46, 32)).toBeGreaterThan(20); // 水平線上に光条が伸びる
    expect(alphaAt(flareImg, 32, 54)).toBeLessThan(10); // 垂直遠方はほぼ暗い

    // 5. filter.edge: only=true で内部の明暗境界にも線画を抽出する
    const edgeImg = loadImg("w13-edge");
    expect(alphaAt(edgeImg, 32, 32)).toBe(0);
    expect(Math.max(alphaAt(edgeImg, 43, 32), alphaAt(edgeImg, 44, 32))).toBeGreaterThan(150);

    // 6. filter.crt: scanlines で行ごとに明暗差が生まれる
    const crtImg = loadImg("w13-crt");
    const yEven = crtImg.data[(32 * 64 + 32) * 4]!;
    const yOdd = crtImg.data[(33 * 64 + 32) * 4]!;
    expect(Math.abs(yEven - yOdd)).toBeGreaterThan(40);

    // 7. particle.simulate forceMap: R=255 の右向きフォース場で最終フレームの重心が右へ移動する
    const f0 = loadImg("w13-force0");
    const f1 = loadImg("w13-force1");
    const centroidX = (img: { width: number; data: Uint8Array }): number => {
      let sumX = 0;
      let sumA = 0;
      const xOffset = 64 * 2; // 3 フレーム目（index 2, t=0.667 < life=0.9）
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const a = alphaAt(img, xOffset + x, y);
          sumX += x * a;
          sumA += a;
        }
      }
      return sumA > 0 ? sumX / sumA : 0;
    };
    expect(centroidX(f1)).toBeGreaterThan(centroidX(f0) + 6);
  });

  it("Wave 13 パイプライン＆AI 協業: optimize・build scales（マルチ解像度）・score・recolor --from-image・新スプライト加工", () => {
    const work = join(temp, "w13-pipeline");
    mkdirSync(work, { recursive: true });

    // 1. fxgraph optimize: trim/dedupe 適用＋連続静止ホールドの --collapse-holds 畳み込み。
    const holdGraph = join(work, "hold-opt.fx.json");
    writeFileSync(
      holdGraph,
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 6, fps: 12, loop: false },
          events: [{ frame: 3, name: "hold_mid" }],
          clips: [{ name: "all", from: 0, to: 5 }],
          nodes: {
            c: { type: "shape.circle", radius: 0.16 },
            fill: { type: "color.fill", in: "c", color: "#38d8ff" },
            out: { type: "output.spritesheet", in: "fill" },
          },
        },
        null,
        2,
      ),
    );
    const optRes = runCli("optimize", holdGraph, "--collapse-holds", "--write", "--json");
    expect(optRes.status, optRes.stderr).toBe(0);
    const optJson = JSON.parse(optRes.stdout) as { files: { written: boolean; beforeFrames: number; afterFrames: number; appliedActions: string[] }[] };
    expect(optJson.files[0]?.written).toBe(true);
    expect(optJson.files[0]?.beforeFrames).toBe(6);
    expect(optJson.files[0]?.afterFrames).toBe(1);
    const optSaved = JSON.parse(readFileSync(holdGraph, "utf8")) as {
      canvas: { frames: number; frameDurations?: number[] };
      nodes: { out: { trim?: boolean; dedupe?: boolean } };
    };
    expect(optSaved.canvas.frames).toBe(1);
    expect(optSaved.canvas.frameDurations).toEqual([6]);
    expect(optSaved.nodes.out.trim).toBe(true);
    expect(runCli("validate", holdGraph).status).toBe(0);

    // 2. fxgraph build: scales: [1, 2] マルチ解像度一括ビルド（export + pack 両方）
    const multiOutExp = join(work, "multi-export");
    const multiOutPack = join(work, "multi-pack");
    const multiCfg = join(work, "fxgraph.config.json");
    writeFileSync(
      multiCfg,
      JSON.stringify(
        {
          version: 1,
          cacheDir: join(work, "cache"),
          targets: [
            {
              name: "exp-lod",
              kind: "export",
              inputs: [join(root, "examples/cyber-arc.fx.json")],
              out: multiOutExp,
              format: "sheet",
              scales: [1, 2],
              manifest: join(multiOutExp, "manifest.json"),
            },
            {
              name: "pack-lod",
              kind: "pack",
              inputs: [join(root, "examples/cyber-arc.fx.json")],
              out: multiOutPack,
              atlas: "vfx",
              format: "texturepacker",
              scales: [1, 2],
              manifest: join(multiOutPack, "manifest.json"),
            },
          ],
        },
        null,
        2,
      ),
    );
    const buildRes = runCli("build", multiCfg);
    expect(buildRes.status, buildRes.stderr).toBe(0);
    expect(existsSync(join(multiOutExp, "cyber-arc.sheet.png"))).toBe(true);
    expect(existsSync(join(multiOutExp, "cyber-arc@2x.sheet.png"))).toBe(true);
    const expManifest = JSON.parse(readFileSync(join(multiOutExp, "manifest.json"), "utf8")) as { assets: { name: string; scale?: number }[] };
    expect(expManifest.assets.map((a) => `${a.name}:${a.scale}`)).toEqual(["cyber-arc:1", "cyber-arc@2x:2"]);
    expect(existsSync(join(multiOutPack, "vfx.png"))).toBe(true);
    expect(existsSync(join(multiOutPack, "vfx@2x.png"))).toBe(true);

    // 3. fxgraph score: 定量ビジュアル品質スコア＆--min-score ゲート
    const scoreRes = runCli("score", "examples/shatter-flare.fx.json", "examples/vortex-force.fx.json", "--min-score", "75", "--json");
    expect(scoreRes.status, scoreRes.stderr).toBe(0);
    const scoreJson = JSON.parse(scoreRes.stdout) as { averageScore: number; files: { score: number; grade: string }[] };
    expect(scoreJson.averageScore).toBeGreaterThanOrEqual(80);
    expect(scoreJson.files.every((f) => f.score >= 75)).toBe(true);

    const scoreFail = runCli("score", "examples/cyber-arc.fx.json", "--min-score", "100");
    expect(scoreFail.status).toBe(1);

    // 4. fxgraph recolor --from-image: 実 PNG パレットを別グラフへ転写
    const fromImgOut = join(work, "from-img.fx.json");
    const recolorImg = runCli(
      "recolor",
      "examples/shatter-flare.fx.json",
      "--from-image",
      join(root, "skills/fxgraph/sprite-presets/assets/slime.png"),
      "--out",
      fromImgOut,
      "--json",
    );
    expect(recolorImg.status, recolorImg.stderr).toBe(0);
    expect(runCli("validate", fromImgOut).status).toBe(0);

    // 5. 新スプライト加工プリセット 3 種が new --from ... --image で動作する
    for (const preset of ["sprite-shatter", "sprite-comic-edge", "sprite-crt-glitch"]) {
      const target = join(work, `${preset}-custom.fx.json`);
      const nr = runCli("new", target, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(nr.status, nr.stderr).toBe(0);
      expect(runCli("validate", target).status).toBe(0);
    }
  });
});

describe("Wave 14（4 軸一括機能：新 6 ノード＋障害物衝突・extrude/MaxRects/jobs/Unity・Godot加算・evolve）", () => {
  it("新 6 ノード（curl / crescent / godRays / contour / painterly / truchet）と particle.simulate.colliderMask がピクセル仕様どおりに描画される", () => {
    const work = join(temp, "w14-nodes");
    const batchDir = join(work, "graphs");
    mkdirSync(batchDir, { recursive: true });
    const writeGraph = (name: string, graph: unknown): string => {
      const p = join(batchDir, `${name}.fx.json`);
      writeFileSync(p, JSON.stringify(graph, null, 2));
      return p;
    };

    // 1. noise.curl (vector & magnitude)
    writeGraph("w14-curl-vec", {
      version: 1,
      canvas: { size: [64, 64], frames: 2, fps: 12, loop: true },
      nodes: {
        c: { type: "noise.curl", scale: 3, octaves: 3, evolution: "t", loopPeriod: 2, strength: 1.5, mode: "vector", seed: 4 },
        out: { type: "output.spritesheet", in: "c" },
      },
    });
    writeGraph("w14-curl-mag", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "noise.curl", scale: 3, octaves: 3, strength: 1.5, mode: "magnitude", seed: 4 },
        out: { type: "output.spritesheet", in: "c" },
      },
    });

    // 2. shape.crescent（右側 +X に腹があり、左側 -X はくり抜かれて透明）
    writeGraph("w14-crescent", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        s: { type: "shape.crescent", center: [0.5, 0.5], outerRadius: 0.36, innerRadius: 0.3, offset: 0.16, angle: 0, softness: 0.005, innerSoftness: 0.005 },
        out: { type: "output.spritesheet", in: "s" },
      },
    });

    // 3. filter.godRays（明るい小円から周囲へ放射光柱が伸びる）
    writeGraph("w14-godrays", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        s: { type: "shape.circle", center: [0.5, 0.5], radius: 0.12, softness: 0.01 },
        f: { type: "color.fill", in: "s", color: "#ffffff" },
        g: { type: "filter.godRays", in: "f", center: [0.5, 0.5], threshold: 0.2, density: 0.8, decay: 0.95, weight: 2.0, samples: 24, tint: "#ffd060" },
        out: { type: "output.spritesheet", in: "g" },
      },
    });

    // 4. filter.contour（放射グラデーションから同心円状の等高線リングを抽出）
    writeGraph("w14-contour", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "gradient.radial", center: [0.5, 0.5], radius: 0.45 },
        c: { type: "filter.contour", in: "r", source: "luma", levels: 6, thickness: 0.2, softness: 0.02, color: "#48f0ff", only: true },
        out: { type: "output.spritesheet", in: "c" },
      },
    });

    // 5. filter.painterly（Kuwahara ブラシがピクセルを平滑化しつつ輪郭を保つ）
    writeGraph("w14-painterly-raw", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        n: { type: "noise.fbm", scale: 12, octaves: 4, seed: 3 },
        col: { type: "color.ramp", in: "n", stops: [[0, "#102040"], [0.5, "#ff7722"], [1, "#ffffaa"]] },
        out: { type: "output.spritesheet", in: "col" },
      },
    });
    writeGraph("w14-painterly-on", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        n: { type: "noise.fbm", scale: 12, octaves: 4, seed: 3 },
        col: { type: "color.ramp", in: "n", stops: [[0, "#102040"], [0.5, "#ff7722"], [1, "#ffffaa"]] },
        p: { type: "filter.painterly", in: "col", radiusPx: 3, sharpness: 8, mix: 1 },
        out: { type: "output.spritesheet", in: "p" },
      },
    });

    // 6. pattern.truchet（circuit モードが非ゼロかつ背景と線の両方を持つ）
    writeGraph("w14-truchet", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        t: { type: "pattern.truchet", mode: "circuit", cells: 4, thickness: 0.16, pulse: 0.5, phase: 0.25, seed: 3 },
        out: { type: "output.spritesheet", in: "t" },
      },
    });

    // 7. particle.simulate + colliderMask（壁に当たった粒は右側へ通り抜けず左へ跳ね返る）
    writeGraph("w14-collider", {
      version: 1,
      canvas: { size: [64, 64], frames: 6, fps: 12, loop: false },
      nodes: {
        wall: { type: "shape.rect", center: [0.65, 0.5], width: 0.25, height: 0.9, softness: 0 },
        dot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.05, softness: 0.005 },
        dotCol: { type: "color.fill", in: "dot", color: "#ffaa00" },
        subDot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.04, softness: 0.005 },
        subCol: { type: "color.fill", in: "subDot", color: "#00eeff" },
        sim: {
          type: "particle.simulate",
          in: "dotCol",
          subIn: "subCol",
          colliderMask: "wall",
          colliderBounce: 0.8,
          count: 8,
          origin: [0.25, 0.5],
          area: [0.02, 0.2],
          direction: 0,
          spread: 0,
          speed: 1.0,
          life: 1,
          stagger: 0,
          fadeIn: 0,
          fadeOut: 0,
          subTrigger: "collide",
          subCount: 2,
          subSpeed: 0.25,
          subLife: 0.5,
          seed: 5,
        },
        out: { type: "output.spritesheet", in: "sim" },
      },
    });

    const expDir = join(work, "exported");
    const batchRes = runCli("render", batchDir, "--export", expDir, "--format", "sheet", "--jobs", "2");
    expect(batchRes.status, `${batchRes.stdout}\n${batchRes.stderr}`).toBe(0);
    const loadImg = (name: string) => decodePng(readFileSync(join(expDir, `${name}.sheet.png`)));
    const alphaAt = (img: ReturnType<typeof decodePng>, x: number, y: number): number => img.data[(y * img.width + x) * 4 + 3]!;

    // 1. noise.curl: vector の R/G にばらつきがあり、magnitude は非ゼロ画素を持つ
    const curlVec = loadImg("w14-curl-vec");
    let minR = 255;
    let maxR = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const r = curlVec.data[(y * curlVec.width + x) * 4]!;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
    }
    expect(maxR - minR).toBeGreaterThan(40);
    const curlMag = loadImg("w14-curl-mag");
    let magSum = 0;
    for (let i = 0; i < curlMag.data.length; i += 4) magSum += curlMag.data[i]!;
    expect(magSum / (64 * 64)).toBeGreaterThan(20);

    // 2. shape.crescent: 右側腹 (x=48, y=32) は不透明、左側くり抜き部 (x=22, y=32) は透明
    const cres = loadImg("w14-crescent");
    expect(alphaAt(cres, 48, 32)).toBeGreaterThan(200);
    expect(alphaAt(cres, 22, 32)).toBeLessThan(10);

    // 3. filter.godRays: 円（半径 7.7px）より外側の (x=48, y=32) に光柱が伸びている
    const rays = loadImg("w14-godrays");
    expect(alphaAt(rays, 48, 32)).toBeGreaterThan(15);

    // 4. filter.contour: 非ゼロの等高線と透明な隙間が混在する
    const contour = loadImg("w14-contour");
    let litContour = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        if (alphaAt(contour, x, y) > 80) litContour++;
      }
    }
    expect(litContour).toBeGreaterThan(200);
    expect(litContour).toBeLessThan(3500);

    // 5. filter.painterly: 高周波ノイズの局所勾配エネルギーが明確に低下する（筆致による平坦化）
    const pRaw = loadImg("w14-painterly-raw");
    const pOn = loadImg("w14-painterly-on");
    const localDiff = (img: ReturnType<typeof decodePng>): number => {
      let sum = 0;
      for (let y = 4; y < 60; y++) {
        for (let x = 4; x < 60; x++) {
          const i = (y * img.width + x) * 4;
          const j = (y * img.width + x + 1) * 4;
          sum += Math.abs(img.data[i]! - img.data[j]!) + Math.abs(img.data[i + 1]! - img.data[j + 1]!);
        }
      }
      return sum;
    };
    expect(localDiff(pOn)).toBeLessThan(localDiff(pRaw) * 0.85);

    // 6. pattern.truchet: 線と余白の双方が存在する
    const tr = loadImg("w14-truchet");
    let trOpaque = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        if (alphaAt(tr, x, y) > 100) trOpaque++;
      }
    }
    expect(trOpaque).toBeGreaterThan(250);
    expect(trOpaque).toBeLessThan(3600);

    // 7. colliderMask: 最終フレームで壁の奥（x >= 52）へ突き抜けた画素がなく、衝突後のフレーム（1〜4）に子粒のシアン成分が出現している
    const col = loadImg("w14-collider");
    const colMeta = JSON.parse(readFileSync(join(expDir, "w14-collider.sheet.json"), "utf8")) as {
      rects: [number, number, number, number][];
    };
    const [fx5, fy5] = colMeta.rects[5]!;
    let beyondWall = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 52; x < 64; x++) {
        const idx = ((fy5 + y) * col.width + (fx5 + x)) * 4;
        if (col.data[idx + 3]! > 40) beyondWall++;
      }
    }
    let cyanSub = 0;
    for (let f = 1; f <= 4; f++) {
      const [fx, fy] = colMeta.rects[f]!;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const idx = ((fy + y) * col.width + (fx + x)) * 4;
          const r = col.data[idx]!;
          const b = col.data[idx + 2]!;
          const a = col.data[idx + 3]!;
          if (b > r + 40 && a > 40) cyanSub++;
        }
      }
    }
    expect(beyondWall).toBe(0);
    expect(cyanSub).toBeGreaterThan(5);
  });

  it("Wave 14 パイプライン＆AI 協業: --jobs 2 決定性・--extrude / --packer maxrects / --format unity・Godot .additive.tres・evolve・共通部品 10 種", () => {
    const work = join(temp, "w14-pipeline");
    mkdirSync(work, { recursive: true });

    // 1. --jobs 1 と --jobs 2 の書き出し PNG がバイト単位で完全一致する（決定性保証）
    const j1Dir = join(work, "j1");
    const j2Dir = join(work, "j2");
    const r1 = runCli("render", "examples/painterly-crescent.fx.json", "examples/truchet-contour.fx.json", "--export", j1Dir, "--format", "sheet", "--jobs", "1");
    const r2 = runCli("render", "examples/painterly-crescent.fx.json", "examples/truchet-contour.fx.json", "--export", j2Dir, "--format", "sheet", "--jobs", "2");
    expect(r1.status, r1.stderr).toBe(0);
    expect(r2.status, r2.stderr).toBe(0);
    expect(readFileSync(join(j1Dir, "painterly-crescent.sheet.png"))).toEqual(readFileSync(join(j2Dir, "painterly-crescent.sheet.png")));
    expect(readFileSync(join(j1Dir, "truchet-contour.sheet.png"))).toEqual(readFileSync(join(j2Dir, "truchet-contour.sheet.png")));

    // 2. pack --extrude 2 --packer maxrects --format unity --jobs 2
    const unityDir = join(work, "unity-pack");
    const packRes = runCli(
      "pack",
      "examples/painterly-crescent.fx.json",
      "examples/curl-collider.fx.json",
      "--out",
      unityDir,
      "--name",
      "w14atlas",
      "--trim",
      "--extrude",
      "2",
      "--packer",
      "maxrects",
      "--format",
      "unity",
      "--jobs",
      "2",
    );
    expect(packRes.status, packRes.stderr).toBe(0);
    expect(existsSync(join(unityDir, "w14atlas.png"))).toBe(true);
    const tpsheet = readFileSync(join(unityDir, "w14atlas.tpsheet"), "utf8");
    expect(tpsheet).toContain(":format=40300");
    expect(tpsheet).toContain("painterly-crescent_00;");
    expect(tpsheet).toContain("curl-collider_00;");
    const unityMeta = JSON.parse(readFileSync(join(unityDir, "w14atlas.unity.json"), "utf8")) as {
      animations: Record<string, { frames: string[] }>;
    };
    expect(unityMeta.animations["painterly-crescent"]?.frames.length).toBe(14);
    expect(unityMeta.animations["curl-collider"]?.frames.length).toBe(14);

    // 3. Godot 4 書き出しで additive: true グラフに .additive.tres が自動同梱される
    const godotDir = join(work, "godot-add");
    mkdirSync(godotDir, { recursive: true });
    writeFileSync(join(godotDir, "project.godot"), "config_version=5\n");
    const gdRes = runCli("render", "examples/trim-additive.fx.json", "--export", godotDir, "--format", "godot");
    expect(gdRes.status, gdRes.stderr).toBe(0);
    expect(existsSync(join(godotDir, "trim-additive.tres"))).toBe(true);
    const addTres = readFileSync(join(godotDir, "trim-additive.additive.tres"), "utf8");
    expect(addTres).toContain('type="CanvasItemMaterial"');
    expect(addTres).toContain("blend_mode = 1");

    // 4. fxgraph evolve: 決定的変異探索・採点ランキング・比較シート生成・--save-variants 書き戻し
    const evolveGraph = join(work, "evolve-target.fx.json");
    copyFileSync(join(root, "examples/painterly-crescent.fx.json"), evolveGraph);
    const evolveOut = join(work, "evolve-out");
    const evoRes = runCli("evolve", evolveGraph, "--count", "4", "--mutate", "0.3", "--seed", "7", "--out", evolveOut, "--save-variants", "2", "--jobs", "2", "--json");
    expect(evoRes.status, evoRes.stderr).toBe(0);
    const evoJson = JSON.parse(evoRes.stdout) as {
      candidates: { rank: number; score: number }[];
      savedVariants: string[];
      contactSheet: string;
    };
    // base + 4 変異 = 5 候補
    expect(evoJson.candidates).toHaveLength(5);
    expect(evoJson.candidates[0]!.score).toBeGreaterThanOrEqual(evoJson.candidates[4]!.score);
    expect(evoJson.savedVariants).toHaveLength(2);
    expect(existsSync(evoJson.contactSheet)).toBe(true);
    expect(runCli("validate", evolveGraph).status).toBe(0);
    const evolvedSaved = JSON.parse(readFileSync(evolveGraph, "utf8")) as { variants: Record<string, unknown> };
    for (const vName of evoJson.savedVariants) {
      expect(evolvedSaved.variants[vName]).toBeDefined();
    }

    // 5. 共通部品ライブラリ 20 部品以上すべてが part list で取得できる
    const commonParts = JSON.parse(runCli("part", "list", "skills/fxgraph/parts/common.fx.json", "--json").stdout) as { name: string }[];
    expect(commonParts.length).toBeGreaterThanOrEqual(20);
  });
});

describe("Wave 15（新 6 ノード＋targetMask・新スプライト加工 3 種）", () => {
  it("新 6 ノード（sdf / crack / spiral / ridged / speedlines / pixelSort）と particle.simulate.targetMask がピクセル仕様どおりに描画される", () => {
    const work = join(temp, "w15-nodes");
    const batchDir = join(work, "graphs");
    mkdirSync(batchDir, { recursive: true });
    const writeGraph = (name: string, graph: unknown): string => {
      const p = join(batchDir, `${name}.fx.json`);
      writeFileSync(p, JSON.stringify(graph, null, 2));
      return p;
    };

    // 1. filter.sdf (outside / inside / signed)
    for (const mode of ["outside", "inside", "signed"] as const) {
      writeGraph(`w15-sdf-${mode}`, {
        version: 1,
        canvas: { size: [64, 64], frames: 1, fps: 12 },
        nodes: {
          c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.22, softness: 0.005 },
          s: { type: "filter.sdf", in: "c", mode, maxDistancePx: 14, threshold: 0.5, falloff: 1.0 },
          out: { type: "output.spritesheet", in: "s" },
        },
      });
    }

    // 2. shape.crack (progress=0.25 vs progress=1.0)
    writeGraph("w15-crack-early", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        k: { type: "shape.crack", center: [0.5, 0.5], branches: 6, forks: 2, length: 0.4, width: 0.03, progress: 0.25, seed: 3 },
        out: { type: "output.spritesheet", in: "k" },
      },
    });
    writeGraph("w15-crack-full", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        k: { type: "shape.crack", center: [0.5, 0.5], branches: 6, forks: 2, length: 0.4, width: 0.03, progress: 1.0, seed: 3 },
        out: { type: "output.spritesheet", in: "k" },
      },
    });

    // 3. shape.spiral（中央が抜けて多腕螺旋が描かれる）
    writeGraph("w15-spiral", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        sp: { type: "shape.spiral", center: [0.5, 0.5], arms: 3, turns: 1.5, innerRadius: 0.14, outerRadius: 0.4, width: 0.04, softness: 0.005 },
        out: { type: "output.spritesheet", in: "sp" },
      },
    });

    // 4. noise.ridged（非平坦な尾根＋evolution 0 と 1 で完全一致するシームレス周期）
    writeGraph("w15-ridged", {
      version: 1,
      canvas: { size: [64, 64], frames: 2, fps: 12, loop: false },
      nodes: {
        r: { type: "noise.ridged", scale: 4, octaves: 4, sharpness: 2.5, evolution: "t", loopPeriod: 2, seed: 5 },
        out: { type: "output.spritesheet", in: "r" },
      },
    });

    // 5. pattern.speedlines（radial の中心空き＋parallel の平行線）
    writeGraph("w15-speed-radial", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        sl: { type: "pattern.speedlines", mode: "radial", center: [0.5, 0.5], density: 32, innerRadius: 0.28, thickness: 0.42, seed: 2 },
        out: { type: "output.spritesheet", in: "sl" },
      },
    });
    writeGraph("w15-speed-parallel", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        sl: { type: "pattern.speedlines", mode: "parallel", angle: 15, density: 28, thickness: 0.4, seed: 2 },
        out: { type: "output.spritesheet", in: "sl" },
      },
    });

    // 6. filter.pixelSort（右向きソートで画素質量を保ちつつ輝度単調増加が強まる）
    writeGraph("w15-sort-raw", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        n: { type: "noise.fbm", scale: 10, octaves: 4, seed: 9 },
        c: { type: "color.ramp", in: "n", stops: [[0, "#101828"], [0.5, "#dd5522"], [1, "#ffffcc"]] },
        out: { type: "output.spritesheet", in: "c" },
      },
    });
    writeGraph("w15-sort-on", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        n: { type: "noise.fbm", scale: 10, octaves: 4, seed: 9 },
        c: { type: "color.ramp", in: "n", stops: [[0, "#101828"], [0.5, "#dd5522"], [1, "#ffffcc"]] },
        ps: { type: "filter.pixelSort", in: "c", direction: "right", minLuma: 0.0, maxLuma: 1.0, lengthPx: 16, strength: 1.0, seed: 1 },
        out: { type: "output.spritesheet", in: "ps" },
      },
    });

    // 7. particle.simulate + targetMask（左側の粒群が右側シルエットへ集合する）
    for (const strength of [0, 8] as const) {
      writeGraph(`w15-target-${strength}`, {
        version: 1,
        canvas: { size: [64, 64], frames: 8, fps: 16, loop: false },
        nodes: {
          goal: { type: "shape.circle", center: [0.78, 0.5], radius: 0.09, softness: 0.005 },
          dot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.06, softness: 0.01 },
          dotCol: { type: "color.fill", in: "dot", color: "#55eeff" },
          sim: {
            type: "particle.simulate",
            in: "dotCol",
            targetMask: "goal",
            targetStrength: strength,
            targetDamping: 0.9,
            count: 24,
            origin: [0.22, 0.5],
            area: [0.12, 0.36],
            speed: 0.05,
            spread: 360,
            life: 1,
            stagger: 0,
            fadeIn: 0,
            fadeOut: 0,
            seed: 4,
          },
          out: { type: "output.spritesheet", in: "sim" },
        },
      });
    }

    const expDir = join(work, "exported");
    const batchRes = runCli("render", batchDir, "--export", expDir, "--format", "sheet", "--jobs", "2");
    expect(batchRes.status, `${batchRes.stdout}\n${batchRes.stderr}`).toBe(0);
    const loadImg = (name: string) => decodePng(readFileSync(join(expDir, `${name}.sheet.png`)));
    const rgbaAt = (img: ReturnType<typeof decodePng>, x: number, y: number): [number, number, number, number] => {
      const i = (y * img.width + x) * 4;
      return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!, img.data[i + 3]!];
    };
    const countLit = (img: ReturnType<typeof decodePng>, thresh = 60): number => {
      let n = 0;
      for (let i = 3; i < img.data.length; i += 4) if (img.data[i]! > thresh) n++;
      return n;
    };

    // 1. filter.sdf（プリマルチプライド白マスク vec4(v) → 書き出し PNG では alpha チャンネルが距離場値）
    const sdfOut = loadImg("w15-sdf-outside");
    expect(rgbaAt(sdfOut, 32, 32)[3]).toBeGreaterThan(240);
    expect(rgbaAt(sdfOut, 50, 32)[3]).toBeGreaterThan(40);
    expect(rgbaAt(sdfOut, 50, 32)[3]).toBeLessThan(230);
    expect(rgbaAt(sdfOut, 2, 2)[3]).toBeLessThan(5);

    const sdfIn = loadImg("w15-sdf-inside");
    expect(rgbaAt(sdfIn, 32, 32)[3]).toBeGreaterThan(rgbaAt(sdfIn, 43, 32)[3]);
    expect(rgbaAt(sdfIn, 43, 32)[3]).toBeGreaterThan(10);
    expect(rgbaAt(sdfIn, 56, 32)[3]).toBeLessThan(5);

    const sdfSigned = loadImg("w15-sdf-signed");
    expect(rgbaAt(sdfSigned, 32, 32)[3]).toBeGreaterThan(170);
    expect(rgbaAt(sdfSigned, 4, 4)[3]).toBeLessThan(60);

    // 2. shape.crack（progress=0.25 では中心付近のみ、progress=1.0 で外側半径 r > 12px へ伸びる）
    const crackEarlyImg = loadImg("w15-crack-early");
    const crackFullImg = loadImg("w15-crack-full");
    const crackEarly = countLit(crackEarlyImg, 40);
    const crackFull = countLit(crackFullImg, 40);
    const countOuter = (img: ReturnType<typeof decodePng>): number => {
      let n = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          if (Math.hypot(x - 32, y - 32) > 12 && rgbaAt(img, x, y)[3] > 40) n++;
        }
      }
      return n;
    };
    expect(crackEarly).toBeGreaterThan(25);
    expect(crackFull).toBeGreaterThan(crackEarly * 1.5);
    expect(countOuter(crackEarlyImg)).toBe(0);
    expect(countOuter(crackFullImg)).toBeGreaterThan(5);

    // 3. shape.spiral
    const spiral = loadImg("w15-spiral");
    expect(rgbaAt(spiral, 32, 32)[3]).toBeLessThan(10);
    const spiralLit = countLit(spiral, 80);
    expect(spiralLit).toBeGreaterThan(250);
    expect(spiralLit).toBeLessThan(3200);

    // 4. noise.ridged（2 フレーム横並び：フレーム 0 とフレーム 1 が完全一致かつコントラスト十分）
    const ridged = loadImg("w15-ridged");
    let minV = 255;
    let maxV = 0;
    let diffLoop = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const v0 = rgbaAt(ridged, x, y)[0];
        const v1 = rgbaAt(ridged, x + 64, y)[0];
        if (v0 < minV) minV = v0;
        if (v0 > maxV) maxV = v0;
        diffLoop += Math.abs(v0 - v1);
      }
    }
    expect(maxV - minV).toBeGreaterThan(120);
    expect(diffLoop).toBe(0);

    // 5. pattern.speedlines
    const speedRad = loadImg("w15-speed-radial");
    expect(rgbaAt(speedRad, 32, 32)[3]).toBeLessThan(10);
    const speedRadLit = countLit(speedRad, 80);
    expect(speedRadLit).toBeGreaterThan(200);
    expect(speedRadLit).toBeLessThan(3200);
    const speedParLit = countLit(loadImg("w15-speed-parallel"), 80);
    expect(speedParLit).toBeGreaterThan(300);
    expect(speedParLit).toBeLessThan(3600);

    // 6. filter.pixelSort
    const sortRaw = loadImg("w15-sort-raw");
    const sortOn = loadImg("w15-sort-on");
    const monoScore = (img: ReturnType<typeof decodePng>): { lumaSum: number; ascDiff: number } => {
      let lumaSum = 0;
      let asc = 0;
      let desc = 0;
      const luma = (x: number, y: number): number => {
        const [r, g, b] = rgbaAt(img, x, y);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const l = luma(x, y);
          lumaSum += l;
          if (x + 1 < 64) {
            const nr = luma(x + 1, y);
            if (nr > l + 0.5) asc++;
            else if (nr < l - 0.5) desc++;
          }
        }
      }
      return { lumaSum, ascDiff: asc - desc };
    };
    const mRaw = monoScore(sortRaw);
    const mOn = monoScore(sortOn);
    // 全画素の合計輝度がほぼ保存される（bijective 置換）。
    expect(Math.abs(mOn.lumaSum - mRaw.lumaSum) / mRaw.lumaSum).toBeLessThan(0.02);
    // 右向きソートで右隣が明るいペアが大幅に増加する。
    expect(mOn.ascDiff).toBeGreaterThan(mRaw.ascDiff + 800);

    // 7. particle.simulate + targetMask
    const tOff = loadImg("w15-target-0");
    const tOn = loadImg("w15-target-8");
    const tOffMeta = JSON.parse(readFileSync(join(expDir, "w15-target-0.sheet.json"), "utf8")) as {
      rects: [number, number, number, number][];
    };
    const tOnMeta = JSON.parse(readFileSync(join(expDir, "w15-target-8.sheet.json"), "utf8")) as {
      rects: [number, number, number, number][];
    };
    const rightHalfLit = (img: ReturnType<typeof decodePng>, rect: [number, number, number, number]): number => {
      const [rx, ry] = rect;
      let lit = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 40; x < 64; x++) {
          if (rgbaAt(img, rx + x, ry + y)[3] > 60) lit++;
        }
      }
      return lit;
    };
    const rightOff = rightHalfLit(tOff, tOffMeta.rects[6]!);
    const rightOn = rightHalfLit(tOn, tOnMeta.rects[6]!);
    expect(rightOn).toBeGreaterThan(100);
    expect(rightOn).toBeGreaterThan(rightOff * 4 + 50);

    // 8. 新スプライト加工プリセット 3 種（計 12 種）
    const presetsRes = runCli("presets", "sprite", "--json");
    expect(presetsRes.status, presetsRes.stderr).toBe(0);
    const spriteList = (JSON.parse(presetsRes.stdout) as { name: string; kind: string }[]).filter((p) => p.kind === "sprite");
    expect(spriteList.length).toBeGreaterThanOrEqual(12);
    for (const preset of ["sprite-sdf-aura", "sprite-pixel-sort", "sprite-speed-impact"]) {
      expect(spriteList.some((p) => p.name === preset), preset).toBe(true);
      const outGraph = join(work, `${preset}.fx.json`);
      const newRes = runCli("new", outGraph, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(newRes.status, `${preset}: ${newRes.stderr}`).toBe(0);
      expect(runCli("validate", outGraph).status, preset).toBe(0);
    }
  });
});

describe("Wave 16（新 6 ノード＋軌跡リボン/エッジ放出・ヒットボックス/C#/減色/バイト予算/verify --update --markdown・draft/lint/共通部品15種/新スプライト3種）", () => {
  it("新 6 ノード（warp / drop / ripple / smear / relight / bokeh）と particle.simulate（emitMaskMode: edge / trailSteps）がピクセル仕様どおりに描画される", () => {
    const work = join(temp, "w16-nodes");
    const batchDir = join(work, "graphs");
    mkdirSync(batchDir, { recursive: true });
    const writeGraph = (name: string, graph: unknown): string => {
      const p = join(batchDir, `${name}.fx.json`);
      writeFileSync(p, JSON.stringify(graph, null, 2));
      return p;
    };

    // 1. noise.warp（シームレスループ & 非一定パターン）
    writeGraph("w16-warp", {
      version: 1,
      canvas: { size: [64, 64], frames: 4, fps: 12, loop: true },
      nodes: {
        w: { type: "noise.warp", scale: 3, octaves: 3, stages: 2, warpStrength: 1.4, evolution: "t", loopPeriod: 2, seed: 5 },
        out: { type: "output.spritesheet", in: "w" },
      },
    });

    // 2. shape.drop（直立 vs 湾曲 bend）
    writeGraph("w16-drop-straight", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        d: { type: "shape.drop", center: [0.5, 0.5], length: 0.65, width: 0.34, taper: 0.75, bend: 0, softness: 0.01 },
        out: { type: "output.spritesheet", in: "d" },
      },
    });
    writeGraph("w16-drop-bent", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        d: { type: "shape.drop", center: [0.5, 0.5], length: 0.65, width: 0.34, taper: 0.75, bend: 0.55, softness: 0.01 },
        out: { type: "output.spritesheet", in: "d" },
      },
    });

    // 3. pattern.ripple（多重波源干渉 & 位相ループ）
    writeGraph("w16-ripple", {
      version: 1,
      canvas: { size: [64, 64], frames: 4, fps: 12, loop: true },
      nodes: {
        r: { type: "pattern.ripple", center: [0.5, 0.5], sources: 3, spread: 0.14, frequency: 10, phase: "t", decay: 2.5, contrast: 1.5, seed: 2 },
        out: { type: "output.spritesheet", in: "r" },
      },
    });

    // 4. distort.smear（右向き移動 angle=0 は左後方へ尾を引き、右前方は伸ばさない）
    writeGraph("w16-smear-raw", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.65, 0.5], radius: 0.1, softness: 0.008 },
        f: { type: "color.fill", in: "c", color: "#38f0ff" },
        out: { type: "output.spritesheet", in: "f" },
      },
    });
    writeGraph("w16-smear-on", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.65, 0.5], radius: 0.1, softness: 0.008 },
        f: { type: "color.fill", in: "c", color: "#38f0ff" },
        s: { type: "distort.smear", in: "f", angle: 0, length: 0.32, streak: 0.5, density: 18, fade: 0.4, samples: 16, seed: 1 },
        out: { type: "output.spritesheet", in: "s" },
      },
    });

    // 5. filter.relight（normal 未接続の自動法線 & filter.normalMap 接続）
    writeGraph("w16-relight-auto", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.34, softness: 0.01 },
        f: { type: "color.fill", in: "c", color: "#4090e0" },
        l: { type: "filter.relight", in: "f", lightPos: [0.22, 0.22], lightZ: 0.25, lightColor: "#ffffff", intensity: 2.0, radius: 0.85, specular: 0.9, ambient: 0.15, rim: 0.4, smoothPx: 6 },
        out: { type: "output.spritesheet", in: "l" },
      },
    });
    writeGraph("w16-relight-norm", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.34, softness: 0.01 },
        f: { type: "color.fill", in: "c", color: "#4090e0" },
        n: { type: "filter.normalMap", in: "c", bevelPx: 8, strength: 2.5, channel: "alpha", keepAlpha: true },
        l: { type: "filter.relight", in: "f", normal: "n", lightPos: [0.22, 0.22], lightZ: 0.25, lightColor: "#ffffff", intensity: 2.0, radius: 0.85, specular: 0.9, ambient: 0.15, rim: 0.4 },
        out: { type: "output.spritesheet", in: "l" },
      },
    });

    // 6. filter.bokeh（点光源が半径 radiusPx の玉ボケ円盤へ拡張される）
    writeGraph("w16-bokeh-raw", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.03, softness: 0.005 },
        f: { type: "color.fill", in: "c", color: "#ffffff" },
        out: { type: "output.spritesheet", in: "f" },
      },
    });
    writeGraph("w16-bokeh-on", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.03, softness: 0.005 },
        f: { type: "color.fill", in: "c", color: "#ffffff" },
        b: { type: "filter.bokeh", in: "f", radiusPx: 10, blades: 6, threshold: 0.2, boost: 3.0, rings: 4 },
        out: { type: "output.spritesheet", in: "b" },
      },
    });

    // 7. particle.simulate + emitMaskMode: fill vs edge
    for (const mode of ["fill", "edge"] as const) {
      writeGraph(`w16-mask-${mode}`, {
        version: 1,
        canvas: { size: [64, 64], frames: 2, fps: 12, loop: false },
        nodes: {
          disc: { type: "shape.circle", center: [0.5, 0.5], radius: 0.34, softness: 0.005 },
          dot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.025, softness: 0.005 },
          p: {
            type: "particle.simulate",
            in: "dot",
            emitMask: "disc",
            emitMaskMode: mode,
            count: 96,
            speed: 0,
            life: 1,
            stagger: 0,
            fadeIn: 0,
            fadeOut: 0,
            mode: "max",
            seed: 4,
          },
          out: { type: "output.spritesheet", in: "p" },
        },
      });
    }

    // 8. particle.simulate + trailSteps: 0 vs 6
    for (const steps of [0, 6] as const) {
      writeGraph(`w16-trail-${steps}`, {
        version: 1,
        canvas: { size: [64, 64], frames: 8, fps: 16, loop: false },
        nodes: {
          dot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.022, softness: 0.005 },
          p: {
            type: "particle.simulate",
            in: "dot",
            count: 10,
            origin: [0.22, 0.55],
            direction: -25,
            spread: 30,
            speed: 0.85,
            gravity: [0, 1.5],
            life: 1,
            stagger: 0,
            fadeIn: 0,
            fadeOut: 0,
            trailSteps: steps,
            trailWidth: 0.018,
            trailTaper: 0.7,
            mode: "max",
            seed: 3,
          },
          out: { type: "output.spritesheet", in: "p" },
        },
      });
    }

    const expDir = join(work, "export");
    const res = runCli("render", batchDir, "--export", expDir, "--format", "sheet");
    expect(res.status, res.stderr).toBe(0);

    const loadImg = (name: string): ReturnType<typeof decodePng> => decodePng(readFileSync(join(expDir, `${name}.sheet.png`)));
    const rgbaAt = (img: ReturnType<typeof decodePng>, x: number, y: number): [number, number, number, number] => {
      const o = (y * img.width + x) * 4;
      return [img.data[o]!, img.data[o + 1]!, img.data[o + 2]!, img.data[o + 3]!];
    };
    const lumaAt = (img: ReturnType<typeof decodePng>, x: number, y: number): number => {
      const [r, g, b, a] = rgbaAt(img, x, y);
      return ((0.2126 * r + 0.7152 * g + 0.0722 * b) * a) / 255;
    };
    const countLit = (img: ReturnType<typeof decodePng>, threshold = 20, rect?: [number, number, number, number]): number => {
      const [rx, ry, rw, rh] = rect ?? [0, 0, img.width, img.height];
      let lit = 0;
      for (let y = ry; y < ry + rh; y++) {
        for (let x = rx; x < rx + rw; x++) {
          if (rgbaAt(img, x, y)[3] > threshold) lit++;
        }
      }
      return lit;
    };

    // 1. noise.warp: 非定数でフレーム間変化あり
    const warp = loadImg("w16-warp");
    let wMin = 255;
    let wMax = 0;
    let wDiff = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const v0 = rgbaAt(warp, x, y)[0];
        const v1 = rgbaAt(warp, x + 64, y)[0];
        if (v0 < wMin) wMin = v0;
        if (v0 > wMax) wMax = v0;
        wDiff += Math.abs(v0 - v1);
      }
    }
    expect(wMax - wMin).toBeGreaterThan(80);
    expect(wDiff / (64 * 64)).toBeGreaterThan(3);

    // 2. shape.drop: 上端は腹より細く、bend > 0 で重心が横へずれる
    const dropS = loadImg("w16-drop-straight");
    const dropB = loadImg("w16-drop-bent");
    let topW = 0;
    let bellyW = 0;
    for (let x = 0; x < 64; x++) {
      if (rgbaAt(dropS, x, 18)[3] > 128) topW++;
      if (rgbaAt(dropS, x, 40)[3] > 128) bellyW++;
    }
    expect(topW).toBeGreaterThan(0);
    expect(bellyW).toBeGreaterThan(topW + 4);
    const centroidX = (img: ReturnType<typeof decodePng>): number => {
      let sx = 0;
      let sw = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const a = rgbaAt(img, x, y)[3];
          sx += x * a;
          sw += a;
        }
      }
      return sx / Math.max(sw, 1);
    };
    expect(Math.abs(centroidX(dropB) - centroidX(dropS))).toBeGreaterThan(1.5);

    // 3. pattern.ripple: 干渉明暗差あり & 位相進行で変化（白プリマルチプライド出力のため alpha チャネルで波高を検証）
    const rip = loadImg("w16-ripple");
    let rMin = 255;
    let rMax = 0;
    let rDiff = 0;
    for (let y = 8; y < 56; y++) {
      for (let x = 8; x < 56; x++) {
        const v0 = rgbaAt(rip, x, y)[3];
        const v1 = rgbaAt(rip, x + 64, y)[3];
        if (v0 < rMin) rMin = v0;
        if (v0 > rMax) rMax = v0;
        rDiff += Math.abs(v0 - v1);
      }
    }
    expect(rMax - rMin).toBeGreaterThan(100);
    expect(rDiff / (48 * 48)).toBeGreaterThan(8);

    // 4. distort.smear: 右向き移動（angle=0）は左側（x < 34）へ尾を伸ばし、右端（x > 50）へは伸びない
    const smearRaw = loadImg("w16-smear-raw");
    const smearOn = loadImg("w16-smear-on");
    const leftRaw = countLit(smearRaw, 20, [14, 0, 20, 64]);
    const leftOn = countLit(smearOn, 20, [14, 0, 20, 64]);
    const rightOn = countLit(smearOn, 20, [52, 0, 12, 64]);
    expect(leftRaw).toBe(0);
    expect(leftOn).toBeGreaterThan(60);
    expect(rightOn).toBe(0);

    // 5. filter.relight: 自動法線・法線マップ接続の両方で左上象限が右下象限より明確に明るい
    for (const key of ["w16-relight-auto", "w16-relight-norm"] as const) {
      const img = loadImg(key);
      let tl = 0;
      let br = 0;
      for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) tl += lumaAt(img, x, y);
      for (let y = 32; y < 48; y++) for (let x = 32; x < 48; x++) br += lumaAt(img, x, y);
      expect(tl, key).toBeGreaterThan(br * 1.4);
    }

    // 6. filter.bokeh: 点光源から大きな円盤へ広がる
    const bokehRaw = loadImg("w16-bokeh-raw");
    const bokehOn = loadImg("w16-bokeh-on");
    expect(countLit(bokehOn, 25)).toBeGreaterThan(countLit(bokehRaw, 25) * 8);

    // 7. particle.simulate + emitMaskMode: "edge" は円盤の中央内部が空で、外周リング付近に集中
    const mFill = loadImg("w16-mask-fill");
    const mEdge = loadImg("w16-mask-edge");
    const innerFill = countLit(mFill, 30, [24, 24, 16, 16]);
    const innerEdge = countLit(mEdge, 30, [24, 24, 16, 16]);
    expect(innerFill).toBeGreaterThan(25);
    expect(innerEdge).toBe(0);
    expect(countLit(mEdge, 30, [0, 0, 64, 64])).toBeGreaterThan(150);

    // 8. particle.simulate + trailSteps: 6 は 0 に比べてフレーム 4 で明確に長い軌跡リボンを描く
    const tr0 = loadImg("w16-trail-0");
    const tr6 = loadImg("w16-trail-6");
    const tr0Meta = JSON.parse(readFileSync(join(expDir, "w16-trail-0.sheet.json"), "utf8")) as { rects: [number, number, number, number][] };
    const tr6Meta = JSON.parse(readFileSync(join(expDir, "w16-trail-6.sheet.json"), "utf8")) as { rects: [number, number, number, number][] };
    const lit0 = countLit(tr0, 30, tr0Meta.rects[4]!);
    const lit6 = countLit(tr6, 30, tr6Meta.rects[4]!);
    expect(lit6).toBeGreaterThan(lit0 * 2.5 + 40);
  });

  it("ゲームパイプライン（--hitboxes / --codegen cs / --quantize / max-bytes / verify --update --markdown）＆ AI CLI（draft / lint / 共通部品 15 種 / 新スプライト 3 種）が動作する", () => {
    const work = join(temp, "w16-pipeline");
    mkdirSync(work, { recursive: true });

    // 1. render --export --format unity --hitboxes --codegen cs --quantize 64
    const expRgba = join(work, "exp-rgba");
    const expQuant = join(work, "exp-quant");
    expect(runCli("render", "examples/smear-slash.fx.json", "--export", expRgba, "--format", "unity").status).toBe(0);
    const qRes = runCli(
      "render",
      "examples/smear-slash.fx.json",
      "--export",
      expQuant,
      "--format",
      "unity",
      "--hitboxes",
      "--hitbox-threshold",
      "0.15",
      "--codegen",
      "cs",
      "--quantize",
      "64",
    );
    expect(qRes.status, qRes.stderr).toBe(0);
    const rgbaBuf = readFileSync(join(expRgba, "smear-slash.png"));
    const quantBuf = readFileSync(join(expQuant, "smear-slash.png"));
    expect(quantBuf[25]).toBe(3); // 索引色 PNG
    expect(quantBuf.length).toBeLessThan(rgbaBuf.length);
    const hb = JSON.parse(readFileSync(join(expQuant, "smear-slash.hitboxes.json"), "utf8")) as {
      frames: { frame: number; empty: boolean; w: number; h: number }[];
    };
    expect(hb.frames).toHaveLength(14);
    expect(hb.frames[4]!.empty).toBe(false);
    expect(hb.frames[4]!.w).toBeGreaterThan(10);
    const csCode = readFileSync(join(expQuant, "FxGraphCatalog.cs"), "utf8");
    expect(csCode).toContain("public static class FxGraphCatalog");
    expect(csCode).toContain("FxHitbox");

    // 2. pack --hitboxes --codegen cs --quantize 64
    const packDir = join(work, "packed");
    const packRes = runCli(
      "pack",
      "examples/smear-slash.fx.json",
      "examples/ripple-relight.fx.json",
      "--out",
      packDir,
      "--name",
      "fx_w16",
      "--format",
      "unity",
      "--hitboxes",
      "--quantize",
      "64",
      "--codegen",
      "cs",
    );
    expect(packRes.status, packRes.stderr).toBe(0);
    expect(readFileSync(join(packDir, "fx_w16.png"))[25]).toBe(3);
    expect(existsSync(join(packDir, "fx_w16.hitboxes.json"))).toBe(true);
    expect(readFileSync(join(packDir, "FxW16Catalog.cs"), "utf8")).toContain("public static class FxW16Catalog");

    // 3. audit --budget max-bytes（厳密バイト予算）
    const ngBudget = runCli("audit", "examples/smear-slash.fx.json", "--budget", "max-bytes=512", "--strict", "--json");
    expect(ngBudget.status).toBe(1);
    const okBudget = runCli("audit", "examples/smear-slash.fx.json", "--budget", "max-bytes=512KB", "--strict", "--json");
    expect(okBudget.status, okBudget.stderr).toBe(0);

    // 4. snapshot + verify --markdown + --update
    const snapGraph = join(work, "snap-src.fx.json");
    writeFileSync(snapGraph, readFileSync(join(root, "examples/smear-slash.fx.json"), "utf8"));
    const snapDir = join(work, "snaps");
    expect(runCli("snapshot", snapGraph, "--dir", snapDir).status).toBe(0);
    // パラメータを書き換えて差分を発生させ、--markdown & --update で更新。
    expect(runCli("set", snapGraph, "bladeColor=#ff3344").status).toBe(0);
    const mdFile = join(work, "verify.md");
    const updRes = runCli("verify", snapGraph, "--dir", snapDir, "--markdown", mdFile, "--update");
    expect(updRes.status, updRes.stderr).toBe(0);
    const mdText = readFileSync(mdFile, "utf8");
    expect(mdText).toContain("fxgraph ビジュアル回帰検証レポート");
    expect(mdText).toContain("`snap-src`");
    expect(mdText).toContain("基準スナップショット更新");
    // 更新後は 0% 差分で verify が完全合格。
    const afterUpd = runCli("verify", snapGraph, "--dir", snapDir);
    expect(afterUpd.status, afterUpd.stderr).toBe(0);

    // 5. fxgraph draft --from-ref（参照 GIF からドラフト自動生成 → validate & render 通過）
    const refDir = join(work, "ref-gif");
    expect(runCli("render", "samples/line-wind-smear.fx.json", "--out", refDir).status).toBe(0);
    const refGif = join(refDir, "line-wind-smear.gif");
    expect(existsSync(refGif)).toBe(true);
    const draftPath = join(work, "drafted.fx.json");
    const draftRes = runCli("draft", draftPath, "--from-ref", refGif, "--json");
    expect(draftRes.status, draftRes.stderr).toBe(0);
    const draftMeta = JSON.parse(draftRes.stdout) as { version: number; preset: string; frames: number; palette: string[] };
    expect(draftMeta.version).toBe(1);
    expect(draftMeta.preset.length).toBeGreaterThan(0);
    expect(draftMeta.frames).toBe(16);
    expect(draftMeta.palette.length).toBeGreaterThanOrEqual(2);
    expect(runCli("validate", draftPath).status).toBe(0);

    // 6. fxgraph lint（クリーン vs --strict 警告失敗）
    const cleanLint = runCli("lint", "examples/warp-bokeh-aura.fx.json", "--strict", "--json");
    expect(cleanLint.status, cleanLint.stderr).toBe(0);
    const dirtyGraph = join(work, "dirty-loop.fx.json");
    writeFileSync(
      dirtyGraph,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 6, loop: true },
        nodes: { c: { type: "shape.circle", radius: "0.1 + 0.2 * t" }, out: { type: "output.spritesheet", in: "c" } },
      }),
    );
    const dirtyLint = runCli("lint", dirtyGraph, "--strict", "--json");
    expect(dirtyLint.status).toBe(1);
    expect(dirtyLint.stdout).toContain("L_LOOP_NON_PERIODIC");

    // 7. 共通部品 20 種以上 & 新スプライト加工プリセット 3 種（計 18 種）
    const commonParts = JSON.parse(runCli("part", "list", "skills/fxgraph/parts/common.fx.json", "--json").stdout) as { name: string }[];
    expect(commonParts.length).toBeGreaterThanOrEqual(20);
    for (const name of ["sdfAura", "relightRim", "warpMist", "bokehSparkle", "crackImpact"]) {
      expect(commonParts.some((p) => p.name === name), name).toBe(true);
    }
    const spriteList = (JSON.parse(runCli("presets", "sprite", "--json").stdout) as { name: string; kind: string }[]).filter((p) => p.kind === "sprite");
    expect(spriteList.length).toBeGreaterThanOrEqual(15);
    for (const preset of ["sprite-relight", "sprite-smear", "sprite-bokeh"]) {
      expect(spriteList.some((p) => p.name === preset), preset).toBe(true);
      const outGraph = join(work, `${preset}.fx.json`);
      const newRes = runCli("new", outGraph, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(newRes.status, `${preset}: ${newRes.stderr}`).toBe(0);
      expect(runCli("validate", outGraph).status, preset).toBe(0);
    }
  });
});

describe("Wave 17（新 7 ノード計 100 ノード＋Plexus 連結・mutate-style・共通部品 20 種・新スプライト 3 種）", () => {
  it("新 7 ノード（gear / blob / sparkle / bend / iridescence / pixelClean / composite.sdf）と particle.simulate.linkDistance がピクセル仕様どおりに描画される", () => {
    const work = join(temp, "w17-nodes");
    const batchDir = join(work, "graphs");
    mkdirSync(batchDir, { recursive: true });
    const writeGraph = (name: string, graph: unknown): string => {
      const p = join(batchDir, `${name}.fx.json`);
      writeFileSync(p, JSON.stringify(graph, null, 2));
      return p;
    };

    // 1. shape.gear (hollow vs spokes)
    writeGraph("w17-gear-hollow", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        g: { type: "shape.gear", center: [0.5, 0.5], teeth: 8, outerRadius: 0.34, innerRadius: 0.2, toothDepth: 0.06, toothWidth: 0.5, spokes: 0, softness: 0.005 },
        out: { type: "output.spritesheet", in: "g" },
      },
    });
    writeGraph("w17-gear-spokes", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        g: { type: "shape.gear", center: [0.5, 0.5], teeth: 8, outerRadius: 0.34, innerRadius: 0.2, toothDepth: 0.06, toothWidth: 0.5, spokes: 4, spokeWidth: 0.05, softness: 0.005 },
        out: { type: "output.spritesheet", in: "g" },
      },
    });

    // 2. shape.blob (wobble 0 vs wobble 0.25 + phase animation)
    writeGraph("w17-blob-round", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        b: { type: "shape.blob", center: [0.5, 0.5], radius: 0.28, lobes: 5, wobble: 0, softness: 0.008 },
        out: { type: "output.spritesheet", in: "b" },
      },
    });
    writeGraph("w17-blob-wobble", {
      version: 1,
      canvas: { size: [64, 64], frames: 2, fps: 12, loop: true },
      nodes: {
        b: { type: "shape.blob", center: [0.5, 0.5], radius: 0.28, lobes: 5, wobble: 0.25, harmonics: 3, phase: "t", softness: 0.008, seed: 3 },
        out: { type: "output.spritesheet", in: "b" },
      },
    });

    // 3. pattern.sparkle
    writeGraph("w17-sparkle", {
      version: 1,
      canvas: { size: [64, 64], frames: 2, fps: 12, loop: true },
      nodes: {
        s: { type: "pattern.sparkle", density: 5, starSize: 0.55, points: 4, sharpness: 3.0, layers: 2, twinkle: 0.9, phase: "t", seed: 2 },
        out: { type: "output.spritesheet", in: "s" },
      },
    });

    // 4. distort.bend (raw vs arc vs shear)
    writeGraph("w17-bend-raw", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.62, height: 0.12, softness: 0.005 },
        out: { type: "output.spritesheet", in: "r" },
      },
    });
    writeGraph("w17-bend-arc", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.62, height: 0.12, softness: 0.005 },
        b: { type: "distort.bend", in: "r", mode: "arc", amount: 0.85, angle: 0, pivot: [0.5, 0.5] },
        out: { type: "output.spritesheet", in: "b" },
      },
    });
    writeGraph("w17-bend-shear", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.14, height: 0.56, softness: 0.005 },
        b: { type: "distort.bend", in: "r", mode: "shear", amount: 0.7, angle: 0, pivot: [0.5, 0.5] },
        out: { type: "output.spritesheet", in: "b" },
      },
    });

    // 5. filter.iridescence (neutral gray disc vs auto normal vs connected normalMap)
    writeGraph("w17-irid-base", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.3, softness: 0.01 },
        f: { type: "color.fill", in: "c", color: "#909090" },
        out: { type: "output.spritesheet", in: "f" },
      },
    });
    writeGraph("w17-irid-auto", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.3, softness: 0.01 },
        f: { type: "color.fill", in: "c", color: "#909090" },
        i: { type: "filter.iridescence", in: "f", strength: 1.2, thickness: 2.4, fresnel: 0.8, saturation: 1.3, mode: "overlay", smoothPx: 4 },
        out: { type: "output.spritesheet", in: "i" },
      },
    });
    writeGraph("w17-irid-norm", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        c: { type: "shape.circle", center: [0.5, 0.5], radius: 0.3, softness: 0.01 },
        f: { type: "color.fill", in: "c", color: "#909090" },
        n: { type: "filter.normalMap", in: "f", bevelPx: 6, strength: 2.2, channel: "alpha", keepAlpha: true },
        i: { type: "filter.iridescence", in: "f", normal: "n", strength: 1.2, thickness: 2.4, fresnel: 0.8, saturation: 1.3, mode: "overlay" },
        out: { type: "output.spritesheet", in: "i" },
      },
    });

    // 6. filter.pixelClean (eliminates semi-transparent fringe & 1px orphan + adds darker selective outline)
    writeGraph("w17-pixel-clean", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        disc: { type: "shape.circle", center: [0.5, 0.5], radius: 0.22, softness: 0.06 },
        orphan: { type: "shape.rect", center: [0.1328125, 0.1328125], width: 0.014, height: 0.014, softness: 0.001 },
        both: { type: "composite.layers", in1: "disc", in2: "orphan", mode: "max" },
        col: { type: "color.fill", in: "both", color: "#50e090" },
        clean: { type: "filter.pixelClean", in: "col", alphaCut: 0.45, outlineMode: "4way", outlineStyle: "selective", outlineDarken: 0.65, removeOrphans: true },
        out: { type: "output.spritesheet", in: "clean" },
      },
    });

    // 7. composite.sdf (smooth union bridge & subtract carve)
    writeGraph("w17-sdf-union", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        a: { type: "shape.circle", center: [0.34, 0.5], radius: 0.145, softness: 0.005 },
        b: { type: "shape.circle", center: [0.66, 0.5], radius: 0.145, softness: 0.005 },
        ca: { type: "color.fill", in: "a", color: "#40e890" },
        cb: { type: "color.fill", in: "b", color: "#40a0ff" },
        u: { type: "composite.sdf", a: "ca", b: "cb", op: "union", smoothness: 0.55, threshold: 0.42, softness: 0.02, radiusPx: 8 },
        out: { type: "output.spritesheet", in: "u" },
      },
    });
    writeGraph("w17-sdf-sub", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        a: { type: "shape.circle", center: [0.45, 0.5], radius: 0.24, softness: 0.01 },
        b: { type: "shape.circle", center: [0.58, 0.5], radius: 0.18, softness: 0.01 },
        ca: { type: "color.fill", in: "a", color: "#ff8844" },
        cb: { type: "color.fill", in: "b", color: "#ffffff" },
        s: { type: "composite.sdf", a: "ca", b: "cb", op: "subtract", smoothness: 0.12, threshold: 0.5, softness: 0.02, radiusPx: 6 },
        out: { type: "output.spritesheet", in: "s" },
      },
    });

    // 8. particle.simulate + linkDistance (Plexus links)
    for (const [tag, linkDist] of [["off", 0], ["on", 0.38]] as const) {
      writeGraph(`w17-plexus-${tag}`, {
        version: 1,
        canvas: { size: [64, 64], frames: 5, fps: 16, loop: false },
        nodes: {
          dot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.025, softness: 0.005 },
          col: { type: "color.fill", in: "dot", color: "#ffe060" },
          p: {
            type: "particle.simulate",
            in: "col",
            count: 14,
            origin: [0.5, 0.5],
            area: [0.35, 0.35],
            emitShape: "circle",
            speed: 0.18,
            spread: 360,
            start: 0,
            life: 0.9,
            stagger: 0,
            scaleStart: 1,
            scaleEnd: 1,
            fadeIn: 0,
            fadeOut: 0,
            linkDistance: linkDist,
            linkWidth: 0.018,
            linkMax: 3,
            linkOpacity: 1,
            mode: "max",
            seed: 4,
          },
          out: { type: "output.spritesheet", in: "p" },
        },
      });
    }

    const expDir = join(work, "sheets");
    const batchRes = runCliIn(work, "render", batchDir, "--export", expDir, "--format", "sheet");
    expect(batchRes.status, batchRes.stderr).toBe(0);

    const loadImg = (name: string) => decodePng(readFileSync(join(expDir, `${name}.sheet.png`)));
    const rgbaAt = (img: ReturnType<typeof decodePng>, x: number, y: number): [number, number, number, number] => {
      const i = (y * img.width + x) * 4;
      return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!, img.data[i + 3]!];
    };
    const lumaAt = (img: ReturnType<typeof decodePng>, x: number, y: number): number => {
      const [r, g, b, a] = rgbaAt(img, x, y);
      return ((0.2126 * r + 0.7152 * g + 0.0722 * b) * a) / 255;
    };
    const countLit = (img: ReturnType<typeof decodePng>, threshold: number, rect?: [number, number, number, number]): number => {
      const [x0, y0, w, h] = rect ?? [0, 0, img.width, img.height];
      let n = 0;
      for (let y = y0; y < y0 + h; y++) {
        for (let x = x0; x < x0 + w; x++) {
          if (rgbaAt(img, x, y)[3] > threshold) n++;
        }
      }
      return n;
    };

    // 1. shape.gear: 中央は空洞、歯の外周で山谷が交互、spokes=4 で中心クロスバーが埋まる
    const gearH = loadImg("w17-gear-hollow");
    const gearS = loadImg("w17-gear-spokes");
    expect(rgbaAt(gearH, 32, 32)[3]).toBe(0);
    expect(rgbaAt(gearH, 32 + 15, 32)[3]).toBeGreaterThan(200);
    let toothMin = 255;
    let toothMax = 0;
    for (let k = 0; k < 32; k++) {
      const ang = (k / 32) * Math.PI * 2;
      const a = rgbaAt(gearH, Math.round(32 + 20 * Math.cos(ang)), Math.round(32 + 20 * Math.sin(ang)))[3];
      if (a < toothMin) toothMin = a;
      if (a > toothMax) toothMax = a;
    }
    expect(toothMax).toBeGreaterThan(150);
    expect(toothMin).toBeLessThan(30);
    expect(rgbaAt(gearH, 32 + 8, 32)[3]).toBe(0);
    expect(rgbaAt(gearS, 32 + 8, 32)[3]).toBeGreaterThan(200);

    // 2. shape.blob: wobble > 0 で外周半径が揺らぎ、phase="t" でフレーム間変化する
    const blobR = loadImg("w17-blob-round");
    const blobW = loadImg("w17-blob-wobble");
    let wMin = 255;
    let wMax = 0;
    for (let k = 0; k < 32; k++) {
      const ang = (k / 32) * Math.PI * 2;
      const a = rgbaAt(blobW, Math.round(32 + 18 * Math.cos(ang)), Math.round(32 + 18 * Math.sin(ang)))[3];
      if (a < wMin) wMin = a;
      if (a > wMax) wMax = a;
    }
    expect(wMax - wMin).toBeGreaterThan(150);
    let blobDiff = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        blobDiff += Math.abs(rgbaAt(blobW, x, y)[3] - rgbaAt(blobW, x + 64, y)[3]);
      }
    }
    expect(blobDiff / (64 * 64)).toBeGreaterThan(2);
    expect(countLit(blobR, 128)).toBeGreaterThan(700);

    // 3. pattern.sparkle: 疎な閃光が立ち、背景は暗く、位相進行で瞬く
    const spk = loadImg("w17-sparkle");
    const spkLit = countLit(spk, 100, [0, 0, 64, 64]);
    expect(spkLit).toBeGreaterThan(15);
    expect(spkLit).toBeLessThan(1500);
    let spkDiff = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) spkDiff += Math.abs(rgbaAt(spk, x, y)[3] - rgbaAt(spk, x + 64, y)[3]);
    }
    expect(spkDiff / (64 * 64)).toBeGreaterThan(1.5);

    // 4. distort.bend: arc は両端を縦方向へ曲げ、shear は上下を逆方向へ水平に傾ける
    const bendRaw = loadImg("w17-bend-raw");
    const bendArc = loadImg("w17-bend-arc");
    const meanYAtX = (img: ReturnType<typeof decodePng>, x: number): number => {
      let sy = 0;
      let sw = 0;
      for (let y = 0; y < 64; y++) {
        const a = rgbaAt(img, x, y)[3];
        sy += y * a;
        sw += a;
      }
      return sy / Math.max(sw, 1);
    };
    expect(Math.abs(meanYAtX(bendArc, 16) - meanYAtX(bendRaw, 16))).toBeGreaterThan(3);

    const bendShear = loadImg("w17-bend-shear");
    const meanXInBand = (img: ReturnType<typeof decodePng>, y0: number, y1: number): number => {
      let sx = 0;
      let sw = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = 0; x < 64; x++) {
          const a = rgbaAt(img, x, y)[3];
          sx += x * a;
          sw += a;
        }
      }
      return sx / Math.max(sw, 1);
    };
    expect(Math.abs(meanXInBand(bendShear, 16, 24) - meanXInBand(bendShear, 40, 48))).toBeGreaterThan(4);

    // 5. filter.iridescence: 無彩色グレー円盤に自動法線・法線マップ接続の双方で鮮やかな虹色彩度を付与する
    const meanChroma = (img: ReturnType<typeof decodePng>): number => {
      let sum = 0;
      let n = 0;
      for (let y = 12; y < 52; y++) {
        for (let x = 12; x < 52; x++) {
          const [r, g, b, a] = rgbaAt(img, x, y);
          if (a < 200) continue;
          sum += Math.max(r, g, b) - Math.min(r, g, b);
          n++;
        }
      }
      return sum / Math.max(n, 1);
    };
    expect(meanChroma(loadImg("w17-irid-base"))).toBeLessThan(1);
    expect(meanChroma(loadImg("w17-irid-auto"))).toBeGreaterThan(25);
    expect(meanChroma(loadImg("w17-irid-norm"))).toBeGreaterThan(25);

    // 6. filter.pixelClean: 全画素のアルファが厳密に 0 または 255、孤立 1px を除去、色トレス輪郭が内部より暗い
    const clean = loadImg("w17-pixel-clean");
    let semiCount = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const a = rgbaAt(clean, x, y)[3];
        if (a !== 0 && a !== 255) semiCount++;
      }
    }
    expect(semiCount).toBe(0);
    // 孤立点（8, 8 付近）は消える。
    expect(countLit(clean, 10, [4, 4, 10, 10])).toBe(0);
    // 中心は明るい緑、境界の 1px 色トレス輪郭は明確に暗い。
    const centerLuma = lumaAt(clean, 32, 32);
    let edgeX = 32;
    while (edgeX < 63 && rgbaAt(clean, edgeX + 1, 32)[3] === 255) edgeX++;
    expect(lumaAt(clean, edgeX, 32)).toBeLessThan(centerLuma * 0.7);

    // 7. composite.sdf: union が 2 円の間を液状架橋し、subtract が右側をくり抜く
    const sdfU = loadImg("w17-sdf-union");
    expect(rgbaAt(sdfU, 32, 32)[3]).toBeGreaterThan(150);
    const sdfS = loadImg("w17-sdf-sub");
    expect(rgbaAt(sdfS, 22, 32)[3]).toBeGreaterThan(200);
    expect(rgbaAt(sdfS, 42, 32)[3]).toBeLessThan(30);

    // 8. particle.simulate + linkDistance: 近接粒子間の連結線により描画画素数が明確に増える
    const plOff = loadImg("w17-plexus-off");
    const plOn = loadImg("w17-plexus-on");
    const plOffMeta = JSON.parse(readFileSync(join(expDir, "w17-plexus-off.sheet.json"), "utf8")) as { rects: [number, number, number, number][] };
    const plOnMeta = JSON.parse(readFileSync(join(expDir, "w17-plexus-on.sheet.json"), "utf8")) as { rects: [number, number, number, number][] };
    const litOff = countLit(plOff, 30, plOffMeta.rects[2]!);
    const litOn = countLit(plOn, 30, plOnMeta.rects[2]!);
    expect(litOn).toBeGreaterThan(litOff * 1.5 + 30);
  });

  it("fxgraph mutate-style（5 スタイル変換＆描画）・共通部品 20 種・新スプライト加工 3 種（計 18 種）が動作する", () => {
    const work = join(temp, "w17-cli");
    mkdirSync(work, { recursive: true });

    // 1. fxgraph mutate-style 5 スタイルすべてが検証を通り、代表スタイルが警告なしで描画できる
    const styledDir = join(work, "styled");
    mkdirSync(styledDir, { recursive: true });
    for (const style of ["pixel", "anime", "painterly", "holo", "ink"] as const) {
      const outPath = join(styledDir, `slash-${style}.fx.json`);
      const res = runCli("mutate-style", "examples/slash.fx.json", "--style", style, "--out", outPath, "--json");
      expect(res.status, `${style}: ${res.stderr}`).toBe(0);
      const info = JSON.parse(res.stdout) as { style: string; addedNodes: string[]; rewiredOutputs: string[] };
      expect(info.style).toBe(style);
      expect(info.addedNodes.length).toBeGreaterThanOrEqual(2);
      expect(info.rewiredOutputs).toEqual(["out"]);
      expect(runCli("validate", outPath).status, style).toBe(0);
    }
    const renderStyled = runCliIn(work, "render", "--strict", join(styledDir, "slash-pixel.fx.json"), join(styledDir, "slash-holo.fx.json"));
    expect(renderStyled.status, renderStyled.stderr).toBe(0);

    // --write による上書き適用も動作する。
    const inPlace = join(work, "inplace.fx.json");
    writeFileSync(inPlace, readFileSync(join(root, "examples/shockwave.fx.json"), "utf8"));
    const writeRes = runCli("mutate-style", inPlace, "--style", "anime", "--write");
    expect(writeRes.status, writeRes.stderr).toBe(0);
    expect(runCli("validate", inPlace).status).toBe(0);
    expect(readFileSync(inPlace, "utf8")).toContain('"type": "filter.shade"');

    // 2. 共通部品ライブラリ 20 種以上（新 5 部品含む）
    const commonParts = JSON.parse(runCli("part", "list", "skills/fxgraph/parts/common.fx.json", "--json").stdout) as { name: string }[];
    expect(commonParts.length).toBeGreaterThanOrEqual(20);
    for (const name of ["gearSeal", "iridescentRim", "sparkleField", "pixelCleanFinish", "plexusSparks"]) {
      expect(commonParts.some((p) => p.name === name), name).toBe(true);
    }

    // 3. 新スプライト加工プリセット 3 種（計 18 種）
    const spriteList = (JSON.parse(runCli("presets", "sprite", "--json").stdout) as { name: string; kind: string }[]).filter((p) => p.kind === "sprite");
    expect(spriteList.length).toBeGreaterThanOrEqual(18);
    for (const preset of ["sprite-iridescence", "sprite-pixel-clean", "sprite-bend-wave"]) {
      expect(spriteList.some((p) => p.name === preset), preset).toBe(true);
      const outGraph = join(work, `${preset}.fx.json`);
      const newRes = runCli("new", outGraph, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(newRes.status, `${preset}: ${newRes.stderr}`).toBe(0);
      expect(runCli("validate", outGraph).status, preset).toBe(0);
    }
  });
});
