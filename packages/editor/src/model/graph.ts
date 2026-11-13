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
  /** ノード定義。種類の名前が違っていれば undefined。 */
  def: NodeDef | undefined;
  /** ファイルに書かれたままの中身。 */
  raw: JsonObject;
  /** 入力名から、つないでいるノード ID。つないでいなければ null。 */
  inputs: Record<string, string | null>;
  isOutput: boolean;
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
  /** ファイルに書かれた位置（人間が動かしたノードだけ）。 */
  layout: Record<string, [number, number]>;
  issues: Issue[];
  errors: Issue[];
  /** 検証を通ったときだけ。 */
  compiled: CompiledGraph | null;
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

function readNodes(raw: JsonValue | undefined): NodeView[] {
  if (!isObject(raw)) return [];
  const result: NodeView[] = [];
  for (const [id, entry] of Object.entries(raw)) {
    if (!isObject(entry)) continue;
    const type = typeof entry.type === "string" ? entry.type : "";
    const def = registry.get(type);
    const inputs: Record<string, string | null> = {};
    for (const name of Object.keys(def?.inputs ?? {})) {
      const source = entry[name];
      inputs[name] = typeof source === "string" ? source : null;
    }
    result.push({ id, type, def, raw: entry, inputs, isOutput: type.startsWith("output.") });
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
  const canvas = isObject(json.canvas) ? json.canvas : {};
  const size = Array.isArray(canvas.size) ? canvas.size : [];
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
    nodes: readNodes(json.nodes),
    layout: readLayout(json.layout),
    issues: result.issues,
    errors: result.issues.filter((issue) => issue.severity === "error"),
    compiled: result.graph,
  };
}

/** 問題の場所（`nodes.glow.radius` など）から、ノード ID を取り出す。ノードの中の問題でなければ null。 */
export function issueNode(issue: Issue): string | null {
  const match = /^nodes\.([a-zA-Z0-9_]+)/.exec(issue.path);
  return match ? match[1]! : null;
}
