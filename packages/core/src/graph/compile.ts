// 検証（SPEC 12 章）。JSON を調べ、問題をすべて集め、エラーがなければレンダラ用の形（CompiledGraph）にする。
// 規則はノード定義から作る。ノードごとの手書きの規則はここに置かない。

import { constParams, isAnimatable, type ColorParam, type InputDef, type NodeDef, type NumberParam, type ParamDef, type Vec2Param } from "../nodes/define";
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
import { isCubicBezierEase, isEaseSpec } from "./easing";
import { flipbookCanvas, flipbookGrid } from "./flipbook";
import { CHECKED_Z, exprUsesZ, volumeCanvas, volumeGrid } from "./volume";
import { parseJson } from "./json";
import { resolveParams, timeAt } from "./resolve";
import { suggest } from "./suggest";
import {
  EASE_NAMES,
  PARAM_TYPES,
  type CompiledCanvas,
  type CompiledClip,
  type CompiledEvent,
  type CompiledFlipbook,
  type CompiledGraph,
  type CompiledGroup,
  type CompiledInstance,
  type CompiledNode,
  type CompiledVolume,
  type EaseSpec,
  type Gradient,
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
  /** アニメーション画像（GIF / APNG / WebP）の場合のデコード済みフレーム数。 */
  frames?: number;
}

export interface CompileOptions {
  /** 描画結果として読み出すノード。省略すると、出力ノードの in（`render --node` が使う）。 */
  target?: string;
  /** 一時的にバイパス（無効化）するノード ID の集合（`render --disable` が使う）。 */
  disabledNodes?: ReadonlySet<string>;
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
  /**
   * グラフの部品（SPEC 2.6）を、ノード定義の形にしたもの。キーは、部品の名前。入力と調整値を持つ（描画はできない）。
   * 部品を使っているノード（"type": "part.<名前>"）の欄を、ふつうのノードと同じ仕組みで作るのに使う（エディタのインスペクタ）。
   * グラフにエラーがあっても、読めた部品は入る。
   */
  parts: ReadonlyMap<string, NodeDef>;
}

const NAME = /^[a-z][a-zA-Z0-9_]*$/;
const EVENT_NAME = /^[a-zA-Z][a-zA-Z0-9_.-]*$/;
const CLIP_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const VARIANT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const TOP_KEYS = ["version", "description", "canvas", "params", "variants", "events", "clips", "parts", "nodes", "groups", "layout"];
const PART_KEYS = ["label", "comment", "inputs", "params", "nodes", "out", "outputs", "groups", "layout"];
/** 部品を使うノードの種類の、先頭。`part.<部品の名前>`。 */
const PART_PREFIX = "part.";
const CANVAS_KEYS = ["size", "refSize", "frames", "fps", "loop", "anchor", "frameDurations"];
const PARAM_KEYS = ["type", "value", "min", "max", "options", "label"];
const EVENT_KEYS = ["frame", "name", "comment"];
const CLIP_KEYS = ["name", "from", "to", "loop"];
const GROUP_KEYS = ["label", "color", "nodes"];

type ConstValue = number | boolean | readonly number[] | string | Gradient;

interface GraphParam {
  type: ParamType;
  value: ConstValue;
  /** GUI のスライダー範囲。number と int だけが持つ。 */
  min?: number;
  max?: number;
  /** enum の選択肢一覧（type === "enum" のとき必須）。 */
  options?: readonly string[];
  /** gradient の元の JSON 表現（部品パラメータ定義への変換用）。 */
  rawValue?: JsonValue;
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
  /** 部品を使っているノードなら、その部品。 */
  part: PartDef | null;
  /** 部品の中のノードを展開したものなら、その部品を使っているノード。 */
  owner?: NodeEntry;
  /** このノードの絵を出力にしている部品のうち、無効にしてある、いちばん外側のもの。描く代わりに、その部品の入力を素通しする。 */
  bypass?: NodeEntry;
  /** 部品を使っているノードの、部品の調整値（このノードに書いた値）。 */
  scope?: Map<string, GraphParam>;
  /** 部品を使っているノードの、入力のつなぎ先。 */
  wired?: Record<string, string | null>;
  /** 展開した中のノードの入力のうち、部品の入力を通って、外のノードにつながったもの（つなぎ先の ID）。 */
  through?: ReadonlySet<string>;
}

/** 式の値を調べる時刻の並び。ふつうはフレーム。連番の上流で使うノードは、連番のコマ（SPEC 14.7）。 */
interface NodeClock {
  canvas: CompiledCanvas;
  unit: "フレーム" | "コマ";
  /** コマの時刻なら、その連番のノード。 */
  book?: NodeEntry;
}

/** params の 1 つ。part は、部品の調整値なら、その部品。グラフの params なら null。 */
interface ParamSource {
  part: PartDef | null;
  name: string;
}

/** スライダーの端にした params。part は、部品の調整値なら、その部品。 */
interface SliderEnd {
  name: string;
  value: number;
  label: "min" | "max";
  part?: PartDef;
}

/** 部品の定義（SPEC 2.6 + Wave 18 ネスト・複数出力対応）。 */
interface PartDef {
  name: string;
  path: string;
  /** 部品を使うノードを調べるための、仮のノード定義。入力・出力・調整値を持つ。描画には使わない。 */
  def: NodeDef;
  /** 調整値と、その既定値。 */
  params: Map<string, GraphParam>;
  inputs: string[];
  /** 中のノード。path は `parts.<名前>.nodes.<ID>`。 */
  nodes: NodeEntry[];
  /** 主出力にする、中のノードの ID（または子部品の出力参照）。 */
  out: string | null;
  /** 名前付き出力マップ（出力名 → 中のノード ID）。`outputs` を書いたときに複数出力を持つ。 */
  outputs: Record<string, string>;
  /** `outputs` を明示宣言しているか。 */
  hasNamedOutputs: boolean;
  /** 定義にエラーがなく、使えるか。 */
  usable: boolean;
  /** 定義を、既定値で調べたときに出た問題（コードと場所）。使う側で、同じ問題を重ねて報告しないために覚えておく。 */
  issueKeys: Set<string>;
}

const PART_INPUT: InputDef = { doc: "部品の入力", optional: false, wrap: "clamp", filter: "linear", sheet: null };

/** 部品の中で、部品の入力を指すための、仮のノード定義。 */
const PART_INPUT_DEF: NodeDef = {
  type: "part.input",
  category: "part",
  summary: "部品の入力",
  inputs: {},
  params: {},
  impl: { kind: "fragment", fragment: "" },
  stateful: false,
  guides: false,
};

/** 部品の調整値を、ノード定義のパラメータの形にする。部品の調整値は定数なので、アニメーションは書けない。 */
function partParamDef(param: GraphParam, raw: JsonValue, doc: string): ParamDef | null {
  const range = { ...(param.min !== undefined ? { min: param.min } : {}), ...(param.max !== undefined ? { max: param.max } : {}) };
  const { value } = param;
  if (param.type === "number" && typeof value === "number") return { kind: "number", default: value, animatable: false, doc, ...range };
  if (param.type === "int" && typeof value === "number") return { kind: "int", default: value, doc, ...range };
  if (param.type === "bool" && typeof value === "boolean") return { kind: "bool", default: value, doc };
  if (param.type === "vec2" && Array.isArray(value)) return { kind: "vec2", default: [value[0] ?? 0, value[1] ?? 0], animatable: false, doc };
  if (param.type === "color") {
    // 既定値は、ファイルに書いたのと同じ書き方で持つ（ノード定義の色と同じ）。
    const text = isObject(raw) ? raw.value : raw;
    if (typeof text === "string") return { kind: "color", default: text, animatable: false, doc };
  }
  if (param.type === "enum" && typeof value === "string" && param.options && param.options.length > 0) {
    return { kind: "enum", default: value, options: [...param.options], doc };
  }
  if (param.type === "gradient") {
    const rawVal = param.rawValue ?? (isObject(raw) ? raw.value : raw);
    if (rawVal !== undefined) return { kind: "gradient", default: rawVal, doc };
  }
  return null;
}

const WANT: Record<ParamType, string> = {
  number: "数値",
  int: "整数",
  bool: "true か false",
  vec2: "[x, y] の形の数値 2 つ",
  color: `色（${COLOR_FORMATS} のどれか）`,
  enum: "選択肢の文字列",
  gradient: "グラデーション（色の配列または [位置, 色] の配列）",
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

function isEase(value: JsonValue | EaseSpec | undefined): value is EaseSpec {
  return isEaseSpec(value);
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

/** 型が違うときの修正方法。1 つに決まる場合だけ返す。 */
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

/** params をスライダーの端にした値。今の値と同じ端は含まない。数値でなければ空。 */
function endsOf(name: string, param: GraphParam | undefined, part?: PartDef): SliderEnd[] {
  if (!param || (param.type !== "number" && param.type !== "int") || typeof param.value !== "number") return [];
  const isInt = param.type === "int";
  const ends: SliderEnd[] = [];
  const add = (value: number, label: "min" | "max"): void => {
    ends.push({ name, value, label, ...(part ? { part } : {}) });
  };
  if (param.min !== undefined && param.min < param.value) add(isInt ? Math.ceil(param.min) : param.min, "min");
  if (param.max !== undefined && param.max > param.value) add(isInt ? Math.floor(param.max) : param.max, "max");
  return ends;
}

/** 同時に端にする組み合わせ。端のある params が 2〜4 個のときだけ。 */
function endCombos(ranged: readonly SliderEnd[][]): SliderEnd[][] {
  if (ranged.length < 2 || ranged.length > 4) return [];
  let combos: SliderEnd[][] = [[]];
  for (const ends of ranged) combos = combos.flatMap((combo) => ends.map((end) => [...combo, end]));
  return combos;
}

/** 端にした params の、メッセージでの書き方。 */
function endsText(setting: readonly SliderEnd[]): string {
  return setting.map(({ name, value, label, part }) => `"${name}"${part ? `（部品 "${part.name}"）` : " "}を ${value}（${label}）`).join("、");
}

/** holder（グラフか部品の定義）の params の値を 1 つ変えた、新しい JSON を返す。 */
function withParamValue(holder: JsonObject, name: string, value: number): JsonObject {
  const params = isObject(holder.params) ? holder.params : {};
  const param = params[name];
  return { ...holder, params: { ...params, [name]: { ...(isObject(param) ? param : {}), value } } };
}

/** グラフの params か、部品の調整値の値を 1 つ変えた、新しいグラフを返す。部品を使うノードに、既定値と同じ値を書いてあれば、それも変える。 */
function withEnd(json: JsonObject, { name, value, part }: SliderEnd): JsonObject {
  if (!part) return withParamValue(json, name, value);
  const from = part.params.get(name)?.value;
  const move = (holder: JsonObject): JsonObject => {
    if (!isObject(holder.nodes)) return holder;
    const nodes = Object.entries(holder.nodes).map(([id, node]) => {
      const uses = isObject(node) && node.type === `${PART_PREFIX}${part.name}` && node[name] === from;
      return [id, uses ? { ...node, [name]: value } : node] as const;
    });
    return { ...holder, nodes: Object.fromEntries(nodes) };
  };
  const parts = isObject(json.parts)
    ? Object.entries(json.parts).map(([id, def]) => {
        if (!isObject(def)) return [id, def] as const;
        return [id, move(id === part.name ? withParamValue(def, name, value) : def)] as const;
      })
    : [];
  return { ...move(json), parts: Object.fromEntries(parts) };
}

/** JSON の中の `$名前`。 */
function refsIn(value: JsonValue | undefined): Set<string> {
  const refs = new Set<string>();
  collectRefs(value ?? null, refs);
  return refs;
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
  /** 読めた部品の、仮のノード定義。キーは、部品の名前。 */
  readonly partDefs = new Map<string, NodeDef>();
  /** 式の評価時に参照できるキャンバス定数（shortSide / canvasWidth / canvasHeight）。 */
  private exprConstants: Record<string, number> | undefined;
  /** 連番の上流で使うノードの、式の値を調べる時刻。キーはノード ID。ここにないノードは、フレームの時刻で調べる。 */
  private clocks: ReadonlyMap<string, readonly NodeClock[]> = new Map();
  /** 時刻ごとの式の値の検査を飛ばすか（withoutValues の実行中）。 */
  private skipValues = false;
  /**
   * 部品の定義の、式の値の検査を後回しにするか。連番があるグラフだけ true。
   * 塊を部品にして連番の上流で使うと、コマの時刻で調べるが、それは部品を使うノードの接続が決まるまで分からない。
   */
  private deferPartTimes = false;
  /**
   * 端にするとき、グラフ全体を検証し直す params（pacedEnds）。ノードごとの検査（sliderEnds）では調べない。
   * 連番があるグラフにだけある。キーは keepSource で作る。
   */
  private readonly paced = new Set<string>();
  /** paced と timings のキーが表す params。 */
  private readonly sources = new Map<string, ParamSource>();
  /** 連番と、その上流のノードごとの、式の値とコマの数を決める params のキー。同時に端にする組み合わせを決める。 */
  private readonly timings = new Map<string, ReadonlySet<string>>();
  /** スライダーの端にすると出るエラー。W_PARAM_RANGE にして報告する。 */
  readonly atEnds: { setting: readonly SliderEnd[]; issue: Issue }[] = [];
  /** 部品の中の、ある出力の上流（upstreamIn）。 */
  private readonly upstreams = new Map<PartDef, Map<string, ReadonlySet<string>>>();
  /** 無効（disabled）の部品の出力にするノードの、つなぎ替える前の入力。キーは展開した後のノード ID。 */
  private readonly bypassedInputs = new Map<string, CompiledNode["inputs"]>();

  constructor(
    private readonly registry: Registry,
    private readonly options: CompileOptions = {},
    /** params を端にしたグラフを検証し直しているか（pacedEnds）。 */
    private readonly probing = false,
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
   * 未知のキーを報告する。近い候補があれば修正方法に示し、その候補を返す。
   * 候補がなければ、使えるキーの一覧をメッセージに追加する（この出力だけで直せるようにするため）。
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
    // layout は GUI だけが使う。内容は見ない（SPEC 2.5）。

    const canvas = this.canvas(json.canvas);
    this.exprConstants = canvas
      ? { shortSide: Math.min(canvas.width, canvas.height), canvasWidth: canvas.width, canvasHeight: canvas.height }
      : undefined;
    this.readParams(json.params);
    const variants = this.readVariants(json.variants);
    const events = this.readEvents(json.events, canvas);
    const clips = this.readClips(json.clips, canvas);
    this.deferPartTimes = this.usesFlipbook(json);
    const parts = this.readParts(json.parts, canvas);
    const top = this.readNodes(json.nodes, "nodes", parts, false);
    if (!top) return null;
    const groups = this.readGroups(json.groups, "groups", new Set(top.map((entry) => entry.id)));

    // 部品を使っているノードを、中のノードへ再帰的に展開する（SPEC 2.6 + Wave 18 ネスト・複数出力対応）。
    // 展開した後の ID は「<ノード ID>.<中のノード ID>」（ネスト時はさらにドット連結）。
    const entries: NodeEntry[] = [];
    const byId = new Map<string, NodeEntry>();
    /** 部品インスタンスの公開出力エイリアス（"inst" や "inst.front"）→ 展開後の実ノード ID。 */
    const partOutputAliases = new Set<string>();
    /** 全階層の部品インスタンス一覧（外側から内側への順）。 */
    const allPartInstances: { entry: NodeEntry; parent: NodeEntry | null; leafIds: string[] }[] = [];

    const resolveOutputLeaf = (prefix: string, part: PartDef, ref: string): string | null => {
      const dot = ref.indexOf(".");
      if (dot > 0) {
        const subId = ref.slice(0, dot);
        const subOut = ref.slice(dot + 1);
        const subEntry = part.nodes.find((n) => n.id === subId);
        if (subEntry?.part && subEntry.part.usable) {
          const target = subEntry.part.outputs[subOut];
          if (target) return resolveOutputLeaf(`${prefix}.${subId}`, subEntry.part, target);
        }
        return null;
      }
      const direct = part.nodes.find((n) => n.id === ref);
      if (!direct) return null;
      if (!direct.part) return `${prefix}.${direct.id}`;
      if (direct.part.usable && direct.part.out !== null) {
        return resolveOutputLeaf(`${prefix}.${direct.id}`, direct.part, direct.part.out);
      }
      return null;
    };

    const collectExpanded = (owner: NodeEntry, parent: NodeEntry | null): string[] => {
      const part = owner.part!;
      const leafIds: string[] = [];
      allPartInstances.push({ entry: owner, parent, leafIds });
      if (!part.usable) return leafIds;
      for (const inner of part.nodes) {
        const expandedId = `${owner.id}.${inner.id}`;
        if (!inner.part) {
          const leaf: NodeEntry = { ...inner, id: expandedId, owner };
          entries.push(leaf);
          byId.set(expandedId, leaf);
          leafIds.push(expandedId);
        } else if (inner.part.usable) {
          const subOwner: NodeEntry = { ...inner, id: expandedId, owner };
          const subLeaves = collectExpanded(subOwner, owner);
          leafIds.push(...subLeaves);
        }
      }
      return leafIds;
    };

    for (const entry of top) {
      if (!entry.part) {
        entries.push(entry);
        byId.set(entry.id, entry);
      } else {
        collectExpanded(entry, null);
      }
    }

    // 無効にした部品を、その部品の出力にする末端のノードに記録する。外側の部品が先。
    for (const { entry } of allPartInstances) {
      const part = entry.part!;
      if (!part.usable || !(entry.raw.disabled === true || this.options.disabledNodes?.has(entry.id) === true)) continue;
      for (const ref of [part.out, ...Object.values(part.outputs)]) {
        const leafId = ref !== null ? resolveOutputLeaf(entry.id, part, ref) : null;
        const leaf = leafId ? byId.get(leafId) : undefined;
        if (leaf) leaf.bypass ??= entry;
      }
    }

    // 部品インスタンスの ID と「<ID>.<出力名>」を、展開後の出力ノードに結び付ける。
    for (const { entry } of allPartInstances) {
      const part = entry.part!;
      const primaryLeafId = part.usable && part.out !== null ? resolveOutputLeaf(entry.id, part, part.out) : null;
      const primaryLeaf = primaryLeafId ? byId.get(primaryLeafId) : undefined;
      byId.set(entry.id, primaryLeaf ?? entry);
      partOutputAliases.add(entry.id);
      if (part.usable && part.hasNamedOutputs) {
        for (const [outName, targetRef] of Object.entries(part.outputs)) {
          const leafId = resolveOutputLeaf(entry.id, part, targetRef);
          const leaf = leafId ? byId.get(leafId) : undefined;
          if (leaf) {
            const alias = `${entry.id}.${outName}`;
            byId.set(alias, leaf);
            partOutputAliases.add(alias);
          }
        }
      }
    }

    // 使う側のノードを外側から内側へ順に調べる。部品の調整値と、入力のつなぎ先がここで決まる。
    const buildPartScope = (part: PartDef, used: CompiledNode): Map<string, GraphParam> =>
      new Map(
        [...part.params].map(([name, param]) => {
          const expr = used.params[name];
          if (param.type === "enum" && expr?.kind === "const" && typeof expr.value === "number" && param.options) {
            return [name, { ...param, value: param.options[expr.value] ?? param.value }];
          }
          if (param.type === "gradient" && expr?.kind === "gradient") {
            return [name, { ...param, value: expr.gradient }];
          }
          return [name, { ...param, value: expr?.kind === "const" ? expr.value : param.value }];
        }),
      );

    const build = (): { instances: Record<string, CompiledInstance>; compiled: Record<string, CompiledNode> } => {
      const instances: Record<string, CompiledInstance> = {};
      for (const { entry, parent, leafIds } of allPartInstances) {
        const part = entry.part!;
        const before = this.issues.length;
        let used: CompiledNode;
        if (!parent) {
          used = this.node(entry, part.def, byId, canvas, partOutputAliases);
        } else {
          if (!parent.scope) continue;
          used = this.innerNode(entry, part.def, parent, byId, canvas, partOutputAliases);
        }
        entry.wired = used.inputs;
        if (!part.usable || part.out === null || this.issues.slice(before).some((issue) => issue.severity === "error")) continue;
        entry.scope = buildPartScope(part, used);
        if (!parent) {
          const primaryOut = resolveOutputLeaf(entry.id, part, part.out) ?? `${entry.id}.${part.out}`;
          const namedOutputs: Record<string, string> = {};
          if (part.hasNamedOutputs) {
            for (const [outName, targetRef] of Object.entries(part.outputs)) {
              const resolved = resolveOutputLeaf(entry.id, part, targetRef);
              if (resolved) namedOutputs[outName] = resolved;
            }
          }
          instances[entry.id] = {
            part: part.name,
            out: primaryOut,
            ...(part.hasNamedOutputs ? { outputs: namedOutputs } : {}),
            nodes: leafIds,
          };
        }
      }

      const compiled: Record<string, CompiledNode> = {};
      for (const entry of entries) {
        if (!entry.def) continue;
        if (!entry.owner) compiled[entry.id] = this.node(entry, entry.def, byId, canvas, partOutputAliases);
        else if (entry.owner.scope) compiled[entry.id] = this.innerNode(entry, entry.def, entry.owner, byId, canvas, partOutputAliases);
      }
      return { instances, compiled };
    };

    // type の書き間違いを直して読んだ連番は、deferPartTimes に含まれない。
    const timed = this.deferPartTimes || entries.some((entry) => entry.def?.impl.kind === "flipbook");
    if (timed) {
      // 連番の上流だけで使うノードは、コマの時刻で調べる。接続がすべて決まらないと分からないので、先に接続だけを求める。
      const { target } = this.options;
      const wired = this.wiring(() => build().compiled);
      const entryById = new Map(entries.map((entry) => [entry.id, entry]));
      const unresolved = allPartInstances.map(({ entry }) => entry).filter(({ scope }) => !scope);
      this.clocks = this.clocksFor(wired, (id) => entryById.get(id), canvas, target === undefined ? null : (byId.get(target)?.id ?? target), unresolved);
      this.findPaced(parts, entries);
      for (const part of parts.values()) {
        const uses = allPartInstances.filter(({ entry }) => entry.part === part).map(({ entry }) => entry);
        this.checkPartTimes(part, canvas, uses, wired);
      }
    }
    const { instances, compiled } = build();
    if (timed) {
      const entryById = new Map(entries.map((entry) => [entry.id, entry]));
      this.flipbookRules(compiled, (id) => entryById.get(id));
    }

    const outputs = entries.filter((entry) => entry.def?.impl.kind === "output").map((entry) => compiled[entry.id]!);
    let source: string | null = null;
    let backSource: string | null = null;
    let normalSource: string | null = null;
    let flowSource: string | null = null;
    let emissiveSource: string | null = null;
    if (outputs.length === 0) {
      this.error("E_OUTPUT", "nodes", "出力ノードがありません。", '"out": { "type": "output.spritesheet", "in": "<最後のノードの ID>" } を追加する。');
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
      // どの出力ノードも、同じノードを in（と back・normal・flow）にする。描画は 1 回で、同じ絵を別の形式で書き出す。
      const wired = outputs.flatMap((output) => {
        const input = output.inputs.in ?? null;
        return input ? [{ id: output.id, input }] : [];
      });
      const first = wired[0];
      const other = wired.find(({ input }) => input !== first?.input);
      if (other) {
        const list = wired.map(({ id, input }) => `"${id}" は "${input}"`).join("、");
        this.error("E_OUTPUT", `nodes.${other.id}.in`, `出力ノードの in がそろっていません（${list}）。どの出力ノードも、同じノードを in にします。`);
        consistent = false;
      }
      const backs = outputs.map((output) => ({ id: output.id, back: output.inputs.back ?? null }));
      const firstBack = backs[0];
      const otherBack = backs.find(({ back }) => back !== firstBack?.back);
      if (otherBack) {
        const list = backs.map(({ id, back }) => `"${id}" は ${back ? `"${back}"` : "なし"}`).join("、");
        this.error("E_OUTPUT", `nodes.${otherBack.id}.back`, `出力ノードの back がそろっていません（${list}）。どの出力ノードも、同じノードを back にします。`);
        consistent = false;
      }
      const normalOutputs = outputs.filter((output) => Object.hasOwn(this.registry.get(output.type)?.inputs ?? {}, "normal"));
      const normals = normalOutputs.map((output) => ({ id: output.id, normal: output.inputs.normal ?? null }));
      const firstNormal = normals[0];
      const otherNormal = normals.find(({ normal }) => normal !== firstNormal?.normal);
      if (otherNormal) {
        const list = normals.map(({ id, normal }) => `"${id}" は ${normal ? `"${normal}"` : "なし"}`).join("、");
        this.error("E_OUTPUT", `nodes.${otherNormal.id}.normal`, `出力ノードの normal がそろっていません（${list}）。normal を持つ出力ノードは、同じノードを normal にします。`);
        consistent = false;
      }
      const flowOutputs = outputs.filter((output) => Object.hasOwn(this.registry.get(output.type)?.inputs ?? {}, "flow"));
      const flows = flowOutputs.map((output) => ({ id: output.id, flow: output.inputs.flow ?? null }));
      const firstFlow = flows[0];
      const otherFlow = flows.find(({ flow }) => flow !== firstFlow?.flow);
      if (otherFlow) {
        const list = flows.map(({ id, flow }) => `"${id}" は ${flow ? `"${flow}"` : "なし"}`).join("、");
        this.error("E_OUTPUT", `nodes.${otherFlow.id}.flow`, `出力ノードの flow がそろっていません（${list}）。flow を持つ出力ノードは、同じノードを flow にします。`);
        consistent = false;
      }
      const emissiveOutputs = outputs.filter((output) => Object.hasOwn(this.registry.get(output.type)?.inputs ?? {}, "emissive"));
      const emissives = emissiveOutputs.map((output) => ({ id: output.id, emissive: output.inputs.emissive ?? null }));
      const firstEmissive = emissives[0];
      const otherEmissive = emissives.find(({ emissive }) => emissive !== firstEmissive?.emissive);
      if (otherEmissive) {
        const list = emissives.map(({ id, emissive }) => `"${id}" は ${emissive ? `"${emissive}"` : "なし"}`).join("、");
        this.error(
          "E_OUTPUT",
          `nodes.${otherEmissive.id}.emissive`,
          `出力ノードの emissive がそろっていません（${list}）。emissive を持つ出力ノードは、同じノードを emissive にします。`,
        );
        consistent = false;
      }
      if (consistent && first) {
        source = first.input;
        backSource = firstBack?.back ?? null;
        normalSource = firstNormal?.normal ?? null;
        flowSource = firstFlow?.flow ?? null;
        emissiveSource = firstEmissive?.emissive ?? null;
      }
    }
    /** 出力ノードの in、back、normal、flow、emissive。途中のノードを描くとき（target）も、ここは変えない。 */
    const outputSource = source;
    const outputBackSource = backSource;
    const outputNormalSource = normalSource;
    const outputFlowSource = flowSource;
    const outputEmissiveSource = emissiveSource;
    const { target } = this.options;
    if (target !== undefined) {
      // 部品を使っているノードの ID（または "ID.出力名"）なら、その部品の出力にするノード。
      const real = byId.get(target)?.id ?? target;
      const node = compiled[real];
      if (!node || this.registry.get(node.type)?.impl.kind === "output") {
        this.error("E_BAD_REF", "", `描画するノード "${target}" は、グラフにないか、出力ノードです。`);
        source = null;
      } else {
        source = real;
      }
      backSource = null;
      normalSource = null;
      flowSource = null;
      emissiveSource = null;
    }

    const hasCycle = this.cycles(compiled, (id) => byId.get(id)?.path ?? `nodes.${id}`);

    /** roots からたどれるノードの評価順。共通の上流ノードは 1 回だけ評価する。連番の上流は別の時刻で、立体の上流は断面ごとに評価するので含まない。 */
    const orderFrom = (roots: readonly string[]): string[] => {
      const order: string[] = [];
      const visited = new Set<string>();
      const visit = (id: string): void => {
        const node = compiled[id];
        if (!node || visited.has(id)) return;
        visited.add(id);
        if (!this.isActiveFlipbook(node) && !this.isActiveVolume(node)) for (const input of Object.values(node.inputs)) if (input) visit(input);
        order.push(id);
      };
      for (const root of roots) visit(root);
      return order;
    };
    const statefulIn = (ids: readonly string[]): string[] => ids.filter((id) => this.registry.get(compiled[id]!.type)?.stateful === true);

    const flipbooks = new Map<string, CompiledFlipbook>();
    if (canvas && !hasCycle && !this.hasErrors()) {
      for (const node of Object.values(compiled)) {
        const { in: input } = node.inputs;
        if (!input || !this.isActiveFlipbook(node)) continue;
        const { cells, cellScale } = constParams(node.params);
        const upstream = orderFrom([input]);
        flipbooks.set(node.id, {
          cells: Number(cells),
          ...flipbookGrid(Number(cells)),
          canvas: flipbookCanvas(canvas, Number(cells), Number(cellScale)),
          source: input,
          order: upstream,
          pacers: statefulIn(upstream),
        });
      }
    }

    const volumes = new Map<string, CompiledVolume>();
    if (canvas && !hasCycle && !this.hasErrors()) {
      const entryById = new Map(entries.map((entry) => [entry.id, entry]));
      this.volumeRules(compiled, (id) => entryById.get(id), target === undefined ? source : null);
      for (const node of Object.values(compiled)) {
        const { in: input, glow = null } = node.inputs;
        if (!input || !this.isActiveVolume(node)) continue;
        const { slices, sliceScale } = constParams(node.params);
        volumes.set(node.id, {
          slices: Number(slices),
          ...volumeGrid(Number(slices)),
          canvas: volumeCanvas(canvas, Number(sliceScale)),
          source: input,
          glow,
          order: orderFrom(glow === null ? [input] : [glow, input]),
        });
      }
    }

    let order: string[] = [];
    let pacers: string[] = [];
    if (source !== null && !hasCycle) {
      const roots = [backSource, normalSource, flowSource, emissiveSource, source].filter((id): id is string => id !== null);
      order = orderFrom(roots);
      // 出力につながる、状態を持つノード。途中のノードを描くときも、出力（in・back・normal・flow・emissive）からたどって決める。
      const outputRoots = [outputBackSource, outputNormalSource, outputFlowSource, outputEmissiveSource, outputSource].filter((id): id is string => id !== null);
      const sameRoots =
        outputSource === source &&
        outputBackSource === backSource &&
        outputNormalSource === normalSource &&
        outputFlowSource === flowSource &&
        outputEmissiveSource === emissiveSource;
      pacers = statefulIn(outputRoots.length === 0 ? [] : sameRoots ? order : orderFrom(outputRoots));
      // エラーがあるときは調べない。接続先の打ち間違いなどで、つながるはずのノードまで警告になる。
      // 途中のノードを描くとき（target）も調べない。そのノードより後ろは、使われなくて当然なので。
      if (target === undefined && !this.hasErrors()) {
        // 展開する前のノードで、出力からたどる。連番の上流も、つながっていると数える。部品は、出力のどれか 1 つでも使われていれば、入力を全部たどる。
        // 描画に使われない入力でも、部品の入力は省けない。つないだノードを、消してよいノードとして警告しない。
        const byTopId = new Map(top.map((entry) => [entry.id, entry]));
        const connected = new Set<string>();
        const connect = (id: string): void => {
          const topId = id.split(".")[0]!;
          if (connected.has(topId)) return;
          connected.add(topId);
          const entry = byTopId.get(topId);
          for (const input of Object.values((entry?.part ? entry.wired : compiled[topId]?.inputs) ?? {})) if (input) connect(input);
        };
        for (const root of roots) connect(root);
        for (const entry of top) {
          if (entry.def?.impl.kind === "output") continue;
          if (!connected.has(entry.id)) {
            this.warn("W_UNREACHABLE", entry.path, `ノード "${entry.id}" は出力につながっていません。描画には使われません。`);
          }
        }
      }
    }

    const used = new Set<string>();
    collectRefs(json.nodes ?? null, used);
    collectRefs(json.parts ?? null, used);
    for (const name of this.params.keys()) {
      if (!used.has(name)) this.warn("W_UNUSED_PARAM", `params.${name}`, `params の "${name}" は、どのノードからも参照されていません。`);
    }
    const usedParts = new Set<PartDef>();
    const markUsedPart = (part: PartDef): void => {
      if (usedParts.has(part)) return;
      usedParts.add(part);
      for (const inner of part.nodes) if (inner.part) markUsedPart(inner.part);
    };
    for (const entry of top) if (entry.part) markUsedPart(entry.part);
    for (const part of parts.values()) {
      if (!usedParts.has(part)) {
        this.warn("W_UNUSED_PART", part.path, `部品 "${part.name}" は、どのノードからも使われていません。`, `"type": "${PART_PREFIX}${part.name}" のノードを追加するか、部品を消す。`);
      }
    }

    if (!this.hasErrors()) {
      // 部品の中のノードは、部品の定義を調べるときに、既定値で調べてある。
      for (const entry of entries) if (entry.def && !entry.owner) this.sliderEnds(entry, entry.def, byId, canvas, partOutputAliases, null);
      if (!this.probing) this.pacedEnds(json);
    }

    if (!canvas || source === null || this.hasErrors()) return null;
    return { canvas, nodes: compiled, order, outputs, source, backSource, normalSource, flowSource, emissiveSource, pacers, flipbooks, volumes, instances, events, clips, variants, groups };
  }

  // ---- 連番（SPEC 14.7） ----

  /** 種類が連番のノードか。無効（disabled）でも true。接続の規則は、無効にしても変わらない。 */
  private isFlipbook(node: CompiledNode | undefined): node is CompiledNode {
    return node !== undefined && this.registry.get(node.type)?.impl.kind === "flipbook";
  }

  /** 連番として描くノードか。無効のものは、入力をそのまま通すので含まない。 */
  private isActiveFlipbook(node: CompiledNode | undefined): boolean {
    return this.isFlipbook(node) && node.disabled !== true;
  }

  /** 種類が立体のノードか。無効（disabled）でも true。 */
  private isVolume(node: CompiledNode | undefined): node is CompiledNode {
    return node !== undefined && this.registry.get(node.type)?.impl.kind === "volume";
  }

  /** 立体として描くノードか。無効のものは、入力をそのまま通すので含まない。 */
  private isActiveVolume(node: CompiledNode | undefined): boolean {
    return this.isVolume(node) && node.disabled !== true;
  }

  /**
   * 立体の接続の規則を調べる（E_VOLUME。SPEC 14.8）。source は、出力ノードの in。途中のノードを描くときは null。
   * - 断面の上流に、状態を持つノード、連番、別の立体を置けない。断面は、どの順で何枚描いても同じ絵になる必要がある。
   * - 式で z を使うノードは、立体の上流だけで使う。ほかの経路では、高さが決まらない。
   */
  private volumeRules(compiled: Record<string, CompiledNode>, entryOf: (id: string) => NodeEntry | undefined, source: string | null): void {
    const report = (id: string, message: string, hint: string): void => {
      const entry = entryOf(id);
      const issue: Issue = { severity: "error", code: "E_VOLUME", path: entry?.path ?? `nodes.${id}`, message, hint };
      if (entry?.owner) this.raiseInner(entry.owner, [issue]);
      else this.issues.push(issue);
    };
    /** root とその上流。stop が true を返したノードから先は、たどらない。 */
    const reach = (roots: readonly string[], stop: (node: CompiledNode) => boolean): CompiledNode[] => {
      const found = new Map<string, CompiledNode>();
      const visit = (id: string): void => {
        const node = compiled[id];
        if (!node || found.has(id)) return;
        found.set(id, node);
        if (!stop(node)) for (const input of Object.values(node.inputs)) if (input) visit(input);
      };
      for (const root of roots) visit(root);
      return [...found.values()];
    };
    for (const { id, type, inputs } of Object.values(compiled)) {
      const kind = this.registry.get(type)?.impl.kind;
      if (kind !== "volume" && kind !== "flipbook") continue;
      for (const node of reach(Object.values(inputs).filter((input): input is string => input !== null), () => false)) {
        const def = this.registry.get(node.type);
        if (kind === "flipbook") {
          if (def?.impl.kind === "volume") report(id, `連番 "${id}" の上流に、立体 "${node.id}"（${node.type}）があります。連番の中に立体は置けません。`, "立体は、連番を通さずに使う。");
        } else if (def?.stateful === true || def?.impl.kind === "flipbook" || def?.impl.kind === "volume") {
          report(id, `立体 "${id}" の上流に、"${node.id}"（${node.type}）があります。断面には、状態を持つノード、連番、別の立体を使えません。`, "粒や残像は、立体を描いた後に composite.blend で重ねる。");
        }
      }
    }
    if (source === null) return;
    for (const node of reach([source], (at) => this.isVolume(at))) {
      const name = Object.keys(node.params).find((key) => exprUsesZ(node.params[key]!));
      if (name !== undefined) {
        report(node.id, `ノード "${node.id}" の "${name}" の式が z を使っていますが、立体（image.volume）を通らずに出力へつながっています。z は、立体の断面の高さです。`, "image.volume の上流だけで使うか、z を使わない式にする。");
      }
    }
  }

  /** グラフに連番のノードがあるか。部品の中と、無効のものも数える。接続を調べる前に使うので、JSON のまま見る。 */
  private usesFlipbook(json: JsonObject): boolean {
    const inNodes = (nodes: JsonValue | undefined): boolean =>
      isObject(nodes) &&
      Object.values(nodes).some((node) => isObject(node) && typeof node.type === "string" && this.registry.get(node.type)?.impl.kind === "flipbook");
    return inNodes(json.nodes) || (isObject(json.parts) && Object.values(json.parts).some((part) => isObject(part) && inNodes(part.nodes)));
  }

  /** 連番のコマの数。ノード定義の範囲を外れていれば null（E_RANGE は、ノードの検査で報告する）。 */
  private cellCount(node: CompiledNode): number | null {
    const { cells } = constParams(node.params);
    const def = this.registry.get(node.type)?.params.cells;
    if (typeof cells !== "number" || def?.kind !== "int" || def.hardMin === undefined || def.hardMax === undefined) return null;
    return cells >= def.hardMin && cells <= def.hardMax ? cells : null;
  }

  /** run を、問題を記録せず、式の値も調べずに実行する。ノードどうしの接続だけを先に知るために使う。 */
  private wiring<T>(run: () => T): T {
    const outer = this.issues;
    this.issues = [];
    try {
      return this.withoutValues(run);
    } finally {
      this.issues = outer;
    }
  }

  /** run を、時刻ごとの式の値を調べずに実行する。ほかの問題は記録する。 */
  private withoutValues<T>(run: () => T): T {
    const outer = this.skipValues;
    this.skipValues = true;
    try {
      return run();
    } finally {
      this.skipValues = outer;
    }
  }

  /**
   * ノードの、式の値を調べる時刻を決める。返り値にないノードは、フレームの時刻で調べる。
   * - 連番の上流は、コマの時刻。グラフの nodes にあるほかのノードも使うなら、フレームの時刻も。target（単独で描くノード）とその上流も同じ。
   * - コマの数が誤っている連番の上流は、調べる時刻が決まらないので、値を調べない。
   * - 連番の塊に使う部品（連番のノード自身は中にないもの）の、どこにもつないでいない出力のためだけのノードは、描かず、
   *   時刻も決まらないので、値を調べない。連番より後ろのノードは、フレームの時刻と決まるので調べる。
   * - ほかの、部品の中の描かないノードは、フレームの時刻で調べる。描かないので、連番の上流にはフレームの時刻を加えない。
   *
   * unresolved は、書いた値の誤りで中のノードに展開できない、部品を使うノード。つないだ相手を使う時刻が決まらないので、上流の値も調べない。
   */
  private clocksFor(
    compiled: Record<string, CompiledNode>,
    entryOf: (id: string) => NodeEntry | undefined,
    canvas: CompiledCanvas | null,
    target: string | null,
    unresolved: readonly NodeEntry[],
  ): Map<string, NodeClock[]> {
    const clocks = new Map<string, NodeClock[]>();
    if (!canvas) return clocks;
    // 無効の部品の中のノードも、有効にしたときと同じ時刻で調べる。
    const inputsOf = (id: string): string[] =>
      [...Object.values(compiled[id]?.inputs ?? {}), ...Object.values(this.bypassedInputs.get(id) ?? {})].filter((input): input is string => input !== null);
    const collect = (roots: readonly string[], next: (id: string) => readonly string[]): Set<string> => {
      const found = new Set<string>();
      const stack = [...roots];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (!compiled[id] || found.has(id)) continue;
        found.add(id);
        stack.push(...next(id));
      }
      return found;
    };
    // 連番から先は、時刻が変わるのでたどらない。
    const upstream = (roots: readonly string[]): Set<string> => collect(roots, (id) => (this.isActiveFlipbook(compiled[id]) ? [] : inputsOf(id)));

    const ids = Object.keys(compiled);
    const flipbooks = ids.filter((id) => this.isActiveFlipbook(compiled[id]));
    if (flipbooks.length === 0 && unresolved.length === 0) return clocks;
    /** 部品の中のノードなら、その部品を使っているノードの ID。内側から外側への順。 */
    const around = (entry: NodeEntry | undefined): string[] => {
      const owners: string[] = [];
      for (let owner = entry?.owner; owner; owner = owner.owner) owners.push(owner.id);
      return owners;
    };
    const ownersOf = (id: string): string[] => around(entryOf(id));
    const books = new Map<string, NodeClock[]>();
    /** 連番の塊に使う部品を使っているノード。 */
    const feeding = new Set<string>();
    /** id の部品のうち、つないだ相手（to）自身は中にないものを、塊に使う部品と数える。 */
    const feed = (id: string, to: readonly string[]): void => {
      for (const owner of ownersOf(id)) if (!to.includes(owner)) feeding.add(owner);
    };
    for (const broken of unresolved) {
      for (const id of upstream(Object.values(broken.wired ?? {}).filter((input): input is string => input !== null))) {
        books.set(id, []);
        feed(id, around(broken));
      }
    }
    for (const flipbook of flipbooks) {
      const node = compiled[flipbook]!;
      if (!node.inputs.in) continue;
      const cells = this.cellCount(node);
      const book = entryOf(flipbook);
      for (const id of upstream([node.inputs.in])) {
        const own = books.get(id) ?? [];
        if (cells !== null) own.push({ canvas: { ...canvas, frames: cells, loop: false }, unit: "コマ", ...(book ? { book } : {}) });
        books.set(id, own);
        feed(id, ownersOf(flipbook));
      }
    }

    const users = new Map<string, string[]>();
    for (const id of ids) {
      for (const input of inputsOf(id)) {
        const list = users.get(input);
        if (list) list.push(id);
        else users.set(input, [id]);
      }
    }
    const after = collect(flipbooks, (id) => users.get(id) ?? []);
    // 部品の外のノードは、出力につながっていなくても、フレームの時刻で調べる。
    const roots = [...ids.filter((id) => !entryOf(id)?.owner && !books.has(id)), ...(target === null ? [] : [target])];
    const showing = new Set([...upstream(roots)].flatMap(ownersOf));
    /** 部品の出力にするノードか。 */
    const isOutput = (id: string): boolean => {
      const owner = entryOf(id)?.owner;
      return [owner?.part?.out, ...Object.values(owner?.part?.outputs ?? {})].some((output) => output && `${owner?.id}.${output}` === id);
    };
    // 塊に使う部品の、つないでいない出力から、それだけに使うノードへたどる。
    const undrawn = new Set<string>();
    const open = new Map(ids.map((id) => [id, users.get(id)?.length ?? 0]));
    const queue = ids.filter((id) => {
      if (open.get(id) !== 0 || after.has(id) || !isOutput(id)) return false;
      // 絵を使っている部品のうち、最も内側のもので決める。
      const nearest = ownersOf(id).find((owner) => feeding.has(owner) || showing.has(owner));
      return nearest !== undefined && feeding.has(nearest);
    });
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (id === target || books.has(id) || undrawn.has(id)) continue;
      undrawn.add(id);
      for (const input of inputsOf(id)) {
        const left = (open.get(input) ?? 0) - 1;
        open.set(input, left);
        if (left === 0) queue.push(input);
      }
    }
    const framed = upstream(roots.filter((id) => !undrawn.has(id)));
    for (const id of ids) {
      const own = books.get(id);
      if (own) clocks.set(id, [...(framed.has(id) ? [{ canvas, unit: "フレーム" as const }] : []), ...own]);
      else if (undrawn.has(id)) clocks.set(id, []);
    }
    return clocks;
  }

  /**
   * 部品の定義の中のノードを、調整値を既定値にして調べる時刻。
   * - 部品の中の連番の上流は、そのコマの時刻（コマの数も、既定値で決まる）。
   * - 部品を使っているノード（uses）のうち、そのノードが参照する調整値を変えていないものの時刻。
   *   コマの時刻では、式（"$名前" など）を渡している調整値は、値が既定値と同じでも、変えていると見なす。端にするときに、一緒に動かない。
   *
   * 調整値を変えている場所の時刻は使わない。既定値と、変えた後の時刻は、実際には組み合わさらないので、正しいグラフを
   * 誤りにしてしまう。その場所の値は、展開した中のノード（innerNode）で調べる。どちらもなければ、時刻が決まらないので、値を調べない。
   * local は、部品の中の接続。compiled は、グラフ全体の接続。
   */
  private partClocks(
    part: PartDef,
    local: Record<string, CompiledNode>,
    uses: readonly NodeEntry[],
    compiled: Record<string, CompiledNode>,
    canvas: CompiledCanvas | null,
  ): Map<string, NodeClock[]> {
    const clocks = new Map<string, NodeClock[]>();
    if (!canvas) return clocks;
    const inside = new Map<string, NodeClock[]>();
    for (const { id, raw } of part.nodes) {
      const node = local[id];
      if (!node || !this.isActiveFlipbook(node) || typeof raw.in !== "string") continue;
      const cells = this.cellCount(node);
      if (cells === null) continue;
      for (const source of this.upstreamIn(part, raw.in)) {
        inside.set(source, [...(inside.get(source) ?? []), { canvas: { ...canvas, frames: cells, loop: false }, unit: "コマ" }]);
      }
    }
    for (const { id, raw } of part.nodes) {
      const found = new Map<string, NodeClock>();
      const add = (clock: NodeClock): void => {
        found.set(`${clock.unit} ${clock.canvas.frames}`, clock);
      };
      for (const clock of inside.get(id) ?? []) add(clock);
      const refs = refsIn(raw);
      for (const use of uses) {
        const expanded = `${use.id}.${id}`;
        // ほかの誤りで接続が決まらない場所は、数えない。
        if (!use.scope || !compiled[expanded]) continue;
        if ([...refs].some((name) => this.differs(use, name))) continue;
        const given = (name: string): boolean => this.gives(use, name);
        const bound = [...refs].some(given);
        for (const clock of this.clocks.get(expanded) ?? [{ canvas, unit: "フレーム" as const }]) {
          // 部品の中の連番の上流は、コマの数を決める調整値を変えた場所の時刻も使わない。
          if (!clock.book || !(bound || [...this.cellsRefs(clock.book, use)].some(given))) add(clock);
        }
      }
      clocks.set(id, [...found.values()]);
    }
    return clocks;
  }

  /**
   * 部品の定義の中で、ref（"ID" か "ID.出力名"）の上流にあるノードの ID と、部品の入力の名前。ref のノードも含む。
   * 部品を使うノードは、つないだ出力が使う入力だけをたどる。連番から先は、時刻が変わるのでたどらない。
   */
  private upstreamIn(part: PartDef, ref: string): ReadonlySet<string> {
    const known = this.upstreams.get(part) ?? new Map<string, ReadonlySet<string>>();
    this.upstreams.set(part, known);
    const cached = known.get(ref);
    if (cached) return cached;
    const found = new Set<string>();
    known.set(ref, found);
    const seen = new Set<string>();
    const stack = [ref];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const dot = at.indexOf(".");
      const id = dot < 0 ? at : at.slice(0, dot);
      found.add(id);
      const entry = part.nodes.find((node) => node.id === id);
      if (!entry) continue;
      const { raw, def, part: inner } = entry;
      const disabled = raw.disabled === true || this.options.disabledNodes?.has(id) === true;
      let names = Object.keys(def?.inputs ?? {});
      if (inner) {
        const out = dot < 0 ? inner.out : (inner.outputs[at.slice(dot + 1)] ?? null);
        const reached = out === null ? new Set<string>() : this.upstreamIn(inner, out);
        // 無効の部品は、主な入力をそのまま通す。
        const passed = disabled ? ["in", ...inner.inputs].find((name) => typeof raw[name] === "string") : undefined;
        names = inner.inputs.filter((name) => reached.has(name) || name === passed);
      } else if (def?.impl.kind === "flipbook" && !disabled) {
        names = [];
      }
      for (const name of names) {
        const source = raw[name];
        if (typeof source === "string") stack.push(source);
      }
    }
    return found;
  }

  /** 連番（book）のコマの数を決める、部品 use の調整値の名前。book が use の中になければ空。 */
  private cellsRefs(book: NodeEntry, use: NodeEntry): Set<string> {
    let names = refsIn(book.raw.cells);
    let owner = book.owner;
    while (owner && owner !== use) {
      const { raw, part } = owner;
      names = new Set([...names].flatMap((name) => (part?.params.has(name) ? [...refsIn(raw[name])] : [])));
      owner = owner.owner;
    }
    return owner ? names : new Set();
  }

  /** 部品を使うノード use で、調整値 name の値が、既定値と違うか。 */
  private differs(use: NodeEntry, name: string): boolean {
    const own = use.part?.params.get(name);
    return own !== undefined && JSON.stringify(use.scope?.get(name)?.value) !== JSON.stringify(own.value);
  }

  /** 部品を使うノード use が、調整値 name に、既定値と違う値か、式を渡しているか。 */
  private gives(use: NodeEntry, name: string): boolean {
    return use.part?.params.has(name) === true && (refsIn(use.raw[name]).size > 0 || this.differs(use, name));
  }

  private keepSource(part: PartDef | null, name: string): string {
    const key = `${part?.name ?? ""} ${name}`;
    this.sources.set(key, { part, name });
    return key;
  }

  /** owner の部品の中（省略すると、グラフの nodes）に書いた names の値を決める params のキー。部品を使うノードが値を渡していれば、渡した側へたどる。 */
  private sourcesOf(names: ReadonlySet<string>, owner: NodeEntry | undefined): Set<string> {
    const found = new Set<string>();
    let at = owner;
    let level = names;
    while (level.size > 0) {
      const next = new Set<string>();
      for (const name of level) {
        if (!at?.part?.params.has(name)) found.add(this.keepSource(null, name));
        else if (!this.gives(at, name)) found.add(this.keepSource(at.part, name));
        else for (const ref of refsIn(at.raw[name])) next.add(ref);
      }
      at = at?.owner;
      level = next;
    }
    return found;
  }

  /**
   * 端にするとき、グラフ全体を検証し直す params を集める。
   * - 連番のコマの数を決めるもの。変えると、上流の式の値を調べる時刻が変わる。
   * - 連番の塊に使う部品のうち、調整値を変えて使う場所で、上流の式の値を決めるもの。部品の定義の検査では、その場所の値を調べない（partClocks）。
   * entries は、部品を展開した後のノード。
   */
  private findPaced(parts: ReadonlyMap<string, PartDef>, entries: readonly NodeEntry[]): void {
    // 部品の定義。使っていない部品も調べる。
    const cells = new Map<PartDef, Set<string>>();
    const gather = (part: PartDef): Set<string> => {
      const known = cells.get(part);
      if (known) return known;
      const own = new Set<string>();
      cells.set(part, own);
      const add = (value: JsonValue | undefined): void => {
        for (const name of refsIn(value)) {
          this.paced.add(this.keepSource(part.params.has(name) ? part : null, name));
          if (part.params.has(name)) own.add(name);
        }
      };
      for (const { raw, def, part: inner } of part.nodes) {
        if (inner) for (const name of gather(inner)) add(raw[name]);
        else if (def?.impl.kind === "flipbook") add(raw.cells);
      }
      return own;
    };
    for (const part of parts.values()) gather(part);

    for (const entry of entries) {
      const refs = refsIn(entry.raw);
      const own = this.sourcesOf(refs, entry.owner);
      const group = (keys: ReadonlySet<string>): void => {
        if (keys.size > 1) this.timings.set([...keys].sort().join(), keys);
      };
      if (entry.def?.impl.kind === "flipbook") {
        for (const key of own) this.paced.add(key);
        group(own);
      }
      for (const { book } of this.clocks.get(entry.id) ?? []) {
        if (!book) continue;
        const { owner } = entry;
        const keys = new Set([...own, ...this.sourcesOf(refsIn(book.raw.cells), book.owner)]);
        if (owner && [...refs, ...this.cellsRefs(book, owner)].some((name) => this.gives(owner, name))) for (const key of keys) this.paced.add(key);
        group(keys);
      }
    }
  }

  /** 連番の接続の規則を調べる（E_FLIPBOOK、W_FLIPBOOK_MODE）。受け取れる入力は、ノード定義の sheet で決まる。 */
  private flipbookRules(compiled: Record<string, CompiledNode>, entryOf: (id: string) => NodeEntry | undefined): void {
    const report = (entry: NodeEntry, issue: Issue): void => {
      if (entry.owner) this.raiseInner(entry.owner, [issue]);
      else this.issues.push(issue);
    };
    // 無効の部品は入力をそのまま通すが、つなげる相手の規則は、有効にしたときと同じ（部品でないノードの disabled と同じ）。
    const inputsOf = (id: string): CompiledNode["inputs"] => this.bypassedInputs.get(id) ?? compiled[id]?.inputs ?? {};
    // 入れ子は、実際に描く経路（つなぎ替えた後の入力）でも調べる。描く経路に別の連番があると、描けない。
    const upstreamFlipbook = (id: string, seen = new Set<string>()): string | null => {
      if (seen.has(id)) return null;
      seen.add(id);
      for (const source of [...Object.values(inputsOf(id)), ...Object.values(compiled[id]?.inputs ?? {})]) {
        if (!source) continue;
        const found = this.isFlipbook(compiled[source]) ? source : upstreamFlipbook(source, seen);
        if (found) return found;
      }
      return null;
    };
    for (const node of Object.values(compiled)) {
      const def = this.registry.get(node.type);
      const entry = entryOf(node.id);
      if (!def || !entry) continue;
      const { path, raw } = entry;
      for (const [name, source] of Object.entries(inputsOf(node.id))) {
        if (!source || !this.isFlipbook(compiled[source])) continue;
        const sheet = def.inputs[name]?.sheet ?? null;
        if (!sheet) {
          const allowed = [...this.registry.values()].flatMap((other) =>
            Object.entries(other.inputs).flatMap(([input, { sheet: accepts }]) => (accepts ? [`${other.type} の ${input}`] : [])),
          );
          report(entry, {
            severity: "error",
            code: "E_FLIPBOOK",
            path: `${path}.${name}`,
            message: `連番 "${source}"（${compiled[source].type}）は、ノード "${node.id}"（${node.type}）の "${name}" にはつなげません。つなげるのは ${allowed.join("、")} だけです。`,
            hint: "加工は、連番の上流か、粒を重ねた後で行う。",
          });
          continue;
        }
        for (const key of sheet.grid) {
          if (raw[key] === undefined) continue;
          report(entry, {
            severity: "error",
            code: "E_FLIPBOOK",
            path: `${path}.${key}`,
            message: `連番 "${source}" をつないだノードには、"${key}" を書けません。列数と行数は、連番から受け取ります。`,
            hint: `"${key}" を消す。`,
          });
        }
        if (raw[sheet.mode] === undefined) {
          report(entry, {
            severity: "warning",
            code: "W_FLIPBOOK_MODE",
            path: `${path}.${sheet.mode}`,
            message: `連番 "${source}" をつないだノードに "${sheet.mode}" がありません。既定の値では、粒ごとに 1 コマで止まり、連番が再生されません。`,
            hint: `"${sheet.mode}": "life" を追加する。1 コマで止めるなら "random" と明記する。`,
          });
        }
      }
      if (!this.isFlipbook(node) || !node.inputs.in || this.isFlipbook(compiled[node.inputs.in])) continue;
      const nested = upstreamFlipbook(node.id);
      if (nested) {
        report(entry, {
          severity: "error",
          code: "E_FLIPBOOK",
          path: `${path}.in`,
          message: `連番 "${node.id}" の上流に、別の連番 "${nested}" があります。連番は入れ子にできません。`,
          hint: "上流の粒には、連番ではなく、ふつうの絵をつなぐ。",
        });
      }
    }
  }

  // ---- 部品（SPEC 2.6） ----

  /** scope の調整値を、params に重ねた状態で、run を実行する。部品の中では、部品の調整値が、同じ名前の params より優先になる。 */
  private withScope<T>(scope: ReadonlyMap<string, GraphParam>, run: () => T): T {
    const saved = [...scope.keys()].map((name) => [name, this.params.get(name)] as const);
    for (const [name, param] of scope) this.params.set(name, param);
    try {
      return run();
    } finally {
      for (const [name, param] of saved) {
        if (param) this.params.set(name, param);
        else this.params.delete(name);
      }
    }
  }

  private readParts(raw: JsonValue | undefined, canvas: CompiledCanvas | null): Map<string, PartDef> {
    const parts = new Map<string, PartDef>();
    if (raw === undefined) return parts;
    if (!isObject(raw)) {
      this.error("E_STRUCTURE", "parts", `parts は { "部品の名前": { "nodes": ..., "out": ... } } の形で書きます（実際は ${show(raw)}）。`);
      return parts;
    }

    // パス 1: 各部品の枠組み（名前・入力・調整値・出力名）を先に集める（部品どうしのネスト参照を許すため）。
    const rawEntries: { name: string; value: JsonObject; part: PartDef; before: number }[] = [];
    for (const [name, value] of Object.entries(raw)) {
      const path = `parts.${name}`;
      if (!NAME.test(name)) {
        this.nameError(path, "部品の名前", name);
        continue;
      }
      if (!isObject(value)) {
        this.error("E_STRUCTURE", path, `部品 "${name}" は { "nodes": ..., "out": ... } の形で書きます（実際は ${show(value)}）。`);
        continue;
      }
      const before = this.issues.length;
      for (const key of Object.keys(value)) {
        if (!PART_KEYS.includes(key)) this.unknownKey(`${path}.${key}`, key, `部品 "${name}" に "${key}" というキーはありません。`, PART_KEYS);
      }
      for (const key of ["label", "comment"]) {
        if (value[key] !== undefined && typeof value[key] !== "string") {
          this.error("E_TYPE", `${path}.${key}`, `${key} には文字列が必要です（実際は ${show(value[key])}）。`);
        }
      }
      // layout は GUI だけが使う。内容は見ない（SPEC 2.5）。

      const inputs: string[] = [];
      if (value.inputs !== undefined) {
        if (!Array.isArray(value.inputs)) {
          this.error("E_TYPE", `${path}.inputs`, `inputs には、入力の名前を並べて書きます（["in", "mask"] の形。実際は ${show(value.inputs)}）。`);
        } else {
          value.inputs.forEach((input, index) => {
            const inputPath = `${path}.inputs[${index}]`;
            if (typeof input !== "string") this.error("E_TYPE", inputPath, `入力の名前は、文字列で書きます（実際は ${show(input)}）。`);
            else if (!NAME.test(input)) this.nameError(inputPath, "部品の入力の名前", input);
            else if (input === "type" || input === "comment" || input === "disabled") this.error("E_PART", inputPath, `部品の入力に、"${input}" という名前は使えません。`);
            else if (inputs.includes(input)) this.error("E_PART", inputPath, `部品 "${name}" の入力に、"${input}" が 2 回あります。`);
            else inputs.push(input);
          });
        }
      }

      const params = new Map<string, GraphParam>();
      const paramDefs: Record<string, ParamDef> = {};
      if (value.params !== undefined) {
        if (!isObject(value.params)) {
          this.error("E_TYPE", `${path}.params`, `params は { "名前": 値 } の形で書きます（実際は ${show(value.params)}）。`);
        } else {
          for (const [paramName, paramRaw] of Object.entries(value.params)) {
            const paramPath = `${path}.params.${paramName}`;
            if (!NAME.test(paramName)) {
              this.nameError(paramPath, "部品の調整値の名前", paramName);
            } else if (paramName === "type" || paramName === "comment" || paramName === "disabled") {
              this.error("E_PART", paramPath, `部品の調整値に、"${paramName}" という名前は使えません。`);
            } else if (inputs.includes(paramName)) {
              this.error("E_PART", paramPath, `部品 "${name}" の "${paramName}" が、入力と調整値の両方にあります。`);
            } else {
              const param = this.readParam(paramRaw, paramPath);
              const label = isObject(paramRaw) && typeof paramRaw.label === "string" ? paramRaw.label : paramName;
              const def = param ? partParamDef(param, paramRaw, label) : null;
              if (param && def) {
                params.set(paramName, param);
                paramDefs[paramName] = def;
              }
            }
          }
        }
      }

      const declaredOutNames: string[] = [];
      if (isObject(value.outputs)) {
        for (const outName of Object.keys(value.outputs)) {
          if (NAME.test(outName)) declaredOutNames.push(outName);
        }
      }

      const label = typeof value.label === "string" ? value.label : name;
      const def: NodeDef = {
        type: `${PART_PREFIX}${name}`,
        category: "part",
        summary: label,
        inputs: Object.fromEntries(inputs.map((input) => [input, PART_INPUT])),
        ...(declaredOutNames.length > 0 ? { outputs: declaredOutNames } : {}),
        params: paramDefs,
        impl: { kind: "fragment", fragment: "" },
        stateful: false,
        guides: false,
      };
      const part: PartDef = {
        name,
        path,
        def,
        params,
        inputs,
        nodes: [],
        out: null,
        outputs: {},
        hasNamedOutputs: value.outputs !== undefined,
        usable: false,
        issueKeys: new Set(),
      };
      parts.set(name, part);
      this.partDefs.set(name, def);
      rawEntries.push({ name, value, part, before });
    }

    // パス 2: 中の nodes・out・outputs を読む（ネスト部品の参照も解決）。
    for (const { name, value, part } of rawEntries) {
      const path = part.path;
      const nodes = this.readNodes(value.nodes, `${path}.nodes`, parts, true) ?? [];
      part.nodes = nodes;
      for (const entry of nodes) {
        if (part.inputs.includes(entry.id)) this.error("E_PART", entry.path, `部品 "${name}" の "${entry.id}" が、入力と、中のノードの両方にあります。`);
      }
      this.readGroups(value.groups, `${path}.groups`, new Set(nodes.map((entry) => entry.id)));

      const validInnerRef = (ref: string): boolean => {
        if (nodes.some((entry) => entry.id === ref)) return true;
        const dot = ref.indexOf(".");
        if (dot > 0) {
          const subId = ref.slice(0, dot);
          const subOut = ref.slice(dot + 1);
          const sub = nodes.find((entry) => entry.id === subId);
          if (sub?.part && sub.part.def.outputs?.includes(subOut)) return true;
        }
        return false;
      };

      const outputs: Record<string, string> = {};
      if (value.outputs !== undefined) {
        if (!isObject(value.outputs) || Object.keys(value.outputs).length === 0) {
          this.error("E_PART", `${path}.outputs`, `outputs は { "出力名": "中のノード ID" } を 1 つ以上持つオブジェクトで書きます（実際は ${show(value.outputs)}）。`);
        } else {
          for (const [outName, targetRef] of Object.entries(value.outputs)) {
            const outPath = `${path}.outputs.${outName}`;
            if (!NAME.test(outName)) {
              this.nameError(outPath, "部品の出力名", outName);
              continue;
            }
            if (typeof targetRef !== "string") {
              this.error("E_PART", outPath, `outputs.${outName} には中のノード ID を文字列で書きます（実際は ${show(targetRef)}）。`);
              continue;
            }
            if (!validInnerRef(targetRef)) {
              const near = suggest(targetRef, nodes.map((entry) => entry.id));
              this.error("E_BAD_REF", outPath, `outputs.${outName} が指す "${targetRef}" というノードは、部品 "${name}" の中にありません。`, near ? `"${near}" を使う。` : undefined);
              continue;
            }
            // 展開した後は、中のノードの ID も出力の名前も "<使っているノードの ID>.<名前>" になる。同じ名前で、別のノードは指せない。
            if (targetRef !== outName && nodes.some((entry) => entry.id === outName)) {
              this.error(
                "E_PART",
                outPath,
                `部品 "${name}" の出力の名前 "${outName}" が、中のノードの ID と同じです（この出力が指すのは "${targetRef}"）。`,
                `出力の名前を、中のノードにない名前に変える。"<使っているノードの ID>.${outName}" とつないだ箇所も、同じ名前に変える。`,
              );
            }
            outputs[outName] = targetRef;
          }
        }
      }
      part.outputs = outputs;

      let out: string | null = null;
      if (value.out === undefined && Object.keys(outputs).length > 0) {
        out = Object.values(outputs)[0]!;
      } else if (typeof value.out !== "string") {
        const last = nodes[nodes.length - 1]?.id;
        const message = value.out === undefined ? `部品 "${name}" に out がありません。` : `out には、中のノードの ID を文字列で書きます（実際は ${show(value.out)}）。`;
        this.error("E_PART", `${path}.out`, `${message}out は、部品の出力にするノードです。`, last ? `"out": "${last}" を追加する。` : undefined);
      } else if (!validInnerRef(value.out)) {
        const near = suggest(value.out, nodes.map((entry) => entry.id));
        this.error("E_BAD_REF", `${path}.out`, `out が指す "${value.out}" というノードは、部品 "${name}" の中にありません。`, near ? `"${near}" を使う。` : undefined);
      } else {
        out = value.out;
      }
      part.out = out;
    }

    // パス 3: 部品どうしの循環参照を検出し、依存のない葉の部品から順に検証する。
    const cyclic = new Set<string>();
    const visitState = new Map<string, "visiting" | "done">();
    const sortedNames: string[] = [];
    const visitPart = (name: string, trail: string[]): void => {
      const state = visitState.get(name);
      if (state === "done") return;
      if (state === "visiting") {
        const start = trail.indexOf(name);
        const loop = [...trail.slice(start), name].join(" → ");
        if (!cyclic.has(name)) {
          this.error("E_CYCLE", `parts.${name}`, `部品の参照に循環があります（${loop}）。部品どうしが互いに参照しないようにします。`);
        }
        for (const member of trail.slice(start)) cyclic.add(member);
        return;
      }
      visitState.set(name, "visiting");
      const part = parts.get(name);
      if (part) {
        for (const inner of part.nodes) {
          if (inner.part) visitPart(inner.part.name, [...trail, name]);
        }
      }
      visitState.set(name, "done");
      sortedNames.push(name);
    };
    for (const { name } of rawEntries) visitPart(name, []);

    const byName = new Map(rawEntries.map((item) => [item.name, item]));
    for (const name of sortedNames) {
      const item = byName.get(name);
      if (!item) continue;
      const { part, before } = item;
      if (cyclic.has(name)) {
        part.usable = false;
        continue;
      }
      this.checkPart(part, canvas);
      const found = this.issues.slice(before);
      part.usable = part.out !== null && !found.some((issue) => issue.severity === "error");
      part.issueKeys = new Set(found.map((issue) => `${issue.code} ${issue.path}`));
    }
    return parts;
  }

  /** 部品の中のノードを、調整値を既定値にして調べるための準備。clocks と sliderEnds のキーは、部品の中の ID。 */
  private partNodes(
    part: PartDef,
    canvas: CompiledCanvas | null,
  ): { local: Map<string, NodeEntry>; build: () => Record<string, CompiledNode>; sliderEnds: () => void } {
    const local = new Map(part.nodes.map((entry) => [entry.id, entry]));
    const localAliases = new Set<string>();
    for (const entry of part.nodes) {
      if (entry.part?.hasNamedOutputs) {
        for (const outName of Object.keys(entry.part.outputs)) {
          const alias = `${entry.id}.${outName}`;
          local.set(alias, entry);
          localAliases.add(alias);
        }
      }
    }
    for (const input of part.inputs) {
      if (!local.has(input)) local.set(input, { id: input, path: `${part.path}.inputs`, raw: {}, def: PART_INPUT_DEF, part: null });
    }
    const build = (): Record<string, CompiledNode> =>
      this.withScope(part.params, () => {
        const nodes: Record<string, CompiledNode> = {};
        for (const entry of part.nodes) if (entry.def) nodes[entry.id] = this.node(entry, entry.def, local, canvas, localAliases);
        return nodes;
      });
    const sliderEnds = (): void =>
      this.withScope(part.params, () => {
        for (const entry of part.nodes) if (entry.def) this.sliderEnds(entry, entry.def, local, canvas, localAliases, part);
      });
    return { local, build, sliderEnds };
  }

  /**
   * 部品の定義を、調整値を既定値にして調べる。使っているノードがなくても、定義の誤りが分かる。
   * 連番があるグラフでは、式の値と調整値の端は、接続が決まった後で調べる（checkPartTimes）。
   */
  private checkPart(part: PartDef, canvas: CompiledCanvas | null): void {
    const before = this.issues.length;
    const { local, build, sliderEnds } = this.partNodes(part, canvas);
    const compiled = this.deferPartTimes ? this.withoutValues(build) : build();
    if (part.nodes.some((entry) => entry.def?.impl.kind === "flipbook")) this.flipbookRules(compiled, (id) => local.get(id));
    this.cycles(compiled, (id) => `${part.path}.nodes.${id}`);

    // 部品の出力（out および outputs のいずれか）につながらない、中のノード。
    const outTargets = new Set<string>();
    if (part.out !== null) outTargets.add(part.out.split(".")[0]!);
    for (const targetRef of Object.values(part.outputs)) outTargets.add(targetRef.split(".")[0]!);
    if (outTargets.size > 0) {
      const visited = new Set<string>();
      const visit = (id: string): void => {
        const base = id.split(".")[0]!;
        if (visited.has(base)) return;
        visited.add(base);
        for (const input of Object.values(compiled[base]?.inputs ?? {})) if (input) visit(input);
      };
      for (const targetId of outTargets) visit(targetId);
      for (const entry of part.nodes) {
        if (!visited.has(entry.id)) this.warn("W_UNREACHABLE", entry.path, `部品 "${part.name}" の中のノード "${entry.id}" は、部品の出力（out）につながっていません。`);
      }
      for (const input of part.inputs) {
        if (!visited.has(input)) this.warn("W_UNREACHABLE", `${part.path}.inputs`, `部品 "${part.name}" の入力 "${input}" は、中のどのノードにもつながっていません。`);
      }
    }
    const used = new Set<string>();
    for (const entry of part.nodes) collectRefs(entry.raw, used);
    for (const name of part.params.keys()) {
      if (!used.has(name)) this.warn("W_UNUSED_PARAM", `${part.path}.params.${name}`, `部品 "${part.name}" の調整値 "${name}" は、中のどのノードからも参照されていません。`);
    }
    if (!this.deferPartTimes && !this.issues.slice(before).some((issue) => issue.severity === "error")) sliderEnds();
  }

  /**
   * checkPart で後回しにした、部品の定義の式の値と、調整値の端を調べる。
   * uses は、部品を使っているノード。compiled は、グラフ全体の接続。調べる時刻は partClocks で決める。
   */
  private checkPartTimes(
    part: PartDef,
    canvas: CompiledCanvas | null,
    uses: readonly NodeEntry[],
    compiled: Record<string, CompiledNode>,
  ): void {
    // 定義に誤りがあれば、直してから調べる。
    if (!part.usable) return;
    const { build, sliderEnds } = this.partNodes(part, canvas);
    const outerClocks = this.clocks;
    const outerIssues = this.issues;
    this.clocks = this.partClocks(part, this.wiring(build), uses, compiled, canvas);
    this.issues = [];
    build();
    if (!this.hasErrors()) sliderEnds();
    const found = this.issues;
    this.issues = outerIssues;
    this.clocks = outerClocks;
    for (const issue of found) {
      const key = `${issue.code} ${issue.path}`;
      // 時刻に依らない問題は、checkPart で報告してある。
      if (part.issueKeys.has(key)) continue;
      part.issueKeys.add(key);
      this.issues.push(issue);
    }
  }

  /**
   * 部品の中のノードを、使っているノード（owner）の調整値と、入力のつなぎ先で調べる。
   * 定義は、既定値で調べて、エラーがないことを確認してある。ここで出る問題は、このノードに書いた値のときだけ起きるもの。
   */
  private innerNode(
    entry: NodeEntry,
    def: NodeDef,
    owner: NodeEntry,
    byId: Map<string, NodeEntry>,
    canvas: CompiledCanvas | null,
    partOutputAliases: ReadonlySet<string>,
  ): CompiledNode {
    const part = owner.part!;
    const raw: JsonObject = { ...entry.raw };
    // 入力の書き換え。中のノードの ID（子部品の "sub.out" 含む）は展開後の ID に。部品の入力の名前は使っているノードがつないだ先に。
    const through = new Set<string>();
    for (const name of Object.keys(def.inputs)) {
      const value = raw[name];
      if (typeof value !== "string") continue;
      if (part.inputs.includes(value)) {
        const wired = owner.wired?.[value];
        if (wired) {
          raw[name] = wired;
          through.add(wired);
        } else {
          delete raw[name];
        }
      } else {
        raw[name] = `${owner.id}.${value}`;
      }
    }
    const outer = this.issues;
    this.issues = [];
    const node = this.withScope(owner.scope ?? new Map(), () => this.node({ ...entry, raw, through }, def, byId, canvas, partOutputAliases));
    const found = this.issues;
    this.issues = outer;
    this.raiseInner(owner, found);
    if (entry.bypass) {
      const wired = entry.bypass.wired ?? {};
      const primary = wired.in ?? Object.values(wired).find((v) => v !== null) ?? null;
      this.bypassedInputs.set(node.id, node.inputs);
      return { ...node, inputs: primary ? { in: primary } : {}, disabled: true };
    }
    return node;
  }

  /** 部品の中のノードで見つかった問題を、部品を使っているノード（owner）の問題として報告する。 */
  private raiseInner(owner: NodeEntry, found: readonly Issue[]): void {
    const part = owner.part!;
    const prefix = `${part.path}.nodes.`;
    for (const issue of found) {
      // 既定値で調べたときにも出た問題は、定義の場所に、もう報告してある。
      if (part.issueKeys.has(`${issue.code} ${issue.path}`)) continue;
      const where = issue.path.startsWith(prefix) ? issue.path.slice(prefix.length) : issue.path;
      const message = `部品 "${part.name}" の中の "${where}" が、このノードに書いた値では、${issue.severity === "error" ? "エラー" : "警告"}になります: ${issue.message}`;
      this.issues.push({ severity: issue.severity, code: issue.code, path: owner.path, message, ...(issue.hint ? { hint: issue.hint } : {}) });
    }
  }

  /**
   * params をスライダーの端（min、max）にしても、このノードがエラーにならないかを調べる（W_PARAM_RANGE）。
   * 既定値でしか調べないと、人間がスライダーを動かしたときに初めてエラーになる。
   * 調べるのは端の組み合わせだけなので、途中の値でだけ外れる式は見つけられない。
   * グラフ全体を検証し直して調べる params（paced）は、ここでは調べない。part は、部品の定義の中のノードなら、その部品。
   */
  private sliderEnds(
    entry: NodeEntry,
    def: NodeDef,
    byId: Map<string, NodeEntry>,
    canvas: CompiledCanvas | null,
    partOutputAliases: ReadonlySet<string>,
    part: PartDef | null,
  ): void {
    const ranged = [...refsIn(entry.raw)]
      .map((name) => {
        const own = part?.params.has(name) ? part : null;
        if (this.paced.has(this.keepSource(own, name))) return [];
        // 検証し直した中では、グラフの params と一緒に示すので、同じ名前を区別できるようにする。
        return endsOf(name, this.params.get(name), this.probing && own ? own : undefined);
      })
      .filter((ends) => ends.length > 0);
    const reported = new Set<string>();
    // 1 つずつ端にする場合を先に調べる。原因の params を 1 つに絞って示せる。その後で、同時に端にする組み合わせ。
    for (const setting of [...ranged.flatMap((ends) => ends.map((end) => [end])), ...endCombos(ranged)]) {
      const saved = setting.map(({ name }) => [name, this.params.get(name)!] as const);
      for (const { name, value } of setting) this.params.set(name, { ...this.params.get(name)!, value });
      const outer = this.issues;
      this.issues = [];
      this.node(entry, def, byId, canvas, partOutputAliases);
      const errors = this.issues.filter((issue) => issue.severity === "error");
      this.issues = outer;
      for (const [name, param] of saved) this.params.set(name, param);
      for (const issue of errors) {
        if (reported.has(issue.path)) continue;
        reported.add(issue.path);
        this.warnEnds(setting, issue);
      }
    }
  }

  /**
   * コマの数を決める params など（findPaced）を端にしたグラフを、全体として検証し直し、出たエラーを W_PARAM_RANGE にする。
   * コマの数が変わると、連番の上流のすべてで、式の値を調べる時刻が変わる。値を書き換えたときと同じ検証をするので、部品を通した場合も結果が一致する。
   * ほかの params との組み合わせは、検証し直した中の sliderEnds で調べる。
   */
  private pacedEnds(json: JsonObject): void {
    const reported = new Set(this.atEnds.map(({ issue }) => issue.path));
    /** setting を端にして検証し直す。エラーがあれば true。 */
    const probe = (setting: readonly SliderEnd[]): boolean => {
      const compiler = new Compiler(this.registry, this.options, true);
      compiler.compile(setting.reduce(withEnd, json));
      // 値を変えても、つなぎ先の名前は変わらない。E_BAD_REF は、部品の定義がエラーになって出力を使えないだけなので、報告しない。
      const errors = compiler.issues.filter(({ severity, code }) => severity === "error" && code !== "E_BAD_REF");
      // この設定だけでエラーになるなら、ほかの params との組み合わせは報告しない。
      for (const found of errors.length > 0 ? errors.map((issue) => ({ setting: [], issue })) : compiler.atEnds) {
        if (reported.has(found.issue.path)) continue;
        reported.add(found.issue.path);
        this.warnEnds([...setting, ...found.setting], found.issue);
      }
      return errors.length > 0;
    };
    const ends = new Map<string, SliderEnd[]>();
    for (const key of this.paced) {
      const { part, name } = this.sources.get(key)!;
      // 1 つだけでエラーになる端は、組み合わせでは調べない。同じ原因の誤りを、別の場所にも出してしまう。
      const alone = endsOf(name, (part ? part.params : this.params).get(name), part ?? undefined).filter((end) => !probe([end]));
      if (alone.length > 0) ends.set(key, alone);
    }
    const done = new Set<string>();
    for (const keys of this.timings.values()) {
      for (const setting of endCombos([...keys].flatMap((key) => (ends.has(key) ? [ends.get(key)!] : [])))) {
        const text = endsText(setting);
        if (!done.has(text)) probe(setting);
        done.add(text);
      }
    }
  }

  private warnEnds(setting: readonly SliderEnd[], issue: Issue): void {
    this.atEnds.push({ setting, issue });
    this.warn(
      "W_PARAM_RANGE",
      issue.path,
      `params の ${endsText(setting)}にすると、エラーになります: ${issue.message} params の min、max を狭めるか、式を clamp(式, 下限, 上限) で囲みます。`,
    );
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
    let refSize: readonly [number, number] | undefined;
    if (raw.refSize !== undefined) {
      const rs = raw.refSize;
      if (Array.isArray(rs) && rs.length === 2 && isIntIn(rs[0], 1, 2048) && isIntIn(rs[1], 1, 2048)) {
        refSize = [rs[0], rs[1]];
      } else {
        bad("refSize", " [基準幅, 基準高さ] で、各 1〜2048 の整数です");
      }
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
    let anchor: readonly [number, number] = [0.5, 0.5];
    if (raw.anchor !== undefined) {
      const a = raw.anchor;
      if (
        Array.isArray(a) &&
        a.length === 2 &&
        typeof a[0] === "number" &&
        Number.isFinite(a[0]) &&
        a[0] >= 0 &&
        a[0] <= 1 &&
        typeof a[1] === "number" &&
        Number.isFinite(a[1]) &&
        a[1] >= 0 &&
        a[1] <= 1
      ) {
        anchor = [a[0], a[1]];
      } else {
        bad("anchor", " [x, y] で、各 0〜1 の数値です");
      }
    }
    let frameDurations: number[] | undefined;
    if (raw.frameDurations !== undefined) {
      const fd = raw.frameDurations;
      if (!Array.isArray(fd) || (frames > 0 && fd.length !== frames)) {
        bad("frameDurations", ` frames（${frames || "整数"}）と同じ長さの数値配列です`);
      } else {
        const list: number[] = [];
        let fdOk = true;
        fd.forEach((item, index) => {
          if (typeof item === "number" && Number.isFinite(item) && item >= 0.05 && item <= 100) {
            list.push(item);
          } else {
            this.error("E_CANVAS", `canvas.frameDurations[${index}]`, `frameDurations の各値は 0.05〜100 の数値です（実際は ${show(item)}）。`);
            fdOk = false;
            ok = false;
          }
        });
        if (fdOk && list.some((v) => v !== 1)) frameDurations = list;
      }
    }
    return ok
      ? { width, height, ...(refSize ? { refSize } : {}), frames, fps, loop, anchor, ...(frameDurations ? { frameDurations } : {}) }
      : null;
  }

  // ---- events / variants / groups ----

  private readEvents(raw: JsonValue | undefined, canvas: CompiledCanvas | null): CompiledEvent[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
      this.error("E_TYPE", "events", `events は [{ "frame": 0, "name": "hit" }] の配列で書きます（実際は ${show(raw)}）。`);
      return [];
    }
    const list: CompiledEvent[] = [];
    const seen = new Set<string>();
    const maxFrame = canvas ? canvas.frames - 1 : 255;
    raw.forEach((item, index) => {
      const path = `events[${index}]`;
      if (!isObject(item)) {
        this.error("E_TYPE", path, `イベントは { "frame": 整数, "name": "名前" } の形で書きます（実際は ${show(item)}）。`);
        return;
      }
      for (const key of Object.keys(item)) {
        if (!EVENT_KEYS.includes(key)) {
          this.unknownKey(`${path}.${key}`, key, `イベントに "${key}" というキーはありません。`, EVENT_KEYS);
        }
      }
      let ok = true;
      if (typeof item.frame !== "number" || !Number.isInteger(item.frame) || item.frame < 0 || item.frame > maxFrame) {
        this.error("E_EVENT_FRAME", `${path}.frame`, `frame は 0〜${maxFrame} の整数です（実際は ${show(item.frame)}）。`);
        ok = false;
      }
      if (typeof item.name !== "string" || !EVENT_NAME.test(item.name)) {
        this.error("E_EVENT_NAME", `${path}.name`, `イベント名 ${show(item.name)} は使えません。英字で始め、英数字と _ . - だけを使います。`);
        ok = false;
      }
      if (item.comment !== undefined && typeof item.comment !== "string") {
        this.error("E_TYPE", `${path}.comment`, `comment には文字列が必要です（実際は ${show(item.comment)}）。`);
        ok = false;
      }
      if (!ok) return;
      const frame = item.frame as number;
      const name = item.name as string;
      const key = `${frame}:${name}`;
      if (seen.has(key)) {
        this.error("E_EVENT_DUPLICATE", path, `フレーム ${frame} にイベント "${name}" が重複しています。`);
        return;
      }
      seen.add(key);
      list.push({
        frame,
        name,
        ...(typeof item.comment === "string" && item.comment !== "" ? { comment: item.comment } : {}),
      });
    });
    list.sort((a, b) => a.frame - b.frame || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return list;
  }

  private readClips(raw: JsonValue | undefined, canvas: CompiledCanvas | null): CompiledClip[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
      this.error("E_TYPE", "clips", `clips は [{ "name": "intro", "from": 0, "to": 3 }] の配列で書きます（実際は ${show(raw)}）。`);
      return [];
    }
    const list: CompiledClip[] = [];
    const seen = new Set<string>();
    const maxFrame = canvas ? canvas.frames - 1 : 255;
    raw.forEach((item, index) => {
      const path = `clips[${index}]`;
      if (!isObject(item)) {
        this.error("E_TYPE", path, `クリップは { "name": "名前", "from": 開始, "to": 終了 } の形で書きます（実際は ${show(item)}）。`);
        return;
      }
      for (const key of Object.keys(item)) {
        if (!CLIP_KEYS.includes(key)) {
          this.unknownKey(`${path}.${key}`, key, `クリップに "${key}" というキーはありません。`, CLIP_KEYS);
        }
      }
      let ok = true;
      if (typeof item.name !== "string" || !CLIP_NAME.test(item.name)) {
        this.error("E_CLIP_NAME", `${path}.name`, `クリップ名 ${show(item.name)} は使えません。英数字で始め、英数字と _ . - だけを使います。`);
        ok = false;
      }
      if (typeof item.from !== "number" || !Number.isInteger(item.from) || item.from < 0 || item.from > maxFrame) {
        this.error("E_CLIP_RANGE", `${path}.from`, `from は 0〜${maxFrame} の整数です（実際は ${show(item.from)}）。`);
        ok = false;
      }
      if (typeof item.to !== "number" || !Number.isInteger(item.to) || item.to < 0 || item.to > maxFrame) {
        this.error("E_CLIP_RANGE", `${path}.to`, `to は 0〜${maxFrame} の整数です（実際は ${show(item.to)}）。`);
        ok = false;
      }
      if (ok && (item.from as number) > (item.to as number)) {
        this.error("E_CLIP_RANGE", path, `from（${item.from}）は to（${item.to}）以下にします。`);
        ok = false;
      }
      if (item.loop !== undefined && typeof item.loop !== "boolean") {
        this.error("E_TYPE", `${path}.loop`, `loop は true か false です（実際は ${show(item.loop)}）。`);
        ok = false;
      }
      if (!ok) return;
      const name = item.name as string;
      if (seen.has(name)) {
        this.error("E_CLIP_DUPLICATE", path, `クリップ名 "${name}" が重複しています。`);
        return;
      }
      seen.add(name);
      list.push({
        name,
        from: item.from as number,
        to: item.to as number,
        loop: item.loop === true,
      });
    });
    return list;
  }

  private readVariants(raw: JsonValue | undefined): Record<string, Record<string, JsonValue>> {
    if (raw === undefined) return {};
    if (!isObject(raw)) {
      this.error("E_TYPE", "variants", `variants は { "バリアント名": { "params名": 値 } } の形で書きます（実際は ${show(raw)}）。`);
      return {};
    }
    const result: Record<string, Record<string, JsonValue>> = {};
    for (const [name, overrides] of Object.entries(raw)) {
      const path = `variants.${name}`;
      if (!VARIANT_NAME.test(name)) {
        this.error("E_NAME", path, `バリアント名 "${name}" は使えません。英数字で始め、英数字・ハイフン・アンダースコアだけを使います。`);
        continue;
      }
      if (!isObject(overrides)) {
        this.error("E_TYPE", path, `バリアント "${name}" は { "params名": 値 } の形で書きます（実際は ${show(overrides)}）。`);
        continue;
      }
      const checked: Record<string, JsonValue> = {};
      for (const [paramName, paramVal] of Object.entries(overrides)) {
        const paramPath = `${path}.${paramName}`;
        const def = this.params.get(paramName);
        if (!def) {
          if (!this.brokenParams.has(paramName)) {
            const near = suggest(paramName, this.params.keys());
            this.error("E_VARIANT_PARAM", paramPath, `params に "${paramName}" はありません。`, near ? `"${near}" を使う。` : `params に "${paramName}" を追加する。`);
          }
          continue;
        }
        if (def.type === "enum") {
          const opts = def.options ?? [];
          if (typeof paramVal !== "string" || !opts.includes(paramVal)) {
            const near = typeof paramVal === "string" ? suggest(paramVal, opts) : null;
            this.error(
              "E_TYPE",
              paramPath,
              `"${paramName}" に書けるのは ${opts.map((o) => `"${o}"`).join("、")} です（実際は ${show(paramVal)}）。`,
              near ? `"${near}" を使う。` : undefined,
            );
          } else {
            checked[paramName] = paramVal;
          }
          continue;
        }
        if (def.type === "gradient") {
          const grad = this.gradient(paramVal, paramPath, paramName, false);
          if (grad !== null) checked[paramName] = paramVal;
          continue;
        }
        const parsed = this.constant(def.type, paramVal, paramPath, false, paramName);
        if (parsed !== null) checked[paramName] = paramVal;
      }
      result[name] = checked;
    }
    return result;
  }

  private readGroups(raw: JsonValue | undefined, basePath: string, nodeIds: ReadonlySet<string>): CompiledGroup[] {
    if (raw === undefined) return [];
    if (!isObject(raw)) {
      this.error("E_TYPE", basePath, `groups は { "グループID": { "label": "名前", "nodes": ["id1"] } } の形で書きます（実際は ${show(raw)}）。`);
      return [];
    }
    const groups: CompiledGroup[] = [];
    for (const [id, entry] of Object.entries(raw)) {
      const path = `${basePath}.${id}`;
      if (!NAME.test(id)) {
        this.nameError(path, "グループ ID", id);
        continue;
      }
      if (!isObject(entry)) {
        this.error("E_TYPE", path, `グループ "${id}" は { "label": ..., "nodes": [...] } の形で書きます（実際は ${show(entry)}）。`);
        continue;
      }
      for (const key of Object.keys(entry)) {
        if (!GROUP_KEYS.includes(key)) this.unknownKey(`${path}.${key}`, key, `グループ "${id}" に "${key}" というキーはありません。`, GROUP_KEYS);
      }
      const label = typeof entry.label === "string" ? entry.label : id;
      if (entry.label !== undefined && typeof entry.label !== "string") {
        this.error("E_TYPE", `${path}.label`, `label には文字列が必要です（実際は ${show(entry.label)}）。`);
      }
      let color: string | undefined;
      if (entry.color !== undefined) {
        if (typeof entry.color === "string" && parseColor(entry.color)) {
          color = entry.color;
        } else {
          this.error("E_TYPE", `${path}.color`, `color には色（#rrggbb 等）が必要です（実際は ${show(entry.color)}）。`);
        }
      }
      const members: string[] = [];
      if (!Array.isArray(entry.nodes)) {
        this.error("E_TYPE", `${path}.nodes`, `nodes にはノード ID の配列が必要です（実際は ${show(entry.nodes)}）。`);
      } else {
        entry.nodes.forEach((item, index) => {
          if (typeof item !== "string") {
            this.error("E_TYPE", `${path}.nodes[${index}]`, `ノード ID は文字列で書きます（実際は ${show(item)}）。`);
            return;
          }
          if (!nodeIds.has(item)) {
            this.warn("W_GROUP_NODE", `${path}.nodes[${index}]`, `グループ "${id}" が指すノード "${item}" はありません。`);
            return;
          }
          if (!members.includes(item)) members.push(item);
        });
      }
      groups.push({ id, label, ...(color ? { color } : {}), nodes: members });
    }
    return groups;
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
    if (type === "enum") {
      if (!Array.isArray(raw.options) || raw.options.length === 0 || !raw.options.every((item): item is string => typeof item === "string" && item.length > 0)) {
        this.error("E_TYPE", `${path}.options`, `enum の params には、文字列を 1 個以上並べた options 配列が必要です（実際は ${show(raw.options)}）。`);
        return null;
      }
      const options = [...new Set(raw.options)];
      if (typeof raw.value !== "string" || !options.includes(raw.value)) {
        const near = typeof raw.value === "string" ? suggest(raw.value, options) : null;
        this.error(
          "E_TYPE",
          `${path}.value`,
          `value は options（${options.map((o) => `"${o}"`).join("、")}）のどれかにします（実際は ${show(raw.value)}）。`,
          near ? `"${near}" を使う。` : undefined,
        );
        return null;
      }
      if (raw.label !== undefined && typeof raw.label !== "string") {
        this.error("E_TYPE", `${path}.label`, `label には文字列が必要です（実際は ${show(raw.label)}）。`);
        ok = false;
      }
      if (!ok) return null;
      return { type: "enum", value: raw.value, options };
    }
    if (type === "gradient") {
      const gradExpr = this.gradient(raw.value, `${path}.value`, "value", false);
      if (raw.label !== undefined && typeof raw.label !== "string") {
        this.error("E_TYPE", `${path}.label`, `label には文字列が必要です（実際は ${show(raw.label)}）。`);
        ok = false;
      }
      if (!gradExpr || gradExpr.kind !== "gradient" || !ok) return null;
      return { type: "gradient", value: gradExpr.gradient, rawValue: raw.value };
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

  /**
   * nodes を読む。base は、場所の先頭（グラフの nodes なら "nodes"、部品の中なら "parts.<名前>.nodes"）。
   * parts は、使える部品。inPart が true のときは出力ノードを置けない（部品のネスト利用は許可）。
   */
  private readNodes(raw: JsonValue | undefined, base: string, parts: ReadonlyMap<string, PartDef> | null, inPart = false): NodeEntry[] | null {
    if (raw === undefined) {
      this.error("E_STRUCTURE", base, "nodes がありません。");
      return null;
    }
    if (!isObject(raw)) {
      this.error("E_STRUCTURE", base, `nodes は { "ノード ID": { "type": ... } } の形で書きます（実際は ${show(raw)}）。`);
      return null;
    }
    const entries: NodeEntry[] = [];
    for (const [id, node] of Object.entries(raw)) {
      const path = `${base}.${id}`;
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
      let part: PartDef | null = null;
      if (typeof type !== "string") {
        const message = type === undefined ? `ノード "${id}" に type がありません。` : `type には、ノードの種類を文字列で書きます（実際は ${show(type)}）。`;
        this.error("E_UNKNOWN_TYPE", `${path}.type`, message, "`fxgraph nodes` で使える種類を確認する。");
      } else if (type.startsWith(PART_PREFIX)) {
        // 部品を使うノード（SPEC 2.6 + Wave 18 ネスト対応）。
        const name = type.slice(PART_PREFIX.length);
        if (parts === null) {
          this.error("E_PART", `${path}.type`, `部品の中では、部品（"${type}"）を使えません。`, "使いたい部品の中のノードを、この部品に書く。");
        } else {
          part = parts.get(name) ?? null;
          if (!part) {
            const near = suggest(name, parts.keys());
            const list = parts.size > 0 ? `このグラフの部品は ${[...parts.keys()].map((other) => `"${PART_PREFIX}${other}"`).join("、")} です。` : "このグラフには、部品（parts）がありません。";
            this.error("E_UNKNOWN_TYPE", `${path}.type`, `"${name}" という部品はありません。${list}`, near ? `"${PART_PREFIX}${near}" を使う。` : undefined);
            // 候補が 1 つに決まるときは、その部品として内容も調べる。
            if (near) part = parts.get(near) ?? null;
          }
          def = part?.def ?? null;
        }
      } else {
        def = this.registry.get(type) ?? null;
        if (!def) {
          const types = [...this.registry.keys()];
          const near = suggest(type, types);
          if (near) {
            this.error("E_UNKNOWN_TYPE", `${path}.type`, `"${type}" というノードの種類はありません。`, `"${near}" を使う。`);
            // 候補が 1 つに決まるときは、その種類として内容も調べる。
            // type を直した後で初めて出るエラーと、「出力ノードがない」という連鎖するエラーを減らすため。
            def = this.registry.get(near) ?? null;
          } else {
            const category = type.includes(".") ? type.slice(0, type.indexOf(".") + 1) : "";
            const same = category === "" ? [] : types.filter((candidate) => candidate.startsWith(category));
            const list = same.length > 0 ? `"${category}" で始まる種類は ${same.join("、")} です。` : "";
            this.error("E_UNKNOWN_TYPE", `${path}.type`, `"${type}" というノードの種類はありません。${list}`, "`fxgraph nodes` で使える種類を確認する。");
          }
        }
      }
      if ((inPart || parts === null) && def?.impl.kind === "output") {
        this.error("E_PART", `${path}.type`, `部品の中に、出力ノード（"${def.type}"）は置けません。`, "出力ノードは、グラフの nodes に書く。");
        def = null;
      }
      entries.push({ id, path, raw: node, def, part });
    }
    return entries;
  }

  private node(
    entry: NodeEntry,
    def: NodeDef,
    byId: Map<string, NodeEntry>,
    canvas: CompiledCanvas | null,
    partOutputAliases: ReadonlySet<string> = new Set(),
  ): CompiledNode {
    const { id, path, raw } = entry;
    const canDisable = def.impl.kind !== "output";
    const allowed = [...Object.keys(def.inputs), ...Object.keys(def.params), "comment", ...(canDisable ? ["disabled"] : [])];
    const renamed = new Set<string>();
    for (const key of Object.keys(raw)) {
      if (key === "type" || key === "comment" || (key === "disabled" && canDisable)) continue;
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
    if (canDisable && raw.disabled !== undefined && typeof raw.disabled !== "boolean") {
      this.error("E_TYPE", `${path}.disabled`, `disabled には true か false が必要です（実際は ${show(raw.disabled)}）。`);
    }
    const disabled = canDisable && (raw.disabled === true || this.options.disabledNodes?.has(id) === true);

    const inputs: Record<string, string | null> = {};
    for (const [name, input] of Object.entries(def.inputs)) {
      const value = raw[name];
      const inputPath = `${path}.${name}`;
      inputs[name] = null;
      if (value === undefined) {
        // 名前の間違いとして報告済みの入力は、「つながっていない」と重ねて言わない。
        if (!input.optional && !renamed.has(name)) {
          this.error("E_MISSING_INPUT", inputPath, `ノード "${id}"（${def.type}）の入力 "${name}" がつながっていません。`, `"${name}": "<接続元のノード ID>" を追加する。`);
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
      if (target.owner && target.owner !== entry.owner && !partOutputAliases.has(value) && !entry.through?.has(value)) {
        // 親部品の内部から子部品の公開出力を参照していないか、外側から内部ノードを直参照したかを判別する。
        let rootOwner = target.owner;
        while (rootOwner.owner) rootOwner = rootOwner.owner;
        this.error("E_BAD_REF", inputPath, `"${value}" は、部品の中のノードなので、外からはつなげません。`, `"${rootOwner.id}" を使う（部品の出力につながる）。`);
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
          this.error("E_MISSING_PARAM", `${path}.${name}`, `ノード "${id}"（${def.type}）の "${name}" がありません。${paramDef.doc}`, `"${name}": "<画像のパス>" を追加する。`);
        }
        continue;
      }
      const expr = value === undefined ? defaultExpr(def, name, paramDef) : this.param(paramDef, value, `${path}.${name}`, name, movable, locals);
      if (expr) params[name] = expr;
    }
    if (Object.keys(params).length === Object.keys(def.params).length) {
      this.dynamicParams({ id, type: def.type, inputs, params }, def, path, canvas ? (this.clocks.get(id) ?? [{ canvas, unit: "フレーム" }]) : []);
    }

    if (def.check && canvas) {
      for (const issue of def.check({ canvas, params: constParams(params), path })) {
        this.error(issue.code, issue.path, issue.message, issue.hint);
      }
    }
    return { id, type: def.type, inputs, params, ...(disabled ? { disabled: true } : {}) };
  }

  /**
   * 式（t や、同じノードの別のパラメータを使うもの）を持つノードを調べる。
   * 式どうしの循環と、clocks の全時刻での値（数値になるか、範囲に入っているか）を見る。
   */
  private dynamicParams(node: CompiledNode, def: NodeDef, path: string, clocks: readonly NodeClock[]): void {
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
    if (cyclic || this.skipValues) return;

    // エラーと警告は、パラメータごとに最初の 1 フレームだけ報告する。
    const failed = new Set<string>();
    const warned = new Set<string>();
    // コマの数が同じ連番の時刻は同じなので、1 回だけ調べる。
    const distinct = new Map(clocks.map((clock) => [`${clock.unit} ${clock.canvas.frames}`, clock]));
    // 立体の断面の高さ（z）を使うノードは、断面の高さごとにも調べる。
    const heights = dynamic.some(({ name }) => exprUsesZ(node.params[name]!)) ? CHECKED_Z : [undefined];
    const moments = [...distinct.values()].flatMap(({ canvas, unit }) =>
      Array.from({ length: canvas.frames }, (_, frame) => frame).flatMap((frame) =>
        heights.map((z) => ({ frame, unit, time: { ...timeAt(frame, canvas), ...(z === undefined ? {} : { z }) } })),
      ),
    );
    for (const { frame, unit, time } of moments) {
      const values = resolveParams(node, time);
      for (const { name } of dynamic) {
        if (failed.has(name)) continue;
        const value = values[name];
        const list = typeof value === "number" ? [value] : Array.isArray(value) ? (value as readonly number[]) : [];
        const paramDef = def.params[name]!;
        const where = `${unit} ${frame}（t = ${fmt(time.t)}${time.z === undefined ? "" : `、z = ${fmt(time.z)}`}）`;
        if (list.some((item) => !Number.isFinite(item))) {
          this.error("E_EXPR", `${path}.${name}`, `"${name}" の式の結果が、${where}で数値になりません。0 での割り算や、負の数の sqrt がないか確認します。`);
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
  private cycles(nodes: Record<string, CompiledNode>, pathOf: (id: string) => string): boolean {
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
            this.error("E_CYCLE", pathOf(first), `循環があります: ${flow.join(" → ")}（矢印は画像の流れ）。`);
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
        if (value === null || typeof value === "string" || (typeof value === "object" && !Array.isArray(value))) return null;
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
        if (value === null || typeof value === "string" || (typeof value === "object" && !Array.isArray(value))) return null;
        this.range(def, value, path, name);
        return { kind: "const", value };
      }
      case "enum": {
        const resolveEnumOption = (val: string): string | null => {
          if (def.options.includes(val)) return val;
          const aliased = def.aliases?.[val];
          if (aliased && def.options.includes(aliased)) return aliased;
          return null;
        };
        let resolved: JsonValue = raw;
        if (typeof raw === "string" && raw.startsWith("$")) {
          if (!PLAIN_REF.test(raw)) {
            this.error("E_TYPE", path, `enum の場所に式は書けません。書けるのは "$名前" だけです（実際は ${show(raw)}）。`);
            return null;
          }
          const refName = raw.slice(1);
          const refVal = this.reference("enum", refName, path);
          if (refVal === null || typeof refVal !== "string") return null;
          // params 側で宣言した全選択肢のうち、このノードで無効なものがあれば警告する。
          const paramInfo = this.params.get(refName);
          if (paramInfo?.options) {
            const badOpts = paramInfo.options.filter((opt) => resolveEnumOption(opt) === null);
            if (badOpts.length > 0 && resolveEnumOption(refVal) !== null) {
              this.warn(
                "W_PARAM_RANGE",
                path,
                `params.${refName} の選択肢に、"${name}" で使えない値（${badOpts.map((o) => `"${o}"`).join("、")}）が含まれています。`,
              );
            }
          }
          resolved = refVal;
        }
        const canonical = typeof resolved === "string" ? resolveEnumOption(resolved) : null;
        if (canonical === null) {
          const options = def.options.map((option) => `"${option}"`).join("、");
          const aliasKeys = def.aliases ? Object.keys(def.aliases) : [];
          const near = typeof resolved === "string" ? suggest(resolved, [...def.options, ...aliasKeys]) : null;
          const suggested = near ? (def.aliases?.[near] ?? near) : null;
          this.error("E_TYPE", path, `"${name}" に書けるのは ${options} です（実際は ${show(resolved)}）。`, suggested ? `"${suggested}" を使う。` : undefined);
          return null;
        }
        return { kind: "const", value: def.options.indexOf(canonical) };
      }
      case "gradient": {
        if (typeof raw === "string" && raw.startsWith("$")) {
          if (!PLAIN_REF.test(raw)) {
            this.error("E_TYPE", path, `gradient の場所に式は書けません。書けるのは "$名前" だけです（実際は ${show(raw)}）。`);
            return null;
          }
          const refVal = this.reference("gradient", raw.slice(1), path);
          if (refVal === null || typeof refVal !== "object" || !("stops" in refVal)) return null;
          return { kind: "gradient", gradient: refVal };
        }
        return this.gradient(raw, path, name, true);
      }
      case "file":
        return this.file(raw, path, name);
    }
  }

  /** 画像のパス（SPEC 3.5 + Wave 18: PNG / APNG / GIF / WebP 対応）。グラフファイルのあるフォルダからの相対パス。 */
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
    if (!/\.(png|apng|gif|webp)$/i.test(raw)) {
      this.error("E_IMAGE", path, `読み込めるのは PNG・APNG・GIF・WebP です（実際は ${show(raw)}）。`, "画像を PNG / GIF / WebP / APNG に変換する。");
      return null;
    }
    const info = this.options.image ? this.options.image(raw) : { width: 0, height: 0 };
    if ("error" in info) {
      this.error("E_IMAGE", path, info.error, info.hint);
      return null;
    }
    return {
      kind: "file",
      file: {
        path: raw,
        width: info.width,
        height: info.height,
        ...(info.frames !== undefined && info.frames > 1 ? { frames: info.frames } : {}),
      },
    };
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
      ...(this.exprConstants ? { constants: this.exprConstants } : {}),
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
      this.error("E_EXPR", path, `式 ${JSON.stringify(text)} の結果が数値になりません。0 での割り算や、負の数の sqrt がないか確認します。`);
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
        return value !== null && Array.isArray(value) ? toRgba(value) : null;
      },
      isParam: (refName) => this.params.has(refName),
      locals,
      ...(this.exprConstants ? { constants: this.exprConstants } : {}),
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
      this.error("E_EXPR", path, `式 ${JSON.stringify(text)} の結果が色になりません。量や割合の式に、0 での割り算や、負の数の sqrt がないか確認します。`);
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
    if (value === null || typeof value === "boolean" || typeof value === "string" || (typeof value === "object" && !Array.isArray(value))) return null;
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
    let easeName: EaseSpec = "linear";
    if (raw.ease !== undefined) {
      if (isEase(raw.ease)) {
        easeName = isCubicBezierEase(raw.ease) ? ([raw.ease[0], raw.ease[1], raw.ease[2], raw.ease[3]] as const) : raw.ease;
      } else {
        const near = typeof raw.ease === "string" ? suggest(raw.ease, EASE_NAMES) : null;
        const bezierHint = Array.isArray(raw.ease) ? "3 次ベジェは [x1, y1, x2, y2]（x1・x2 は 0〜1、y1・y2 は -3〜4 の数値 4 つ）で書く。" : undefined;
        this.error(
          "E_ANIM",
          `${path}.ease`,
          `ease ${show(raw.ease)} は使えません。使える名前は ${EASE_NAMES.join("、")}、または [x1, y1, x2, y2] です。`,
          near ? `"${near}" を使う。` : bezierHint,
        );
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
          const bezierHint = Array.isArray(segment) ? "3 次ベジェは [x1, y1, x2, y2]（x1・x2 は 0〜1）で書く。" : undefined;
          this.error(
            "E_ANIM",
            `${keyPath}[2]`,
            `ease ${show(segment)} は使えません。使える名前は ${EASE_NAMES.join("、")}、または [x1, y1, x2, y2] です。`,
            near ? `"${near}" を使う。` : bezierHint,
          );
          ok = false;
        }
        const time = this.unit(entry[0], `${keyPath}[0]`, "時刻");
        if (time === null) {
          ok = false;
        } else if (time < previous) {
          // 修正方法は出さない。キーを並べ替えるのか、時刻の書き間違いを直すのかで、値の流れが変わる。
          this.error("E_ANIM", `${keyPath}[0]`, `時刻が昇順に並んでいません（${fmt(previous)} の後に ${fmt(time)}）。キーは時刻（0〜1）の小さい順に書きます。`);
          ok = false;
        } else {
          previous = time;
          const value = this.lerpable(def, entry[1]!, `${keyPath}[1]`, name);
          if (value === null) ok = false;
          else if (isEase(segment)) {
            const segSpec: EaseSpec = isCubicBezierEase(segment) ? ([segment[0], segment[1], segment[2], segment[3]] as const) : segment;
            keys.push([time, value, segSpec]);
          } else {
            keys.push([time, value]);
          }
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

  private gradient(raw: JsonValue, path: string, name: string, allowRef = true): ValueExpr | null {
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
        const position = allowRef ? this.position(entry[0], `${colorPath}[0]`) : typeof entry[0] === "number" && entry[0] >= 0 && entry[0] <= 1 ? entry[0] : (this.error("E_TYPE", `${colorPath}[0]`, `位置は 0〜1 の数値です（実際は ${show(entry[0])}）。`), null);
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
      const color = this.constant("color", colorRaw, colorPath, allowRef, name);
      if (color === null || !Array.isArray(color)) {
        ok = false;
        return;
      }
      stops.push({ pos, color: toRgba(color) });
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
    const trimmedStr = typeof raw === "string" ? raw.trim() : null;
    if (trimmedStr !== null && trimmedStr.startsWith("$")) {
      if (!allowRef) {
        this.error("E_TYPE", path, "params の値から、ほかの params は参照できません。");
        return null;
      }
      if (kind !== "number") {
        if (PLAIN_REF.test(trimmedStr)) return this.reference(kind, trimmedStr.slice(1), path);
        // color の場所には色の式、int の場所には定数整数式を書ける（下で読む）。
        if (kind !== "color" && kind !== "int") {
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
        if (typeof raw === "number" && Number.isSafeInteger(raw)) return raw;
        // 定数整数式（"$seed + 13"、"floor($scale * 2)" 等）を許容する。
        // 単なる数字文字列（"5"、"1e2" 等）は引用符外しのヒントへ落とす。
        if (
          typeof raw === "string" &&
          allowRef &&
          !raw.startsWith("#") &&
          !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmedStr!)
        ) {
          const value = this.expression(raw, path, null);
          if (value === null || typeof value !== "number") return null;
          if (!Number.isSafeInteger(value)) {
            const subject = name === "" ? "ここには" : `"${name}" には`;
            const hint = Number.isInteger(value) ? "安全な整数範囲（±9007199254740991）に収める。" : "floor(...) や round(...) で整数にする。";
            this.error("E_TYPE", path, `${subject}安全な整数が必要です（式 ${show(raw)} の結果は ${fmt(value)}）。`, hint);
            return null;
          }
          return value;
        }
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
      case "enum":
        if (typeof raw === "string") return raw;
        break;
      case "gradient": {
        const g = this.gradient(raw, path, name, allowRef);
        return g && g.kind === "gradient" ? g.gradient : null;
      }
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
      this.error("E_BAD_REF", path, `params に "${refName}" はありません。`, near ? `"$${near}" を使う。` : `params に "${refName}" を追加する。`);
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
  return { issues, graph, parts: compiler.partDefs };
}

export interface ValidateResult extends CompileResult {
  ok: boolean;
  /** パースできたときの JSON。レンダラへはこれを渡す。 */
  json: JsonValue | undefined;
}

/** ファイルの内容（文字列）を検証する。 */
export function validateText(text: string, registry: Registry, options: CompileOptions = {}): ValidateResult {
  const parsed = parseJson(text);
  if (parsed.value === undefined) return { ok: false, issues: parsed.issues, graph: null, parts: new Map(), json: undefined };
  const compiled = compileGraph(parsed.value, registry, options);
  const issues = [...parsed.issues, ...compiled.issues];
  const ok = !issues.some((issue) => issue.severity === "error");
  return { ok, issues, graph: ok ? compiled.graph : null, parts: compiled.parts, json: parsed.value };
}
