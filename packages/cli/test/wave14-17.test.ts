// 描画のテスト（wave14-17。並列実行のため render.test.ts から分割）。
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { root, runCliAsync, runCliInAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave14-17-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe.concurrent("Wave 14〜17 統合テスト", () => {
  it("新 6 ノード（curl / crescent / godRays / contour / painterly / truchet）と particle.simulate.colliderMask がピクセル仕様どおりに描画される", async () => {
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
    const batchRes = await runCliAsync("render", batchDir, "--out-dir", join(work, "out"), "--export", expDir, "--format", "sheet", "--jobs", "2");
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

  it("Wave 14 パイプライン＆AI 協業: --jobs 2 決定性・--extrude / --packer maxrects / --format unity・Godot .additive.tres・evolve・共通部品 10 種", async () => {
    const work = join(temp, "w14-pipeline");
    mkdirSync(work, { recursive: true });

    // 1. --jobs 1 と --jobs 2 の書き出し PNG がバイト単位で完全一致する（決定性保証）
    const j1Dir = join(work, "j1");
    const j2Dir = join(work, "j2");
    const r1 = await runCliAsync("render", "examples/painterly-crescent.fx.json", "examples/truchet-contour.fx.json", "--out-dir", join(work, "out-j1"), "--export", j1Dir, "--format", "sheet", "--jobs", "1");
    const r2 = await runCliAsync("render", "examples/painterly-crescent.fx.json", "examples/truchet-contour.fx.json", "--out-dir", join(work, "out-j2"), "--export", j2Dir, "--format", "sheet", "--jobs", "2");
    expect(r1.status, r1.stderr).toBe(0);
    expect(r2.status, r2.stderr).toBe(0);
    expect(readFileSync(join(j1Dir, "painterly-crescent.sheet.png"))).toEqual(readFileSync(join(j2Dir, "painterly-crescent.sheet.png")));
    expect(readFileSync(join(j1Dir, "truchet-contour.sheet.png"))).toEqual(readFileSync(join(j2Dir, "truchet-contour.sheet.png")));

    // 2. pack --extrude 2 --packer maxrects --format unity --jobs 2
    const unityDir = join(work, "unity-pack");
    const packRes = await runCliAsync(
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
    const gdRes = await runCliAsync("render", "examples/trim-additive.fx.json", "--out-dir", join(work, "godot-out"), "--export", godotDir, "--format", "godot");
    expect(gdRes.status, gdRes.stderr).toBe(0);
    expect(existsSync(join(godotDir, "trim-additive.tres"))).toBe(true);
    const addTres = readFileSync(join(godotDir, "trim-additive.additive.tres"), "utf8");
    expect(addTres).toContain('type="CanvasItemMaterial"');
    expect(addTres).toContain("blend_mode = 1");

    // 4. fxgraph evolve: 決定的変異探索・採点ランキング・比較シート生成・--save-variants 書き戻し
    const evolveGraph = join(work, "evolve-target.fx.json");
    copyFileSync(join(root, "examples/painterly-crescent.fx.json"), evolveGraph);
    const evolveOut = join(work, "evolve-out");
    const evoRes = await runCliAsync("evolve", evolveGraph, "--count", "4", "--mutate", "0.3", "--seed", "7", "--out", evolveOut, "--save-variants", "2", "--jobs", "2", "--json");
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
    expect((await runCliAsync("validate", evolveGraph)).status).toBe(0);
    const evolvedSaved = JSON.parse(readFileSync(evolveGraph, "utf8")) as { variants: Record<string, unknown> };
    for (const vName of evoJson.savedVariants) {
      expect(evolvedSaved.variants[vName]).toBeDefined();
    }

    // 5. 共通部品ライブラリ 20 部品以上すべてが part list で取得できる
    const commonParts = JSON.parse((await runCliAsync("part", "list", "skills/fxgraph/parts/common.fx.json", "--json")).stdout) as { name: string }[];
    expect(commonParts.length).toBeGreaterThanOrEqual(20);
  });

  it("新 6 ノード（sdf / crack / spiral / ridged / speedlines / pixelSort）と particle.simulate.targetMask がピクセル仕様どおりに描画される", async () => {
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
    const batchRes = await runCliAsync("render", batchDir, "--out-dir", join(work, "out"), "--export", expDir, "--format", "sheet", "--jobs", "2");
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
    const presetsRes = await runCliAsync("presets", "sprite", "--json");
    expect(presetsRes.status, presetsRes.stderr).toBe(0);
    const spriteList = (JSON.parse(presetsRes.stdout) as { name: string; kind: string }[]).filter((p) => p.kind === "sprite");
    expect(spriteList.length).toBeGreaterThanOrEqual(12);
    for (const preset of ["sprite-sdf-aura", "sprite-pixel-sort", "sprite-speed-impact"]) {
      expect(spriteList.some((p) => p.name === preset), preset).toBe(true);
      const outGraph = join(work, `${preset}.fx.json`);
      const newRes = await runCliAsync("new", outGraph, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(newRes.status, `${preset}: ${newRes.stderr}`).toBe(0);
      expect((await runCliAsync("validate", outGraph)).status, preset).toBe(0);
    }
  });

  it("新 6 ノード（warp / drop / ripple / smear / relight / bokeh）と particle.simulate（emitMaskMode: edge / trailSteps）がピクセル仕様どおりに描画される", async () => {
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
    const res = await runCliAsync("render", batchDir, "--out-dir", join(work, "out"), "--export", expDir, "--format", "sheet");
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

  it("ゲームパイプライン（--hitboxes / --codegen cs / --quantize / max-bytes / verify --update --markdown）＆ AI CLI（draft / lint / 共通部品 15 種 / 新スプライト 3 種）が動作する", async () => {
    const work = join(temp, "w16-pipeline");
    mkdirSync(work, { recursive: true });

    // 1. render --export --format unity --hitboxes --codegen cs --quantize 64
    const expRgba = join(work, "exp-rgba");
    const expQuant = join(work, "exp-quant");
    expect((await runCliAsync("render", "examples/smear-slash.fx.json", "--out-dir", join(work, "out-rgba"), "--export", expRgba, "--format", "unity")).status).toBe(0);
    const qRes = await runCliAsync(
      "render",
      "examples/smear-slash.fx.json",
      "--out-dir",
      join(work, "out-quant"),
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
    const packRes = await runCliAsync(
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
    const ngBudget = await runCliAsync("audit", "examples/smear-slash.fx.json", "--budget", "max-bytes=512", "--strict", "--json");
    expect(ngBudget.status).toBe(1);
    const okBudget = await runCliAsync("audit", "examples/smear-slash.fx.json", "--budget", "max-bytes=512KB", "--strict", "--json");
    expect(okBudget.status, okBudget.stderr).toBe(0);

    // 4. snapshot + verify --markdown + --update
    const snapGraph = join(work, "snap-src.fx.json");
    writeFileSync(snapGraph, readFileSync(join(root, "examples/smear-slash.fx.json"), "utf8"));
    const snapDir = join(work, "snaps");
    expect((await runCliAsync("snapshot", snapGraph, "--dir", snapDir)).status).toBe(0);
    // パラメータを書き換えて差分を発生させ、--markdown & --update で更新。
    expect((await runCliAsync("set", snapGraph, "bladeColor=#ff3344")).status).toBe(0);
    const mdFile = join(work, "verify.md");
    const updRes = await runCliInAsync(work, "verify", snapGraph, "--dir", snapDir, "--markdown", mdFile, "--update");
    expect(updRes.status, updRes.stderr).toBe(0);
    const mdText = readFileSync(mdFile, "utf8");
    expect(mdText).toContain("fxgraph ビジュアル回帰検証レポート");
    expect(mdText).toContain("`snap-src`");
    expect(mdText).toContain("基準スナップショット更新");
    // 更新後は 0% 差分で verify が完全合格。
    const afterUpd = await runCliInAsync(work, "verify", snapGraph, "--dir", snapDir);
    expect(afterUpd.status, afterUpd.stderr).toBe(0);

    // 5. fxgraph draft --from-ref（参照 GIF からドラフト自動生成 → validate & render 通過）
    const refDir = join(work, "ref-gif");
    expect((await runCliAsync("render", "samples/line-wind-smear.fx.json", "--out", refDir)).status).toBe(0);
    const refGif = join(refDir, "line-wind-smear.gif");
    expect(existsSync(refGif)).toBe(true);
    const draftPath = join(work, "drafted.fx.json");
    const draftRes = await runCliAsync("draft", draftPath, "--from-ref", refGif, "--json");
    expect(draftRes.status, draftRes.stderr).toBe(0);
    const draftMeta = JSON.parse(draftRes.stdout) as { version: number; preset: string; frames: number; palette: string[] };
    expect(draftMeta.version).toBe(1);
    expect(draftMeta.preset.length).toBeGreaterThan(0);
    expect(draftMeta.frames).toBe(16);
    expect(draftMeta.palette.length).toBeGreaterThanOrEqual(2);
    expect((await runCliAsync("validate", draftPath)).status).toBe(0);

    // 6. fxgraph lint（クリーン vs --strict 警告失敗）
    const cleanLint = await runCliAsync("lint", "examples/warp-bokeh-aura.fx.json", "--strict", "--json");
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
    const dirtyLint = await runCliAsync("lint", dirtyGraph, "--strict", "--json");
    expect(dirtyLint.status).toBe(1);
    expect(dirtyLint.stdout).toContain("L_LOOP_NON_PERIODIC");

    // 7. 共通部品 20 種以上 & 新スプライト加工プリセット 3 種（計 18 種）
    const commonParts = JSON.parse((await runCliAsync("part", "list", "skills/fxgraph/parts/common.fx.json", "--json")).stdout) as { name: string }[];
    expect(commonParts.length).toBeGreaterThanOrEqual(20);
    for (const name of ["sdfAura", "relightRim", "warpMist", "bokehSparkle", "crackImpact"]) {
      expect(commonParts.some((p) => p.name === name), name).toBe(true);
    }
    const spriteList = (JSON.parse((await runCliAsync("presets", "sprite", "--json")).stdout) as { name: string; kind: string }[]).filter((p) => p.kind === "sprite");
    expect(spriteList.length).toBeGreaterThanOrEqual(15);
    for (const preset of ["sprite-relight", "sprite-smear", "sprite-bokeh"]) {
      expect(spriteList.some((p) => p.name === preset), preset).toBe(true);
      const outGraph = join(work, `${preset}.fx.json`);
      const newRes = await runCliAsync("new", outGraph, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(newRes.status, `${preset}: ${newRes.stderr}`).toBe(0);
      expect((await runCliAsync("validate", outGraph)).status, preset).toBe(0);
    }
  });

  it("新 7 ノード（gear / blob / sparkle / bend / iridescence / pixelClean / composite.sdf）と particle.simulate.linkDistance がピクセル仕様どおりに描画される", async () => {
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
    const batchRes = await runCliInAsync(work, "render", batchDir, "--export", expDir, "--format", "sheet");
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

  it("fxgraph mutate-style（5 スタイル変換＆描画）・共通部品 20 種・新スプライト加工 3 種（計 18 種）が動作する", async () => {
    const work = join(temp, "w17-cli");
    mkdirSync(work, { recursive: true });

    // 1. fxgraph mutate-style 5 スタイルすべてが検証を通り、代表スタイルが警告なしで描画できる
    const styledDir = join(work, "styled");
    mkdirSync(styledDir, { recursive: true });
    for (const style of ["pixel", "anime", "painterly", "holo", "ink"] as const) {
      const outPath = join(styledDir, `slash-${style}.fx.json`);
      const res = await runCliAsync("mutate-style", "examples/slash.fx.json", "--style", style, "--out", outPath, "--json");
      expect(res.status, `${style}: ${res.stderr}`).toBe(0);
      const info = JSON.parse(res.stdout) as { style: string; addedNodes: string[]; rewiredOutputs: string[] };
      expect(info.style).toBe(style);
      expect(info.addedNodes.length).toBeGreaterThanOrEqual(2);
      expect(info.rewiredOutputs).toEqual(["out"]);
      expect((await runCliAsync("validate", outPath)).status, style).toBe(0);
    }
    const renderStyled = await runCliInAsync(work, "render", "--strict", join(styledDir, "slash-pixel.fx.json"), join(styledDir, "slash-holo.fx.json"));
    expect(renderStyled.status, renderStyled.stderr).toBe(0);

    // --write による上書き適用も動作する。
    const inPlace = join(work, "inplace.fx.json");
    writeFileSync(inPlace, readFileSync(join(root, "examples/shockwave.fx.json"), "utf8"));
    const writeRes = await runCliAsync("mutate-style", inPlace, "--style", "anime", "--write");
    expect(writeRes.status, writeRes.stderr).toBe(0);
    expect((await runCliAsync("validate", inPlace)).status).toBe(0);
    expect(readFileSync(inPlace, "utf8")).toContain('"type": "filter.shade"');

    // 2. 共通部品ライブラリ 20 種以上（新 5 部品含む）
    const commonParts = JSON.parse((await runCliAsync("part", "list", "skills/fxgraph/parts/common.fx.json", "--json")).stdout) as { name: string }[];
    expect(commonParts.length).toBeGreaterThanOrEqual(20);
    for (const name of ["gearSeal", "iridescentRim", "sparkleField", "pixelCleanFinish", "plexusSparks"]) {
      expect(commonParts.some((p) => p.name === name), name).toBe(true);
    }

    // 3. 新スプライト加工プリセット 3 種（計 18 種）
    const spriteList = (JSON.parse((await runCliAsync("presets", "sprite", "--json")).stdout) as { name: string; kind: string }[]).filter((p) => p.kind === "sprite");
    expect(spriteList.length).toBeGreaterThanOrEqual(18);
    for (const preset of ["sprite-iridescence", "sprite-pixel-clean", "sprite-bend-wave"]) {
      expect(spriteList.some((p) => p.name === preset), preset).toBe(true);
      const outGraph = join(work, `${preset}.fx.json`);
      const newRes = await runCliAsync("new", outGraph, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(newRes.status, `${preset}: ${newRes.stderr}`).toBe(0);
      expect((await runCliAsync("validate", outGraph)).status, preset).toBe(0);
    }
  });
});
