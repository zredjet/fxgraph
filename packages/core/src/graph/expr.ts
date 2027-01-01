// 式（SPEC 3.4）。数値を書く場所に、文字列で計算を書ける。
// `"$size * 0.3"`、`"0.85 + 0.15 * sin(t * TAU * 3)"`、`"radius * 0.75"` など。
//
// 色の式（SPEC 3.6）。色を書く場所に、文字列で色の計算を書ける。
// `"darken($color, 0.4)"`、`"mix($color, #ffffff, 0.7)"`、`"darken(hue($color, -15), 0.5)"` など。
//
// 評価は JavaScript の倍精度で行い、結果を uniform として渡す。GLSL では計算しないので、GPU による差は出ない。

import { COLOR_FORMATS, NAMED_COLORS, hslToRgb, hsvToRgb, parseColor, premultiply, rgbToHsv } from "./color";
import type { Rgba } from "./types";

/** 式の構文木。`$名前` は読み取りの時点で数値に置き換えてある（params は定数なので）。 */
export type ExprAst =
  | { op: "num"; value: number }
  /** 正規化時間 t、フレーム番号 frame、フレーム数 frames（SPEC 4 章）。 */
  | { op: "t" | "frame" | "frames" }
  /** 立体（image.volume）の断面の高さ。0 が下、1 が上。 */
  | { op: "z" }
  /** 同じノードの別のパラメータ。そのフレームでの値。 */
  | { op: "local"; name: string }
  | { op: "neg"; arg: ExprAst }
  | { op: "add" | "sub" | "mul" | "div"; a: ExprAst; b: ExprAst }
  | { op: "call"; fn: ExprFunction; args: readonly ExprAst[] };

/** 関数と、引数の数（最小、最大）。 */
const FUNCTIONS = {
  min: [2, Infinity],
  max: [2, Infinity],
  clamp: [3, 3],
  mix: [3, 3],
  remap: [5, 5],
  abs: [1, 1],
  sign: [1, 1],
  floor: [1, 1],
  ceil: [1, 1],
  round: [1, 1],
  fract: [1, 1],
  mod: [2, 2],
  pingpong: [1, 1],
  sqrt: [1, 1],
  pow: [2, 2],
  sin: [1, 1],
  cos: [1, 1],
  atan2: [2, 2],
  step: [2, 2],
  smoothstep: [3, 3],
  hash: [1, 1],
} as const satisfies Record<string, readonly [number, number]>;

export type ExprFunction = keyof typeof FUNCTIONS;
export const EXPR_FUNCTIONS = Object.keys(FUNCTIONS) as ExprFunction[];

/** 引数の書き方。エラーメッセージに出す。 */
const SIGNATURES: Record<ExprFunction, string> = {
  min: "min(a, b, ...)",
  max: "max(a, b, ...)",
  clamp: "clamp(x, 下限, 上限)",
  mix: "mix(a, b, 割合)",
  remap: "remap(x, 元下限, 元上限, 先下限, 先上限)",
  abs: "abs(x)",
  sign: "sign(x)",
  floor: "floor(x)",
  ceil: "ceil(x)",
  round: "round(x)",
  fract: "fract(x)",
  mod: "mod(x, 周期)",
  pingpong: "pingpong(x)",
  sqrt: "sqrt(x)",
  pow: "pow(x, 指数)",
  sin: "sin(ラジアン)",
  cos: "cos(ラジアン)",
  atan2: "atan2(y, x)",
  step: "step(境界, x)",
  smoothstep: "smoothstep(下端, 上端, x)",
  hash: "hash(x)",
};

const CONSTANTS: Record<string, number> = { PI: Math.PI, TAU: Math.PI * 2 };
export const EXPR_CONSTANTS = Object.keys(CONSTANTS);

/**
 * 色の式の構文木（SPEC 3.6）。色はプリマルチプライド。`$名前` と色の値は、読み取りの時点で色に置き換えてある。
 * amount は数値の式。mix、darken、lighten、alpha の量、割合、倍率は、評価のときに 0〜1 に丸める。
 * hue の度と、saturate の倍率は丸めない。
 */
export type ColorAst =
  | { op: "color"; value: Rgba }
  | { op: "mix"; a: ColorAst; b: ColorAst; amount: ExprAst }
  | { op: "darken" | "lighten" | "alpha" | "hue" | "saturate"; color: ColorAst; amount: ExprAst }
  | { op: "rgb"; c1: ExprAst; c2: ExprAst; c3: ExprAst }
  | { op: "hsl"; c1: ExprAst; c2: ExprAst; c3: ExprAst };

/** 色の関数と、引数の型。 */
const COLOR_FUNCTIONS = {
  mix: ["color", "color", "number"],
  darken: ["color", "number"],
  lighten: ["color", "number"],
  alpha: ["color", "number"],
  hue: ["color", "number"],
  saturate: ["color", "number"],
  rgb: ["number", "number", "number"],
  hsl: ["number", "number", "number"],
} as const satisfies Record<string, readonly ("color" | "number")[]>;

export type ColorFunction = keyof typeof COLOR_FUNCTIONS;
export const COLOR_EXPR_FUNCTIONS = Object.keys(COLOR_FUNCTIONS) as ColorFunction[];

/** 色の関数の書き方。エラーメッセージと `fxgraph nodes` に出す。 */
export const COLOR_SIGNATURES: Record<ColorFunction, string> = {
  mix: "mix(色, 色, 割合)",
  darken: "darken(色, 量)",
  lighten: "lighten(色, 量)",
  alpha: "alpha(色, 倍率)",
  hue: "hue(色, 度)",
  saturate: "saturate(色, 倍率)",
  rgb: "rgb(赤, 緑, 青)",
  hsl: "hsl(度, 彩度, 明度)",
};

const COLOR_FUNCTION_LIST = COLOR_EXPR_FUNCTIONS.map((name) => COLOR_SIGNATURES[name]).join("、");
/** 色を書く場所に、色でないものが書かれたときの説明。 */
const COLOR_WANTED = `色は、色の値（${COLOR_FORMATS}）、$名前（color の params）、色の関数（${COLOR_FUNCTION_LIST}）のどれかで書きます。`;
/** 色に演算子を使ったときの説明。 */
const COLOR_OPERATORS = `暗くするには darken(色, 量)、明るくするには lighten(色, 量)、薄くするには alpha(色, 倍率)、2 色を混ぜるには mix(色, 色, 割合) を使います。`;
/** 色の関数の、よくある別の呼び名。未知の関数に、修正方法として示す。引数の意味が同じものだけを載せる。 */
const COLOR_ALIASES: Record<string, ColorFunction> = { saturation: "saturate", brighten: "lighten", opacity: "alpha", blend: "mix", lerp: "mix" };

export interface ExprProblem {
  /** 式の中の位置（0 始まり）。式全体に関わる問題は −1。 */
  pos: number;
  message: string;
  hint?: string;
}

export interface ExprScope {
  /**
   * `$名前` の値を返す。ない、型が合わないなどで使えないときは、問題を返す。
   * 呼び出し側ですでに報告済みのときは null を返す（重ねて報告しない）。
   */
  ref(name: string): number | ExprProblem | null;
  /** params にその名前があるか。`$` の付け忘れを見つけるのに使う。 */
  isParam(name: string): boolean;
  /**
   * `t` と、同じノードのパラメータ名を使える場所なら、使える名前の一覧。使えない場所なら null。
   * 一覧にない名前を書かれたときの説明に使うので、数値でないパラメータは others に入れて渡す。
   */
  locals: { numeric: readonly string[]; others: readonly string[] } | null;
  /** キャンバス依存の読み取り専用定数（shortSide / canvasWidth / canvasHeight 等）。 */
  constants?: Readonly<Record<string, number>>;
}

/** 色の式を読むときの scope。数値の引数は、ExprScope の規則で読む。 */
export interface ColorExprScope extends ExprScope {
  /** `$名前` を色として読む。返す値の規則は ref と同じ。色はプリマルチプライド。 */
  colorRef(name: string): Rgba | ExprProblem | null;
}

export type ExprParseResult = { ok: true; ast: ExprAst } | { ok: false; problems: ExprProblem[] };
export type ColorParseResult = { ok: true; ast: ColorAst } | { ok: false; problems: ExprProblem[] };

class ExprError extends Error {
  constructor(
    readonly pos: number,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

type Token =
  | { kind: "num"; value: number; pos: number }
  | { kind: "name"; text: string; pos: number }
  | { kind: "ref"; text: string; pos: number }
  /** 色の値。`#` と、続く英数字。書式が正しいかは、読む側で調べる。 */
  | { kind: "color"; text: string; pos: number }
  | { kind: "op"; text: string; pos: number }
  | { kind: "end"; pos: number };

const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
const COLOR = /^#[A-Za-z0-9_]*/;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < text.length) {
    const char = text[pos]!;
    if (char === " " || char === "\t") {
      pos++;
      continue;
    }
    const rest = text.slice(pos);
    const number = NUMBER.exec(rest);
    if (number) {
      tokens.push({ kind: "num", value: Number(number[0]), pos });
      pos += number[0].length;
      continue;
    }
    if (char === "$") {
      const name = NAME.exec(rest.slice(1));
      if (!name) throw new ExprError(pos, '"$" の後に params の名前がありません。');
      tokens.push({ kind: "ref", text: name[0], pos });
      pos += 1 + name[0].length;
      continue;
    }
    const name = NAME.exec(rest);
    if (name) {
      tokens.push({ kind: "name", text: name[0], pos });
      pos += name[0].length;
      continue;
    }
    const color = COLOR.exec(rest);
    if (color) {
      tokens.push({ kind: "color", text: color[0], pos });
      pos += color[0].length;
      continue;
    }
    if ("+-*/(),".includes(char)) {
      tokens.push({ kind: "op", text: char, pos });
      pos++;
      continue;
    }
    if (char === "^") throw new ExprError(pos, '"^" は使えません。', "べき乗は pow(x, 指数) と書く。");
    if (char === "%") throw new ExprError(pos, '"%" は使えません。', "剰余は mod(x, 周期) と書く。");
    throw new ExprError(pos, `"${char}" は式に書けません。使えるのは数値、$名前、+ - * /、かっこ、関数です。`);
  }
  tokens.push({ kind: "end", pos: text.length });
  return tokens;
}

/** 候補の中から、大文字と小文字の違いだけの名前を探す。 */
function sameIgnoringCase(name: string, candidates: readonly string[]): string | undefined {
  return candidates.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
}

class Parser {
  private index = 0;
  readonly problems: ExprProblem[] = [];

  constructor(
    private readonly tokens: Token[],
    private readonly scope: ExprScope,
    /** `$名前` を色として読む。色の式を読むときだけ渡す。 */
    private readonly colorRef: ColorExprScope["colorRef"] | null = null,
  ) {}

  private peek(): Token {
    return this.tokens[this.index]!;
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.kind === "op" && token.text === text;
  }

  /** `$名前` の問題を覚えておく。場所が付いていなければ、その `$名前` の位置にする。null は、呼び出し側で報告済み。 */
  private refProblem(problem: ExprProblem | null, pos: number): void {
    this.problems.push(problem ? { ...problem, pos: problem.pos >= 0 ? problem.pos : pos } : { pos: -1, message: "" });
  }

  parse(): ExprAst {
    const ast = this.sum();
    const token = this.peek();
    if (token.kind !== "end") {
      const what = token.kind === "op" ? `"${token.text}"` : "ここ";
      throw new ExprError(token.pos, `${what} の前に演算子（+ - * /）がありません。`);
    }
    return ast;
  }

  /** 色の式の全体を読む（SPEC 3.6）。 */
  parseColor(): ColorAst {
    const ast = this.color();
    const token = this.peek();
    if (token.kind !== "end") this.afterColor(token);
    return ast;
  }

  /** 色の後ろに、続けて書けないものがある。 */
  private afterColor(token: Token): never {
    if (token.kind === "op" && "+-*/".includes(token.text)) {
      throw new ExprError(token.pos, `色に "${token.text}" は使えません。${COLOR_OPERATORS}`);
    }
    const what = token.kind === "op" ? `"${token.text}"` : "ここ";
    throw new ExprError(token.pos, `${what} の前で、色の式が終わっています。色の式は、色の値、$名前、色の関数 1 つで書きます。`);
  }

  /** 色 1 つ。色の値、`$名前`、色の関数。 */
  private color(): ColorAst {
    const token = this.peek();
    this.index++;
    switch (token.kind) {
      case "color": {
        const value = parseColor(token.text);
        if (!value) throw new ExprError(token.pos, `色 "${token.text}" の書き方が違います。${COLOR_FORMATS} のどれかで書きます。`);
        return { op: "color", value: premultiply(value) };
      }
      case "ref": {
        const value = this.colorRef ? this.colorRef(token.text) : null;
        if (value === null) {
          // 呼び出し側で報告済み（params にない、など）。続きも調べるために、仮の色で読み進める。
          this.refProblem(null, token.pos);
          return { op: "color", value: [0, 0, 0, 0] };
        }
        // 色でない params。数値の式を書こうとしていることが多く、続きを読んでも、同じ原因の誤りが重なるだけなので、ここで止める。
        if ("message" in value) throw new ExprError(value.pos >= 0 ? value.pos : token.pos, value.message, value.hint);
        return { op: "color", value };
      }
      case "name":
        return this.isOp("(") ? this.colorCall(token.text, token.pos) : this.colorName(token.text, token.pos);
      case "num":
        throw new ExprError(token.pos, `ここには色が必要です（数値が書かれています）。${COLOR_WANTED}`);
      case "op":
        if (token.text === "(") {
          const inner = this.color();
          if (!this.isOp(")")) {
            const next = this.peek();
            if (next.kind !== "end") this.afterColor(next);
            throw new ExprError(next.pos, 'かっこが閉じていません。")" が必要です。');
          }
          this.index++;
          return inner;
        }
        throw new ExprError(token.pos, `ここには色が必要です（"${token.text}" が書かれています）。${COLOR_WANTED}`);
      case "end":
        throw new ExprError(token.pos, "式が途中で終わっています。");
    }
  }

  private colorCall(name: string, pos: number): ColorAst {
    if (!Object.hasOwn(COLOR_FUNCTIONS, name)) {
      if (Object.hasOwn(FUNCTIONS, name)) {
        throw new ExprError(pos, `${name} は数値の関数です。ここには色が必要です。色の関数は ${COLOR_FUNCTION_LIST} です。`);
      }
      const near = sameIgnoringCase(name, COLOR_EXPR_FUNCTIONS) ?? (Object.hasOwn(COLOR_ALIASES, name) ? COLOR_ALIASES[name] : undefined);
      throw new ExprError(pos, `"${name}" という色の関数はありません。色の関数は ${COLOR_FUNCTION_LIST} です。`, near ? `"${near}" と書く。` : undefined);
    }
    const fn = name as ColorFunction;
    const kinds: readonly ("color" | "number")[] = COLOR_FUNCTIONS[fn];
    this.index++; // "("
    const colors: ColorAst[] = [];
    const numbers: ExprAst[] = [];
    let count = 0;
    if (!this.isOp(")")) {
      for (;;) {
        const kind = kinds[count];
        // 引数が多すぎるときは、数だけを数える（型が決まらないので、内容は読まない）。
        if (kind === undefined) this.skipArgument();
        else if (kind === "color") colors.push(this.color());
        else numbers.push(this.sum());
        count++;
        if (this.isOp(",")) {
          this.index++;
          continue;
        }
        break;
      }
    }
    if (!this.isOp(")")) {
      const next = this.peek();
      // 色の引数の後ろに演算子が続いている（"darken($color * 0.5, 0.2)" など）。
      if (next.kind !== "end" && kinds[count - 1] === "color") this.afterColor(next);
      throw new ExprError(next.pos, `${name}( のかっこが閉じていません。")" が必要です。`);
    }
    this.index++;
    if (count !== kinds.length || numbers.length === 0) {
      throw new ExprError(pos, `${name} の引数の数が違います（${count} 個）。${COLOR_SIGNATURES[fn]} と書きます。`);
    }
    if (fn === "rgb" || fn === "hsl") return { op: fn, c1: numbers[0]!, c2: numbers[1]!, c3: numbers[2]! };
    if (fn === "mix") return { op: "mix", a: colors[0]!, b: colors[1]!, amount: numbers[0]! };
    return { op: fn, color: colors[0]!, amount: numbers[0]! };
  }

  /** 引数 1 つを読み飛ばす。かっこの中のカンマでは止まらない。 */
  private skipArgument(): void {
    let depth = 0;
    for (;;) {
      const token = this.peek();
      if (token.kind === "end") return;
      if (token.kind === "op") {
        if (depth === 0 && (token.text === "," || token.text === ")")) return;
        if (token.text === "(") depth++;
        else if (token.text === ")") depth--;
      }
      this.index++;
    }
  }

  /** 色を書く場所に、かっこの付かない名前が書かれている。 */
  private colorName(name: string, pos: number): never {
    if (Object.hasOwn(COLOR_FUNCTIONS, name)) {
      throw new ExprError(pos, `${name} は関数です。${COLOR_SIGNATURES[name as ColorFunction]} と書きます。`);
    }
    const named = Object.hasOwn(NAMED_COLORS, name.toLowerCase()) ? NAMED_COLORS[name.toLowerCase()] : undefined;
    if (named) throw new ExprError(pos, `色の名前（"${name}"）は書けません。${COLOR_WANTED}`, `"${named}" と書く。`);
    // `$` を付け忘れた params の名前かもしれない。
    if (this.scope.isParam(name)) {
      throw new ExprError(pos, `"${name}" という名前はありません。params の値は "$" を付けて参照します。`, `"$${name}" と書く。`);
    }
    throw new ExprError(pos, `ここには色が必要です（"${name}" は色ではありません）。${COLOR_WANTED}`);
  }

  private sum(): ExprAst {
    let left = this.product();
    while (this.isOp("+") || this.isOp("-")) {
      const op = this.isOp("+") ? "add" : "sub";
      this.index++;
      left = { op, a: left, b: this.product() };
    }
    return left;
  }

  private product(): ExprAst {
    let left = this.unary();
    while (this.isOp("*") || this.isOp("/")) {
      const op = this.isOp("*") ? "mul" : "div";
      this.index++;
      left = { op, a: left, b: this.unary() };
    }
    return left;
  }

  private unary(): ExprAst {
    if (this.isOp("-")) {
      this.index++;
      return { op: "neg", arg: this.unary() };
    }
    if (this.isOp("+")) {
      this.index++;
      return this.unary();
    }
    return this.primary();
  }

  private primary(): ExprAst {
    const token = this.peek();
    this.index++;
    switch (token.kind) {
      case "num":
        return { op: "num", value: token.value };
      case "ref": {
        const value = this.scope.ref(token.text);
        if (typeof value === "number") return { op: "num", value };
        // 続きも調べるために、仮の値で読み進める。null は報告済み。
        this.refProblem(value, token.pos);
        return { op: "num", value: 0 };
      }
      case "name":
        return this.isOp("(") ? this.call(token.text, token.pos) : this.name(token.text, token.pos);
      case "color":
        throw new ExprError(token.pos, `ここには数値が必要です（色 "${token.text}" が書かれています）。`);
      case "op":
        if (token.text === "(") {
          const inner = this.sum();
          if (!this.isOp(")")) throw new ExprError(this.peek().pos, 'かっこが閉じていません。")" が必要です。');
          this.index++;
          return inner;
        }
        throw new ExprError(token.pos, `"${token.text}" の前に値がありません。`);
      case "end":
        throw new ExprError(token.pos, "式が途中で終わっています。");
    }
  }

  private call(name: string, pos: number): ExprAst {
    // mix は数値にも色にもある。数値を書く場所では、数値の mix として読む。
    if (Object.hasOwn(COLOR_FUNCTIONS, name) && !Object.hasOwn(FUNCTIONS, name)) {
      throw new ExprError(pos, `${name} は色の関数です。ここには数値が必要です。`);
    }
    this.index++; // "("
    const args: ExprAst[] = [];
    if (!this.isOp(")")) {
      for (;;) {
        args.push(this.sum());
        if (this.isOp(",")) {
          this.index++;
          continue;
        }
        break;
      }
    }
    if (!this.isOp(")")) throw new ExprError(this.peek().pos, `${name}( のかっこが閉じていません。")" が必要です。`);
    this.index++;
    if (!Object.hasOwn(FUNCTIONS, name)) {
      const near = sameIgnoringCase(name, EXPR_FUNCTIONS);
      throw new ExprError(pos, `"${name}" という関数はありません。使える関数は ${EXPR_FUNCTIONS.join("、")} です。`, near ? `"${near}" と書く。` : undefined);
    }
    const fn = name as ExprFunction;
    const [least, most] = FUNCTIONS[fn];
    if (args.length < least || args.length > most) {
      throw new ExprError(pos, `${name} の引数の数が違います（${args.length} 個）。${SIGNATURES[fn]} と書きます。`);
    }
    return { op: "call", fn, args };
  }

  private name(name: string, pos: number): ExprAst {
    if (Object.hasOwn(CONSTANTS, name)) return { op: "num", value: CONSTANTS[name]! };
    if (this.scope.constants && Object.hasOwn(this.scope.constants, name)) {
      return { op: "num", value: this.scope.constants[name]! };
    }
    const { locals } = this.scope;
    if (name === "t" || name === "frame" || name === "frames" || name === "z") {
      if (locals) return { op: name };
      throw new ExprError(pos, `ここでは ${name} を使えません。t、frame、frames を使えるのは、動かせるパラメータに、定数の代わりとして式を書くときだけです（tween の from や to、keys の中では使えません）。`);
    }
    if (Object.hasOwn(FUNCTIONS, name)) {
      throw new ExprError(pos, `${name} は関数です。${SIGNATURES[name as ExprFunction]} と書きます。`);
    }
    if (Object.hasOwn(COLOR_FUNCTIONS, name)) {
      throw new ExprError(pos, `${name} は色の関数です。ここには数値が必要です。`);
    }
    const allConstants = [...EXPR_CONSTANTS, ...Object.keys(this.scope.constants ?? {})];
    const constant = sameIgnoringCase(name, allConstants);
    if (constant) {
      const hint = constant === constant.toUpperCase() ? `"${constant}" と書く（大文字）。` : `"${constant}" と書く。`;
      throw new ExprError(pos, `"${name}" という名前はありません。`, hint);
    }
    if (locals?.numeric.includes(name)) return { op: "local", name };
    // `$` を付け忘れた params の名前かもしれない。
    if (this.scope.isParam(name)) {
      throw new ExprError(pos, `"${name}" という名前はありません。params の値は "$" を付けて参照します。`, `"$${name}" と書く。`);
    }
    const constList = allConstants.join("、");
    if (!locals) {
      throw new ExprError(
        pos,
        `ここでは "${name}" を使えません。同じノードのパラメータ名を使えるのは、動かせるパラメータに、定数の代わりとして式を書くときだけです。使えるのは数値、$名前、${constList}、関数（${EXPR_FUNCTIONS.join("、")}）です。`,
      );
    }
    if (locals.others.includes(name)) {
      throw new ExprError(pos, `"${name}" は数値のパラメータではないので、式では使えません。式で使えるのは、同じノードの number と int のパラメータです。`);
    }
    const list = `このノードで使える名前は ${["t", "frame", "frames", ...locals.numeric].join("、")} です。`;
    throw new ExprError(pos, `"${name}" という名前はありません。${list}関数は ${EXPR_FUNCTIONS.join("、")}、定数は ${constList} です。`);
  }
}

/**
 * 式を読む枠組み。構文エラーは最初の 1 件で止まる。
 * `$名前` の問題は、読み進めながら集める。その後で構文エラーが出たときは、両方を返す。
 */
function read<T>(text: string, scope: ExprScope, colorRef: ColorExprScope["colorRef"] | null, parse: (parser: Parser) => T): { ok: true; ast: T } | { ok: false; problems: ExprProblem[] } {
  let parser: Parser | null = null;
  // メッセージが空のものは、呼び出し側で報告済み。
  const collected = (): ExprProblem[] => (parser ? parser.problems.filter((problem) => problem.message !== "") : []);
  try {
    if (text.trim() === "") throw new ExprError(0, "式が空です。");
    parser = new Parser(tokenize(text), scope, colorRef);
    const ast = parse(parser);
    if (parser.problems.length > 0) return { ok: false, problems: collected() };
    return { ok: true, ast };
  } catch (error) {
    if (!(error instanceof ExprError)) throw error;
    return { ok: false, problems: [...collected(), { pos: error.pos, message: error.message, ...(error.hint ? { hint: error.hint } : {}) }] };
  }
}

/** 式を読む。問題があれば、見つかったものを返す（構文エラーは最初の 1 件で止まる）。 */
export function parseExpr(text: string, scope: ExprScope): ExprParseResult {
  return read(text, scope, null, (parser) => parser.parse());
}

/** 色の式を読む（SPEC 3.6）。問題があれば、見つかったものを返す（構文エラーは最初の 1 件で止まる）。 */
export function parseColorExpr(text: string, scope: ColorExprScope): ColorParseResult {
  return read(
    text,
    scope,
    (name) => scope.colorRef(name),
    (parser) => parser.parseColor(),
  );
}

/** 色の式が t にも、同じノードのパラメータにも依存しないか。 */
export function isConstantColor(ast: ColorAst): boolean {
  switch (ast.op) {
    case "color":
      return true;
    case "mix":
      return isConstantColor(ast.a) && isConstantColor(ast.b) && isConstantExpr(ast.amount);
    case "rgb":
    case "hsl":
      return isConstantExpr(ast.c1) && isConstantExpr(ast.c2) && isConstantExpr(ast.c3);
    default:
      return isConstantColor(ast.color) && isConstantExpr(ast.amount);
  }
}

/** 色の式が参照している、同じノードのパラメータ名。 */
export function colorLocals(ast: ColorAst, into = new Set<string>()): Set<string> {
  switch (ast.op) {
    case "color":
      break;
    case "mix":
      colorLocals(ast.a, into);
      colorLocals(ast.b, into);
      exprLocals(ast.amount, into);
      break;
    case "rgb":
    case "hsl":
      exprLocals(ast.c1, into);
      exprLocals(ast.c2, into);
      exprLocals(ast.c3, into);
      break;
    default:
      colorLocals(ast.color, into);
      exprLocals(ast.amount, into);
  }
  return into;
}

/** 量、割合、倍率を 0〜1 に丸める。数値でなければ NaN のまま返し、呼び出し側でエラーにする。 */
function unit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : NaN;
}

const NOT_A_COLOR: Rgba = [NaN, NaN, NaN, NaN];

/**
 * 色の式を評価する（SPEC 3.6）。返すのはプリマルチプライドの色。
 * 色空間の変換はせず、sRGB の値のまま計算する（SPEC 5 章）。
 * - mix は、プリマルチプライドの色を線形に補間する。gradient、tween と同じ。
 * - darken は黒へ、lighten は白へ、ストレートアルファの RGB を寄せる。アルファは変えない。
 * - alpha は、アルファに倍率を掛ける（プリマルチプライドでは、4 成分すべてに掛ける）。
 * - hue は色相を回し、saturate は彩度に倍率を掛ける。ノードの color.hsv と同じ式。アルファは変えない。
 * - rgb は赤・緑・青（各 0〜1）から、hsl は色相（度）・彩度・明度（各 0〜1）から不透明な色を作る。
 */
export function evalColorAst(ast: ColorAst, time: FrameTime, local: (name: string) => number): Rgba {
  if (ast.op === "color") return ast.value;
  if (ast.op === "rgb") {
    const r = unit(evalAst(ast.c1, time, local));
    const g = unit(evalAst(ast.c2, time, local));
    const b = unit(evalAst(ast.c3, time, local));
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return NOT_A_COLOR;
    return [r, g, b, 1];
  }
  if (ast.op === "hsl") {
    const h = evalAst(ast.c1, time, local);
    const s = unit(evalAst(ast.c2, time, local));
    const l = unit(evalAst(ast.c3, time, local));
    if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l)) return NOT_A_COLOR;
    const [r, g, b] = hslToRgb(h / 360, s, l);
    return [r, g, b, 1];
  }
  const amount = evalAst(ast.amount, time, local);
  if (ast.op === "hue" || ast.op === "saturate") {
    // 度と倍率は丸めない。数値でなければ、色にならない（呼び出し側でエラーにする）。
    if (!Number.isFinite(amount)) return NOT_A_COLOR;
    const color = evalColorAst(ast.color, time, local);
    const alpha = color[3];
    // 透明な色は、そのまま（color.hsv と同じ）。
    if (!(alpha > 0)) return color;
    const [h, s, v] = rgbToHsv(color[0] / alpha, color[1] / alpha, color[2] / alpha);
    const turned = h + amount / 360;
    // 彩度は 0〜1 に切り詰める。負の倍率は、0（灰色）と同じになる。
    const [r, g, b] = ast.op === "hue" ? hsvToRgb(turned - Math.floor(turned), s, v) : hsvToRgb(h, Math.min(1, Math.max(0, s * amount)), v);
    return [r * alpha, g * alpha, b * alpha, alpha];
  }
  const k = unit(amount);
  if (ast.op === "mix") {
    const a = evalColorAst(ast.a, time, local);
    const b = evalColorAst(ast.b, time, local);
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
  }
  const [r, g, b, a] = evalColorAst(ast.color, time, local);
  switch (ast.op) {
    case "darken":
      // プリマルチプライドの RGB に (1 − k) を掛けるのは、ストレートアルファの RGB に掛けるのと同じ。
      return [r * (1 - k), g * (1 - k), b * (1 - k), a];
    case "lighten":
      // ストレートアルファで白（1）へ寄せる。プリマルチプライドでは、白はアルファと同じ値になる。
      return [r + (a - r) * k, g + (a - g) * k, b + (a - b) * k, a];
    case "alpha":
      return [r * k, g * k, b * k, a * k];
  }
}

/** 式が t にも、同じノードのパラメータにも依存しないか。 */
export function isConstantExpr(ast: ExprAst): boolean {
  switch (ast.op) {
    case "num":
      return true;
    case "t":
    case "frame":
    case "frames":
    case "z":
    case "local":
      return false;
    case "neg":
      return isConstantExpr(ast.arg);
    case "call":
      return ast.args.every(isConstantExpr);
    default:
      return isConstantExpr(ast.a) && isConstantExpr(ast.b);
  }
}

/** 式が参照している、同じノードのパラメータ名。 */
export function exprLocals(ast: ExprAst, into = new Set<string>()): Set<string> {
  switch (ast.op) {
    case "num":
    case "t":
    case "frame":
    case "frames":
    case "z":
      break;
    case "local":
      into.add(ast.name);
      break;
    case "neg":
      exprLocals(ast.arg, into);
      break;
    case "call":
      for (const arg of ast.args) exprLocals(arg, into);
      break;
    default:
      exprLocals(ast.a, into);
      exprLocals(ast.b, into);
  }
  return into;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const u = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return u * u * (3 - 2 * u);
}

/** 決定的な整数ハッシュ（0 以上 1 未満）。glsl.ts の fx_hash と同じ混合定数を使う。 */
function hash1(value: number): number {
  if (!Number.isFinite(value)) return NaN;
  let x = ((Math.floor(value) | 0) + 0x9e3779b9) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 8) / 16777216;
}

/** 0〜1 の間を往復する三角波（周期 2）。0 で 0、1 で 1、2 で 0。 */
function pingpong(x: number): number {
  const m = x - 2 * Math.floor(x / 2);
  return m <= 1 ? m : 2 - m;
}

function call(fn: ExprFunction, v: readonly number[]): number {
  const [a = 0, b = 0, c = 0, d = 0, e = 0] = v;
  switch (fn) {
    case "min":
      return Math.min(...v);
    case "max":
      return Math.max(...v);
    case "clamp":
      return Math.min(c, Math.max(b, a));
    case "mix":
      return a + (b - a) * c;
    case "remap":
      return d + ((a - b) / (c - b)) * (e - d);
    case "abs":
      return Math.abs(a);
    case "sign":
      return a > 0 ? 1 : a < 0 ? -1 : 0;
    case "floor":
      return Math.floor(a);
    case "ceil":
      return Math.ceil(a);
    case "round":
      return Math.floor(a + 0.5);
    case "fract":
      return a - Math.floor(a);
    case "mod":
      return a - b * Math.floor(a / b);
    case "pingpong":
      return pingpong(a);
    case "sqrt":
      return Math.sqrt(a);
    case "pow":
      return a ** b;
    case "sin":
      return Math.sin(a);
    case "cos":
      return Math.cos(a);
    case "atan2":
      return Math.atan2(a, b);
    case "step":
      return b < a ? 0 : 1;
    case "smoothstep":
      return smoothstep(a, b, c);
    case "hash":
      return hash1(a);
  }
}

/** 式が使える時間。t は正規化時間、frame はフレーム番号（0 始まり）、frames はフレーム数。 */
export interface FrameTime {
  t: number;
  frame: number;
  frames: number;
  /** 立体（image.volume）の断面の高さ。断面として描くときだけ渡す。ないときは MIDDLE_Z。 */
  z?: number;
}

/** 断面ではなく、途中のノードとして描くときの z。立体の中央の高さ。 */
export const MIDDLE_Z = 0.5;

/** 式が、断面の高さ z を使うか。 */
export function usesZ(ast: ExprAst | ColorAst): boolean {
  switch (ast.op) {
    case "z":
      return true;
    case "num":
    case "t":
    case "frame":
    case "frames":
    case "local":
    case "color":
      return false;
    case "neg":
      return usesZ(ast.arg);
    case "call":
      return ast.args.some(usesZ);
    case "mix":
      return usesZ(ast.a) || usesZ(ast.b) || usesZ(ast.amount);
    case "rgb":
    case "hsl":
      return usesZ(ast.c1) || usesZ(ast.c2) || usesZ(ast.c3);
    case "darken":
    case "lighten":
    case "alpha":
    case "hue":
    case "saturate":
      return usesZ(ast.color) || usesZ(ast.amount);
    default:
      return usesZ(ast.a) || usesZ(ast.b);
  }
}

/** 式を評価する。local は、同じノードのパラメータの、そのフレームでの値を返す。 */
export function evalAst(ast: ExprAst, time: FrameTime, local: (name: string) => number): number {
  switch (ast.op) {
    case "num":
      return ast.value;
    case "t":
      return time.t;
    case "frame":
      return time.frame;
    case "frames":
      return time.frames;
    case "z":
      return time.z ?? MIDDLE_Z;
    case "local":
      return local(ast.name);
    case "neg":
      return -evalAst(ast.arg, time, local);
    case "add":
      return evalAst(ast.a, time, local) + evalAst(ast.b, time, local);
    case "sub":
      return evalAst(ast.a, time, local) - evalAst(ast.b, time, local);
    case "mul":
      return evalAst(ast.a, time, local) * evalAst(ast.b, time, local);
    case "div":
      return evalAst(ast.a, time, local) / evalAst(ast.b, time, local);
    case "call":
      return call(
        ast.fn,
        ast.args.map((arg) => evalAst(arg, time, local)),
      );
  }
}
