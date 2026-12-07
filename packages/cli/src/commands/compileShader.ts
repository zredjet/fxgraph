// `fxgraph compile-shader <file.fx.json> [--target glsl|godot|unity] [--out <file>] [--json]`（Wave 18）。
// ステートレスなノードグラフを、フレーム焼き付け不要のリアルタイムネイティブシェーダへ直接トランスパイルする。

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { SHADER_TARGETS, exportGraphShader, registry, suggest, validateText, type ShaderTarget } from "@fxgraph/core";
import { CliError } from "../errors";
import { countIssues, formatIssue, readGraphFile } from "../format";
import { ImageStore } from "../images";

const USAGE = "`fxgraph compile-shader <file.fx.json> [--target glsl|godot|unity] [--out <file>] [--json]` の形で実行する。";

function parseTarget(raw: string | undefined): ShaderTarget {
  if (!raw) return "godot";
  const hit = SHADER_TARGETS.find((t) => t === raw);
  if (hit) return hit;
  const near = suggest(raw, SHADER_TARGETS);
  throw new CliError(
    "E_ARGS",
    "--target",
    `--target に "${raw}" はありません。使えるのは ${SHADER_TARGETS.join("、")} です。`,
    near ? `--target ${near} と書く。` : "--target godot、--target glsl、または --target unity と書く。",
  );
}

function defaultExtension(target: ShaderTarget): string {
  if (target === "godot") return ".gdshader";
  if (target === "unity") return ".shader";
  return ".frag";
}

export async function runCompileShader(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      target: { type: "string" },
      out: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "compile-shader", "グラフファイルを 1 つ指定してください。", USAGE);
  }
  const file = positionals[0]!;
  const target = parseTarget(values.target);
  const asJson = values.json === true;

  const text = readGraphFile(file);
  const images = new ImageStore(file);
  const result = validateText(text, registry, { image: images.info });
  const { errors } = countIssues(result.issues);
  if (errors > 0 || !result.graph) {
    for (const issue of result.issues) console.error(formatIssue(issue));
    return 1;
  }

  const name = basename(file).replace(/\.fx\.json$/i, "").replace(/\.json$/i, "");
  const exported = exportGraphShader(result.graph, registry, target, { name, rawGraph: result.json });
  if (!exported.ok) {
    if (asJson) {
      console.log(JSON.stringify({ ok: false, file, target, error: exported.message, unsupportedNodes: exported.unsupportedNodes }, null, 2));
      return 1;
    }
    throw new CliError(
      "E_SHADER_EXPORT",
      file,
      exported.message,
      exported.unsupportedNodes.map((u) => `${u.id} (${u.type}): ${u.reason}`).join(" / "),
    );
  }

  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, exported.code, "utf8");
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          file,
          target,
          out: values.out ?? null,
          fusedNodes: exported.fusedNodes,
          uniforms: exported.uniforms,
          warnings: exported.warnings,
          bytes: Buffer.byteLength(exported.code, "utf8"),
          ...(values.out ? {} : { code: exported.code }),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (values.out) {
    console.log(`シェーダを書き出しました: ${values.out}（${target}・${exported.fusedNodes} ノード展開・uniform ${exported.uniforms.length} 件）`);
    for (const w of exported.warnings) console.error(`警告: ${w}`);
  } else {
    process.stdout.write(exported.code);
    for (const w of exported.warnings) console.error(`// 警告 (${name}${defaultExtension(target)}): ${w}`);
  }
  return 0;
}
