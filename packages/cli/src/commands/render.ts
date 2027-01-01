import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  compileGraph,
  computeOpticalFlowFrames,
  constParams,
  extractAllHitboxes,
  frameTrimBox,
  packTrimmedSheet,
  parseColor,
  parseJson,
  registry,
  sheetCell,
  sheetLayout,
  sheetOptions,
  suggest,
  validateText,
  type CompiledCanvas,
  type CompiledClip,
  type CompiledFlipbook,
  type CompiledGraph,
  type CompiledNode,
  type JsonValue,
  type ResolvedValue,
  type ValidateResult,
} from "@fxgraph/core";
import { encodeApng } from "../apng";
import { RenderSession, parseJobsOption, runParallel, type RenderWorker } from "../browser";
import { frameSliceHash } from "../cache";
import { defaultCodegenFileName, defaultRuntimeFileName, generateCatalogCode, generateRuntimePlayer, parseCodegen, type CodegenTarget } from "../codegen";
import {
  bakeAdditiveFrame,
  composeContactSheet,
  composeSheet,
  composeSweepSheet,
  composeTrimmedSheet,
  compositeOver,
  premultiplyFrame,
  scaleFrame,
  type SweepRow,
} from "../contact";
import { fitRefSpec, loadRefSpec, parseRefGrid, type RefSpec } from "../ref";
import {
  encodeAnimatedWebp,
  estimateTrimSavingsPercent,
  flattenFrameOnBackground,
  formatByteReductionGuide,
  parseWebpModeOption,
  parseWebpQualityOption,
  prepareWebpEncode,
  resolveWebpMode,
  type WebpMode,
} from "../webp";
import { CliError } from "../errors";
import {
  EXPORT_FORMATS,
  exportFiles,
  findGodotProject,
  hitboxesJson,
  manifestEntry,
  manifestJson,
  sheetJson,
  type ExportFormat,
  type ExportManifestEntry,
  type ExportSheet,
} from "../export";
import { countIssues, formatFrameRanges, formatIssue, formatTable, readGraphFile } from "../format";
import { encodeGif } from "../gif";
import { ImageStore, decodeAnyImage } from "../images";
import { parseOverrides, rejectUnparsedEnum, type Override } from "../overrides";
import { parseVariants, type VariantSpec } from "../variants";
import { WatchedFiles, canonical, fileStamp, printFeedbackWarning, printWatchError, readWatched, recordOutputs, writeOutput as writeFileSync } from "../watch-files";
import { encodeIndexedPng, encodePng, pngSize } from "../png";
import { cellWarnings, flipbookWarnings, formatStatsJson, frameStats, loopSeam, renderWarnings, type LoopSeam, type RenderWarning } from "../stats";
import {
  MAX_SWEEP_SHEET_ROWS,
  expandSweepCases,
  formatSweepJson,
  parseSweepSpec,
  sampleFrameIndices,
  type SweepCaseReport,
  type SweepSpec,
} from "../sweep";

export function parseScale(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const scale = Number(text);
  if (!Number.isInteger(scale) || scale < 1 || scale > 64) {
    throw new CliError("E_ARGS", "--scale", `--scale は 1〜64 の整数です（実際は ${text}）。`);
  }
  return scale;
}

export function parseQuantizeOption(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 16 || n > 256) {
    throw new CliError("E_ARGS", "--quantize", `--quantize は 16〜256 の整数（パレット色数）です（実際は ${text}）。`);
  }
  return n;
}

export function parseHitboxThreshold(text: string | undefined): number {
  if (text === undefined) return 0.2;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new CliError("E_ARGS", "--hitbox-threshold", `--hitbox-threshold は 0〜1 の数値です（実際は ${text}）。`);
  }
  return n;
}

export function parseBackground(text: string | undefined): [number, number, number] | undefined {
  if (text === undefined) return undefined;
  const color = parseColor(text.startsWith("#") ? text : `#${text}`);
  if (!color) {
    throw new CliError("E_ARGS", "--bg", `--bg は #rrggbb などの色です（実際は ${text}）。`, "`--bg '#ffffff'` のように、引用符で囲んで書く。");
  }
  return [Math.round(color[0] * 255), Math.round(color[1] * 255), Math.round(color[2] * 255)];
}

/**
 * グラフの params を、--set の値に置き換えたものを返す。元の JSON は変えない。
 * グラフファイルは書き換えない。スライダーを動かしたときの絵を、ファイルを触らずに確認するためのもの。
 */
export function applyOverrides(json: JsonValue, overrides: readonly Override[]): JsonValue {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return json;
  const source = json.params;
  const params: Record<string, JsonValue> = typeof source === "object" && source !== null && !Array.isArray(source) ? { ...source } : {};
  for (const { name, text, value, enumCandidate } of overrides) {
    const current = params[name];
    if (current === undefined) {
      const names = Object.keys(params);
      const near = suggest(name, names);
      const list = names.length > 0 ? `あるのは ${names.join("、")} です。` : "このグラフに params はありません。";
      throw new CliError("E_ARGS", "--set", `params に "${name}" はありません。${list}`, near ? `--set ${near}=… と書く。` : undefined);
    }
    const isEnumDef = typeof current === "object" && current !== null && !Array.isArray(current) && current.type === "enum";
    if (enumCandidate && !isEnumDef) {
      rejectUnparsedEnum(name, text);
    }
    // 長い書き方（{ "type": ..., "value": ... }）なら value だけを、短い書き方なら値そのものを置き換える。
    params[name] = typeof current === "object" && current !== null && !Array.isArray(current) ? { ...current, value } : value;
  }
  return { ...json, params };
}

type JsonObject = { [key: string]: JsonValue };

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 画像（PNG / APNG / GIF / WebP）の 1 フレーム分の大きさ。読めなければ null。 */
function imageSize(path: string): { width: number; height: number } | null {
  try {
    const decoded = decodeAnyImage(readFileSync(path));
    return { width: Math.max(1, Math.round(decoded.width / Math.max(1, decoded.frames))), height: decoded.height };
  } catch {
    try {
      return pngSize(readFileSync(path));
    } catch {
      return null;
    }
  }
}

/** 差し替える画像の指定（--image、--image-node）。 */
interface Replace {
  /** 差し替える画像のパス。 */
  image: string;
  /** 差し替える image.load のノード ID。なければ、グラフに 1 つだけある image.load。 */
  node: string | undefined;
  /** 監視しているとき（`--watch`）に、大きさを調べる画像の状態を記録する先。 */
  watched?: WatchedFiles | undefined;
}

/**
 * グラフの image.load が読む画像を、別の画像に差し替えたものを返す（SPEC 14.6「一括適用」）。元の JSON は変えない。グラフファイルは書き換えない。
 * 等倍で置く（fit が none）なら、キャンバスの大きさを、画像の大きさの差だけ変える。縁取りやにじみのための余白を、そのまま保つ。
 */
function applyImage(json: JsonValue, file: string, replace: Replace): JsonValue {
  // 形が違うときは、ふつうの検証に任せて、誤りを出す。
  if (!isObject(json) || !isObject(json.nodes)) return json;
  const nodes = json.nodes;
  const loaders = Object.keys(nodes).filter((id) => {
    const node = nodes[id];
    return isObject(node) && (node.type === "image.load" || node.type === "image.atlas");
  });
  const list = loaders.length > 0 ? `あるのは ${loaders.join("、")} です。` : "このグラフに image.load はありません。";
  let id = replace.node;
  if (id !== undefined) {
    if (!loaders.includes(id)) {
      const near = suggest(id, loaders);
      throw new CliError("E_ARGS", "--image-node", `${file} に、"${id}" という image.load のノードはありません。${list}`, near ? `--image-node ${near} と書く。` : undefined);
    }
  } else if (loaders.length === 1) {
    id = loaders[0]!;
  } else if (loaders.length === 0) {
    throw new CliError("E_ARGS", "--image", `${file} に、image.load のノードがありません。--image は、image.load が読む画像を差し替えます。`);
  } else {
    throw new CliError("E_ARGS", "--image", `${file} に、image.load のノードが ${loaders.length} 個あります（${loaders.join("、")}）。どれを差し替えるかが、決まりません。`, "--image-node <ノード ID> で、差し替えるノードを選ぶ。");
  }
  const node = nodes[id] as JsonObject;
  const baseDir = dirname(resolve(file));
  // グラフに書けるのは、グラフファイルのあるフォルダからの相対パス（SPEC 3.5）。
  const path = relative(baseDir, resolve(replace.image)).split(sep).join("/");

  let canvas = json.canvas;
  const size = isObject(canvas) ? canvas.size : undefined;
  if ((node.fit === undefined || node.fit === "none") && typeof node.path === "string" && isObject(canvas) && Array.isArray(size) && typeof size[0] === "number" && typeof size[1] === "number") {
    const sizeOf = (image: string): ReturnType<typeof imageSize> => readWatched(replace.watched, image, () => imageSize(image));
    const before = sizeOf(resolve(baseDir, node.path));
    const after = sizeOf(resolve(replace.image));
    if (!before) {
      throw new CliError(
        "E_IMAGE",
        `nodes.${id}.path`,
        `グラフに書いてある画像 "${node.path}" を読めないので、キャンバスの余白が分かりません（差し替えた画像に合わせて、キャンバスの大きさを変えるのに使います）。`,
        "グラフに書いてある画像を、その場所に置く。",
      );
    }
    // 差し替える画像が読めないときは、検証が E_IMAGE を出す。
    if (after) {
      const columns = typeof node.columns === "number" && node.columns >= 1 ? node.columns : 1;
      const rows = typeof node.rows === "number" && node.rows >= 1 ? node.rows : 1;
      const cell = (image: { width: number; height: number }): [number, number] => [Math.round(image.width / columns), Math.round(image.height / rows)];
      const [oldWidth, oldHeight] = cell(before);
      const [newWidth, newHeight] = cell(after);
      canvas = { ...canvas, size: [size[0] + newWidth - oldWidth, size[1] + newHeight - oldHeight] };
    }
  }
  return { ...json, ...(canvas !== undefined ? { canvas } : {}), nodes: { ...nodes, [id]: { ...node, path } } };
}

/** 検証する。--set があれば、params を置き換えてから、--image があれば、画像を差し替えてから検証する。 */
function validate(
  file: string,
  image: ImageStore["info"],
  overrides: readonly Override[],
  replace: Replace | null,
  disabledNodes: readonly string[] = [],
): ValidateResult {
  const text = readGraphFile(file);
  const options = {
    image,
    ...(disabledNodes.length > 0 ? { disabledNodes: new Set(disabledNodes) } : {}),
  };
  const parsed = overrides.length > 0 || replace ? parseJson(text) : null;
  // JSON として読めないときは、ふつうの検証に任せて、構文エラーを出す。
  if (!parsed || parsed.value === undefined) return validateText(text, registry, options);
  const withParams = overrides.length > 0 ? applyOverrides(parsed.value, overrides) : parsed.value;
  const json = replace ? applyImage(withParams, file, replace) : withParams;
  const compiled = compileGraph(json, registry, options);
  const issues = [...parsed.issues, ...compiled.issues];
  const ok = !issues.some((issue) => issue.severity === "error");
  return { ok, issues, graph: ok ? compiled.graph : null, parts: compiled.parts, json };
}

/** グラフファイル内の `variants` を VariantSpec 配列として取り出す（`--all-variants`・`pack`・`audit`・`build` で共有）。 */
export function extractGraphVariants(file: string): VariantSpec[] {
  const parsed = parseJson(readGraphFile(file));
  if (!parsed.value || !isObject(parsed.value) || !isObject(parsed.value.variants)) return [];
  const result: VariantSpec[] = [];
  for (const [name, overridesObj] of Object.entries(parsed.value.variants)) {
    if (!isObject(overridesObj)) continue;
    const overrides: Override[] = Object.entries(overridesObj).map(([paramName, value]) => ({
      name: paramName,
      value,
      text: JSON.stringify(value),
    }));
    result.push({ name, overrides, raw: `${name}:${overrides.map((o) => `${o.name}=${o.text}`).join(",")}` });
  }
  return result;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
}

/** 書き出したファイル 1 つ。標準出力の表の 1 行になる。 */
interface Written {
  path: string;
  size: string;
  note: string;
}

interface OutputContext {
  node: CompiledNode;
  params: Record<string, ResolvedValue>;
  frames: readonly Uint8Array[];
  normalFrames?: readonly Uint8Array[] | null;
  flowFrames?: readonly Uint8Array[] | null;
  emissiveFrames?: readonly Uint8Array[] | null;
  canvas: CompiledCanvas;
  events?: readonly { readonly frame: number; readonly name: string }[];
  clips?: readonly CompiledClip[];
  outDir: string;
  /** 出力ファイルの名前の元。グラフファイルの名前から拡張子を除いたもの。 */
  name: string;
  /** グラフファイルの名前。メタデータに書く。 */
  source: string;
  /** output.spritesheet のシート。出力ノードの書き出しと、--export が、同じものを使う。そのノードがなければ null。 */
  sheet: ExportSheet | null;
}

function int(params: Record<string, ResolvedValue>, name: string, fallback: number): number {
  const value = params[name];
  return typeof value === "number" ? value : fallback;
}

export interface BuiltSheetResult {
  sheet: ExportSheet;
  rgba: Uint8Array;
}

/** スプライトシートの PNG と、その並べ方。出力ノードの書き出しと、ゲームへの書き出し（--export）・build が同じものを使う。 */
export function buildSheet({
  params,
  frames,
  normalFrames,
  flowFrames,
  emissiveFrames,
  canvas,
  events,
  clips,
  name,
  quantize,
  hitboxes,
  hitboxThreshold,
  opticalFlow,
}: Pick<OutputContext, "params" | "frames" | "normalFrames" | "flowFrames" | "emissiveFrames" | "canvas" | "events" | "clips" | "name"> & {
  quantize?: number;
  hitboxes?: boolean;
  hitboxThreshold?: number;
  opticalFlow?: boolean;
}): BuiltSheetResult {
  const premultiplied = params.premultiplied === true;
  const additive = params.additive === true;
  const trimmed = params.trim === true;
  const deduped = params.dedupe === true;
  const wantFlow = opticalFlow === true || params.opticalFlow === true || (flowFrames !== undefined && flowFrames !== null);
  let resolvedFlowFrames: readonly Uint8Array[] | null = flowFrames ?? null;
  let flowMaxDisp: number | undefined;
  if (wantFlow) {
    if (resolvedFlowFrames && resolvedFlowFrames.length === frames.length) {
      flowMaxDisp = 8;
    } else {
      const est = computeOpticalFlowFrames(frames, canvas.width, canvas.height, canvas.loop, 8);
      resolvedFlowFrames = est.frames;
      flowMaxDisp = est.maxDisp;
    }
  }
  const options = sheetOptions(params);
  const encodeSheetPng = (w: number, h: number, data: Uint8Array): Buffer =>
    quantize !== undefined ? encodeIndexedPng(w, h, data, quantize) : encodePng(w, h, data);
  const hitboxExtra = hitboxes
    ? {
        hitboxes: extractAllHitboxes(frames, canvas.width, canvas.height, canvas.anchor, hitboxThreshold ?? 0.2),
        hitboxThreshold: hitboxThreshold ?? 0.2,
      }
    : {};
  const metaExtra = {
    ...(canvas.frameDurations && canvas.frameDurations.length > 0 ? { frameDurations: canvas.frameDurations } : {}),
    ...(events && events.length > 0 ? { events: events.map((e) => ({ frame: e.frame, name: e.name })) } : {}),
    ...(clips && clips.length > 0 ? { clips: clips.map((c) => ({ name: c.name, from: c.from, to: c.to, loop: c.loop })) } : {}),
    ...hitboxExtra,
  };

  if (trimmed || deduped) {
    const rawBoxes = frames.map((frame) =>
      trimmed
        ? frameTrimBox(additive ? bakeAdditiveFrame(frame) : frame, canvas.width, canvas.height, additive)
        : ([0, 0, canvas.width, canvas.height] as const),
    );
    if (deduped) {
      const seen = new Map<string, number>();
      const uniqueFrames: Uint8Array[] = [];
      const uniqueNormals: Uint8Array[] = [];
      const uniqueFlows: Uint8Array[] = [];
      const uniqueEmissives: Uint8Array[] = [];
      const uniqueBoxes: (readonly [number, number, number, number])[] = [];
      const mapping: number[] = [];
      frames.forEach((frame, index) => {
        const [x0, y0, x1, y1] = rawBoxes[index]!;
        const norm = normalFrames?.[index] ?? null;
        const fl = resolvedFlowFrames?.[index] ?? null;
        const em = emissiveFrames?.[index] ?? null;
        const hashKey = frameSliceHash(frame, canvas.width, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), norm, em);
        const hit = seen.get(hashKey);
        if (hit !== undefined) {
          mapping.push(hit);
        } else {
          const uniqueIdx = uniqueFrames.length;
          seen.set(hashKey, uniqueIdx);
          uniqueFrames.push(frame);
          if (norm) uniqueNormals.push(norm);
          if (fl) uniqueFlows.push(fl);
          if (em) uniqueEmissives.push(em);
          uniqueBoxes.push(rawBoxes[index]!);
          mapping.push(uniqueIdx);
        }
      });
      const packedUnique = packTrimmedSheet(uniqueBoxes, canvas.width, canvas.height, options);
      const sheetImg = composeTrimmedSheet(uniqueFrames, canvas.width, canvas.height, packedUnique, premultiplied, additive);
      const normalPng =
        normalFrames && uniqueNormals.length === uniqueFrames.length
          ? encodePng(sheetImg.width, sheetImg.height, composeTrimmedSheet(uniqueNormals, canvas.width, canvas.height, packedUnique, false, false).data)
          : undefined;
      const flowPng =
        resolvedFlowFrames && uniqueFlows.length === uniqueFrames.length
          ? encodePng(sheetImg.width, sheetImg.height, composeTrimmedSheet(uniqueFlows, canvas.width, canvas.height, packedUnique, false, false).data)
          : undefined;
      const emissivePng =
        emissiveFrames && uniqueEmissives.length === uniqueFrames.length
          ? encodePng(sheetImg.width, sheetImg.height, composeTrimmedSheet(uniqueEmissives, canvas.width, canvas.height, packedUnique, premultiplied, additive).data)
          : undefined;
      const rects = mapping.map((uid) => packedUnique.rects[uid]!);
      const sourceRects = rawBoxes.map(([x0, y0, x1, y1]): [number, number, number, number] => [
        x0 * packedUnique.scale,
        y0 * packedUnique.scale,
        Math.max(1, x1 - x0) * packedUnique.scale,
        Math.max(1, y1 - y0) * packedUnique.scale,
      ]);
      return {
        rgba: sheetImg.data,
        sheet: {
          name,
          png: encodeSheetPng(sheetImg.width, sheetImg.height, sheetImg.data),
          ...(normalPng ? { normalPng } : {}),
          ...(emissivePng ? { emissivePng } : {}),
          ...(flowPng ? { flowPng, ...(flowMaxDisp !== undefined ? { flowMaxDisp } : {}) } : {}),
          width: sheetImg.width,
          height: sheetImg.height,
          rects,
          ...(trimmed ? { sourceRects } : {}),
          trimmed,
          deduped: true,
          additive,
          anchor: canvas.anchor,
          layout: packedUnique,
          premultiplied,
          fps: canvas.fps,
          loop: canvas.loop,
          ...metaExtra,
        },
      };
    }

    const packed = packTrimmedSheet(rawBoxes, canvas.width, canvas.height, options);
    const sheetImg = composeTrimmedSheet(frames, canvas.width, canvas.height, packed, premultiplied, additive);
    const normalPng = normalFrames
      ? encodePng(sheetImg.width, sheetImg.height, composeTrimmedSheet(normalFrames, canvas.width, canvas.height, packed, false, false).data)
      : undefined;
    const flowPng = resolvedFlowFrames
      ? encodePng(sheetImg.width, sheetImg.height, composeTrimmedSheet(resolvedFlowFrames, canvas.width, canvas.height, packed, false, false).data)
      : undefined;
    const emissivePng = emissiveFrames
      ? encodePng(sheetImg.width, sheetImg.height, composeTrimmedSheet(emissiveFrames, canvas.width, canvas.height, packed, premultiplied, additive).data)
      : undefined;
    return {
      rgba: sheetImg.data,
      sheet: {
        name,
        png: encodeSheetPng(sheetImg.width, sheetImg.height, sheetImg.data),
        ...(normalPng ? { normalPng } : {}),
        ...(emissivePng ? { emissivePng } : {}),
        ...(flowPng ? { flowPng, ...(flowMaxDisp !== undefined ? { flowMaxDisp } : {}) } : {}),
        width: sheetImg.width,
        height: sheetImg.height,
        rects: packed.rects,
        sourceRects: packed.sourceRects,
        trimmed: true,
        additive,
        anchor: canvas.anchor,
        layout: packed,
        premultiplied,
        fps: canvas.fps,
        loop: canvas.loop,
        ...metaExtra,
      },
    };
  }
  const layout = sheetLayout(canvas.frames, canvas.width, canvas.height, options);
  const sheetImg = composeSheet(frames, canvas.width, canvas.height, layout, premultiplied, additive);
  const normalPng = normalFrames
    ? encodePng(sheetImg.width, sheetImg.height, composeSheet(normalFrames, canvas.width, canvas.height, layout, false, false).data)
    : undefined;
  const flowPng = resolvedFlowFrames
    ? encodePng(sheetImg.width, sheetImg.height, composeSheet(resolvedFlowFrames, canvas.width, canvas.height, layout, false, false).data)
    : undefined;
  const emissivePng = emissiveFrames
    ? encodePng(sheetImg.width, sheetImg.height, composeSheet(emissiveFrames, canvas.width, canvas.height, layout, premultiplied, additive).data)
    : undefined;
  return {
    rgba: sheetImg.data,
    sheet: {
      name,
      png: encodeSheetPng(sheetImg.width, sheetImg.height, sheetImg.data),
      ...(normalPng ? { normalPng } : {}),
      ...(emissivePng ? { emissivePng } : {}),
      ...(flowPng ? { flowPng, ...(flowMaxDisp !== undefined ? { flowMaxDisp } : {}) } : {}),
      width: sheetImg.width,
      height: sheetImg.height,
      rects: frames.map((_, index): [number, number, number, number] => [...sheetCell(layout, index), layout.cellWidth, layout.cellHeight]),
      trimmed: false,
      additive,
      anchor: canvas.anchor,
      layout,
      premultiplied,
      fps: canvas.fps,
      loop: canvas.loop,
      ...metaExtra,
    },
  };
}

/** output.spritesheet。シートの PNG と、各フレームの位置を書いた JSON（SPEC 11 章）。 */
function writeSpritesheet(context: OutputContext): Written[] {
  const { node, outDir, name, source } = context;
  const sheet = context.sheet ?? buildSheet(context).sheet;
  const { layout, premultiplied } = sheet;
  const pngPath = join(outDir, `${name}.sheet.png`);
  const jsonPath = join(outDir, `${name}.sheet.json`);
  const normalName = sheet.normalPng ? `${name}-normal.sheet.png` : undefined;
  const emissiveName = sheet.emissivePng ? `${name}-emissive.sheet.png` : undefined;
  const flowName = sheet.flowPng ? `${name}-flow.sheet.png` : undefined;
  writeFileSync(pngPath, sheet.png);
  if (normalName && sheet.normalPng) writeFileSync(join(outDir, normalName), sheet.normalPng);
  if (emissiveName && sheet.emissivePng) writeFileSync(join(outDir, emissiveName), sheet.emissivePng);
  if (flowName && sheet.flowPng) writeFileSync(join(outDir, flowName), sheet.flowPng);
  if (sheet.webp) writeFileSync(join(outDir, `${name}.sheet.webp`), sheet.webp);
  writeFileSync(jsonPath, sheetJson(sheet, basename(pngPath), source, normalName, emissiveName));
  if (sheet.hitboxes && sheet.hitboxes.length > 0) {
    writeFileSync(join(outDir, `${name}.hitboxes.json`), hitboxesJson(sheet, source));
  }

  const options = [
    layout.scale > 1 ? `${layout.scale} 倍` : "",
    sheet.trimmed ? "トリミング" : "",
    sheet.deduped ? "重複排除" : "",
    sheet.additive ? "加算合成用" : premultiplied ? "プリマルチプライド" : "",
  ]
    .filter(Boolean)
    .join("、");
  const written: Written[] = [
    { path: pngPath, size: `${sheet.width}×${sheet.height}`, note: `成果物（${node.type} "${node.id}"）。${layout.columns} 列 × ${layout.rows} 行${options ? `、${options}` : ""}` },
  ];
  if (normalName && sheet.normalPng) {
    written.push({ path: join(outDir, normalName), size: `${sheet.width}×${sheet.height}`, note: "同期ペア法線マップシート" });
  }
  if (emissiveName && sheet.emissivePng) {
    written.push({ path: join(outDir, emissiveName), size: `${sheet.width}×${sheet.height}`, note: "同期ペア発光マップシート" });
  }
  if (sheet.webp) {
    written.push({ path: join(outDir, `${name}.sheet.webp`), size: `${sheet.width}×${sheet.height}`, note: "WebP 形式のスプライトシート" });
  }
  written.push({ path: jsonPath, size: "", note: "シートの並べ方と、各フレームの位置（rects）" });
  return written;
}

/** output.gif。確認用のアニメーション GIF。 */
function writeGif({ node, params, frames, canvas, outDir, name }: OutputContext): Written[] {
  const scale = int(params, "scale", 1);
  // 色はプリマルチプライドで持っている。アルファが 0.5 未満なら、透明な GIF にする。
  const color = Array.isArray(params.background) ? (params.background as readonly number[]) : [0, 0, 0, 0];
  const alpha = color[3] ?? 0;
  const background = alpha < 0.5 ? null : ([0, 1, 2].map((i) => Math.round(Math.min(1, (color[i] ?? 0) / alpha) * 255)) as [number, number, number]);
  // GIF の表示時間は 1/100 秒単位。2 未満はブラウザが別の値に読み替えるので、2 を下限にする。
  const delayCs = Math.max(2, Math.round(100 / canvas.fps));
  const frameDelaysCs = canvas.frameDurations?.map((mult) => Math.max(2, Math.round((100 * mult) / canvas.fps)));
  const path = join(outDir, `${name}.gif`);
  const gif = encodeGif({
    width: canvas.width * scale,
    height: canvas.height * scale,
    frames: frames.map((frame) => scaleFrame(frame, canvas.width, canvas.height, scale)),
    delayCs,
    ...(frameDelaysCs ? { frameDelaysCs } : {}),
    repeat: params.repeat !== false,
    background,
  });
  writeFileSync(path, gif);
  const kind = background ? "背景つき" : "透明";
  return [{ path, size: `${canvas.width * scale}×${canvas.height * scale}`, note: `確認用の GIF（${node.type} "${node.id}"）。${kind}、1 フレーム ${delayCs}/100 秒` }];
}

/** output.sequence。フレームごとに 1 枚の PNG と、その一覧。 */
function writeSequence({ node, params, frames, normalFrames, emissiveFrames, canvas, events, outDir, name, source }: OutputContext): Written[] {
  const scale = int(params, "scale", 1);
  const premultiplied = params.premultiplied === true;
  const additive = params.additive === true;
  const start = int(params, "startIndex", 0);
  const digits = int(params, "digits", 0) || (start + frames.length - 1 >= 100 ? 3 : 2);
  const dirName = `${name}.frames`;
  const dir = join(outDir, dirName);
  mkdirSync(dir, { recursive: true });
  // 前回の連番を消す。フレーム数を減らしたときに、古い番号のファイルが残らないようにする。
  const own = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_\\d+\\.png$`);
  for (const entry of readdirSync(dir)) {
    if (own.test(entry)) rmSync(join(dir, entry));
  }
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  if (!Number.isSafeInteger(start + frames.length)) {
    throw new CliError("E_RANGE", `nodes.${node.id}.startIndex`, `連番の開始番号（${start}）が大きすぎてフレーム番号が安全に計算できません。`, "startIndex を安全な整数範囲に収める。");
  }
  const files = frames.map((frame, index) => {
    const fileName = `${name}_${String(start + index).padStart(digits, "0")}.png`;
    const scaled = scaleFrame(frame, canvas.width, canvas.height, scale);
    const pixels = additive ? bakeAdditiveFrame(scaled) : premultiplied ? premultiplyFrame(scaled) : scaled;
    writeFileSync(join(dir, fileName), encodePng(width, height, pixels));
    return `${dirName}/${fileName}`;
  });
  let normalFiles: string[] | undefined;
  const normalDirName = `${name}-normal.frames`;
  if (normalFrames && normalFrames.length === frames.length) {
    const normalDir = join(outDir, normalDirName);
    mkdirSync(normalDir, { recursive: true });
    normalFiles = normalFrames.map((frame, index) => {
      const fileName = `${name}-normal_${String(start + index).padStart(digits, "0")}.png`;
      const scaled = scaleFrame(frame, canvas.width, canvas.height, scale);
      writeFileSync(join(normalDir, fileName), encodePng(width, height, scaled));
      return `${normalDirName}/${fileName}`;
    });
  }
  let emissiveFiles: string[] | undefined;
  const emissiveDirName = `${name}-emissive.frames`;
  if (emissiveFrames && emissiveFrames.length === frames.length) {
    const emissiveDir = join(outDir, emissiveDirName);
    mkdirSync(emissiveDir, { recursive: true });
    emissiveFiles = emissiveFrames.map((frame, index) => {
      const fileName = `${name}-emissive_${String(start + index).padStart(digits, "0")}.png`;
      const scaled = scaleFrame(frame, canvas.width, canvas.height, scale);
      const pixels = additive ? bakeAdditiveFrame(scaled) : premultiplied ? premultiplyFrame(scaled) : scaled;
      writeFileSync(join(emissiveDir, fileName), encodePng(width, height, pixels));
      return `${emissiveDirName}/${fileName}`;
    });
  }
  const jsonPath = join(outDir, `${name}.frames.json`);
  const fields = [
    `"source": ${JSON.stringify(source)}`,
    `"frameSize": [${width}, ${height}]`,
    `"anchor": [${canvas.anchor[0]}, ${canvas.anchor[1]}]`,
    `"frames": ${frames.length}`,
    `"scale": ${scale}`,
    `"premultiplied": ${premultiplied}`,
    `"additive": ${additive}`,
    `"fps": ${canvas.fps}`,
    ...(canvas.frameDurations && canvas.frameDurations.length > 0 ? [`"frameDurations": [${canvas.frameDurations.join(", ")}]`] : []),
    `"loop": ${canvas.loop}`,
    ...(events && events.length > 0
      ? [`"events": [${events.map((e) => `{ "frame": ${e.frame}, "name": ${JSON.stringify(e.name)} }`).join(", ")}]`]
      : []),
    `"files": [\n${files.map((file) => `    ${JSON.stringify(file)}`).join(",\n")}\n  ]`,
    ...(normalFiles ? [`"normalFiles": [\n${normalFiles.map((file) => `    ${JSON.stringify(file)}`).join(",\n")}\n  ]`] : []),
    ...(emissiveFiles ? [`"emissiveFiles": [\n${emissiveFiles.map((file) => `    ${JSON.stringify(file)}`).join(",\n")}\n  ]`] : []),
  ];
  writeFileSync(jsonPath, `{\n${fields.map((field) => `  ${field}`).join(",\n")}\n}\n`);
  const extra = additive ? "、加算合成用" : "";
  const written: Written[] = [
    { path: `${dir}/`, size: `${frames.length} 枚`, note: `連番の PNG（${node.type} "${node.id}"）。${basename(files[0]!)} 〜 ${basename(files[files.length - 1]!)}、各 ${width}×${height}${extra}` },
  ];
  if (normalFiles) {
    written.push({ path: `${join(outDir, normalDirName)}/`, size: `${normalFiles.length} 枚`, note: "同期ペア法線マップ連番 PNG" });
  }
  if (emissiveFiles) {
    written.push({ path: `${join(outDir, emissiveDirName)}/`, size: `${emissiveFiles.length} 枚`, note: "同期ペア発光マップ連番 PNG" });
  }
  written.push({ path: jsonPath, size: "", note: "連番のファイルの一覧" });
  return written;
}

/** output.apng。フルカラー・フルアルファ（または背景合成）のアニメーション PNG。 */
function writeApng({ node, params, frames, canvas, outDir, name }: OutputContext): Written[] {
  const scale = int(params, "scale", 1);
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  const repeat = params.repeat !== false;
  const bgColor = Array.isArray(params.background) ? (params.background as readonly number[]) : undefined;
  const hasBg = (bgColor?.[3] ?? 0) > 0;
  const path = join(outDir, `${name}.apng`);
  const apng = encodeApng({
    width,
    height,
    frames: frames.map((frame) => flattenFrameOnBackground(scaleFrame(frame, canvas.width, canvas.height, scale), bgColor)),
    fps: canvas.fps,
    ...(canvas.frameDurations ? { frameDurations: canvas.frameDurations } : {}),
    repeat,
  });
  writeFileSync(path, apng);
  const extra = [hasBg ? "背景つき" : "フルアルファ", scale > 1 ? `${scale} 倍` : "", `${canvas.fps} fps`, repeat ? "繰り返し" : "1 回のみ"]
    .filter(Boolean)
    .join("、");
  return [{ path, size: `${width}×${height}`, note: `アニメーション PNG（${node.type} "${node.id}"）。${extra}` }];
}

const WRITERS: Record<string, (context: OutputContext) => Written[]> = {
  "output.spritesheet": writeSpritesheet,
  "output.gif": writeGif,
  "output.sequence": writeSequence,
  "output.apng": writeApng,
};

/** --node で指定されたノードを確認する。 */
function checkTargets(graph: CompiledGraph, ids: readonly string[]): void {
  for (const id of ids) {
    // 部品を使っているノードの ID は、その部品の出力にするノードを指す（SPEC 2.6）。
    const node = graph.nodes[graph.instances[id]?.out ?? id];
    const candidates = [
      ...Object.values(graph.nodes)
        .filter((candidate) => registry.get(candidate.type)?.impl.kind !== "output")
        .map((candidate) => candidate.id),
      ...Object.keys(graph.instances),
    ];
    if (!node) {
      const near = suggest(id, candidates);
      throw new CliError("E_ARGS", "--node", `"${id}" というノードはありません。あるのは ${candidates.join("、")} です。`, near ? `--node ${near} と書く。` : undefined);
    }
    if (registry.get(node.type)?.impl.kind === "output") {
      throw new CliError("E_ARGS", "--node", `"${id}" は出力ノードなので、--node には指定できません。`, "--node を外すと、最終出力を描く。");
    }
  }
}

function printStats(stats: readonly ReturnType<typeof frameStats>[], unit: "フレーム" | "コマ"): void {
  console.log(`${unit}ごとの統計（coverage: 絵のある画素の割合。薄いにじみも数える、solid: アルファ 0.5 以上の割合。はっきり見える大きさ、`);
  console.log("white: 白く飛んだ画素の割合、bbox: 絵を囲む矩形 x0,y0-x1,y1、edge: 端に達している）:");
  console.log(
    formatTable([
      [unit === "コマ" ? "cell" : "frame", "coverage", "solid", "white", "bbox", "maxAlpha", "edge"],
      ...stats.map((frame) => [
        String(frame.frame),
        frame.coverage.toFixed(4),
        frame.solid.toFixed(4),
        frame.white.toFixed(4),
        frame.bbox ? `${frame.bbox[0]},${frame.bbox[1]}-${frame.bbox[2]},${frame.bbox[3]}` : "なし",
        frame.maxAlpha.toFixed(3),
        frame.touchesEdge ? "端" : "",
      ]),
    ]),
  );
}

/** `--format` を読む。書けるのは、sheet、texturepacker、godot（SPEC 14.6）。 */
function parseFormat(text: string | undefined): ExportFormat {
  if (text === undefined) return "sheet";
  const format = EXPORT_FORMATS.find((candidate) => candidate === text);
  if (format) return format;
  const near = suggest(text, EXPORT_FORMATS);
  throw new CliError("E_ARGS", "--format", `--format に "${text}" という形式はありません。あるのは ${EXPORT_FORMATS.join("、")} です。`, near ? `--format ${near} と書く。` : undefined);
}

/** ゲームへの書き出し（--export）の指定。 */
interface ExportTarget {
  dir: string;
  format: ExportFormat;
  /** Godot の形式で、書き出し先を指す `res://` のパス。ほかの形式では null。 */
  resDir: string | null;
}

/**
 * `--export` と `--format` を確認する（SPEC 14.6）。描画の前に呼ぶ。描いた後で、書き出せないと分かるのを避ける。
 * `--export` がなければ null。グラフごとの確認（output.spritesheet があるか）は、`checkExportGraph`。
 */
function parseExport(dir: string | undefined, formatText: string | undefined, confirming: boolean): ExportTarget | null {
  if (dir === undefined) {
    if (formatText !== undefined) throw new CliError("E_ARGS", "--format", "--format は、--export と一緒に使います。", "`--export <ゲームの素材のフォルダ> --format godot` のように書く。");
    return null;
  }
  const format = parseFormat(formatText);
  if (confirming) {
    throw new CliError("E_ARGS", "--export", "--export は、--node や --set と一緒には使えません。", "--node と --set は確認用で、成果物を書き出さない。外してから --export を付ける。");
  }
  if (format !== "godot") return { dir, format, resDir: null };
  const project = findGodotProject(dir);
  if (!project) {
    throw new CliError(
      "E_EXPORT",
      "--export",
      `${resolve(dir)} は、Godot のプロジェクトの中にありません（上のフォルダに project.godot がない）。Godot の形式は、絵の場所を res:// からのパスで書くので、プロジェクトの場所が要ります。`,
      "--export を、project.godot のあるフォルダか、その下のフォルダにする。",
    );
  }
  return { dir, format, resDir: project.resDir };
}

/** ゲームへ書き出せるグラフかを確認する。書き出すのは、output.spritesheet のシート。 */
function checkExportGraph(graph: CompiledGraph, file: string): void {
  if (graph.outputs.some((output) => output.type === "output.spritesheet")) return;
  throw new CliError("E_EXPORT", file, "このグラフには output.spritesheet がありません。ゲームへ書き出すのは、スプライトシートです。", '"out": { "type": "output.spritesheet", "in": "<最後のノードの ID>" } を追加する。');
}

/** ブラウザを、要るときに 1 回だけ起動して、使い回す。複数のグラフを描くとき、監視するときに、起動を繰り返さない。 */
class Sessions {
  private session: RenderSession | null = null;

  /** ownSignals は、Ctrl+C を、自分で受けるか（監視しているとき。描きかけを終えてから、終了コード 0 で終わる）。 */
  constructor(private readonly ownSignals: boolean) {}

  /** launched は、この呼び出しで起動したか。 */
  async get(): Promise<{ session: RenderSession; launched: boolean }> {
    if (this.session) return { session: this.session, launched: false };
    this.session = await RenderSession.launch({ ownSignals: this.ownSignals });
    return { session: this.session, launched: true };
  }

  async close(): Promise<void> {
    const session = this.session;
    this.session = null;
    await session?.close();
  }
}

/** output.webp。フルカラー・フルアルファ（または背景合成）のアニメーション WebP（Wave 12 / Wave 21）。 */
async function writeAnimatedWebp(
  session: RenderWorker,
  { node, params, frames, canvas, outDir, name }: OutputContext,
  overrides: { webpQuality?: number; webpMode?: WebpMode } = {},
): Promise<{ written: Written[]; bytes: number; quality: number; mode: WebpMode }> {
  const scale = int(params, "scale", 1);
  const w = canvas.width * scale;
  const h = canvas.height * scale;
  if (w > 16383 || h > 16383) {
    throw new CliError(
      "E_RANGE",
      `nodes.${node.id}.scale`,
      `アニメーション WebP の出力サイズ（${w}×${h}）が WebP 上限（16383×16383 px）を超えています。`,
      "canvas.size または output.webp.scale を小さくする。",
    );
  }
  const durationsMs = frames.map((_, i) => Math.max(10, Math.round((1000 / canvas.fps) * (canvas.frameDurations?.[i] ?? 1))));
  const bgColor = Array.isArray(params.background) ? (params.background as readonly number[]) : undefined;
  const hasBg = (bgColor?.[3] ?? 0) > 0;
  const quality = overrides.webpQuality ?? int(params, "webpQuality", 95);
  const mode = overrides.webpMode ?? resolveWebpMode(params.webpMode, "lossy");
  const encodedFrames: Uint8Array[] = [];
  for (const frame of frames) {
    const scaled = flattenFrameOnBackground(scaleFrame(frame, canvas.width, canvas.height, scale), bgColor);
    const prepared = prepareWebpEncode(scaled, quality, mode);
    encodedFrames.push(await session.encodeWebp(prepared.rgba, w, h, prepared.quality));
  }
  const webp = encodeAnimatedWebp(encodedFrames, w, h, durationsMs, params.repeat !== false);
  const path = join(outDir, `${name}.webp`);
  writeFileSync(path, webp);
  const modeLabel = mode === "lossless" ? "lossless" : mode === "near-lossless" ? `near-lossless q=${quality}` : `q=${quality}`;
  const kind = hasBg ? "背景つき" : "フルアルファ";
  return {
    written: [{ path, size: `${w}×${h}`, note: `アニメーション WebP（${node.type} "${node.id}"）。${kind}、${frames.length} フレーム、${modeLabel}` }],
    bytes: webp.byteLength,
    quality,
    mode,
  };
}

/** 描き方の指定。どのグラフにも、同じものを使う。 */
interface RenderOptions {
  scale: number | undefined;
  background: [number, number, number] | undefined;
  ref: RefSpec | null;
  targets: readonly string[];
  overrides: readonly Override[];
  sweeps: readonly SweepSpec[];
  /** --out。グラフが 1 つのときだけ直下に出す。なければ、<outDir または out>/<名前>/。 */
  out: string | undefined;
  /** --out-dir。複数ファイル・--all-variants・単体のすべてで使える出力ベースフォルダ（既定 "out"）。 */
  outDir: string | undefined;
  exportTo: ExportTarget | null;
  /** --manifest。書き出したシート一覧を 1 つの JSON にまとめる先。 */
  manifest: string | undefined;
  /** --codegen。--export 時に TypeScript / GDScript カタログを同時生成する。 */
  codegen: CodegenTarget | null;
  /** --codegen-out。生成先パス（省略時は --export フォルダ内）。 */
  codegenOut: string | undefined;
  /** --runtime。カタログと一緒にゼロ依存ランタイムプレイヤーを生成する。 */
  runtime?: boolean;
  /** --flow。オプティカルフロー（モーションベクター）シート＋補間シェーダを同期書き出しする。 */
  flow?: boolean;
  /** --strict。描画時の警告（W_CLIPPED 等）が 1 件でもあれば終了コード 1 で終わる。 */
  strict: boolean;
  /** --show-anchor。確認用コンタクトシートに基準点（canvas.anchor）の十字マークを重ねる。 */
  showAnchor: boolean;
  /** --show-events。確認用コンタクトシートにフレームイベントバッジを重ねる（events があるグラフでは既定で表示）。 */
  showEvents: boolean;
  /** --disable。一時的にバイパスするノード ID 一覧。 */
  disabledNodes: readonly string[];
  /** --diagnose。警告が発生したフレームで上流ノードを自動計測し、初発の原因ノードを特定する。 */
  diagnose: boolean;
  /** --webp。WebP 形式のシート画像もあわせて書き出す。 */
  webp: boolean;
  /** --webp-quality。WebP 品質の上書き（1〜100）。 */
  webpQuality?: number;
  /** --webp-mode。WebP 圧縮方式の上書き（lossy / near-lossless / lossless）。 */
  webpMode?: WebpMode;
  /** --quantize。PNG パレット減色の色数（16〜256）。 */
  quantize?: number;
  /** --hitboxes。フレーム別タイト当たり判定 JSON＆カタログ同梱を有効にする。 */
  hitboxes?: boolean;
  /** --hitbox-threshold。当たり判定抽出のアルファしきい値（0〜1）。 */
  hitboxThreshold?: number;
  /** --image-node。画像を差し替える image.load のノード ID。 */
  imageNode: string | undefined;
  /** 監視しているとき。標準出力を、1 回の描き直しにつき数行に縮める。 */
  compact: boolean;
}

/** 描くもの 1 つ。グラフと、差し替える画像（一括適用のとき）またはバリアント（--variant）。 */
interface Job {
  file: string;
  /** 出力するファイルの名前の元。グラフの名前。画像やバリアントがあるときは結合名。 */
  name: string;
  /** 差し替える画像（--image）。なければ null。 */
  image: string | null;
  /** --variant のバリアント名と上書き値。 */
  variantName?: string;
  variantOverrides?: readonly Override[];
}

/** 標準出力に出す、描くものの呼び方。 */
function jobLabel(job: Job): string {
  if (job.image !== null) return `${job.file}（画像 ${job.image}）`;
  if (job.variantName !== undefined) return `${job.file}（バリアント ${job.variantName}）`;
  return job.file;
}

/** 出力ファイルの名前の元。グラフファイルの名前から、拡張子を除いたもの。 */
export function graphName(file: string): string {
  return basename(file).replace(/\.fx\.json$|\.json$/, "");
}

/** 時刻（HH:MM:SS）。監視しているときの、標準出力にだけ出す。 */
function clock(): string {
  return new Date().toTimeString().slice(0, 8);
}

export interface DiagnoseEntry {
  warning: string;
  frame: number;
  nodeId: string;
  nodeType: string;
  detail: string;
  hint: string;
}

/** 警告の根本原因ノードを、警告フレームの上流ノード評価結果から自動特定する（`--diagnose` / `fxgraph fix`）。 */
export async function diagnoseWarnings(
  session: RenderWorker,
  graph: CompiledGraph,
  stats: readonly ReturnType<typeof frameStats>[],
  warnings: readonly RenderWarning[],
): Promise<DiagnoseEntry[]> {
  const { width, height, frames } = graph.canvas;
  const targets: { code: string; frame: number }[] = [];
  for (const w of warnings) {
    if (w.code === "W_CLIPPED") {
      const f = stats.find((s) => s.touchesEdge)?.frame;
      if (f !== undefined) targets.push({ code: w.code, frame: f });
    } else if (w.code === "W_BLOWN_OUT") {
      let best = 0;
      for (const s of stats) if (s.white > (stats[best]?.white ?? -1)) best = s.frame;
      targets.push({ code: w.code, frame: best });
    } else if (w.code === "W_EMPTY") {
      targets.push({ code: w.code, frame: Math.floor(frames / 2) });
    } else if (w.code === "W_ENDS_VISIBLE") {
      targets.push({ code: w.code, frame: frames - 1 });
    }
  }
  if (targets.length === 0) return [];

  const cache = new Map<number, Map<string, ReturnType<typeof frameStats>>>();
  const inspectFrame = async (frame: number): Promise<Map<string, ReturnType<typeof frameStats>>> => {
    const hit = cache.get(frame);
    if (hit) return hit;
    const byNode = new Map<string, ReturnType<typeof frameStats>>();
    for (const id of graph.order) {
      // 連番のノードの絵はシートなので、画面での位置や端の判定には使えない。
      if (graph.flipbooks.has(id)) continue;
      const rgba = await session.renderNode(frame, id);
      if (rgba) byNode.set(id, frameStats(frame, rgba, width, height));
    }
    cache.set(frame, byNode);
    return byNode;
  };

  const results: DiagnoseEntry[] = [];
  for (const { code, frame } of targets) {
    const byNode = await inspectFrame(frame);
    const parentIds = (id: string): string[] =>
      Object.values(graph.nodes[id]?.inputs ?? {}).filter((src): src is string => src !== null && byNode.has(src));

    if (code === "W_CLIPPED") {
      const culprit = graph.order.find((id) => {
        const s = byNode.get(id);
        return s?.touchesEdge === true && parentIds(id).every((p) => byNode.get(p)?.touchesEdge !== true);
      });
      if (culprit) {
        const s = byNode.get(culprit)!;
        const type = graph.nodes[culprit]!.type;
        results.push({
          warning: code,
          frame,
          nodeId: culprit,
          nodeType: type,
          detail: `bbox ${s.bbox ? s.bbox.join(",") : "-"} で初めて外周 1px へ到達（上流ノードは収まっている）`,
          hint: type.startsWith("particle.")
            ? "edgeFade を 0.08〜0.12 に上げるか、speed / distance / area を縮める。"
            : "図形の radius / width / scale やぼかし半径を少し縮める。",
        });
      }
    } else if (code === "W_BLOWN_OUT") {
      let bestId = "";
      let bestDelta = -1;
      for (const id of graph.order) {
        const s = byNode.get(id);
        if (!s) continue;
        const maxParentWhite = parentIds(id).reduce((m, p) => Math.max(m, byNode.get(p)?.white ?? 0), 0);
        const delta = s.white - maxParentWhite;
        if (s.white >= 0.15 && delta > bestDelta) {
          bestDelta = delta;
          bestId = id;
        }
      }
      if (bestId) {
        const s = byNode.get(bestId)!;
        const prev = Math.max(0, s.white - bestDelta);
        results.push({
          warning: code,
          frame,
          nodeId: bestId,
          nodeType: graph.nodes[bestId]!.type,
          detail: `白飛び率 white が ${(prev * 100).toFixed(1)}% → ${(s.white * 100).toFixed(1)}% へ増加`,
          hint: "strength / 不透明度を下げる、filter.glow を behind にする、または後段へ color.tonemap を挟む。",
        });
      }
    } else if (code === "W_EMPTY") {
      const dropped = graph.order.find((id) => {
        const s = byNode.get(id);
        return s !== undefined && s.coverage === 0 && parentIds(id).some((p) => (byNode.get(p)?.coverage ?? 0) > 0);
      });
      const fallback = graph.order[0];
      const culprit = dropped ?? fallback;
      if (culprit) {
        results.push({
          warning: code,
          frame,
          nodeId: culprit,
          nodeType: graph.nodes[culprit]!.type,
          detail: dropped ? "上流に絵があるのに、このノードの出力で完全に透明になった" : "最上流の生成ノードが空を出力している",
          hint: dropped
            ? "不透明度・しきい値・マスク範囲・移動量を確認する。"
            : "radius / width / start / life などの表示範囲を確認する。",
        });
      }
    } else if (code === "W_ENDS_VISIBLE") {
      const culprit = graph.order.find((id) => {
        const s = byNode.get(id);
        return s !== undefined && s.maxAlpha >= 0.05 && parentIds(id).every((p) => (byNode.get(p)?.maxAlpha ?? 0) < 0.05);
      });
      if (culprit) {
        const s = byNode.get(culprit)!;
        results.push({
          warning: code,
          frame,
          nodeId: culprit,
          nodeType: graph.nodes[culprit]!.type,
          detail: `最終フレームで maxAlpha ${s.maxAlpha.toFixed(3)} の絵が残留`,
          hint: "最終フレーム（t = 1）までに color.opacity / filter.dissolve / 粒の life で消し切る。",
        });
      }
    }
  }
  return results;
}

/**
 * グラフを 1 つ、検証して、描いて、書き出す。終了コード（0 成功、1 検証エラー）を返す。
 * watchedImages を渡すと、読み込む画像を、読む直前の状態とともに記録する（`--watch`）。
 * 引数の誤り、描画時の失敗は、CliError を投げる。
 */
async function renderGraph(
  job: Job,
  options: RenderOptions,
  sessions: Sessions,
  workerOverride?: RenderWorker,
  watchedImages?: WatchedFiles,
): Promise<{ code: number; exported: ExportManifestEntry[] }> {
  const { file, name } = job;
  const label = jobLabel(job);
  const started = performance.now();
  const { scale, background, targets, overrides, disabledNodes, exportTo, compact, strict } = options;
  const overrideText = overrides.map(({ name, text }) => `${name}=${text}`).join("、");

  // 1. 検証。エラーがあれば描画しない。画像（image.load）もここで読む。
  const images = new ImageStore(file);
  const effectiveOverrides = job.variantOverrides ?? overrides;
  const result = validate(file, watchedImages?.imageInfo(file, images) ?? images.info, effectiveOverrides, job.image === null ? null : { image: job.image, node: options.imageNode, watched: watchedImages }, disabledNodes);
  for (const issue of result.issues) console.log(formatIssue(issue));
  if (!result.ok || !result.graph || result.json === undefined) {
    const { errors, warnings } = countIssues(result.issues);
    const kept = compact && exportTo ? "前に書き出したファイルは、そのままです。" : "";
    console.log(`${compact ? `${clock()} ` : ""}ng ${label}（エラー ${errors} 件、警告 ${warnings} 件）。描画していません。${kept}`);
    return { code: 1, exported: [] };
  }
  const graph = result.graph;
  checkTargets(graph, targets);
  if (disabledNodes.length > 0) checkTargets(graph, disabledNodes);
  // 連番の上流は、ふつうはコマの時刻で調べる。--node で単独に描くときはフレームの時刻になるので、対象ごとに調べ直す（SPEC 14.7）。
  const targetGraphs = new Map<string, CompiledGraph>();
  if (graph.flipbooks.size > 0) {
    const reported = new Set(result.issues.map((issue) => JSON.stringify(issue)));
    for (const target of targets) {
      const compiled = compileGraph(result.json, registry, {
        image: images.info,
        target,
        ...(disabledNodes.length > 0 ? { disabledNodes: new Set(disabledNodes) } : {}),
      });
      const found = compiled.issues.filter((issue) => !reported.has(JSON.stringify(issue)));
      for (const issue of found) console.log(formatIssue(issue));
      if (!compiled.graph) {
        const { errors, warnings } = countIssues(found);
        console.log(`ng ${label} のノード "${target}"（エラー ${errors} 件、警告 ${warnings} 件）。描画していません。`);
        return { code: 1, exported: [] };
      }
      for (const issue of found) reported.add(JSON.stringify(issue));
      targetGraphs.set(target, compiled.graph);
    }
  }
  if (exportTo) checkExportGraph(graph, file);
  const { canvas } = graph;

  // 2. 描画。全フレームを RGBA のバイト列で受け取る。--node があれば、そのノードの出力を描く。
  const launchStarted = performance.now();
  const acquired = workerOverride ? { session: workerOverride, launched: false } : await sessions.get();
  const { session, launched } = acquired;
  // 連番のノードを描くとき（--node）は、フレームではなくコマを並べる。大きさもコマの解像度になる（SPEC 14.7）。
  const passes: { node: string | null; book: CompiledFlipbook | null; bookWarnings: RenderWarning[]; frames: Uint8Array[]; backFrames: Uint8Array[] | null; normalFrames: Uint8Array[] | null; flowFrames: Uint8Array[] | null; emissiveFrames: Uint8Array[] | null }[] = [];
  let rendererName = "";
  let floatTargets = true;
  let drawStarted = launchStarted;
  const encoded = images.encoded();
  for (const node of targets.length > 0 ? targets : [null]) {
    const opened = await session.open(result.json, {
      images: encoded,
      ...(node !== null ? { node } : {}),
      ...(disabledNodes.length > 0 ? { disabledNodes } : {}),
    });
    rendererName = opened.renderer;
    floatTargets = opened.floatTargets;
    if (passes.length === 0) drawStarted = performance.now();
    const bookId = node !== null ? (graph.instances[node]?.out ?? node) : null;
    const book = bookId !== null ? (graph.flipbooks.get(bookId) ?? null) : null;
    if (bookId !== null && book) {
      const cells = await session.renderFlipbook(bookId, book);
      const bookWarnings = cellWarnings(bookId, cells.map((cell, index) => frameStats(index, cell, book.canvas.width, book.canvas.height)));
      passes.push({ node, book, bookWarnings, frames: cells, backFrames: null, normalFrames: null, flowFrames: null, emissiveFrames: null });
      continue;
    }
    // 1 回の IPC 往復で全フレーム・全層を一括取得（Wave 18 バッチ転送）。
    const all = await session.renderAllLayers();
    const bookWarnings = await flipbookWarnings(session, node === null ? graph : (targetGraphs.get(node) ?? graph));
    passes.push({ node, book: null, bookWarnings, frames: all.front, backFrames: all.back, normalFrames: all.normal, flowFrames: all.flow, emissiveFrames: all.emissive });
  }
  const drawEnded = performance.now();

  // 3. 書き出し。
  const outDir = options.out ?? join(options.outDir ?? "out", name);
  const fittedRef = fitRefSpec(options.ref, canvas.width, canvas.height);
  const showEvents = options.showEvents || graph.events.length > 0;
  const contactOptions = {
    ...(scale ? { scale } : {}),
    ...(fittedRef.ref ? { ref: fittedRef.ref } : {}),
    ...(fittedRef.refFrames ? { refFrames: fittedRef.refFrames } : {}),
    ...(options.showAnchor ? { anchor: canvas.anchor } : {}),
    ...(showEvents && graph.events.length > 0 ? { events: graph.events } : {}),
  };
  const refNote = [
    options.ref
      ? options.ref.kind === "silhouette"
        ? "、キャラ重ね（シルエット）"
        : `、キャラ重ね（${basename(options.ref.path)}${fittedRef.frameCount > 1 ? `・${fittedRef.frameCount}f 同期` : ""}）`
      : "",
    options.showAnchor ? `、基準点 [${canvas.anchor[0]}, ${canvas.anchor[1]}]` : "",
    showEvents && graph.events.length > 0 ? `、イベント ${graph.events.length} 件` : "",
  ].join("");
  const sections: {
    title: string;
    written: Written[];
    stats: ReturnType<typeof frameStats>[];
    warnings: RenderWarning[];
    seam: LoopSeam | null;
    diagnostics: DiagnoseEntry[];
    byteGuides: string[];
    unit: "フレーム" | "コマ";
  }[] = [];
  const manifestEntries: ExportManifestEntry[] = [];
  const isConfirmRun = overrides.length > 0 || disabledNodes.length > 0;
  try {
    mkdirSync(outDir, { recursive: true });
    for (const { node, book, bookWarnings, frames, backFrames, normalFrames, flowFrames, emissiveFrames } of passes) {
      const { width, height, frames: frameCount, loop } = book?.canvas ?? canvas;
      const combined = backFrames ? frames.map((front, i) => compositeOver(backFrames[i]!, front)) : frames;
      const stats = combined.map((frame, i) => frameStats(i, frame, width, height));
      const seam = loop ? loopSeam(combined) : null;
      const warnings: RenderWarning[] = book
        ? renderWarnings(stats, loop, seam).filter((warning) => warning.code === "W_EMPTY")
        : renderWarnings(stats, loop, seam).filter((warning) => node === null || warning.code !== "W_ENDS_VISIBLE");
      warnings.push(...bookWarnings);
      if (!floatTargets) {
        warnings.push({
          code: "W_NO_FLOAT",
          message: "この環境では float のテクスチャに描けないため、8 ビットで描画しました。1.0 を超える値（グローの白飛びなど）が途中で切り詰められます。",
        });
      }

      const diagnostics = options.diagnose && node === null && warnings.length > 0 ? await diagnoseWarnings(session, graph, stats, warnings) : [];

      const suffix = [overrides.length > 0 ? ".set" : "", disabledNodes.length > 0 ? ".disable" : ""].join("");
      const prefix = `${node === null ? name : `${name}.node.${node}`}${suffix}`;
      const layerContact = backFrames ? { backFrames } : {};
      // コマには、キャラ、基準点、イベントを重ねない。どれも、キャンバスの位置とフレームで決まるもの。
      const passContact = book ? (scale ? { scale } : {}) : contactOptions;
      const passNote = book ? "、連番のコマ" : refNote;
      const dark = composeContactSheet(frames, width, height, { ...passContact, ...layerContact, ...(background ? { background } : {}) });
      const light = composeContactSheet(frames, width, height, { ...passContact, ...layerContact, theme: "light" });
      const darkPath = join(outDir, `${prefix}.contact.png`);
      const lightPath = join(outDir, `${prefix}.contact.light.png`);
      writeFileSync(darkPath, encodePng(dark.width, dark.height, dark.data, 6));
      writeFileSync(lightPath, encodePng(light.width, light.height, light.data, 6));
      const grid = `${dark.layout.columns} 列 × ${dark.layout.rows} 行、${dark.layout.scale} 倍。左上の数字が${book ? "コマ" : "フレーム"}番号`;
      const layerNote = backFrames ? "、2 層合成" : "";
      const written: Written[] = [
        { path: darkPath, size: `${dark.width}×${dark.height}`, note: `確認用（${background ? "--bg の背景" : "暗い背景"}${layerNote}${passNote}）。${grid}` },
        { path: lightPath, size: `${light.width}×${light.height}`, note: `確認用（明るい背景${layerNote}${passNote}）。同じ並び` },
      ];
      if (backFrames) {
        const plainScale = scale ? { scale } : {};
        const frontContact = composeContactSheet(frames, width, height, { ...plainScale, ...(background ? { background } : {}) });
        const backContact = composeContactSheet(backFrames, width, height, { ...plainScale, ...(background ? { background } : {}) });
        const frontPath = join(outDir, `${prefix}-front.contact.png`);
        const backPath = join(outDir, `${prefix}-back.contact.png`);
        writeFileSync(frontPath, encodePng(frontContact.width, frontContact.height, frontContact.data, 6));
        writeFileSync(backPath, encodePng(backContact.width, backContact.height, backContact.data, 6));
        written.push(
          { path: frontPath, size: `${frontContact.width}×${frontContact.height}`, note: "確認用（手前の層のみ）" },
          { path: backPath, size: `${backContact.width}×${backContact.height}`, note: "確認用（奥の層のみ）" },
        );
      }
      if (diagnostics.length > 0) {
        const diagPath = join(outDir, `${prefix}.diagnose.json`);
        writeFileSync(diagPath, `${JSON.stringify({ file: basename(file), diagnostics }, null, 2)}\n`);
        written.push({ path: diagPath, size: "", note: `警告の原因ノード診断（${diagnostics.length} 件）` });
      }

      const byteGuides: string[] = [];
      if (node === null && !isConfirmRun) {
        const source = basename(file);
        const sheetNode = graph.outputs.find((output) => output.type === "output.spritesheet");
        const sheetParams = sheetNode ? constParams(sheetNode.params) : null;
        const wantWebp = options.webp || sheetParams?.webp === true;
        const sheetWebpQuality = options.webpQuality ?? (sheetParams ? int(sheetParams, "webpQuality", 95) : 95);
        const sheetWebpMode = options.webpMode ?? resolveWebpMode(sheetParams?.webpMode, "lossy");
        const attachWebp = async (built: BuiltSheetResult): Promise<ExportSheet> => {
          if (!wantWebp) return built.sheet;
          const prepared = prepareWebpEncode(built.rgba, sheetWebpQuality, sheetWebpMode);
          const webp = await session.encodeWebp(prepared.rgba, built.sheet.width, built.sheet.height, prepared.quality);
          return { ...built.sheet, webp };
        };
        const collectSheetGuides = (sheet: ExportSheet | null, layerFrames: readonly Uint8Array[], labelPrefix: string): void => {
          if (!sheet) return;
          const isTrimmed = sheet.trimmed === true;
          const isDeduped = sheetParams?.dedupe === true;
          const trimSavings = !isTrimmed ? estimateTrimSavingsPercent(layerFrames, width, height, sheet.additive) : 0;
          const pngGuide = formatByteReductionGuide({
            label: `${labelPrefix}.sheet.png`,
            bytes: sheet.png.byteLength,
            trimmed: isTrimmed,
            trimSavingsPercent: trimSavings,
            deduped: isDeduped,
          });
          if (pngGuide) byteGuides.push(pngGuide);
          if (sheet.webp) {
            const webpGuide = formatByteReductionGuide({
              label: `${labelPrefix}.sheet.webp`,
              bytes: sheet.webp.byteLength,
              trimmed: isTrimmed,
              trimSavingsPercent: trimSavings,
              deduped: isDeduped,
              webpQuality: sheetWebpQuality,
              webpMode: sheetWebpMode,
            });
            if (webpGuide) byteGuides.push(webpGuide);
          }
        };

        const sheetExtra = {
          ...(options.quantize !== undefined ? { quantize: options.quantize } : {}),
          ...(options.hitboxes ? { hitboxes: true, hitboxThreshold: options.hitboxThreshold ?? 0.2 } : {}),
          ...(options.flow ? { opticalFlow: true } : {}),
        };
        const exportedSheets: { sheet: ExportSheet; layer?: "front" | "back" }[] = [];
        if (backFrames) {
          const frontSheet = sheetParams
            ? await attachWebp(buildSheet({ params: sheetParams, frames, normalFrames, flowFrames, emissiveFrames, canvas, events: graph.events, clips: graph.clips, name: `${name}-front`, ...sheetExtra }))
            : null;
          const backSheet = sheetParams
            ? await attachWebp(buildSheet({ params: sheetParams, frames: backFrames, canvas, events: graph.events, clips: graph.clips, name: `${name}-back`, ...sheetExtra }))
            : null;
          if (frontSheet && backSheet) exportedSheets.push({ sheet: frontSheet, layer: "front" }, { sheet: backSheet, layer: "back" });
          collectSheetGuides(frontSheet, frames, `${name}-front`);
          collectSheetGuides(backSheet, backFrames, `${name}-back`);
          for (const output of graph.outputs) {
            const params = constParams(output.params);
            if (output.type === "output.webp") {
              const res = await writeAnimatedWebp(
                session,
                { node: output, params, frames: combined, canvas, events: graph.events, clips: graph.clips, outDir, name, source, sheet: null },
                { ...(options.webpQuality !== undefined ? { webpQuality: options.webpQuality } : {}), ...(options.webpMode !== undefined ? { webpMode: options.webpMode } : {}) },
              );
              written.push(...res.written);
              const g = formatByteReductionGuide({
                label: `${name}.webp`,
                bytes: res.bytes,
                trimmed: true,
                webpQuality: res.quality,
                webpMode: res.mode,
                isAnimated: true,
              });
              if (g) byteGuides.push(g);
              continue;
            }
            const writer = WRITERS[output.type];
            if (!writer) throw new CliError("E_RENDER", `nodes.${output.id}`, `出力ノード ${output.type} の書き出しが実装されていません。`, undefined, 2);
            if (output.type === "output.gif" || output.type === "output.apng") {
              written.push(...writer({ node: output, params, frames: combined, canvas, events: graph.events, clips: graph.clips, outDir, name, source, sheet: null }));
            } else {
              written.push(
                ...writer({
                  node: output,
                  params,
                  frames,
                  normalFrames,
                  flowFrames,
                  emissiveFrames,
                  canvas,
                  events: graph.events,
                  clips: graph.clips,
                  outDir,
                  name: `${name}-front`,
                  source,
                  sheet: output.type === "output.spritesheet" ? frontSheet : null,
                }),
                ...writer({
                  node: output,
                  params,
                  frames: backFrames,
                  canvas,
                  events: graph.events,
                  clips: graph.clips,
                  outDir,
                  name: `${name}-back`,
                  source,
                  sheet: output.type === "output.spritesheet" ? backSheet : null,
                }),
              );
            }
          }
        } else {
          const sheet = sheetParams
            ? await attachWebp(buildSheet({ params: sheetParams, frames, normalFrames, flowFrames, emissiveFrames, canvas, events: graph.events, clips: graph.clips, name, ...sheetExtra }))
            : null;
          if (sheet) exportedSheets.push({ sheet });
          collectSheetGuides(sheet, frames, name);
          for (const output of graph.outputs) {
            const params = constParams(output.params);
            if (output.type === "output.webp") {
              const res = await writeAnimatedWebp(
                session,
                { node: output, params, frames, normalFrames, flowFrames, emissiveFrames, canvas, events: graph.events, clips: graph.clips, outDir, name, source, sheet },
                { ...(options.webpQuality !== undefined ? { webpQuality: options.webpQuality } : {}), ...(options.webpMode !== undefined ? { webpMode: options.webpMode } : {}) },
              );
              written.push(...res.written);
              const g = formatByteReductionGuide({
                label: `${name}.webp`,
                bytes: res.bytes,
                trimmed: true,
                webpQuality: res.quality,
                webpMode: res.mode,
                isAnimated: true,
              });
              if (g) byteGuides.push(g);
              continue;
            }
            const writer = WRITERS[output.type];
            if (!writer) throw new CliError("E_RENDER", `nodes.${output.id}`, `出力ノード ${output.type} の書き出しが実装されていません。`, undefined, 2);
            written.push(...writer({ node: output, params, frames, normalFrames, flowFrames, emissiveFrames, canvas, events: graph.events, clips: graph.clips, outDir, name, source, sheet }));
          }
        }
        const statsPath = join(outDir, `${name}.stats.json`);
        writeFileSync(statsPath, formatStatsJson(stats, warnings, seam));
        written.push({ path: statsPath, size: "", note: "フレームごとの統計と警告" });

        // ゲームへの書き出し（SPEC 14.6）。成果物だけを、取り込み形式で、ゲームの素材のフォルダへ置く。確認用の画像は置かない。
        if (exportTo && exportedSheets.length > 0) {
          try {
            mkdirSync(exportTo.dir, { recursive: true });
            for (const { sheet, layer } of exportedSheets) {
              const items = exportFiles(exportTo.format, sheet, { source, resDir: exportTo.resDir });
              for (const item of items) {
                const path = join(exportTo.dir, item.name);
                writeFileSync(path, item.data);
                written.push({ path, size: item.name.endsWith(".png") || item.name.endsWith(".webp") ? `${sheet.width}×${sheet.height}` : "", note: item.note });
              }
              manifestEntries.push(manifestEntry(sheet, items, source, layer));
            }
          } catch (error) {
            throw new CliError("E_WRITE", exportTo.dir, `ゲームへの書き出しを、書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
          }
        }
      }
      // 部品を使っているノードは、部品の出力を描いている（SPEC 2.6）。種類は「part.<部品の名前>」と出す。
      const instance = node === null ? undefined : graph.instances[node];
      const type = node === null ? "" : instance ? `part.${instance.part}` : graph.nodes[node]!.type;
      const what = node === null ? `rendered ${label}` : `rendered ${file} のノード "${node}"（${type}）の出力`;
      const withSet = [overrides.length > 0 ? `、--set ${overrideText}` : "", disabledNodes.length > 0 ? `、--disable ${disabledNodes.join(",")}` : ""].join("");
      sections.push({ title: `${what}（${width}×${height}、${book ? `${frameCount} コマ` : `${frameCount} フレーム、loop ${loop}`}${withSet}）`, written, stats, warnings, seam, diagnostics, byteGuides, unit: book ? "コマ" : "フレーム" });
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("E_WRITE", outDir, `出力を書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  const ended = performance.now();

  // 監視しているときは、1 行にまとめる。警告は、そのまま出す。
  if (compact) {
    const section = sections[0]!;
    const exported = section.written.filter((item) => item.note.startsWith("ゲーム用")).map((item) => item.path);
    console.log(`${clock()} rendered ${label} → ${exported.length > 0 ? exported.join("、") : `${outDir}/`}（${seconds(ended - started)}）`);
    for (const warning of section.warnings) console.log(formatIssue({ severity: "warning", path: "", ...warning }));
    return { code: 0, exported: manifestEntries };
  }

  // 4. 要約。Claude はこの出力とコンタクトシートだけで次の修正を決める。
  let totalWarnings = 0;
  for (const section of sections) {
    console.log(section.title);
    console.log(formatTable(section.written.map((item) => [item.path, item.size, item.note])));
    console.log("");
    printStats(section.stats, section.unit);
    if (section.seam) {
      console.log(`ループの継ぎ目: 最後→最初のフレームの変化 ${section.seam.seam}、隣り合うフレームの変化（中央値）${section.seam.typical}。大きく違うと、継ぎ目で絵が跳ぶ。`);
    }
    console.log("");
    if (section.warnings.length === 0) {
      console.log("警告: なし");
    } else {
      totalWarnings += section.warnings.length;
      for (const warning of section.warnings) console.log(formatIssue({ severity: "warning", path: "", ...warning }));
    }
    if (section.diagnostics.length > 0) {
      console.log("");
      console.log("警告の原因ノード診断（--diagnose）:");
      console.log(
        formatTable([
          ["warning", "frame", "node", "type", "状況", "修正方法"],
          ...section.diagnostics.map((d) => [d.warning, String(d.frame), d.nodeId, d.nodeType, d.detail, d.hint]),
        ]),
      );
    }
    for (const guide of section.byteGuides) {
      console.log(guide);
    }
    console.log("");
  }
  if (targets.length > 0 || isConfirmRun) {
    const flags = [targets.length > 0 ? "--node" : "", overrides.length > 0 ? "--set" : "", disabledNodes.length > 0 ? "--disable" : ""].filter(Boolean).join(" と ");
    console.log(`${flags} を付けたので、成果物（スプライトシートなど）は書き出していません。外すと書き出します。${isConfirmRun ? "グラフファイルは変えていません。" : ""}`);
    console.log("");
  }
  const launch = launched ? `ブラウザの起動 ${seconds(drawStarted - launchStarted)}` : "ブラウザは起動済み";
  console.log(`所要時間: ${seconds(ended - started)}（${launch}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`);
  if (strict && totalWarnings > 0) {
    console.log(`--strict が指定されているため、警告 ${totalWarnings} 件により終了コード 1 で終わります。`);
    return { code: 1, exported: manifestEntries };
  }
  return { code: 0, exported: manifestEntries };
}

/**
 * `--sweep` で指定されたパラメータ・シードの組み合わせを、1 つのブラウザセッションで一括検証する。
 * 成果物は書き出さず、統計一覧（`<name>.sweep.json`）と比較コンタクトシート 2 枚を出力する。
 */
async function runSweep(job: Job, options: RenderOptions, sessions: Sessions): Promise<number> {
  const { file, name } = job;
  const { disabledNodes } = options;
  const started = performance.now();
  const text = readGraphFile(file);
  const parsed = parseJson(text);
  const images = new ImageStore(file);
  if (parsed.value === undefined) {
    const validated = validateText(text, registry, { image: images.info });
    for (const issue of validated.issues) console.log(formatIssue(issue));
    return 1;
  }
  const baseJson = options.overrides.length > 0 ? applyOverrides(parsed.value, options.overrides) : parsed.value;
  const compileOptions = {
    image: images.info,
    ...(disabledNodes.length > 0 ? { disabledNodes: new Set(disabledNodes) } : {}),
  };
  const baseCompiled = compileGraph(baseJson, registry, compileOptions);
  if (!baseCompiled.graph) {
    for (const issue of baseCompiled.issues) console.log(formatIssue(issue));
    console.log(`ng ${file}（元のグラフにエラーがあるため、--sweep を実行できません）。`);
    return 1;
  }
  if (disabledNodes.length > 0) checkTargets(baseCompiled.graph, disabledNodes);
  const cases = expandSweepCases(baseJson, options.sweeps);
  const { width, height, frames: frameCount, loop } = baseCompiled.graph.canvas;
  const encoded = images.encoded();

  const launchStarted = performance.now();
  const { session, launched } = await sessions.get();
  const drawStarted = performance.now();
  let rendererName = "";
  let hadError = false;

  const reports: SweepCaseReport[] = [];
  const visuals: { index: number; hasWarning: boolean; row: SweepRow }[] = [];

  for (let idx = 0; idx < cases.length; idx++) {
    const item = cases[idx]!;
    const caseJson = item.overrides.length > 0 ? applyOverrides(baseJson, item.overrides) : baseJson;
    const paramMap: Record<string, JsonValue> = {};
    for (const ov of [...options.overrides, ...item.overrides]) paramMap[ov.name] = ov.value;

    const compiled = compileGraph(caseJson, registry, compileOptions);
    if (!compiled.graph) {
      hadError = true;
      const first = compiled.issues.find((issue) => issue.severity === "error");
      reports.push({
        label: item.label,
        params: paramMap,
        error: first ? `${first.code} ${first.path}: ${first.message}` : "検証エラー",
        peakCoverage: 0,
        peakSolid: 0,
        maxAlpha: 0,
        edgeFrames: [],
        loopSeam: null,
        warnings: [],
      });
      continue;
    }

    const opened = await session.open(caseJson, {
      images: encoded,
      keepCache: true,
      ...(disabledNodes.length > 0 ? { disabledNodes } : {}),
    });
    rendererName = opened.renderer;
    const all = await session.renderAllLayers({ layers: ["front", "back"] });
    const frames = all.front;
    const backFrames = all.back;
    const combined = backFrames ? frames.map((front, i) => compositeOver(backFrames[i]!, front)) : frames;
    const stats = combined.map((frame, i) => frameStats(i, frame, width, height));
    const seam = loop ? loopSeam(combined) : null;
    const warnings = [...renderWarnings(stats, loop, seam), ...(await flipbookWarnings(session, compiled.graph))];
    const edgeFrames = stats.filter((s) => s.touchesEdge).map((s) => s.frame);
    const peakCoverage = Math.max(0, ...stats.map((s) => s.coverage));
    const peakSolid = Math.max(0, ...stats.map((s) => s.solid));
    const maxAlpha = Math.max(0, ...stats.map((s) => s.maxAlpha));
    reports.push({
      label: item.label,
      params: paramMap,
      error: null,
      peakCoverage,
      peakSolid,
      maxAlpha,
      edgeFrames,
      loopSeam: seam,
      warnings,
    });
    visuals.push({
      index: idx,
      hasWarning: warnings.length > 0,
      row: {
        label: item.label,
        frames,
        ...(backFrames ? { backFrames } : {}),
        clippedFrames: new Set(edgeFrames),
        warnings: warnings.map((w) => w.code),
      },
    });
  }
  const drawEnded = performance.now();

  const outDir = options.out ?? join(options.outDir ?? "out", name);
  const written: Written[] = [];
  try {
    mkdirSync(outDir, { recursive: true });
    const jsonPath = join(outDir, `${name}.sweep.json`);
    writeFileSync(jsonPath, formatSweepJson(basename(file), reports, disabledNodes));
    written.push({ path: jsonPath, size: "", note: `スイープ検証の結果（${reports.length} 通り）` });

    if (visuals.length > 0) {
      // 比較シートは最大 MAX_SWEEP_SHEET_ROWS 行。警告のあるパターンを優先して先頭へ載せる。
      const selected =
        visuals.length <= MAX_SWEEP_SHEET_ROWS
          ? visuals
          : [...visuals.filter((v) => v.hasWarning), ...visuals.filter((v) => !v.hasWarning)].slice(0, MAX_SWEEP_SHEET_ROWS);
      const sampleIndices = sampleFrameIndices(frameCount, 5);
      const fittedSweepRef = fitRefSpec(options.ref, width, height);
      const refImage = fittedSweepRef.ref ?? fittedSweepRef.refFrames?.[0];
      const sheetOpts = {
        frameWidth: width,
        frameHeight: height,
        sampleIndices,
        ...(options.scale ? { scale: options.scale } : {}),
        ...(refImage ? { ref: refImage } : {}),
      };
      const rows = selected.map((item) => item.row);
      const dark = composeSweepSheet(rows, { ...sheetOpts, ...(options.background ? { background: options.background } : {}) });
      const light = composeSweepSheet(rows, { ...sheetOpts, theme: "light" });
      const darkPath = join(outDir, `${name}.sweep.contact.png`);
      const lightPath = join(outDir, `${name}.sweep.contact.light.png`);
      writeFileSync(darkPath, encodePng(dark.width, dark.height, dark.data, 6));
      writeFileSync(lightPath, encodePng(light.width, light.height, light.data, 6));
      const frameList = sampleIndices.join(",");
      const omitted = visuals.length > selected.length ? `（全 ${visuals.length} 件のうち警告優先で ${selected.length} 件）` : "";
      written.push(
        { path: darkPath, size: `${dark.width}×${dark.height}`, note: `スイープ比較（暗い背景、フレーム ${frameList}、${dark.scale} 倍）${omitted}` },
        { path: lightPath, size: `${light.width}×${light.height}`, note: `スイープ比較（明るい背景）。同じ並び` },
      );
    }
  } catch (error) {
    throw new CliError("E_WRITE", outDir, `出力を書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  const ended = performance.now();

  const withDisable = disabledNodes.length > 0 ? `、--disable ${disabledNodes.join(",")}` : "";
  console.log(`sweep ${file}（${width}×${height}、${frameCount} フレーム、loop ${loop}、${reports.length} 通り${withDisable}）`);
  console.log(formatTable(written.map((item) => [item.path, item.size, item.note])));
  console.log("");
  console.log(
    formatTable([
      ["case", "warnings", "peakSolid", "maxAlpha", "edge", ...(loop ? ["loopSeam"] : [])],
      ...reports.map((r) => [
        r.label,
        r.error !== null ? `ERROR: ${r.error}` : r.warnings.length > 0 ? r.warnings.map((w) => w.code).join(", ") : "OK",
        r.error !== null ? "-" : r.peakSolid.toFixed(4),
        r.error !== null ? "-" : r.maxAlpha.toFixed(3),
        r.edgeFrames.length > 0 ? formatFrameRanges(r.edgeFrames) : "",
        ...(loop ? [r.loopSeam ? `${r.loopSeam.seam}/${r.loopSeam.typical}` : "-"] : []),
      ]),
    ]),
  );
  console.log("");
  const cleanCount = reports.filter((r) => r.error === null && r.warnings.length === 0).length;
  const errorCount = reports.filter((r) => r.error !== null).length;
  const warnCounts = new Map<string, number>();
  for (const r of reports) {
    for (const w of r.warnings) warnCounts.set(w.code, (warnCounts.get(w.code) ?? 0) + 1);
  }
  const warnSummary = [...warnCounts.entries()].map(([code, count]) => `${code}: ${count} 件`).join("、");
  const warnedCount = reports.length - cleanCount - errorCount;
  console.log(
    `結果: ${reports.length} 通りのうち ${cleanCount} 通りが警告なし` +
      `${warnedCount > 0 ? `、${warnedCount} 通りに警告あり（${warnSummary}）` : ""}` +
      `${errorCount > 0 ? `、${errorCount} 通りがエラー` : ""}。成果物は書き出していません。グラフファイルは変えていません。`,
  );
  const launch = launched ? `ブラウザの起動 ${seconds(drawStarted - launchStarted)}` : "ブラウザは起動済み";
  console.log(`所要時間: ${seconds(ended - started)}（${launch}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`);
  if (options.strict && warnedCount > 0) {
    console.log(`--strict が指定されているため、${warnedCount} 通りの警告により終了コード 1 で終わります。`);
    return 1;
  }
  return hadError ? 1 : 0;
}

/** 監視するときの、変更を見に行く間隔（ミリ秒）。 */
const POLL_MS = 250;
/** 変更を見つけてから、描き始めるまでに待つ時間（ミリ秒）。書いている途中のファイルを、読まないため。 */
const SETTLE_MS = 60;

const USAGE =
  "`fxgraph render <file または フォルダ>... [--out <dir> | --out-dir <baseDir>] [--scale <n>] [--bg <color>] [--ref <silhouette | PNG>] [--show-anchor] [--node <id>] [--set <名前>=<値>] [--variant <名前>:<k>=<v>,...] [--all-variants] [--sweep <bounds | 名前=値…>] [--strict] [--webp] [--webp-quality <1-100>] [--webp-mode lossy|near-lossless|lossless] [--export <dir> [--format <形式>] [--manifest <file>] [--codegen <ts|gd|cs> [--codegen-out <file>]]] [--image <PNG または フォルダ>] [--watch]` の形で実行する。";

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** フォルダなら、直下の、名前が ending で終わるファイルを、名前の順に並べる。ファイルなら、そのまま。同じファイルは、1 つにまとめる。 */
export function expandPaths(inputs: readonly string[], ending: RegExp): string[] {
  const files = inputs.flatMap((input) =>
    isDirectory(input)
      ? readdirSync(input)
          .filter((entry) => ending.test(entry))
          .sort()
          .map((entry) => join(input, entry))
      : [input],
  );
  return [...new Set(files.map((file) => resolve(file)))].map((absolute) => files.find((file) => resolve(file) === absolute)!);
}

/**
 * 引数を、描くものの一覧にする。
 * グラフ（inputs）は、グラフファイルか、フォルダ。フォルダは、直下の `*.fx.json` を、名前の順に並べる。
 * 画像（imageInputs。--image）があれば、1 つのグラフを、画像ごとに描く。画像も、PNG か、フォルダ（直下の `*.png`）。
 * 出力するファイルの名前が同じになるものが 2 つあれば、エラー。
 */
function expandJobs(
  inputs: readonly string[],
  imageInputs: readonly string[],
  variants: readonly VariantSpec[] = [],
  allVariants = false,
): Job[] {
  const graphs = expandPaths(inputs, /\.fx\.json$/);
  let jobs: Job[];
  if (imageInputs.length === 0) {
    if (variants.length > 0 || allVariants) {
      jobs = graphs.flatMap((file) => {
        const list: Job[] = [];
        const base = graphName(file);
        const byVariant = new Map<string, VariantSpec>();
        if (allVariants) {
          list.push({ file, name: base, image: null });
          for (const v of extractGraphVariants(file)) byVariant.set(v.name, v);
        }
        for (const v of variants) byVariant.set(v.name, v);
        for (const variant of byVariant.values()) {
          list.push({
            file,
            name: `${base}-${variant.name}`,
            image: null,
            variantName: variant.name,
            variantOverrides: variant.overrides,
          });
        }
        return list;
      });
    } else {
      jobs = graphs.map((file) => ({ file, name: graphName(file), image: null }));
    }
  } else {
    const file = graphs[0];
    if (file === undefined || graphs.length > 1) {
      throw new CliError("E_ARGS", "--image", "--image は、グラフを 1 つだけ指定して使います。1 つのグラフを、画像ごとに描きます。", "グラフファイルを 1 つだけ指定する。");
    }
    jobs = expandPaths(imageInputs, /\.(png|apng|gif|webp)$/i).map((image) => ({
      file,
      name: `${basename(image).replace(/\.(png|apng|gif|webp)$/i, "")}-${graphName(file)}`,
      image,
    }));
  }
  const byName = new Map<string, Job>();
  const byResolved = new Map<string, Job>();
  const baseRoot = resolve("out");
  for (const job of jobs) {
    if (!job.name || job.name === "." || job.name === ".." || /[\\/]/.test(job.name)) {
      throw new CliError(
        "E_ARGS",
        job.file,
        `ファイル "${job.file}" から安全な出力名（"${job.name}"）を作れません。`,
        "先頭がドットだけのファイル名（.fx.json 等）を避け、英数字などの名前を付ける。",
      );
    }
    const candidate = resolve(baseRoot, job.name);
    if (candidate === baseRoot || !candidate.startsWith(`${baseRoot}${sep}`)) {
      throw new CliError("E_ARGS", job.file, `出力先 "${job.name}" がベースフォルダの外を指しています。`, "安全なファイル名に変更する。");
    }
    const other = byName.get(job.name) ?? byResolved.get(candidate);
    if (other) {
      throw new CliError("E_ARGS", "render", `出力するファイルの名前（${job.name}）が同じになるものが、2 つあります（${jobLabel(other)}、${jobLabel(job)}）。`, "どちらかのファイルの名前を変える。");
    }
    byName.set(job.name, job);
    byResolved.set(candidate, job);
  }
  return jobs;
}

function printError(error: CliError): void {
  console.error(formatIssue({ severity: "error", code: error.code, path: error.path, message: error.message, ...(error.hint ? { hint: error.hint } : {}) }));
}

/** 一括書き出しマニフェスト（`--manifest`）を書き出す。 */
function writeManifest(path: string, entries: readonly ExportManifestEntry[], format: ExportFormat): void {
  try {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    writeFileSync(path, manifestJson(entries, format));
  } catch (error) {
    throw new CliError("E_WRITE", path, `マニフェストを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
}

/** ゲームエンジン向け型付きカタログ（`--codegen`）と任意のランタイムプレイヤー（`--runtime`）を書き出す。 */
function writeCodegen(
  target: CodegenTarget,
  outPath: string,
  entries: readonly ExportManifestEntry[],
  exportTo: ExportTarget,
  runtime = false,
): string | null {
  try {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(outPath, generateCatalogCode(target, entries, { format: exportTo.format, resDir: exportTo.resDir }));
    if (runtime) {
      const runtimePath = join(dirname(resolve(outPath)), defaultRuntimeFileName(target));
      writeFileSync(runtimePath, generateRuntimePlayer(target, { catalogFile: basename(outPath) }));
      return runtimePath;
    }
    return null;
  } catch (error) {
    throw new CliError("E_WRITE", outPath, `カタログコードを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
}

/** ブラウザか常駐デーモンとの接続が使えなくなったときのエラーか。 */
function sessionLost(error: unknown): boolean {
  return !(error instanceof CliError) || error.code === "E_BROWSER";
}

/**
 * グラフと、グラフが読み込む画像を監視して、変わったグラフを描き直す（SPEC 14.6「監視して、書き出し直す」）。
 * 最初に、全部を 1 回描く。Ctrl+C で終わる。終了コードは 0。
 */
async function watchGraphs(inputs: readonly string[], imageInputs: readonly string[], options: RenderOptions, sessions: Sessions): Promise<number> {
  let stopping = false;
  const stop = (): void => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  /** 描くもの（名前）ごとの、前に描いたときの状態。グラフファイルと、読み込む画像。どちらも、読む前のもの。 */
  const drawn = new Map<string, { label: string; graph: string; images: WatchedFiles; exported: ExportManifestEntry[] }>();
  const destination = options.exportTo ? `${options.exportTo.dir}（${options.exportTo.format}）へ書き出します。` : "";
  const watched = [...inputs, ...imageInputs].join("、");
  console.log(`監視しています: ${watched}。グラフか、読み込む画像が変わると、描き直します。${destination}Ctrl+C で終わります。`);

  const feedback = recordOutputs();
  let listError = "";
  while (!stopping) {
    let jobs: Job[] = [];
    try {
      jobs = expandJobs(inputs, imageInputs);
      listError = "";
    } catch (error) {
      // 同じエラーを、見に行くたびに出さない。
      const message = error instanceof Error ? error.message : String(error);
      if (listError !== message) printWatchError(error);
      listError = message;
    }
    let manifestDirty = false;
    /** この回に、外部からの変更を取り込まずに描き直したか。取り込んで描いたか。 */
    let repeated = false;
    let external = false;
    let stuckReported = false;
    for (const job of jobs) {
      if (stopping) break;
      const { file } = job;
      const label = jobLabel(job);
      const before = drawn.get(job.name);
      const graphStamp = fileStamp(file);
      const changedImages = before?.images.changedFiles() ?? [];
      const sameGraph = before?.graph === graphStamp;
      if (sameGraph && changedImages.length === 0) continue;
      if (sameGraph && feedback.isStuck(changedImages, [...drawn.values()].map((state) => state.images))) {
        // 同じ循環につながるグラフがいくつあっても、警告は 1 回だけ出す。
        if (!stuckReported) printFeedbackWarning(changedImages);
        stuckReported = true;
        before.images.accept(changedImages);
        continue;
      }
      // 書いている途中を読まないように、少し待つ。まだ変わるなら、次の回に回す。
      await sleep(SETTLE_MS);
      if (fileStamp(file) !== graphStamp) continue;
      if (graphStamp === "missing") {
        drawn.set(job.name, { label, graph: graphStamp, images: new WatchedFiles(feedback), exported: [] });
        console.log(`${clock()} ${file} がありません。`);
        continue;
      }
      const images = new WatchedFiles(feedback);
      // 差し替える画像は、読む前に失敗したときも、監視する（直したら、描き直す）。
      if (job.image !== null) images.record(job.image);
      let exported: ExportManifestEntry[] = before?.exported ?? [];
      try {
        const draw = (): ReturnType<typeof renderGraph> => renderGraph(job, options, sessions, undefined, images);
        const rendered = await draw().catch(async (error: unknown) => {
          if (!sessionLost(error)) throw error;
          // ブラウザか常駐デーモンが止まっている（常駐デーモンは、使わない時間が続くと終わる）。起動し直して、もう一度だけ描く。
          await sessions.close().catch(() => undefined);
          return draw();
        });
        if (rendered.code === 0) {
          exported = rendered.exported;
          manifestDirty = true;
        }
      } catch (error) {
        printWatchError(error);
        if (sessionLost(error)) await sessions.close().catch(() => undefined);
      }
      if (sameGraph && before.images.externalKey() === images.externalKey()) {
        repeated = true;
      } else {
        external = true;
        feedback.endRound(false);
      }
      // グラフと画像の状態は、読む前のもの。描いている間に書き換えられたら、次の回に、もう一度描く。
      drawn.set(job.name, { label, graph: graphStamp, images, exported });
    }
    feedback.endRound(repeated && !external);
    for (const [name, state] of [...drawn]) {
      if (listError || jobs.some((job) => job.name === name)) continue;
      drawn.delete(name);
      manifestDirty = true;
      console.log(`${clock()} ${state.label} がなくなりました。書き出したファイルは、そのまま残します。`);
    }
    if (manifestDirty && options.exportTo && (options.manifest || options.codegen)) {
      const allEntries = [...drawn.values()].flatMap((state) => state.exported);
      if (options.manifest) {
        try {
          writeManifest(options.manifest, allEntries, options.exportTo.format);
        } catch (error) {
          if (!(error instanceof CliError)) throw error;
          printError(error);
        }
      }
      if (options.codegen) {
        const outPath = options.codegenOut ?? join(options.exportTo.dir, defaultCodegenFileName(options.codegen));
        try {
          writeCodegen(options.codegen, outPath, allEntries, options.exportTo, options.runtime === true);
        } catch (error) {
          if (!(error instanceof CliError)) throw error;
          printError(error);
        }
      }
    }
    if (!stopping) await sleep(POLL_MS);
  }
  console.log("監視を終了します。");
  return 0;
}

/**
 * `fxgraph render <file または フォルダ>... [--out <dir>] [--scale <n>] [--bg <color>] [--node <id>]... [--set <名前>=<値>]...
 * [--strict] [--export <dir> [--format <形式>] [--manifest <file>]] [--watch]`（SPEC 10.2、11 章、14.6）。
 */
export async function runRender(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      "out-dir": { type: "string" },
      scale: { type: "string" },
      bg: { type: "string" },
      ref: { type: "string" },
      "ref-grid": { type: "string" },
      node: { type: "string", multiple: true },
      disable: { type: "string", multiple: true },
      set: { type: "string", multiple: true },
      variant: { type: "string", multiple: true },
      "all-variants": { type: "boolean" },
      sweep: { type: "string", multiple: true },
      diagnose: { type: "boolean" },
      strict: { type: "boolean" },
      "show-anchor": { type: "boolean" },
      "show-events": { type: "boolean" },
      webp: { type: "boolean" },
      "webp-quality": { type: "string" },
      "webp-mode": { type: "string" },
      quantize: { type: "string" },
      hitboxes: { type: "boolean" },
      "hitbox-threshold": { type: "string" },
      flow: { type: "boolean" },
      export: { type: "string" },
      format: { type: "string" },
      manifest: { type: "string" },
      codegen: { type: "string" },
      "codegen-out": { type: "string" },
      runtime: { type: "boolean" },
      watch: { type: "boolean" },
      jobs: { type: "string" },
      image: { type: "string", multiple: true },
      "image-node": { type: "string" },
    },
    allowPositionals: true,
  });
  if (positionals.length === 0) throw new CliError("E_ARGS", "render", "グラフファイルか、グラフファイルのあるフォルダを指定します。", USAGE);
  const watch = values.watch === true;
  const strict = values.strict === true;
  const targets = values.node ?? [];
  const disabledNodes = values.disable ?? [];
  const overrides = parseOverrides(values.set ?? [], { allowEnum: true });
  const variants = parseVariants(values.variant ?? []);
  const allVariants = values["all-variants"] === true;
  const sweeps = (values.sweep ?? []).map(parseSweepSpec);
  const confirming = targets.length > 0 || disabledNodes.length > 0 || overrides.length > 0 || sweeps.length > 0;
  if (sweeps.length > 0 && targets.length > 0) {
    throw new CliError("E_ARGS", "--sweep", "--sweep は --node と一緒には使えません。", "--node を外して実行する。");
  }
  if (strict && watch) {
    throw new CliError("E_ARGS", "--strict", "--strict は --watch と一緒には使えません。", "--watch を外して実行する。");
  }
  if ((variants.length > 0 || allVariants) && (confirming || watch || (values.image ?? []).length > 0)) {
    throw new CliError("E_ARGS", "--variant", "--variant / --all-variants は --node・--disable・--set・--sweep・--watch・--image と一緒には使えません。", "バリアント指定のみで実行する。");
  }
  const exportTo = parseExport(values.export, values.format, confirming);
  if (values.manifest !== undefined && !exportTo) {
    throw new CliError("E_ARGS", "--manifest", "--manifest は --export と一緒に使います。", "`--export <フォルダ> --manifest <マニフェスト.json>` のように書く。");
  }
  const codegen = parseCodegen(values.codegen);
  if (codegen !== null && !exportTo) {
    throw new CliError("E_ARGS", "--codegen", "--codegen は --export と一緒に使います。", "`--export <フォルダ> --codegen ts` のように書く。");
  }
  if (values["codegen-out"] !== undefined && codegen === null) {
    throw new CliError("E_ARGS", "--codegen-out", "--codegen-out は --codegen と一緒に使います。", "`--codegen ts --codegen-out <file>` のように書く。");
  }
  if (values.runtime === true && codegen === null) {
    throw new CliError("E_ARGS", "--runtime", "--runtime は --codegen と一緒に使います。", "`--export <フォルダ> --codegen gd --runtime` のように書く。");
  }
  if (values.out !== undefined && values["out-dir"] !== undefined) {
    throw new CliError("E_ARGS", "--out-dir", "--out と --out-dir は同時には使えません。", "単一フォルダ直下なら --out、ベースフォルダ指定（複数ファイル・--all-variants 可）なら --out-dir を選ぶ。");
  }
  if (values.out !== undefined && values.out.trim() === "") {
    throw new CliError("E_ARGS", "--out", "--out に空のパスは指定できません。", "`--out out/my-fx` のように出力先フォルダを指定する。");
  }
  if (values["out-dir"] !== undefined && values["out-dir"].trim() === "") {
    throw new CliError("E_ARGS", "--out-dir", "--out-dir に空のパスは指定できません。", "`--out-dir dist/fx` のように出力ベースフォルダを指定する。");
  }
  const options: RenderOptions = {
    scale: parseScale(values.scale),
    background: parseBackground(values.bg),
    ref: loadRefSpec(values.ref, parseRefGrid(values["ref-grid"])),
    targets,
    overrides,
    sweeps,
    out: values.out,
    outDir: values["out-dir"],
    exportTo,
    manifest: values.manifest,
    codegen,
    codegenOut: values["codegen-out"],
    runtime: values.runtime === true,
    flow: values.flow === true,
    strict,
    showAnchor: values["show-anchor"] === true,
    showEvents: values["show-events"] === true,
    disabledNodes,
    diagnose: values.diagnose === true,
    webp: values.webp === true,
    webpQuality: parseWebpQualityOption(values["webp-quality"]),
    webpMode: parseWebpModeOption(values["webp-mode"]),
    quantize: parseQuantizeOption(values.quantize),
    hitboxes: values.hitboxes === true,
    hitboxThreshold: parseHitboxThreshold(values["hitbox-threshold"]),
    imageNode: values["image-node"],
    compact: watch,
  };
  const parallelJobs = parseJobsOption(values.jobs);
  const imageInputs = values.image ?? [];
  if (options.imageNode !== undefined && imageInputs.length === 0) {
    throw new CliError("E_ARGS", "--image-node", "--image-node は、--image と一緒に使います。", "`--image <PNG か、フォルダ> --image-node <ノード ID>` のように書く。");
  }
  // 監視は、フォルダに増えた画像も描く。同じフォルダへ書き出すと、成果物をまた画像として読み、ファイルが増え続ける。
  const sameFolder = watch && exportTo ? imageInputs.find((input) => canonical(input) === canonical(exportTo.dir)) : undefined;
  if (sameFolder !== undefined) {
    throw new CliError(
      "E_ARGS",
      "--export",
      `--watch のときは、--image のフォルダ（${sameFolder}）と同じフォルダへ書き出せません。書き出した成果物を、また画像として読み、ファイルが増え続けます。`,
      "--export を、--image とは別のフォルダにする。",
    );
  }

  // グラフが 1 つで、画像を差し替えず、バリアントもなく、監視しないときだけ、--out、--node、--set、--sweep を使える。
  const jobs = expandJobs(positionals, imageInputs, variants, allVariants);
  const single = jobs.length === 1 && imageInputs.length === 0 && variants.length === 0 && !allVariants && !positionals.some(isDirectory);
  if (!single && values.out !== undefined) {
    throw new CliError(
      "E_ARGS",
      "--out",
      "--out は、グラフを 1 つだけ描くときに使います。複数のグラフ、フォルダ、--image、--variant / --all-variants で出力ベースフォルダを変えるには --out-dir を使います。",
      "`--out-dir <dir>` に変える（既定の out/<名前>/ でよければ --out を外す）。",
    );
  }
  if (confirming && (!single || watch)) {
    const flag = sweeps.length > 0 ? "--sweep" : targets.length > 0 ? "--node" : "--set";
    throw new CliError("E_ARGS", flag, "--node、--set、--sweep は、グラフを 1 つだけ描くときに使います。--image、--watch とも、一緒には使えません。", "グラフファイルを 1 つだけ指定して、--image と --watch を外す。");
  }
  if (jobs.length === 0 && !watch) {
    if (imageInputs.length > 0) throw new CliError("E_ARGS", "--image", `${imageInputs.join("、")} に、PNG がありません。`, "PNG のファイルか、PNG のあるフォルダを指定する。");
    throw new CliError("E_ARGS", "render", `${positionals.join("、")} に、グラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const sessions = new Sessions(watch);
  try {
    if (watch) return await watchGraphs(positionals, imageInputs, options, sessions);
    if (sweeps.length > 0) return await runSweep(jobs[0]!, options, sessions);
    if (single) {
      const rendered = await renderGraph(jobs[0]!, options, sessions);
      if (options.manifest && options.exportTo && rendered.exported.length > 0) {
        writeManifest(options.manifest, rendered.exported, options.exportTo.format);
        console.log(`マニフェストを書き出しました: ${options.manifest}（${rendered.exported.length} 件、形式 ${options.exportTo.format}）`);
      }
      if (options.codegen && options.exportTo && rendered.exported.length > 0) {
        const outPath = options.codegenOut ?? join(options.exportTo.dir, defaultCodegenFileName(options.codegen));
        const runtimePath = writeCodegen(options.codegen, outPath, rendered.exported, options.exportTo, options.runtime === true);
        console.log(`カタログコードを書き出しました: ${outPath}（${rendered.exported.length} 件、${options.codegen}）`);
        if (runtimePath) console.log(`ランタイムプレイヤーを書き出しました: ${runtimePath}`);
      }
      return rendered.code;
    }

    // 複数のグラフ（または複数バリアント）。1 つが失敗しても、残りを描く。終了コードは、いちばん重いもの。
    let code = 0;
    let failed = 0;
    const allExported: ExportManifestEntry[] = [];
    if (parallelJobs > 1 && jobs.length > 1) {
      const { session } = await sessions.get();
      const outcomes = await runParallel(session, jobs, parallelJobs, async (worker, job) => {
        try {
          const rendered = await renderGraph(job, options, sessions, worker);
          return { code: rendered.code, exported: rendered.exported, error: null as CliError | null };
        } catch (error) {
          if (!(error instanceof CliError)) throw error;
          return { code: error.exitCode, exported: [] as ExportManifestEntry[], error };
        }
      });
      for (const outcome of outcomes) {
        if (outcome.error) printError(outcome.error);
        allExported.push(...outcome.exported);
        if (outcome.code !== 0) failed++;
        code = Math.max(code, outcome.code);
      }
    } else {
      for (const [index, job] of jobs.entries()) {
        if (index > 0) console.log("");
        let result = 0;
        try {
          const rendered = await renderGraph(job, options, sessions);
          result = rendered.code;
          allExported.push(...rendered.exported);
        } catch (error) {
          if (!(error instanceof CliError)) throw error;
          printError(error);
          result = error.exitCode;
        }
        if (result !== 0) failed++;
        code = Math.max(code, result);
      }
    }
    if (options.manifest && options.exportTo && allExported.length > 0) {
      writeManifest(options.manifest, allExported, options.exportTo.format);
      console.log("");
      console.log(`マニフェストを書き出しました: ${options.manifest}（${allExported.length} 件、形式 ${options.exportTo.format}）`);
    }
    if (options.codegen && options.exportTo && allExported.length > 0) {
      const outPath = options.codegenOut ?? join(options.exportTo.dir, defaultCodegenFileName(options.codegen));
      const runtimePath = writeCodegen(options.codegen, outPath, allExported, options.exportTo, options.runtime === true);
      console.log(`カタログコードを書き出しました: ${outPath}（${allExported.length} 件、${options.codegen}）`);
      if (runtimePath) console.log(`ランタイムプレイヤーを書き出しました: ${runtimePath}`);
    }
    console.log("");
    const unit = imageInputs.length > 0 ? "枚の画像" : variants.length > 0 ? "件のバリアント" : "個のグラフ";
    const okUnit = imageInputs.length > 0 ? "枚" : variants.length > 0 ? "件" : "個";
    console.log(`${jobs.length} ${unit}のうち、${jobs.length - failed} ${okUnit}を描きました${failed > 0 ? `（${failed} ${okUnit}は、エラー）` : ""}。`);
    return code;
  } finally {
    await sessions.close();
  }
}
