// 式（SPEC 3.4）。数値を書く場所に、文字列で計算を書ける。
// `"$size * 0.3"`、`"0.85 + 0.15 * sin(t * TAU * 3)"`、`"radius * 0.75"` など。
//
// 評価は JavaScript の倍精度で行い、結果を uniform として渡す。GLSL では計算しないので、GPU による差は出ない。

/** 式の構文木。`$名前` は読み取りの時点で数値に置き換えてある（params は定数なので）。 */
export type ExprAst =
  | { op: "num"; value: number }
  /** 正規化時間 t、フレーム番号 frame、フレーム数 frames（SPEC 4 章）。 */
  | { op: "t" | "frame" | "frames" }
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
  abs: [1, 1],
  sign: [1, 1],
  floor: [1, 1],
  ceil: [1, 1],
  round: [1, 1],
  fract: [1, 1],
  mod: [2, 2],
  sqrt: [1, 1],
  pow: [2, 2],
  sin: [1, 1],
  cos: [1, 1],
  step: [2, 2],
  smoothstep: [3, 3],
} as const satisfies Record<string, readonly [number, number]>;

export type ExprFunction = keyof typeof FUNCTIONS;
export const EXPR_FUNCTIONS = Object.keys(FUNCTIONS) as ExprFunction[];

/** 引数の書き方。エラーメッセージに出す。 */
const SIGNATURES: Record<ExprFunction, string> = {
  min: "min(a, b, ...)",
  max: "max(a, b, ...)",
  clamp: "clamp(x, 下限, 上限)",
  mix: "mix(a, b, 割合)",
  abs: "abs(x)",
  sign: "sign(x)",
  floor: "floor(x)",
  ceil: "ceil(x)",
  round: "round(x)",
  fract: "fract(x)",
  mod: "mod(x, 周期)",
  sqrt: "sqrt(x)",
  pow: "pow(x, 指数)",
  sin: "sin(ラジアン)",
  cos: "cos(ラジアン)",
  step: "step(境界, x)",
  smoothstep: "smoothstep(下端, 上端, x)",
};

const CONSTANTS: Record<string, number> = { PI: Math.PI, TAU: Math.PI * 2 };
export const EXPR_CONSTANTS = Object.keys(CONSTANTS);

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
}

export type ExprParseResult = { ok: true; ast: ExprAst } | { ok: false; problems: ExprProblem[] };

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
  | { kind: "op"; text: string; pos: number }
  | { kind: "end"; pos: number };

const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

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
  ) {}

  private peek(): Token {
    return this.tokens[this.index]!;
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.kind === "op" && token.text === text;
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
        this.problems.push(value ?? { pos: -1, message: "" });
        return { op: "num", value: 0 };
      }
      case "name":
        return this.isOp("(") ? this.call(token.text, token.pos) : this.name(token.text, token.pos);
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
    const { locals } = this.scope;
    if (name === "t" || name === "frame" || name === "frames") {
      if (locals) return { op: name };
      throw new ExprError(pos, `ここでは ${name} を使えません。t、frame、frames を使えるのは、動かせるパラメータに、定数の代わりとして式を書くときだけです（tween の from や to、keys の中では使えません）。`);
    }
    if (Object.hasOwn(FUNCTIONS, name)) {
      throw new ExprError(pos, `${name} は関数です。${SIGNATURES[name as ExprFunction]} と書きます。`);
    }
    const constant = sameIgnoringCase(name, EXPR_CONSTANTS);
    if (constant) throw new ExprError(pos, `"${name}" という名前はありません。`, `"${constant}" と書く（大文字）。`);
    if (locals?.numeric.includes(name)) return { op: "local", name };
    // `$` を付け忘れた params の名前かもしれない。
    if (this.scope.isParam(name)) {
      throw new ExprError(pos, `"${name}" という名前はありません。params の値は "$" を付けて参照します。`, `"$${name}" と書く。`);
    }
    if (!locals) {
      throw new ExprError(
        pos,
        `ここでは "${name}" を使えません。同じノードのパラメータ名を使えるのは、動かせるパラメータに、定数の代わりとして式を書くときだけです。使えるのは数値、$名前、PI、TAU、関数（${EXPR_FUNCTIONS.join("、")}）です。`,
      );
    }
    if (locals.others.includes(name)) {
      throw new ExprError(pos, `"${name}" は数値のパラメータではないので、式では使えません。式で使えるのは、同じノードの number と int のパラメータです。`);
    }
    const list = `このノードで使える名前は ${["t", "frame", "frames", ...locals.numeric].join("、")} です。`;
    throw new ExprError(pos, `"${name}" という名前はありません。${list}関数は ${EXPR_FUNCTIONS.join("、")}、定数は PI、TAU です。`);
  }
}

/** 式を読む。問題があれば、見つかったものを返す（構文エラーは最初の 1 件で止まる）。 */
export function parseExpr(text: string, scope: ExprScope): ExprParseResult {
  try {
    if (text.trim() === "") throw new ExprError(0, "式が空です。");
    const parser = new Parser(tokenize(text), scope);
    const ast = parser.parse();
    if (parser.problems.length > 0) return { ok: false, problems: parser.problems.filter((problem) => problem.message !== "") };
    return { ok: true, ast };
  } catch (error) {
    if (error instanceof ExprError) return { ok: false, problems: [{ pos: error.pos, message: error.message, ...(error.hint ? { hint: error.hint } : {}) }] };
    throw error;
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

function call(fn: ExprFunction, v: readonly number[]): number {
  const [a = 0, b = 0, c = 0] = v;
  switch (fn) {
    case "min":
      return Math.min(...v);
    case "max":
      return Math.max(...v);
    case "clamp":
      return Math.min(c, Math.max(b, a));
    case "mix":
      return a + (b - a) * c;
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
    case "sqrt":
      return Math.sqrt(a);
    case "pow":
      return a ** b;
    case "sin":
      return Math.sin(a);
    case "cos":
      return Math.cos(a);
    case "step":
      return b < a ? 0 : 1;
    case "smoothstep":
      return smoothstep(a, b, c);
  }
}

/** 式が使える時間。t は正規化時間、frame はフレーム番号（0 始まり）、frames はフレーム数。 */
export interface FrameTime {
  t: number;
  frame: number;
  frames: number;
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
