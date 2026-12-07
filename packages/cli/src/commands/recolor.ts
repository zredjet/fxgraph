// `fxgraph recolor <file> (--theme <属性> | --palette <#hex,...> | --from-image <png|gif>) [--variant <名前>] [--out <file>] [--write] [--json]`（Wave 13）。
// 既存グラフの色パラメータ（params）やノード色（color.fill / color.ramp / filter.glow 等）を、明度順の階層を保ったまま
// 別属性テーマ・指定パレット・参考画像パレットへ CST 安全編集で転写し、属性バリエーション量産を 1 コマンドで行う。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
  "`fxgraph recolor <file> (--theme <fire|ice|thunder|poison|light|dark|wind|earth|water|cyber> | --palette <#hex,...> | --from-image <png|gif>) [--variant <名前>] [--out <file>] [--write] [--json]` の形で実行する。";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveTargetPalette(options: { theme?: string; palette?: string; fromImage?: string }): { label: string; hexes: string[] } {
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
