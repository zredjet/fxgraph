// ゲームへ渡す形式（SPEC 14.6）。ファイルの中身を作る関数を、ブラウザなしで確かめる。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sheetCell, sheetLayout } from "@fxgraph/core";
import { afterAll, describe, expect, it } from "vitest";
import { exportFiles, findGodotProject, frameNames, godotSpriteFrames, texturePackerJson, type ExportSheet } from "../src/export";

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

  it("ほかの形式として読まれるキーを、足さない", () => {
    // Phaser は、最上位の pages、textures を、別の形式の印として見る。PixiJS は、meta.related_multi_packs の JSON を、読みに行く。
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

  it("リソースの ID は、英数字とアンダースコアだけ。切り出しは、使う所より前に書く", () => {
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
    expect(names(plain)).toEqual(["pixel-fire.sheet.png", "pixel-fire.sheet.json"]);
    expect(names(atlas)).toEqual(["pixel-fire.png", "pixel-fire.json"]);
    expect(names(godot)).toEqual(["pixel-fire.png", "pixel-fire.tres"]);
    for (const files of [plain, atlas, godot]) expect(files[0]!.data).toBe(sheet.png);
    expect(godot[1]!.data).toContain('path="res://assets/fx/pixel-fire.png"');
    expect(exportFiles("godot", sheet, { source: "pixel-fire.fx.json", resDir: "res://" })[1]!.data).toContain('path="res://pixel-fire.png"');
  });
});
