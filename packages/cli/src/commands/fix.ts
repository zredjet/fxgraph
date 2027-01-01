// `fxgraph fix <file> [--apply] [--out <dir>] [--json]`（Wave 12）。
// グラフを検証・描画・診断（--diagnose 相当）し、W_CLIPPED / W_BLOWN_OUT / W_ENDS_VISIBLE / W_UNREACHABLE / W_UNUSED_PARAM
// に対する具体的な CST パッチ案を提案する。--apply で適用・再検証・ビフォーアフター比較シート書き出しを行う。

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { registry, validateText, type CompiledGraph, type JsonObject, type JsonValue, type RenderWarning } from "@fxgraph/core";
import { cleanGraphCst, insertNodeOnEdge, setNodeValue } from "@fxgraph/core/edit";
import { RenderSession } from "../browser";
import { composeDiffSheet, compositeOver, frameDiffStats, type DiffSheetEntry } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { encodePng } from "../png";
import { flipbookWarnings, frameStats, loopSeam, renderWarnings } from "../stats";
import { diagnoseWarnings, graphName } from "./render";

const USAGE = "`fxgraph fix <file> [--apply] [--out <dir>] [--json]` の形で実行する。";

export interface FixProposal {
  warning: string;
  target: string;
  action: string;
  description: string;
  apply: (text: string) => string;
}

interface RenderSnapshot {
  frames: Uint8Array[];
  warnings: string[];
  width: number;
  height: number;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scaleScalarOrExpr(raw: JsonValue | undefined, factor: number): JsonValue | undefined {
  if (typeof raw === "number") return Number((raw * factor).toFixed(4));
  if (typeof raw === "string" && raw.trim() !== "") return `(${raw.trim()}) * ${factor}`;
  return undefined;
}

function scaleNumberOrTween(raw: JsonValue | undefined, factor: number, fallback: number): JsonValue {
  const direct = scaleScalarOrExpr(raw, factor);
  if (direct !== undefined) return direct;
  if (isObject(raw)) {
    const next: Record<string, JsonValue> = { ...raw };
    const nextFrom = scaleScalarOrExpr(raw.from, factor);
    if (nextFrom !== undefined) next.from = nextFrom;
    const nextTo = scaleScalarOrExpr(raw.to, factor);
    if (nextTo !== undefined) next.to = nextTo;
    if (Array.isArray(raw.keys)) {
      next.keys = raw.keys.map((entry) => {
        if (!Array.isArray(entry) || entry.length < 2) return entry;
        const val = scaleScalarOrExpr(entry[1], factor) ?? entry[1]!;
        return entry.length === 3 ? [entry[0]!, val, entry[2]!] : [entry[0]!, val];
      });
    }
    return next;
  }
  return Number((fallback * factor).toFixed(4));
}

function findPrimaryOutputEdge(graph: CompiledGraph): { source: string; target: string } | null {
  const out = graph.outputs.find((o) => o.type === "output.spritesheet") ?? graph.outputs[0];
  if (!out) return null;
  const src = out.inputs.in;
  if (!src || src.includes(".")) return null;
  return { source: src, target: out.id };
}

async function renderGraphFrames(
  session: RenderSession,
  graph: CompiledGraph,
  json: JsonValue,
  images: ImageStore,
): Promise<{ frames: Uint8Array[]; stats: ReturnType<typeof frameStats>[]; warnings: ReturnType<typeof renderWarnings> }> {
  const { width, height, loop } = graph.canvas;
  await session.open(json, { images: images.encoded() });
  const all = await session.renderAllLayers({ layers: ["front", "back"] });
  const combined = all.back ? all.front.map((f, i) => compositeOver(all.back![i]!, f)) : all.front;
  const stats = combined.map((f, i) => frameStats(i, f, width, height));
  const seam = loop ? loopSeam(combined) : null;
  const warnings = [...renderWarnings(stats, loop, seam), ...(await flipbookWarnings(session, graph))];
  return { frames: combined, stats, warnings };
}

export async function runFix(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      apply: { type: "boolean" },
      out: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "fix", "修正案を作るグラフファイルを 1 つ指定してください。", USAGE);
  }
  const file = positionals[0]!;
  const doApply = values.apply === true;
  const asJson = values.json === true;

  const originalText = readGraphFile(file);
  const images = new ImageStore(file);
  const validated = validateText(originalText, registry, { image: images.info });
  if (!validated.ok || !validated.graph || validated.json === undefined) {
    for (const issue of validated.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(validated.issues);
    console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。検証エラーを修正してから fix を実行してください。`);
    return 1;
  }

  const graph = validated.graph;
  const rawRoot = isObject(validated.json) ? validated.json : {};
  const rawNodes = isObject(rawRoot.nodes) ? rawRoot.nodes : {};
  const proposals: FixProposal[] = [];

  // 1. 静的警告（未使用ノード・未使用 params）
  const unreachableNodes = validated.issues
    .filter((i) => i.code === "W_UNREACHABLE" && i.path.startsWith("nodes."))
    .map((i) => i.path.slice("nodes.".length))
    .filter((id) => !id.includes("."));
  const unusedParams = validated.issues
    .filter((i) => i.code === "W_UNUSED_PARAM" && i.path.startsWith("params."))
    .map((name) => name.path.slice("params.".length))
    .filter((name) => !name.includes("."));
  if (unreachableNodes.length > 0 || unusedParams.length > 0) {
    proposals.push({
      warning: unreachableNodes.length > 0 ? "W_UNREACHABLE" : "W_UNUSED_PARAM",
      target: [...unreachableNodes.map((id) => `nodes.${id}`), ...unusedParams.map((p) => `params.${p}`)].join(", "),
      action: "clean",
      description: `未使用の要素を削除（ノード ${unreachableNodes.length} 件、params ${unusedParams.length} 件）`,
      apply: (t) => cleanGraphCst(t, registry, { removeNodes: unreachableNodes, removeParams: unusedParams }).text,
    });
  }

  // 2. 描画＋原因ノード診断
  const session = await RenderSession.launch();
  let beforeSnap: RenderSnapshot;
  let afterSnap: RenderSnapshot | null = null;
  let diffPngPath: string | null = null;
  let applied = false;
  let remaining: readonly RenderWarning[] = [];

  try {
    const rendered = await renderGraphFrames(session, graph, validated.json, images);
    remaining = rendered.warnings;
    beforeSnap = {
      frames: rendered.frames,
      warnings: rendered.warnings.map((w) => w.code),
      width: graph.canvas.width,
      height: graph.canvas.height,
    };
    const diagnostics = rendered.warnings.length > 0 ? await diagnoseWarnings(session, graph, rendered.stats, rendered.warnings) : [];

    // W_CLIPPED の修正案
    if (rendered.warnings.some((w) => w.code === "W_CLIPPED")) {
      const diag = diagnostics.find((d) => d.warning === "W_CLIPPED");
      const rawNode = diag && !diag.nodeId.includes(".") && isObject(rawNodes[diag.nodeId]) ? (rawNodes[diag.nodeId] as JsonObject) : null;
      const def = diag ? registry.get(diag.nodeType) : undefined;
      if (diag && rawNode && (diag.nodeType === "particle.emit" || diag.nodeType === "particle.simulate")) {
        const curEdge = typeof rawNode.edgeFade === "number" ? rawNode.edgeFade : 0;
        if (curEdge < 0.1) {
          proposals.push({
            warning: "W_CLIPPED",
            target: `nodes.${diag.nodeId}.edgeFade`,
            action: "setNodeValue",
            description: `パーティクル端切れを防ぐため ${diag.nodeId}.edgeFade を 0.12 に設定`,
            apply: (t) => setNodeValue(t, registry, diag.nodeId, "edgeFade", 0.12),
          });
        } else {
          const speedKey = diag.nodeType === "particle.emit" ? "distance" : "speed";
          const nextVal = scaleNumberOrTween(rawNode[speedKey], 0.8, 0.3);
          proposals.push({
            warning: "W_CLIPPED",
            target: `nodes.${diag.nodeId}.${speedKey}`,
            action: "setNodeValue",
            description: `${diag.nodeId}.${speedKey} を 80% に縮小して外周から収める`,
            apply: (t) => setNodeValue(t, registry, diag.nodeId, speedKey, nextVal),
          });
        }
      } else if (diag && rawNode && def && (rawNode.radius !== undefined || rawNode.radiusPx !== undefined || rawNode.width !== undefined)) {
        const key = rawNode.radius !== undefined ? "radius" : rawNode.radiusPx !== undefined ? "radiusPx" : "width";
        const factor = key === "radiusPx" ? 0.72 : 0.72;
        const scaled = scaleNumberOrTween(rawNode[key], factor, 0.35);
        const nextVal = key === "radius" && typeof scaled === "number" ? Math.min(scaled, 0.44) : scaled;
        proposals.push({
          warning: "W_CLIPPED",
          target: `nodes.${diag.nodeId}.${key}`,
          action: "setNodeValue",
          description: `端切れ原因ノード ${diag.nodeId} の ${key} を縮小（×${factor}）`,
          apply: (t) => setNodeValue(t, registry, diag.nodeId, key, nextVal),
        });
      } else {
        const edge = findPrimaryOutputEdge(graph);
        if (edge) {
          proposals.push({
            warning: "W_CLIPPED",
            target: `${edge.source} -> ${edge.target}`,
            action: "insertNode",
            description: "出力直前へ transform.affine（scale: 0.82）を挿入して余白を確保",
            apply: (t) => {
              const inserted = insertNodeOnEdge(t, registry, edge.target, "in", "transform.affine");
              return setNodeValue(inserted.text, registry, inserted.id, "scale", 0.82);
            },
          });
        }
      }
    }

    // W_BLOWN_OUT の修正案
    if (rendered.warnings.some((w) => w.code === "W_BLOWN_OUT")) {
      const diag = diagnostics.find((d) => d.warning === "W_BLOWN_OUT");
      const rawNode = diag && !diag.nodeId.includes(".") && isObject(rawNodes[diag.nodeId]) ? (rawNodes[diag.nodeId] as JsonObject) : null;
      if (diag && rawNode && (diag.nodeType === "filter.glow" || diag.nodeType === "filter.bloom") && rawNode.strength !== undefined) {
        const nextVal = scaleNumberOrTween(rawNode.strength, 0.6, 1.0);
        proposals.push({
          warning: "W_BLOWN_OUT",
          target: `nodes.${diag.nodeId}.strength`,
          action: "setNodeValue",
          description: `白飛び原因ノード ${diag.nodeId}.strength を 60% に抑える`,
          apply: (t) => setNodeValue(t, registry, diag.nodeId, "strength", nextVal),
        });
      } else {
        const edge = findPrimaryOutputEdge(graph);
        if (edge) {
          proposals.push({
            warning: "W_BLOWN_OUT",
            target: `${edge.source} -> ${edge.target}`,
            action: "insertNode",
            description: "出力直前へ color.tonemap（aces / exposure: 0.9）を挿入して HDR 白飛びを圧縮",
            apply: (t) => {
              const inserted = insertNodeOnEdge(t, registry, edge.target, "in", "color.tonemap");
              let next = setNodeValue(inserted.text, registry, inserted.id, "mode", "aces");
              next = setNodeValue(next, registry, inserted.id, "exposure", 0.9);
              return next;
            },
          });
        }
      }
    }

    // W_ENDS_VISIBLE の修正案（非ループ素材で終端が消え切っていない場合）
    if (rendered.warnings.some((w) => w.code === "W_ENDS_VISIBLE") && !graph.canvas.loop) {
      const edge = findPrimaryOutputEdge(graph);
      if (edge) {
        proposals.push({
          warning: "W_ENDS_VISIBLE",
          target: `${edge.source} -> ${edge.target}`,
          action: "insertNode",
          description: "出力直前へ color.opacity を挿入して最終フレームへ滑らかにフェードアウト",
          apply: (t) => {
            const inserted = insertNodeOnEdge(t, registry, edge.target, "in", "color.opacity");
            return setNodeValue(inserted.text, registry, inserted.id, "opacity", { from: 1, to: 0, start: 0.85, end: 1, ease: "outQuad" });
          },
        });
      }
    }

    // 3. --apply 時は順番にパッチ適用 → 再検証 → 保存 → ビフォーアフター比較シート生成
    if (doApply && proposals.length > 0) {
      let nextText = originalText;
      for (const prop of proposals) {
        nextText = prop.apply(nextText);
      }
      const recheck = validateText(nextText, registry, { image: images.info });
      if (!recheck.ok || !recheck.graph || recheck.json === undefined) {
        throw new CliError(
          "E_RENDER",
          file,
          `自動修正パッチの適用後に検証エラーが発生したため保存を中止しました: ${recheck.issues[0]?.message ?? ""}`,
        );
      }
      writeFileSync(file, nextText, "utf8");
      applied = true;

      const afterRendered = await renderGraphFrames(session, recheck.graph, recheck.json, images);
      remaining = afterRendered.warnings;
      afterSnap = {
        frames: afterRendered.frames,
        warnings: afterRendered.warnings.map((w) => w.code),
        width: recheck.graph.canvas.width,
        height: recheck.graph.canvas.height,
      };
      const outDir = values.out ?? join("out", graphName(file));
      mkdirSync(outDir, { recursive: true });
      const count = Math.min(beforeSnap.frames.length, afterSnap.frames.length);
      const diffEntries: DiffSheetEntry[] = [];
      for (let i = 0; i < count; i++) {
        const b = beforeSnap.frames[i]!;
        const a = afterSnap.frames[i]!;
        const st = frameDiffStats(b, a, beforeSnap.width, beforeSnap.height);
        diffEntries.push({ frame: i, before: b, after: a, ...st });
      }
      const sheet = composeDiffSheet(diffEntries, beforeSnap.width, beforeSnap.height);
      diffPngPath = join(outDir, `${graphName(file)}.fix.diff.png`);
      writeFileSync(diffPngPath, encodePng(sheet.width, sheet.height, sheet.data));
    }
  } finally {
    await session.close();
  }

  const output = {
    version: 1,
    file: basename(file),
    applied,
    beforeWarnings: beforeSnap.warnings,
    ...(afterSnap ? { afterWarnings: afterSnap.warnings } : {}),
    ...(diffPngPath ? { diffSheet: diffPngPath } : {}),
    proposals: proposals.map((p) => ({
      warning: p.warning,
      target: p.target,
      action: p.action,
      description: p.description,
    })),
  };

  // 修正案を作れなかった警告（連番のコマの端切れなど）。表示しないと、問題がないように見える。
  const manual = remaining.filter((warning) => !proposals.some((proposal) => proposal.warning === warning.code));

  if (asJson) {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } else {
    if (proposals.length === 0) {
      console.log(
        manual.length === 0
          ? `ok ${file} — 自動修正が必要な警告はありませんでした。`
          : `fix ${file}（修正案なし。自動で修正できない警告が ${manual.length} 件あります）`,
      );
    } else {
      console.log(
        `fix ${file}（${applied ? "パッチ適用済み" : "提案のみ — 適用するには --apply を付ける"}、${proposals.length} 件）`,
      );
      console.log(
        formatTable([
          ["警告", "対象", "操作", "内容"],
          ...proposals.map((p) => [p.warning, p.target, p.action, p.description]),
        ]),
      );
      if (applied && afterSnap) {
        console.log("");
        console.log(
          `結果: 警告 ${beforeSnap.warnings.length} 件 → ${afterSnap.warnings.length} 件（${afterSnap.warnings.length === 0 ? "すべて解消" : afterSnap.warnings.join(", ")}）`,
        );
        if (diffPngPath) console.log(`ビフォーアフター比較シート: ${diffPngPath}`);
      }
      if (manual.length > 0) console.log(`\n自動で修正できない警告 ${manual.length} 件:`);
    }
    for (const warning of manual) console.log(formatIssue({ severity: "warning", path: "", ...warning }));
  }
  return 0;
}
