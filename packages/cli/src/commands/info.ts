import { basename } from "node:path";
import { parseArgs } from "node:util";
import { drawnNodes, flipbookSheetSize, registry, validateText, type CompiledGraph, type JsonObject, type JsonValue } from "@fxgraph/core";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";

const USAGE = "`fxgraph info <file.fx.json> [--json] [--mermaid]` の形で実行する。";

/** マルチパス（ぼかし等を含む）ノードのおおよその GPU パス数。 */
const MULTI_PASS_COST: Record<string, number> = {
  "filter.blur": 2,
  "filter.glow": 3,
  "filter.bloom": 9,
  "filter.innerGlow": 4,
  "filter.metaball": 3,
  "filter.shade": 3,
  "filter.normalMap": 3,
  "filter.dropShadow": 3,
  "filter.trail": 2,
  "filter.echo": 3,
};

interface ParamReport {
  name: string;
  type: string;
  value: JsonValue;
  min?: number;
  max?: number;
  label?: string;
  usedBy: string[];
}

interface PartReport {
  name: string;
  label?: string;
  nodeCount: number;
  uses: string[];
}

interface OutputReport {
  id: string;
  type: string;
  in: string;
  back?: string;
  normal?: string;
}

/** 連番のノード（SPEC 14.7）1 つの要約。 */
interface FlipbookReport {
  id: string;
  cells: number;
  cellSize: [number, number];
  sheetSize: [number, number];
  /** シートの容量（RGBA16F）。 */
  sheetBytes: number;
  /** 上流のノードの数。コマごとに 1 回ずつ、読み込み後に 1 回だけ描く。 */
  upstreamNodes: number;
  usedBy: string[];
}

export interface GraphInfoReport {
  file: string;
  description: string;
  canvas: {
    size: [number, number];
    refSize?: [number, number];
    frames: number;
    fps: number;
    durationSec: number;
    loop: boolean;
    anchor: [number, number];
    frameDurations?: readonly number[];
  };
  nodes: {
    rawCount: number;
    compiledCount: number;
    depth: number;
    estimatedPassesPerFrame: number;
    stateful: string[];
    disabled: string[];
    byCategory: Record<string, number>;
  };
  memory: {
    frameBytes: number;
    allFramesBytes: number;
  };
  params: ParamReport[];
  variants: string[];
  events: readonly { readonly frame: number; readonly name: string }[];
  groups: readonly { readonly id: string; readonly label: string; readonly nodes: readonly string[] }[];
  parts: PartReport[];
  flipbooks: FlipbookReport[];
  outputs: OutputReport[];
  warnings: number;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function computeDepth(graph: CompiledGraph): number {
  const depth = new Map<string, number>();
  // 連番と立体の上流は order に含まれないので、そのノードの前に加える。
  for (const id of graph.order.flatMap((entry) => [...((graph.flipbooks.get(entry) ?? graph.volumes.get(entry))?.order ?? []), entry])) {
    const node = graph.nodes[id]!;
    let maxParent = 0;
    for (const src of Object.values(node.inputs)) {
      if (typeof src === "string") {
        const d = depth.get(src) ?? 0;
        if (d > maxParent) maxParent = d;
      }
    }
    depth.set(id, maxParent + 1);
  }
  let best = 0;
  for (const d of depth.values()) if (d > best) best = d;
  return best;
}

function buildMermaid(rawJson: JsonObject): string {
  const rawNodes = isObject(rawJson.nodes) ? rawJson.nodes : {};
  const rawParts = isObject(rawJson.parts) ? rawJson.parts : {};
  const rawGroups = isObject(rawJson.groups) ? rawJson.groups : {};
  const lines = ["flowchart LR"];
  const edges: string[] = [];
  const grouped = new Set<string>();

  const nodeLine = (id: string, entry: JsonObject, indent = "  "): string => {
    const type = typeof entry.type === "string" ? entry.type : "unknown";
    const muted = entry.disabled === true ? " [無効]" : "";
    const safeLabel = `${id}\\n${type}${muted}`.replace(/"/g, "'");
    return `${indent}${id}["${safeLabel}"]`;
  };

  for (const [groupId, groupRaw] of Object.entries(rawGroups)) {
    if (!isObject(groupRaw) || !Array.isArray(groupRaw.nodes)) continue;
    const members = groupRaw.nodes.filter((id): id is string => typeof id === "string" && isObject(rawNodes[id]) && !grouped.has(id));
    if (members.length === 0) continue;
    const label = (typeof groupRaw.label === "string" ? groupRaw.label : groupId).replace(/"/g, "'");
    lines.push(`  subgraph ${groupId}["${label}"]`);
    for (const id of members) {
      grouped.add(id);
      lines.push(nodeLine(id, rawNodes[id] as JsonObject, "    "));
    }
    lines.push("  end");
  }

  for (const [id, entry] of Object.entries(rawNodes)) {
    if (!isObject(entry)) continue;
    if (!grouped.has(id)) lines.push(nodeLine(id, entry));
    const type = typeof entry.type === "string" ? entry.type : "unknown";

    let inputKeys: string[];
    if (type.startsWith("part.")) {
      const partDef = rawParts[type.slice("part.".length)];
      inputKeys = isObject(partDef) && Array.isArray(partDef.inputs) ? partDef.inputs.filter((k): k is string => typeof k === "string") : [];
    } else {
      inputKeys = Object.keys(registry.get(type)?.inputs ?? {});
    }
    for (const key of inputKeys) {
      const src = entry[key];
      if (typeof src === "string" && Object.hasOwn(rawNodes, src)) {
        edges.push(`  ${src} -->|${key}| ${id}`);
      }
    }
  }
  return [...lines, ...edges].join("\n") + "\n";
}

function collectParamReports(rawJson: JsonObject): ParamReport[] {
  const rawParams = isObject(rawJson.params) ? rawJson.params : {};
  const rawNodes = isObject(rawJson.nodes) ? rawJson.nodes : {};
  const rawParts = isObject(rawJson.parts) ? rawJson.parts : {};
  const result: ParamReport[] = [];

  for (const [name, def] of Object.entries(rawParams)) {
    const ref = new RegExp(`\\$${name}(?![a-zA-Z0-9_])`);
    const usedBy: string[] = [];
    for (const [nodeId, nodeObj] of Object.entries(rawNodes)) {
      if (ref.test(JSON.stringify(nodeObj))) usedBy.push(nodeId);
    }
    for (const [partName, partObj] of Object.entries(rawParts)) {
      if (!isObject(partObj)) continue;
      const ownParams = isObject(partObj.params) ? partObj.params : {};
      if (Object.hasOwn(ownParams, name)) continue;
      if (ref.test(JSON.stringify(partObj.nodes ?? null))) usedBy.push(`parts.${partName}`);
    }
    if (isObject(def) && def.value !== undefined) {
      result.push({
        name,
        type: typeof def.type === "string" ? def.type : "unknown",
        value: def.value,
        ...(typeof def.min === "number" ? { min: def.min } : {}),
        ...(typeof def.max === "number" ? { max: def.max } : {}),
        ...(typeof def.label === "string" ? { label: def.label } : {}),
        usedBy,
      });
    } else {
      const type = typeof def === "number" ? "number" : typeof def === "boolean" ? "bool" : Array.isArray(def) ? "vec2" : "color";
      result.push({ name, type, value: def, usedBy });
    }
  }
  return result;
}

function collectPartReports(rawJson: JsonObject, graph: CompiledGraph): PartReport[] {
  const rawParts = isObject(rawJson.parts) ? rawJson.parts : {};
  const reports: PartReport[] = [];
  for (const [name, def] of Object.entries(rawParts)) {
    if (!isObject(def)) continue;
    const innerNodes = isObject(def.nodes) ? Object.keys(def.nodes).length : 0;
    const uses = Object.entries(graph.instances)
      .filter(([, inst]) => inst.part === name)
      .map(([id]) => id);
    reports.push({
      name,
      ...(typeof def.label === "string" ? { label: def.label } : {}),
      nodeCount: innerNodes,
      uses,
    });
  }
  return reports;
}

function collectFlipbookReports(graph: CompiledGraph): FlipbookReport[] {
  return graph.order.flatMap((id) => {
    const book = graph.flipbooks.get(id);
    if (!book) return [];
    const sheet = flipbookSheetSize(book);
    return [
      {
        id,
        cells: book.cells,
        cellSize: [book.canvas.width, book.canvas.height] as [number, number],
        sheetSize: [sheet.width, sheet.height] as [number, number],
        sheetBytes: sheet.width * sheet.height * 8,
        upstreamNodes: book.order.length,
        usedBy: graph.order.filter((other) => Object.values(graph.nodes[other]!.inputs).includes(id)),
      },
    ];
  });
}

/**
 * `fxgraph info <file> [--json] [--mermaid]` — グラフの構造・コスト・パラメータ参照をブラウザ起動なしで解析して要約する。
 */
export function runInfo(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean" },
      mermaid: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "info", "グラフファイルを 1 つ指定してください。", USAGE);
  }
  const asJson = values.json === true;
  const asMermaid = values.mermaid === true;
  if (asJson && asMermaid) {
    throw new CliError("E_ARGS", "info", "--json と --mermaid は同時に指定できません。", "どちらか 1 つだけ指定する。");
  }

  const file = positionals[0]!;
  const text = readGraphFile(file);
  const images = new ImageStore(file);
  const result = validateText(text, registry, { image: images.info });
  if (!result.ok || !result.graph || !isObject(result.json)) {
    for (const issue of result.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(result.issues);
    console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。解析できません。`);
    return 1;
  }

  const graph = result.graph;
  const rawJson = result.json;
  if (asMermaid) {
    process.stdout.write(buildMermaid(rawJson));
    return 0;
  }

  const rawNodes = isObject(rawJson.nodes) ? rawJson.nodes : {};
  const byCategory: Record<string, number> = {};
  const stateful: string[] = [];
  const disabled: string[] = [];
  let estimatedPasses = 0;

  const drawn = drawnNodes(graph);
  const perFrame = new Set(graph.order.filter((id) => !graph.flipbooks.has(id)));
  for (const id of drawn) {
    const node = graph.nodes[id]!;
    const def = registry.get(node.type);
    const cat = node.type.split(".")[0] ?? "other";
    byCategory[cat] = (byCategory[cat] ?? 0) + 1;
    if (node.disabled) disabled.push(id);
    if (def?.stateful && !node.disabled) stateful.push(id);
    // 連番と、その上流だけで使うノードは、フレームごとには描かない。
    if (perFrame.has(id) && def?.impl.kind !== "output" && !node.disabled) {
      estimatedPasses += MULTI_PASS_COST[node.type] ?? 1;
    }
  }
  // 立体の上流は、1 フレームに、断面の数だけ描く。
  for (const id of graph.order) {
    const volume = graph.volumes.get(id);
    for (const inner of volume?.order ?? []) {
      if (graph.nodes[inner]!.disabled !== true) estimatedPasses += (MULTI_PASS_COST[graph.nodes[inner]!.type] ?? 1) * volume!.slices;
    }
  }

  const { width, height, refSize, frames, fps, frameDurations, loop, anchor } = graph.canvas;
  const totalUnits = frameDurations ? frameDurations.reduce((s, v) => s + v, 0) : frames;
  const frameBytes = width * height * 4;
  const allFramesBytes = frameBytes * frames;
  const { warnings } = countIssues(result.issues);

  const report: GraphInfoReport = {
    file: basename(file),
    description: typeof rawJson.description === "string" ? rawJson.description : "",
    canvas: {
      size: [width, height],
      ...(refSize ? { refSize: [refSize[0], refSize[1]] as [number, number] } : {}),
      frames,
      fps,
      durationSec: Math.round((totalUnits / fps) * 1000) / 1000,
      loop,
      anchor: [anchor[0], anchor[1]],
      ...(frameDurations ? { frameDurations } : {}),
    },
    nodes: {
      rawCount: Object.keys(rawNodes).length,
      compiledCount: drawn.length,
      depth: computeDepth(graph),
      estimatedPassesPerFrame: estimatedPasses,
      stateful,
      disabled,
      byCategory,
    },
    memory: {
      frameBytes,
      allFramesBytes,
    },
    params: collectParamReports(rawJson),
    variants: Object.keys(graph.variants),
    events: graph.events.map((e) => ({ frame: e.frame, name: e.name })),
    groups: graph.groups.map((g) => ({ id: g.id, label: g.label, nodes: g.nodes })),
    parts: collectPartReports(rawJson, graph),
    flipbooks: collectFlipbookReports(graph),
    outputs: graph.outputs.map((out) => ({
      id: out.id,
      type: out.type,
      in: out.inputs.in!,
      ...(out.inputs.back ? { back: out.inputs.back } : {}),
      ...(out.inputs.normal ? { normal: out.inputs.normal } : {}),
    })),
    warnings,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  console.log(`info ${file}${report.description ? ` — ${report.description}` : ""}`);
  const refSizeNote = refSize ? `（refSize ${refSize[0]}×${refSize[1]}）` : "";
  console.log(
    `キャンバス: ${width}×${height}${refSizeNote}、${frames} フレーム、${fps} fps（${report.canvas.durationSec.toFixed(2)} 秒${frameDurations ? "、可変フレーム時間" : ""}）、loop ${loop}、anchor [${anchor[0]}, ${anchor[1]}]`,
  );
  const catSummary = Object.entries(byCategory)
    .map(([cat, count]) => `${cat} ${count}`)
    .join(" / ");
  console.log(
    `ノード: ${report.nodes.rawCount} 個（展開後 ${report.nodes.compiledCount} 個）、深さ ${report.nodes.depth} 段、推定描画パス ${estimatedPasses} 回/フレーム（${catSummary}）`,
  );
  console.log(`状態持ちノード: ${stateful.length > 0 ? stateful.join("、") : "なし"}${disabled.length > 0 ? ` / 無効ノード: ${disabled.join("、")}` : ""}`);
  console.log(`推定生 RGBA 容量: 1 フレーム ${formatBytes(frameBytes)} / 全フレーム ${formatBytes(allFramesBytes)}`);
  if (report.variants.length > 0) console.log(`バリアント（variants）: ${report.variants.join("、")}`);
  if (report.events.length > 0) console.log(`イベント（events）: ${report.events.map((e) => `f${e.frame}:${e.name}`).join("、")}`);
  if (report.groups.length > 0) console.log(`グループ（groups）: ${report.groups.map((g) => `${g.label}(${g.nodes.length})`).join("、")}`);
  console.log("");

  if (report.params.length > 0) {
    console.log("調整値（params）:");
    console.log(
      formatTable([
        ["名前", "型", "値", "範囲", "ラベル", "参照元"],
        ...report.params.map((p) => [
          `$${p.name}`,
          p.type,
          JSON.stringify(p.value),
          p.min !== undefined || p.max !== undefined ? `${p.min ?? ""}..${p.max ?? ""}` : "",
          p.label ?? "",
          p.usedBy.join(", "),
        ]),
      ]),
    );
    console.log("");
  }

  if (report.parts.length > 0) {
    console.log("部品（parts）:");
    console.log(
      formatTable([
        ["名前", "ラベル", "内部ノード", "使用箇所"],
        ...report.parts.map((p) => [`part.${p.name}`, p.label ?? "", `${p.nodeCount} 個`, p.uses.length > 0 ? p.uses.join(", ") : "未使用"]),
      ]),
    );
    console.log("");
  }

  if (report.flipbooks.length > 0) {
    console.log("連番（image.flipbook。読み込み後に 1 回だけ描く。描画パスの推定には含めない）:");
    console.log(
      formatTable([
        ["ID", "コマ", "コマの大きさ", "シート", "上流のノード", "使う粒"],
        ...report.flipbooks.map((book) => [
          book.id,
          String(book.cells),
          `${book.cellSize[0]}×${book.cellSize[1]}`,
          `${book.sheetSize[0]}×${book.sheetSize[1]}（${formatBytes(book.sheetBytes)}）`,
          `${book.upstreamNodes} 個`,
          book.usedBy.join(", "),
        ]),
      ]),
    );
    console.log("");
  }

  console.log("出力ノード:");
  console.log(
    formatTable([
      ["ID", "種類", "in", "back", "normal"],
      ...report.outputs.map((o) => [o.id, o.type, o.in, o.back ?? "", o.normal ?? ""]),
    ]),
  );
  if (result.issues.length > 0) {
    console.log("");
    for (const issue of result.issues) console.log(formatIssue(issue));
  }
  return 0;
}
