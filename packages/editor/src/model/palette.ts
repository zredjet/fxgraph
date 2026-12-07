// エディタ向けのパレット抽出・ノード整列・エッジ上ドロップ判定（Wave 13）。
// ブラウザ API に依存しない純粋な TypeScript として実装し、単体テストで直接検証する。

import { parseColor, registry, type JsonValue } from "@fxgraph/core";
import type { GraphModel } from "./graph";

export interface PaletteSwatch {
  /** 正規化した 6 桁小文字 HEX（`#rrggbb`）。 */
  hex: string;
  /** 最初の出現元（クリック時のジャンプ先）。 */
  source: { kind: "param"; name: string } | { kind: "node"; nodeId: string; paramName: string };
  /** ツールチップ用の短い説明。 */
  label: string;
}

function toHex6(text: string): string | null {
  const rgba = parseColor(text);
  if (!rgba) return null;
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return `#${h(rgba[0])}${h(rgba[1])}${h(rgba[2])}`;
}

/** グラフ内の色（params の color と各ノードの color / gradient 直書き色）を重複排除して抽出する。 */
export function extractGraphPalette(model: GraphModel): PaletteSwatch[] {
  const result: PaletteSwatch[] = [];
  const seen = new Set<string>();
  const push = (rawHex: string, source: PaletteSwatch["source"], label: string): void => {
    const hex = toHex6(rawHex);
    if (!hex || seen.has(hex)) return;
    seen.add(hex);
    result.push({ hex, source, label });
  };

  for (const param of model.params) {
    if (param.type === "color" && typeof param.value === "string") {
      push(param.value, { kind: "param", name: param.name }, `$${param.name}`);
    }
  }

  for (const node of model.nodes) {
    if (node.kind !== "node") continue;
    const def = registry.get(node.type);
    if (!def) continue;
    for (const [paramName, paramDef] of Object.entries(def.params)) {
      const val = node.raw[paramName];
      if (val === undefined) continue;
      if (paramDef.kind === "color" && typeof val === "string" && !val.startsWith("$")) {
        push(val, { kind: "node", nodeId: node.id, paramName }, `${node.id}.${paramName}`);
      } else if (paramDef.kind === "gradient" && Array.isArray(val)) {
        for (const stop of val) {
          const text = typeof stop === "string" ? stop : Array.isArray(stop) && typeof stop[1] === "string" ? stop[1] : null;
          if (text && !text.startsWith("$")) {
            push(text, { kind: "node", nodeId: node.id, paramName }, `${node.id}.${paramName}`);
          }
        }
      }
    }
  }
  return result;
}

// ---- ノード整列・均等配置 ----

export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom" | "distributeH" | "distributeV";

export interface AlignBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 選択されたノード群を整列または均等配置した新しい座標マップを返す。 */
export function alignNodePositions(boxes: readonly AlignBox[], mode: AlignMode): Record<string, [number, number]> {
  if (boxes.length < 2) return {};
  const result: Record<string, [number, number]> = {};
  const round = (n: number) => Math.round(n);

  if (mode === "left") {
    const minX = Math.min(...boxes.map((b) => b.x));
    for (const b of boxes) result[b.id] = [round(minX), round(b.y)];
    return result;
  }
  if (mode === "right") {
    const maxR = Math.max(...boxes.map((b) => b.x + b.width));
    for (const b of boxes) result[b.id] = [round(maxR - b.width), round(b.y)];
    return result;
  }
  if (mode === "centerX") {
    const minX = Math.min(...boxes.map((b) => b.x));
    const maxR = Math.max(...boxes.map((b) => b.x + b.width));
    const cx = (minX + maxR) * 0.5;
    for (const b of boxes) result[b.id] = [round(cx - b.width * 0.5), round(b.y)];
    return result;
  }
  if (mode === "top") {
    const minY = Math.min(...boxes.map((b) => b.y));
    for (const b of boxes) result[b.id] = [round(b.x), round(minY)];
    return result;
  }
  if (mode === "bottom") {
    const maxB = Math.max(...boxes.map((b) => b.y + b.height));
    for (const b of boxes) result[b.id] = [round(b.x), round(maxB - b.height)];
    return result;
  }
  if (mode === "centerY") {
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxB = Math.max(...boxes.map((b) => b.y + b.height));
    const cy = (minY + maxB) * 0.5;
    for (const b of boxes) result[b.id] = [round(b.x), round(cy - b.height * 0.5)];
    return result;
  }
  if (mode === "distributeH") {
    if (boxes.length < 3) return {};
    const sorted = [...boxes].sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const totalW = sorted.reduce((s, b) => s + b.width, 0);
    const span = last.x + last.width - first.x;
    const gap = (span - totalW) / (sorted.length - 1);
    let cursor = first.x;
    for (const b of sorted) {
      result[b.id] = [round(cursor), round(b.y)];
      cursor += b.width + gap;
    }
    return result;
  }
  // distributeV
  if (boxes.length < 3) return {};
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const totalH = sorted.reduce((s, b) => s + b.height, 0);
  const span = last.y + last.height - first.y;
  const gap = (span - totalH) / (sorted.length - 1);
  let cursor = first.y;
  for (const b of sorted) {
    result[b.id] = [round(b.x), round(cursor)];
    cursor += b.height + gap;
  }
  return result;
}

// ---- エッジ上ドロップ判定（Drag-on-Edge Insert） ----

export interface GraphEdgeRef {
  source: string;
  target: string;
  input: string;
}

/** 点 (px, py) と線分 (ax, ay)-(bx, by) の最短距離を返す。 */
function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/**
 * ドラッグされた単一ノードの中心が、既存エッジの線分上に重なっているかを判定する。
 * 最も近い交差エッジ（source / target がドラッグノード自身でないもの）を返す。
 */
export function findDroppedEdgeTarget(
  dragged: AlignBox,
  edges: readonly GraphEdgeRef[],
  boxesById: ReadonlyMap<string, AlignBox>,
): GraphEdgeRef | null {
  const cx = dragged.x + dragged.width * 0.5;
  const cy = dragged.y + dragged.height * 0.5;
  const hitRadius = 24;
  let best: GraphEdgeRef | null = null;
  let bestDist = hitRadius;

  for (const edge of edges) {
    if (edge.source === dragged.id || edge.target === dragged.id) continue;
    const src = boxesById.get(edge.source);
    const dst = boxesById.get(edge.target);
    if (!src || !dst) continue;
    const ax = src.x + src.width;
    const ay = src.y + src.height * 0.5;
    const bx = dst.x;
    const by = dst.y + dst.height * 0.5;
    // 接続元・接続先ノード本体の上ではなく、2 ノード間の接続線スパン上に中心があるときだけ割り込み対象とする。
    const spanPad = 6;
    if (cx < Math.min(ax, bx) - spanPad || cx > Math.max(ax, bx) + spanPad) continue;
    if (cy < Math.min(ay, by) - hitRadius || cy > Math.max(ay, by) + hitRadius) continue;
    const dist = pointToSegmentDist(cx, cy, ax, ay, bx, by);
    if (dist < bestDist) {
      bestDist = dist;
      best = edge;
    }
  }
  return best;
}

// ---- Wave 14: パイプライン工程帯（上流チェーン追跡）＆ $param 参照ノード抽出 ----

/**
 * 指定ノード（null なら最初の出力ノード）へ至る主上流チェーンを「上流 → 下流」の順で返す。
 * 複数の入力がある場合は `in` → `a` → 最初の接続入力の優先順でたどり、循環を安全に防ぐ。
 */
export function traceUpstreamChain(model: GraphModel, targetId: string | null): string[] {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  let cursor: string | null = targetId;
  if (!cursor || !byId.has(cursor)) {
    cursor = model.nodes.find((n) => n.isOutput)?.id ?? model.nodes[model.nodes.length - 1]?.id ?? null;
  }
  if (!cursor) return [];
  const chain: string[] = [];
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    chain.push(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    const nextSrc =
      node.inputs.in ??
      node.inputs.a ??
      Object.values(node.inputs).find((src): src is string => src !== null && byId.has(src)) ??
      null;
    cursor = nextSrc && byId.has(nextSrc) ? nextSrc : null;
  }
  return chain.reverse();
}

function valueUsesParam(value: JsonValue | undefined, pattern: RegExp): boolean {
  if (typeof value === "string") return pattern.test(value);
  if (Array.isArray(value)) return value.some((item) => valueUsesParam(item, pattern));
  if (value && typeof value === "object") {
    return Object.values(value).some((item) => valueUsesParam(item, pattern));
  }
  return false;
}

/** グラフ内の全ノードから `$paramName` を参照しているノード ID の集合を返す。 */
export function findParamConsumerNodes(model: GraphModel, paramName: string): Set<string> {
  const hits = new Set<string>();
  if (!paramName) return hits;
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\$${escaped}(?![a-zA-Z0-9_])`);
  for (const node of model.nodes) {
    if (node.kind !== "node") continue;
    for (const [key, rawVal] of Object.entries(node.raw)) {
      if (key === "type" || key === "inputs") continue;
      if (valueUsesParam(rawVal, pattern)) {
        hits.add(node.id);
        break;
      }
    }
  }
  return hits;
}
