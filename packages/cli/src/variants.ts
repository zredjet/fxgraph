// `--variant <名前>:<k>=<v>,...` の解釈（Wave 10）。`fxgraph render` と `fxgraph pack` で共通に使う。

import { CliError } from "./errors";
import { parseOverrides, type Override } from "./overrides";

export interface VariantSpec {
  /** 出力名に付けるバリアント名（例: "fire", "ice" -> "<graph>-fire"）。 */
  name: string;
  /** このバリアントで差し替える params の一覧。 */
  overrides: readonly Override[];
  /** コマンドライン表記（ログ表示用）。 */
  raw: string;
}

const USAGE = "`--variant fire:color=#ff6020,size=0.3 --variant ice:color=#40c8ff,seed=2` のように書く。";

/**
 * `--variant <名前>:<k>=<v>,...` の一覧を読む。
 * vec2 の値に含まれるカンマ（例: `center=0.5,0.4`）を壊さないよう、直後に `名前=` が続くカンマだけで区切る。
 */
export function parseVariants(list: readonly string[]): VariantSpec[] {
  const seen = new Set<string>();
  return list.map((item) => {
    const colon = item.indexOf(":");
    if (colon <= 0) {
      throw new CliError("E_ARGS", "--variant", `--variant は「名前:パラメータ=値,...」の形で書きます（実際は "${item}"）。`, USAGE);
    }
    const name = item.slice(0, colon).trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new CliError("E_ARGS", "--variant", `バリアント名 "${name}" は英数字・ハイフン・アンダースコアだけで書きます。`, USAGE);
    }
    if (seen.has(name)) {
      throw new CliError("E_ARGS", "--variant", `バリアント名 "${name}" が重複しています。`, "別のバリアント名を付ける。");
    }
    seen.add(name);

    const body = item.slice(colon + 1).trim();
    if (body === "") {
      return { name, overrides: [], raw: item };
    }
    const parts = body.split(/,(?=[a-zA-Z_][a-zA-Z0-9_]*=)/).map((part) => part.trim());
    let overrides: Override[];
    try {
      overrides = parseOverrides(parts, { allowEnum: true });
    } catch (error) {
      if (error instanceof CliError) {
        throw new CliError("E_ARGS", "--variant", `--variant ${name} の指定が正しくありません: ${error.message}`, USAGE);
      }
      throw error;
    }
    return { name, overrides, raw: item };
  });
}
