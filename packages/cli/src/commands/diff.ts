import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { compileGraph, parseJson, registry, validateText, type CompiledGraph, type JsonObject, type JsonValue } from "@fxgraph/core";
import { RenderSession } from "../browser";
import { composeDiffSheet, compositeOver, frameDiffStats, padFrameCenter, type DiffSheetEntry, type FrameDiffStats } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { parseOverrides, type Override } from "../overrides";
import { encodePng } from "../png";
import { sampleFrameIndices } from "../sweep";
import { applyOverrides, parseBackground, parseScale } from "./render";

const USAGE =
  "`fxgraph diff <before.fx.json> <after.fx.json> [--structure] [--out <dir>] [--scale <n>] [--bg <color>] [--json]` または `fxgraph diff <file.fx.json> --set <名前>=<値>... [--structure] [--out <dir>] [--scale <n>] [--bg <color>] [--json]` の形で実行する。";

export interface StructuralFieldChange {
  key: string;
  before: JsonValue | undefined;
  after: JsonValue | undefined;
}

export interface StructuralNodeChange {
  id: string;
  beforeType: string;
  afterType: string;
  inputsChanged: StructuralFieldChange[];
  paramsChanged: StructuralFieldChange[];
  disabledChanged?: { before: boolean; after: boolean };
}

export interface StructuralDiffReport {
  version: 1;
  before: string;
  after: string;
  identical: boolean;
  canvas: StructuralFieldChange[];
  params: { added: string[]; removed: string[]; changed: StructuralFieldChange[] };
  nodes: {
    added: { id: string; type: string }[];
    removed: { id: string; type: string }[];
    changed: StructuralNodeChange[];
  };
  sections: {
    parts: StructuralFieldChange[];
    clips: StructuralFieldChange[];
    events: StructuralFieldChange[];
    variants: StructuralFieldChange[];
    groups: StructuralFieldChange[];
  };
}

function asObj(v: JsonValue | undefined): JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
}

function canonicalEqual(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function diffKeyedObject(a: JsonObject, b: JsonObject): { added: string[]; removed: string[]; changed: StructuralFieldChange[] } {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const added: string[] = [];
  const removed: string[] = [];
  const changed: StructuralFieldChange[] = [];
  for (const k of keys) {
    const inA = k in a;
    const inB = k in b;
    if (!inA && inB) added.push(k);
    else if (inA && !inB) removed.push(k);
    else if (!canonicalEqual(a[k], b[k])) changed.push({ key: k, before: a[k], after: b[k] });
  }
  return { added, removed, changed };
}

/** 2 つのグラフ JSON の構造差分（ノード・配線・パラメータ・canvas・clips/events/variants/parts/groups）を抽出する（Chromium 不要）。 */
export function computeStructuralDiff(
  beforeLabel: string,
  afterLabel: string,
  beforeJson: JsonValue,
  afterJson: JsonValue,
): StructuralDiffReport {
  const a = asObj(beforeJson);
  const b = asObj(afterJson);

  const canvasDiff = diffKeyedObject(asObj(a.canvas), asObj(b.canvas));
  const canvasChanges: StructuralFieldChange[] = [
    ...canvasDiff.added.map((k) => ({ key: k, before: undefined, after: asObj(b.canvas)[k] })),
    ...canvasDiff.removed.map((k) => ({ key: k, before: asObj(a.canvas)[k], after: undefined })),
    ...canvasDiff.changed,
  ];

  const paramsDiff = diffKeyedObject(asObj(a.params), asObj(b.params));

  const aNodes = asObj(a.nodes);
  const bNodes = asObj(b.nodes);
  const nodeIds = [...new Set([...Object.keys(aNodes), ...Object.keys(bNodes)])].sort();
  const addedNodes: { id: string; type: string }[] = [];
  const removedNodes: { id: string; type: string }[] = [];
  const changedNodes: StructuralNodeChange[] = [];

  for (const id of nodeIds) {
    const na = aNodes[id];
    const nb = bNodes[id];
    if (na === undefined && nb !== undefined) {
      addedNodes.push({ id, type: String(asObj(nb).type ?? "") });
      continue;
    }
    if (na !== undefined && nb === undefined) {
      removedNodes.push({ id, type: String(asObj(na).type ?? "") });
      continue;
    }
    const oa = asObj(na);
    const ob = asObj(nb);
    const beforeType = String(oa.type ?? "");
    const afterType = String(ob.type ?? "");
    const def = registry.get(afterType) ?? registry.get(beforeType);
    const inputNames = new Set(Object.keys(def?.inputs ?? {}));
    const keys = [...new Set([...Object.keys(oa), ...Object.keys(ob)])].filter((k) => k !== "type" && k !== "disabled").sort();
    const inputsChanged: StructuralFieldChange[] = [];
    const paramsChanged: StructuralFieldChange[] = [];
    for (const k of keys) {
      if (canonicalEqual(oa[k], ob[k])) continue;
      const entry = { key: k, before: oa[k], after: ob[k] };
      if (inputNames.has(k)) inputsChanged.push(entry);
      else paramsChanged.push(entry);
    }
    const disA = oa.disabled === true;
    const disB = ob.disabled === true;
    const disabledChanged = disA !== disB ? { before: disA, after: disB } : undefined;
    if (beforeType !== afterType || inputsChanged.length > 0 || paramsChanged.length > 0 || disabledChanged) {
      changedNodes.push({ id, beforeType, afterType, inputsChanged, paramsChanged, ...(disabledChanged ? { disabledChanged } : {}) });
    }
  }

  const sectionChanges = (name: "parts" | "variants" | "groups"): StructuralFieldChange[] => {
    const d = diffKeyedObject(asObj(a[name]), asObj(b[name]));
    return [
      ...d.added.map((k) => ({ key: `+${k}`, before: undefined, after: asObj(b[name])[k] })),
      ...d.removed.map((k) => ({ key: `-${k}`, before: asObj(a[name])[k], after: undefined })),
      ...d.changed,
    ];
  };
  const arraySectionChanges = (name: "clips" | "events"): StructuralFieldChange[] => {
    const av = a[name];
    const bv = b[name];
    if (canonicalEqual(av, bv)) return [];
    return [{ key: name, before: av, after: bv }];
  };

  const parts = sectionChanges("parts");
  const clips = arraySectionChanges("clips");
  const events = arraySectionChanges("events");
  const variants = sectionChanges("variants");
  const groups = sectionChanges("groups");

  const identical =
    canvasChanges.length === 0 &&
    paramsDiff.added.length === 0 &&
    paramsDiff.removed.length === 0 &&
    paramsDiff.changed.length === 0 &&
    addedNodes.length === 0 &&
    removedNodes.length === 0 &&
    changedNodes.length === 0 &&
    parts.length === 0 &&
    clips.length === 0 &&
    events.length === 0 &&
    variants.length === 0 &&
    groups.length === 0;

  return {
    version: 1,
    before: beforeLabel,
    after: afterLabel,
    identical,
    canvas: canvasChanges,
    params: paramsDiff,
    nodes: { added: addedNodes, removed: removedNodes, changed: changedNodes },
    sections: { parts, clips, events, variants, groups },
  };
}

const MAX_SHEET_FRAMES = 16;

interface DiffFrameReport extends FrameDiffStats {
  frame: number;
}

interface DiffReport {
  before: { label: string; size: [number, number]; frames: number };
  after: { label: string; size: [number, number]; frames: number };
  identical: boolean;
  changedFrames: number;
  meanDiff: number;
  maxDiff: number;
  peakChangedRatio: number;
  frames: DiffFrameReport[];
}

function graphStem(file: string): string {
  return basename(file).replace(/\.fx\.json$|\.json$/, "");
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
}

function prepareGraph(
  file: string,
  overrides: readonly Override[],
): { ok: true; graph: CompiledGraph; json: JsonValue; images: ImageStore } | { ok: false } {
  const text = readGraphFile(file);
  const images = new ImageStore(file);
  const options = { image: images.info };
  const parsed = overrides.length > 0 ? parseJson(text) : null;
  if (!parsed || parsed.value === undefined) {
    const validated = validateText(text, registry, options);
    for (const issue of validated.issues) console.error(formatIssue(issue));
    if (!validated.ok || !validated.graph || validated.json === undefined) {
      const { errors, warnings } = countIssues(validated.issues);
      console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。比較していません。`);
      return { ok: false };
    }
    return { ok: true, graph: validated.graph, json: validated.json, images };
  }
  const overridden = applyOverrides(parsed.value, overrides);
  const compiled = compileGraph(overridden, registry, options);
  const issues = [...parsed.issues, ...compiled.issues];
  for (const issue of issues) console.error(formatIssue(issue));
  if (issues.some((issue) => issue.severity === "error") || !compiled.graph) {
    const { errors, warnings } = countIssues(issues);
    console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。比較していません。`);
    return { ok: false };
  }
  return { ok: true, graph: compiled.graph, json: overridden, images };
}

async function renderAllFrames(
  session: RenderSession,
  json: JsonValue,
  images: ImageStore,
  frameCount: number,
): Promise<{ frames: Uint8Array[]; renderer: string }> {
  const opened = await session.open(json, { images: images.encoded() });
  const frames: Uint8Array[] = [];
  for (let i = 0; i < frameCount; i++) {
    if (opened.hasBack) {
      const layers = await session.renderLayers(i);
      frames.push(compositeOver(layers.back!, layers.front));
    } else {
      frames.push(await session.renderFrame(i));
    }
  }
  return { frames, renderer: opened.renderer };
}

function formatDiffJson(report: DiffReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/**
 * `fxgraph diff` — 2 つのグラフ、または 1 つのグラフの `--set` 適用前後の視覚差分（ヒートマップ付きコンタクトシート + 統計 JSON）を出力する。
 */
export async function runDiff(args: string[]): Promise<number> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    options: {
      structure: { type: "boolean" },
      out: { type: "string" },
      scale: { type: "string" },
      bg: { type: "string" },
      set: { type: "string", multiple: true },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  const overrides = parseOverrides(values.set ?? []);
  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "diff", "比較するグラフファイルを指定してください。", USAGE);
  }
  if (positionals.length === 1 && overrides.length === 0) {
    throw new CliError("E_ARGS", "diff", "比較先がありません。2 つ目のファイルか、--set <名前>=<値> を指定してください。", USAGE);
  }
  if (positionals.length === 2 && overrides.length > 0) {
    throw new CliError("E_ARGS", "--set", "2 つのファイルを比較するときは --set を付けられません。", "1 つのファイルと --set で比較するか、--set を外して 2 つのファイルを比較する。");
  }
  if (positionals.length > 2) {
    throw new CliError("E_ARGS", "diff", `引数が多すぎます（${positionals.length} 個）。比較できるのは 2 つまでです。`, USAGE);
  }

  const scale = parseScale(values.scale);
  const background = parseBackground(values.bg);
  const asJson = values.json === true;

  const beforeFile = positionals[0]!;
  const afterFile = positionals[1] ?? beforeFile;
  const setLabel = overrides.map(({ name, text }) => `${name}=${text}`).join(", ");
  const beforeLabel = basename(beforeFile);
  const afterLabel = positionals.length === 2 ? basename(afterFile) : `${basename(beforeFile)} (--set ${setLabel})`;

  const beforePrepared = prepareGraph(beforeFile, []);
  if (!beforePrepared.ok) return 1;
  const afterPrepared = prepareGraph(afterFile, overrides);
  if (!afterPrepared.ok) return 1;

  if (values.structure === true) {
    const struct = computeStructuralDiff(beforeLabel, afterLabel, beforePrepared.json, afterPrepared.json);
    if (asJson) {
      process.stdout.write(`${JSON.stringify(struct, null, 2)}\n`);
    } else {
      console.log(`diff --structure: ${beforeLabel} → ${afterLabel}（${struct.identical ? "構造差なし" : "差分あり"}）`);
      if (!struct.identical) {
        const rows: string[][] = [["section", "target", "change"]];
        for (const c of struct.canvas) rows.push(["canvas", c.key, `${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`]);
        for (const k of struct.params.added) rows.push(["params", `+${k}`, "追加"]);
        for (const k of struct.params.removed) rows.push(["params", `-${k}`, "削除"]);
        for (const c of struct.params.changed) rows.push(["params", c.key, `${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`]);
        for (const n of struct.nodes.added) rows.push(["nodes", `+${n.id}`, `追加（${n.type}）`]);
        for (const n of struct.nodes.removed) rows.push(["nodes", `-${n.id}`, `削除（${n.type}）`]);
        for (const n of struct.nodes.changed) {
          const parts: string[] = [];
          if (n.beforeType !== n.afterType) parts.push(`type: ${n.beforeType} → ${n.afterType}`);
          for (const inp of n.inputsChanged) parts.push(`配線 ${inp.key}: ${JSON.stringify(inp.before)} → ${JSON.stringify(inp.after)}`);
          for (const prm of n.paramsChanged) parts.push(`${prm.key}: ${JSON.stringify(prm.before)} → ${JSON.stringify(prm.after)}`);
          if (n.disabledChanged) parts.push(`disabled: ${n.disabledChanged.before} → ${n.disabledChanged.after}`);
          rows.push(["nodes", n.id, parts.join(" / ")]);
        }
        for (const [sec, list] of Object.entries(struct.sections)) {
          for (const c of list) rows.push([sec, c.key, `${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`]);
        }
        console.log(formatTable(rows));
      }
    }
    return 0;
  }

  const beforeCanvas = beforePrepared.graph.canvas;
  const afterCanvas = afterPrepared.graph.canvas;

  const launchStarted = performance.now();
  const session = await RenderSession.launch();
  let rendererName = "";
  let beforeRaw: Uint8Array[];
  let afterRaw: Uint8Array[];
  let drawStarted = launchStarted;
  let drawEnded = launchStarted;
  try {
    drawStarted = performance.now();
    const b = await renderAllFrames(session, beforePrepared.json, beforePrepared.images, beforeCanvas.frames);
    rendererName = b.renderer;
    const a = await renderAllFrames(session, afterPrepared.json, afterPrepared.images, afterCanvas.frames);
    beforeRaw = b.frames;
    afterRaw = a.frames;
    drawEnded = performance.now();
  } finally {
    await session.close();
  }

  const width = Math.max(beforeCanvas.width, afterCanvas.width);
  const height = Math.max(beforeCanvas.height, afterCanvas.height);
  const frameCount = Math.max(beforeRaw.length, afterRaw.length);
  const emptyFrame = new Uint8Array(width * height * 4);

  const allEntries: DiffSheetEntry[] = [];
  const frameReports: DiffFrameReport[] = [];
  let sumMean = 0;
  let maxDiff = 0;
  let peakChangedRatio = 0;
  let changedFrames = 0;

  for (let i = 0; i < frameCount; i++) {
    const before = i < beforeRaw.length ? padFrameCenter(beforeRaw[i]!, beforeCanvas.width, beforeCanvas.height, width, height) : emptyFrame;
    const after = i < afterRaw.length ? padFrameCenter(afterRaw[i]!, afterCanvas.width, afterCanvas.height, width, height) : emptyFrame;
    const stats = frameDiffStats(before, after, width, height);
    sumMean += stats.meanDiff;
    if (stats.maxDiff > maxDiff) maxDiff = stats.maxDiff;
    if (stats.changedRatio > peakChangedRatio) peakChangedRatio = stats.changedRatio;
    if (stats.maxDiff > 2) changedFrames++;
    frameReports.push({ frame: i, ...stats });
    allEntries.push({ frame: i, before, after, ...stats });
  }

  const report: DiffReport = {
    before: { label: beforeLabel, size: [beforeCanvas.width, beforeCanvas.height], frames: beforeCanvas.frames },
    after: { label: afterLabel, size: [afterCanvas.width, afterCanvas.height], frames: afterCanvas.frames },
    identical: maxDiff === 0,
    changedFrames,
    meanDiff: round4(sumMean / Math.max(1, frameCount)),
    maxDiff,
    peakChangedRatio,
    frames: frameReports,
  };

  const defaultOutName = positionals.length === 2 ? `${graphStem(beforeFile)}-vs-${graphStem(afterFile)}.diff` : `${graphStem(beforeFile)}.diff`;
  const outDir = values.out ?? join("out", defaultOutName);
  const sheetIndices = frameCount <= MAX_SHEET_FRAMES ? allEntries.map((entry) => entry.frame) : sampleFrameIndices(frameCount, MAX_SHEET_FRAMES);
  const sheetEntries = sheetIndices.map((index) => allEntries[index]!);
  const dark = composeDiffSheet(sheetEntries, width, height, { ...(scale ? { scale } : {}), ...(background ? { background } : {}) });
  const light = composeDiffSheet(sheetEntries, width, height, { ...(scale ? { scale } : {}), theme: "light" });

  const darkPath = join(outDir, "diff.contact.png");
  const lightPath = join(outDir, "diff.contact.light.png");
  const jsonPath = join(outDir, "diff.json");
  const jsonText = formatDiffJson(report);

  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(darkPath, encodePng(dark.width, dark.height, dark.data));
    writeFileSync(lightPath, encodePng(light.width, light.height, light.data));
    writeFileSync(jsonPath, jsonText);
  } catch (error) {
    throw new CliError("E_WRITE", outDir, `差分出力を書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  const ended = performance.now();

  if (asJson) {
    process.stdout.write(jsonText);
    return 0;
  }

  const omitted = frameCount > sheetEntries.length ? `（全 ${frameCount} フレームから ${sheetEntries.length} フレームを抽出）` : "";
  console.log(`diff ${beforeLabel} → ${afterLabel}（${width}×${height}、${frameCount} フレーム）`);
  console.log(
    formatTable([
      [darkPath, `${dark.width}×${dark.height}`, `視覚差分（暗い背景、BEFORE | AFTER | DIFF、${dark.scale} 倍）${omitted}`],
      [lightPath, `${light.width}×${light.height}`, `視覚差分（明るい背景）。同じ並び`],
      [jsonPath, "", "フレームごとの差分統計"],
    ]),
  );
  console.log("");
  console.log(
    formatTable([
      ["frame", "meanDiff", "maxDiff", "changed"],
      ...frameReports.map((f) => [String(f.frame), f.meanDiff.toFixed(2), String(f.maxDiff), `${(f.changedRatio * 100).toFixed(1)}%`]),
    ]),
  );
  console.log("");
  if (report.identical) {
    console.log("結果: 全フレームが完全一致しました（差分なし）。");
  } else {
    console.log(
      `結果: ${frameCount} フレーム中 ${changedFrames} フレームに変化あり（平均差 ${report.meanDiff.toFixed(2)} / 最大差 ${report.maxDiff} / 最大変化率 ${(report.peakChangedRatio * 100).toFixed(1)}%）。`,
    );
  }
  console.log(`所要時間: ${seconds(ended - started)}（起動 ${seconds(drawStarted - launchStarted)}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`);
  return 0;
}
