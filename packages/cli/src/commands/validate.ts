import { parseArgs } from "node:util";
import { registry, validateText } from "@fxgraph/core";
import { CliError } from "../errors";
import { countIssues, formatIssue, readGraphFile } from "../format";
import { ImageStore } from "../images";

/** `fxgraph validate <file> [--json]`（SPEC 10.1）。ブラウザは起動しない。 */
export function runValidate(args: string[]): number {
  const { values, positionals } = parseArgs({ args, options: { json: { type: "boolean" } }, allowPositionals: true });
  const file = positionals[0];
  if (!file || positionals.length > 1) {
    throw new CliError("E_ARGS", "validate", "グラフファイルを 1 つ指定します。", "`fxgraph validate <file> [--json]` の形で実行する。");
  }
  // 画像（image.load）は、あるかどうかと、読めるかどうかまで調べる。
  const result = validateText(readGraphFile(file), registry, { image: new ImageStore(file).info });

  if (values.json) {
    console.log(JSON.stringify({ ok: result.ok, issues: result.issues }, null, 2));
  } else {
    for (const issue of result.issues) console.log(formatIssue(issue));
    const { errors, warnings } = countIssues(result.issues);
    console.log(result.ok ? `ok ${file}（警告 ${warnings} 件）` : `ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）`);
  }
  return result.ok ? 0 : 1;
}
