import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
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
import { EXPORT_FORMATS, exportFiles, findGodotProject, sheetJson, type ExportFormat, type ExportSheet } from "../export";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { encodeGif } from "../gif";
import { ImageStore } from "../images";
import { encodePng, pngSize } from "../png";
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

type JsonObject = { [key: string]: JsonValue };

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** PNG の大きさ。読めなければ null。 */
function imageSize(path: string): { width: number; height: number } | null {
  try {
    return pngSize(readFileSync(path));
  } catch {
    return null;
  }
}

/** 差し替える画像の指定（--image、--image-node）。 */
interface Replace {
  /** 差し替える画像のパス。 */
  image: string;
  /** 差し替える image.load のノード ID。なければ、グラフに 1 つだけある image.load。 */
  node: string | undefined;
}

/**
 * グラフの image.load が読む画像を、別の画像に差し替えたものを返す（SPEC 14.6「一括適用」）。元の JSON は変えない。グラフファイルは書き換えない。
 * 等倍で置く（fit が none）なら、キャンバスの大きさを、画像の大きさの差だけ変える。縁取りやにじみのための余白を、そのまま保つ。
 */
function applyImage(json: JsonValue, file: string, replace: Replace): JsonValue {
  // 形が違うときは、ふつうの検証に任せて、誤りを出す。
  if (!isObject(json) || !isObject(json.nodes)) return json;
  const nodes = json.nodes;
  const loaders = Object.keys(nodes).filter((id) => {
    const node = nodes[id];
    return isObject(node) && node.type === "image.load";
  });
  const list = loaders.length > 0 ? `あるのは ${loaders.join("、")} です。` : "このグラフに image.load はありません。";
  let id = replace.node;
  if (id !== undefined) {
    if (!loaders.includes(id)) {
      const near = suggest(id, loaders);
      throw new CliError("E_ARGS", "--image-node", `${file} に、"${id}" という image.load のノードはありません。${list}`, near ? `--image-node ${near} と書く。` : undefined);
    }
  } else if (loaders.length === 1) {
    id = loaders[0]!;
  } else if (loaders.length === 0) {
    throw new CliError("E_ARGS", "--image", `${file} に、image.load のノードがありません。--image は、image.load が読む画像を差し替えます。`);
  } else {
    throw new CliError("E_ARGS", "--image", `${file} に、image.load のノードが ${loaders.length} 個あります（${loaders.join("、")}）。どれを差し替えるかが、決まりません。`, "--image-node <ノード ID> で、差し替えるノードを選ぶ。");
  }
  const node = nodes[id] as JsonObject;
  const baseDir = dirname(resolve(file));
  // グラフに書けるのは、グラフファイルのあるフォルダからの相対パス（SPEC 3.5）。
  const path = relative(baseDir, resolve(replace.image)).split(sep).join("/");

  let canvas = json.canvas;
  const size = isObject(canvas) ? canvas.size : undefined;
  if ((node.fit === undefined || node.fit === "none") && typeof node.path === "string" && isObject(canvas) && Array.isArray(size) && typeof size[0] === "number" && typeof size[1] === "number") {
    const before = imageSize(resolve(baseDir, node.path));
    const after = imageSize(resolve(replace.image));
    if (!before) {
      throw new CliError(
        "E_IMAGE",
        `nodes.${id}.path`,
        `グラフに書いてある画像 "${node.path}" を読めないので、キャンバスの余白が分かりません（差し替えた画像に合わせて、キャンバスの大きさを変えるのに使います）。`,
        "グラフに書いてある画像を、その場所に置く。",
      );
    }
    // 差し替える画像が読めないときは、検証が E_IMAGE を出す。
    if (after) {
      const columns = typeof node.columns === "number" && node.columns >= 1 ? node.columns : 1;
      const rows = typeof node.rows === "number" && node.rows >= 1 ? node.rows : 1;
      const cell = (image: { width: number; height: number }): [number, number] => [Math.round(image.width / columns), Math.round(image.height / rows)];
      const [oldWidth, oldHeight] = cell(before);
      const [newWidth, newHeight] = cell(after);
      canvas = { ...canvas, size: [size[0] + newWidth - oldWidth, size[1] + newHeight - oldHeight] };
    }
  }
  return { ...json, ...(canvas !== undefined ? { canvas } : {}), nodes: { ...nodes, [id]: { ...node, path } } };
}

/** 検証する。--set があれば、params を置き換えてから、--image があれば、画像を差し替えてから検証する。 */
function validate(file: string, images: ImageStore, overrides: readonly Override[], replace: Replace | null): ValidateResult {
  const text = readGraphFile(file);
  const options = { image: images.info };
  const parsed = overrides.length > 0 || replace ? parseJson(text) : null;
  // JSON として読めないときは、ふつうの検証に任せて、構文エラーを出す。
  if (!parsed || parsed.value === undefined) return validateText(text, registry, options);
  const withParams = overrides.length > 0 ? applyOverrides(parsed.value, overrides) : parsed.value;
  const json = replace ? applyImage(withParams, file, replace) : withParams;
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
  /** output.spritesheet のシート。出力ノードの書き出しと、--export が、同じものを使う。そのノードがなければ null。 */
  sheet: ExportSheet | null;
}

function int(params: Record<string, ResolvedValue>, name: string, fallback: number): number {
  const value = params[name];
  return typeof value === "number" ? value : fallback;
}

/** スプライトシートの PNG と、その並べ方。出力ノードの書き出しと、ゲームへの書き出し（--export）が、同じものを使う。 */
function buildSheet({ params, frames, canvas, name }: Pick<OutputContext, "params" | "frames" | "canvas" | "name">): ExportSheet {
  const premultiplied = params.premultiplied === true;
  const layout = sheetLayout(canvas.frames, canvas.width, canvas.height, sheetOptions(params));
  const sheet = composeSheet(frames, canvas.width, canvas.height, layout, premultiplied);
  return {
    name,
    png: encodePng(sheet.width, sheet.height, sheet.data),
    width: sheet.width,
    height: sheet.height,
    rects: frames.map((_, index): [number, number, number, number] => [...sheetCell(layout, index), layout.cellWidth, layout.cellHeight]),
    layout,
    premultiplied,
    fps: canvas.fps,
    loop: canvas.loop,
  };
}

/** output.spritesheet。シートの PNG と、各フレームの位置を書いた JSON（SPEC 11 章）。 */
function writeSpritesheet(context: OutputContext): Written[] {
  const { node, outDir, name, source } = context;
  const sheet = context.sheet ?? buildSheet(context);
  const { layout, premultiplied } = sheet;
  const pngPath = join(outDir, `${name}.sheet.png`);
  const jsonPath = join(outDir, `${name}.sheet.json`);
  writeFileSync(pngPath, sheet.png);
  writeFileSync(jsonPath, sheetJson(sheet, basename(pngPath), source));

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

/** `--format` を読む。書けるのは、sheet、texturepacker、godot（SPEC 14.6）。 */
function parseFormat(text: string | undefined): ExportFormat {
  if (text === undefined) return "sheet";
  const format = EXPORT_FORMATS.find((candidate) => candidate === text);
  if (format) return format;
  const near = suggest(text, EXPORT_FORMATS);
  throw new CliError("E_ARGS", "--format", `--format に "${text}" という形式はありません。あるのは ${EXPORT_FORMATS.join("、")} です。`, near ? `--format ${near} と書く。` : undefined);
}

/** ゲームへの書き出し（--export）の指定。 */
interface ExportTarget {
  dir: string;
  format: ExportFormat;
  /** Godot の形式で、書き出し先を指す `res://` のパス。ほかの形式では null。 */
  resDir: string | null;
}

/**
 * `--export` と `--format` を確かめる（SPEC 14.6）。描画の前に呼ぶ。描いた後で、書き出せないと分かるのを避ける。
 * `--export` がなければ null。グラフごとの確認（output.spritesheet があるか）は、`checkExportGraph`。
 */
function parseExport(dir: string | undefined, formatText: string | undefined, confirming: boolean): ExportTarget | null {
  if (dir === undefined) {
    if (formatText !== undefined) throw new CliError("E_ARGS", "--format", "--format は、--export と一緒に使います。", "`--export <ゲームの素材のフォルダ> --format godot` のように書く。");
    return null;
  }
  const format = parseFormat(formatText);
  if (confirming) {
    throw new CliError("E_ARGS", "--export", "--export は、--node や --set と一緒には使えません。", "--node と --set は確認用で、成果物を書き出さない。外してから --export を付ける。");
  }
  if (format !== "godot") return { dir, format, resDir: null };
  const project = findGodotProject(dir);
  if (!project) {
    throw new CliError(
      "E_EXPORT",
      "--export",
      `${resolve(dir)} は、Godot のプロジェクトの中にありません（上のフォルダに project.godot がない）。Godot の形式は、絵の場所を res:// からのパスで書くので、プロジェクトの場所が要ります。`,
      "--export を、project.godot のあるフォルダか、その下のフォルダにする。",
    );
  }
  return { dir, format, resDir: project.resDir };
}

/** ゲームへ書き出せるグラフかを確かめる。書き出すのは、output.spritesheet のシート。 */
function checkExportGraph(graph: CompiledGraph, file: string): void {
  if (graph.outputs.some((output) => output.type === "output.spritesheet")) return;
  throw new CliError("E_EXPORT", file, "このグラフには output.spritesheet がありません。ゲームへ書き出すのは、スプライトシートです。", '"out": { "type": "output.spritesheet", "in": "<最後のノードの ID>" } を足す。');
}

/** ブラウザを、要るときに 1 回だけ起動して、使い回す。複数のグラフを描くとき、見張るときに、起動を繰り返さない。 */
class Sessions {
  private session: RenderSession | null = null;

  /** ownSignals は、Ctrl+C を、自分で受けるか（見張っているとき。描きかけを終えてから、終了コード 0 で終わる）。 */
  constructor(private readonly ownSignals: boolean) {}

  /** launched は、この呼び出しで起動したか。 */
  async get(): Promise<{ session: RenderSession; launched: boolean }> {
    if (this.session) return { session: this.session, launched: false };
    this.session = await RenderSession.launch({ ownSignals: this.ownSignals });
    return { session: this.session, launched: true };
  }

  async close(): Promise<void> {
    const session = this.session;
    this.session = null;
    await session?.close();
  }
}

/** 描き方の指定。どのグラフにも、同じものを使う。 */
interface RenderOptions {
  scale: number | undefined;
  background: [number, number, number] | undefined;
  targets: readonly string[];
  overrides: readonly Override[];
  /** --out。グラフが 1 つのときだけ。なければ、out/<名前>/。 */
  out: string | undefined;
  exportTo: ExportTarget | null;
  /** --image-node。画像を差し替える image.load のノード ID。 */
  imageNode: string | undefined;
  /** 見張っているとき。標準出力を、1 回の描き直しにつき数行に縮める。 */
  compact: boolean;
}

/** 描くもの 1 つ。グラフと、差し替える画像（一括適用のとき。SPEC 14.6）。 */
interface Job {
  file: string;
  /** 出力するファイルの名前の元。グラフの名前。画像を差し替えるときは、「<画像の名前>-<グラフの名前>」。 */
  name: string;
  /** 差し替える画像（--image）。なければ null。 */
  image: string | null;
}

/** 標準出力に出す、描くものの呼び方。 */
function jobLabel(job: Job): string {
  return job.image === null ? job.file : `${job.file}（画像 ${job.image}）`;
}

/** 出力ファイルの名前の元。グラフファイルの名前から、拡張子を除いたもの。 */
function graphName(file: string): string {
  return basename(file).replace(/\.fx\.json$|\.json$/, "");
}

/** 時刻（HH:MM:SS）。見張っているときの、標準出力にだけ出す。 */
function clock(): string {
  return new Date().toTimeString().slice(0, 8);
}

/**
 * グラフを 1 つ、検証して、描いて、書き出す。終了コード（0 成功、1 検証エラー）と、読み込んだ画像のパスを返す。
 * 引数の誤り、描画時の失敗は、CliError を投げる。
 */
async function renderGraph(job: Job, options: RenderOptions, sessions: Sessions): Promise<{ code: number; images: string[] }> {
  const { file, name } = job;
  const label = jobLabel(job);
  const started = performance.now();
  const { scale, background, targets, overrides, exportTo, compact } = options;
  const overrideText = overrides.map(({ name, text }) => `${name}=${text}`).join("、");

  // 1. 検証。エラーがあれば描画しない。画像（image.load）もここで読む。
  const images = new ImageStore(file);
  const result = validate(file, images, overrides, job.image === null ? null : { image: job.image, node: options.imageNode });
  for (const issue of result.issues) console.log(formatIssue(issue));
  if (!result.ok || !result.graph || result.json === undefined) {
    const { errors, warnings } = countIssues(result.issues);
    const kept = compact && exportTo ? "前に書き出したファイルは、そのままです。" : "";
    console.log(`${compact ? `${clock()} ` : ""}ng ${label}（エラー ${errors} 件、警告 ${warnings} 件）。描画していません。${kept}`);
    return { code: 1, images: images.files() };
  }
  const graph = result.graph;
  checkTargets(graph, targets);
  if (exportTo) checkExportGraph(graph, file);
  const { canvas } = graph;
  const { width, height, frames: frameCount, loop } = canvas;

  // 2. 描画。全フレームを RGBA のバイト列で受け取る。--node があれば、そのノードの出力を描く。
  const launchStarted = performance.now();
  const { session, launched } = await sessions.get();
  const passes: { node: string | null; frames: Uint8Array[] }[] = [];
  let rendererName = "";
  let floatTargets = true;
  let drawStarted = launchStarted;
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
  const drawEnded = performance.now();

  // 3. 書き出し。
  const outDir = options.out ?? join("out", name);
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
        const source = basename(file);
        const sheetNode = graph.outputs.find((output) => output.type === "output.spritesheet");
        const sheet = sheetNode ? buildSheet({ params: constParams(sheetNode.params), frames, canvas, name }) : null;
        for (const output of graph.outputs) {
          const writer = WRITERS[output.type];
          if (!writer) throw new CliError("E_RENDER", `nodes.${output.id}`, `出力ノード ${output.type} の書き出しが実装されていません。`, undefined, 2);
          written.push(...writer({ node: output, params: constParams(output.params), frames, canvas, outDir, name, source, sheet }));
        }
        const statsPath = join(outDir, `${name}.stats.json`);
        writeFileSync(statsPath, formatStatsJson(stats, warnings, seam));
        written.push({ path: statsPath, size: "", note: "フレームごとの統計と警告" });

        // ゲームへの書き出し（SPEC 14.6）。成果物だけを、取り込み形式で、ゲームの素材のフォルダへ置く。確認用の画像は置かない。
        if (exportTo && sheet) {
          try {
            mkdirSync(exportTo.dir, { recursive: true });
            for (const item of exportFiles(exportTo.format, sheet, { source, resDir: exportTo.resDir })) {
              const path = join(exportTo.dir, item.name);
              writeFileSync(path, item.data);
              written.push({ path, size: item.name.endsWith(".png") ? `${sheet.width}×${sheet.height}` : "", note: item.note });
            }
          } catch (error) {
            throw new CliError("E_WRITE", exportTo.dir, `ゲームへの書き出しを、書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
          }
        }
      }
      // 部品を使っているノードは、部品の出力を描いている（SPEC 2.6）。種類は「part.<部品の名前>」と出す。
      const instance = node === null ? undefined : graph.instances[node];
      const type = node === null ? "" : instance ? `part.${instance.part}` : graph.nodes[node]!.type;
      const what = node === null ? `rendered ${label}` : `rendered ${file} のノード "${node}"（${type}）の出力`;
      const withSet = overrides.length > 0 ? `、--set ${overrideText}` : "";
      sections.push({ title: `${what}（${width}×${height}、${frameCount} フレーム、loop ${loop}${withSet}）`, written, stats, warnings, seam });
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("E_WRITE", outDir, `出力を書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  const ended = performance.now();

  // 見張っているときは、1 行にまとめる。警告は、そのまま出す。
  if (compact) {
    const section = sections[0]!;
    const exported = section.written.filter((item) => item.note.startsWith("ゲーム用")).map((item) => item.path);
    console.log(`${clock()} rendered ${label} → ${exported.length > 0 ? exported.join("、") : `${outDir}/`}（${seconds(ended - started)}）`);
    for (const warning of section.warnings) console.log(formatIssue({ severity: "warning", path: "", ...warning }));
    return { code: 0, images: images.files() };
  }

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
  const launch = launched ? `ブラウザの起動 ${seconds(drawStarted - launchStarted)}` : "ブラウザは起動済み";
  console.log(`所要時間: ${seconds(ended - started)}（${launch}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`);
  return { code: 0, images: images.files() };
}

/** 見張るときの、変更を見に行く間隔（ミリ秒）。 */
const POLL_MS = 250;
/** 変更を見つけてから、描き始めるまでに待つ時間（ミリ秒）。書いている途中のファイルを、読まないため。 */
const SETTLE_MS = 60;

const USAGE =
  "`fxgraph render <file または フォルダ>... [--out <dir>] [--scale <n>] [--bg <color>] [--node <id>] [--set <名前>=<値>] [--export <dir> [--format <形式>]] [--image <PNG または フォルダ>] [--watch]` の形で実行する。";

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** フォルダなら、直下の、名前が ending で終わるファイルを、名前の順に並べる。ファイルなら、そのまま。同じファイルは、1 つにまとめる。 */
function expandPaths(inputs: readonly string[], ending: RegExp): string[] {
  const files = inputs.flatMap((input) =>
    isDirectory(input)
      ? readdirSync(input)
          .filter((entry) => ending.test(entry))
          .sort()
          .map((entry) => join(input, entry))
      : [input],
  );
  return [...new Set(files.map((file) => resolve(file)))].map((absolute) => files.find((file) => resolve(file) === absolute)!);
}

/**
 * 引数を、描くものの一覧にする。
 * グラフ（inputs）は、グラフファイルか、フォルダ。フォルダは、直下の `*.fx.json` を、名前の順に並べる。
 * 画像（imageInputs。--image）があれば、1 つのグラフを、画像ごとに描く。画像も、PNG か、フォルダ（直下の `*.png`）。
 * 出力するファイルの名前が同じになるものが 2 つあれば、エラー。
 */
function expandJobs(inputs: readonly string[], imageInputs: readonly string[]): Job[] {
  const graphs = expandPaths(inputs, /\.fx\.json$/);
  let jobs: Job[];
  if (imageInputs.length === 0) {
    jobs = graphs.map((file) => ({ file, name: graphName(file), image: null }));
  } else {
    const file = graphs[0];
    if (file === undefined || graphs.length > 1) {
      throw new CliError("E_ARGS", "--image", "--image は、グラフを 1 つだけ指定して使います。1 つのグラフを、画像ごとに描きます。", "グラフファイルを 1 つだけ指定する。");
    }
    jobs = expandPaths(imageInputs, /\.png$/i).map((image) => ({ file, name: `${basename(image).replace(/\.png$/i, "")}-${graphName(file)}`, image }));
  }
  const byName = new Map<string, Job>();
  for (const job of jobs) {
    const other = byName.get(job.name);
    if (other) {
      throw new CliError("E_ARGS", "render", `出力するファイルの名前（${job.name}）が同じになるものが、2 つあります（${jobLabel(other)}、${jobLabel(job)}）。`, "どちらかのファイルの名前を変える。");
    }
    byName.set(job.name, job);
  }
  return jobs;
}

/** ファイルの今の状態を表す文字列。更新時刻と大きさ。なければ "missing"。 */
function stamp(file: string): string {
  try {
    const stat = statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

function printError(error: CliError): void {
  console.error(formatIssue({ severity: "error", code: error.code, path: error.path, message: error.message, ...(error.hint ? { hint: error.hint } : {}) }));
}

/**
 * グラフと、グラフが読み込む画像を見張って、変わったグラフを描き直す（SPEC 14.6「見張って、書き出し直す」）。
 * 最初に、全部を 1 回描く。Ctrl+C で終わる。終了コードは 0。
 */
async function watchGraphs(inputs: readonly string[], imageInputs: readonly string[], options: RenderOptions, sessions: Sessions): Promise<number> {
  let stopping = false;
  const stop = (): void => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  /** 描くもの（名前）ごとの、前に描いたときの状態。グラフファイルと、読み込む画像。 */
  const drawn = new Map<string, { label: string; graph: string; images: readonly string[]; imageStamps: string }>();
  const imageStamps = (images: readonly string[]): string => images.map(stamp).join("|");
  const destination = options.exportTo ? `${options.exportTo.dir}（${options.exportTo.format}）へ書き出します。` : "";
  const watched = [...inputs, ...imageInputs].join("、");
  console.log(`見張っています: ${watched}。グラフか、読み込む画像が変わると、描き直します。${destination}Ctrl+C で終わります。`);

  let listError = "";
  while (!stopping) {
    let jobs: Job[] = [];
    try {
      jobs = expandJobs(inputs, imageInputs);
      listError = "";
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      // 同じエラーを、見に行くたびに出さない。
      if (listError !== error.message) printError(error);
      listError = error.message;
    }
    for (const job of jobs) {
      if (stopping) break;
      const { file } = job;
      const label = jobLabel(job);
      const before = drawn.get(job.name);
      const graphStamp = stamp(file);
      if (before && before.graph === graphStamp && before.imageStamps === imageStamps(before.images)) continue;
      // 書いている途中を読まないように、少し待つ。まだ変わるなら、次の回に回す。
      await sleep(SETTLE_MS);
      if (stamp(file) !== graphStamp) continue;
      if (graphStamp === "missing") {
        drawn.set(job.name, { label, graph: graphStamp, images: [], imageStamps: "" });
        console.log(`${clock()} ${file} がありません。`);
        continue;
      }
      let images: readonly string[] = before?.images ?? [];
      try {
        images = (await renderGraph(job, options, sessions)).images;
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        printError(error);
      }
      // 差し替える画像は、読む前に失敗したときも、見張る（直したら、描き直す）。
      if (job.image !== null && !images.includes(resolve(job.image))) images = [...images, resolve(job.image)];
      // グラフの状態は、描く前のもの。描いている間に書き換えられたら、次の回に、もう一度描く。
      drawn.set(job.name, { label, graph: graphStamp, images, imageStamps: imageStamps(images) });
    }
    for (const [name, state] of [...drawn]) {
      if (listError || jobs.some((job) => job.name === name)) continue;
      drawn.delete(name);
      console.log(`${clock()} ${state.label} がなくなりました。書き出したファイルは、そのまま残します。`);
    }
    if (!stopping) await sleep(POLL_MS);
  }
  console.log("見張りを終わります。");
  return 0;
}

/**
 * `fxgraph render <file または フォルダ>... [--out <dir>] [--scale <n>] [--bg <color>] [--node <id>]... [--set <名前>=<値>]...
 * [--export <dir> [--format <形式>]] [--watch]`（SPEC 10.2、11 章、14.6）。
 */
export async function runRender(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      scale: { type: "string" },
      bg: { type: "string" },
      node: { type: "string", multiple: true },
      set: { type: "string", multiple: true },
      export: { type: "string" },
      format: { type: "string" },
      watch: { type: "boolean" },
      image: { type: "string", multiple: true },
      "image-node": { type: "string" },
    },
    allowPositionals: true,
  });
  if (positionals.length === 0) throw new CliError("E_ARGS", "render", "グラフファイルか、グラフファイルのあるフォルダを指定します。", USAGE);
  const watch = values.watch === true;
  const targets = values.node ?? [];
  const overrides = parseOverrides(values.set ?? []);
  const confirming = targets.length > 0 || overrides.length > 0;
  const options: RenderOptions = {
    scale: parseScale(values.scale),
    background: parseBackground(values.bg),
    targets,
    overrides,
    out: values.out,
    exportTo: parseExport(values.export, values.format, confirming),
    imageNode: values["image-node"],
    compact: watch,
  };
  const imageInputs = values.image ?? [];
  if (options.imageNode !== undefined && imageInputs.length === 0) {
    throw new CliError("E_ARGS", "--image-node", "--image-node は、--image と一緒に使います。", "`--image <PNG か、フォルダ> --image-node <ノード ID>` のように書く。");
  }

  // グラフが 1 つで、画像を差し替えず、見張らないときだけ、--out、--node、--set を使える。
  const jobs = expandJobs(positionals, imageInputs);
  const single = jobs.length === 1 && imageInputs.length === 0 && !positionals.some(isDirectory);
  if (!single && values.out !== undefined) {
    throw new CliError("E_ARGS", "--out", "--out は、グラフを 1 つだけ描くときに使います。複数のグラフ、フォルダ、--image で描くときの出力先は、out/<名前>/ です。", "--out を外す。");
  }
  if (confirming && (!single || watch)) {
    throw new CliError("E_ARGS", targets.length > 0 ? "--node" : "--set", "--node と --set は、グラフを 1 つだけ描くときに使います。--image、--watch とも、一緒には使えません。", "グラフファイルを 1 つだけ指定して、--image と --watch を外す。");
  }
  if (jobs.length === 0 && !watch) {
    if (imageInputs.length > 0) throw new CliError("E_ARGS", "--image", `${imageInputs.join("、")} に、PNG がありません。`, "PNG のファイルか、PNG のあるフォルダを指定する。");
    throw new CliError("E_ARGS", "render", `${positionals.join("、")} に、グラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const sessions = new Sessions(watch);
  try {
    if (watch) return await watchGraphs(positionals, imageInputs, options, sessions);
    if (single) return (await renderGraph(jobs[0]!, options, sessions)).code;

    // 複数のグラフ。1 つが失敗しても、残りを描く。終了コードは、いちばん重いもの。
    let code = 0;
    let failed = 0;
    for (const [index, job] of jobs.entries()) {
      if (index > 0) console.log("");
      let result = 0;
      try {
        result = (await renderGraph(job, options, sessions)).code;
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        printError(error);
        result = error.exitCode;
      }
      if (result !== 0) failed++;
      code = Math.max(code, result);
    }
    console.log("");
    const unit = imageInputs.length > 0 ? "枚の画像" : "個のグラフ";
    console.log(`${jobs.length} ${unit}のうち、${jobs.length - failed} ${imageInputs.length > 0 ? "枚" : "個"}を描きました${failed > 0 ? `（${failed} ${imageInputs.length > 0 ? "枚" : "個"}は、エラー）` : ""}。`);
    return code;
  } finally {
    await sessions.close();
  }
}
