// 立体のノード（image.volume）の描画。CLI と同じレンダラを、ヘッドレス Chromium で動かす。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameStats, sliceZ, type FrameStats, type JsonObject, type JsonValue } from "@fxgraph/core";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM_ARGS, RenderSession } from "../src/browser";
import { root, runCliAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-volume-"));
let session: RenderSession;
let browser: Browser;
let page: Page;
beforeAll(async () => {
  session = await RenderSession.launch();
  // 断面の絵は、CLI からは取り出せないので、レンダラを直接呼ぶ。
  browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  page = await browser.newPage();
  await page.addScriptTag({ content: readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8") });
});
afterAll(async () => {
  try {
    await Promise.all([session?.close(), browser?.close()]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

interface TestGraph {
  version: number;
  canvas: JsonObject;
  nodes: Record<string, JsonObject>;
}

const asJson = (graph: TestGraph): JsonValue => graph as unknown as JsonValue;

async function framesOf(graph: TestGraph): Promise<Uint8Array[]> {
  await session.open(asJson(graph));
  return (await session.renderAllLayers()).front;
}

/** 立体 id の、frame の時刻の全断面。R が濃さ、G が発光。 */
async function slicesOf(graph: TestGraph, id: string, frame: number, slices: number): Promise<Uint8Array[]> {
  const packed = await page.evaluate(
    async ([text, node, at]) => {
      const api = globalThis.__fxgraph;
      const opened = await api.open(JSON.parse(text) as JsonValue, {});
      if (!opened.ok) throw new Error(opened.message);
      const result = api.renderSlices(node, at);
      if (!result.ok) throw new Error(result.message);
      return result.value;
    },
    [JSON.stringify(graph), id, frame] as const,
  );
  const all = new Uint8Array(Buffer.from(packed!, "base64"));
  const stride = all.length / slices;
  return Array.from({ length: slices }, (_, index) => all.slice(index * stride, (index + 1) * stride));
}

/** 2 枚の絵の、選んだ色の差の最大値。 */
function maxDiff(a: Uint8Array, b: Uint8Array, channelA?: number, channelB?: number): number {
  expect(a.length).toBe(b.length);
  let max = 0;
  if (channelA === undefined || channelB === undefined) {
    for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!));
  } else {
    for (let i = 0; i < a.length; i += 4) max = Math.max(max, Math.abs(a[i + channelA]! - b[i + channelB]!));
  }
  return max;
}

const solid = (body: JsonObject, disc: JsonObject = { radius: 0.2 }, size: [number, number] = [128, 128]): TestGraph => ({
  version: 1,
  canvas: { size, frames: 1 },
  nodes: { disc: { type: "shape.circle", softness: 0, ...disc }, body: { type: "image.volume", in: "disc", ...body }, out: { type: "output.spritesheet", in: "body" } },
});

async function statsOf(graph: TestGraph): Promise<FrameStats> {
  const [width, height] = graph.canvas.size as [number, number];
  return frameStats(0, (await framesOf(graph))[0]!, width, height);
}

/** 行か列の範囲の、明るさの平均。 */
function brightness(image: Uint8Array, width: number, inside: (x: number, y: number) => boolean): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < image.length; i += 4) {
    const index = i / 4;
    if (image[i + 3]! < 200 || !inside(index % width, Math.floor(index / width))) continue;
    sum += image[i]!;
    count++;
  }
  expect(count).toBeGreaterThan(20);
  return sum / count;
}

describe("断面", () => {
  /** z と t の両方で変わり、px 単位の値も含む上流。z を数値に置き換えれば、そのまま別のグラフになる。 */
  const upstream = (z: string): Record<string, JsonObject> => ({
    noise: { type: "noise.fbm", scale: 4, evolve: "0.5 * t", depth: `(${z} - 0.5) * 0.6`, seed: 3 },
    ball: { type: "shape.circle", center: ["0.45 + 0.1 * t", 0.55], radius: `(0.15 + 0.15 * t) * sqrt(1 - pow(2 * ${z} - 1, 2))`, softness: 0.05 },
    warp: { type: "distort.displace", in: "ball", map: "noise", amount: 0.1 },
    lump: { type: "filter.blur", in: "warp", radiusPx: 1.5 },
    heat: { type: "shape.circle", radius: `0.1 + 0.1 * ${z}`, softness: 0.1 },
  });

  it.each([
    ["正方形", { size: [96, 96], frames: 5, loop: false }, 0.5],
    ["横長、refSize あり、ループ素材", { size: [128, 80], refSize: [64, 40], frames: 9, loop: true }, 0.5],
    ["縦長、割り切れない倍率", { size: [70, 110], frames: 5, loop: false }, 0.37],
  ] as const)("z を数値に置き換えた別のグラフの、同じフレームの絵と一致する（%s）", async (_name, canvas, sliceScale) => {
    const slices = 10;
    const graph: TestGraph = {
      version: 1,
      canvas: canvas as unknown as JsonObject,
      nodes: { ...upstream("z"), body: { type: "image.volume", in: "lump", glow: "heat", slices, sliceScale }, out: { type: "output.spritesheet", in: "body" } },
    };
    const frame = 3;
    const images = await slicesOf(graph, "body", frame, slices);
    const size = [Math.round(canvas.size[0] * sliceScale), Math.round(canvas.size[1] * sliceScale)];
    const smaller = { ...canvas, size, refSize: [...("refSize" in canvas ? canvas.refSize : canvas.size)] };
    for (const index of [0, 2, 5, 9]) {
      const fixed = (source: string): TestGraph => ({
        version: 1,
        canvas: smaller,
        nodes: { ...upstream(String(sliceZ(index, slices))), out: { type: "output.spritesheet", in: source } },
      });
      // 図形は白なので、プリマルチプライドの赤が、そのまま明るさになる。
      const density = (await framesOf(fixed("lump")))[frame]!;
      const glow = (await framesOf(fixed("heat")))[frame]!;
      expect(maxDiff(images[index]!, density, 0, 3), `断面 ${index} の濃さ`).toBeLessThanOrEqual(1);
      expect(maxDiff(images[index]!, glow, 1, 3), `断面 ${index} の発光`).toBeLessThanOrEqual(1);
    }
    // 比べる絵が空では、確認にならない。断面どうしも違う。
    expect(images[5]!.some((value, i) => i % 4 === 0 && value > 200)).toBe(true);
    expect(maxDiff(images[2]!, images[5]!)).toBeGreaterThan(50);
  });
});

describe("立体の形", () => {
  // 半径 0.2、高さ 0.6 の円柱。真横からは幅 0.4、高さ 0.6 の長方形、真上からは直径 0.4 の円に見える。
  it.each([
    ["正方形", [128, 128]],
    ["横長", [192, 128]],
    ["縦長", [128, 192]],
  ] as const)("円柱は、真横から見ると長方形、真上から見ると円になる（%s）", async (_name, size) => {
    const at = async (tilt: number): Promise<[number, number]> => {
      const { bbox } = await statsOf(solid({ height: 0.6, tilt, sliceScale: 1, density: 4 }, undefined, [...size]));
      const [x0, y0, x1, y1] = bbox!;
      // 中心は、キャンバスの中央。
      expect(Math.abs(x0 + x1 - (size[0] - 1))).toBeLessThanOrEqual(2);
      expect(Math.abs(y0 + y1 - (size[1] - 1))).toBeLessThanOrEqual(2);
      return [x1 - x0 + 1, y1 - y0 + 1];
    };
    const expectSize = ([w, h]: [number, number], width: number, height: number): void => {
      expect(Math.abs(w - width)).toBeLessThanOrEqual(4);
      expect(Math.abs(h - height)).toBeLessThanOrEqual(4);
    };
    expectSize(await at(0), 0.4 * 128, 0.6 * 128);
    expectSize(await at(90), 0.4 * 128, 0.4 * 128);
  });

  it("z は 1 が上。断面の絵の下が手前になる", async () => {
    // 上ほど太い形は、真横から見ると上が広い。
    const cone = (await framesOf(solid({ height: 0.6, tilt: 0, density: 4 }, { radius: "0.05 + 0.25 * z" })))[0]!;
    const widthAt = (y: number): number => Array.from({ length: 128 }, (_, x) => cone[(y * 128 + x) * 4 + 3]! > 128).filter(Boolean).length;
    expect(widthAt(35)).toBeGreaterThan(widthAt(92) + 20);
    // 断面の絵の下に置いた円は、真上から見ると画面の下に見える。
    const { bbox } = await statsOf(solid({ tilt: 90 }, { center: [0.5, 0.75], radius: 0.1 }));
    expect(bbox![1]).toBeGreaterThan(64);
  });

  it("spin は、上から見て時計回りに回す", async () => {
    // 右に置いた円は、90 度回すと、真上から見て下へ来る。
    const { bbox } = await statsOf(solid({ tilt: 90, spin: 90 }, { center: [0.8, 0.5], radius: 0.08 }));
    expect((bbox![0] + bbox![2]) / 2).toBeCloseTo(64, -0.5);
    expect((bbox![1] + bbox![3]) / 2).toBeGreaterThan(90);
  });

  it("光のある側が明るい。影を消すと、明るさは一様になる", async () => {
    const ball = { radius: "0.3 * sqrt(1 - pow(2 * z - 1, 2))", softness: 0.04 };
    const left = (x: number): boolean => x < 50;
    const right = (x: number): boolean => x > 78;
    const lit = (await framesOf(solid({ lightAngle: 180 }, ball)))[0]!;
    expect(brightness(lit, 128, left)).toBeGreaterThan(brightness(lit, 128, right) + 60);
    const opposite = (await framesOf(solid({ lightAngle: 0 }, ball)))[0]!;
    expect(brightness(opposite, 128, right)).toBeGreaterThan(brightness(opposite, 128, left) + 60);
    const below = (await framesOf(solid({ lightAngle: 90 }, ball)))[0]!;
    expect(brightness(below, 128, (_x, y) => y > 78)).toBeGreaterThan(brightness(below, 128, (_x, y) => y < 50) + 60);
    const flat = (await framesOf(solid({ shadow: 0 }, ball)))[0]!;
    expect(Math.abs(brightness(flat, 128, left) - brightness(flat, 128, right))).toBeLessThan(3);
  });
});

describe("決定性", () => {
  it("glow をつながない立体に、同じ大きさの別の立体の発光は残らない", async () => {
    const graph = solid({});
    const alone = (await framesOf(graph))[0]!;
    // つないでいない発光は 0。glowStrength を変えても、絵は変わらない。
    expect(maxDiff((await framesOf(solid({ glowStrength: 0 })))[0]!, alone)).toBe(0);
    graph.nodes.bright = { type: "image.volume", in: "disc", glow: "disc", glowStrength: 3 };
    graph.nodes.mix = { type: "composite.blend", a: "bright", b: "body" };
    graph.nodes.out!.in = "mix";
    await session.open(asJson(graph));
    await session.renderFrame(0);
    expect(maxDiff((await session.renderNode(0, "body"))!, alone)).toBe(0);
    expect(maxDiff((await session.renderNode(0, "bright"))!, alone)).toBeGreaterThan(20);
  });

  it("描く順を変えても、描き直しても、出力は 1 バイトも変わらない", async () => {
    const graph = JSON.parse(readFileSync(join(root, "examples/volume-blast.fx.json"), "utf8")) as TestGraph;
    const sequential = await framesOf(graph);
    await session.open(asJson(graph));
    for (const frame of [9, 2, 11, 2, 0, 7]) expect(Buffer.from(await session.renderFrame(frame)).equals(sequential[frame]!), `フレーム ${frame}`).toBe(true);
    // 上流を直接描いた後（z = 0.5 の絵を作った後）でも、変わらない。
    await session.renderNode(5, "solid");
    expect(Buffer.from(await session.renderFrame(5)).equals(sequential[5]!)).toBe(true);
  });

  it("同じ上流を、立体と、立体の外の両方で使っても混ざらない", async () => {
    const disc: JsonObject = { type: "shape.circle", radius: 0.2, softness: 0.05 };
    const plain = (await framesOf({ version: 1, canvas: { size: [64, 64], frames: 1 }, nodes: { disc, out: { type: "output.spritesheet", in: "disc" } } }))[0]!;
    const graph: TestGraph = {
      version: 1,
      canvas: { size: [64, 64], frames: 1 },
      nodes: { disc, body: { type: "image.volume", in: "disc" }, mix: { type: "composite.blend", a: "body", b: "disc" }, out: { type: "output.spritesheet", in: "mix" } },
    };
    await session.open(asJson(graph));
    await session.renderFrame(0);
    expect(maxDiff((await session.renderNode(0, "disc"))!, plain)).toBe(0);
  });
});

describe("noise.fbm の depth", () => {
  const noise = (params: JsonObject): TestGraph => ({
    version: 1,
    canvas: { size: [64, 64], frames: 1 },
    nodes: { noise: { type: "noise.fbm", scale: 4, octaves: 3, seed: 2, ...params }, out: { type: "output.spritesheet", in: "noise" } },
  });

  it("1 オクターブでは、evolve に depth × scale を足した絵と同じになる。複数のオクターブでは違う", async () => {
    const [deep] = await framesOf(noise({ octaves: 1, depth: 0.2 }));
    const [moved] = await framesOf(noise({ octaves: 1, evolve: 0.8 }));
    expect(maxDiff(deep!, moved!)).toBeLessThanOrEqual(1);
    const [deep3] = await framesOf(noise({ depth: 0.2 }));
    const [moved3] = await framesOf(noise({ evolve: 0.8 }));
    expect(maxDiff(deep3!, moved3!)).toBeGreaterThan(20);
  });
});

describe("断面の端切れ（W_SLICE_CLIPPED）", () => {
  /** 立体 2 個を重ねたグラフ。円の半径が 0.5 以上だと、断面の端で切れる。画面では小さく見えるので、キャンバスの端には達しない。 */
  const twoVolumes = (radiusA: number | string, radiusB: number | string, extra: JsonObject = {}): TestGraph => ({
    version: 1,
    canvas: { size: [64, 64], frames: 6 },
    nodes: {
      a: { type: "shape.circle", radius: radiusA },
      bodyA: { type: "image.volume", in: "a", slices: 10, ...extra },
      b: { type: "shape.circle", radius: radiusB },
      bodyB: { type: "image.volume", in: "b", slices: 12, ...extra },
      mix: { type: "composite.blend", a: "bodyA", b: "bodyB" },
      small: { type: "transform.affine", in: "mix", scale: 0.4 },
      out: { type: "output.spritesheet", in: "small" },
    },
  });
  const clippedOf = async (graph: TestGraph, draw = true): Promise<unknown> => {
    await session.open(asJson(graph));
    if (draw) await session.renderAllLayers();
    return session.clippedSlices();
  };

  it("絵が端に達したフレームと断面だけを示す。描く前に呼んでも、同じ結果になる", async () => {
    // フレーム 4 と 5 の、上の 3 枚だけが大きい。
    const graph = twoVolumes("0.2 + 0.4 * step(3.5, frame) * step(0.7, z)", 0.3);
    const expected = [4, 5].map((frame) => ({ node: "bodyA", frame, slices: [7, 8, 9] }));
    expect(await clippedOf(graph)).toEqual(expected);
    // 差分キャッシュから絵を使い回すとき。
    expect(await clippedOf(graph)).toEqual(expected);
    const other = twoVolumes("0.2 + 0.4 * step(3.5, frame) * step(0.7, z)", 0.31);
    expect(await clippedOf(other, false)).toEqual(expected);
  });

  it.each([
    ["左", [0, 0.5]],
    ["右", [1, 0.5]],
    ["上", [0.5, 0]],
    ["下", [0.5, 1]],
  ] as const)("断面の%sの端を調べる。一番下と一番上の断面に絵があるだけでは、警告しない", async (_name, center) => {
    const graph = solid({ slices: 8 }, { radius: 0.1, center: [...center] }, [96, 64]);
    expect(await clippedOf(graph)).toEqual([{ node: "body", frame: 0, slices: [0, 1, 2, 3, 4, 5, 6, 7] }]);
    expect(await clippedOf(solid({ slices: 8 }, { radius: 0.3 }, [96, 64]))).toEqual([]);
  });

  it("発光だけが端に達していても、濃さがなければ警告しない。見えないほど薄い絵も警告しない", async () => {
    const graph = solid({ glow: "wide" }, { radius: 0.2 });
    graph.nodes.wide = { type: "shape.circle", radius: 0.9 };
    expect(await clippedOf(graph)).toEqual([]);
    const faint = solid({ in: "thin" }, { radius: 0.9 });
    faint.nodes.thin = { type: "color.opacity", in: "disc", opacity: 0.04 };
    expect(await clippedOf(faint)).toEqual([]);
  });

  it("残像（区切りの途中の時刻でも立体を描く）をつないでも、フレームの時刻の断面だけを調べる", async () => {
    // フレームの時刻（整数）では小さく、途中の時刻でだけ大きい。
    const graph = solid({ slices: 8 }, { radius: "0.2 + 0.5 * step(0.2, abs(frame - round(frame)))" });
    graph.canvas.frames = 4;
    graph.nodes.tail = { type: "filter.trail", in: "body", substeps: 2 };
    graph.nodes.out!.in = "tail";
    expect(await clippedOf(graph)).toEqual([]);
  });

  it("render、build、audit、fix に出る。render --node は、その立体だけを調べる", async () => {
    const file = join(temp, "two.fx.json");
    const graph = twoVolumes(0.6, 0.2);
    // 動かない絵なので、ループ素材にして、ほかの警告（W_ENDS_VISIBLE）が出ないようにする。
    graph.canvas.loop = true;
    writeFileSync(file, JSON.stringify(graph));
    const rendered = await runCliAsync("render", file, "--strict", "--out", join(temp, "two"));
    expect(rendered.stdout).toMatch(/W_SLICE_CLIPPED[\s\S]*立体 "bodyA" のフレーム 0〜5 で、断面 0〜9/);
    expect(rendered.stdout).not.toContain("W_CLIPPED");
    expect(rendered.status).toBe(1);
    const stats = JSON.parse(readFileSync(join(temp, "two/two.stats.json"), "utf8")) as { warnings: { code: string; frames: number[] }[] };
    expect(stats.warnings).toMatchObject([{ code: "W_SLICE_CLIPPED", frames: [0, 1, 2, 3, 4, 5] }]);
    const clean = await runCliAsync("render", file, "--node", "bodyB", "--strict", "--out", join(temp, "two"));
    expect(clean.status, clean.stdout).toBe(0);
    // 上流だけを描くときは、立体を描かないので調べない。
    const upstream = await runCliAsync("render", file, "--node", "a", "--out", join(temp, "two"));
    expect(upstream.stdout).not.toContain("W_SLICE_CLIPPED");

    const config = join(temp, "fxgraph.config.json");
    writeFileSync(config, JSON.stringify({ version: 1, cacheDir: "cache", targets: [{ name: "fx", kind: "export", inputs: ["two.fx.json"], out: "built", format: "sheet" }] }));
    for (const pass of ["1 回目", "2 回目（描画キャッシュ）"]) {
      const built = await runCliAsync("build", config);
      expect(built.stdout + built.stderr, pass).toContain("W_SLICE_CLIPPED");
    }
    expect((await runCliAsync("audit", file, "--json")).stdout).toContain("W_SLICE_CLIPPED");
    const fixed = await runCliAsync("fix", file, "--out", join(temp, "fix"));
    expect(fixed.stdout).toMatch(/warning W_SLICE_CLIPPED[\s\S]*立体 "bodyA"/);
  });

  it("verify は、基準とは別の立体に出たものを、新しい警告にする", async () => {
    const folder = mkdtempSync(join(temp, "verify-"));
    const file = join(folder, "two.fx.json");
    const run = (command: string) => runCliAsync(command, folder, "--dir", join(folder, "base"), ...(command === "verify" ? ["--report", join(folder, "report.html")] : []));
    // 濃さの倍率を 0 にして、どちらの立体も見えなくする。断面が変わっても、絵は変わらない。
    writeFileSync(file, JSON.stringify(twoVolumes(0.6, 0.2, { density: 0 })));
    expect((await run("snapshot")).status).toBe(0);
    expect((await run("verify")).status).toBe(0);
    writeFileSync(file, JSON.stringify(twoVolumes(0.6, 0.6, { density: 0 })));
    const result = await run("verify");
    expect(result.stdout).toContain('新しい警告が発生しました: W_SLICE_CLIPPED（立体 "bodyB"）');
    expect(result.status).toBe(1);
  });
});

describe("差分キャッシュ", () => {
  it("立体より下流の色だけを変えたときは、断面も立体も描き直さない。警告も、同じ内容で残る", async () => {
    const tinted = (color: string): TestGraph => {
      const graph = twoFrames();
      graph.nodes.tint = { type: "color.fill", in: "body", color };
      graph.nodes.out!.in = "tint";
      return graph;
    };
    const twoFrames = (): TestGraph => {
      const graph = solid({ slices: 8 }, { radius: 0.1, center: [0, 0.5] }, [64, 64]);
      graph.canvas.frames = 2;
      return graph;
    };
    const result = await page.evaluate(
      async ([before, after]) => {
        const api = globalThis.__fxgraph;
        const unwrap = <T,>(value: { ok: true; value: T } | { ok: false; message: string }): T => {
          if (!value.ok) throw new Error(value.message);
          return value.value;
        };
        const drawAll = (): string[] => [0, 1].map((frame) => unwrap(api.renderFrame(frame)));
        unwrap(await api.open(JSON.parse(before) as JsonValue, {}));
        drawAll();
        const clippedBefore = unwrap(api.clippedSlices());
        const first = api.cacheStats()!;
        unwrap(await api.open(JSON.parse(after) as JsonValue, { keepCache: true }));
        const reused = drawAll();
        const clippedAfter = unwrap(api.clippedSlices());
        const second = api.cacheStats()!;
        unwrap(await api.open(JSON.parse(after) as JsonValue, {}));
        return { reused, fresh: drawAll(), clippedBefore, clippedAfter, misses: second.misses - first.misses, hits: second.hits - first.hits };
      },
      [JSON.stringify(tinted("#ff0000")), JSON.stringify(tinted("#00ff00"))] as const,
    );
    // 描き直すのは、2 フレームの color.fill だけ。
    expect(result.misses).toBe(2);
    expect(result.hits).toBeGreaterThanOrEqual(2);
    expect(result.reused).toEqual(result.fresh);
    expect(result.clippedBefore.map(({ node, frame }) => [node, frame])).toEqual([["body", 0], ["body", 1]]);
    expect(result.clippedAfter).toEqual(result.clippedBefore);
  });
});

describe("info", () => {
  it("1 フレームの描画回数に、立体の上流を、断面の数だけ数える", async () => {
    const result = await runCliAsync("info", "examples/volume-blast.fx.json", "--json");
    const { nodes } = JSON.parse(result.stdout) as { nodes: { compiledCount: number; depth: number; estimatedPassesPerFrame: number } };
    // 断面 7 ノード × 32 枚と、立体、色。
    expect(nodes).toMatchObject({ compiledCount: 9, estimatedPassesPerFrame: 7 * 32 + 2 });
    expect(nodes.depth).toBeGreaterThan(2);
  });
});
