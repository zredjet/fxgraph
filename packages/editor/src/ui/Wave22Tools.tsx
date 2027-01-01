// Wave 22 エディタ UX ツール群（UI 専用状態のみ・.fx.json には一切書かない）：
// - SimDebugOverlay: sim.fluid / sim.wave / sim.reaction の速度場・波高場・濃度場・ソース領域・障害物マスクの半透明可視化オーバーレイ
// - inspectContributingNodesAtUv: 指定フレーム・正規化 UV 座標に寄与している上流ノード候補と現在値を自動検出
// - ReviewPinsOverlay: プレビュー上の番号付き座標ピン留めマーカー

import { useEffect, useRef, type ReactNode } from "react";
import { frameMoments, resolveParams, type CompiledGraph, type JsonValue, type ResolvedValue } from "@fxgraph/core";
import type { GraphModel, NodeView } from "../model/graph";
import type { PreviewEngine } from "../preview/engine";
import { useEditor, usePreviewVersion, type AiReviewPin, type LayerView, type SimDebugLayer } from "./state";

export const SIM_DEBUG_NODE_TYPES = new Set(["sim.fluid", "sim.wave", "sim.reaction"]);

export const SIM_DEBUG_LAYERS: readonly { value: Exclude<SimDebugLayer, "off">; label: string }[] = [
  { value: "all", label: "統合" },
  { value: "field", label: "場・速度" },
  { value: "source", label: "ソース" },
  { value: "obstacle", label: "障害物" },
];

export interface ContributingNodeInfo {
  readonly id: string;
  readonly type: string;
  readonly alphaPercent: number;
  readonly params: readonly { name: string; value: string }[];
}

export type PinInspectStatus = "ok" | "out-of-range" | "unavailable";

export interface AiReviewPinBrief {
  readonly id: string;
  readonly frame: number;
  readonly uv: readonly [number, number];
  readonly comment: string;
  readonly contributors: readonly ContributingNodeInfo[];
  readonly status?: PinInspectStatus;
}

function summarizeParamValue(val: JsonValue): string {
  if (typeof val === "string") return val.length > 26 ? `${val.slice(0, 23)}…` : val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  const s = JSON.stringify(val);
  return s.length > 28 ? `${s.slice(0, 25)}…` : s;
}

function formatResolvedValue(val: ResolvedValue | undefined): string | null {
  if (val === undefined) return null;
  if (typeof val === "number") return Number.isFinite(val) ? String(Number(val.toFixed(3))) : String(val);
  if (typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    if (val.length === 4) {
      const a = Number(val[3] ?? 1);
      const rgb = a > 1e-4 ? [val[0]! / a, val[1]! / a, val[2]! / a] : [0, 0, 0];
      const hex = rgb.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, "0")).join("");
      return a < 0.996 ? `#${hex}${Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, "0")}` : `#${hex}`;
    }
    return `[${val.map((n) => Number(Number(n).toFixed(3))).join(", ")}]`;
  }
  if (typeof val === "object" && val !== null) {
    if ("path" in val) return String(val.path);
    if ("stops" in val) return `gradient(${val.stops.length} stops)`;
  }
  return null;
}

/** 現在の表示層（front / back / all）から到達可能な上流ノード ID 集合だけを集める（emissive / normal / flow 等の補助層を除外）。 */
function visibleUpstreamSet(compiled: CompiledGraph, layerView: LayerView): Set<string> {
  const roots: string[] = [];
  if (layerView === "front") {
    roots.push(compiled.source);
  } else if (layerView === "back") {
    if (compiled.backSource) roots.push(compiled.backSource);
    else roots.push(compiled.source);
  } else {
    roots.push(compiled.source);
    if (compiled.backSource) roots.push(compiled.backSource);
  }
  const reachable = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (reachable.has(id)) continue;
    const node = compiled.nodes[id];
    // 連番のシートと、その上流（コマの時刻で描く塊）は、画面の座標と対応しない。粒のノードまでを候補にする。
    if (!node || compiled.flipbooks.has(id)) continue;
    reachable.add(id);
    if (node.disabled) {
      const primary = node.inputs.in ?? Object.values(node.inputs).find((v) => v !== null) ?? null;
      if (primary) stack.push(primary);
    } else {
      for (const src of Object.values(node.inputs)) {
        if (src) stack.push(src);
      }
    }
  }
  return reachable;
}

/**
 * 指定フレーム・正規化 UV 座標の 3×3 近傍で可視出力の上流ノード群を 1 パスでサンプリングし、
 * その座標に実際に寄与しているノード候補と当該フレームの実効パラメータ値を返す（UI 専用・純粋参照）。
 */
export function inspectContributingNodesAtUv(
  engine: PreviewEngine,
  model: GraphModel,
  frame: number,
  uv: readonly [number, number],
  maxCandidates = 5,
  layerView: LayerView = "all",
): { status: PinInspectStatus; contributors: ContributingNodeInfo[] } {
  const compiled = engine.compiledGraph ?? model.compiled;
  if (!compiled) return { status: "unavailable", contributors: [] };
  if (frame < 0 || frame >= compiled.canvas.frames) {
    return { status: "out-of-range", contributors: [] };
  }

  const visible = visibleUpstreamSet(compiled, layerView);
  const candidateIds: string[] = [];
  const orderIndex = new Map<string, number>();
  for (let idx = 0; idx < compiled.order.length; idx++) {
    const id = compiled.order[idx]!;
    const node = compiled.nodes[id];
    if (!node || node.disabled || node.type.startsWith("output.") || !visible.has(id)) continue;
    candidateIds.push(id);
    orderIndex.set(id, idx);
  }
  if (candidateIds.length === 0) return { status: "ok", contributors: [] };

  const sampled = engine.sampleNodesAtUv(frame, uv[0], uv[1], candidateIds);
  if (!sampled) return { status: "unavailable", contributors: [] };

  const nodeViewMap = new Map<string, NodeView>();
  for (const n of model.nodes) nodeViewMap.set(n.id, n);
  const moment = frameMoments(compiled.canvas, frame, 1)[0]!;

  const hits: {
    id: string;
    type: string;
    orderIdx: number;
    score: number;
    alpha: number;
    params: { name: string; value: string }[];
  }[] = [];

  for (const id of candidateIds) {
    const sample = sampled.get(id);
    if (!sample) continue;
    const weightedAlpha = Math.max(sample.centerAlpha, sample.alpha * 0.75);
    if (weightedAlpha < 0.04) continue;

    const node = compiled.nodes[id]!;
    const resolved = resolveParams(node, moment.time);
    const view = nodeViewMap.get(id);
    const params: { name: string; value: string }[] = [];
    if (view) {
      for (const [k, rawVal] of Object.entries(view.raw)) {
        if (k === "type" || k === "comment" || k === "disabled" || k in view.inputs) continue;
        const resolvedStr = formatResolvedValue(resolved[k]);
        const rawStr = summarizeParamValue(rawVal);
        const value =
          resolvedStr !== null && (typeof rawVal === "string" && rawVal.includes("$") ? `${resolvedStr} (${rawStr})` : resolvedStr) ||
          rawStr;
        params.push({ name: k, value });
        if (params.length >= 4) break;
      }
    } else {
      // 部品（part.*）内部の展開ノードは compiled.nodes の実効解決値から主要パラメータを抽出する
      for (const [k, rv] of Object.entries(resolved)) {
        const formatted = formatResolvedValue(rv);
        if (formatted === null) continue;
        params.push({ name: k, value: formatted });
        if (params.length >= 4) break;
      }
    }
    const isGenerator =
      node.type.startsWith("shape.") ||
      node.type.startsWith("sim.") ||
      node.type.startsWith("particle.") ||
      node.type.startsWith("image.") ||
      node.type.startsWith("noise.") ||
      node.type.startsWith("pattern.");
    hits.push({
      id,
      type: node.type,
      orderIdx: orderIndex.get(id) ?? 0,
      score: weightedAlpha * 0.85 + (isGenerator ? 0.15 : 0),
      alpha: Math.min(1, weightedAlpha),
      params,
    });
  }

  // 寄与度降順で上位を選び、表示時は上流→下流のパイプライン順へ並べる
  hits.sort((a, b) => b.score - a.score || a.orderIdx - b.orderIdx);
  const top = hits.slice(0, maxCandidates).sort((a, b) => a.orderIdx - b.orderIdx);
  return {
    status: "ok",
    contributors: top.map((h) => ({
      id: h.id,
      type: h.type,
      alphaPercent: Math.round(h.alpha * 100),
      params: h.params,
    })),
  };
}

function drawMaskOverlay(
  ctx: CanvasRenderingContext2D,
  img: ImageData,
  mode: "source" | "obstacle" | "mask",
  scaleX: number,
  scaleY: number,
): void {
  const { width, height, data } = img;
  const off = document.createElement("canvas");
  off.width = width;
  off.height = height;
  const octx = off.getContext("2d");
  if (!octx) return;
  const out = octx.createImageData(width, height);
  const dst = out.data;

  const isActive = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const o = (y * width + x) * 4;
    const a = data[o + 3]! / 255;
    if (mode === "obstacle") return a > 0.5;
    if (mode === "mask") return a < 0.05;
    const lum = (0.2126 * data[o]! + 0.7152 * data[o + 1]! + 0.0722 * data[o + 2]!) / 255;
    return Math.max(a, lum * a) > 0.06;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isActive(x, y)) continue;
      const edge = !isActive(x - 1, y) || !isActive(x + 1, y) || !isActive(x, y - 1) || !isActive(x, y + 1);
      const o = (y * width + x) * 4;
      if (mode === "source") {
        dst[o] = 56;
        dst[o + 1] = 220;
        dst[o + 2] = 255;
        dst[o + 3] = edge ? 235 : 88;
      } else if (mode === "obstacle") {
        const stripe = ((x + y) & 3) === 0;
        dst[o] = 255;
        dst[o + 1] = edge ? 90 : 68;
        dst[o + 2] = edge ? 110 : 88;
        dst[o + 3] = edge ? 245 : stripe ? 155 : 95;
      } else {
        // sim.reaction の mask 外（ブロック領域）
        dst[o] = 255;
        dst[o + 1] = 104;
        dst[o + 2] = 128;
        dst[o + 3] = edge ? 235 : 64;
      }
    }
  }
  octx.putImageData(out, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, 0, 0, width * scaleX, height * scaleY);
  ctx.restore();
}

function drawSimFieldOverlay(
  ctx: CanvasRenderingContext2D,
  simType: string,
  buf: ImageData,
  displayW: number,
  displayH: number,
): void {
  const { width, height, data } = buf;
  const off = document.createElement("canvas");
  off.width = width;
  off.height = height;
  const octx = off.getContext("2d");
  if (!octx) return;
  const heat = octx.createImageData(width, height);
  const dst = heat.data;

  if (simType === "sim.fluid") {
    for (let i = 0; i < data.length; i += 4) {
      const vx = (data[i]! / 255 - 0.5) * 8;
      const vy = (data[i + 1]! / 255 - 0.5) * 8;
      const speed = Math.hypot(vx, vy);
      if (speed < 0.05) continue;
      const t = Math.min(1, speed / 2.2);
      // 速さヒートマップ（シアン → 緑黄 → マゼンタ）
      dst[i] = Math.round(40 + 215 * Math.max(0, t * 2 - 0.6));
      dst[i + 1] = Math.round(215 - 95 * Math.max(0, t - 0.5));
      dst[i + 2] = Math.round(255 * (1 - t * 0.6));
      dst[i + 3] = Math.round(40 + 115 * t);
    }
    octx.putImageData(heat, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, 0, 0, displayW, displayH);

    // 速度ベクトル矢印グリッド（12×12）
    const cols = 12;
    const rows = 12;
    const cellW = displayW / cols;
    const cellH = displayH / rows;
    const maxLen = Math.min(cellW, cellH) * 0.82;
    ctx.lineWidth = 1.4;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const sx = Math.min(width - 1, Math.floor(((gx + 0.5) / cols) * width));
        const sy = Math.min(height - 1, Math.floor(((gy + 0.5) / rows) * height));
        const o = (sy * width + sx) * 4;
        const vx = (data[o]! / 255 - 0.5) * 8;
        const vy = (data[o + 1]! / 255 - 0.5) * 8;
        const spd = Math.hypot(vx, vy);
        if (spd < 0.06) continue;
        const mag = Math.min(1, spd / 2.0);
        const len = Math.max(3, mag * maxLen);
        const nx = vx / spd;
        const ny = vy / spd;
        const x0 = (gx + 0.5) * cellW;
        const y0 = (gy + 0.5) * cellH;
        const x1 = x0 + nx * len;
        const y1 = y0 + ny * len;

        ctx.strokeStyle = mag > 0.65 ? "rgba(255, 214, 102, 0.92)" : "rgba(125, 240, 255, 0.88)";
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        const head = Math.max(2.5, len * 0.34);
        const ax = x1 - nx * head - ny * head * 0.45;
        const ay = y1 - ny * head + nx * head * 0.45;
        const bx = x1 - nx * head + ny * head * 0.45;
        const by = y1 - ny * head - nx * head * 0.45;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(x1, y1);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    }
    ctx.restore();
    return;
  }

  if (simType === "sim.wave") {
    for (let i = 0; i < data.length; i += 4) {
      const h = (data[i]! / 255 - 0.5) * 4;
      const ah = Math.abs(h);
      if (ah < 0.025) continue;
      const t = Math.min(1, ah * 1.4);
      if (h > 0) {
        // 波の山: シアン〜白
        dst[i] = Math.round(90 + 165 * t);
        dst[i + 1] = Math.round(230 + 25 * t);
        dst[i + 2] = 255;
      } else {
        // 波の谷: インディゴ〜マゼンタ
        dst[i] = Math.round(140 + 90 * t);
        dst[i + 1] = 80;
        dst[i + 2] = 255;
      }
      dst[i + 3] = Math.round(55 + 165 * t);
    }
    octx.putImageData(heat, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, displayW, displayH);
    ctx.restore();
    return;
  }

  // sim.reaction: R = u（基質）, G = v（反応物質）
  for (let i = 0; i < data.length; i += 4) {
    const u = data[i]! / 255;
    const v = data[i + 1]! / 255;
    if (v < 0.03 && u > 0.96) continue;
    const tv = Math.min(1, v * 2.2);
    const tu = Math.min(1, Math.max(0, 1 - u) * 1.6);
    dst[i] = Math.round(255 * tv + 60 * tu * (1 - tv));
    dst[i + 1] = Math.round(190 * tv + 220 * tu * (1 - tv));
    dst[i + 2] = Math.round(120 * tv + 255 * (1 - tv));
    dst[i + 3] = Math.round(50 + 175 * Math.max(tv, tu));
  }
  octx.putImageData(heat, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, 0, 0, displayW, displayH);
  ctx.restore();
}

export interface SimDebugNodeInfo {
  readonly id: string;
  readonly type: string;
  readonly disabled: boolean;
  readonly inputs: Readonly<Record<string, string | null>>;
}

export function collectSimDebugNodes(compiled: CompiledGraph | null): SimDebugNodeInfo[] {
  if (!compiled) return [];
  const out: SimDebugNodeInfo[] = [];
  for (const [id, node] of Object.entries(compiled.nodes)) {
    if (!SIM_DEBUG_NODE_TYPES.has(node.type) || node.disabled === true) continue;
    out.push({ id, type: node.type, disabled: false, inputs: node.inputs });
  }
  return out;
}

/** `sim.fluid` / `sim.wave` / `sim.reaction` の内部場・ソース・障害物マスク可視化オーバーレイ（UI 専用）。 */
export function SimDebugOverlay({
  node,
  frame,
  layer,
  displayWidth,
  displayHeight,
}: {
  node: SimDebugNodeInfo;
  frame: number;
  layer: Exclude<SimDebugLayer, "off">;
  displayWidth: number;
  displayHeight: number;
}): ReactNode {
  const { engine } = useEditor();
  const previewVersion = usePreviewVersion();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    void previewVersion;
    const canvas = canvasRef.current;
    if (!canvas || displayWidth <= 0 || displayHeight <= 0) return;
    const w = Math.max(1, Math.round(displayWidth));
    const h = Math.max(1, Math.round(displayHeight));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (node.disabled) return;

    const showField = layer === "all" || layer === "field";
    const showSource = layer === "all" || layer === "source";
    const showObstacle = layer === "all" || layer === "obstacle";

    if (showField) {
      const bufName = node.type === "sim.fluid" ? "vel" : node.type === "sim.wave" ? "curr" : "state";
      const buf = engine.simBuffer(node.id, bufName, frame);
      if (buf) drawSimFieldOverlay(ctx, node.type, buf, w, h);
    }

    if (showSource) {
      const srcPort = node.type === "sim.fluid" ? "source" : "in";
      const srcId = node.inputs[srcPort];
      if (srcId) {
        const srcImg = engine.nodeFrame(srcId, frame);
        if (srcImg) drawMaskOverlay(ctx, srcImg, "source", w / srcImg.width, h / srcImg.height);
      }
    }

    if (showObstacle) {
      const obsPort = node.type === "sim.reaction" ? "mask" : "obstacle";
      const obsId = node.inputs[obsPort];
      if (obsId) {
        const obsImg = engine.nodeFrame(obsId, frame);
        if (obsImg) {
          drawMaskOverlay(ctx, obsImg, node.type === "sim.reaction" ? "mask" : "obstacle", w / obsImg.width, h / obsImg.height);
        }
      }
    }
  }, [engine, node, frame, layer, displayWidth, displayHeight, previewVersion]);

  return (
    <canvas
      ref={canvasRef}
      className="fx-sim-debug-overlay"
      data-testid="sim-debug-overlay"
      data-sim-layer={layer}
      data-sim-node={node.id}
      aria-hidden="true"
    />
  );
}

/** プレビュー上にピン留めされた AI レビュー座標マーカー（UI 専用・.fx.json 非書き込み）。 */
export function ReviewPinsOverlay({
  pins,
  currentFrame,
  maxFrame,
  interactive = true,
  onSelectPin,
}: {
  pins: readonly AiReviewPin[];
  currentFrame: number;
  maxFrame: number;
  interactive?: boolean;
  onSelectPin: (pin: AiReviewPin) => void;
}): ReactNode {
  if (pins.length === 0) return null;
  return (
    <div className="fx-review-pins" data-testid="review-pins-overlay" aria-label="AI レビュー座標ピン">
      {pins.map((pin, idx) => {
        const outOfRange = pin.frame < 0 || pin.frame > maxFrame;
        const sameFrame = !outOfRange && pin.frame === currentFrame;
        return (
          <button
            key={pin.id}
            type="button"
            className={`fx-review-pin${outOfRange ? " is-out-of-range" : sameFrame ? " is-current" : " is-other"}${interactive ? "" : " is-passive"}`}
            data-testid={`review-pin-marker-${idx}`}
            data-pin-frame={pin.frame}
            data-pin-out-of-range={outOfRange ? "true" : undefined}
            style={{ left: `${pin.uv[0] * 100}%`, top: `${pin.uv[1] * 100}%` }}
            title={`#${idx + 1} (f${pin.frame}${outOfRange ? " 範囲外" : ""}, UV ${pin.uv[0].toFixed(3)}, ${pin.uv[1].toFixed(3)})${pin.comment ? `: ${pin.comment}` : ""}`}
            onClick={(e) => {
              if (!interactive) return;
              e.stopPropagation();
              if (!outOfRange) onSelectPin(pin);
            }}
          >
            {idx + 1}
          </button>
        );
      })}
    </div>
  );
}
