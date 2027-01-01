import { mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MAX_SHEET_SIZE,
  compileGraph,
  computeOpticalFlowFrames,
  extractAllHitboxes,
  extrudeRectPixels,
  frameTrimBox,
  packAtlasRects,
  parseJson,
  registry,
  suggest,
  validateText,
  type CompiledGraph,
  type JsonValue,
  type SheetPacker,
} from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { frameSliceHash } from "../cache";
import { defaultCodegenFileName, defaultRuntimeFileName, generateCatalogCode, generateRuntimePlayer, parseCodegen, type CodegenTarget } from "../codegen";
import { CliError } from "../errors";
import {
  EXPORT_FORMATS,
  findGodotProject,
  manifestJson,
  packedExportFiles,
  type ExportFormat,
  type ExportManifestEntry,
  type PackedAtlas,
  type PackedAtlasEntry,
} from "../export";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { encodeIndexedPng, encodePng } from "../png";
import { parseVariants, type VariantSpec } from "../variants";
import {
  estimateTrimSavingsPercent,
  formatByteReductionGuide,
  parseWebpModeOption,
  parseWebpQualityOption,
  prepareWebpEncode,
  type WebpMode,
} from "../webp";
import { writeOutput as writeFileSync } from "../watch-files";
import { applyOverrides, expandPaths, extractGraphVariants, graphName, parseHitboxThreshold, parseQuantizeOption, parseScale } from "./render";

const USAGE =
  "`fxgraph pack <file または フォルダ>... --out <dir> [--name <atlas>] [--format sheet|texturepacker|godot|aseprite|unity] [--variant <名前>:<k>=<v>,...]... [--all-variants] [--trim] [--dedupe] [--webp] [--webp-quality <1-100>] [--webp-mode lossy|near-lossless|lossless] [--packer shelf|maxrects] [--extrude <px>] [--max-size <n>] [--padding <n>] [--margin <n>] [--pot] [--scale <n>] [--jobs <n>] [--manifest <file>] [--codegen ts|gd|cs [--codegen-out <file>]]` の形で実行する。";

export function parsePackerOption(text: string | undefined): SheetPacker {
  if (text === undefined || text === "shelf") return "shelf";
  if (text === "maxrects") return "maxrects";
  throw new CliError("E_ARGS", "--packer", `--packer に "${text}" という詰め方はありません。使えるのは shelf、maxrects です。`);
}

function parseNonNegInt(text: string | undefined, flag: string, fallback: number, max = 64): number {
  if (text === undefined) return fallback;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw new CliError("E_ARGS", flag, `${flag} は 0〜${max} の整数です（実際は ${text}）。`);
  }
  return n;
}

function parseMaxSize(text: string | undefined): number {
  if (text === undefined) return MAX_SHEET_SIZE;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 64 || n > MAX_SHEET_SIZE) {
    throw new CliError("E_ARGS", "--max-size", `--max-size は 64〜${MAX_SHEET_SIZE} の整数です（実際は ${text}）。`);
  }
  return n;
}

export function parsePackFormat(text: string | undefined): ExportFormat {
  if (text === undefined) return "sheet";
  const format = EXPORT_FORMATS.find((candidate) => candidate === text);
  if (format) return format;
  const near = suggest(text, EXPORT_FORMATS);
  throw new CliError("E_ARGS", "--format", `--format に "${text}" という形式はありません。あるのは ${EXPORT_FORMATS.join("、")} です。`, near ? `--format ${near} と書く。` : undefined);
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
}

export interface PreparedPackJob {
  file: string;
  name: string;
  graph: CompiledGraph;
  json: JsonValue;
  images: ImageStore;
}

export interface RawPackEntry {
  name: string;
  source: string;
  width: number;
  height: number;
  fps: number;
  frameDurations?: readonly number[];
  loop: boolean;
  anchor: readonly [number, number];
  events?: readonly { readonly frame: number; readonly name: string }[];
  clips?: readonly { readonly name: string; readonly from: number; readonly to: number; readonly loop: boolean }[];
  frames: Uint8Array[];
  normalFrames?: Uint8Array[] | null;
  flowFrames?: Uint8Array[] | null;
  emissiveFrames?: Uint8Array[] | null;
  layer?: "front" | "back";
}

interface FrameSlice {
  entryIndex: number;
  frameIndex: number;
  rgba: Uint8Array;
  normalRgba: Uint8Array | null;
  flowRgba: Uint8Array | null;
  emissiveRgba: Uint8Array | null;
  srcWidth: number;
  srcHeight: number;
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
}

export interface PackWriteOptions {
  outDir: string;
  atlasName: string;
  format: ExportFormat;
  resDir: string | null;
  trim: boolean;
  dedupe: boolean;
  webp: boolean;
  webpQuality?: number;
  webpMode?: WebpMode;
  maxSize: number;
  padding: number;
  margin: number;
  extrude?: number;
  packer?: SheetPacker;
  powerOfTwo: boolean;
  scale: number;
  quantize?: number;
  hitboxes?: boolean;
  hitboxThreshold?: number;
  flow?: boolean;
  manifest?: string;
  codegen: CodegenTarget | null;
  codegenOut?: string;
  runtime?: boolean;
  encodeWebp?: (rgba: Uint8Array, width: number, height: number, quality?: number) => Promise<Buffer>;
}

interface BuiltPage {
  atlas: PackedAtlas;
  rgba: Uint8Array;
  uniqueCount: number;
  totalSlices: number;
}

/** 1 ページ分のエントリ群を棚詰め合成する。maxSize に収まらない場合は null を返す。 */
function buildAtlasPage(
  pageName: string,
  pageEntries: readonly RawPackEntry[],
  opts: {
    trim: boolean;
    dedupe: boolean;
    padding: number;
    margin: number;
    extrude: number;
    packer: SheetPacker;
    powerOfTwo: boolean;
    scale: number;
    maxSize: number;
    quantize?: number;
    hitboxes?: boolean;
    hitboxThreshold?: number;
    flow?: boolean;
  },
): BuiltPage | null {
  const { trim, dedupe, padding, margin, extrude, packer, powerOfTwo, scale, maxSize, quantize, hitboxes, hitboxThreshold, flow } = opts;
  const hasAnyNormal = pageEntries.some((e) => e.normalFrames && e.normalFrames.length === e.frames.length);
  const hasAnyEmissive = pageEntries.some((e) => e.emissiveFrames && e.emissiveFrames.length === e.frames.length);
  const hasAnyFlow = flow === true || pageEntries.some((e) => e.flowFrames && e.flowFrames.length === e.frames.length);
  const resolvedEntryFlows = hasAnyFlow
    ? pageEntries.map((e) =>
        e.flowFrames && e.flowFrames.length === e.frames.length
          ? e.flowFrames
          : computeOpticalFlowFrames(e.frames, e.width, e.height, e.loop, 8).frames,
      )
    : null;

  const allSlices: FrameSlice[] = [];
  const uniqueSlices: FrameSlice[] = [];
  const sliceToUnique: number[] = [];
  const seenHash = new Map<string, number>();

  pageEntries.forEach((entry, entryIndex) => {
    entry.frames.forEach((rgba, frameIndex) => {
      const [x0, y0, x1, y1] = trim ? frameTrimBox(rgba, entry.width, entry.height, false) : ([0, 0, entry.width, entry.height] as const);
      const srcW = Math.max(1, x1 - x0);
      const srcH = Math.max(1, y1 - y0);
      const normalRgba = entry.normalFrames?.[frameIndex] ?? null;
      const flowRgba = resolvedEntryFlows?.[entryIndex]?.[frameIndex] ?? null;
      const emissiveRgba = entry.emissiveFrames?.[frameIndex] ?? null;
      const slice: FrameSlice = { entryIndex, frameIndex, rgba, normalRgba, flowRgba, emissiveRgba, srcWidth: entry.width, srcHeight: entry.height, srcX: x0, srcY: y0, srcW, srcH };
      allSlices.push(slice);
      if (dedupe) {
        const key = frameSliceHash(rgba, entry.width, x0, y0, srcW, srcH, normalRgba, emissiveRgba);
        const hit = seenHash.get(key);
        if (hit !== undefined) {
          sliceToUnique.push(hit);
        } else {
          const uid = uniqueSlices.length;
          seenHash.set(key, uid);
          uniqueSlices.push(slice);
          sliceToUnique.push(uid);
        }
      } else {
        sliceToUnique.push(uniqueSlices.length);
        uniqueSlices.push(slice);
      }
    });
  });

  const packSizes: [number, number][] = uniqueSlices.map((s) => [s.srcW * scale, s.srcH * scale]);
  const packed = packAtlasRects(packSizes, { padding, margin, extrude, packer, powerOfTwo });
  if (packed.width > maxSize || packed.height > maxSize) return null;

  const pixels = new Uint8Array(packed.width * packed.height * 4);
  const normalPixels = hasAnyNormal ? new Uint8Array(packed.width * packed.height * 4) : null;
  const emissivePixels = hasAnyEmissive ? new Uint8Array(packed.width * packed.height * 4) : null;
  const flowPixels = hasAnyFlow ? new Uint8Array(packed.width * packed.height * 4) : null;
  if (flowPixels) {
    for (let i = 0; i < flowPixels.length; i += 4) {
      flowPixels[i] = 128;
      flowPixels[i + 1] = 128;
      flowPixels[i + 2] = 128;
      flowPixels[i + 3] = 255;
    }
  }

  uniqueSlices.forEach((slice, uid) => {
    const [dstX, dstY, dstW, dstH] = packed.rects[uid]!;
    for (let y = 0; y < slice.srcH; y++) {
      for (let x = 0; x < slice.srcW; x++) {
        const si = ((slice.srcY + y) * slice.srcWidth + (slice.srcX + x)) * 4;
        const r = slice.rgba[si]!;
        const g = slice.rgba[si + 1]!;
        const b = slice.rgba[si + 2]!;
        const a = slice.rgba[si + 3]!;
        const nr = slice.normalRgba ? slice.normalRgba[si]! : 128;
        const ng = slice.normalRgba ? slice.normalRgba[si + 1]! : 128;
        const nb = slice.normalRgba ? slice.normalRgba[si + 2]! : 255;
        const na = slice.normalRgba ? slice.normalRgba[si + 3]! : a;
        const fr = slice.flowRgba ? slice.flowRgba[si]! : 128;
        const fg = slice.flowRgba ? slice.flowRgba[si + 1]! : 128;
        const fb = slice.flowRgba ? slice.flowRgba[si + 2]! : 128;
        const fa = slice.flowRgba ? slice.flowRgba[si + 3]! : 255;
        const er = slice.emissiveRgba ? slice.emissiveRgba[si]! : 0;
        const eg = slice.emissiveRgba ? slice.emissiveRgba[si + 1]! : 0;
        const eb = slice.emissiveRgba ? slice.emissiveRgba[si + 2]! : 0;
        const ea = slice.emissiveRgba ? slice.emissiveRgba[si + 3]! : 0;
        for (let dy = 0; dy < scale; dy++) {
          let di = ((dstY + y * scale + dy) * packed.width + (dstX + x * scale)) * 4;
          for (let dx = 0; dx < scale; dx++) {
            pixels[di] = r;
            pixels[di + 1] = g;
            pixels[di + 2] = b;
            pixels[di + 3] = a;
            if (normalPixels) {
              normalPixels[di] = nr;
              normalPixels[di + 1] = ng;
              normalPixels[di + 2] = nb;
              normalPixels[di + 3] = na;
            }
            if (emissivePixels) {
              emissivePixels[di] = er;
              emissivePixels[di + 1] = eg;
              emissivePixels[di + 2] = eb;
              emissivePixels[di + 3] = ea;
            }
            if (flowPixels) {
              flowPixels[di] = fr;
              flowPixels[di + 1] = fg;
              flowPixels[di + 2] = fb;
              flowPixels[di + 3] = fa;
            }
            di += 4;
          }
        }
      }
    }
    if (extrude > 0) {
      extrudeRectPixels(pixels, packed.width, packed.height, dstX, dstY, dstW, dstH, extrude);
      if (normalPixels) extrudeRectPixels(normalPixels, packed.width, packed.height, dstX, dstY, dstW, dstH, extrude);
      if (emissivePixels) extrudeRectPixels(emissivePixels, packed.width, packed.height, dstX, dstY, dstW, dstH, extrude);
      if (flowPixels) extrudeRectPixels(flowPixels, packed.width, packed.height, dstX, dstY, dstW, dstH, extrude);
    }
  });

  const perEntryRects: [number, number, number, number][][] = pageEntries.map((e) => new Array(e.frames.length));
  const perEntrySourceRects: [number, number, number, number][][] = pageEntries.map((e) => new Array(e.frames.length));
  allSlices.forEach((slice, idx) => {
    const uid = sliceToUnique[idx]!;
    const [dstX, dstY, dstW, dstH] = packed.rects[uid]!;
    perEntryRects[slice.entryIndex]![slice.frameIndex] = [dstX, dstY, dstW, dstH];
    perEntrySourceRects[slice.entryIndex]![slice.frameIndex] = [slice.srcX * scale, slice.srcY * scale, dstW, dstH];
  });

  const entries: PackedAtlasEntry[] = pageEntries.map((entry, idx) => ({
    name: entry.name,
    source: entry.source,
    frameWidth: entry.width * scale,
    frameHeight: entry.height * scale,
    fps: entry.fps,
    ...(entry.frameDurations && entry.frameDurations.length > 0 ? { frameDurations: entry.frameDurations } : {}),
    loop: entry.loop,
    anchor: entry.anchor,
    trimmed: trim,
    rects: perEntryRects[idx]!,
    sourceRects: perEntrySourceRects[idx]!,
    ...(entry.events && entry.events.length > 0 ? { events: entry.events } : {}),
    ...(entry.clips && entry.clips.length > 0 ? { clips: entry.clips } : {}),
    ...(hitboxes
      ? { hitboxes: extractAllHitboxes(entry.frames, entry.width, entry.height, [entry.anchor[0], entry.anchor[1]], hitboxThreshold ?? 0.2) }
      : {}),
    ...(entry.layer ? { layer: entry.layer } : {}),
  }));

  const atlas: PackedAtlas = {
    name: pageName,
    png: quantize !== undefined ? encodeIndexedPng(packed.width, packed.height, pixels, quantize) : encodePng(packed.width, packed.height, pixels),
    ...(normalPixels ? { normalPng: encodePng(packed.width, packed.height, normalPixels) } : {}),
    ...(emissivePixels ? { emissivePng: encodePng(packed.width, packed.height, emissivePixels) } : {}),
    ...(flowPixels ? { flowPng: encodePng(packed.width, packed.height, flowPixels), flowMaxDisp: 8 } : {}),
    width: packed.width,
    height: packed.height,
    trimmed: trim,
    ...(dedupe ? { deduped: true } : {}),
    entries,
  };
  return { atlas, rgba: pixels, uniqueCount: uniqueSlices.length, totalSlices: allSlices.length };
}

/**
 * 描画済みエントリ群を 1 枚またはマルチページのアトラスへ決定的にパックして書き出す（`pack` と `build` で共有）。
 */
export async function writePackedAtlases(
  rawEntries: readonly RawPackEntry[],
  options: PackWriteOptions,
): Promise<{ rows: string[][]; manifestEntries: ExportManifestEntry[]; pages: BuiltPage[]; totalFrames: number; uniqueFrames: number }> {
  const { outDir, atlasName, format, resDir, trim, dedupe, webp, maxSize, padding, margin, powerOfTwo, scale, quantize, hitboxes, hitboxThreshold, flow } = options;
  const extrude = Math.max(0, Math.trunc(options.extrude ?? 0));
  const packer: SheetPacker = options.packer ?? "shelf";
  const pageOpts = {
    trim,
    dedupe,
    padding,
    margin,
    extrude,
    packer,
    powerOfTwo,
    scale,
    maxSize,
    ...(quantize !== undefined ? { quantize } : {}),
    ...(hitboxes ? { hitboxes, hitboxThreshold: hitboxThreshold ?? 0.2 } : {}),
    ...(flow ? { flow: true } : {}),
  };

  // まず全エントリを 1 ページで試す。収まれば既存と完全互換の単一ページ。
  const single = buildAtlasPage(atlasName, rawEntries, pageOpts);
  let builtPages: BuiltPage[];
  if (single) {
    builtPages = [single];
  } else {
    // 収まらない場合はアニメーション単位で決定的マルチページ分割する。
    const buckets: RawPackEntry[][] = [];
    for (const entry of rawEntries) {
      let placed = false;
      for (const bucket of buckets) {
        if (buildAtlasPage("probe", [...bucket, entry], pageOpts) !== null) {
          bucket.push(entry);
          placed = true;
          break;
        }
      }
      if (!placed) {
        if (buildAtlasPage("probe", [entry], pageOpts) === null) {
          throw new CliError(
            "E_EXPORT",
            "--max-size",
            `アニメーション "${entry.name}" 単体でも上限（${maxSize}×${maxSize}px）に収まりません。`,
            "--trim・--dedupe を付けるか、--max-size を上げるか、--scale を下げてください。",
          );
        }
        buckets.push([entry]);
      }
    }
    builtPages = buckets.map((bucket, pageIdx) => {
      const name = buckets.length === 1 ? atlasName : `${atlasName}-${pageIdx}`;
      return buildAtlasPage(name, bucket, pageOpts)!;
    });
  }

  if (webp && options.encodeWebp) {
    const q = options.webpQuality ?? 95;
    const mode = options.webpMode ?? "lossy";
    for (const page of builtPages) {
      const prepared = prepareWebpEncode(page.rgba, q, mode);
      const encoded = await options.encodeWebp(prepared.rgba, page.atlas.width, page.atlas.height, prepared.quality);
      page.atlas = { ...page.atlas, webp: encoded };
    }
  }

  const rows: string[][] = [];
  const manifestEntries: ExportManifestEntry[] = [];
  try {
    mkdirSync(outDir, { recursive: true });
    for (const page of builtPages) {
      const exportedFiles = packedExportFiles(format, page.atlas, { resDir });
      for (const item of exportedFiles) {
        const target = join(outDir, item.name);
        writeFileSync(target, item.data);
        rows.push([
          target,
          item.name.endsWith(".png") || item.name.endsWith(".webp") ? `${page.atlas.width}×${page.atlas.height}` : "",
          item.note,
        ]);
      }
      const imageFile = exportedFiles.find(
        (f) =>
          f.name.endsWith(".png") &&
          !f.name.endsWith("-normal.png") &&
          !f.name.endsWith("-normal.sheet.png") &&
          !f.name.endsWith("-emissive.png") &&
          !f.name.endsWith("-emissive.sheet.png") &&
          !f.name.endsWith("-flow.png") &&
          !f.name.endsWith("-flow.sheet.png"),
      )!.name;
      const normalImage = exportedFiles.find((f) => f.name.endsWith("-normal.png") || f.name.endsWith("-normal.sheet.png"))?.name;
      const emissiveImage = exportedFiles.find((f) => f.name.endsWith("-emissive.png") || f.name.endsWith("-emissive.sheet.png"))?.name;
      const dataFile = exportedFiles.find((f) => (f.name.endsWith(".json") && !f.name.endsWith(".hitboxes.json")) || f.name.endsWith(".tres") || f.name.endsWith(".tpsheet"))!.name;
      for (const entry of page.atlas.entries) {
        manifestEntries.push({
          name: entry.name,
          source: entry.source,
          image: imageFile,
          ...(normalImage ? { normalImage } : {}),
          ...(emissiveImage ? { emissiveImage } : {}),
          data: dataFile,
          size: [page.atlas.width, page.atlas.height],
          frameSize: [entry.frameWidth, entry.frameHeight],
          frames: entry.rects.length,
          fps: entry.fps,
          ...(entry.frameDurations && entry.frameDurations.length > 0 ? { frameDurations: entry.frameDurations } : {}),
          loop: entry.loop,
          anchor: entry.anchor,
          trimmed: entry.trimmed,
          premultiplied: false,
          additive: false,
          ...(entry.events && entry.events.length > 0 ? { events: entry.events } : {}),
          ...(entry.clips && entry.clips.length > 0 ? { clips: entry.clips } : {}),
          ...(entry.hitboxes && entry.hitboxes.length > 0 ? { hitboxes: entry.hitboxes } : {}),
          ...(entry.layer ? { layer: entry.layer } : {}),
        });
      }
    }
    if (options.manifest) {
      mkdirSync(dirname(resolve(options.manifest)), { recursive: true });
      writeFileSync(options.manifest, manifestJson(manifestEntries, format));
      rows.push([options.manifest, "", `統合アトラスのマニフェスト（${manifestEntries.length} 種）`]);
    }
    if (options.codegen !== null) {
      const codegenPath = options.codegenOut ?? join(outDir, defaultCodegenFileName(options.codegen, atlasName));
      mkdirSync(dirname(resolve(codegenPath)), { recursive: true });
      writeFileSync(codegenPath, generateCatalogCode(options.codegen, manifestEntries, { format, resDir, atlas: atlasName }));
      rows.push([codegenPath, "", `ゲームエンジン用カタログ（${options.codegen}、${manifestEntries.length} 種）`]);
      if (options.runtime) {
        const runtimePath = join(dirname(resolve(codegenPath)), defaultRuntimeFileName(options.codegen));
        writeFileSync(runtimePath, generateRuntimePlayer(options.codegen, { catalogFile: basename(codegenPath), atlas: atlasName }));
        rows.push([runtimePath, "", `ゼロ依存ランタイムプレイヤー（${options.codegen}）`]);
      }
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("E_WRITE", outDir, `統合アトラスを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }

  const totalFrames = builtPages.reduce((sum, p) => sum + p.totalSlices, 0);
  const uniqueFrames = builtPages.reduce((sum, p) => sum + p.uniqueCount, 0);
  return { rows, manifestEntries, pages: builtPages, totalFrames, uniqueFrames };
}

/**
 * `fxgraph pack` — 複数のグラフを 1 枚（または上限超過時はマルチページ）の共有テクスチャアトラスへ決定的にパックする。
 */
export async function runPack(args: string[]): Promise<number> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      name: { type: "string" },
      format: { type: "string" },
      trim: { type: "boolean" },
      dedupe: { type: "boolean" },
      webp: { type: "boolean" },
      "webp-quality": { type: "string" },
      "webp-mode": { type: "string" },
      "max-size": { type: "string" },
      padding: { type: "string" },
      margin: { type: "string" },
      extrude: { type: "string" },
      packer: { type: "string" },
      jobs: { type: "string" },
      pot: { type: "boolean" },
      scale: { type: "string" },
      quantize: { type: "string" },
      hitboxes: { type: "boolean" },
      "hitbox-threshold": { type: "string" },
      flow: { type: "boolean" },
      manifest: { type: "string" },
      variant: { type: "string", multiple: true },
      "all-variants": { type: "boolean" },
      codegen: { type: "string" },
      "codegen-out": { type: "string" },
      runtime: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "pack", "パックするグラフファイルかフォルダを指定してください。", USAGE);
  }
  const outDir = values.out;
  if (!outDir) {
    throw new CliError("E_ARGS", "--out", "書き出し先フォルダを --out <dir> で指定してください。", USAGE);
  }
  const atlasName = values.name ?? "atlas";
  if (!/^[a-zA-Z0-9._-]+$/.test(atlasName)) {
    throw new CliError("E_ARGS", "--name", `--name "${atlasName}" はファイル名に使えません。英数字・ドット・ハイフン・アンダースコアで指定してください。`);
  }

  const format = parsePackFormat(values.format);
  let resDir: string | null = null;
  if (format === "godot") {
    const project = findGodotProject(outDir);
    if (!project) {
      throw new CliError(
        "E_EXPORT",
        "--out",
        `${resolve(outDir)} は、Godot のプロジェクトの中にありません（上のフォルダに project.godot がない）。`,
        "--out を、project.godot のあるフォルダか、その下のフォルダにする。",
      );
    }
    resDir = project.resDir;
  }

  const trim = values.trim === true;
  const dedupe = values.dedupe === true;
  const webp = values.webp === true;
  const webpQuality = parseWebpQualityOption(values["webp-quality"]);
  const webpMode = parseWebpModeOption(values["webp-mode"]);
  const maxSize = parseMaxSize(values["max-size"]);
  const padding = parseNonNegInt(values.padding, "--padding", 1);
  const margin = parseNonNegInt(values.margin, "--margin", 0);
  const extrude = parseNonNegInt(values.extrude, "--extrude", 0, 8);
  const packer = parsePackerOption(values.packer);
  const parallelJobs = parseJobsOption(values.jobs);
  const powerOfTwo = values.pot === true;
  const scale = parseScale(values.scale) ?? 1;
  const cliVariants = parseVariants(values.variant ?? []);
  const allVariants = values["all-variants"] === true;
  const codegen = parseCodegen(values.codegen);
  if (values["codegen-out"] !== undefined && codegen === null) {
    throw new CliError("E_ARGS", "--codegen-out", "--codegen-out は --codegen と一緒に使います。", "`--codegen ts --codegen-out <file>` のように書く。");
  }

  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "pack", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  // 重複名チェック & 全ファイル（× --variant / --all-variants）事前検証。
  const seenNames = new Map<string, string>();
  const jobs: PreparedPackJob[] = [];
  let hadValidationError = false;
  for (const file of files) {
    const baseName = graphName(file);
    const text = readGraphFile(file);
    const variantList: (VariantSpec | null)[] = [];
    if (allVariants) {
      variantList.push(null);
      const map = new Map<string, VariantSpec>();
      for (const v of extractGraphVariants(file)) map.set(v.name, v);
      for (const v of cliVariants) map.set(v.name, v);
      variantList.push(...map.values());
    } else if (cliVariants.length > 0) {
      variantList.push(...cliVariants);
    } else {
      variantList.push(null);
    }
    for (const variant of variantList) {
      const name = variant ? `${baseName}-${variant.name}` : baseName;
      const dup = seenNames.get(name);
      if (dup) {
        throw new CliError("E_ARGS", "pack", `アニメーション名 "${name}" が重複しています（${dup}、${file}）。`, "ファイル名かバリアント名を変える。");
      }
      seenNames.set(name, file);
      const images = new ImageStore(file);
      let validated;
      if (variant && variant.overrides.length > 0) {
        const parsed = parseJson(text);
        if (parsed.value !== undefined) {
          const overridden = applyOverrides(parsed.value, variant.overrides);
          const compiled = compileGraph(overridden, registry, { image: images.info });
          const issues = [...parsed.issues, ...compiled.issues];
          const ok = !issues.some((i) => i.severity === "error");
          validated = { ok, issues, graph: ok ? compiled.graph : null, parts: compiled.parts, json: overridden };
        } else {
          validated = validateText(text, registry, { image: images.info });
        }
      } else {
        validated = validateText(text, registry, { image: images.info });
      }
      for (const issue of validated.issues) console.error(formatIssue(issue));
      if (!validated.ok || !validated.graph || validated.json === undefined) {
        const { errors, warnings } = countIssues(validated.issues);
        console.error(`ng ${file}${variant ? `（バリアント ${variant.name}）` : ""}（エラー ${errors} 件、警告 ${warnings} 件）。`);
        hadValidationError = true;
        continue;
      }
      jobs.push({ file, name, graph: validated.graph, json: validated.json, images });
    }
  }
  if (hadValidationError) return 1;

  // 単一 Chromium セッションで全グラフを描画。
  const launchStarted = performance.now();
  const session = await RenderSession.launch();
  let rendererName = "";
  let drawStarted = launchStarted;
  let drawEnded = launchStarted;

  const rawEntries: RawPackEntry[] = [];
  let packResult: Awaited<ReturnType<typeof writePackedAtlases>>;
  try {
    drawStarted = performance.now();
    const jobEntries = await runParallel(session, jobs, parallelJobs, async (worker, job) => {
      const { width, height, fps, frameDurations, loop, anchor } = job.graph.canvas;
      const opened = await worker.open(job.json, { images: job.images.encoded() });
      const all = await worker.renderAllLayers();
      const frontFrames = all.front;
      const backFrames = all.back;
      const normalFrames = all.normal;
      const flowFrames = all.flow;
      const emissiveFrames = all.emissive;
      const source = basename(job.file);
      const events = job.graph.events.length > 0 ? job.graph.events.map((e) => ({ frame: e.frame, name: e.name })) : undefined;
      const clips = job.graph.clips.length > 0 ? job.graph.clips.map((c) => ({ name: c.name, from: c.from, to: c.to, loop: c.loop })) : undefined;
      const entries: RawPackEntry[] =
        backFrames !== null
          ? [
              {
                name: `${job.name}-front`,
                source,
                width,
                height,
                fps,
                ...(frameDurations ? { frameDurations } : {}),
                loop,
                anchor,
                ...(events ? { events } : {}),
                ...(clips ? { clips } : {}),
                frames: frontFrames,
                normalFrames,
                flowFrames,
                emissiveFrames,
                layer: "front",
              },
              {
                name: `${job.name}-back`,
                source,
                width,
                height,
                fps,
                ...(frameDurations ? { frameDurations } : {}),
                loop,
                anchor,
                ...(events ? { events } : {}),
                ...(clips ? { clips } : {}),
                frames: backFrames,
                layer: "back",
              },
            ]
          : [
              {
                name: job.name,
                source,
                width,
                height,
                fps,
                ...(frameDurations ? { frameDurations } : {}),
                loop,
                anchor,
                ...(events ? { events } : {}),
                ...(clips ? { clips } : {}),
                frames: frontFrames,
                normalFrames,
                flowFrames,
                emissiveFrames,
              },
            ];
      return { renderer: opened.renderer, entries };
    });
    for (const r of jobEntries) {
      if (!rendererName) rendererName = r.renderer;
      rawEntries.push(...r.entries);
    }
    drawEnded = performance.now();

    packResult = await writePackedAtlases(rawEntries, {
      outDir,
      atlasName,
      format,
      resDir,
      trim,
      dedupe,
      webp,
      ...(webpQuality !== undefined ? { webpQuality } : {}),
      ...(webpMode !== undefined ? { webpMode } : {}),
      maxSize,
      padding,
      margin,
      extrude,
      packer,
      powerOfTwo,
      scale,
      quantize: parseQuantizeOption(values.quantize),
      hitboxes: values.hitboxes === true,
      hitboxThreshold: parseHitboxThreshold(values["hitbox-threshold"]),
      flow: values.flow === true,
      manifest: values.manifest,
      codegen,
      codegenOut: values["codegen-out"],
      runtime: values.runtime === true,
      encodeWebp: (rgba, w, h, q) => session.encodeWebp(rgba, w, h, q),
    });
  } finally {
    await session.close();
  }

  const ended = performance.now();
  const pageInfo =
    packResult.pages.length === 1
      ? `${packResult.pages[0]!.atlas.width}×${packResult.pages[0]!.atlas.height}`
      : `${packResult.pages.length} ページ（上限 ${maxSize}px）`;
  const dedupeNote = dedupe && packResult.uniqueFrames < packResult.totalFrames ? `、重複排除 ${packResult.totalFrames}→${packResult.uniqueFrames}` : "";
  const allEntries = packResult.pages.flatMap((p) => p.atlas.entries);
  console.log(`packed ${jobs.length} 個のグラフ → ${atlasName}（${pageInfo}、${allEntries.length} アニメーション、計 ${packResult.totalFrames} フレーム${dedupeNote}、形式 ${format}）`);
  console.log(formatTable(packResult.rows));
  console.log("");
  console.log(
    formatTable([
      ["animation", "source", "frameSize", "frames", "fps", "loop"],
      ...allEntries.map((e) => [e.name, e.source, `${e.frameWidth}×${e.frameHeight}`, String(e.rects.length), String(e.fps), String(e.loop)]),
    ]),
  );
  console.log("");
  if (!trim || webp || !dedupe) {
    const avgTrimSavings =
      !trim && rawEntries.length > 0
        ? Math.round(rawEntries.reduce((sum, e) => sum + estimateTrimSavingsPercent(e.frames, e.width, e.height, false), 0) / rawEntries.length)
        : 0;
    for (const page of packResult.pages) {
      const targetBytes = page.atlas.webp ? page.atlas.webp.byteLength : page.atlas.png.byteLength;
      const targetLabel = page.atlas.webp ? `${page.atlas.name}.webp` : `${page.atlas.name}.png`;
      const guide = formatByteReductionGuide({
        label: targetLabel,
        bytes: targetBytes,
        trimmed: trim,
        trimSavingsPercent: avgTrimSavings,
        deduped: dedupe,
        ...(page.atlas.webp ? { webpQuality: webpQuality ?? 95, webpMode: webpMode ?? "lossy" } : {}),
        isPack: true,
      });
      if (guide) console.log(guide);
    }
  }
  console.log(`所要時間: ${seconds(ended - started)}（起動 ${seconds(drawStarted - launchStarted)}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`);
  return 0;
}
