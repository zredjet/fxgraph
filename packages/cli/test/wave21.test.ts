// Wave 21 統合テスト（高解像度 × 透明感 × モダン Web UI 演出向け 8 改善）:
// - High-1: canvas.refSize 実機 WebGL2 描画スケール検証 + fxgraph set canvas.refSize
// - High-2: render --out-dir（--all-variants / 複数ファイル / --out 併用エラー）
// - High-3: preview --interactive --all-variants --bg '#fafbfd' --ref silhouette
// - Medium-1: score --profile ui-glass / light-bg ＆ compare --profile
// - Medium-2: webpQuality / webpMode（lossy / near-lossless / lossless）＆ 自動バイト削減ガイド
// - Medium-3: composite.blend("max") バイト一致 ＆ int 定数式 "$seed + 13" リシード
// - Low-1: output.webp / output.apng の background 合成オプション
// - Low-2: fxgraph part extract --nodes / --auto（抽出前後バイト一致）＆ common.fx.json 23 部品

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeApng } from "../src/apng-decode";
import { decodePng } from "../src/png";
import { estimateTrimSavingsPercent, flattenFrameOnBackground, formatByteReductionGuide, prepareWebpEncode } from "../src/webp";
import { runCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave21-"));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function isRiffWebp(buf: Buffer): boolean {
  return buf.byteLength >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
}

describe("Wave 21 High-1: canvas.refSize による解像度非依存フィルター描画", () => {
  it("256x144 と 512x288（refSize: [256, 144]）で glow/bloom/bokeh/glint/dropShadow の相対 coverage が保たれ、set canvas.refSize が動作する", () => {
    const work = join(temp, "refsize");
    mkdirSync(work, { recursive: true });
    const baseGraph = (size: [number, number], refSize?: [number, number]) => ({
      version: 1,
      canvas: { size, ...(refSize ? { refSize } : {}), frames: 4, fps: 12, loop: false },
      nodes: {
        ring: { type: "shape.ring", radius: 0.24, width: 0.03, softness: 0.01 },
        col: { type: "color.fill", in: "ring", color: "#55ccff" },
        glow: { type: "filter.glow", in: "col", radiusPx: 12, strength: 1.3 },
        bloom: { type: "filter.bloom", in: "glow", threshold: 0.35, radiusPx: 36, levels: 3, strength: 0.7 },
        bokeh: { type: "filter.bokeh", in: "bloom", radiusPx: 4, blades: 6, threshold: 0.4, boost: 1.2 },
        glint: { type: "filter.glint", in: "bokeh", threshold: 0.4, intensity: 1.0, lengthPx: 18, spikes: 4 },
        shadow: { type: "filter.dropShadow", in: "glint", offsetPx: [6, 6], radiusPx: 4, opacity: 0.5, color: "#114488" },
        out: { type: "output.spritesheet", in: "shadow" },
      },
    });

    const lowFile = join(work, "low.fx.json");
    const highScaledFile = join(work, "high-scaled.fx.json");
    const highRawFile = join(work, "high-raw.fx.json");
    writeFileSync(lowFile, JSON.stringify(baseGraph([256, 144], [256, 144]), null, 2));
    writeFileSync(highScaledFile, JSON.stringify(baseGraph([512, 288], [256, 144]), null, 2));
    writeFileSync(highRawFile, JSON.stringify(baseGraph([512, 288]), null, 2));

    const outLow = join(work, "out-low");
    const outHighScaled = join(work, "out-high-scaled");
    const outHighRaw = join(work, "out-high-raw");
    for (const [file, out] of [
      [lowFile, outLow],
      [highScaledFile, outHighScaled],
      [highRawFile, outHighRaw],
    ] as const) {
      const r = runCli("render", file, "--out", out);
      expect(r.status, r.stdout + r.stderr).toBe(0);
    }

    const lowStats = JSON.parse(readFileSync(join(outLow, "low.stats.json"), "utf8")) as { frames: { coverage: number }[] };
    const highScaledStats = JSON.parse(readFileSync(join(outHighScaled, "high-scaled.stats.json"), "utf8")) as { frames: { coverage: number }[] };
    const highRawStats = JSON.parse(readFileSync(join(outHighRaw, "high-raw.stats.json"), "utf8")) as { frames: { coverage: number }[] };

    const covLow = lowStats.frames[1]!.coverage;
    const covHighScaled = highScaledStats.frames[1]!.coverage;
    const covHighRaw = highRawStats.frames[1]!.coverage;

    // refSize ありの 512x288 は 256x144 とほぼ同じ coverage を維持する一方、refSize なしはフィルターが相対的に細くなり coverage が落ちる
    expect(Math.abs(covHighScaled - covLow)).toBeLessThan(0.03);
    expect(covHighScaled).toBeGreaterThan(covHighRaw + 0.02);

    // fxgraph set canvas.refSize の設定と解除、info への表示
    const setRes = runCli("set", highRawFile, "canvas.refSize=256x144");
    expect(setRes.status, setRes.stdout + setRes.stderr).toBe(0);
    expect(JSON.parse(readFileSync(highRawFile, "utf8")).canvas.refSize).toEqual([256, 144]);
    const infoJson = JSON.parse(runCli("info", highRawFile, "--json").stdout) as { canvas: { refSize?: [number, number] } };
    expect(infoJson.canvas.refSize).toEqual([256, 144]);
    const unsetRes = runCli("set", highRawFile, "canvas.refSize=none");
    expect(unsetRes.status, unsetRes.stdout + unsetRes.stderr).toBe(0);
    expect(JSON.parse(readFileSync(highRawFile, "utf8")).canvas.refSize).toBeUndefined();

    // 大半径 outline（JFA+1: widthPx=16 @4x = 64px）＆ morphology（Minkowski 多段: radiusPx=8 @3x = 24px）が細線欠損なく連続描画される
    const thinOutlineFile = join(work, "thin-outline.fx.json");
    writeFileSync(
      thinOutlineFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [256, 256], refSize: [64, 64], frames: 1 },
        nodes: {
          line: { type: "shape.line", start: [0.25, 0.5], end: [0.75, 0.5], width: 0.005, softness: 0 },
          ol: { type: "filter.outline", in: "line", widthPx: 10, color: "#ff4488", shape: "round" },
          out: { type: "output.spritesheet", in: "ol" },
        },
      }),
    );
    const outOl = join(work, "out-outline");
    expect(runCli("render", thinOutlineFile, "--out", outOl).status).toBe(0);
    const olPng = decodePng(readFileSync(join(outOl, "thin-outline.sheet.png")));
    // 中央 x=128 の上方向 1..38px（40px 輪郭内）の全連続行が不透明（奇数行抜けのブラインド縞がない）
    for (let dy = 1; dy <= 35; dy++) {
      const a = olPng.data[((128 - dy) * olPng.width + 128) * 4 + 3]!;
      expect(a, `outline dy=${dy}`).toBeGreaterThan(200);
    }

    const thinMorphFile = join(work, "thin-morph.fx.json");
    writeFileSync(
      thinMorphFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [192, 192], refSize: [64, 64], frames: 1 },
        nodes: {
          dot: { type: "shape.circle", center: [0.5, 0.5], radius: 0.012, softness: 0 },
          dil: { type: "filter.morphology", in: "dot", mode: "dilate", radiusPx: 8, shape: "circle" },
          out: { type: "output.spritesheet", in: "dil" },
        },
      }),
    );
    const outMorph = join(work, "out-morph");
    expect(runCli("render", thinMorphFile, "--out", outMorph).status).toBe(0);
    const mPng = decodePng(readFileSync(join(outMorph, "thin-morph.sheet.png")));
    // 半径 24px 膨張の内側（dx=0..20）が途切れず連続不透明（ドット飛びなし）
    for (let dx = 0; dx <= 20; dx++) {
      const a = mPng.data[(96 * mPng.width + (96 + dx)) * 4 + 3]!;
      expect(a, `morph dx=${dx}`).toBeGreaterThan(200);
    }
  });
});

describe("Wave 21 High-2 & High-3: render --out-dir と preview --all-variants / --bg / --ref", () => {
  it("render --all-variants --out-dir と複数ファイル --out-dir が指定ベースディレクトリへ書き出し、--out 併用を拒否する", () => {
    const work = join(temp, "outdir");
    mkdirSync(work, { recursive: true });
    const g1 = join(work, "card_reveal.fx.json");
    const g2 = join(work, "spark_mini.fx.json");
    writeFileSync(
      g1,
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4, fps: 12, loop: false },
          params: { color: { type: "color", value: "#55ccff" } },
          variants: {
            holo: { color: "#cc88ff" },
            top: { color: "#ffd866" },
          },
          nodes: {
            c: { type: "shape.ring", radius: { from: 0.1, to: 0.35 }, width: 0.05 },
            f: { type: "color.fill", in: "c", color: "$color" },
            out: { type: "output.spritesheet", in: "f" },
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      g2,
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4, fps: 12, loop: false },
          nodes: {
            c: { type: "shape.circle", radius: 0.25 },
            out: { type: "output.spritesheet", in: "c" },
          },
        },
        null,
        2,
      ),
    );

    const outBase = join(work, "custom-dist");
    const rAll = runCli("render", g1, "--all-variants", "--out-dir", outBase);
    expect(rAll.status, rAll.stdout + rAll.stderr).toBe(0);
    expect(existsSync(join(outBase, "card_reveal", "card_reveal.sheet.png"))).toBe(true);
    expect(existsSync(join(outBase, "card_reveal-holo", "card_reveal-holo.sheet.png"))).toBe(true);
    expect(existsSync(join(outBase, "card_reveal-top", "card_reveal-top.sheet.png"))).toBe(true);

    const outMulti = join(work, "multi-dist");
    const rMulti = runCli("render", g1, g2, "--out-dir", outMulti);
    expect(rMulti.status, rMulti.stdout + rMulti.stderr).toBe(0);
    expect(existsSync(join(outMulti, "card_reveal", "card_reveal.sheet.png"))).toBe(true);
    expect(existsSync(join(outMulti, "spark_mini", "spark_mini.sheet.png"))).toBe(true);

    // --out と --out-dir の併用エラー
    const conflict = runCli("render", g1, "--out", join(work, "a"), "--out-dir", join(work, "b"));
    expect(conflict.status).toBe(1);
    expect(conflict.stderr).toContain("E_ARGS");

    // 複数ジョブで --out を渡したときのヒントに --out-dir が出る
    const hintErr = runCli("render", g1, "--all-variants", "--out", join(work, "bad"));
    expect(hintErr.status).toBe(1);
    expect(hintErr.stderr).toContain("--out-dir");

    // 空文字 --out-dir や --ref-grid 単体指定は E_ARGS で拒否
    expect(runCli("render", g1, "--out-dir", "").status).toBe(1);
    expect(runCli("preview", g1, "--ref-grid", "2x2").status).toBe(1);

    // High-3: preview --interactive --all-variants --bg '#fafbfd' --ref silhouette + 同名別ディレクトリでも groupId 分離
    const dirA = join(work, "dirA");
    const dirB = join(work, "dirB");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const sameA = join(dirA, "dup.fx.json");
    const sameB = join(dirB, "dup.fx.json");
    writeFileSync(sameA, readFileSync(g2));
    writeFileSync(sameB, readFileSync(g2));
    const dupPreview = join(work, "dup-preview.html");
    expect(runCli("preview", sameA, sameB, "--out", dupPreview).status).toBe(0);
    const dupHtml = readFileSync(dupPreview, "utf8");
    expect(dupHtml).toContain('"groupId":0');
    expect(dupHtml).toContain('"groupId":1');
    const previewHtml = join(work, "preview.html");
    const rPrev = runCli("preview", g1, "--interactive", "--all-variants", "--bg", "#fafbfd", "--ref", "silhouette", "--out", previewHtml);
    expect(rPrev.status, rPrev.stdout + rPrev.stderr).toBe(0);
    const html = readFileSync(previewHtml, "utf8");
    expect(html).toContain("--custom-bg: #fafbfd");
    expect(html).toContain('data-bg="custom"');
    expect(html).toContain('id="bg-color-picker" value="#fafbfd"');
    expect(html).toContain('id="pg-variants"');
    expect(html).toContain('"variantName":"holo"');
    expect(html).toContain('"variantName":"top"');
    expect(html).toContain("const REF_DATA =");
    expect(html).toContain("data:image/png;base64,");
    // 外部 URL ゼロ保証
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe("Wave 21 Medium-1 / Medium-2 / Medium-3 / Low-1: score profile・WebP 品質・エイリアス/int式・背景合成", () => {
  it("score --profile ui-glass / light-bg と compare --profile が動作し、WebP 品質・モードと background 合成（webp/apng）が機能する", () => {
    const work = join(temp, "media");
    mkdirSync(work, { recursive: true });

    // 1. 透明ガラス風グラフ + blend("max") + int 定数式 "$seed + 13"
    const glassA = join(work, "glass-max.fx.json");
    const glassB = join(work, "glass-lighten.fx.json");
    const makeGlass = (mode: string) => ({
      version: 1,
      canvas: { size: [96, 96], frames: 6, fps: 12, loop: false },
      params: {
        seed: { type: "int", value: 7, min: 0, max: 99 },
        color: { type: "color", value: "#55aaff" },
      },
      nodes: {
        ring: { type: "shape.ring", radius: { from: 0.14, to: 0.34, ease: "outCubic" }, width: 0.04, softness: 0.015 },
        ringCol: { type: "color.fill", in: "ring", color: "alpha($color, 0.42)" },
        noise: { type: "pattern.caustics", scale: 4, phase: "t", contrast: 3.5, seed: "$seed + 13" },
        mask: { type: "shape.circle", radius: 0.3, softness: 0.08 },
        clipped: { type: "composite.mask", in: "noise", mask: "mask" },
        tinted: { type: "color.ramp", in: "clipped", stops: [[0, "#00000000"], [0.5, "alpha($color, 0.35)"], [1, "alpha(lighten($color, 0.3), 0.6)"]] },
        merged: { type: "composite.blend", a: "ringCol", b: "tinted", mode },
        fade: { type: "color.opacity", in: "merged", opacity: { keys: [[0, 0], [0.25, 0.9], [0.75, 0.6], [1, 0]] } },
        out: { type: "output.spritesheet", in: "fade", webp: true, webpQuality: 78, webpMode: "lossy" },
      },
    });
    writeFileSync(glassA, JSON.stringify(makeGlass("max"), null, 2));
    writeFileSync(glassB, JSON.stringify(makeGlass("lighten"), null, 2));

    const outA = join(work, "out-max");
    const outB = join(work, "out-lighten");
    const outReseed = join(work, "out-reseed");
    expect(runCli("render", glassA, "--out", outA).status).toBe(0);
    expect(runCli("render", glassB, "--out", outB).status).toBe(0);
    expect(runCli("render", glassA, "--set", "seed=21", "--out", outReseed).status).toBe(0);

    // composite.blend("max") と "lighten" がバイト単位で完全一致
    expect(Buffer.compare(readFileSync(join(outA, "glass-max.sheet.png")), readFileSync(join(outB, "glass-lighten.sheet.png")))).toBe(0);
    // $seed を変えると "$seed + 13" が連動して別パターンになる（--set 時は .set.contact.png が出力される）
    expect(Buffer.compare(readFileSync(join(outA, "glass-max.contact.png")), readFileSync(join(outReseed, "glass-max.set.contact.png")))).not.toBe(0);

    // Medium-1: score --profile ui-glass / light-bg / default
    const sDef = JSON.parse(runCli("score", glassA, "--profile", "default", "--json").stdout) as { profile: string; files: { breakdown: { contrast: number } }[] };
    const sGlass = JSON.parse(runCli("score", glassA, "--profile", "ui-glass", "--json").stdout) as { profile: string; files: { breakdown: { contrast: number } }[] };
    const sLight = JSON.parse(runCli("score", glassA, "--profile", "light-bg", "--json").stdout) as { profile: string; files: { breakdown: { contrast: number } }[] };
    expect(sDef.profile).toBe("default");
    expect(sGlass.profile).toBe("ui-glass");
    expect(sLight.profile).toBe("light-bg");
    expect(sGlass.files[0]!.breakdown.contrast).toBeGreaterThanOrEqual(sDef.files[0]!.breakdown.contrast);

    const cmpOut = join(work, "cmp");
    const cmpRes = runCli("compare", glassA, glassB, "--profile", "ui-glass", "--out", cmpOut, "--json");
    expect(cmpRes.status, cmpRes.stdout + cmpRes.stderr).toBe(0);
    const cmpJson = JSON.parse(cmpRes.stdout) as { profile: string };
    expect(cmpJson.profile).toBe("ui-glass");

    // Medium-2: WebP 品質・モード（lossy q=50 < lossless、near-lossless も有効な RIFF WEBP）
    const outLossy = join(work, "webp-lossy");
    const outNear = join(work, "webp-near");
    const outLossless = join(work, "webp-lossless");
    expect(runCli("render", glassA, "--webp-quality", "50", "--webp-mode", "lossy", "--out", outLossy).status).toBe(0);
    expect(runCli("render", glassA, "--webp-mode", "near-lossless", "--out", outNear).status).toBe(0);
    expect(runCli("render", glassA, "--webp-mode", "lossless", "--out", outLossless).status).toBe(0);

    const bufLossy = readFileSync(join(outLossy, "glass-max.sheet.webp"));
    const bufNear = readFileSync(join(outNear, "glass-max.sheet.webp"));
    const bufLossless = readFileSync(join(outLossless, "glass-max.sheet.webp"));
    expect(isRiffWebp(bufLossy)).toBe(true);
    expect(isRiffWebp(bufNear)).toBe(true);
    expect(isRiffWebp(bufLossless)).toBe(true);
    expect(bufLossy.byteLength).toBeLessThan(bufLossless.byteLength);

    // --variant で enum エイリアス（mode=max）を渡せる
    const varEnumFile = join(work, "var-enum.fx.json");
    writeFileSync(
      varEnumFile,
      JSON.stringify({
        version: 1,
        canvas: { size: [64, 64], frames: 2 },
        params: { m: { type: "enum", value: "normal", options: ["normal", "max"] } },
        nodes: {
          a: { type: "shape.circle", radius: 0.2 },
          b: { type: "shape.ring", radius: 0.3 },
          mix: { type: "composite.blend", a: "a", b: "b", mode: "$m" },
          out: { type: "output.spritesheet", in: "mix" },
        },
      }),
    );
    const varEnumHtml = join(work, "var-enum.html");
    const varEnumRes = runCli("preview", varEnumFile, "--variant", "maxMode:m=max", "--out", varEnumHtml);
    expect(varEnumRes.status, varEnumRes.stdout + varEnumRes.stderr).toBe(0);

    // build の fxgraph.config.json で不正な webpMode / webpQuality は E_ARGS で拒否される
    const badCfg = join(work, "bad.config.json");
    writeFileSync(
      badCfg,
      JSON.stringify({
        version: 1,
        targets: [{ name: "t", kind: "export", inputs: [glassA], out: join(work, "bad-out"), format: "sheet", webp: true, webpMode: "losless" }],
      }),
    );
    const badBuildRes = runCli("build", badCfg);
    expect(badBuildRes.status).toBe(1);
    expect(badBuildRes.stderr).toContain("E_ARGS");

    // near-lossless は低品質でもアルファ値を劣化させず保持し、#ff000001 背景は 0 に切り捨てない
    const lowAlphaPx = new Uint8Array([10, 23, 45, 1, 100, 150, 200, 33]);
    const prepNear = prepareWebpEncode(lowAlphaPx, 50, "near-lossless");
    expect(prepNear.rgba[3]).toBe(1);
    expect(prepNear.rgba[7]).toBe(33);
    const faintBg = flattenFrameOnBackground(new Uint8Array([0, 0, 0, 0]), [1 / 255, 0, 0, 1 / 255]);
    expect(faintBg[3]).toBe(1);

    // lossless WebP の軽量化ガイドは --webp-mode lossy への切替を案内する
    const losslessGuide = formatByteReductionGuide({
      label: "hd.sheet.webp",
      bytes: 900 * 1024,
      webpQuality: 95,
      webpMode: "lossless",
      trimmed: true,
      deduped: true,
      isPack: true,
    });
    expect(losslessGuide).toContain("--webp-mode lossy");

    // 自動バイト削減ガイド: 256 KB 以上の大サイズ WebP で trim / webpQuality / maxrects 推奨を出す
    const smallGuide = formatByteReductionGuide({ label: "mini.sheet.webp", bytes: 120 * 1024, webpQuality: 85, webpMode: "lossy", trimmed: false, trimSavingsPercent: 40 });
    expect(smallGuide).toBeNull();
    const bigGuide = formatByteReductionGuide({
      label: "hd.sheet.webp",
      bytes: 900 * 1024,
      webpQuality: 95,
      webpMode: "lossy",
      trimmed: false,
      trimSavingsPercent: 45,
      deduped: false,
      isPack: true,
    });
    expect(bigGuide).toContain("--trim");
    expect(bigGuide).toContain("--webp-quality");
    expect(bigGuide).toContain("--dedupe");
    // ほぼ透明なフレームのトリム削減率推定
    const sparse = new Uint8Array(64 * 64 * 4);
    for (let y = 28; y < 36; y++) {
      for (let x = 28; x < 36; x++) {
        sparse[(y * 64 + x) * 4 + 3] = 255;
      }
    }
    expect(estimateTrimSavingsPercent([sparse], 64, 64)).toBeGreaterThan(80);

    // Low-1: output.webp / output.apng の background 合成オプション
    const bgGraph = join(work, "bg-preview.fx.json");
    const transGraph = join(work, "trans-preview.fx.json");
    const makeMedia = (background?: string) => ({
      version: 1,
      canvas: { size: [64, 64], frames: 4, fps: 12, loop: false },
      nodes: {
        c: { type: "shape.circle", radius: 0.2 },
        col: { type: "color.fill", in: "c", color: "#55aaff88" },
        outApng: { type: "output.apng", in: "col", ...(background ? { background } : {}) },
        outWebp: { type: "output.webp", in: "col", webpQuality: 85, ...(background ? { background } : {}) },
      },
    });
    writeFileSync(bgGraph, JSON.stringify(makeMedia("#fafbfd"), null, 2));
    writeFileSync(transGraph, JSON.stringify(makeMedia(), null, 2));

    const outBg = join(work, "out-bg");
    const outTrans = join(work, "out-trans");
    expect(runCli("render", bgGraph, "--out", outBg).status).toBe(0);
    expect(runCli("render", transGraph, "--out", outTrans).status).toBe(0);

    const apngBg = decodeApng(readFileSync(join(outBg, "bg-preview.apng")));
    const apngTrans = decodeApng(readFileSync(join(outTrans, "trans-preview.apng")));
    // 左上隅 (0, 0) は background ありなら不透明 #fafbfd (250, 251, 253, 255)、なしなら透明 alpha=0
    expect(Array.from(apngBg.frames[0]!.subarray(0, 4))).toEqual([250, 251, 253, 255]);
    expect(apngTrans.frames[0]![3]).toBe(0);

    const webpBg = readFileSync(join(outBg, "bg-preview.webp"));
    const webpTrans = readFileSync(join(outTrans, "trans-preview.webp"));
    expect(isRiffWebp(webpBg)).toBe(true);
    expect(isRiffWebp(webpTrans)).toBe(true);
    expect(Buffer.compare(webpBg, webpTrans)).not.toBe(0);
  });
});

describe("Wave 21 Low-2: part extract（--nodes / --auto）と共通 UI 透明プリズム部品 3 種（計 23 種）", () => {
  it("part extract --auto --write で L_HIGH_NODE_COUNT グラフを安全に部品化し、抽出前後で描画結果がバイト一致する", () => {
    const work = join(temp, "extract");
    mkdirSync(work, { recursive: true });
    const nodes: Record<string, Record<string, unknown>> = {};
    const branches: string[] = [];
    for (let i = 0; i < 8; i++) {
      const s = `g${i}_ring`;
      const f = `g${i}_fill`;
      const gl = `g${i}_glow`;
      const op = `g${i}_op`;
      nodes[s] = { type: "shape.ring", radius: 0.1 + i * 0.03, width: 0.02 };
      nodes[f] = { type: "color.fill", in: s, color: "#66ccff" };
      nodes[gl] = { type: "filter.glow", in: f, radiusPx: 3 };
      nodes[op] = { type: "color.opacity", in: gl, opacity: 0.35 };
      branches.push(op);
    }
    let acc = branches[0]!;
    for (let i = 1; i < branches.length; i++) {
      const id = `mix_${i}`;
      nodes[id] = { type: "composite.blend", a: acc, b: branches[i]!, mode: "max" };
      acc = id;
    }
    nodes.out = { type: "output.spritesheet", in: acc };

    const graphFile = join(work, "big.fx.json");
    writeFileSync(graphFile, JSON.stringify({ version: 1, canvas: { size: [64, 64], frames: 4, fps: 12, loop: false }, nodes }, null, 2));

    // 抽出前を描画
    const beforeOut = join(work, "before");
    expect(runCli("render", graphFile, "--out", beforeOut).status).toBe(0);

    // lint で L_HIGH_NODE_COUNT が出る
    const lintBefore = JSON.parse(runCli("lint", graphFile, "--json").stdout) as { files: { issues: { code: string; hint?: string }[] }[] };
    const highBefore = lintBefore.files[0]?.issues.find((i) => i.code === "L_HIGH_NODE_COUNT");
    expect(highBefore).toBeDefined();
    expect(highBefore?.hint).toContain("fxgraph part extract");

    // 1. --nodes によるドライラン（重複 ID があっても正規化して正しい件数で報告・ファイル非破壊）
    const dryRes = runCli("part", "extract", graphFile, "ringLayer0", "--nodes", "g0_ring,g0_ring,g0_fill,g0_glow,g0_op", "--json");
    expect(dryRes.status, dryRes.stdout + dryRes.stderr).toBe(0);
    const dryJson = JSON.parse(dryRes.stdout) as { written: boolean; partName: string; extractedNodes: string[] };
    expect(dryJson.written).toBe(false);
    expect(dryJson.partName).toBe("ringLayer0");
    expect(dryJson.extractedNodes).toHaveLength(4);

    // 2. --auto --write で自動抽出（外部入力 0〜1 個のクリーンな 4 ノード枝を選ぶ）
    const autoRes = runCli("part", "extract", graphFile, "--auto", "--write", "--json");
    expect(autoRes.status, autoRes.stdout + autoRes.stderr).toBe(0);
    const autoJson = JSON.parse(autoRes.stdout) as {
      written: boolean;
      partName: string;
      topLevelNodesBefore: number;
      topLevelNodesAfter: number;
      extractedNodes: string[];
      inputs: unknown[];
    };
    expect(autoJson.written).toBe(true);
    expect(autoJson.extractedNodes.length).toBeGreaterThanOrEqual(4);
    expect(autoJson.extractedNodes.length).toBeLessThanOrEqual(10);
    expect(autoJson.inputs.length).toBe(0);
    expect(autoJson.topLevelNodesAfter).toBeLessThan(autoJson.topLevelNodesBefore);
    expect(runCli("validate", graphFile).status).toBe(0);

    // 抽出後も描画結果がバイト単位で完全一致する
    const afterOut = join(work, "after");
    expect(runCli("render", graphFile, "--out", afterOut).status).toBe(0);
    expect(Buffer.compare(readFileSync(join(beforeOut, "big.sheet.png")), readFileSync(join(afterOut, "big.sheet.png")))).toBe(0);

    // 3. common.fx.json に計 23 部品（glassHalo / hexBokehParticles / prismCaustics 含む）が収録され検証通過する
    expect(runCli("validate", "skills/fxgraph/parts/common.fx.json").status).toBe(0);
    const commonParts = JSON.parse(runCli("part", "list", "skills/fxgraph/parts/common.fx.json", "--json").stdout) as { name: string }[];
    expect(commonParts).toHaveLength(23);
    for (const name of ["glassHalo", "hexBokehParticles", "prismCaustics"]) {
      expect(commonParts.some((p) => p.name === name), name).toBe(true);
    }
  });
});
