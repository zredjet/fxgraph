// ゲームへ渡す形式（SPEC 14.6）。ファイルの内容を作る関数を、ブラウザなしで確認する。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sheetCell, sheetLayout } from "@fxgraph/core";
import { afterAll, describe, expect, it } from "vitest";
import { evaluateBudget, parseBudgetText } from "../src/budget";
import { defaultCodegenFileName, generateCatalogCode, generateCsCatalog, generateGdCatalog, generateTsCatalog, parseCodegen } from "../src/codegen";
import { parseVariants } from "../src/variants";
import {
  asepriteJson,
  exportFiles,
  findGodotProject,
  frameNames,
  godotAdditiveMaterial,
  godotSpriteFrames,
  hitboxesJson,
  manifestEntry,
  manifestJson,
  packedAsepriteJson,
  packedExportFiles,
  packedGodotSpriteFrames,
  packedHitboxesJson,
  packedSheetJson,
  packedTexturePackerJson,
  packedUnityMetaJson,
  packedUnityTpsheet,
  sheetJson,
  texturePackerJson,
  unityMetaJson,
  unityTpsheet,
  type ExportSheet,
  type PackedAtlas,
} from "../src/export";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-export-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** 48×64 を 2 倍にしたコマを、3 列に 5 つ並べたシート。フレームの間に 1px、外周に 2px。 */
function sample(overrides: Partial<ExportSheet> = {}): ExportSheet {
  const layout = sheetLayout(5, 48, 64, { columns: 3, padding: 1, margin: 2, scale: 2 });
  return {
    name: "pixel-fire",
    png: new Uint8Array([1, 2, 3]),
    width: layout.width,
    height: layout.height,
    rects: Array.from({ length: 5 }, (_, index): [number, number, number, number] => [...sheetCell(layout, index), layout.cellWidth, layout.cellHeight]),
    layout,
    premultiplied: false,
    fps: 10,
    loop: true,
    ...overrides,
  };
}

describe("フレームの名前", () => {
  it("<name>_00 から、2 桁で並ぶ。100 枚を超えると 3 桁", () => {
    expect(frameNames("hit", 3)).toEqual(["hit_00", "hit_01", "hit_02"]);
    expect(frameNames("hit", 100)[99]).toBe("hit_99");
    expect(frameNames("hit", 101)[0]).toBe("hit_000");
    expect(frameNames("hit", 101)[100]).toBe("hit_100");
  });
});

interface Atlas {
  frames: Record<
    string,
    { frame: { x: number; y: number; w: number; h: number }; rotated: boolean; trimmed: boolean; spriteSourceSize: { x: number; y: number; w: number; h: number }; sourceSize: { w: number; h: number }; anchor: { x: number; y: number } }
  >;
  animations: Record<string, string[]>;
  meta: { app: string; image: string; format: string; size: { w: number; h: number }; scale: string; fps: number; loop: boolean; premultiplied: boolean };
}

describe("texturepacker（Phaser、PixiJS）", () => {
  const sheet = sample();
  const atlas = JSON.parse(texturePackerJson(sheet, "pixel-fire.png")) as Atlas;

  it("フレームは、シートの順に、名前つきで並ぶ。回さず、切り詰めない。置く位置の基準は、絵の中央", () => {
    expect(Object.keys(atlas.frames)).toEqual(["pixel-fire_00", "pixel-fire_01", "pixel-fire_02", "pixel-fire_03", "pixel-fire_04"]);
    // 2 行目の先頭。外周 2px、コマは 96×128、間に 1px。
    expect(atlas.frames["pixel-fire_03"]).toEqual({
      frame: { x: 2, y: 2 + 128 + 1, w: 96, h: 128 },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: 96, h: 128 },
      sourceSize: { w: 96, h: 128 },
      anchor: { x: 0.5, y: 0.5 },
    });
    expect(atlas.frames["pixel-fire_01"]!.frame).toEqual({ x: 2 + 96 + 1, y: 2, w: 96, h: 128 });
  });

  it("animations に、グラフの名前で、全フレームが順に入る", () => {
    expect(atlas.animations).toEqual({ "pixel-fire": Object.keys(atlas.frames) });
  });

  it("meta に、絵のファイル名、シートの大きさ、fps、loop が入る。scale は、拡大していても 1", () => {
    expect(atlas.meta).toMatchObject({ app: "fxgraph", image: "pixel-fire.png", format: "RGBA8888", size: { w: sheet.width, h: sheet.height }, scale: "1", fps: 10, loop: true, premultiplied: false });
  });

  it("ほかの形式として読まれるキーを、追加しない", () => {
    // Phaser は、最上位の pages、textures を、別の形式の目印として見る。PixiJS は、meta.related_multi_packs の JSON を、読みに行く。
    expect(Object.keys(atlas)).toEqual(["frames", "animations", "meta"]);
    expect(Object.keys(atlas.meta)).not.toContain("related_multi_packs");
  });

  it("フレーム 1 つを 1 行に書く。同じ入力なら、同じ文字列", () => {
    const text = texturePackerJson(sheet, "pixel-fire.png");
    expect(text.split("\n").filter((line) => line.includes('"frame":'))).toHaveLength(5);
    expect(text.endsWith("}\n")).toBe(true);
    expect(texturePackerJson(sample(), "pixel-fire.png")).toBe(text);
  });
});

describe("godot（SpriteFrames）", () => {
  const sheet = sample();
  const text = godotSpriteFrames(sheet, "res://assets/fx/pixel-fire.png");

  it("絵を res:// のパスで参照し、フレームごとに AtlasTexture で切り出す", () => {
    expect(text.startsWith('[gd_resource type="SpriteFrames" format=3]\n')).toBe(true);
    expect(text).toContain('[ext_resource type="Texture2D" path="res://assets/fx/pixel-fire.png" id="1_sheet"]');
    expect(text.match(/\[sub_resource type="AtlasTexture"/g)).toHaveLength(5);
    expect(text).toContain(['[sub_resource type="AtlasTexture" id="AtlasTexture_003"]', 'atlas = ExtResource("1_sheet")', "region = Rect2(2, 131, 96, 128)"].join("\n"));
  });

  it("アニメーションは 1 つ。名前は default。速さは fps、繰り返しは loop", () => {
    expect(text.match(/"name": &"/g)).toHaveLength(1);
    expect(text).toContain('"name": &"default"');
    // loop は、繰り返しの種類の番号（Godot 4.7 の書き方）。1 は繰り返す、0 は 1 回きり。
    expect(text).toContain('"loop": 1,');
    expect(text).toContain('"speed": 10.0');
    expect(text.match(/"texture": SubResource\("AtlasTexture_\d+"\)/g)).toHaveLength(5);
    expect(godotSpriteFrames(sample({ fps: 12.5, loop: false }), "res://a.png")).toContain('"loop": 0,\n"name": &"default",\n"speed": 12.5\n');
  });

  it("リソースの ID は、英数字とアンダースコアだけ。切り出しは、使用箇所より前に書く", () => {
    const ids = [...text.matchAll(/id="([^"]+)"/g)].map((match) => match[1]!);
    expect(ids).toHaveLength(6);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_]+$/);
    expect(text.lastIndexOf("[sub_resource")).toBeLessThan(text.indexOf("[resource]"));
    expect(text.indexOf("[ext_resource")).toBeLessThan(text.indexOf("[sub_resource"));
    expect(text).not.toContain("uid");
  });

  it("同じ入力なら、同じ文字列", () => {
    expect(godotSpriteFrames(sample(), "res://assets/fx/pixel-fire.png")).toBe(text);
  });
});

describe("Godot のプロジェクトを探す", () => {
  const project = join(temp, "game");
  mkdirSync(join(project, "assets", "fx"), { recursive: true });
  writeFileSync(join(project, "project.godot"), "");

  it("project.godot のあるフォルダを、上へ探す。書き出し先を res:// のパスにする", () => {
    expect(findGodotProject(join(project, "assets", "fx"))).toEqual({ root: project, resDir: "res://assets/fx" });
    expect(findGodotProject(project)).toEqual({ root: project, resDir: "res://" });
    // まだないフォルダでもよい。
    expect(findGodotProject(join(project, "new", "fx"))).toEqual({ root: project, resDir: "res://new/fx" });
  });

  it("なければ null", () => {
    mkdirSync(join(temp, "elsewhere"), { recursive: true });
    expect(findGodotProject(join(temp, "elsewhere"))).toBeNull();
  });
});

describe("書き出すファイル", () => {
  const sheet = sample();
  const names = (files: readonly { name: string }[]): string[] => files.map((file) => file.name);

  it("形式ごとに、絵と、取り込み用のファイルの 2 つ。絵は、どの形式でも同じ", () => {
    const plain = exportFiles("sheet", sheet, { source: "pixel-fire.fx.json", resDir: null });
    const atlas = exportFiles("texturepacker", sheet, { source: "pixel-fire.fx.json", resDir: null });
    const godot = exportFiles("godot", sheet, { source: "pixel-fire.fx.json", resDir: "res://assets/fx" });
    const aseprite = exportFiles("aseprite", sheet, { source: "pixel-fire.fx.json", resDir: null });
    expect(names(plain)).toEqual(["pixel-fire.sheet.png", "pixel-fire.sheet.json"]);
    expect(names(atlas)).toEqual(["pixel-fire.png", "pixel-fire.json"]);
    expect(names(godot)).toEqual(["pixel-fire.png", "pixel-fire.tres"]);
    expect(names(aseprite)).toEqual(["pixel-fire.png", "pixel-fire.json"]);
    for (const files of [plain, atlas, godot, aseprite]) expect(files[0]!.data).toBe(sheet.png);
    expect(godot[1]!.data).toContain('path="res://assets/fx/pixel-fire.png"');
    expect(exportFiles("godot", sheet, { source: "pixel-fire.fx.json", resDir: "res://" })[1]!.data).toContain('path="res://pixel-fire.png"');
  });
});

describe("aseprite・manifest の書き出し（Wave 8）", () => {
  const sheet = sample({ fps: 24, loop: false, anchor: [0.5, 0.75] });

  it("asepriteJson に duration（ms）・frameTags・slices（anchor pivot）・fxgraph メタが入る", () => {
    const parsed = JSON.parse(asepriteJson(sheet, "pixel-fire.png", "pixel-fire.fx.json")) as {
      frames: Record<string, { duration: number; frame: { x: number; y: number; w: number; h: number } }>;
      meta: {
        image: string;
        frameTags: { name: string; from: number; to: number; direction: string; repeat?: string }[];
        slices: { name: string; keys: { pivot: { x: number; y: number } }[] }[];
        fxgraph: { source: string; fps: number; loop: boolean; anchor: [number, number] };
      };
    };
    expect(Object.keys(parsed.frames)).toHaveLength(5);
    expect(parsed.frames["pixel-fire_00"]!.duration).toBe(42);
    expect(parsed.meta.image).toBe("pixel-fire.png");
    expect(parsed.meta.frameTags).toEqual([{ name: "pixel-fire", from: 0, to: 4, direction: "forward", repeat: "1" }]);
    // cellWidth=96, cellHeight=128, anchor=[0.5, 0.75] -> pivot=(48, 96)
    expect(parsed.meta.slices[0]!.keys[0]!.pivot).toEqual({ x: 48, y: 96 });
    expect(parsed.meta.fxgraph).toMatchObject({ source: "pixel-fire.fx.json", fps: 24, loop: false, anchor: [0.5, 0.75] });

    // loop: true のときは repeat を省略（無限ループ）。
    const looping = JSON.parse(asepriteJson(sample({ loop: true }), "pixel-fire.png", "pixel-fire.fx.json")) as {
      meta: { frameTags: { repeat?: string }[] };
    };
    expect(looping.meta.frameTags[0]!.repeat).toBeUndefined();
  });

  it("manifestJson はアセット名順で決定的な JSON を生成する", () => {
    const sB = sample({ name: "zeta", loop: true });
    const sA = sample({ name: "alpha", loop: false, additive: true });
    const eB = manifestEntry(sB, exportFiles("aseprite", sB, { source: "zeta.fx.json", resDir: null }), "zeta.fx.json", "front");
    const eA = manifestEntry(sA, exportFiles("aseprite", sA, { source: "alpha.fx.json", resDir: null }), "alpha.fx.json");
    const text1 = manifestJson([eB, eA], "aseprite");
    const text2 = manifestJson([eA, eB], "aseprite");
    expect(text1).toBe(text2);
    const parsed = JSON.parse(text1) as { version: number; format: string; count: number; assets: { name: string; layer?: string; additive: boolean }[] };
    expect(parsed.version).toBe(1);
    expect(parsed.format).toBe("aseprite");
    expect(parsed.count).toBe(2);
    expect(parsed.assets.map((a) => a.name)).toEqual(["alpha", "zeta"]);
    expect(parsed.assets[0]!.additive).toBe(true);
    expect(parsed.assets[0]!.layer).toBeUndefined();
    expect(parsed.assets[1]!.layer).toBe("front");
  });
});

describe("anchor・trim・additive の書き出し", () => {
  const layout = sheetLayout(2, 64, 64, { columns: 2, padding: 2, margin: 0, scale: 1 });
  const rich: ExportSheet = {
    name: "pillar",
    png: new Uint8Array([1, 2, 3]),
    width: 72,
    height: 50,
    rects: [
      [0, 0, 30, 50],
      [32, 0, 40, 40],
    ],
    sourceRects: [
      [17, 10, 30, 50],
      [12, 20, 40, 40],
    ],
    layout,
    premultiplied: false,
    trimmed: true,
    additive: true,
    anchor: [0.5, 0.85],
    fps: 24,
    loop: false,
  };

  it("sheet.json に anchor、trimmed、additive、sourceRects が入る", () => {
    const parsed = JSON.parse(sheetJson(rich, "pillar.sheet.png", "pillar.fx.json")) as Record<string, unknown>;
    expect(parsed.anchor).toEqual([0.5, 0.85]);
    expect(parsed.trimmed).toBe(true);
    expect(parsed.additive).toBe(true);
    expect(parsed.sourceRects).toEqual(rich.sourceRects);
  });

  it("texturepacker に anchor、trimmed、spriteSourceSize、meta.additive が反映される", () => {
    const atlas = JSON.parse(texturePackerJson(rich, "pillar.png")) as Atlas & { meta: { additive: boolean } };
    expect(atlas.frames["pillar_00"]).toEqual({
      frame: { x: 0, y: 0, w: 30, h: 50 },
      rotated: false,
      trimmed: true,
      spriteSourceSize: { x: 17, y: 10, w: 30, h: 50 },
      sourceSize: { w: 64, h: 64 },
      anchor: { x: 0.5, y: 0.85 },
    });
    expect(atlas.meta.additive).toBe(true);
  });

  it("godot の AtlasTexture に margin を出力し、resource に anchor / offset / additive のメタデータを出力する", () => {
    const tres = godotSpriteFrames(rich, "res://fx/pillar.png");
    expect(tres).toContain("region = Rect2(0, 0, 30, 50)\nmargin = Rect2(17, 10, 34, 14)");
    expect(tres).toContain("region = Rect2(32, 0, 40, 40)\nmargin = Rect2(12, 20, 24, 24)");
    expect(tres).toContain("metadata/fxgraph_anchor = Vector2(0.5, 0.85)");
    // (0.5 - 0.85) * 64 = -22.4
    expect(tres).toContain("metadata/fxgraph_offset = Vector2(0.0, -22.4)");
    expect(tres).toContain("metadata/fxgraph_additive = true");
  });
});

describe("統合メガアトラス書き出し（Wave 9: fxgraph pack）", () => {
  const atlas: PackedAtlas = {
    name: "vfx",
    png: new Uint8Array([9, 8, 7]),
    width: 256,
    height: 128,
    trimmed: true,
    entries: [
      {
        name: "spark",
        source: "spark.fx.json",
        frameWidth: 64,
        frameHeight: 64,
        fps: 24,
        loop: false,
        anchor: [0.5, 0.5],
        trimmed: true,
        rects: [
          [0, 0, 40, 40],
          [42, 0, 44, 38],
        ],
        sourceRects: [
          [12, 12, 40, 40],
          [10, 14, 44, 38],
        ],
      },
      {
        name: "flame",
        source: "flame.fx.json",
        frameWidth: 48,
        frameHeight: 64,
        fps: 12,
        loop: true,
        anchor: [0.5, 0.75],
        trimmed: true,
        rects: [[90, 0, 32, 48]],
        sourceRects: [[8, 10, 32, 48]],
      },
    ],
  };

  it("packedSheetJson / packedTexturePackerJson / packedAsepriteJson / packedGodotSpriteFrames が複数アニメーションを 1 ファイルへ書き出す", () => {
    const sheet = JSON.parse(packedSheetJson(atlas, "vfx.sheet.png")) as {
      image: string;
      size: number[];
      animations: Record<string, { frames: number; fps: number; loop: boolean; rects: number[][] }>;
    };
    expect(sheet.image).toBe("vfx.sheet.png");
    expect(sheet.size).toEqual([256, 128]);
    expect(Object.keys(sheet.animations)).toEqual(["spark", "flame"]);
    expect(sheet.animations.spark!.frames).toBe(2);
    expect(sheet.animations.flame!.loop).toBe(true);

    const tp = JSON.parse(packedTexturePackerJson(atlas, "vfx.png")) as {
      frames: Record<string, { frame: { x: number; y: number; w: number; h: number }; trimmed: boolean }>;
      animations: Record<string, string[]>;
      meta: { image: string; size: { w: number; h: number } };
    };
    expect(Object.keys(tp.frames)).toEqual(["spark_00", "spark_01", "flame_00"]);
    expect(tp.animations).toEqual({ spark: ["spark_00", "spark_01"], flame: ["flame_00"] });
    expect(tp.frames.spark_00!.trimmed).toBe(true);
    expect(tp.meta.size).toEqual({ w: 256, h: 128 });

    const ase = JSON.parse(packedAsepriteJson(atlas, "vfx.png")) as {
      frames: Record<string, { duration: number }>;
      meta: { frameTags: { name: string; from: number; to: number; repeat?: string }[]; slices: { name: string }[] };
    };
    expect(ase.meta.frameTags).toEqual([
      { name: "spark", from: 0, to: 1, direction: "forward", repeat: "1" },
      { name: "flame", from: 2, to: 2, direction: "forward" },
    ]);
    expect(ase.meta.slices.map((s) => s.name)).toEqual(["spark:anchor", "flame:anchor"]);

    const godot = packedGodotSpriteFrames(atlas, "res://fx/vfx.png");
    expect(godot).toContain('path="res://fx/vfx.png"');
    expect(godot).toContain('"name": &"spark"');
    expect(godot).toContain('"name": &"flame"');
    expect(godot).toContain("margin = Rect2(12, 12, 24, 24)");

    // packedExportFiles は形式に応じた 2 ファイルを返す。
    expect(packedExportFiles("sheet", atlas, { resDir: null }).map((f) => f.name)).toEqual(["vfx.sheet.png", "vfx.sheet.json"]);
    expect(packedExportFiles("texturepacker", atlas, { resDir: null }).map((f) => f.name)).toEqual(["vfx.png", "vfx.json"]);
    expect(packedExportFiles("aseprite", atlas, { resDir: null }).map((f) => f.name)).toEqual(["vfx.png", "vfx.json"]);
    expect(packedExportFiles("godot", atlas, { resDir: "res://fx" }).map((f) => f.name)).toEqual(["vfx.png", "vfx.tres"]);
  });
});

describe("Wave 10: --variant 解析と --codegen（TS / Godot 4）", () => {
  it("parseVariants は複数バリアントと vec2 カンマを正しく分割し、重複や構文誤りを弾く", () => {
    const parsed = parseVariants(["fire:color=#ff5500,center=0.5,0.6,size=1.2", "ice:color=#44ccff"]);
    expect(parsed).toEqual([
      {
        name: "fire",
        overrides: [
          { name: "color", text: "#ff5500", value: "#ff5500" },
          { name: "center", text: "0.5,0.6", value: [0.5, 0.6] },
          { name: "size", text: "1.2", value: 1.2 },
        ],
        raw: "fire:color=#ff5500,center=0.5,0.6,size=1.2",
      },
      {
        name: "ice",
        overrides: [{ name: "color", text: "#44ccff", value: "#44ccff" }],
        raw: "ice:color=#44ccff",
      },
    ]);
    expect(() => parseVariants(["bad"])).toThrow();
    expect(() => parseVariants(["a:x=1", "a:x=2"])).toThrow();
    expect(() => parseVariants(["bad/name:x=1"])).toThrow();
    expect(() => parseVariants(["a:bad"])).toThrow();
  });

  it("generateTsCatalog / generateGdCatalog は決定的にソートされた型付きカタログを生成する", () => {
    expect(parseCodegen("ts")).toBe("ts");
    expect(parseCodegen("gd")).toBe("gd");
    expect(parseCodegen(undefined)).toBeNull();
    expect(() => parseCodegen("csharp")).toThrow();

    const entries = [
      {
        name: "slash-ice",
        source: "slash.fx.json",
        image: "vfx.png",
        data: "vfx.json",
        size: [256, 128] as const,
        frameSize: [128, 128] as const,
        frames: 8,
        fps: 24,
        loop: false,
        anchor: [0.5, 0.75] as const,
        trimmed: true,
        premultiplied: false,
        additive: true,
      },
      {
        name: "burst-fire",
        source: "burst.fx.json",
        image: "vfx.png",
        data: "vfx.json",
        size: [256, 128] as const,
        frameSize: [128, 128] as const,
        frames: 12,
        fps: 20,
        loop: true,
        anchor: [0.5, 0.5] as const,
        trimmed: false,
        premultiplied: true,
        additive: false,
        layer: "front" as const,
      },
    ];

    const tsA = generateTsCatalog(entries, { format: "texturepacker", atlas: "vfx" });
    const tsB = generateCatalogCode("ts", [...entries].reverse(), { format: "texturepacker", atlas: "vfx" });
    expect(tsA).toBe(tsB);
    expect(tsA).toContain('export type FxName = "burst-fire" | "slash-ice";');
    expect(tsA).toContain("export const FX_CATALOG = {");
    expect(tsA).toContain('layer: "front"');
    expect(tsA).toContain("additive: true");
    expect(tsA).toContain("as const satisfies Record<FxName, FxCatalogEntry>;");

    const gdA = generateGdCatalog(entries, { format: "godot", atlas: "vfx", resDir: "res://fx" });
    const gdB = generateCatalogCode("gd", [...entries].reverse(), { format: "godot", atlas: "vfx", resDir: "res://fx" });
    expect(gdA).toBe(gdB);
    expect(gdA).toContain("extends RefCounted");
    expect(gdA).toContain('const FORMAT := "godot"');
    expect(gdA).toContain('const ATLAS := "vfx"');
    expect(gdA).toContain('const BURST_FIRE := "burst-fire"');
    expect(gdA).toContain('"offset": Vector2(0.0, -32.0)');
    expect(gdA).toContain('"resource": "res://fx/vfx.json"');
    expect(gdA).toContain('"layer": "front"');
  });
});

describe("Wave 12: マルチクリップ（clips）の全エンジン形式・コード生成出力", () => {
  it("Godot 4 複数アニメーション・Aseprite frameTags・TexturePacker animations・sheet.json・TS/GD コード生成に反映される", () => {
    const clips = [
      { name: "intro", from: 0, to: 1, loop: false },
      { name: "loop", from: 2, to: 3, loop: true },
      { name: "outro", from: 4, to: 4, loop: false },
    ] as const;
    const sheet = sample({ name: "crystal", clips: [...clips] });

    const sheetMeta = JSON.parse(sheetJson(sheet, "crystal.sheet.png", "crystal.fx.json")) as { clips?: unknown[] };
    expect(sheetMeta.clips).toEqual([...clips]);

    const tp = JSON.parse(texturePackerJson(sheet, "crystal.png")) as { animations: Record<string, string[]> };
    expect(tp.animations.crystal).toHaveLength(5);
    expect(tp.animations.intro).toEqual(["crystal_00", "crystal_01"]);
    expect(tp.animations.loop).toEqual(["crystal_02", "crystal_03"]);
    expect(tp.animations.outro).toEqual(["crystal_04"]);

    const ase = JSON.parse(asepriteJson(sheet, "crystal.png", "crystal")) as {
      meta: { frameTags: { name: string; from: number; to: number; repeat?: string }[] };
    };
    expect(ase.meta.frameTags).toEqual([
      { name: "intro", from: 0, to: 1, direction: "forward", repeat: "1" },
      { name: "loop", from: 2, to: 3, direction: "forward" },
      { name: "outro", from: 4, to: 4, direction: "forward", repeat: "1" },
    ]);

    const godot = godotSpriteFrames(sheet, "res://fx/crystal.png");
    expect(godot).toContain('"name": &"intro"');
    expect(godot).toContain('"name": &"loop"');
    expect(godot).toContain('"name": &"outro"');
    expect(godot).toContain('"loop": 1');
    expect(godot).toContain('"loop": 0');

    const entry = {
      name: "crystal",
      source: "crystal.fx.json",
      image: "crystal.png",
      data: "crystal.tres",
      size: [512, 256] as const,
      frameSize: [128, 128] as const,
      frames: 5,
      fps: 24,
      loop: false,
      anchor: [0.5, 0.5] as const,
      trimmed: false,
      premultiplied: true,
      additive: false,
      clips: [...clips],
    };
    const ts = generateTsCatalog([entry], { format: "texturepacker" });
    expect(ts).toContain('name: "intro"');
    expect(ts).toContain('name: "loop", from: 2, to: 3, loop: true');
    const gd = generateGdCatalog([entry], { format: "godot", resDir: "res://fx" });
    expect(gd).toContain('"clips": [');
    expect(gd).toContain('"name": "loop"');
  });
});

describe("Wave 14: Unity（.tpsheet + .unity.json）と Godot 加算 CanvasItemMaterial 同梱", () => {
  it("unityTpsheet / unityMetaJson / exportFiles('unity') は format 40300 左下原点・ピボット・クリップ/イベントを出力する", () => {
    const sheet = sample({
      name: "slash",
      fps: 24,
      loop: false,
      anchor: [0.5, 0.75],
      additive: true,
      clips: [{ name: "swing", from: 0, to: 2, loop: false }],
      events: [{ frame: 1, name: "hit" }],
    });
    const tpsheet = unityTpsheet(sheet, "slash.png");
    expect(tpsheet).toContain(":format=40300");
    expect(tpsheet).toContain(":texture=slash.png");
    expect(tpsheet).toContain(":size=294x261");
    // フレーム 0 の矩形は [2, 2, 96, 128]、シート高さ 261 なので左下原点 y = 261 - (2 + 128) = 131。
    // anchor [0.5, 0.75] → Unity 下原点ピボット y = 1 - 0.75 = 0.25。
    expect(tpsheet).toContain("slash_00;2;131;96;128;0.5;0.25;0;0;0;0");

    const meta = JSON.parse(unityMetaJson(sheet, "slash.png", "slash.fx.json")) as {
      tpsheet: string;
      fps: number;
      additive: boolean;
      anchor: [number, number];
      frames: string[];
      clips: { name: string }[];
      events: { frame: number; name: string }[];
    };
    expect(meta.tpsheet).toBe("slash.tpsheet");
    expect(meta.fps).toBe(24);
    expect(meta.additive).toBe(true);
    expect(meta.anchor).toEqual([0.5, 0.75]);
    expect(meta.frames).toHaveLength(5);
    expect(meta.clips).toHaveLength(1);
    expect(meta.events).toEqual([{ frame: 1, name: "hit" }]);

    const files = exportFiles("unity", sheet, { source: "slash.fx.json", resDir: null });
    expect(files.map((f) => f.name)).toEqual(["slash.png", "slash.tpsheet", "slash.unity.json"]);
  });

  it("packedUnityTpsheet / packedUnityMetaJson / packedExportFiles('unity') で統合アトラスを書き出せる", () => {
    const atlas: PackedAtlas = {
      name: "vfx",
      png: Buffer.from("png"),
      width: 256,
      height: 128,
      trimmed: false,
      entries: [
        {
          name: "hit",
          source: "hit.fx.json",
          fps: 24,
          loop: false,
          frameWidth: 64,
          frameHeight: 64,
          anchor: [0.5, 0.5],
          trimmed: false,
          rects: [
            [0, 0, 64, 64],
            [64, 0, 64, 64],
          ],
          sourceRects: [
            [0, 0, 64, 64],
            [0, 0, 64, 64],
          ],
          events: [{ frame: 1, name: "impact" }],
        },
      ],
    };
    const tp = packedUnityTpsheet(atlas, "vfx.png");
    expect(tp).toContain(":format=40300");
    expect(tp).toContain("hit_00;0;64;64;64;0.5;0.5;0;0;0;0");
    const meta = JSON.parse(packedUnityMetaJson(atlas, "vfx.png")) as { animations: Record<string, { frames: string[] }> };
    expect(meta.animations.hit?.frames).toEqual(["hit_00", "hit_01"]);
    const files = packedExportFiles("unity", atlas, { resDir: null });
    expect(files.map((f) => f.name)).toEqual(["vfx.png", "vfx.tpsheet", "vfx.unity.json"]);
  });

  it("Godot 4 書き出しで additive: true のとき <name>.additive.tres（CanvasItemMaterial blend_mode = 1）を自動同梱し、manifest の data は SpriteFrames を指す", () => {
    const mat = godotAdditiveMaterial();
    expect(mat).toContain('[gd_resource type="CanvasItemMaterial" format=3]');
    expect(mat).toContain("blend_mode = 1");

    const addSheet = sample({ name: "flare", additive: true });
    const files = exportFiles("godot", addSheet, { source: "flare.fx.json", resDir: "res://fx" });
    expect(files.map((f) => f.name)).toEqual(["flare.png", "flare.tres", "flare.additive.tres"]);
    const entry = manifestEntry(addSheet, files, "flare.fx.json");
    expect(entry.data).toBe("flare.tres");

    // additive: false の場合は .additive.tres を同梱しない。
    const normalSheet = sample({ name: "smoke", additive: false });
    const normalFiles = exportFiles("godot", normalSheet, { source: "smoke.fx.json", resDir: "res://fx" });
    expect(normalFiles.map((f) => f.name)).toEqual(["smoke.png", "smoke.tres"]);
  });
});

describe("Wave 16: ヒットボックス JSON・Unity C# カタログ・バイト予算ガード", () => {
  it("hitboxesJson / exportFiles / generateCsCatalog がヒットボックス・クリップ・イベントを含めて決定的に出力する", () => {
    expect(parseCodegen("cs")).toBe("cs");
    const hitboxes = [
      { frame: 0, empty: true, x: 0, y: 0, w: 0, h: 0, relX: 0, relY: 0, cx: 0, cy: 0, relCx: 0, relCy: 0, coverage: 0, peakLuma: 0 },
      { frame: 1, empty: false, x: 12, y: 10, w: 40, h: 36, relX: -20, relY: -22, cx: 32, cy: 28, relCx: 0, relCy: -4, coverage: 0.35, peakLuma: 0.94 },
    ];
    const s = sample({
      name: "smear-slash",
      hitboxes,
      hitboxThreshold: 0.2,
      events: [{ frame: 1, name: "hit" }],
      clips: [{ name: "slash", from: 0, to: 1, loop: false }],
    });
    const hbText = hitboxesJson(s, "smear-slash.fx.json");
    const hbParsed = JSON.parse(hbText) as { name: string; threshold: number; frames: typeof hitboxes };
    expect(hbParsed.name).toBe("smear-slash");
    expect(hbParsed.threshold).toBe(0.2);
    expect(hbParsed.frames).toHaveLength(2);
    expect(hbParsed.frames[1]!.relX).toBe(-20);

    const files = exportFiles("unity", s, { source: "smear-slash.fx.json", resDir: null });
    expect(files.map((f) => f.name)).toEqual(["smear-slash.png", "smear-slash.tpsheet", "smear-slash.unity.json", "smear-slash.hitboxes.json"]);

    const entry = manifestEntry(s, files, "smear-slash.fx.json");
    expect(entry.hitboxes).toHaveLength(2);

    const cs = generateCsCatalog([entry], { format: "unity" });
    expect(cs).toContain("public static class FxGraphCatalog");
    expect(cs).toContain("public readonly struct FxHitbox");
    expect(cs).toContain('public const string SmearSlash = "smear-slash";');
    expect(cs).toContain("new FxHitbox(1, false, 12, 10, 40, 36, -20f, -22f, 0f, -4f)");
    expect(cs).toContain('new FxEvent(1, "hit")');
    expect(cs).toContain('new FxClip("slash", 0, 1, false)');
    expect(generateCatalogCode("cs", [entry], { format: "unity" })).toBe(cs);
    expect(defaultCodegenFileName("cs")).toBe("FxGraphCatalog.cs");
    expect(defaultCodegenFileName("cs", "combat")).toBe("CombatCatalog.cs");

    const packedHb = packedHitboxesJson({
      name: "combat",
      png: Buffer.from("png"),
      width: 128,
      height: 64,
      trimmed: false,
      entries: [
        {
          name: "slash",
          source: "slash.fx.json",
          fps: 24,
          loop: false,
          frameWidth: 64,
          frameHeight: 64,
          anchor: [0.5, 0.5],
          trimmed: false,
          rects: [[0, 0, 64, 64], [64, 0, 64, 64]],
          sourceRects: [[0, 0, 64, 64], [0, 0, 64, 64]],
          hitboxes,
        },
      ],
    });
    const packedParsed = JSON.parse(packedHb) as { atlas: string; entries: Record<string, { frames: typeof hitboxes }> };
    expect(packedParsed.atlas).toBe("combat");
    expect(packedParsed.entries.slash?.frames[1]!.w).toBe(40);
  });

  it("parseBudgetText / evaluateBudget が max-bytes（B / KB / MB）を厳密に検査する", () => {
    expect(parseBudgetText("max-bytes=4096").maxFileBytes).toBe(4096);
    expect(parseBudgetText("max-bytes=16KB").maxFileBytes).toBe(16 * 1024);
    expect(parseBudgetText("maxBytes=1MB").maxFileBytes).toBe(1024 * 1024);

    const ok = evaluateBudget([{ name: "a", sheetWidth: 64, sheetHeight: 64, fileBytes: 2048 }], { maxFileBytes: 4096 });
    expect(ok.violations).toHaveLength(0);
    const ng = evaluateBudget([{ name: "a", sheetWidth: 64, sheetHeight: 64, fileBytes: 5000 }], { maxFileBytes: 4096 });
    expect(ng.violations).toHaveLength(1);
    expect(ng.violations[0]!.metric).toBe("maxFileBytes");
  });
});
