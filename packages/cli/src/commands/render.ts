import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import {
  compileGraph,
  constParams,
  parseColor,
  parseJson,
  registry,
  sheetCell,
  sheetLayout,
  sheetOptions,
  suggest,
  validateText,
  type CompiledCanvas,
  type CompiledGraph,
  type CompiledNode,
  type JsonValue,
  type ResolvedValue,
  type ValidateResult,
} from "@fxgraph/core";
import { RenderSession } from "../browser";
import { composeContactSheet, composeSheet, premultiplyFrame, scaleFrame } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { encodeGif } from "../gif";
import { ImageStore } from "../images";
import { encodePng } from "../png";
import { formatStatsJson, frameStats, loopSeam, renderWarnings, type LoopSeam, type RenderWarning } from "../stats";

function parseScale(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const scale = Number(text);
  if (!Number.isInteger(scale) || scale < 1 || scale > 64) {
    throw new CliError("E_ARGS", "--scale", `--scale は 1〜64 の整数です（実際は ${text}）。`);
  }
  return scale;
}

function parseBackground(text: string | undefined): [number, number, number] | undefined {
  if (text === undefined) return undefined;
  const color = parseColor(text.startsWith("#") ? text : `#${text}`);
  if (!color) {
    throw new CliError("E_ARGS", "--bg", `--bg は #rrggbb などの色です（実際は ${text}）。`, "`--bg '#ffffff'` のように、引用符で囲んで書く。");
  }
  return [Math.round(color[0] * 255), Math.round(color[1] * 255), Math.round(color[2] * 255)];
}

interface Override {
  name: string;
  /** コマンドラインに書かれたままの値。表示に使う。 */
  text: string;
  value: JsonValue;
}

/** `--set 名前=値` を読む。値は、数値、true / false、#rrggbb などの色、x,y（vec2）。 */
function parseOverrides(list: readonly string[]): Override[] {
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

/**
 * グラフの params を、--set の値に置き換えたものを返す。元の JSON は変えない。
 * グラフファイルは書き換えない。スライダーを動かしたときの絵を、ファイルを触らずに確かめるためのもの。
 */
function applyOverrides(json: JsonValue, overrides: readonly Override[]): JsonValue {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return json;
  const source = json.params;
  const params: Record<string, JsonValue> = typeof source === "object" && source !== null && !Array.isArray(source) ? { ...source } : {};
  for (const { name, value } of overrides) {
    const current = params[name];
    if (current === undefined) {
      const names = Object.keys(params);
      const near = suggest(name, names);
      const list = names.length > 0 ? `あるのは ${names.join("、")} です。` : "このグラフに params はありません。";
      throw new CliError("E_ARGS", "--set", `params に "${name}" はありません。${list}`, near ? `--set ${near}=… と書く。` : undefined);
    }
    // 長い書き方（{ "type": ..., "value": ... }）なら value だけを、短い書き方なら値そのものを置き換える。
    params[name] = typeof current === "object" && current !== null && !Array.isArray(current) ? { ...current, value } : value;
  }
  return { ...json, params };
}

/** 検証する。--set があれば、params を置き換えてから検証する。 */
function validate(file: string, images: ImageStore, overrides: readonly Override[]): ValidateResult {
  const text = readGraphFile(file);
  const options = { image: images.info };
  const parsed = overrides.length > 0 ? parseJson(text) : null;
  // JSON として読めないときは、ふつうの検証に任せて、構文エラーを出す。
  if (!parsed || parsed.value === undefined) return validateText(text, registry, options);
  const json = applyOverrides(parsed.value, overrides);
  const compiled = compileGraph(json, registry, options);
  const issues = [...parsed.issues, ...compiled.issues];
  const ok = !issues.some((issue) => issue.severity === "error");
  return { ok, issues, graph: ok ? compiled.graph : null, parts: compiled.parts, json };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
}

/** 書き出したファイル 1 つ。標準出力の表の 1 行になる。 */
interface Written {
  path: string;
  size: string;
  note: string;
}

interface OutputContext {
  node: CompiledNode;
  params: Record<string, ResolvedValue>;
  frames: readonly Uint8Array[];
  canvas: CompiledCanvas;
  outDir: string;
  /** 出力ファイルの名前の元。グラフファイルの名前から拡張子を除いたもの。 */
  name: string;
  /** グラフファイルの名前。メタデータに書く。 */
  source: string;
}

function int(params: Record<string, ResolvedValue>, name: string, fallback: number): number {
  const value = params[name];
  return typeof value === "number" ? value : fallback;
}

/** output.spritesheet。シートの PNG と、各フレームの位置を書いた JSON（SPEC 11 章）。 */
function writeSpritesheet({ node, params, frames, canvas, outDir, name, source }: OutputContext): Written[] {
  const premultiplied = params.premultiplied === true;
  const layout = sheetLayout(canvas.frames, canvas.width, canvas.height, sheetOptions(params));
  const sheet = composeSheet(frames, canvas.width, canvas.height, layout, premultiplied);
  const pngPath = join(outDir, `${name}.sheet.png`);
  const jsonPath = join(outDir, `${name}.sheet.json`);
  writeFileSync(pngPath, encodePng(sheet.width, sheet.height, sheet.data));

  const rects = frames.map((_, index) => {
    const [x, y] = sheetCell(layout, index);
    return `    [${x}, ${y}, ${layout.cellWidth}, ${layout.cellHeight}]`;
  });
  const fields = [
    `"image": ${JSON.stringify(basename(pngPath))}`,
    `"source": ${JSON.stringify(source)}`,
    `"size": [${sheet.width}, ${sheet.height}]`,
    `"frameSize": [${layout.cellWidth}, ${layout.cellHeight}]`,
    `"frames": ${canvas.frames}`,
    `"columns": ${layout.columns}`,
    `"rows": ${layout.rows}`,
    `"padding": ${layout.padding}`,
    `"margin": ${layout.margin}`,
    `"scale": ${layout.scale}`,
    `"premultiplied": ${premultiplied}`,
    `"fps": ${canvas.fps}`,
    `"loop": ${canvas.loop}`,
    `"rects": [\n${rects.join(",\n")}\n  ]`,
  ];
  writeFileSync(jsonPath, `{\n${fields.map((field) => `  ${field}`).join(",\n")}\n}\n`);

  const options = [layout.scale > 1 ? `${layout.scale} 倍` : "", premultiplied ? "プリマルチプライド" : ""].filter(Boolean).join("、");
  return [
    { path: pngPath, size: `${sheet.width}×${sheet.height}`, note: `成果物（${node.type} "${node.id}"）。${layout.columns} 列 × ${layout.rows} 行${options ? `、${options}` : ""}` },
    { path: jsonPath, size: "", note: "シートの並べ方と、各フレームの位置（rects）" },
  ];
}

/** output.gif。確認用のアニメーション GIF。 */
function writeGif({ node, params, frames, canvas, outDir, name }: OutputContext): Written[] {
  const scale = int(params, "scale", 1);
  // 色はプリマルチプライドで持っている。アルファが 0.5 未満なら、透明な GIF にする。
  const color = Array.isArray(params.background) ? (params.background as readonly number[]) : [0, 0, 0, 0];
  const alpha = color[3] ?? 0;
  const background = alpha < 0.5 ? null : ([0, 1, 2].map((i) => Math.round(Math.min(1, (color[i] ?? 0) / alpha) * 255)) as [number, number, number]);
  // GIF の表示時間は 1/100 秒単位。2 未満はブラウザが別の値に読み替えるので、2 を下限にする。
  const delayCs = Math.max(2, Math.round(100 / canvas.fps));
  const path = join(outDir, `${name}.gif`);
  const gif = encodeGif({
    width: canvas.width * scale,
    height: canvas.height * scale,
    frames: frames.map((frame) => scaleFrame(frame, canvas.width, canvas.height, scale)),
    delayCs,
    repeat: params.repeat !== false,
    background,
  });
  writeFileSync(path, gif);
  const kind = background ? "背景つき" : "透明";
  return [{ path, size: `${canvas.width * scale}×${canvas.height * scale}`, note: `確認用の GIF（${node.type} "${node.id}"）。${kind}、1 フレーム ${delayCs}/100 秒` }];
}

/** output.sequence。フレームごとに 1 枚の PNG と、その一覧。 */
function writeSequence({ node, params, frames, canvas, outDir, name, source }: OutputContext): Written[] {
  const scale = int(params, "scale", 1);
  const premultiplied = params.premultiplied === true;
  const start = int(params, "startIndex", 0);
  const digits = int(params, "digits", 0) || (start + frames.length - 1 >= 100 ? 3 : 2);
  const dirName = `${name}.frames`;
  const dir = join(outDir, dirName);
  mkdirSync(dir, { recursive: true });
  // 前回の連番を消す。フレーム数を減らしたときに、古い番号のファイルが残らないようにする。
  const own = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_\\d+\\.png$`);
  for (const entry of readdirSync(dir)) {
    if (own.test(entry)) rmSync(join(dir, entry));
  }
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  const files = frames.map((frame, index) => {
    const fileName = `${name}_${String(start + index).padStart(digits, "0")}.png`;
    const scaled = scaleFrame(frame, canvas.width, canvas.height, scale);
    writeFileSync(join(dir, fileName), encodePng(width, height, premultiplied ? premultiplyFrame(scaled) : scaled));
    return `${dirName}/${fileName}`;
  });
  const jsonPath = join(outDir, `${name}.frames.json`);
  const fields = [
    `"source": ${JSON.stringify(source)}`,
    `"frameSize": [${width}, ${height}]`,
    `"frames": ${frames.length}`,
    `"scale": ${scale}`,
    `"premultiplied": ${premultiplied}`,
    `"fps": ${canvas.fps}`,
    `"loop": ${canvas.loop}`,
    `"files": [\n${files.map((file) => `    ${JSON.stringify(file)}`).join(",\n")}\n  ]`,
  ];
  writeFileSync(jsonPath, `{\n${fields.map((field) => `  ${field}`).join(",\n")}\n}\n`);
  return [
    { path: `${dir}/`, size: `${frames.length} 枚`, note: `連番の PNG（${node.type} "${node.id}"）。${basename(files[0]!)} 〜 ${basename(files[files.length - 1]!)}、各 ${width}×${height}` },
    { path: jsonPath, size: "", note: "連番のファイルの一覧" },
  ];
}

const WRITERS: Record<string, (context: OutputContext) => Written[]> = {
  "output.spritesheet": writeSpritesheet,
  "output.gif": writeGif,
  "output.sequence": writeSequence,
};

/** --node で指定されたノードを確かめる。 */
function checkTargets(graph: CompiledGraph, ids: readonly string[]): void {
  for (const id of ids) {
    // 部品を使っているノードの ID は、その部品の出力にするノードを指す（SPEC 2.6）。
    const node = graph.nodes[graph.instances[id]?.out ?? id];
    const candidates = [
      ...Object.values(graph.nodes)
        .filter((candidate) => registry.get(candidate.type)?.impl.kind !== "output")
        .map((candidate) => candidate.id),
      ...Object.keys(graph.instances),
    ];
    if (!node) {
      const near = suggest(id, candidates);
      throw new CliError("E_ARGS", "--node", `"${id}" というノードはありません。あるのは ${candidates.join("、")} です。`, near ? `--node ${near} と書く。` : undefined);
    }
    if (registry.get(node.type)?.impl.kind === "output") {
      throw new CliError("E_ARGS", "--node", `"${id}" は出力ノードなので、--node には指定できません。`, "--node を外すと、最終出力を描く。");
    }
  }
}

function printStats(stats: readonly ReturnType<typeof frameStats>[]): void {
  console.log("フレームごとの統計（coverage: 絵のある画素の割合。薄いにじみも数える、solid: アルファ 0.5 以上の割合。はっきり見える大きさ、");
  console.log("white: 白く飛んだ画素の割合、bbox: 絵を囲む矩形 x0,y0-x1,y1、edge: 端に達している）:");
  console.log(
    formatTable([
      ["frame", "coverage", "solid", "white", "bbox", "maxAlpha", "edge"],
      ...stats.map((frame) => [
        String(frame.frame),
        frame.coverage.toFixed(4),
        frame.solid.toFixed(4),
        frame.white.toFixed(4),
        frame.bbox ? `${frame.bbox[0]},${frame.bbox[1]}-${frame.bbox[2]},${frame.bbox[3]}` : "なし",
        frame.maxAlpha.toFixed(3),
        frame.touchesEdge ? "端" : "",
      ]),
    ]),
  );
}

/** `fxgraph render <file> [--out <dir>] [--scale <n>] [--bg <color>] [--node <id>]... [--set <名前>=<値>]...`（SPEC 10.2、11 章）。 */
export async function runRender(args: string[]): Promise<number> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      scale: { type: "string" },
      bg: { type: "string" },
      node: { type: "string", multiple: true },
      set: { type: "string", multiple: true },
    },
    allowPositionals: true,
  });
  const file = positionals[0];
  if (!file || positionals.length > 1) {
    throw new CliError("E_ARGS", "render", "グラフファイルを 1 つ指定します。", "`fxgraph render <file> [--out <dir>] [--scale <n>] [--bg <color>] [--node <id>] [--set <名前>=<値>]` の形で実行する。");
  }
  const scale = parseScale(values.scale);
  const background = parseBackground(values.bg);
  const targets = values.node ?? [];
  const overrides = parseOverrides(values.set ?? []);
  const overrideText = overrides.map(({ name, text }) => `${name}=${text}`).join("、");

  // 1. 検証。エラーがあれば描画しない。画像（image.load）もここで読む。
  const images = new ImageStore(file);
  const result = validate(file, images, overrides);
  for (const issue of result.issues) console.log(formatIssue(issue));
  if (!result.ok || !result.graph || result.json === undefined) {
    const { errors, warnings } = countIssues(result.issues);
    console.log(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。描画していません。`);
    return 1;
  }
  const graph = result.graph;
  checkTargets(graph, targets);
  const { canvas } = graph;
  const { width, height, frames: frameCount, loop } = canvas;

  // 2. 描画。全フレームを RGBA のバイト列で受け取る。--node があれば、そのノードの出力を描く。
  const launchStarted = performance.now();
  const session = await RenderSession.launch();
  const passes: { node: string | null; frames: Uint8Array[] }[] = [];
  let rendererName = "";
  let floatTargets = true;
  let drawStarted = launchStarted;
  try {
    const encoded = images.encoded();
    for (const node of targets.length > 0 ? targets : [null]) {
      const opened = await session.open(result.json, { images: encoded, ...(node !== null ? { node } : {}) });
      rendererName = opened.renderer;
      floatTargets = opened.floatTargets;
      if (passes.length === 0) drawStarted = performance.now();
      const frames: Uint8Array[] = [];
      for (let i = 0; i < frameCount; i++) frames.push(await session.renderFrame(i));
      passes.push({ node, frames });
    }
  } finally {
    await session.close();
  }
  const drawEnded = performance.now();

  // 3. 書き出し。
  const name = basename(file).replace(/\.fx\.json$|\.json$/, "");
  const outDir = values.out ?? join("out", name);
  const contactOptions = { ...(scale ? { scale } : {}) };
  const sections: { title: string; written: Written[]; stats: ReturnType<typeof frameStats>[]; warnings: RenderWarning[]; seam: LoopSeam | null }[] = [];
  try {
    mkdirSync(outDir, { recursive: true });
    for (const { node, frames } of passes) {
      const stats = frames.map((frame, i) => frameStats(i, frame, width, height));
      const seam = loop ? loopSeam(frames) : null;
      // 途中のノード（--node）は、消す前の絵なので、最後まで見えているのが普通。W_ENDS_VISIBLE は出さない。
      // 端で切れていること（W_CLIPPED）は、途中のノードでも原因の手がかりになるので、出す。
      const warnings: RenderWarning[] = renderWarnings(stats, loop, seam).filter((warning) => node === null || warning.code !== "W_ENDS_VISIBLE");
      if (!floatTargets) {
        warnings.push({
          code: "W_NO_FLOAT",
          message: "この環境では float のテクスチャに描けないため、8 ビットで描画しました。1.0 を超える値（グローの白飛びなど）が途中で切り詰められます。",
        });
      }

      // コンタクトシートは、暗い背景と明るい背景の 2 枚を必ず出す。--bg は 1 枚目の背景を変える。
      // --node と --set は確認用。成果物と取り違えないように、ファイル名を変える。
      const prefix = `${node === null ? name : `${name}.node.${node}`}${overrides.length > 0 ? ".set" : ""}`;
      const dark = composeContactSheet(frames, width, height, { ...contactOptions, ...(background ? { background } : {}) });
      const light = composeContactSheet(frames, width, height, { ...contactOptions, theme: "light" });
      const darkPath = join(outDir, `${prefix}.contact.png`);
      const lightPath = join(outDir, `${prefix}.contact.light.png`);
      writeFileSync(darkPath, encodePng(dark.width, dark.height, dark.data));
      writeFileSync(lightPath, encodePng(light.width, light.height, light.data));
      const grid = `${dark.layout.columns} 列 × ${dark.layout.rows} 行、${dark.layout.scale} 倍。左上の数字がフレーム番号`;
      const written: Written[] = [
        { path: darkPath, size: `${dark.width}×${dark.height}`, note: `確認用（${background ? "--bg の背景" : "暗い背景"}）。${grid}` },
        { path: lightPath, size: `${light.width}×${light.height}`, note: "確認用（明るい背景）。同じ並び" },
      ];

      if (node === null && overrides.length === 0) {
        for (const output of graph.outputs) {
          const writer = WRITERS[output.type];
          if (!writer) throw new CliError("E_RENDER", `nodes.${output.id}`, `出力ノード ${output.type} の書き出しが実装されていません。`, undefined, 2);
          written.push(...writer({ node: output, params: constParams(output.params), frames, canvas, outDir, name, source: basename(file) }));
        }
        const statsPath = join(outDir, `${name}.stats.json`);
        writeFileSync(statsPath, formatStatsJson(stats, warnings, seam));
        written.push({ path: statsPath, size: "", note: "フレームごとの統計と警告" });
      }
      // 部品を使っているノードは、部品の出力を描いている（SPEC 2.6）。種類は「part.<部品の名前>」と出す。
      const instance = node === null ? undefined : graph.instances[node];
      const type = node === null ? "" : instance ? `part.${instance.part}` : graph.nodes[node]!.type;
      const what = node === null ? `rendered ${file}` : `rendered ${file} のノード "${node}"（${type}）の出力`;
      const withSet = overrides.length > 0 ? `、--set ${overrideText}` : "";
      sections.push({ title: `${what}（${width}×${height}、${frameCount} フレーム、loop ${loop}${withSet}）`, written, stats, warnings, seam });
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("E_WRITE", outDir, `出力を書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  const ended = performance.now();

  // 4. 要約。Claude はこの出力とコンタクトシートだけで次の修正を決める。
  // 所要時間は標準出力にだけ出す。ファイルに書くと、出力がバイト単位で一致しなくなる。
  for (const section of sections) {
    console.log(section.title);
    console.log(formatTable(section.written.map((item) => [item.path, item.size, item.note])));
    console.log("");
    printStats(section.stats);
    if (section.seam) {
      console.log(`ループの継ぎ目: 最後→最初のフレームの変化 ${section.seam.seam}、隣り合うフレームの変化（中央値）${section.seam.typical}。大きく違うと、継ぎ目で絵が跳ぶ。`);
    }
    console.log("");
    if (section.warnings.length === 0) {
      console.log("警告: なし");
    } else {
      for (const warning of section.warnings) console.log(formatIssue({ severity: "warning", path: "", ...warning }));
    }
    console.log("");
  }
  if (targets.length > 0 || overrides.length > 0) {
    const flags = [targets.length > 0 ? "--node" : "", overrides.length > 0 ? "--set" : ""].filter(Boolean).join(" と ");
    console.log(`${flags} を付けたので、成果物（スプライトシートなど）は書き出していません。外すと書き出します。${overrides.length > 0 ? "グラフファイルは変えていません。" : ""}`);
    console.log("");
  }
  console.log(
    `所要時間: ${seconds(ended - started)}（ブラウザの起動 ${seconds(drawStarted - launchStarted)}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`,
  );
  return 0;
}
