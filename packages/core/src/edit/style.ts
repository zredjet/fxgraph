// アートスタイル自動変換（Wave 17: `fxgraph mutate-style` ＆エディタ共有）。
// 既存グラフの出力直前に検証済みポストプロセス段を CST 編集で自動組み込みする。

import { validateText, type Registry } from "../graph/compile";
import type { JsonValue } from "../graph/types";
import { findMember, parseCst, valueOf, type CstObject } from "./cst";
import { EditError, addNode, connectInput } from "./ops";

export type StylePresetName = "pixel" | "anime" | "painterly" | "holo" | "ink";

export const STYLE_PRESET_NAMES: readonly StylePresetName[] = ["pixel", "anime", "painterly", "holo", "ink"];

export interface StyleStepSpec {
  idBase: string;
  type: string;
  params: Readonly<Record<string, JsonValue>>;
}

export interface StylePresetDef {
  name: StylePresetName;
  label: string;
  description: string;
  steps: readonly StyleStepSpec[];
}

export const STYLE_PRESETS: Readonly<Record<StylePresetName, StylePresetDef>> = {
  pixel: {
    name: "pixel",
    label: "ドット絵（色トレス）",
    description: "ピクセル化・階調削減・半透明フリンジ除去と色トレス 1px 輪郭を付与する",
    steps: [
      { idBase: "stylePixel", type: "filter.pixelate", params: { sizePx: 3 } },
      { idBase: "styleQuant", type: "color.quantize", params: { levels: 6 } },
      {
        idBase: "styleClean",
        type: "filter.pixelClean",
        params: { alphaCut: 0.42, outlineMode: "4way", outlineStyle: "selective", outlineDarken: 0.58, removeOrphans: true },
      },
    ],
  },
  anime: {
    name: "anime",
    label: "アニメセル調",
    description: "3 段階セル陰影とアニメ風のシャープなインク輪郭線を重ねる",
    steps: [
      { idBase: "styleShade", type: "filter.shade", params: { steps: 3, bevelPx: 4, shadow: 0.45, highlight: 0.25 } },
      { idBase: "styleEdge", type: "filter.edge", params: { threshold: 0.16, thicknessPx: 1.4, color: "#161224", opacity: 0.85 } },
    ],
  },
  painterly: {
    name: "painterly",
    label: "油彩・筆致",
    description: "Kuwahara ブラシ筆致と ACES トーンマップで絵画調に仕上げる",
    steps: [
      { idBase: "stylePaint", type: "filter.painterly", params: { radiusPx: 4, sharpness: 6, mix: 0.9 } },
      { idBase: "styleTone", type: "color.tonemap", params: { mode: "aces", exposure: 1.06 } },
    ],
  },
  holo: {
    name: "holo",
    label: "玉虫ホログラム",
    description: "薄膜干渉の玉虫光沢と CRT 走査線・色収差でサイバーホログラム化する",
    steps: [
      { idBase: "styleIrid", type: "filter.iridescence", params: { strength: 0.85, thickness: 2.0, shift: "t", fresnel: 1.4, mode: "overlay" } },
      { idBase: "styleCrt", type: "filter.crt", params: { scanlines: 0.4, curvature: 0.06, chromatic: 1.5, vignette: 0.12 } },
    ],
  },
  ink: {
    name: "ink",
    label: "マンガ網点インク",
    description: "ハーフトーン網点と濃いインク輪郭でコミック・マンガ調に仕上げる",
    steps: [
      { idBase: "styleHalftone", type: "filter.halftone", params: { shape: "dot", mode: "mono", sizePx: 5, contrast: 1.35 } },
      { idBase: "styleInk", type: "filter.edge", params: { threshold: 0.14, thicknessPx: 1.6, color: "#120e1c", opacity: 0.92 } },
    ],
  },
};

export interface StyleMutationResult {
  style: StylePresetName;
  label: string;
  addedNodes: string[];
  rewiredOutputs: string[];
  text: string;
}

/** 既存グラフの出力ノード直前へアートスタイル変換チェーンを CST 編集で自動組み込みする。 */
export function mutateStyleGraphText(text: string, registry: Registry, style: StylePresetName): StyleMutationResult {
  const preset = STYLE_PRESETS[style];
  if (!preset) {
    throw new EditError("E_EDIT_TARGET", `未知のスタイル "${String(style)}" です。使えるのは ${STYLE_PRESET_NAMES.join("、")} です。`);
  }

  const root = parseCst(text);
  if (!root || root.kind !== "object") throw new EditError("E_EDIT_FILE", "グラフのルートがオブジェクトではありません。");
  const nodesMember = findMember(root, "nodes");
  if (!nodesMember || nodesMember.value.kind !== "object") {
    throw new EditError("E_EDIT_FILE", 'グラフに "nodes" オブジェクトがありません。');
  }

  const outputs: { id: string; source: string }[] = [];
  for (const m of (nodesMember.value as CstObject).members) {
    if (m.value.kind !== "object") continue;
    const typeM = findMember(m.value, "type");
    const inM = findMember(m.value, "in");
    if (!typeM || !inM) continue;
    const type = valueOf(text, typeM.value);
    const src = valueOf(text, inM.value);
    if (typeof type === "string" && type.startsWith("output.") && typeof src === "string") {
      outputs.push({ id: m.key, source: src });
    }
  }
  if (outputs.length === 0) {
    throw new EditError("E_EDIT_TARGET", "出力ノード（output.*）が見つかりません。");
  }

  // 主出力の入力元を共有するすべての出力ノード（spritesheet + gif 等）をまとめて差し替える。
  const primarySource = outputs[0]!.source;
  const targets = outputs.filter((o) => o.source === primarySource);

  const usedIds = new Set<string>((nodesMember.value as CstObject).members.map((m) => m.key));
  const pickId = (base: string): string => {
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    for (let n = 2; ; n++) {
      const cand = `${base}${n}`;
      if (!usedIds.has(cand)) {
        usedIds.add(cand);
        return cand;
      }
    }
  };

  let next = text;
  let prevId = primarySource;
  const addedNodes: string[] = [];

  for (const step of preset.steps) {
    const added = addNode(next, registry, step.type, {
      id: pickId(step.idBase),
      values: { in: prevId, ...step.params },
    });
    next = added.text;
    prevId = added.id;
    addedNodes.push(added.id);
  }

  for (const out of targets) {
    next = connectInput(next, registry, out.id, "in", prevId);
  }

  const check = validateText(next, registry);
  if (!check.ok) {
    throw new EditError("E_EDIT_TARGET", `スタイル "${style}" の適用後に検証エラーが出ました: ${check.issues[0]?.message ?? ""}`);
  }

  return {
    style,
    label: preset.label,
    addedNodes,
    rewiredOutputs: targets.map((t) => t.id),
    text: next,
  };
}
