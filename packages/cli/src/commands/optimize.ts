// `fxgraph optimize <file または フォルダ>... [--threshold <%>] [--collapse-holds] [--write] [--json]`（Wave 13）。
// グラフを描画して trim・dedupe・連続同一コマ（静止ホールド）の畳み込みによる VRAM／容量削減余地を計測し、
// --write で安全に CST 適用・再検証する。--collapse-holds は再描画で視覚同等性を確認し、崩れる場合は自動スキップする。

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { constParams, frameTrimBox, registry, validateText, type CompiledGraph, type JsonObject, type JsonValue, type ResolvedValue } from "@fxgraph/core";
import { setCanvasValue, setClips, setEvents, setFrameDurations, setNodeValue } from "@fxgraph/core/edit";
import { RenderSession } from "../browser";
import { compositeOver, frameDiffStats } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { buildSheet, expandPaths, graphName } from "./render";

const USAGE =
  "`fxgraph optimize <file または フォルダ>... [--threshold <許容割合%>] [--collapse-holds] [--write] [--json]` の形で実行する。";

export interface HoldGroup {
  keptFrame: number;
  absorbedFrames: number[];
  mergedDuration: number;
}

export interface OptimizeFileReport {
  file: string;
  ok: boolean;
  written: boolean;
  beforeFrames: number;
  afterFrames: number;
  uniqueFrames: number;
  duplicateFrames: number;
  collapsibleHolds: number;
  beforeVramBytes: number;
  afterVramBytes: number;
  vramSavingsPercent: number;
  beforePngBytes: number;
  afterPngBytes: number;
  pngSavingsPercent: number;
  appliedActions: string[];
  suggestedActions: string[];
  collapseSkippedReason?: string;
  error?: string;
}

/** 連続するフレームのうち差分率 <= thresholdPercent のものを 1 コマへ畳み込む計画を作る。 */
export function planHoldCollapse(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  baseDurations: readonly number[] | undefined,
  thresholdPercent: number,
): {
  keptIndices: number[];
  mergedDurations: number[];
  oldToNew: number[];
  groups: HoldGroup[];
  absorbedCount: number;
} {
  if (frames.length === 0) {
    return { keptIndices: [], mergedDurations: [], oldToNew: [], groups: [], absorbedCount: 0 };
  }
  const durs = frames.map((_, i) => baseDurations?.[i] ?? 1);
  const keptIndices: number[] = [0];
  const mergedDurations: number[] = [durs[0]!];
  const oldToNew: number[] = [0];
  const groups: HoldGroup[] = [{ keptFrame: 0, absorbedFrames: [], mergedDuration: durs[0]! }];
  let absorbedCount = 0;

  for (let i = 1; i < frames.length; i++) {
    const prevIdx = keptIndices[keptIndices.length - 1]!;
    const diff = frameDiffStats(frames[prevIdx]!, frames[i]!, width, height);
    const pct = diff.changedRatio * 100;
    if (pct <= thresholdPercent) {
      const last = mergedDurations.length - 1;
      mergedDurations[last] = Number((mergedDurations[last]! + durs[i]!).toFixed(3));
      oldToNew.push(last);
      groups[last]!.absorbedFrames.push(i);
      groups[last]!.mergedDuration = mergedDurations[last]!;
      absorbedCount++;
    } else {
      const nextNew = keptIndices.length;
      keptIndices.push(i);
      mergedDurations.push(Number(durs[i]!.toFixed(3)));
      oldToNew.push(nextNew);
      groups.push({ keptFrame: i, absorbedFrames: [], mergedDuration: Number(durs[i]!.toFixed(3)) });
    }
  }
  return { keptIndices, mergedDurations, oldToNew, groups, absorbedCount };
}

async function renderCombinedFrames(
  session: RenderSession,
  graph: CompiledGraph,
  json: JsonValue,
  images: ImageStore,
): Promise<{ front: Uint8Array[]; combined: Uint8Array[] }> {
  const opened = await session.open(json, { images: images.encoded() });
  const front: Uint8Array[] = [];
  const back: Uint8Array[] | null = opened.hasBack ? [] : null;
  for (let i = 0; i < graph.canvas.frames; i++) {
    if (back !== null) {
      const layers = await session.renderLayers(i);
      front.push(layers.front);
      back.push(layers.back!);
    } else {
      front.push(await session.renderFrame(i));
    }
  }
  const combined = back ? front.map((f, i) => compositeOver(back[i]!, f)) : front;
  return { front, combined };
}

function uniqueFrameCount(frames: readonly Uint8Array[], width: number, height: number): number {
  const seen = new Set<string>();
  for (const frame of frames) {
    const [x0, y0, x1, y1] = frameTrimBox(frame, width, height, false);
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    // 簡易 FNV-1a 64bit 風 2 重ハッシュ＋寸法で重複判定
    let h1 = 2166136261 >>> 0;
    let h2 = 0x811c9dc5 >>> 0;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const idx = (y * width + x) * 4;
        for (let c = 0; c < 4; c++) {
          const b = frame[idx + c]!;
          h1 = Math.imul(h1 ^ b, 16777619) >>> 0;
          h2 = Math.imul(h2 ^ (b + c), 2246822519) >>> 0;
        }
      }
    }
    seen.add(`${w}x${h}:${h1.toString(16)}:${h2.toString(16)}`);
  }
  return seen.size;
}

export async function runOptimize(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      threshold: { type: "string" },
      "collapse-holds": { type: "boolean" },
      write: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "optimize", "最適化するグラフファイルかフォルダを指定してください。", USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "optimize", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const thresholdPercent = values.threshold !== undefined ? Number(values.threshold) : 0.1;
  if (!Number.isFinite(thresholdPercent) || thresholdPercent < 0 || thresholdPercent > 50) {
    throw new CliError("E_ARGS", "--threshold", `--threshold は 0〜50 の数値（%）です（実際は ${values.threshold}）。`);
  }
  const doCollapse = values["collapse-holds"] === true;
  const doWrite = values.write === true;
  const asJson = values.json === true;

  const reports: OptimizeFileReport[] = [];
  let hadError = false;
  let session: RenderSession | null = null;
  const ensureSession = async (): Promise<RenderSession> => {
    if (!session) session = await RenderSession.launch();
    return session;
  };

  try {
    for (const file of files) {
      const originalText = readGraphFile(file);
      const images = new ImageStore(file);
      const validated = validateText(originalText, registry, { image: images.info });
      if (!validated.ok || !validated.graph || validated.json === undefined) {
        hadError = true;
        if (!asJson) {
          for (const issue of validated.issues) console.error(formatIssue(issue));
          const { errors, warnings } = countIssues(validated.issues);
          console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
        }
        reports.push({
          file,
          ok: false,
          written: false,
          beforeFrames: 0,
          afterFrames: 0,
          uniqueFrames: 0,
          duplicateFrames: 0,
          collapsibleHolds: 0,
          beforeVramBytes: 0,
          afterVramBytes: 0,
          vramSavingsPercent: 0,
          beforePngBytes: 0,
          afterPngBytes: 0,
          pngSavingsPercent: 0,
          appliedActions: [],
          suggestedActions: [],
          error: validated.issues.find((i) => i.severity === "error")?.message ?? "検証エラー",
        });
        continue;
      }

      const graph = validated.graph;
      const { width, height, frames: frameCount } = graph.canvas;
      const s = await ensureSession();
      const { front, combined } = await renderCombinedFrames(s, graph, validated.json, images);
      const name = graphName(file);
      const sheetNode = graph.outputs.find((o) => o.type === "output.spritesheet");
      const baseParams: Record<string, ResolvedValue> = sheetNode ? constParams(sheetNode.params) : {};
      const curTrim = baseParams.trim === true;
      const curDedupe = baseParams.dedupe === true;

      const beforeBuilt = buildSheet({
        params: baseParams,
        frames: front,
        canvas: graph.canvas,
        events: graph.events,
        clips: graph.clips,
        name,
      });

      const uniq = uniqueFrameCount(front, width, height);
      const dupes = Math.max(0, frameCount - uniq);
      const holdPlan = planHoldCollapse(combined, width, height, graph.canvas.frameDurations, thresholdPercent);

      // trim + dedupe 適用時の見積もり
      const optParams: Record<string, ResolvedValue> = {
        ...baseParams,
        trim: true,
        dedupe: dupes > 0 ? true : curDedupe,
      };
      const optBuilt = buildSheet({
        params: optParams,
        frames: front,
        canvas: graph.canvas,
        events: graph.events,
        clips: graph.clips,
        name,
      });

      const beforeVram = beforeBuilt.sheet.width * beforeBuilt.sheet.height * 4;
      const optVram = optBuilt.sheet.width * optBuilt.sheet.height * 4;
      const beforePng = beforeBuilt.sheet.png.length;
      const optPng = optBuilt.sheet.png.length;

      const trimUseful = !curTrim && optVram < beforeVram * 0.95;
      const dedupeUseful = !curDedupe && dupes > 0;
      const suggestedActions: string[] = [];
      if (sheetNode && trimUseful) suggestedActions.push(`${sheetNode.id}.trim = true`);
      if (sheetNode && dedupeUseful) suggestedActions.push(`${sheetNode.id}.dedupe = true（重複 ${dupes} コマ排除）`);
      if (holdPlan.absorbedCount > 0) {
        suggestedActions.push(
          `連続同一コマ ${holdPlan.absorbedCount} 枚を frameDurations へ畳み込み（${frameCount}f → ${holdPlan.keptIndices.length}f、--collapse-holds）`,
        );
      }

      let nextText = originalText;
      const appliedActions: string[] = [];
      let afterFrames = frameCount;
      let afterVram = optVram;
      let afterPng = optPng;
      let collapseSkippedReason: string | undefined;

      if (doWrite) {
        if (sheetNode && trimUseful) {
          nextText = setNodeValue(nextText, registry, sheetNode.id, "trim", true);
          appliedActions.push(`${sheetNode.id}.trim = true`);
        }
        if (sheetNode && dedupeUseful) {
          nextText = setNodeValue(nextText, registry, sheetNode.id, "dedupe", true);
          appliedActions.push(`${sheetNode.id}.dedupe = true`);
        }
        if (doCollapse && holdPlan.absorbedCount > 0 && holdPlan.keptIndices.length >= 1) {
          let candidate = setCanvasValue(nextText, "frames", holdPlan.keptIndices.length);
          const allUnit = holdPlan.mergedDurations.every((d) => Math.abs(d - 1) < 1e-6);
          candidate = setFrameDurations(candidate, allUnit ? undefined : holdPlan.mergedDurations);
          if (graph.events.length > 0) {
            const rawRoot = validated.json as JsonObject;
            const rawEvents = Array.isArray(rawRoot.events) ? rawRoot.events : [];
            const mappedEvents = graph.events.map((ev, idx) => {
              const rawEv = rawEvents[idx];
              const comment =
                rawEv && typeof rawEv === "object" && !Array.isArray(rawEv) && typeof rawEv.comment === "string" ? rawEv.comment : undefined;
              return {
                frame: holdPlan.oldToNew[ev.frame] ?? 0,
                name: ev.name,
                ...(comment ? { comment } : {}),
              };
            });
            candidate = setEvents(candidate, mappedEvents);
          }
          if (graph.clips.length > 0) {
            const mappedClips = graph.clips.map((c) => {
              const from = holdPlan.oldToNew[c.from] ?? 0;
              const to = Math.max(from, holdPlan.oldToNew[c.to] ?? from);
              return { name: c.name, from, to, loop: c.loop };
            });
            candidate = setClips(candidate, mappedClips);
          }
          const checkCollapse = validateText(candidate, registry, { image: images.info });
          if (checkCollapse.ok && checkCollapse.graph && checkCollapse.json !== undefined) {
            const verifyRender = await renderCombinedFrames(s, checkCollapse.graph, checkCollapse.json, images);
            const maxAllowedPct = Math.max(thresholdPercent * 2, 2.0);
            let worstPct = 0;
            for (let k = 0; k < holdPlan.keptIndices.length; k++) {
              const origFrame = combined[holdPlan.keptIndices[k]!]!;
              const nextFrame = verifyRender.combined[k]!;
              const pct = frameDiffStats(origFrame, nextFrame, width, height).changedRatio * 100;
              if (pct > worstPct) worstPct = pct;
            }
            if (worstPct <= maxAllowedPct) {
              nextText = candidate;
              afterFrames = holdPlan.keptIndices.length;
              appliedActions.push(`frameDurations 畳み込み（${frameCount}f → ${afterFrames}f）`);
              const collapsedBuilt = buildSheet({
                params: optParams,
                frames: verifyRender.front,
                canvas: checkCollapse.graph.canvas,
                events: checkCollapse.graph.events,
                clips: checkCollapse.graph.clips,
                name,
              });
              afterVram = collapsedBuilt.sheet.width * collapsedBuilt.sheet.height * 4;
              afterPng = collapsedBuilt.sheet.png.length;
            } else {
              collapseSkippedReason = `時間式（t）依存により視覚差が ${worstPct.toFixed(2)}% 生じたため、フレーム数削減は安全のためスキップしました`;
            }
          } else {
            collapseSkippedReason = "畳み込み後の検証に失敗したためスキップしました";
          }
        }
      }

      let written = false;
      if (doWrite && nextText !== originalText) {
        const finalCheck = validateText(nextText, registry, { image: images.info });
        if (!finalCheck.ok) {
          hadError = true;
          reports.push({
            file,
            ok: false,
            written: false,
            beforeFrames: frameCount,
            afterFrames: frameCount,
            uniqueFrames: uniq,
            duplicateFrames: dupes,
            collapsibleHolds: holdPlan.absorbedCount,
            beforeVramBytes: beforeVram,
            afterVramBytes: beforeVram,
            vramSavingsPercent: 0,
            beforePngBytes: beforePng,
            afterPngBytes: beforePng,
            pngSavingsPercent: 0,
            appliedActions: [],
            suggestedActions,
            error: `最適化後の再検証に失敗しました: ${finalCheck.issues[0]?.message ?? ""}`,
          });
          continue;
        }
        writeFileSync(file, nextText, "utf8");
        written = true;
      }

      const finalVram = doWrite && !written ? beforeVram : Math.min(beforeVram, afterVram);
      const finalPng = doWrite && !written ? beforePng : Math.min(beforePng, afterPng);
      const vramSavingsPercent = beforeVram > 0 ? Number((((beforeVram - finalVram) / beforeVram) * 100).toFixed(1)) : 0;
      const pngSavingsPercent = beforePng > 0 ? Number((((beforePng - finalPng) / beforePng) * 100).toFixed(1)) : 0;

      reports.push({
        file,
        ok: true,
        written,
        beforeFrames: frameCount,
        afterFrames,
        uniqueFrames: uniq,
        duplicateFrames: dupes,
        collapsibleHolds: holdPlan.absorbedCount,
        beforeVramBytes: beforeVram,
        afterVramBytes: finalVram,
        vramSavingsPercent,
        beforePngBytes: beforePng,
        afterPngBytes: finalPng,
        pngSavingsPercent,
        appliedActions,
        suggestedActions,
        ...(collapseSkippedReason ? { collapseSkippedReason } : {}),
      });
    }
  } finally {
    if (session) await (session as RenderSession).close();
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ version: 1, write: doWrite, collapseHolds: doCollapse, files: reports }, null, 2)}\n`);
  } else {
    console.log(
      `optimize ${reports.length} 件（${doWrite ? "適用モード" : "解析のみ — 適用するには --write を付ける"}、閾値 ${thresholdPercent}%）`,
    );
    console.log(
      formatTable([
        ["file", "frames", "unique/hold", "VRAM savings", "PNG savings", "actions"],
        ...reports.map((r) => [
          r.file,
          r.beforeFrames === r.afterFrames ? `${r.beforeFrames}f` : `${r.beforeFrames}f→${r.afterFrames}f`,
          `${r.uniqueFrames}uniq / ${r.collapsibleHolds}hold`,
          `${r.vramSavingsPercent.toFixed(1)}%`,
          `${r.pngSavingsPercent.toFixed(1)}%`,
          r.error
            ? `ERR: ${r.error}`
            : r.appliedActions.length > 0
              ? `適用: ${r.appliedActions.join(", ")}`
              : r.suggestedActions.length > 0
                ? r.suggestedActions.join(" / ")
                : "最適化済み",
        ]),
      ]),
    );
    for (const r of reports) {
      if (r.collapseSkippedReason) console.log(`  note (${r.file}): ${r.collapseSkippedReason}`);
    }
  }

  return hadError ? 1 : 0;
}
