// Wave 22 統合テスト（描画・高速化・表現力・CLI 検証）
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { afterAll, describe, expect, it } from "vitest";
import { compileGraph, exportGraphShader, registry, type JsonValue, type ShaderVerifyRequest } from "@fxgraph/core";
import { CHROMIUM_ARGS, initRunnerPage } from "../src/browser";
import { readDaemonLock } from "../src/commands/daemon";
import { root, runCliAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave22-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe("Wave 22-A: 差分キャッシュ & パレット LUT シェーダー再利用", () => {
  it("color.paletteSwap / color.quantize はパレット色・色数変更でシェーダーを再コンパイルせず、既存基準画像とバイト一致する", async () => {
    // 1. 既存見本（palette-swap / pixel-fire / blob-sdf-pixel）が基準画像と 100% バイト一致
    for (const name of ["palette-swap", "pixel-fire", "blob-sdf-pixel"] as const) {
      const out = join(temp, `compat-${name}`);
      const res = await runCliAsync("render", `examples/${name}.fx.json`, "--out", out);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      const actual = readFileSync(join(out, `${name}.sheet.png`));
      const expected = readFileSync(join(root, `examples/expected/${name}.sheet.png`));
      expect(actual.equals(expected), `${name}.sheet.png must be byte-identical`).toBe(true);
    }

    // 2. パレット色と色数を 6 回変えても Renderer.programCount が一切増えないことを検証
    const rendererBundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await page.addScriptTag({ content: rendererBundle });
      const result = await page.evaluate(() => {
        const api = globalThis.__fxgraph;
        const makeSwap = (to: string[]): JsonValue => ({
          version: 1,
          canvas: { size: [32, 32], frames: 2 },
          nodes: {
            c: { type: "shape.circle", radius: 0.35, softness: 0 },
            f: { type: "color.fill", in: "c", color: "#44cc66" },
            sw: { type: "color.paletteSwap", in: "f", from: ["#44cc66", "#228844", "#113322"].slice(0, to.length), to, tolerance: 0.1, softness: 0 },
            out: { type: "output.spritesheet", in: "sw" },
          },
        });
        const makeQuant = (palette: string[]): JsonValue => ({
          version: 1,
          canvas: { size: [32, 32], frames: 2 },
          nodes: {
            c: { type: "shape.circle", radius: 0.35, softness: 0.1 },
            f: { type: "color.fill", in: "c", color: "#ee8833" },
            q: { type: "color.quantize", in: "f", mode: "palette", palette, dither: 0.3, hardAlpha: false },
            out: { type: "output.spritesheet", in: "q" },
          },
        });

        const swapPalettes = [
          ["#ee5544", "#992222"],
          ["#3388ff", "#1144aa"],
          ["#ffee44", "#cc8800", "#553300"],
          ["#ff44cc", "#881166", "#330022"],
        ];
        const swapCounts: number[] = [];
        const swapFrames: string[] = [];
        for (const pal of swapPalettes) {
          api.open(makeSwap(pal));
          const r = api.renderFrame(0);
          if (!r.ok) throw new Error(r.message);
          swapFrames.push(r.value);
          swapCounts.push(api.cacheStats()!.programCount);
        }

        const quantPalettes = [
          ["#111111", "#ff8822", "#ffffff"],
          ["#001133", "#2288ff", "#aaeeff", "#ffffff"],
          ["#220022", "#9933cc", "#ff66cc", "#ffeeaa", "#ffffff"],
        ];
        const quantCounts: number[] = [];
        const quantFrames: string[] = [];
        for (const pal of quantPalettes) {
          api.open(makeQuant(pal));
          const r = api.renderFrame(0);
          if (!r.ok) throw new Error(r.message);
          quantFrames.push(r.value);
          quantCounts.push(api.cacheStats()!.programCount);
        }

        return { swapCounts, quantCounts, swapUnique: new Set(swapFrames).size, quantUnique: new Set(quantFrames).size };
      });

      // 初回コンパイル後、パレット色・停止点数を変えてもプログラム数は 1 つも増えない。
      expect(new Set(result.swapCounts).size).toBe(1);
      expect(new Set(result.quantCounts).size).toBe(1);
      expect(result.swapUnique).toBe(4);
      expect(result.quantUnique).toBe(3);
      await page.close();
    } finally {
      await browser.close();
    }
  });

  it("ノード単位差分キャッシュは下流編集時に上流状態ノード（sim.fluid / filter.trail 等）を再利用し、キャッシュ無効時と 1 バイトも変わらない", async () => {
    const rendererBundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const fluidGraph = JSON.parse(readFileSync(join(root, "examples/fluid-smoke.fx.json"), "utf8")) as Record<string, unknown>;
    const smokeGraph = JSON.parse(readFileSync(join(root, "examples/smoke.fx.json"), "utf8")) as Record<string, unknown>;

    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await page.addScriptTag({ content: rendererBundle });

      const result = await page.evaluate(
        ([fluidText, smokeText]: readonly [string, string]) => {
          const api = globalThis.__fxgraph;
          const makeStatefulDownstream = (opacity: number): JsonValue => ({
            version: 1,
            canvas: { size: [64, 64], frames: 8, loop: false },
            nodes: {
              dot: { type: "shape.circle", center: { from: [0.2, 0.5], to: [0.8, 0.5] }, radius: 0.08 },
              trail: { type: "filter.trail", in: "dot", length: 0.5, substeps: 3 },
              tint: { type: "color.fill", in: "trail", color: "#44aaff" },
              fade: { type: "color.opacity", in: "tint", opacity },
              out: { type: "output.spritesheet", in: "fade" },
            },
          });

          // 1. キャッシュ有効で全 8 フレーム描画 → 下流 fade.opacity のみ変更（keepCache: true）して順不同描画
          api.open(makeStatefulDownstream(1.0));
          for (let f = 0; f < 8; f++) {
            const r = api.renderFrame(f);
            if (!r.ok) throw new Error(r.message);
          }
          const statsBefore = api.cacheStats()!;

          api.open(makeStatefulDownstream(0.6), { keepCache: true });
          const order = [6, 2, 7, 0, 4, 2, 5];
          const cachedOut: string[] = [];
          for (const f of order) {
            const r = api.renderFrame(f);
            if (!r.ok) throw new Error(r.message);
            cachedOut.push(r.value);
          }
          const statsAfter = api.cacheStats()!;

          // 1b. キャッシュ上限（maxBytes = 128 KiB）を設定しても上限超過・出力劣化が起きないこと
          api.configureCache({ maxBytes: 128 * 1024 });
          api.open(makeStatefulDownstream(0.6), { keepCache: true });
          const cappedFrame = api.renderFrame(6);
          if (!cappedFrame.ok) throw new Error(cappedFrame.message);
          const statsCapped = api.cacheStats()!;
          const cappedEqual = cappedFrame.value === cachedOut[0];
          const cappedWithinBudget = statsCapped.bytes <= 128 * 1024;
          api.configureCache({ maxBytes: 64 * 1024 * 1024 });

          // 2. キャッシュ無効で同じ下流編集グラフを順不同描画 → 1 バイトも変わらないこと
          api.configureCache({ enabled: false });
          const statsDisabled = api.cacheStats()!;
          api.open(makeStatefulDownstream(0.6));
          const uncachedOut: string[] = [];
          for (const f of order) {
            const r = api.renderFrame(f);
            if (!r.ok) throw new Error(r.message);
            uncachedOut.push(r.value);
          }

          // 3. ループ状態ノード（smoke.fx.json: preroll あり）と sim.fluid（fluid-smoke.fx.json）でも
          //    キャッシュ有効（順不同）と無効が 1 バイトも変わらないこと
          const fluidJson = JSON.parse(fluidText) as JsonValue;
          const smokeJson = JSON.parse(smokeText) as JsonValue;
          const compareLoopAndFluid = (g: JsonValue, frames: number[]) => {
            api.configureCache({ enabled: true, clear: true });
            api.open(g);
            const a = frames.map((f) => {
              const r = api.renderFrame(f);
              if (!r.ok) throw new Error(r.message);
              return r.value;
            });
            api.configureCache({ enabled: false });
            api.open(g);
            const b = frames.map((f) => {
              const r = api.renderFrame(f);
              if (!r.ok) throw new Error(r.message);
              return r.value;
            });
            return a.every((v, i) => v === b[i]);
          };

          const fluidSame = compareLoopAndFluid(fluidJson, [0, 4, 8, 12, 4, 0]);
          const smokeSame = compareLoopAndFluid(smokeJson, [0, 6, 12, 18, 6, 0]);

          // 4. reset() で差分キャッシュが完全に解放されること（bytes === 0, entries === 0）
          api.configureCache({ enabled: true });
          api.open(fluidJson);
          api.renderFrame(2);
          const beforeReset = api.cacheStats()!;
          api.reset();
          const afterReset = api.cacheStats()!;

          return {
            downstreamEqual: cachedOut.every((v, i) => v === uncachedOut[i]),
            cappedEqual,
            cappedWithinBudget,
            hitsDelta: statsAfter.hits - statsBefore.hits,
            missesDelta: statsAfter.misses - statsBefore.misses,
            bytesWithinCap: statsAfter.bytes <= statsAfter.maxBytes,
            disabledCleared: statsDisabled.entries === 0 && statsDisabled.bytes === 0,
            fluidSame,
            smokeSame,
            hadCachedBeforeReset: beforeReset.entries > 0 && beforeReset.bytes > 0,
            clearedAfterReset: afterReset.entries === 0 && afterReset.bytes === 0,
          };
        },
        [JSON.stringify(fluidGraph), JSON.stringify(smokeGraph)] as const,
      );

      expect(result.downstreamEqual).toBe(true);
      expect(result.cappedEqual).toBe(true);
      expect(result.cappedWithinBudget).toBe(true);
      // 上流（tint/trail/dot）はキャッシュヒットでスキップされ、再評価（miss）は下流 fade のみ（6 ユニークフレーム）！
      expect(result.hitsDelta).toBeGreaterThanOrEqual(6);
      expect(result.missesDelta).toBeLessThanOrEqual(7);
      expect(result.bytesWithinCap).toBe(true);
      expect(result.disabledCleared).toBe(true);
      expect(result.fluidSame).toBe(true);
      expect(result.smokeSame).toBe(true);
      expect(result.hadCachedBeforeReset).toBe(true);
      expect(result.clearedAfterReset).toBe(true);

      await page.close();
    } finally {
      await browser.close();
    }
  });

  it("差分キャッシュ所有権回帰: 同一兄弟ノード・極小上限 LRU 追い出し・keepCache 画像保持でバイト一致と参照カウント 0 を保つ", async () => {
    const rendererBundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await initRunnerPage(page, rendererBundle);

      const res = await page.evaluate(async () => {
        const api = globalThis.__fxgraph;

        // 1. 同一フィンガープリントを持つ兄弟ノード（c1/c2/c3）＋keepCache 繰り返し編集
        const makeSiblings = (color: string): JsonValue => ({
          version: 1,
          canvas: { size: [32, 32], frames: 2 },
          nodes: {
            c1: { type: "shape.circle", radius: 0.28 },
            c2: { type: "shape.circle", radius: 0.28 },
            c3: { type: "shape.circle", radius: 0.28 },
            m1: { type: "composite.layers", in1: "c1", in2: "c2", in3: "c3", mode: "add" },
            tint: { type: "color.fill", in: "m1", color },
            out: { type: "output.spritesheet", in: "tint" },
          },
        });
        api.configureCache({ enabled: true, maxBytes: 16 * 1024 * 1024, clear: true });
        await api.open(makeSiblings("#44ccff"));
        const sibFirst = api.renderFrame(0);
        if (!sibFirst.ok) throw new Error(sibFirst.message);
        await api.open(makeSiblings("#ff6644"), { keepCache: true });
        const sibCached = api.renderFrame(0);
        if (!sibCached.ok) throw new Error(sibCached.message);
        api.configureCache({ enabled: false });
        const afterSibClear = api.cacheStats()!;
        await api.open(makeSiblings("#ff6644"));
        const sibUncached = api.renderFrame(0);
        if (!sibUncached.ok) throw new Error(sibUncached.message);

        // 2. 極小 maxBytes（1 ターゲット = 8192B、2 ターゲット = 16384B）でフレーム内 LRU 追い出しを起こしても
        //    線形マルチパス鎖＆3 兄弟ダイヤモンドの双方がキャッシュ無効時とバイト一致＆リーク 0 であること
        const makeLinearChain = (): JsonValue => ({
          version: 1,
          canvas: { size: [32, 32], frames: 2 },
          nodes: {
            c: { type: "shape.circle", radius: 0.3 },
            f: { type: "color.fill", in: "c", color: "#55ddff" },
            b: { type: "filter.blur", in: "f", radiusPx: 3 },
            g: { type: "filter.glow", in: "b", radiusPx: 4, strength: 1.2 },
            out: { type: "output.spritesheet", in: "g" },
          },
        });
        const targetBytes = 32 * 32 * 8; // RGBA16F = 8 bytes/px
        let tightCapExact = true;
        let tightCapLeaks = false;
        for (const graph of [makeLinearChain(), makeSiblings("#88ee44")]) {
          api.configureCache({ enabled: false });
          await api.open(graph);
          const ref = api.renderFrame(0);
          if (!ref.ok) throw new Error(ref.message);
          for (const mult of [1, 2]) {
            const cap = targetBytes * mult;
            api.configureCache({ enabled: true, maxBytes: cap, clear: true });
            await api.open(graph);
            const cur = api.renderFrame(0);
            if (!cur.ok) throw new Error(cur.message);
            const st = api.cacheStats()!;
            if (cur.value !== ref.value || st.bytes > cap) tightCapExact = false;
            api.configureCache({ enabled: false });
            const stCleared = api.cacheStats()!;
            if (stCleared.heldTargets !== 0 || stCleared.poolSize !== stCleared.totalTargets) tightCapLeaks = true;
          }
        }

        // 3. keepCache: true + image.load で同一画像バイトなら上流ヒット、画像差し替え時は無効化されること
        const makeSolidB64 = (r: number, g: number, b: number): string => {
          const buf = new Uint8Array(4 * 4 * 4);
          for (let i = 0; i < buf.length; i += 4) {
            buf[i] = r;
            buf[i + 1] = g;
            buf[i + 2] = b;
            buf[i + 3] = 255;
          }
          let bin = "";
          for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]!);
          return btoa(bin);
        };
        const imgRed = { width: 4, height: 4, data: makeSolidB64(255, 0, 0) };
        const imgBlue = { width: 4, height: 4, data: makeSolidB64(0, 0, 255) };
        const makeImgGraph = (opacity: number): JsonValue => ({
          version: 1,
          canvas: { size: [16, 16], frames: 2 },
          nodes: {
            src: { type: "image.load", path: "tile.png", filter: "nearest" },
            op: { type: "color.opacity", in: "src", opacity },
            out: { type: "output.spritesheet", in: "op" },
          },
        });
        api.configureCache({ enabled: true, maxBytes: 16 * 1024 * 1024, clear: true });
        const o1 = await api.open(makeImgGraph(1.0), { images: { "tile.png": imgRed } });
        if (!o1.ok) throw new Error(o1.message);
        const imgR1 = api.renderFrame(0);
        if (!imgR1.ok) throw new Error(imgR1.message);
        const stBeforeImg = api.cacheStats()!;
        // 同一画像バイトで下流 opacity だけ変更 → src がキャッシュヒットする
        const o2 = await api.open(makeImgGraph(0.5), { images: { "tile.png": imgRed }, keepCache: true });
        if (!o2.ok) throw new Error(o2.message);
        const imgR2 = api.renderFrame(0);
        if (!imgR2.ok) throw new Error(imgR2.message);
        const stAfterImg = api.cacheStats()!;
        // 画像バイトを変更 → src が無効化されて青が描画される
        const o3 = await api.open(makeImgGraph(0.5), { images: { "tile.png": imgBlue }, keepCache: true });
        if (!o3.ok) throw new Error(o3.message);
        const imgR3 = api.renderFrame(0);
        if (!imgR3.ok) throw new Error(imgR3.message);
        api.reset();
        const afterReset = api.cacheStats()!;

        return {
          sibEqual: sibCached.value === sibUncached.value,
          sibClean: afterSibClear.heldTargets === 0 && afterSibClear.poolSize === afterSibClear.totalTargets,
          tightCapExact,
          tightCapLeaks,
          imgCacheHits: stAfterImg.hits - stBeforeImg.hits,
          imgChangedOutput: imgR3.value !== imgR2.value,
          resetClean: afterReset.entries === 0 && afterReset.heldTargets === 0 && afterReset.poolSize === afterReset.totalTargets,
        };
      });

      expect(res.sibEqual).toBe(true);
      expect(res.sibClean).toBe(true);
      expect(res.tightCapExact).toBe(true);
      expect(res.tightCapLeaks).toBe(false);
      expect(res.imgCacheHits).toBeGreaterThanOrEqual(1);
      expect(res.imgChangedOutput).toBe(true);
      expect(res.resetClean).toBe(true);
      await page.close();
    } finally {
      await browser.close();
    }
  });
});

describe("Wave 22-B: shape.border & image.load playback モード強化", () => {
  it("shape.border は全周枠線・周長トレース・canvas.refSize の *Px スケールを一貫描画する", async () => {
    const out128 = join(temp, "border-128");
    const out256 = join(temp, "border-256");
    const r1 = await runCliAsync("render", "examples/card-border-trace.fx.json", "--out", out128);
    expect(r1.status, r1.stdout + r1.stderr).toBe(0);
    const stats128 = JSON.parse(readFileSync(join(out128, "card-border-trace.stats.json"), "utf8")) as {
      warnings: { code: string }[];
      frames: { coverage: number; solid: number }[];
    };
    expect(stats128.warnings).toEqual([]);
    expect(stats128.frames).toHaveLength(16);
    expect(stats128.frames[0]!.coverage).toBeGreaterThan(0.1);

    // canvas.size を 256x256（refSize: [128, 128] のまま）に拡大しても *Px が短辺比 2x でスケールし相対 coverage が保たれる。
    const graph256 = JSON.parse(readFileSync(join(root, "examples/card-border-trace.fx.json"), "utf8")) as {
      canvas: { size: [number, number] };
    };
    graph256.canvas.size = [256, 256];
    const path256 = join(temp, "card-border-256.fx.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path256, JSON.stringify(graph256, null, 2));
    const r2 = await runCliAsync("render", path256, "--out", out256);
    expect(r2.status, r2.stdout + r2.stderr).toBe(0);
    const stats256 = JSON.parse(readFileSync(join(out256, "card-border-256.stats.json"), "utf8")) as {
      frames: { coverage: number }[];
    };
    const diffCov = Math.abs(stats256.frames[0]!.coverage - stats128.frames[0]!.coverage);
    expect(diffCov).toBeLessThan(0.03);

    // 回帰: traceLength=0.99995 は全周ショートカット（>= 1.0）にならずテーパー／フェードが有効のまま残る
    const makeBorderTrace = (traceLength: number) => ({
      version: 1,
      canvas: { size: [64, 64], frames: 2 },
      nodes: {
        b: {
          type: "shape.border",
          width: 0.72,
          height: 0.72,
          cornerRadiusPx: 8,
          thicknessPx: 4,
          traceStart: 0,
          traceLength,
          taper: 0.85,
          headFade: 0.25,
          tailFade: 0.45,
        },
        out: { type: "output.spritesheet", in: "b" },
      },
    });
    const pNear = join(temp, "border-099995.fx.json");
    const pFull = join(temp, "border-100000.fx.json");
    writeFileSync(pNear, JSON.stringify(makeBorderTrace(0.99995)));
    writeFileSync(pFull, JSON.stringify(makeBorderTrace(1.0)));
    const outNear = join(temp, "border-near");
    const outFull = join(temp, "border-full");
    expect((await runCliAsync("render", pNear, "--out", outNear)).status).toBe(0);
    expect((await runCliAsync("render", pFull, "--out", outFull)).status).toBe(0);
    expect(
      readFileSync(join(outNear, "border-099995.sheet.png")).equals(readFileSync(join(outFull, "border-100000.sheet.png"))),
    ).toBe(false);
  });

  it("image.load の playback（loop / fit / pingpong / once）・speed・startFrame が想定どおりのコマ順で描画され、既定値は既存出力とバイト一致する", async () => {
    const { writeFileSync } = await import("node:fs");
    const { decodePng, encodePng } = await import("../src/png");

    // 既存 gif-sprite-fx が基準画像と 100% バイト一致
    const outCompat = join(temp, "gif-compat");
    const rCompat = await runCliAsync("render", "examples/gif-sprite-fx.fx.json", "--out", outCompat);
    expect(rCompat.status, rCompat.stdout + rCompat.stderr).toBe(0);
    expect(
      readFileSync(join(outCompat, "gif-sprite-fx.sheet.png")).equals(readFileSync(join(root, "examples/expected/gif-sprite-fx.sheet.png"))),
    ).toBe(true);

    // 4 コマ横並びシート（コマ 0=赤, 1=緑, 2=青, 3=白）を生成
    const w = 16;
    const h = 4;
    const rgba = new Uint8Array(w * h * 4);
    const cellColors: [number, number, number][] = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [255, 255, 255],
    ];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = cellColors[Math.floor(x / 4)]!;
        const i = (y * w + x) * 4;
        rgba[i] = c[0];
        rgba[i + 1] = c[1];
        rgba[i + 2] = c[2];
        rgba[i + 3] = 255;
      }
    }
    const stripPath = join(temp, "strip4.png");
    writeFileSync(stripPath, encodePng(w, h, rgba));

    const classify = (r: number, g: number, b: number): number => {
      if (r > 200 && g < 50 && b < 50) return 0;
      if (r < 50 && g > 200 && b < 50) return 1;
      if (r < 50 && g < 50 && b > 200) return 2;
      if (r > 200 && g > 200 && b > 200) return 3;
      return -1;
    };

    const runMode = async (tag: string, loadParams: Record<string, unknown>, frames = 8, loop = false): Promise<number[]> => {
      const gPath = join(temp, `pb-${tag}.fx.json`);
      writeFileSync(
        gPath,
        JSON.stringify({
          version: 1,
          canvas: { size: [4, 4], frames, loop },
          nodes: {
            src: { type: "image.load", path: "strip4.png", columns: 4, rows: 1, filter: "nearest", ...loadParams },
            out: { type: "output.spritesheet", in: "src", columns: frames },
          },
        }),
      );
      const outDir = join(temp, `pb-out-${tag}`);
      const res = await runCliAsync("render", gPath, "--out", outDir);
      expect(res.status, `${tag}: ${res.stdout}\n${res.stderr}`).toBe(0);
      const sheet = decodePng(readFileSync(join(outDir, `pb-${tag}.sheet.png`)));
      const seq: number[] = [];
      for (let f = 0; f < frames; f++) {
        const px = (2 * sheet.width + f * 4 + 2) * 4;
        seq.push(classify(sheet.data[px]!, sheet.data[px + 1]!, sheet.data[px + 2]!));
      }
      return seq;
    };

    expect(await runMode("loop-default", {})).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
    expect(await runMode("loop-offset-speed", { playback: "loop", speed: 2, startFrame: 1 }, 6)).toEqual([1, 3, 1, 3, 1, 3]);
    expect(await runMode("pingpong", { playback: "pingpong" }, 8)).toEqual([0, 1, 2, 3, 2, 1, 0, 1]);
    expect(await runMode("once", { playback: "once" }, 6)).toEqual([0, 1, 2, 3, 3, 3]);
    expect(await runMode("fit-oneshot", { playback: "fit" }, 8, false)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(await runMode("fit-loop", { playback: "fit" }, 8, true)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(await runMode("reverse", { playback: "loop", speed: -1, startFrame: 3 }, 5)).toEqual([3, 2, 1, 0, 3]);
    // 回帰: once + 負の speed で startFrame 未指定(0)のとき末尾コマから逆再生して 0 で停止する
    expect(await runMode("once-reverse-default", { playback: "once", speed: -1 }, 6)).toEqual([3, 2, 1, 0, 0, 0]);
    // cell >= 0 明示指定は playback より優先される（既存互換）
    expect(await runMode("cell-override", { playback: "once", cell: 2 }, 4)).toEqual([2, 2, 2, 2]);

    // 回帰: fit モードで大フレーム数/大コマ数（frames=173, 173×3=519 コマ）でも float 誤差で手前コマに落ちず f114 → cell 342 になる
    const bigCols = 173;
    const bigRows = 3;
    const bigRgba = new Uint8Array(bigCols * bigRows * 4);
    for (let i = 0; i < bigCols * bigRows; i++) {
      bigRgba[i * 4] = i >> 8;
      bigRgba[i * 4 + 1] = i & 0xff;
      bigRgba[i * 4 + 2] = 0;
      bigRgba[i * 4 + 3] = 255;
    }
    const rendererBundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await initRunnerPage(page, rendererBundle);
      const cellAt114 = await page.evaluate(
        async ([cols, rows, b64]: readonly [number, number, string]) => {
          const api = globalThis.__fxgraph;
          const opened = await api.open(
            {
              version: 1,
              canvas: { size: [2, 2], frames: 173, loop: true },
              nodes: {
                src: { type: "image.load", path: "big.png", columns: cols, rows, playback: "fit", filter: "nearest" },
                out: { type: "output.spritesheet", in: "src" },
              },
            },
            { images: { "big.png": { width: cols, height: rows, data: b64 } } },
          );
          if (!opened.ok) throw new Error(opened.message);
          const r = api.renderFrame(114);
          if (!r.ok) throw new Error(r.message);
          const bin = atob(r.value);
          return (bin.charCodeAt(0) << 8) | bin.charCodeAt(1);
        },
        [bigCols, bigRows, Buffer.from(bigRgba).toString("base64")] as const,
      );
      expect(cellAt114).toBe(342);
      await page.close();
    } finally {
      await browser.close();
    }
  });
});

describe("Wave 22-D: compile-shader --verify / WGSL・Pixi、init、evolve --only / --no-warnings", () => {
  it("compile-shader --verify で GLSL / PixiJS v8 の実描画ピクセル一致と WGSL 構文・uniform 整合を自動検証できる", async () => {
    const { writeFileSync } = await import("node:fs");
    // 単一パス近似を含まない純粋 fragment グラフ（shape.border + color.ramp + composite.layers + refSize）
    const purePath = join(temp, "pure-border.fx.json");
    writeFileSync(
      purePath,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], refSize: [64, 64], frames: 8, fps: 16, loop: true },
        params: {
          color: { type: "color", value: "#55e0ff" },
          thick: { type: "number", value: 3, min: 1, max: 8 },
        },
        nodes: {
          b: {
            type: "shape.border",
            width: 0.72,
            height: 0.72,
            cornerRadiusPx: 8,
            thicknessPx: "$thick",
            softnessPx: 1.5,
            traceStart: "t",
            traceLength: 0.4,
            copies: 2,
          },
          col: { type: "color.ramp", in: "b", stops: [[0, "#00000000"], [0.6, "$color"], [1, "#ffffff"]] },
          out: { type: "output.spritesheet", in: "col" },
        },
      }),
    );

    const rGlsl = await runCliAsync("compile-shader", purePath, "--target", "glsl", "--verify", "--json");
    expect(rGlsl.status, rGlsl.stdout + rGlsl.stderr).toBe(0);
    const glslJson = JSON.parse(rGlsl.stdout) as {
      ok: boolean;
      verify: { mode: string; passed: boolean; compiled: boolean; maxChannelDiff: number; mismatchPercent: number };
    };
    expect(glslJson.ok).toBe(true);
    expect(glslJson.verify.mode).toBe("pixel");
    expect(glslJson.verify.compiled).toBe(true);
    expect(glslJson.verify.passed).toBe(true);
    expect(glslJson.verify.mismatchPercent).toBe(0);
    expect(glslJson.verify.maxChannelDiff).toBeLessThanOrEqual(2);

    const rPixi = await runCliAsync("compile-shader", purePath, "--target", "pixi", "--verify", "--json");
    expect(rPixi.status, rPixi.stdout + rPixi.stderr).toBe(0);
    const pixiJson = JSON.parse(rPixi.stdout) as {
      ok: boolean;
      verify: { mode: string; passed: boolean; compiled: boolean; maxChannelDiff: number; mismatchPercent: number };
    };
    expect(pixiJson.ok).toBe(true);
    expect(pixiJson.verify.mode).toBe("pixel");
    expect(pixiJson.verify.compiled).toBe(true);
    expect(pixiJson.verify.passed).toBe(true);
    expect(pixiJson.verify.mismatchPercent).toBe(0);

    const rWgsl = await runCliAsync("compile-shader", "examples/card-border-trace.fx.json", "--target", "wgsl", "--verify", "--json");
    expect(rWgsl.status, rWgsl.stdout + rWgsl.stderr).toBe(0);
    const wgslJson = JSON.parse(rWgsl.stdout) as {
      ok: boolean;
      verify: {
        mode: string;
        passed: boolean;
        compiled: boolean;
        gpuChecked?: boolean;
        compilation?: string;
        errors: string[];
        uniformsChecked: number;
      };
    };
    expect(wgslJson.ok).toBe(true);
    expect(wgslJson.verify.mode).toBe("wgsl");
    expect(wgslJson.verify.passed).toBe(true);
    expect(wgslJson.verify.gpuChecked).toBe(true);
    expect(wgslJson.verify.compiled).toBe(true);
    expect(wgslJson.verify.compilation).toBe("passed");
    expect(wgslJson.verify.errors).toEqual([]);
    expect(wgslJson.verify.uniformsChecked).toBeGreaterThanOrEqual(2);

    // fxgraph build の shader ターゲットでも pixi / wgsl を出力できる
    const cfgPath = join(temp, "shader-build.config.json");
    const shaderOutDir = join(temp, "built-shaders");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        targets: [
          {
            name: "web-shaders",
            kind: "shader",
            shaderTargets: ["pixi", "wgsl"],
            inputs: [purePath],
            out: shaderOutDir,
            manifest: join(shaderOutDir, "manifest.json"),
          },
        ],
      }),
    );
    const rBuild = await runCliAsync("build", cfgPath);
    expect(rBuild.status, rBuild.stdout + rBuild.stderr).toBe(0);
    expect(readFileSync(join(shaderOutDir, "pure-border.pixi.frag"), "utf8")).toContain("out vec4 finalColor;");
    expect(readFileSync(join(shaderOutDir, "pure-border.wgsl"), "utf8")).toContain("struct FxUniforms");
  });

  it("全ステートレスノード（83 種）が Chromium 実 WebGPU(WGSL) / WebGL2(GLSL・PixiJS) で 0 件エラーでコンパイルされ、主要エッジケースもピクセル一致する", async () => {
    const rendererBundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const tinyRgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < tinyRgba.length; i += 4) {
      tinyRgba[i] = 180;
      tinyRgba[i + 1] = 120;
      tinyRgba[i + 2] = 240;
      tinyRgba[i + 3] = 255;
    }
    const tinyB64 = Buffer.from(tinyRgba).toString("base64");

    // 1. registry の全ステートレス・シェーダ変換対応ノード（83 種）を wgsl / glsl / pixi へ変換
    // 連番のノード（SPEC 14.7）と、立体のノード（image.volume）は変換できない。報告の内容は core の flipbook.test.ts と volume.test.ts で確認する。
    const statelessDefs = [...registry.values()].filter((d) => !d.stateful && !d.type.startsWith("output.") && d.impl.kind !== "flipbook" && d.impl.kind !== "volume");
    let exportableNodes = 0;
    const compiledJobs: {
      nodeType: string;
      target: "wgsl" | "glsl" | "pixi";
      req: ShaderVerifyRequest;
    }[] = [];

    for (const def of statelessDefs) {
      const nodeBody: Record<string, JsonValue> = { type: def.type };
      let slotIdx = 0;
      for (const slot of Object.keys(def.inputs)) {
        nodeBody[slot] = slotIdx % 2 === 0 ? "base1" : "base2";
        slotIdx++;
      }
      const needsImg = def.type === "image.load" || def.type === "image.atlas";
      if (needsImg) {
        nodeBody.path = "tiny.png";
      }
      if (def.type === "color.paletteSwap") {
        nodeBody.from = ["#ffffff", "#888888"];
        nodeBody.to = ["#ff4466", "#224488"];
      }
      const raw: JsonValue = {
        version: 1,
        canvas: { size: [16, 16], refSize: [16, 16], frames: 4, fps: 16, loop: true },
        nodes: {
          base1: { type: "shape.circle", radius: 0.35 },
          base2: { type: "shape.ring", radius: 0.3 },
          target: nodeBody,
          out: { type: "output.spritesheet", in: "target" },
        },
      };
      const c = compileGraph(raw, registry, { image: () => ({ width: 4, height: 4 }) });
      expect(c.issues.filter((i) => i.severity === "error"), `${def.type} compile`).toEqual([]);
      const probe = exportGraphShader(c.graph!, registry, "wgsl", { name: "sweep", rawGraph: raw });
      if (!probe.ok && probe.unsupportedNodes.length > 0) continue;
      exportableNodes++;
      for (const target of ["wgsl", "glsl", "pixi"] as const) {
        const exp = target === "wgsl" ? probe : exportGraphShader(c.graph!, registry, target, { name: "sweep", rawGraph: raw });
        expect(exp.ok, `${def.type} (${target})`).toBe(true);
        if (!exp.ok) continue;
        compiledJobs.push({
          nodeType: def.type,
          target,
          req: {
            target,
            code: exp.code,
            width: 16,
            height: 16,
            frames: 4,
            fps: 16,
            loop: true,
            sampleFrames: [0],
            uniforms: exp.uniforms.map((u) => ({ name: u.name, type: u.type, value: u.defaultValue })),
            ...(needsImg ? { textures: { u_tex_target: { width: 4, height: 4, data: tinyB64 } } } : {}),
          },
        });
      }
    }
    expect(exportableNodes).toBeGreaterThanOrEqual(83);

    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await initRunnerPage(page, rendererBundle);

      // 83 × 3 = 249 シェーダを単一 Chromium ページ上で実 GPU（Dawn/Tint WebGPU + ANGLE WebGL2）コンパイル検証
      const failures = await page.evaluate(async (jobs) => {
        const api = globalThis.__fxgraph;
        const errs: string[] = [];
        for (const job of jobs) {
          const r = await api.verifyShader(job.req);
          if (!r.ok) {
            errs.push(`${job.nodeType}/${job.target}: rpc ${r.message}`);
            continue;
          }
          const v = r.value;
          if (!v.compiled) {
            errs.push(`${job.nodeType}/${job.target}: ${v.compileLog}`);
          } else if (job.target === "wgsl" && v.gpuChecked !== true) {
            errs.push(`${job.nodeType}/wgsl: gpuChecked was not true`);
          }
        }
        return errs;
      }, compiledJobs);
      expect(failures).toEqual([]);

      // 2. PixiJS プール RenderTexture（pixiInputSize=[128,128] vs 64×64）、低アルファ画像 [128,64,32,1]、
      //    filter.glow(mode:"only", strength:0 / colored)、128f@30fps mod(frame,2)、hash/spring/hue/saturate のピクセル一致回帰
      const lowAlphaRgba = new Uint8Array(8 * 8 * 4);
      for (let i = 0; i < lowAlphaRgba.length; i += 4) {
        lowAlphaRgba[i] = 128;
        lowAlphaRgba[i + 1] = 64;
        lowAlphaRgba[i + 2] = 32;
        lowAlphaRgba[i + 3] = 1;
      }
      const lowAlphaB64 = Buffer.from(lowAlphaRgba).toString("base64");

      const parityCases: {
        label: string;
        target: "glsl" | "pixi";
        graph: JsonValue;
        sampleFrames: number[];
        pixiInputSize?: [number, number];
        image?: { width: number; height: number; data: string };
      }[] = [
        {
          label: "pixi-pooled-rendertexture",
          target: "pixi",
          pixiInputSize: [128, 128],
          sampleFrames: [0, 3],
          graph: {
            version: 1,
            canvas: { size: [64, 64], refSize: [64, 64], frames: 8, fps: 16, loop: true },
            nodes: {
              b: { type: "shape.border", width: 0.7, height: 0.7, cornerRadiusPx: 8, thicknessPx: 3, traceStart: "t", traceLength: 0.45 },
              col: { type: "color.fill", in: "b", color: "#66e0ff" },
              out: { type: "output.spritesheet", in: "col" },
            },
          },
        },
        {
          label: "low-alpha-image-glsl",
          target: "glsl",
          sampleFrames: [0],
          image: { width: 8, height: 8, data: lowAlphaB64 },
          graph: {
            version: 1,
            canvas: { size: [16, 16], frames: 2, fps: 12, loop: false },
            nodes: {
              img: { type: "image.load", path: "low.png", filter: "nearest" },
              out: { type: "output.spritesheet", in: "img" },
            },
          },
        },
        {
          label: "low-alpha-image-pixi",
          target: "pixi",
          sampleFrames: [0],
          image: { width: 8, height: 8, data: lowAlphaB64 },
          graph: {
            version: 1,
            canvas: { size: [16, 16], frames: 2, fps: 12, loop: false },
            nodes: {
              img: { type: "image.load", path: "low.png", filter: "nearest" },
              out: { type: "output.spritesheet", in: "img" },
            },
          },
        },
        {
          label: "glow-only-zero-strength",
          target: "glsl",
          sampleFrames: [0],
          graph: {
            version: 1,
            canvas: { size: [32, 32], frames: 2, fps: 12, loop: false },
            nodes: {
              c: { type: "shape.circle", radius: 0.3 },
              g: { type: "filter.glow", in: "c", radiusPx: 4, strength: 0, mode: "only", color: "#ff55aa" },
              out: { type: "output.spritesheet", in: "g" },
            },
          },
        },
        {
          label: "loop-128f-30fps-frame-mod",
          target: "glsl",
          sampleFrames: [0, 1, 63, 64, 127],
          graph: {
            version: 1,
            canvas: { size: [16, 16], frames: 128, fps: 30, loop: true },
            nodes: {
              c: { type: "shape.circle", radius: "0.2 + 0.15 * mod(frame, 2)" },
              out: { type: "output.spritesheet", in: "c" },
            },
          },
        },
        {
          label: "hash-spring-hsv-parity",
          target: "glsl",
          sampleFrames: [0, 2, 5, 7],
          graph: {
            version: 1,
            canvas: { size: [32, 32], frames: 8, fps: 16, loop: false },
            nodes: {
              c: {
                type: "shape.circle",
                radius: { from: 0.15, to: 0.38, ease: "spring" },
                center: ["0.5 + (hash(frame) - 0.5) * 0.2", 0.5],
              },
              f: { type: "color.fill", in: "c", color: "saturate(hue(#ff6633, t * 0.5), 0.2)" },
              out: { type: "output.spritesheet", in: "f" },
            },
          },
        },
      ];

      for (const pc of parityCases) {
        const compiled = compileGraph(pc.graph, registry, pc.image ? { image: () => ({ width: pc.image!.width, height: pc.image!.height }) } : undefined);
        expect(compiled.issues, pc.label).toEqual([]);
        const exp = exportGraphShader(compiled.graph!, registry, pc.target, { name: pc.label, rawGraph: pc.graph });
        expect(exp.ok, pc.label).toBe(true);
        if (!exp.ok) continue;
        const req: ShaderVerifyRequest = {
          target: pc.target,
          code: exp.code,
          width: compiled.graph!.canvas.width,
          height: compiled.graph!.canvas.height,
          frames: compiled.graph!.canvas.frames,
          fps: compiled.graph!.canvas.fps,
          loop: compiled.graph!.canvas.loop,
          sampleFrames: pc.sampleFrames,
          uniforms: exp.uniforms.map((u) => ({ name: u.name, type: u.type, value: u.defaultValue })),
          ...(pc.pixiInputSize ? { pixiInputSize: pc.pixiInputSize } : {}),
          ...(pc.image ? { textures: { u_tex_img: pc.image } } : {}),
        };
        const check = await page.evaluate(
          async ([rawGraphText, verifyReq, imgObj]) => {
            const api = globalThis.__fxgraph;
            const opened = await api.open(JSON.parse(rawGraphText) as JsonValue, imgObj ? { images: { "low.png": imgObj } } : undefined);
            if (!opened.ok) throw new Error(opened.message);
            const refFrames: string[] = [];
            for (const f of verifyReq.sampleFrames) {
              const r = api.renderFrame(f);
              if (!r.ok) throw new Error(r.message);
              refFrames.push(r.value);
            }
            const vr = await api.verifyShader(verifyReq);
            if (!vr.ok) throw new Error(vr.message);
            if (!vr.value.compiled || !vr.value.renderedFrames) {
              return { compiled: vr.value.compiled, compileLog: vr.value.compileLog, maxDiff: 999, badPixels: 999 };
            }
            let maxDiff = 0;
            let badPixels = 0;
            for (let i = 0; i < refFrames.length; i++) {
              const a = atob(refFrames[i]!);
              const b = atob(vr.value.renderedFrames[i]!);
              if (a.length !== b.length) return { compiled: true, compileLog: "length mismatch", maxDiff: 999, badPixels: 999 };
              for (let p = 0; p < a.length; p += 4) {
                let pDiff = 0;
                for (let ch = 0; ch < 4; ch++) {
                  const d = Math.abs(a.charCodeAt(p + ch) - b.charCodeAt(p + ch));
                  if (d > pDiff) pDiff = d;
                }
                if (pDiff > maxDiff) maxDiff = pDiff;
                if (pDiff > 2) badPixels++;
              }
            }
            return { compiled: true, compileLog: vr.value.compileLog, maxDiff, badPixels };
          },
          [JSON.stringify(pc.graph), req, pc.image ?? null] as const,
        );
        expect(check.compiled, `${pc.label}: ${check.compileLog}`).toBe(true);
        expect(check.badPixels, `${pc.label}: maxDiff=${check.maxDiff}`).toBe(0);
      }

      // 3. --threshold 0 はわずかな近似差（0.00% 未満に丸められ得る差含む）でも失敗する
      const blurDiffPath = join(temp, "verify-blur-thresh0.fx.json");
      writeFileSync(
        blurDiffPath,
        JSON.stringify({
          version: 1,
          canvas: { size: [32, 32], frames: 2, fps: 12, loop: false },
          nodes: {
            c: { type: "shape.circle", radius: 0.25, softness: 0 },
            b: { type: "filter.blur", in: "c", radiusPx: 6 },
            out: { type: "output.spritesheet", in: "b" },
          },
        }),
      );
      const rThresh0 = await runCliAsync("compile-shader", blurDiffPath, "--target", "glsl", "--verify", "--threshold", "0", "--json");
      expect(rThresh0.status).toBe(1);
      const thresh0Json = JSON.parse(rThresh0.stdout) as { ok: boolean; verify: { passed: boolean; compiled: boolean } };
      expect(thresh0Json.ok).toBe(false);
      expect(thresh0Json.verify.compiled).toBe(true);
      expect(thresh0Json.verify.passed).toBe(false);

      // 4. 不正ペイロードは検証エラーとして拒否される（ブラウザ側＆稼働中デーモン HTTP 400）
      const badBrowserRes = await page.evaluate(async () => {
        return globalThis.__fxgraph.verifyShader({
          target: "glsl",
          code: "",
          width: 0,
          height: 16,
          frames: 1,
          fps: 12,
          loop: false,
          sampleFrames: [0],
          uniforms: [],
        });
      });
      expect(badBrowserRes.ok).toBe(false);

      const lock = readDaemonLock();
      if (lock) {
        const acq = await fetch(`http://127.0.0.1:${lock.port}/worker/acquire`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-fxgraph-token": lock.token },
          body: JSON.stringify({}),
        });
        if (acq.ok) {
          const { workerId } = (await acq.json()) as { workerId: string };
          try {
            const badHttp = await fetch(`http://127.0.0.1:${lock.port}/worker/shader-verify`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-fxgraph-token": lock.token },
              body: JSON.stringify({ workerId, req: { target: "glsl", code: "x", width: -1, height: 16, frames: 1, sampleFrames: [0], uniforms: [] } }),
            });
            expect(badHttp.status).toBe(400);
          } finally {
            await fetch(`http://127.0.0.1:${lock.port}/worker/release`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-fxgraph-token": lock.token },
              body: JSON.stringify({ workerId }),
            });
          }
        }
      }

      await page.close();
    } finally {
      await browser.close();
    }
  });

  it("fxgraph init はターゲット別に構成を安全生成し、既存ファイルは --force なしで上書きしない", async () => {
    for (const target of ["godot", "unity", "phaser", "pixi", "web-ui"] as const) {
      const dir = join(temp, `init-${target}`);
      const rInit = await runCliAsync("init", dir, "--target", target, "--json");
      expect(rInit.status, `${target}: ${rInit.stdout}\n${rInit.stderr}`).toBe(0);
      const payload = JSON.parse(rInit.stdout) as { ok: boolean; target: string; created: string[] };
      expect(payload.ok).toBe(true);
      expect(payload.target).toBe(target);
      expect(payload.created).toContain("fxgraph.config.json");
      expect(payload.created).toContain("effects/starter.fx.json");
      expect(payload.created).toContain(".github/workflows/fxgraph.yml");
      if (target === "godot") expect(existsSync(join(dir, "project.godot"))).toBe(true);

      // 生成された starter.fx.json が validate 警告 0 で通る
      const rVal = await runCliAsync("validate", join(dir, "effects/starter.fx.json"), "--json");
      expect(rVal.status, rVal.stdout + rVal.stderr).toBe(0);
      const valJson = JSON.parse(rVal.stdout) as { ok: boolean; issues: unknown[] };
      expect(valJson.ok).toBe(true);
      expect(valJson.issues).toEqual([]);
    }

    // 既存ファイルの上書き保護テスト
    const webDir = join(temp, "init-web-ui");
    const customMarker = '{"version":1,"custom":true}\n';
    writeFileSync(join(webDir, "fxgraph.config.json"), customMarker);
    const rBlocked = await runCliAsync("init", webDir, "--target", "web-ui", "--json");
    expect(rBlocked.status).toBe(1);
    expect(readFileSync(join(webDir, "fxgraph.config.json"), "utf8")).toBe(customMarker);

    // --force で明示上書き、さらに生成された config の shader ターゲットがそのまま build できる
    const rForced = await runCliAsync("init", webDir, "--target", "web-ui", "--force", "--json");
    expect(rForced.status, rForced.stdout + rForced.stderr).toBe(0);
    expect(readFileSync(join(webDir, "fxgraph.config.json"), "utf8")).not.toBe(customMarker);

    const rBuild = await runCliAsync("build", join(webDir, "fxgraph.config.json"), "--target", "ui-shaders");
    expect(rBuild.status, rBuild.stdout + rBuild.stderr).toBe(0);
    expect(existsSync(join(webDir, "src/fx/shaders/starter.wgsl"))).toBe(true);

    // 不正ターゲットは E_ARGS + suggest で失敗
    const rBad = await runCliAsync("init", join(temp, "init-bad"), "--target", "godot4");
    expect(rBad.status).toBe(1);
    expect(rBad.stderr).toContain("E_ARGS");
    expect(rBad.stderr).toContain("godot");

    // 回帰 1: godot --force でも既存の project.godot は決して上書きされない
    const godotDir = join(temp, "init-godot");
    const customProjectGodot = '; user-owned godot project\nconfig_version=5\n[application]\nconfig/name="MyRealGame"\n';
    writeFileSync(join(godotDir, "project.godot"), customProjectGodot);
    const rGodotForce = await runCliAsync("init", godotDir, "--target", "godot", "--force", "--json");
    expect(rGodotForce.status, rGodotForce.stdout + rGodotForce.stderr).toBe(0);
    expect(readFileSync(join(godotDir, "project.godot"), "utf8")).toBe(customProjectGodot);

    // 回帰 2: 既存 Godot プロジェクト配下のサブディレクトリではネストした project.godot を作らない
    const godotSub = join(godotDir, "vfx-sub");
    const rGodotSub = await runCliAsync("init", godotSub, "--target", "godot", "--json");
    expect(rGodotSub.status, rGodotSub.stdout + rGodotSub.stderr).toBe(0);
    expect(existsSync(join(godotSub, "project.godot"))).toBe(false);

    // 回帰 3: 生成された CI コマンド（lint --strict / build --strict）が web-ui / pixi / godot で通る
    for (const target of ["web-ui", "pixi", "godot"] as const) {
      const dir = join(temp, `init-${target}`);
      const rLint = await runCliAsync("lint", join(dir, "effects"), "--strict");
      expect(rLint.status, `lint ${target}: ${rLint.stdout}\n${rLint.stderr}`).toBe(0);
      const rStrictBuild = await runCliAsync("build", join(dir, "fxgraph.config.json"), "--strict");
      expect(rStrictBuild.status, `build ${target}: ${rStrictBuild.stdout}\n${rStrictBuild.stderr}`).toBe(0);
    }

    // 回帰 4: シンボリックリンク脱出・EISDIR 衝突は部分書き込みゼロで E_FILE + 構造化 JSON エラーになる
    const symDir = join(temp, "init-symlink-escape");
    const outsideDir = join(temp, "outside-target");
    mkdirSync(symDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    symlinkSync(outsideDir, join(symDir, "effects"));
    const rSym = await runCliAsync("init", symDir, "--target", "web-ui", "--json");
    expect(rSym.status).toBe(1);
    const symErr = JSON.parse(rSym.stdout) as { ok: boolean; code: string; path: string; error: string };
    expect(symErr.ok).toBe(false);
    expect(symErr.code).toBe("E_FILE");
    expect(existsSync(join(symDir, "fxgraph.config.json"))).toBe(false);

    const eisdirDir = join(temp, "init-eisdir");
    mkdirSync(join(eisdirDir, "fxgraph.config.json"), { recursive: true });
    const rEisdir = await runCliAsync("init", eisdirDir, "--target", "web-ui", "--force", "--json");
    expect(rEisdir.status).toBe(1);
    const eisdirErr = JSON.parse(rEisdir.stdout) as { ok: boolean; code: string };
    expect(eisdirErr.ok).toBe(false);
    expect(eisdirErr.code).toBe("E_FILE");
    expect(existsSync(join(eisdirDir, "effects/starter.fx.json"))).toBe(false);
  });

  it("fxgraph evolve --only は対象パラメータのみ変異し、--no-warnings は描画警告あり候補を除外する", async () => {
    const { writeFileSync } = await import("node:fs");
    const gPath = join(temp, "evolve-scoped.fx.json");
    // radius が大きい候補は端切れ（W_CLIPPED）を起こしやすいグラフ
    writeFileSync(
      gPath,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 6, loop: false },
        params: {
          color: { type: "color", value: "#55ccff" },
          radius: { type: "number", value: 0.42, min: 0.15, max: 0.65 },
        },
        nodes: {
          c: { type: "shape.circle", radius: { from: "$radius * 0.25", to: "$radius", ease: "outCubic" }, softness: 0.04 },
          col: { type: "color.fill", in: "c", color: "$color" },
          fade: { type: "color.opacity", in: "col", opacity: { keys: [[0, 1], [0.65, 1], [1, 0]] } },
          out: { type: "output.spritesheet", in: "fade" },
        },
      }),
    );

    // --only color で color のみ変異
    const rOnly = await runCliAsync("evolve", gPath, "--count", "4", "--seed", "2", "--only", "color", "--out", join(temp, "ev-only"), "--json");
    expect(rOnly.status, rOnly.stdout + rOnly.stderr).toBe(0);
    const onlyJson = JSON.parse(rOnly.stdout) as {
      only: string[];
      candidates: { isBaseline: boolean; overrides: Record<string, unknown> }[];
    };
    expect(onlyJson.only).toEqual(["color"]);
    for (const c of onlyJson.candidates.filter((x) => !x.isBaseline)) {
      expect(Object.keys(c.overrides)).toEqual(["color"]);
    }

    // 未知の --only パラメータは 4 要素エラー + 候補提案
    const rBadOnly = await runCliAsync("evolve", gPath, "--only", "colr");
    expect(rBadOnly.status).toBe(1);
    expect(rBadOnly.stderr).toContain("E_ARGS");
    expect(rBadOnly.stderr).toContain("color");

    // --no-warnings で警告候補を除外
    const rNoWarn = await runCliAsync(
      "evolve",
      gPath,
      "--count",
      "6",
      "--mutate",
      "0.9",
      "--seed",
      "1",
      "--only",
      "radius",
      "--no-warnings",
      "--out",
      join(temp, "ev-nowarn"),
      "--json",
    );
    expect(rNoWarn.status, rNoWarn.stdout + rNoWarn.stderr).toBe(0);
    const noWarnJson = JSON.parse(rNoWarn.stdout) as {
      noWarnings: boolean;
      excludedCount: number;
      candidates: { isBaseline: boolean; warnings: string[] }[];
    };
    expect(noWarnJson.noWarnings).toBe(true);
    expect(noWarnJson.excludedCount).toBeGreaterThan(0);
    const noWarnSurvivors = noWarnJson.candidates.filter((x) => !x.isBaseline);
    expect(noWarnSurvivors.length).toBeGreaterThanOrEqual(1);
    for (const c of noWarnSurvivors) {
      expect(c.warnings).toEqual([]);
    }

    // 回帰: --no-warnings --save-variants で生存候補 0 件なら元ファイルを一切書き換えない
    const allClipPath = join(temp, "evolve-all-clipped.fx.json");
    const allClipSrc = `${JSON.stringify(
      {
        version: 1,
        canvas: { size: [64, 64], frames: 4, loop: false },
        params: {
          radius: { type: "number", value: 0.62, min: 0.58, max: 0.65 },
        },
        variants: {
          evolve1: { radius: 0.6 },
        },
        nodes: {
          c: { type: "shape.circle", radius: "$radius", softness: 0.02 },
          col: { type: "color.fill", in: "c", color: "#55ccff" },
          out: { type: "output.spritesheet", in: "col" },
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(allClipPath, allClipSrc);
    const rZero = await runCliAsync(
      "evolve",
      allClipPath,
      "--count",
      "3",
      "--seed",
      "1",
      "--no-warnings",
      "--save-variants",
      "2",
      "--out",
      join(temp, "ev-zero"),
      "--json",
    );
    expect(rZero.status, rZero.stdout + rZero.stderr).toBe(0);
    expect(readFileSync(allClipPath, "utf8")).toBe(allClipSrc);

    // 回帰: --save-variants N で生存数が N 未満のとき古い evolveK は掃除され生存分のみ残る
    const prunePath = join(temp, "evolve-prune.fx.json");
    writeFileSync(
      prunePath,
      `${JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 6, loop: false },
          params: {
            radius: { type: "number", value: 0.42, min: 0.15, max: 0.65 },
          },
          variants: {
            evolve1: { radius: 0.2 },
            evolve2: { radius: 0.24 },
            evolve3: { radius: 0.28 },
            evolve4: { radius: 0.3 },
            evolve5: { radius: 0.32 },
            evolve6: { radius: 0.34 },
          },
          nodes: {
            c: { type: "shape.circle", radius: { from: "$radius * 0.25", to: "$radius", ease: "outCubic" }, softness: 0.04 },
            col: { type: "color.fill", in: "c", color: "#55ccff" },
            fade: { type: "color.opacity", in: "col", opacity: { keys: [[0, 1], [0.65, 1], [1, 0]] } },
            out: { type: "output.spritesheet", in: "fade" },
          },
        },
        null,
        2,
      )}\n`,
    );
    const rPrune = await runCliAsync(
      "evolve",
      prunePath,
      "--count",
      "6",
      "--mutate",
      "0.9",
      "--seed",
      "1",
      "--no-warnings",
      "--save-variants",
      "6",
      "--out",
      join(temp, "ev-prune"),
      "--json",
    );
    expect(rPrune.status, rPrune.stdout + rPrune.stderr).toBe(0);
    const pruneJson = JSON.parse(rPrune.stdout) as { savedVariants: string[]; candidates: { isBaseline: boolean }[] };
    const survivorCount = pruneJson.candidates.filter((c) => !c.isBaseline).length;
    expect(survivorCount).toBeGreaterThanOrEqual(1);
    expect(survivorCount).toBeLessThan(6);
    const prunedVariants = (JSON.parse(readFileSync(prunePath, "utf8")) as { variants?: Record<string, unknown> }).variants ?? {};
    expect(Object.keys(prunedVariants)).toEqual(pruneJson.savedVariants);
    expect(prunedVariants.evolve6).toBeUndefined();

    // 回帰: build の shaderTargets 空配列および出力ファイル名衝突を事前拒否する
    const emptyTargetsCfg = join(temp, "bad-empty-shader.config.json");
    writeFileSync(
      emptyTargetsCfg,
      JSON.stringify({
        version: 1,
        targets: [{ name: "bad", kind: "shader", shaderTargets: [], inputs: ["examples/card-border-trace.fx.json"], out: join(temp, "bad-out") }],
      }),
    );
    const rEmptySt = await runCliAsync("build", emptyTargetsCfg);
    expect(rEmptySt.status).toBe(1);
    expect(rEmptySt.stderr).toContain("E_ARGS");

    const cardAbs = join(root, "examples/card-border-trace.fx.json");
    const collideOut = join(temp, "collide-out");
    const collideCfg = join(temp, "collide-shader.config.json");
    writeFileSync(
      collideCfg,
      JSON.stringify({
        version: 1,
        targets: [
          { name: "s1", kind: "shader", shaderTargets: ["wgsl"], inputs: [cardAbs], out: collideOut },
          { name: "s2", kind: "shader", shaderTargets: ["wgsl"], inputs: [cardAbs], out: collideOut },
        ],
      }),
    );
    const rCollide = await runCliAsync("build", collideCfg);
    expect(rCollide.status).toBe(1);
    expect(rCollide.stderr).toContain("E_ARGS");
  });
});
