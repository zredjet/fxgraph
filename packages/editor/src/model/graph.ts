// ファイルの中身（文字列）から、画面が使う形を作る。
//
// 状態はファイルにしかない（設計の柱 1）。画面は、中身が変わるたびに、ここで全部を作り直す。
// 検証を通らないグラフ（編集の途中の状態）も開くので、形が合わない所は読み飛ばす。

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
  /** ファイルに書かれたままの中身。 */
  raw: JsonObject;
  /**
   * node: ふつうのノード。input: 部品の中の画面に出す、部品の入力（名前と、出力の口だけのノード。SPEC 14.5）。
   */
  kind: "node" | "input";
  /** 入力名から、つないでいるノード ID。つないでいなければ null。 */
  inputs: Record<string, string | null>;
  isOutput: boolean;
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
  /** 中のノード。 */
  nodes: NodeView[];
  /** 中のノードの、ファイルに書かれた位置。 */
  layout: Record<string, [number, number]>;
  /** この部品を使っているノードの ID。ファイルの順。 */
  uses: string[];
}

/** 部品の中を見ているときの、その場所（SPEC 14.5）。 */
export interface ModelScope {
  part: string;
  /**
   * 絵を出す所。部品を使っているノードの ID。その値で、部品の中の絵を出す。
   * どこでも使っていない部品では、絵を出すために、仮に足したノードの ID（ファイルにはない）。それもなければ null。
   */
  site: string | null;
  /** どこでも使っていない部品か。 */
  unused: boolean;
  /** 部品の入力の名前から、絵を出す所で、その入力につないであるノードの ID。つないでいなければ null。 */
  sources: Record<string, string | null>;
}

/** どこでも使っていない部品の絵を出すための、仮のグラフ（SPEC 14.5）。部品を使うノードを 1 つ足して、検証したもの。ファイルには書かない。 */
export interface ShadowGraph {
  part: string;
  /** 仮に足した、部品を使うノードの ID。 */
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
}

export interface GraphModel {
  json: JsonObject;
  description: string;
  canvas: CanvasView;
  params: ParamView[];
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
        ...(typeof entry.label === "string" ? { label: entry.label } : {}),
      });
    } else {
      const type = inferType(entry);
      if (type !== null) result.push({ name, type, value: entry });
    }
  }
  return result;
}

const NO_PARTS: ReadonlyMap<string, NodeDef> = new Map();

function readParts(raw: JsonValue | undefined, defs: ReadonlyMap<string, NodeDef>, nodes: readonly NodeView[]): PartView[] {
  if (!isObject(raw)) return [];
  return Object.entries(raw).flatMap(([name, entry]) => {
    if (!isObject(entry)) return [];
    const rawLabel = typeof entry.label === "string" ? entry.label : "";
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
        // 部品の中に、部品は置けない（SPEC 2.6）。中のノードは、ふつうのノード定義だけで読む。
        nodes: readNodes(entry.nodes, NO_PARTS),
        layout: readLayout(entry.layout),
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
    result.push({ id, type, def, part, raw: entry, kind: "node", inputs, isOutput: type.startsWith("output.") });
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

/** ファイルの中身から、画面が使う形を作る。JSON のオブジェクトとして読めなければ null。 */
export function buildModel(text: string, images: Record<string, ImageEntry> = {}): GraphModel | null {
  const result = validateText(text, registry, {
    image: (path) => {
      const entry = images[path];
      if (entry === undefined) return { error: `画像 "${path}" を読み込んでいます。` };
      return "key" in entry ? { width: entry.width, height: entry.height } : entry;
    },
  });
  const json = result.json;
  if (!isObject(json)) return null;
  // 編集の操作が、同じ中身をもう一度検証しなくて済むように、部品の定義を覚えておく。
  rememberParts(text, result.parts);
  const canvas = isObject(json.canvas) ? json.canvas : {};
  const size = Array.isArray(canvas.size) ? canvas.size : [];
  const nodes = readNodes(json.nodes, result.parts);
  return {
    json,
    description: typeof json.description === "string" ? json.description : "",
    canvas: {
      width: numberOr(size[0], 1),
      height: numberOr(size[1], 1),
      frames: Math.max(1, Math.round(numberOr(canvas.frames, 1))),
      fps: numberOr(canvas.fps, 24),
      loop: canvas.loop === true,
    },
    params: readParams(json.params),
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
 * site は、絵を出す所（部品を使っているノードの ID）。shadow は、どこでも使っていない部品の、仮のグラフ。
 */
export function scopeModel(model: GraphModel, part: PartView, site: string | null, shadow: ShadowGraph | null): GraphModel {
  const inputs: NodeView[] = part.inputs.map((name) => ({ id: name, type: "", def: undefined, part: null, raw: {}, kind: "input", inputs: {}, isOutput: false }));
  const used = site !== null ? model.nodes.find((node) => node.id === site) : undefined;
  const unused = part.uses.length === 0;
  const stand = unused && shadow?.part === part.name ? shadow : null;
  return {
    ...model,
    nodes: [...inputs, ...part.nodes],
    layout: part.layout,
    compiled: stand ? stand.compiled : model.compiled,
    scope: {
      part: part.name,
      site: stand ? stand.site : used ? used.id : null,
      unused,
      sources: stand ? stand.sources : Object.fromEntries(part.inputs.map((name) => [name, used?.inputs[name] ?? null])),
    },
  };
}

/** そのノードの、検証を通ったグラフでの ID。部品の中のノードは、展開した後の ID（`<絵を出す所>.<中の ID>`。SPEC 2.6）。分からなければ null。 */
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
