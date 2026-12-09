// Wave 20 統合テスト（Nano Banana 3 連携 & charagraph 配色同期）:
// - image.atlas ノード（sheet モード多モチーフ粒子 + tile モード + defringe + emissiveThreshold）の描画＆決定性
// - fxgraph recolor --from-chara <hero.chara.json>（charagraph パレット自動抽出＆CST 転写）
// - fxgraph draft --from-ref <static.png>（静止コンセプト PNG 自動 16 コマ化・--embed-image・--sprite-grid・--from-chara）

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave20-"));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

describe("Wave 20: image.atlas・recolor --from-chara・draft --embed-image/--sprite-grid", () => {
  it("image.atlas（examples/painterly-atlas.fx.json）が検証・WebGL2 描画（emissive 含む）・2回実行バイト一致で動作する", () => {
    const val = runCli("validate", "examples/painterly-atlas.fx.json");
    expect(val.status, val.stdout + val.stderr).toBe(0);

    const outA = join(temp, "atlas-a");
    const outB = join(temp, "atlas-b");
    const rA = runCli("render", "examples/painterly-atlas.fx.json", "--out", outA);
    const rB = runCli("render", "examples/painterly-atlas.fx.json", "--out", outB);
    expect(rA.status, rA.stdout + rA.stderr).toBe(0);
    expect(rB.status, rB.stdout + rB.stderr).toBe(0);

    const sheetA = readFileSync(join(outA, "painterly-atlas.sheet.png"));
    const sheetB = readFileSync(join(outB, "painterly-atlas.sheet.png"));
    expect(sheetA.byteLength).toBeGreaterThan(2000);
    expect(Buffer.compare(sheetA, sheetB)).toBe(0);
    expect(existsSync(join(outA, "painterly-atlas-emissive.sheet.png"))).toBe(true);
    expect(existsSync(join(outA, "painterly-atlas.contact.png"))).toBe(true);
    expect(existsSync(join(outA, "painterly-atlas.contact.light.png"))).toBe(true);
  });

  it("recolor --from-chara が charagraph の params / animeRamp パレットを抽出して安全に色替えする", () => {
    const charaFile = join(temp, "astra.chara.json");
    writeFileSync(
      charaFile,
      JSON.stringify(
        {
          version: 1,
          params: {
            hairColor: { type: "color", value: "#a794dc" },
            outfitColor: { type: "color", value: "#2c325e" },
            eyeColor: { type: "color", value: "#34d8c8" },
          },
          palette: {
            skin: "animeRamp(#ffe9d7)",
            hair: "animeRamp($hairColor)",
            outfit: "animeRamp($outfitColor)",
            eye: "animeRamp($eyeColor)",
          },
        },
        null,
        2,
      ),
    );

    const recoloredOut = join(temp, "astra-rune.fx.json");
    const res = runCli(
      "recolor",
      "examples/emissive-shader.fx.json",
      "--from-chara",
      charaFile,
      "--out",
      recoloredOut,
      "--json",
    );
    expect(res.status, res.stdout + res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as { palette: string; changes: { target: string; after: string }[]; savedTo: string };
    expect(parsed.palette).toBe("chara:astra.chara.json");
    expect(parsed.changes.length).toBeGreaterThanOrEqual(2);
    expect(existsSync(recoloredOut)).toBe(true);
    expect(runCli("validate", recoloredOut).status).toBe(0);
  });

  it("draft --from-ref（静止 PNG・--embed-image・--sprite-grid 4x2・--from-chara）が検証＆描画可能な .fx.json を生成する", () => {
    const charaFile = join(temp, "hero.chara.json");
    writeFileSync(
      charaFile,
      JSON.stringify({
        version: 1,
        params: { hairColor: "#7a68e8", accentColor: "#3ee8d5" },
        palette: { hair: "animeRamp($hairColor)", accent: "animeRamp($accentColor)" },
      }),
    );

    // 1. 静止 PNG からプロシージャルたたき台（frames=16 へ自動補完＋charagraph 配色転写）
    const procOut = join(temp, "static-draft.fx.json");
    const rProc = runCli(
      "draft",
      procOut,
      "--from-ref",
      "examples/assets/slime.png",
      "--from-chara",
      charaFile,
      "--json",
    );
    expect(rProc.status, rProc.stdout + rProc.stderr).toBe(0);
    const jProc = JSON.parse(rProc.stdout) as { frames: number; charaPalette: string };
    expect(jProc.frames).toBe(16);
    expect(jProc.charaPalette).toBe("chara:hero.chara.json");
    expect(runCli("validate", procOut).status).toBe(0);

    // 2. --embed-image --sprite-grid 4x2 で image.atlas + particle.simulate + emissive グラフ生成＆実描画
    const atlasDir = join(temp, "embedded");
    mkdirSync(atlasDir, { recursive: true });
    const embOut = join(atlasDir, "sparks-draft.fx.json");
    const rEmb = runCli(
      "draft",
      embOut,
      "--from-ref",
      "examples/assets/painterly-sparks.png",
      "--embed-image",
      "--sprite-grid",
      "4x2",
      "--size",
      "96x96",
      "--json",
    );
    expect(rEmb.status, rEmb.stdout + rEmb.stderr).toBe(0);
    const jEmb = JSON.parse(rEmb.stdout) as { embedImage: boolean; spriteGrid: [number, number] };
    expect(jEmb.embedImage).toBe(true);
    expect(jEmb.spriteGrid).toEqual([4, 2]);
    expect(runCli("validate", embOut).status).toBe(0);

    const embRender = runCli("render", embOut, "--out", join(temp, "emb-render"));
    expect(embRender.status, embRender.stdout + embRender.stderr).toBe(0);
    expect(existsSync(join(temp, "emb-render", "sparks-draft-emissive.sheet.png"))).toBe(true);

    // 3. 単一静止コンセプト PNG + --embed-image（image.atlas mode=tile + emissive）
    const singleOut = join(atlasDir, "concept-draft.fx.json");
    const rSingle = runCli(
      "draft",
      singleOut,
      "--from-ref",
      "examples/assets/slime.png",
      "--embed-image",
      "--size",
      "96x96",
      "--json",
    );
    expect(rSingle.status, rSingle.stdout + rSingle.stderr).toBe(0);
    expect(runCli("validate", singleOut).status).toBe(0);
    const singleRender = runCli("render", singleOut, "--out", join(temp, "single-render"));
    expect(singleRender.status, singleRender.stdout + singleRender.stderr).toBe(0);
    expect(existsSync(join(temp, "single-render", "concept-draft-emissive.sheet.png"))).toBe(true);
  });
});
