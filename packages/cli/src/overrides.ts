// `--set 名前=値` の解釈。`fxgraph render` と `fxgraph new` で共通に使う。

import type { JsonValue } from "@fxgraph/core";
import { CliError } from "./errors";

export interface Override {
  name: string;
  /** コマンドラインに書かれたままの値。表示に使う。 */
  text: string;
  value: JsonValue;
}

/** `--set 名前=値` を読む。値は、数値、true / false、#rrggbb などの色、x,y（vec2）。 */
export function parseOverrides(list: readonly string[]): Override[] {
  return list.map((item) => {
    const at = item.indexOf("=");
    const name = item.slice(0, Math.max(at, 0));
    const text = item.slice(at + 1);
    const usage = "`--set size=0.3`、`--set 'color=#ff0000'`、`--set center=0.5,0.4` のように書く。";
    if (at <= 0 || text === "") throw new CliError("E_ARGS", "--set", `--set は「名前=値」の形で書きます（実際は ${item}）。`, usage);
    let value: JsonValue;
    if (text === "true" || text === "false") value = text === "true";
    else if (text.startsWith("#")) value = text;
    else {
      const numbers = text.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
      if (numbers.length > 2 || numbers.some((number) => !Number.isFinite(number))) {
        throw new CliError("E_ARGS", "--set", `--set ${name} の値 ${text} を読めません。書けるのは、数値、true / false、#rrggbb などの色、x,y です。`, usage);
      }
      value = numbers.length === 1 ? numbers[0]! : numbers;
    }
    return { name, text, value };
  });
}
