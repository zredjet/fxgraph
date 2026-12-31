// `fxgraph init [dir] [--target godot|unity|phaser|pixi|web-ui] [--name <名前>] [--force] [--json]`（Wave 22）。
// ターゲット別の fxgraph.config.json・推奨ディレクトリ・予算設定・サンプルグラフ・CI テンプレートを安全に生成する。
// 既存ファイルは `--force` なしでは絶対に上書きしない。

import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { registry, suggest, validateText } from "@fxgraph/core";
import { CliError } from "../errors";
import { findGodotProject } from "../export";
import { formatGraph, formatIssue } from "../format";

export const INIT_TARGETS = ["godot", "unity", "phaser", "pixi", "web-ui"] as const;
export type InitTarget = (typeof INIT_TARGETS)[number];

const USAGE = "`fxgraph init [dir] [--target godot|unity|phaser|pixi|web-ui] [--name <プロジェクト名>] [--force] [--json]` の形で実行する。";

function parseInitTarget(raw: string | undefined): InitTarget {
  if (!raw) return "web-ui";
  const hit = INIT_TARGETS.find((t) => t === raw);
  if (hit) return hit;
  const near = suggest(raw, INIT_TARGETS);
  throw new CliError(
    "E_ARGS",
    "--target",
    `--target に "${raw}" はありません。使えるのは ${INIT_TARGETS.join("、")} です。`,
    near ? `--target ${near} と書く。` : `--target ${INIT_TARGETS.join(" / ")} のいずれかを書く。`,
  );
}

interface ScaffoldFile {
  readonly relPath: string;
  readonly content: string;
  readonly kind: "config" | "graph" | "ci" | "engine";
  /** ユーザーが所有する既存エンジン設定ファイル（project.godot 等）は --force 指定時でも絶対に上書きしない。 */
  readonly neverOverwrite?: boolean;
}

function makeStarterUiBorderGraph(): Record<string, unknown> {
  return {
    version: 1,
    description: "初期サンプル。UI・カード枠を周回する 2 条の光トレース（shape.border・canvas.refSize 対応）。ここから書き換える",
    canvas: { size: [128, 128], refSize: [128, 128], frames: 16, fps: 20, loop: true },
    params: {
      primaryColor: { type: "color", value: "#6ee7ff", label: "主光の色" },
      accentColor: { type: "color", value: "#a78bfa", label: "余韻の色" },
      thickness: { type: "number", value: 3.5, min: 1, max: 10, label: "太さ" },
      traceLength: { type: "number", value: 0.34, min: 0.1, max: 0.6, label: "光の長さ" },
    },
    nodes: {
      baseBorder: { type: "shape.border", width: 0.72, height: 0.72, cornerRadiusPx: 14, thicknessPx: 1.8, softnessPx: 1.2, traceLength: 1 },
      baseColor: { type: "color.fill", in: "baseBorder", color: "$accentColor" },
      baseDim: { type: "color.opacity", in: "baseColor", opacity: 0.38 },
      trace: {
        type: "shape.border",
        width: 0.72,
        height: 0.72,
        cornerRadiusPx: 14,
        thicknessPx: "$thickness",
        softnessPx: 1.6,
        traceStart: "t",
        traceLength: "$traceLength",
        copies: 2,
        taper: 0.7,
        taperSide: "start",
        headFade: 0.08,
        tailFade: 0.5,
      },
      traceColor: {
        type: "color.ramp",
        in: "trace",
        stops: [
          [0, "#00000000"],
          [0.45, "$accentColor"],
          [0.82, "$primaryColor"],
          [1, "#ffffff"],
        ],
      },
      glow: { type: "filter.glow", in: "traceColor", radiusPx: 8, strength: 1.25, threshold: 0.15 },
      merged: { type: "composite.layers", in1: "baseDim", in2: "glow", mode: "add" },
      out: { type: "output.spritesheet", in: "merged", columns: 4, additive: true },
    },
  };
}

function makeStarterBurstGraph(): Record<string, unknown> {
  return {
    version: 1,
    description: "初期サンプル。光の核がはじけ、衝撃波リングが広がって消える（ステートレスでシェーダ出力にも対応）。ここから書き換える",
    canvas: { size: [128, 128], frames: 16, fps: 24, loop: false },
    params: {
      color: { type: "color", value: "#ffb347", label: "主色" },
      size: { type: "number", value: 0.34, min: 0.15, max: 0.42, label: "大きさ" },
      glow: { type: "number", value: 1.0, min: 0, max: 2.5, label: "発光" },
    },
    nodes: {
      core: { type: "shape.circle", radius: { from: "$size * 0.2", to: "$size * 0.72", ease: "outExpo" }, softness: "radius" },
      coreFade: { type: "color.opacity", in: "core", opacity: { from: 1, to: 0, end: 0.6 } },
      ring: { type: "shape.ring", radius: { from: "$size * 0.28", to: "$size", ease: "outCubic" }, width: { from: "$size * 0.26", to: "$size * 0.03" }, softness: 0.014 },
      ringFade: { type: "color.opacity", in: "ring", opacity: { from: 1, to: 0, start: 0.4, end: 1 } },
      shape: { type: "composite.layers", in1: "ringFade", in2: "coreFade", mode: "add" },
      tint: { type: "color.ramp", in: "shape", stops: [[0, "#00000000"], [0.5, "$color"], [1, "#ffffff"]] },
      aura: { type: "filter.glow", in: "tint", radiusPx: 5, strength: "$glow", color: "$color", mode: "behind" },
      out: { type: "output.spritesheet", in: "aura", columns: 4 },
    },
  };
}

function buildConfigForTarget(target: InitTarget): Record<string, unknown> {
  switch (target) {
    case "godot":
      return {
        version: 1,
        cacheDir: ".fxgraph-cache",
        jobs: 2,
        budget: { maxTextureSize: 2048, maxFileKb: 512, maxVramMb: 16, maxFrames: 64 },
        targets: [
          {
            name: "vfx-atlas",
            kind: "pack",
            inputs: ["effects"],
            out: "assets/vfx",
            format: "godot",
            atlas: "vfx",
            trim: true,
            dedupe: true,
            extrude: 1,
            maxSize: 2048,
            manifest: "assets/vfx/manifest.json",
            codegen: "gd",
            runtime: true,
          },
          {
            name: "vfx-shaders",
            kind: "shader",
            shaderTarget: "godot",
            inputs: ["effects"],
            out: "assets/shaders",
            manifest: "assets/shaders/manifest.json",
          },
        ],
      };
    case "unity":
      return {
        version: 1,
        cacheDir: ".fxgraph-cache",
        jobs: 2,
        budget: { maxTextureSize: 2048, maxFileKb: 512, maxVramMb: 16, maxFrames: 64 },
        targets: [
          {
            name: "vfx-atlas",
            kind: "pack",
            inputs: ["effects"],
            out: "Assets/VFX/Generated",
            format: "unity",
            atlas: "vfx",
            trim: true,
            dedupe: true,
            extrude: 1,
            pot: true,
            maxSize: 2048,
            manifest: "Assets/VFX/Generated/manifest.json",
            codegen: "cs",
            runtime: true,
          },
          {
            name: "vfx-shaders",
            kind: "shader",
            shaderTarget: "unity",
            inputs: ["effects"],
            out: "Assets/VFX/Shaders",
            manifest: "Assets/VFX/Shaders/manifest.json",
          },
        ],
      };
    case "phaser":
      return {
        version: 1,
        cacheDir: ".fxgraph-cache",
        jobs: 2,
        budget: { maxTextureSize: 2048, maxFileKb: 384, maxVramMb: 12, maxFrames: 48 },
        targets: [
          {
            name: "vfx-atlas",
            kind: "pack",
            inputs: ["effects"],
            out: "public/assets/vfx",
            format: "texturepacker",
            atlas: "vfx",
            trim: true,
            dedupe: true,
            webp: true,
            webpQuality: 85,
            maxSize: 2048,
            manifest: "public/assets/vfx/manifest.json",
            codegen: "ts",
            codegenOut: "src/vfx/catalog.ts",
            runtime: true,
          },
          {
            name: "vfx-shaders",
            kind: "shader",
            shaderTarget: "glsl",
            inputs: ["effects"],
            out: "src/vfx/shaders",
            manifest: "src/vfx/shaders/manifest.json",
          },
        ],
      };
    case "pixi":
      return {
        version: 1,
        cacheDir: ".fxgraph-cache",
        jobs: 2,
        budget: { maxTextureSize: 2048, maxFileKb: 384, maxVramMb: 12, maxFrames: 48 },
        targets: [
          {
            name: "vfx-atlas",
            kind: "pack",
            inputs: ["effects"],
            out: "public/assets/vfx",
            format: "texturepacker",
            atlas: "vfx",
            trim: true,
            dedupe: true,
            webp: true,
            webpQuality: 85,
            scales: [1, 2],
            maxSize: 2048,
            manifest: "public/assets/vfx/manifest.json",
            codegen: "ts",
            codegenOut: "src/vfx/catalog.ts",
            runtime: true,
          },
          {
            name: "vfx-filters",
            kind: "shader",
            shaderTargets: ["pixi", "wgsl"],
            inputs: ["effects"],
            out: "src/vfx/shaders",
            manifest: "src/vfx/shaders/manifest.json",
          },
        ],
      };
    case "web-ui":
      return {
        version: 1,
        cacheDir: ".fxgraph-cache",
        jobs: 2,
        budget: { maxTextureSize: 2048, maxFileKb: 256, maxVramMb: 8, maxFrames: 32 },
        targets: [
          {
            name: "ui-effects",
            kind: "export",
            inputs: ["effects"],
            out: "public/fx",
            format: "sheet",
            trim: true,
            dedupe: true,
            webp: true,
            webpQuality: 85,
            webpMode: "near-lossless",
            scales: [1, 2],
            manifest: "public/fx/manifest.json",
            codegen: "ts",
            codegenOut: "src/fx/catalog.ts",
          },
          {
            name: "ui-shaders",
            kind: "shader",
            shaderTargets: ["glsl", "wgsl"],
            inputs: ["effects"],
            out: "src/fx/shaders",
            manifest: "src/fx/shaders/manifest.json",
          },
        ],
      };
  }
}

function buildCiTemplate(target: InitTarget): string {
  return `name: fxgraph VFX CI (${target})

on:
  push:
    paths:
      - "effects/**/*.fx.json"
      - "fxgraph.config.json"
  pull_request:
    paths:
      - "effects/**/*.fx.json"
      - "fxgraph.config.json"

jobs:
  verify-vfx:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Install dependencies & Chromium
        run: |
          npm ci
          npx playwright install --only-shell chromium
      - name: Lint & Validate VFX graphs
        run: npx fxgraph lint effects --strict
      - name: Build VFX assets & check budgets
        run: npx fxgraph build fxgraph.config.json --strict
`;
}

function scaffoldDirectories(target: InitTarget): readonly string[] {
  switch (target) {
    case "godot":
      return ["effects", "assets/vfx", "assets/shaders", ".github/workflows"];
    case "unity":
      return ["effects", "Assets/VFX/Generated", "Assets/VFX/Shaders", ".github/workflows"];
    case "phaser":
    case "pixi":
      return ["effects", "public/assets/vfx", "src/vfx/shaders", ".github/workflows"];
    case "web-ui":
      return ["effects", "public/fx", "src/fx/shaders", ".github/workflows"];
  }
}

function sanitizeGodotProjectName(name: string): string {
  return name.replace(/[\r\n\\"]/g, " ").trim() || "fxgraph-project";
}

function buildScaffoldFiles(target: InitTarget, projectName: string, includeGodotMarker: boolean): ScaffoldFile[] {
  const starterObj = target === "web-ui" || target === "pixi" ? makeStarterUiBorderGraph() : makeStarterBurstGraph();
  const starterText = formatGraph(starterObj);
  const check = validateText(starterText, registry);
  if (!check.ok) {
    for (const issue of check.issues) console.error(formatIssue(issue));
    throw new CliError("E_INTERNAL", "init", "初期サンプルグラフの内部検証に失敗しました。", undefined, 2);
  }

  const files: ScaffoldFile[] = [
    {
      relPath: "fxgraph.config.json",
      content: `${JSON.stringify(buildConfigForTarget(target), null, 2)}\n`,
      kind: "config",
    },
    {
      relPath: "effects/starter.fx.json",
      content: starterText,
      kind: "graph",
    },
    {
      relPath: ".github/workflows/fxgraph.yml",
      content: buildCiTemplate(target),
      kind: "ci",
    },
  ];
  if (target === "godot" && includeGodotMarker) {
    files.push({
      relPath: "project.godot",
      content: `; Minimal Godot 4 project marker generated by fxgraph init\nconfig_version=5\n\n[application]\nconfig/name="${sanitizeGodotProjectName(projectName)}"\n`,
      kind: "engine",
      neverOverwrite: true,
    });
  }
  return files;
}

function isInsideRoot(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/") && !/^[A-Za-z]:/.test(rel));
}

function lstatSafe(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

/** 書き込み前に全ディレクトリ・出力先パスを事前検証し、シンボリックリンク脱出・既存ディレクトリ衝突・部分書き込みを防ぐ。 */
function preflightScaffoldPaths(rootDir: string, dirArg: string, dirs: readonly string[], files: readonly ScaffoldFile[]): void {
  const rootStat = lstatSafe(rootDir);
  if (rootStat) {
    if (rootStat.isSymbolicLink()) {
      throw new CliError("E_FILE", dirArg, `初期化先 "${dirArg}" がシンボリックリンクのため安全のため中止しました。`, "実ディレクトリを指定してください。");
    }
    if (!rootStat.isDirectory()) {
      throw new CliError("E_FILE", dirArg, `初期化先 "${dirArg}" はディレクトリではなく既存ファイルです。`, "空のフォルダまたは既存ディレクトリを指定してください。");
    }
  }
  const rootReal = rootStat ? realpathSync(rootDir) : rootDir;

  const checkComponents = (relPath: string, expectFile: boolean): void => {
    const segments = relPath.split("/").filter(Boolean);
    let cur = rootDir;
    for (let i = 0; i < segments.length; i++) {
      cur = join(cur, segments[i]!);
      const isLast = i === segments.length - 1;
      const st = lstatSafe(cur);
      if (!st) break;
      const displayPath = join(dirArg, segments.slice(0, i + 1).join("/"));
      if (st.isSymbolicLink()) {
        let resolved: string | null = null;
        try {
          resolved = realpathSync(cur);
        } catch {
          resolved = null;
        }
        if (!resolved || !isInsideRoot(rootReal, resolved)) {
          throw new CliError(
            "E_FILE",
            displayPath,
            `出力先経路 "${relPath}" にプロジェクト配下外またはリンク切れのシンボリックリンクが含まれています。`,
            "シンボリックリンクを解消するか、別の初期化先フォルダを指定してください。",
          );
        }
        throw new CliError(
          "E_FILE",
          displayPath,
          `出力先経路 "${relPath}" にシンボリックリンクがあるため上書き・書き込みを中止しました。`,
          "実ファイルまたは実ディレクトリとして配置し直してください。",
        );
      }
      if (isLast && expectFile) {
        if (st.isDirectory()) {
          throw new CliError(
            "E_FILE",
            displayPath,
            `出力先 "${relPath}" に同名のディレクトリがすでに存在するため作成できません。`,
            "同名ディレクトリを移動・削除してから再実行してください。",
          );
        }
      } else if (!st.isDirectory()) {
        throw new CliError(
          "E_FILE",
          displayPath,
          `ディレクトリ "${segments.slice(0, i + 1).join("/")}" の位置に既存ファイルがあるため作成できません。`,
          "既存ファイルを移動・削除してから再実行してください。",
        );
      }
    }
  };

  for (const d of dirs) checkComponents(d, false);
  for (const f of files) checkComponents(f.relPath, true);
}

export async function runInit(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      target: { type: "string" },
      name: { type: "string" },
      force: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  const asJson = values.json === true;
  const emitJsonError = (err: CliError, extra: Record<string, unknown> = {}): number => {
    console.log(
      JSON.stringify(
        {
          ok: false,
          code: err.code,
          path: err.path,
          error: err.message,
          ...(err.hint ? { hint: err.hint } : {}),
          ...extra,
        },
        null,
        2,
      ),
    );
    return err.exitCode;
  };

  try {
    if (positionals.length > 1) {
      throw new CliError("E_ARGS", "init", "初期化先フォルダは 1 つだけ指定してください。", USAGE);
    }
    const dirArg = positionals[0] ?? ".";
    const rootDir = resolve(dirArg);
    const target = parseInitTarget(values.target);
    const projectName = values.name?.trim() || basename(rootDir) || "fxgraph-project";
    const force = values.force === true;

    // 既存の親 Godot プロジェクト配下ではネストした project.godot を作らず、既存 project.godot は --force でも決して上書きしない。
    const existingGodotProject = target === "godot" ? findGodotProject(rootDir) : null;
    const includeGodotMarker = target === "godot" && existingGodotProject === null;

    const dirs = scaffoldDirectories(target);
    const files = buildScaffoldFiles(target, projectName, includeGodotMarker);

    preflightScaffoldPaths(rootDir, dirArg, dirs, files);

    // 既存ファイルの上書き保護（--force がない場合は既存ファイルを 1 件も上書きしない）
    const existing = files.filter((f) => existsSync(join(rootDir, f.relPath)));
    const configExists = existing.some((f) => f.relPath === "fxgraph.config.json");
    if (configExists && !force) {
      const existingPaths = existing.map((f) => f.relPath);
      const err = new CliError(
        "E_FILE",
        join(dirArg, "fxgraph.config.json"),
        "fxgraph.config.json がすでに存在するため上書きしませんでした。",
        "別のフォルダを指定するか、既存ファイルを上書きしてよければ --force を付ける。",
      );
      if (asJson) {
        return emitJsonError(err, { dir: rootDir, target, created: [], overwritten: [], skipped: existingPaths });
      }
      throw err;
    }

    try {
      for (const d of dirs) {
        mkdirSync(join(rootDir, d), { recursive: true });
      }
    } catch (error) {
      throw new CliError(
        "E_FILE",
        dirArg,
        `初期化先ディレクトリの作成に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
        "書き込み権限とパスを確認してください。",
      );
    }

    const created: string[] = [];
    const overwritten: string[] = [];
    const skipped: string[] = [];

    for (const f of files) {
      const abs = join(rootDir, f.relPath);
      const already = existsSync(abs);
      if (already && (!force || f.neverOverwrite)) {
        skipped.push(f.relPath);
        continue;
      }
      try {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, f.content, "utf8");
      } catch (error) {
        throw new CliError(
          "E_FILE",
          join(dirArg, f.relPath),
          `ファイル "${f.relPath}" の書き込みに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
          "書き込み権限と出力先パスの状態を確認してください。",
        );
      }
      if (already) overwritten.push(f.relPath);
      else created.push(f.relPath);
    }

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            dir: rootDir,
            target,
            projectName,
            directories: dirs,
            created,
            overwritten,
            skipped,
          },
          null,
          2,
        ),
      );
      return 0;
    }

    console.log(`initialized fxgraph project (${target}) at ${rootDir}`);
    for (const rel of created) console.log(`  create  ${rel}`);
    for (const rel of overwritten) console.log(`  update  ${rel}`);
    for (const rel of skipped) console.log(`  skip    ${rel}（既存のため保護）`);
    console.log("");
    console.log(`次に:`);
    console.log(`  1. fxgraph lint ${join(dirArg, "effects")} --strict`);
    console.log(`  2. fxgraph render ${join(dirArg, "effects/starter.fx.json")}`);
    console.log(`  3. fxgraph build ${join(dirArg, "fxgraph.config.json")}`);
    return 0;
  } catch (error) {
    if (asJson && error instanceof CliError) {
      return emitJsonError(error);
    }
    throw error;
  }
}
