// プレビュー上で直接ドラッグ操作できる空間ギズモのモデル（設計の柱 4：NodeDef.gizmos から UI を生成）。
//
// DOM や React に依存しない純粋な計算モジュール。
// - 各ノード定義の `gizmos` 宣言から、現在フレームの座標と編集可否を計算する。
// - ドラッグ中のプレビュー / 確定時の CST 編集操作（EditOp）を生成する。

import { resolveParams, timeAt, type GizmoDef, type JsonValue, type ParamDef, type ResolvedValue } from "@fxgraph/core";
import type { EditScope } from "@fxgraph/core/edit";
import type { EditOp } from "../sync/document";
import { compiledId, editScope, type GraphModel, type NodeView } from "./graph";
import { canvasOp, nodeValueOp, paramValueOp } from "./ops";

const PARAM_REF = /^\$([a-zA-Z_][a-zA-Z0-9_]*)$/;

export type GizmoTarget =
  | { kind: "anchor" }
  | { kind: "node"; nodeId: string; param: string; label: string; scope?: EditScope }
  | { kind: "param"; paramName: string; label: string };

export type GizmoItem =
  | {
      kind: "anchor";
      id: string;
      label: string;
      point: readonly [number, number];
      editable: boolean;
      target: GizmoTarget;
    }
  | {
      kind: "point";
      id: string;
      nodeId: string;
      param: string;
      label: string;
      point: readonly [number, number];
      editable: boolean;
      target: GizmoTarget;
    }
  | {
      kind: "radius";
      id: string;
      nodeId: string;
      param: string;
      label: string;
      center: readonly [number, number];
      radius: number;
      min: number;
      max: number;
      editable: boolean;
      target: GizmoTarget;
    }
  | {
      kind: "line";
      id: string;
      nodeId: string;
      label: string;
      start: readonly [number, number];
      end: readonly [number, number];
      startEditable: boolean;
      endEditable: boolean;
      startTarget: GizmoTarget;
      endTarget: GizmoTarget;
    }
  | {
      kind: "bezier";
      id: string;
      nodeId: string;
      label: string;
      points: readonly [
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
      ];
      editables: readonly [boolean, boolean, boolean, boolean];
      targets: readonly [GizmoTarget, GizmoTarget, GizmoTarget, GizmoTarget];
    }
  | {
      kind: "hline";
      id: string;
      nodeId: string;
      param: string;
      label: string;
      y: number;
      min: number;
      max: number;
      editable: boolean;
      target: GizmoTarget;
    };

/** 小数 3 桁に丸める（ファイル差分を読みやすく保つ）。 */
export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/** ドラッグ座標から安全な UV 値（[-0.5, 1.5]）へ収める。 */
export function clampUv(v: number, min = -0.5, max = 1.5): number {
  return round3(Math.max(min, Math.min(max, v)));
}

function isVec2Literal(value: JsonValue | undefined): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number";
}

function resolveTarget(
  model: GraphModel,
  view: NodeView,
  param: string,
  expectedKind: "number" | "vec2",
  label: string,
): { editable: boolean; target: GizmoTarget } {
  const scope = editScope(model);
  const raw = view.raw[param];
  const nodeTarget: GizmoTarget = { kind: "node", nodeId: view.id, param, label, ...(scope ? { scope } : {}) };
  if (raw === undefined) {
    return { editable: true, target: nodeTarget };
  }
  if (expectedKind === "number" && typeof raw === "number") {
    return { editable: true, target: nodeTarget };
  }
  if (expectedKind === "vec2" && isVec2Literal(raw)) {
    return { editable: true, target: nodeTarget };
  }
  if (!model.scope && typeof raw === "string") {
    const match = PARAM_REF.exec(raw.trim());
    if (match) {
      const refName = match[1]!;
      const graphParam = model.params.find((p) => p.name === refName);
      if (graphParam && graphParam.type === expectedKind) {
        return {
          editable: true,
          target: { kind: "param", paramName: refName, label: graphParam.label ?? refName },
        };
      }
    }
  }
  return { editable: false, target: nodeTarget };
}

function readVec2(
  resolved: Record<string, ResolvedValue> | null,
  view: NodeView,
  param: string,
  fallback: readonly [number, number] = [0.5, 0.5],
): readonly [number, number] {
  const val = resolved?.[param];
  if (Array.isArray(val) && val.length === 2 && typeof val[0] === "number" && typeof val[1] === "number") {
    return [val[0], val[1]];
  }
  const raw = view.raw[param];
  if (isVec2Literal(raw)) return [raw[0], raw[1]];
  const def = view.def?.params[param];
  if (def && def.kind === "vec2") return [def.default[0], def.default[1]];
  return fallback;
}

function readNumber(
  resolved: Record<string, ResolvedValue> | null,
  view: NodeView,
  param: string,
  fallback = 0,
): number {
  const val = resolved?.[param];
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const raw = view.raw[param];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const def = view.def?.params[param];
  if (def && (def.kind === "number" || def.kind === "int")) return def.default;
  return fallback;
}

function boundsOf(def: ParamDef | undefined, fallbackMin: number, fallbackMax: number): { min: number; max: number } {
  if (!def || (def.kind !== "number" && def.kind !== "int")) return { min: fallbackMin, max: fallbackMax };
  const min = def.hardMin ?? def.min ?? fallbackMin;
  const max = def.hardMax ?? def.max ?? fallbackMax;
  return { min, max };
}

/**
 * グラフと選択ノード（任意）・フレームから、プレビューに重ねるギズモ一覧を生成する。
 * 編集可否（定数・$param 参照は編集可、tween/keys/式は閲覧のみ）も同時に判定する。
 */
export function extractGizmos(
  model: GraphModel,
  selectedNodeId: string | null,
  frame: number,
  options: { includeAnchor?: boolean } = {},
): GizmoItem[] {
  const items: GizmoItem[] = [];
  if (options.includeAnchor) {
    items.push({
      kind: "anchor",
      id: "canvas.anchor",
      label: "基準点",
      point: model.canvas.anchor,
      editable: true,
      target: { kind: "anchor" },
    });
  }
  if (selectedNodeId === null) return items;
  const view = model.nodes.find((n) => n.id === selectedNodeId && n.kind === "node");
  const defs: readonly GizmoDef[] | undefined = view?.def?.gizmos;
  if (!view || !defs || defs.length === 0) return items;

  let resolved: Record<string, ResolvedValue> | null = null;
  const cid = compiledId(model, view.id);
  const compiledNode = cid !== null ? model.compiled?.nodes[cid] : undefined;
  if (compiledNode && model.compiled) {
    const time = timeAt(frame, model.compiled.canvas);
    resolved = resolveParams(compiledNode, time);
  }

  defs.forEach((def, index) => {
    const baseId = `${view.id}:${def.kind}:${index}`;
    if (def.kind === "point") {
      const label = def.label ?? def.param;
      const point = readVec2(resolved, view, def.param);
      const { editable, target } = resolveTarget(model, view, def.param, "vec2", `${view.id}.${label}`);
      items.push({ kind: "point", id: baseId, nodeId: view.id, param: def.param, label, point, editable, target });
    } else if (def.kind === "radius") {
      const label = def.label ?? def.param;
      const center = def.center ? readVec2(resolved, view, def.center) : ([0.5, 0.5] as const);
      const radius = Math.max(0, readNumber(resolved, view, def.param, 0.25));
      const { min, max } = boundsOf(view.def?.params[def.param], 0, 1.5);
      const { editable, target } = resolveTarget(model, view, def.param, "number", `${view.id}.${label}`);
      items.push({ kind: "radius", id: baseId, nodeId: view.id, param: def.param, label, center, radius, min, max, editable, target });
    } else if (def.kind === "line") {
      const label = def.label ?? `${def.start}–${def.end}`;
      const start = readVec2(resolved, view, def.start, [0.2, 0.5]);
      const end = readVec2(resolved, view, def.end, [0.8, 0.5]);
      const s = resolveTarget(model, view, def.start, "vec2", `${view.id}.${def.start}`);
      const e = resolveTarget(model, view, def.end, "vec2", `${view.id}.${def.end}`);
      items.push({
        kind: "line",
        id: baseId,
        nodeId: view.id,
        label,
        start,
        end,
        startEditable: s.editable,
        endEditable: e.editable,
        startTarget: s.target,
        endTarget: e.target,
      });
    } else if (def.kind === "bezier") {
      const label = def.label ?? "曲線";
      const p0 = readVec2(resolved, view, def.start, [0.15, 0.7]);
      const p1 = readVec2(resolved, view, def.control1, [0.35, 0.2]);
      const p2 = readVec2(resolved, view, def.control2, [0.65, 0.2]);
      const p3 = readVec2(resolved, view, def.end, [0.85, 0.7]);
      const t0 = resolveTarget(model, view, def.start, "vec2", `${view.id}.${def.start}`);
      const t1 = resolveTarget(model, view, def.control1, "vec2", `${view.id}.${def.control1}`);
      const t2 = resolveTarget(model, view, def.control2, "vec2", `${view.id}.${def.control2}`);
      const t3 = resolveTarget(model, view, def.end, "vec2", `${view.id}.${def.end}`);
      items.push({
        kind: "bezier",
        id: baseId,
        nodeId: view.id,
        label,
        points: [p0, p1, p2, p3],
        editables: [t0.editable, t1.editable, t2.editable, t3.editable],
        targets: [t0.target, t1.target, t2.target, t3.target],
      });
    } else if (def.kind === "hline") {
      const label = def.label ?? def.param;
      const y = readNumber(resolved, view, def.param, 0.85);
      const { min, max } = boundsOf(view.def?.params[def.param], 0, 2);
      const { editable, target } = resolveTarget(model, view, def.param, "number", `${view.id}.${label}`);
      items.push({ kind: "hline", id: baseId, nodeId: view.id, param: def.param, label, y, min, max, editable, target });
    }
  });

  return items;
}

/** ギズモ操作の値を CST 編集操作（EditOp）へ変換する。1 ドラッグ = 1 Undo のため merge=false。 */
export function gizmoEditOp(target: GizmoTarget, value: JsonValue): EditOp {
  if (target.kind === "anchor") {
    const pt = isVec2Literal(value) ? [round3(Math.max(0, Math.min(1, value[0]))), round3(Math.max(0, Math.min(1, value[1])))] : [0.5, 0.5];
    const next = pt[0] === 0.5 && pt[1] === 0.5 ? undefined : pt;
    return canvasOp("anchor", "基準点", next, false);
  }
  if (target.kind === "param") {
    return paramValueOp(target.paramName, target.label, value, false);
  }
  return nodeValueOp(target.nodeId, target.param, target.label, value, false, target.scope);
}
