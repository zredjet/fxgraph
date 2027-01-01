// ノード定義の仕組み（SPEC 7 章）。
// 検証、`fxgraph nodes` の出力、シェーダーの uniform 宣言は、すべてここで作った定義から生成する。
// このファイルは DOM にも Node の API にも触れない。レンダラはテクスチャを Tex という不透明な型で渡す。

import type { CompiledCanvas, FileRef, Gradient, JsonValue, ResolvedValue, Rgba, ValueExpr, Vec2 } from "../graph/types";

// ---- パラメータ ----

interface NumericOptions {
  /** GUI のスライダー範囲。外れても警告だけ。 */
  min?: number;
  max?: number;
  /** 厳密な制約。外れたらエラー。 */
  hardMin?: number;
  hardMax?: number;
  /** GUI に表示する単位。値の扱いは変えない。 */
  unit?: string;
}

export interface NumberParam extends NumericOptions {
  kind: "number";
  default: number;
  animatable: boolean;
  doc: string;
}
export interface IntParam extends NumericOptions {
  kind: "int";
  default: number;
  doc: string;
}
export interface BoolParam {
  kind: "bool";
  default: boolean;
  doc: string;
}
export interface Vec2Param {
  kind: "vec2";
  default: Vec2;
  animatable: boolean;
  /** GUI に表示する単位および解像度スケーリング基準（"px" は canvas.refSize 比率で自動スケール）。 */
  unit?: string;
  doc: string;
}
export interface ColorParam {
  kind: "color";
  /** ファイルに書くのと同じ書き方（`#rrggbb` など）。 */
  default: string;
  animatable: boolean;
  doc: string;
}
export interface EnumParam {
  kind: "enum";
  default: string;
  options: readonly string[];
  /** 互換・対称性のための別名マップ（例: { max: "lighten" }）。検証時に正規の選択肢へ解決する。 */
  aliases?: Readonly<Record<string, string>>;
  doc: string;
}
export interface GradientParam {
  kind: "gradient";
  /** ファイルに書くのと同じ書き方（色の配列、または [位置, 色] の配列）。 */
  default: JsonValue;
  doc: string;
}
/** 画像ファイル。値は、グラフファイルのあるフォルダからの相対パス。既定値はなく、必ず書く（SPEC 3.5）。 */
export interface FileParam {
  kind: "file";
  /** 既定値はない。ノード一覧に出すために空文字を持つ。 */
  default: "";
  doc: string;
}
export type ParamDef = NumberParam | IntParam | BoolParam | Vec2Param | ColorParam | EnumParam | GradientParam | FileParam;

export const p = {
  number: (options: NumericOptions & { default: number; animatable?: boolean; doc: string }): NumberParam => ({
    kind: "number",
    animatable: true,
    ...options,
  }),
  int: (options: NumericOptions & { default: number; doc: string }): IntParam => ({ kind: "int", ...options }),
  bool: (options: { default: boolean; doc: string }): BoolParam => ({ kind: "bool", ...options }),
  vec2: (options: { default: Vec2; animatable?: boolean; unit?: string; doc: string }): Vec2Param => ({
    kind: "vec2",
    animatable: true,
    ...options,
  }),
  color: (options: { default: string; animatable?: boolean; doc: string }): ColorParam => ({
    kind: "color",
    animatable: true,
    ...options,
  }),
  enum: (options: { default: string; options: readonly string[]; aliases?: Readonly<Record<string, string>>; doc: string }): EnumParam => ({
    kind: "enum",
    ...options,
  }),
  gradient: (options: { default: JsonValue; doc: string }): GradientParam => ({ kind: "gradient", ...options }),
  file: (options: { doc: string }): FileParam => ({ kind: "file", default: "", ...options }),
};

/** アニメーション（tween、keys、t を使う式）を書けるか。int、bool、enum、gradient、file は常に不可。 */
export function isAnimatable(def: ParamDef): boolean {
  return (def.kind === "number" || def.kind === "vec2" || def.kind === "color") && def.animatable;
}

// ---- 入力 ----

export type Wrap = "clamp" | "repeat" | "mirror";
export type Filter = "linear" | "nearest";

export interface InputSpec {
  doc: string;
  /** つながなくてもよい入力。つないでいなければ透明な画像として読める。 */
  optional?: boolean;
  /** 端の扱い。延長（clamp。既定）、繰り返し（repeat）、折り返し（mirror）。 */
  wrap?: Wrap;
  /** 補間。既定は線形（linear）。 */
  filter?: Filter;
  /**
   * 連番のノード（`flipbook: true`。SPEC 14.7）をつなげる入力なら、その受け取り方。省略した入力には、連番をつなげない。
   * つないだときの列数、行数、コマの数は `ctx.sheets` で受け取る。
   */
  sheet?: SheetInputSpec;
}
/** 連番をつなげる入力の、受け取り方。 */
export interface SheetInputSpec {
  /** 列数と行数のパラメータ。値は連番から受け取るので、つないだノードには書けない。 */
  readonly grid: readonly string[];
  /** コマの選び方のパラメータ。つないだノードに書いていなければ、検証で警告する。 */
  readonly mode: string;
}
export type InputDef = Required<Omit<InputSpec, "sheet">> & { sheet: SheetInputSpec | null };

// ---- 実装 ----

/** レンダラが持つテクスチャ。ノードからは内容が見えない。 */
export interface Tex {
  readonly __brand: "fxgraph.Tex";
}

/** 外部フォース場テクスチャから抽出した CPU サンプリング用グリッド（particle.simulate の forceMap 用）。 */
export interface ForceFieldData {
  readonly width: number;
  readonly height: number;
  /** キャンバスの短辺基準サイズ（[width/short, height/short]）。 */
  readonly unitSize: Vec2;
  /** 各セルの RGBA8 ストレートアルファ値（幅×高さ×4 バイト）。 */
  readonly data: Uint8Array;
}

/** 障害物シルエットテクスチャから抽出した CPU 衝突判定グリッド（particle.simulate の colliderMask 用）。 */
export interface ColliderData {
  readonly width: number;
  readonly height: number;
  /** キャンバスの短辺基準サイズ（[width/short, height/short]）。 */
  readonly unitSize: Vec2;
  /** 各セルの不透明度 0〜255（幅×高さ）。 */
  readonly alpha: Uint8Array;
  /** 外向き単位法線 X（幅×高さ）。 */
  readonly nx: Float32Array;
  /** 外向き単位法線 Y（幅×高さ）。 */
  readonly ny: Float32Array;
}

export interface PassInput {
  tex: Tex;
  wrap?: Wrap;
  filter?: Filter;
}

export type UniformValue = number | boolean | readonly number[];

/** 連番のシートの並び（SPEC 14.7）。コマは、左から右、上から下の順。 */
export interface FlipbookLayout {
  readonly cells: number;
  readonly columns: number;
  readonly rows: number;
}

type ResolvedOf<D> = D extends NumberParam | IntParam | EnumParam
  ? number
  : D extends BoolParam
    ? boolean
    : D extends Vec2Param
      ? Vec2
      : D extends ColorParam
        ? Rgba
        : D extends GradientParam
          ? Gradient
          : D extends FileParam
            ? FileRef
            : never;

type InputTex<I> = I extends { optional: true } ? Tex | null : Tex;

/** プレビュー上で直接ドラッグ操作できる空間ギズモの宣言（設計の柱 4：ノード定義から UI を生成する）。 */
export type GizmoDef =
  | { readonly kind: "point"; readonly param: string; readonly label?: string }
  | { readonly kind: "radius"; readonly param: string; readonly center?: string; readonly label?: string }
  | { readonly kind: "line"; readonly start: string; readonly end: string; readonly label?: string }
  | {
      readonly kind: "bezier";
      readonly start: string;
      readonly control1: string;
      readonly control2: string;
      readonly end: string;
      readonly label?: string;
    }
  | { readonly kind: "hline"; readonly param: string; readonly label?: string };

/** 複数パスのノードが `render(ctx)` で受け取るもの。S は、状態を持つノードの状態の型（SPEC 14.2）。 */
export interface RenderContext<
  I extends Record<string, InputSpec> = Record<string, InputSpec>,
  P extends Record<string, ParamDef> = Record<string, ParamDef>,
  S = undefined,
> {
  /** このフレームでの具体的な値。enum は選択肢の番号、color はプリマルチプライド。 */
  readonly params: { readonly [K in keyof P]: ResolvedOf<P[K]> };
  readonly inputs: { readonly [K in keyof I]: InputTex<I[K]> };
  /** 連番のノードをつないだ入力の、シートの並び。キーは入力名。連番でない入力は含まない。 */
  readonly sheets: { readonly [K in keyof I]?: FlipbookLayout };
  /** キャンバスの大きさ（px）。 */
  readonly size: Vec2;
  readonly t: number;
  readonly frame: number;
  readonly frames: number;
  /** ループ素材か（canvas.loop）。 */
  readonly loop: boolean;
  /** 1 フレームで進む t の幅。ループなら 1 ÷ frames、ループでなければ 1 ÷ (frames − 1)。frames が 1 なら 1。 */
  readonly dt: number;
  /**
   * 状態を持つノード（stateful）だけが使う。前のフレームでの、このノード自身の出力（SPEC 14.2）。
   * 最初のフレームでは null。状態を持たないノードでは、いつも null。
   */
  readonly previous: Tex | null;
  /**
   * historyFrames を宣言した stateful ノードだけが使う。過去フレームの主入力 `in` の履歴。
   * index 0 が 1 フレーム前、index 1 が 2 フレーム前…。存在しないフレームは null。
   */
  readonly history: readonly (Tex | null)[];
  /**
   * maskInput を宣言したノードで、その入力が接続されているときにレンダラが抽出した有効画素の UV 点群（決定的走査順）。
   * 未接続のときは null。
   */
  readonly maskPoints: readonly Vec2[] | null;
  /**
   * forceInput を宣言したノードで、その入力が接続されているときにレンダラが抽出したフォース場データ。
   * 未接続のときは null。
   */
  readonly forceField?: ForceFieldData | null;
  /**
   * colliderInput を宣言したノードで、その入力が接続されているときにレンダラが抽出した障害物シルエットデータ。
   * 未接続のときは null。
   */
  readonly collider?: ColliderData | null;
  /**
   * targetInput を宣言したノードで、その入力が接続されているときにレンダラが抽出した目標シルエット UV 点群。
   * 未接続のときは null。
   */
  readonly targetPoints?: readonly Vec2[] | null;
  /**
   * 状態を持つノードだけが使う。定義に `advance` があれば、このフレームの状態（`advance` の結果）。
   * なければ、前のフレームの終わりに `setState` で渡した値（最初のフレームでは、定義の `state()` の値）。
   */
  readonly state: S;
  /**
   * 状態を持つノードだけが使う。このフレームの終わりの状態を渡す。次のフレームの `state` になる。
   * 渡す値は、新しく作る（`state` の内容を書き換えない。同じフレームを描き直すときに、前の状態からやり直すため）。
   */
  setState(next: S): void;
  /**
   * 状態を持つノード（stateful）がフレームをまたいで保持する名前付き補助テクスチャ（sim.fluid の速度・密度場など）。
   * 最初のフレームでは空。
   */
  readonly buffers: Readonly<Record<string, Tex>>;
  /**
   * 状態を持つノード（stateful）が次のフレームへ引き継ぐ名前付き補助テクスチャを保存する。
   * レンダラが参照カウントを管理し、フレームの再描画・巻き戻し時も安全に巻き戻す。
   */
  setBuffer(name: string, tex: Tex): void;
  /** file 型のパラメータが指す画像。名前はパラメータ名。 */
  readonly images: { readonly [K in keyof P as P[K] extends FileParam ? K : never]: Tex };
  /**
   * シェーダーを 1 回実行し、結果のテクスチャを返す。
   * シェーダーには `vec4 node(vec2 uv)` を書く。uniform と sampler2D は自分で宣言する。
   * 組み込みの uniform と共通関数（SPEC 7 章）はそのまま使える。
   */
  pass(fragment: string, uniforms: Record<string, UniformValue>, inputs: Record<string, Tex | PassInput>): Tex;
  /**
   * 同一ノード内で `pass` が作った一時テクスチャを早めにプールへ戻す。
   * 多段ぼかしや JFA などで中間テクスチャの同時確保数を抑えるのに使う（入力テクスチャは解放しない）。
   */
  release?(tex: Tex): void;
  /**
   * 数値の表を、テクスチャにする（幅 × 高さ × 4 個の float。RGBA32F）。`pass` の入力に渡し、シェーダーでは `texelFetch` で読む。
   * JavaScript で計算した値（粒の位置など）を、シェーダーへ渡すのに使う。補間はしない。このノードの実行が終わると消える。返り値にはできない。
   */
  data(values: Float32Array, width: number, height: number): Tex;
  /** グラデーションを 256×1 の LUT テクスチャ（RGBA16F、線形補間）として取得する。 */
  gradient(value: Gradient): Tex;
}

/**
 * 状態を進めるときに使える値（SPEC 14.2）。WebGL に依らない。
 * 絵を描かずに、状態だけを進めるとき（粒の補助線。SPEC 14.4）にも、同じ値を渡す。
 */
export interface StepContext<P extends Record<string, ParamDef> = Record<string, ParamDef>> {
  /** この時刻での具体的な値。enum は選択肢の番号、color はプリマルチプライド。 */
  readonly params: { readonly [K in keyof P]: ResolvedOf<P[K]> };
  /** キャンバスの大きさ（px）。 */
  readonly size: Vec2;
  readonly t: number;
  /** 1 回で進む t の幅。フレームを区切って計算するときは、区切り 1 つぶん。 */
  readonly dt: number;
  readonly frames: number;
  readonly loop: boolean;
  /** maskInput が接続されているときにレンダラが抽出した有効画素の UV 点群。絵を描かない補助線計算では null。 */
  readonly maskPoints?: readonly Vec2[] | null;
  /** forceInput が接続されているときにレンダラが抽出したフォース場データ。絵を描かない補助線計算では null。 */
  readonly forceField?: ForceFieldData | null;
  /** colliderInput が接続されているときにレンダラが抽出した障害物データ。絵を描かない補助線計算では null。 */
  readonly collider?: ColliderData | null;
  /** targetInput が接続されているときにレンダラが抽出した目標シルエット UV 点群。絵を描かない補助線計算では null。 */
  readonly targetPoints?: readonly Vec2[] | null;
}

/** 補助線に使う点 1 つ（SPEC 14.4）。粒 1 つの、今の位置と向き。 */
export interface GuidePoint {
  /** 同じ粒を、フレームをまたいで見分ける名前。道筋を結ぶのに使う。 */
  key: string;
  /** 位置（UV。左上が [0, 0]）。そのノードの出力での位置。 */
  x: number;
  y: number;
  /** 進んでいる向き（度。0 が右、時計回りが正）。 */
  heading: number;
  /** 絵の向き（度。時計回りが正）。 */
  angle: number;
  /** 絵の倍率。 */
  size: number;
  /** 不透明度（0〜1）。 */
  opacity: number;
}

export type NodeImpl =
  | { kind: "fragment"; fragment: string }
  | {
      kind: "render";
      render: (ctx: RenderContext) => Tex;
      /** 前のフレームに依存するか（SPEC 14.2）。 */
      stateful: boolean;
      /** 状態の初期値を作る。状態の型はノードごとに違うので、ここでは unknown で持つ。 */
      state: (() => unknown) | null;
      /** 1 フレームを、いくつに区切って計算してほしいか。受け取るのは、そのフレームでの具体的な値。 */
      substeps: ((params: Record<string, ResolvedValue>) => number) | null;
      /** 過去フレームの主入力 `in` を何フレームぶん保持してほしいか（filter.echo 用）。 */
      historyFrames: ((params: Record<string, ResolvedValue>) => number) | null;
      /** 有効画素の UV 点群を抽出して ctx.maskPoints へ渡す任意入力の名前（particle.* の emitMask 用）。 */
      maskInput: string | null;
      /** 外部フォース場を抽出して step.forceField へ渡す任意入力の名前（particle.simulate の forceMap 用）。 */
      forceInput: string | null;
      /** 障害物シルエットを抽出して step.collider へ渡す任意入力の名前（particle.simulate の colliderMask 用）。 */
      colliderInput: string | null;
      /** 目標シルエット UV 点群を抽出して step.targetPoints へ渡す任意入力の名前（particle.simulate の targetMask 用）。 */
      targetInput: string | null;
      /** 状態を 1 回ぶん進める、純粋な計算。あれば、レンダラは render の前に呼び、結果を ctx.state として渡す。 */
      advance: ((state: unknown, step: StepContext) => unknown) | null;
      /** 今の状態から、補助線に使う点を作る。 */
      guides: ((state: unknown, step: StepContext) => GuidePoint[]) | null;
    }
  | {
      /** 連番のノード（SPEC 14.7）。主入力 `in` の上流を、コマの時刻で描いて 1 枚のシートにする。描き方はレンダラが持つ。 */
      kind: "flipbook";
    }
  | {
      /** 立体のノード（SPEC 14.8）。上流を断面として描き、1 枚のシートにしてから、fragment で積んで描く。断面の描き方はレンダラが持つ。 */
      kind: "volume";
      fragment: string;
    }
  | { kind: "output" };

/** ノード固有の検証。定義だけでは表せない制約（シートの大きさなど）に使う。 */
export interface NodeCheckArgs {
  canvas: CompiledCanvas;
  /** 定数のパラメータだけが入る。アニメーションするものは含まない。 */
  params: Record<string, ResolvedValue>;
  /** このノードの、グラフの先頭からの経路。 */
  path: string;
}
export interface NodeCheckIssue {
  code: string;
  /** グラフの先頭からの経路。 */
  path: string;
  message: string;
  hint?: string;
}

interface NodeSpecBase<I, P> {
  /** `カテゴリ.名前`。 */
  type: string;
  /** 1 行の説明。何に使うかを書く。`fxgraph nodes` で Claude が読む。 */
  summary: string;
  inputs: I;
  params: P;
  /**
   * よく使う書き方の例。パラメータだけを書く（type と必須の入力は自動で追加する）。
   * `fxgraph nodes <type>` に出る。テストで検証を通している。
   */
  example?: Record<string, JsonValue>;
  /** プレビュー上で直接ドラッグ操作できる空間ギズモの宣言。 */
  gizmos?: readonly GizmoDef[];
  check?: (args: NodeCheckArgs) => NodeCheckIssue[];
}

export type NodeSpec<I extends Record<string, InputSpec>, P extends Record<string, ParamDef>, S = undefined> = NodeSpecBase<I, P> &
  (
    | { /** 単一パス。`vec4 node(vec2 uv)` を書く。uniform は枠組みが宣言する。 */ fragment: string }
    | {
        /** 複数パス。 */
        render: (ctx: RenderContext<I, P, S>) => Tex;
        /** 前のフレームに依存するノード（SPEC 14.2）。`ctx.previous`、`ctx.state`、`ctx.setState` を使える。 */
        stateful?: true;
        /** 状態の初期値を作る。`stateful` のノードだけが書ける。 */
        state?: () => S;
        /**
         * 1 フレームを、いくつに区切って計算してほしいか（SPEC 14.2）。`stateful` のノードだけが書ける。
         * 2 以上を返すと、レンダラは、前のフレームとの間の時刻でも、このノードとその上流を実行する。
         */
        substeps?: (params: RenderContext<I, P, S>["params"]) => number;
        /**
         * 過去フレームの主入力 `in` を何フレームぶん保持するか（`stateful` のノードだけが書ける）。
         * レンダラが安全にテクスチャを保持・解放し、`ctx.history` で渡す。
         */
        historyFrames?: (params: RenderContext<I, P, S>["params"]) => number;
        /** 有効画素の UV 点群を抽出して `ctx.maskPoints` / `step.maskPoints` へ渡す任意入力の名前。 */
        maskInput?: keyof I & string;
        /** 外部フォース場を抽出して `step.forceField` へ渡す任意入力の名前。 */
        forceInput?: keyof I & string;
        /** 障害物シルエットを抽出して `step.collider` へ渡す任意入力の名前。 */
        colliderInput?: keyof I & string;
        /** 目標シルエット UV 点群を抽出して `step.targetPoints` へ渡す任意入力の名前。 */
        targetInput?: keyof I & string;
        /**
         * 状態を、1 回ぶん進める（SPEC 14.2）。WebGL を使わない、純粋な計算として書く。`stateful` のノードだけが書ける。
         * 書いてあれば、レンダラは、`render` の前にこれを呼び、結果を `ctx.state` として渡す（`render` で `setState` を呼ばない）。
         * 絵を描かずに、状態だけを進められるようになる（粒の補助線。SPEC 14.4）。
         */
        advance?: (state: S, step: StepContext<P>) => S;
        /** 今の状態から、補助線に使う点（粒の位置と向き）を作る（SPEC 14.4）。`advance` と一緒に書く。 */
        guides?: (state: S, step: StepContext<P>) => GuidePoint[];
      }
    | { /** 連番のノード（SPEC 14.7）。入力 `in` と、パラメータ `cells`、`cellScale` を持つ。 */ flipbook: true }
    | {
        /**
         * 立体のノード（SPEC 14.8）。入力 `in`（濃さ）と任意の `glow`（発光）、パラメータ `slices`、`sliceScale` を持つ。
         * `vec4 node(vec2 uv)` を書く。断面のシート `u_sheet`（R が濃さ、G が発光）、並び `u_grid`、断面の大きさ `u_sliceSize` を使える。
         */
        volume: string;
      }
    | { /** 出力ノード。描画はしない。 */ output: true }
  );

export interface NodeDef {
  type: string;
  category: string;
  summary: string;
  inputs: Record<string, InputDef>;
  /** 複数出力を持つ部品の出力名一覧（通常の組み込みノードでは省略）。 */
  outputs?: readonly string[];
  params: Record<string, ParamDef>;
  impl: NodeImpl;
  /** 前のフレームに依存するか（SPEC 14.2）。ノード一覧に出す。 */
  stateful: boolean;
  /** 粒の位置を、絵を描かずに求められるか（SPEC 14.4）。エディタが、補助線を出せるノードを見分けるのに使う。 */
  guides: boolean;
  /** プレビュー上で直接ドラッグ操作できる空間ギズモの宣言。 */
  gizmos?: readonly GizmoDef[];
  example?: Record<string, JsonValue>;
  check?: (args: NodeCheckArgs) => NodeCheckIssue[];
}

const NAME = /^[a-z][a-zA-Z0-9_]*$/;
const TYPE = /^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/;
/** ノードのキーとして使えない名前。ノード共通のキーと、組み込みの uniform（u_t など）に重複するもの。 */
const RESERVED = new Set(["type", "comment", "disabled", "t", "frame", "frames", "z", "size", "loop"]);

function fail(type: string, message: string): never {
  throw new Error(`ノード定義 "${type}": ${message}`);
}

/** ノードを定義する。定義そのものの誤りは、読み込んだ時点で例外にする。 */
export function defineNode<const I extends Record<string, InputSpec>, const P extends Record<string, ParamDef>, S = undefined>(
  spec: NodeSpec<I, P, S>,
): NodeDef {
  const { type } = spec;
  if (!TYPE.test(type)) fail(type, "type は「カテゴリ.名前」の形にする。");
  if (spec.summary.trim() === "") fail(type, "summary を書く。");

  const inputs: Record<string, InputDef> = {};
  for (const [name, input] of Object.entries(spec.inputs)) {
    if (!NAME.test(name) || RESERVED.has(name)) fail(type, `入力名 "${name}" は使えない。`);
    inputs[name] = { doc: input.doc, optional: input.optional ?? false, wrap: input.wrap ?? "clamp", filter: input.filter ?? "linear", sheet: input.sheet ?? null };
    for (const param of input.sheet ? [...input.sheet.grid, input.sheet.mode] : []) {
      if (!(param in spec.params)) fail(type, `入力 "${name}" の sheet が指すパラメータ "${param}" がない。`);
    }
  }

  for (const [name, def] of Object.entries(spec.params)) {
    if (!NAME.test(name) || RESERVED.has(name)) fail(type, `パラメータ名 "${name}" は使えない。`);
    if (name in inputs) fail(type, `"${name}" が入力とパラメータの両方にある。`);
    if (def.kind === "number" || def.kind === "int") {
      if (def.kind === "int" && !Number.isInteger(def.default)) fail(type, `"${name}" の既定値が整数でない。`);
      if ((def.hardMin !== undefined && def.default < def.hardMin) || (def.hardMax !== undefined && def.default > def.hardMax)) {
        fail(type, `"${name}" の既定値が hardMin〜hardMax の外にある。`);
      }
    }
    if (def.kind === "enum") {
      if (!def.options.includes(def.default)) fail(type, `"${name}" の既定値が選択肢にない。`);
      if (def.aliases) {
        for (const [alias, target] of Object.entries(def.aliases)) {
          if (def.options.includes(alias)) fail(type, `"${name}" のエイリアス "${alias}" が選択肢と重複している。`);
          if (!def.options.includes(target)) fail(type, `"${name}" のエイリアス "${alias}" の先 "${target}" が選択肢にない。`);
        }
      }
    }
  }

  let impl: NodeImpl;
  if ("fragment" in spec) {
    impl = { kind: "fragment", fragment: spec.fragment };
  } else if ("render" in spec) {
    // 個々のノードは自分の入力とパラメータの型で render を書く。レジストリでは型を消して持つ。
    // レンダラは定義どおりの値を渡すので、この変換は安全。
    if ((spec.state || spec.substeps || spec.historyFrames || spec.advance || spec.guides) && !spec.stateful) {
      fail(type, "state、substeps、historyFrames、advance、guides は、stateful: true のノードだけが書ける。");
    }
    if (spec.guides && !spec.advance) fail(type, "guides は、advance と一緒に書く。");
    if (spec.maskInput !== undefined && !(spec.maskInput in inputs)) {
      fail(type, `maskInput "${spec.maskInput}" が inputs にありません。`);
    }
    if (spec.forceInput !== undefined && !(spec.forceInput in inputs)) {
      fail(type, `forceInput "${spec.forceInput}" が inputs にありません。`);
    }
    if (spec.colliderInput !== undefined && !(spec.colliderInput in inputs)) {
      fail(type, `colliderInput "${spec.colliderInput}" が inputs にありません。`);
    }
    if (spec.targetInput !== undefined && !(spec.targetInput in inputs)) {
      fail(type, `targetInput "${spec.targetInput}" が inputs にありません。`);
    }
    impl = {
      kind: "render",
      render: spec.render as unknown as (ctx: RenderContext) => Tex,
      stateful: spec.stateful === true,
      state: spec.state ?? null,
      // レンダラは定義どおりの値を渡すので、render と同じく、この変換は安全。
      substeps: (spec.substeps as unknown as ((params: Record<string, ResolvedValue>) => number) | undefined) ?? null,
      historyFrames: (spec.historyFrames as unknown as ((params: Record<string, ResolvedValue>) => number) | undefined) ?? null,
      maskInput: spec.maskInput ?? null,
      forceInput: spec.forceInput ?? null,
      colliderInput: spec.colliderInput ?? null,
      targetInput: spec.targetInput ?? null,
      advance: (spec.advance as unknown as ((state: unknown, step: StepContext) => unknown) | undefined) ?? null,
      guides: (spec.guides as unknown as ((state: unknown, step: StepContext) => GuidePoint[]) | undefined) ?? null,
    };
  } else if ("flipbook" in spec) {
    if (!("in" in inputs) || spec.params.cells?.kind !== "int" || spec.params.cellScale?.kind !== "number") {
      fail(type, "連番のノードは、入力 in と、パラメータ cells（int）、cellScale（number）を持つ。");
    }
    impl = { kind: "flipbook" };
  } else if ("volume" in spec) {
    if (!("in" in inputs) || spec.params.slices?.kind !== "int" || spec.params.sliceScale?.kind !== "number") {
      fail(type, "立体のノードは、入力 in と、パラメータ slices（int）、sliceScale（number）を持つ。");
    }
    impl = { kind: "volume", fragment: spec.volume };
  } else {
    impl = { kind: "output" };
  }
  const isOutput = type.startsWith("output.");
  if (isOutput !== (impl.kind === "output")) fail(type, "出力ノードは type を output. で始め、output: true を付ける。");

  return {
    type,
    category: type.slice(0, type.indexOf(".")),
    summary: spec.summary,
    inputs,
    params: spec.params,
    impl,
    stateful: impl.kind === "render" && impl.stateful,
    guides: impl.kind === "render" && impl.guides !== null,
    ...(spec.gizmos ? { gizmos: spec.gizmos } : {}),
    ...(spec.example ? { example: spec.example } : {}),
    ...(spec.check ? { check: spec.check } : {}),
  };
}

/** パラメータの定数値を取り出す。アニメーションしているものは除く。 */
export function constParams(params: Record<string, ValueExpr>): Record<string, ResolvedValue> {
  const result: Record<string, ResolvedValue> = {};
  for (const [name, expr] of Object.entries(params)) {
    if (expr.kind === "const") result[name] = expr.value;
    else if (expr.kind === "gradient") result[name] = expr.gradient;
    else if (expr.kind === "file") result[name] = expr.file;
  }
  return result;
}
