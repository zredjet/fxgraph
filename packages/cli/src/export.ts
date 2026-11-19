// ゲームへ渡す形式（SPEC 14.6）。スプライトシートの並べ方から、取り込み用のファイルの中身を作る。
// どれも、同じ入力なら、1 バイトも変わらない文字列を返す。時刻や乱数を入れない。

import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { SheetLayout } from "@fxgraph/core";

/** `--format` に書ける名前。 */
export const EXPORT_FORMATS = ["sheet", "texturepacker", "godot"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** 書き出すスプライトシート 1 枚。 */
export interface ExportSheet {
  /** 名前。グラフファイルの名前から、拡張子を除いたもの。 */
  name: string;
  /** シートの PNG。 */
  png: Uint8Array;
  /** シート全体の大きさ（px）。 */
  width: number;
  height: number;
  /** フレームごとの `[x, y, 幅, 高さ]`。フレームの順。 */
  rects: readonly (readonly [number, number, number, number])[];
  layout: SheetLayout;
  premultiplied: boolean;
  fps: number;
  loop: boolean;
}

/** 取り込み用のファイル 1 つ。 */
export interface ExportFile {
  /** ファイルの名前（フォルダを含まない）。 */
  name: string;
  data: Uint8Array | string;
  /** 標準出力の表に出す説明。 */
  note: string;
}

/** `<name>.sheet.json`（SPEC 11 章）。`rects` の 1 フレームを 1 行に書く。 */
export function sheetJson(sheet: ExportSheet, image: string, source: string): string {
  const { layout } = sheet;
  const rects = sheet.rects.map(([x, y, width, height]) => `    [${x}, ${y}, ${width}, ${height}]`);
  const fields = [
    `"image": ${JSON.stringify(image)}`,
    `"source": ${JSON.stringify(source)}`,
    `"size": [${sheet.width}, ${sheet.height}]`,
    `"frameSize": [${layout.cellWidth}, ${layout.cellHeight}]`,
    `"frames": ${sheet.rects.length}`,
    `"columns": ${layout.columns}`,
    `"rows": ${layout.rows}`,
    `"padding": ${layout.padding}`,
    `"margin": ${layout.margin}`,
    `"scale": ${layout.scale}`,
    `"premultiplied": ${sheet.premultiplied}`,
    `"fps": ${sheet.fps}`,
    `"loop": ${sheet.loop}`,
    `"rects": [\n${rects.join(",\n")}\n  ]`,
  ];
  return `{\n${fields.map((field) => `  ${field}`).join(",\n")}\n}\n`;
}

/** フレームの名前。`<name>_00`、`<name>_01`…。番号は 0 から。桁は 2 桁（フレームが 100 枚を超えるなら 3 桁）。 */
export function frameNames(name: string, frames: number): string[] {
  const digits = frames > 100 ? 3 : 2;
  return Array.from({ length: frames }, (_, index) => `${name}_${String(index).padStart(digits, "0")}`);
}

/**
 * Godot のプロジェクトのフォルダ（`project.godot` のあるフォルダ）を、dir から上へ探す。
 * 見つかれば、そのフォルダと、dir を指す `res://` のパス（末尾に `/` を付けない。プロジェクトの直下なら `res://`）を返す。
 */
export function findGodotProject(dir: string): { root: string; resDir: string } | null {
  let current = resolve(dir);
  for (;;) {
    if (existsSync(join(current, "project.godot"))) {
      const inner = relative(current, resolve(dir)).split(sep).filter(Boolean).join("/");
      return { root: current, resDir: `res://${inner}` };
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** 数を、小数点つきで書く（Godot のテキスト形式の、float の書き方）。`24` は `24.0`。 */
function godotFloat(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

/**
 * TexturePacker 互換の JSON（Hash）。Phaser の `load.atlas` と、PixiJS の `Assets.load` が読む（SPEC 14.6）。
 * フレームは、回さず、切り詰めない。置く位置の基準は、絵の中央。フレームの名前は `frameNames`。`animations` に、名前 `<name>` で、全フレームを順に並べる。
 * 最上位に `pages`、`textures`、`meta` に `related_multi_packs` という名前のキーを足さない（Phaser、PixiJS が、別の形式として読む）。
 */
export function texturePackerJson(sheet: ExportSheet, image: string): string {
  const names = frameNames(sheet.name, sheet.rects.length);
  const frames = sheet.rects.map(([x, y, w, h], index) => {
    const fields = [
      `"frame": { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`,
      `"rotated": false`,
      `"trimmed": false`,
      `"spriteSourceSize": { "x": 0, "y": 0, "w": ${w}, "h": ${h} }`,
      `"sourceSize": { "w": ${w}, "h": ${h} }`,
      // 置く位置の基準を、絵の中央にする。書かないと、Phaser は中央、PixiJS は左上になる。
      `"anchor": { "x": 0.5, "y": 0.5 }`,
    ];
    return `    ${JSON.stringify(names[index])}: { ${fields.join(", ")} }`;
  });
  const meta = [
    `"app": "fxgraph"`,
    `"version": "1.0"`,
    `"image": ${JSON.stringify(image)}`,
    `"format": "RGBA8888"`,
    `"size": { "w": ${sheet.width}, "h": ${sheet.height} }`,
    `"scale": "1"`,
    `"fps": ${sheet.fps}`,
    `"loop": ${sheet.loop}`,
    `"premultiplied": ${sheet.premultiplied}`,
  ];
  return [
    "{",
    `  "frames": {\n${frames.join(",\n")}\n  },`,
    `  "animations": {\n    ${JSON.stringify(sheet.name)}: [${names.map((name) => JSON.stringify(name)).join(", ")}]\n  },`,
    `  "meta": {\n${meta.map((field) => `    ${field}`).join(",\n")}\n  }`,
    "}",
    "",
  ].join("\n");
}

/**
 * Godot 4 の `SpriteFrames`（テキスト形式の `.tres`）。`AnimatedSprite2D` の `sprite_frames` に入れると、そのまま再生できる（SPEC 14.6）。
 * フレームは、シートの PNG を `AtlasTexture` で切り出す。アニメーションは 1 つで、名前は `default`。
 * 書き方は、Godot 4.7 が保存する形に合わせる。`load_steps` は書かない（4.6 でなくなった）。`loop` は、繰り返しの種類の番号（0 は 1 回きり、1 は繰り返す）。
 * 4.6 までは true / false で保存していたが、番号でも読める。`uid` は書かない（省ける。乱数になるため）。
 */
export function godotSpriteFrames(sheet: ExportSheet, imagePath: string): string {
  const ids = sheet.rects.map((_, index) => `AtlasTexture_${String(index).padStart(3, "0")}`);
  const subs = sheet.rects.map(([x, y, w, h], index) => [`[sub_resource type="AtlasTexture" id="${ids[index]}"]`, `atlas = ExtResource("1_sheet")`, `region = Rect2(${x}, ${y}, ${w}, ${h})`, ""].join("\n"));
  const frames = ids.map((id) => `{\n"duration": 1.0,\n"texture": SubResource("${id}")\n}`);
  return [
    `[gd_resource type="SpriteFrames" format=3]`,
    "",
    `[ext_resource type="Texture2D" path=${JSON.stringify(imagePath)} id="1_sheet"]`,
    "",
    ...subs,
    "[resource]",
    `animations = [{\n"frames": [${frames.join(", ")}],\n"loop": ${sheet.loop ? 1 : 0},\n"name": &"default",\n"speed": ${godotFloat(sheet.fps)}\n}]`,
    "",
  ].join("\n");
}

/** `--export` で書き出すファイルの一覧（SPEC 14.6）。 */
export function exportFiles(format: ExportFormat, sheet: ExportSheet, options: { source: string; resDir: string | null }): ExportFile[] {
  const { name } = sheet;
  const size = `${sheet.layout.columns} 列 × ${sheet.layout.rows} 行`;
  if (format === "texturepacker") {
    return [
      { name: `${name}.png`, data: sheet.png, note: `ゲーム用（texturepacker）。スプライトシート。${size}` },
      { name: `${name}.json`, data: texturePackerJson(sheet, `${name}.png`), note: `ゲーム用（texturepacker）。Phaser、PixiJS が読む JSON。フレームは ${name}_00…、アニメーションは "${name}"` },
    ];
  }
  if (format === "godot") {
    const resDir = options.resDir ?? "res://";
    const imagePath = `${resDir.endsWith("/") ? resDir : `${resDir}/`}${name}.png`;
    return [
      { name: `${name}.png`, data: sheet.png, note: `ゲーム用（godot）。スプライトシート。${size}` },
      { name: `${name}.tres`, data: godotSpriteFrames(sheet, imagePath), note: `ゲーム用（godot）。SpriteFrames。絵は ${imagePath}、アニメーションは "default"` },
    ];
  }
  return [
    { name: `${name}.sheet.png`, data: sheet.png, note: `ゲーム用（sheet）。スプライトシート。${size}` },
    { name: `${name}.sheet.json`, data: sheetJson(sheet, `${name}.sheet.png`, options.source), note: "ゲーム用（sheet）。シートの並べ方と、各フレームの位置（rects）" },
  ];
}
