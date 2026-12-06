// `fxgraph recolor <file> (--theme <属性> | --palette <#hex,...> | --from-image <png|gif>) [--variant <名前>] [--out <file>] [--write] [--json]`（Wave 13）。
// 既存グラフの色パラメータ（params）やノード色（color.fill / color.ramp / filter.glow 等）を、明度順の階層を保ったまま
// 別属性テーマ・指定パレット・参考画像パレットへ CST 安全編集で転写し、属性バリエーション量産を 1 コマンドで行う。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { parseColor, registry, validateText, type JsonObject, type JsonValue } from "@fxgraph/core";
import { setGraphParamValue, setNodeValue, setVariant } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { decodeGif, isGifBytes } from "../gif-decode";
import { ImageStore } from "../images";
import { decodePng } from "../png";
import { extractPalette } from "./analyze";

const USAGE =
  "`fxgraph recolor <file> (--theme <fire|ice|thunder|poison|light|dark|wind|earth|water|cyber> | --palette <#hex,...> | --from-image <png|gif>) [--variant <名前>] [--out <file>] [--write] [--json]` の形で実行する。";

/** 組み込み 10 属性テーマ（暗 → 中 → 明 → ハイライトの 4 段階パレット）。 */
export const RECOLOR_THEMES: Readonly<Record<string, readonly [string, string, string, string]>> = {
  fire: ["#3a0b04", "#d93814", "#ff8c24", "#fff5c4"],
  ice: ["#0b2242", "#2278d4", "#66d8ff", "#eefaff"],
  thunder: ["#2b1a04", "#d49a10", "#ffea47", "#fffff0"],
  poison: ["#1c0829", "#7b22b8", "#78e030", "#e6ffb8"],
  light: ["#3d2c08", "#d6a428", "#ffe47a", "#ffffff"],
  dark: ["#0b0514", "#4a177a", "#9e3df5", "#ead4ff"],
  wind: ["#082b24", "#1ea37c", "#74f2be", "#ecfff6"],
  earth: ["#26160a", "#8a5226", "#d49c59", "#f5e3c6"],
  water: ["#061c3d", "#1462c4", "#44c2ff", "#e0f7ff"],
  cyber: ["#0b0d24", "#00b4d8", "#ff2a9d", "#d8f8ff"],
};

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
  luma: number;
}

function parseHexRgba(text: string): RgbColor | null {
  const parsed = parseColor(text);
  if (!parsed) return null;
  const [r, g, b, a] = parsed;
  return { r, g, b, a, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b };
}

function formatHexRgba(r: number, g: number, b: number, a: number): string {
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  if (a < 0.996) return `#${hex(r)}${hex(g)}${hex(b)}${hex(a)}`;
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** ターゲットパレット（明度昇順）から正規化位置 u（0〜1）の色を線形補間して返す。 */
function samplePalette(palette: readonly RgbColor[], u: number, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, u));
  if (palette.length === 1) {
    const c = palette[0]!;
    return formatHexRgba(c.r, c.g, c.b, alpha);
  }
  const scaled = clamped * (palette.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(palette.length - 1, lo + 1);
  const f = scaled - lo;
  const a = palette[lo]!;
  const b = palette[hi]!;
  return formatHexRgba(a.r + (b.r - a.r) * f, a.g + (b.g - a.g) * f, a.b + (b.b - a.b) * f, alpha);
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveTargetPalette(options: { theme?: string; palette?: string; fromImage?: string }): { label: string; colors: RgbColor[] } {
  const modes = [options.theme !== undefined, options.palette !== undefined, options.fromImage !== undefined].filter(Boolean).length;
  if (modes !== 1) {
    throw new CliError("E_ARGS", "recolor", "--theme、--palette、--from-image のいずれか 1 つを指定してください。", USAGE);
  }
  if (options.theme !== undefined) {
    const key = options.theme.trim().toLowerCase();
    const raw = RECOLOR_THEMES[key];
    if (!raw) {
      throw new CliError(
        "E_ARGS",
        "--theme",
        `未知のテーマ "${options.theme}" です。使えるのは ${Object.keys(RECOLOR_THEMES).join("、")} です。`,
      );
    }
    const colors = raw.map((hex) => parseHexRgba(hex)!).sort((a, b) => a.luma - b.luma);
    return { label: `theme:${key}`, colors };
  }
  if (options.palette !== undefined) {
    const parts = options.palette
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    if (parts.length < 2) {
      throw new CliError("E_ARGS", "--palette", "--palette にはカンマ区切りで 2 色以上を指定してください。", '`--palette "#101830,#38bdf8,#ffffff"` のように書く。');
    }
    const colors: RgbColor[] = [];
    for (const part of parts) {
      const parsed = parseHexRgba(part);
      if (!parsed) throw new CliError("E_ARGS", "--palette", `色 "${part}" の形式が正しくありません。`, "#rrggbb の形式で書く。");
      colors.push(parsed);
    }
    colors.sort((a, b) => a.luma - b.luma);
    return { label: `palette(${parts.length})`, colors };
  }
  // --from-image <png|gif>
  const imgPath = options.fromImage!;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(imgPath));
  } catch (error) {
    throw new CliError("E_IMAGE", "--from-image", `画像 "${imgPath}" を読めませんでした（${error instanceof Error ? error.message : String(error)}）。`);
  }
  let frames: Uint8Array[];
  try {
    frames = isGifBytes(bytes) ? decodeGif(bytes).frames : [decodePng(bytes).data];
  } catch (error) {
    throw new CliError("E_IMAGE", "--from-image", `画像 "${imgPath}" をデコードできませんでした（${error instanceof Error ? error.message : String(error)}）。`);
  }
  const extracted = extractPalette(frames, 4);
  if (extracted.length === 0) {
    throw new CliError("E_IMAGE", "--from-image", `画像 "${imgPath}" から有効な色を抽出できませんでした。`);
  }
  const colors = extracted.map((c) => parseHexRgba(c.hex)!).sort((a, b) => a.luma - b.luma);
  return { label: `image:${imgPath}`, colors };
}

function mapColorByLuma(color: RgbColor, minLuma: number, maxLuma: number, palette: readonly RgbColor[]): string {
  const span = maxLuma - minLuma;
  const u = span > 0.05 ? (color.luma - minLuma) / span : color.luma;
  return samplePalette(palette, u, color.a);
}

export interface RecolorChange {
  target: string;
  before: string;
  after: string;
}

export async function runRecolor(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      theme: { type: "string" },
      palette: { type: "string" },
      "from-image": { type: "string" },
      variant: { type: "string" },
      out: { type: "string" },
      write: { type: "boolean" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new CliError("E_ARGS", "recolor", "色替えするグラフファイルを 1 つ指定してください。", USAGE);
  }
  const file = positionals[0]!;
  const variantName = values.variant?.trim();
  const outPath = values.out;
  const doWrite = values.write === true;
  const asJson = values.json === true;
  if (outPath && doWrite) {
    throw new CliError("E_ARGS", "--out", "--out と --write は同時に指定できません。別ファイルへ出すか元ファイルを上書きするか選んでください。");
  }

  const targetPalette = resolveTargetPalette({
    ...(values.theme !== undefined ? { theme: values.theme } : {}),
    ...(values.palette !== undefined ? { palette: values.palette } : {}),
    ...(values["from-image"] !== undefined ? { fromImage: values["from-image"] } : {}),
  });

  const originalText = readGraphFile(file);
  const images = new ImageStore(file);
  const validated = validateText(originalText, registry, { image: images.info });
  if (!validated.ok || !validated.graph || validated.json === undefined) {
    for (const issue of validated.issues) console.error(formatIssue(issue));
    const { errors, warnings } = countIssues(validated.issues);
    console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
    return 1;
  }

  const root = isObject(validated.json) ? validated.json : {};
  const rawParams = isObject(root.params) ? root.params : {};
  const rawNodes = isObject(root.nodes) ? root.nodes : {};

  // 1. params 内の color 型パラメータを収集
  const colorParams: { name: string; hex: string; parsed: RgbColor }[] = [];
  for (const [name, raw] of Object.entries(rawParams)) {
    const val = isObject(raw) ? raw.value : raw;
    if (typeof val === "string") {
      const parsed = parseHexRgba(val);
      if (parsed) colorParams.push({ name, hex: val, parsed });
    }
  }

  const changes: RecolorChange[] = [];
  let nextText = originalText;

  if (variantName) {
    if (colorParams.length === 0) {
      throw new CliError(
        "E_ARGS",
        "--variant",
        `"${file}" には color 型の params がないためバリアントを作成できません。`,
        "別ファイルとして色替えするには --variant を外して `--out <新ファイル>` を使う。",
      );
    }
    const minL = Math.min(...colorParams.map((p) => p.parsed.luma));
    const maxL = Math.max(...colorParams.map((p) => p.parsed.luma));
    const overrides: Record<string, JsonValue> = {};
    for (const cp of colorParams) {
      const nextHex = mapColorByLuma(cp.parsed, minL, maxL, targetPalette.colors);
      overrides[cp.name] = nextHex;
      changes.push({ target: `variants.${variantName}.${cp.name}`, before: cp.hex, after: nextHex });
    }
    nextText = setVariant(nextText, variantName, overrides);
  } else {
    // 直接リカラー：params に色があれば params を置換、さらにノード内の直書き色（$param 参照以外）も明度順で置換。
    const allColorLumas: number[] = colorParams.map((p) => p.parsed.luma);
    const nodeColorTargets: { nodeId: string; paramName: string; kind: "color" | "gradient"; raw: JsonValue }[] = [];
    for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
      if (!isObject(rawNode) || typeof rawNode.type !== "string") continue;
      const def = registry.get(rawNode.type);
      if (!def) continue;
      for (const [paramName, paramDef] of Object.entries(def.params)) {
        const val = rawNode[paramName];
        if (val === undefined) continue;
        if (paramDef.kind === "color" && typeof val === "string" && !val.startsWith("$")) {
          const parsed = parseHexRgba(val);
          if (parsed) {
            allColorLumas.push(parsed.luma);
            nodeColorTargets.push({ nodeId, paramName, kind: "color", raw: val });
          }
        } else if (paramDef.kind === "gradient" && Array.isArray(val)) {
          let hasLiteral = false;
          for (const stop of val) {
            const hex = typeof stop === "string" ? stop : Array.isArray(stop) && typeof stop[1] === "string" ? stop[1] : null;
            if (hex && !hex.startsWith("$")) {
              const parsed = parseHexRgba(hex);
              if (parsed) {
                allColorLumas.push(parsed.luma);
                hasLiteral = true;
              }
            }
          }
          if (hasLiteral) nodeColorTargets.push({ nodeId, paramName, kind: "gradient", raw: val });
        }
      }
    }

    const minL = allColorLumas.length > 0 ? Math.min(...allColorLumas) : 0;
    const maxL = allColorLumas.length > 0 ? Math.max(...allColorLumas) : 1;

    for (const cp of colorParams) {
      const nextHex = mapColorByLuma(cp.parsed, minL, maxL, targetPalette.colors);
      nextText = setGraphParamValue(nextText, cp.name, nextHex);
      changes.push({ target: `params.${cp.name}`, before: cp.hex, after: nextHex });
    }
    for (const nt of nodeColorTargets) {
      if (nt.kind === "color" && typeof nt.raw === "string") {
        const parsed = parseHexRgba(nt.raw)!;
        const nextHex = mapColorByLuma(parsed, minL, maxL, targetPalette.colors);
        nextText = setNodeValue(nextText, registry, nt.nodeId, nt.paramName, nextHex);
        changes.push({ target: `nodes.${nt.nodeId}.${nt.paramName}`, before: nt.raw, after: nextHex });
      } else if (nt.kind === "gradient" && Array.isArray(nt.raw)) {
        const nextStops: JsonValue[] = nt.raw.map((stop) => {
          if (typeof stop === "string" && !stop.startsWith("$")) {
            const parsed = parseHexRgba(stop);
            if (!parsed) return stop;
            const nextHex = mapColorByLuma(parsed, minL, maxL, targetPalette.colors);
            changes.push({ target: `nodes.${nt.nodeId}.${nt.paramName}`, before: stop, after: nextHex });
            return nextHex;
          }
          if (Array.isArray(stop) && stop.length === 2 && typeof stop[1] === "string" && !stop[1].startsWith("$")) {
            const parsed = parseHexRgba(stop[1]);
            if (!parsed) return stop;
            const nextHex = mapColorByLuma(parsed, minL, maxL, targetPalette.colors);
            changes.push({ target: `nodes.${nt.nodeId}.${nt.paramName}[${String(stop[0])}]`, before: stop[1], after: nextHex });
            return [stop[0]!, nextHex];
          }
          return stop;
        });
        nextText = setNodeValue(nextText, registry, nt.nodeId, nt.paramName, nextStops);
      }
    }
  }

  let savedTo: string | null = null;
  const dest = outPath ?? (doWrite ? file : null);
  if (dest) {
    const check = validateText(nextText, registry, { image: images.info });
    if (!check.ok) {
      throw new CliError("E_RENDER", dest, `色替え後の再検証に失敗したため保存を中止しました: ${check.issues[0]?.message ?? ""}`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, nextText, "utf8");
    savedTo = dest;
  }

  const payload = {
    version: 1,
    file,
    palette: targetPalette.label,
    ...(variantName ? { variant: variantName } : {}),
    ...(savedTo ? { savedTo } : {}),
    changes,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    console.log(
      `recolor ${file}（${targetPalette.label}${variantName ? ` → variant:${variantName}` : ""}、${changes.length} 箇所${savedTo ? `、保存: ${savedTo}` : " — 保存するには --out または --write"}）`,
    );
    if (changes.length > 0) {
      console.log(
        formatTable([
          ["target", "before", "after"],
          ...changes.map((c) => [c.target, c.before, c.after]),
        ]),
      );
    } else {
      console.log("色替え対象のカラーパラメータ・ノード色が見つかりませんでした。");
    }
  }
  return 0;
}
