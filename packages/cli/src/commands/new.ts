import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { parseJson, registry, suggest, validateText, type JsonObject, type JsonValue } from "@fxgraph/core";
import { setCanvasValue, setGraphParamValue, setNodeValue } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { formatGraph, formatIssue } from "../format";
import { ImageStore } from "../images";
import { parseOverrides } from "../overrides";
import { pngSize } from "../png";
import { resolvePresetSource } from "./presets";

interface TemplateOptions {
  size: [number, number];
  frames: number;
  /** sprite のテンプレートが読み込む画像。グラフファイルのあるフォルダからの相対パスと、その大きさ。 */
  image?: { path: string; width: number; height: number };
}

type Graph = Record<string, unknown>;

/** 1 回きりのエフェクト。光の輪が広がって消える。 */
function effect({ size, frames }: TemplateOptions): Graph {
  return {
    version: 1,
    description: "テンプレート。光の玉がはじけ、輪が広がって消える。ここから書き換える",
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
    description: "テンプレート（ループ素材）。ゆらめく光の玉。最後のフレームが最初につながる。ここから書き換える",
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
  if (!image) throw new CliError("E_ARGS", "--image", "sprite のテンプレートには、読み込む画像が要ります。", "`--image <PNG のパス>` を付ける。");
  return {
    version: 1,
    description: "テンプレート（スプライトの加工）。読み込んだ画像に縁取りを付け、途中で一瞬白く光らせる。ここから書き換える",
    // 縁取りの幅だけ、画像より上下左右に 2px ずつ大きくする。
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

/** `fxgraph new <file> [--template <name> | --from <preset|recipe|path>] [--size <WxH>] [--frames <n>] [--set <名前>=<値>]... [--image <png>] [--force]`（SPEC 10.4）。 */
export function runNew(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: {
      template: { type: "string" },
      from: { type: "string" },
      size: { type: "string" },
      frames: { type: "string" },
      set: { type: "string", multiple: true },
      image: { type: "string" },
      force: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const file = positionals[0];
  if (!file || positionals.length > 1) {
    throw new CliError(
      "E_ARGS",
      "new",
      "作るグラフファイルを 1 つ指定します。",
      "`fxgraph new <file> [--template effect|loop|sprite | --from <プリセット|レシピ|パス>] [--size 128x128] [--frames 16] [--set 名前=値]... [--image <png>]` の形で実行する。",
    );
  }
  if (!file.endsWith(".fx.json")) {
    throw new CliError("E_ARGS", file, "グラフファイルの拡張子は .fx.json です。", `\`${file.replace(/(\.json)?$/, ".fx.json")}\` にする。`);
  }
  if (values.from !== undefined && values.template !== undefined) {
    throw new CliError("E_ARGS", "--from", "--from と --template は同時に指定できません。", "どちらか一方を使う。");
  }
  const parsedSize = parseSize(values.size);
  let parsedFrames: number | undefined;
  if (values.frames !== undefined) {
    parsedFrames = Number(values.frames);
    if (!Number.isInteger(parsedFrames) || parsedFrames < 1 || parsedFrames > 256) {
      throw new CliError("E_ARGS", "--frames", `--frames は 1〜256 の整数です（実際は ${values.frames}）。`);
    }
  }
  const overrides = parseOverrides(values.set ?? []);

  if (existsSync(file) && !values.force) {
    throw new CliError("E_FILE", file, "同じ名前のファイルがすでにあります。上書きしません。", "別の名前にするか、上書きしてよければ --force を付ける。");
  }

  let text: string;
  let sourceLabel: string;
  if (values.from !== undefined) {
    const resolved = resolvePresetSource(values.from);
    sourceLabel = resolved.label;
    try {
      text = readFileSync(resolved.path, "utf8");
    } catch (error) {
      throw new CliError("E_FILE", values.from, `元のグラフを読めません（${error instanceof Error ? error.message : String(error)}）。`);
    }
    if (values.image !== undefined) {
      let size: { width: number; height: number };
      try {
        size = pngSize(readFileSync(values.image));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const reason = code === "ENOENT" ? "ファイルがありません。" : error instanceof Error ? error.message : String(error);
        throw new CliError("E_FILE", values.image, `画像を読めません。${reason}`, "PNG のパスを確認する。");
      }
      const relPath = relative(dirname(resolve(file)), resolve(values.image)).split(sep).join("/");
      const parsed = parseJson(text);
      const rootObj = typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value) ? (parsed.value as JsonObject) : null;
      const rawNodes = rootObj && typeof rootObj.nodes === "object" && rootObj.nodes !== null && !Array.isArray(rootObj.nodes) ? (rootObj.nodes as JsonObject) : null;
      const imageNodeIds = rawNodes
        ? Object.entries(rawNodes)
            .filter(([, v]) => typeof v === "object" && v !== null && !Array.isArray(v) && ((v as JsonObject).type === "image.load" || (v as JsonObject).type === "image.atlas"))
            .map(([id]) => id)
        : [];
      if (imageNodeIds.length === 0) {
        throw new CliError(
          "E_ARGS",
          "--image",
          `元のグラフ（${sourceLabel}）に image.load ノードがないため、--image を差し込めません。`,
          "スプライト加工プリセット（`fxgraph presets sprite`）か `--template sprite --image <png>` を使う。",
        );
      }
      for (const id of imageNodeIds) {
        text = setNodeValue(text, registry, id, "path", relPath);
      }
      if (parsedSize === undefined) {
        // 元のグラフが 16×16 基準に余白を追加していた余白を保ってキャンバスサイズを合わせる。
        text = setCanvasValue(text, "size", [Math.min(2048, size.width + 8), Math.min(2048, size.height + 8)]);
      }
    }
    if (parsedSize !== undefined) text = setCanvasValue(text, "size", parsedSize);
    if (parsedFrames !== undefined) text = setCanvasValue(text, "frames", parsedFrames);
  } else {
    const name = values.template ?? (values.image ? "sprite" : "effect");
    const template = TEMPLATES[name];
    if (!template) {
      const near = suggest(name, Object.keys(TEMPLATES));
      const list = Object.entries(TEMPLATES).map(([key, item]) => `${key}（${item.doc}）`).join("、");
      throw new CliError("E_ARGS", "--template", `"${name}" というテンプレートはありません。あるのは ${list} です。`, near ? `--template ${near} と書く。` : undefined);
    }
    sourceLabel = `テンプレート ${name}`;
    const frames = parsedFrames ?? template.frames;

    let image: TemplateOptions["image"];
    if (values.image !== undefined) {
      let size: { width: number; height: number };
      try {
        size = pngSize(readFileSync(values.image));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const reason = code === "ENOENT" ? "ファイルがありません。" : error instanceof Error ? error.message : String(error);
        throw new CliError("E_FILE", values.image, `画像を読めません。${reason}`, "PNG のパスを確認する。");
      }
      // グラフに書くパスは、グラフファイルのあるフォルダからの相対パス。区切りは "/"。
      const path = relative(dirname(resolve(file)), resolve(values.image)).split(sep).join("/");
      image = { path, ...size };
    }
    text = formatGraph(template.make({ size: parsedSize ?? [128, 128], frames, ...(image ? { image } : {}) }));
  }

  if (overrides.length > 0) {
    const parsed = parseJson(text);
    const rootObj = typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value) ? (parsed.value as JsonObject) : null;
    const rawParams = rootObj?.params;
    const paramNames = typeof rawParams === "object" && rawParams !== null && !Array.isArray(rawParams) ? Object.keys(rawParams) : [];
    for (const { name, value } of overrides) {
      if (!paramNames.includes(name)) {
        const near = suggest(name, paramNames);
        const list = paramNames.length > 0 ? `あるのは ${paramNames.join("、")} です。` : "このグラフに params はありません。";
        throw new CliError("E_ARGS", "--set", `params に "${name}" はありません。${list}`, near ? `--set ${near}=… と書く。` : undefined);
      }
      text = setGraphParamValue(text, name, value as JsonValue);
    }
  }

  // 書く前に検証する。--set の型違いや元ファイルの誤りがあれば、ファイルを作らずに止める。
  const result = validateText(text, registry, { image: new ImageStore(file).info });
  if (!result.ok) {
    for (const issue of result.issues) console.error(formatIssue(issue));
    const exitCode = values.from === undefined && overrides.length === 0 ? 2 : 1;
    const code = exitCode === 2 ? "E_INTERNAL" : "E_VALIDATE";
    throw new CliError(code, file, "検証を通らなかったため、ファイルは作っていません。", "--set の値や元のファイルの内容を確認する。", exitCode);
  }
  try {
    mkdirSync(dirname(resolve(file)), { recursive: true });
    writeFileSync(file, text);
  } catch (error) {
    throw new CliError("E_WRITE", file, `ファイルを書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  console.log(`created ${file}（${sourceLabel}）`);
  console.log(`次に: fxgraph render ${file} を実行し、out/${basename(file).replace(/\.fx\.json$/, "")}/ のコンタクトシートを見る。`);
  return 0;
}
