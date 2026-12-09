// ゲームエンジン向けの型付きカタログコード生成（Wave 10: `ts|gd`, Wave 16: `cs`＋`hitboxes`）。
// 外部依存ゼロ・完全決定的（同じ入力ならバイト単位で一致）。

import { suggest } from "@fxgraph/core";
import { CliError } from "./errors";
import type { ExportFormat, ExportManifestEntry } from "./export";

export const CODEGEN_TARGETS = ["ts", "gd", "cs"] as const;
export type CodegenTarget = (typeof CODEGEN_TARGETS)[number];

export function parseCodegen(text: string | undefined): CodegenTarget | null {
  if (text === undefined) return null;
  const hit = CODEGEN_TARGETS.find((candidate) => candidate === text);
  if (hit) return hit;
  const near = suggest(text, CODEGEN_TARGETS);
  throw new CliError(
    "E_ARGS",
    "--codegen",
    `--codegen に "${text}" という形式はありません。あるのは ${CODEGEN_TARGETS.join("、")} です。`,
    near ? `--codegen ${near} と書く。` : "--codegen ts、--codegen gd、または --codegen cs と書く。",
  );
}

function toPascalIdent(name: string): string {
  const parts = name
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const joined = parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join("");
  if (!joined) return "FxGraph";
  return /^[0-9]/.test(joined) ? `Fx${joined}` : joined;
}

/** `--codegen-out` 省略時の既定ファイル名。 */
export function defaultCodegenFileName(target: CodegenTarget, atlasName?: string): string {
  if (atlasName) {
    if (target === "ts") return `${atlasName}.catalog.ts`;
    if (target === "gd") return `${atlasName}_catalog.gd`;
    return `${toPascalIdent(atlasName)}Catalog.cs`;
  }
  if (target === "ts") return "fxgraph-catalog.ts";
  if (target === "gd") return "fxgraph_catalog.gd";
  return "FxGraphCatalog.cs";
}

function gdFloat(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return Number.isInteger(rounded) ? `${rounded}.0` : String(rounded);
}

function toConstKey(name: string): string {
  const cleaned = name
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  return /^[0-9]/.test(cleaned) ? `FX_${cleaned}` : cleaned || "FX";
}

function joinRes(resDir: string | null | undefined, file: string): string {
  const base = resDir ?? "res://";
  return `${base.endsWith("/") ? base : `${base}/`}${file}`;
}

/** TypeScript の型付きエフェクトカタログ（Phaser / PixiJS / Web 向け）。 */
export function generateTsCatalog(
  entries: readonly ExportManifestEntry[],
  options: { format: ExportFormat; atlas?: string },
): string {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const unionType = sorted.length > 0 ? sorted.map((e) => JSON.stringify(e.name)).join(" | ") : "never";
  const namesList = sorted.map((e) => `  ${JSON.stringify(e.name)},`).join("\n");
  const recordEntries = sorted
    .map((entry) => {
      const fields = [
        `source: ${JSON.stringify(entry.source)}`,
        `image: ${JSON.stringify(entry.image)}`,
        ...(entry.normalImage ? [`normalImage: ${JSON.stringify(entry.normalImage)}`] : []),
        ...(entry.emissiveImage ? [`emissiveImage: ${JSON.stringify(entry.emissiveImage)}`] : []),
        ...(entry.flowImage ? [`flowImage: ${JSON.stringify(entry.flowImage)}`] : []),
        ...(entry.flowMaxDisp !== undefined ? [`flowMaxDisp: ${entry.flowMaxDisp}`] : []),
        `data: ${JSON.stringify(entry.data)}`,
        `size: [${entry.size[0]}, ${entry.size[1]}]`,
        `frameSize: [${entry.frameSize[0]}, ${entry.frameSize[1]}]`,
        `frames: ${entry.frames}`,
        `fps: ${entry.fps}`,
        ...(entry.frameDurations && entry.frameDurations.length > 0 ? [`frameDurations: [${entry.frameDurations.join(", ")}]`] : []),
        `loop: ${entry.loop}`,
        `anchor: [${entry.anchor[0]}, ${entry.anchor[1]}]`,
        `trimmed: ${entry.trimmed}`,
        `premultiplied: ${entry.premultiplied}`,
        `additive: ${entry.additive}`,
        ...(entry.events && entry.events.length > 0
          ? [`events: [${entry.events.map((e) => `{ frame: ${e.frame}, name: ${JSON.stringify(e.name)} }`).join(", ")}]`]
          : []),
        ...(entry.clips && entry.clips.length > 0
          ? [`clips: [${entry.clips.map((c) => `{ name: ${JSON.stringify(c.name)}, from: ${c.from}, to: ${c.to}, loop: ${c.loop} }`).join(", ")}]`]
          : []),
        ...(entry.hitboxes && entry.hitboxes.length > 0
          ? [
              `hitboxes: [${entry.hitboxes
                .map(
                  (h) =>
                    `{ frame: ${h.frame}, empty: ${h.empty}, x: ${h.x}, y: ${h.y}, w: ${h.w}, h: ${h.h}, relX: ${h.relX}, relY: ${h.relY}, cx: ${h.cx}, cy: ${h.cy}, relCx: ${h.relCx}, relCy: ${h.relCy} }`,
                )
                .join(", ")}]`,
            ]
          : []),
        ...(entry.layer ? [`layer: ${JSON.stringify(entry.layer)}`] : []),
      ];
      return `  ${JSON.stringify(entry.name)}: {\n${fields.map((f) => `    ${f},`).join("\n")}\n  },`;
    })
    .join("\n");

  const headerNote = options.atlas ? `atlas: ${options.atlas}, format: ${options.format}` : `format: ${options.format}`;
  return [
    `// Generated by fxgraph (--codegen ts; ${headerNote}). Do not edit by hand.`,
    "",
    `export type FxName = ${unionType};`,
    "",
    `export interface FxEvent {`,
    `  readonly frame: number;`,
    `  readonly name: string;`,
    `}`,
    "",
    `export interface FxClip {`,
    `  readonly name: string;`,
    `  readonly from: number;`,
    `  readonly to: number;`,
    `  readonly loop: boolean;`,
    `}`,
    "",
    `export interface FxHitbox {`,
    `  readonly frame: number;`,
    `  readonly empty: boolean;`,
    `  readonly x: number;`,
    `  readonly y: number;`,
    `  readonly w: number;`,
    `  readonly h: number;`,
    `  readonly relX: number;`,
    `  readonly relY: number;`,
    `  readonly cx: number;`,
    `  readonly cy: number;`,
    `  readonly relCx: number;`,
    `  readonly relCy: number;`,
    `}`,
    "",
    `export interface FxCatalogEntry {`,
    `  readonly source: string;`,
    `  readonly image: string;`,
    `  readonly normalImage?: string;`,
    `  readonly emissiveImage?: string;`,
    `  readonly flowImage?: string;`,
    `  readonly flowMaxDisp?: number;`,
    `  readonly data: string;`,
    `  readonly size: readonly [number, number];`,
    `  readonly frameSize: readonly [number, number];`,
    `  readonly frames: number;`,
    `  readonly fps: number;`,
    `  readonly frameDurations?: readonly number[];`,
    `  readonly loop: boolean;`,
    `  readonly anchor: readonly [number, number];`,
    `  readonly trimmed: boolean;`,
    `  readonly premultiplied: boolean;`,
    `  readonly additive: boolean;`,
    `  readonly events?: readonly FxEvent[];`,
    `  readonly clips?: readonly FxClip[];`,
    `  readonly hitboxes?: readonly FxHitbox[];`,
    `  readonly layer?: "front" | "back";`,
    `}`,
    "",
    `export const FX_FORMAT = ${JSON.stringify(options.format)} as const;`,
    ...(options.atlas ? [`export const FX_ATLAS = ${JSON.stringify(options.atlas)} as const;`] : []),
    `export const FX_NAMES: readonly FxName[] = [${sorted.length > 0 ? `\n${namesList}\n` : ""}];`,
    "",
    `export const FX_CATALOG = {${sorted.length > 0 ? `\n${recordEntries}\n` : ""}} as const satisfies Record<FxName, FxCatalogEntry>;`,
    "",
  ].join("\n");
}

/** Godot 4 GDScript カタログ（`AnimatedSprite2D` / `SpriteFrames` 向け）。 */
export function generateGdCatalog(
  entries: readonly ExportManifestEntry[],
  options: { format: ExportFormat; resDir?: string | null; atlas?: string },
): string {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const usedConst = new Set<string>();
  const constLines: string[] = [];
  for (const entry of sorted) {
    let key = toConstKey(entry.name);
    let suffix = 2;
    while (usedConst.has(key)) {
      key = `${toConstKey(entry.name)}_${suffix++}`;
    }
    usedConst.add(key);
    constLines.push(`const ${key} := ${JSON.stringify(entry.name)}`);
  }

  const dictEntries = sorted
    .map((entry) => {
      const offX = (0.5 - entry.anchor[0]) * entry.frameSize[0];
      const offY = (0.5 - entry.anchor[1]) * entry.frameSize[1];
      const fields = [
        `"source": ${JSON.stringify(entry.source)}`,
        `"resource": ${JSON.stringify(joinRes(options.resDir, entry.data))}`,
        `"image": ${JSON.stringify(joinRes(options.resDir, entry.image))}`,
        ...(entry.normalImage ? [`"normal_image": ${JSON.stringify(joinRes(options.resDir, entry.normalImage))}`] : []),
        ...(entry.emissiveImage ? [`"emissive_image": ${JSON.stringify(joinRes(options.resDir, entry.emissiveImage))}`] : []),
        ...(entry.flowImage ? [`"flow_image": ${JSON.stringify(joinRes(options.resDir, entry.flowImage))}`] : []),
        ...(entry.flowMaxDisp !== undefined ? [`"flow_max_disp": ${gdFloat(entry.flowMaxDisp)}`] : []),
        `"animation": ${JSON.stringify(options.atlas ? entry.name : "default")}`,
        `"frames": ${entry.frames}`,
        `"fps": ${gdFloat(entry.fps)}`,
        ...(entry.frameDurations && entry.frameDurations.length > 0 ? [`"frame_durations": [${entry.frameDurations.map(gdFloat).join(", ")}]`] : []),
        `"loop": ${entry.loop ? "true" : "false"}`,
        `"frame_size": Vector2i(${entry.frameSize[0]}, ${entry.frameSize[1]})`,
        `"anchor": Vector2(${gdFloat(entry.anchor[0])}, ${gdFloat(entry.anchor[1])})`,
        `"offset": Vector2(${gdFloat(offX)}, ${gdFloat(offY)})`,
        `"additive": ${entry.additive ? "true" : "false"}`,
        ...(entry.events && entry.events.length > 0
          ? [`"events": [${entry.events.map((e) => `{"frame": ${e.frame}, "name": ${JSON.stringify(e.name)}}`).join(", ")}]`]
          : []),
        ...(entry.clips && entry.clips.length > 0
          ? [`"clips": [${entry.clips.map((c) => `{"name": ${JSON.stringify(c.name)}, "from": ${c.from}, "to": ${c.to}, "loop": ${c.loop ? "true" : "false"}}`).join(", ")}]`]
          : []),
        ...(entry.hitboxes && entry.hitboxes.length > 0
          ? [
              `"hitboxes": [${entry.hitboxes
                .map(
                  (h) =>
                    `{"frame": ${h.frame}, "empty": ${h.empty ? "true" : "false"}, "rect": Rect2i(${h.x}, ${h.y}, ${h.w}, ${h.h}), "rel": Vector2(${gdFloat(h.relX)}, ${gdFloat(h.relY)}), "centroid": Vector2(${gdFloat(h.relCx)}, ${gdFloat(h.relCy)})}`,
                )
                .join(", ")}]`,
            ]
          : []),
        ...(entry.layer ? [`"layer": ${JSON.stringify(entry.layer)}`] : []),
      ];
      return `\t${JSON.stringify(entry.name)}: {\n${fields.map((f) => `\t\t${f},`).join("\n")}\n\t},`;
    })
    .join("\n");

  const headerNote = options.atlas ? `atlas: ${options.atlas}, format: ${options.format}` : `format: ${options.format}`;
  return [
    `# Generated by fxgraph (--codegen gd; ${headerNote}). Do not edit by hand.`,
    `extends RefCounted`,
    "",
    `const FORMAT := ${JSON.stringify(options.format)}`,
    ...(options.atlas ? [`const ATLAS := ${JSON.stringify(options.atlas)}`] : []),
    ...(constLines.length > 0 ? ["", ...constLines] : []),
    "",
    `const CATALOG := {${sorted.length > 0 ? `\n${dictEntries}\n` : ""}}`,
    "",
  ].join("\n");
}

function csFloat(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return `${rounded}f`;
}

/** Unity C# 型付きエフェクトカタログ（`--codegen cs`・Wave 16）。 */
export function generateCsCatalog(
  entries: readonly ExportManifestEntry[],
  options: { format: ExportFormat; atlas?: string },
): string {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const className = options.atlas ? `${toPascalIdent(options.atlas)}Catalog` : "FxGraphCatalog";
  const headerNote = options.atlas ? `atlas: ${options.atlas}, format: ${options.format}` : `format: ${options.format}`;

  const usedConst = new Set<string>();
  const constLines: string[] = [];
  for (const entry of sorted) {
    let key = toPascalIdent(entry.name);
    let suffix = 2;
    while (usedConst.has(key)) key = `${toPascalIdent(entry.name)}${suffix++}`;
    usedConst.add(key);
    constLines.push(`        public const string ${key} = ${JSON.stringify(entry.name)};`);
  }

  const dictEntries = sorted
    .map((entry) => {
      const durations =
        entry.frameDurations && entry.frameDurations.length > 0
          ? `new float[] { ${entry.frameDurations.map(csFloat).join(", ")} }`
          : "Array.Empty<float>()";
      const events =
        entry.events && entry.events.length > 0
          ? `new FxEvent[] { ${entry.events.map((e) => `new FxEvent(${e.frame}, ${JSON.stringify(e.name)})`).join(", ")} }`
          : "Array.Empty<FxEvent>()";
      const clips =
        entry.clips && entry.clips.length > 0
          ? `new FxClip[] { ${entry.clips.map((c) => `new FxClip(${JSON.stringify(c.name)}, ${c.from}, ${c.to}, ${c.loop ? "true" : "false"})`).join(", ")} }`
          : "Array.Empty<FxClip>()";
      const hitboxes =
        entry.hitboxes && entry.hitboxes.length > 0
          ? `new FxHitbox[] { ${entry.hitboxes
              .map(
                (h) =>
                  `new FxHitbox(${h.frame}, ${h.empty ? "true" : "false"}, ${h.x}, ${h.y}, ${h.w}, ${h.h}, ${csFloat(h.relX)}, ${csFloat(h.relY)}, ${csFloat(h.relCx)}, ${csFloat(h.relCy)})`,
              )
              .join(", ")} }`
          : "Array.Empty<FxHitbox>()";
      return [
        `            [${JSON.stringify(entry.name)}] = new FxEffectMeta(`,
        `                name: ${JSON.stringify(entry.name)},`,
        `                source: ${JSON.stringify(entry.source)},`,
        `                image: ${JSON.stringify(entry.image)},`,
        `                normalImage: ${entry.normalImage ? JSON.stringify(entry.normalImage) : "null"},`,
        `                emissiveImage: ${entry.emissiveImage ? JSON.stringify(entry.emissiveImage) : "null"},`,
        `                data: ${JSON.stringify(entry.data)},`,
        `                sheetWidth: ${entry.size[0]},`,
        `                sheetHeight: ${entry.size[1]},`,
        `                frameWidth: ${entry.frameSize[0]},`,
        `                frameHeight: ${entry.frameSize[1]},`,
        `                frames: ${entry.frames},`,
        `                fps: ${csFloat(entry.fps)},`,
        `                loop: ${entry.loop ? "true" : "false"},`,
        `                anchorX: ${csFloat(entry.anchor[0])},`,
        `                anchorY: ${csFloat(entry.anchor[1])},`,
        `                trimmed: ${entry.trimmed ? "true" : "false"},`,
        `                premultiplied: ${entry.premultiplied ? "true" : "false"},`,
        `                additive: ${entry.additive ? "true" : "false"},`,
        `                frameDurations: ${durations},`,
        `                events: ${events},`,
        `                clips: ${clips},`,
        `                hitboxes: ${hitboxes},`,
        `                layer: ${entry.layer ? JSON.stringify(entry.layer) : "null"}`,
        `            ),`,
      ].join("\n");
    })
    .join("\n");

  return [
    `// Generated by fxgraph (--codegen cs; ${headerNote}). Do not edit by hand.`,
    `using System;`,
    `using System.Collections.Generic;`,
    "",
    `namespace FxGraph`,
    `{`,
    `    public readonly struct FxEvent`,
    `    {`,
    `        public readonly int Frame;`,
    `        public readonly string Name;`,
    `        public FxEvent(int frame, string name) { Frame = frame; Name = name; }`,
    `    }`,
    "",
    `    public readonly struct FxClip`,
    `    {`,
    `        public readonly string Name;`,
    `        public readonly int From;`,
    `        public readonly int To;`,
    `        public readonly bool Loop;`,
    `        public FxClip(string name, int from, int to, bool loop) { Name = name; From = from; To = to; Loop = loop; }`,
    `    }`,
    "",
    `    public readonly struct FxHitbox`,
    `    {`,
    `        public readonly int Frame;`,
    `        public readonly bool Empty;`,
    `        public readonly int X;`,
    `        public readonly int Y;`,
    `        public readonly int Width;`,
    `        public readonly int Height;`,
    `        public readonly float RelX;`,
    `        public readonly float RelY;`,
    `        public readonly float RelCx;`,
    `        public readonly float RelCy;`,
    `        public FxHitbox(int frame, bool empty, int x, int y, int width, int height, float relX, float relY, float relCx, float relCy)`,
    `        {`,
    `            Frame = frame; Empty = empty; X = x; Y = y; Width = width; Height = height;`,
    `            RelX = relX; RelY = relY; RelCx = relCx; RelCy = relCy;`,
    `        }`,
    `    }`,
    "",
    `    public sealed class FxEffectMeta`,
    `    {`,
    `        public string Name { get; }`,
    `        public string Source { get; }`,
    `        public string Image { get; }`,
    `        public string NormalImage { get; }`,
    `        public string EmissiveImage { get; }`,
    `        public string Data { get; }`,
    `        public int SheetWidth { get; }`,
    `        public int SheetHeight { get; }`,
    `        public int FrameWidth { get; }`,
    `        public int FrameHeight { get; }`,
    `        public int Frames { get; }`,
    `        public float Fps { get; }`,
    `        public bool Loop { get; }`,
    `        public float AnchorX { get; }`,
    `        public float AnchorY { get; }`,
    `        public bool Trimmed { get; }`,
    `        public bool Premultiplied { get; }`,
    `        public bool Additive { get; }`,
    `        public IReadOnlyList<float> FrameDurations { get; }`,
    `        public IReadOnlyList<FxEvent> Events { get; }`,
    `        public IReadOnlyList<FxClip> Clips { get; }`,
    `        public IReadOnlyList<FxHitbox> Hitboxes { get; }`,
    `        public string Layer { get; }`,
    `        public FxEffectMeta(string name, string source, string image, string normalImage, string emissiveImage, string data, int sheetWidth, int sheetHeight, int frameWidth, int frameHeight, int frames, float fps, bool loop, float anchorX, float anchorY, bool trimmed, bool premultiplied, bool additive, IReadOnlyList<float> frameDurations, IReadOnlyList<FxEvent> events, IReadOnlyList<FxClip> clips, IReadOnlyList<FxHitbox> hitboxes, string layer)`,
    `        {`,
    `            Name = name; Source = source; Image = image; NormalImage = normalImage; EmissiveImage = emissiveImage; Data = data;`,
    `            SheetWidth = sheetWidth; SheetHeight = sheetHeight; FrameWidth = frameWidth; FrameHeight = frameHeight;`,
    `            Frames = frames; Fps = fps; Loop = loop; AnchorX = anchorX; AnchorY = anchorY;`,
    `            Trimmed = trimmed; Premultiplied = premultiplied; Additive = additive;`,
    `            FrameDurations = frameDurations; Events = events; Clips = clips; Hitboxes = hitboxes; Layer = layer;`,
    `        }`,
    `    }`,
    "",
    `    public static class ${className}`,
    `    {`,
    `        public const string Format = ${JSON.stringify(options.format)};`,
    ...(options.atlas ? [`        public const string Atlas = ${JSON.stringify(options.atlas)};`] : []),
    ...(constLines.length > 0 ? ["", ...constLines] : []),
    "",
    `        public static readonly string[] Names = new string[] { ${sorted.map((e) => JSON.stringify(e.name)).join(", ")} };`,
    "",
    `        public static readonly IReadOnlyDictionary<string, FxEffectMeta> Effects = new Dictionary<string, FxEffectMeta>`,
    `        {`,
    ...(sorted.length > 0 ? [dictEntries] : []),
    `        };`,
    `    }`,
    `}`,
    "",
  ].join("\n");
}

export function generateCatalogCode(
  target: CodegenTarget,
  entries: readonly ExportManifestEntry[],
  options: { format: ExportFormat; resDir?: string | null; atlas?: string },
): string {
  if (target === "ts") return generateTsCatalog(entries, options);
  if (target === "cs") return generateCsCatalog(entries, options);
  return generateGdCatalog(entries, options);
}

/** `--runtime` で同梱生成するゼロ依存プレイヤーの既定ファイル名（Wave 18）。 */
export function defaultRuntimeFileName(target: CodegenTarget): string {
  if (target === "ts") return "fxgraph-player.ts";
  if (target === "gd") return "fxgraph_player.gd";
  return "FxGraphPlayer.cs";
}

/**
 * 書き出したカタログとペアでそのままゲームへ組み込めるゼロ依存ランタイムプレイヤーを生成する（Wave 18）。
 * clips（intro→loop→outro 遷移）・可変 frameDurations・events 発火・hitboxes 取得・front/back 2 層同期・anchor 補正を内包する。
 */
export function generateRuntimePlayer(target: CodegenTarget, options: { catalogFile?: string; atlas?: string } = {}): string {
  if (target === "ts") {
    const catalogImport = (options.catalogFile ?? defaultCodegenFileName("ts", options.atlas)).replace(/\.ts$/, "");
    return `// Generated by fxgraph (--runtime ts). Zero-dependency runtime player for Phaser / PixiJS / Canvas2D.
import { FX_CATALOG, type FxCatalogEntry, type FxClip, type FxEvent, type FxHitbox, type FxName } from "./${catalogImport}";

export interface FxPlayOptions {
  /** 再生するクリップ名（省略時は全フレーム再生）。 */
  clip?: string;
  /** クリップを連続再生するキュー（例: ["cast", "fly", "impact"]）。 */
  sequence?: readonly string[];
  /** ループの上書き（省略時はクリップまたはカタログ既定値）。 */
  loop?: boolean;
  /** 再生速度倍率（既定 1.0）。 */
  speed?: number;
  onEvent?: (event: FxEvent, frame: number) => void;
  onHitbox?: (hitbox: FxHitbox | null, frame: number) => void;
  onComplete?: () => void;
}

export class FxGraphPlayer {
  readonly entry: FxCatalogEntry;
  readonly backEntry: FxCatalogEntry | null;
  private frame = 0;
  private elapsed = 0;
  private playing = false;
  private loop = false;
  private speed = 1;
  private rangeFrom = 0;
  private rangeTo = 0;
  private queue: string[] = [];
  private firedInFrame = new Set<string>();
  private opts: FxPlayOptions = {};

  constructor(readonly name: FxName) {
    this.entry = FX_CATALOG[name];
    const backKey = (name.endsWith("-front") ? name.replace(/-front$/, "-back") : \`\${name}-back\`) as FxName;
    this.backEntry = Object.prototype.hasOwnProperty.call(FX_CATALOG, backKey) ? FX_CATALOG[backKey] : null;
    this.rangeTo = Math.max(0, this.entry.frames - 1);
    this.loop = this.entry.loop;
  }

  play(options: FxPlayOptions = {}): this {
    this.opts = options;
    this.speed = options.speed ?? 1;
    this.queue = options.sequence ? [...options.sequence] : [];
    if (this.queue.length > 0) {
      this.startClip(this.queue.shift()!, options.loop);
    } else if (options.clip) {
      this.startClip(options.clip, options.loop);
    } else {
      this.rangeFrom = 0;
      this.rangeTo = Math.max(0, this.entry.frames - 1);
      this.loop = options.loop ?? this.entry.loop;
      this.frame = this.rangeFrom;
      this.elapsed = 0;
      this.playing = true;
      this.firedInFrame.clear();
      this.emitFrameHooks();
    }
    return this;
  }

  private startClip(clipName: string, loopOverride?: boolean): void {
    const clip: FxClip | undefined = this.entry.clips?.find((c) => c.name === clipName);
    this.rangeFrom = clip ? clip.from : 0;
    this.rangeTo = clip ? clip.to : Math.max(0, this.entry.frames - 1);
    this.loop = loopOverride ?? (clip ? clip.loop : this.entry.loop);
    this.frame = this.rangeFrom;
    this.elapsed = 0;
    this.playing = true;
    this.firedInFrame.clear();
    this.emitFrameHooks();
  }

  /** 毎フレーム呼ぶ（dtSec は経過秒数）。フレームが進んだら true を返す。 */
  update(dtSec: number): boolean {
    if (!this.playing || dtSec <= 0) return false;
    this.elapsed += dtSec * Math.max(0.01, this.speed);
    let advanced = false;
    while (this.playing) {
      const mult = this.entry.frameDurations?.[this.frame] ?? 1;
      const stepSec = Math.max(1e-4, mult / Math.max(1, this.entry.fps));
      if (this.elapsed < stepSec) break;
      this.elapsed -= stepSec;
      advanced = true;
      if (this.frame < this.rangeTo) {
        this.frame++;
        this.firedInFrame.clear();
        this.emitFrameHooks();
      } else if (this.queue.length > 0) {
        this.startClip(this.queue.shift()!);
      } else if (this.loop) {
        this.frame = this.rangeFrom;
        this.firedInFrame.clear();
        this.emitFrameHooks();
      } else {
        this.playing = false;
        this.opts.onComplete?.();
        break;
      }
    }
    return advanced;
  }

  get currentFrame(): number { return this.frame; }
  get isPlaying(): boolean { return this.playing; }
  get anchorOffset(): readonly [number, number] {
    return [(0.5 - this.entry.anchor[0]) * this.entry.frameSize[0], (0.5 - this.entry.anchor[1]) * this.entry.frameSize[1]];
  }
  get currentHitbox(): FxHitbox | null {
    const hb = this.entry.hitboxes?.[this.frame];
    return hb && !hb.empty ? hb : null;
  }

  /** PixiJS / Phaser 用の現在フレーム名（TexturePacker 形式）。 */
  get currentFrameName(): string {
    const digits = this.entry.frames > 100 ? 3 : 2;
    return \`\${this.name}_\${String(this.frame).padStart(digits, "0")}\`;
  }

  private emitFrameHooks(): void {
    if (this.entry.events) {
      for (const ev of this.entry.events) {
        if (ev.frame === this.frame && !this.firedInFrame.has(ev.name)) {
          this.firedInFrame.add(ev.name);
          this.opts.onEvent?.(ev, this.frame);
        }
      }
    }
    if (this.opts.onHitbox) this.opts.onHitbox(this.currentHitbox, this.frame);
  }
}
`;
  }

  if (target === "gd") {
    const catalogPath = options.catalogFile ?? defaultCodegenFileName("gd", options.atlas);
    return `# Generated by fxgraph (--runtime gd). Zero-dependency Godot 4 Node2D player.
# Supports front/back 2-layer sorting, clips (intro->loop->outro), events signals, hitboxes, additive material.
class_name FxGraphPlayer
extends Node2D

signal event_triggered(event_name: String, frame: int)
signal hitbox_changed(rect: Rect2, empty: bool, frame: int)
signal finished

const FxCatalog = preload("./${catalogPath}")

@export var effect_name: String = ""
@export var back_z_index: int = -1
@export var front_z_index: int = 1

var front_sprite: AnimatedSprite2D
var back_sprite: AnimatedSprite2D
var _meta: Dictionary = {}
var _clip_queue: Array[String] = []
var _last_frame: int = -1

func _ready() -> void:
\tfront_sprite = AnimatedSprite2D.new()
\tfront_sprite.z_index = front_z_index
\tadd_child(front_sprite)
\tback_sprite = AnimatedSprite2D.new()
\tback_sprite.z_index = back_z_index
\tback_sprite.visible = false
\tadd_child(back_sprite)
\tfront_sprite.frame_changed.connect(_on_frame_changed)
\tfront_sprite.animation_finished.connect(_on_anim_finished)
\tif effect_name != "":
\t\tplay_fx(effect_name)

func play_fx(fx_name: String, clip: String = "", sequence: Array[String] = []) -> void:
\tif not FxCatalog.CATALOG.has(fx_name):
\t\tpush_error("FxGraphPlayer: unknown effect '%s'" % fx_name)
\t\treturn
\t_meta = FxCatalog.CATALOG[fx_name]
\t_last_frame = -1
\t_clip_queue = sequence.duplicate()
\tvar frames_res := load(String(_meta["resource"])) as SpriteFrames
\tfront_sprite.sprite_frames = frames_res
\tfront_sprite.offset = _meta.get("offset", Vector2.ZERO)
\tif bool(_meta.get("additive", false)):
\t\tvar mat := CanvasItemMaterial.new()
\t\tmat.blend_mode = CanvasItemMaterial.BLEND_MODE_ADD
\t\tfront_sprite.material = mat
\telse:
\t\tfront_sprite.material = null
\t# Optional 2-layer back sprite synchronization
\tvar back_key := fx_name.replace("-front", "-back") if fx_name.ends_with("-front") else fx_name + "-back"
\tif FxCatalog.CATALOG.has(back_key):
\t\tvar bmeta: Dictionary = FxCatalog.CATALOG[back_key]
\t\tback_sprite.sprite_frames = load(String(bmeta["resource"])) as SpriteFrames
\t\tback_sprite.offset = bmeta.get("offset", Vector2.ZERO)
\t\tback_sprite.material = front_sprite.material
\t\tback_sprite.visible = true
\telse:
\t\tback_sprite.visible = false
\tvar anim := String(_meta.get("animation", "default"))
\tif _clip_queue.size() > 0:
\t\tanim = _clip_queue.pop_front()
\telif clip != "":
\t\tanim = clip
\tfront_sprite.play(anim)
\tif back_sprite.visible and back_sprite.sprite_frames and back_sprite.sprite_frames.has_animation(anim):
\t\tback_sprite.play(anim)
\t_on_frame_changed()

func _on_frame_changed() -> void:
\tvar f := front_sprite.frame
\tif f == _last_frame:
\t\treturn
\t_last_frame = f
\tif _meta.has("events"):
\t\tfor ev in _meta["events"]:
\t\t\tif int(ev["frame"]) == f:
\t\t\t\tevent_triggered.emit(String(ev["name"]), f)
\tif _meta.has("hitboxes") and f < _meta["hitboxes"].size():
\t\tvar hb: Dictionary = _meta["hitboxes"][f]
\t\tvar r: Rect2i = hb["rect"]
\t\tvar rel: Vector2 = hb["rel"]
\t\thitbox_changed.emit(Rect2(rel, Vector2(r.size)), bool(hb["empty"]), f)

func _on_anim_finished() -> void:
\tif _clip_queue.size() > 0:
\t\tvar next_clip: String = _clip_queue.pop_front()
\t\tfront_sprite.play(next_clip)
\t\tif back_sprite.visible and back_sprite.sprite_frames and back_sprite.sprite_frames.has_animation(next_clip):
\t\t\tback_sprite.play(next_clip)
\telse:
\t\tfinished.emit()
`;
  }

  // Unity C# MonoBehaviour
  const catalogClass = options.atlas ? `${toPascalIdent(options.atlas)}Catalog` : "FxGraphCatalog";
  return `// Generated by fxgraph (--runtime cs). Zero-dependency Unity MonoBehaviour runtime player.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace FxGraph.Generated
{
    public sealed class FxGraphPlayer : MonoBehaviour
    {
        [Header("Sprites")]
        public SpriteRenderer frontRenderer;
        public SpriteRenderer backRenderer;
        public BoxCollider2D hitboxCollider;
        public float pixelsPerUnit = 100f;

        public event Action<string, int> OnFxEvent;
        public event Action OnCompleted;

        private FxEffectMeta _meta;
        private Sprite[] _frontSprites;
        private Sprite[] _backSprites;
        private readonly Queue<string> _clipQueue = new Queue<string>();
        private int _frame;
        private int _rangeFrom;
        private int _rangeTo;
        private bool _loop;
        private bool _playing;
        private float _elapsed;

        public void Play(string effectName, Sprite[] frontSprites, Sprite[] backSprites = null, string clip = null, IEnumerable<string> sequence = null)
        {
            if (!${catalogClass}.Effects.TryGetValue(effectName, out _meta))
            {
                Debug.LogError($"FxGraphPlayer: unknown effect '{effectName}'");
                return;
            }
            _frontSprites = frontSprites;
            _backSprites = backSprites;
            _clipQueue.Clear();
            if (sequence != null) foreach (var c in sequence) _clipQueue.Enqueue(c);

            if (_clipQueue.Count > 0) StartClip(_clipQueue.Dequeue());
            else if (!string.IsNullOrEmpty(clip)) StartClip(clip);
            else
            {
                _rangeFrom = 0;
                _rangeTo = Mathf.Max(0, _meta.Frames - 1);
                _loop = _meta.Loop;
                BeginRange();
            }
        }

        private void StartClip(string clipName)
        {
            _rangeFrom = 0;
            _rangeTo = Mathf.Max(0, _meta.Frames - 1);
            _loop = _meta.Loop;
            if (_meta.Clips != null)
            {
                for (int i = 0; i < _meta.Clips.Count; i++)
                {
                    if (_meta.Clips[i].Name == clipName)
                    {
                        _rangeFrom = _meta.Clips[i].From;
                        _rangeTo = _meta.Clips[i].To;
                        _loop = _meta.Clips[i].Loop;
                        break;
                    }
                }
            }
            BeginRange();
        }

        private void BeginRange()
        {
            _frame = _rangeFrom;
            _elapsed = 0f;
            _playing = true;
            ApplyFrame();
        }

        private void Update()
        {
            if (!_playing || _meta == null) return;
            _elapsed += Time.deltaTime;
            float mult = (_meta.FrameDurations != null && _frame < _meta.FrameDurations.Count) ? _meta.FrameDurations[_frame] : 1f;
            float step = Mathf.Max(0.0001f, mult / Mathf.Max(1f, _meta.Fps));
            while (_playing && _elapsed >= step)
            {
                _elapsed -= step;
                if (_frame < _rangeTo)
                {
                    _frame++;
                    ApplyFrame();
                }
                else if (_clipQueue.Count > 0)
                {
                    StartClip(_clipQueue.Dequeue());
                }
                else if (_loop)
                {
                    _frame = _rangeFrom;
                    ApplyFrame();
                }
                else
                {
                    _playing = false;
                    OnCompleted?.Invoke();
                }
            }
        }

        private void ApplyFrame()
        {
            if (frontRenderer != null && _frontSprites != null && _frame < _frontSprites.Length)
                frontRenderer.sprite = _frontSprites[_frame];
            if (backRenderer != null && _backSprites != null && _frame < _backSprites.Length)
                backRenderer.sprite = _backSprites[_frame];

            if (hitboxCollider != null && _meta.Hitboxes != null && _frame < _meta.Hitboxes.Count)
            {
                var hb = _meta.Hitboxes[_frame];
                hitboxCollider.enabled = !hb.Empty;
                if (!hb.Empty)
                {
                    float ppu = Mathf.Max(1f, pixelsPerUnit);
                    hitboxCollider.size = new Vector2(hb.Width / ppu, hb.Height / ppu);
                    hitboxCollider.offset = new Vector2((hb.RelX + hb.Width * 0.5f) / ppu, -(hb.RelY + hb.Height * 0.5f) / ppu);
                }
            }

            if (_meta.Events != null)
            {
                for (int i = 0; i < _meta.Events.Count; i++)
                {
                    if (_meta.Events[i].Frame == _frame)
                        OnFxEvent?.Invoke(_meta.Events[i].Name, _frame);
                }
            }
        }
    }
}
`;
}
