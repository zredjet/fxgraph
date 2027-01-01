// 描画のテスト（wave08-13。並列実行のため render.test.ts から分割）。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { root, runCliAsync, runCliInAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave08-13-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** フォルダの中のファイルを、下のフォルダも含めて並べる。 */
function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir)
    .flatMap((entry) => (statSync(join(dir, entry)).isDirectory() ? listFiles(join(dir, entry), `${prefix}${entry}/`) : [`${prefix}${entry}`]))
    .sort();
}

describe.concurrent("Wave 8〜13 統合テスト", () => {
  it("transform.mirror（horizontal / kaleidoscope）はピクセル単位で対称になる", async () => {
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
    const res = await runCliAsync("render", file, "--out", out);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    const png = decodePng(readFileSync(join(out, "mirror-test.sheet.png")));
    const alphaAt = (x: number, y: number): number => png.data[(y * 64 + x) * 4 + 3]!;
    // 左側 (16, 25) に円があり、左右対称コピーされた右側 (47, 25) も同じ不透明度。
    expect(alphaAt(16, 25)).toBeGreaterThan(240);
    expect(alphaAt(47, 25)).toBeGreaterThan(240);
    expect(Math.abs(alphaAt(16, 25) - alphaAt(47, 25))).toBeLessThanOrEqual(4);
    expect(alphaAt(32, 25)).toBe(0);
  });

  it("filter.normalMap は平坦部 #8080ff、上縁 G>128、右縁 R>128 を出力し、invertY で G を反転、keepAlpha:false で背景を平坦法線で埋める", async () => {
    const runNormal = async (name: string, extra: Record<string, unknown>) => {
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
      const res = await runCliAsync("render", file, "--out", out);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      return decodePng(readFileSync(join(out, `${name}.sheet.png`)));
    };

    const px = (png: ReturnType<typeof decodePng>, x: number, y: number) => [...png.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
    const std = await runNormal("nm-std", { invertY: false, keepAlpha: true });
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
    const inv = await runNormal("nm-inv", { invertY: true, keepAlpha: false });
    expect(px(inv, 32, 14)[1]).toBeLessThan(110);
    const corner = px(inv, 0, 0);
    expect(Math.abs(corner[0]! - 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(corner[1]! - 128)).toBeLessThanOrEqual(2);
    expect(corner[2]).toBe(255);
    expect(corner[3]).toBe(255);
  });

  it("filter.morphology の dilate は領域を広げ、erode は領域を縮め、どちらも内部の色を保つ", async () => {
    const countOpaqueAndCenter = async (mode: "none" | "dilate" | "erode") => {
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
      const res = await runCliAsync("render", file, "--out", out);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      const png = decodePng(readFileSync(join(out, `morph-${mode}.sheet.png`)));
      let count = 0;
      for (let i = 3; i < png.data.length; i += 4) if (png.data[i]! > 128) count++;
      const center = [...png.data.subarray((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4)];
      return { count, center };
    };
    const base = await countOpaqueAndCenter("none");
    const dilated = await countOpaqueAndCenter("dilate");
    const eroded = await countOpaqueAndCenter("erode");
    expect(dilated.count).toBeGreaterThan(base.count * 1.25);
    expect(eroded.count).toBeLessThan(base.count * 0.75);
    expect(dilated.center).toEqual(base.center);
    expect(eroded.center).toEqual(base.center);
  });

  it("fxgraph diff は --set 差分・2 ファイル差分・完全一致・--json・決定性を正しく出力する", async () => {
    const out1 = join(temp, "diff-set-1");
    const out2 = join(temp, "diff-set-2");
    const r1 = await runCliAsync("diff", "examples/shockwave.fx.json", "--set", "color=#3090ff", "--out", out1, "--json");
    expect(r1.status, r1.stderr).toBe(0);
    const report1 = JSON.parse(r1.stdout) as { identical: boolean; changedFrames: number; maxDiff: number; frames: { frame: number }[] };
    expect(report1.identical).toBe(false);
    expect(report1.changedFrames).toBeGreaterThan(0);
    expect(report1.maxDiff).toBeGreaterThan(50);
    expect(report1.frames).toHaveLength(16);
    expect(listFiles(out1)).toEqual(["diff.contact.light.png", "diff.contact.png", "diff.json"]);

    // 同じ条件で再実行すると全ファイルがバイト一致。
    const r2 = await runCliAsync("diff", "examples/shockwave.fx.json", "--set", "color=#3090ff", "--out", out2);
    expect(r2.status, r2.stderr).toBe(0);
    for (const file of listFiles(out1)) {
      expect(readFileSync(join(out1, file)).equals(readFileSync(join(out2, file))), file).toBe(true);
    }

    // 同一ファイル比較は identical: true。
    const outSame = join(temp, "diff-same");
    const rSame = await runCliAsync("diff", "examples/orb.fx.json", "examples/orb.fx.json", "--out", outSame, "--json");
    expect(rSame.status, rSame.stderr).toBe(0);
    const same = JSON.parse(rSame.stdout) as { identical: boolean; changedFrames: number; maxDiff: number };
    expect(same).toMatchObject({ identical: true, changedFrames: 0, maxDiff: 0 });
  });

  it("render --strict は警告ゼロで 0、警告あり（単体・--sweep）で終了コード 1 を返す", async () => {
    const cleanOut = join(temp, "strict-clean");
    const rClean = await runCliAsync("render", "examples/mirror-crest.fx.json", "--out", cleanOut, "--strict");
    expect(rClean.status, rClean.stdout + rClean.stderr).toBe(0);

    // 端切れを発生させる --set を付けた描画は --strict で終了コード 1。
    const clipOut = join(temp, "strict-clip");
    const rClip = await runCliAsync("render", "examples/trim-additive.fx.json", "--set", "size=0.45", "--out", clipOut, "--strict");
    expect(rClip.status).toBe(1);
    expect(rClip.stdout).toContain("W_CLIPPED");
    expect(rClip.stdout).toContain("--strict");

    // --sweep bounds --strict はクリーンなら 0、端切れ入りなら 1。
    const sweepOk = await runCliAsync("render", "examples/trim-additive.fx.json", "--sweep", "bounds", "--out", join(temp, "strict-sw-ok"), "--strict");
    expect(sweepOk.status, sweepOk.stdout + sweepOk.stderr).toBe(0);
    const sweepNg = await runCliAsync("render", "examples/trim-additive.fx.json", "--sweep", "size=0.25,0.45", "--out", join(temp, "strict-sw-ng"), "--strict");
    expect(sweepNg.status).toBe(1);
    expect(sweepNg.stdout).toContain("--strict");
  });

  it("render --export --format aseprite --manifest で一括書き出しとマニフェスト JSON が生成される", async () => {
    const exportDir = join(temp, "export-aseprite");
    const manifestPath = join(temp, "export-aseprite", "manifest.json");
    const res = await runCliAsync("render", "examples/orb.fx.json", "examples/mirror-crest.fx.json", "--out-dir", join(temp, "w8-aseprite-out"), "--export", exportDir, "--format", "aseprite", "--manifest", manifestPath);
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

  const renderOne = async (name: string, graph: Record<string, unknown>) => {
    const file = join(temp, `${name}.fx.json`);
    const out = join(temp, `${name}-out`);
    writeFileSync(file, JSON.stringify(graph));
    const res = await runCliAsync("render", file, "--out", out);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    return decodePng(readFileSync(join(out, `${name}.sheet.png`)));
  };

  it("color.dither は Bayer ディザリングを行い、alphaDither: true でアルファを 0 か 255 に二値化する", async () => {
    const img = await renderOne("w9-dither", {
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

  it("pattern.grid は checker / hex / dots で明暗パターンを生成する", async () => {
    for (const mode of ["checker", "hex", "dots"]) {
      const img = await renderOne(`w9-grid-${mode}`, {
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

  it("filter.dropShadow はオフセット位置に影を描画し、only: true では元画像を省く", async () => {
    const withFg = await renderOne("w9-shadow", {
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

    const shadowOnly = await renderOne("w9-shadow-only", {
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

  it("distort.glitch は水平スライスずれと RGB 分離を決定的に適用する", async () => {
    const base = await renderOne("w9-glitch-base", {
      version: 1,
      canvas: { size: [64, 64], frames: 1, fps: 12 },
      nodes: {
        r: { type: "shape.rect", center: [0.5, 0.5], width: 0.4, height: 0.6, softness: 0 },
        out: { type: "output.spritesheet", in: "r" },
      },
    });
    const glitched = await renderOne("w9-glitch-on", {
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

  it("filter.motionBlur は directional / radial で残像を伸ばし、composite.blend の新 4 モードと hsl() 式が動作する", async () => {
    const dirBlur = await renderOne("w9-mblur-dir", {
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
    const blendModePx = async (mode: string) => {
      const img = await renderOne(`w9-blend-${mode}`, {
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
    const sub = await blendModePx("subtract");
    expect(sub[0]).toBeGreaterThan(180);
    expect(sub[2]).toBeLessThan(10);
    // lighten: max(a, b) -> (0.8, 0.4, 1.0)
    const lit = await blendModePx("lighten");
    expect(lit[0]).toBeGreaterThan(180);
    expect(lit[2]).toBeGreaterThan(240);
    // darken: min(a, b) -> (0, 0, 0.2)
    const drk = await blendModePx("darken");
    expect(drk[0]).toBeLessThan(10);
    expect(drk[2]).toBeGreaterThan(40);
    // overlay: a(0.8,0.4,0.2) over b(0,0,1) -> R が高く、B も高い
    const ovl = await blendModePx("overlay");
    expect(ovl[0]).toBeGreaterThan(140);
    expect(ovl[3]).toBe(255);
  });

  it("render --show-anchor はコンタクトシートのみ基準点十字を描画し、シート PNG と統計 JSON は 1 バイトも変えない", async () => {
    const base = join(temp, "anchor-base");
    const shown = join(temp, "anchor-shown");
    expect((await runCliAsync("render", "examples/dither-flame.fx.json", "--out", base)).status).toBe(0);
    const res = await runCliAsync("render", "examples/dither-flame.fx.json", "--out", shown, "--show-anchor");
    expect(res.status, res.stdout + res.stderr).toBe(0);

    expect(readFileSync(join(shown, "dither-flame.contact.png")).equals(readFileSync(join(base, "dither-flame.contact.png")))).toBe(false);
    expect(readFileSync(join(shown, "dither-flame.contact.light.png")).equals(readFileSync(join(base, "dither-flame.contact.light.png")))).toBe(false);
    expect(readFileSync(join(shown, "dither-flame.sheet.png")).equals(readFileSync(join(base, "dither-flame.sheet.png")))).toBe(true);
    expect(readFileSync(join(shown, "dither-flame.stats.json")).equals(readFileSync(join(base, "dither-flame.stats.json")))).toBe(true);
  });

  it("fxgraph pack は複数グラフを 1 枚の統合アトラスへ決定的に詰め、4 形式と --manifest を出力する", async () => {
    const outTp1 = join(temp, "pack-tp-1");
    const outTp2 = join(temp, "pack-tp-2");
    const manifestPath = join(outTp1, "manifest.json");
    const r1 = await runCliAsync(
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
    const r2 = await runCliAsync(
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
    expect((await runCliAsync("pack", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", outAse, "--name", "ase", "--format", "aseprite")).status).toBe(0);
    const ase = JSON.parse(readFileSync(join(outAse, "ase.json"), "utf8")) as { meta: { frameTags: { name: string }[] } };
    expect(ase.meta.frameTags.map((t) => t.name)).toEqual(["dither-flame", "orb"]);

    const godotRoot = join(temp, "pack-godot-proj");
    const outGodot = join(godotRoot, "vfx");
    mkdirSync(godotRoot, { recursive: true });
    writeFileSync(join(godotRoot, "project.godot"), "");
    expect((await runCliAsync("pack", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", outGodot, "--name", "g", "--format", "godot")).status).toBe(0);
    const tres = readFileSync(join(outGodot, "g.tres"), "utf8");
    expect(tres).toContain('path="res://vfx/g.png"');
    expect(tres).toContain('"name": &"dither-flame"');
    expect(tres).toContain('"name": &"orb"');
  });

  it("fxgraph preview は外部 URL ゼロの自己完結 HTML ギャラリーを決定的に生成する", async () => {
    const html1 = join(temp, "gallery-1.html");
    const html2 = join(temp, "gallery-2.html");
    const r1 = await runCliAsync("preview", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", html1, "--title", "テストギャラリー");
    expect(r1.status, r1.stdout + r1.stderr).toBe(0);
    const content1 = readFileSync(html1, "utf8");
    expect(content1).toContain("<!doctype html>");
    expect(content1).toContain("default-src 'none'");
    expect(content1).toContain("テストギャラリー");
    expect(content1).toContain("dither-flame");
    expect(content1).toContain("orb");
    expect(content1).toContain("data:image/png;base64,");
    expect(content1).not.toMatch(/https?:\/\//);

    const r2 = await runCliAsync("preview", "examples/dither-flame.fx.json", "examples/orb.fx.json", "--out", html2, "--title", "テストギャラリー");
    expect(r2.status, r2.stderr).toBe(0);
    expect(readFileSync(html2, "utf8")).toBe(content1);
  });

  it("pattern.rays / filter.innerGlow / color.channel / filter.glow.threshold がピクセル仕様通りに描画される（Wave 10）", async () => {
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
    const rRays = await runCliAsync("render", raysFile, "--out", raysOut);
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
    const rRim = await runCliAsync("render", rimFile, "--out", rimOut);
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
    const rCh = await runCliAsync("render", chFile, "--out", chOut);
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
    const rTh = await runCliAsync("render", thFile, "--out", thOut);
    expect(rTh.status, rTh.stdout + rTh.stderr).toBe(0);
    const thPng = decodePng(readFileSync(join(thOut, "w10-th.sheet.png")));
    // 暗い円の外側 2px（x=16, y=24）には発光がなく、明るい円の外側 2px（x=48, y=24）には赤い発光がある。
    expect(px(thPng, 16, 24)[3]).toBeLessThan(5);
    expect(px(thPng, 48, 24)[3]).toBeGreaterThan(50);
    expect(px(thPng, 48, 24)[0]).toBeGreaterThan(150);
  });

  it("particle.emit と particle.simulate のマルチセル（cellCols/cellRows/cellMode=life）で寿命に応じて異なるセルが描かれる（Wave 10）", async () => {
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
      const res = await runCliAsync("render", f, "--out", out);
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

  it("render / pack の --variant・--codegen（ts / gd）と audit・doctor が決定的に動作する（Wave 10）", async () => {
    // 1. render --variant --export --codegen ts
    const expDir = join(temp, "w10-render-var-export");
    const rVar = await runCliAsync(
      "render",
      "examples/sunburst-rim.fx.json",
      "--out-dir",
      join(temp, "w10-render-var-out"),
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
    const pGd = await runCliAsync(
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
    const auditOk = await runCliAsync("audit", "examples/sunburst-rim.fx.json", "examples/flipbook-debris.fx.json", "--strict", "--json");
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
    const auditWarn = await runCliAsync("audit", clipped, "--strict", "--json");
    expect(auditWarn.status).toBe(1);
    const warnReport = JSON.parse(auditWarn.stdout) as { warned: number; files: { ok: boolean; renderWarnings: string[] }[] };
    expect(warnReport.warned).toBe(1);
    expect(warnReport.files[0]!.ok).toBe(false);
    expect(warnReport.files[0]!.renderWarnings).toContain("W_CLIPPED");

    // 4. fxgraph doctor --json
    const docRes = await runCliAsync("doctor", "--json");
    expect(docRes.status, docRes.stderr).toBe(0);
    const docJson = JSON.parse(docRes.stdout) as { ok: boolean; checks: { name: string; status: string; detail: string }[] };
    expect(docJson.ok).toBe(true);
    const byName = Object.fromEntries(docJson.checks.map((c) => [c.name, c]));
    expect(byName.registry?.detail).toContain("111");
    expect(byName.chromium?.status).toBe("ok");
    expect(byName.float_texture?.status).toBe("ok");
  });

  it("render --all-variants --export --format godot --codegen ts・--webp・normal 同期ペア・dedupe が決定的に動作する", async () => {
    const work = join(temp, "wave11-export");
    const exportDir = join(work, "godot");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, "project.godot"), 'config_version=5\n');

    // 1. tonemap-bloom: --all-variants + --webp + --format godot + --codegen ts（events & frameDurations 反映）
    const res1 = await runCliInAsync(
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
    const res2 = await runCliInAsync(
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

  it("render --disable・--diagnose、pack --dedupe --max-size --webp、fxgraph build キャッシュ、info --mermaid subgraph が動作する", async () => {
    const work = join(temp, "wave11-tools");
    mkdirSync(work, { recursive: true });

    // 1. render --disable でノードをバイパスすると出力が変わる（確認用 *.disable.contact.png）。
    const normalOut = join(work, "normal");
    const disabledOut = join(work, "disabled");
    expect((await runCliAsync("render", "examples/shockwave.fx.json", "--out", normalOut)).status).toBe(0);
    expect((await runCliAsync("render", "examples/shockwave.fx.json", "--disable", "glow", "--out", disabledOut)).status).toBe(0);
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
    const diagRes = await runCliAsync("render", clippedFile, "--out", diagOut, "--diagnose");
    expect(diagRes.status, diagRes.stderr).toBe(0);
    expect(diagRes.stdout).toContain("huge");
    const diagJson = JSON.parse(readFileSync(join(diagOut, "clipped.diagnose.json"), "utf8")) as {
      diagnostics: { warning: string; nodeId: string; nodeType: string }[];
    };
    expect(diagJson.diagnostics.some((d) => d.warning === "W_CLIPPED" && d.nodeId === "huge")).toBe(true);

    // 3. pack --all-variants --dedupe --max-size 512 --webp でマルチページ分割 & WebP 書き出し。
    const packDir = join(work, "atlas");
    const packRes = await runCliAsync(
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
    const build1 = await runCliAsync("build", cfgPath);
    expect(build1.status, build1.stderr).toBe(0);
    expect(existsSync(join(buildDir, "dist/web/fx.png"))).toBe(true);
    expect(existsSync(join(buildDir, ".fxgraph-cache"))).toBe(true);

    const build2 = await runCliAsync("build", cfgPath);
    expect(build2.status, build2.stderr).toBe(0);
    expect(build2.stdout).toContain("キャッシュヒット 1 件");
    expect(build2.stdout).toContain("再描画 0 件");

    // 5. info --mermaid で groups が subgraph として出力される。
    const infoRes = await runCliAsync("info", "examples/flow-metaball.fx.json", "--mermaid");
    expect(infoRes.status, infoRes.stderr).toBe(0);
    expect(infoRes.stdout).toContain("subgraph blobs");
    expect(infoRes.stdout).toContain("融合する液滴");

    // 6. スプライト加工プリセット & 共通部品ライブラリ。
    const presetsRes = await runCliAsync("presets", "sprite", "--json");
    expect(presetsRes.status, presetsRes.stderr).toBe(0);
    const spriteList = JSON.parse(presetsRes.stdout) as { name: string; kind: string }[];
    expect(spriteList.filter((p) => p.kind === "sprite").length).toBeGreaterThanOrEqual(6);

    const customSprite = join(work, "my-freeze.fx.json");
    const newRes = await runCliAsync("new", customSprite, "--from", "sprite-freeze", "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
    expect(newRes.status, newRes.stderr).toBe(0);
    expect((await runCliAsync("validate", customSprite)).status).toBe(0);

    const partList = await runCliAsync("part", "list", "skills/fxgraph/parts/common.fx.json");
    expect(partList.status, partList.stderr).toBe(0);
    expect(partList.stdout).toContain("glowCore");
    expect(partList.stdout).toContain("bloomFinish");
  });

  it("Wave 12: output.webp・clips 多段書き出し・budget ガード・preview --interactive・アニメ --ref・fix / snapshot / verify / analyze", async () => {
    const work = join(temp, "wave12");
    mkdirSync(work, { recursive: true });

    // 1. output.webp: フルアルファアニメーション WebP（RIFF WEBP / VP8X / ANIM / ANMF × 12）。
    const webpOut = join(work, "halftone");
    const webpRes = await runCliAsync("render", "examples/halftone-pop.fx.json", "--out", webpOut);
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
    const gdRes = await runCliAsync("render", "examples/refract-crystal.fx.json", "--out-dir", join(work, "godot-out"), "--export", godotDir, "--format", "godot", "--codegen", "gd");
    expect(gdRes.status, gdRes.stderr).toBe(0);
    const tres = readFileSync(join(godotDir, "refract-crystal.tres"), "utf8");
    expect(tres).toContain('"name": &"intro"');
    expect(tres).toContain('"name": &"loop"');
    expect(tres).toContain('"name": &"outro"');
    const gdCat = readFileSync(join(godotDir, "fxgraph_catalog.gd"), "utf8");
    expect(gdCat).toContain('"clips"');

    // 3. audit --budget ガード（フレーム上限超過で失敗、許容内なら成功）。
    const budgetFail = await runCliAsync("audit", "examples/ribbon-slash.fx.json", "--budget", "max-frames=8", "--strict");
    expect(budgetFail.status).toBe(1);
    expect(budgetFail.stdout).toContain("W_BUDGET");
    expect(budgetFail.stdout).toContain("フレーム数 16 が上限 8");
    const budgetPass = await runCliAsync("audit", "examples/ribbon-slash.fx.json", "--budget", "max-frames=32,max-texture=1024", "--strict");
    expect(budgetPass.status, budgetPass.stderr).toBe(0);

    // 4. preview --interactive: 外部 URL ゼロ＋プレイグラウンド HTML。
    const htmlPath = join(work, "playground.html");
    const prevRes = await runCliAsync("preview", "examples/ribbon-slash.fx.json", "--interactive", "--out", htmlPath);
    expect(prevRes.status, prevRes.stderr).toBe(0);
    const html = readFileSync(htmlPath, "utf8");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("プレイグラウンド");
    expect(html).toContain("pg-canvas");
    expect(html).toContain("slash_hit");

    // 5. アニメーション --ref（GIF と --ref-grid PNG シート）＋ fxgraph analyze。
    const sampleOut = join(work, "sample-gif");
    const sampleGifRes = await runCliAsync("render", "samples/burst-plain-comic.fx.json", "--out", sampleOut);
    expect(sampleGifRes.status, sampleGifRes.stderr).toBe(0);
    const gifPath = join(sampleOut, "burst-plain-comic.gif");
    const sheetPath = join(sampleOut, "burst-plain-comic.sheet.png");

    const animRefOut = join(work, "anim-ref");
    const animRefRes = await runCliAsync("render", "examples/ribbon-slash.fx.json", "--ref", gifPath, "--out", animRefOut);
    expect(animRefRes.status, animRefRes.stderr).toBe(0);
    expect(existsSync(join(animRefOut, "ribbon-slash.contact.png"))).toBe(true);

    const gridRefOut = join(work, "grid-ref");
    const gridRefRes = await runCliAsync("render", "examples/ribbon-slash.fx.json", "--ref", sheetPath, "--ref-grid", "4x3", "--out", gridRefOut);
    expect(gridRefRes.status, gridRefRes.stderr).toBe(0);
    expect(existsSync(join(gridRefOut, "ribbon-slash.contact.png"))).toBe(true);

    const analyzeGif = await runCliAsync("analyze", gifPath, "--json");
    expect(analyzeGif.status, analyzeGif.stderr).toBe(0);
    const aJson = JSON.parse(analyzeGif.stdout) as { frames: number; palette: { hex: string }[]; suggestedRamp: unknown[]; suggestedEvents: { frame: number }[]; peakFrame: number };
    expect(aJson.frames).toBe(12);
    expect(aJson.palette.length).toBeGreaterThanOrEqual(2);
    expect(aJson.suggestedRamp.length).toBeGreaterThanOrEqual(2);
    expect(aJson.suggestedEvents.length).toBeGreaterThanOrEqual(1);
    expect(aJson.peakFrame).toBeGreaterThanOrEqual(0);

    const analyzeSheet = await runCliAsync("analyze", sheetPath, "--cols", "4", "--rows", "3", "--json");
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
    const fixDry = await runCliAsync("fix", fixGraph, "--json");
    expect(fixDry.status, fixDry.stderr).toBe(0);
    const fixDryJson = JSON.parse(fixDry.stdout) as { beforeWarnings: string[]; proposals: { action: string }[] };
    expect(fixDryJson.beforeWarnings).toContain("W_CLIPPED");
    expect(fixDryJson.proposals.length).toBeGreaterThan(0);

    const fixOutDir = join(work, "fix-out");
    const fixApply = await runCliAsync("fix", fixGraph, "--apply", "--out", fixOutDir, "--json");
    expect(fixApply.status, fixApply.stderr).toBe(0);
    const fixAfterJson = JSON.parse(fixApply.stdout) as { applied: boolean; afterWarnings: string[]; diffSheet?: string };
    expect(fixAfterJson.applied).toBe(true);
    expect(fixAfterJson.afterWarnings.length).toBeLessThan(fixDryJson.beforeWarnings.length);
    expect(fixAfterJson.diffSheet && existsSync(fixAfterJson.diffSheet)).toBe(true);
    expect((await runCliAsync("validate", fixGraph)).status).toBe(0);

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
    const exprFixApply = await runCliAsync("fix", exprFixGraph, "--apply", "--out", join(work, "expr-fix-out"), "--json");
    expect(exprFixApply.status, exprFixApply.stderr).toBe(0);
    const exprPatched = JSON.parse(readFileSync(exprFixGraph, "utf8")) as { nodes: { big: { radius: unknown } } };
    expect(String(exprPatched.nodes.big.radius)).toContain("$baseR");
    expect((await runCliAsync("validate", exprFixGraph)).status).toBe(0);

    // 7. fxgraph snapshot & verify: 一致で成功、改変で失敗＋外部 URL ゼロの HTML 差分レポート。
    const snapGraph = join(work, "snap-target.fx.json");
    writeFileSync(snapGraph, readFileSync(join(root, "examples/ribbon-slash.fx.json"), "utf8"));
    const snapDir = join(work, "snaps");
    const snapRes = await runCliAsync("snapshot", snapGraph, "--dir", snapDir);
    expect(snapRes.status, snapRes.stderr).toBe(0);

    const verifyPass = await runCliInAsync(work, "verify", snapGraph, "--dir", snapDir);
    expect(verifyPass.status, verifyPass.stderr).toBe(0);

    // 変更して verify が回帰を検出し HTML レポートを出すことを確認。
    writeFileSync(snapGraph, readFileSync(snapGraph, "utf8").replace("#1ecbff", "#ff2255"));
    const reportHtml = join(work, "verify-report.html");
    const verifyFail = await runCliInAsync(work, "verify", snapGraph, "--dir", snapDir, "--report", reportHtml);
    expect(verifyFail.status).toBe(1);
    const reportContent = readFileSync(reportHtml, "utf8");
    expect(reportContent).not.toMatch(/https?:\/\//);
    expect(reportContent).toContain("snap-target");
  });

  it("Wave 13: 新 6 ノード（arc / star / shatter / lensFlare / edge / crt）と forceMap のピクセル検証", async () => {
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
    const batch = await runCliInAsync(work, "render", ".");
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

  it("Wave 13 パイプライン＆AI 協業: optimize・build scales（マルチ解像度）・score・recolor --from-image・新スプライト加工", async () => {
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
    const optRes = await runCliAsync("optimize", holdGraph, "--collapse-holds", "--write", "--json");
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
    expect((await runCliAsync("validate", holdGraph)).status).toBe(0);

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
    const buildRes = await runCliAsync("build", multiCfg);
    expect(buildRes.status, buildRes.stderr).toBe(0);
    expect(existsSync(join(multiOutExp, "cyber-arc.sheet.png"))).toBe(true);
    expect(existsSync(join(multiOutExp, "cyber-arc@2x.sheet.png"))).toBe(true);
    const expManifest = JSON.parse(readFileSync(join(multiOutExp, "manifest.json"), "utf8")) as { assets: { name: string; scale?: number }[] };
    expect(expManifest.assets.map((a) => `${a.name}:${a.scale}`)).toEqual(["cyber-arc:1", "cyber-arc@2x:2"]);
    expect(existsSync(join(multiOutPack, "vfx.png"))).toBe(true);
    expect(existsSync(join(multiOutPack, "vfx@2x.png"))).toBe(true);

    // 3. fxgraph score: 定量ビジュアル品質スコア＆--min-score ゲート
    const scoreRes = await runCliAsync("score", "examples/shatter-flare.fx.json", "examples/vortex-force.fx.json", "--min-score", "75", "--json");
    expect(scoreRes.status, scoreRes.stderr).toBe(0);
    const scoreJson = JSON.parse(scoreRes.stdout) as { averageScore: number; files: { score: number; grade: string }[] };
    expect(scoreJson.averageScore).toBeGreaterThanOrEqual(80);
    expect(scoreJson.files.every((f) => f.score >= 75)).toBe(true);

    const scoreFail = await runCliAsync("score", "examples/cyber-arc.fx.json", "--min-score", "100");
    expect(scoreFail.status).toBe(1);

    // 4. fxgraph recolor --from-image: 実 PNG パレットを別グラフへ転写
    const fromImgOut = join(work, "from-img.fx.json");
    const recolorImg = await runCliAsync(
      "recolor",
      "examples/shatter-flare.fx.json",
      "--from-image",
      join(root, "skills/fxgraph/sprite-presets/assets/slime.png"),
      "--out",
      fromImgOut,
      "--json",
    );
    expect(recolorImg.status, recolorImg.stderr).toBe(0);
    expect((await runCliAsync("validate", fromImgOut)).status).toBe(0);

    // 5. 新スプライト加工プリセット 3 種が new --from ... --image で動作する
    for (const preset of ["sprite-shatter", "sprite-comic-edge", "sprite-crt-glitch"]) {
      const target = join(work, `${preset}-custom.fx.json`);
      const nr = await runCliAsync("new", target, "--from", preset, "--image", join(root, "skills/fxgraph/sprite-presets/assets/slime.png"));
      expect(nr.status, nr.stderr).toBe(0);
      expect((await runCliAsync("validate", target)).status).toBe(0);
    }
  });
});
