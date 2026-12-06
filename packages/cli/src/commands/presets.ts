// プリセットとレシピの一覧・解決（`fxgraph presets` と `fxgraph new --from`）。
// `skills/fxgraph/presets/` と `skills/fxgraph/recipes/` にある .fx.json を直接読む（単一ソース）。

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseJson, suggest, type JsonObject, type JsonValue } from "@fxgraph/core";
import { CliError } from "../errors";
import { formatTable } from "../format";

export interface PresetParam {
  name: string;
  label?: string;
  value: JsonValue;
}

export interface PresetEntry {
  name: string;
  kind: "preset" | "recipe" | "sprite";
  path: string;
  description: string;
  size: [number, number];
  frames: number;
  fps: number;
  loop: boolean;
  params: PresetParam[];
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `skills/fxgraph` フォルダを探す。ビルド後（dist/fxgraph.js）でも、ソースからのテストでも見つかる。 */
export function findSkillDir(): string | null {
  const candidates = [
    fileURLToPath(new URL("../../../skills/fxgraph", import.meta.url)),
    fileURLToPath(new URL("../../../../skills/fxgraph", import.meta.url)),
    fileURLToPath(new URL("../../skills/fxgraph", import.meta.url)),
    resolve("skills/fxgraph"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "presets")) || existsSync(join(dir, "recipes"))) return dir;
  }
  return null;
}

function readEntry(file: string, kind: "preset" | "recipe" | "sprite"): PresetEntry | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const parsed = parseJson(text);
  if (!isObject(parsed.value)) return null;
  const json = parsed.value;
  const canvas = isObject(json.canvas) ? json.canvas : {};
  const rawSize = Array.isArray(canvas.size) ? canvas.size : [128, 128];
  const size: [number, number] = [typeof rawSize[0] === "number" ? rawSize[0] : 128, typeof rawSize[1] === "number" ? rawSize[1] : 128];
  const frames = typeof canvas.frames === "number" ? canvas.frames : 16;
  const fps = typeof canvas.fps === "number" ? canvas.fps : 24;
  const loop = canvas.loop === true;
  const description = typeof json.description === "string" ? json.description : "";

  const params: PresetParam[] = [];
  if (isObject(json.params)) {
    for (const [name, raw] of Object.entries(json.params)) {
      if (isObject(raw)) {
        const label = typeof raw.label === "string" ? raw.label : undefined;
        params.push({ name, ...(label !== undefined ? { label } : {}), value: raw.value ?? null });
      } else {
        params.push({ name, value: raw });
      }
    }
  }
  return {
    name: basename(file).replace(/\.fx\.json$/, ""),
    kind,
    path: file,
    description,
    size,
    frames,
    fps,
    loop,
    params,
  };
}

/** プリセット、レシピ、スプライト加工プリセットをすべて読み込む。 */
export function loadPresets(): PresetEntry[] {
  const skillDir = findSkillDir();
  if (!skillDir) return [];
  const entries: PresetEntry[] = [];
  const sources: { dir: string; kind: "preset" | "recipe" | "sprite" }[] = [
    { dir: join(skillDir, "presets"), kind: "preset" },
    { dir: join(skillDir, "recipes"), kind: "recipe" },
    { dir: join(skillDir, "sprite-presets"), kind: "sprite" },
  ];
  for (const { dir, kind } of sources) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".fx.json"))
      .sort();
    for (const file of files) {
      const entry = readEntry(join(dir, file), kind);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

function kindLabel(kind: PresetEntry["kind"]): string {
  return kind === "preset" ? "プリセット" : kind === "recipe" ? "レシピ" : "スプライト加工";
}

/** `--from <spec>` を解決する。プリセット名、レシピ名、`preset:name` / `recipe:name` / `sprite:name`、またはローカルファイルパス。 */
export function resolvePresetSource(spec: string): { path: string; label: string } {
  const entries = loadPresets();
  const normalized = spec.replace(/\.fx\.json$/, "");

  const prefixed = /^(preset|recipe|sprite):(.+)$/.exec(normalized);
  if (prefixed) {
    const [, kind, name] = prefixed;
    const found = entries.find((entry) => entry.kind === kind && entry.name === name);
    if (found) return { path: found.path, label: `${kindLabel(found.kind)} ${found.name}` };
  }

  const exact = entries.find((entry) => entry.name === normalized);
  if (exact) return { path: exact.path, label: `${kindLabel(exact.kind)} ${exact.name}` };

  const localPath = resolve(spec);
  if (existsSync(localPath) && statSync(localPath).isFile()) {
    return { path: localPath, label: spec };
  }

  const names = entries.map((entry) => entry.name);
  const near = suggest(normalized, names);
  throw new CliError(
    "E_ARGS",
    "--from",
    `"${spec}" に一致するプリセット・レシピ、またはファイルが見つかりません。`,
    near ? `--from ${near} と書くか、\`fxgraph presets\` で一覧を確かめる。` : "`fxgraph presets` でプリセットとレシピの一覧を見る。",
  );
}

/** `fxgraph presets [<query>] [--json]`。 */
export function runPresets(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: { json: { type: "boolean" } },
    allowPositionals: true,
  });
  if (positionals.length > 1) {
    throw new CliError("E_ARGS", "presets", "検索語は 1 つまで指定します。", "`fxgraph presets [検索語] [--json]` の形で実行する。");
  }
  const query = positionals[0]?.trim().toLowerCase() ?? "";
  const all = loadPresets();
  const filtered =
    query === ""
      ? all
      : all.filter((entry) => {
          const hay = [
            entry.name,
            entry.kind,
            kindLabel(entry.kind),
            entry.description,
            ...entry.params.flatMap((param) => [param.name, param.label ?? ""]),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(query);
        });

  if (values.json) {
    console.log(
      JSON.stringify(
        filtered.map((entry) => ({
          name: entry.name,
          kind: entry.kind,
          description: entry.description,
          canvas: { size: entry.size, frames: entry.frames, fps: entry.fps, loop: entry.loop },
          params: entry.params,
        })),
        null,
        2,
      ),
    );
    return 0;
  }

  if (filtered.length === 0) {
    console.log(query ? `"${positionals[0]}" に一致するプリセット・レシピはありません。` : "プリセット・レシピが見つかりませんでした。");
    return 0;
  }

  console.log(
    formatTable([
      ["名前", "種別", "サイズ・時間", "調整値", "説明"],
      ...filtered.map((entry) => [
        entry.name,
        kindLabel(entry.kind),
        `${entry.size[0]}×${entry.size[1]} / ${entry.frames}f${entry.loop ? " / loop" : ""}`,
        entry.params.map((p) => p.name).join("、") || "—",
        entry.description.split("。")[0] ?? entry.description,
      ]),
    ]),
  );
  console.log("");
  console.log("作成: fxgraph new <file> --from <名前> [--set 名前=値]... [--size <幅>x<高さ>] [--frames <n>]");
  return 0;
}
