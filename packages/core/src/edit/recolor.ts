// グラフの一括カラーリマッピング＆スウォッチ置換（純粋関数・CST 安全編集・Node 非依存）。
// CLI (`fxgraph recolor`) と GUI エディタ (`TuneScreen` リカラースタジオ) の両方で共有する。

import { parseColor } from "../graph/color";
import type { Registry } from "../graph/compile";
import type { JsonObject, JsonValue } from "../graph/types";
import { parseCst, valueOf } from "./cst";
import { setGraphParamValue, setNodeValue, setVariant } from "./ops";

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

export const RECOLOR_THEME_LABELS: Readonly<Record<string, string>> = {
  fire: "火",
  ice: "氷",
  thunder: "雷",
  poison: "毒",
  light: "光",
  dark: "闇",
  wind: "風",
  earth: "土",
  water: "水",
  cyber: "サイバー",
};

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
  luma: number;
}

export interface RecolorChange {
  target: string;
  before: string;
  after: string;
}

export interface RecolorGraphResult {
  text: string;
  changes: RecolorChange[];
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

function normalizeHexKey(text: string): string | null {
  const parsed = parseHexRgba(text);
  if (!parsed) return null;
  return formatHexRgba(parsed.r, parsed.g, parsed.b, parsed.a).toLowerCase();
}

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

function mapColorByLuma(color: RgbColor, minLuma: number, maxLuma: number, palette: readonly RgbColor[]): string {
  const span = maxLuma - minLuma;
  const u = span > 0.05 ? (color.luma - minLuma) / span : color.luma;
  return samplePalette(palette, u, color.a);
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * グラフテキストの色（params およびノード直書き色・グラデーション）を明度順を保ったまま
 * ターゲットパレット（HEX 文字列配列）へ CST 編集でリカラーする。
 * `variantName` 指定時は color 型の params のみからバリアント定義を追記・更新する。
 */
export function recolorGraphText(
  originalText: string,
  registry: Registry,
  paletteHexes: readonly string[],
  variantName?: string,
): RecolorGraphResult {
  const palette: RgbColor[] = [];
  for (const hex of paletteHexes) {
    const parsed = parseHexRgba(hex);
    if (parsed) palette.push(parsed);
  }
  if (palette.length === 0) return { text: originalText, changes: [] };
  palette.sort((a, b) => a.luma - b.luma);

  const cst = parseCst(originalText);
  if (!cst) return { text: originalText, changes: [] };
  const parsedRoot = valueOf(originalText, cst) as JsonValue;
  const root = isObject(parsedRoot) ? parsedRoot : {};
  const rawParams = isObject(root.params) ? root.params : {};
  const rawNodes = isObject(root.nodes) ? root.nodes : {};

  const colorParams: { name: string; hex: string; parsed: RgbColor }[] = [];
  const gradientParams: { name: string; raw: JsonValue[] }[] = [];
  for (const [name, raw] of Object.entries(rawParams)) {
    const val = isObject(raw) ? raw.value : raw;
    if (typeof val === "string") {
      const parsed = parseHexRgba(val);
      if (parsed) colorParams.push({ name, hex: val, parsed });
    } else if (isObject(raw) && raw.type === "gradient" && Array.isArray(val)) {
      gradientParams.push({ name, raw: val });
    }
  }

  const changes: RecolorChange[] = [];
  let nextText = originalText;

  if (variantName) {
    if (colorParams.length === 0) return { text: originalText, changes: [] };
    const minL = Math.min(...colorParams.map((p) => p.parsed.luma));
    const maxL = Math.max(...colorParams.map((p) => p.parsed.luma));
    const overrides: Record<string, JsonValue> = {};
    for (const cp of colorParams) {
      const nextHex = mapColorByLuma(cp.parsed, minL, maxL, palette);
      overrides[cp.name] = nextHex;
      changes.push({ target: `variants.${variantName}.${cp.name}`, before: cp.hex, after: nextHex });
    }
    nextText = setVariant(nextText, variantName, overrides);
    return { text: nextText, changes };
  }

  const allColorLumas: number[] = colorParams.map((p) => p.parsed.luma);
  for (const gp of gradientParams) {
    for (const stop of gp.raw) {
      const hex = typeof stop === "string" ? stop : Array.isArray(stop) && typeof stop[1] === "string" ? stop[1] : null;
      if (hex && !hex.startsWith("$")) {
        const parsed = parseHexRgba(hex);
        if (parsed) allColorLumas.push(parsed.luma);
      }
    }
  }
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
    const nextHex = mapColorByLuma(cp.parsed, minL, maxL, palette);
    nextText = setGraphParamValue(nextText, cp.name, nextHex);
    changes.push({ target: `params.${cp.name}`, before: cp.hex, after: nextHex });
  }
  for (const gp of gradientParams) {
    const nextStops: JsonValue[] = gp.raw.map((stop) => {
      if (typeof stop === "string" && !stop.startsWith("$")) {
        const parsed = parseHexRgba(stop);
        if (!parsed) return stop;
        const nextHex = mapColorByLuma(parsed, minL, maxL, palette);
        changes.push({ target: `params.${gp.name}`, before: stop, after: nextHex });
        return nextHex;
      }
      if (Array.isArray(stop) && stop.length === 2 && typeof stop[1] === "string" && !stop[1].startsWith("$")) {
        const parsed = parseHexRgba(stop[1]);
        if (!parsed) return stop;
        const nextHex = mapColorByLuma(parsed, minL, maxL, palette);
        changes.push({ target: `params.${gp.name}`, before: stop[1], after: nextHex });
        return [stop[0]!, nextHex];
      }
      return stop;
    });
    nextText = setGraphParamValue(nextText, gp.name, nextStops);
  }
  for (const nt of nodeColorTargets) {
    if (nt.kind === "color" && typeof nt.raw === "string") {
      const parsed = parseHexRgba(nt.raw)!;
      const nextHex = mapColorByLuma(parsed, minL, maxL, palette);
      nextText = setNodeValue(nextText, registry, nt.nodeId, nt.paramName, nextHex);
      changes.push({ target: `nodes.${nt.nodeId}.${nt.paramName}`, before: nt.raw, after: nextHex });
    } else if (nt.kind === "gradient" && Array.isArray(nt.raw)) {
      const nextStops: JsonValue[] = nt.raw.map((stop) => {
        if (typeof stop === "string" && !stop.startsWith("$")) {
          const parsed = parseHexRgba(stop);
          if (!parsed) return stop;
          const nextHex = mapColorByLuma(parsed, minL, maxL, palette);
          changes.push({ target: `nodes.${nt.nodeId}.${nt.paramName}`, before: stop, after: nextHex });
          return nextHex;
        }
        if (Array.isArray(stop) && stop.length === 2 && typeof stop[1] === "string" && !stop[1].startsWith("$")) {
          const parsed = parseHexRgba(stop[1]);
          if (!parsed) return stop;
          const nextHex = mapColorByLuma(parsed, minL, maxL, palette);
          changes.push({ target: `nodes.${nt.nodeId}.${nt.paramName}[${String(stop[0])}]`, before: stop[1], after: nextHex });
          return [stop[0]!, nextHex];
        }
        return stop;
      });
      nextText = setNodeValue(nextText, registry, nt.nodeId, nt.paramName, nextStops);
    }
  }
  return { text: nextText, changes };
}

/**
 * グラフ全体（params・ノードの color / gradient）で指定の HEX 色に一致する箇所を 1 回の CST 編集群で新しい色へ置換する。
 * エディタのパレットバー一括差し替えで使う。
 */
export function replaceHexAcrossGraph(
  originalText: string,
  registry: Registry,
  fromHex: string,
  toHex: string,
): RecolorGraphResult {
  const fromKey = normalizeHexKey(fromHex);
  const toKey = normalizeHexKey(toHex);
  if (!fromKey || !toKey || fromKey === toKey) return { text: originalText, changes: [] };

  const cst = parseCst(originalText);
  if (!cst) return { text: originalText, changes: [] };
  const parsedRoot = valueOf(originalText, cst) as JsonValue;
  const root = isObject(parsedRoot) ? parsedRoot : {};
  const rawParams = isObject(root.params) ? root.params : {};
  const rawNodes = isObject(root.nodes) ? root.nodes : {};

  let nextText = originalText;
  const changes: RecolorChange[] = [];

  for (const [name, raw] of Object.entries(rawParams)) {
    const val = isObject(raw) ? raw.value : raw;
    if (typeof val === "string" && normalizeHexKey(val) === fromKey) {
      nextText = setGraphParamValue(nextText, name, toKey);
      changes.push({ target: `params.${name}`, before: val, after: toKey });
    }
  }

  for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
    if (!isObject(rawNode) || typeof rawNode.type !== "string") continue;
    const def = registry.get(rawNode.type);
    if (!def) continue;
    for (const [paramName, paramDef] of Object.entries(def.params)) {
      const val = rawNode[paramName];
      if (val === undefined) continue;
      if (paramDef.kind === "color" && typeof val === "string" && !val.startsWith("$") && normalizeHexKey(val) === fromKey) {
        nextText = setNodeValue(nextText, registry, nodeId, paramName, toKey);
        changes.push({ target: `nodes.${nodeId}.${paramName}`, before: val, after: toKey });
      } else if (paramDef.kind === "gradient" && Array.isArray(val)) {
        let changed = false;
        const nextStops: JsonValue[] = val.map((stop) => {
          if (typeof stop === "string" && !stop.startsWith("$") && normalizeHexKey(stop) === fromKey) {
            changed = true;
            changes.push({ target: `nodes.${nodeId}.${paramName}`, before: stop, after: toKey });
            return toKey;
          }
          if (Array.isArray(stop) && stop.length === 2 && typeof stop[1] === "string" && !stop[1].startsWith("$") && normalizeHexKey(stop[1]) === fromKey) {
            changed = true;
            changes.push({ target: `nodes.${nodeId}.${paramName}[${String(stop[0])}]`, before: stop[1], after: toKey });
            return [stop[0]!, toKey];
          }
          return stop;
        });
        if (changed) {
          nextText = setNodeValue(nextText, registry, nodeId, paramName, nextStops);
        }
      }
    }
  }
  return { text: nextText, changes };
}
