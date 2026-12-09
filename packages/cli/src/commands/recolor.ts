// `fxgraph recolor <file> (--theme <属性> | --palette <#hex,...> | --from-image <png|gif>) [--variant <名前>] [--out <file>] [--write] [--json]`（Wave 13）。
// 既存グラフの色パラメータ（params）やノード色（color.fill / color.ramp / filter.glow 等）を、明度順の階層を保ったまま
// 別属性テーマ・指定パレット・参考画像パレットへ CST 安全編集で転写し、属性バリエーション量産を 1 コマンドで行う。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { parseColor, registry, validateText, type JsonObject, type JsonValue } from "@fxgraph/core";
import { RECOLOR_THEMES, recolorGraphText, type RecolorChange } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { decodeGif, isGifBytes } from "../gif-decode";
import { ImageStore } from "../images";
import { decodePng } from "../png";
import { extractPalette } from "./analyze";

export { RECOLOR_THEMES, type RecolorChange };

const USAGE =
  "`fxgraph recolor <file> (--theme <属性> | --themes <属性1,属性2,...|all> | --palette <#hex,...> | --from-image <png|gif> | --from-chara <hero.chara.json>) [--variant <名前>] [--out <file>] [--write] [--json]` の形で実行する。";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** charagraph の *.chara.json からキャラクター固有カラーパレット（暗→中→鮮→明の 4 段階）を決定論的に抽出する。 */
export function extractPaletteFromCharaFile(charaPath: string): { label: string; hexes: string[] } {
  let rawText: string;
  try {
    rawText = readFileSync(charaPath, "utf8");
  } catch (error) {
    throw new CliError("E_ARGS", "--from-chara", `キャラファイル "${charaPath}" を読めませんでした（${error instanceof Error ? error.message : String(error)}）。`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new CliError("E_ARGS", "--from-chara", `"${charaPath}" の JSON 解析に失敗しました（${error instanceof Error ? error.message : String(error)}）。`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError("E_ARGS", "--from-chara", `"${charaPath}" は有効な charagraph JSON オブジェクトではありません。`);
  }
  const root = parsed as Record<string, unknown>;
  const paramColors = new Map<string, string>();
  if (root.params && typeof root.params === "object" && !Array.isArray(root.params)) {
    for (const [k, v] of Object.entries(root.params as Record<string, unknown>)) {
      const val = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>).value : v;
      if (typeof val === "string" && parseColor(val)) {
        paramColors.set(k, val);
      }
    }
  }

  const collected: { key: string; hex: string; rgba: readonly [number, number, number, number]; luma: number; sat: number }[] = [];
  const pushHex = (key: string, hex: string): void => {
    const rgba = parseColor(hex);
    if (!rgba) return;
    const [r, g, b] = rgba;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;
    const normHex = rgbToHex(r, g, b);
    if (!collected.some((c) => c.hex === normHex)) {
      collected.push({ key, hex: normHex, rgba, luma, sat });
    }
  };

  if (root.palette && typeof root.palette === "object" && !Array.isArray(root.palette)) {
    for (const [key, raw] of Object.entries(root.palette as Record<string, unknown>)) {
      if (typeof raw !== "string") continue;
      // animeRamp($paramName, ...) または animeRamp(#rrggbb, ...) または生 #rrggbb
      const paramRef = raw.match(/\$([A-Za-z_][A-Za-z0-9_]*)/);
      if (paramRef && paramColors.has(paramRef[1]!)) {
        pushHex(key, paramColors.get(paramRef[1]!)!);
        continue;
      }
      const hexMatch = raw.match(/#[0-9a-fA-F]{6,8}\b/);
      if (hexMatch) {
        pushHex(key, hexMatch[0]!);
      }
    }
  }
  for (const [k, v] of paramColors) {
    pushHex(k, v);
  }

  if (collected.length === 0) {
    throw new CliError(
      "E_ARGS",
      "--from-chara",
      `"${charaPath}" から有効なカラーパレットを抽出できませんでした。`,
      "params または palette にカラー値（#rrggbb / animeRamp(...)）を定義した *.chara.json を指定する。",
    );
  }

  // 肌色（skin）は他に 2 色以上あれば VFX 配色から除外し、衣装・髪・瞳・アクセントを主役にする
  const nonSkin = collected.filter((c) => !c.key.toLowerCase().includes("skin"));
  const pool = nonSkin.length >= 2 ? nonSkin : collected;
  const sorted = [...pool].sort((a, b) => a.luma - b.luma);

  // VFX 映えする主色（彩度×明度・髪/アクセント/瞳を優先）と鮮やかな発光芯（高輝度コア）を組み立てる
  const boostToLuma = (rgba: readonly [number, number, number, number], targetLuma: number): string => {
    const curLuma = Math.max(0.05, 0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]);
    if (curLuma >= targetLuma) return rgbToHex(rgba[0], rgba[1], rgba[2]);
    const gain = Math.min(2.6, targetLuma / curLuma);
    const r = Math.min(1, rgba[0] * gain);
    const g = Math.min(1, rgba[1] * gain);
    const b = Math.min(1, rgba[2] * gain);
    const afterLuma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const lift = Math.max(0, (targetLuma - afterLuma) * 0.75);
    return rgbToHex(Math.min(1, r + lift), Math.min(1, g + lift), Math.min(1, b + lift));
  };

  const heroPrimary = [...pool].sort((a, b) => {
    const score = (c: (typeof pool)[number]) => {
      const keyBonus = c.key.toLowerCase().includes("hair") || c.key.toLowerCase().includes("magic") ? 0.22 : 0;
      return c.sat * (0.45 + c.luma) + c.luma * 0.35 + keyBonus;
    };
    return score(b) - score(a);
  })[0]!;
  const darkest = sorted[0]!;
  const secondary =
    pool.find((c) => c.hex !== heroPrimary.hex && c.hex !== darkest.hex) ??
    sorted[Math.min(1, sorted.length - 1)]!;

  const darkHex =
    darkest.luma > 0.28
      ? rgbToHex(darkest.rgba[0] * 0.42, darkest.rgba[1] * 0.42, darkest.rgba[2] * 0.52)
      : darkest.hex;
  const midHex = boostToLuma(secondary.rgba, 0.48);
  const brightHex = boostToLuma(heroPrimary.rgba, 0.66);
  const coreHex = rgbToHex(
    Math.min(1, heroPrimary.rgba[0] * 0.26 + 0.74),
    Math.min(1, heroPrimary.rgba[1] * 0.26 + 0.74),
    Math.min(1, heroPrimary.rgba[2] * 0.26 + 0.74),
  );

  const hexes = [darkHex, midHex, brightHex, coreHex].filter((h, i, arr) => arr.indexOf(h) === i);
  if (hexes.length < 2) hexes.push("#ffffff");
  return { label: `chara:${basename(charaPath)}`, hexes };
}

function resolveTargetPalette(options: { theme?: string; palette?: string; fromImage?: string; fromChara?: string }): { label: string; hexes: string[] } {
  const modes = [
    options.theme !== undefined,
    options.palette !== undefined,
    options.fromImage !== undefined,
    options.fromChara !== undefined,
  ].filter(Boolean).length;
  if (modes !== 1) {
    throw new CliError("E_ARGS", "recolor", "--theme、--palette、--from-image、--from-chara のいずれか 1 つを指定してください。", USAGE);
  }
  if (options.fromChara !== undefined) {
    return extractPaletteFromCharaFile(options.fromChara);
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
    return { label: `theme:${key}`, hexes: [...raw] };
  }
  if (options.palette !== undefined) {
    const parts = options.palette
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    if (parts.length < 2) {
      throw new CliError("E_ARGS", "--palette", "--palette にはカンマ区切りで 2 色以上を指定してください。", '`--palette "#101830,#38bdf8,#ffffff"` のように書く。');
    }
    for (const part of parts) {
      if (!parseColor(part)) throw new CliError("E_ARGS", "--palette", `色 "${part}" の形式が正しくありません。`, "#rrggbb の形式で書く。");
    }
    return { label: `palette(${parts.length})`, hexes: parts };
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
  return { label: `image:${imgPath}`, hexes: extracted.map((c) => c.hex) };
}

export async function runRecolor(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      theme: { type: "string" },
      themes: { type: "string" },
      palette: { type: "string" },
      "from-image": { type: "string" },
      "from-chara": { type: "string" },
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

  // --themes <fire,ice,... | all>: 1 コマンドで複数属性の variants を一括生成（Wave 19）
  if (values.themes !== undefined) {
    if (values.theme !== undefined || values.palette !== undefined || values["from-image"] !== undefined || values["from-chara"] !== undefined) {
      throw new CliError("E_ARGS", "--themes", "--themes は --theme / --palette / --from-image / --from-chara と同時に指定できません。", USAGE);
    }
    if (variantName) {
      throw new CliError("E_ARGS", "--variant", "--themes は各テーマ名をそのままバリアント名にするため --variant は併用できません。", USAGE);
    }
    const allThemeKeys = Object.keys(RECOLOR_THEMES);
    const requested =
      values.themes.trim().toLowerCase() === "all"
        ? allThemeKeys
        : [
            ...new Set(
              values.themes
                .split(",")
                .map((s) => s.trim().toLowerCase())
                .filter((s) => s !== ""),
            ),
          ];
    if (requested.length === 0) {
      throw new CliError("E_ARGS", "--themes", "--themes に 1 つ以上のテーマ名（または all）を指定してください。", USAGE);
    }
    for (const key of requested) {
      if (!RECOLOR_THEMES[key]) {
        throw new CliError("E_ARGS", "--themes", `未知のテーマ "${key}" です。使えるのは ${allThemeKeys.join("、")} です。`);
      }
    }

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
    const hasColorParam = Object.values(rawParams).some((raw) => {
      const val = isObject(raw) ? raw.value : raw;
      return typeof val === "string" && parseColor(val) !== null;
    });
    if (!hasColorParam) {
      throw new CliError(
        "E_ARGS",
        "--themes",
        `"${file}" には color 型の params がないため複数属性バリアントを一括作成できません。`,
        "先に `fxgraph parametrize` で主要色を params へ昇格する。",
      );
    }

    let nextText = originalText;
    const batchResults: { theme: string; changes: RecolorChange[] }[] = [];
    for (const key of requested) {
      const { text, changes } = recolorGraphText(nextText, registry, [...RECOLOR_THEMES[key]!], key);
      nextText = text;
      batchResults.push({ theme: key, changes });
    }

    let savedTo: string | null = null;
    const dest = outPath ?? (doWrite ? file : null);
    if (dest) {
      const check = validateText(nextText, registry, { image: images.info });
      if (!check.ok) {
        for (const issue of check.issues) console.error(formatIssue(issue));
        return 1;
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, nextText);
      savedTo = dest;
    }

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            file,
            themes: requested,
            variantsAdded: batchResults.map((r) => r.theme),
            results: batchResults,
            written: savedTo,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`recolor ${file}（一括 ${requested.length} テーマ: ${requested.join(", ")}）`);
      console.log(
        formatTable([
          ["バリアント", "変換箇所", "色マッピング"],
          ...batchResults.map((r) => [
            r.theme,
            `${r.changes.length} 箇所`,
            r.changes.map((c) => `${c.target.replace(/^variants\.[^.]+\./, "")}=${c.after}`).join(", "),
          ]),
        ]),
      );
      if (savedTo) console.log(`\n保存: ${savedTo}`);
      else console.log("\n※ ドライランです。保存するには --write または --out <file> を付けて実行してください。");
    }
    return 0;
  }

  const targetPalette = resolveTargetPalette({
    ...(values.theme !== undefined ? { theme: values.theme } : {}),
    ...(values.palette !== undefined ? { palette: values.palette } : {}),
    ...(values["from-image"] !== undefined ? { fromImage: values["from-image"] } : {}),
    ...(values["from-chara"] !== undefined ? { fromChara: values["from-chara"] } : {}),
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
  const hasColorParam = Object.values(rawParams).some((raw) => {
    const val = isObject(raw) ? raw.value : raw;
    return typeof val === "string" && parseColor(val) !== null;
  });
  if (variantName && !hasColorParam) {
    throw new CliError(
      "E_ARGS",
      "--variant",
      `"${file}" には color 型の params がないためバリアントを作成できません。`,
      "別ファイルとして色替えするには --variant を外して `--out <新ファイル>` を使う。",
    );
  }

  const { text: nextText, changes } = recolorGraphText(originalText, registry, targetPalette.hexes, variantName);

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
