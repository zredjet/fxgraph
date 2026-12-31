// ゲームへ渡す形式（SPEC 14.6）。スプライトシートの並べ方から、取り込み用のファイルの内容を作る。
// どれも、同じ入力なら、1 バイトも変わらない文字列を返す。時刻や乱数を入れない。

import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { generateFlowBlendShader, type FrameHitbox, type SheetLayout } from "@fxgraph/core";

/** `--format` に書ける名前。 */
export const EXPORT_FORMATS = ["sheet", "texturepacker", "godot", "aseprite", "unity"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** フレームイベント（書き出しデータに含める最小形）。 */
export interface ExportEvent {
  readonly frame: number;
  readonly name: string;
}

/** 1 グラフ内のクリップ区間（intro / loop / outro などの書き出し用）。 */
export interface ExportClip {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly loop: boolean;
}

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
  /** 置く位置の基準点（UV、各 0〜1）。省略時は [0.5, 0.5]（中央）。 */
  anchor?: readonly [number, number];
  /** フレームごとの余白を切り詰めているか（trim）。省略時は false。 */
  trimmed?: boolean;
  /** トリミング時の、元のフレーム内での切り出し位置 `[srcX, srcY, 幅, 高さ]`。フレームの順。 */
  sourceRects?: readonly (readonly [number, number, number, number])[];
  /** 加算合成用（黒背景、アルファなし）か。省略時は false。 */
  additive?: boolean;
  /** 重複フレームを共有（dedupe）しているか。省略時は false。 */
  deduped?: boolean;
  /** フレームごとの表示時間倍率。省略時はすべて 1。 */
  frameDurations?: readonly number[];
  /** 名前付きフレームイベント。省略時は空。 */
  events?: readonly ExportEvent[];
  /** クリップ区間（intro / loop / outro 等）。省略時は単一アニメーション。 */
  clips?: readonly ExportClip[];
  /** 同期ペア法線マップシート PNG（rects / sourceRects は png と完全同一）。 */
  normalPng?: Uint8Array;
  /** 同期ペア発光マップシート PNG（2D ライティング／ブルーム用・Wave 19）。 */
  emissivePng?: Uint8Array;
  /** 同期モーションベクター（オプティカルフロー）シート PNG（Wave 18）。 */
  flowPng?: Uint8Array;
  /** フローマップの最大変位（px）。既定 8。 */
  flowMaxDisp?: number;
  /** WebP 形式のシートバイナリ（--webp または output.spritesheet.webp 時）。 */
  webp?: Uint8Array;
  /** フレーム別タイト当たり判定（--hitboxes 時・Wave 16）。 */
  hitboxes?: readonly FrameHitbox[];
  /** ヒットボックス抽出時のアルファしきい値（0〜1）。 */
  hitboxThreshold?: number;
}

/** 取り込み用のファイル 1 つ。 */
export interface ExportFile {
  /** ファイルの名前（フォルダを含まない）。 */
  name: string;
  data: Uint8Array | string;
  /** 標準出力の表に出す説明。 */
  note: string;
}

const DEFAULT_ANCHOR: readonly [number, number] = [0.5, 0.5];

function sheetAnchor(sheet: ExportSheet): readonly [number, number] {
  return sheet.anchor ?? DEFAULT_ANCHOR;
}

function isDefaultAnchor(anchor: readonly [number, number]): boolean {
  return anchor[0] === 0.5 && anchor[1] === 0.5;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** `<name>.sheet.json`（SPEC 11 章）。`rects` の 1 フレームを 1 行に書く。 */
export function sheetJson(sheet: ExportSheet, image: string, source: string, normalImage?: string, emissiveImage?: string): string {
  const { layout } = sheet;
  const anchor = sheetAnchor(sheet);
  const trimmed = sheet.trimmed === true;
  const additive = sheet.additive === true;
  const rects = sheet.rects.map(([x, y, width, height]) => `    [${x}, ${y}, ${width}, ${height}]`);
  const fields = [
    `"image": ${JSON.stringify(image)}`,
    ...(normalImage ? [`"normalImage": ${JSON.stringify(normalImage)}`] : []),
    ...(emissiveImage ? [`"emissiveImage": ${JSON.stringify(emissiveImage)}`] : []),
    `"source": ${JSON.stringify(source)}`,
    `"size": [${sheet.width}, ${sheet.height}]`,
    `"frameSize": [${layout.cellWidth}, ${layout.cellHeight}]`,
    `"anchor": [${anchor[0]}, ${anchor[1]}]`,
    `"frames": ${sheet.rects.length}`,
    `"columns": ${layout.columns}`,
    `"rows": ${layout.rows}`,
    `"padding": ${layout.padding}`,
    `"margin": ${layout.margin}`,
    ...(layout.extrude && layout.extrude > 0 ? [`"extrude": ${layout.extrude}`] : []),
    `"scale": ${layout.scale}`,
    `"premultiplied": ${sheet.premultiplied}`,
    `"additive": ${additive}`,
    `"trimmed": ${trimmed}`,
    ...(sheet.deduped ? [`"deduped": true`] : []),
    `"fps": ${sheet.fps}`,
    ...(sheet.frameDurations && sheet.frameDurations.length > 0 ? [`"frameDurations": [${sheet.frameDurations.join(", ")}]`] : []),
    `"loop": ${sheet.loop}`,
    ...(sheet.events && sheet.events.length > 0
      ? [`"events": [${sheet.events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
      : []),
    ...(sheet.clips && sheet.clips.length > 0
      ? [`"clips": [${sheet.clips.map((c) => `{ "name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop} }`).join(", ")}]`]
      : []),
    `"rects": [\n${rects.join(",\n")}\n  ]`,
  ];
  if (trimmed && sheet.sourceRects) {
    const sourceRects = sheet.sourceRects.map(([x, y, width, height]) => `    [${x}, ${y}, ${width}, ${height}]`);
    fields.push(`"sourceRects": [\n${sourceRects.join(",\n")}\n  ]`);
  }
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
 * フレームは回さない。`trim: true` のときは切り詰めた位置を `spriteSourceSize` に書く。置く位置の基準は `canvas.anchor`（既定は中央）。
 * フレームの名前は `frameNames`。`animations` に、名前 `<name>` で、全フレームを順に並べる。
 * 最上位に `pages`、`textures`、`meta` に `related_multi_packs` という名前のキーを追加しない（Phaser、PixiJS が、別の形式として読む）。
 */
export function texturePackerJson(sheet: ExportSheet, image: string, normalImage?: string, emissiveImage?: string): string {
  const names = frameNames(sheet.name, sheet.rects.length);
  const anchor = sheetAnchor(sheet);
  const trimmed = sheet.trimmed === true;
  const additive = sheet.additive === true;
  const sourceW = sheet.layout.cellWidth;
  const sourceH = sheet.layout.cellHeight;
  const frames = sheet.rects.map(([x, y, w, h], index) => {
    const src = trimmed && sheet.sourceRects?.[index] ? sheet.sourceRects[index]! : ([0, 0, w, h] as const);
    const fields = [
      `"frame": { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`,
      `"rotated": false`,
      `"trimmed": ${trimmed}`,
      `"spriteSourceSize": { "x": ${src[0]}, "y": ${src[1]}, "w": ${src[2]}, "h": ${src[3]} }`,
      `"sourceSize": { "w": ${sourceW}, "h": ${sourceH} }`,
      // 置く位置の基準（既定は絵の中央）。書かないと、Phaser は中央、PixiJS は左上になる。
      `"anchor": { "x": ${anchor[0]}, "y": ${anchor[1]} }`,
    ];
    return `    ${JSON.stringify(names[index])}: { ${fields.join(", ")} }`;
  });
  const meta = [
    `"app": "fxgraph"`,
    `"version": "1.0"`,
    `"image": ${JSON.stringify(image)}`,
    ...(normalImage ? [`"normal_map": ${JSON.stringify(normalImage)}`] : []),
    ...(emissiveImage ? [`"emissive_map": ${JSON.stringify(emissiveImage)}`] : []),
    `"format": "RGBA8888"`,
    `"size": { "w": ${sheet.width}, "h": ${sheet.height} }`,
    `"scale": "1"`,
    `"fps": ${sheet.fps}`,
    ...(sheet.frameDurations && sheet.frameDurations.length > 0 ? [`"frameDurations": [${sheet.frameDurations.join(", ")}]`] : []),
    `"loop": ${sheet.loop}`,
    `"premultiplied": ${sheet.premultiplied}`,
    `"additive": ${additive}`,
    ...(sheet.events && sheet.events.length > 0
      ? [`"events": [${sheet.events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
      : []),
    ...(sheet.clips && sheet.clips.length > 0
      ? [`"clips": [${sheet.clips.map((c) => `{ "name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop} }`).join(", ")}]`]
      : []),
  ];
  const animEntries: string[] = [];
  const seenAnim = new Set<string>();
  if (!sheet.clips?.some((c) => c.name === sheet.name)) {
    animEntries.push(`    ${JSON.stringify(sheet.name)}: [${names.map((name) => JSON.stringify(name)).join(", ")}]`);
    seenAnim.add(sheet.name);
  }
  for (const clip of sheet.clips ?? []) {
    if (seenAnim.has(clip.name)) continue;
    seenAnim.add(clip.name);
    const slice = names.slice(clip.from, clip.to + 1);
    animEntries.push(`    ${JSON.stringify(clip.name)}: [${slice.map((name) => JSON.stringify(name)).join(", ")}]`);
  }
  return [
    "{",
    `  "frames": {\n${frames.join(",\n")}\n  },`,
    `  "animations": {\n${animEntries.join(",\n")}\n  },`,
    `  "meta": {\n${meta.map((field) => `    ${field}`).join(",\n")}\n  }`,
    "}",
    "",
  ].join("\n");
}

/**
 * Godot 4 の `SpriteFrames`（テキスト形式の `.tres`）。`AnimatedSprite2D` の `sprite_frames` に入れると、そのまま再生できる（SPEC 14.6）。
 * フレームは、シートの PNG を `AtlasTexture` で切り出す。`trim: true` のときは `margin` で元のフレームの大きさと位置を復元する。
 * `normalImagePath` が渡されたときは `CanvasTexture`（`diffuse_texture` + `normal_texture`）で法線マップを同期バインドする。
 * `canvas.anchor` が中央以外なら `metadata/fxgraph_anchor` と `metadata/fxgraph_offset`（`AnimatedSprite2D.offset` 用の px 値）を、
 * `additive: true` なら `metadata/fxgraph_additive = true` を、`events` があれば `metadata/fxgraph_events` を `[resource]` に書く。
 * アニメーションは 1 つで、名前は `default`。`load_steps` と `uid` は書かない。
 */
export function godotSpriteFrames(sheet: ExportSheet, imagePath: string, normalImagePath?: string, emissiveImagePath?: string): string {
  const anchor = sheetAnchor(sheet);
  const trimmed = sheet.trimmed === true;
  const additive = sheet.additive === true;
  const sourceW = sheet.layout.cellWidth;
  const sourceH = sheet.layout.cellHeight;
  const useCanvasTex = Boolean(normalImagePath || emissiveImagePath);
  const atlasRef = useCanvasTex ? `SubResource("CanvasTexture_sheet")` : `ExtResource("1_sheet")`;
  const ids = sheet.rects.map((_, index) => `AtlasTexture_${String(index).padStart(3, "0")}`);
  const subs: string[] = [];
  if (useCanvasTex) {
    const ctLines = [
      `[sub_resource type="CanvasTexture" id="CanvasTexture_sheet"]`,
      `diffuse_texture = ExtResource("1_sheet")`,
    ];
    if (normalImagePath) ctLines.push(`normal_texture = ExtResource("2_normal")`);
    if (emissiveImagePath) ctLines.push(`specular_texture = ExtResource("3_emissive")`);
    ctLines.push("");
    subs.push(ctLines.join("\n"));
  }
  sheet.rects.forEach(([x, y, w, h], index) => {
    const lines = [`[sub_resource type="AtlasTexture" id="${ids[index]}"]`, `atlas = ${atlasRef}`, `region = Rect2(${x}, ${y}, ${w}, ${h})`];
    if (trimmed && sheet.sourceRects?.[index]) {
      const [sx, sy, sw, sh] = sheet.sourceRects[index]!;
      const mw = sourceW - sw;
      const mh = sourceH - sh;
      if (sx !== 0 || sy !== 0 || mw !== 0 || mh !== 0) {
        lines.push(`margin = Rect2(${sx}, ${sy}, ${mw}, ${mh})`);
      }
    }
    lines.push("");
    subs.push(lines.join("\n"));
  });
  const frames = ids.map((id, index) => {
    const dur = sheet.frameDurations?.[index] ?? 1;
    return `{\n"duration": ${godotFloat(dur)},\n"texture": SubResource("${id}")\n}`;
  });
  const animBlocks: string[] = [];
  const hasClips = sheet.clips && sheet.clips.length > 0;
  if (!hasClips || !sheet.clips!.some((c) => c.name === "default")) {
    animBlocks.push(`{\n"frames": [${frames.join(", ")}],\n"loop": ${sheet.loop ? 1 : 0},\n"name": &"default",\n"speed": ${godotFloat(sheet.fps)}\n}`);
  }
  for (const clip of sheet.clips ?? []) {
    const slice = frames.slice(clip.from, clip.to + 1);
    animBlocks.push(`{\n"frames": [${slice.join(", ")}],\n"loop": ${clip.loop ? 1 : 0},\n"name": &${JSON.stringify(clip.name)},\n"speed": ${godotFloat(sheet.fps)}\n}`);
  }
  const resourceLines = [
    "[resource]",
    `animations = [${animBlocks.join(", ")}]`,
  ];
  if (!isDefaultAnchor(anchor)) {
    const ox = round2((0.5 - anchor[0]) * sourceW);
    const oy = round2((0.5 - anchor[1]) * sourceH);
    resourceLines.push(`metadata/fxgraph_anchor = Vector2(${godotFloat(anchor[0])}, ${godotFloat(anchor[1])})`);
    resourceLines.push(`metadata/fxgraph_offset = Vector2(${godotFloat(ox)}, ${godotFloat(oy)})`);
  }
  if (additive) {
    resourceLines.push(`metadata/fxgraph_additive = true`);
  }
  if (sheet.events && sheet.events.length > 0) {
    const evList = sheet.events.map((e) => `{"frame": ${e.frame}, "name": ${JSON.stringify(e.name)}}`).join(", ");
    resourceLines.push(`metadata/fxgraph_events = [${evList}]`);
  }
  if (emissiveImagePath) {
    resourceLines.push(`metadata/fxgraph_emissive = ${JSON.stringify(emissiveImagePath)}`);
  }
  const extLines = [`[ext_resource type="Texture2D" path=${JSON.stringify(imagePath)} id="1_sheet"]`];
  if (normalImagePath) {
    extLines.push(`[ext_resource type="Texture2D" path=${JSON.stringify(normalImagePath)} id="2_normal"]`);
  }
  if (emissiveImagePath) {
    extLines.push(`[ext_resource type="Texture2D" path=${JSON.stringify(emissiveImagePath)} id="3_emissive"]`);
  }
  return [
    `[gd_resource type="SpriteFrames" format=3]`,
    "",
    ...extLines,
    "",
    ...subs,
    ...resourceLines,
    "",
  ].join("\n");
}

/**
 * Aseprite 互換の JSON（Hash）。Unity Aseprite Importer、Godot Aseprite Wizard、Phaser 等が読む（SPEC 14.6）。
 * 各フレームに `duration`（ミリ秒）、`meta.frameTags` にアニメーション範囲、`meta.slices` にアンカー（pivot）を書く。
 */
export function asepriteJson(sheet: ExportSheet, image: string, source: string, normalImage?: string, emissiveImage?: string): string {
  const names = frameNames(sheet.name, sheet.rects.length);
  const anchor = sheetAnchor(sheet);
  const trimmed = sheet.trimmed === true;
  const additive = sheet.additive === true;
  const sourceW = sheet.layout.cellWidth;
  const sourceH = sheet.layout.cellHeight;
  const baseDuration = 1000 / sheet.fps;
  const pivotX = Math.round(anchor[0] * sourceW);
  const pivotY = Math.round(anchor[1] * sourceH);
  const frames = sheet.rects.map(([x, y, w, h], index) => {
    const src = trimmed && sheet.sourceRects?.[index] ? sheet.sourceRects[index]! : ([0, 0, w, h] as const);
    const mult = sheet.frameDurations?.[index] ?? 1;
    const duration = Math.max(1, Math.round(baseDuration * mult));
    const fields = [
      `"frame": { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`,
      `"rotated": false`,
      `"trimmed": ${trimmed}`,
      `"spriteSourceSize": { "x": ${src[0]}, "y": ${src[1]}, "w": ${src[2]}, "h": ${src[3]} }`,
      `"sourceSize": { "w": ${sourceW}, "h": ${sourceH} }`,
      `"duration": ${duration}`,
    ];
    return `    ${JSON.stringify(names[index])}: { ${fields.join(", ")} }`;
  });
  const frameTagLines =
    sheet.clips && sheet.clips.length > 0
      ? sheet.clips.map((clip) => {
          const fields = [
            `"name": ${JSON.stringify(clip.name)}`,
            `"from": ${clip.from}`,
            `"to": ${clip.to}`,
            `"direction": "forward"`,
            ...(clip.loop ? [] : [`"repeat": "1"`]),
          ];
          return `      { ${fields.join(", ")} }`;
        })
      : [
          `      { ${[
            `"name": ${JSON.stringify(sheet.name)}`,
            `"from": 0`,
            `"to": ${Math.max(0, sheet.rects.length - 1)}`,
            `"direction": "forward"`,
            ...(sheet.loop ? [] : [`"repeat": "1"`]),
          ].join(", ")} }`,
        ];
  const sliceKey = `{ "frame": 0, "bounds": { "x": 0, "y": 0, "w": ${sourceW}, "h": ${sourceH} }, "pivot": { "x": ${pivotX}, "y": ${pivotY} } }`;
  const fxgraphMeta = [
    `"source": ${JSON.stringify(source)}`,
    ...(normalImage ? [`"normalImage": ${JSON.stringify(normalImage)}`] : []),
    ...(emissiveImage ? [`"emissiveImage": ${JSON.stringify(emissiveImage)}`] : []),
    `"fps": ${sheet.fps}`,
    ...(sheet.frameDurations && sheet.frameDurations.length > 0 ? [`"frameDurations": [${sheet.frameDurations.join(", ")}]`] : []),
    `"loop": ${sheet.loop}`,
    `"anchor": [${anchor[0]}, ${anchor[1]}]`,
    `"premultiplied": ${sheet.premultiplied}`,
    `"additive": ${additive}`,
    ...(sheet.events && sheet.events.length > 0
      ? [`"events": [${sheet.events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
      : []),
    ...(sheet.clips && sheet.clips.length > 0
      ? [`"clips": [${sheet.clips.map((c) => `{ "name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop} }`).join(", ")}]`]
      : []),
  ];
  const meta = [
    `"app": "fxgraph"`,
    `"version": "1.0"`,
    `"image": ${JSON.stringify(image)}`,
    `"format": "RGBA8888"`,
    `"size": { "w": ${sheet.width}, "h": ${sheet.height} }`,
    `"scale": "1"`,
    `"frameTags": [\n${frameTagLines.join(",\n")}\n    ]`,
    `"slices": [\n      { "name": "anchor", "color": "#0000ffff", "keys": [${sliceKey}] }\n    ]`,
    `"fxgraph": { ${fxgraphMeta.join(", ")} }`,
  ];
  return [
    "{",
    `  "frames": {\n${frames.join(",\n")}\n  },`,
    `  "meta": {\n${meta.map((field) => `    ${field}`).join(",\n")}\n  }`,
    "}",
    "",
  ].join("\n");
}

/** 一括書き出しマニフェスト（`--manifest`）の 1 項目。 */
export interface ExportManifestEntry {
  name: string;
  source: string;
  image: string;
  normalImage?: string;
  emissiveImage?: string;
  flowImage?: string;
  flowMaxDisp?: number;
  data: string;
  size: readonly [number, number];
  frameSize: readonly [number, number];
  frames: number;
  fps: number;
  frameDurations?: readonly number[];
  loop: boolean;
  anchor: readonly [number, number];
  trimmed: boolean;
  premultiplied: boolean;
  additive: boolean;
  events?: readonly ExportEvent[];
  clips?: readonly ExportClip[];
  hitboxes?: readonly FrameHitbox[];
  scale?: number;
  layer?: "front" | "back";
}

/** 1 シート分のフレーム別タイト当たり判定（`<name>.hitboxes.json`・Wave 16）。 */
export function hitboxesJson(sheet: ExportSheet, source: string): string {
  const anchor = sheetAnchor(sheet);
  const payload = {
    version: 1,
    name: sheet.name,
    source,
    frameSize: [sheet.layout.cellWidth, sheet.layout.cellHeight],
    anchor: [anchor[0], anchor[1]],
    threshold: sheet.hitboxThreshold ?? 0.2,
    frames: sheet.hitboxes ?? [],
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** 統合アトラス分のフレーム別タイト当たり判定（`<atlas>.hitboxes.json`・Wave 16）。 */
export function packedHitboxesJson(atlas: PackedAtlas): string {
  const payload = {
    version: 1,
    atlas: atlas.name,
    entries: Object.fromEntries(
      atlas.entries
        .filter((e) => e.hitboxes && e.hitboxes.length > 0)
        .map((e) => [
          e.name,
          {
            source: e.source,
            frameSize: [e.frameWidth, e.frameHeight],
            anchor: [e.anchor[0], e.anchor[1]],
            frames: e.hitboxes,
          },
        ]),
    ),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** 書き出したシートの一覧を 1 つの決定的な JSON マニフェストへまとめる（`--manifest`）。 */
export function manifestJson(entries: readonly ExportManifestEntry[], format: ExportFormat): string {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const items = sorted.map((entry) => {
    const fields = [
      `"name": ${JSON.stringify(entry.name)}`,
      `"source": ${JSON.stringify(entry.source)}`,
      `"image": ${JSON.stringify(entry.image)}`,
      ...(entry.normalImage ? [`"normalImage": ${JSON.stringify(entry.normalImage)}`] : []),
      ...(entry.emissiveImage ? [`"emissiveImage": ${JSON.stringify(entry.emissiveImage)}`] : []),
      ...(entry.flowImage ? [`"flowImage": ${JSON.stringify(entry.flowImage)}`] : []),
      ...(entry.flowMaxDisp !== undefined ? [`"flowMaxDisp": ${entry.flowMaxDisp}`] : []),
      `"data": ${JSON.stringify(entry.data)}`,
      `"size": [${entry.size[0]}, ${entry.size[1]}]`,
      `"frameSize": [${entry.frameSize[0]}, ${entry.frameSize[1]}]`,
      `"frames": ${entry.frames}`,
      `"fps": ${entry.fps}`,
      ...(entry.frameDurations && entry.frameDurations.length > 0 ? [`"frameDurations": [${entry.frameDurations.join(", ")}]`] : []),
      `"loop": ${entry.loop}`,
      `"anchor": [${entry.anchor[0]}, ${entry.anchor[1]}]`,
      `"trimmed": ${entry.trimmed}`,
      `"premultiplied": ${entry.premultiplied}`,
      `"additive": ${entry.additive}`,
      ...(entry.events && entry.events.length > 0
        ? [`"events": [${entry.events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
        : []),
      ...(entry.clips && entry.clips.length > 0
        ? [`"clips": [${entry.clips.map((c) => `{ "name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop} }`).join(", ")}]`]
        : []),
      ...(entry.hitboxes && entry.hitboxes.length > 0 ? [`"hitboxes": ${JSON.stringify(entry.hitboxes)}`] : []),
      ...(entry.scale !== undefined ? [`"scale": ${entry.scale}`] : []),
      ...(entry.layer ? [`"layer": ${JSON.stringify(entry.layer)}`] : []),
    ];
    return `    {\n${fields.map((field) => `      ${field}`).join(",\n")}\n    }`;
  });
  return [
    "{",
    `  "version": 1,`,
    `  "format": ${JSON.stringify(format)},`,
    `  "count": ${sorted.length},`,
    `  "assets": [${items.length > 0 ? `\n${items.join(",\n")}\n  ` : ""}]`,
    "}",
    "",
  ].join("\n");
}

/** Godot 4 の加算合成用 CanvasItemMaterial（`.additive.tres`）。AnimatedSprite2D の `material` へ直接設定できる。 */
export function godotAdditiveMaterial(): string {
  return [`[gd_resource type="CanvasItemMaterial" format=3]`, "", `[resource]`, `blend_mode = 1`, ""].join("\n");
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Unity TexturePacker Importer 互換 `.tpsheet`（format 40300）。
 * Unity のテクスチャ座標系は左下原点のため、Y 座標とピボット Y を下基準へ変換して出力する。
 */
export function unityTpsheet(sheet: ExportSheet, image: string): string {
  const names = frameNames(sheet.name, sheet.rects.length);
  const anchor = sheetAnchor(sheet);
  const trimmed = sheet.trimmed === true;
  const sourceW = sheet.layout.cellWidth;
  const sourceH = sheet.layout.cellHeight;
  const lines = [
    "# fxgraph Unity TexturePacker sheet",
    ":format=40300",
    `:texture=${image}`,
    `:size=${sheet.width}x${sheet.height}`,
    ":pivotpoints=enabled",
    ":borders=disabled",
    "",
  ];
  sheet.rects.forEach(([x, y, w, h], index) => {
    const unityY = sheet.height - y - h;
    let pivotX = anchor[0];
    let pivotY = 1 - anchor[1];
    if (trimmed && sheet.sourceRects?.[index]) {
      const [sx, sy] = sheet.sourceRects[index]!;
      pivotX = (anchor[0] * sourceW - sx) / Math.max(1, w);
      pivotY = 1 - (anchor[1] * sourceH - sy) / Math.max(1, h);
    }
    lines.push(`${names[index]};${x};${unityY};${w};${h};${round4(pivotX)};${round4(pivotY)};0;0;0;0`);
  });
  return `${lines.join("\n")}\n`;
}

/** Unity 向けアニメーション・クリップ・イベント・加算合成メタ JSON（`<name>.unity.json`）。 */
export function unityMetaJson(sheet: ExportSheet, image: string, source: string, normalImage?: string, emissiveImage?: string): string {
  const names = frameNames(sheet.name, sheet.rects.length);
  const anchor = sheetAnchor(sheet);
  const payload = {
    version: 1,
    name: sheet.name,
    source,
    texture: image,
    ...(normalImage ? { normalTexture: normalImage } : {}),
    ...(emissiveImage ? { emissiveTexture: emissiveImage } : {}),
    tpsheet: `${sheet.name}.tpsheet`,
    size: [sheet.width, sheet.height],
    frameSize: [sheet.layout.cellWidth, sheet.layout.cellHeight],
    fps: sheet.fps,
    loop: sheet.loop,
    additive: sheet.additive === true,
    premultiplied: sheet.premultiplied,
    trimmed: sheet.trimmed === true,
    anchor: [anchor[0], anchor[1]],
    ...(sheet.frameDurations && sheet.frameDurations.length > 0 ? { frameDurations: sheet.frameDurations } : {}),
    frames: names,
    ...(sheet.clips && sheet.clips.length > 0 ? { clips: sheet.clips } : {}),
    ...(sheet.events && sheet.events.length > 0 ? { events: sheet.events } : {}),
    ...(sheet.hitboxes && sheet.hitboxes.length > 0 ? { hitboxes: sheet.hitboxes } : {}),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** 1 枚のシートからマニフェスト項目を作る。 */
export function manifestEntry(sheet: ExportSheet, files: readonly ExportFile[], source: string, layer?: "front" | "back"): ExportManifestEntry {
  const image =
    files.find(
      (f) =>
        f.name.endsWith(".png") &&
        !f.name.endsWith("-normal.png") &&
        !f.name.endsWith("-normal.sheet.png") &&
        !f.name.endsWith("-emissive.png") &&
        !f.name.endsWith("-emissive.sheet.png") &&
        !f.name.endsWith("-flow.png") &&
        !f.name.endsWith("-flow.sheet.png"),
    )?.name ?? `${sheet.name}.png`;
  const normalImage = files.find((f) => f.name.endsWith("-normal.png") || f.name.endsWith("-normal.sheet.png"))?.name;
  const emissiveImage = files.find((f) => f.name.endsWith("-emissive.png") || f.name.endsWith("-emissive.sheet.png"))?.name;
  const flowImage = files.find((f) => f.name.endsWith("-flow.png") || f.name.endsWith("-flow.sheet.png"))?.name;
  const data =
    files.find(
      (f) =>
        f.name.endsWith(".tpsheet") ||
        (f.name.endsWith(".json") && !f.name.endsWith(".hitboxes.json")) ||
        (f.name.endsWith(".tres") && !f.name.endsWith(".additive.tres")),
    )?.name ?? `${sheet.name}.json`;
  return {
    name: sheet.name,
    source,
    image,
    ...(normalImage ? { normalImage } : {}),
    ...(emissiveImage ? { emissiveImage } : {}),
    ...(flowImage ? { flowImage, ...(sheet.flowMaxDisp !== undefined ? { flowMaxDisp: sheet.flowMaxDisp } : {}) } : {}),
    data,
    size: [sheet.width, sheet.height],
    frameSize: [sheet.layout.cellWidth, sheet.layout.cellHeight],
    frames: sheet.rects.length,
    fps: sheet.fps,
    ...(sheet.frameDurations && sheet.frameDurations.length > 0 ? { frameDurations: sheet.frameDurations } : {}),
    loop: sheet.loop,
    anchor: sheetAnchor(sheet),
    trimmed: sheet.trimmed === true,
    premultiplied: sheet.premultiplied,
    additive: sheet.additive === true,
    ...(sheet.events && sheet.events.length > 0 ? { events: sheet.events } : {}),
    ...(sheet.clips && sheet.clips.length > 0 ? { clips: sheet.clips } : {}),
    ...(sheet.hitboxes && sheet.hitboxes.length > 0 ? { hitboxes: sheet.hitboxes } : {}),
    ...(sheet.layout.scale > 1 ? { scale: sheet.layout.scale } : {}),
    ...(layer ? { layer } : {}),
  };
}

/** `--export` で書き出すファイルの一覧（SPEC 14.6）。 */
export function exportFiles(format: ExportFormat, sheet: ExportSheet, options: { source: string; resDir: string | null }): ExportFile[] {
  const { name } = sheet;
  const extras = [sheet.trimmed ? "トリミング" : "", sheet.deduped ? "重複排除" : "", sheet.additive ? "加算合成用" : ""].filter(Boolean).join("、");
  const size = `${sheet.layout.columns} 列 × ${sheet.layout.rows} 行${extras ? `、${extras}` : ""}`;
  const hitboxFiles: ExportFile[] =
    sheet.hitboxes && sheet.hitboxes.length > 0
      ? [{ name: `${name}.hitboxes.json`, data: hitboxesJson(sheet, options.source), note: "フレーム別タイト当たり判定（ヒットボックス）JSON" }]
      : [];
  const flowFilesFor = (fmt: ExportFormat): ExportFile[] => {
    if (!sheet.flowPng) return [];
    const pngName = fmt === "sheet" ? `${name}-flow.sheet.png` : `${name}-flow.png`;
    const shaderTarget = fmt === "godot" ? "godot" : fmt === "unity" ? "unity" : "glsl";
    const shaderExt = fmt === "godot" ? "gdshader" : fmt === "unity" ? "shader" : "frag";
    return [
      { name: pngName, data: sheet.flowPng, note: `ゲーム用（${fmt}）。同期モーションベクター（オプティカルフロー）シート` },
      { name: `${name}.flow.${shaderExt}`, data: generateFlowBlendShader(shaderTarget), note: `ゲーム用（${fmt}）。60fps フリップブック滑らか補間シェーダ` },
    ];
  };
  const files: ExportFile[] = [];
  if (format === "texturepacker") {
    const normalName = sheet.normalPng ? `${name}-normal.png` : undefined;
    const emissiveName = sheet.emissivePng ? `${name}-emissive.png` : undefined;
    files.push(
      { name: `${name}.png`, data: sheet.png, note: `ゲーム用（texturepacker）。スプライトシート。${size}` },
      ...(normalName && sheet.normalPng ? [{ name: normalName, data: sheet.normalPng, note: "ゲーム用（texturepacker）。同期ペア法線マップシート" }] : []),
      ...(emissiveName && sheet.emissivePng ? [{ name: emissiveName, data: sheet.emissivePng, note: "ゲーム用（texturepacker）。同期ペア発光マップシート" }] : []),
      ...flowFilesFor("texturepacker"),
      ...(sheet.webp ? [{ name: `${name}.webp`, data: sheet.webp, note: "ゲーム用（texturepacker）。WebP 形式のスプライトシート" }] : []),
      { name: `${name}.json`, data: texturePackerJson(sheet, `${name}.png`, normalName, emissiveName), note: `ゲーム用（texturepacker）。Phaser、PixiJS が読む JSON。フレームは ${name}_00…、アニメーションは "${name}"` },
      ...hitboxFiles,
    );
    return files;
  }
  if (format === "aseprite") {
    const normalName = sheet.normalPng ? `${name}-normal.png` : undefined;
    const emissiveName = sheet.emissivePng ? `${name}-emissive.png` : undefined;
    files.push(
      { name: `${name}.png`, data: sheet.png, note: `ゲーム用（aseprite）。スプライトシート。${size}` },
      ...(normalName && sheet.normalPng ? [{ name: normalName, data: sheet.normalPng, note: "ゲーム用（aseprite）。同期ペア法線マップシート" }] : []),
      ...(emissiveName && sheet.emissivePng ? [{ name: emissiveName, data: sheet.emissivePng, note: "ゲーム用（aseprite）。同期ペア発光マップシート" }] : []),
      ...flowFilesFor("aseprite"),
      ...(sheet.webp ? [{ name: `${name}.webp`, data: sheet.webp, note: "ゲーム用（aseprite）。WebP 形式のスプライトシート" }] : []),
      { name: `${name}.json`, data: asepriteJson(sheet, `${name}.png`, options.source, normalName, emissiveName), note: `ゲーム用（aseprite）。Aseprite 互換 JSON（frameTags、slices、duration 付き）` },
      ...hitboxFiles,
    );
    return files;
  }
  if (format === "unity") {
    const normalName = sheet.normalPng ? `${name}-normal.png` : undefined;
    const emissiveName = sheet.emissivePng ? `${name}-emissive.png` : undefined;
    files.push(
      { name: `${name}.png`, data: sheet.png, note: `ゲーム用（unity）。スプライトシート。${size}` },
      ...(normalName && sheet.normalPng ? [{ name: normalName, data: sheet.normalPng, note: "ゲーム用（unity）。同期ペア法線マップシート" }] : []),
      ...(emissiveName && sheet.emissivePng ? [{ name: emissiveName, data: sheet.emissivePng, note: "ゲーム用（unity）。同期ペア発光マップ（_EmissionTex）" }] : []),
      ...flowFilesFor("unity"),
      ...(sheet.webp ? [{ name: `${name}.webp`, data: sheet.webp, note: "ゲーム用（unity）。WebP 形式のスプライトシート" }] : []),
      { name: `${name}.tpsheet`, data: unityTpsheet(sheet, `${name}.png`), note: "ゲーム用（unity）。Unity TexturePacker Importer 互換シート定義（左下原点・ピボット付き）" },
      { name: `${name}.unity.json`, data: unityMetaJson(sheet, `${name}.png`, options.source, normalName, emissiveName), note: "ゲーム用（unity）。クリップ・イベント・FPS・加算合成メタ JSON" },
      ...hitboxFiles,
    );
    return files;
  }
  if (format === "godot") {
    const resDir = options.resDir ?? "res://";
    const base = resDir.endsWith("/") ? resDir : `${resDir}/`;
    const imagePath = `${base}${name}.png`;
    const normalName = sheet.normalPng ? `${name}-normal.png` : undefined;
    const normalPath = normalName ? `${base}${normalName}` : undefined;
    const emissiveName = sheet.emissivePng ? `${name}-emissive.png` : undefined;
    const emissivePath = emissiveName ? `${base}${emissiveName}` : undefined;
    files.push(
      { name: `${name}.png`, data: sheet.png, note: `ゲーム用（godot）。スプライトシート。${size}` },
      ...(normalName && sheet.normalPng ? [{ name: normalName, data: sheet.normalPng, note: "ゲーム用（godot）。CanvasTexture 用同期ペア法線マップ" }] : []),
      ...(emissiveName && sheet.emissivePng ? [{ name: emissiveName, data: sheet.emissivePng, note: "ゲーム用（godot）。CanvasTexture 用同期ペア発光マップ" }] : []),
      ...flowFilesFor("godot"),
      ...(sheet.webp ? [{ name: `${name}.webp`, data: sheet.webp, note: "ゲーム用（godot）。WebP 形式のスプライトシート" }] : []),
      { name: `${name}.tres`, data: godotSpriteFrames(sheet, imagePath, normalPath, emissivePath), note: `ゲーム用（godot）。SpriteFrames。絵は ${imagePath}${normalPath ? `（法線マップ ${normalPath} 同期）` : ""}${emissivePath ? `（発光マップ ${emissivePath} 同期）` : ""}、アニメーションは "default"` },
      ...(sheet.additive ? [{ name: `${name}.additive.tres`, data: godotAdditiveMaterial(), note: "ゲーム用（godot）。加算合成 CanvasItemMaterial（blend_mode = 1）" }] : []),
      ...hitboxFiles,
    );
    return files;
  }
  const normalName = sheet.normalPng ? `${name}-normal.sheet.png` : undefined;
  const emissiveName = sheet.emissivePng ? `${name}-emissive.sheet.png` : undefined;
  files.push(
    { name: `${name}.sheet.png`, data: sheet.png, note: `ゲーム用（sheet）。スプライトシート。${size}` },
    ...(normalName && sheet.normalPng ? [{ name: normalName, data: sheet.normalPng, note: "ゲーム用（sheet）。同期ペア法線マップシート" }] : []),
    ...(emissiveName && sheet.emissivePng ? [{ name: emissiveName, data: sheet.emissivePng, note: "ゲーム用（sheet）。同期ペア発光マップシート" }] : []),
    ...flowFilesFor("sheet"),
    ...(sheet.webp ? [{ name: `${name}.sheet.webp`, data: sheet.webp, note: "ゲーム用（sheet）。WebP 形式のスプライトシート" }] : []),
    { name: `${name}.sheet.json`, data: sheetJson(sheet, `${name}.sheet.png`, options.source, normalName, emissiveName), note: "ゲーム用（sheet）。シートの並べ方と、各フレームの位置（rects）" },
    ...hitboxFiles,
  );
  return files;
}

// ---- マルチグラフ統合メガアトラス（fxgraph pack） ----

export interface PackedAtlasEntry {
  name: string;
  source: string;
  frameWidth: number;
  frameHeight: number;
  fps: number;
  frameDurations?: readonly number[];
  loop: boolean;
  anchor: readonly [number, number];
  trimmed: boolean;
  rects: readonly (readonly [number, number, number, number])[];
  sourceRects: readonly (readonly [number, number, number, number])[];
  events?: readonly ExportEvent[];
  clips?: readonly ExportClip[];
  hitboxes?: readonly FrameHitbox[];
  scale?: number;
  layer?: "front" | "back";
}

export interface PackedAtlas {
  name: string;
  png: Uint8Array;
  normalPng?: Uint8Array;
  emissivePng?: Uint8Array;
  flowPng?: Uint8Array;
  flowMaxDisp?: number;
  webp?: Uint8Array;
  width: number;
  height: number;
  trimmed: boolean;
  deduped?: boolean;
  entries: readonly PackedAtlasEntry[];
}

/** 統合アトラスの `sheet` 形式 JSON。 */
export function packedSheetJson(atlas: PackedAtlas, image: string, normalImage?: string, emissiveImage?: string): string {
  const animations = atlas.entries.map((entry) => {
    const rects = entry.rects.map(([x, y, w, h]) => `        [${x}, ${y}, ${w}, ${h}]`).join(",\n");
    const fields = [
      `"source": ${JSON.stringify(entry.source)}`,
      `"frameSize": [${entry.frameWidth}, ${entry.frameHeight}]`,
      `"anchor": [${entry.anchor[0]}, ${entry.anchor[1]}]`,
      `"frames": ${entry.rects.length}`,
      `"fps": ${entry.fps}`,
      ...(entry.frameDurations && entry.frameDurations.length > 0 ? [`"frameDurations": [${entry.frameDurations.join(", ")}]`] : []),
      `"loop": ${entry.loop}`,
      `"trimmed": ${entry.trimmed}`,
      ...(entry.events && entry.events.length > 0
        ? [`"events": [${entry.events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
        : []),
      ...(entry.clips && entry.clips.length > 0
        ? [`"clips": [${entry.clips.map((c) => `{ "name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop} }`).join(", ")}]`]
        : []),
      ...(entry.hitboxes && entry.hitboxes.length > 0 ? [`"hitboxes": ${JSON.stringify(entry.hitboxes)}`] : []),
      ...(entry.scale !== undefined ? [`"scale": ${entry.scale}`] : []),
      ...(entry.layer ? [`"layer": ${JSON.stringify(entry.layer)}`] : []),
      `"rects": [\n${rects}\n      ]`,
      ...(entry.trimmed
        ? [`"sourceRects": [\n${entry.sourceRects.map(([x, y, w, h]) => `        [${x}, ${y}, ${w}, ${h}]`).join(",\n")}\n      ]`]
        : []),
    ];
    return `    ${JSON.stringify(entry.name)}: {\n${fields.map((f) => `      ${f}`).join(",\n")}\n    }`;
  });
  return [
    "{",
    `  "image": ${JSON.stringify(image)},`,
    ...(normalImage ? [`  "normalImage": ${JSON.stringify(normalImage)},`] : []),
    ...(emissiveImage ? [`  "emissiveImage": ${JSON.stringify(emissiveImage)},`] : []),
    `  "size": [${atlas.width}, ${atlas.height}],`,
    `  "trimmed": ${atlas.trimmed},`,
    ...(atlas.deduped ? [`  "deduped": true,`] : []),
    `  "animations": {\n${animations.join(",\n")}\n  }`,
    "}",
    "",
  ].join("\n");
}

/** 統合アトラスの TexturePacker 互換 JSON（Phaser / PixiJS 向け）。複数アニメーションを 1 アトラスにまとめる。 */
export function packedTexturePackerJson(atlas: PackedAtlas, image: string, normalImage?: string, emissiveImage?: string): string {
  const frameLines: string[] = [];
  const animLines: string[] = [];
  const fxAnimLines: string[] = [];

  for (const entry of atlas.entries) {
    const names = frameNames(entry.name, entry.rects.length);
    entry.rects.forEach(([x, y, w, h], index) => {
      const src = entry.trimmed ? entry.sourceRects[index]! : ([0, 0, w, h] as const);
      const fields = [
        `"frame": { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`,
        `"rotated": false`,
        `"trimmed": ${entry.trimmed}`,
        `"spriteSourceSize": { "x": ${src[0]}, "y": ${src[1]}, "w": ${src[2]}, "h": ${src[3]} }`,
        `"sourceSize": { "w": ${entry.frameWidth}, "h": ${entry.frameHeight} }`,
        `"anchor": { "x": ${entry.anchor[0]}, "y": ${entry.anchor[1]} }`,
      ];
      frameLines.push(`    ${JSON.stringify(names[index])}: { ${fields.join(", ")} }`);
    });
    animLines.push(`    ${JSON.stringify(entry.name)}: [${names.map((n) => JSON.stringify(n)).join(", ")}]`);
    for (const clip of entry.clips ?? []) {
      const slice = names.slice(clip.from, clip.to + 1);
      animLines.push(`    ${JSON.stringify(`${entry.name}:${clip.name}`)}: [${slice.map((n) => JSON.stringify(n)).join(", ")}]`);
    }
    const metaFields = [
      `"source": ${JSON.stringify(entry.source)}`,
      `"fps": ${entry.fps}`,
      ...(entry.frameDurations && entry.frameDurations.length > 0 ? [`"frameDurations": [${entry.frameDurations.join(", ")}]`] : []),
      `"loop": ${entry.loop}`,
      `"anchor": [${entry.anchor[0]}, ${entry.anchor[1]}]`,
      `"trimmed": ${entry.trimmed}`,
      ...(entry.events && entry.events.length > 0
        ? [`"events": [${entry.events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
        : []),
      ...(entry.clips && entry.clips.length > 0
        ? [`"clips": [${entry.clips.map((c) => `{ "name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop} }`).join(", ")}]`]
        : []),
      ...(entry.hitboxes && entry.hitboxes.length > 0 ? [`"hitboxes": ${JSON.stringify(entry.hitboxes)}`] : []),
      ...(entry.scale !== undefined ? [`"scale": ${entry.scale}`] : []),
      ...(entry.layer ? [`"layer": ${JSON.stringify(entry.layer)}`] : []),
    ];
    fxAnimLines.push(`      ${JSON.stringify(entry.name)}: { ${metaFields.join(", ")} }`);
  }

  return [
    "{",
    `  "frames": {\n${frameLines.join(",\n")}\n  },`,
    `  "animations": {\n${animLines.join(",\n")}\n  },`,
    `  "meta": {`,
    `    "app": "fxgraph",`,
    `    "version": "1.0",`,
    `    "image": ${JSON.stringify(image)},`,
    ...(normalImage ? [`    "normal_map": ${JSON.stringify(normalImage)},`] : []),
    ...(emissiveImage ? [`    "emissive_map": ${JSON.stringify(emissiveImage)},`] : []),
    `    "format": "RGBA8888",`,
    `    "size": { "w": ${atlas.width}, "h": ${atlas.height} },`,
    `    "scale": "1",`,
    `    "fxgraph": {\n      "animations": {\n${fxAnimLines.join(",\n")}\n      }\n    }`,
    `  }`,
    "}",
    "",
  ].join("\n");
}

/** 統合アトラスの Aseprite 互換 JSON。各エフェクトが `meta.frameTags` の 1 タグになる。 */
export function packedAsepriteJson(atlas: PackedAtlas, image: string, normalImage?: string, emissiveImage?: string): string {
  const frameLines: string[] = [];
  const tagLines: string[] = [];
  const sliceLines: string[] = [];
  let cursor = 0;

  for (const entry of atlas.entries) {
    const names = frameNames(entry.name, entry.rects.length);
    const baseDuration = 1000 / entry.fps;
    const from = cursor;
    entry.rects.forEach(([x, y, w, h], index) => {
      const src = entry.trimmed ? entry.sourceRects[index]! : ([0, 0, w, h] as const);
      const mult = entry.frameDurations?.[index] ?? 1;
      const duration = Math.max(1, Math.round(baseDuration * mult));
      const fields = [
        `"frame": { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`,
        `"rotated": false`,
        `"trimmed": ${entry.trimmed}`,
        `"spriteSourceSize": { "x": ${src[0]}, "y": ${src[1]}, "w": ${src[2]}, "h": ${src[3]} }`,
        `"sourceSize": { "w": ${entry.frameWidth}, "h": ${entry.frameHeight} }`,
        `"duration": ${duration}`,
      ];
      frameLines.push(`    ${JSON.stringify(names[index])}: { ${fields.join(", ")} }`);
      cursor++;
    });
    const to = Math.max(from, cursor - 1);
    const tagFields = [
      `"name": ${JSON.stringify(entry.name)}`,
      `"from": ${from}`,
      `"to": ${to}`,
      `"direction": "forward"`,
      ...(entry.loop ? [] : [`"repeat": "1"`]),
    ];
    tagLines.push(`      { ${tagFields.join(", ")} }`);
    for (const clip of entry.clips ?? []) {
      const cFields = [
        `"name": ${JSON.stringify(`${entry.name}:${clip.name}`)}`,
        `"from": ${from + clip.from}`,
        `"to": ${from + clip.to}`,
        `"direction": "forward"`,
        ...(clip.loop ? [] : [`"repeat": "1"`]),
      ];
      tagLines.push(`      { ${cFields.join(", ")} }`);
    }
    const pivotX = Math.round(entry.anchor[0] * entry.frameWidth);
    const pivotY = Math.round(entry.anchor[1] * entry.frameHeight);
    sliceLines.push(
      `      { "name": ${JSON.stringify(`${entry.name}:anchor`)}, "color": "#0000ffff", "keys": [{ "frame": ${from}, "bounds": { "x": 0, "y": 0, "w": ${entry.frameWidth}, "h": ${entry.frameHeight} }, "pivot": { "x": ${pivotX}, "y": ${pivotY} } }] }`,
    );
  }

  return [
    "{",
    `  "frames": {\n${frameLines.join(",\n")}\n  },`,
    `  "meta": {`,
    `    "app": "fxgraph",`,
    `    "version": "1.0",`,
    `    "image": ${JSON.stringify(image)},`,
    ...(normalImage ? [`    "normal_map": ${JSON.stringify(normalImage)},`] : []),
    ...(emissiveImage ? [`    "emissive_map": ${JSON.stringify(emissiveImage)},`] : []),
    `    "format": "RGBA8888",`,
    `    "size": { "w": ${atlas.width}, "h": ${atlas.height} },`,
    `    "scale": "1",`,
    `    "frameTags": [\n${tagLines.join(",\n")}\n    ],`,
    `    "slices": [\n${sliceLines.join(",\n")}\n    ]`,
    `  }`,
    "}",
    "",
  ].join("\n");
}

/** 統合アトラスの Godot 4 `SpriteFrames`（`.tres`）。エフェクトごとに名前付きアニメーションを持つ。 */
export function packedGodotSpriteFrames(atlas: PackedAtlas, imagePath: string, normalImagePath?: string, emissiveImagePath?: string): string {
  const subs: string[] = [];
  const animBlocks: string[] = [];
  const eventMap: string[] = [];
  const useCanvasTex = Boolean(normalImagePath || emissiveImagePath);
  const atlasRef = useCanvasTex ? `SubResource("CanvasTexture_sheet")` : `ExtResource("1_sheet")`;
  if (useCanvasTex) {
    const ctLines = [
      `[sub_resource type="CanvasTexture" id="CanvasTexture_sheet"]`,
      `diffuse_texture = ExtResource("1_sheet")`,
    ];
    if (normalImagePath) ctLines.push(`normal_texture = ExtResource("2_normal")`);
    if (emissiveImagePath) ctLines.push(`specular_texture = ExtResource("3_emissive")`);
    ctLines.push("");
    subs.push(ctLines.join("\n"));
  }
  let texIndex = 0;

  for (const entry of atlas.entries) {
    const ids: string[] = [];
    entry.rects.forEach(([x, y, w, h], index) => {
      const id = `AtlasTexture_${String(texIndex).padStart(4, "0")}`;
      texIndex++;
      ids.push(id);
      const lines = [`[sub_resource type="AtlasTexture" id="${id}"]`, `atlas = ${atlasRef}`, `region = Rect2(${x}, ${y}, ${w}, ${h})`];
      if (entry.trimmed) {
        const [sx, sy, sw, sh] = entry.sourceRects[index]!;
        const mw = entry.frameWidth - sw;
        const mh = entry.frameHeight - sh;
        if (sx !== 0 || sy !== 0 || mw !== 0 || mh !== 0) {
          lines.push(`margin = Rect2(${sx}, ${sy}, ${mw}, ${mh})`);
        }
      }
      lines.push("");
      subs.push(lines.join("\n"));
    });
    const frames = ids.map((id, index) => {
      const dur = entry.frameDurations?.[index] ?? 1;
      return `{\n"duration": ${godotFloat(dur)},\n"texture": SubResource("${id}")\n}`;
    });
    animBlocks.push(
      `{\n"frames": [${frames.join(", ")}],\n"loop": ${entry.loop ? 1 : 0},\n"name": &${JSON.stringify(entry.name)},\n"speed": ${godotFloat(entry.fps)}\n}`,
    );
    for (const clip of entry.clips ?? []) {
      const slice = frames.slice(clip.from, clip.to + 1);
      animBlocks.push(
        `{\n"frames": [${slice.join(", ")}],\n"loop": ${clip.loop ? 1 : 0},\n"name": &${JSON.stringify(`${entry.name}:${clip.name}`)},\n"speed": ${godotFloat(entry.fps)}\n}`,
      );
    }
    if (entry.events && entry.events.length > 0) {
      const evs = entry.events.map((e) => `{"frame": ${e.frame}, "name": ${JSON.stringify(e.name)}}`).join(", ");
      eventMap.push(`${JSON.stringify(entry.name)}: [${evs}]`);
    }
  }

  const extLines = [`[ext_resource type="Texture2D" path=${JSON.stringify(imagePath)} id="1_sheet"]`];
  if (normalImagePath) {
    extLines.push(`[ext_resource type="Texture2D" path=${JSON.stringify(normalImagePath)} id="2_normal"]`);
  }
  if (emissiveImagePath) {
    extLines.push(`[ext_resource type="Texture2D" path=${JSON.stringify(emissiveImagePath)} id="3_emissive"]`);
  }
  const resourceLines = ["[resource]", `animations = [${animBlocks.join(", ")}]`];
  if (emissiveImagePath) {
    resourceLines.push(`metadata/fxgraph_emissive = ${JSON.stringify(emissiveImagePath)}`);
  }
  if (eventMap.length > 0) {
    resourceLines.push(`metadata/fxgraph_events = {${eventMap.join(", ")}}`);
  }

  return [
    `[gd_resource type="SpriteFrames" format=3]`,
    "",
    ...extLines,
    "",
    ...subs,
    ...resourceLines,
    "",
  ].join("\n");
}

/** 統合アトラスの Unity `.tpsheet`（format 40300）。 */
export function packedUnityTpsheet(atlas: PackedAtlas, image: string): string {
  const lines = [
    "# fxgraph Unity TexturePacker mega-atlas",
    ":format=40300",
    `:texture=${image}`,
    `:size=${atlas.width}x${atlas.height}`,
    ":pivotpoints=enabled",
    ":borders=disabled",
    "",
  ];
  for (const entry of atlas.entries) {
    const names = frameNames(entry.name, entry.rects.length);
    entry.rects.forEach(([x, y, w, h], index) => {
      const unityY = atlas.height - y - h;
      let pivotX = entry.anchor[0];
      let pivotY = 1 - entry.anchor[1];
      if (entry.trimmed && entry.sourceRects[index]) {
        const [sx, sy] = entry.sourceRects[index]!;
        pivotX = (entry.anchor[0] * entry.frameWidth - sx) / Math.max(1, w);
        pivotY = 1 - (entry.anchor[1] * entry.frameHeight - sy) / Math.max(1, h);
      }
      lines.push(`${names[index]};${x};${unityY};${w};${h};${round4(pivotX)};${round4(pivotY)};0;0;0;0`);
    });
  }
  return `${lines.join("\n")}\n`;
}

/** 統合アトラスの Unity メタ JSON（`<atlas>.unity.json`）。 */
export function packedUnityMetaJson(atlas: PackedAtlas, image: string, normalImage?: string, emissiveImage?: string): string {
  const payload = {
    version: 1,
    atlas: atlas.name,
    texture: image,
    ...(normalImage ? { normalTexture: normalImage } : {}),
    ...(emissiveImage ? { emissiveTexture: emissiveImage } : {}),
    tpsheet: `${atlas.name}.tpsheet`,
    size: [atlas.width, atlas.height],
    trimmed: atlas.trimmed,
    ...(atlas.deduped ? { deduped: true } : {}),
    animations: Object.fromEntries(
      atlas.entries.map((entry) => [
        entry.name,
        {
          source: entry.source,
          frameSize: [entry.frameWidth, entry.frameHeight],
          fps: entry.fps,
          loop: entry.loop,
          anchor: [entry.anchor[0], entry.anchor[1]],
          ...(entry.frameDurations && entry.frameDurations.length > 0 ? { frameDurations: entry.frameDurations } : {}),
          frames: frameNames(entry.name, entry.rects.length),
          ...(entry.clips && entry.clips.length > 0 ? { clips: entry.clips } : {}),
          ...(entry.events && entry.events.length > 0 ? { events: entry.events } : {}),
          ...(entry.hitboxes && entry.hitboxes.length > 0 ? { hitboxes: entry.hitboxes } : {}),
          ...(entry.scale !== undefined ? { scale: entry.scale } : {}),
        },
      ]),
    ),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** `fxgraph pack` で書き出すファイルの一覧。 */
export function packedExportFiles(format: ExportFormat, atlas: PackedAtlas, options: { resDir: string | null }): ExportFile[] {
  const { name } = atlas;
  const extras = [atlas.trimmed ? "トリミング" : "", atlas.deduped ? "重複排除" : ""].filter(Boolean).join("、");
  const countText = `${atlas.entries.length} 種・計 ${atlas.entries.reduce((s, e) => s + e.rects.length, 0)} フレーム${extras ? `、${extras}` : ""}`;
  const hasHitboxes = atlas.entries.some((e) => e.hitboxes && e.hitboxes.length > 0);
  const hitboxFiles: ExportFile[] = hasHitboxes
    ? [{ name: `${name}.hitboxes.json`, data: packedHitboxesJson(atlas), note: "統合アトラス。フレーム別タイト当たり判定（ヒットボックス）JSON" }]
    : [];
  const flowFiles = (fmt: ExportFormat): ExportFile[] => {
    if (!atlas.flowPng) return [];
    const pngName = fmt === "sheet" ? `${name}-flow.sheet.png` : `${name}-flow.png`;
    const shaderTarget = fmt === "godot" ? "godot" : fmt === "unity" ? "unity" : "glsl";
    const shaderExt = fmt === "godot" ? "gdshader" : fmt === "unity" ? "shader" : "frag";
    return [
      { name: pngName, data: atlas.flowPng, note: `統合アトラス（${fmt}）。同期モーションベクター（オプティカルフロー）` },
      { name: `${name}.flow.${shaderExt}`, data: generateFlowBlendShader(shaderTarget), note: `統合アトラス（${fmt}）。60fps 滑らか補間シェーダ` },
    ];
  };
  if (format === "unity") {
    const normalName = atlas.normalPng ? `${name}-normal.png` : undefined;
    const emissiveName = atlas.emissivePng ? `${name}-emissive.png` : undefined;
    return [
      { name: `${name}.png`, data: atlas.png, note: `統合アトラス（unity）。${countText}` },
      ...(normalName && atlas.normalPng ? [{ name: normalName, data: atlas.normalPng, note: "統合アトラス（unity）。同期ペア法線マップ" }] : []),
      ...(emissiveName && atlas.emissivePng ? [{ name: emissiveName, data: atlas.emissivePng, note: "統合アトラス（unity）。同期ペア発光マップ" }] : []),
      ...flowFiles("unity"),
      ...(atlas.webp ? [{ name: `${name}.webp`, data: atlas.webp, note: "統合アトラス（unity）。WebP 形式" }] : []),
      { name: `${name}.tpsheet`, data: packedUnityTpsheet(atlas, `${name}.png`), note: "統合アトラス（unity）。Unity TexturePacker Importer 互換シート定義" },
      { name: `${name}.unity.json`, data: packedUnityMetaJson(atlas, `${name}.png`, normalName, emissiveName), note: "統合アトラス（unity）。クリップ・イベント・アニメーション一覧 JSON" },
      ...hitboxFiles,
    ];
  }
  if (format === "texturepacker") {
    const normalName = atlas.normalPng ? `${name}-normal.png` : undefined;
    const emissiveName = atlas.emissivePng ? `${name}-emissive.png` : undefined;
    return [
      { name: `${name}.png`, data: atlas.png, note: `統合アトラス（texturepacker）。${countText}` },
      ...(normalName && atlas.normalPng ? [{ name: normalName, data: atlas.normalPng, note: "統合アトラス（texturepacker）。同期ペア法線マップ" }] : []),
      ...(emissiveName && atlas.emissivePng ? [{ name: emissiveName, data: atlas.emissivePng, note: "統合アトラス（texturepacker）。同期ペア発光マップ" }] : []),
      ...flowFiles("texturepacker"),
      ...(atlas.webp ? [{ name: `${name}.webp`, data: atlas.webp, note: "統合アトラス（texturepacker）。WebP 形式" }] : []),
      { name: `${name}.json`, data: packedTexturePackerJson(atlas, `${name}.png`, normalName, emissiveName), note: "統合アトラス（texturepacker）。Phaser / PixiJS 向けマルチアニメーション JSON" },
      ...hitboxFiles,
    ];
  }
  if (format === "aseprite") {
    const normalName = atlas.normalPng ? `${name}-normal.png` : undefined;
    const emissiveName = atlas.emissivePng ? `${name}-emissive.png` : undefined;
    return [
      { name: `${name}.png`, data: atlas.png, note: `統合アトラス（aseprite）。${countText}` },
      ...(normalName && atlas.normalPng ? [{ name: normalName, data: atlas.normalPng, note: "統合アトラス（aseprite）。同期ペア法線マップ" }] : []),
      ...(emissiveName && atlas.emissivePng ? [{ name: emissiveName, data: atlas.emissivePng, note: "統合アトラス（aseprite）。同期ペア発光マップ" }] : []),
      ...flowFiles("aseprite"),
      ...(atlas.webp ? [{ name: `${name}.webp`, data: atlas.webp, note: "統合アトラス（aseprite）。WebP 形式" }] : []),
      { name: `${name}.json`, data: packedAsepriteJson(atlas, `${name}.png`, normalName, emissiveName), note: "統合アトラス（aseprite）。frameTags・slices・duration 付き JSON" },
      ...hitboxFiles,
    ];
  }
  if (format === "godot") {
    const resDir = options.resDir ?? "res://";
    const base = resDir.endsWith("/") ? resDir : `${resDir}/`;
    const imagePath = `${base}${name}.png`;
    const normalName = atlas.normalPng ? `${name}-normal.png` : undefined;
    const normalPath = normalName ? `${base}${normalName}` : undefined;
    const emissiveName = atlas.emissivePng ? `${name}-emissive.png` : undefined;
    const emissivePath = emissiveName ? `${base}${emissiveName}` : undefined;
    return [
      { name: `${name}.png`, data: atlas.png, note: `統合アトラス（godot）。${countText}` },
      ...(normalName && atlas.normalPng ? [{ name: normalName, data: atlas.normalPng, note: "統合アトラス（godot）。CanvasTexture 用同期ペア法線マップ" }] : []),
      ...(emissiveName && atlas.emissivePng ? [{ name: emissiveName, data: atlas.emissivePng, note: "統合アトラス（godot）。CanvasTexture 用同期ペア発光マップ" }] : []),
      ...flowFiles("godot"),
      ...(atlas.webp ? [{ name: `${name}.webp`, data: atlas.webp, note: "統合アトラス（godot）。WebP 形式" }] : []),
      { name: `${name}.tres`, data: packedGodotSpriteFrames(atlas, imagePath, normalPath, emissivePath), note: `統合アトラス（godot）。複数アニメーション入り SpriteFrames（${imagePath}）` },
      ...hitboxFiles,
    ];
  }
  const normalName = atlas.normalPng ? `${name}-normal.sheet.png` : undefined;
  const emissiveName = atlas.emissivePng ? `${name}-emissive.sheet.png` : undefined;
  return [
    { name: `${name}.sheet.png`, data: atlas.png, note: `統合アトラス（sheet）。${countText}` },
    ...(normalName && atlas.normalPng ? [{ name: normalName, data: atlas.normalPng, note: "統合アトラス（sheet）。同期ペア法線マップ" }] : []),
    ...(emissiveName && atlas.emissivePng ? [{ name: emissiveName, data: atlas.emissivePng, note: "統合アトラス（sheet）。同期ペア発光マップ" }] : []),
    ...flowFiles("sheet"),
    ...(atlas.webp ? [{ name: `${name}.sheet.webp`, data: atlas.webp, note: "統合アトラス（sheet）。WebP 形式" }] : []),
    { name: `${name}.sheet.json`, data: packedSheetJson(atlas, `${name}.sheet.png`, normalName, emissiveName), note: "統合アトラス（sheet）。アニメーションごとの rects 一覧" },
    ...hitboxFiles,
  ];
}
