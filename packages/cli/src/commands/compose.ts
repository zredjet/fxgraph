// `fxgraph compose <a.fx.json> <b.fx.json>... --out <merged.fx.json> [--mode screen|add|normal|...] [--delay 0,2,4] [--json]`（Wave 14）。
// 複数の既存グラフ（プリセット・部品・個別エフェクト）を 1 本の統合 `.fx.json` グラフへ安全に合成する。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { registry } from "@fxgraph/core";
import { composeGraphs, type ComposeOptions } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { readGraphFile } from "../format";
import { graphName } from "./render";

const USAGE =
  "`fxgraph compose <a.fx.json> <b.fx.json>... --out <merged.fx.json> [--mode screen|add|normal|multiply|overlay|lighten] [--delay 0,2,4] [--json]` の形で実行する。";

const VALID_MODES = ["normal", "add", "screen", "multiply", "subtract", "overlay", "darken", "lighten"] as const;
type BlendMode = (typeof VALID_MODES)[number];

export async function runCompose(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      mode: { type: "string" },
      delay: { type: "string" },
      description: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length < 2) {
    throw new CliError("E_ARGS", "compose", "統合するグラフファイルを 2 つ以上指定してください。", USAGE);
  }
  const outPath = values.out;
  if (!outPath) {
    throw new CliError("E_ARGS", "--out", "出力先のグラフファイルを --out <file> で指定してください。", USAGE);
  }

  const modeRaw = values.mode ?? "screen";
  const mode = VALID_MODES.find((m) => m === modeRaw) as BlendMode | undefined;
  if (!mode) {
    throw new CliError("E_ARGS", "--mode", `--mode に "${modeRaw}" は使えません。使えるのは ${VALID_MODES.join("、")} です。`);
  }

  let delays: number[] = positionals.map(() => 0);
  if (values.delay !== undefined) {
    const parts = values.delay.split(",").map((s) => s.trim());
    if (parts.length !== positionals.length) {
      throw new CliError(
        "E_ARGS",
        "--delay",
        `--delay の個数（${parts.length}）が入力グラフ数（${positionals.length}）と一致しません。`,
        `例: --delay ${positionals.map((_, i) => i * 2).join(",")}`,
      );
    }
    delays = parts.map((p) => {
      const n = Number(p);
      if (!Number.isInteger(n) || n < 0) {
        throw new CliError("E_ARGS", "--delay", `--delay の各値は 0 以上の整数です（実際は ${p}）。`);
      }
      return n;
    });
  }

  const sources = positionals.map((file, idx) => ({
    name: graphName(file),
    text: readGraphFile(file),
    delay: delays[idx]!,
  }));

  const opts: ComposeOptions = {
    mode,
    ...(values.description ? { description: values.description } : {}),
  };

  let result;
  try {
    result = composeGraphs(sources, registry, opts);
  } catch (error) {
    throw new CliError("E_STRUCTURE", "compose", error instanceof Error ? error.message : String(error));
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, result.text, "utf8");

  if (values.json === true) {
    process.stdout.write(
      `${JSON.stringify({ version: 1, out: outPath, inputs: positionals, mode, delays, nodeCount: result.nodeCount, paramCount: result.paramCount, frames: result.frames, groups: result.groups }, null, 2)}\n`,
    );
  } else {
    console.log(
      `composed ${positionals.length} 個のグラフ → ${outPath}（${result.nodeCount} ノード・${result.paramCount} params・${result.frames} フレーム・合成 ${mode}・グループ ${result.groups.join(", ")}）`,
    );
  }
  return 0;
}
