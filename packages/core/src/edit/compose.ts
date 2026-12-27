// 複数グラフの安全統合（compose）および直書きパラメータの自動昇格（parametrize）（Wave 14）。
// 純粋 TypeScript（Node 非依存）。CLI の `fxgraph compose` / `fxgraph parametrize` から使う。

import { parseColor } from "../graph/color";
import { validateText, type Registry } from "../graph/compile";
import type { JsonObject, JsonValue } from "../graph/types";
import { parseCst, valueOf } from "./cst";
import { addGraphParam, setNodeValue, type EditScope } from "./ops";

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sanitizeIdent(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^[^a-zA-Z]+/, "");
  if (!cleaned) return fallback;
  return cleaned[0]!.toLowerCase() + cleaned.slice(1);
}

function uniqueName(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (used.has(`${base}${n}`)) n++;
  const next = `${base}${n}`;
  used.add(next);
  return next;
}

/** 値ツリー内の `$paramName` 参照をマップに従ってリライトする。 */
function rewriteParamRefs(value: JsonValue, paramMap: ReadonlyMap<string, string>): JsonValue {
  if (typeof value === "string") {
    return value.replace(/\$([a-z][a-zA-Z0-9_]*)/g, (match, name: string) => {
      const mapped = paramMap.get(name);
      return mapped ? `$${mapped}` : match;
    });
  }
  if (Array.isArray(value)) return value.map((item) => rewriteParamRefs(item, paramMap));
  if (isObject(value)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteParamRefs(v, paramMap);
    return out;
  }
  return value;
}

/** 時間値（tween の start/end、keys の時刻）を新しい全体フレーム長と開始オフセットへ線形リマップする。 */
function remapTimeInValue(value: JsonValue, delayRatio: number, spanRatio: number): JsonValue {
  const mapT = (t: number): number => Number(Math.max(0, Math.min(1, delayRatio + t * spanRatio)).toFixed(4));
  if (isObject(value)) {
    if ("from" in value && "to" in value) {
      const start = typeof value.start === "number" ? value.start : 0;
      const end = typeof value.end === "number" ? value.end : 1;
      return { ...value, start: mapT(start), end: mapT(end) };
    }
    if (Array.isArray(value.keys)) {
      const keys = value.keys.map((entry) => {
        if (Array.isArray(entry) && typeof entry[0] === "number") {
          return [mapT(entry[0]), ...entry.slice(1)];
        }
        return entry;
      });
      return { ...value, keys };
    }
  }
  return value;
}

export interface ComposeSource {
  /** ソース名（プレフィックス・グループラベルに使用。拡張子なし推奨）。 */
  name: string;
  /** グラフ JSON テキスト。 */
  text: string;
  /** 開始フレーム遅延（0 以上）。 */
  delay?: number;
}

export interface ComposeOptions {
  /** 統合時の合成モード（既定: "screen"）。 */
  mode?: "normal" | "add" | "screen" | "multiply" | "subtract" | "overlay" | "darken" | "lighten";
  /** 出力グラフの description。省略時は自動生成。 */
  description?: string;
}

export interface ComposeResult {
  text: string;
  nodeCount: number;
  paramCount: number;
  frames: number;
  groups: string[];
}

/**
 * 2 つ以上の有効な `.fx.json` グラフを 1 つの `.fx.json` グラフへ安全に統合する。
 * ノード ID・params・parts・events・clips の衝突を自動回避し、各元グラフを `groups` で視覚グループ化する。
 */
export function composeGraphs(sources: readonly ComposeSource[], registry: Registry, options: ComposeOptions = {}): ComposeResult {
  if (sources.length < 2) {
    throw new Error("compose には 2 つ以上のグラフが必要です。");
  }
  const mode = options.mode ?? "screen";

  interface ParsedSource {
    name: string;
    prefix: string;
    delay: number;
    root: JsonObject;
    width: number;
    height: number;
    refSize?: readonly [number, number];
    pxScale: number;
    frames: number;
    fps: number;
    loop: boolean;
    sourceNodeId: string;
  }

  const parsed: ParsedSource[] = [];
  const usedPrefixes = new Set<string>();
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i]!;
    const check = validateText(src.text, registry);
    if (!check.ok || !check.graph || !isObject(check.json)) {
      throw new Error(`"${src.name}" の検証に失敗しました: ${check.issues[0]?.message ?? ""}`);
    }
    const prefix = uniqueName(sanitizeIdent(src.name, `fx${i + 1}`), usedPrefixes);
    const refSize = check.graph.canvas.refSize;
    const refShort = refSize ? Math.min(refSize[0], refSize[1]) : 0;
    const pxScale = refShort > 0 ? Math.min(check.graph.canvas.width, check.graph.canvas.height) / refShort : 1;
    parsed.push({
      name: src.name,
      prefix,
      delay: Math.max(0, Math.trunc(src.delay ?? 0)),
      root: check.json,
      width: check.graph.canvas.width,
      height: check.graph.canvas.height,
      ...(refSize ? { refSize } : {}),
      pxScale,
      frames: check.graph.canvas.frames,
      fps: check.graph.canvas.fps,
      loop: check.graph.canvas.loop,
      sourceNodeId: check.graph.source,
    });
  }

  const width = Math.max(...parsed.map((p) => p.width));
  const height = Math.max(...parsed.map((p) => p.height));
  const mergedShort = Math.min(width, height);
  // 全ソースが同じ refSize を持ち、かつ合成後キャンバスでも各ソースの px スケールが一致するときは refSize をそのまま引き継ぐ。
  const firstRef = parsed[0]?.refSize;
  const preserveRefSize =
    firstRef !== undefined &&
    parsed.every(
      (p) =>
        p.refSize !== undefined &&
        p.refSize[0] === firstRef[0] &&
        p.refSize[1] === firstRef[1] &&
        Math.abs(mergedShort / Math.min(firstRef[0], firstRef[1]) - p.pxScale) < 1e-6,
    );
  const fps = parsed[0]!.fps;
  const loop = parsed.every((p) => p.loop && p.delay === 0);
  const frames = Math.max(...parsed.map((p) => p.frames + p.delay));

  const mergedParams: JsonObject = {};
  const mergedParts: JsonObject = {};
  const mergedNodes: JsonObject = {};
  const mergedGroups: JsonObject = {};
  const mergedEvents: JsonValue[] = [];
  const mergedClips: JsonValue[] = [];

  const usedParams = new Set<string>();
  const usedParts = new Set<string>();
  const usedNodes = new Set<string>();
  const usedGroups = new Set<string>();
  const usedClips = new Set<string>();

  // 衝突しない param 名はそのまま残し、複数ソース間で重複する場合のみプレフィックスを付ける。
  const paramFreq = new Map<string, number>();
  for (const src of parsed) {
    if (isObject(src.root.params)) {
      for (const key of Object.keys(src.root.params)) {
        paramFreq.set(key, (paramFreq.get(key) ?? 0) + 1);
      }
    }
  }

  const layerOutputs: string[] = [];
  const groupColors = ["#38bdf8", "#f472b6", "#34d399", "#fbbf24", "#a78bfa", "#fb7185"];

  for (let si = 0; si < parsed.length; si++) {
    const src = parsed[si]!;
    const paramMap = new Map<string, string>();
    if (isObject(src.root.params)) {
      for (const [k, v] of Object.entries(src.root.params)) {
        const candidate = (paramFreq.get(k) ?? 0) > 1 ? `${src.prefix}_${k}` : k;
        const finalName = uniqueName(sanitizeIdent(candidate, `${src.prefix}_p`), usedParams);
        paramMap.set(k, finalName);
        mergedParams[finalName] = v;
      }
    }

    const partMap = new Map<string, string>();
    if (isObject(src.root.parts)) {
      for (const [partName, rawPart] of Object.entries(src.root.parts)) {
        const finalPart = uniqueName(partName, usedParts);
        partMap.set(partName, finalPart);
        mergedParts[finalPart] = rewriteParamRefs(rawPart, paramMap);
      }
    }

    const rawNodes = isObject(src.root.nodes) ? src.root.nodes : {};
    const nodeMap = new Map<string, string>();
    for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
      if (!isObject(rawNode) || typeof rawNode.type !== "string" || rawNode.type.startsWith("output.")) continue;
      const finalId = uniqueName(`${src.prefix}_${nodeId}`, usedNodes);
      nodeMap.set(nodeId, finalId);
    }

    const needsTimeRemap = src.delay > 0 || src.frames !== frames;
    const denom = Math.max(1, frames - 1);
    const delayRatio = src.delay / denom;
    const spanRatio = Math.max(1, src.frames - 1) / denom;
    const endRatio = Math.min(1, (src.delay + src.frames - 1) / denom);

    const groupNodeIds: string[] = [];
    for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
      const mappedId = nodeMap.get(nodeId);
      if (!mappedId || !isObject(rawNode) || typeof rawNode.type !== "string") continue;
      const cloned: JsonObject = {};
      const typeStr = rawNode.type.startsWith("part.")
        ? `part.${partMap.get(rawNode.type.slice(5)) ?? rawNode.type.slice(5)}`
        : rawNode.type;
      cloned.type = typeStr;

      const def = registry.get(rawNode.type);
      const inputNames = new Set(Object.keys(def?.inputs ?? {}));
      if (rawNode.type.startsWith("part.") && isObject(src.root.parts)) {
        const rawPart = src.root.parts[rawNode.type.slice(5)];
        if (isObject(rawPart) && isObject(rawPart.inputs)) {
          for (const inp of Object.keys(rawPart.inputs)) inputNames.add(inp);
        }
      }

      for (const [k, v] of Object.entries(rawNode)) {
        if (k === "type") continue;
        if (inputNames.has(k) && typeof v === "string") {
          cloned[k] = nodeMap.get(v) ?? v;
          continue;
        }
        let nextVal = rewriteParamRefs(v, paramMap);
        // ソース間で refSize が異なり refSize を引き継げない場合は、リテラルの unit: "px" 値を元の pxScale で焼き込んで見た目を保つ。
        if (!preserveRefSize && src.pxScale !== 1 && def) {
          const pDef = def.params[k];
          if (pDef && "unit" in pDef && pDef.unit === "px") {
            if (pDef.kind === "number" && typeof nextVal === "number" && nextVal !== 0) {
              let scaled = Number((nextVal * src.pxScale).toFixed(4));
              if (pDef.hardMin !== undefined && nextVal > 0) scaled = Math.max(pDef.hardMin, scaled);
              if (pDef.hardMax !== undefined) scaled = Math.min(pDef.hardMax, scaled);
              nextVal = scaled;
            } else if (pDef.kind === "int" && typeof nextVal === "number" && nextVal !== 0) {
              let scaled = Math.round(nextVal * src.pxScale);
              if (pDef.hardMin !== undefined && nextVal > 0) scaled = Math.max(pDef.hardMin, scaled);
              if (pDef.hardMax !== undefined) scaled = Math.min(pDef.hardMax, scaled);
              nextVal = scaled;
            } else if (
              pDef.kind === "vec2" &&
              Array.isArray(nextVal) &&
              nextVal.length === 2 &&
              typeof nextVal[0] === "number" &&
              typeof nextVal[1] === "number"
            ) {
              nextVal = [Number((nextVal[0] * src.pxScale).toFixed(4)), Number((nextVal[1] * src.pxScale).toFixed(4))];
            }
          }
        }
        if (needsTimeRemap) {
          if ((rawNode.type === "particle.emit" || rawNode.type === "particle.simulate") && k === "start" && typeof nextVal === "number") {
            nextVal = Number(Math.max(0, Math.min(0.99, delayRatio + nextVal * spanRatio)).toFixed(4));
          } else if ((rawNode.type === "particle.emit" || rawNode.type === "particle.simulate") && k === "life" && typeof nextVal === "number") {
            nextVal = Number(Math.max(0.01, Math.min(1, nextVal * spanRatio)).toFixed(4));
          } else {
            nextVal = remapTimeInValue(nextVal, delayRatio, spanRatio);
          }
        }
        cloned[k] = nextVal;
      }
      mergedNodes[mappedId] = cloned;
      groupNodeIds.push(mappedId);
    }

    let finalSourceId = nodeMap.get(src.sourceNodeId);
    if (!finalSourceId) {
      throw new Error(`"${src.name}" の出力入力ノード "${src.sourceNodeId}" が見つかりません。`);
    }

    // 遅延または尺の短縮があるレイヤーは範囲外フレームを透明にゲートする。
    if (needsTimeRemap && !loop && (src.delay > 0 || src.delay + src.frames < frames)) {
      const gateId = uniqueName(`${src.prefix}_gate`, usedNodes);
      const keys: JsonValue[] = [];
      if (src.delay > 0) {
        const prevT = Number(Math.max(0, (src.delay - 0.5) / denom).toFixed(4));
        keys.push([0, 0, "step"], [prevT, 1, "step"]);
      } else {
        keys.push([0, 1, "step"]);
      }
      if (src.delay + src.frames < frames) {
        const afterT = Number(Math.min(1, endRatio + 0.5 / denom).toFixed(4));
        keys.push([afterT, 0, "step"], [1, 0]);
      } else {
        keys.push([1, 1]);
      }
      mergedNodes[gateId] = { type: "color.opacity", in: finalSourceId, opacity: { keys } };
      groupNodeIds.push(gateId);
      finalSourceId = gateId;
    }

    layerOutputs.push(finalSourceId);

    const groupId = uniqueName(src.prefix, usedGroups);
    mergedGroups[groupId] = {
      label: src.name,
      color: groupColors[si % groupColors.length]!,
      nodes: groupNodeIds,
    };

    if (Array.isArray(src.root.events)) {
      for (const ev of src.root.events) {
        if (!isObject(ev) || typeof ev.frame !== "number" || typeof ev.name !== "string") continue;
        const shiftedFrame = Math.min(frames - 1, ev.frame + src.delay);
        mergedEvents.push({ ...ev, frame: shiftedFrame });
      }
    }
    if (Array.isArray(src.root.clips)) {
      for (const clip of src.root.clips) {
        if (!isObject(clip) || typeof clip.name !== "string" || typeof clip.from !== "number" || typeof clip.to !== "number") continue;
        const clipName = uniqueName(clip.name, usedClips);
        mergedClips.push({
          ...clip,
          name: clipName,
          from: Math.min(frames - 1, clip.from + src.delay),
          to: Math.min(frames - 1, clip.to + src.delay),
        });
      }
    }
  }

  // 全レイヤーを composite.blend のチェーンで統合する。
  let currentOutput = layerOutputs[0]!;
  for (let i = 1; i < layerOutputs.length; i++) {
    const blendId = uniqueName(i === layerOutputs.length - 1 ? "composed" : `composed${i}`, usedNodes);
    mergedNodes[blendId] = {
      type: "composite.blend",
      a: currentOutput,
      b: layerOutputs[i]!,
      mode,
    };
    currentOutput = blendId;
  }

  const outId = uniqueName("out", usedNodes);
  mergedNodes[outId] = { type: "output.spritesheet", in: currentOutput };

  const composed: JsonObject = {
    version: 1,
    description: options.description ?? `${parsed.map((p) => p.name).join(" + ")} を統合した複合エフェクト`,
    canvas: { size: [width, height], ...(preserveRefSize && firstRef ? { refSize: [firstRef[0], firstRef[1]] } : {}), frames, fps, loop },
    ...(Object.keys(mergedParams).length > 0 ? { params: mergedParams } : {}),
    ...(Object.keys(mergedParts).length > 0 ? { parts: mergedParts } : {}),
    ...(mergedEvents.length > 0 ? { events: mergedEvents } : {}),
    ...(mergedClips.length > 0 ? { clips: mergedClips } : {}),
    groups: mergedGroups,
    nodes: mergedNodes,
  };

  const text = `${JSON.stringify(composed, null, 2)}\n`;
  const finalCheck = validateText(text, registry);
  if (!finalCheck.ok) {
    throw new Error(`統合後グラフの検証に失敗しました: ${finalCheck.issues[0]?.message ?? ""}`);
  }
  return {
    text,
    nodeCount: Object.keys(mergedNodes).length,
    paramCount: Object.keys(mergedParams).length,
    frames,
    groups: Object.keys(mergedGroups),
  };
}

export interface PromotedParam {
  name: string;
  type: "color" | "number" | "int";
  value: JsonValue;
  label: string;
  targets: string[];
}

export interface ParametrizeResult {
  text: string;
  promoted: PromotedParam[];
}

function normHex(raw: string): string | null {
  const c = parseColor(raw);
  if (!c) return null;
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return c[3] < 0.996 ? `#${h(c[0])}${h(c[1])}${h(c[2])}${h(c[3])}` : `#${h(c[0])}${h(c[1])}${h(c[2])}`;
}

/**
 * グラフ内の直書き色・主要スケール・強度・seed を解析し、人間がスライダー／カラーピッカーで
 * 調整しやすい `params` へ CST 編集で安全昇格する（設計の柱 5 の自動化）。
 */
export function parametrizeGraph(originalText: string, registry: Registry): ParametrizeResult {
  const cst = parseCst(originalText);
  if (!cst) return { text: originalText, promoted: [] };
  const parsed = valueOf(originalText, cst) as JsonValue;
  if (!isObject(parsed) || !isObject(parsed.nodes)) return { text: originalText, promoted: [] };
  const rawParams = isObject(parsed.params) ? parsed.params : {};
  const rawNodes = parsed.nodes;

  const usedNames = new Set<string>(Object.keys(rawParams));
  const promoted: PromotedParam[] = [];
  let nextText = originalText;

  // 1. 直書き色（color パラメータおよび gradient ストップ）を同一 HEX ごとに束ねて昇格。
  interface ColorOcc {
    nodeId: string;
    paramName: string;
    kind: "color" | "gradient";
    stopIndex?: number;
    rawHex: string;
    nodeType: string;
  }
  const colorGroups = new Map<string, ColorOcc[]>();
  for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
    if (!isObject(rawNode) || typeof rawNode.type !== "string" || rawNode.type.startsWith("output.")) continue;
    const nodeType = rawNode.type;
    const def = registry.get(nodeType);
    if (!def) continue;
    for (const [paramName, paramDef] of Object.entries(def.params)) {
      const val = rawNode[paramName];
      if (val === undefined) continue;
      if (paramDef.kind === "color" && typeof val === "string" && !val.startsWith("$")) {
        const key = normHex(val);
        if (!key) continue;
        const list = colorGroups.get(key) ?? [];
        list.push({ nodeId, paramName, kind: "color", rawHex: val, nodeType });
        colorGroups.set(key, list);
      } else if (paramDef.kind === "gradient" && Array.isArray(val)) {
        val.forEach((stop, stopIndex) => {
          const hex = typeof stop === "string" ? stop : Array.isArray(stop) && typeof stop[1] === "string" ? stop[1] : null;
          if (!hex || hex.startsWith("$")) return;
          const key = normHex(hex);
          if (!key) return;
          const list = colorGroups.get(key) ?? [];
          list.push({ nodeId, paramName, kind: "gradient", stopIndex, rawHex: hex, nodeType });
          colorGroups.set(key, list);
        });
      }
    }
  }

  // 純白・純黒はグラデーション端点などで意図固定のことが多いため、まず有彩色を優先して最大 6 色昇格。
  const sortedColors = [...colorGroups.entries()]
    .filter(([hex, occs]) => {
      if (hex === "#ffffff" || hex === "#000000") return occs.some((o) => o.kind === "color");
      return true;
    })
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 6);

  const colorLabels = ["メイン色", "サブ色", "アクセント色", "発光色", "補助色 1", "補助色 2"];
  const colorBaseNames = ["mainColor", "subColor", "accentColor", "glowColor", "color5", "color6"];

  // グラデーション書き換え用に現在の配列をノードごとに保持
  const gradientBuffers = new Map<string, JsonValue[]>();
  const getGradBuf = (nodeId: string, paramName: string): JsonValue[] => {
    const key = `${nodeId}.${paramName}`;
    let buf = gradientBuffers.get(key);
    if (!buf) {
      const rawNode = rawNodes[nodeId] as JsonObject;
      const arr = rawNode[paramName] as JsonValue[];
      buf = arr.map((s) => (Array.isArray(s) ? [...s] : s));
      gradientBuffers.set(key, buf);
    }
    return buf;
  };

  sortedColors.forEach(([hex, occs], idx) => {
    const baseName = colorBaseNames[idx] ?? `color${idx + 1}`;
    const paramName = uniqueName(baseName, usedNames);
    const label = colorLabels[idx] ?? `色 ${idx + 1}`;
    nextText = addGraphParam(nextText, paramName, { type: "color", value: hex, label });
    const targets: string[] = [];
    for (const occ of occs) {
      if (occ.kind === "color") {
        nextText = setNodeValue(nextText, registry, occ.nodeId, occ.paramName, `$${paramName}`);
        targets.push(`nodes.${occ.nodeId}.${occ.paramName}`);
      } else if (occ.kind === "gradient" && occ.stopIndex !== undefined) {
        const buf = getGradBuf(occ.nodeId, occ.paramName);
        const cur = buf[occ.stopIndex]!;
        buf[occ.stopIndex] = Array.isArray(cur) ? [cur[0]!, `$${paramName}`] : `$${paramName}`;
        targets.push(`nodes.${occ.nodeId}.${occ.paramName}[${occ.stopIndex}]`);
      }
    }
    promoted.push({ name: paramName, type: "color", value: hex, label, targets });
  });

  for (const [key, buf] of gradientBuffers.entries()) {
    const dot = key.indexOf(".");
    const nodeId = key.slice(0, dot);
    const paramName = key.slice(dot + 1);
    nextText = setNodeValue(nextText, registry, nodeId, paramName, buf);
  }

  // 2. 主要な直書き数値パラメータ（最大 3 個）と seed（1 個）を昇格。
  const numericCandidates: { nodeId: string; paramName: string; kind: "number" | "int"; value: number; min?: number; max?: number; label: string; suggested: string }[] = [];
  const priorityParams: readonly { key: string; suggested: string; label: string }[] = [
    { key: "strength", suggested: "glowStrength", label: "発光の強さ" },
    { key: "intensity", suggested: "intensity", label: "エフェクト強度" },
    { key: "radius", suggested: "size", label: "大きさ" },
    { key: "outerRadius", suggested: "size", label: "外半径" },
    { key: "spread", suggested: "spread", label: "広がり" },
    { key: "speed", suggested: "speed", label: "速さ" },
    { key: "scale", suggested: "noiseScale", label: "模様の細かさ" },
    { key: "count", suggested: "particleCount", label: "粒の数" },
  ];

  for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
    if (!isObject(rawNode) || typeof rawNode.type !== "string" || rawNode.type.startsWith("output.")) continue;
    const def = registry.get(rawNode.type);
    if (!def) continue;
    for (const prio of priorityParams) {
      const paramDef = def.params[prio.key];
      const val = rawNode[prio.key];
      if (!paramDef || (paramDef.kind !== "number" && paramDef.kind !== "int") || typeof val !== "number") continue;
      if (numericCandidates.length >= 3) break;
      const min = paramDef.min ?? paramDef.hardMin;
      const max = paramDef.max ?? paramDef.hardMax;
      numericCandidates.push({
        nodeId,
        paramName: prio.key,
        kind: paramDef.kind,
        value: val,
        ...(min !== undefined ? { min: Math.min(min, val) } : {}),
        ...(max !== undefined ? { max: Math.max(max, val) } : {}),
        label: prio.label,
        suggested: prio.suggested,
      });
    }
  }

  for (const cand of numericCandidates) {
    const paramName = uniqueName(cand.suggested, usedNames);
    const meta: JsonObject = {
      type: cand.kind,
      value: cand.value,
      ...(cand.min !== undefined ? { min: cand.min } : {}),
      ...(cand.max !== undefined ? { max: cand.max } : {}),
      label: cand.label,
    };
    nextText = addGraphParam(nextText, paramName, meta);
    nextText = setNodeValue(nextText, registry, cand.nodeId, cand.paramName, `$${paramName}`);
    promoted.push({
      name: paramName,
      type: cand.kind,
      value: cand.value,
      label: cand.label,
      targets: [`nodes.${cand.nodeId}.${cand.paramName}`],
    });
  }

  // seed（まだ params に無い場合、最初の直書き整数 seed を昇格）
  if (!usedNames.has("seed")) {
    for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
      if (!isObject(rawNode) || typeof rawNode.type !== "string" || rawNode.type.startsWith("output.")) continue;
      const def = registry.get(rawNode.type);
      if (!def || def.params.seed?.kind !== "int" || typeof rawNode.seed !== "number") continue;
      const val = rawNode.seed;
      const paramName = uniqueName("seed", usedNames);
      nextText = addGraphParam(nextText, paramName, { type: "int", value: val, min: 0, max: Math.max(99, val), label: "乱数の種" });
      nextText = setNodeValue(nextText, registry, nodeId, "seed", `$${paramName}`);
      promoted.push({ name: paramName, type: "int", value: val, label: "乱数の種", targets: [`nodes.${nodeId}.seed`] });
      break;
    }
  }

  const check = validateText(nextText, registry);
  if (!check.ok) {
    throw new Error(`パラメトライズ後の検証に失敗しました: ${check.issues[0]?.message ?? ""}`);
  }
  return { text: nextText, promoted };
}

export interface PromoteParamResult {
  text: string;
  paramName: string;
  value: JsonValue;
}

function shortDocLabel(doc: string, fallback: string): string {
  const first = doc.split(/[。（(]/)[0]?.trim() ?? "";
  return first.length > 0 ? first : fallback;
}

/**
 * 指定ノードの直書き定数パラメータ（number / int / vec2 / color / bool）をトップレベル `params` へ昇格し、
 * ノード側を `"$<名前>"` 参照へ書き換える（1 回の Undo で安全に戻せる CST 編集・Wave 15）。
 */
export function promoteNodeParamToGraphParam(
  text: string,
  registry: Registry,
  nodeId: string,
  paramName: string,
  scope?: EditScope,
): PromoteParamResult {
  const cst = parseCst(text);
  if (!cst) throw new Error("JSON として読めませんでした。");
  const root = valueOf(text, cst) as JsonValue;
  if (!isObject(root)) throw new Error("ルートがオブジェクトではありません。");

  const nodesSection = scope?.part
    ? isObject(root.parts) && isObject(root.parts[scope.part]) && isObject((root.parts[scope.part] as JsonObject).nodes)
      ? ((root.parts[scope.part] as JsonObject).nodes as JsonObject)
      : null
    : isObject(root.nodes)
      ? root.nodes
      : null;
  if (!nodesSection || !isObject(nodesSection[nodeId])) {
    throw new Error(`ノード "${nodeId}" が見つかりません。`);
  }
  const rawNode = nodesSection[nodeId] as JsonObject;
  const nodeType = typeof rawNode.type === "string" ? rawNode.type : "";
  const def = registry.get(nodeType);
  if (!def) throw new Error(`ノード種類 "${nodeType}" が見つかりません。`);
  const paramDef = def.params[paramName];
  if (!paramDef) throw new Error(`パラメータ "${paramName}" は ${nodeType} にありません。`);
  if (
    paramDef.kind !== "number" &&
    paramDef.kind !== "int" &&
    paramDef.kind !== "vec2" &&
    paramDef.kind !== "color" &&
    paramDef.kind !== "bool"
  ) {
    throw new Error(`パラメータ "${paramName}"（${paramDef.kind}）は $param へ昇格できません。`);
  }

  const rawValue = rawNode[paramName] !== undefined ? rawNode[paramName]! : (paramDef.default as JsonValue);
  // 既に $param 参照や式・アニメーションなら昇格しない。
  if (paramDef.kind === "color") {
    if (typeof rawValue !== "string" || rawValue.includes("$") || !parseColor(rawValue)) {
      throw new Error(`"${paramName}" は定数カラーではありません。`);
    }
  } else if (paramDef.kind === "number" || paramDef.kind === "int") {
    if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) {
      throw new Error(`"${paramName}" は定数数値ではありません。`);
    }
  } else if (paramDef.kind === "bool") {
    if (typeof rawValue !== "boolean") {
      throw new Error(`"${paramName}" は真偽値の定数ではありません。`);
    }
  } else if (paramDef.kind === "vec2") {
    if (!Array.isArray(rawValue) || rawValue.length !== 2 || typeof rawValue[0] !== "number" || typeof rawValue[1] !== "number") {
      throw new Error(`"${paramName}" は定数 vec2 ではありません。`);
    }
  }

  const used = new Set<string>(isObject(root.params) ? Object.keys(root.params) : []);
  // 部品内の場合、同名の部品調整値によるシャドーイングを避ける（SPEC 2.6）。
  if (scope?.part && isObject(root.parts) && isObject(root.parts[scope.part])) {
    const partObj = root.parts[scope.part] as JsonObject;
    if (isObject(partObj.params)) {
      for (const k of Object.keys(partObj.params)) used.add(k);
    }
  }
  const preferred = !used.has(paramName) ? paramName : sanitizeIdent(`${nodeId}_${paramName}`, paramName);
  const nextName = uniqueName(preferred, used);
  const label = shortDocLabel(paramDef.doc, paramName);

  const defObj: JsonObject = {
    type: paramDef.kind,
    value: rawValue,
    ...(paramDef.kind === "number" || paramDef.kind === "int"
      ? {
          ...(paramDef.min !== undefined
            ? { min: paramDef.min }
            : paramDef.hardMin !== undefined
              ? { min: paramDef.hardMin }
              : {}),
          ...(paramDef.max !== undefined
            ? { max: paramDef.max }
            : paramDef.hardMax !== undefined
              ? { max: paramDef.hardMax }
              : {}),
        }
      : {}),
    label,
  };
  let nextText = addGraphParam(text, nextName, defObj);
  nextText = setNodeValue(nextText, registry, nodeId, paramName, `$${nextName}`, scope);
  return { text: nextText, paramName: nextName, value: rawValue };
}
