// 連番のノード（image.flipbook。SPEC 14.7）の描画。CLI と同じレンダラを、ヘッドレス Chromium で動かす。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileGraph, frameStats, registry, type CompiledFlipbook, type FrameStats, type JsonObject, type JsonValue } from "@fxgraph/core";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM_ARGS, RenderSession } from "../src/browser";
import { decodePng } from "../src/png";
import { root, runCliAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-flipbook-"));
let session: RenderSession;
beforeAll(async () => {
  session = await RenderSession.launch();
});
afterAll(async () => {
  try {
    await session?.close();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

interface TestGraph {
  version: number;
  canvas: JsonObject;
  parts?: JsonObject;
  nodes: Record<string, JsonObject>;
}

const asJson = (graph: TestGraph): JsonValue => graph as unknown as JsonValue;

function bookOf(graph: TestGraph, id: string): CompiledFlipbook {
  const { graph: compiled, issues } = compileGraph(asJson(graph), registry);
  if (!compiled) throw new Error(JSON.stringify(issues));
  return compiled.flipbooks.get(id)!;
}

/** 連番 id の全コマ。 */
async function cellsOf(graph: TestGraph, id: string): Promise<{ book: CompiledFlipbook; cells: Uint8Array[] }> {
  const book = bookOf(graph, id);
  await session.open(asJson(graph));
  return { book, cells: await session.renderFlipbook(id, book) };
}

async function framesOf(graph: TestGraph): Promise<Uint8Array[]> {
  await session.open(asJson(graph));
  return (await session.renderAllLayers()).front;
}

/** 2 枚の絵の、各色の差の最大値。 */
function maxDiff(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length);
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!));
  return max;
}

/** 塊 1 個。状態を持つノード（粒と残像）、px 単位の値、t と frame を使う式を含む。 */
const LUMP: Record<string, JsonObject> = {
  noise: { type: "noise.fbm", scale: 3, evolve: { from: 0, to: 0.8 }, seed: 4 },
  ball: { type: "shape.circle", radius: { from: 0.12, to: 0.26 }, softness: 0.06 },
  warp: { type: "distort.displace", in: "ball", map: "noise", amount: 0.12 },
  dot: { type: "shape.circle", radius: "0.02 + 0.002 * frame" },
  dots: { type: "particle.simulate", in: "dot", count: 7, radial: true, speed: 0.4, life: 0.8, seed: 2, mode: "max" },
  tail: { type: "filter.trail", in: "dots", length: 0.3, mode: "max" },
  both: { type: "composite.blend", a: "warp", b: "tail", mode: "add" },
  lump: { type: "filter.blur", in: "both", radiusPx: 1.5 },
};

describe("連番のコマ", () => {
  it.each([
    ["正方形", { size: [96, 96], frames: 5, loop: false }, 0.5],
    ["横長、refSize あり、グラフはループ素材", { size: [128, 80], refSize: [64, 40], frames: 9, fps: 12, loop: true }, 0.5],
    ["縦長、割り切れない倍率", { size: [70, 110], frames: 3, loop: false }, 0.37],
  ] as const)("上流を別のグラフとして描いた絵と一致する（%s）", async (_name, canvas, cellScale) => {
    const graph: TestGraph = {
      version: 1,
      canvas: canvas as unknown as JsonObject,
      nodes: {
        ...LUMP,
        sheet: { type: "image.flipbook", in: "lump", cells: 10, cellScale },
        puffs: { type: "particle.simulate", in: "sheet", cellMode: "life", count: 4, scaleStart: 0.4, scaleEnd: 0.6 },
        out: { type: "output.spritesheet", in: "puffs" },
      },
    };
    const { book, cells } = await cellsOf(graph, "sheet");
    const size = [Math.round(canvas.size[0] * cellScale), Math.round(canvas.size[1] * cellScale)];
    expect([book.canvas.width, book.canvas.height]).toEqual(size);
    const reference = await framesOf({
      version: 1,
      canvas: { size, refSize: [...("refSize" in canvas ? canvas.refSize : canvas.size)], frames: 10, fps: 24, loop: false },
      nodes: { ...LUMP, out: { type: "output.spritesheet", in: "lump" } },
    });
    expect(cells).toHaveLength(10);
    for (const [index, cell] of cells.entries()) expect(maxDiff(cell, reference[index]!), `コマ ${index}`).toBeLessThanOrEqual(1);
    // 比べる絵が空では、確認にならない。
    expect(frameStats(5, cells[5]!, size[0]!, size[1]!).solid).toBeGreaterThan(0.02);
  });

  it("cellScale を変えても、絵の割合は変わらない", async () => {
    const at = async (cellScale: number): Promise<FrameStats> => {
      const graph: TestGraph = {
        version: 1,
        canvas: { size: [128, 128], frames: 4 },
        nodes: {
          ...LUMP,
          sheet: { type: "image.flipbook", in: "lump", cells: 6, cellScale },
          puffs: { type: "particle.simulate", in: "sheet", cellMode: "life" },
          out: { type: "output.spritesheet", in: "puffs" },
        },
      };
      const { book, cells } = await cellsOf(graph, "sheet");
      return frameStats(3, cells[3]!, book.canvas.width, book.canvas.height);
    };
    const half = await at(0.5);
    const full = await at(1);
    expect(half.solid).toBeCloseTo(full.solid, 2);
    half.bbox!.forEach((value, index) => expect(Math.abs(value * 2 - full.bbox![index]!)).toBeLessThanOrEqual(3));
  });
});

describe("連番の再生", () => {
  // 動かない粒 1 個を、コマと同じ大きさで表示する。コマの番号は、粒の年齢だけで決まる。
  it.each(["particle.simulate", "particle.emit"])("%s は、粒の年齢のコマを表示する。余りの空きには進まない", async (type) => {
    const still: JsonObject =
      type === "particle.emit" ? { distance: 0, ease: "linear" } : { speed: 0, gravity: [0, 0] };
    const graph: TestGraph = {
      version: 1,
      canvas: { size: [80, 48], frames: 11, loop: false },
      nodes: {
        // コマごとに位置と大きさが違い、上下左右も非対称にする。
        dot: { type: "shape.circle", center: { from: [0.3, 0.35], to: [0.7, 0.6] }, radius: { from: 0.08, to: 0.2 }, softness: 0 },
        // 5 コマは 3 列 × 2 行になり、最後の行が 1 つ余る。
        sheet: { type: "image.flipbook", in: "dot", cells: 5, cellScale: 1 },
        one: { type, in: "sheet", cellMode: "life", count: 1, area: [0, 0], spread: 0, life: 1, stagger: 0, scaleStart: 1, scaleEnd: 1, fadeIn: 0, fadeOut: 0, ...still },
        out: { type: "output.spritesheet", in: "one" },
      },
    };
    const { cells } = await cellsOf(graph, "sheet");
    const frames = await framesOf(graph);
    const shown = frames.map((frame) => cells.findIndex((cell) => maxDiff(cell, frame) <= 1));
    // 年齢は frame ÷ 10。floor(年齢 × 5) で、最後のコマに止まる。寿命が終わったフレームは空。
    expect(shown.slice(0, 10)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("disabled の連番は、その時刻の塊をそのまま粒にする", async () => {
    const build = (book: JsonObject | null): TestGraph => ({
      version: 1,
      canvas: { size: [64, 64], frames: 4 },
      nodes: {
        ball: { type: "shape.circle", radius: { from: 0.1, to: 0.4 } },
        ...(book ? { sheet: book } : {}),
        puffs: { type: "particle.simulate", in: book ? "sheet" : "ball", cellMode: "life", count: 5, scaleStart: 0.4 },
        out: { type: "output.spritesheet", in: "puffs" },
      },
    });
    const bypassed = await framesOf(build({ type: "image.flipbook", in: "ball", disabled: true }));
    const plain = await framesOf(build(null));
    bypassed.forEach((frame, index) => expect(maxDiff(frame, plain[index]!)).toBe(0));
  });

  it("描く順を変えても、出力は 1 バイトも変わらない", async () => {
    const graph = JSON.parse(readFileSync(join(root, "examples/flipbook-mist.fx.json"), "utf8")) as TestGraph;
    const sequential = await framesOf(graph);
    const order = [13, 4, 9, 0, 17, 9, 2];
    await session.open(asJson(graph));
    for (const frame of order) expect(Buffer.from(await session.renderFrame(frame)).equals(sequential[frame]!), `フレーム ${frame}`).toBe(true);
    // 上流を直接描いた後（フレームの時刻で進めた後）でも、連番は変わらない。
    const before = await session.renderFlipbook("puffSheet", bookOf(graph, "puffSheet"));
    await session.renderNode(7, "puff");
    expect(Buffer.from(await session.renderFrame(9)).equals(sequential[9]!)).toBe(true);
    const after = await session.renderFlipbook("puffSheet", bookOf(graph, "puffSheet"));
    after.forEach((cell, index) => expect(maxDiff(cell, before[index]!)).toBe(0));
  });

  it("状態を持つノードを、連番とグラフの両方で使っても、状態は混ざらない", async () => {
    const graph: TestGraph = {
      version: 1,
      canvas: { size: [64, 64], frames: 6 },
      nodes: {
        ...LUMP,
        sheet: { type: "image.flipbook", in: "tail", cells: 8, cellScale: 1 },
        puffs: { type: "particle.simulate", in: "sheet", cellMode: "life", count: 4 },
        mix: { type: "composite.blend", a: "puffs", b: "tail" },
        out: { type: "output.spritesheet", in: "mix" },
      },
    };
    const alone: TestGraph = { ...graph, nodes: { ...LUMP, out: { type: "output.spritesheet", in: "tail" } } };
    const expected = await framesOf(alone);
    await session.open(asJson(graph));
    for (const frame of [3, 5, 1]) {
      await session.renderFrame(frame);
      expect(maxDiff((await session.renderNode(frame, "tail"))!, expected[frame]!), `フレーム ${frame}`).toBe(0);
    }
  });

  it("refSize を書いたグラフは、canvas.size を 2 倍にしても、絵の割合が変わらない", async () => {
    const graph = JSON.parse(readFileSync(join(root, "examples/flipbook-mist.fx.json"), "utf8")) as TestGraph;
    const at = async (side: number): Promise<FrameStats> => {
      graph.canvas.size = [side, side];
      graph.canvas.refSize = [128, 128];
      await session.open(asJson(graph));
      return frameStats(9, await session.renderFrame(9), side, side);
    };
    const small = await at(128);
    const large = await at(256);
    expect(small.solid).toBeGreaterThan(0.1);
    expect(Math.abs(small.solid - large.solid)).toBeLessThan(0.01);
    small.bbox!.forEach((value, index) => expect(Math.abs(value * 2 - large.bbox![index]!)).toBeLessThanOrEqual(6));
  });
});

/** examples/flipbook-mist.fx.json のうち、このテストで変える部分。 */
interface MistGraph {
  canvas: { fps: number };
  params: { mistColor: { value: string }; seed: { value: number } };
  nodes: Record<"big" | "small" | "puffSheet", Record<string, string | number>> & { puffSheet2?: Record<string, string | number> };
}

describe("検証していない時刻", () => {
  const emit: JsonObject = { type: "particle.emit", in: "sheet", cellMode: "life", count: 1, distance: 0, life: 1, stagger: 0 };

  it("フレームの時刻で描けない上流は、全ノードの描画に含めない（サムネイル、--diagnose）", async () => {
    // コマは 4 個なので半径は 1 px。グラフの frames は 3 なので、フレームの時刻では無限大になる。
    const graph: TestGraph = {
      version: 1,
      canvas: { size: [32, 32], frames: 3 },
      nodes: {
        dot: { type: "shape.circle" },
        blur: { type: "filter.blur", in: "dot", radiusPx: "1 / (frames - 3)" },
        shade: { type: "color.opacity", in: "blur", opacity: 0.5 },
        sheet: { type: "image.flipbook", in: "shade", cells: 4 },
        p: emit,
        out: { type: "output.spritesheet", in: "p" },
      },
    };
    await session.open(asJson(graph));
    const expected = await session.renderFrame(1);
    expect(frameStats(1, expected, 32, 32).solid).toBeGreaterThan(0);
    expect(await session.renderNode(1, "p")).toEqual(expected);
    expect(await session.renderNode(1, "dot")).not.toBeNull();
    expect(await session.renderNode(1, "blur")).toBeNull();
    expect(await session.renderNode(1, "shade")).toBeNull();
  }, 30_000);

  it("連番の塊に使う部品の、どこにもつないでいない出力も、フレームの時刻で描けなければ、全ノードの描画に含めない", async () => {
    const graph: TestGraph = {
      version: 1,
      canvas: { size: [32, 32], frames: 3 },
      parts: {
        puff: {
          nodes: { dot: { type: "shape.circle" }, halo: { type: "filter.blur", in: "dot", radiusPx: "1 / (frames - 3)" } },
          outputs: { body: "dot", glow: "halo" },
        },
      },
      nodes: {
        lump: { type: "part.puff" },
        sheet: { type: "image.flipbook", in: "lump.body", cells: 4 },
        p: emit,
        out: { type: "output.spritesheet", in: "p" },
      },
    };
    await session.open(asJson(graph));
    const expected = await session.renderFrame(1);
    expect(frameStats(1, expected, 32, 32).solid).toBeGreaterThan(0);
    expect(await session.renderNode(1, "p")).toEqual(expected);
    expect(await session.renderNode(1, "lump.dot")).not.toBeNull();
    expect(await session.renderNode(1, "lump.halo")).toBeNull();
  }, 30_000);

  it.each([
    ["ぼかし、無限大", { type: "filter.blur", in: "dot", radiusPx: "1 / abs(2 * t - 1)" }],
    ["膨張、無限大", { type: "filter.morphology", in: "dot", radiusPx: "1 / abs(2 * t - 1)" }],
    // cos(PI / 2) は、0 ではなく 6e-17 になる。
    ["ぼかし、有限の大きな値", { type: "filter.blur", in: "dot", radiusPx: "1 / abs(cos(PI * t))" }],
    ["膨張、有限の大きな値", { type: "filter.morphology", in: "dot", radiusPx: "1 / abs(cos(PI * t))" }],
  ] as const)("区切りの途中の時刻で半径が大きすぎたら、描き続けずに E_RENDER になる（%s）", async (_name, grow) => {
    const nodes: Record<string, JsonObject> = {
      dot: { type: "shape.circle" },
      grow: grow as unknown as JsonObject,
      trail: { type: "filter.trail", in: "grow", substeps: 2 },
    };
    const inSheet: TestGraph = {
      version: 1,
      canvas: { size: [32, 32], frames: 3 },
      nodes: { ...nodes, sheet: { type: "image.flipbook", in: "trail", cells: 2 }, p: emit, out: { type: "output.spritesheet", in: "p" } },
    };
    const plain: TestGraph = { version: 1, canvas: { size: [32, 32], frames: 2 }, nodes: { ...nodes, out: { type: "output.spritesheet", in: "trail" } } };
    for (const graph of [inSheet, plain]) {
      await session.open(asJson(graph));
      await expect(session.renderAllLayers()).rejects.toMatchObject({ code: "E_RENDER", message: expect.stringMatching(/ノード "grow".*半径が大きすぎます/) });
    }
    // 失敗した後も、同じ画面で、ほかのグラフを描ける。
    const { cells } = await cellsOf({ ...inSheet, nodes: { ...inSheet.nodes, grow: { type: "filter.blur", in: "dot", radiusPx: 1 } } }, "sheet");
    expect(frameStats(1, cells[1]!, 16, 16).solid).toBeGreaterThan(0);
  }, 30_000);
});

describe("シートの保持", () => {
  it("色、粒、フレーム数の変更では描き直さず、模様の変更では描き直す。同じ内容の連番は 1 枚を共有する", async () => {
    const bundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const mist = readFileSync(join(root, "examples/flipbook-mist.fx.json"), "utf8");
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await page.addScriptTag({ content: bundle });
      const result = await page.evaluate(async (text) => {
        const api = globalThis.__fxgraph;
        const draws: Record<string, [number, number]> = {};
        const frames: Record<string, string> = {};
        const draw = async (label: string, frameIndex: number, change: (graph: MistGraph) => void, keepCache = true): Promise<void> => {
          const graph = JSON.parse(text) as MistGraph;
          change(graph);
          const opened = await api.open(graph as unknown as JsonValue, { keepCache });
          if (!opened.ok) throw new Error(opened.message);
          const frame = api.renderFrame(frameIndex);
          if (!frame.ok) throw new Error(frame.message);
          const stats = api.cacheStats()!;
          draws[label] = [stats.sheetDraws, stats.sheets];
          frames[label] = frame.value;
        };
        await draw("最初", 9, () => undefined);
        await draw("色", 9, (graph) => (graph.params.mistColor.value = "#40c060"));
        await draw("粒", 9, (graph) => (graph.nodes.big.count = 5));
        await draw("fps", 9, (graph) => (graph.canvas.fps = 30));
        await draw("模様", 9, (graph) => (graph.params.seed.value = 8));
        // 描いたことのないフレームにする。同じフレームでは、ノード単位の差分キャッシュが粒の絵を返し、シートを使わない。
        await draw("元へ戻す", 11, () => undefined);
        await draw("連番を 2 個", 11, (graph) => {
          graph.nodes.puffSheet2 = { ...graph.nodes.puffSheet };
          graph.nodes.small.in = "puffSheet2";
        });
        await draw("開き直す", 11, () => undefined, false);
        return { draws, frames };
      }, mist);
      const count = (label: string): number => result.draws[label]![0];
      const first = count("最初");
      expect(first).toBe(1);
      expect([count("色"), count("粒"), count("fps")]).toEqual([1, 1, 1]);
      expect(count("模様")).toBe(2);
      expect(count("元へ戻す")).toBe(3);
      // 使わなくなったシートは残さない。2 個目の連番は、同じ内容なので 1 枚を使い回す。
      expect(result.draws["元へ戻す"]![1]).toBe(1);
      expect(result.draws["連番を 2 個"]).toEqual([3, 1]);
      expect(result.frames["連番を 2 個"]).toBe(result.frames["元へ戻す"]);
      expect(result.frames["模様"]).not.toBe(result.frames["最初"]);
      expect(result.frames["開き直す"]).toBe(result.frames["元へ戻す"]);
    } finally {
      await browser.close();
    }
  });
});

describe("CLI", () => {
  it("render --node <連番> は、コマを並べたコンタクトシートを出す", async () => {
    const out = join(temp, "node");
    const result = await runCliAsync("render", "examples/flipbook-mist.fx.json", "--node", "puffSheet", "--scale", "1", "--out", out);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('ノード "puffSheet"（image.flipbook）の出力（64×64、16 コマ）');
    expect(result.stdout).toContain("左上の数字がコマ番号");
    const { width, height } = decodePng(readFileSync(join(out, "flipbook-mist.node.puffSheet.contact.png")));
    // 4 列 × 4 行。1 コマ 64 px に、コマの間の線が加わる。
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(256);
    expect(width).toBeLessThan(300);
  });

  it("コマの端に達した塊は、render、build、audit で W_CELL_CLIPPED になる", async () => {
    const graph = JSON.parse(readFileSync(join(root, "examples/flipbook-mist.fx.json"), "utf8")) as TestGraph;
    graph.nodes.ball!.radius = 0.6;
    const file = join(temp, "clipped.fx.json");
    writeFileSync(file, JSON.stringify(graph));
    const rendered = await runCliAsync("render", file, "--out", join(temp, "clipped"));
    expect(rendered.status, rendered.stderr).toBe(0);
    expect(rendered.stdout + rendered.stderr).toMatch(/W_CELL_CLIPPED[\s\S]*連番 "puffSheet" のコマ 0/);

    const config = join(temp, "fxgraph.config.json");
    writeFileSync(config, JSON.stringify({ version: 1, cacheDir: "cache", targets: [{ name: "fx", kind: "export", inputs: ["clipped.fx.json"], out: "built", format: "sheet" }] }));
    // 2 回目は描画キャッシュを使う。キャッシュを使っても、同じ警告が出る。
    for (const pass of ["1 回目", "2 回目"]) {
      const built = await runCliAsync("build", config);
      expect(built.stdout + built.stderr, pass).toContain("W_CELL_CLIPPED");
    }
    const audited = await runCliAsync("audit", file, "--json");
    expect(audited.stdout).toContain("W_CELL_CLIPPED");
  });

  /** 連番 2 個（sheetA、sheetB）を重ねたグラフ。塊の半径が 0.5 以上だと、コマの端で切れる。 */
  const twoSheets = (radiusA: number | string, radiusB: number | string): string => {
    const puff = (sheet: string): JsonObject => ({ type: "particle.emit", in: sheet, cellMode: "life", count: 1, distance: 0, life: 1, stagger: 0, scaleStart: 0.5, scaleEnd: 0.5 });
    return JSON.stringify({
      version: 1,
      canvas: { size: [64, 64], frames: 6 },
      nodes: {
        a: { type: "shape.circle", radius: radiusA },
        greyA: { type: "color.fill", in: "a", color: "#808080" },
        sheetA: { type: "image.flipbook", in: "greyA", cells: 16 },
        b: { type: "shape.circle", radius: radiusB },
        greyB: { type: "color.fill", in: "b", color: "#808080" },
        sheetB: { type: "image.flipbook", in: "greyB", cells: 16 },
        pa: puff("sheetA"),
        pb: puff("sheetB"),
        mix: { type: "composite.blend", a: "pa", b: "pb", mode: "normal" },
        out: { type: "output.spritesheet", in: "mix" },
      },
    });
  };

  it("render --node <粒> は、その粒が使う連番の端切れだけを警告し、--strict に反映する", async () => {
    const file = join(temp, "two.fx.json");
    writeFileSync(file, twoSheets(0.6, 0.2));
    const clipped = await runCliAsync("render", file, "--node", "pa", "--strict", "--out", join(temp, "two"));
    expect(clipped.stdout).toContain('連番 "sheetA" のコマ');
    expect(clipped.status).toBe(1);
    const clean = await runCliAsync("render", file, "--node", "pb", "--strict", "--out", join(temp, "two"));
    expect(clean.stdout).not.toContain("W_CELL_CLIPPED");
    expect(clean.status, clean.stdout).toBe(0);
  });

  it("render --node <連番の上流> は、フレームの時刻で値が範囲を外れるなら、描かずに検証エラーにする", async () => {
    const file = join(temp, "upstream.fx.json");
    const graph = JSON.parse(twoSheets(0.2, 0.2)) as TestGraph;
    graph.canvas.frames = 20;
    graph.nodes.greyA = { type: "color.opacity", in: "a", opacity: "1 - frame / 15" };
    writeFileSync(file, JSON.stringify(graph));
    expect((await runCliAsync("validate", file)).status).toBe(0);
    const result = await runCliAsync("render", file, "--node", "greyA", "--out", join(temp, "upstream"));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("error E_RANGE nodes.greyA.opacity");
    expect(result.stdout + result.stderr).not.toContain("E_RENDER");
  });

  it("fix は、修正案のない警告を、連番の ID とコマの番号を付けて出す", async () => {
    const file = join(temp, "fix.fx.json");
    writeFileSync(file, twoSheets(0.6, 0.2));
    const result = await runCliAsync("fix", file, "--out", join(temp, "fix"));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/warning W_CELL_CLIPPED[\s\S]*連番 "sheetA" のコマ 0〜15/);
    expect(result.stdout).not.toContain("警告はありませんでした");
  });

  it("verify は、基準とは別の連番に出た W_CELL_CLIPPED を、新しい警告にする", async () => {
    const folder = mkdtempSync(join(temp, "verify-"));
    const file = join(folder, "two.fx.json");
    const run = (command: string) => runCliAsync(command, folder, "--dir", join(folder, "base"), ...(command === "verify" ? ["--report", join(folder, "report.html")] : []));
    writeFileSync(file, twoSheets(0.6, 0.2));
    expect((await run("snapshot")).status).toBe(0);
    expect((await run("verify")).status).toBe(0);
    // 最後のコマだけを大きくする。粒は、6 フレームではコマ 15 を表示しないので、絵は変わらない。
    writeFileSync(file, twoSheets(0.6, "0.2 + max(0, frame - 14) * 0.4"));
    const result = await run("verify");
    expect(result.stdout).toContain('新しい警告が発生しました: W_CELL_CLIPPED（連番 "sheetB"）');
    expect(result.status).toBe(1);
  });

  it("info は、連番のコマの数、シートの大きさ、上流のノード数を出す", async () => {
    const result = await runCliAsync("info", "examples/flipbook-mist.fx.json", "--json");
    const report = JSON.parse(result.stdout) as { flipbooks: unknown[]; nodes: { compiledCount: number; estimatedPassesPerFrame: number } };
    expect(report.flipbooks).toEqual([
      { id: "puffSheet", cells: 16, cellSize: [64, 64], sheetSize: [256, 256], sheetBytes: 524_288, upstreamNodes: 6, usedBy: ["big", "small"] },
    ]);
    expect(report.nodes.compiledCount).toBe(12);
  });
});
