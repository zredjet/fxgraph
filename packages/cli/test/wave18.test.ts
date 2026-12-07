// Wave 18 統合テスト:
// - compile-shader（Godot / GLSL / Unity トランスパイル & 状態ノード拒否）
// - --flow（オプティカルフロー自動書き出し＋補間シェーダ生成）
// - --runtime（TS / GDScript / C# ゼロ依存プレイヤー生成）
// - daemon start / status / stop（常駐ワーカー経由の決定的バイト一致レンダリング）
// - enum / gradient params の --set・fxgraph set
// - draft --from-ref（全プリセット照合・--preset・--fit）
// - image.load のアニメ GIF / APNG 直接読み込み

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeApng, isApngBytes } from "../src/apng-decode";
import { encodeApng } from "../src/apng";
import { decodePng } from "../src/png";
import { root, runCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave18-"));
afterAll(() => {
  // テスト途中で失敗しても常駐ワーカーが残らないように止める。
  runCli("daemon", "stop");
  rmSync(temp, { recursive: true, force: true });
});

describe("Wave 18: compile-shader（ステートレスグラフのネイティブシェーダ書き出し）", () => {
  it("Godot / GLSL / Unity の各ターゲットへ変換し、params を uniform 化する", () => {
    const outGd = join(temp, "shockwave.gdshader");
    const rGd = runCli("compile-shader", "examples/shockwave.fx.json", "--target", "godot", "--out", outGd);
    expect(rGd.status, rGd.stdout + rGd.stderr).toBe(0);
    const gdCode = readFileSync(outGd, "utf8");
    expect(gdCode).toContain("shader_type canvas_item;");
    expect(gdCode).toContain("uniform float u_param_power");

    const outGlsl = join(temp, "orb.frag");
    const rGlsl = runCli("compile-shader", "examples/orb.fx.json", "--target", "glsl", "--out", outGlsl);
    expect(rGlsl.status, rGlsl.stdout + rGlsl.stderr).toBe(0);
    const glslCode = readFileSync(outGlsl, "utf8");
    expect(glslCode).toContain("#version 300 es");
    expect(glslCode).toContain("void main()");

    const outUnity = join(temp, "orb.shader");
    const rUnity = runCli("compile-shader", "examples/orb.fx.json", "--target", "unity", "--out", outUnity);
    expect(rUnity.status, rUnity.stdout + rUnity.stderr).toBe(0);
    const unityCode = readFileSync(outUnity, "utf8");
    expect(unityCode).toContain('Shader "FxGraph/');
    expect(unityCode).toContain("HLSLPROGRAM");
  });

  it("状態を持つノード（sim.fluid / particle.simulate）を含むグラフは明確なエラーで拒否する", () => {
    const r = runCli("compile-shader", "examples/fluid-smoke.fx.json", "--target", "godot");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("E_SHADER_EXPORT");
  });
});

describe("Wave 18: --flow（モーションベクター）＆ --runtime（ゼロ依存ランタイムプレイヤー）", () => {
  it("render --export --format godot --flow --codegen gd --runtime でフローマップ・補間シェーダ・ランタイムを一括書き出しする", () => {
    const outDir = join(temp, "flow-godot-out");
    const exportDir = join(temp, "flow-godot");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, "project.godot"), "[application]\n");
    const r = runCli(
      "render",
      "examples/shockwave.fx.json",
      "--out",
      outDir,
      "--export",
      exportDir,
      "--format",
      "godot",
      "--flow",
      "--codegen",
      "gd",
      "--runtime",
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);

    const flowPngPath = join(exportDir, "shockwave-flow.png");
    expect(existsSync(flowPngPath)).toBe(true);
    const flowPng = decodePng(readFileSync(flowPngPath));
    expect(flowPng.width).toBeGreaterThan(0);

    const shaderPath = join(exportDir, "shockwave.flow.gdshader");
    expect(existsSync(shaderPath)).toBe(true);
    expect(readFileSync(shaderPath, "utf8")).toContain("flow_strength");

    const catalogPath = join(exportDir, "fxgraph_catalog.gd");
    expect(existsSync(catalogPath)).toBe(true);
    expect(readFileSync(catalogPath, "utf8")).toContain("flow_image");

    const playerPath = join(exportDir, "fxgraph_player.gd");
    expect(existsSync(playerPath)).toBe(true);
    expect(readFileSync(playerPath, "utf8")).toContain("class_name FxGraphPlayer");
  });

  it("render --export --format unity --flow --codegen cs --runtime と texturepacker --codegen ts --runtime が動作する", () => {
    const outUnity = join(temp, "flow-unity");
    const rU = runCli(
      "render",
      "examples/orb.fx.json",
      "--out",
      join(temp, "flow-unity-out"),
      "--export",
      outUnity,
      "--format",
      "unity",
      "--flow",
      "--codegen",
      "cs",
      "--runtime",
    );
    expect(rU.status, rU.stdout + rU.stderr).toBe(0);
    expect(existsSync(join(outUnity, "orb-flow.png"))).toBe(true);
    expect(existsSync(join(outUnity, "orb.flow.shader"))).toBe(true);
    expect(existsSync(join(outUnity, "FxGraphPlayer.cs"))).toBe(true);

    const outTs = join(temp, "flow-ts");
    const rT = runCli(
      "render",
      "examples/orb.fx.json",
      "--out",
      join(temp, "flow-ts-out"),
      "--export",
      outTs,
      "--format",
      "texturepacker",
      "--codegen",
      "ts",
      "--runtime",
    );
    expect(rT.status, rT.stdout + rT.stderr).toBe(0);
    expect(existsSync(join(outTs, "fxgraph-player.ts"))).toBe(true);
    const tsPlayer = readFileSync(join(outTs, "fxgraph-player.ts"), "utf8");
    expect(tsPlayer).toContain("export class FxGraphPlayer");
    expect(tsPlayer).toContain("sequence?: readonly string[]");
  });
});

describe("Wave 18: enum / gradient params の --set と fxgraph set", () => {
  it("render --set と fxgraph set で enum・gradient を上書きできる", () => {
    const copyPath = join(temp, "nested-copy.fx.json");
    writeFileSync(copyPath, readFileSync(join(root, "examples/nested-parts-params.fx.json"), "utf8"));

    const setEnum = runCli("set", copyPath, "blendMode=screen");
    expect(setEnum.status, setEnum.stdout + setEnum.stderr).toBe(0);
    const setGrad = runCli("set", copyPath, 'palette=[[0,"#00000000"],[0.5,"#ff4400"],[1,"#ffffff"]]');
    expect(setGrad.status, setGrad.stdout + setGrad.stderr).toBe(0);
    expect(runCli("validate", copyPath).status).toBe(0);

    const outDir = join(temp, "enum-override");
    const r = runCli("render", copyPath, "--out", outDir, "--set", "blendMode=normal");
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});

describe("Wave 18: 常駐レンダリングワーカー（fxgraph daemon）", () => {
  it("daemon start → status → render（非 daemon とバイト一致）→ stop が動作する", () => {
    const outDirect = join(temp, "daemon-direct");
    const outDaemon = join(temp, "daemon-worker");

    // まず daemon なしで描画
    runCli("daemon", "stop");
    const rDirect = runCli("render", "examples/orb.fx.json", "--out", outDirect);
    expect(rDirect.status, rDirect.stdout + rDirect.stderr).toBe(0);

    // daemon を起動してステータス確認＆描画
    const rStart = runCli("daemon", "start", "--idle", "60");
    expect(rStart.status, rStart.stdout + rStart.stderr).toBe(0);
    const rStatus = runCli("daemon", "status", "--json");
    expect(rStatus.status).toBe(0);
    const statusJson = JSON.parse(rStatus.stdout) as { running: boolean; pid?: number };
    expect(statusJson.running).toBe(true);

    const rDaemon = runCli("render", "examples/orb.fx.json", "--out", outDaemon);
    expect(rDaemon.status, rDaemon.stdout + rDaemon.stderr).toBe(0);

    // 決定的バイト一致確認
    expect(
      readFileSync(join(outDaemon, "orb.sheet.png")).equals(readFileSync(join(outDirect, "orb.sheet.png"))),
    ).toBe(true);

    const rStop = runCli("daemon", "stop");
    expect(rStop.status).toBe(0);
    const rStatusAfter = runCli("daemon", "status", "--json");
    expect((JSON.parse(rStatusAfter.stdout) as { running: boolean }).running).toBe(false);
  });
});

describe("Wave 18: APNG デコーダと image.load でのアニメ APNG 読み込み", () => {
  it("encodeApng で生成した複数フレーム APNG を decodeApng と image.load で正しく展開して描画できる", () => {
    const w = 16;
    const h = 16;
    const makeFrame = (r: number, g: number, b: number): Uint8Array => {
      const buf = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        buf[i * 4] = r;
        buf[i * 4 + 1] = g;
        buf[i * 4 + 2] = b;
        buf[i * 4 + 3] = 255;
      }
      return buf;
    };
    const apngBytes = encodeApng({
      width: w,
      height: h,
      frames: [makeFrame(255, 40, 40), makeFrame(40, 255, 40), makeFrame(40, 80, 255)],
      fps: 12,
      repeat: true,
    });
    expect(isApngBytes(apngBytes)).toBe(true);
    const decoded = decodeApng(apngBytes);
    expect(decoded.frames).toHaveLength(3);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);

    const apngDir = join(temp, "apng-test");
    const graphPath = join(apngDir, "test.fx.json");
    const outDir = join(temp, "apng-out");
    writeFileSync(join(temp, "anim.png"), apngBytes);
    const graph = {
      version: 1,
      canvas: { size: [16, 16], frames: 3, fps: 12, loop: true },
      nodes: {
        src: { type: "image.load", path: "../anim.png", filter: "nearest" },
        out: { type: "output.spritesheet", in: "src" },
      },
    };
    // 相対パス ../ は禁止なので同じフォルダに配置
    const sameDir = mkdtempSync(join(tmpdir(), "fxgraph-apng-"));
    try {
      writeFileSync(join(sameDir, "anim.png"), apngBytes);
      graph.nodes.src.path = "anim.png";
      writeFileSync(join(sameDir, "apng-load.fx.json"), JSON.stringify(graph, null, 2));
      const r = runCli("render", join(sameDir, "apng-load.fx.json"), "--out", outDir);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const sheet = decodePng(readFileSync(join(outDir, "apng-load.sheet.png")));
      // コマ 0 は赤、コマ 1 は緑になっていることを確認
      const px0 = (4 * sheet.width + 4) * 4;
      const px1 = (4 * sheet.width + (16 + 4)) * 4;
      expect(sheet.data[px0]!).toBeGreaterThan(200);
      expect(sheet.data[px0 + 1]!).toBeLessThan(80);
      expect(sheet.data[px1 + 1]!).toBeGreaterThan(200);
      expect(sheet.data[px1]!).toBeLessThan(80);
    } finally {
      void graphPath;
      rmSync(sameDir, { recursive: true, force: true });
    }
  });
});

describe("Wave 18: draft --from-ref の全プリセット照合と --fit 最適化", () => {
  it("参照 GIF から全プリセット照合と --fit によるパラメータフィッティングが動作する", () => {
    const outGraph = join(temp, "fitted.fx.json");
    const r2 = runCli(
      "draft",
      outGraph,
      "--from-ref",
      "examples/assets/spinner.gif",
      "--preset",
      "burst-ice",
      "--fit",
      "--fit-count",
      "3",
      "--json",
    );
    expect(r2.status, r2.stdout + r2.stderr).toBe(0);
    expect(existsSync(outGraph)).toBe(true);
    const parsed = JSON.parse(r2.stdout) as {
      preset: string;
      topPresetCandidates?: { name: string; score: number }[];
      fit?: { evaluated: number; bestFitScore: number };
    };
    expect(parsed.preset).toBe("burst-ice");
    expect(parsed.topPresetCandidates && parsed.topPresetCandidates.length).toBeGreaterThan(0);
    expect(parsed.fit?.evaluated).toBeGreaterThanOrEqual(4);
    expect(runCli("validate", outGraph).status).toBe(0);
  });
});

describe("Wave 18: 静的 Web プレイグラウンド（build:playground）", () => {
  it("out/playground/index.html は外部 URL を一切含まない", () => {
    const htmlPath = join(root, "out/playground/index.html");
    if (!existsSync(htmlPath)) return;
    const html = readFileSync(htmlPath, "utf8");
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toContain("./playground.js");
    expect(html).toContain("./playground-data.js");
  });
});
