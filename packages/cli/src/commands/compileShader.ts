// `fxgraph compile-shader <file.fx.json> [--target glsl|godot|unity|wgsl|pixi] [--out <file>] [--verify] [--threshold <%>] [--json]`（Wave 18 / Wave 22）。
// ステートレスなノードグラフを、フレーム焼き付け不要のリアルタイムネイティブシェーダへ直接トランスパイルし、
// `--verify` 指定時はヘッドレス Chromium で実描画・ピクセル照合や WGSL 構造／WebGPU コンパイル検証を行う。

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  SHADER_TARGETS,
  exportGraphShader,
  registry,
  suggest,
  validateText,
  validateWgslStructure,
  type CompiledGraph,
  type EncodedImage,
  type ShaderExportResult,
  type ShaderTarget,
} from "@fxgraph/core";
import { RenderSession } from "../browser";
import { CliError } from "../errors";
import { countIssues, formatIssue, readGraphFile } from "../format";
import { ImageStore } from "../images";

const USAGE =
  "`fxgraph compile-shader <file.fx.json> [--target glsl|godot|unity|wgsl|pixi] [--out <file>] [--verify] [--threshold <0-100>] [--json]` の形で実行する。";

function parseTarget(raw: string | undefined): ShaderTarget {
  if (!raw) return "godot";
  const hit = SHADER_TARGETS.find((t) => t === raw);
  if (hit) return hit;
  const near = suggest(raw, SHADER_TARGETS);
  throw new CliError(
    "E_ARGS",
    "--target",
    `--target に "${raw}" はありません。使えるのは ${SHADER_TARGETS.join("、")} です。`,
    near ? `--target ${near} と書く。` : `--target ${SHADER_TARGETS.join(" / ")} のいずれかを書く。`,
  );
}

export function defaultShaderExtension(target: ShaderTarget): string {
  if (target === "godot") return ".gdshader";
  if (target === "unity") return ".shader";
  if (target === "wgsl") return ".wgsl";
  if (target === "pixi") return ".pixi.frag";
  return ".frag";
}

function safeIdent(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, "_");
}

function pickSampleFrames(total: number): number[] {
  if (total <= 6) return Array.from({ length: total }, (_, i) => i);
  const set = new Set<number>([0, total - 1]);
  const count = 6;
  for (let i = 0; i < count; i++) {
    set.add(Math.round((i * (total - 1)) / (count - 1)));
  }
  return [...set].sort((a, b) => a - b);
}

export interface ShaderVerifyReport {
  readonly mode: "pixel" | "wgsl" | "static";
  readonly passed: boolean;
  readonly compiled: boolean;
  readonly compilation: "passed" | "failed" | "unavailable";
  readonly gpuChecked: boolean;
  readonly compileLog?: string;
  readonly sampleFrames?: readonly number[];
  readonly maxChannelDiff?: number;
  readonly meanAbsDiff?: number;
  readonly mismatchPercent?: number;
  readonly thresholdPercent?: number;
  readonly approximated?: boolean;
  readonly uniformsChecked?: number;
  readonly errors: readonly string[];
}

function verifyStaticTarget(target: "godot" | "unity", exported: ShaderExportResult): ShaderVerifyReport {
  const errors: string[] = [];
  const code = exported.code;
  if (target === "godot" && !code.includes("shader_type canvas_item;")) {
    errors.push("Godot 4 の `shader_type canvas_item;` 宣言がありません。");
  }
  if (target === "unity" && !code.includes("HLSLPROGRAM")) {
    errors.push("Unity URP の `HLSLPROGRAM` ブロックがありません。");
  }
  let braces = 0;
  for (const ch of code) {
    if (ch === "{") braces++;
    else if (ch === "}") braces--;
    if (braces < 0) {
      errors.push("波括弧の対応が崩れています。");
      break;
    }
  }
  if (braces > 0) errors.push(`閉じられていない波括弧が ${braces} 個残っています。`);
  for (const u of exported.uniforms) {
    if (!code.includes(u.name)) errors.push(`uniform "${u.name}" が生成コードに見つかりません。`);
  }
  return {
    mode: "static",
    passed: errors.length === 0,
    compiled: false,
    compilation: "unavailable",
    gpuChecked: false,
    uniformsChecked: exported.uniforms.length,
    errors,
  };
}

function collectShaderTextures(graph: CompiledGraph, encodedImages: Record<string, EncodedImage>): Record<string, EncodedImage> {
  const textures: Record<string, EncodedImage> = {};
  for (const id of graph.order) {
    const node = graph.nodes[id]!;
    if (node.disabled) continue;
    if (node.type !== "image.load" && node.type !== "image.atlas") continue;
    const expr = node.params.path;
    if (expr?.kind === "file") {
      const img = encodedImages[expr.file.path];
      if (img) textures[`u_tex_${safeIdent(id)}`] = img;
    }
  }
  return textures;
}

async function runVerification(
  exported: ShaderExportResult,
  graph: CompiledGraph,
  rawGraphJson: import("@fxgraph/core").JsonValue,
  images: ImageStore,
  thresholdPercent: number,
): Promise<ShaderVerifyReport> {
  const target = exported.target;
  if (target === "godot" || target === "unity") {
    return verifyStaticTarget(target, exported);
  }

  const encodedImages = images.encoded();
  if (target === "wgsl") {
    const structure = validateWgslStructure(exported.code, exported.uniforms);
    const errors = [...structure.errors];
    let compiled = false;
    let compilation: "passed" | "failed" | "unavailable" = "unavailable";
    let gpuChecked = false;
    let compileLog = "";
    const session = await RenderSession.launch();
    try {
      const res = await session.verifyShader({
        target: "wgsl",
        code: exported.code,
        width: graph.canvas.width,
        height: graph.canvas.height,
        frames: graph.canvas.frames,
        fps: graph.canvas.fps,
        loop: graph.canvas.loop,
        sampleFrames: [0],
        uniforms: exported.uniforms.map((u) => ({ name: u.name, type: u.type, value: u.defaultValue })),
      });
      gpuChecked = res.gpuChecked === true;
      compileLog = res.compileLog ?? "";
      if (gpuChecked) {
        compiled = res.compiled;
        compilation = res.compiled ? "passed" : "failed";
        if (!res.compiled) {
          errors.push(`WebGPU コンパイルエラー: ${res.compileLog}`);
        }
      }
    } finally {
      await session.close();
    }
    return {
      mode: "wgsl",
      passed: structure.ok && (gpuChecked ? compiled : true),
      compiled,
      compilation,
      gpuChecked,
      ...(compileLog ? { compileLog } : {}),
      uniformsChecked: structure.uniformsChecked,
      errors,
    };
  }

  // glsl / pixi: ヘッドレス Chromium で fxgraph render 出力と実描画ピクセルをフレーム比較
  const sampleFrames = pickSampleFrames(graph.canvas.frames);
  const textures = collectShaderTextures(graph, encodedImages);
  const approximated = exported.warnings.some((w) => w.includes("単一パス近似"));
  const session = await RenderSession.launch();
  try {
    await session.open(rawGraphJson, { images: encodedImages });
    const refFrames: Uint8Array[] = [];
    for (const f of sampleFrames) {
      refFrames.push(await session.renderFrame(f));
    }
    const shaderRes = await session.verifyShader({
      target,
      code: exported.code,
      width: graph.canvas.width,
      height: graph.canvas.height,
      frames: graph.canvas.frames,
      fps: graph.canvas.fps,
      loop: graph.canvas.loop,
      sampleFrames,
      uniforms: exported.uniforms.map((u) => ({ name: u.name, type: u.type, value: u.defaultValue })),
      ...(Object.keys(textures).length > 0 ? { textures } : {}),
    });
    if (!shaderRes.compiled || !shaderRes.renderedFrames) {
      return {
        mode: "pixel",
        passed: false,
        compiled: false,
        compilation: "failed",
        gpuChecked: true,
        compileLog: shaderRes.compileLog,
        sampleFrames,
        approximated,
        errors: [`シェーダのコンパイルに失敗しました: ${shaderRes.compileLog}`],
      };
    }

    const expectedBytes = graph.canvas.width * graph.canvas.height * 4;
    if (shaderRes.renderedFrames.length !== sampleFrames.length) {
      return {
        mode: "pixel",
        passed: false,
        compiled: true,
        compilation: "passed",
        gpuChecked: true,
        sampleFrames,
        approximated,
        errors: [`描画フレーム数が一致しません（期待 ${sampleFrames.length}、実際 ${shaderRes.renderedFrames.length}）。`],
      };
    }

    let maxChannelDiff = 0;
    let absSum = 0;
    let badPixels = 0;
    let totalPixels = 0;
    let totalChannels = 0;
    const pixelTol = 2; // 8bit 量子化・丸め誤差 ±2/255 以内を一致扱い

    for (let i = 0; i < sampleFrames.length; i++) {
      const ref = refFrames[i]!;
      const got = new Uint8Array(Buffer.from(shaderRes.renderedFrames[i]!, "base64"));
      if (ref.length !== expectedBytes || got.length !== expectedBytes) {
        return {
          mode: "pixel",
          passed: false,
          compiled: true,
          compilation: "passed",
          gpuChecked: true,
          sampleFrames,
          approximated,
          errors: [`フレーム ${sampleFrames[i]} のバイト長が不正です（期待 ${expectedBytes}、参照 ${ref.length}、検証 ${got.length}）。`],
        };
      }
      for (let p = 0; p < expectedBytes; p += 4) {
        totalPixels++;
        let pixMax = 0;
        for (let c = 0; c < 4; c++) {
          const d = Math.abs(ref[p + c]! - got[p + c]!);
          if (d > pixMax) pixMax = d;
          if (d > maxChannelDiff) maxChannelDiff = d;
          absSum += d;
          totalChannels++;
        }
        if (pixMax > pixelTol) badPixels++;
      }
    }

    const meanAbsDiff = totalChannels > 0 ? Number((absSum / totalChannels).toFixed(4)) : 0;
    const mismatchPercent = totalPixels > 0 ? Number(((badPixels / totalPixels) * 100).toFixed(4)) : 0;
    // 丸め前の厳密比率で判定し、--threshold 0 で 1 ピクセルの差分も見逃さない。
    const passed = totalPixels > 0 && badPixels * 100 <= thresholdPercent * totalPixels;
    const errors = passed
      ? []
      : [
          `レンダラ出力とのピクセル不一致率 ${mismatchPercent}%（${badPixels}/${totalPixels} px）が許容値 ${thresholdPercent}% を超えました（最大チャネル差 ${maxChannelDiff}/255）${approximated ? "。単一パス近似ノードが含まれています。" : "。"}`,
        ];

    return {
      mode: "pixel",
      passed,
      compiled: true,
      compilation: "passed",
      gpuChecked: true,
      sampleFrames,
      maxChannelDiff,
      meanAbsDiff,
      mismatchPercent,
      thresholdPercent,
      approximated,
      uniformsChecked: exported.uniforms.length,
      errors,
    };
  } finally {
    await session.close();
  }
}

export async function runCompileShader(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      target: { type: "string" },
      out: { type: "string" },
      verify: { type: "boolean" },
      threshold: { type: "string" },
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
  const wantVerify = values.verify === true;
  const threshold = values.threshold !== undefined ? Number(values.threshold) : 1.0;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw new CliError("E_ARGS", "--threshold", `--threshold は 0〜100 の数値（%）です（実際は ${values.threshold}）。`);
  }

  const text = readGraphFile(file);
  const images = new ImageStore(file);
  const result = validateText(text, registry, { image: images.info });
  const { errors } = countIssues(result.issues);
  if (errors > 0 || !result.graph || result.json === undefined) {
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

  const verify = wantVerify ? await runVerification(exported, result.graph, result.json, images, threshold) : undefined;
  const ok = verify ? verify.passed : true;

  if (values.out && ok) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, exported.code, "utf8");
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok,
          file,
          target,
          out: values.out && ok ? values.out : null,
          fusedNodes: exported.fusedNodes,
          uniforms: exported.uniforms,
          warnings: exported.warnings,
          bytes: Buffer.byteLength(exported.code, "utf8"),
          ...(verify ? { verify } : {}),
          ...(values.out ? {} : { code: exported.code }),
        },
        null,
        2,
      ),
    );
    return ok ? 0 : 1;
  }

  if (values.out && ok) {
    console.log(`シェーダを書き出しました: ${values.out}（${target}・${exported.fusedNodes} ノード展開・uniform ${exported.uniforms.length} 件）`);
    for (const w of exported.warnings) console.error(`警告: ${w}`);
  } else if (!values.out && (!verify || ok)) {
    process.stdout.write(exported.code);
    for (const w of exported.warnings) console.error(`// 警告 (${name}${defaultShaderExtension(target)}): ${w}`);
  }

  if (verify) {
    if (verify.mode === "pixel") {
      const status = verify.passed ? "OK" : "NG";
      const line = `verify [${status}] (${target} 実描画照合・${verify.sampleFrames?.length ?? 0} フレーム): 不一致率 ${verify.mismatchPercent ?? 0}%（許容 ${verify.thresholdPercent ?? threshold}%）・最大差 ${verify.maxChannelDiff ?? 0}/255・平均差 ${verify.meanAbsDiff ?? 0}`;
      if (values.out || !verify.passed) console.log(line);
      else console.error(`// ${line}`);
    } else if (verify.mode === "wgsl") {
      const status = verify.passed ? "OK" : "NG";
      const gpuTag = verify.gpuChecked ? "WebGPU 実コンパイル＋構文検査" : "WGSL 構文・uniform 整合検査（WebGPU 非対応環境）";
      const line = `verify [${status}] (wgsl・${gpuTag}・uniform ${verify.uniformsChecked ?? 0} 件)`;
      if (values.out || !verify.passed) console.log(line);
      else console.error(`// ${line}`);
    } else {
      const status = verify.passed ? "OK" : "NG";
      const line = `verify [${status}] (${target} 静的構文・uniform 整合検査・uniform ${verify.uniformsChecked ?? 0} 件)`;
      if (values.out || !verify.passed) console.log(line);
      else console.error(`// ${line}`);
    }
    for (const e of verify.errors) {
      console.error(
        formatIssue({
          severity: "error",
          code: "E_SHADER_VERIFY",
          path: file,
          message: e,
          hint: "単一パス近似ノードがある場合は `--threshold` を緩めるか、スプライトシート書き出しを検討してください。",
        }),
      );
    }
  }

  return ok ? 0 : 1;
}
