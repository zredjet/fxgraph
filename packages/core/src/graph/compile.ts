// 検証（SPEC 12 章）。JSON を調べ、問題をすべて集め、エラーがなければレンダラ用の形（CompiledGraph）にする。
// 規則はノード定義から作る。ノードごとの手書きの規則はここに置かない。

import { constParams, isAnimatable, type ColorParam, type NodeDef, type NumberParam, type ParamDef, type Vec2Param } from "../nodes/define";
import { COLOR_FORMATS, NAMED_COLORS, parseColor, premultiply } from "./color";
import {
  COLOR_EXPR_FUNCTIONS,
  colorLocals,
  evalAst,
  evalColorAst,
  exprLocals,
  isConstantColor,
  isConstantExpr,
  parseColorExpr,
  parseExpr,
  type ColorAst,
  type ExprAst,
  type ExprProblem,
  type ExprScope,
} from "./expr";
import { parseJson } from "./json";
import { resolveParams, timeAt } from "./resolve";
import { suggest } from "./suggest";
import {
  EASE_NAMES,
  PARAM_TYPES,
  type CompiledCanvas,
  type CompiledGraph,
  type CompiledNode,
  type EaseName,
  type GradientStop,
  type Issue,
  type JsonObject,
  type JsonValue,
  type KeyFrame,
  type Lerpable,
  type ParamType,
  type Rgba,
  type ValueExpr,
} from "./types";

export type Registry = ReadonlyMap<string, NodeDef>;

export interface ImageInfo {
  width: number;
  height: number;
}

export interface CompileOptions {
  /** 描画結果として読み出すノード。省略すると、出力ノードの in（`render --node` が使う）。 */
  target?: string;
  /**
   * file 型のパラメータが指す画像を調べる。読めなければ、理由を返す。
   * 省略すると、ファイルがあるかどうかを調べない（パスの形だけを調べる）。
   */
  image?: (path: string) => ImageInfo | { error: string; hint?: string };
}

export interface CompileResult {
  issues: Issue[];
  /** エラーが 1 件でもあれば null。 */
  graph: CompiledGraph | null;
}

const NAME = /^[a-z][a-zA-Z0-9_]*$/;
const TOP_KEYS = ["version", "description", "canvas", "params", "nodes", "layout"];
const CANVAS_KEYS = ["size", "frames", "fps", "loop"];
const PARAM_KEYS = ["type", "value", "min", "max", "label"];

type ConstValue = number | boolean | readonly number[];

interface GraphParam {
  type: ParamType;
  value: ConstValue;
  /** GUI のスライダー範囲。number と int だけが持つ。 */
  min?: number;
  max?: number;
}

/** 式の中で使える、同じノードのパラメータ名。t と名前を使えない場所では null。 */
type Locals = ExprScope["locals"];

const PLAIN_REF = /^\$[A-Za-z_][A-Za-z0-9_]*$/;
const REF = /\$([A-Za-z_][A-Za-z0-9_]*)/g;
/** 画像のパスに使えない形。絶対パス、ホームディレクトリ、URL、ドライブ文字。 */
const BAD_PATH = /^(?:\/|~|[A-Za-z][A-Za-z0-9+.-]*:)/;

/** メッセージに入れる数値。桁を落として読みやすくする。 */
function fmt(value: number): string {
  return String(Number(value.toPrecision(6)));
}

interface NodeEntry {
  id: string;
  path: string;
  raw: JsonObject;
  def: NodeDef | null;
}

const WANT: Record<ParamType, string> = {
  number: "数値",
  int: "整数",
  bool: "true か false",
  vec2: "[x, y] の形の数値 2 つ",
  color: `色（${COLOR_FORMATS} のどれか）`,
};

/**
 * 色を書く場所の文字列を、色の式（SPEC 3.6）として読むか。
 * 英数字だけの文字列は、色の値の書き損じ（"ffb347"、"white"、"#12345"）として扱い、式としては読まない。
 */
function isColorExpr(text: string): boolean {
  const trimmed = text.trim();
  return trimmed !== "" && (!/^#?[A-Za-z0-9_]*$/.test(trimmed) || (COLOR_EXPR_FUNCTIONS as readonly string[]).includes(trimmed));
}

function toRgba(value: readonly number[]): Rgba {
  return [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 0];
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntIn(value: JsonValue | undefined, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isEase(value: JsonValue | undefined): value is EaseName {
  return typeof value === "string" && (EASE_NAMES as readonly string[]).includes(value);
}

/** メッセージに入れるための、値の短い表記。 */
function show(value: JsonValue | undefined): string {
  if (value === undefined) return "なし";
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

function rangeText(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return `${min}〜${max}`;
  return min !== undefined ? `${min} 以上` : `${max} 以下`;
}

/** 型が違うときの直し方。1 つに決まる場合だけ返す。 */
function typeHint(kind: ParamType, raw: JsonValue): string | undefined {
  if (typeof raw !== "string") return undefined;
  if ((kind === "number" || kind === "int") && raw.trim() !== "" && Number.isFinite(Number(raw))) {
    return `引用符を外して ${Number(raw)} と書く。`;
  }
  if (kind === "color" && /^(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(raw)) return `"#${raw}" と書く。`;
  if (kind === "color" && Object.hasOwn(NAMED_COLORS, raw.toLowerCase())) return `"${NAMED_COLORS[raw.toLowerCase()]}" と書く。`;
  if (kind === "bool" && (raw === "true" || raw === "false")) return `引用符を外して ${raw} と書く。`;
  return undefined;
}

/** JSON の中の `$名前` をすべて集める。式の中のものも含む。comment は見ない。 */
function collectRefs(value: JsonValue, into: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(REF)) into.add(match[1]!);
  } else if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, into);
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key !== "comment") collectRefs(item, into);
    }
  }
}

class Compiler {
  issues: Issue[] = [];
  private readonly params = new Map<string, GraphParam>();
  /** 定義に誤りがあった params。参照した側で同じ誤りを重ねて報告しないために覚えておく。 */
  private readonly brokenParams = new Set<string>();
  /** 命名規則に合わないノード ID について、「直した後の名前 → 元の ID」。直した後の名前での参照を通すために覚えておく。 */
  private readonly nodeAliases = new Map<string, string>();

  constructor(
    private readonly registry: Registry,
    private readonly options: CompileOptions = {},
  ) {}

  private hasErrors(): boolean {
    return this.issues.some((issue) => issue.severity === "error");
  }

  private error(code: string, path: string, message: string, hint?: string): void {
    this.issues.push({ severity: "error", code, path, message, ...(hint ? { hint } : {}) });
  }

  private warn(code: string, path: string, message: string, hint?: string): void {
    this.issues.push({ severity: "warning", code, path, message, ...(hint ? { hint } : {}) });
  }

  /**
   * 未知のキーを報告する。近い候補があれば直し方に示し、その候補を返す。
   * 候補がなければ、使えるキーの一覧をメッセージに足す（この出力だけで直せるようにするため）。
   */
  private unknownKey(path: string, key: string, message: string, candidates: readonly string[]): string | null {
    const near = suggest(key, candidates);
    if (near) this.error("E_UNKNOWN_KEY", path, message, `"${near}" を使う。`);
    else this.error("E_UNKNOWN_KEY", path, `${message}使えるのは ${candidates.join("、")} です。`);
    return near;
  }

  compile(json: JsonValue): CompiledGraph | null {
    if (!isObject(json)) {
      this.error("E_STRUCTURE", "", "グラフ全体は { } で囲んだオブジェクトで書きます。");
      return null;
    }
    for (const key of Object.keys(json)) {
      if (!TOP_KEYS.includes(key)) this.unknownKey(key, key, `グラフに "${key}" というキーはありません。`, TOP_KEYS);
    }
    if (json.version !== 1) {
      const message = json.version === undefined ? "version がありません。" : `version ${show(json.version)} には対応していません。`;
      this.error("E_VERSION", "version", message, '"version": 1 と書く。');
    }
    if (json.description !== undefined && typeof json.description !== "string") {
      this.error("E_TYPE", "description", `description には文字列が必要です（実際は ${show(json.description)}）。`);
    }
    // layout は GUI だけが使う。中身は見ない（SPEC 2.5）。

    const canvas = this.canvas(json.canvas);
    this.readParams(json.params);
    const entries = this.readNodes(json.nodes);
    if (!entries) return null;

    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const compiled: Record<string, CompiledNode> = {};
    for (const entry of entries) {
      if (entry.def) compiled[entry.id] = this.node(entry, entry.def, byId, canvas);
    }

    const outputs = entries.filter((entry) => entry.def?.impl.kind === "output").map((entry) => compiled[entry.id]!);
    let source: string | null = null;
    if (outputs.length === 0) {
      this.error("E_OUTPUT", "nodes", "出力ノードがありません。", '"out": { "type": "output.spritesheet", "in": "<最後のノードの ID>" } を足す。');
    } else {
      let consistent = true;
      // 種類ごとに 1 つまで。
      const byType = new Map<string, string[]>();
      for (const output of outputs) byType.set(output.type, [...(byType.get(output.type) ?? []), output.id]);
      for (const [type, ids] of byType) {
        if (ids.length < 2) continue;
        const list = ids.map((id) => `"${id}"`).join("、");
        this.error("E_OUTPUT", `nodes.${ids[1]}`, `${type} が ${ids.length} 個あります（${list}）。出力ノードは、種類ごとに 1 個までです。`);
        consistent = false;
      }
      // どの出力ノードも、同じノードを in にする。描画は 1 回で、同じ絵を別の形式で書き出す。
      const wired = outputs.flatMap((output) => {
        const input = Object.values(output.inputs).find((id) => id !== null);
        return input ? [{ id: output.id, input }] : [];
      });
      const first = wired[0];
      const other = wired.find(({ input }) => input !== first?.input);
      if (other) {
        const list = wired.map(({ id, input }) => `"${id}" は "${input}"`).join("、");
        this.error("E_OUTPUT", `nodes.${other.id}.in`, `出力ノードの in がそろっていません（${list}）。どの出力ノードも、同じノードを in にします。`);
        consistent = false;
      }
      if (consistent && first) source = first.input;
    }
    /** 出力ノードの in。途中のノードを描くとき（target）も、ここは変えない。 */
    const outputSource = source;
    const { target } = this.options;
    if (target !== undefined) {
      const node = compiled[target];
      if (!node || this.registry.get(node.type)?.impl.kind === "output") {
        this.error("E_BAD_REF", "", `描画するノード "${target}" は、グラフにないか、出力ノードです。`);
        source = null;
      } else {
        source = target;
      }
    }

    const hasCycle = this.cycles(compiled);

    /** start からたどれるノードの評価順。start 自身を最後に含む。 */
    const orderFrom = (start: string): { order: string[]; visited: Set<string> } => {
      const order: string[] = [];
      const visited = new Set<string>();
      const visit = (id: string): void => {
        const node = compiled[id];
        if (!node || visited.has(id)) return;
        visited.add(id);
        for (const input of Object.values(node.inputs)) if (input) visit(input);
        order.push(id);
      };
      visit(start);
      return { order, visited };
    };

    let order: string[] = [];
    let pacers: string[] = [];
    if (source !== null && !hasCycle) {
      const reached = orderFrom(source);
      order = reached.order;
      const { visited } = reached;
      // 出力につながる、状態を持つノード。途中のノードを描くときも、出力からたどって決める。
      const toOutput = outputSource === null ? [] : outputSource === source ? order : orderFrom(outputSource).order;
      pacers = toOutput.filter((id) => this.registry.get(compiled[id]!.type)?.stateful === true);
      // エラーがあるときは調べない。接続先の打ち間違いなどで、つながるはずのノードまで警告になる。
      // 途中のノードを描くとき（target）も調べない。そのノードより後ろは、使われなくて当然なので。
      if (target === undefined && !this.hasErrors()) {
        for (const entry of entries) {
          if (entry.def?.impl.kind !== "output" && !visited.has(entry.id)) {
            this.warn("W_UNREACHABLE", entry.path, `ノード "${entry.id}" は出力につながっていません。描画には使われません。`);
          }
        }
      }
    }

    const used = new Set<string>();
    collectRefs(json.nodes ?? null, used);
    for (const name of this.params.keys()) {
      if (!used.has(name)) this.warn("W_UNUSED_PARAM", `params.${name}`, `params の "${name}" は、どのノードからも参照されていません。`);
    }

    if (!this.hasErrors()) {
      for (const entry of entries) if (entry.def) this.sliderEnds(entry, entry.def, byId, canvas);
    }

    if (!canvas || source === null || this.hasErrors()) return null;
    return { canvas, nodes: compiled, order, outputs, source, pacers };
  }

  /**
   * params をスライダーの端（min、max）にしても、このノードがエラーにならないかを調べる（W_PARAM_RANGE）。
   * 既定値でしか調べないと、人間がスライダーを動かしたときに初めてエラーになる。
   * 調べるのは端の組み合わせだけなので、途中の値でだけ外れる式は見つけられない。
   */
  private sliderEnds(entry: NodeEntry, def: NodeDef, byId: Map<string, NodeEntry>, canvas: CompiledCanvas | null): void {
    const refs = new Set<string>();
    collectRefs(entry.raw, refs);
    type End = { name: string; value: number; label: string };
    const ranged: End[][] = [];
    for (const name of refs) {
      const param = this.params.get(name);
      if (!param || (param.type !== "number" && param.type !== "int") || typeof param.value !== "number") continue;
      const isInt = param.type === "int";
      const ends: End[] = [];
      if (param.min !== undefined && param.min < param.value) ends.push({ name, value: isInt ? Math.ceil(param.min) : param.min, label: "min" });
      if (param.max !== undefined && param.max > param.value) ends.push({ name, value: isInt ? Math.floor(param.max) : param.max, label: "max" });
      if (ends.length > 0) ranged.push(ends);
    }
    if (ranged.length === 0) return;

    // 1 つずつ端にする場合を先に調べる。原因の params を 1 つに絞って示せる。その後で、同時に端にする組み合わせ。
    const settings: End[][] = ranged.flatMap((ends) => ends.map((end) => [end]));
    if (ranged.length > 1 && ranged.length <= 4) {
      let combos: End[][] = [[]];
      for (const ends of ranged) combos = combos.flatMap((combo) => ends.map((end) => [...combo, end]));
      settings.push(...combos);
    }

    const reported = new Set<string>();
    for (const setting of settings) {
      const saved = setting.map(({ name }) => [name, this.params.get(name)!] as const);
      for (const { name, value } of setting) this.params.set(name, { ...this.params.get(name)!, value });
      const outer = this.issues;
      this.issues = [];
      this.node(entry, def, byId, canvas);
      const errors = this.issues.filter((issue) => issue.severity === "error");
      this.issues = outer;
      for (const [name, param] of saved) this.params.set(name, param);
      for (const issue of errors) {
        if (reported.has(issue.path)) continue;
        reported.add(issue.path);
        const what = setting.map(({ name, value, label }) => `"${name}" を ${value}（${label}）`).join("、");
        this.warn(
          "W_PARAM_RANGE",
          issue.path,
          `params の ${what}にすると、エラーになります: ${issue.message} params の min、max を狭めるか、式を clamp(式, 下限, 上限) で囲みます。`,
        );
      }
    }
  }

  // ---- canvas ----

  private canvas(raw: JsonValue | undefined): CompiledCanvas | null {
    if (raw === undefined) {
      this.error("E_CANVAS", "canvas", "canvas がありません。", '"canvas": { "size": [128, 128], "frames": 16 } のように書く。');
      return null;
    }
    if (!isObject(raw)) {
      this.error("E_CANVAS", "canvas", `canvas は { "size": ..., "frames": ... } の形で書きます（実際は ${show(raw)}）。`);
      return null;
    }
    const renamed = new Set<string>();
    for (const key of Object.keys(raw)) {
      if (CANVAS_KEYS.includes(key)) continue;
      const near = this.unknownKey(`canvas.${key}`, key, `canvas に "${key}" というキーはありません。`, CANVAS_KEYS);
      if (near) renamed.add(near);
    }
    let ok = true;
    const bad = (key: string, rule: string): void => {
      ok = false;
      if (raw[key] !== undefined) {
        this.error("E_CANVAS", `canvas.${key}`, `${key} は${rule}（実際は ${show(raw[key])}）。`);
      } else if (!renamed.has(key)) {
        // 名前の間違いとして報告済みのキーは、「ない」と重ねて言わない。
        this.error("E_CANVAS", `canvas.${key}`, `${key} がありません。${key} は${rule}。`);
      }
    };
    const size = raw.size;
    let width = 0;
    let height = 0;
    if (Array.isArray(size) && size.length === 2 && isIntIn(size[0], 1, 2048) && isIntIn(size[1], 1, 2048)) {
      width = size[0];
      height = size[1];
    } else {
      bad("size", " [幅, 高さ] で、各 1〜2048 の整数です");
    }
    let frames = 0;
    if (isIntIn(raw.frames, 1, 256)) frames = raw.frames;
    else bad("frames", " 1〜256 の整数です");
    let fps = 24;
    if (raw.fps !== undefined) {
      if (typeof raw.fps === "number" && raw.fps >= 1 && raw.fps <= 60) fps = raw.fps;
      else bad("fps", " 1〜60 の数値です");
    }
    let loop = false;
    if (raw.loop !== undefined) {
      if (typeof raw.loop === "boolean") loop = raw.loop;
      else bad("loop", " true か false です");
    }
    return ok ? { width, height, frames, fps, loop } : null;
  }

  // ---- params ----

  private readParams(raw: JsonValue | undefined): void {
    if (raw === undefined) return;
    if (!isObject(raw)) {
      this.error("E_TYPE", "params", `params は { "名前": 値 } の形で書きます（実際は ${show(raw)}）。`);
      return;
    }
    for (const [name, value] of Object.entries(raw)) {
      const path = `params.${name}`;
      if (!NAME.test(name)) {
        const candidate = this.nameError(path, "params の名前", name);
        this.brokenParams.add(name);
        // 直した後の名前での参照は、ここで報告した誤りの続きなので、「ない」と重ねて言わない。
        if (candidate) this.brokenParams.add(candidate);
        continue;
      }
      const param = this.readParam(value, path);
      if (param) this.params.set(name, param);
      else this.brokenParams.add(name);
    }
  }

  /** 命名規則に合わない名前を報告する。直した後の名前が決まるなら、それを返す。 */
  private nameError(path: string, what: string, name: string): string | null {
    const cleaned = name.replace(/[^a-zA-Z0-9_]/g, "");
    const candidate = cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
    const valid = NAME.test(candidate);
    this.error("E_NAME", path, `${what} "${name}" は使えません。英小文字で始め、英数字と _ だけを使います。`, valid ? `"${candidate}" にする。` : undefined);
    return valid ? candidate : null;
  }

  private readParam(raw: JsonValue, path: string): GraphParam | null {
    // 短い書き方。型は値から決まる（SPEC 2.3）。
    if (!isObject(raw)) {
      let type: ParamType;
      if (typeof raw === "number") type = "number";
      else if (typeof raw === "boolean") type = "bool";
      else if (Array.isArray(raw)) type = "vec2";
      else if (typeof raw === "string" && raw.startsWith("#")) type = "color";
      else if (typeof raw === "string" && (raw.startsWith("$") || isColorExpr(raw))) {
        // params は定数（SPEC 2.3）。ほかの params の参照も、式（3.4、3.6）も書けない。
        this.error("E_TYPE", path, `params の値に、"$名前" や式は書けません（実際は ${show(raw)}）。params は定数です。`, "値を直接書く。計算は、ノードのパラメータの側に式で書く。");
        return null;
      } else {
        const hint = typeof raw === "string" ? typeHint("color", raw) : undefined;
        this.error("E_TYPE", path, `params の値は、数値、真偽値、[x, y]、"#rrggbb" などの色、または { "type": ..., "value": ... } です（実際は ${show(raw)}）。`, hint);
        return null;
      }
      const value = this.constant(type, raw, path, false);
      return value === null ? null : { type, value };
    }

    // 長い書き方。
    if ("from" in raw || "to" in raw || "keys" in raw) {
      this.error("E_TYPE", path, "params にアニメーションは書けません。", '定数にする。動かす値はノードのパラメータに書き、その from や to から "$名前" で参照する。');
      return null;
    }
    let ok = true;
    for (const key of Object.keys(raw)) {
      if (!PARAM_KEYS.includes(key)) {
        this.unknownKey(`${path}.${key}`, key, `params の定義に "${key}" というキーはありません。`, PARAM_KEYS);
        ok = false;
      }
    }
    const type = raw.type;
    if (typeof type !== "string" || !(PARAM_TYPES as readonly string[]).includes(type)) {
      const near = typeof type === "string" ? suggest(type, PARAM_TYPES) : null;
      this.error("E_TYPE", `${path}.type`, `type は ${PARAM_TYPES.join("、")} のどれかです（実際は ${show(type)}）。`, near ? `"${near}" を使う。` : undefined);
      return null;
    }
    if (raw.value === undefined) {
      this.error("E_TYPE", `${path}.value`, "value がありません。");
      return null;
    }
    const value = this.constant(type as ParamType, raw.value, `${path}.value`, false);
    for (const key of ["min", "max"] as const) {
      if (raw[key] !== undefined && typeof raw[key] !== "number") {
        this.error("E_TYPE", `${path}.${key}`, `${key} には数値が必要です（実際は ${show(raw[key])}）。`);
        ok = false;
      }
    }
    if (raw.label !== undefined && typeof raw.label !== "string") {
      this.error("E_TYPE", `${path}.label`, `label には文字列が必要です（実際は ${show(raw.label)}）。`);
      ok = false;
    }
    if (value === null || !ok) return null;
    const { min, max } = raw;
    if (typeof value === "number" && ((typeof min === "number" && value < min) || (typeof max === "number" && value > max))) {
      const range = rangeText(typeof min === "number" ? min : undefined, typeof max === "number" ? max : undefined);
      this.warn("W_RANGE", `${path}.value`, `値 ${value} が、この params の min〜max（${range}）の外にあります。値はそのまま使います。`);
    }
    return { type: type as ParamType, value, ...(typeof min === "number" ? { min } : {}), ...(typeof max === "number" ? { max } : {}) };
  }

  // ---- nodes ----

  private readNodes(raw: JsonValue | undefined): NodeEntry[] | null {
    if (raw === undefined) {
      this.error("E_STRUCTURE", "nodes", "nodes がありません。");
      return null;
    }
    if (!isObject(raw)) {
      this.error("E_STRUCTURE", "nodes", `nodes は { "ノード ID": { "type": ... } } の形で書きます（実際は ${show(raw)}）。`);
      return null;
    }
    const entries: NodeEntry[] = [];
    for (const [id, node] of Object.entries(raw)) {
      const path = `nodes.${id}`;
      if (!NAME.test(id)) {
        const candidate = this.nameError(path, "ノード ID", id);
        if (candidate) this.nodeAliases.set(candidate, id);
      }
      if (!isObject(node)) {
        this.error("E_STRUCTURE", path, `ノード "${id}" は { "type": ... } の形で書きます（実際は ${show(node)}）。`);
        continue;
      }
      const type = node.type;
      let def: NodeDef | null = null;
      if (typeof type !== "string") {
        const message = type === undefined ? `ノード "${id}" に type がありません。` : `type には、ノードの種類を文字列で書きます（実際は ${show(type)}）。`;
        this.error("E_UNKNOWN_TYPE", `${path}.type`, message, "`fxgraph nodes` で使える種類を確かめる。");
      } else {
        def = this.registry.get(type) ?? null;
        if (!def) {
          const types = [...this.registry.keys()];
          const near = suggest(type, types);
          if (near) {
            this.error("E_UNKNOWN_TYPE", `${path}.type`, `"${type}" というノードの種類はありません。`, `"${near}" を使う。`);
            // 候補が 1 つに決まるときは、その種類として中身も調べる。
            // type を直した後で初めて出るエラーと、「出力ノードがない」という連鎖するエラーを減らすため。
            def = this.registry.get(near) ?? null;
          } else {
            const category = type.includes(".") ? type.slice(0, type.indexOf(".") + 1) : "";
            const same = category === "" ? [] : types.filter((candidate) => candidate.startsWith(category));
            const list = same.length > 0 ? `"${category}" で始まる種類は ${same.join("、")} です。` : "";
            this.error("E_UNKNOWN_TYPE", `${path}.type`, `"${type}" というノードの種類はありません。${list}`, "`fxgraph nodes` で使える種類を確かめる。");
          }
        }
      }
      entries.push({ id, path, raw: node, def });
    }
    return entries;
  }

  private node(entry: NodeEntry, def: NodeDef, byId: Map<string, NodeEntry>, canvas: CompiledCanvas | null): CompiledNode {
    const { id, path, raw } = entry;
    const allowed = [...Object.keys(def.inputs), ...Object.keys(def.params), "comment"];
    const renamed = new Set<string>();
    for (const key of Object.keys(raw)) {
      if (key === "type" || key === "comment") continue;
      if (!(key in def.inputs) && !(key in def.params)) {
        const near = this.unknownKey(`${path}.${key}`, key, `ノード "${id}"（${def.type}）に "${key}" というパラメータはありません。`, allowed);
        if (near) renamed.add(near);
      }
    }
    const movable = Object.entries(def.params)
      .filter(([, paramDef]) => isAnimatable(paramDef))
      .map(([name]) => name);
    if (raw.comment !== undefined && typeof raw.comment !== "string") {
      this.error("E_TYPE", `${path}.comment`, `comment には文字列が必要です（実際は ${show(raw.comment)}）。`);
    }

    const inputs: Record<string, string | null> = {};
    for (const [name, input] of Object.entries(def.inputs)) {
      const value = raw[name];
      const inputPath = `${path}.${name}`;
      inputs[name] = null;
      if (value === undefined) {
        // 名前の間違いとして報告済みの入力は、「つながっていない」と重ねて言わない。
        if (!input.optional && !renamed.has(name)) {
          this.error("E_MISSING_INPUT", inputPath, `ノード "${id}"（${def.type}）の入力 "${name}" がつながっていません。`, `"${name}": "<接続元のノード ID>" を足す。`);
        }
        continue;
      }
      if (typeof value !== "string" || value.startsWith("$")) {
        this.error("E_TYPE", inputPath, `入力 "${name}" には、接続元のノード ID を文字列で書きます（実際は ${show(value)}）。`);
        continue;
      }
      const target = byId.get(value) ?? byId.get(this.nodeAliases.get(value) ?? "");
      if (!target) {
        const near = suggest(value, [...byId.keys()].filter((other) => other !== id));
        this.error("E_BAD_REF", inputPath, `入力 "${name}" が指す "${value}" というノードはありません。`, near ? `"${near}" を使う。` : undefined);
        continue;
      }
      if (target.def?.impl.kind === "output") {
        this.error("E_BAD_REF", inputPath, `"${value}" は出力ノードなので、ほかのノードの入力にはできません。`);
        continue;
      }
      // 直した後の名前で参照されていた場合も、実際の ID でつなぐ。
      inputs[name] = target.id;
    }

    // 式の中で使える名前。同じノードの number と int のパラメータ（SPEC 3.4）。
    const numeric = Object.entries(def.params)
      .filter(([, paramDef]) => paramDef.kind === "number" || paramDef.kind === "int")
      .map(([name]) => name);
    const locals: Locals = { numeric, others: [...Object.keys(def.params).filter((name) => !numeric.includes(name)), ...Object.keys(def.inputs)] };

    const params: Record<string, ValueExpr> = {};
    for (const [name, paramDef] of Object.entries(def.params)) {
      const value = raw[name];
      if (value === undefined && paramDef.kind === "file") {
        // file には既定値がない。名前の間違いとして報告済みなら、重ねて言わない。
        if (!renamed.has(name)) {
          this.error("E_MISSING_PARAM", `${path}.${name}`, `ノード "${id}"（${def.type}）の "${name}" がありません。${paramDef.doc}`, `"${name}": "<画像のパス>" を足す。`);
        }
        continue;
      }
      const expr = value === undefined ? defaultExpr(def, name, paramDef) : this.param(paramDef, value, `${path}.${name}`, name, movable, locals);
      if (expr) params[name] = expr;
    }
    if (Object.keys(params).length === Object.keys(def.params).length) this.dynamicParams({ id, type: def.type, inputs, params }, def, path, canvas);

    if (def.check && canvas) {
      for (const issue of def.check({ canvas, params: constParams(params) })) {
        this.error(issue.code, issue.path, issue.message, issue.hint);
      }
    }
    return { id, type: def.type, inputs, params };
  }

  /**
   * 式（t や、同じノードの別のパラメータを使うもの）を持つノードを調べる。
   * 式どうしの循環と、全フレームでの値（数値になるか、範囲に入っているか）を見る。
   */
  private dynamicParams(node: CompiledNode, def: NodeDef, path: string, canvas: CompiledCanvas | null): void {
    const dynamic = Object.entries(node.params).flatMap(([name, expr]) => {
      if (expr.kind === "expr") return [{ name, deps: expr.parts.reduce((into, part) => exprLocals(part, into), new Set<string>()) }];
      if (expr.kind === "colorExpr") return [{ name, deps: colorLocals(expr.color) }];
      return [];
    });
    if (dynamic.length === 0) return;

    const deps = new Map(dynamic.map((entry) => [entry.name, entry.deps]));
    const state = new Map<string, "visiting" | "done">();
    const stack: string[] = [];
    let cyclic = false;
    const visit = (name: string): void => {
      state.set(name, "visiting");
      stack.push(name);
      for (const dep of deps.get(name) ?? []) {
        if (state.get(dep) === "visiting") {
          if (!cyclic) {
            const members = stack.slice(stack.indexOf(dep));
            this.error("E_EXPR", `${path}.${dep}`, `式が循環しています: ${[...members, dep].join(" → ")}（矢印は参照の向き）。どれか 1 つを、ほかのパラメータを使わない値にします。`);
          }
          cyclic = true;
        } else if (!state.has(dep) && deps.has(dep)) {
          visit(dep);
        }
      }
      stack.pop();
      state.set(name, "done");
    };
    for (const { name } of dynamic) if (!state.has(name)) visit(name);
    if (cyclic || !canvas) return;

    // エラーと警告は、パラメータごとに最初の 1 フレームだけ報告する。
    const failed = new Set<string>();
    const warned = new Set<string>();
    for (let frame = 0; frame < canvas.frames; frame++) {
      const time = timeAt(frame, canvas);
      const values = resolveParams(node, time);
      for (const { name } of dynamic) {
        if (failed.has(name)) continue;
        const value = values[name];
        const list = typeof value === "number" ? [value] : Array.isArray(value) ? (value as readonly number[]) : [];
        const paramDef = def.params[name]!;
        const where = `フレーム ${frame}（t = ${fmt(time.t)}）`;
        if (list.some((item) => !Number.isFinite(item))) {
          this.error("E_EXPR", `${path}.${name}`, `"${name}" の式の結果が、${where}で数値になりません。0 での割り算や、負の数の sqrt がないか確かめます。`);
          failed.add(name);
        } else if (paramDef.kind === "number" && typeof value === "number") {
          const { hardMin, hardMax, min, max } = paramDef;
          if ((hardMin !== undefined && value < hardMin) || (hardMax !== undefined && value > hardMax)) {
            this.error("E_RANGE", `${path}.${name}`, `"${name}" に書けるのは ${rangeText(hardMin, hardMax)} です（${where}で ${fmt(value)}）。`, "式を clamp(式, 下限, 上限) で囲む。");
            failed.add(name);
          } else if (!warned.has(name) && ((min !== undefined && value < min) || (max !== undefined && value > max))) {
            this.warn("W_RANGE", `${path}.${name}`, `"${name}" の目安は ${rangeText(min, max)} です（${where}で ${fmt(value)}）。値はそのまま使います。`);
            warned.add(name);
          }
        }
      }
    }
  }

  /** 循環を探して報告する。1 つでもあれば true。 */
  private cycles(nodes: Record<string, CompiledNode>): boolean {
    const state = new Map<string, "visiting" | "done">();
    const stack: string[] = [];
    const reported = new Set<string>();
    const visit = (id: string): void => {
      state.set(id, "visiting");
      stack.push(id);
      for (const source of Object.values(nodes[id]?.inputs ?? {})) {
        if (!source || !nodes[source]) continue;
        const sourceState = state.get(source);
        if (sourceState === "visiting") {
          // stack は「使う側 → 使われる側」の順。画像の流れに沿って読めるよう、逆にたどって示す。
          const members = stack.slice(stack.indexOf(source));
          const key = [...members].sort().join(",");
          if (!reported.has(key)) {
            reported.add(key);
            const first = members[0]!;
            const flow = [first, ...members.slice(1).reverse(), first];
            this.error("E_CYCLE", `nodes.${first}`, `循環があります: ${flow.join(" → ")}（矢印は画像の流れ）。`);
          }
        } else if (sourceState === undefined) {
          visit(source);
        }
      }
      stack.pop();
      state.set(id, "done");
    };
    for (const id of Object.keys(nodes)) {
      if (!state.has(id)) visit(id);
    }
    return reported.size > 0;
  }

  // ---- 値 ----

  /** ノードのパラメータ 1 つを読む。movable は、同じノードでアニメーションを書けるパラメータの名前。 */
  param(def: ParamDef, raw: JsonValue, path: string, name: string, movable: readonly string[] = [], locals: Locals = null): ValueExpr | null {
    const others = movable.length > 0 ? `このノードで動かせるのは ${movable.join("、")} です。` : "";
    switch (def.kind) {
      case "number":
      case "vec2":
      case "color": {
        if (isObject(raw)) {
          if (!isAnimatable(def)) {
            this.error("E_TYPE", path, `"${name}" にはアニメーション（tween、keys）を書けません。${others}`, "定数を書く。");
            return null;
          }
          return this.animation(def, raw, path, name);
        }
        // 式（SPEC 3.4）。t と同じノードのパラメータ名は、動かせるパラメータでだけ使える。
        const scope = isAnimatable(def) ? locals : null;
        if (def.kind === "number" && typeof raw === "string" && !raw.startsWith("#")) {
          const result = this.expression(raw, path, scope);
          if (result === null) return null;
          if (typeof result !== "number") return { kind: "expr", parts: [result] };
          this.range(def, result, path, name);
          return { kind: "const", value: result };
        }
        if (def.kind === "vec2" && Array.isArray(raw) && raw.length === 2 && raw.some((item) => typeof item === "string")) {
          const parts = raw.map((item, i) => this.numeric(item, `${path}[${i}]`, name, scope));
          if (parts.includes(null)) return null;
          if (parts.every((part) => typeof part === "number")) return { kind: "const", value: parts as number[] };
          return { kind: "expr", parts: parts.map((part): ExprAst => (typeof part === "number" ? { op: "num", value: part } : part!)) };
        }
        // 色の式（SPEC 3.6）。t と同じノードのパラメータ名を使える場所は、数値の式と同じ。
        if (def.kind === "color" && typeof raw === "string" && !PLAIN_REF.test(raw) && parseColor(raw) === null && isColorExpr(raw)) {
          const result = this.colorExpression(raw, path, scope);
          if (result === null) return null;
          return "op" in result ? { kind: "colorExpr", color: result } : { kind: "const", value: result };
        }
        const value = this.constant(def.kind, raw, path, true, name);
        if (value === null) return null;
        this.range(def, value, path, name);
        return { kind: "const", value };
      }
      case "int":
      case "bool": {
        if (isObject(raw)) {
          this.error("E_TYPE", path, `"${name}"（${def.kind}）にはアニメーション（tween、keys）を書けません。${others}`, "定数を書く。");
          return null;
        }
        const value = this.constant(def.kind, raw, path, true, name);
        if (value === null) return null;
        this.range(def, value, path, name);
        return { kind: "const", value };
      }
      case "enum": {
        if (typeof raw !== "string" || !def.options.includes(raw)) {
          const options = def.options.map((option) => `"${option}"`).join("、");
          const near = typeof raw === "string" ? suggest(raw, def.options) : null;
          this.error("E_TYPE", path, `"${name}" に書けるのは ${options} です（実際は ${show(raw)}）。`, near ? `"${near}" を使う。` : undefined);
          return null;
        }
        return { kind: "const", value: def.options.indexOf(raw) };
      }
      case "gradient":
        return this.gradient(raw, path, name);
      case "file":
        return this.file(raw, path, name);
    }
  }

  /** 画像のパス（SPEC 3.5）。グラフファイルのあるフォルダからの相対パスで、PNG だけ。 */
  private file(raw: JsonValue, path: string, name: string): ValueExpr | null {
    if (typeof raw !== "string" || raw === "") {
      this.error("E_TYPE", path, `"${name}" には、画像のパスを文字列で書きます（実際は ${show(raw)}）。`);
      return null;
    }
    if (raw.startsWith("$")) {
      this.error("E_TYPE", path, `"${name}" には params を書けません。画像のパスを直接書きます。`);
      return null;
    }
    if (BAD_PATH.test(raw) || raw.includes("\\")) {
      const hint = raw.includes("\\") && !BAD_PATH.test(raw) ? `"${raw.replaceAll("\\", "/")}" と書く。` : undefined;
      this.error("E_IMAGE", path, `画像のパスは、グラフファイルのあるフォルダからの相対パスで、区切りは "/" にします。絶対パスと URL は書けません（実際は ${show(raw)}）。`, hint);
      return null;
    }
    if (!/\.png$/i.test(raw)) {
      this.error("E_IMAGE", path, `読み込めるのは PNG だけです（実際は ${show(raw)}）。`, "画像を PNG に変換する。");
      return null;
    }
    const info = this.options.image ? this.options.image(raw) : { width: 0, height: 0 };
    if ("error" in info) {
      this.error("E_IMAGE", path, info.error, info.hint);
      return null;
    }
    return { kind: "file", file: { path: raw, width: info.width, height: info.height } };
  }

  /**
   * 式を読む。t にも同じノードのパラメータにも依存しなければ、計算した数値を返す。
   * locals が null の場所では、常に数値（か null）を返す。
   */
  private expression(text: string, path: string, locals: Locals): number | ExprAst | null {
    const result = parseExpr(text, {
      ref: (refName) => {
        const value = this.reference("number", refName, path);
        return typeof value === "number" ? value : null;
      },
      isParam: (refName) => this.params.has(refName),
      locals,
    });
    if (!result.ok) {
      for (const problem of result.problems) {
        const where = problem.pos >= 0 ? `の ${problem.pos + 1} 文字目` : "";
        this.error("E_EXPR", path, `式 ${JSON.stringify(text)} ${where}: ${problem.message}`, problem.hint);
      }
      return null;
    }
    if (!isConstantExpr(result.ast)) return result.ast;
    const value = evalAst(result.ast, { t: 0, frame: 0, frames: 1 }, () => 0);
    if (!Number.isFinite(value)) {
      this.error("E_EXPR", path, `式 ${JSON.stringify(text)} の結果が数値になりません。0 での割り算や、負の数の sqrt がないか確かめます。`);
      return null;
    }
    return value;
  }

  /**
   * 色の式（SPEC 3.6）を読む。t にも同じノードのパラメータにも依存しなければ、計算した色を返す。
   * locals が null の場所では、常に色（か null）を返す。
   */
  private colorExpression(text: string, path: string, locals: Locals): Rgba | ColorAst | null {
    // 色の式の中は、場所ごとに要る型が違う。`$名前` の型が合わないときは、何文字目かを示せるように、式の誤りとして報告する。
    const wrongType = (refName: string, want: "color" | "number"): ExprProblem | null => {
      const param = this.params.get(refName);
      if (!param) return null;
      const matches = want === "color" ? param.type === "color" : param.type === "number" || param.type === "int";
      return matches ? null : { pos: -1, message: `ここには${want === "color" ? "色" : "数値"}が必要です。"$${refName}" は ${param.type} の params です。` };
    };
    const result = parseColorExpr(text, {
      ref: (refName) => {
        const problem = wrongType(refName, "number");
        if (problem) return problem;
        const value = this.reference("number", refName, path);
        return typeof value === "number" ? value : null;
      },
      colorRef: (refName) => {
        const problem = wrongType(refName, "color");
        if (problem) return problem;
        const value = this.reference("color", refName, path);
        return value !== null && typeof value === "object" ? toRgba(value) : null;
      },
      isParam: (refName) => this.params.has(refName),
      locals,
    });
    if (!result.ok) {
      for (const problem of result.problems) {
        const where = problem.pos >= 0 ? `の ${problem.pos + 1} 文字目` : "";
        this.error("E_EXPR", path, `式 ${JSON.stringify(text)} ${where}: ${problem.message}`, problem.hint);
      }
      return null;
    }
    if (!isConstantColor(result.ast)) return result.ast;
    const value = evalColorAst(result.ast, { t: 0, frame: 0, frames: 1 }, () => 0);
    if (!value.every(Number.isFinite)) {
      this.error("E_EXPR", path, `式 ${JSON.stringify(text)} の結果が色になりません。量や割合の式に、0 での割り算や、負の数の sqrt がないか確かめます。`);
      return null;
    }
    return value;
  }

  /** 数値を書く場所 1 つを読む。数値か、式（文字列）。 */
  private numeric(raw: JsonValue, path: string, name: string, locals: Locals): number | ExprAst | null {
    if (typeof raw === "number") return raw;
    if (typeof raw === "string" && !raw.startsWith("#")) return this.expression(raw, path, locals);
    const subject = name === "" ? "ここには" : `"${name}" には`;
    this.error("E_TYPE", path, `${subject}数値か、式（文字列）が必要です（実際は ${show(raw)}）。`);
    return null;
  }

  /** 時刻や位置（0〜1）を読む。数値か、t を含まない式。 */
  private unit(raw: JsonValue | undefined, path: string, what: string): number | null {
    const value = typeof raw === "number" ? raw : typeof raw === "string" ? this.expression(raw, path, null) : undefined;
    if (value === null) return null;
    if (typeof value !== "number" || value < 0 || value > 1) {
      const actual = typeof raw === "string" && typeof value === "number" ? `${show(raw)} = ${fmt(value)}` : show(raw);
      this.error("E_ANIM", path, `${what}は 0〜1 の数値です（実際は ${actual}）。`);
      return null;
    }
    return value;
  }

  private range(def: ParamDef, value: ConstValue, path: string, name: string): void {
    if ((def.kind !== "number" && def.kind !== "int") || typeof value !== "number") return;
    const { hardMin, hardMax, min, max } = def;
    if ((hardMin !== undefined && value < hardMin) || (hardMax !== undefined && value > hardMax)) {
      this.error("E_RANGE", path, `"${name}" に書けるのは ${rangeText(hardMin, hardMax)} です（実際は ${value}）。`);
    } else if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
      this.warn("W_RANGE", path, `"${name}" の目安は ${rangeText(min, max)} です（実際は ${value}）。値はそのまま使います。`);
    }
  }

  private lerpable(def: NumberParam | Vec2Param | ColorParam, raw: JsonValue, path: string, name: string): Lerpable | null {
    const value = this.constant(def.kind, raw, path, true, name);
    if (value === null || typeof value === "boolean") return null;
    this.range(def, value, path, name);
    return value;
  }

  private animation(def: NumberParam | Vec2Param | ColorParam, raw: JsonObject, path: string, name: string): ValueExpr | null {
    const hasKeys = "keys" in raw;
    const hasTween = "from" in raw || "to" in raw;
    if (hasKeys && hasTween) {
      this.error("E_ANIM", path, "from、to と keys は同時に書けません。どちらか一方にします。");
      return null;
    }
    if (!hasKeys && !hasTween) {
      this.error("E_ANIM", path, `"${name}" の値が { } で書かれていますが、from と to も、keys もありません。`);
      return null;
    }
    let ok = true;
    const allowed = hasKeys ? ["keys", "ease"] : ["from", "to", "start", "end", "ease"];
    for (const key of Object.keys(raw)) {
      if (allowed.includes(key)) continue;
      const near = suggest(key, allowed);
      this.error("E_ANIM", `${path}.${key}`, `${hasKeys ? "keys" : "tween"} に "${key}" というキーはありません。使えるのは ${allowed.join("、")} です。`, near ? `"${near}" を使う。` : undefined);
      ok = false;
    }
    let easeName: EaseName = "linear";
    if (raw.ease !== undefined) {
      if (isEase(raw.ease)) {
        easeName = raw.ease;
      } else {
        const near = typeof raw.ease === "string" ? suggest(raw.ease, EASE_NAMES) : null;
        this.error("E_ANIM", `${path}.ease`, `ease ${show(raw.ease)} は使えません。使える名前は ${EASE_NAMES.join("、")} です。`, near ? `"${near}" を使う。` : undefined);
        ok = false;
      }
    }

    if (hasKeys) {
      const list = raw.keys;
      if (!Array.isArray(list) || list.length === 0) {
        this.error("E_ANIM", `${path}.keys`, `keys は [時刻, 値] を 1 個以上並べた配列です（実際は ${show(list)}）。`);
        return null;
      }
      const keys: KeyFrame[] = [];
      let previous = -Infinity;
      list.forEach((entry, i) => {
        const keyPath = `${path}.keys[${i}]`;
        if (!Array.isArray(entry) || entry.length < 2 || entry.length > 3) {
          const hint = def.kind === "vec2" ? "[時刻, [x, y]] と書く。" : undefined;
          this.error("E_ANIM", keyPath, `キーは [時刻, 値] か [時刻, 値, ease] の形で書きます（実際は ${show(entry)}）。`, hint);
          ok = false;
          return;
        }
        // 3 つ目は、このキーから次のキーまでの ease（SPEC 3.3）。
        const segment = entry[2];
        if (segment !== undefined && !isEase(segment)) {
          const near = typeof segment === "string" ? suggest(segment, EASE_NAMES) : null;
          this.error("E_ANIM", `${keyPath}[2]`, `ease ${show(segment)} は使えません。使える名前は ${EASE_NAMES.join("、")} です。`, near ? `"${near}" を使う。` : undefined);
          ok = false;
        }
        const time = this.unit(entry[0], `${keyPath}[0]`, "時刻");
        if (time === null) {
          ok = false;
        } else if (time < previous) {
          // 直し方は出さない。キーを並べ替えるのか、時刻の書き間違いを直すのかで、値の流れが変わる。
          this.error("E_ANIM", `${keyPath}[0]`, `時刻が昇順に並んでいません（${fmt(previous)} の後に ${fmt(time)}）。キーは時刻（0〜1）の小さい順に書きます。`);
          ok = false;
        } else {
          previous = time;
          const value = this.lerpable(def, entry[1]!, `${keyPath}[1]`, name);
          if (value === null) ok = false;
          else keys.push(isEase(segment) ? [time, value, segment] : [time, value]);
        }
      });
      return ok ? { kind: "keys", keys, ease: easeName } : null;
    }

    for (const end of ["from", "to"] as const) {
      if (raw[end] === undefined) {
        this.error("E_ANIM", path, `tween に ${end} がありません。from と to の両方が必要です。`);
        ok = false;
      }
    }
    const start = this.unit(raw.start ?? 0, `${path}.start`, "start ");
    const end = this.unit(raw.end ?? 1, `${path}.end`, "end ");
    if (start !== null && end !== null && start >= end) {
      this.error("E_ANIM", path, `start（${fmt(start)}）は end（${fmt(end)}）より小さくします。`);
      ok = false;
    }
    const from = raw.from === undefined ? null : this.lerpable(def, raw.from, `${path}.from`, name);
    const to = raw.to === undefined ? null : this.lerpable(def, raw.to, `${path}.to`, name);
    if (!ok || start === null || end === null || from === null || to === null) return null;
    return { kind: "tween", from, to, start, end, ease: easeName };
  }

  private gradient(raw: JsonValue, path: string, name: string): ValueExpr | null {
    if (!Array.isArray(raw) || raw.length < 2) {
      this.error("E_TYPE", path, `"${name}" は、色を 2 個以上並べた配列で書きます（実際は ${show(raw)}）。`);
      return null;
    }
    const plain = raw.every((entry) => typeof entry === "string");
    const positioned = raw.every((entry) => Array.isArray(entry));
    if (!plain && !positioned) {
      this.error("E_TYPE", path, `"${name}" は、色だけの配列か、[位置, 色] の配列のどちらかにそろえます。`);
      return null;
    }
    const stops: GradientStop[] = [];
    let ok = true;
    let previous = -Infinity;
    raw.forEach((entry, i) => {
      let pos = i / (raw.length - 1);
      let colorRaw: JsonValue = entry;
      let colorPath = `${path}[${i}]`;
      if (Array.isArray(entry)) {
        if (entry.length !== 2) {
          this.error("E_TYPE", colorPath, `停止点は [位置, 色] の形で書きます（実際は ${show(entry)}）。`);
          ok = false;
          return;
        }
        const position = this.position(entry[0], `${colorPath}[0]`);
        if (position === null) {
          ok = false;
          return;
        }
        if (position < previous) {
          this.error("E_TYPE", `${colorPath}[0]`, `位置が昇順に並んでいません（${fmt(previous)} の後に ${fmt(position)}）。停止点は位置（0〜1）の小さい順に書きます。`);
          ok = false;
          return;
        }
        previous = position;
        pos = position;
        colorRaw = entry[1]!;
        colorPath = `${colorPath}[1]`;
      }
      const color = this.constant("color", colorRaw, colorPath, true, name);
      if (color === null || typeof color !== "object") {
        ok = false;
        return;
      }
      stops.push({ pos, color: color as Rgba });
    });
    return ok ? { kind: "gradient", gradient: { stops } } : null;
  }

  /** gradient の位置（0〜1）を読む。数値か、t を含まない式。 */
  private position(raw: JsonValue | undefined, path: string): number | null {
    const value = typeof raw === "number" ? raw : typeof raw === "string" ? this.expression(raw, path, null) : undefined;
    if (value === null) return null;
    if (typeof value !== "number" || value < 0 || value > 1) {
      const actual = typeof raw === "string" && typeof value === "number" ? `${show(raw)} = ${fmt(value)}` : show(raw);
      this.error("E_TYPE", path, `位置は 0〜1 の数値です（実際は ${actual}）。`);
      return null;
    }
    return value;
  }

  /**
   * 定数 1 つを読む。`$名前` は params の値に置き換える（SPEC 3.2）。
   * 数値の場所には、t を含まない式も書ける（SPEC 3.4）。色の場所には、t を含まない色の式も書ける（SPEC 3.6）。
   * allowRef が false なら、どれも書けない（params の定義の中）。
   */
  private constant(kind: ParamType, raw: JsonValue, path: string, allowRef: boolean, name = ""): ConstValue | null {
    if (typeof raw === "string" && raw.startsWith("$")) {
      if (!allowRef) {
        this.error("E_TYPE", path, "params の値から、ほかの params は参照できません。");
        return null;
      }
      if (kind !== "number") {
        if (PLAIN_REF.test(raw)) return this.reference(kind, raw.slice(1), path);
        // color の場所には、色の式を書ける（下で読む）。
        if (kind !== "color") {
          const hint = kind === "vec2" ? '[x の式, y の式] のように、要素ごとに式を書く。' : undefined;
          this.error("E_TYPE", path, `${kind} の場所に式は書けません。書けるのは "$名前" だけです（実際は ${show(raw)}）。`, hint);
          return null;
        }
      }
    }
    switch (kind) {
      case "number":
        if (typeof raw === "number") return raw;
        if (typeof raw === "string" && allowRef && !raw.startsWith("#")) {
          const value = this.expression(raw, path, null);
          return typeof value === "number" ? value : null;
        }
        break;
      case "int":
        if (typeof raw === "number" && Number.isInteger(raw)) return raw;
        break;
      case "bool":
        if (typeof raw === "boolean") return raw;
        break;
      case "vec2":
        if (Array.isArray(raw) && raw.length === 2) {
          if (typeof raw[0] === "number" && typeof raw[1] === "number") return [raw[0], raw[1]];
          if (allowRef && raw.every((item) => typeof item === "number" || typeof item === "string")) {
            const x = this.numeric(raw[0]!, `${path}[0]`, name, null);
            const y = this.numeric(raw[1]!, `${path}[1]`, name, null);
            return typeof x === "number" && typeof y === "number" ? [x, y] : null;
          }
        }
        break;
      case "color":
        if (typeof raw === "string") {
          const color = parseColor(raw);
          if (color) return premultiply(color);
          if (isColorExpr(raw)) {
            if (!allowRef) {
              this.error("E_TYPE", path, `params の値に、色の式は書けません（実際は ${show(raw)}）。params は定数です。`, "色の値を直接書く。色の式は、ノードのパラメータの側に書く。");
              return null;
            }
            // tween の from や to、keys、gradient の停止点の中。params だけの定数の式を書ける。
            const value = this.colorExpression(raw, path, null);
            return value !== null && !("op" in value) ? value : null;
          }
        }
        break;
    }
    const subject = name === "" ? "ここには" : `"${name}" には`;
    this.error("E_TYPE", path, `${subject}${WANT[kind]}が必要です（実際は ${show(raw)}）。`, typeHint(kind, raw));
    return null;
  }

  private reference(kind: ParamType, refName: string, path: string): ConstValue | null {
    const param = this.params.get(refName);
    if (!param) {
      if (this.brokenParams.has(refName)) return null;
      const near = suggest(refName, this.params.keys());
      this.error("E_BAD_REF", path, `params に "${refName}" はありません。`, near ? `"$${near}" を使う。` : `params に "${refName}" を足す。`);
      return null;
    }
    // 型は一致が必要。int だけは number の場所にも渡せる。
    if (param.type !== kind && !(kind === "number" && param.type === "int")) {
      const hint =
        kind === "int" && param.type === "number" && typeof param.value === "number" && Number.isInteger(param.value)
          ? `params.${refName} を { "type": "int", "value": ${param.value} } と書く。`
          : undefined;
      this.error("E_TYPE", path, `"$${refName}" の型は ${param.type} ですが、ここには ${kind} が必要です。`, hint);
      return null;
    }
    return param.value;
  }
}

const defaults = new WeakMap<ParamDef, ValueExpr>();

/** 省略されたパラメータの既定値。ファイルに書いた値と同じ経路で読む。 */
function defaultExpr(node: NodeDef, name: string, def: ParamDef): ValueExpr {
  const cached = defaults.get(def);
  if (cached) return cached;
  const compiler = new Compiler(new Map());
  const expr = compiler.param(def, def.default as JsonValue, "default", name);
  if (!expr || compiler.issues.some((issue) => issue.severity === "error")) {
    const reasons = compiler.issues.map((issue) => issue.message).join(" ");
    throw new Error(`ノード定義 "${node.type}": "${name}" の既定値が不正です。${reasons}`);
  }
  defaults.set(def, expr);
  return expr;
}

/** パース済みの JSON を検証する。 */
export function compileGraph(json: JsonValue, registry: Registry, options: CompileOptions = {}): CompileResult {
  const compiler = new Compiler(registry, options);
  const graph = compiler.compile(json);
  // エラーを先に並べる。それぞれの中では見つけた順を保つ。
  const issues = [
    ...compiler.issues.filter((issue) => issue.severity === "error"),
    ...compiler.issues.filter((issue) => issue.severity === "warning"),
  ];
  return { issues, graph };
}

export interface ValidateResult extends CompileResult {
  ok: boolean;
  /** パースできたときの JSON。レンダラへはこれを渡す。 */
  json: JsonValue | undefined;
}

/** ファイルの中身（文字列）を検証する。 */
export function validateText(text: string, registry: Registry, options: CompileOptions = {}): ValidateResult {
  const parsed = parseJson(text);
  if (parsed.value === undefined) return { ok: false, issues: parsed.issues, graph: null, json: undefined };
  const compiled = compileGraph(parsed.value, registry, options);
  const issues = [...parsed.issues, ...compiled.issues];
  const ok = !issues.some((issue) => issue.severity === "error");
  return { ok, issues, graph: ok ? compiled.graph : null, json: parsed.value };
}
