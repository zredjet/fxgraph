// プレビュー上で直接ドラッグ操作できる空間ギズモの SVG オーバーレイ。
//
// NodeDef.gizmos（中心・半径・始点終点・ベジェ制御点・床ライン）および canvas.anchor を描画し、
// ドラッグ中は preview(op) で即時反映、指を離したタイミングで edit(op) により 1 回の CST 書き込み・1 Undo で確定する。

import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { JsonValue } from "@fxgraph/core";
import { clampUv, extractGizmos, gizmoEditOp, round3, type GizmoItem, type GizmoTarget } from "../model/gizmo";
import { useSession, useUi } from "./state";

const GIZMO_COLOR = "#38e0ff";
const GIZMO_CTRL_COLOR = "#ffc65c";
const GIZMO_ANCHOR_COLOR = "#ff78b4";
const GIZMO_MUTED_COLOR = "rgba(255, 255, 255, 0.45)";

interface GizmoDragInfo {
  label: string;
  readout: string;
}

export function GizmoOverlay({
  width,
  height,
  selectedNodeId,
  includeAnchor = false,
}: {
  width: number;
  height: number;
  selectedNodeId: string | null;
  includeAnchor?: boolean;
}): ReactNode {
  const { frame, gizmos } = useUi();
  const { model, editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragInfo, setDragInfo] = useState<GizmoDragInfo | null>(null);

  if (!gizmos || width <= 0 || height <= 0) return null;
  const items = extractGizmos(model, selectedNodeId, frame, { includeAnchor });
  if (items.length === 0) return null;

  const shortSide = Math.min(width, height);
  const toX = (u: number): number => Math.round(u * width * 10) / 10;
  const toY = (v: number): number => Math.round(v * height * 10) / 10;

  const uvFromClient = (clientX: number, clientY: number): [number, number] => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return [0.5, 0.5];
    return [(clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height];
  };

  const beginDrag = (
    event: ReactPointerEvent<SVGElement>,
    target: GizmoTarget,
    label: string,
    compute: (u: number, v: number, shiftKey: boolean) => { value: JsonValue; readout: string },
    initialValue: JsonValue,
  ): void => {
    if (!editable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    let latestValue: JsonValue = initialValue;
    let moved = false;

    const initialReadout = Array.isArray(initialValue)
      ? `[${initialValue.join(", ")}]`
      : String(initialValue);
    setDragInfo({ label, readout: initialReadout });

    const onMove = (moveEvent: PointerEvent): void => {
      const [u, v] = uvFromClient(moveEvent.clientX, moveEvent.clientY);
      const next = compute(u, v, moveEvent.shiftKey);
      if (JSON.stringify(next.value) === JSON.stringify(latestValue)) return;
      latestValue = next.value;
      moved = true;
      setDragInfo({ label, readout: next.readout });
      preview(gizmoEditOp(target, next.value));
    };

    const finish = (commit: boolean): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDragInfo(null);
      if (commit && moved) {
        edit(gizmoEditOp(target, latestValue));
      } else {
        preview(null);
      }
    };

    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const pointCompute = (min = -0.5, max = 1.5) => (u: number, v: number, shiftKey: boolean): { value: JsonValue; readout: string } => {
    const snap = (x: number): number => (shiftKey ? round3(Math.round(x * 20) / 20) : clampUv(x, min, max));
    const nx = Math.max(min, Math.min(max, snap(u)));
    const ny = Math.max(min, Math.min(max, snap(v)));
    return { value: [nx, ny], readout: `[${nx.toFixed(3)}, ${ny.toFixed(3)}]` };
  };

  const renderItem = (item: GizmoItem): ReactNode => {
    if (item.kind === "anchor") {
      const cx = toX(item.point[0]);
      const cy = toY(item.point[1]);
      return (
        <g key={item.id} className="fx-gizmo-item" data-gizmo-kind="anchor">
          <line x1={cx - 10} y1={cy} x2={cx + 10} y2={cy} stroke={GIZMO_ANCHOR_COLOR} strokeWidth={1.5} />
          <line x1={cx} y1={cy - 10} x2={cx} y2={cy + 10} stroke={GIZMO_ANCHOR_COLOR} strokeWidth={1.5} />
          <circle
            cx={cx}
            cy={cy}
            r={6}
            className="fx-gizmo-handle"
            data-testid="gizmo-anchor"
            fill={GIZMO_ANCHOR_COLOR}
            fillOpacity={0.28}
            stroke={GIZMO_ANCHOR_COLOR}
            strokeWidth={1.75}
            onPointerDown={(e) => beginDrag(e, item.target, "基準点", pointCompute(0, 1), [item.point[0], item.point[1]])}
          >
            <title>基準点（ドラッグで移動、Shift で 0.05 刻み）</title>
          </circle>
        </g>
      );
    }

    if (item.kind === "point") {
      const cx = toX(item.point[0]);
      const cy = toY(item.point[1]);
      const canEdit = editable && item.editable;
      const stroke = canEdit ? GIZMO_COLOR : GIZMO_MUTED_COLOR;
      return (
        <g key={item.id} className="fx-gizmo-item" data-gizmo-kind="point">
          <circle
            cx={cx}
            cy={cy}
            r={5.5}
            className={canEdit ? "fx-gizmo-handle" : "fx-gizmo-handle fx-gizmo-handle--readonly"}
            data-testid={`gizmo-point-${item.nodeId}-${item.param}`}
            fill={canEdit ? "#ffffff" : "transparent"}
            stroke={stroke}
            strokeWidth={2}
            onPointerDown={
              canEdit ? (e) => beginDrag(e, item.target, item.label, pointCompute(), [item.point[0], item.point[1]]) : undefined
            }
          >
            <title>{canEdit ? `${item.label}（ドラッグで移動）` : `${item.label}（アニメ・式のため閲覧のみ）`}</title>
          </circle>
        </g>
      );
    }

    if (item.kind === "radius") {
      const cx = toX(item.center[0]);
      const cy = toY(item.center[1]);
      const rPx = Math.max(0, item.radius * shortSide);
      const hx = cx + rPx;
      const hy = cy;
      const canEdit = editable && item.editable;
      const stroke = canEdit ? GIZMO_COLOR : GIZMO_MUTED_COLOR;
      return (
        <g key={item.id} className="fx-gizmo-item" data-gizmo-kind="radius">
          <circle cx={cx} cy={cy} r={rPx} fill="none" stroke={stroke} strokeWidth={1.25} strokeDasharray="4 3" />
          <line x1={cx} y1={cy} x2={hx} y2={hy} stroke={stroke} strokeWidth={1} strokeOpacity={0.65} />
          <rect
            x={hx - 4.5}
            y={hy - 4.5}
            width={9}
            height={9}
            rx={2}
            className={canEdit ? "fx-gizmo-handle" : "fx-gizmo-handle fx-gizmo-handle--readonly"}
            data-testid={`gizmo-radius-${item.nodeId}-${item.param}`}
            fill={canEdit ? GIZMO_COLOR : "transparent"}
            stroke="#0e131e"
            strokeWidth={1.25}
            onPointerDown={
              canEdit
                ? (e) =>
                    beginDrag(
                      e,
                      item.target,
                      item.label,
                      (u, v, shiftKey) => {
                        const dx = (u - item.center[0]) * width;
                        const dy = (v - item.center[1]) * height;
                        const raw = shortSide > 0 ? Math.hypot(dx, dy) / shortSide : 0;
                        const snapped = shiftKey ? Math.round(raw * 20) / 20 : raw;
                        const next = round3(Math.max(item.min, Math.min(item.max, snapped)));
                        return { value: next, readout: next.toFixed(3) };
                      },
                      item.radius,
                    )
                : undefined
            }
          >
            <title>{canEdit ? `${item.label}（ドラッグで半径を変更）` : `${item.label}（アニメ・式のため閲覧のみ）`}</title>
          </rect>
        </g>
      );
    }

    if (item.kind === "line") {
      const x1 = toX(item.start[0]);
      const y1 = toY(item.start[1]);
      const x2 = toX(item.end[0]);
      const y2 = toY(item.end[1]);
      const canStart = editable && item.startEditable;
      const canEnd = editable && item.endEditable;
      return (
        <g key={item.id} className="fx-gizmo-item" data-gizmo-kind="line">
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={GIZMO_COLOR} strokeWidth={1.5} strokeDasharray="4 3" />
          <circle
            cx={x1}
            cy={y1}
            r={5.5}
            className={canStart ? "fx-gizmo-handle" : "fx-gizmo-handle fx-gizmo-handle--readonly"}
            data-testid={`gizmo-line-start-${item.nodeId}`}
            fill={canStart ? "#ffffff" : "transparent"}
            stroke={canStart ? GIZMO_COLOR : GIZMO_MUTED_COLOR}
            strokeWidth={2}
            onPointerDown={
              canStart ? (e) => beginDrag(e, item.startTarget, `${item.label} 始点`, pointCompute(), [item.start[0], item.start[1]]) : undefined
            }
          >
            <title>{canStart ? `${item.label} 始点（ドラッグで移動）` : `${item.label} 始点（閲覧のみ）`}</title>
          </circle>
          <circle
            cx={x2}
            cy={y2}
            r={5.5}
            className={canEnd ? "fx-gizmo-handle" : "fx-gizmo-handle fx-gizmo-handle--readonly"}
            data-testid={`gizmo-line-end-${item.nodeId}`}
            fill={canEnd ? GIZMO_COLOR : "transparent"}
            stroke={canEnd ? "#ffffff" : GIZMO_MUTED_COLOR}
            strokeWidth={1.75}
            onPointerDown={
              canEnd ? (e) => beginDrag(e, item.endTarget, `${item.label} 終点`, pointCompute(), [item.end[0], item.end[1]]) : undefined
            }
          >
            <title>{canEnd ? `${item.label} 終点（ドラッグで移動）` : `${item.label} 終点（閲覧のみ）`}</title>
          </circle>
        </g>
      );
    }

    if (item.kind === "bezier") {
      const [p0, p1, p2, p3] = item.points;
      const pts = [
        [toX(p0[0]), toY(p0[1])],
        [toX(p1[0]), toY(p1[1])],
        [toX(p2[0]), toY(p2[1])],
        [toX(p3[0]), toY(p3[1])],
      ] as const;
      const labels = ["始点", "制御点1", "制御点2", "終点"] as const;
      return (
        <g key={item.id} className="fx-gizmo-item" data-gizmo-kind="bezier">
          <path
            d={`M ${pts[0][0]} ${pts[0][1]} C ${pts[1][0]} ${pts[1][1]}, ${pts[2][0]} ${pts[2][1]}, ${pts[3][0]} ${pts[3][1]}`}
            fill="none"
            stroke={GIZMO_COLOR}
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
          <line x1={pts[0][0]} y1={pts[0][1]} x2={pts[1][0]} y2={pts[1][1]} stroke={GIZMO_CTRL_COLOR} strokeWidth={1} strokeOpacity={0.85} />
          <line x1={pts[3][0]} y1={pts[3][1]} x2={pts[2][0]} y2={pts[2][1]} stroke={GIZMO_CTRL_COLOR} strokeWidth={1} strokeOpacity={0.85} />
          {pts.map(([px, py], idx) => {
            const isCtrl = idx === 1 || idx === 2;
            const canEdit = editable && item.editables[idx]!;
            const color = isCtrl ? GIZMO_CTRL_COLOR : GIZMO_COLOR;
            return (
              <circle
                key={idx}
                cx={px}
                cy={py}
                r={isCtrl ? 4.5 : 5.5}
                className={canEdit ? "fx-gizmo-handle" : "fx-gizmo-handle fx-gizmo-handle--readonly"}
                data-testid={`gizmo-bezier-${item.nodeId}-${idx}`}
                fill={canEdit ? (isCtrl ? GIZMO_CTRL_COLOR : "#ffffff") : "transparent"}
                stroke={canEdit ? color : GIZMO_MUTED_COLOR}
                strokeWidth={2}
                onPointerDown={
                  canEdit
                    ? (e) => beginDrag(e, item.targets[idx]!, `${item.label} ${labels[idx]}`, pointCompute(), [item.points[idx]![0], item.points[idx]![1]])
                    : undefined
                }
              >
                <title>{canEdit ? `${item.label} ${labels[idx]}（ドラッグで移動）` : `${item.label} ${labels[idx]}（閲覧のみ）`}</title>
              </circle>
            );
          })}
        </g>
      );
    }

    // hline (e.g. particle.simulate.floorY)
    const yPx = toY(item.y);
    const canEdit = editable && item.editable;
    const stroke = canEdit ? GIZMO_CTRL_COLOR : GIZMO_MUTED_COLOR;
    return (
      <g key={item.id} className="fx-gizmo-item" data-gizmo-kind="hline">
        <line x1={0} y1={yPx} x2={width} y2={yPx} stroke={stroke} strokeWidth={1.5} strokeDasharray="5 3" />
        <rect
          x={Math.max(4, width / 2 - 14)}
          y={yPx - 4}
          width={28}
          height={8}
          rx={4}
          className={canEdit ? "fx-gizmo-handle fx-gizmo-handle--ns" : "fx-gizmo-handle fx-gizmo-handle--readonly"}
          data-testid={`gizmo-hline-${item.nodeId}-${item.param}`}
          fill={canEdit ? GIZMO_CTRL_COLOR : "transparent"}
          stroke="#0e131e"
          strokeWidth={1.25}
          onPointerDown={
            canEdit
              ? (e) =>
                  beginDrag(
                    e,
                    item.target,
                    item.label,
                    (_u, v, shiftKey) => {
                      const snapped = shiftKey ? Math.round(v * 20) / 20 : v;
                      const next = round3(Math.max(item.min, Math.min(item.max, snapped)));
                      return { value: next, readout: `y=${next.toFixed(3)}` };
                    },
                    item.y,
                  )
              : undefined
          }
        >
          <title>{canEdit ? `${item.label}（上下ドラッグで位置変更）` : `${item.label}（閲覧のみ）`}</title>
        </rect>
      </g>
    );
  };

  return (
    <>
      <svg
        ref={svgRef}
        className="fx-gizmos"
        data-testid="gizmo-overlay"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-label="空間ギズモ"
      >
        {items.map(renderItem)}
      </svg>
      {dragInfo && (
        <span className="fx-gizmo-readout fx-mono" data-testid="gizmo-readout">
          {dragInfo.label}: {dragInfo.readout}
        </span>
      )}
    </>
  );
}
