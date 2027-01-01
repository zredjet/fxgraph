// 描画オプション・出力形式・--export・--watch・--image・--ref・--sweep のテスト（render.test.ts から並列実行のため分離）。

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { root, runCli, runCliAsync, runCliIn, startCliIn, type RunningCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-render-opts-"));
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
    expect(missing.stderr).toContain("修正方法: --set power=… と書く。");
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
    expect(missing.stderr).toContain("修正方法: --node ring と書く。");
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
    // 白い円のままなので W_BLOWN_OUT は出る。継ぎ目の警告が出ないことを確認する。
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

  it("start: loop: true なら、出る時刻の全体が、その時間だけ後ろへずれる（継ぎ目はつながったまま）", () => {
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

  it("examples の例は、loop: false なら最終フレームが空、loop: true なら継ぎ目がつながる", async () => {
    await Promise.all(
      ["emit-rise", "emit-burst", "emit-bubbles"].map(async (name) => {
        const res = await runCliAsync("render", `examples/${name}.fx.json`, "--out", join(temp, `${name}-1`));
        expect(res.status, res.stdout + res.stderr).toBe(0);
      }),
    );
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

describe("監視して、描き直す（--watch。SPEC 14.6）", () => {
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
    expect(cli.output()).toContain("監視しています: fx。");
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

    // 壊れたグラフ。エラーを出して、前に書き出したファイルを残す。監視は続く。
    writeFileSync(graph, "{ broken");
    await cli.waitFor((output) => output.includes("ng fx/shockwave.fx.json"));
    expect(cli.output()).toContain("前に書き出したファイルは、そのままです。");
    expect(atlas().meta.fps).toBe(12);
    writeFileSync(graph, text);
    await cli.waitFor((output) => count(output, / rendered fx\/shockwave\.fx\.json /g) === 3);
    expect(atlas().meta.fps).toBe(24);

    // 追加したグラフも描く。消したグラフは、書き出したファイルを残す。
    copyFileSync(join(root, "examples", "pixel-fire.fx.json"), join(work, "fx", "pixel-fire.fx.json"));
    await cli.waitFor((output) => output.includes(" rendered fx/pixel-fire.fx.json "));
    rmSync(join(work, "fx", "pixel-fire.fx.json"));
    await cli.waitFor((output) => output.includes("fx/pixel-fire.fx.json がなくなりました。"));
    expect(existsSync(join(work, "assets", "pixel-fire.png"))).toBe(true);

    expect(await cli.stop("SIGINT")).toBe(0);
    running = null;
    expect(cli.output()).toContain("監視を終了します。");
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

  it("--watch と一緒に使える。追加した画像を描き、グラフが変わると、全部の画像を描き直す", async () => {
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

    // 端切れを発生させる値を混ぜると W_CLIPPED が記録される。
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

  it("--sweep は --disable のノードを、全部の組み合わせで無効にして描く。ないノードはエラー", () => {
    // big は、端に達する大きな円。無効にすると、端に達しない dot だけが残る。
    const graph = (bigDisabled: boolean) => ({
      version: 1,
      canvas: { size: [32, 32], frames: 2, fps: 12, loop: true },
      params: { size: { type: "number", value: 0.1, min: 0.1, max: 0.3, label: "大きさ" } },
      nodes: {
        dot: { type: "shape.circle", radius: "$size" },
        big: { type: "shape.circle", radius: 0.7, ...(bigDisabled ? { disabled: true } : {}) },
        both: { type: "composite.layers", in1: "dot", in2: "big" },
        tint: { type: "color.ramp", in: "both", stops: [[0, "#00000000"], [1, "#3090ff"]] },
        out: { type: "output.spritesheet", in: "tint" },
      },
    });
    // 比べる相手は、グラフに disabled: true と書いたもの。ファイルの名前をそろえるため、フォルダを分ける。
    const files = [false, true].map((bigDisabled) => {
      const dir = join(temp, `sweep-disable-${bigDisabled}`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "bypass.fx.json");
      writeFileSync(file, JSON.stringify(graph(bigDisabled)));
      return file;
    });
    const sweep = (file: string, out: string, ...extra: string[]) => runCli("render", file, "--sweep", "size=0.1,0.2", "--out", join(temp, out), "--strict", ...extra);
    const read = (out: string, ending: string): Buffer => readFileSync(join(temp, out, `bypass.sweep.${ending}`));
    const parse = (out: string) => JSON.parse(read(out, "json").toString("utf8")) as { disabled?: string[]; cases: { edgeFrames: number[]; warnings: string[] }[] };

    // 無効にしなければ、big のせいで、どの組み合わせも端切れになる。
    const plain = sweep(files[0]!, "sweep-disable-plain");
    expect(plain.status, plain.stdout + plain.stderr).toBe(1);
    expect(parse("sweep-disable-plain").cases.map((c) => c.warnings.includes("W_CLIPPED"))).toEqual([true, true]);
    expect(parse("sweep-disable-plain")).not.toHaveProperty("disabled");
    expect(plain.stdout).not.toContain("--disable");

    const bypassed = sweep(files[0]!, "sweep-disable-flag", "--disable", "big");
    expect(bypassed.status, bypassed.stdout + bypassed.stderr).toBe(0);
    expect(bypassed.stdout).toContain("2 通り、--disable big）");
    const report = parse("sweep-disable-flag");
    expect(report.disabled).toEqual(["big"]);
    expect(report.cases.map((c) => [c.edgeFrames, c.warnings])).toEqual([
      [[], []],
      [[], []],
    ]);

    // 絵と統計は、グラフに disabled: true と書いたときと同じ。
    const written = sweep(files[1]!, "sweep-disable-written");
    expect(written.status, written.stdout + written.stderr).toBe(0);
    expect(report.cases).toEqual(parse("sweep-disable-written").cases);
    for (const ending of ["contact.png", "contact.light.png"]) {
      expect(read("sweep-disable-flag", ending).equals(read("sweep-disable-written", ending)), ending).toBe(true);
      expect(read("sweep-disable-flag", ending).equals(read("sweep-disable-plain", ending)), ending).toBe(false);
    }

    // ないノードと出力ノードは、--sweep を付けないときと同じエラー。何も書き出さない。
    for (const id of ["bigg", "out"]) {
      const bad = sweep(files[0]!, "sweep-disable-bad", "--disable", id);
      expect(bad.status, bad.stdout + bad.stderr).toBe(1);
      expect(bad.stderr).toContain("E_ARGS");
      expect(bad.stderr).toBe(runCli("render", files[0]!, "--disable", id, "--out", join(temp, "sweep-disable-bad")).stderr);
      expect(existsSync(join(temp, "sweep-disable-bad"))).toBe(false);
    }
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
