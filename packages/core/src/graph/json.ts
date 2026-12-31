// JSON パーサ。JSON.parse を使わない理由は 3 つ。
//   - エラーの場所（行:列）と修正方法を日本語で出す
//   - 末尾のカンマやコメントなど、よくある間違いを名指しする
//   - キーの重複を見つける（JSON.parse は通知せずに後の値を採るので、ノードが 1 つ消える）

import type { Issue, JsonObject, JsonValue } from "./types";

export interface JsonParseResult {
  /** 構文エラーのときは undefined。 */
  value: JsonValue | undefined;
  issues: Issue[];
}

class Abort extends Error {}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

class Parser {
  private pos = 0;
  readonly issues: Issue[] = [];

  constructor(private readonly text: string) {
    if (text.charCodeAt(0) === 0xfeff) this.pos = 1;
  }

  parse(): JsonValue {
    const value = this.value("");
    this.skipSpace();
    if (this.pos < this.text.length) this.fail("JSON の後ろに余分な文字があります。");
    return value;
  }

  private where(pos: number): string {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < pos; i++) {
      if (this.text.charCodeAt(i) === 10) {
        line++;
        lineStart = i + 1;
      }
    }
    return `${line}:${pos - lineStart + 1}`;
  }

  private fail(message: string, hint?: string, pos = this.pos): never {
    this.issues.push({ severity: "error", code: "E_PARSE", path: this.where(pos), message, ...(hint ? { hint } : {}) });
    throw new Abort();
  }

  private skipSpace(): void {
    for (;;) {
      const ch = this.text[this.pos];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        this.pos++;
      } else if (ch === "/" && (this.text[this.pos + 1] === "/" || this.text[this.pos + 1] === "*")) {
        this.fail("JSON にコメントは書けません。", 'コメントを消す。意図を残すなら、ノードの "comment" に書く。');
      } else {
        return;
      }
    }
  }

  private value(path: string): JsonValue {
    this.skipSpace();
    const ch = this.text[this.pos];
    if (ch === undefined) this.fail("JSON が途中で終わっています。", "閉じていない { や [ を閉じる。");
    if (ch === "{") return this.object(path);
    if (ch === "[") return this.array(path);
    if (ch === '"') return this.string();
    if (ch === "-" || (ch >= "0" && ch <= "9")) return this.number();
    if (ch === "'") this.fail("文字列は二重引用符で囲みます。", `' を " に変える。`);
    if (ch === "." || ch === "+") this.fail("数値の書き方が違います。", "0.5 のように、符号 + を付けず、整数部から書く。");
    for (const [word, literal] of [["true", true], ["false", false], ["null", null]] as const) {
      if (this.text.startsWith(word, this.pos)) {
        this.pos += word.length;
        return literal;
      }
    }
    if (ch === "}" || ch === "]") this.fail(`値が必要な場所に "${ch}" があります。`);
    return this.fail(`"${ch}" から始まる値は JSON として読めません。`, "文字列なら二重引用符で囲む。");
  }

  private object(path: string): JsonObject {
    const result: JsonObject = {};
    this.pos++;
    this.skipSpace();
    if (this.text[this.pos] === "}") {
      this.pos++;
      return result;
    }
    // 直前のカンマの位置。末尾のカンマは、閉じ括弧ではなくカンマの場所を示す。
    let commaPos = this.pos;
    for (;;) {
      this.skipSpace();
      if (this.text[this.pos] === "}") this.fail("最後の要素の後ろにカンマがあります。", "末尾のカンマを消す。", commaPos);
      if (this.text[this.pos] !== '"') this.fail("キーは二重引用符で囲んだ文字列で書きます。");
      const keyPos = this.pos;
      const key = this.string();
      this.skipSpace();
      if (this.text[this.pos] !== ":") this.fail(`キー "${key}" の後ろに ":" が必要です。`);
      this.pos++;
      const childPath = path === "" ? key : `${path}.${key}`;
      const value = this.value(childPath);
      if (Object.hasOwn(result, key)) {
        this.issues.push({
          severity: "error",
          code: "E_PARSE",
          path: childPath,
          message: `キー "${key}" が 2 回あります（2 回目は ${this.where(keyPos)}）。後に書いた値だけが使われ、前の値は消えます。`,
          hint: "どちらかの名前を変えるか、消す。",
        });
      }
      // "__proto__" というキーでもただのプロパティとして持つ。
      Object.defineProperty(result, key, { value, writable: true, enumerable: true, configurable: true });
      this.skipSpace();
      const next = this.text[this.pos];
      if (next === ",") {
        commaPos = this.pos;
        this.pos++;
      } else if (next === "}") {
        this.pos++;
        return result;
      } else {
        this.fail('"," か "}" が必要です。', "直前の要素の後ろにカンマを追加するか、} で閉じる。");
      }
    }
  }

  private array(path: string): JsonValue[] {
    const result: JsonValue[] = [];
    this.pos++;
    this.skipSpace();
    if (this.text[this.pos] === "]") {
      this.pos++;
      return result;
    }
    let commaPos = this.pos;
    for (;;) {
      this.skipSpace();
      if (this.text[this.pos] === "]") this.fail("最後の要素の後ろにカンマがあります。", "末尾のカンマを消す。", commaPos);
      result.push(this.value(`${path}[${result.length}]`));
      this.skipSpace();
      const next = this.text[this.pos];
      if (next === ",") {
        commaPos = this.pos;
        this.pos++;
      } else if (next === "]") {
        this.pos++;
        return result;
      } else {
        this.fail('"," か "]" が必要です。', "直前の要素の後ろにカンマを追加するか、] で閉じる。");
      }
    }
  }

  private string(): string {
    const start = this.pos;
    this.pos++;
    for (;;) {
      const code = this.text.charCodeAt(this.pos);
      if (Number.isNaN(code)) this.fail("文字列が閉じていません。", '閉じる " を追加する。', start);
      if (code < 0x20) this.fail("文字列の途中に改行か制御文字があります。", '改行の前で " を閉じる。改行を含めたいなら \\n と書く。', start);
      if (code === 0x5c) {
        this.pos += 2;
      } else if (code === 0x22) {
        this.pos++;
        break;
      } else {
        this.pos++;
      }
    }
    try {
      // 範囲は確認してあるので、エスケープの展開だけ JSON.parse に任せる。
      return JSON.parse(this.text.slice(start, this.pos)) as string;
    } catch {
      return this.fail("文字列のエスケープが不正です。", '使えるのは \\" \\\\ \\/ \\b \\f \\n \\r \\t \\uXXXX。', start);
    }
  }

  private number(): number {
    NUMBER.lastIndex = this.pos;
    const match = NUMBER.exec(this.text);
    if (!match) this.fail("数値の書き方が違います。");
    this.pos += match[0].length;
    return Number(match[0]);
  }
}

/** JSON を読む。構文エラーは最初の 1 件で止まる。キーの重複は読み進めながらすべて集める。 */
export function parseJson(text: string): JsonParseResult {
  const parser = new Parser(text);
  try {
    const value = parser.parse();
    return { value, issues: parser.issues };
  } catch (error) {
    if (error instanceof Abort) return { value: undefined, issues: parser.issues };
    throw error;
  }
}
