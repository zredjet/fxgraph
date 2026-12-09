// Wave 19 統合テスト:
// - 発光マップ（output.*.emissive）同期書き出し（render / export 5 形式 / pack / codegen ts|gd|cs）
// - compile-shader color 型 params の GPU uniform 化（Godot source_color / Unity Color / GLSL vec4）
// - fxgraph build "kind": "shader" ターゲット（ヘッドレスブラウザ不要のシェーダ一括コンパイル）
// - fxgraph recolor --themes <t1,t2,...|all> 一括マルチ属性バリアント生成
// - fxgraph compare（複数グラフの一括比較シート：--mode peak / strip、暗・明 PNG + JSON）

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { root, runCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave19-"));
writeFileSync(join(temp, "project.godot"), "; fxgraph test godot project\n");
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

describe("Wave 19: emissive（発光マップ）同期書き出し（render / export / pack / codegen）", () => {
  it("render --export で Godot / Unity / TexturePacker / Aseprite / sheet + codegen(ts/gd/cs) がすべて emissive を同期出力する", () => {
    // 1. Godot + GDScript codegen
    const gdOut = join(temp, "em-godot-out");
    const gdExp = join(temp, "em-godot-exp");
    const gdManifest = join(gdExp, "manifest.json");
    const rGd = runCli(
      "render",
      "examples/emissive-shader.fx.json",
      "--out",
      gdOut,
      "--export",
      gdExp,
      "--format",
      "godot",
      "--manifest",
      gdManifest,
      "--codegen",
      "gd",
    );
    expect(rGd.status, rGd.stdout + rGd.stderr).toBe(0);
    expect(existsSync(join(gdOut, "emissive-shader-emissive.sheet.png"))).toBe(true);
    expect(existsSync(join(gdExp, "emissive-shader-emissive.png"))).toBe(true);
    const tres = readFileSync(join(gdExp, "emissive-shader.tres"), "utf8");
    expect(tres).toContain("emissive-shader-emissive.png");
    expect(tres).toContain("metadata/fxgraph_emissive");
    const manifest = JSON.parse(readFileSync(gdManifest, "utf8")) as { assets: { name: string; emissiveImage?: string }[] };
    expect(manifest.assets[0]?.emissiveImage).toBe("emissive-shader-emissive.png");
    const gdCode = readFileSync(join(gdExp, "fxgraph_catalog.gd"), "utf8");
    expect(gdCode).toContain('"emissive_image":');
    expect(gdCode).toContain("emissive-shader-emissive.png");

    // 2. Unity + C# codegen
    const uExp = join(temp, "em-unity-exp");
    const rU = runCli(
      "render",
      "examples/emissive-shader.fx.json",
      "--out",
      join(temp, "em-unity-out"),
      "--export",
      uExp,
      "--format",
      "unity",
      "--codegen",
      "cs",
    );
    expect(rU.status, rU.stdout + rU.stderr).toBe(0);
    expect(existsSync(join(uExp, "emissive-shader-emissive.png"))).toBe(true);
    const uMeta = JSON.parse(readFileSync(join(uExp, "emissive-shader.unity.json"), "utf8")) as { emissiveTexture?: string };
    expect(uMeta.emissiveTexture).toBe("emissive-shader-emissive.png");
    const csCode = readFileSync(join(uExp, "FxGraphCatalog.cs"), "utf8");
    expect(csCode).toContain('emissiveImage: "emissive-shader-emissive.png"');

    // 3. TexturePacker + TS codegen
    const tpExp = join(temp, "em-tp-exp");
    const rTp = runCli(
      "render",
      "examples/emissive-shader.fx.json",
      "--out",
      join(temp, "em-tp-out"),
      "--export",
      tpExp,
      "--format",
      "texturepacker",
      "--codegen",
      "ts",
    );
    expect(rTp.status, rTp.stdout + rTp.stderr).toBe(0);
    const tpJson = JSON.parse(readFileSync(join(tpExp, "emissive-shader.json"), "utf8")) as { meta: { emissive_map?: string } };
    expect(tpJson.meta.emissive_map).toBe("emissive-shader-emissive.png");
    const tsCode = readFileSync(join(tpExp, "fxgraph-catalog.ts"), "utf8");
    expect(tsCode).toContain('emissiveImage: "emissive-shader-emissive.png"');

    // 4. Aseprite
    const aseExp = join(temp, "em-ase-exp");
    const rAse = runCli(
      "render",
      "examples/emissive-shader.fx.json",
      "--out",
      join(temp, "em-ase-out"),
      "--export",
      aseExp,
      "--format",
      "aseprite",
    );
    expect(rAse.status, rAse.stdout + rAse.stderr).toBe(0);
    const aseJson = JSON.parse(readFileSync(join(aseExp, "emissive-shader.json"), "utf8")) as { meta: { fxgraph?: { emissiveImage?: string } } };
    expect(aseJson.meta.fxgraph?.emissiveImage).toBe("emissive-shader-emissive.png");

    // 5. pack で複数エフェクトをまとめる際も emissive アトラスを同期生成
    const packDir = join(temp, "em-pack");
    const rPack = runCli(
      "pack",
      "examples/emissive-shader.fx.json",
      "examples/rune-circle.fx.json",
      "--out",
      packDir,
      "--name",
      "magic-atlas",
      "--format",
      "godot",
    );
    expect(rPack.status, rPack.stdout + rPack.stderr).toBe(0);
    expect(existsSync(join(packDir, "magic-atlas.png"))).toBe(true);
    expect(existsSync(join(packDir, "magic-atlas-emissive.png"))).toBe(true);
    const packAtlas = decodePng(readFileSync(join(packDir, "magic-atlas.png")));
    const packEm = decodePng(readFileSync(join(packDir, "magic-atlas-emissive.png")));
    expect([packEm.width, packEm.height]).toEqual([packAtlas.width, packAtlas.height]);
  });
});

describe("Wave 19: compile-shader color uniform ＆ build kind:\"shader\" ターゲット", () => {
  it("examples/emissive-shader.fx.json を compile-shader すると color params が真の GPU uniform になる", () => {
    const outGd = join(temp, "emissive.gdshader");
    const rGd = runCli("compile-shader", "examples/emissive-shader.fx.json", "--target", "godot", "--out", outGd, "--json");
    expect(rGd.status, rGd.stdout + rGd.stderr).toBe(0);
    const info = JSON.parse(rGd.stdout) as { ok: boolean; uniforms: { paramName: string; isColor?: boolean }[] };
    expect(info.ok).toBe(true);
    expect(info.uniforms.some((u) => u.paramName === "primary" && u.isColor)).toBe(true);
    expect(info.uniforms.some((u) => u.paramName === "core" && u.isColor)).toBe(true);
    const gd = readFileSync(outGd, "utf8");
    expect(gd).toContain("uniform vec4 u_param_primary : source_color");
    expect(gd).toContain("uniform vec4 u_param_core : source_color");
  });

  it("fxgraph build の kind:\"shader\" ターゲットが複数フォーマットのシェーダとマニフェストを一括コンパイルする", () => {
    const projDir = join(temp, "shader-build");
    mkdirSync(projDir, { recursive: true });
    const cfgPath = join(projDir, "fxgraph.config.json");
    const outDir = join(projDir, "dist-shaders");
    writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          version: 1,
          targets: [
            {
              name: "realtime-shaders",
              kind: "shader",
              inputs: [join(root, "examples/emissive-shader.fx.json"), join(root, "examples/orb.fx.json")],
              out: outDir,
              shaderTargets: ["godot", "glsl", "unity"],
              manifest: join(outDir, "shaders.manifest.json"),
            },
          ],
        },
        null,
        2,
      ),
    );
    const r = runCli("build", cfgPath);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(join(outDir, "emissive-shader.godot.gdshader"))).toBe(true);
    expect(existsSync(join(outDir, "emissive-shader.glsl.frag"))).toBe(true);
    expect(existsSync(join(outDir, "emissive-shader.unity.shader"))).toBe(true);
    expect(existsSync(join(outDir, "orb.godot.gdshader"))).toBe(true);
    const mf = JSON.parse(readFileSync(join(outDir, "shaders.manifest.json"), "utf8")) as { shaders: { name: string; target: string; file: string }[] };
    expect(mf.shaders.length).toBe(6);
  });
});

describe("Wave 19: recolor --themes 一括マルチ属性バリアント生成 ＆ fxgraph compare", () => {
  it("recolor --themes fire,ice,poison が 1 回の実行で 3 属性の variants を安全に書き込む", () => {
    const src = join(temp, "orb-recolor.fx.json");
    writeFileSync(src, readFileSync(join(root, "examples/orb.fx.json"), "utf8"));
    const r = runCli("recolor", src, "--themes", "fire,ice,poison", "--write", "--json");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const data = JSON.parse(r.stdout) as { themes: string[]; variantsAdded: string[]; written: string };
    expect(data.themes).toEqual(["fire", "ice", "poison"]);
    expect(data.variantsAdded).toEqual(["fire", "ice", "poison"]);
    expect(data.written).toBe(src);
    const saved = JSON.parse(readFileSync(src, "utf8")) as { variants?: Record<string, Record<string, unknown>> };
    expect(Object.keys(saved.variants ?? {})).toEqual(["fire", "ice", "poison"]);
    expect(runCli("validate", src).status).toBe(0);

    // --themes all で 10 属性すべてを 1 発生成
    const allOut = join(temp, "orb-all-themes.fx.json");
    const rAll = runCli("recolor", join(root, "examples/orb.fx.json"), "--themes", "all", "--out", allOut, "--json");
    expect(rAll.status, rAll.stdout + rAll.stderr).toBe(0);
    const savedAll = JSON.parse(readFileSync(allOut, "utf8")) as { variants?: Record<string, unknown> };
    expect(Object.keys(savedAll.variants ?? {}).length).toBe(10);
  });

  it("fxgraph compare が --mode peak / strip で暗・明 PNG と集計 JSON を決定的に出力する", () => {
    const peakPng = join(temp, "compare-peak.png");
    const rPeak = runCli(
      "compare",
      "examples/rune-circle.fx.json",
      "examples/mosaic-crystal.fx.json",
      "--out",
      peakPng,
      "--mode",
      "peak",
      "--cols",
      "2",
      "--scale",
      "1",
      "--json",
    );
    expect(rPeak.status, rPeak.stdout + rPeak.stderr).toBe(0);
    expect(existsSync(peakPng)).toBe(true);
    expect(existsSync(join(temp, "compare-peak.light.png"))).toBe(true);
    expect(existsSync(join(temp, "compare-peak.json"))).toBe(true);
    const peakMeta = JSON.parse(rPeak.stdout) as { mode: string; count: number; items: { name: string; score: number; grade: string }[] };
    expect(peakMeta.mode).toBe("peak");
    expect(peakMeta.count).toBe(2);
    expect(peakMeta.items[0]!.score).toBeGreaterThan(50);

    const stripPng = join(temp, "compare-strip.png");
    const rStrip = runCli(
      "compare",
      "examples/curves-glint.fx.json",
      "examples/emissive-shader.fx.json",
      "--out",
      stripPng,
      "--mode",
      "strip",
      "--scale",
      "1",
      "--json",
    );
    expect(rStrip.status, rStrip.stdout + rStrip.stderr).toBe(0);
    expect(existsSync(stripPng)).toBe(true);
    const stripDecoded = decodePng(readFileSync(stripPng));
    expect(stripDecoded.width).toBeGreaterThan(300);
  });
});
