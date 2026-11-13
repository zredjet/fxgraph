import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { registry, suggest, validateText } from "@fxgraph/core";
import { CliError } from "../errors";
import { formatGraph, formatIssue } from "../format";
import { ImageStore } from "../images";
import { pngSize } from "../png";

interface TemplateOptions {
  size: [number, number];
  frames: number;
  /** sprite のひな形が読み込む画像。グラフファイルのあるフォルダからの相対パスと、その大きさ。 */
  image?: { path: string; width: number; height: number };
}

type Graph = Record<string, unknown>;

/** 1 回きりのエフェクト。光の輪が広がって消える。 */
function effect({ size, frames }: TemplateOptions): Graph {
  return {
    version: 1,
    description: "ひな形。光の玉がはじけ、輪が広がって消える。ここから書き換える",
    canvas: { size, frames, fps: 24, loop: false },
    params: {
      color: { type: "color", value: "#ffb347", label: "色" },
      size: { type: "number", value: 0.34, min: 0.15, max: 0.42, label: "大きさ" },
      glow: { type: "number", value: 1, min: 0, max: 3, label: "にじみの強さ" },
    },
    nodes: {
      core: { type: "shape.circle", radius: { from: "$size * 0.2", to: "$size * 0.7", ease: "outExpo" }, softness: "radius" },
      coreFade: { type: "color.opacity", in: "core", opacity: { from: 1, to: 0, end: 0.6 } },
      ring: { type: "shape.ring", radius: { from: "$size * 0.3", to: "$size", ease: "outCubic" }, width: { from: "$size * 0.3", to: "$size * 0.03" }, softness: 0.012 },
      ringFade: { type: "color.opacity", in: "ring", opacity: { from: 1, to: 0, start: 0.4, end: 1 } },
      shape: { type: "composite.layers", in1: "ringFade", in2: "coreFade", mode: "add" },
      tint: { type: "color.ramp", in: "shape", stops: [[0, "#00000000"], [0.5, "$color"], [1, "#ffffff"]] },
      aura: { type: "filter.glow", in: "tint", radiusPx: 5, strength: "$glow", color: "$color", mode: "behind" },
      out: { type: "output.spritesheet", in: "aura" },
    },
  };
}

/** ループ素材。ゆらめく光の玉。最後のフレームが最初につながる。 */
function loop({ size, frames }: TemplateOptions): Graph {
  return {
    version: 1,
    description: "ひな形（ループ素材）。ゆらめく光の玉。最後のフレームが最初につながる。ここから書き換える",
    canvas: { size, frames, fps: 16, loop: true },
    params: {
      color: { type: "color", value: "#39d0ff", label: "色" },
      size: { type: "number", value: 0.3, min: 0.15, max: 0.38, label: "大きさ" },
      glow: { type: "number", value: 1, min: 0, max: 3, label: "にじみの強さ" },
    },
    nodes: {
      flow: { type: "noise.fbm", scale: 4, tile: true, offset: { from: [0, 0], to: [0, -1] }, evolve: { from: 0, to: 2 }, evolveLoop: 2, comment: "上へ流れる模様。tile と evolveLoop で、ループの継ぎ目がつながる" },
      orb: { type: "shape.circle", radius: "$size * (1 + 0.06 * sin(t * TAU))", softness: "radius * 0.8", comment: "1 ループで 1 回、ゆっくり大きさが変わる" },
      flicker: { type: "distort.displace", in: "orb", map: "flow", amount: "$size * 0.25" },
      tint: { type: "color.ramp", in: "flicker", stops: [[0, "#00000000"], [0.4, "$color"], [0.9, "#ffffff"]] },
      aura: { type: "filter.glow", in: "tint", radiusPx: 6, strength: "$glow", color: "$color", mode: "behind" },
      out: { type: "output.spritesheet", in: "aura" },
    },
  };
}

/** 既存のスプライトの加工。縁取りと、ヒットフラッシュ。 */
function sprite({ frames, image }: TemplateOptions): Graph {
  if (!image) throw new CliError("E_ARGS", "--image", "sprite のひな形には、読み込む画像が要ります。", "`--image <PNG のパス>` を付ける。");
  return {
    version: 1,
    description: "ひな形（スプライトの加工）。読み込んだ画像に縁取りを付け、途中で一瞬白く光らせる。ここから書き換える",
    // 縁取りの分だけ、画像より上下左右に 2px ずつ大きくする。
    canvas: { size: [image.width + 4, image.height + 4], frames, fps: 12, loop: true },
    params: {
      outline: { type: "color", value: "#ffffff", label: "縁取りの色" },
      flash: { type: "color", value: "#ffffff", label: "光る色" },
    },
    nodes: {
      sprite: { type: "image.load", path: image.path },
      hit: { type: "color.fill", in: "sprite", color: "$flash", amount: { keys: [[0, 1, "outQuad"], [0.6, 0]] }, comment: "最初のフレームで白くなり、元の色へ戻る" },
      edged: { type: "filter.outline", in: "hit", widthPx: 1, color: "$outline", shape: "diamond" },
      out: { type: "output.spritesheet", in: "edged" },
    },
  };
}

const TEMPLATES: Record<string, { make: (options: TemplateOptions) => Graph; frames: number; doc: string }> = {
  effect: { make: effect, frames: 16, doc: "1 回きりのエフェクト（既定）" },
  loop: { make: loop, frames: 16, doc: "ループ素材" },
  sprite: { make: sprite, frames: 8, doc: "既存のスプライトの加工。--image が要る" },
};

function parseSize(text: string | undefined): [number, number] | undefined {
  if (text === undefined) return undefined;
  const match = /^(\d+)[x×](\d+)$/.exec(text);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  if (!match || width < 1 || width > 2048 || height < 1 || height > 2048) {
    throw new CliError("E_ARGS", "--size", `--size は 幅x高さ（各 1〜2048）です（実際は ${text}）。`, "`--size 128x128` のように書く。");
  }
  return [width, height];
}

/** `fxgraph new <file> [--template <name>] [--size <WxH>] [--frames <n>] [--image <png>] [--force]`（SPEC 10.4）。 */
export function runNew(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: { template: { type: "string" }, size: { type: "string" }, frames: { type: "string" }, image: { type: "string" }, force: { type: "boolean" } },
    allowPositionals: true,
  });
  const file = positionals[0];
  if (!file || positionals.length > 1) {
    throw new CliError("E_ARGS", "new", "作るグラフファイルを 1 つ指定します。", "`fxgraph new <file> [--template effect|loop|sprite] [--size 128x128] [--frames 16] [--image <png>]` の形で実行する。");
  }
  if (!file.endsWith(".fx.json")) {
    throw new CliError("E_ARGS", file, "グラフファイルの拡張子は .fx.json です。", `\`${file.replace(/(\.json)?$/, ".fx.json")}\` にする。`);
  }
  const name = values.template ?? (values.image ? "sprite" : "effect");
  const template = TEMPLATES[name];
  if (!template) {
    const near = suggest(name, Object.keys(TEMPLATES));
    const list = Object.entries(TEMPLATES).map(([key, item]) => `${key}（${item.doc}）`).join("、");
    throw new CliError("E_ARGS", "--template", `"${name}" というひな形はありません。あるのは ${list} です。`, near ? `--template ${near} と書く。` : undefined);
  }
  let frames = template.frames;
  if (values.frames !== undefined) {
    frames = Number(values.frames);
    if (!Number.isInteger(frames) || frames < 1 || frames > 256) {
      throw new CliError("E_ARGS", "--frames", `--frames は 1〜256 の整数です（実際は ${values.frames}）。`);
    }
  }
  if (existsSync(file) && !values.force) {
    throw new CliError("E_FILE", file, "同じ名前のファイルがすでにあります。上書きしません。", "別の名前にするか、上書きしてよければ --force を付ける。");
  }

  let image: TemplateOptions["image"];
  if (values.image !== undefined) {
    let size: { width: number; height: number };
    try {
      size = pngSize(readFileSync(values.image));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const reason = code === "ENOENT" ? "ファイルがありません。" : error instanceof Error ? error.message : String(error);
      throw new CliError("E_FILE", values.image, `画像を読めません。${reason}`, "PNG のパスを確かめる。");
    }
    // グラフに書くパスは、グラフファイルのあるフォルダからの相対パス。区切りは "/"。
    const path = relative(dirname(resolve(file)), resolve(values.image)).split(sep).join("/");
    image = { path, ...size };
  }

  const text = formatGraph(template.make({ size: parseSize(values.size) ?? [128, 128], frames, ...(image ? { image } : {}) }));
  // 書く前に、ひな形そのものを検証する。ひな形が壊れていたら、ここで分かる。
  const result = validateText(text, registry, { image: new ImageStore(file).info });
  if (!result.ok) {
    for (const issue of result.issues) console.error(formatIssue(issue));
    throw new CliError("E_INTERNAL", file, "ひな形が検証を通りませんでした。ファイルは作っていません。", undefined, 2);
  }
  try {
    mkdirSync(dirname(resolve(file)), { recursive: true });
    writeFileSync(file, text);
  } catch (error) {
    throw new CliError("E_WRITE", file, `ファイルを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  console.log(`created ${file}（ひな形 ${name}）`);
  console.log(`次に: fxgraph render ${file} を実行し、out/${basename(file).replace(/\.fx\.json$/, "")}/ のコンタクトシートを見る。`);
  return 0;
}
