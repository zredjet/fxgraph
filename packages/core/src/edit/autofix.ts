// 描画警告に対する安全なワンクリック CST 自動修正提案（純粋関数・Node 非依存）。
// エディタのライブ品質スコアパネルから 1 回の Undo で安全に適用できるパッチを作る。

import { validateText, type Registry } from "../graph/compile";
import type { JsonObject, JsonValue } from "../graph/types";
import { parseCst, valueOf } from "./cst";
import { insertNodeOnEdge, setNodeValue } from "./ops";

export interface QuickFixProposal {
  code: string;
  summary: string;
  apply(text: string): string;
}

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function scaleNumberOrAnim(raw: JsonValue, factor: number): JsonValue | null {
  if (typeof raw === "number") return Number((raw * factor).toFixed(4));
  if (isObject(raw)) {
    if (typeof raw.from === "number" && typeof raw.to === "number") {
      return { ...raw, from: Number((raw.from * factor).toFixed(4)), to: Number((raw.to * factor).toFixed(4)) };
    }
    if (Array.isArray(raw.keys)) {
      let touched = false;
      const keys = raw.keys.map((entry) => {
        if (Array.isArray(entry) && typeof entry[1] === "number") {
          touched = true;
          return [entry[0]!, Number((entry[1] * factor).toFixed(4)), ...entry.slice(2)];
        }
        return entry;
      });
      if (touched) return { ...raw, keys };
    }
  }
  return null;
}

/** 警告コード一覧（W_CLIPPED / W_BLOWN_OUT / W_ENDS_VISIBLE）から、安全に適用できる CST 自動修正案を列挙する。 */
export function proposeQuickFixes(text: string, registry: Registry, warningCodes: readonly string[]): QuickFixProposal[] {
  const uniqueCodes = [...new Set(warningCodes)];
  if (uniqueCodes.length === 0) return [];
  const cst = parseCst(text);
  if (!cst) return [];
  const parsed = valueOf(text, cst) as JsonValue;
  if (!isObject(parsed) || !isObject(parsed.nodes)) return [];
  const nodes = parsed.nodes;
  const outputEntry = Object.entries(nodes).find(([, raw]) => isObject(raw) && typeof raw.type === "string" && raw.type.startsWith("output."));
  const proposals: QuickFixProposal[] = [];

  if (uniqueCodes.includes("W_CLIPPED")) {
    // 1) particle.* の edgeFade が 0 / 未指定なら 0.1 を設定、そうでなければ図形の半径・サイズを 0.85 倍にする。
    const particleId = Object.entries(nodes).find(
      ([, raw]) => isObject(raw) && (raw.type === "particle.emit" || raw.type === "particle.simulate") && (typeof raw.edgeFade !== "number" || raw.edgeFade < 0.08),
    )?.[0];
    if (particleId) {
      proposals.push({
        code: "W_CLIPPED",
        summary: `ノード "${particleId}" に edgeFade: 0.12 を設定して端切れを防止`,
        apply: (src) => setNodeValue(src, registry, particleId, "edgeFade", 0.12),
      });
    } else {
      const sizeKeys = ["outerRadius", "radius", "width", "height", "size", "length"] as const;
      const shapeTarget = Object.entries(nodes).find(([, raw]) => {
        if (!isObject(raw) || typeof raw.type !== "string" || !raw.type.startsWith("shape.")) return false;
        return sizeKeys.some((k) => raw[k] !== undefined && scaleNumberOrAnim(raw[k]!, 0.84) !== null);
      });
      if (shapeTarget) {
        const [sid, raw] = shapeTarget;
        const obj = raw as JsonObject;
        proposals.push({
          code: "W_CLIPPED",
          summary: `ノード "${sid}" のサイズを 84% に縮小して余白を確保`,
          apply: (src) => {
            let next = src;
            for (const k of sizeKeys) {
              if (obj[k] !== undefined) {
                const scaled = scaleNumberOrAnim(obj[k]!, 0.84);
                if (scaled !== null) next = setNodeValue(next, registry, sid, k, scaled);
              }
            }
            return next;
          },
        });
      }
    }
  }

  if (uniqueCodes.includes("W_BLOWN_OUT")) {
    const glowTarget = Object.entries(nodes).find(
      ([, raw]) =>
        isObject(raw) &&
        (raw.type === "filter.glow" || raw.type === "filter.bloom" || raw.type === "filter.lensFlare") &&
        (raw.strength !== undefined || raw.intensity !== undefined),
    );
    if (glowTarget) {
      const [gid, raw] = glowTarget;
      const obj = raw as JsonObject;
      const key = obj.strength !== undefined ? "strength" : "intensity";
      const scaled = scaleNumberOrAnim(obj[key]!, 0.65);
      if (scaled !== null) {
        proposals.push({
          code: "W_BLOWN_OUT",
          summary: `ノード "${gid}" の ${key} を 65% に抑えて白飛びを軽減`,
          apply: (src) => setNodeValue(src, registry, gid, key, scaled),
        });
      }
    } else if (outputEntry) {
      const [outId] = outputEntry;
      proposals.push({
        code: "W_BLOWN_OUT",
        summary: `出力 "${outId}" の直前に color.tonemap（ACES）を挿入して白飛びを抑える`,
        apply: (src) => {
          const inserted = insertNodeOnEdge(src, registry, outId, "in", "color.tonemap");
          return setNodeValue(inserted.text, registry, inserted.id, "exposure", 0.9);
        },
      });
    }
  }

  if (uniqueCodes.includes("W_ENDS_VISIBLE") && outputEntry) {
    const [outId] = outputEntry;
    proposals.push({
      code: "W_ENDS_VISIBLE",
      summary: `出力 "${outId}" の直前に終端フェードアウト（color.opacity）を挿入`,
      apply: (src) => {
        const inserted = insertNodeOnEdge(src, registry, outId, "in", "color.opacity");
        return setNodeValue(inserted.text, registry, inserted.id, "opacity", { keys: [[0, 1], [0.78, 1], [1, 0, "outQuad"]] });
      },
    });
  }

  // 実際に検証を通る安全パッチだけを返す。
  return proposals.filter((p) => {
    try {
      return validateText(p.apply(text), registry).ok;
    } catch {
      return false;
    }
  });
}

/** 提案されたすべての安全修正パッチを順に適用したテキストを返す。 */
export function applyQuickFixes(text: string, registry: Registry, warningCodes: readonly string[]): { text: string; applied: string[] } {
  const proposals = proposeQuickFixes(text, registry, warningCodes);
  let current = text;
  const applied: string[] = [];
  for (const proposal of proposals) {
    try {
      const candidate = proposal.apply(current);
      if (validateText(candidate, registry).ok) {
        current = candidate;
        applied.push(proposal.summary);
      }
    } catch {
      // 競合する個別パッチはスキップする。
    }
  }
  return { text: current, applied };
}
