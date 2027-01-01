// パラメータ・シードの一括スイープ検証（`fxgraph render --sweep`）。
// 決定的に組み合わせを展開し、結果を JSON にまとめる。

import { hsvToRgb, parseColor, rgbToHsv, suggest, type JsonValue, type LoopSeam, type RenderWarning } from "@fxgraph/core";
import { CliError } from "./errors";

/** 1 回の --sweep で実行できる組み合わせの上限。 */
export const MAX_SWEEP_CASES = 100;
/** 比較コンタクトシートに描く行数の上限（警告のある行を優先して並べる）。 */
export const MAX_SWEEP_SHEET_ROWS = 16;

export interface SweepOverride {
  name: string;
  text: string;
  value: JsonValue;
}

export type SweepSpec =
  | { kind: "bounds" }
  | { kind: "axis"; name: string; values: readonly SweepOverride[] };

export interface SweepCase {
  /** 比較コンタクトシートの見出しと表に出す短い名前（ASCII）。 */
  label: string;
  overrides: readonly SweepOverride[];
}

export interface SweepCaseReport {
  label: string;
  params: Record<string, JsonValue>;
  error: string | null;
  peakCoverage: number;
  peakSolid: number;
  maxAlpha: number;
  edgeFrames: number[];
  loopSeam: LoopSeam | null;
  warnings: RenderWarning[];
}

const SWEEP_USAGE = "`--sweep bounds`、`--sweep seed=0..9`、`--sweep size=0.2..0.4:0.05`、`--sweep 'color=#ff6030,#3aa0ff'` のように書く。";

function cleanNumber(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** カンマ区切りを分解する。`[0.3,0.5]` の角括弧の中のカンマでは切らない。 */
function splitList(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** スイープの 1 値を JSON 値として読む。数値、true/false、#rrggbb、[x,y] に対応。 */
function parseSweepValue(name: string, raw: string): SweepOverride {
  const text = raw.trim();
  if (text === "") throw new CliError("E_ARGS", "--sweep", `--sweep ${name} に空の値があります。`, SWEEP_USAGE);
  if (text === "true" || text === "false") return { name, text, value: text === "true" };
  if (text.startsWith("#")) return { name, text, value: text };
  if (text.startsWith("[") && text.endsWith("]")) {
    const nums = text
      .slice(1, -1)
      .split(",")
      .map((item) => (item.trim() === "" ? NaN : Number(item.trim())));
    if (nums.length !== 2 || nums.some((n) => !Number.isFinite(n))) {
      throw new CliError("E_ARGS", "--sweep", `--sweep ${name} の vec2 値 "${text}" を読めません。`, "`[0.3,0.5]` のように書く。");
    }
    return { name, text: `${nums[0]},${nums[1]}`, value: [nums[0]!, nums[1]!] };
  }
  const num = Number(text);
  if (Number.isFinite(num)) return { name, text: String(cleanNumber(num)), value: cleanNumber(num) };
  throw new CliError("E_ARGS", "--sweep", `--sweep ${name} の値 "${text}" を読めません。`, SWEEP_USAGE);
}

/** `--sweep <指定>` の 1 つを読む。 */
export function parseSweepSpec(raw: string): SweepSpec {
  const trimmed = raw.trim();
  if (trimmed === "bounds") return { kind: "bounds" };
  const at = trimmed.indexOf("=");
  const name = trimmed.slice(0, Math.max(at, 0)).trim();
  const rhs = trimmed.slice(at + 1).trim();
  if (at <= 0 || rhs === "") {
    throw new CliError("E_ARGS", "--sweep", `--sweep は "bounds" か "名前=値,値…" か "名前=開始..終了[:刻み]" で書きます（実際は "${raw}"）。`, SWEEP_USAGE);
  }
  const range = /^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)(?::(-?\d+(?:\.\d+)?))?$/.exec(rhs);
  if (range) {
    const start = Number(range[1]);
    const end = Number(range[2]);
    const stepRaw = range[3] !== undefined ? Number(range[3]) : undefined;
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new CliError("E_ARGS", "--sweep", `--sweep ${name} の範囲 "${rhs}" を読めません。`, SWEEP_USAGE);
    }
    let step: number;
    if (stepRaw !== undefined) {
      if (!Number.isFinite(stepRaw) || stepRaw <= 0) {
        throw new CliError("E_ARGS", "--sweep", `--sweep ${name} の刻みは 0 より大きい数値です（実際は ${range[3]}）。`, SWEEP_USAGE);
      }
      step = stepRaw;
    } else if (Number.isInteger(start) && Number.isInteger(end)) {
      step = 1;
    } else {
      throw new CliError(
        "E_ARGS",
        "--sweep",
        `--sweep ${name} の小数の範囲（${rhs}）には刻みが必要です。`,
        `--sweep ${name}=${start}..${end}:0.05 のように ":刻み" を付ける。`,
      );
    }
    const dir = end >= start ? 1 : -1;
    const count = Math.floor((Math.abs(end - start) + 1e-9) / step) + 1;
    if (count > MAX_SWEEP_CASES) {
      throw new CliError(
        "E_ARGS",
        "--sweep",
        `--sweep ${name}=${rhs} は ${count} 通りになり、上限の ${MAX_SWEEP_CASES} 通りを超えます。`,
        "範囲を狭めるか、刻みを大きくする。",
      );
    }
    const values: SweepOverride[] = [];
    for (let i = 0; i < count; i++) {
      const val = cleanNumber(start + dir * step * i);
      values.push({ name, text: String(val), value: val });
    }
    return { kind: "axis", name, values };
  }
  const values = splitList(rhs).map((item) => parseSweepValue(name, item));
  if (values.length > MAX_SWEEP_CASES) {
    throw new CliError("E_ARGS", "--sweep", `--sweep ${name} の値が ${values.length} 個あり、上限の ${MAX_SWEEP_CASES} 個を超えます。`, "値を減らす。");
  }
  return { kind: "axis", name, values };
}

function toHex2(channel: number): string {
  return Math.max(0, Math.min(255, Math.round(channel * 255)))
    .toString(16)
    .padStart(2, "0");
}

/** 色の色相を +120 度（1/3 周）回した別色を作る（params の色追従チェック用）。無彩色なら鮮やかな青にする。 */
function shiftColorHex(hex: string): string {
  const rgba = parseColor(hex);
  if (!rgba) return "#3aa0ff";
  const [h, s, v] = rgbToHsv(rgba[0], rgba[1], rgba[2]);
  const [r, g, b] = s < 0.08 ? [0.23, 0.63, 1] : hsvToRgb((h + 1 / 3) % 1, Math.max(s, 0.55), Math.max(v, 0.6));
  const alpha = rgba[3] < 0.999 ? toHex2(rgba[3]) : "";
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}${alpha}`;
}

function isObject(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `bounds` をグラフの params から展開する（既定値、数値 min/max、bool 反転、色相 +120 度）。 */
function expandBounds(params: { [key: string]: JsonValue }): SweepCase[] {
  const entries = Object.entries(params);
  if (entries.length === 0) {
    throw new CliError("E_ARGS", "--sweep", "このグラフに params がないので、bounds を展開できません。", "params を追加するか、別の --sweep を指定する。");
  }
  const cases: SweepCase[] = [{ label: "default", overrides: [] }];
  for (const [name, raw] of entries) {
    if (isObject(raw)) {
      const type = raw.type;
      const value = raw.value;
      if ((type === "number" || type === "int") && typeof value === "number") {
        if (typeof raw.min === "number" && raw.min !== value) {
          const min = cleanNumber(raw.min);
          cases.push({ label: `${name}=${min}(min)`, overrides: [{ name, text: String(min), value: min }] });
        }
        if (typeof raw.max === "number" && raw.max !== value) {
          const max = cleanNumber(raw.max);
          cases.push({ label: `${name}=${max}(max)`, overrides: [{ name, text: String(max), value: max }] });
        }
      } else if (type === "bool" && typeof value === "boolean") {
        const flipped = !value;
        cases.push({ label: `${name}=${flipped}`, overrides: [{ name, text: String(flipped), value: flipped }] });
      } else if (type === "color" && typeof value === "string") {
        const alt = shiftColorHex(value);
        if (alt.toLowerCase() !== value.toLowerCase()) {
          cases.push({ label: `${name}=${alt}`, overrides: [{ name, text: alt, value: alt }] });
        }
      }
    } else if (typeof raw === "boolean") {
      const flipped = !raw;
      cases.push({ label: `${name}=${flipped}`, overrides: [{ name, text: String(flipped), value: flipped }] });
    } else if (typeof raw === "string" && raw.startsWith("#")) {
      const alt = shiftColorHex(raw);
      if (alt.toLowerCase() !== raw.toLowerCase()) {
        cases.push({ label: `${name}=${alt}`, overrides: [{ name, text: alt, value: alt }] });
      }
    }
  }
  return cases;
}

/** 複数の `--sweep` 指定を直積で展開して、実行するケース一覧を作る。 */
export function expandSweepCases(json: JsonValue, specs: readonly SweepSpec[]): SweepCase[] {
  const params = isObject(json) && isObject(json.params) ? json.params : {};
  const paramNames = Object.keys(params);

  let cases: SweepCase[] = [{ label: "", overrides: [] }];
  for (const spec of specs) {
    let group: SweepCase[];
    if (spec.kind === "bounds") {
      group = expandBounds(params);
    } else {
      if (!Object.hasOwn(params, spec.name)) {
        const near = suggest(spec.name, paramNames);
        const list = paramNames.length > 0 ? `あるのは ${paramNames.join("、")} です。` : "このグラフに params はありません。";
        throw new CliError("E_ARGS", "--sweep", `params に "${spec.name}" はありません。${list}`, near ? `--sweep ${near}=… と書く。` : undefined);
      }
      group = spec.values.map((item) => ({ label: `${item.name}=${item.text}`, overrides: [item] }));
    }
    const next: SweepCase[] = [];
    for (const base of cases) {
      for (const add of group) {
        const label = base.label === "" ? add.label : add.label === "default" ? base.label : `${base.label} ${add.label}`;
        // 同じ param が重なれば、後ろの指定が優先。
        const merged = new Map<string, SweepOverride>();
        for (const item of base.overrides) merged.set(item.name, item);
        for (const item of add.overrides) merged.set(item.name, item);
        next.push({ label, overrides: [...merged.values()] });
        if (next.length > MAX_SWEEP_CASES) {
          throw new CliError(
            "E_ARGS",
            "--sweep",
            `--sweep の組み合わせが上限の ${MAX_SWEEP_CASES} 通りを超えます。`,
            "軸の数・範囲を絞るか、刻みを大きくする。",
          );
        }
      }
    }
    cases = next;
  }
  return cases.map((item) => ({ label: item.label || "default", overrides: item.overrides }));
}

/** 比較コンタクトシートに並べる代表フレーム番号を選ぶ（最大 maxSamples コマ）。 */
export function sampleFrameIndices(frameCount: number, maxSamples = 5): number[] {
  if (frameCount <= maxSamples) return Array.from({ length: frameCount }, (_, i) => i);
  const set = new Set<number>();
  for (let i = 0; i < maxSamples; i++) {
    set.add(Math.round(((frameCount - 1) * i) / (maxSamples - 1)));
  }
  return [...set].sort((a, b) => a - b);
}

/** `<name>.sweep.json` の内容を作る。1 パターン 1 ブロックで決定的に書く。`disabled` は、`--disable` で無効にしたノードがあるときだけ書く。 */
export function formatSweepJson(source: string, reports: readonly SweepCaseReport[], disabledNodes: readonly string[] = []): string {
  const lines = reports.map((report) => {
    const fields = [
      `"label": ${JSON.stringify(report.label)}`,
      `"params": ${JSON.stringify(report.params)}`,
      ...(report.error !== null ? [`"error": ${JSON.stringify(report.error)}`] : []),
      `"peakCoverage": ${report.peakCoverage}`,
      `"peakSolid": ${report.peakSolid}`,
      `"maxAlpha": ${report.maxAlpha}`,
      `"edgeFrames": [${report.edgeFrames.join(", ")}]`,
      ...(report.loopSeam ? [`"loopSeam": { "seam": ${report.loopSeam.seam}, "typical": ${report.loopSeam.typical} }`] : []),
      `"warnings": [${report.warnings.map((w) => JSON.stringify(w.code)).join(", ")}]`,
    ];
    return `    { ${fields.join(", ")} }`;
  });
  const disabled = disabledNodes.length > 0 ? `  "disabled": [${disabledNodes.map((id) => JSON.stringify(id)).join(", ")}],\n` : "";
  return `{\n  "source": ${JSON.stringify(source)},\n${disabled}  "cases": [\n${lines.join(",\n")}\n  ]\n}\n`;
}
