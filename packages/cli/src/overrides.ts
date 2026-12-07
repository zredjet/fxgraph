// `--set 名前=値` の解釈。`fxgraph render`、`fxgraph new`、`fxgraph set` で共通に使う。

import type { JsonValue } from "@fxgraph/core";
import { CliError } from "./errors";

export interface Override {
  name: string;
  /** コマンドラインに書かれたままの値。表示に使う。 */
  text: string;
  value: JsonValue;
  /** enum 用にそのまま保持した生の文字列（数値・色・bool・配列に解釈できなかった識別子）。 */
  enumCandidate?: boolean;
}

const OVERRIDE_USAGE = "`--set size=0.3`、`--set 'color=#ff0000'`、`--set center=0.5,0.4` のように書く。";

/** `--set 名前=値` を読む。値は、数値、true / false、#rrggbb などの色、x,y（vec2）、gradient 配列、enum 文字列。 */
export function parseOverrides(list: readonly string[], options: { allowEnum?: boolean } = {}): Override[] {
  return list.map((item) => {
    const at = item.indexOf("=");
    const name = item.slice(0, Math.max(at, 0));
    const text = item.slice(at + 1);
    if (at <= 0 || text === "") throw new CliError("E_ARGS", "--set", `--set は「名前=値」の形で書きます（実際は ${item}）。`, OVERRIDE_USAGE);
    let value: JsonValue;
    let enumCandidate = false;
    if (text === "true" || text === "false") value = text === "true";
    else if (text.startsWith("#")) value = text;
    else if (text.startsWith("[")) {
      try {
        const parsed = JSON.parse(text) as JsonValue;
        if (!Array.isArray(parsed)) throw new Error("not array");
        value = parsed;
      } catch {
        throw new CliError("E_ARGS", "--set", `--set ${name} の値 ${text} を読めません。書けるのは、数値、true / false、#rrggbb などの色、x,y、または配列です。`, OVERRIDE_USAGE);
      }
    } else {
      const numbers = text.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
      if (numbers.length > 2 || numbers.some((number) => !Number.isFinite(number))) {
        if (options.allowEnum && /^[a-zA-Z0-9_-]+$/.test(text)) {
          value = text;
          enumCandidate = true;
        } else {
          throw new CliError("E_ARGS", "--set", `--set ${name} の値 ${text} を読めません。書けるのは、数値、true / false、#rrggbb などの色、x,y です。`, OVERRIDE_USAGE);
        }
      } else {
        value = numbers.length === 1 ? numbers[0]! : numbers;
      }
    }
    return { name, text, value, ...(enumCandidate ? { enumCandidate: true } : {}) };
  });
}

export function rejectUnparsedEnum(name: string, text: string): never {
  throw new CliError("E_ARGS", "--set", `--set ${name} の値 ${text} を読めません。書けるのは、数値、true / false、#rrggbb などの色、x,y です。`, OVERRIDE_USAGE);
}
