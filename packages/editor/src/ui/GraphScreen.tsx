// 「グラフ」画面（SPEC 14.1。キャンバスの「C 画面を切り替える（グラフ）」「グラフの操作」「グラフ画面：23 ノード」）。
// ノードグラフと、選んだノードのインスペクタ。グラフの右下に、小さいプレビュー。

import {
  Background,
  BackgroundVariant,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  useViewport,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { registry, type CompiledGraph, type EditorPartLibraryEntry } from "@fxgraph/core";
import { autoLayout, connectInput, partPlan, type PasteNodeInput } from "@fxgraph/core/edit";
import type { NodeProfile } from "@fxgraph/core/render";
import { Badge, Button, Icon, TextField } from "../aizome/components";
import { compiledId, editScope, issueInner, issueNode, issuePart, relatedNodeIds, scopeModel, type FlowHighlight, type GroupView, type NodeView, type PartView } from "../model/graph";
import { categoryLabel, shortSummary } from "../model/labels";
import {
  addNodeConnectedOp,
  addNodeOp,
  cleanGraphOp,
  clearLayoutOp,
  connectOp,
  createPartOp,
  dissolvePartOp,
  duplicateNodesOp,
  importPartAndAddOp,
  insertNodeOnEdgeOp,
  layoutOp,
  pasteNodesOp,
  removeGroupOp,
  removeOp,
  removePartOp,
  renameNodeOp,
  replaceNodeTypeOp,
  setGroupOp,
  spliceExistingNodeOnEdgeOp,
  toggleDisableOp,
} from "../model/ops";
import {
  alignNodePositions,
  findDroppedEdgeTarget,
  findParamConsumerNodes,
  traceUpstreamChain,
  type AlignBox,
  type AlignMode,
  type GraphEdgeRef,
} from "../model/palette";
import { PART_PREFIX, registryFor } from "../model/parts";
import {
  AnchorOverlay,
  ImageCanvas,
  Layer,
  SpeedButton,
  TransportButtons,
  frameCount,
  useBackFrameImage,
  useFrameImage,
  useLayer,
  useNodeFrameImage,
} from "./common";
import { GizmoOverlay } from "./GizmoOverlay";
import { GuideNotes, GuideOverlay, GuideToggle, useGuideView } from "./Guides";
import { Inspector } from "./Inspector";
import { nameProblem } from "./ParamForm";
import { LayerSwitch, RefOverlay, RefToggle } from "./RefOverlay";
import { SessionContext, useDoc, useEditor, usePreviewVersion, useSession, useUi, useValidSelection, type Session } from "./state";

// ノードの大きさと間隔。設計キャンバスの絵と同じ（幅 148、段の間 32、同じ段のノードの間 16）。
const NODE_WIDTH = 148;
const COLUMN_GAP = 32;
const ROW_GAP = 16;
/** ノードの高さ。見出し 47、入力 1 つにつき 18（あれば下に 6）、サムネイル 79、枠 2。 */
function nodeHeight(inputs: number): number {
  return 2 + 47 + (inputs > 0 ? inputs * 18 + 6 : 0) + 79;
}
/** 出力と、i 番目の入力の、丸の中心の高さ（ノードの上端から）。 */
const OUTPUT_Y = 24.5;
const inputY = (index: number): number => 57.5 + 18 * index;
/** 全体を見せるときに、ノードの外側に取る余白（グラフの座標）。 */
const FIT_PADDING = 12;

/**
 * ノードに出す入力。必須の入力と、つないである任意の入力（キャンバスの絵と同じ）。
 * spare が true なら、つないでいない任意の入力も、最初の 1 つだけ出す（線を引いている間。つなぐ先にするため）。
 */
function shownInputs(view: NodeView, spare = false): string[] {
  let spared = !spare;
  return Object.entries(view.def?.inputs ?? {}).flatMap(([name, input]) => {
    if (!input.optional || view.inputs[name] != null) return [name];
    if (spared) return [];
    spared = true;
    return [name];
  });
}

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
const ZOOMS = [0.5, 0.75, 1, 1.5, 2];

interface CardData extends Record<string, unknown> {
  view: NodeView;
}
interface CollapsedGroupData extends Record<string, unknown> {
  group: GroupView;
  memberCount: number;
  hasIncoming: boolean;
  hasOutgoing: boolean;
  onExpand: (groupId: string) => void;
}
type CardNode = Node<CardData, "fx">;
type CollapsedGroupNode = Node<CollapsedGroupData, "fxGroup">;
type GraphFlowNode = CardNode | CollapsedGroupNode;

const COLLAPSED_GROUP_PREFIX = "__group__:";
const PALETTE_DRAG_MIME = "application/x-fxgraph-node";

const CLIPBOARD_KEY = "fxgraph.editor.clipboard";

function writeNodeClipboard(items: readonly PasteNodeInput[]): void {
  try {
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ v: 1, items }));
  } catch {
    // ストレージが使えない環境では無視する。
  }
}

function readNodeClipboard(): PasteNodeInput[] | null {
  try {
    const raw = localStorage.getItem(CLIPBOARD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v?: unknown; items?: unknown };
    if (parsed.v !== 1 || !Array.isArray(parsed.items)) return null;
    const valid: PasteNodeInput[] = [];
    for (const item of parsed.items) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const obj = item as { id?: unknown; raw?: unknown; position?: unknown };
      if (typeof obj.id !== "string" || typeof obj.raw !== "object" || obj.raw === null || Array.isArray(obj.raw)) continue;
      const pos =
        Array.isArray(obj.position) && obj.position.length === 2 && typeof obj.position[0] === "number" && typeof obj.position[1] === "number"
          ? ([obj.position[0], obj.position[1]] as readonly [number, number])
          : undefined;
      valid.push({ id: obj.id, raw: obj.raw as PasteNodeInput["raw"], ...(pos ? { position: pos } : {}) });
    }
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

/** ノードの絵とマーク。ノードを作り直さずに渡すため、別に配る。 */
interface GraphContextValue {
  thumbnails: ReadonlyMap<string, ImageData>;
  /**
   * ノードの ID から、サムネイルに出す絵のノード（検証を通ったグラフでの ID）。
   * 部品を使っているノードは、部品の出力にするノード（展開した後の ID。SPEC 2.6）。
   * 部品の中では、中のノードは、表示対象の使用箇所で展開したノード。部品の入力は、表示対象の使用箇所で、つないであるノード（SPEC 14.5）。
   */
  outputs: ReadonlyMap<string, string>;
  /** 部品の中を見ているなら、その部品の出力にするノード。「出力」のマークを付ける。 */
  out: string | null;
  /** 部品の、GUI に出す名前。キーは、部品の名前。 */
  partLabels: ReadonlyMap<string, string>;
  /** 「変更」のマークを付けるノード。 */
  changed: ReadonlySet<string>;
  /** 「エラー」のマークを付けるノード。 */
  failed: ReadonlySet<string>;
  /** 選んでいるノードと、線でつながっている丸（`ノード ID/入力名`、出力は `ノード ID/`）。 */
  active: ReadonlySet<string>;
  /** 選択中ノードの上流・下流（データフローハイライト用）。 */
  flow: FlowHighlight;
  /** ノードが 1 つ以上選ばれているか。 */
  hasSelection: boolean;
  /** 線を引いている間の、引き始めのノード。 */
  connecting: string | null;
  /** 線を引いている間の、つなげる入力（`ノード ID/入力名`）。 */
  targets: ReadonlySet<string>;
  editable: boolean;
  /** ノードの無効化（バイパス）を切り替える。 */
  onToggleDisable: (id: string, nextDisabled: boolean) => void;
  /** プレビューを固定表示しているノード ID（null で未固定・Wave 16）。 */
  pinnedNode: string | null;
  /** プレビュー固定を切り替える（Wave 16）。 */
  onTogglePin: (id: string) => void;
  /** プロファイラ表示 ON 時の各コンパイル済みノードの描画時間。 */
  profiles: Readonly<Record<string, NodeProfile>> | null;
  /** ヒートマップ正規化用の最大描画時間（ms）。 */
  maxProfileMs: number;
  /** $param 影響ハイライト中の対象ノード集合。 */
  paramHits: ReadonlySet<string>;
  /** $param 影響ハイライトが有効か。 */
  hasParamHighlight: boolean;
}

const GraphContext = createContext<GraphContextValue | null>(null);

export function GraphScreen(): ReactNode {
  const { ui } = useEditor();
  const { openPart } = useUi();
  const session = useSession();
  // 中を開いている部品（SPEC 14.5）。開いている間は、「グラフ」画面の作りのまま、部品の中のノードを出す。
  const part = openPart ? session.model.parts.find((candidate) => candidate.name === openPart.part) : undefined;
  // 表示対象の使用箇所。開いた使用箇所のノードがなくなったら、残っている最初の使用箇所の値に替える。
  const site = !part || !openPart ? null : openPart.site !== null && part.uses.includes(openPart.site) ? openPart.site : (part.uses[0] ?? null);
  useEffect(() => {
    if (!openPart) return;
    // 開いている部品がなくなったら（外部の変更、元に戻す）、グラフに戻る。
    if (!part) ui.set({ openPart: null, selection: [] });
    else if (site !== openPart.site) ui.set({ openPart: { part: part.name, site } });
  }, [ui, openPart, part, site]);
  const scoped = useMemo<Session>(() => (part ? { ...session, model: scopeModel(session.model, part, site, session.shadow) } : session), [session, part, site]);
  return (
    <SessionContext.Provider value={scoped}>
      {/* グラフと、部品の中を行き来するたびに、作り直す（見ていた位置、選んでいるノードを、持ち越さない）。 */}
      <GraphBody key={part ? `part:${part.name}` : "graph"} />
    </SessionContext.Provider>
  );
}

function GraphBody(): ReactNode {
  const selection = useValidSelection();
  return (
    <div className="fx-main">
      <ReactFlowProvider>
        <GraphStage selection={selection} />
      </ReactFlowProvider>
      <Inspector selection={selection} />
    </div>
  );
}

/** 押したときに出すメニューの内容。menu: 操作の一覧、rename: 名前を変える、replace: 別種別へ差し替え、make: 部品にする、group: グループにまとめる。 */
type MenuMode = "menu" | "rename" | "replace" | "make" | "group";

function GraphStage({ selection }: { selection: readonly string[] }): ReactNode {
  const { ui, engine } = useEditor();
  const { frame, showMinimap, showProfiler, pipelineStrip, pinnedNode, showPalette, collapsedGroups } = useUi();
  const doc = useDoc();
  const { model, editable, edit } = useSession();
  const flow = useReactFlow<GraphFlowNode>();
  const version = usePreviewVersion();
  const stage = useRef<HTMLDivElement>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const connectFromRef = useRef<string | null>(null);
  const didConnectRef = useRef(false);
  const [highlightParam, setHighlightParam] = useState<string | null>(null);
  /** ノードのメニュー。ids が 2 つ以上なら、まとめて選んだノードのメニュー。 */
  const [menu, setMenu] = useState<{ ids: string[]; x: number; y: number; mode: MenuMode } | null>(null);
  /** 線のメニュー。mode が "insert" なら、間に挟むノードの種類を選ぶ一覧を出す。 */
  const [edgeMenu, setEdgeMenu] = useState<{ source: string; target: string; input: string; x: number; y: number; mode: "menu" | "insert" } | null>(null);
  /** 空白キャンバス右クリックメニュー（貼り付け用）。 */
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);
  /** エッジ空白ドロップ時のクイックノード追加メニュー（Wave 16）。 */
  const [dropAdd, setDropAdd] = useState<{ source: string; x: number; y: number; flowX: number; flowY: number } | null>(null);
  /** クイックノード検索ジャンプモーダル（Ctrl/Cmd+K）。 */
  const [searchOpen, setSearchOpen] = useState(false);
  /** 部品の中を見ているなら、その場所（SPEC 14.5）。編集の操作は、scope の場所を書き換える。 */
  const inside = model.scope;
  const scope = editScope(model);
  const openedPart = inside ? model.parts.find((candidate) => candidate.name === inside.part) : undefined;
  const picked = useMemo(() => new Set(selection), [selection]);
  const flowHighlight = useMemo(() => relatedNodeIds(model.nodes, selection), [model.nodes, selection]);
  const dragStart = useRef(new Map<string, { x: number; y: number }>());

  // ---- 配置 ----
  // 位置は、ファイルに書かれたもの（人間が動かしたノード）と、それ以外の自動配置。つながり方が同じ間は、作り直さない。
  const shape = JSON.stringify([model.nodes.map((node) => [node.id, shownInputs(node).length, Object.values(node.inputs)]), model.layout]);
  const positions = useMemo(() => {
    const heights = new Map(model.nodes.map((node) => [node.id, nodeHeight(shownInputs(node).length)]));
    const placed: Record<string, readonly [number, number]> = {
      ...autoLayout(
        model.nodes.filter((node) => node.kind === "node").map((node) => ({ id: node.id, inputs: Object.values(node.inputs).filter((id): id is string => id !== null) })),
        model.layout,
        { size: (id) => [NODE_WIDTH, heights.get(id) ?? nodeHeight(0)], columnGap: COLUMN_GAP, rowGap: ROW_GAP },
      ),
    };
    // 部品の入力（入力だけのノード）は、中のノードの左に、1 列に並べる（SPEC 14.5）。位置は、ファイルに書かない。
    const ports = model.nodes.filter((node) => node.kind === "input");
    if (ports.length > 0) {
      const others = Object.values(placed);
      const left = (others.length > 0 ? Math.min(...others.map((position) => position[0])) : 0) - NODE_WIDTH - COLUMN_GAP;
      let top = others.length > 0 ? Math.min(...others.map((position) => position[1])) : 0;
      for (const port of ports) {
        placed[port.id] = [left, top];
        top += nodeHeight(0) + ROW_GAP;
      }
    }
    return placed;
    // shape は、model.nodes と model.layout のうち、配置に関わる部分。
  }, [shape]);

  /** 全体が入るように、表示の位置と拡大率を決める。等倍より大きくはしない。上に寄せる（右下に、小さいプレビューがあるため）。 */
  const fit = useCallback((): void => {
    const element = stage.current;
    const ids = Object.keys(positions);
    if (!element || ids.length === 0) return;
    const inputs = new Map(model.nodes.map((node) => [node.id, shownInputs(node).length]));
    const left = Math.min(...ids.map((id) => positions[id]![0])) - FIT_PADDING;
    const top = Math.min(...ids.map((id) => positions[id]![1])) - FIT_PADDING;
    const right = Math.max(...ids.map((id) => positions[id]![0] + NODE_WIDTH)) + FIT_PADDING;
    const bottom = Math.max(...ids.map((id) => positions[id]![1] + nodeHeight(inputs.get(id) ?? 0))) + FIT_PADDING;
    const margin = 16;
    const zoom = Math.max(MIN_ZOOM, Math.min(1, (element.clientWidth - margin * 2) / (right - left), (element.clientHeight - margin * 2) / (bottom - top)));
    const x = (element.clientWidth - (right - left) * zoom) / 2 - left * zoom;
    const y = Math.min((element.clientHeight - (bottom - top) * zoom) / 2, 32) - top * zoom;
    void flow.setViewport({ x, y, zoom });
  }, [flow, positions, model.nodes]);

  // 開いたときに、全体を見せる。「調整」画面から戻ってきたときは、前に見ていた位置を出す。
  const ready = useRef(false);
  const onInit = useCallback((): void => {
    ready.current = true;
    // 部品の中は、開くたびに、全体を見せる。
    const saved = inside ? null : ui.getState().graphView;
    if (saved) void flow.setViewport(saved);
    else fit();
  }, [ui, flow, fit, inside]);
  const inPart = inside !== null;
  useEffect(
    () => () => {
      if (ready.current && !inPart) ui.set({ graphView: flow.getViewport() });
    },
    [ui, flow, inPart],
  );

  /** ノード検索から選んだノードへフォーカス＆中央寄せ。 */
  const jumpToNode = useCallback(
    (id: string): void => {
      ui.set({ selection: [id] });
      const pos = positions[id];
      if (pos) {
        const view = model.nodes.find((n) => n.id === id);
        const h = view ? nodeHeight(shownInputs(view).length) : nodeHeight(0);
        void flow.setCenter(pos[0] + NODE_WIDTH / 2, pos[1] + h / 2, { zoom: Math.max(flow.getZoom(), 0.9), duration: 150 });
      }
      setSearchOpen(false);
    },
    [ui, positions, model.nodes, flow],
  );

  const copyNodes = useCallback(
    (ids: readonly string[]): boolean => {
      const items: PasteNodeInput[] = [];
      for (const id of ids) {
        const node = model.nodes.find((n) => n.id === id);
        if (!node || node.kind !== "node" || node.isOutput) continue;
        const pos = positions[id];
        items.push({ id: node.id, raw: node.raw, ...(pos ? { position: pos } : {}) });
      }
      if (items.length === 0) return false;
      writeNodeClipboard(items);
      return true;
    },
    [model.nodes, positions],
  );

  const pasteClipboard = useCallback((): boolean => {
    if (!editable) return false;
    const items = readNodeClipboard();
    if (!items || items.length === 0) return false;
    try {
      const { op, ids } = pasteNodesOp(doc.text, items, scope);
      if (edit(op) === null) {
        ui.set({ selection: ids });
        return true;
      }
    } catch {
      // 貼り付けできない組み合わせ（存在しない部品など）は無視する。
    }
    return false;
  }, [doc.text, edit, editable, scope, ui]);

  // グラフ画面専用のキーボードショートカット（Ctrl/Cmd+K ノード検索、Ctrl/Cmd+C/V コピー/貼付、Ctrl/Cmd+D 複製、F 全体表示）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const inText = target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      const lower = event.key.toLowerCase();

      if ((event.metaKey || event.ctrlKey) && lower === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && lower === "c") {
        if (inText) return;
        const current = ui.getState().selection;
        if (current.length === 0) return;
        if (copyNodes(current)) event.preventDefault();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && lower === "v") {
        if (inText || !editable) return;
        if (pasteClipboard()) event.preventDefault();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && lower === "d") {
        if (inText || !editable) return;
        const current = ui.getState().selection.filter((id) => {
          const node = model.nodes.find((n) => n.id === id);
          return node !== undefined && node.kind === "node" && !node.isOutput;
        });
        if (current.length === 0) return;
        event.preventDefault();
        try {
          const { op, ids } = duplicateNodesOp(doc.text, current, scope);
          if (edit(op) === null) ui.set({ selection: ids });
        } catch {
          // 複製できない組み合わせは無視する。
        }
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && !inText && lower === "m") {
        if (!editable || target?.closest('[role="menu"], [role="dialog"]')) return;
        const targets = ui.getState().selection.filter((id) => {
          const node = model.nodes.find((n) => n.id === id);
          return node !== undefined && node.kind === "node" && !node.isOutput;
        });
        if (targets.length === 0) return;
        event.preventDefault();
        const allDisabled = targets.every((id) => model.nodes.find((n) => n.id === id)?.disabled === true);
        edit(toggleDisableOp(targets, !allDisabled, scope));
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && !inText && lower === "f") {
        if (target?.closest('[role="menu"], [role="dialog"]')) return;
        event.preventDefault();
        fit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [copyNodes, doc.text, edit, editable, fit, model.nodes, pasteClipboard, scope, ui]);

  // ---- グループの折りたたみ状態（UI 専用・.fx.json には書かない） ----
  const collapsedGroupSet = useMemo(() => {
    const validIds = new Set(model.groups.map((g) => g.id));
    return new Set(collapsedGroups.filter((id) => validIds.has(id)));
  }, [collapsedGroups, model.groups]);

  const toggleGroupCollapse = useCallback(
    (groupId: string): void => {
      const current = ui.getState().collapsedGroups;
      const isCollapsed = current.includes(groupId);
      if (isCollapsed) {
        ui.set({ collapsedGroups: current.filter((id) => id !== groupId) });
      } else {
        const group = model.groups.find((g) => g.id === groupId);
        const hidden = new Set(group?.nodes ?? []);
        const nextSelection = ui.getState().selection.filter((id) => !hidden.has(id));
        ui.set({
          collapsedGroups: [...current, groupId],
          ...(nextSelection.length !== ui.getState().selection.length ? { selection: nextSelection } : {}),
        });
      }
    },
    [model.groups, ui],
  );

  const collapsedSummary = useMemo(() => {
    const hiddenNodeIds = new Set<string>();
    const memberToGroupNodeId = new Map<string, string>();
    const entries: {
      nodeId: string;
      group: GroupView;
      x: number;
      y: number;
      memberCount: number;
      hasIncoming: boolean;
      hasOutgoing: boolean;
    }[] = [];
    const nodeIds = new Set(model.nodes.map((n) => n.id));
    const entryByNodeId = new Map<string, (typeof entries)[number]>();

    for (const group of model.groups) {
      if (!collapsedGroupSet.has(group.id)) continue;
      const members = group.nodes.filter((id) => nodeIds.has(id) && !hiddenNodeIds.has(id));
      if (members.length === 0) continue;
      let minX = Infinity;
      let minY = Infinity;
      for (const id of members) {
        const pos = positions[id];
        if (pos) {
          minX = Math.min(minX, pos[0]);
          minY = Math.min(minY, pos[1]);
        }
      }
      if (!Number.isFinite(minX)) minX = 0;
      if (!Number.isFinite(minY)) minY = 0;
      const nodeId = `${COLLAPSED_GROUP_PREFIX}${group.id}`;
      for (const id of members) {
        hiddenNodeIds.add(id);
        memberToGroupNodeId.set(id, nodeId);
      }
      const entry = {
        nodeId,
        group,
        x: minX,
        y: minY,
        memberCount: members.length,
        hasIncoming: false,
        hasOutgoing: false,
      };
      entries.push(entry);
      entryByNodeId.set(nodeId, entry);
    }

    if (entries.length > 0) {
      for (const view of model.nodes) {
        for (const source of Object.values(view.inputs)) {
          if (source === null || positions[source] === undefined) continue;
          const vs = memberToGroupNodeId.get(source) ?? source;
          const vt = memberToGroupNodeId.get(view.id) ?? view.id;
          if (vs === vt) continue;
          const srcEntry = entryByNodeId.get(vs);
          if (srcEntry) srcEntry.hasOutgoing = true;
          const tgtEntry = entryByNodeId.get(vt);
          if (tgtEntry) tgtEntry.hasIncoming = true;
        }
      }
    }

    return { hiddenNodeIds, memberToGroupNodeId, entries };
  }, [model.groups, model.nodes, collapsedGroupSet, positions]);

  // ---- React Flow に渡すノードと線 ----
  const derivedNodes = useMemo<GraphFlowNode[]>(() => {
    const cards: GraphFlowNode[] = model.nodes
      .filter((view) => !collapsedSummary.hiddenNodeIds.has(view.id))
      .map((view) => ({
        id: view.id,
        type: "fx" as const,
        position: { x: positions[view.id]?.[0] ?? 0, y: positions[view.id]?.[1] ?? 0 },
        data: { view },
        selected: picked.has(view.id),
        // 部品の入力（入力だけのノード）は、選べない、動かせない、消せない。部品の設定で、追加する、直す、消す（SPEC 14.5）。
        selectable: view.kind === "node",
        draggable: editable && view.kind === "node",
        deletable: editable && view.kind === "node",
      }));
    for (const item of collapsedSummary.entries) {
      cards.push({
        id: item.nodeId,
        type: "fxGroup" as const,
        position: { x: item.x, y: item.y },
        data: {
          group: item.group,
          memberCount: item.memberCount,
          hasIncoming: item.hasIncoming,
          hasOutgoing: item.hasOutgoing,
          onExpand: toggleGroupCollapse,
        },
        selected: false,
        selectable: false,
        draggable: editable,
        deletable: false,
      });
    }
    return cards;
  }, [model.nodes, positions, picked, editable, collapsedSummary, toggleGroupCollapse]);
  const isEdgeOnFlow = useCallback(
    (source: string, target: string): boolean => {
      if (picked.size === 0) return false;
      const upOrSel = (id: string): boolean => picked.has(id) || flowHighlight.upstream.has(id);
      const downOrSel = (id: string): boolean => picked.has(id) || flowHighlight.downstream.has(id);
      return (upOrSel(source) && upOrSel(target)) || (downOrSel(source) && downOrSel(target));
    },
    [picked, flowHighlight],
  );
  const derivedEdges = useMemo<Edge[]>(() => {
    const list: Edge[] = [];
    const seen = new Set<string>();
    for (const view of model.nodes) {
      for (const [input, source] of Object.entries(view.inputs)) {
        if (source === null || positions[source] === undefined) continue;
        const visSource = collapsedSummary.memberToGroupNodeId.get(source) ?? source;
        const visTarget = collapsedSummary.memberToGroupNodeId.get(view.id) ?? view.id;
        if (visSource === visTarget) continue;
        const fromCollapsed = visSource !== source;
        const toCollapsed = visTarget !== view.id;
        const touchesCollapsed = fromCollapsed || toCollapsed;
        const targetHandle = toCollapsed ? "in" : input;
        const edgeId = touchesCollapsed ? `${visSource}>${visTarget}.${targetHandle}` : `${source}>${view.id}.${input}`;
        if (seen.has(edgeId)) continue;
        seen.add(edgeId);
        list.push({
          id: edgeId,
          source: visSource,
          ...(fromCollapsed ? { sourceHandle: "out" } : {}),
          target: visTarget,
          targetHandle,
          deletable: editable && !touchesCollapsed,
          className: touchesCollapsed
            ? "fx-edge--group"
            : picked.size === 0
              ? ""
              : isEdgeOnFlow(source, view.id)
                ? "fx-edge--active"
                : "fx-edge--dimmed",
        });
      }
    }
    return list;
  }, [model.nodes, positions, picked, isEdgeOnFlow, editable, collapsedSummary]);

  // React Flow は、ドラッグ中の位置や、測った大きさ、線の選択を、渡したノードと線に追記していく。
  // ファイルから作り直すたびに、それらを引き継ぐ。
  const [nodes, setNodes] = useState<GraphFlowNode[]>(derivedNodes);
  const [edges, setEdges] = useState<Edge[]>(derivedEdges);
  useEffect(() => {
    setNodes((current) => {
      const known = new Map(current.map((node) => [node.id, node]));
      return derivedNodes.map((node) => {
        const old = known.get(node.id);
        return old?.measured ? { ...node, measured: old.measured } : node;
      });
    });
  }, [derivedNodes]);
  useEffect(() => {
    setEdges((current) => {
      const chosen = new Set(current.filter((edge) => edge.selected).map((edge) => edge.id));
      return derivedEdges.map((edge) => (chosen.has(edge.id) ? { ...edge, selected: true } : edge));
    });
  }, [derivedEdges]);
  const onNodesChange = useCallback(
    (changes: NodeChange<GraphFlowNode>[]) => {
      // どのノードを選んでいるかは、画面の状態（ui）だけが持つ。React Flow が通知してきた選択の変化は、そこへ移す。
      // React Flow の側にも持たせると、ノードを追加した直後など、2 つが食い違ったときに、互いを直し合って止まらなくなる。
      const next = new Set(ui.getState().selection);
      let changed = false;
      for (const change of changes) {
        if (change.type !== "select" || change.id.startsWith(COLLAPSED_GROUP_PREFIX)) continue;
        if (change.selected ? !next.has(change.id) : next.has(change.id)) changed = true;
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      if (changed) ui.set({ selection: [...next] });
      const rest = changes.filter((change) => change.type !== "select");
      if (rest.length > 0) setNodes((current) => applyNodeChanges(rest, current));
    },
    [ui],
  );
  const onEdgesChange = useCallback((changes: EdgeChange[]) => setEdges((current) => applyEdgeChanges(changes, current)), []);

  // ---- ノードに配るもの ----
  const thumbnails = useMemo(() => engine.thumbnails(frame), [engine, frame, version]);
  // 「変更」のマークは、グラフのノードに付ける（外部の変更の通知は、グラフのノードの ID で持っている）。
  const changed = useMemo(() => new Set(inside ? [] : doc.changedNodes), [doc.changedNodes, inside]);
  // 部品の定義の中の誤りは、その部品を使っているノードの全部に、マークを付ける。部品の中では、その中のノードに付ける。
  const failed = useMemo(() => {
    if (inside) return new Set(model.errors.map((issue) => issueInner(issue, inside.part)).filter((id): id is string => id !== null));
    const result = new Set(model.errors.map(issueNode).filter((id): id is string => id !== null));
    const broken = new Set(model.errors.map(issuePart).filter((name): name is string => name !== null));
    for (const node of model.nodes) if (node.part !== null && broken.has(node.part)) result.add(node.id);
    return result;
  }, [model.errors, model.nodes, inside]);
  // 検証を通らない間は、直前に描けたグラフの対応を使う（サムネイルも、直前に描けた絵のまま）。
  const instances = useRef<CompiledGraph["instances"]>({});
  if (model.compiled) instances.current = model.compiled.instances;
  const known = instances.current;
  const outputs = useMemo(() => {
    const result = new Map<string, string>();
    for (const view of model.nodes) {
      if (!inside) result.set(view.id, known[view.id]?.out ?? view.id);
      else if (view.kind === "input") {
        // 部品の入力。表示対象の使用箇所で、つないであるノードの絵。そのノードも部品を使っていれば、その出力。
        const source = inside.sources[view.id];
        if (source != null) result.set(view.id, known[source]?.out ?? source);
      } else if (inside.site !== null) result.set(view.id, `${inside.site}.${view.id}`);
    }
    return result;
  }, [known, model.nodes, inside]);
  const partLabels = useMemo(() => new Map(model.parts.map((part) => [part.name, part.label])), [model.parts]);
  const active = useMemo(() => {
    const result = new Set<string>();
    for (const view of model.nodes) {
      for (const [input, source] of Object.entries(view.inputs)) {
        if (source === null || !isEdgeOnFlow(source, view.id)) continue;
        result.add(`${source}/`);
        result.add(`${view.id}/${input}`);
      }
    }
    return result;
  }, [model.nodes, isEdgeOnFlow]);
  /** そのつなぎ方ができるか。循環になるつなぎ方などは、編集の操作が拒否する。 */
  const canConnect = useCallback(
    (source: string, target: string, input: string): boolean => {
      try {
        connectInput(doc.text, registryFor(doc.text), target, input, source, scope);
        return true;
      } catch {
        return false;
      }
    },
    // scope は、部品の名前で決まる。
    [doc.text, scope?.part],
  );
  const targets = useMemo(() => {
    const result = new Set<string>();
    if (connecting === null) return result;
    for (const view of model.nodes) {
      for (const input of Object.keys(view.inputs)) if (canConnect(connecting, view.id, input)) result.add(`${view.id}/${input}`);
    }
    return result;
  }, [connecting, model.nodes, canConnect]);
  const onToggleDisable = useCallback(
    (id: string, nextDisabled: boolean): void => {
      if (!editable) return;
      edit(toggleDisableOp([id], nextDisabled, scope));
    },
    [editable, edit, scope],
  );
  const profiles = useMemo(() => (showProfiler ? engine.profileFrame(frame) : null), [engine, frame, version, showProfiler]);
  const maxProfileMs = useMemo(() => {
    if (!profiles) return 0;
    let max = 0;
    for (const p of Object.values(profiles)) if (p.ms > max) max = p.ms;
    return max;
  }, [profiles]);
  const activeHighlightParam = useMemo(
    () => (highlightParam && model.params.some((p) => p.name === highlightParam) ? highlightParam : null),
    [highlightParam, model.params],
  );
  const paramHits = useMemo(
    () => (activeHighlightParam ? findParamConsumerNodes(model, activeHighlightParam) : new Set<string>()),
    [model, activeHighlightParam],
  );
  const pipelineChain = useMemo(
    () => (pipelineStrip ? traceUpstreamChain(model, selection.length === 1 ? selection[0]! : null) : []),
    [pipelineStrip, model, selection],
  );

  const onTogglePin = useCallback(
    (id: string): void => {
      ui.set({ pinnedNode: ui.getState().pinnedNode === id ? null : id });
    },
    [ui],
  );

  const context = useMemo<GraphContextValue>(
    () => ({
      thumbnails,
      outputs,
      out: openedPart?.out ?? null,
      partLabels,
      changed,
      failed,
      active,
      flow: flowHighlight,
      hasSelection: picked.size > 0,
      connecting,
      targets,
      editable,
      onToggleDisable,
      pinnedNode,
      onTogglePin,
      profiles,
      maxProfileMs,
      paramHits,
      hasParamHighlight: activeHighlightParam !== null,
    }),
    [
      thumbnails,
      outputs,
      openedPart?.out,
      partLabels,
      changed,
      failed,
      active,
      flowHighlight,
      picked.size,
      connecting,
      targets,
      editable,
      onToggleDisable,
      pinnedNode,
      onTogglePin,
      profiles,
      maxProfileMs,
      paramHits,
      activeHighlightParam,
    ],
  );

  /** ドラッグを始めたときの位置を覚える。 */
  const rememberStart = (dragged: GraphFlowNode[]): void => {
    dragStart.current = new Map(dragged.map((node) => [node.id, node.position]));
  };
  /** 動かしたノードの位置だけを、ファイルに書く。押しただけ（ほとんど動いていない）なら、書かない。単一の未接続ノードを既存エッジ上へ落としたら自動で間に挿入する。 */
  const writeMoved = (dragged: GraphFlowNode[]): void => {
    const moved: Record<string, [number, number]> = {};
    for (const node of dragged) {
      const start = dragStart.current.get(node.id);
      if (!start || Math.hypot(node.position.x - start.x, node.position.y - start.y) < 2) continue;
      if (node.type === "fxGroup") {
        const dx = node.position.x - start.x;
        const dy = node.position.y - start.y;
        for (const memberId of node.data.group.nodes) {
          const pos = positions[memberId];
          if (pos) moved[memberId] = [pos[0] + dx, pos[1] + dy];
        }
      } else {
        moved[node.id] = [node.position.x, node.position.y];
      }
    }
    const movedIds = Object.keys(moved);
    if (movedIds.length === 0) return;

    // エッジ上ドロップ自動割り込み挿入（単一の浮遊ノードのみ対象）。
    if (dragged.length === 1 && dragged[0]?.type === "fx" && movedIds.length === 1 && editable) {
      const targetId = movedIds[0]!;
      const card = dragged[0];
      const view = card.data.view;
      if (view.kind === "node" && !view.isOutput) {
        const inputNames = Object.keys(view.inputs);
        const primaryInput = inputNames.includes("in") ? "in" : inputNames[0];
        const allInputsFree = inputNames.every((k) => view.inputs[k] === null);
        const hasConsumer = model.nodes.some((n) => Object.values(n.inputs).includes(view.id));
        if (primaryInput && allInputsFree && !hasConsumer) {
          const boxes = new Map<string, AlignBox>();
          for (const n of nodes) {
            if (n.type !== "fx") continue;
            const pos = n.id === targetId ? card.position : n.position;
            boxes.set(n.id, {
              id: n.id,
              x: pos.x,
              y: pos.y,
              width: NODE_WIDTH,
              height: nodeHeight(shownInputs(n.data.view).length),
            });
          }
          const edgeRefs: GraphEdgeRef[] = derivedEdges
            .filter(
              (e): e is Edge & { targetHandle: string } =>
                typeof e.targetHandle === "string" &&
                !e.source.startsWith(COLLAPSED_GROUP_PREFIX) &&
                !e.target.startsWith(COLLAPSED_GROUP_PREFIX),
            )
            .map((e) => ({ source: e.source, target: e.target, input: e.targetHandle }));
          const hit = findDroppedEdgeTarget(boxes.get(targetId)!, edgeRefs, boxes);
          if (hit && canConnect(hit.source, targetId, primaryInput) && canConnect(targetId, hit.target, hit.input)) {
            edit(spliceExistingNodeOnEdgeOp(targetId, primaryInput, hit.source, hit.target, hit.input, moved[targetId]!, scope));
            return;
          }
        }
      }
    }
    edit(layoutOp(moved, scope));
  };

  const selectedBoxes = useMemo<AlignBox[]>(() => {
    if (!editable || picked.size < 2) return [];
    const list: AlignBox[] = [];
    for (const n of nodes) {
      if (n.type !== "fx" || !picked.has(n.id) || n.data.view.kind !== "node") continue;
      list.push({ id: n.id, x: n.position.x, y: n.position.y, width: NODE_WIDTH, height: nodeHeight(shownInputs(n.data.view).length) });
    }
    return list;
  }, [editable, nodes, picked]);

  const applyAlign = (mode: AlignMode): void => {
    const next = alignNodePositions(selectedBoxes, mode);
    if (Object.keys(next).length > 0) edit(layoutOp(next, scope));
  };

  const addNodeAtPosition = useCallback(
    (type: string, position?: readonly [number, number]): void => {
      if (!editable) return;
      const { op, id } = addNodeOp(doc.text, type, scope, position);
      if (edit(op) === null) {
        ui.set({ selection: [id] });
      }
    },
    [doc.text, edit, editable, scope, ui],
  );

  const addNodeFromPaletteClick = useCallback(
    (type: string): void => {
      const el = stage.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const center = flow.screenToFlowPosition({ x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.45 });
        addNodeAtPosition(type, [Math.round(center.x - NODE_WIDTH / 2), Math.round(center.y - 40)]);
      } else {
        addNodeAtPosition(type);
      }
    },
    [addNodeAtPosition, flow],
  );

  const onGraphDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>): void => {
      if (!editable) return;
      if (!event.dataTransfer.types.includes(PALETTE_DRAG_MIME)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    [editable],
  );

  const onGraphDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>): void => {
      if (!editable) return;
      const type = event.dataTransfer.getData(PALETTE_DRAG_MIME);
      if (!type) return;
      event.preventDefault();
      const flowPos = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      addNodeAtPosition(type, [Math.round(flowPos.x - NODE_WIDTH / 2), Math.round(flowPos.y - 40)]);
    },
    [addNodeAtPosition, editable, flow],
  );

  // メニューを開いている間に、ノードがなくなることがある（外部の変更）。残っているノードだけを相手にする。
  const menuIds = menu ? menu.ids.filter((id) => model.nodes.some((node) => node.id === id)) : [];
  const menuId = menuIds[0];
  /** メニューを出しているノードが、部品を使っていれば、その部品の名前（定義のある部品だけ）。 */
  const menuPartName = menuIds.length === 1 ? (model.nodes.find((node) => node.id === menuId)?.part ?? null) : null;
  const menuPart = menuPartName !== null && model.parts.some((candidate) => candidate.name === menuPartName) ? menuPartName : null;
  const menuHasOutput = menuIds.some((id) => model.nodes.find((node) => node.id === id)?.isOutput === true);

  return (
    <section className="fx-stage" aria-label="グラフ">
      <Toolbar count={model.nodes.filter((node) => node.kind === "node").length} onFit={fit} onSearch={() => setSearchOpen(true)} />
      {inside === null && model.params.length > 0 && (
        <div className="fx-param-strip" data-testid="graph-param-bar" role="region" aria-label="パラメータ参照ノードのハイライト">
          <span className="fx-param-strip__label">$params</span>
          <div className="fx-param-strip__list">
            {model.params.map((prm) => {
              const activeChip = activeHighlightParam === prm.name;
              const hitCount = activeChip ? paramHits.size : findParamConsumerNodes(model, prm.name).size;
              return (
                <button
                  key={prm.name}
                  type="button"
                  className={`fx-tl__pill${activeChip ? " fx-tl__pill--active" : ""}`}
                  data-testid={`param-highlight-${prm.name}`}
                  aria-pressed={activeChip}
                  title={`$${prm.name}（${prm.label}）を参照しているノード ${hitCount} 個を強調表示`}
                  onClick={() => setHighlightParam((cur) => (cur === prm.name ? null : prm.name))}
                >
                  <span className="fx-mono">${prm.name}</span>
                  <span className="fx-param-strip__count">{hitCount}</span>
                </button>
              );
            })}
          </div>
          {activeHighlightParam && (
            <button type="button" className="fx-tl__pill" onClick={() => setHighlightParam(null)}>
              解除
            </button>
          )}
        </div>
      )}
      {selectedBoxes.length >= 2 && (
        <div className="fx-align-bar" data-testid="graph-align-bar" role="toolbar" aria-label="選択ノードの整列">
          <span className="fx-align-bar__label">{selectedBoxes.length} ノード選択中</span>
          <button type="button" className="fx-tl__pill" data-testid="align-left" onClick={() => applyAlign("left")}>
            左揃え
          </button>
          <button type="button" className="fx-tl__pill" data-testid="align-centerX" onClick={() => applyAlign("centerX")}>
            横中央
          </button>
          <button type="button" className="fx-tl__pill" data-testid="align-right" onClick={() => applyAlign("right")}>
            右揃え
          </button>
          <button type="button" className="fx-tl__pill" data-testid="align-top" onClick={() => applyAlign("top")}>
            上揃え
          </button>
          <button type="button" className="fx-tl__pill" data-testid="align-centerY" onClick={() => applyAlign("centerY")}>
            縦中央
          </button>
          <button type="button" className="fx-tl__pill" data-testid="align-bottom" onClick={() => applyAlign("bottom")}>
            下揃え
          </button>
          {selectedBoxes.length >= 3 && (
            <>
              <button type="button" className="fx-tl__pill" data-testid="align-distributeH" onClick={() => applyAlign("distributeH")}>
                横均等
              </button>
              <button type="button" className="fx-tl__pill" data-testid="align-distributeV" onClick={() => applyAlign("distributeV")}>
                縦均等
              </button>
            </>
          )}
        </div>
      )}
      {inside && openedPart && (
        <div className="fx-partbar" data-testid="part-band">
          {inside.unused ? (
            <span>この部品は、どこでも使われていません。絵は、既定の値で出しています。</span>
          ) : (
            <span>
              この部品は、{openedPart.uses.length} か所で使われています。ここで変更すると、すべての使用箇所に反映されます。絵は、<span className="fx-mono">{inside.site}</span> の値で出しています。
            </span>
          )}
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" onClick={() => ui.set({ openPart: null, selection: inside.unused || inside.site === null ? [] : [inside.site] })}>
            グラフに戻る
          </Button>
        </div>
      )}
      <div className="fx-graph-shell">
        {showPalette && (
          <NodePaletteSidebar
            parts={model.parts}
            inside={inside !== null}
            editable={editable}
            onPick={addNodeFromPaletteClick}
            onClose={() => ui.set({ showPalette: false })}
          />
        )}
        <div className="fx-graph" ref={stage} onDragOver={onGraphDragOver} onDrop={onGraphDrop}>
          <GraphContext.Provider value={context}>
            <ReactFlow<GraphFlowNode>
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              minZoom={MIN_ZOOM}
              maxZoom={MAX_ZOOM}
              nodesConnectable={editable}
              edgesFocusable={editable}
              // 複数を選ぶには、Shift を押しながら囲むか、Ctrl（Mac は Cmd）を押しながら押す（React Flow の既定）。
              deleteKeyCode={editable ? ["Backspace", "Delete"] : null}
              attributionPosition="bottom-left"
              onInit={onInit}
              onNodeDragStart={(_event, _node, dragged) => rememberStart(dragged)}
              onNodeDragStop={(_event, _node, dragged) => writeMoved(dragged)}
              // まとめて選んだノードを囲む枠をつかんで、動かしたとき。
              onSelectionDragStart={(_event, dragged) => rememberStart(dragged)}
              onSelectionDragStop={(_event, dragged) => writeMoved(dragged)}
              onConnectStart={(_event, params) => {
                const src = params.handleType === "source" && params.nodeId && !params.nodeId.startsWith(COLLAPSED_GROUP_PREFIX) ? params.nodeId : null;
                connectFromRef.current = src;
                didConnectRef.current = false;
                setConnecting(src);
              }}
              onConnectEnd={(event) => {
                const src = connectFromRef.current;
                const connected = didConnectRef.current;
                connectFromRef.current = null;
                setConnecting(null);
                if (!editable || !src || connected) return;
                const el = event.target as HTMLElement | null;
                if (!el || !el.closest(".react-flow__pane") || el.closest(".react-flow__node")) return;
                const pt = "changedTouches" in event && event.changedTouches[0] ? event.changedTouches[0] : (event as MouseEvent);
                if (typeof pt.clientX !== "number" || typeof pt.clientY !== "number") return;
                const flowPos = flow.screenToFlowPosition({ x: pt.clientX, y: pt.clientY });
                setMenu(null);
                setEdgeMenu(null);
                setPaneMenu(null);
                setDropAdd({ source: src, x: pt.clientX, y: pt.clientY, flowX: Math.round(flowPos.x), flowY: Math.round(flowPos.y) });
              }}
              isValidConnection={(connection) =>
                connection.targetHandle != null &&
                !connection.source.startsWith(COLLAPSED_GROUP_PREFIX) &&
                !connection.target.startsWith(COLLAPSED_GROUP_PREFIX) &&
                canConnect(connection.source, connection.target, connection.targetHandle)
              }
              onConnect={(connection) => {
                didConnectRef.current = true;
                if (
                  connection.targetHandle != null &&
                  !connection.source.startsWith(COLLAPSED_GROUP_PREFIX) &&
                  !connection.target.startsWith(COLLAPSED_GROUP_PREFIX)
                ) {
                  edit(connectOp(connection.target, connection.targetHandle, connection.source, scope));
                }
              }}
              onDelete={({ nodes: removedNodes, edges: removedEdges }) => {
                // 選んだノードと線を、1 回の操作で消す。消すノードにつながる線は、ノードと一緒に消える。
                const gone = removedNodes.filter((node) => node.type === "fx").map((node) => node.id);
                const wires = removedEdges.flatMap((edge) =>
                  !edge.source.startsWith(COLLAPSED_GROUP_PREFIX) &&
                  !edge.target.startsWith(COLLAPSED_GROUP_PREFIX) &&
                  !gone.includes(edge.source) &&
                  !gone.includes(edge.target) &&
                  edge.targetHandle != null
                    ? [{ node: edge.target, input: edge.targetHandle }]
                    : [],
                );
                if (gone.length + wires.length > 0) edit(removeOp(gone, wires, scope));
              }}
              onNodeContextMenu={(event, node) => {
                event.preventDefault();
                event.stopPropagation();
                // 部品の入力（入力だけのノード）と折りたたみグループには、メニューを出さない。
                if (!editable || node.type !== "fx" || node.data.view.kind === "input") return;
                // まとめて選んだノードの 1 つを押したら、選んだ全部のメニュー。そうでなければ、押したノードを選ぶ。
                const current = ui.getState().selection;
                const ids = current.length > 1 && current.includes(node.id) ? [...current] : [node.id];
                if (ids.length === 1) ui.set({ selection: ids });
                setEdgeMenu(null);
                setPaneMenu(null);
                setMenu({ ids, x: event.clientX, y: event.clientY, mode: "menu" });
              }}
              onSelectionContextMenu={(event, chosen) => {
                event.preventDefault();
                event.stopPropagation();
                if (!editable) return;
                const cardIds = chosen.filter((node) => node.type === "fx").map((node) => node.id);
                if (cardIds.length === 0) return;
                setEdgeMenu(null);
                setPaneMenu(null);
                setMenu({ ids: cardIds, x: event.clientX, y: event.clientY, mode: "menu" });
              }}
              onEdgeContextMenu={(event, edge) => {
                event.preventDefault();
                event.stopPropagation();
                if (!editable || edge.targetHandle == null || edge.source.startsWith(COLLAPSED_GROUP_PREFIX) || edge.target.startsWith(COLLAPSED_GROUP_PREFIX)) return;
                setMenu(null);
                setPaneMenu(null);
                setEdgeMenu({ source: edge.source, target: edge.target, input: edge.targetHandle, x: event.clientX, y: event.clientY, mode: "menu" });
              }}
              onPaneContextMenu={(event) => {
                event.preventDefault();
                if (!editable || readNodeClipboard() === null) return;
                if ((event.target as HTMLElement | null)?.closest(".react-flow__node")) return;
                setMenu(null);
                setEdgeMenu(null);
                setPaneMenu({ x: event.clientX, y: event.clientY });
              }}
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={2} />
              {showMinimap && (
                <MiniMap
                  position="bottom-left"
                  className="fx-minimap"
                  pannable
                  zoomable
                  ariaLabel="グラフのミニマップ"
                />
              )}
              {model.groups.length > 0 && (
                <GroupFramesLayer
                  groups={model.groups}
                  collapsedGroups={collapsedGroupSet}
                  nodes={nodes.filter((n): n is CardNode => n.type === "fx")}
                  editable={editable}
                  onToggleCollapse={toggleGroupCollapse}
                  onMoveGroup={(moved) => {
                    if (Object.keys(moved).length > 0) edit(layoutOp(moved, scope));
                  }}
                  onPreviewMove={(moved) => {
                    setNodes((current) =>
                      current.map((node) => {
                        const next = moved[node.id];
                        return next ? { ...node, position: { x: next[0], y: next[1] } } : node;
                      }),
                    );
                  }}
                  onRenameGroup={(group, nextLabel) => {
                    edit(setGroupOp(group.id, { label: nextLabel, ...(group.color ? { color: group.color } : {}), nodes: group.nodes }, scope));
                  }}
                  onRemoveGroup={(group) => {
                    edit(removeGroupOp(group.id, scope));
                  }}
                />
              )}
            </ReactFlow>
          </GraphContext.Provider>
          <MiniPreview selection={selection} />
        </div>
      </div>
      {pipelineStrip && pipelineChain.length > 0 && (
        <div className="fx-pipe-strip" data-testid="pipeline-strip" role="region" aria-label="パイプライン工程帯">
          <div className="fx-pipe-strip__head">
            <span className="fx-pipe-strip__title">工程帯（上流 → 下流・{pipelineChain.length} 段階）</span>
            <span className="fx-caption">クリックで該当ノードへ選択移動</span>
            <span className="fx-grow" />
            <button type="button" className="fx-tl__pill" onClick={() => ui.set({ pipelineStrip: false })}>
              閉じる
            </button>
          </div>
          <div className="fx-pipe-strip__items">
            {pipelineChain.map((stageId, idx) => {
              const nodeView = model.nodes.find((n) => n.id === stageId);
              const thumbKey = outputs.get(stageId);
              const isPicked = picked.has(stageId);
              return (
                <div key={stageId} className="fx-pipe-strip__step">
                  {idx > 0 && (
                    <span className="fx-pipe-strip__arrow" aria-hidden="true">
                      →
                    </span>
                  )}
                  <button
                    type="button"
                    className={`fx-pipe-strip__card${isPicked ? " fx-pipe-strip__card--active" : ""}`}
                    data-testid={`pipeline-stage-${stageId}`}
                    onClick={() => ui.set({ selection: [stageId] })}
                  >
                    <div className="fx-pipe-strip__thumb">
                      <ImageCanvas image={thumbKey !== undefined ? thumbnails.get(thumbKey) : undefined} />
                    </div>
                    <span className="fx-pipe-strip__id fx-mono">{stageId}</span>
                    {nodeView && <span className="fx-pipe-strip__type">{nodeView.type}</span>}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {searchOpen && <NodeSearchModal nodes={model.nodes} onJump={jumpToNode} onClose={() => setSearchOpen(false)} />}
      {dropAdd && (
        <Layer point={dropAdd} onClose={() => setDropAdd(null)}>
          <DropAddMenu
            sourceId={dropAdd.source}
            inPart={inside !== null}
            onPick={(type, inputName) => {
              let created: string | null = null;
              const err = edit(
                addNodeConnectedOp(type, dropAdd.source, inputName, [dropAdd.flowX, dropAdd.flowY], scope, (newId) => {
                  created = newId;
                }),
              );
              if (err === null && created !== null) ui.set({ selection: [created] });
              setDropAdd(null);
            }}
            onClose={() => setDropAdd(null)}
          />
        </Layer>
      )}
      {menu && menuId !== undefined && (
        <Layer point={menu} onClose={() => setMenu(null)}>
          {menu.mode === "make" ? (
            <MakePartForm ids={menuIds} onClose={() => setMenu(null)} />
          ) : menu.mode === "group" ? (
            <MakeGroupForm ids={menuIds} onClose={() => setMenu(null)} />
          ) : menuIds.length > 1 ? (
            <div className="fx-menu" role="menu" aria-label={`選んだ ${menuIds.length} 個のノードの操作`} style={{ width: 232 }}>
              {!menuHasOutput && (
                <>
                  <button
                    type="button"
                    className="fx-menu__item"
                    role="menuitem"
                    onClick={() => {
                      const allDisabled = menuIds.every((id) => model.nodes.find((n) => n.id === id)?.disabled === true);
                      edit(toggleDisableOp(menuIds, !allDisabled, scope));
                      setMenu(null);
                    }}
                  >
                    {menuIds.every((id) => model.nodes.find((n) => n.id === id)?.disabled === true)
                      ? `選んだ ${menuIds.length} 個を有効化する`
                      : `選んだ ${menuIds.length} 個を無効化する`}
                  </button>
                  <button
                    type="button"
                    className="fx-menu__item"
                    role="menuitem"
                    onClick={() => {
                      copyNodes(menuIds);
                      setMenu(null);
                    }}
                  >
                    選んだ {menuIds.length} 個をコピー（Ctrl+C）
                  </button>
                  <button
                    type="button"
                    className="fx-menu__item"
                    role="menuitem"
                    onClick={() => {
                      try {
                        const { op, ids } = duplicateNodesOp(doc.text, menuIds, scope);
                        if (edit(op) === null) ui.set({ selection: ids });
                      } catch {
                        // 複製できない（出力ノードを含むなど）。
                      }
                      setMenu(null);
                    }}
                  >
                    選んだ {menuIds.length} 個を複製する
                  </button>
                </>
              )}
              <button type="button" className="fx-menu__item" role="menuitem" data-testid="menu-make-group" onClick={() => setMenu({ ...menu, mode: "group" })}>
                グループにまとめる
              </button>
              {/* 部品の中に、部品は置けない（SPEC 2.6）。部品にするのは、グラフのノードだけ。 */}
              {!inside && (
                <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setMenu({ ...menu, mode: "make" })}>
                  選んだ {menuIds.length} 個を、部品にする
                </button>
              )}
              <button
                type="button"
                className="fx-menu__item fx-menu__item--danger"
                role="menuitem"
                onClick={() => {
                  edit(removeOp(menuIds, [], scope));
                  setMenu(null);
                }}
              >
                選んだ {menuIds.length} 個を削除する
              </button>
            </div>
          ) : menu.mode === "replace" ? (
            <ReplaceNodeMenu
              nodeId={menuId}
              currentType={model.nodes.find((n) => n.id === menuId)?.type ?? ""}
              onPick={(targetType) => {
                if (edit(replaceNodeTypeOp(menuId, targetType, scope)) === null) {
                  ui.set({ selection: [menuId] });
                }
                setMenu(null);
              }}
              onClose={() => setMenu(null)}
            />
          ) : menu.mode === "rename" ? (
            <RenameForm
              id={menuId}
              used={model.nodes.map((node) => node.id).filter((id) => id !== menuId)}
              onCancel={() => setMenu(null)}
              onSubmit={(name) => {
                const error = name === menuId ? null : edit(renameNodeOp(menuId, name, scope));
                if (error === null) {
                  ui.set({ selection: [name] });
                  setMenu(null);
                }
                return error;
              }}
            />
          ) : (
            <div className="fx-menu" role="menu" aria-label={`${menuId} の操作`} style={{ width: 152 }}>
              {menuPart && (
                <button
                  type="button"
                  className="fx-menu__item"
                  role="menuitem"
                  onClick={() => {
                    ui.set({ openPart: { part: menuPart, site: menuId }, selection: [] });
                    setMenu(null);
                  }}
                >
                  中を開く
                </button>
              )}
              <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setMenu({ ...menu, mode: "rename" })}>
                名前を変える
              </button>
              {!menuHasOutput && !menuPart && (
                <button
                  type="button"
                  className="fx-menu__item"
                  role="menuitem"
                  data-testid="menu-replace-node"
                  onClick={() => setMenu({ ...menu, mode: "replace" })}
                >
                  別のノードに差し替え
                </button>
              )}
              {!menuHasOutput && (
                <>
                  <button
                    type="button"
                    className="fx-menu__item"
                    role="menuitem"
                    onClick={() => {
                      const isDisabled = model.nodes.find((n) => n.id === menuId)?.disabled === true;
                      edit(toggleDisableOp([menuId], !isDisabled, scope));
                      setMenu(null);
                    }}
                  >
                    {model.nodes.find((n) => n.id === menuId)?.disabled === true ? "有効化する（M）" : "無効化する（M）"}
                  </button>
                  <button
                    type="button"
                    className="fx-menu__item"
                    role="menuitem"
                    onClick={() => {
                      copyNodes([menuId]);
                      setMenu(null);
                    }}
                  >
                    コピー（Ctrl+C）
                  </button>
                  <button
                    type="button"
                    className="fx-menu__item"
                    role="menuitem"
                    onClick={() => {
                      try {
                        const { op, ids } = duplicateNodesOp(doc.text, [menuId], scope);
                        if (edit(op) === null) ui.set({ selection: ids });
                      } catch {
                        // 複製できない。
                      }
                      setMenu(null);
                    }}
                  >
                    複製する
                  </button>
                </>
              )}
              {menuPart && (
                <button
                  type="button"
                  className="fx-menu__item"
                  role="menuitem"
                  onClick={() => {
                    // 中のノードが、グラフに出る。出たノードを選ぶ。元に戻せるので、確認は出さない。
                    try {
                      const { op, ids } = dissolvePartOp(doc.text, menuId);
                      if (edit(op) === null) ui.set({ selection: ids });
                    } catch {
                      // 解けない（部品の定義に、出力がない、など）。検証の問題の一覧に出ている。
                    }
                    setMenu(null);
                  }}
                >
                  部品を解く
                </button>
              )}
              <button
                type="button"
                className="fx-menu__item fx-menu__item--danger"
                role="menuitem"
                onClick={() => {
                  // 元に戻せるので、確認は出さない。
                  edit(removeOp([menuId], [], scope));
                  setMenu(null);
                }}
              >
                削除する
              </button>
            </div>
          )}
        </Layer>
      )}
      {edgeMenu && (
        <Layer point={edgeMenu} onClose={() => setEdgeMenu(null)}>
          {edgeMenu.mode === "insert" ? (
            <Palette
              parts={model.parts}
              inside={inside !== null}
              onlyWithInput
              label="間に挟むノードを選ぶ"
              onPick={(type) => {
                try {
                  const { op, id } = insertNodeOnEdgeOp(doc.text, edgeMenu.target, edgeMenu.input, type, scope);
                  if (edit(op) === null) ui.set({ selection: [id] });
                } catch {
                  // 間に挟めない。
                }
                setEdgeMenu(null);
              }}
              onOpen={(part) => {
                ui.set({ openPart: { part: part.name, site: part.uses[0] ?? null }, selection: [] });
                setEdgeMenu(null);
              }}
              onRemove={(part) => void edit(removePartOp(part.name))}
            />
          ) : (
            <div className="fx-menu" role="menu" aria-label="線の操作" style={{ width: 184 }}>
              <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setEdgeMenu({ ...edgeMenu, mode: "insert" })}>
                間にノードを挟む…
              </button>
              <button
                type="button"
                className="fx-menu__item fx-menu__item--danger"
                role="menuitem"
                onClick={() => {
                  edit(connectOp(edgeMenu.target, edgeMenu.input, null, scope));
                  setEdgeMenu(null);
                }}
              >
                線を外す
              </button>
            </div>
          )}
        </Layer>
      )}
      {paneMenu && (
        <Layer point={paneMenu} onClose={() => setPaneMenu(null)}>
          <div className="fx-menu" role="menu" aria-label="グラフの操作" style={{ width: 176 }}>
            <button
              type="button"
              className="fx-menu__item"
              role="menuitem"
              disabled={readNodeClipboard() === null}
              onClick={() => {
                pasteClipboard();
                setPaneMenu(null);
              }}
            >
              貼り付け（Ctrl+V）
            </button>
          </div>
        </Layer>
      )}
    </section>
  );
}

// ---- ノード ----

const Card = memo(function Card({ id, data }: NodeProps<CardNode>): ReactNode {
  const context = useContext(GraphContext);
  const { view } = data;
  if (!context) return null;
  // 線を引いている間は、つないでいない任意の入力も 1 つ出す。つなげない入力（循環になる、など）なら出さない。
  const resting = shownInputs(view);
  const inputs = context.connecting === null ? resting : shownInputs(view, true).filter((input) => resting.includes(input) || context.targets.has(`${id}/${input}`));
  const error = context.failed.has(id);
  const thumbnail = context.outputs.get(id);
  const paramHit = context.hasParamHighlight && context.paramHits.has(id);
  const paramDim = context.hasParamHighlight && !paramHit;
  const flowRole = !context.hasSelection
    ? undefined
    : context.flow.upstream.has(id)
      ? "upstream"
      : context.flow.downstream.has(id)
        ? "downstream"
        : context.flow.related.has(id)
          ? "selected"
          : "dimmed";
  const flowClass = paramHit
    ? " fx-node--param-hit"
    : paramDim || flowRole === "dimmed"
      ? " fx-node--dimmed"
      : flowRole === "upstream" || flowRole === "downstream"
        ? " fx-node--flow"
        : "";
  if (view.kind === "input") {
    // 部品の入力（SPEC 14.5）。名前、「入力」、出力ポートだけ。絵は、表示対象の使用箇所で、つないである絵。
    return (
      <div className={`fx-node fx-node--input${flowClass}`} data-node={id} data-input="" {...(flowRole ? { "data-flow": flowRole } : {})}>
        <div className="fx-node__head">
          <span className="fx-node__id">{id}</span>
          <span className="fx-node__type">入力</span>
        </div>
        <div className="fx-node__thumb">
          <ImageCanvas image={thumbnail !== undefined ? context.thumbnails.get(thumbnail) : undefined} />
        </div>
        <Handle
          type="source"
          position={Position.Right}
          style={{ top: OUTPUT_Y }}
          isConnectable={context.editable}
          isConnectableEnd={false}
          className={context.connecting === id ? "fx-handle--source" : context.active.has(`${id}/`) ? "fx-handle--active" : undefined}
        />
      </div>
    );
  }
  return (
    <div
      className={`fx-node${view.part !== null ? " fx-node--part" : ""}${view.disabled ? " fx-node--disabled" : ""}${error ? " fx-node--error" : ""}${flowClass}`}
      data-node={id}
      {...(view.part !== null ? { "data-part": view.part } : {})}
      {...(view.disabled ? { "data-disabled": "true" } : {})}
      {...(flowRole ? { "data-flow": flowRole } : {})}
      {...(paramHit ? { "data-param-hit": "true" } : {})}
    >
      <div className="fx-node__head">
        <div className="fx-node__title-row">
          <span className="fx-node__id">{id}</span>
          {!view.isOutput && (
            <span className="fx-node__head-btns">
              <button
                type="button"
                className={`nodrag nopan fx-node__pin${context.pinnedNode === id ? " fx-node__pin--on" : ""}`}
                data-testid={`node-pin-${id}`}
                aria-label={context.pinnedNode === id ? `${id} のプレビュー固定を解除` : `${id} をプレビューに固定`}
                aria-pressed={context.pinnedNode === id}
                title={context.pinnedNode === id ? "プレビュー固定を解除" : "このノードの出力を小プレビューに固定"}
                onClick={(event) => {
                  event.stopPropagation();
                  context.onTogglePin(id);
                }}
              >
                {context.pinnedNode === id ? "固定" : "P"}
              </button>
              {context.editable && (
                <button
                  type="button"
                  className={`nodrag nopan fx-node__mute${view.disabled ? " fx-node__mute--on" : ""}`}
                  data-testid={`mute-btn-${id}`}
                  aria-label={view.disabled ? `${id} を有効化` : `${id} を無効化`}
                  aria-pressed={view.disabled}
                  title={view.disabled ? "有効化（M）" : "無効化 / バイパス（M）"}
                  onClick={(event) => {
                    event.stopPropagation();
                    context.onToggleDisable(id, !view.disabled);
                  }}
                >
                  {view.disabled ? "無効" : "M"}
                </button>
              )}
            </span>
          )}
        </div>
        {view.part !== null ? (
          // 部品を使っているノード（SPEC 14.5）。種類の欄に、部品の名前を出す。カードを 2 枚重ねた形にして、ふつうのノードと見分ける。
          <span className="fx-node__type" title={view.type}>
            部品 {context.partLabels.get(view.part) ?? view.part}
          </span>
        ) : (
          <span className="fx-node__type">{view.type}</span>
        )}
      </div>
      {inputs.length > 0 && (
        <div className="fx-node__inputs">
          {inputs.map((input) => (
            <span key={input} className={context.targets.has(`${id}/${input}`) ? "fx-node__input--target" : undefined}>
              {input}
            </span>
          ))}
        </div>
      )}
      <div className="fx-node__thumb">
        <ImageCanvas image={thumbnail !== undefined ? context.thumbnails.get(thumbnail) : undefined} />
      </div>
      {context.profiles && (() => {
        const prof = thumbnail !== undefined ? context.profiles[thumbnail] : undefined;
        if (!prof) return null;
        const ratio = context.maxProfileMs > 0 ? Math.min(1, prof.ms / context.maxProfileMs) : 0;
        const level = ratio >= 0.7 ? "hot" : ratio >= 0.35 ? "warm" : "cool";
        return (
          <div className={`fx-node__prof fx-node__prof--${level}`} data-testid={`prof-${id}`} title={`描画時間: ${prof.ms.toFixed(2)} ms${prof.passes > 1 ? ` (${prof.passes} pass)` : ""}`}>
            <span className="fx-node__prof-bar" style={{ width: `${Math.max(8, Math.round(ratio * 100))}%` }} />
            <span className="fx-node__prof-ms fx-mono fx-tabular">{prof.ms.toFixed(2)} ms</span>
          </div>
        );
      })()}
      {inputs.map((input, index) => (
        <Handle
          key={input}
          type="target"
          id={input}
          position={Position.Left}
          style={{ top: inputY(index) }}
          isConnectable={context.editable}
          isConnectableStart={false}
          className={context.targets.has(`${id}/${input}`) ? "fx-handle--target" : context.active.has(`${id}/${input}`) ? "fx-handle--active" : undefined}
        />
      ))}
      {!view.isOutput && (
        <Handle
          type="source"
          position={Position.Right}
          style={{ top: OUTPUT_Y }}
          isConnectable={context.editable}
          isConnectableEnd={false}
          className={context.connecting === id ? "fx-handle--source" : context.active.has(`${id}/`) ? "fx-handle--active" : undefined}
        />
      )}
      {context.out === id && (
        <span className="fx-node__out" data-testid="part-out">
          出力
        </span>
      )}
      {error ? (
        <Badge tone="danger" dot className="fx-node__badge">
          エラー
        </Badge>
      ) : view.disabled ? (
        <Badge className="fx-node__badge" data-testid="disabled-badge">
          バイパス
        </Badge>
      ) : (
        context.changed.has(id) && (
          <Badge tone="primary" className="fx-node__badge">
            変更
          </Badge>
        )
      )}
    </div>
  );
});

const CollapsedGroupCard = memo(function CollapsedGroupCard({ data }: NodeProps<CollapsedGroupNode>): ReactNode {
  const { group, memberCount, hasIncoming, hasOutgoing, onExpand } = data;
  const accent = group.color ?? GROUP_COLORS[0];
  return (
    <div
      className="fx-group-collapsed"
      data-testid={`group-collapsed-${group.id}`}
      style={{
        borderColor: accent,
        backgroundColor: `color-mix(in srgb, ${accent} 16%, var(--surface))`,
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onExpand(group.id);
      }}
    >
      {hasIncoming && (
        <Handle type="target" id="in" position={Position.Left} isConnectable={false} className="fx-handle--group" />
      )}
      <div className="fx-group-collapsed__head">
        <span className="fx-group-collapsed__dot" style={{ backgroundColor: accent }} aria-hidden="true" />
        <span className="fx-group-collapsed__label" title={group.label}>
          {group.label}
        </span>
        <button
          type="button"
          className="nodrag nopan fx-group-collapsed__expand"
          data-testid={`group-collapse-${group.id}`}
          aria-expanded={false}
          aria-label={`グループ「${group.label}」を展開`}
          title="グループを展開"
          onClick={(e) => {
            e.stopPropagation();
            onExpand(group.id);
          }}
        >
          + 展開
        </button>
      </div>
      <div className="fx-group-collapsed__meta">
        <span className="fx-mono">{memberCount} ノード</span>
        <span className="fx-caption">折りたたみ中</span>
      </div>
      {hasOutgoing && (
        <Handle type="source" id="out" position={Position.Right} isConnectable={false} className="fx-handle--group" />
      )}
    </div>
  );
});

const NODE_TYPES = { fx: Card, fxGroup: CollapsedGroupCard };

// ---- グループフレーム ----

const GROUP_COLORS = ["#4f8cff", "#3ec99a", "#f5a638", "#b374ff", "#f06595"] as const;
const GROUP_PAD_X = 16;
const GROUP_PAD_TOP = 34;
const GROUP_PAD_BOTTOM = 16;

function GroupFramesLayer({
  groups,
  collapsedGroups,
  nodes,
  editable,
  onToggleCollapse,
  onPreviewMove,
  onMoveGroup,
  onRenameGroup,
  onRemoveGroup,
}: {
  groups: readonly GroupView[];
  collapsedGroups: ReadonlySet<string>;
  nodes: readonly CardNode[];
  editable: boolean;
  onToggleCollapse: (groupId: string) => void;
  onPreviewMove: (moved: Record<string, [number, number]>) => void;
  onMoveGroup: (moved: Record<string, [number, number]>) => void;
  onRenameGroup: (group: GroupView, label: string) => void;
  onRemoveGroup: (group: GroupView) => void;
}): ReactNode {
  const { zoom } = useViewport();
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  const startGroupDrag = (event: ReactPointerEvent<HTMLDivElement>, group: GroupView): void => {
    if (!editable || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, input")) return;
    event.preventDefault();
    event.stopPropagation();

    const originPositions = new Map<string, [number, number]>();
    for (const id of group.nodes) {
      const node = byId.get(id);
      if (node && node.data.view.kind === "node") originPositions.set(id, [node.position.x, node.position.y]);
    }
    if (originPositions.size === 0) return;

    const startX = event.clientX;
    const startY = event.clientY;
    let totalDx = 0;
    let totalDy = 0;

    const shifted = (dx: number, dy: number): Record<string, [number, number]> => {
      const result: Record<string, [number, number]> = {};
      for (const [id, [ox, oy]] of originPositions) result[id] = [ox + dx, oy + dy];
      return result;
    };

    const onMove = (moveEvent: PointerEvent): void => {
      totalDx = (moveEvent.clientX - startX) / zoom;
      totalDy = (moveEvent.clientY - startY) / zoom;
      onPreviewMove(shifted(totalDx, totalDy));
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (Math.hypot(totalDx, totalDy) >= 2) {
        onMoveGroup(shifted(totalDx, totalDy));
      }
    };

    const onCancel = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      onPreviewMove(shifted(0, 0));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  return (
    <ViewportPortal>
      {groups.map((group) => {
        if (collapsedGroups.has(group.id)) return null;
        const members = group.nodes.map((id) => byId.get(id)).filter((n): n is CardNode => n !== undefined);
        if (members.length === 0) return null;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const node of members) {
          const h = nodeHeight(shownInputs(node.data.view).length);
          minX = Math.min(minX, node.position.x);
          minY = Math.min(minY, node.position.y);
          maxX = Math.max(maxX, node.position.x + NODE_WIDTH);
          maxY = Math.max(maxY, node.position.y + h);
        }
        const left = minX - GROUP_PAD_X;
        const top = minY - GROUP_PAD_TOP;
        const width = maxX - minX + GROUP_PAD_X * 2;
        const height = maxY - minY + GROUP_PAD_TOP + GROUP_PAD_BOTTOM;
        const accent = group.color ?? GROUP_COLORS[0];
        const isRenaming = renaming?.id === group.id;

        return (
          <div
            key={group.id}
            className="fx-group-frame"
            data-testid={`group-frame-${group.id}`}
            style={{
              left,
              top,
              width,
              height,
              borderColor: accent,
              backgroundColor: `color-mix(in srgb, ${accent} 10%, transparent)`,
            }}
          >
            <div
              className="fx-group-frame__head"
              style={{ color: accent }}
              onPointerDown={(e) => startGroupDrag(e, group)}
            >
              {isRenaming ? (
                <input
                  type="text"
                  className="fx-group-frame__input"
                  value={renaming.value}
                  autoFocus
                  onChange={(e) => setRenaming({ id: group.id, value: e.target.value })}
                  onBlur={() => {
                    const trimmed = renaming.value.trim();
                    if (trimmed && trimmed !== group.label) onRenameGroup(group, trimmed);
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const trimmed = renaming.value.trim();
                      if (trimmed && trimmed !== group.label) onRenameGroup(group, trimmed);
                      setRenaming(null);
                    } else if (e.key === "Escape") {
                      setRenaming(null);
                    }
                  }}
                />
              ) : (
                <span
                  className="fx-group-frame__label"
                  title="ダブルクリックで名前変更・ドラッグでグループ移動"
                  onDoubleClick={() => editable && setRenaming({ id: group.id, value: group.label })}
                >
                  {group.label}
                </span>
              )}
              <button
                type="button"
                className="fx-group-frame__collapse"
                data-testid={`group-collapse-${group.id}`}
                aria-expanded={true}
                aria-label={`グループ「${group.label}」を折りたたむ`}
                title="グループを折りたたむ（ファイルは変更しません）"
                onClick={() => onToggleCollapse(group.id)}
              >
                −
              </button>
              {editable && (
                <button
                  type="button"
                  className="fx-group-frame__remove"
                  data-testid={`group-remove-${group.id}`}
                  aria-label={`グループ「${group.label}」を解除`}
                  title="グループを解除（ノードは消えません）"
                  onClick={() => onRemoveGroup(group)}
                >
                  ×
                </button>
              )}
            </div>
          </div>
        );
      })}
    </ViewportPortal>
  );
}

/** 選んだノードをグループフレームにまとめるフォーム。 */
function MakeGroupForm({ ids, onClose }: { ids: readonly string[]; onClose: () => void }): ReactNode {
  const { model, edit } = useSession();
  const scope = editScope(model);
  const [label, setLabel] = useState("グループ");
  const [color, setColor] = useState<string>(GROUP_COLORS[0]);
  const [error, setError] = useState<string | null>(null);

  const nextId = (): string => {
    const used = new Set(model.groups.map((g) => g.id));
    let n = 1;
    while (used.has(`group_${n}`)) n++;
    return `group_${n}`;
  };

  const submit = (): void => {
    const trimmed = label.trim();
    if (!trimmed) return;
    const err = edit(setGroupOp(nextId(), { label: trimmed, color, nodes: ids }, scope));
    if (err !== null) {
      setError(err);
      return;
    }
    onClose();
  };

  return (
    <form
      className="fx-pop"
      role="dialog"
      aria-label="グループを作成"
      data-testid="make-group-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="fx-pop__title">{ids.length} 個のノードをグループ化</h3>
      <TextField
        size="sm"
        label="グループ名"
        value={label}
        onChange={(e) => {
          setLabel(e.target.value);
          setError(null);
        }}
        error={error ?? undefined}
        autoFocus
        onFocus={(e) => e.target.select()}
      />
      <div className="fx-group-colors" role="radiogroup" aria-label="枠の色">
        {GROUP_COLORS.map((hex) => (
          <button
            key={hex}
            type="button"
            className="fx-group-color"
            style={{ backgroundColor: hex }}
            aria-label={hex}
            aria-checked={color === hex}
            role="radio"
            onClick={() => setColor(hex)}
          />
        ))}
      </div>
      <div className="fx-pop__actions">
        <Button variant="ghost" size="sm" onClick={onClose}>
          キャンセル
        </Button>
        <Button variant="primary" size="sm" type="submit" data-testid="make-group-submit" disabled={label.trim() === ""}>
          作成
        </Button>
      </div>
    </form>
  );
}

// ---- グラフの上の行 ----

function Toolbar({ count, onFit, onSearch }: { count: number; onFit: () => void; onSearch: () => void }): ReactNode {
  const { ui } = useEditor();
  const { showMinimap, showProfiler, pipelineStrip, showPalette } = useUi();
  const doc = useDoc();
  const { model, editable, edit } = useSession();
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const zoomMenu = useLayer();
  const palette = useLayer();
  const inside = model.scope;
  const scope = editScope(model);
  const opened = inside ? model.parts.find((candidate) => candidate.name === inside.part) : undefined;
  const cleanableCount = useMemo(() => {
    if (inside !== null) return 0;
    const issues = model.issues.filter((i) => i.code === "W_UNREACHABLE" || i.code === "W_UNUSED_PARAM").length;
    const nodeIds = new Set(model.nodes.filter((n) => n.kind === "node").map((n) => n.id));
    const staleLayout = Object.keys(model.layout).filter((id) => !nodeIds.has(id)).length;
    const staleGroups = model.groups.filter((g) => g.nodes.some((id) => !nodeIds.has(id))).length;
    return issues + staleLayout + staleGroups;
  }, [inside, model.issues, model.nodes, model.layout, model.groups]);

  return (
    <div className="fx-head">
      {inside && opened ? (
        <>
          {/* 部品の中（SPEC 14.5）。どこを見ているかを、パンくずで出す。 */}
          <nav className="fx-crumbs" aria-label="今いる場所">
            <button type="button" className="fx-crumbs__link" onClick={() => ui.set({ openPart: null, selection: inside.unused || inside.site === null ? [] : [inside.site] })}>
              グラフ
            </button>
            <span className="fx-crumbs__sep" aria-hidden="true">
              ›
            </span>
            <h2>
              <span className="fx-mono">{inside.unused || inside.site === null ? opened.name : inside.site}</span> の中
            </h2>
          </nav>
          <span className="fx-head__count">
            部品「{opened.label}」　{count} ノード
          </span>
        </>
      ) : (
        <>
          <h2>グラフ</h2>
          <span className="fx-head__count">{count} ノード</span>
        </>
      )}
      <span className="fx-grow" />
      <Button
        variant={showPalette ? "secondary" : "ghost"}
        size="sm"
        className={showPalette ? "fx-ref-active" : undefined}
        aria-pressed={showPalette}
        data-testid="palette-toggle"
        title="左サイドバーにノードパレットを表示（クリックまたはドラッグ＆ドロップで配置）"
        onClick={() => ui.set({ showPalette: !showPalette })}
      >
        パレット
      </Button>
      <Button variant="ghost" size="sm" iconStart="search" aria-label="ノードを探す" title="ノードを探す（Ctrl/Cmd+K）" onClick={onSearch}>
        探す
      </Button>
      <Button
        variant={showMinimap ? "secondary" : "ghost"}
        size="sm"
        className={showMinimap ? "fx-ref-active" : undefined}
        aria-pressed={showMinimap}
        data-testid="minimap-toggle"
        title="グラフ全体のミニマップを表示"
        onClick={() => ui.set({ showMinimap: !showMinimap })}
      >
        ミニマップ
      </Button>
      <Button
        variant={showProfiler ? "secondary" : "ghost"}
        size="sm"
        className={showProfiler ? "fx-ref-active" : undefined}
        aria-pressed={showProfiler}
        data-testid="profiler-toggle"
        title="各ノードの WebGL 描画負荷（ms）を計測・表示"
        onClick={() => ui.set({ showProfiler: !showProfiler })}
      >
        負荷
      </Button>
      <Button
        variant={pipelineStrip ? "secondary" : "ghost"}
        size="sm"
        className={pipelineStrip ? "fx-ref-active" : undefined}
        aria-pressed={pipelineStrip}
        data-testid="graph-pipeline-toggle"
        title="選択ノードまでの上流パイプライン各段サムネイルを横並び比較"
        onClick={() => ui.set({ pipelineStrip: !pipelineStrip })}
      >
        工程帯
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={!editable}
        onClick={() => {
          edit(clearLayoutOp(scope));
          // 位置を消した後の配置で、全体を見せる。
          requestAnimationFrame(onFit);
        }}
      >
        自動配置
      </Button>
      {editable && inside === null && cleanableCount > 0 && (
        <Button
          variant="ghost"
          size="sm"
          data-testid="graph-clean-btn"
          title="未接続ノード・未使用 params・孤立 layout/groups を安全に整理"
          onClick={() => {
            if (edit(cleanGraphOp()) === null) ui.set({ selection: [] });
          }}
        >
          整理（{cleanableCount}）
        </Button>
      )}
      <span ref={zoomMenu.setAnchor}>
        <Button variant="ghost" size="sm" iconEnd="chevron-down" aria-label="グラフの拡大率" aria-haspopup="menu" aria-expanded={zoomMenu.open} onClick={() => zoomMenu.setOpen(!zoomMenu.open)}>
          {Math.round(zoom * 100)}%
        </Button>
      </span>
      {zoomMenu.open && (
        <Layer anchor={zoomMenu.anchor} align="end" onClose={() => zoomMenu.setOpen(false)}>
          <div className="fx-menu" role="menu" aria-label="グラフの拡大率">
            <button
              type="button"
              className="fx-menu__item"
              role="menuitem"
              onClick={() => {
                onFit();
                zoomMenu.setOpen(false);
              }}
            >
              全体を表示
            </button>
            {ZOOMS.map((value) => (
              <button
                key={value}
                type="button"
                className="fx-menu__item"
                role="menuitem"
                onClick={() => {
                  void flow.zoomTo(value);
                  zoomMenu.setOpen(false);
                }}
              >
                {value * 100}%
              </button>
            ))}
          </div>
        </Layer>
      )}
      <span ref={palette.setAnchor}>
        <Button variant="secondary" size="sm" iconStart="plus" aria-haspopup="dialog" aria-expanded={palette.open} disabled={!editable} onClick={() => palette.setOpen(!palette.open)}>
          ノードを追加
        </Button>
      </span>
      {palette.open && (
        <Layer anchor={palette.anchor} align="end" onClose={() => palette.setOpen(false)}>
          <Palette
            parts={model.parts}
            inside={inside !== null}
            onPick={(type) => {
              const { op, id } = addNodeOp(doc.text, type, scope);
              if (edit(op) === null) {
                ui.set({ selection: [id] });
                requestAnimationFrame(onFit);
              }
              palette.setOpen(false);
            }}
            onPickLibrary={(entry) => {
              try {
                const alreadyExists = model.parts.some((p) => p.name === entry.name);
                const { op, id } = importPartAndAddOp(doc.text, entry.sourceText, entry.name, alreadyExists);
                if (edit(op) === null) {
                  ui.set({ selection: [id] });
                  requestAnimationFrame(onFit);
                }
              } catch {
                // 取り込めない部品は無視する。
              }
              palette.setOpen(false);
            }}
            onOpen={(part) => {
              // 一覧から開いたときは、ファイルの順で、最初に使用箇所の値で、絵を出す。
              ui.set({ openPart: { part: part.name, site: part.uses[0] ?? null }, selection: [] });
              palette.setOpen(false);
            }}
            onRemove={(part) => void edit(removePartOp(part.name))}
          />
        </Layer>
      )}
    </div>
  );
}

/** 一覧の 1 行。種類と、説明。 */
interface PaletteItem {
  type: string;
  category: string;
  summary: string;
  /** 行に出す説明。部品の行では、部品のラベル。 */
  short: string;
  /** 部品の行なら、その部品。 */
  part?: PartView;
  /** 共通部品ライブラリのエントリなら、その情報。 */
  library?: EditorPartLibraryEntry;
}

/**
 * ノードの種類の一覧。検索の欄と、種類別の一覧。1 行に、種類の名前と、説明の最初の文。
 * このグラフの部品（SPEC 2.6）と、プロジェクト内の共通部品ライブラリも並べる。
 */
function Palette({
  parts,
  inside,
  onlyWithInput = false,
  label = "ノードを追加",
  onPick,
  onPickLibrary,
  onOpen,
  onRemove,
}: {
  parts: readonly PartView[];
  /** 部品の中に追加するとき。出力ノードと、部品は、出さない（部品の中には、置けない。SPEC 2.6）。 */
  inside: boolean;
  /** 線の間に挟むとき。入力を持つ非出力ノードだけを出す。 */
  onlyWithInput?: boolean;
  /** ダイアログの読み上げ名。 */
  label?: string;
  onPick: (type: string) => void;
  onPickLibrary?: (entry: EditorPartLibraryEntry) => void;
  onOpen: (part: PartView) => void;
  onRemove: (part: PartView) => void;
}): ReactNode {
  const { editable, transport } = useSession();
  const [query, setQuery] = useState("");
  const [libraryParts, setLibraryParts] = useState<readonly EditorPartLibraryEntry[]>([]);
  const hasLibraryPicker = onPickLibrary !== undefined;
  useEffect(() => {
    if (inside || !hasLibraryPicker || !transport.partsLibrary) return;
    let alive = true;
    void transport
      .partsLibrary()
      .then((res) => {
        if (alive) setLibraryParts(res.parts);
      })
      .catch(() => {
        // ライブラリ取得失敗時は表示を省略する。
      });
    return () => {
      alive = false;
    };
  }, [inside, hasLibraryPicker, transport]);

  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const items: PaletteItem[] = [...registry.values()]
      .filter((def) => (!inside && !onlyWithInput ? true : !def.type.startsWith("output.")))
      .filter((def) => !onlyWithInput || Object.keys(def.inputs).length > 0)
      .map((def) => ({ type: def.type, category: def.category, summary: def.summary, short: shortSummary(def.summary) }));
    for (const part of inside ? [] : parts) {
      if (onlyWithInput && part.inputs.length === 0) continue;
      const summary = part.comment !== "" ? `${part.label}。${part.comment}` : part.label;
      items.push({ type: `${PART_PREFIX}${part.name}`, category: "part", summary, short: part.label, part });
    }
    const existingNames = new Set(parts.map((p) => p.name));
    for (const entry of inside || !hasLibraryPicker ? [] : libraryParts) {
      if (existingNames.has(entry.name)) continue;
      if (onlyWithInput && entry.inputs.length === 0) continue;
      const summary = entry.comment ? `${entry.label}（${entry.source}）。${entry.comment}` : `${entry.label}（${entry.source}）`;
      items.push({ type: `${PART_PREFIX}${entry.name}`, category: "library", summary, short: entry.label, library: entry });
    }
    const result = new Map<string, PaletteItem[]>();
    for (const item of items) {
      const catLabel = item.category === "library" ? "共通部品ライブラリ" : categoryLabel(item.category);
      if (needle !== "" && !item.type.toLowerCase().includes(needle) && !item.summary.toLowerCase().includes(needle) && !catLabel.includes(needle)) continue;
      result.set(item.category, [...(result.get(item.category) ?? []), item]);
    }
    return [...result];
  }, [needle, parts, inside, onlyWithInput, libraryParts, hasLibraryPicker]);

  return (
    <div className="fx-palette" role="dialog" aria-label={label}>
      <TextField size="sm" icon="search" aria-label="ノードの種類を探す" placeholder="種類や説明で探す" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" spellCheck={false} />
      <div className="fx-palette__list">
        {groups.length === 0 && <p className="fx-empty">該当する種類はありません。別の言葉で探してください。</p>}
        {groups.map(([category, defs]) => {
          const heading = category === "library" ? "共通部品ライブラリ" : categoryLabel(category);
          return (
            <div key={category} role="group" aria-label={heading} style={{ display: "contents" }}>
              <div className="fx-palette__group">
                <span>{heading}</span>
                <span className="fx-mono">{category}</span>
              </div>
              {defs.map((def) => {
                const lib = def.library;
                if (lib && onPickLibrary) {
                  return (
                    <button
                      key={`lib:${lib.source}:${lib.name}`}
                      type="button"
                      className="fx-palette__item"
                      data-library="true"
                      data-testid={`lib-part-${lib.name}`}
                      title={def.summary}
                      onClick={() => onPickLibrary(lib)}
                    >
                      <span className="fx-palette__type">
                        {def.type} <span className="fx-caption">({lib.source})</span>
                      </span>
                      <span className="fx-palette__summary">{def.short}（取り込んで追加）</span>
                    </button>
                  );
                }
                const part = def.part;
                if (!part) {
                  return (
                    <button key={def.type} type="button" className="fx-palette__item" title={def.summary} onClick={() => onPick(def.type)}>
                      <span className="fx-palette__type">{def.type}</span>
                      <span className="fx-palette__summary">{def.short}</span>
                    </button>
                  );
                }
                // 部品の行（SPEC 14.5 の絵）。上に部品のラベル、下に種類の名前と、使用箇所の数。右に「中を開く」と「消す」。
                // 定義に誤りがあって読めなかった部品は、置けない（中を開いて、直す）。
                return (
                  <div key={def.type} className="fx-palette__part" data-part={part.name}>
                    <div className="fx-palette__part-row">
                      <button type="button" className="fx-palette__item fx-palette__item--part" title={def.summary} disabled={!part.def} onClick={() => onPick(def.type)}>
                        <span className="fx-palette__part-label">{def.short}</span>
                        <span className="fx-palette__part-type">
                          {def.type}　{part.uses.length} か所
                        </span>
                      </button>
                      <Button variant="ghost" size="sm" onClick={() => onOpen(part)}>
                        中を開く
                      </Button>
                      <Button variant="ghost" size="sm" disabled={!editable || part.uses.length > 0} onClick={() => onRemove(part)}>
                        消す
                      </Button>
                    </div>
                    {part.uses.length > 0 && <p className="fx-caption fx-palette__part-note">{part.uses.length} か所で使われているので、消せません。使用箇所を、先に解くか、削除してください。</p>}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 選んだノードを、部品にする（SPEC 14.5 の絵）。名前（`part.` の後ろ）とラベルを入れる。入力と出力は、選んだノードと外との線から決まる。
 * 部品にできないときは、理由を出す。
 */
function MakePartForm({ ids, onClose }: { ids: readonly string[]; onClose: () => void }): ReactNode {
  const { ui } = useEditor();
  const doc = useDoc();
  const { model, edit } = useSession();
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  const chosen = ids.join(",");
  const result = useMemo(() => {
    try {
      return { plan: partPlan(doc.text, registryFor(doc.text), chosen.split(",")), reason: "" };
    } catch (error) {
      return { plan: null, reason: error instanceof Error ? error.message : String(error) };
    }
  }, [doc.text, chosen]);

  if (result.plan === null) {
    return (
      <div className="fx-pop" role="dialog" aria-label="部品にできません">
        <h3 className="fx-pop__title">部品にできません</h3>
        <p className="fx-pop__text">{result.reason}</p>
        <div className="fx-pop__actions">
          <Button variant="secondary" size="sm" onClick={onClose}>
            閉じる
          </Button>
        </div>
      </div>
    );
  }

  const used = model.parts.map((part) => part.name);
  // 名前の欄は、空で始める。空の間は、理由を出さない。
  const problem = name === "" ? null : (nameProblem(name, used) ?? failure);
  const ready = name !== "" && nameProblem(name, used) === null;
  const submit = (): void => {
    try {
      const { op, id: node } = createPartOp(doc.text, ids, name, label.trim());
      const error = edit(op);
      if (error !== null) return setFailure(error);
      ui.set({ selection: [node] });
      onClose();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <form
      className="fx-pop"
      role="dialog"
      aria-label="部品にする"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) submit();
      }}
    >
      <h3 className="fx-pop__title">{ids.length} 個のノードを、部品にする</h3>
      <div className="az-field">
        <label className="az-field__label" htmlFor={id}>
          名前
        </label>
        <div className="fx-row fx-row--start">
          <span className="fx-mono fx-pop__prefix">part.</span>
          <TextField
            id={id}
            size="sm"
            fieldClassName="fx-mono"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setFailure(null);
            }}
            error={problem ?? undefined}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </div>
      </div>
      <TextField size="sm" label="ラベル" value={label} onChange={(event) => setLabel(event.target.value)} autoComplete="off" />
      <dl className="fx-pop__facts">
        <div>
          <dt>入力</dt>
          <dd className={result.plan.inputs.length > 0 ? "fx-mono" : undefined}>{result.plan.inputs.length > 0 ? result.plan.inputs.map((input) => input.name).join("、") : "なし"}</dd>
        </div>
        <div>
          <dt>出力</dt>
          <dd className="fx-mono">{result.plan.out}</dd>
        </div>
      </dl>
      <p className="fx-caption">入力と出力は、選んだノードと外との線から決まります。選んだ位置には、この部品を使うノードが 1 つ入ります。</p>
      <div className="fx-pop__actions">
        <Button variant="ghost" size="sm" onClick={onClose}>
          キャンセル
        </Button>
        <Button variant={ready ? "primary" : "secondary"} size="sm" type="submit" disabled={!ready}>
          部品にする
        </Button>
      </div>
    </form>
  );
}

/** ノードの名前を変える入力。使えない名前には、欄の下に理由を出す。 */
function RenameForm({ id, used, onSubmit, onCancel }: { id: string; used: readonly string[]; onSubmit: (name: string) => string | null; onCancel: () => void }): ReactNode {
  const [name, setName] = useState(id);
  const [failure, setFailure] = useState<string | null>(null);
  const problem = nameProblem(name, used) ?? failure;
  return (
    <form
      className="fx-pop"
      onSubmit={(event) => {
        event.preventDefault();
        if (nameProblem(name, used) === null) setFailure(onSubmit(name));
      }}
    >
      <TextField
        size="sm"
        fieldClassName="fx-mono"
        label="ノードの名前"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setFailure(null);
        }}
        description="小文字で始まる半角の英数字と _ が使えます。つないでいる箇所も、一緒に変わります。"
        error={problem ?? undefined}
        autoComplete="off"
        spellCheck={false}
        // 開いたら、すぐに打ち直せるように、名前の全体を選んでおく。
        autoFocus
        onFocus={(event) => event.target.select()}
      />
      <div className="fx-pop__actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          キャンセル
        </Button>
        <Button variant={problem === null ? "primary" : "secondary"} size="sm" type="submit" disabled={problem !== null}>
          変更
        </Button>
      </div>
    </form>
  );
}

// ---- 小さいプレビュー ----

/** 小さいプレビューの、プレビューの表示領域の大きさ（px）。 */
const MINI_SIZE = 192;

function MiniPreview({ selection }: { selection: readonly string[] }): ReactNode {
  const { ui, engine } = useEditor();
  const doc = useDoc();
  const { frame, layerView, soloPreview, pinnedNode, compareBefore, gizmos } = useUi();
  const { model } = useSession();
  usePreviewVersion();
  const info = engine.info;
  const resolveNodeCompiled = (view: NodeView | undefined): string | null =>
    view
      ? !model.scope && view.part !== null
        ? (model.compiled?.instances[view.id]?.out ?? null)
        : compiledId(model, view.id)
      : null;
  // ピン留め中のノードがあれば選択に関わらずそのノードの出力を固定表示する（Wave 16）。
  const pinnedView = pinnedNode !== null ? model.nodes.find((node) => node.id === pinnedNode && node.kind === "node" && !node.isOutput) : undefined;
  const pinnedCompiledId = resolveNodeCompiled(pinnedView);
  const pinnedActive = pinnedView !== undefined && pinnedCompiledId !== null;
  // 選択ノードのソロプレビュー。出力ノード以外を 1 つ選んでいるときに、そのノードだけの出力をフル解像度で確認できる。
  const soloView = selection.length === 1 ? model.nodes.find((node) => node.id === selection[0] && node.kind === "node" && !node.isOutput) : undefined;
  const soloCompiledId = resolveNodeCompiled(soloView);
  const soloActive = pinnedActive || (soloPreview && soloCompiledId !== null);
  const shownSoloView = pinnedActive ? pinnedView : soloView;
  const shownSoloCompiledId = pinnedActive ? pinnedCompiledId : soloCompiledId;
  const image = useFrameImage(frame);
  const backImage = useBackFrameImage(frame);
  const soloImage = useNodeFrameImage(soloActive ? shownSoloCompiledId : null, frame);
  // 粒の補助線（SPEC 14.4）。粒のノードを 1 つだけ選んでいる間は、そのノードの補助線だけを出す。
  // 部品の中では、選んだノードを、表示対象の使用箇所で展開したノードに読み替える（SPEC 14.5）。
  const guides = useGuideView(selection.length === 1 ? compiledId(model, selection[0]!) : null);
  // 絵は、縦横の比を保って、192px の中に収める。補助線は、絵と同じ大きさで重ねる。
  const fit = info ? Math.min(MINI_SIZE / info.width, MINI_SIZE / info.height) : 1;
  const shown = info ? { width: info.width * fit, height: info.height * fit } : { width: MINI_SIZE, height: MINI_SIZE };
  return (
    <div className="fx-mini">
      <div className="fx-mini__head">
        <h2>プレビュー</h2>
        <span className="fx-head__count" data-testid="frame-count">
          {frameCount(frame, info?.frames ?? 1)}
        </span>
        <span className="fx-grow" />
        <RefToggle />
      </div>
      <div className="fx-mini__view">
        {info && (
          <div className="fx-mini__frame" style={shown}>
            {soloActive ? (
              <ImageCanvas image={soloImage} className="fx-mini__front" label={`${shownSoloView!.id} の出力（${frame + 1} フレーム目）`} />
            ) : (
              <>
                {info.hasBack && layerView !== "front" && <ImageCanvas image={backImage} className="fx-mini__back" />}
                <RefOverlay canvasWidth={info.width} canvasHeight={info.height} />
                {(!info.hasBack || layerView !== "back") && (
                  <ImageCanvas image={image} className="fx-mini__front" label={`${model.description || "プレビュー"}の ${frame + 1} フレーム目`} />
                )}
              </>
            )}
            <AnchorOverlay anchor={info.anchor} />
            <GuideOverlay view={guides} width={shown.width} height={shown.height} />
            <GizmoOverlay width={shown.width} height={shown.height} selectedNodeId={selection.length === 1 ? selection[0]! : null} />
          </div>
        )}
      </div>
      <div className="fx-mini__buttons">
        <TransportButtons />
        <SpeedButton />
        <div className="fx-mini__toggles">
          <Button
            variant={gizmos ? "secondary" : "ghost"}
            size="sm"
            className={gizmos ? "fx-ref-active" : undefined}
            aria-label="空間ギズモ"
            aria-pressed={gizmos}
            data-testid="mini-gizmo-toggle"
            title="選択中ノードの座標・半径・曲線を直接ドラッグ操作"
            onClick={() => ui.set({ gizmos: !gizmos })}
          >
            ギズモ
          </Button>
          <GuideToggle view={guides} />
        </div>
      </div>
      {(pinnedActive || (soloView && soloCompiledId !== null)) && (
        <div className="fx-mini__solo">
          <div className="fx-segment fx-segment--compact" role="group" aria-label="プレビュー対象">
            <button type="button" aria-pressed={!soloActive} onClick={() => ui.set({ soloPreview: false, pinnedNode: null })}>
              最終
            </button>
            <button type="button" aria-pressed={soloActive && !pinnedActive} onClick={() => ui.set({ soloPreview: true, pinnedNode: null })}>
              選択
            </button>
          </div>
          <button
            type="button"
            className={`fx-mini__pin-btn${pinnedActive ? " fx-mini__pin-btn--on" : ""}`}
            data-testid="mini-pin-toggle"
            aria-pressed={pinnedActive}
            title={pinnedActive ? "プレビュー固定を解除" : "このノードを小プレビューに固定（上流を編集しながら結果を確認）"}
            onClick={() => {
              if (pinnedActive) ui.set({ pinnedNode: null });
              else if (soloView) ui.set({ pinnedNode: soloView.id });
            }}
          >
            {pinnedActive ? "解除" : "固定"}
          </button>
          <span
            className="fx-mini__solo-name"
            data-testid="solo-label"
            title={pinnedActive ? `${pinnedView!.id} を固定表示中` : soloActive ? `${shownSoloView!.id} の出力を表示中` : undefined}
          >
            {pinnedActive ? `📌 ${pinnedView!.id}` : soloActive ? `${shownSoloView!.id} の出力` : "最終出力"}
          </span>
        </div>
      )}
      {!soloActive && info?.hasBack && (
        <div className="fx-mini__layers">
          <LayerSwitch hasBack />
        </div>
      )}
      {guides.on && guides.sets.length > 0 && (
        <div className="fx-mini__guides">
          <GuideNotes view={guides} />
        </div>
      )}
      {compareBefore && doc.beforeExternalText !== null && (
        <div className="fx-mini__compare">
          <span className="fx-caption">外部変更前を表示中</span>
          <Button variant="ghost" size="sm" onClick={() => ui.set({ compareBefore: false })}>
            戻す
          </Button>
        </div>
      )}
      {info !== null && model.compiled === null && (
        <p className="fx-caption fx-mini__note">
          <Icon name="info" size={16} /> 検証を通るまで、直前に描けた絵を表示します。
        </p>
      )}
    </div>
  );
}

/** グラフ内のノードを ID・種類・コメントで検索して即ジャンプするモーダル（Ctrl/Cmd+K）。 */
function NodeSearchModal({ nodes, onJump, onClose }: { nodes: readonly NodeView[]; onJump: (id: string) => void; onClose: () => void }): ReactNode {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = nodes.filter((node) => node.kind === "node");
    if (!q) return list;
    return list.filter((node) => {
      const comment = typeof node.raw.comment === "string" ? node.raw.comment : "";
      const summary = node.def?.summary ?? "";
      return `${node.id} ${node.type} ${comment} ${summary}`.toLowerCase().includes(q);
    });
  }, [nodes, query]);

  const clampedActive = Math.min(active, Math.max(0, candidates.length - 1));

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="fx-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="fx-modal fx-search-modal" role="dialog" aria-label="ノードを探す" data-testid="node-search">
        <div className="fx-search-modal__input">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            type="text"
            placeholder="ノード ID・種類・コメントで検索…"
            aria-label="ノードを検索"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((i) => Math.min(candidates.length - 1, i + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (event.key === "Enter" && candidates[clampedActive]) {
                event.preventDefault();
                onJump(candidates[clampedActive]!.id);
              }
            }}
          />
          <span className="fx-kbd">Esc</span>
        </div>
        <div className="fx-search-modal__list" role="listbox" aria-label="見つかったノード">
          {candidates.length === 0 ? (
            <p className="fx-caption fx-search-modal__empty">一致するノードがありません。</p>
          ) : (
            candidates.map((node, index) => {
              const comment = typeof node.raw.comment === "string" ? node.raw.comment : "";
              return (
                <button
                  key={node.id}
                  type="button"
                  role="option"
                  aria-selected={index === clampedActive}
                  className={`fx-search-modal__item${index === clampedActive ? " fx-search-modal__item--active" : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => onJump(node.id)}
                >
                  <span className="fx-mono fx-search-modal__id">{node.id}</span>
                  <span className="fx-mono fx-search-modal__type">{node.type}</span>
                  {comment && <span className="fx-search-modal__comment">{comment}</span>}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

/** エッジ空白ドロップ時に開く、入力付きノード検索＆自動接続メニュー（Wave 16）。 */
function DropAddMenu({
  sourceId,
  inPart,
  onPick,
  onClose,
}: {
  sourceId: string;
  inPart: boolean;
  onPick: (type: string, inputName: string) => void;
  onClose: () => void;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: { type: string; input: string; cat: string; summary: string }[] = [];
    for (const def of registry.values()) {
      if (inPart && def.type.startsWith("output.")) continue;
      const inputKeys = Object.keys(def.inputs);
      if (inputKeys.length === 0) continue;
      const primary = inputKeys.includes("in") ? "in" : inputKeys[0]!;
      const cat = categoryLabel(def.type);
      const summary = shortSummary(def.summary);
      if (q === "" || def.type.toLowerCase().includes(q) || cat.toLowerCase().includes(q) || summary.toLowerCase().includes(q)) {
        list.push({ type: def.type, input: primary, cat, summary });
      }
    }
    return list;
  }, [query, inPart]);

  const clamped = Math.min(active, Math.max(0, candidates.length - 1));

  return (
    <div className="fx-pop fx-drop-add" role="dialog" aria-label="ノードを追加して接続" data-testid="drop-add-menu">
      <div className="fx-drop-add__head">
        <span className="fx-mono">{sourceId} → 接続して追加</span>
        <span className="fx-kbd">Esc</span>
      </div>
      <input
        ref={inputRef}
        type="search"
        className="fx-drop-add__input"
        data-testid="drop-add-search"
        placeholder="filter.glow / color.ramp などを検索…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(candidates.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter" && candidates[clamped]) {
            e.preventDefault();
            onPick(candidates[clamped]!.type, candidates[clamped]!.input);
          }
        }}
      />
      <div className="fx-drop-add__list" role="listbox" aria-label="接続先ノード候補">
        {candidates.length === 0 ? (
          <p className="fx-caption">一致するノードがありません。</p>
        ) : (
          candidates.slice(0, 40).map((item, idx) => (
            <button
              key={item.type}
              type="button"
              role="option"
              aria-selected={idx === clamped}
              className={`fx-drop-add__item${idx === clamped ? " fx-drop-add__item--active" : ""}`}
              data-testid={`drop-add-item-${item.type}`}
              title={item.summary}
              onMouseEnter={() => setActive(idx)}
              onClick={() => onPick(item.type, item.input)}
            >
              <span className="fx-mono">{item.type}</span>
              <span className="fx-drop-add__cat">{item.cat}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** 右クリックから開く「別のノードに差し替え」検索メニュー（Wave 17）。同カテゴリ候補を先頭に並べる。 */
function ReplaceNodeMenu({
  nodeId,
  currentType,
  onPick,
  onClose,
}: {
  nodeId: string;
  currentType: string;
  onPick: (type: string) => void;
  onClose: () => void;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const curCatPrefix = currentType.includes(".") ? `${currentType.split(".")[0]!}.` : "";

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: { type: string; cat: string; summary: string; sameCat: boolean }[] = [];
    for (const def of registry.values()) {
      if (def.type.startsWith("output.") || def.type === currentType) continue;
      const cat = categoryLabel(def.type);
      const summary = shortSummary(def.summary);
      if (q === "" || def.type.toLowerCase().includes(q) || cat.toLowerCase().includes(q) || summary.toLowerCase().includes(q)) {
        list.push({ type: def.type, cat, summary, sameCat: curCatPrefix !== "" && def.type.startsWith(curCatPrefix) });
      }
    }
    list.sort((a, b) => Number(b.sameCat) - Number(a.sameCat));
    return list;
  }, [query, currentType, curCatPrefix]);

  const clamped = Math.min(active, Math.max(0, candidates.length - 1));

  return (
    <div className="fx-pop fx-drop-add fx-replace-node" role="dialog" aria-label="別のノードに差し替え" data-testid="replace-node-menu">
      <div className="fx-drop-add__head">
        <span className="fx-mono">{nodeId} を差し替え</span>
        <span className="fx-kbd">Esc</span>
      </div>
      <input
        ref={inputRef}
        type="search"
        className="fx-drop-add__input"
        data-testid="replace-node-search"
        placeholder="差し替え先のノード種類を検索…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(candidates.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter" && candidates[clamped]) {
            e.preventDefault();
            onPick(candidates[clamped]!.type);
          }
        }}
      />
      <div className="fx-drop-add__list" role="listbox" aria-label="差し替え先ノード候補">
        {candidates.length === 0 ? (
          <p className="fx-caption">一致するノードがありません。</p>
        ) : (
          candidates.slice(0, 40).map((item, idx) => (
            <button
              key={item.type}
              type="button"
              role="option"
              aria-selected={idx === clamped}
              className={`fx-drop-add__item${idx === clamped ? " fx-drop-add__item--active" : ""}`}
              data-testid={`replace-node-item-${item.type}`}
              title={item.summary}
              onMouseEnter={() => setActive(idx)}
              onClick={() => onPick(item.type)}
            >
              <span className="fx-mono">{item.type}</span>
              <span className="fx-drop-add__cat">{item.sameCat ? `★ ${item.cat}` : item.cat}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** グラフ画面左側の折りたたみ式ノードパレットサイドバー（クリックまたはドラッグ＆ドロップで配置・Wave 19）。 */
function NodePaletteSidebar({
  parts,
  inside,
  editable,
  onPick,
  onClose,
}: {
  parts: readonly PartView[];
  inside: boolean;
  editable: boolean;
  onPick: (type: string) => void;
  onClose: () => void;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("all");

  const allItems = useMemo(() => {
    const list: { type: string; category: string; summary: string; short: string; stateful: boolean }[] = [];
    for (const def of registry.values()) {
      if (inside && def.type.startsWith("output.")) continue;
      list.push({
        type: def.type,
        category: def.category,
        summary: def.summary,
        short: shortSummary(def.summary),
        stateful: def.stateful === true,
      });
    }
    if (!inside) {
      for (const part of parts) {
        if (!part.def) continue;
        list.push({
          type: `${PART_PREFIX}${part.name}`,
          category: "part",
          summary: part.comment ? `${part.label}。${part.comment}` : part.label,
          short: part.label,
          stateful: false,
        });
      }
    }
    return list;
  }, [inside, parts]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of allItems) {
      if (!seen.has(item.category)) {
        seen.add(item.category);
        result.push(item.category);
      }
    }
    return result;
  }, [allItems]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allItems.filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (needle === "") return true;
      const cat = categoryLabel(item.category).toLowerCase();
      return item.type.toLowerCase().includes(needle) || item.summary.toLowerCase().includes(needle) || cat.includes(needle);
    });
  }, [allItems, category, query]);

  return (
    <aside className="fx-palette-side" data-testid="node-palette" aria-label="ノードパレット">
      <div className="fx-palette-side__head">
        <span className="fx-palette-side__title">パレット</span>
        <span className="fx-palette-side__count fx-mono">{filtered.length}</span>
        <span className="fx-grow" />
        <Button variant="ghost" size="sm" iconStart="x" aria-label="パレットを閉じる" onClick={onClose} />
      </div>
      <div className="fx-palette-side__search">
        <input
          type="search"
          className="fx-inline-input"
          data-testid="palette-sidebar-search"
          placeholder="ノードを検索…"
          aria-label="パレット内のノードを検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="fx-palette-side__cats" role="tablist" aria-label="ノードカテゴリ">
        <button
          type="button"
          role="tab"
          aria-selected={category === "all"}
          className={`fx-palette-side__cat${category === "all" ? " fx-palette-side__cat--active" : ""}`}
          data-testid="palette-cat-all"
          onClick={() => setCategory("all")}
        >
          すべて
        </button>
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            className={`fx-palette-side__cat${category === cat ? " fx-palette-side__cat--active" : ""}`}
            data-testid={`palette-cat-${cat}`}
            onClick={() => setCategory(cat)}
          >
            {categoryLabel(cat)}
          </button>
        ))}
      </div>
      <div className="fx-palette-side__list">
        {filtered.length === 0 ? (
          <p className="fx-caption fx-palette-side__empty">該当するノードがありません。</p>
        ) : (
          filtered.map((item) => (
            <button
              key={item.type}
              type="button"
              className="fx-palette-side__item"
              data-testid={`palette-item-${item.type}`}
              disabled={!editable}
              draggable={editable}
              title={`${item.summary}（クリックまたはグラフへドラッグ＆ドロップで追加）`}
              onDragStart={(e) => {
                if (!editable) return;
                e.dataTransfer.setData(PALETTE_DRAG_MIME, item.type);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => onPick(item.type)}
            >
              <span className="fx-palette-side__item-head">
                <span className="fx-mono fx-palette-side__type">{item.type}</span>
                {item.stateful && <span className="fx-palette-side__tag">物理</span>}
              </span>
              <span className="fx-palette-side__desc">{item.short}</span>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}
