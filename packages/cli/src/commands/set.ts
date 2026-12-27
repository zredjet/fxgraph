import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseJson, registry, suggest, validateText, type JsonValue } from "@fxgraph/core";
import { EditError, setCanvasValue, setGraphParamValue } from "@fxgraph/core/edit";
import { CliError } from "../errors";
import { countIssues, formatIssue, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { parseOverrides } from "../overrides";

const USAGE =
  "`fxgraph set <file.fx.json> <名前>=<値>...` の形で実行する（例: `fxgraph set slash.fx.json color='#3090ff' canvas.size=512x288 canvas.refSize=256x144 canvas.frames=16`）。";

const CANVAS_KEYS = ["size", "refSize", "frames", "fps", "loop", "anchor"] as const;
type CanvasKey = (typeof CANVAS_KEYS)[number];

interface Assignment {
  target: string;
  kind: "canvas" | "param";
  key: string;
  text: string;
  value: JsonValue | undefined;
}

function parseCanvasValue(key: CanvasKey, text: string): JsonValue | undefined {
  if (key === "size" || key === "refSize") {
    if (key === "refSize" && (text === "none" || text === "unset" || text === "null")) {
      return undefined;
    }
    const match = /^(\d+)[xX,](\d+)$/.exec(text);
    if (!match) {
      throw new CliError(
        "E_ARGS",
        `canvas.${key}`,
        `canvas.${key} は <幅>x<高さ>（または <幅>,<高さ>）の整数で書きます（実際は ${text}）。`,
        key === "refSize" ? "`canvas.refSize=256x144`（解除は `canvas.refSize=none`）のように書く。" : "`canvas.size=128x128` のように書く。",
      );
    }
    return [Number(match[1]), Number(match[2])];
  }
  if (key === "frames" || key === "fps") {
    const n = Number(text);
    if (!Number.isFinite(n)) {
      throw new CliError("E_ARGS", `canvas.${key}`, `canvas.${key} は数値で書きます（実際は ${text}）。`, `\`canvas.${key}=24\` のように書く。`);
    }
    return n;
  }
  if (key === "loop") {
    if (text !== "true" && text !== "false") {
      throw new CliError("E_ARGS", "canvas.loop", `canvas.loop は true または false で書きます（実際は ${text}）。`, "`canvas.loop=true` または `canvas.loop=false` と書く。");
    }
    return text === "true";
  }
  // anchor
  const parts = text.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
    throw new CliError("E_ARGS", "canvas.anchor", `canvas.anchor は x,y の 2 つの数値で書きます（実際は ${text}）。`, "`canvas.anchor=0.5,0.8` のように書く。");
  }
  return [parts[0]!, parts[1]!];
}

function parseAssignment(raw: string): Assignment {
  const at = raw.indexOf("=");
  const name = raw.slice(0, Math.max(at, 0));
  const text = raw.slice(at + 1);
  if (at <= 0 || text === "") {
    throw new CliError("E_ARGS", "set", `変更は「名前=値」の形で書きます（実際は ${raw}）。`, USAGE);
  }
  if (name.startsWith("canvas.")) {
    const key = name.slice("canvas.".length);
    if (!CANVAS_KEYS.includes(key as CanvasKey)) {
      const near = suggest(key, CANVAS_KEYS);
      throw new CliError(
        "E_ARGS",
        name,
        `canvas に "${key}" という設定はありません。指定できるのは ${CANVAS_KEYS.map((k) => `canvas.${k}`).join("、")} です。`,
        near ? `canvas.${near}=… と書く。` : undefined,
      );
    }
    return { target: name, kind: "canvas", key, text, value: parseCanvasValue(key as CanvasKey, text) };
  }
  const [override] = parseOverrides([raw], { allowEnum: true });
  return { target: name, kind: "param", key: override!.name, text: override!.text, value: override!.value };
}

function paramNamesInText(text: string): string[] {
  const parsed = parseJson(text);
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) return [];
  const params = parsed.value.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return [];
  return Object.keys(params);
}

/**
 * `fxgraph set <file> <名前>=<値>...` — グラフの `params` や `canvas.*` を CST パッチで安全に書き換える。
 * 触っていない行は 1 バイトも変えず、書き換え後の検証が通った場合だけファイルへ保存する。
 */
export function runSet(args: string[]): number {
  const { positionals } = parseArgs({
    args,
    options: {},
    allowPositionals: true,
  });
  if (positionals.length < 2) {
    throw new CliError("E_ARGS", "set", "グラフファイルと、1 つ以上の「名前=値」を指定してください。", USAGE);
  }
  const [file, ...rawAssignments] = positionals;
  const assignments = rawAssignments.map(parseAssignment);
  const original = readGraphFile(file!);
  const knownParams = paramNamesInText(original);

  let next = original;
  for (const item of assignments) {
    try {
      next = item.kind === "canvas" ? setCanvasValue(next, item.key, item.value) : setGraphParamValue(next, item.key, item.value!);
    } catch (error) {
      if (error instanceof EditError) {
        if (item.kind === "param" && error.code === "E_EDIT_TARGET") {
          const near = suggest(item.key, knownParams);
          const list = knownParams.length > 0 ? `あるのは ${knownParams.join("、")} です。` : "このグラフに params はありません。";
          throw new CliError("E_ARGS", item.target, `params に "${item.key}" はありません。${list}`, near ? `${near}=${item.text} と書く。` : undefined);
        }
        throw new CliError("E_ARGS", item.target, error.message, USAGE);
      }
      throw error;
    }
  }

  const images = new ImageStore(file!);
  const validated = validateText(next, registry, { image: images.info });
  for (const issue of validated.issues) console.log(formatIssue(issue));
  if (!validated.ok) {
    const { errors, warnings } = countIssues(validated.issues);
    console.log(`ng ${file}（書き換え後の検証でエラー ${errors} 件、警告 ${warnings} 件）。ファイルは変更していません。`);
    return 1;
  }

  if (next !== original) {
    try {
      writeFileSync(file!, next, "utf8");
    } catch (error) {
      throw new CliError("E_WRITE", file!, `ファイルへ書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
    }
  }

  const summary = assignments.map((item) => `${item.target}=${item.text}`).join("、");
  if (next === original) {
    console.log(`ok ${file}（変更なし: ${summary}）`);
  } else {
    console.log(`updated ${file}（${summary}）`);
  }
  return 0;
}
