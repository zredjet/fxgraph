// ファイルの内容（文字列）から、画面が使う形を作る。
//
// 状態はファイルにしかない（設計の柱 1）。画面は、内容が変わるたびに、ここで全部を作り直す。
// 検証を通らないグラフ（編集の途中の状態）も開くので、形が合わない箇所は読み飛ばす。

import {
  PARAM_TYPES,
  registry,
  validateText,
  type CompiledGraph,
  type ImageEntry,
  type Issue,
  type JsonObject,
  type JsonValue,
  type NodeDef,
  type ParamType,
} from "@fxgraph/core";
import type { EditScope } from "@fxgraph/core/edit";
import { partName, rememberParts } from "./parts";

/** 調整値（params）の 1 つ。 */
export interface ParamView {
  name: string;
  type: ParamType;
  value: JsonValue;
  min?: number;
  max?: number;
  options?: readonly string[];
  label?: string;
}

export interface NodeView {
  id: string;
  type: string;
  /**
   * ノード定義。種類の名前が違っていれば undefined。
   * 部品を使っているノードでは、部品をノード定義の形にしたもの（入力と調整値。SPEC 2.6）。
   */
  def: NodeDef | undefined;
  /** 部品を使っているノード（"type": "part.<名前>"）なら、その部品の名前。そうでなければ null。 */
  part: string | null;
  /** ファイルに書かれたままの内容。 */
  raw: JsonObject;
  /**
   * node: ふつうのノード。input: 部品の中の画面に出す、部品の入力（名前と、出力ポートだけのノード。SPEC 14.5）。
   */
  kind: "node" | "input";
  /** 入力名から、つないでいるノード ID。つないでいなければ null。 */
  inputs: Record<string, string | null>;
  isOutput: boolean;
  /** 無効化（バイパス）されているか。出力ノードは常に false。 */
  disabled: boolean;
}

/** タイムライン上のフレームイベント 1 件。 */
export interface EventView {
  frame: number;
  name: string;
  comment?: string;
}

/** 1 グラフ内のクリップ区間 1 件（intro / loop / outro 等）。 */
export interface ClipView {
  name: string;
  from: number;
  to: number;
  loop: boolean;
}

/** グラフ内の名前付きバリアント 1 件。 */
export interface VariantView {
  name: string;
  overrides: Record<string, JsonValue>;
}

/** グラフ上のノードグループ 1 件。 */
export interface GroupView {
  id: string;
  label: string;
  color?: string;
  nodes: string[];
}

/** 部品（parts）の 1 つ。「グラフ」画面では、使っているノードを、1 つのノードとして出す。中は、開いたときに見せる（SPEC 14.5）。 */
export interface PartView {
  name: string;
  /** GUI に出す名前。書いていなければ、部品の名前。 */
  label: string;
  /** ファイルに書いてある label。書いていなければ、空。 */
  rawLabel: string;
  comment: string;
  /** 部品を、ノード定義の形にしたもの。読めなかった部品（定義に誤りがある）では undefined。 */
  def: NodeDef | undefined;
  /** 部品の入力の名前。 */
  inputs: string[];
  /** 部品の調整値。値は、使う側が書かなかったときの既定値。 */
  params: ParamView[];
  /** 部品の出力にする、中のノードの ID。書いていなければ null。 */
  out: string | null;
  /** 部品の複数名前付き出力（outputs）。 */
  outputs?: Record<string, string>;
  /** 中のノード。 */
  nodes: NodeView[];
  /** 中のノードの、ファイルに書かれた位置。 */
  layout: Record<string, [number, number]>;
  /** 中のノードグループ。 */
  groups: GroupView[];
  /** この部品を使っているノードの ID。ファイルの順。 */
  uses: string[];
}

/** 部品の中を見ているときの、その場所（SPEC 14.5）。 */
export interface ModelScope {
  part: string;
  /**
   * 表示対象の使用箇所。部品を使っているノードの ID。その値で、部品の中の絵を出す。
   * どこでも使っていない部品では、絵を出すために、仮に追加したノードの ID（ファイルにはない）。それもなければ null。
   */
  site: string | null;
  /** どこでも使っていない部品か。 */
  unused: boolean;
  /** 部品の入力の名前から、表示対象の使用箇所で、その入力につないであるノードの ID。つないでいなければ null。 */
  sources: Record<string, string | null>;
}

/** どこでも使っていない部品の絵を出すための、仮のグラフ（SPEC 14.5）。部品を使うノードを 1 つ追加して、検証したもの。ファイルには書かない。 */
export interface ShadowGraph {
  part: string;
  /** 仮に追加した、部品を使うノードの ID。 */
  site: string;
  /** 部品の入力の名前から、仮につないだ、透明な絵のノードの ID。 */
  sources: Record<string, string | null>;
  compiled: CompiledGraph | null;
}

export interface CanvasView {
  width: number;
  height: number;
  frames: number;
  fps: number;
  loop: boolean;
  anchor: [number, number];
  /** 可変フレーム長（1/fps の倍率）。指定がなければ undefined。 */
  frameDurations?: number[];
}

export interface GraphModel {
  json: JsonObject;
  description: string;
  canvas: CanvasView;
  params: ParamView[];
  /** グラフ内の名前付きバリアント。ファイルに書いた順。 */
  variants: VariantView[];
  /** フレームイベント（ヒット判定・SE 等のマーカー）。 */
  events: EventView[];
  /** アニメーションクリップ区間（intro / loop / outro 等）。 */
  clips: ClipView[];
  /** ノードグループ（グラフ画面の視覚フレーム）。 */
  groups: GroupView[];
  nodes: NodeView[];
  /** このグラフの部品。ファイルに書いた順。 */
  parts: PartView[];
  /** ファイルに書かれた位置（人間が動かしたノードだけ）。 */
  layout: Record<string, [number, number]>;
  issues: Issue[];
  errors: Issue[];
  /** 検証を通ったときだけ。 */
  compiled: CompiledGraph | null;
  /** 部品の中を見ているなら、その場所。そのとき、nodes と layout は、部品の中のもの。グラフを見ているなら null。 */
  scope: ModelScope | null;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOr(value: JsonValue | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 値だけの短い書き方から、型を決める（SPEC 2.3）。 */
function inferType(value: JsonValue): ParamType | null {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "string") return "color";
  if (Array.isArray(value) && value.length === 2) return "vec2";
  return null;
}

function readParams(raw: JsonValue | undefined): ParamView[] {
  if (!isObject(raw)) return [];
  const result: ParamView[] = [];
  for (const [name, entry] of Object.entries(raw)) {
    if (isObject(entry)) {
      const type = PARAM_TYPES.find((candidate) => candidate === entry.type);
      if (type === undefined || entry.value === undefined) continue;
      result.push({
        name,
        type,
        value: entry.value,
        ...(typeof entry.min === "number" ? { min: entry.min } : {}),
        ...(typeof entry.max === "number" ? { max: entry.max } : {}),
        ...(Array.isArray(entry.options) ? { options: entry.options.filter((v): v is string => typeof v === "string") } : {}),
        ...(typeof entry.label === "string" ? { label: entry.label } : {}),
      });
    } else {
      const type = inferType(entry);
      if (type !== null) result.push({ name, type, value: entry });
    }
  }
  return result;
}

function readParts(raw: JsonValue | undefined, defs: ReadonlyMap<string, NodeDef>, nodes: readonly NodeView[]): PartView[] {
  if (!isObject(raw)) return [];
  return Object.entries(raw).flatMap(([name, entry]) => {
    if (!isObject(entry)) return [];
    const rawLabel = typeof entry.label === "string" ? entry.label : "";
    let outputs: Record<string, string> | undefined;
    if (isObject(entry.outputs)) {
      const collected: Record<string, string> = {};
      for (const [k, v] of Object.entries(entry.outputs)) {
        if (typeof v === "string") collected[k] = v;
      }
      if (Object.keys(collected).length > 0) outputs = collected;
    }
    return [
      {
        name,
        label: rawLabel !== "" ? rawLabel : name,
        rawLabel,
        comment: typeof entry.comment === "string" ? entry.comment : "",
        def: defs.get(name),
        inputs: Array.isArray(entry.inputs) ? entry.inputs.filter((input): input is string => typeof input === "string") : [],
        params: readParams(entry.params),
        out: typeof entry.out === "string" ? entry.out : null,
        ...(outputs ? { outputs } : {}),
        // Wave 18: 部品ネスト（part.A の中で part.B を参照）に対応。
        nodes: readNodes(entry.nodes, defs),
        layout: readLayout(entry.layout),
        groups: readGroups(entry.groups),
        uses: nodes.filter((node) => node.part === name).map((node) => node.id),
      },
    ];
  });
}

function readNodes(raw: JsonValue | undefined, parts: ReadonlyMap<string, NodeDef>): NodeView[] {
  if (!isObject(raw)) return [];
  const result: NodeView[] = [];
  for (const [id, entry] of Object.entries(raw)) {
    if (!isObject(entry)) continue;
    const type = typeof entry.type === "string" ? entry.type : "";
    const part = partName(type);
    const def = part !== null ? parts.get(part) : registry.get(type);
    const inputs: Record<string, string | null> = {};
    for (const name of Object.keys(def?.inputs ?? {})) {
      const source = entry[name];
      inputs[name] = typeof source === "string" ? source : null;
    }
    const isOutput = type.startsWith("output.");
    result.push({ id, type, def, part, raw: entry, kind: "node", inputs, isOutput, disabled: !isOutput && entry.disabled === true });
  }
  return result;
}

function readLayout(raw: JsonValue | undefined): Record<string, [number, number]> {
  if (!isObject(raw)) return {};
  const result: Record<string, [number, number]> = {};
  for (const [id, position] of Object.entries(raw)) {
    if (Array.isArray(position) && typeof position[0] === "number" && typeof position[1] === "number") result[id] = [position[0], position[1]];
  }
  return result;
}

function readEvents(raw: JsonValue | undefined): EventView[] {
  if (!Array.isArray(raw)) return [];
  const result: EventView[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    if (typeof item.frame !== "number" || !Number.isInteger(item.frame) || typeof item.name !== "string" || item.name.trim() === "") continue;
    result.push({
      frame: item.frame,
      name: item.name,
      ...(typeof item.comment === "string" && item.comment.trim() !== "" ? { comment: item.comment } : {}),
    });
  }
  return result;
}

function readClips(raw: JsonValue | undefined): ClipView[] {
  if (!Array.isArray(raw)) return [];
  const result: ClipView[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    if (
      typeof item.name !== "string" ||
      item.name.trim() === "" ||
      typeof item.from !== "number" ||
      !Number.isInteger(item.from) ||
      typeof item.to !== "number" ||
      !Number.isInteger(item.to)
    ) {
      continue;
    }
    result.push({ name: item.name, from: item.from, to: item.to, loop: item.loop === true });
  }
  return result;
}

function readVariants(raw: JsonValue | undefined): VariantView[] {
  if (!isObject(raw)) return [];
  const result: VariantView[] = [];
  for (const [name, overrides] of Object.entries(raw)) {
    if (!isObject(overrides)) continue;
    result.push({ name, overrides: { ...overrides } });
  }
  return result;
}

function readGroups(raw: JsonValue | undefined): GroupView[] {
  if (!isObject(raw)) return [];
  const result: GroupView[] = [];
  for (const [id, entry] of Object.entries(raw)) {
    if (!isObject(entry)) continue;
    const label = typeof entry.label === "string" && entry.label.trim() !== "" ? entry.label : id;
    const nodes = Array.isArray(entry.nodes) ? entry.nodes.filter((n): n is string => typeof n === "string") : [];
    result.push({
      id,
      label,
      ...(typeof entry.color === "string" && entry.color.trim() !== "" ? { color: entry.color } : {}),
      nodes,
    });
  }
  return result;
}

function readFrameDurations(raw: JsonValue | undefined, frames: number): number[] | undefined {
  if (!Array.isArray(raw) || raw.length !== frames) return undefined;
  const nums: number[] = [];
  for (const v of raw) {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return undefined;
    nums.push(v);
  }
  return nums;
}

/** ファイルの内容から、画面が使う形を作る。JSON のオブジェクトとして読めなければ null。 */
export function buildModel(text: string, images: Record<string, ImageEntry> = {}): GraphModel | null {
  const result = validateText(text, registry, {
    image: (path) => {
      const entry = images[path];
      if (entry === undefined) return { error: `画像 "${path}" を読み込んでいます。` };
      return "key" in entry
        ? { width: entry.width, height: entry.height, ...(entry.frames !== undefined ? { frames: entry.frames } : {}) }
        : entry;
    },
  });
  const json = result.json;
  if (!isObject(json)) return null;
  // 編集の操作が、同じ内容をもう一度検証しなくて済むように、部品の定義を覚えておく。
  rememberParts(text, result.parts);
  const canvas = isObject(json.canvas) ? json.canvas : {};
  const size = Array.isArray(canvas.size) ? canvas.size : [];
  const rawAnchor = Array.isArray(canvas.anchor) ? canvas.anchor : [];
  const frames = Math.max(1, Math.round(numberOr(canvas.frames, 1)));
  const frameDurations = readFrameDurations(canvas.frameDurations, frames);
  const nodes = readNodes(json.nodes, result.parts);
  return {
    json,
    description: typeof json.description === "string" ? json.description : "",
    canvas: {
      width: numberOr(size[0], 1),
      height: numberOr(size[1], 1),
      frames,
      fps: numberOr(canvas.fps, 24),
      loop: canvas.loop === true,
      anchor: [numberOr(rawAnchor[0], 0.5), numberOr(rawAnchor[1], 0.5)],
      ...(frameDurations ? { frameDurations } : {}),
    },
    params: readParams(json.params),
    variants: readVariants(json.variants),
    events: readEvents(json.events),
    clips: readClips(json.clips),
    groups: readGroups(json.groups),
    nodes,
    parts: readParts(json.parts, result.parts, nodes),
    layout: readLayout(json.layout),
    issues: result.issues,
    errors: result.issues.filter((issue) => issue.severity === "error"),
    compiled: result.graph,
    scope: null,
  };
}

/**
 * 部品の中を見るときの形（SPEC 14.5）。nodes と layout を、部品の中のものに替える。部品の入力は、入力だけのノードとして、先頭に並べる。
 * site は、表示対象の使用箇所（部品を使っているノードの ID）。shadow は、どこでも使っていない部品の、仮のグラフ。
 */
export function scopeModel(model: GraphModel, part: PartView, site: string | null, shadow: ShadowGraph | null): GraphModel {
  const inputs: NodeView[] = part.inputs.map((name) => ({ id: name, type: "", def: undefined, part: null, raw: {}, kind: "input", inputs: {}, isOutput: false, disabled: false }));
  const used = site !== null ? model.nodes.find((node) => node.id === site) : undefined;
  const unused = part.uses.length === 0;
  const stand = unused && shadow?.part === part.name ? shadow : null;
  return {
    ...model,
    nodes: [...inputs, ...part.nodes],
    layout: part.layout,
    groups: part.groups,
    compiled: stand ? stand.compiled : model.compiled,
    scope: {
      part: part.name,
      site: stand ? stand.site : used ? used.id : null,
      unused,
      sources: stand ? stand.sources : Object.fromEntries(part.inputs.map((name) => [name, used?.inputs[name] ?? null])),
    },
  };
}

/** そのノードの、検証を通ったグラフでの ID。部品の中のノードは、展開した後の ID（`<表示対象の使用箇所>.<中の ID>`。SPEC 2.6）。分からなければ null。 */
export function compiledId(model: GraphModel, id: string): string | null {
  if (!model.scope) return id;
  return model.scope.site !== null ? `${model.scope.site}.${id}` : null;
}

/** 編集の操作に渡す、書き換える場所。グラフを見ているなら undefined。 */
export function editScope(model: GraphModel): EditScope | undefined {
  return model.scope ? { part: model.scope.part } : undefined;
}

/** 問題の場所（`parts.orb.nodes.ball.radius` など）から、部品の中のノードの ID を取り出す。その部品の、中のノードの問題でなければ null。 */
export function issueInner(issue: Issue, part: string): string | null {
  const match = /^parts\.([a-zA-Z0-9_]+)\.nodes\.([a-zA-Z0-9_]+)/.exec(issue.path);
  return match && match[1] === part ? match[2]! : null;
}

/** 問題の場所（`parts.orb.nodes.ball.radius` など）から、部品の名前を取り出す。部品の中の問題でなければ null。 */
export function issuePart(issue: Issue): string | null {
  const match = /^parts\.([a-zA-Z0-9_]+)/.exec(issue.path);
  return match ? match[1]! : null;
}

/** 問題の場所（`nodes.glow.radius` など）から、ノード ID を取り出す。ノードの中の問題でなければ null。 */
export function issueNode(issue: Issue): string | null {
  const match = /^nodes\.([a-zA-Z0-9_]+)/.exec(issue.path);
  return match ? match[1]! : null;
}

/** 選択中ノードからたどれる上流・下流の集合（データフローハイライト用）。 */
export interface FlowHighlight {
  /** 選択ノード（自身は除く）より上流のノード ID。 */
  upstream: ReadonlySet<string>;
  /** 選択ノード（自身は除く）より下流のノード ID。 */
  downstream: ReadonlySet<string>;
  /** 選択ノード + 上流 + 下流の和集合。 */
  related: ReadonlySet<string>;
}

/**
 * 選択中ノードの入力（上流）と出力先（下流）を再帰的にたどり、関係するノード集合を求める。
 * 選択が空なら、すべて空の集合を返す。
 */
export function relatedNodeIds(nodes: readonly Pick<NodeView, "id" | "inputs">[], selection: readonly string[]): FlowHighlight {
  const selected = new Set(selection);
  if (selected.size === 0) {
    return { upstream: new Set(), downstream: new Set(), related: new Set() };
  }
  const byId = new Map<string, Pick<NodeView, "id" | "inputs">>();
  const children = new Map<string, string[]>();
  for (const node of nodes) byId.set(node.id, node);
  for (const node of nodes) {
    for (const rawSource of Object.values(node.inputs)) {
      if (rawSource === null) continue;
      const source = rawSource.includes(".") ? rawSource.split(".")[0]! : rawSource;
      if (!byId.has(source)) continue;
      let list = children.get(source);
      if (!list) {
        list = [];
        children.set(source, list);
      }
      list.push(node.id);
    }
  }
  const upstream = new Set<string>();
  const upQueue = [...selected];
  while (upQueue.length > 0) {
    const current = upQueue.pop()!;
    const node = byId.get(current);
    if (!node) continue;
    for (const rawSource of Object.values(node.inputs)) {
      if (rawSource === null) continue;
      const source = rawSource.includes(".") ? rawSource.split(".")[0]! : rawSource;
      if (!byId.has(source) || selected.has(source) || upstream.has(source)) continue;
      upstream.add(source);
      upQueue.push(source);
    }
  }
  const downstream = new Set<string>();
  const downQueue = [...selected];
  while (downQueue.length > 0) {
    const current = downQueue.pop()!;
    for (const next of children.get(current) ?? []) {
      if (selected.has(next) || downstream.has(next)) continue;
      downstream.add(next);
      downQueue.push(next);
    }
  }
  const related = new Set<string>([...selected, ...upstream, ...downstream]);
  return { upstream, downstream, related };
}
