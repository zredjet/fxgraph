// `fxgraph draft <out.fx.json> --from-ref <gif|png>`（Wave 16）。
// 参考 GIF / スプライトシートを analyze で解析し、最適な組み込みプリセットをベースに
// 尺・FPS・パレット転写（recolor）・イベント配置まで自動で済ませた編集用 .fx.json たたき台を生成する。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { registry, validateText } from "@fxgraph/core";
import { recolorGraphText, setCanvasValue, setDescription, setEvents } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { formatTable } from "../format";
import { analyzeReferenceFile, type AnalyzeReport } from "./analyze";
import { loadPresets, type PresetEntry } from "./presets";

const USAGE =
  "`fxgraph draft <out.fx.json> --from-ref <file.gif|file.png> [--cols <n>] [--rows <n>] [--fps <n>] [--size <W>x<H>] [--force] [--json]` の形で実行する。";

function parsePositiveInt(text: string | undefined, flag: string, max: number): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new CliError("E_ARGS", flag, `${flag} は 1〜${max} の整数です（実際は ${text}）。`);
  }
  return n;
}

function parseSizeOption(text: string | undefined): [number, number] | undefined {
  if (text === undefined) return undefined;
  const m = text.trim().match(/^(\d+)x(\d+)$/i);
  if (!m) throw new CliError("E_ARGS", "--size", `--size は "幅x高さ"（例: 128x128）で指定してください（実際は ${text}）。`);
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (w < 16 || h < 16 || w > 1024 || h > 1024) {
    throw new CliError("E_ARGS", "--size", `--size の各辺は 16〜1024 px です（実際は ${text}）。`);
  }
  return [w, h];
}

function choosePreset(presets: readonly PresetEntry[], report: AnalyzeReport): PresetEntry {
  const onlyPresets = presets.filter((p) => p.kind === "preset");
  const byName = new Map(onlyPresets.map((p) => [p.name, p]));
  const preferList: string[] = report.loopLikely
    ? ["linger-fire", "linger-water", "spin-fire", "linger-light-wrap"]
    : report.motionKind === "linear"
      ? ["line-fire", "line-light-crescent", "line-thunder"]
      : report.motionKind === "rise"
        ? ["rise-fire", "rise-light"]
        : report.motionKind === "fall"
          ? ["fall-fire", "fall-earth-crack", "fall-ice"]
          : report.motionKind === "expand"
            ? ["burst-fire", "burst-light", "burst-plain"]
            : ["gather-fire", "burst-light", "burst-fire"];

  for (const name of preferList) {
    const hit = byName.get(name);
    if (hit) return hit;
  }
  if (onlyPresets.length === 0) {
    throw new CliError("E_ARGS", "draft", "組み込みプリセットが見つかりませんでした。");
  }
  return onlyPresets[0]!;
}

export async function runDraft(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      "from-ref": { type: "string" },
      cols: { type: "string" },
      rows: { type: "string" },
      fps: { type: "string" },
      size: { type: "string" },
      force: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "draft", "出力先の .fx.json パスを 1 つ指定してください。", USAGE);
  }
  const outFile = positionals[0]!;
  const refFile = values["from-ref"];
  if (!refFile) {
    throw new CliError("E_ARGS", "--from-ref", "参考にする GIF または PNG を --from-ref <file> で指定してください。", USAGE);
  }
  if (existsSync(outFile) && values.force !== true) {
    throw new CliError("E_ARGS", outFile, `"${outFile}" はすでに存在します。`, "上書きするときは --force を付ける。");
  }

  const cols = parsePositiveInt(values.cols, "--cols", 128);
  const rows = parsePositiveInt(values.rows, "--rows", 128);
  const fpsOpt = parsePositiveInt(values.fps, "--fps", 60);
  const sizeOpt = parseSizeOption(values.size);
  const asJson = values.json === true;

  const report = analyzeReferenceFile(refFile, {
    ...(cols !== undefined ? { cols } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(fpsOpt !== undefined ? { fps: fpsOpt } : {}),
  });

  const presets = loadPresets();
  const basePreset = choosePreset(presets, report);
  let text = readFileSync(basePreset.path, "utf8");

  // 1. キャンバス寸法・フレーム数・FPS を参考アニメに合わせて調整。
  const targetSize: [number, number] = sizeOpt ?? [
    Math.max(32, Math.min(512, report.frameSize[0])),
    Math.max(32, Math.min(512, report.frameSize[1])),
  ];
  const targetFrames = Math.max(4, Math.min(64, report.frames));
  const targetFps = Math.max(4, Math.min(60, report.fps));

  text = setCanvasValue(text, "size", targetSize);
  text = setCanvasValue(text, "frames", targetFrames);
  text = setCanvasValue(text, "fps", targetFps);
  text = setDescription(
    text,
    `${basename(refFile)}（${report.motionKind}・${report.loopLikely ? "ループ" : "単発"}）を参考に ${basePreset.name} から自動生成したたたき台`,
  );

  // 2. 参考画像から抽出したパレットを明度順リマッピングで転写。
  const paletteHexes = report.palette.map((c) => c.hex);
  let recoloredCount = 0;
  if (paletteHexes.length >= 2) {
    try {
      const rec = recolorGraphText(text, registry, paletteHexes);
      text = rec.text;
      recoloredCount = rec.changes.length;
    } catch {
      // パレット転写不可のプリセットでもそのまま続行する。
    }
  }

  // 3. ピーク検出から推奨フレームイベントを反映。
  const events = report.suggestedEvents
    .filter((ev) => ev.frame >= 0 && ev.frame < targetFrames)
    .map((ev) => ({ frame: ev.frame, name: ev.name }));
  if (events.length > 0) {
    text = setEvents(text, events);
  }

  const check = validateText(text, registry);
  if (!check.ok) {
    throw new CliError("E_INTERNAL", outFile, `生成した下書きが検証を通りませんでした: ${check.issues[0]?.message ?? ""}`);
  }

  const absOut = resolve(outFile);
  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, text, "utf8");

  const payload = {
    version: 1,
    out: outFile,
    ref: basename(refFile),
    preset: basePreset.name,
    motionKind: report.motionKind,
    loop: basePreset.loop,
    size: targetSize,
    frames: targetFrames,
    fps: targetFps,
    palette: paletteHexes,
    recoloredChanges: recoloredCount,
    events,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    console.log(`draft 生成しました → ${outFile}（ベース: ${basePreset.name}、参考: ${basename(refFile)}）`);
    console.log(
      formatTable([
        ["項目", "値"],
        ["推定モーション", `${report.motionKind}（${report.loopLikely ? "ループ傾向" : "単発傾向"}）`],
        ["キャンバス", `${targetSize[0]}×${targetSize[1]} / ${targetFrames} フレーム / ${targetFps} fps`],
        ["転写パレット", paletteHexes.join("  ") || "なし"],
        ["配置イベント", events.map((e) => `f${e.frame}:${e.name}`).join("、") || "なし"],
      ]),
    );
  }
  return 0;
}
