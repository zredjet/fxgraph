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
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { registry, type NodeDef } from "@fxgraph/core";
import { autoLayout, connectInput } from "@fxgraph/core/edit";
import { Badge, Button, Icon, TextField } from "../aizome/components";
import { issueNode, type NodeView } from "../model/graph";
import { categoryLabel, shortSummary } from "../model/labels";
import { addNodeOp, clearLayoutOp, connectOp, layoutOp, removeOp, renameNodeOp } from "../model/ops";
import { ImageCanvas, Layer, TransportButtons, frameCount, useFrameImage, useLayer } from "./common";
import { GuideNotes, GuideOverlay, GuideToggle, useGuideView } from "./Guides";
import { Inspector } from "./Inspector";
import { nameProblem } from "./ParamForm";
import { useDoc, useEditor, usePreviewVersion, useSession, useUi, useValidSelection } from "./state";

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
  const [menu, setMenu] = useState<{ ids: string[]; x: number; y: number; renaming: boolean } | null>(null);
  const picked = useMemo(() => new Set(selection), [selection]);
  const dragStart = useRef(new Map<string, { x: number; y: number }>());

  // ---- 配置 ----
  // 位置は、ファイルに書かれたもの（人間が動かしたノード）と、それ以外の自動配置。つながり方が同じ間は、作り直さない。
  const shape = JSON.stringify([model.nodes.map((node) => [node.id, shownInputs(node).length, Object.values(node.inputs)]), model.layout]);
  const positions = useMemo(() => {
    const heights = new Map(model.nodes.map((node) => [node.id, nodeHeight(shownInputs(node).length)]));
    return autoLayout(
      model.nodes.map((node) => ({ id: node.id, inputs: Object.values(node.inputs).filter((id): id is string => id !== null) })),
      model.layout,
      { size: (id) => [NODE_WIDTH, heights.get(id) ?? nodeHeight(0)], columnGap: COLUMN_GAP, rowGap: ROW_GAP },
    );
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
    const saved = ui.getState().graphView;
    if (saved) void flow.setViewport(saved);
    else fit();
  }, [ui, flow, fit]);
  useEffect(
    () => () => {
      if (ready.current) ui.set({ graphView: flow.getViewport() });
    },
    [ui, flow],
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
        draggable: editable,
        deletable: editable,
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
  const changed = useMemo(() => new Set(doc.changedNodes), [doc.changedNodes]);
  const failed = useMemo(() => new Set(model.errors.map(issueNode).filter((id): id is string => id !== null)), [model.errors]);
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
        connectInput(doc.text, registry, target, input, source);
        return true;
      } catch {
        return false;
      }
    },
    [doc.text],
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
    () => ({ thumbnails, changed, failed, active, connecting, targets, editable }),
    [thumbnails, changed, failed, active, connecting, targets, editable],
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
    if (Object.keys(moved).length > 0) edit(layoutOp(moved));
  };

  // メニューを開いている間に、ノードがなくなることがある（外部の変更）。残っているノードだけを相手にする。
  const menuIds = menu ? menu.ids.filter((id) => model.nodes.some((node) => node.id === id)) : [];
  const menuId = menuIds[0];

  return (
    <section className="fx-stage" aria-label="グラフ">
      <Toolbar count={model.nodes.length} onFit={fit} />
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
              if (connection.targetHandle != null) edit(connectOp(connection.target, connection.targetHandle, connection.source));
            }}
            onDelete={({ nodes: removedNodes, edges: removedEdges }) => {
              // 選んだノードと線を、1 回の操作で消す。消すノードにつながる線は、ノードと一緒に消える。
              const gone = removedNodes.map((node) => node.id);
              const wires = removedEdges.flatMap((edge) =>
                !gone.includes(edge.source) && !gone.includes(edge.target) && edge.targetHandle != null ? [{ node: edge.target, input: edge.targetHandle }] : [],
              );
              if (gone.length + wires.length > 0) edit(removeOp(gone, wires));
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              if (!editable) return;
              // まとめて選んだノードの 1 つを押したら、選んだ全部のメニュー。そうでなければ、押したノードを選ぶ。
              const current = ui.getState().selection;
              const ids = current.length > 1 && current.includes(node.id) ? [...current] : [node.id];
              if (ids.length === 1) ui.set({ selection: ids });
              setMenu({ ids, x: event.clientX, y: event.clientY, renaming: false });
            }}
            onSelectionContextMenu={(event, chosen) => {
              event.preventDefault();
              if (!editable) return;
              setMenu({ ids: chosen.map((node) => node.id), x: event.clientX, y: event.clientY, renaming: false });
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={2} />
          </ReactFlow>
        </GraphContext.Provider>
        <MiniPreview selection={selection} />
      </div>
      {menu && menuId !== undefined && (
        <Layer point={menu} onClose={() => setMenu(null)}>
          {menuIds.length > 1 ? (
            <div className="fx-menu" role="menu" aria-label={`選んだ ${menuIds.length} 個のノードの操作`}>
              <button
                type="button"
                className="fx-menu__item fx-menu__item--danger"
                role="menuitem"
                onClick={() => {
                  edit(removeOp(menuIds));
                  setMenu(null);
                }}
              >
                選んだ {menuIds.length} 個を削除する
              </button>
            </div>
          ) : menu.renaming ? (
            <RenameForm
              id={menuId}
              used={model.nodes.map((node) => node.id).filter((id) => id !== menuId)}
              onCancel={() => setMenu(null)}
              onSubmit={(name) => {
                const error = name === menuId ? null : edit(renameNodeOp(menuId, name));
                if (error === null) {
                  ui.set({ selection: [name] });
                  setMenu(null);
                }
                return error;
              }}
            />
          ) : (
            <div className="fx-menu" role="menu" aria-label={`${menuId} の操作`} style={{ width: 152 }}>
              <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setMenu({ ...menu, renaming: true })}>
                名前を変える
              </button>
              <button
                type="button"
                className="fx-menu__item fx-menu__item--danger"
                role="menuitem"
                onClick={() => {
                  // 元に戻せるので、確認は出さない。
                  edit(removeOp([menuId]));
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
  return (
    <div className={`fx-node${error ? " fx-node--error" : ""}`} data-node={id}>
      <div className="fx-node__head">
        <span className="fx-node__id">{id}</span>
        <span className="fx-node__type">{view.type}</span>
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
        <ImageCanvas image={context.thumbnails.get(id)} />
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
  const { editable, edit } = useSession();
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const zoomMenu = useLayer();
  const palette = useLayer();

  return (
    <div className="fx-head">
      <h2>グラフ</h2>
      <span className="fx-head__count">{count} ノード</span>
      <span className="fx-grow" />
      <Button
        variant="ghost"
        size="sm"
        disabled={!editable}
        onClick={() => {
          edit(clearLayoutOp());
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
            onPick={(type) => {
              const { op, id } = addNodeOp(doc.text, type);
              if (edit(op) === null) {
                ui.set({ selection: [id] });
                requestAnimationFrame(onFit);
              }
              palette.setOpen(false);
            }}
          />
        </Layer>
      )}
    </div>
  );
}

/** ノードの種類の一覧。検索の欄と、種類別の一覧。1 行に、種類の名前と、説明の最初の文。 */
function Palette({ onPick }: { onPick: (type: string) => void }): ReactNode {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const result = new Map<string, NodeDef[]>();
    for (const def of registry.values()) {
      if (needle !== "" && !def.type.toLowerCase().includes(needle) && !def.summary.toLowerCase().includes(needle) && !categoryLabel(def.category).includes(needle)) continue;
      result.set(def.category, [...(result.get(def.category) ?? []), def]);
    }
    return [...result];
  }, [needle]);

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
            {defs.map((def) => (
              <button key={def.type} type="button" className="fx-palette__item" title={def.summary} onClick={() => onPick(def.type)}>
                <span className="fx-palette__type">{def.type}</span>
                <span className="fx-palette__summary">{shortSummary(def.summary)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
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
  const guides = useGuideView(selection.length === 1 ? selection[0]! : null);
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
