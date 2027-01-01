// グラフの型。ファイルに書かれた形（JSON）と、検証を通った後の形（Compiled*）を分ける。

import type { ColorAst, ExprAst } from "./expr";

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export type Severity = "error" | "warning";

/** 検証で見つけた問題。CLI は code、path、message、hint の 4 点を出す（SPEC 10 章）。 */
export interface Issue {
  severity: Severity;
  code: string;
  /** 場所。`nodes.glow.radiusPx` のような JSON 上の経路。E_PARSE は `行:列`。 */
  path: string;
  message: string;
  /** 修正方法。1 つに決まるときだけ付ける。 */
  hint?: string;
}

export type Vec2 = readonly [number, number];
/** プリマルチプライド RGBA。各 0〜1。 */
export type Rgba = readonly [number, number, number, number];

export const EASE_NAMES = [
  "linear",
  "inQuad",
  "outQuad",
  "inOutQuad",
  "inCubic",
  "outCubic",
  "inOutCubic",
  "inExpo",
  "outExpo",
  "inBack",
  "outBack",
  "outElastic",
  "outBounce",
  "spring",
  "step",
] as const;
export type EaseName = (typeof EASE_NAMES)[number];
/** CSS 互換の 3 次ベジェ曲線イージング `[x1, y1, x2, y2]`（`x1, x2` は 0〜1、`y1, y2` ははみ出し可）。 */
export type CubicBezierEase = readonly [x1: number, y1: number, x2: number, y2: number];
/** イージング指定。名前付きイージング、または 3 次ベジェ曲線 `[x1, y1, x2, y2]`。 */
export type EaseSpec = EaseName | CubicBezierEase;

/** params に書ける型（SPEC 2.3 + Wave 18: enum / gradient）。 */
export const PARAM_TYPES = ["number", "int", "bool", "vec2", "color", "enum", "gradient"] as const;
export type ParamType = (typeof PARAM_TYPES)[number];

/** 補間できる値。number、vec2、color（プリマルチプライド）。 */
export type Lerpable = number | readonly number[];

export interface GradientStop {
  /** 位置。0〜1。 */
  pos: number;
  color: Rgba;
}
export interface Gradient {
  readonly stops: readonly GradientStop[];
}

/** キーフレーム。3 つ目は、このキーから次のキーまでの ease。省略すると keys 全体の ease。 */
export type KeyFrame = readonly [time: number, value: Lerpable, ease?: EaseSpec];

/** 読み込む画像（file 型のパラメータ）。大きさは、画像を調べられなかったときは 0。 */
export interface FileRef {
  /** グラフファイルのあるフォルダからの相対パス。ファイルに書かれたまま。 */
  readonly path: string;
  readonly width: number;
  readonly height: number;
  /** アニメーション画像（GIF / APNG / WebP）の場合のデコード済みフレーム数。静止画は 1。 */
  readonly frames?: number;
}

/**
 * パラメータに書かれた値。`$` 参照と、t を含まない式は、検証の時点で定数に置き換えてある
 * （params はアニメーションしないので、フレームによらない）。
 */
export type ValueExpr =
  | { kind: "const"; value: number | boolean | readonly number[] }
  | { kind: "tween"; from: Lerpable; to: Lerpable; start: number; end: number; ease: EaseSpec }
  | { kind: "keys"; keys: readonly KeyFrame[]; ease: EaseSpec }
  /** t や、同じノードの別のパラメータを使う式（SPEC 3.4）。parts が 1 個なら number、2 個なら vec2。 */
  | { kind: "expr"; parts: readonly ExprAst[] }
  /** t や、同じノードの別のパラメータを使う色の式（SPEC 3.6）。 */
  | { kind: "colorExpr"; color: ColorAst }
  | { kind: "gradient"; gradient: Gradient }
  | { kind: "file"; file: FileRef };

/** あるフレームでの具体的な値。enum は選択肢の番号。 */
export type ResolvedValue = number | boolean | readonly number[] | Gradient | FileRef;

export interface CompiledCanvas {
  width: number;
  height: number;
  /** 基準解像度 [refWidth, refHeight]（任意）。指定すると描画ノードの px 単位パラメータを短辺比で自動スケールする。 */
  refSize?: Vec2;
  frames: number;
  fps: number;
  loop: boolean;
  /** 置く位置の基準点（UV、各 0〜1）。省略時は [0.5, 0.5]（中央）。 */
  anchor: Vec2;
  /** フレームごとの表示時間倍率（長さ frames、各 0.05〜100）。省略時はすべて 1。 */
  frameDurations?: readonly number[];
}

/** フレーム単位のゲーム側タイミングイベント（ヒット判定・SE・画面揺れ等）。 */
export interface CompiledEvent {
  readonly frame: number;
  readonly name: string;
  readonly comment?: string;
}

/** 1 グラフ内のアニメーションクリップ区間（intro / loop / outro などの分割再生・書き出し用）。 */
export interface CompiledClip {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly loop: boolean;
}

/** グラフ上のノードグループ（非描画メタデータ。エディタの背景枠や Mermaid subgraph に使う）。 */
export interface CompiledGroup {
  readonly id: string;
  readonly label: string;
  readonly color?: string;
  readonly nodes: readonly string[];
}

export interface CompiledNode {
  id: string;
  type: string;
  /** 入力名から接続元のノード ID。つないでいない任意の入力は null。 */
  inputs: Record<string, string | null>;
  /** 定義にある全パラメータ。省略されたものは既定値。 */
  params: Record<string, ValueExpr>;
  /** 一時バイパス／ミュート。true のとき、入力があるノードは主入力を素通し、生成ノードは透明を出力する。 */
  disabled?: boolean;
}

/** 部品を使っているノード 1 つ（SPEC 2.6 + Wave 18 複数出力・ネスト対応）。検証の時点で、中のノードに展開してある。 */
export interface CompiledInstance {
  /** 部品の名前。 */
  part: string;
  /** 部品の主出力にするノードの、展開した後の ID（「<ノード ID>.<中のノード ID>」）。 */
  out: string;
  /** 複数出力を持つ部品の「出力名 → 展開後ノード ID」マップ（Wave 18）。 */
  outputs?: Readonly<Record<string, string>>;
  /** 展開した中のノードの ID。部品に書いた順。 */
  nodes: string[];
}

/** 連番のノード（`image.flipbook`。SPEC 14.7）1 つの、コマの描き方。検証の時点で決まる。 */
export interface CompiledFlipbook {
  /** コマの数。 */
  cells: number;
  /** シートの列数と行数。コマは、左から右、上から下の順に並べる。余りは透明。 */
  columns: number;
  rows: number;
  /** コマを描くときのキャンバス。大きさはコマの解像度、frames はコマの数、loop は常に false。 */
  canvas: CompiledCanvas;
  /** コマの絵にするノード（連番のノードの in）。 */
  source: string;
  /** source からたどれるノードの評価順。source 自身を最後に含む。コマの時刻で評価する。 */
  order: string[];
  /** order のうち、状態を持つノード。コマの区切り数を、ここから決める。 */
  pacers: string[];
}

/** 立体のノード（`image.volume`。SPEC 14.8）1 つの、断面の描き方。検証の時点で決まる。 */
export interface CompiledVolume {
  /** 断面の数。 */
  slices: number;
  /** シートの列数と行数。断面は、下から順に、左から右、上から下へ並べる。 */
  columns: number;
  rows: number;
  /** 断面を描くときのキャンバス。大きさだけが、グラフと違う。 */
  canvas: CompiledCanvas;
  /** 断面の濃さにするノード（in）と、発光にするノード（glow。つないでいなければ null）。 */
  source: string;
  glow: string | null;
  /** source と glow からたどれるノードの評価順。断面ごとに、フレームの時刻と断面の高さで評価する。 */
  order: string[];
}

/** 検証を通ったグラフ。レンダラはこれだけを見る。 */
export interface CompiledGraph {
  canvas: CompiledCanvas;
  nodes: Record<string, CompiledNode>;
  /**
   * source からたどれるノードの評価順。source 自身を最後に含む。出力ノードは含まない。
   * 連番のノード（flipbooks）の上流だけで使うノードも含まない。それらは、フレームではなくコマの時刻で評価する。
   * 立体のノード（volumes）の上流だけで使うノードも含まない。それらは、断面ごとに評価する。
   */
  order: string[];
  /** 出力ノード。1 つ以上で、種類ごとに 1 つまで。どれも同じノードを in（と back・normal・flow）にする（SPEC 2.4）。 */
  outputs: CompiledNode[];
  /** 描画結果として読み出すノードの ID。出力ノードの in。途中のノードを描くときは、そのノード。 */
  source: string;
  /** 奥の層として読み出すノードの ID。出力ノードの back。つないでいないか、途中のノードを描くときは null。 */
  backSource: string | null;
  /** 同期ペア法線マップとして読み出すノードの ID。出力ノードの normal。つないでいないか、途中のノードを描くときは null。 */
  normalSource: string | null;
  /** 同期モーションベクター（フローマップ）として読み出すノードの ID。出力ノードの flow。つないでいないか、途中のノードを描くときは null。 */
  flowSource: string | null;
  /** 同期発光マップ（2D ライティング用）として読み出すノードの ID。出力ノードの emissive。つないでいないか、途中のノードを描くときは null。 */
  emissiveSource: string | null;
  /**
   * 出力につながる、状態を持つノード（評価順）。1 フレームをいくつに区切って計算するかを、ここから決める（SPEC 14.2）。
   * 途中のノードを描くとき（source が出力ノードの in でないとき）も、出力につながるノードを入れる。
   * 途中のノードの絵と、絵を描かずに求めた粒の位置（SPEC 14.4）が、最終の絵のときと同じになる。
   */
  pacers: string[];
  /** 連番のノード（`image.flipbook`）。キーはノード ID。無効（disabled）のものと、出力ノードは含まない。 */
  flipbooks: ReadonlyMap<string, CompiledFlipbook>;
  /** 立体のノード（`image.volume`。SPEC 14.8）。キーはノード ID。無効（disabled）のものは含まない。 */
  volumes: ReadonlyMap<string, CompiledVolume>;
  /**
   * 部品を使っているノード（SPEC 2.6）。キーは、ファイルに書いたノード ID。
   * nodes と order には、展開した後のノードだけが入る。ここから、ファイルのノード ID と、展開した後の ID を結び付ける。
   */
  instances: Record<string, CompiledInstance>;
  /** 名前付きフレームイベント（frame 昇順・name 昇順）。 */
  events: readonly CompiledEvent[];
  /** 1 グラフ内のアニメーションクリップ区間（intro / loop / outro 等）。 */
  clips: readonly CompiledClip[];
  /** グラフ内に定義された名前付きバリアント（params の上書き辞書）。 */
  variants: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>;
  /** グラフ上のノードグループ（非描画メタデータ）。 */
  groups: readonly CompiledGroup[];
}
