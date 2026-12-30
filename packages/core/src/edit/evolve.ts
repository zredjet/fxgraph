// 決定的パラメータ変異エンジン（Wave 15：CLI `fxgraph evolve` とエディタ GUI Evolve の共通コア）。
// Node 非依存の純粋 TypeScript。同じグラフ・seed・mutate・count なら常に 100% 同一の候補列を返す。

import { hsvToRgb, parseColor, rgbToHsv } from "../graph/color";
import type { JsonObject, JsonValue } from "../graph/types";

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 決定的 32 ビットハッシュ（0〜1 の浮動小数）。 */
export function evolveDetRand(seed: number, a: number, b: number): number {
  let x = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(a + 1, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 8) / 16777216;
}

function formatHex(r: number, g: number, b: number, a: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return a < 0.996 ? `#${h(r)}${h(g)}${h(b)}${h(a)}` : `#${h(r)}${h(g)}${h(b)}`;
}

export interface MutableParamSpec {
  name: string;
  kind: "number" | "int" | "color";
  value: number | string;
  min?: number;
  max?: number;
}

export interface EvolveCandidateSpec {
  id: string;
  overrides: Record<string, JsonValue>;
}

/** グラフ JSON のトップレベル `params` から自動変異できる数値・整数・色パラメータを抽出する。`only` 指定時は該当名のみ返す。 */
export function collectMutableParams(root: JsonValue, options?: { only?: readonly string[] }): MutableParamSpec[] {
  if (!isObject(root) || !isObject(root.params)) return [];
  const allow = options?.only && options.only.length > 0 ? new Set(options.only) : null;
  const specs: MutableParamSpec[] = [];
  for (const [name, raw] of Object.entries(root.params)) {
    if (allow && !allow.has(name)) continue;
    if (typeof raw === "number") {
      specs.push({ name, kind: "number", value: raw });
    } else if (typeof raw === "string" && parseColor(raw)) {
      specs.push({ name, kind: "color", value: raw });
    } else if (isObject(raw)) {
      const val = raw.value;
      const type = raw.type;
      if ((type === "int" || type === "number") && typeof val === "number") {
        specs.push({
          name,
          kind: type,
          value: val,
          ...(typeof raw.min === "number" ? { min: raw.min } : {}),
          ...(typeof raw.max === "number" ? { max: raw.max } : {}),
        });
      } else if (type === "color" && typeof val === "string" && parseColor(val)) {
        specs.push({ name, kind: "color", value: val });
      }
    }
  }
  return specs;
}

/** 指定候補番号の決定的パラメータ上書きマップを生成する。複数色には共通色相シフトを掛けて調和を保つ。 */
export function mutateParamOverrides(
  specs: readonly MutableParamSpec[],
  seed: number,
  candidateIndex: number,
  mutate: number,
): Record<string, JsonValue> {
  const sharedHueDelta = (evolveDetRand(seed, candidateIndex, 999) - 0.5) * 2 * mutate * 0.65;
  const overrides: Record<string, JsonValue> = {};
  specs.forEach((spec, pi) => {
    const r = evolveDetRand(seed, candidateIndex, pi);
    if (spec.kind === "color" && typeof spec.value === "string") {
      const parsed = parseColor(spec.value)!;
      const [h, s, v] = rgbToHsv(parsed[0], parsed[1], parsed[2]);
      const localHue = (r - 0.5) * 0.08 * mutate;
      const nextH = (((h + sharedHueDelta + localHue) % 1) + 1) % 1;
      const sDelta = (evolveDetRand(seed, candidateIndex, pi + 200) - 0.5) * 0.25 * mutate;
      const vDelta = (evolveDetRand(seed, candidateIndex, pi + 400) - 0.5) * 0.2 * mutate;
      const nextS = s > 0.05 ? Math.max(0.12, Math.min(1, s + sDelta)) : s;
      const nextV = Math.max(0.18, Math.min(1, v + vDelta));
      const [rr, gg, bb] = hsvToRgb(nextH, nextS, nextV);
      overrides[spec.name] = formatHex(rr, gg, bb, parsed[3]);
    } else if ((spec.kind === "number" || spec.kind === "int") && typeof spec.value === "number") {
      const lo = spec.min ?? (spec.value >= 0 ? spec.value * 0.5 : spec.value * 1.5);
      const hi = spec.max ?? (spec.value > 0 ? spec.value * 1.5 : spec.value === 0 ? 1 : spec.value * 0.5);
      const span = Math.max(1e-4, hi - lo);
      let next = spec.value + (r - 0.5) * 2 * mutate * span;
      next = Math.max(lo, Math.min(hi, next));
      next = spec.kind === "int" ? Math.round(next) : Math.round(next * 1000) / 1000;
      overrides[spec.name] = next;
    }
  });
  return overrides;
}

/** 変異候補を `count` 件決定的に生成する（`m1`..`m<count>`）。`only` を指定すると対象パラメータのみ変異させる。 */
export function generateEvolveCandidates(
  root: JsonValue,
  options: { count: number; mutate: number; seed: number; only?: readonly string[] },
): EvolveCandidateSpec[] {
  const specs = collectMutableParams(root, options.only && options.only.length > 0 ? { only: options.only } : undefined);
  if (specs.length === 0) return [];
  const count = Math.max(1, Math.min(24, Math.trunc(options.count)));
  const out: EvolveCandidateSpec[] = [];
  for (let i = 1; i <= count; i++) {
    out.push({
      id: `m${i}`,
      overrides: mutateParamOverrides(specs, options.seed, i, options.mutate),
    });
  }
  return out;
}
