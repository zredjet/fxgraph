// `fxgraph build [fxgraph.config.json]`（Wave 11）。
// プロジェクト設定ファイル（fxgraph.config.json）に従い、複数ターゲット（export / pack）を
// 決定的フレームキャッシュ付きで一括ビルドする。未変更グラフは Chromium を起動せず瞬時にスキップする。

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MAX_SHEET_SIZE,
  SHADER_TARGETS,
  compileGraph,
  constParams,
  exportGraphShader,
  parseJson,
  registry,
  suggest,
  validateText,
  type CompiledGraph,
  type JsonObject,
  type JsonValue,
  type ResolvedValue,
  type ShaderTarget,
  type SheetPacker,
} from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { evaluateBudget, hasBudget, parseBudgetObject, type BudgetSpec, type BudgetSubject } from "../budget";
import { clearRenderCache, computeRenderCacheKey, readRenderCache, writeRenderCache, type CachedFrames } from "../cache";
import { defaultCodegenFileName, defaultRuntimeFileName, generateCatalogCode, generateRuntimePlayer, parseCodegen, type CodegenTarget } from "../codegen";
import { compositeOver } from "../contact";
import { CliError } from "../errors";
import { exportFiles, findGodotProject, manifestEntry, manifestJson, type ExportFormat, type ExportManifestEntry, type ExportSheet } from "../export";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import type { Override } from "../overrides";
import { flipbookWarnings, frameStats, loopSeam, renderWarnings } from "../stats";
import type { VariantSpec } from "../variants";
import { OutputFeedback, WatchedFiles, printFeedbackWarning, printWatchError, readWatched, recordOutputs, writeOutput as writeFileSync } from "../watch-files";
import { WEBP_MODES, estimateTrimSavingsPercent, formatByteReductionGuide, prepareWebpEncode, resolveWebpMode, type WebpMode } from "../webp";
import { parsePackFormat, parsePackerOption, writePackedAtlases, type RawPackEntry } from "./pack";
import { applyOverrides, buildSheet, expandPaths, extractGraphVariants, graphName, type BuiltSheetResult } from "./render";

const USAGE = "`fxgraph build [fxgraph.config.json] [--target <名前>]... [--jobs <n>] [--no-cache] [--clean-cache] [--strict] [--watch]` の形で実行する。";

interface BuildTargetConfig {
  name: string;
  kind: "pack" | "export" | "shader";
  inputs: string[];
  out: string;
  format: ExportFormat;
  shaderTargets: ShaderTarget[];
  atlas: string;
  trim: boolean;
  dedupe: boolean;
  webp: boolean;
  webpQuality?: number;
  webpMode?: WebpMode;
  maxSize: number;
  padding: number;
  margin: number;
  extrude: number;
  packer: SheetPacker;
  powerOfTwo: boolean;
  scale: number;
  scales: number[];
  quantize?: number;
  hitboxes: boolean;
  hitboxThreshold: number;
  flow: boolean;
  allVariants: boolean;
  variants: VariantSpec[];
  manifest?: string;
  codegen: CodegenTarget | null;
  codegenOut?: string;
  runtime: boolean;
}

interface BuildConfig {
  configPath: string;
  baseDir: string;
  cacheDir: string;
  jobs: number;
  budget?: BudgetSpec;
  targets: BuildTargetConfig[];
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveFrom(baseDir: string, path: string): string {
  return resolve(baseDir, path);
}

function parseConfigFile(configPath: string): BuildConfig {
  const abs = resolve(configPath);
  if (!existsSync(abs)) {
    throw new CliError(
      "E_ARGS",
      configPath,
      `ビルド設定ファイル "${configPath}" が見つかりません。`,
      '`fxgraph.config.json` を作成するか、`fxgraph build <設定ファイル>` でパスを指定する。',
    );
  }
  const parsed = parseJson(readFileSync(abs, "utf8"));
  if (!parsed.value || !isObject(parsed.value)) {
    throw new CliError("E_STRUCTURE", configPath, "ビルド設定ファイルは JSON オブジェクトで書きます。");
  }
  const root = parsed.value;
  if (root.version !== 1) {
    throw new CliError("E_VERSION", `${configPath}:version`, `version 1 が必要です（実際は ${JSON.stringify(root.version)}）。`, '"version": 1 と書く。');
  }
  const baseDir = dirname(abs);
  const cacheDir = typeof root.cacheDir === "string" && root.cacheDir.trim() !== "" ? resolveFrom(baseDir, root.cacheDir) : join(baseDir, ".fxgraph-cache");
  if (!Array.isArray(root.targets) || root.targets.length === 0) {
    throw new CliError("E_STRUCTURE", `${configPath}:targets`, "targets 配列に 1 つ以上のビルドターゲットを書いてください。");
  }

  const targets: BuildTargetConfig[] = [];
  const seenNames = new Set<string>();
  root.targets.forEach((raw, idx) => {
    const tPath = `${configPath}:targets[${idx}]`;
    if (!isObject(raw)) {
      throw new CliError("E_STRUCTURE", tPath, "各ターゲットはオブジェクトで書きます。");
    }
    const name = typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : `target-${idx + 1}`;
    if (seenNames.has(name)) {
      throw new CliError("E_ARGS", `${tPath}.name`, `ターゲット名 "${name}" が重複しています。`);
    }
    seenNames.add(name);

    const kind = raw.kind === "pack" || raw.kind === "export" || raw.kind === "shader" ? raw.kind : null;
    if (!kind) {
      throw new CliError("E_ARGS", `${tPath}.kind`, `kind は "pack"、"export"、または "shader" です（実際は ${JSON.stringify(raw.kind)}）。`);
    }
    const shaderTargets: ShaderTarget[] = [];
    if (kind === "shader") {
      if (raw.shaderTargets !== undefined) {
        if (!Array.isArray(raw.shaderTargets) || raw.shaderTargets.length === 0) {
          throw new CliError(
            "E_ARGS",
            `${tPath}.shaderTargets`,
            "shaderTargets には 1 件以上のターゲット名配列を指定してください。",
            `例: "shaderTargets": ["glsl", "wgsl"]（使える値: ${SHADER_TARGETS.join("、")}）。`,
          );
        }
      }
      const rawList = Array.isArray(raw.shaderTargets)
        ? raw.shaderTargets
        : raw.shaderTarget !== undefined
          ? [raw.shaderTarget]
          : ["godot"];
      for (const item of rawList) {
        if (typeof item !== "string" || !SHADER_TARGETS.includes(item as ShaderTarget)) {
          throw new CliError(
            "E_ARGS",
            `${tPath}.shaderTarget`,
            `shaderTarget に "${String(item)}" は使えません。使えるのは ${SHADER_TARGETS.join("、")} です。`,
          );
        }
        if (!shaderTargets.includes(item as ShaderTarget)) shaderTargets.push(item as ShaderTarget);
      }
    }
    if (!Array.isArray(raw.inputs) || raw.inputs.length === 0 || !raw.inputs.every((item) => typeof item === "string")) {
      throw new CliError("E_ARGS", `${tPath}.inputs`, "inputs にはグラフファイルやフォルダのパス配列を書いてください。");
    }
    if (typeof raw.out !== "string" || raw.out.trim() === "") {
      throw new CliError("E_ARGS", `${tPath}.out`, "out に出力先フォルダを書いてください。");
    }
    const format = parsePackFormat(typeof raw.format === "string" ? raw.format : undefined);
    const codegen = parseCodegen(typeof raw.codegen === "string" ? raw.codegen : undefined);
    const atlas = typeof raw.atlas === "string" && raw.atlas.trim() !== "" ? raw.atlas.trim() : name;
    const maxSize =
      typeof raw.maxSize === "number" && Number.isInteger(raw.maxSize) && raw.maxSize >= 64 && raw.maxSize <= MAX_SHEET_SIZE
        ? raw.maxSize
        : MAX_SHEET_SIZE;
    const padding = typeof raw.padding === "number" && Number.isInteger(raw.padding) && raw.padding >= 0 ? raw.padding : 1;
    const margin = typeof raw.margin === "number" && Number.isInteger(raw.margin) && raw.margin >= 0 ? raw.margin : 0;
    const extrude = typeof raw.extrude === "number" && Number.isInteger(raw.extrude) && raw.extrude >= 0 && raw.extrude <= 8 ? raw.extrude : 0;
    const packer = parsePackerOption(typeof raw.packer === "string" ? raw.packer : undefined);
    const scale = typeof raw.scale === "number" && Number.isInteger(raw.scale) && raw.scale >= 1 && raw.scale <= 16 ? raw.scale : 1;
    let scales: number[] = [scale];
    if (raw.scales !== undefined) {
      if (
        !Array.isArray(raw.scales) ||
        raw.scales.length === 0 ||
        !raw.scales.every((s) => typeof s === "number" && Number.isInteger(s) && s >= 1 && s <= 16)
      ) {
        throw new CliError("E_ARGS", `${tPath}.scales`, "scales には 1〜16 の整数配列を指定してください（例: [1, 2]）。");
      }
      scales = [...new Set(raw.scales as number[])].sort((a, b) => a - b);
    }

    const variants: VariantSpec[] = [];
    if (isObject(raw.variants)) {
      for (const [vName, vOverrides] of Object.entries(raw.variants)) {
        if (!isObject(vOverrides)) continue;
        const overrides: Override[] = Object.entries(vOverrides).map(([k, v]) => ({ name: k, value: v, text: JSON.stringify(v) }));
        variants.push({ name: vName, overrides, raw: `${vName}:${overrides.map((o) => `${o.name}=${o.text}`).join(",")}` });
      }
    }

    const quantize =
      typeof raw.quantize === "number" && Number.isInteger(raw.quantize) && raw.quantize >= 16 && raw.quantize <= 256
        ? raw.quantize
        : undefined;
    const hitboxes = raw.hitboxes === true;
    const hitboxThreshold =
      typeof raw.hitboxThreshold === "number" && Number.isFinite(raw.hitboxThreshold) && raw.hitboxThreshold >= 0 && raw.hitboxThreshold <= 1
        ? raw.hitboxThreshold
        : 0.2;

    let webpQuality: number | undefined;
    if (raw.webpQuality !== undefined) {
      if (typeof raw.webpQuality !== "number" || !Number.isInteger(raw.webpQuality) || raw.webpQuality < 1 || raw.webpQuality > 100) {
        throw new CliError(
          "E_ARGS",
          `${tPath}.webpQuality`,
          `${tPath}.webpQuality は 1〜100 の整数です（実際は ${JSON.stringify(raw.webpQuality)}）。`,
          `"webpQuality": 80 のように指定する。`,
        );
      }
      webpQuality = raw.webpQuality;
    }
    let webpMode: WebpMode | undefined;
    if (raw.webpMode !== undefined) {
      if (typeof raw.webpMode !== "string" || !(WEBP_MODES as readonly string[]).includes(raw.webpMode)) {
        const near = typeof raw.webpMode === "string" ? suggest(raw.webpMode, WEBP_MODES) : null;
        throw new CliError(
          "E_ARGS",
          `${tPath}.webpMode`,
          `${tPath}.webpMode に ${JSON.stringify(raw.webpMode)} は使えません。使えるのは ${WEBP_MODES.join("、")} です。`,
          near ? `"webpMode": "${near}" と書く。` : `"webpMode": "lossy" / "near-lossless" / "lossless" のいずれかを書く。`,
        );
      }
      webpMode = raw.webpMode as WebpMode;
    }

    targets.push({
      name,
      kind,
      inputs: raw.inputs.map((p) => resolveFrom(baseDir, p as string)),
      out: resolveFrom(baseDir, raw.out),
      format,
      shaderTargets,
      atlas,
      trim: raw.trim === true,
      dedupe: raw.dedupe === true,
      webp: raw.webp === true,
      ...(webpQuality !== undefined ? { webpQuality } : {}),
      ...(webpMode !== undefined ? { webpMode } : {}),
      maxSize,
      padding,
      margin,
      extrude,
      packer,
      powerOfTwo: raw.pot === true,
      scale,
      scales,
      ...(quantize !== undefined ? { quantize } : {}),
      hitboxes,
      hitboxThreshold,
      flow: raw.flow === true,
      allVariants: raw.allVariants === true,
      variants,
      ...(typeof raw.manifest === "string" ? { manifest: resolveFrom(baseDir, raw.manifest) } : {}),
      codegen,
      ...(typeof raw.codegenOut === "string" ? { codegenOut: resolveFrom(baseDir, raw.codegenOut) } : {}),
      runtime: raw.runtime === true,
    });
  });

  let budget: BudgetSpec | undefined;
  if (root.budget !== undefined) {
    if (!isObject(root.budget)) {
      throw new CliError("E_STRUCTURE", `${configPath}:budget`, "budget はオブジェクトで書いてください。");
    }
    budget = parseBudgetObject(root.budget, `${configPath}:budget`);
  }
  const jobs = typeof root.jobs === "number" && Number.isInteger(root.jobs) && root.jobs >= 1 && root.jobs <= 8 ? root.jobs : 1;
  return { configPath: abs, baseDir, cacheDir, jobs, ...(budget ? { budget } : {}), targets };
}

interface BuildJob {
  file: string;
  name: string;
  graph: CompiledGraph;
  json: JsonValue;
  images: ImageStore;
}

function prepareTargetJobs(target: BuildTargetConfig, watched: WatchedFiles | undefined): { jobs: BuildJob[]; failed: number } {
  // フォルダの入力は、一覧も監視する（後から置いたグラフ、消してから作り直したグラフを見つけるため）。
  const expand = (inputs: readonly string[]): string[] => expandPaths(inputs, /\.fx\.json$/);
  const files = expand(target.inputs.flatMap((input) => readWatched(watched, input, () => expand([input]))));
  if (files.length === 0) {
    throw new CliError("E_ARGS", target.name, `ターゲット "${target.name}" の入力（${target.inputs.join("、")}）に *.fx.json がありません。`);
  }
  const jobs: BuildJob[] = [];
  const seen = new Set<string>();
  let failed = 0;
  for (const file of files) {
    const base = graphName(file);
    // 検証に失敗しても、直したときに検出できるように、読む前に監視対象へ入れる。
    const text = readWatched(watched, file, () => readGraphFile(file));
    const variantList: (VariantSpec | null)[] = [];
    if (target.allVariants) {
      variantList.push(null);
      const map = new Map<string, VariantSpec>();
      for (const v of readWatched(watched, file, () => extractGraphVariants(file))) map.set(v.name, v);
      for (const v of target.variants) map.set(v.name, v);
      variantList.push(...map.values());
    } else if (target.variants.length > 0) {
      variantList.push(...target.variants);
    } else {
      variantList.push(null);
    }
    for (const variant of variantList) {
      const name = variant ? `${base}-${variant.name}` : base;
      if (seen.has(name)) {
        throw new CliError("E_ARGS", target.name, `ターゲット "${target.name}" 内でアニメーション名 "${name}" が重複しています。`);
      }
      seen.add(name);
      const images = new ImageStore(file);
      const image = watched?.imageInfo(file, images) ?? images.info;
      let validated;
      if (variant && variant.overrides.length > 0) {
        const parsed = parseJson(text);
        if (parsed.value !== undefined) {
          const overridden = applyOverrides(parsed.value, variant.overrides);
          const compiled = compileGraph(overridden, registry, { image });
          const issues = [...parsed.issues, ...compiled.issues];
          const ok = !issues.some((i) => i.severity === "error");
          validated = { ok, issues, graph: ok ? compiled.graph : null, parts: compiled.parts, json: overridden };
        } else {
          validated = validateText(text, registry, { image });
        }
      } else {
        validated = validateText(text, registry, { image });
      }
      for (const issue of validated.issues) console.error(formatIssue(issue));
      if (!validated.ok || !validated.graph || validated.json === undefined) {
        const { errors, warnings } = countIssues(validated.issues);
        console.error(`ng ${file}${variant ? `（バリアント ${variant.name}）` : ""}（エラー ${errors} 件、警告 ${warnings} 件）。`);
        failed++;
        continue;
      }
      jobs.push({ file, name, graph: validated.graph, json: validated.json, images });
    }
  }
  return { jobs, failed };
}

async function runBuildOnce(
  config: BuildConfig,
  selectedNames: readonly string[],
  options: { useCache: boolean; strict: boolean; jobs: number },
  watched?: WatchedFiles,
): Promise<number> {
  const started = performance.now();
  const targets = selectedNames.length > 0 ? config.targets.filter((t) => selectedNames.includes(t.name)) : config.targets;
  if (selectedNames.length > 0 && targets.length !== selectedNames.length) {
    const missing = selectedNames.filter((n) => !config.targets.some((t) => t.name === n));
    throw new CliError("E_ARGS", "--target", `ターゲット "${missing.join("、")}" は設定にありません。あるのは ${config.targets.map((t) => t.name).join("、")} です。`);
  }

  let session: RenderSession | null = null;
  const ensureSession = async (): Promise<RenderSession> => {
    // 監視しているときは、合図（Ctrl+C など）を自分で受ける。Playwright に任せると、ブラウザだけを閉じて監視が残るか、終了コード 130 で終わる。
    if (!session) session = await RenderSession.launch({ ownSignals: watched !== undefined });
    return session;
  };

  let cacheHits = 0;
  let renderedCount = 0;
  let warningCount = 0;
  let hadError = false;
  const summaryRows: string[][] = [];
  const budgetSubjects: BudgetSubject[] = [];
  const writtenShaderOutputs = new Map<string, string>();

  try {
    for (const target of targets) {
      let resDir: string | null = null;
      if (target.kind !== "shader" && target.format === "godot") {
        const project = findGodotProject(target.out);
        if (!project) {
          throw new CliError(
            "E_EXPORT",
            target.name,
            `ターゲット "${target.name}" の出力先 ${target.out} は Godot プロジェクトの中にありません。`,
            "project.godot のあるフォルダ配下を out に指定する。",
          );
        }
        resDir = project.resDir;
      }

      const { jobs, failed } = prepareTargetJobs(target, watched);
      if (failed > 0) {
        hadError = true;
        continue;
      }

      // リアルタイムシェーダビルドターゲット（Chromium 起動不要・純 TypeScript で即出力・Wave 19）
      if (target.kind === "shader") {
        const planned: { job: BuildJob; st: ShaderTarget; outFileName: string; absOut: string }[] = [];
        for (const job of jobs) {
          for (const st of target.shaderTargets) {
            const ext =
              st === "godot"
                ? ".gdshader"
                : st === "unity"
                  ? ".shader"
                  : st === "wgsl"
                    ? ".wgsl"
                    : st === "pixi"
                      ? ".pixi.frag"
                      : ".frag";
            const outFileName =
              target.shaderTargets.length > 1
                ? st === "pixi"
                  ? `${job.name}.pixi.frag`
                  : st === "wgsl"
                    ? `${job.name}.wgsl`
                    : `${job.name}.${st}${ext}`
                : `${job.name}${ext}`;
            const absOut = resolve(join(target.out, outFileName));
            const conflictOwner = writtenShaderOutputs.get(absOut);
            if (conflictOwner) {
              throw new CliError(
                "E_ARGS",
                target.name,
                `シェーダ出力ファイル "${outFileName}" が衝突しています（既存: ${conflictOwner}、新規: ${job.name} [${st}]）。`,
                "出力先 out フォルダを分けるか、入力ファイル名の衝突を避けてください。",
              );
            }
            writtenShaderOutputs.set(absOut, `${job.name} [${st}]`);
            planned.push({ job, st, outFileName, absOut });
          }
        }
        mkdirSync(target.out, { recursive: true });
        const shaderManifest: { name: string; source: string; target: ShaderTarget; file: string; uniforms: number; fusedNodes: number; warnings?: readonly string[] }[] = [];
        for (const { job, st, outFileName, absOut } of planned) {
          const res = exportGraphShader(job.graph, registry, st, { name: job.name, rawGraph: job.json });
          if (!res.ok) {
            console.error(
              formatIssue({
                severity: "error",
                code: "E_SHADER_EXPORT",
                path: job.file,
                message: res.message,
              }),
            );
            hadError = true;
            continue;
          }
          for (const w of res.warnings) {
            console.error(`注意 (${job.name}/${st}): ${w}`);
          }
          writeFileSync(absOut, res.code);
          shaderManifest.push({
            name: job.name,
            source: basename(job.file),
            target: st,
            file: outFileName,
            uniforms: res.uniforms.length,
            fusedNodes: res.fusedNodes,
            ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
          });
        }
        if (target.manifest) {
          mkdirSync(dirname(target.manifest), { recursive: true });
          writeFileSync(target.manifest, `${JSON.stringify({ version: 1, kind: "shader", shaders: shaderManifest }, null, 2)}\n`);
        }
        summaryRows.push([
          target.name,
          "shader",
          target.shaderTargets.join("+"),
          `${shaderManifest.length} 件`,
          target.out,
        ]);
        continue;
      }

      const cachedByIndex = new Map<number, CachedFrames>();
      const uncached: { index: number; job: BuildJob; cacheKey: string; encodedImages: ReturnType<ImageStore["encoded"]> }[] = [];
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]!;
        const encodedImages = job.images.encoded();
        const cacheKey = computeRenderCacheKey(job.json, encodedImages);
        const hit = options.useCache ? readRenderCache(config.cacheDir, cacheKey) : null;
        if (hit) {
          cacheHits++;
          cachedByIndex.set(i, hit);
        } else {
          uncached.push({ index: i, job, cacheKey, encodedImages });
        }
      }

      if (uncached.length > 0) {
        const s = await ensureSession();
        const freshList = await runParallel(s, uncached, options.jobs, async (worker, item) => {
          await worker.open(item.job.json, { images: item.encodedImages });
          const { width, height } = item.job.graph.canvas;
          const all = await worker.renderAllLayers();
          const cellWarnings = await flipbookWarnings(worker, item.job.graph);
          const frames: CachedFrames = { width, height, front: all.front, back: all.back, normal: all.normal, emissive: all.emissive, cellWarnings };
          if (options.useCache) writeRenderCache(config.cacheDir, item.cacheKey, frames);
          return { index: item.index, frames };
        });
        for (const { index, frames } of freshList) {
          cachedByIndex.set(index, frames);
          renderedCount++;
        }
      }

      const renderedJobs: { job: BuildJob; frames: CachedFrames; avgCoverage: number }[] = [];
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]!;
        const frames = cachedByIndex.get(i)!;
        const { width, height, loop } = job.graph.canvas;
        const combined = frames.back ? frames.front.map((f, idx) => compositeOver(frames.back![idx]!, f)) : frames.front;
        const stats = combined.map((frame, idx) => frameStats(idx, frame, width, height));
        const avgCoverage = stats.length > 0 ? stats.reduce((sum, st) => sum + st.coverage, 0) / stats.length : 0;
        const seam = loop ? loopSeam(combined) : null;
        const warns = [...renderWarnings(stats, loop, seam), ...(frames.cellWarnings ?? [])];
        if (warns.length > 0) {
          warningCount += warns.length;
          for (const w of warns) console.log(formatIssue({ severity: "warning", path: job.file, ...w }));
        }
        renderedJobs.push({ job, frames, avgCoverage });
      }

      if (target.kind === "pack") {
        const rawEntries: RawPackEntry[] = [];
        for (const { job, frames } of renderedJobs) {
          const { width, height, fps, frameDurations, loop, anchor } = job.graph.canvas;
          const source = basename(job.file);
          const events = job.graph.events.length > 0 ? job.graph.events.map((e) => ({ frame: e.frame, name: e.name })) : undefined;
          const clips = job.graph.clips.length > 0 ? job.graph.clips.map((c) => ({ name: c.name, from: c.from, to: c.to, loop: c.loop })) : undefined;
          if (frames.back) {
            rawEntries.push(
              {
                name: `${job.name}-front`,
                source,
                width,
                height,
                fps,
                ...(frameDurations ? { frameDurations } : {}),
                loop,
                anchor,
                ...(events ? { events } : {}),
                ...(clips ? { clips } : {}),
                frames: frames.front,
                normalFrames: frames.normal,
                emissiveFrames: frames.emissive ?? null,
                layer: "front",
              },
              {
                name: `${job.name}-back`,
                source,
                width,
                height,
                fps,
                ...(frameDurations ? { frameDurations } : {}),
                loop,
                anchor,
                ...(events ? { events } : {}),
                ...(clips ? { clips } : {}),
                frames: frames.back,
                layer: "back",
              },
            );
          } else {
            rawEntries.push({
              name: job.name,
              source,
              width,
              height,
              fps,
              ...(frameDurations ? { frameDurations } : {}),
              loop,
              anchor,
              ...(events ? { events } : {}),
              ...(clips ? { clips } : {}),
              frames: frames.front,
              normalFrames: frames.normal,
              emissiveFrames: frames.emissive ?? null,
            });
          }
        }
        const multiScale = target.scales.length > 1;
        const allPackedManifest: ExportManifestEntry[] = [];
        let totalPages = 0;
        for (const s of target.scales) {
          const suffix = multiScale && s > 1 ? `@${s}x` : "";
          const packed = await writePackedAtlases(rawEntries, {
            outDir: target.out,
            atlasName: `${target.atlas}${suffix}`,
            format: target.format,
            resDir,
            trim: target.trim,
            dedupe: target.dedupe,
            webp: target.webp,
            ...(target.webpQuality !== undefined ? { webpQuality: target.webpQuality } : {}),
            ...(target.webpMode !== undefined ? { webpMode: target.webpMode } : {}),
            maxSize: target.maxSize,
            padding: target.padding,
            margin: target.margin,
            extrude: target.extrude,
            packer: target.packer,
            powerOfTwo: target.powerOfTwo,
            scale: s,
            ...(target.quantize !== undefined ? { quantize: target.quantize } : {}),
            ...(target.hitboxes ? { hitboxes: true, hitboxThreshold: target.hitboxThreshold } : {}),
            ...(target.flow ? { flow: true } : {}),
            ...(multiScale ? {} : target.manifest ? { manifest: target.manifest } : {}),
            codegen: multiScale ? null : target.codegen,
            ...(multiScale ? {} : target.codegenOut ? { codegenOut: target.codegenOut } : {}),
            ...(multiScale ? {} : { runtime: target.runtime }),
            encodeWebp: async (rgba, w, h, q) => (await ensureSession()).encodeWebp(rgba, w, h, q),
          });
          totalPages += packed.pages.length;
          for (const entry of packed.manifestEntries) {
            allPackedManifest.push(
              multiScale
                ? { ...entry, name: `${entry.name}${suffix}`, scale: s }
                : s > 1
                  ? { ...entry, scale: s }
                  : entry,
            );
          }
          for (const page of packed.pages) {
            budgetSubjects.push({
              name: `${target.name}/${page.atlas.name}`,
              sheetWidth: page.atlas.width,
              sheetHeight: page.atlas.height,
              fileBytes: page.atlas.png.length,
            });
          }
        }
        if (multiScale && target.manifest) {
          mkdirSync(dirname(target.manifest), { recursive: true });
          writeFileSync(target.manifest, manifestJson(allPackedManifest, target.format));
        }
        if (multiScale && target.codegen !== null) {
          const codegenPath = target.codegenOut ?? join(target.out, defaultCodegenFileName(target.codegen));
          mkdirSync(dirname(codegenPath), { recursive: true });
          writeFileSync(codegenPath, generateCatalogCode(target.codegen, allPackedManifest, { format: target.format, resDir }));
          if (target.runtime) {
            writeFileSync(
              join(dirname(codegenPath), defaultRuntimeFileName(target.codegen)),
              generateRuntimePlayer(target.codegen, { catalogFile: basename(codegenPath) }),
            );
          }
        }
        for (const { job, avgCoverage } of renderedJobs) {
          budgetSubjects.push({
            name: `${target.name}/${job.name}`,
            sheetWidth: 0,
            sheetHeight: 0,
            frames: job.graph.canvas.frames,
            avgCoverage,
          });
        }
        summaryRows.push([
          target.name,
          "pack",
          target.format,
          `${allPackedManifest.length} 種 / ${totalPages} ページ${multiScale ? `（${target.scales.map((s) => `${s}x`).join(",")}）` : ""}`,
          target.out,
        ]);
      } else {
        mkdirSync(target.out, { recursive: true });
        const multiScale = target.scales.length > 1;
        const manifestEntries: ExportManifestEntry[] = [];
        for (const s of target.scales) {
          const suffix = multiScale && s > 1 ? `@${s}x` : "";
          for (const { job, frames, avgCoverage } of renderedJobs) {
            const sheetNode = job.graph.outputs.find((o) => o.type === "output.spritesheet");
            const baseParams = sheetNode ? constParams(sheetNode.params) : {};
            const effectiveParams: Record<string, ResolvedValue> = {
              ...baseParams,
              ...(target.trim ? { trim: true } : {}),
              ...(target.dedupe ? { dedupe: true } : {}),
              ...(target.extrude > 0 ? { extrudePx: target.extrude } : {}),
              ...(target.packer === "maxrects" ? { packer: 1 } : {}),
              ...(target.powerOfTwo ? { powerOfTwo: true } : {}),
              ...(s > 1 || multiScale ? { scale: s } : {}),
            };
            const source = basename(job.file);
            const wantWebp = target.webp || effectiveParams.webp === true;
            const sheetWebpQuality = target.webpQuality ?? (typeof effectiveParams.webpQuality === "number" ? effectiveParams.webpQuality : 95);
            const sheetWebpMode = target.webpMode ?? resolveWebpMode(effectiveParams.webpMode, "lossy");
            const attachWebp = async (built: BuiltSheetResult): Promise<ExportSheet> => {
              if (!wantWebp) return built.sheet;
              const sess = await ensureSession();
              const prepared = prepareWebpEncode(built.rgba, sheetWebpQuality, sheetWebpMode);
              return { ...built.sheet, webp: await sess.encodeWebp(prepared.rgba, built.sheet.width, built.sheet.height, prepared.quality) };
            };
            const sheetExtra = {
              ...(target.quantize !== undefined ? { quantize: target.quantize } : {}),
              ...(target.hitboxes ? { hitboxes: true, hitboxThreshold: target.hitboxThreshold } : {}),
              ...(target.flow ? { opticalFlow: true } : {}),
            };
            const sheetsToExport: { sheet: ExportSheet; layer?: "front" | "back" }[] = [];
            if (frames.back) {
              sheetsToExport.push(
                {
                  sheet: await attachWebp(
                    buildSheet({
                      params: effectiveParams,
                      frames: frames.front,
                      normalFrames: frames.normal,
                      emissiveFrames: frames.emissive ?? null,
                      canvas: job.graph.canvas,
                      events: job.graph.events,
                      clips: job.graph.clips,
                      name: `${job.name}-front${suffix}`,
                      ...sheetExtra,
                    }),
                  ),
                  layer: "front",
                },
                {
                  sheet: await attachWebp(
                    buildSheet({
                      params: effectiveParams,
                      frames: frames.back,
                      canvas: job.graph.canvas,
                      events: job.graph.events,
                      clips: job.graph.clips,
                      name: `${job.name}-back${suffix}`,
                      ...sheetExtra,
                    }),
                  ),
                  layer: "back",
                },
              );
            } else {
              sheetsToExport.push({
                sheet: await attachWebp(
                  buildSheet({
                    params: effectiveParams,
                    frames: frames.front,
                    normalFrames: frames.normal,
                    emissiveFrames: frames.emissive ?? null,
                    canvas: job.graph.canvas,
                    events: job.graph.events,
                    clips: job.graph.clips,
                    name: `${job.name}${suffix}`,
                    ...sheetExtra,
                  }),
                ),
              });
            }
            for (const { sheet, layer } of sheetsToExport) {
              const items = exportFiles(target.format, sheet, { source, resDir });
              for (const item of items) writeFileSync(join(target.out, item.name), item.data);
              const entry = manifestEntry(sheet, items, source, layer);
              manifestEntries.push(multiScale ? { ...entry, scale: s } : entry);
              budgetSubjects.push({
                name: `${target.name}/${sheet.name}`,
                sheetWidth: sheet.width,
                sheetHeight: sheet.height,
                fileBytes: sheet.png.length,
                frames: sheet.rects.length,
                avgCoverage,
              });
              if (sheet.webp) {
                const guide = formatByteReductionGuide({
                  label: `${target.name}/${sheet.name}.sheet.webp`,
                  bytes: sheet.webp.byteLength,
                  trimmed: sheet.trimmed === true,
                  trimSavingsPercent: sheet.trimmed === true ? 0 : estimateTrimSavingsPercent(frames.front, job.graph.canvas.width, job.graph.canvas.height, sheet.additive),
                  deduped: target.dedupe,
                  webpQuality: sheetWebpQuality,
                  webpMode: sheetWebpMode,
                });
                if (guide) console.log(`  ${guide}`);
              }
            }
          }
        }
        if (target.manifest) {
          mkdirSync(dirname(target.manifest), { recursive: true });
          writeFileSync(target.manifest, manifestJson(manifestEntries, target.format));
        }
        if (target.codegen !== null) {
          const codegenPath = target.codegenOut ?? join(target.out, defaultCodegenFileName(target.codegen));
          mkdirSync(dirname(codegenPath), { recursive: true });
          writeFileSync(codegenPath, generateCatalogCode(target.codegen, manifestEntries, { format: target.format, resDir }));
          if (target.runtime) {
            writeFileSync(
              join(dirname(codegenPath), defaultRuntimeFileName(target.codegen)),
              generateRuntimePlayer(target.codegen, { catalogFile: basename(codegenPath) }),
            );
          }
        }
        summaryRows.push([
          target.name,
          "export",
          target.format,
          `${manifestEntries.length} 種${multiScale ? `（${target.scales.map((s) => `${s}x`).join(",")}）` : ""}`,
          target.out,
        ]);
      }
    }
  } finally {
    if (session) await (session as RenderSession).close();
  }

  const budgetReport = hasBudget(config.budget) ? evaluateBudget(budgetSubjects, config.budget) : null;
  if (budgetReport) warningCount += budgetReport.violations.length;

  const elapsed = ((performance.now() - started) / 1000).toFixed(2);
  console.log(`build ${basename(config.configPath)}（${elapsed} 秒、キャッシュヒット ${cacheHits} 件 / 再描画 ${renderedCount} 件${warningCount > 0 ? ` / 警告 ${warningCount} 件` : ""}）`);
  console.log(formatTable([["target", "kind", "format", "assets", "out"], ...summaryRows]));
  if (budgetReport) {
    console.log(`予算計測: 推定 VRAM 合計 ${budgetReport.totalVramMb.toFixed(2)} MB / シート PNG 合計 ${budgetReport.totalFileKb.toFixed(1)} KB`);
    for (const v of budgetReport.violations) console.log(`  warning W_BUDGET: ${v.message}`);
  }

  if (hadError) return 1;
  if (options.strict && warningCount > 0) {
    console.log(`--strict が指定されているため、警告 ${warningCount} 件により終了コード 1 で終わります。`);
    return 1;
  }
  return 0;
}

export async function runBuild(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      target: { type: "string", multiple: true },
      jobs: { type: "string" },
      "no-cache": { type: "boolean" },
      "clean-cache": { type: "boolean" },
      strict: { type: "boolean" },
      watch: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length > 1) {
    throw new CliError("E_ARGS", "build", "設定ファイルは 1 つだけ指定してください。", USAGE);
  }
  const configPath = positionals[0] ?? "fxgraph.config.json";
  const selectedTargets = values.target ?? [];
  const useCache = values["no-cache"] !== true;
  const strict = values.strict === true;
  const watch = values.watch === true;

  let stopping = false;
  const stop = (): void => {
    stopping = true;
  };
  if (watch) {
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }

  const feedback = watch ? recordOutputs() : new OutputFeedback();
  let watched = new WatchedFiles(feedback);
  const readConfig = (): BuildConfig => readWatched(watch ? watched : undefined, configPath, () => parseConfigFile(configPath));
  let config = readConfig();
  const cliJobs = values.jobs !== undefined ? parseJobsOption(values.jobs) : undefined;
  const effectiveJobs = cliJobs ?? config.jobs;
  if (values["clean-cache"] === true) {
    clearRenderCache(config.cacheDir);
  }

  const first = await runBuildOnce(config, selectedTargets, { useCache, strict, jobs: effectiveJobs }, watch ? watched : undefined);
  if (!watch) return first;

  console.log(`監視しています（${watched.size} ファイル）。変更を検知すると差分ビルドします。Ctrl+C で終わります。`);

  while (!stopping) {
    await new Promise((r) => setTimeout(r, 300));
    if (stopping) break;
    const changed = watched.changedFiles();
    if (changed.length === 0) {
      feedback.endRound(false);
      continue;
    }
    if (feedback.isStuck(changed, [watched])) {
      printFeedbackWarning(changed);
      watched.accept(changed);
      feedback.endRound(false);
      continue;
    }
    const before = watched.refreshed();
    const previousKey = watched.externalKey();
    watched = new WatchedFiles(feedback);
    try {
      config = readConfig();
      await runBuildOnce(config, selectedTargets, { useCache, strict, jobs: cliJobs ?? config.jobs }, watched);
    } catch (error) {
      printWatchError(error);
      // 途中で終わったビルドが読まなかったファイルも、監視を続ける。
      watched.addMissing(before);
    }
    feedback.endRound(watched.externalKey() === previousKey);
  }
  console.log("監視を終了します。");
  return 0;
}
