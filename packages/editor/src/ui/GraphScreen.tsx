// 「グラフ」画面（SPEC 14.1。キャンバスの「C 画面を切り替える（グラフ）」「グラフの操作」「グラフ画面：23 ノード」）。
// ノードグラフと、選んだノードのインスペクタ。グラフの右下に、小さいプレビュー。

import {
  Background,
  BackgroundVariant,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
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
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { registry, type CompiledGraph } from "@fxgraph/core";
import { autoLayout, connectInput, partPlan } from "@fxgraph/core/edit";
import { Badge, Button, Icon, TextField } from "../aizome/components";
import { compiledId, editScope, issueInner, issueNode, issuePart, scopeModel, type NodeView, type PartView } from "../model/graph";
import { categoryLabel, shortSummary } from "../model/labels";
import { addNodeOp, clearLayoutOp, connectOp, createPartOp, dissolvePartOp, layoutOp, removeOp, removePartOp, renameNodeOp } from "../model/ops";
import { PART_PREFIX, registryFor } from "../model/parts";
import { ImageCanvas, Layer, TransportButtons, frameCount, useFrameImage, useLayer } from "./common";
import { GuideNotes, GuideOverlay, GuideToggle, useGuideView } from "./Guides";
import { Inspector } from "./Inspector";
import { nameProblem } from "./ParamForm";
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
type CardNode = Node<CardData, "fx">;

/** ノードの絵と印。ノードを作り直さずに渡すため、別に配る。 */
interface GraphContextValue {
  thumbnails: ReadonlyMap<string, ImageData>;
  /**
   * ノードの ID から、サムネイルに出す絵のノード（検証を通ったグラフでの ID）。
   * 部品を使っているノードは、部品の出力にするノード（展開した後の ID。SPEC 2.6）。
   * 部品の中では、中のノードは、絵を出す所で展開したノード。部品の入力は、絵を出す所で、つないであるノード（SPEC 14.5）。
   */
  outputs: ReadonlyMap<string, string>;
  /** 部品の中を見ているなら、その部品の出力にするノード。「出力」の印を付ける。 */
  out: string | null;
  /** 部品の、GUI に出す名前。キーは、部品の名前。 */
  partLabels: ReadonlyMap<string, string>;
  /** 「変更」の印を付けるノード。 */
  changed: ReadonlySet<string>;
  /** 「エラー」の印を付けるノード。 */
  failed: ReadonlySet<string>;
  /** 選んでいるノードと、線でつながっている丸（`ノード ID/入力名`、出力は `ノード ID/`）。 */
  active: ReadonlySet<string>;
  /** 線を引いている間の、引き始めのノード。 */
  connecting: string | null;
  /** 線を引いている間の、つなげる入力（`ノード ID/入力名`）。 */
  targets: ReadonlySet<string>;
  editable: boolean;
}

const GraphContext = createContext<GraphContextValue | null>(null);

export function GraphScreen(): ReactNode {
  const { ui } = useEditor();
  const { openPart } = useUi();
  const session = useSession();
  // 中を開いている部品（SPEC 14.5）。開いている間は、「グラフ」画面の作りのまま、部品の中のノードを出す。
  const part = openPart ? session.model.parts.find((candidate) => candidate.name === openPart.part) : undefined;
  // 絵を出す所。開いた所のノードがなくなったら、残っている最初の所の値に替える。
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
      {/* グラフと、部品の中を行き来するたびに、作り直す（見ていた所、選んでいるノードを、持ち越さない）。 */}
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

/** 押したときに出すメニューの中身。menu: 操作の一覧、rename: 名前を変える、make: 部品にする。 */
type MenuMode = "menu" | "rename" | "make";

function GraphStage({ selection }: { selection: readonly string[] }): ReactNode {
  const { ui, engine } = useEditor();
  const { frame } = useUi();
  const doc = useDoc();
  const { model, editable, edit } = useSession();
  const flow = useReactFlow<CardNode>();
  const version = usePreviewVersion();
  const stage = useRef<HTMLDivElement>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  /** ノードのメニュー。ids が 2 つ以上なら、まとめて選んだノードのメニュー。 */
  const [menu, setMenu] = useState<{ ids: string[]; x: number; y: number; mode: MenuMode } | null>(null);
  /** 部品の中を見ているなら、その場所（SPEC 14.5）。編集の操作は、scope の場所を書き換える。 */
  const inside = model.scope;
  const scope = editScope(model);
  const openedPart = inside ? model.parts.find((candidate) => candidate.name === inside.part) : undefined;
  const picked = useMemo(() => new Set(selection), [selection]);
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

  // 開いたときに、全体を見せる。「調整」画面から戻ってきたときは、前に見ていた所を出す。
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

  // ---- React Flow に渡すノードと線 ----
  const derivedNodes = useMemo<CardNode[]>(
    () =>
      model.nodes.map((view) => ({
        id: view.id,
        type: "fx",
        position: { x: positions[view.id]?.[0] ?? 0, y: positions[view.id]?.[1] ?? 0 },
        data: { view },
        selected: picked.has(view.id),
        // 部品の入力（入力だけのノード）は、選べない、動かせない、消せない。部品の設定で、足す、直す、消す（SPEC 14.5）。
        selectable: view.kind === "node",
        draggable: editable && view.kind === "node",
        deletable: editable && view.kind === "node",
      })),
    [model.nodes, positions, picked, editable],
  );
  const derivedEdges = useMemo<Edge[]>(
    () =>
      model.nodes.flatMap((view) =>
        Object.entries(view.inputs).flatMap(([input, source]) =>
          source !== null && positions[source] !== undefined
            ? [
                {
                  id: `${source}>${view.id}.${input}`,
                  source,
                  target: view.id,
                  targetHandle: input,
                  deletable: editable,
                  className: picked.has(source) || picked.has(view.id) ? "fx-edge--active" : "",
                },
              ]
            : [],
        ),
      ),
    [model.nodes, positions, picked, editable],
  );

  // React Flow は、ドラッグ中の位置や、測った大きさ、線の選択を、渡したノードと線に書き足していく。
  // ファイルから作り直すたびに、それらを引き継ぐ。
  const [nodes, setNodes] = useState<CardNode[]>(derivedNodes);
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
    (changes: NodeChange<CardNode>[]) => {
      // どのノードを選んでいるかは、画面の状態（ui）だけが持つ。React Flow が知らせてきた選択の変化は、そこへ移す。
      // React Flow の側にも持たせると、ノードを足した直後など、2 つが食い違ったときに、互いを直し合って止まらなくなる。
      const next = new Set(ui.getState().selection);
      let changed = false;
      for (const change of changes) {
        if (change.type !== "select") continue;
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
  // 「変更」の印は、グラフのノードに付ける（外部の変更の知らせは、グラフのノードの ID で持っている）。
  const changed = useMemo(() => new Set(inside ? [] : doc.changedNodes), [doc.changedNodes, inside]);
  // 部品の定義の中の誤りは、その部品を使っているノードの全部に、印を付ける。部品の中では、その中のノードに付ける。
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
        // 部品の入力。絵を出す所で、つないであるノードの絵。そのノードも部品を使っていれば、その出力。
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
        if (source === null || (!picked.has(source) && !picked.has(view.id))) continue;
        result.add(`${source}/`);
        result.add(`${view.id}/${input}`);
      }
    }
    return result;
  }, [model.nodes, picked]);
  /** そのつなぎ方ができるか。循環になるつなぎ方などは、編集の操作が断る。 */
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
  const context = useMemo<GraphContextValue>(
    () => ({ thumbnails, outputs, out: openedPart?.out ?? null, partLabels, changed, failed, active, connecting, targets, editable }),
    [thumbnails, outputs, openedPart?.out, partLabels, changed, failed, active, connecting, targets, editable],
  );

  /** ドラッグを始めたときの位置を覚える。 */
  const rememberStart = (dragged: CardNode[]): void => {
    dragStart.current = new Map(dragged.map((node) => [node.id, node.position]));
  };
  /** 動かしたノードの位置だけを、ファイルに書く。押しただけ（ほとんど動いていない）なら、書かない。 */
  const writeMoved = (dragged: CardNode[]): void => {
    const moved: Record<string, [number, number]> = {};
    for (const node of dragged) {
      const start = dragStart.current.get(node.id);
      if (!start || Math.hypot(node.position.x - start.x, node.position.y - start.y) < 2) continue;
      moved[node.id] = [node.position.x, node.position.y];
    }
    if (Object.keys(moved).length > 0) edit(layoutOp(moved, scope));
  };

  // メニューを開いている間に、ノードがなくなることがある（外部の変更）。残っているノードだけを相手にする。
  const menuIds = menu ? menu.ids.filter((id) => model.nodes.some((node) => node.id === id)) : [];
  const menuId = menuIds[0];
  /** メニューを出しているノードが、部品を使っていれば、その部品の名前（定義のある部品だけ）。 */
  const menuPartName = menuIds.length === 1 ? (model.nodes.find((node) => node.id === menuId)?.part ?? null) : null;
  const menuPart = menuPartName !== null && model.parts.some((candidate) => candidate.name === menuPartName) ? menuPartName : null;

  return (
    <section className="fx-stage" aria-label="グラフ">
      <Toolbar count={model.nodes.filter((node) => node.kind === "node").length} onFit={fit} />
      {inside && openedPart && (
        <div className="fx-partbar" data-testid="part-band">
          {inside.unused ? (
            <span>この部品は、どこでも使われていません。絵は、既定の値で出しています。</span>
          ) : (
            <span>
              この部品は、{openedPart.uses.length} か所で使われています。ここで直すと、全部に効きます。絵は、<span className="fx-mono">{inside.site}</span> の値で出しています。
            </span>
          )}
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" onClick={() => ui.set({ openPart: null, selection: inside.unused || inside.site === null ? [] : [inside.site] })}>
            グラフに戻る
          </Button>
        </div>
      )}
      <div className="fx-graph" ref={stage}>
        <GraphContext.Provider value={context}>
          <ReactFlow<CardNode>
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
            onConnectStart={(_event, params) => setConnecting(params.handleType === "source" ? params.nodeId : null)}
            onConnectEnd={() => setConnecting(null)}
            isValidConnection={(connection) => connection.targetHandle != null && canConnect(connection.source, connection.target, connection.targetHandle)}
            onConnect={(connection) => {
              if (connection.targetHandle != null) edit(connectOp(connection.target, connection.targetHandle, connection.source, scope));
            }}
            onDelete={({ nodes: removedNodes, edges: removedEdges }) => {
              // 選んだノードと線を、1 回の操作で消す。消すノードにつながる線は、ノードと一緒に消える。
              const gone = removedNodes.map((node) => node.id);
              const wires = removedEdges.flatMap((edge) =>
                !gone.includes(edge.source) && !gone.includes(edge.target) && edge.targetHandle != null ? [{ node: edge.target, input: edge.targetHandle }] : [],
              );
              if (gone.length + wires.length > 0) edit(removeOp(gone, wires, scope));
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              // 部品の入力（入力だけのノード）には、メニューを出さない。部品の設定で、名前を変える、消す。
              if (!editable || node.data.view.kind === "input") return;
              // まとめて選んだノードの 1 つを押したら、選んだ全部のメニュー。そうでなければ、押したノードを選ぶ。
              const current = ui.getState().selection;
              const ids = current.length > 1 && current.includes(node.id) ? [...current] : [node.id];
              if (ids.length === 1) ui.set({ selection: ids });
              setMenu({ ids, x: event.clientX, y: event.clientY, mode: "menu" });
            }}
            onSelectionContextMenu={(event, chosen) => {
              event.preventDefault();
              if (!editable) return;
              setMenu({ ids: chosen.map((node) => node.id), x: event.clientX, y: event.clientY, mode: "menu" });
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={2} />
          </ReactFlow>
        </GraphContext.Provider>
        <MiniPreview selection={selection} />
      </div>
      {menu && menuId !== undefined && (
        <Layer point={menu} onClose={() => setMenu(null)}>
          {menu.mode === "make" ? (
            <MakePartForm ids={menuIds} onClose={() => setMenu(null)} />
          ) : menuIds.length > 1 ? (
            <div className="fx-menu" role="menu" aria-label={`選んだ ${menuIds.length} 個のノードの操作`} style={{ width: 232 }}>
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
  if (view.kind === "input") {
    // 部品の入力（SPEC 14.5）。名前、「入力」、出力の口だけ。絵は、絵を出す所で、つないである絵。
    return (
      <div className="fx-node fx-node--input" data-node={id} data-input="">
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
    <div className={`fx-node${view.part !== null ? " fx-node--part" : ""}${error ? " fx-node--error" : ""}`} data-node={id} {...(view.part !== null ? { "data-part": view.part } : {})}>
      <div className="fx-node__head">
        <span className="fx-node__id">{id}</span>
        {view.part !== null ? (
          // 部品を使っているノード（SPEC 14.5）。種類の所に、部品の名前を出す。札を 2 枚重ねた形にして、ふつうのノードと見分ける。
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

const NODE_TYPES = { fx: Card };

// ---- グラフの上の行 ----

function Toolbar({ count, onFit }: { count: number; onFit: () => void }): ReactNode {
  const { ui } = useEditor();
  const doc = useDoc();
  const { model, editable, edit } = useSession();
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const zoomMenu = useLayer();
  const palette = useLayer();
  const inside = model.scope;
  const scope = editScope(model);
  const opened = inside ? model.parts.find((candidate) => candidate.name === inside.part) : undefined;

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
            onOpen={(part) => {
              // 一覧から開いたときは、ファイルの順で、最初に使っている所の値で、絵を出す。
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
}

/**
 * ノードの種類の一覧。検索の欄と、種類別の一覧。1 行に、種類の名前と、説明の最初の文。
 * このグラフの部品（SPEC 2.6）も、最後に「部品」として並べる。置くと、その部品を使うノードになる。
 */
function Palette({
  parts,
  inside,
  onPick,
  onOpen,
  onRemove,
}: {
  parts: readonly PartView[];
  /** 部品の中に足すとき。出力ノードと、部品は、出さない（部品の中には、置けない。SPEC 2.6）。 */
  inside: boolean;
  onPick: (type: string) => void;
  onOpen: (part: PartView) => void;
  onRemove: (part: PartView) => void;
}): ReactNode {
  const { editable } = useSession();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const items: PaletteItem[] = [...registry.values()]
      .filter((def) => !inside || !def.type.startsWith("output."))
      .map((def) => ({ type: def.type, category: def.category, summary: def.summary, short: shortSummary(def.summary) }));
    for (const part of inside ? [] : parts) {
      const summary = part.comment !== "" ? `${part.label}。${part.comment}` : part.label;
      items.push({ type: `${PART_PREFIX}${part.name}`, category: "part", summary, short: part.label, part });
    }
    const result = new Map<string, PaletteItem[]>();
    for (const item of items) {
      if (needle !== "" && !item.type.toLowerCase().includes(needle) && !item.summary.toLowerCase().includes(needle) && !categoryLabel(item.category).includes(needle)) continue;
      result.set(item.category, [...(result.get(item.category) ?? []), item]);
    }
    return [...result];
  }, [needle, parts, inside]);

  return (
    <div className="fx-palette" role="dialog" aria-label="ノードを追加">
      <TextField size="sm" icon="search" aria-label="ノードの種類を探す" placeholder="種類や説明で探す" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" spellCheck={false} />
      <div className="fx-palette__list">
        {groups.length === 0 && <p className="fx-empty">該当する種類はありません。別の言葉で探してください。</p>}
        {groups.map(([category, defs]) => (
          <div key={category} role="group" aria-label={categoryLabel(category)} style={{ display: "contents" }}>
            <div className="fx-palette__group">
              <span>{categoryLabel(category)}</span>
              <span className="fx-mono">{category}</span>
            </div>
            {defs.map((def) => {
              const part = def.part;
              if (!part) {
                return (
                  <button key={def.type} type="button" className="fx-palette__item" title={def.summary} onClick={() => onPick(def.type)}>
                    <span className="fx-palette__type">{def.type}</span>
                    <span className="fx-palette__summary">{def.short}</span>
                  </button>
                );
              }
              // 部品の行（SPEC 14.5 の絵）。上に部品のラベル、下に種類の名前と、使っている所の数。右に「中を開く」と「消す」。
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
                  {part.uses.length > 0 && <p className="fx-caption fx-palette__part-note">{part.uses.length} か所で使われているので、消せません。使っている所を、先に解くか、削除してください。</p>}
                </div>
              );
            })}
          </div>
        ))}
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
      <p className="fx-caption">入力と出力は、選んだノードと外との線から決まります。選んだ所には、この部品を使うノードが 1 つ入ります。</p>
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
        description="小文字で始まる半角の英数字と _ が使えます。つないでいる所も、一緒に変わります。"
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

/** 小さいプレビューの、絵を出す所の大きさ（px）。 */
const MINI_SIZE = 192;

function MiniPreview({ selection }: { selection: readonly string[] }): ReactNode {
  const { engine } = useEditor();
  const { frame } = useUi();
  const { model } = useSession();
  usePreviewVersion();
  const image = useFrameImage(frame);
  const info = engine.info;
  // 粒の補助線（SPEC 14.4）。粒のノードを 1 つだけ選んでいる間は、そのノードの分だけを出す。
  // 部品の中では、選んだノードを、絵を出す所で展開したノードに読み替える（SPEC 14.5）。
  const guides = useGuideView(selection.length === 1 ? compiledId(model, selection[0]!) : null);
  // 絵は、縦横の比を保って、192px の中に収める。補助線は、絵と同じ大きさで重ねる。
  const fit = info ? Math.min(MINI_SIZE / info.width, MINI_SIZE / info.height) : 1;
  const shown = info ? { width: info.width * fit, height: info.height * fit } : { width: MINI_SIZE, height: MINI_SIZE };
  return (
    <div className="fx-mini">
      <div className="fx-mini__head">
        <h2>プレビュー</h2>
        <span className="fx-grow" />
        <span className="fx-head__count" data-testid="frame-count">
          {frameCount(frame, info?.frames ?? 1)}
        </span>
      </div>
      <div className="fx-mini__view">
        {info && (
          <div className="fx-mini__frame" style={shown}>
            <ImageCanvas image={image} label={`${model.description || "プレビュー"}の ${frame + 1} フレーム目`} />
            <GuideOverlay view={guides} width={shown.width} height={shown.height} />
          </div>
        )}
      </div>
      <div className="fx-mini__buttons">
        <TransportButtons />
        <span className="fx-grow" />
        <GuideToggle view={guides} />
      </div>
      {guides.on && guides.sets.length > 0 && (
        <div className="fx-mini__guides">
          <GuideNotes view={guides} />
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
