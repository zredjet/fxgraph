// グラフ保守性・ループ継ぎ目・パラメータ衛生の静的リント（Wave 16）。
// ブラウザ不要の純粋 TypeScript。`fxgraph lint` およびエディタ診断で共通利用可能。

import { parseColor } from "./color";
import { validateText, type Registry } from "./compile";
import { drawnNodes } from "./flipbook";
import { parseJson } from "./json";
import type { CompiledGraph, CompiledNode, JsonObject, JsonValue } from "./types";

export type LintSeverity = "error" | "warning" | "info";

export interface LintIssue {
  code: string;
  severity: LintSeverity;
  path: string;
  message: string;
  hint?: string;
}

export interface LintReport {
  ok: boolean;
  errors: number;
  warnings: number;
  infos: number;
  issues: LintIssue[];
}

const PERIODIC_PARAMS = new Set([
  "phase",
  "evolution",
  "rotation",
  "rotate",
  "angle",
  "arcStart",
  "offset",
  "flowPhase",
  "scroll",
  "shift",
]);

function isWholeTraceCycles(delta: number, copies: number): boolean {
  const scaled = delta * copies;
  return Math.abs(scaled - Math.round(scaled)) < 1e-4;
}

function isPeriodicTraceStartExpr(expr: string, copies: number): boolean {
  if (isPeriodicExpr(expr)) return true;
  const s = expr.replace(/\s+/g, "");
  // t / -t / t+offset / offset+t / offset-t は 1 周（copies 倍で整数周）になるためシームレス。
  if (/^(?:[+-]?)t(?:[+-][^t]+)?$/.test(s) || /^[^t]+[+-]t$/.test(s)) return true;
  // k*t (+ b) または t*k (+ b) は k * copies が整数のときのみシームレス。
  const m1 = s.match(/^([+-]?\d+(?:\.\d+)?)\*t(?:[+-][^t]+)?$/);
  if (m1) return isWholeTraceCycles(Number(m1[1]), copies);
  const m2 = s.match(/^t\*([+-]?\d+(?:\.\d+)?)(?:[+-][^t]+)?$/);
  if (m2) return isWholeTraceCycles(Number(m2[1]), copies);
  return false;
}

function isObj(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPeriodicExpr(expr: string): boolean {
  if (!/\bt\b/.test(expr)) return true;
  return /\b(sin|cos|pingpong|fract|mod)\s*\(/.test(expr) || /\bTAU\b/.test(expr);
}

function collectHexLiterals(val: JsonValue, out: Set<string>): void {
  if (typeof val === "string") {
    if (!val.includes("$") && /^#[0-9a-fA-F]{3,8}$/.test(val.trim()) && parseColor(val.trim())) {
      const hex = val.trim().toLowerCase();
      // 純白・純黒・完全透明はマスク／下地用途のため除外する。
      if (hex !== "#ffffff" && hex !== "#fff" && hex !== "#000000" && hex !== "#000" && hex !== "#00000000") {
        out.add(hex);
      }
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectHexLiterals(item, out);
    return;
  }
  if (isObj(val)) {
    for (const child of Object.values(val)) collectHexLiterals(child, out);
  }
}

function checkNodeLoopPeriodicity(
  nodeId: string,
  rawNode: JsonObject,
  pathPrefix: string,
  issues: LintIssue[],
): void {
  const traceCopies =
    rawNode.type === "shape.border" && typeof rawNode.copies === "number" && Number.isFinite(rawNode.copies) && rawNode.copies >= 1
      ? Math.max(1, Math.min(8, Math.trunc(rawNode.copies)))
      : 1;
  for (const [key, val] of Object.entries(rawNode)) {
    if (key === "type" || key === "comment" || key === "disabled" || PERIODIC_PARAMS.has(key)) continue;
    // 立体の spin は、rotation と同じ絵の回転。ほかのノードの spin は、粒や破片ごとにばらつくので、360 度でも継ぎ目がつながらない。
    if (key === "spin" && rawNode.type === "image.volume") continue;
    if (key === "traceStart") {
      if (typeof val === "string") {
        if (/\bt\b/.test(val) && !isPeriodicTraceStartExpr(val, traceCopies)) {
          issues.push({
            code: "L_LOOP_NON_PERIODIC",
            severity: "warning",
            path: `${pathPrefix}.${nodeId}.${key}`,
            message: `loop: true のグラフで "${nodeId}.${key}" の式 "${val}" が外周 1 周（copies=${traceCopies} に対して 1/${traceCopies} の整数倍）と一致していません。`,
            hint: "t（1 周）や整数倍の周回式、または sin(TAU * t) などの周期式にしてください。",
          });
        }
      } else if (isObj(val)) {
        if ("from" in val && "to" in val) {
          const periodic =
            typeof val.from === "number" && typeof val.to === "number"
              ? isWholeTraceCycles(val.to - val.from, traceCopies)
              : JSON.stringify(val.from) === JSON.stringify(val.to);
          if (!periodic) {
            issues.push({
              code: "L_LOOP_NON_PERIODIC",
              severity: "warning",
              path: `${pathPrefix}.${nodeId}.${key}`,
              message: `loop: true のグラフで "${nodeId}.${key}" の tween 始点・終点が外周周期（1/${traceCopies} の整数倍）に一致していません。`,
              hint: `from と to の差を 1/${traceCopies} の整数倍（例: 0 → 1）にしてください。`,
            });
          }
        } else if (Array.isArray(val.keys) && val.keys.length >= 2) {
          const first = val.keys[0];
          const last = val.keys[val.keys.length - 1];
          if (Array.isArray(first) && Array.isArray(last) && first[0] === 0 && last[0] === 1) {
            const periodic =
              typeof first[1] === "number" && typeof last[1] === "number"
                ? isWholeTraceCycles(last[1] - first[1], traceCopies)
                : JSON.stringify(first[1]) === JSON.stringify(last[1]);
            if (!periodic) {
              issues.push({
                code: "L_LOOP_NON_PERIODIC",
                severity: "warning",
                path: `${pathPrefix}.${nodeId}.${key}`,
                message: `loop: true のグラフで "${nodeId}.${key}" の keys が外周周期（1/${traceCopies} の整数倍）に一致していません。`,
                hint: `t=0 と t=1 の差を 1/${traceCopies} の整数倍にしてください。`,
              });
            }
          }
        }
      }
      continue;
    }
    if (typeof val === "string") {
      if (/\bt\b/.test(val) && !isPeriodicExpr(val)) {
        issues.push({
          code: "L_LOOP_NON_PERIODIC",
          severity: "warning",
          path: `${pathPrefix}.${nodeId}.${key}`,
          message: `loop: true のグラフで "${nodeId}.${key}" の式 "${val}" が非周期的に t へ依存しています。`,
          hint: "sin(TAU * t) / cos(TAU * t) / pingpong(t) などの周期関数で包むと継ぎ目が消えます。",
        });
      }
    } else if (isObj(val)) {
      if ("from" in val && "to" in val) {
        if (JSON.stringify(val.from) !== JSON.stringify(val.to)) {
          issues.push({
            code: "L_LOOP_NON_PERIODIC",
            severity: "warning",
            path: `${pathPrefix}.${nodeId}.${key}`,
            message: `loop: true のグラフで "${nodeId}.${key}" に始点と終点が異なる tween が使われています。`,
            hint: "ループの継ぎ目で値が飛びます。keys で t=0 と t=1 を一致させるか周期式にしてください。",
          });
        }
      } else if (Array.isArray(val.keys) && val.keys.length >= 2) {
        const first = val.keys[0];
        const last = val.keys[val.keys.length - 1];
        if (Array.isArray(first) && Array.isArray(last) && first[0] === 0 && last[0] === 1) {
          if (JSON.stringify(first[1]) !== JSON.stringify(last[1])) {
            issues.push({
              code: "L_LOOP_NON_PERIODIC",
              severity: "warning",
              path: `${pathPrefix}.${nodeId}.${key}`,
              message: `loop: true のグラフで "${nodeId}.${key}" の keys が t=0 と t=1 で一致していません。`,
              hint: "t=0 と t=1 の値を同じにするとシームレスにつながります。",
            });
          }
        }
      }
    }
  }
}

/** 光の向きが決まった陰影を付けるノード。連番の上流に置くと、粒と一緒に陰影も回る。 */
const SHADING_TYPES: ReadonlySet<string> = new Set(["filter.shade", "filter.bevel", "filter.relight", "filter.dropShadow"]);

/** 粒の絵を回すか。式や動きが書いてあれば、回すと見なす。 */
function rotatesParticles(node: CompiledNode): boolean {
  const { align, angleJitter, spin } = node.params;
  if (align && !(align.kind === "const" && align.value === false)) return true;
  return [angleJitter, spin].some((expr) => expr !== undefined && !(expr.kind === "const" && expr.value === 0));
}

/** 連番（SPEC 14.7）に陰影を入れたまま、粒を回していないかを調べる。 */
function checkFlipbookShading(graph: CompiledGraph, issues: LintIssue[]): void {
  for (const [bookId, book] of graph.flipbooks) {
    const shading = book.order.filter((id) => SHADING_TYPES.has(graph.nodes[id]!.type) && graph.nodes[id]!.disabled !== true);
    if (shading.length === 0) continue;
    const rotated = Object.values(graph.nodes).filter((node) => node.inputs.in === bookId && node.disabled !== true && rotatesParticles(node));
    if (rotated.length === 0) continue;
    const quote = (ids: readonly string[]): string => ids.map((id) => `"${id}"`).join("、");
    issues.push({
      code: "L_FLIPBOOK_SHADE",
      severity: "warning",
      // 部品の中のノードの ID は「<使っているノード>.<中のノード>」。ファイルにあるノードの場所を示す。
      path: `nodes.${shading[0]!.split(".")[0]}`,
      message: `連番 "${bookId}" の上流に陰影を付けるノード（${quote(shading)}）があり、粒（${quote(rotated.map((node) => node.id))}）が絵を回しています。光の向きが粒ごとに変わります。`,
      hint: "連番には厚みや濃さだけを描き、陰影は粒を重ねた後に付ける（filter.shade の channel を luminance にする）。回さないなら、align を false、angleJitter と spin を 0 にする。",
    });
  }
}

export interface PartClusterSuggestion {
  /** 提案する部品名（英小文字始まり）。 */
  name: string;
  /** 抽出対象となるトップレベルノード ID 群（評価順・単一出口）。 */
  nodes: string[];
  /** 部品の外部入力となる上流ノード ID 群。 */
  inputs: string[];
  /** 部品の出口となるノード ID。 */
  out: string;
}

const COMMON_PART_MATCHERS: readonly {
  part: string;
  label: string;
  match: (types: ReadonlySet<string>) => boolean;
}[] = [
  {
    part: "glassHalo",
    label: "白背景向けガラス光輪",
    match: (t) => (t.has("shape.ring") || t.has("shape.circle")) && (t.has("filter.iridescence") || t.has("filter.chromatic") || t.has("filter.glint")),
  },
  {
    part: "hexBokehParticles",
    label: "六角玉ボケ粒子",
    match: (t) => (t.has("particle.simulate") || t.has("particle.emit")) && (t.has("filter.bokeh") || t.has("shape.polygon")),
  },
  {
    part: "prismCaustics",
    label: "透明プリズムコースティクス＆光条",
    match: (t) => t.has("pattern.caustics") && (t.has("filter.iridescence") || t.has("filter.glint") || t.has("filter.chromatic")),
  },
  {
    part: "bloomFinish",
    label: "ブルーム＋トーンマップ仕上げ",
    match: (t) => t.has("filter.bloom") && t.has("color.tonemap"),
  },
  {
    part: "bokehSparkle",
    label: "六角玉ボケグロー仕上げ",
    match: (t) => t.has("filter.bokeh") && !t.has("particle.simulate"),
  },
  {
    part: "iridescentRim",
    label: "薄膜玉虫コート",
    match: (t) => t.has("filter.iridescence") && !t.has("shape.ring") && !t.has("pattern.caustics"),
  },
];

function sanitizePartName(raw: string, used: ReadonlySet<string>): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, "");
  let base = cleaned ? cleaned[0]!.toLowerCase() + cleaned.slice(1) : "subfx";
  if (!/^[a-z]/.test(base)) base = `part_${base}`;
  let name = `${base}Part`;
  for (let i = 2; used.has(name); i++) name = `${base}Part${i}`;
  return name;
}

/**
 * グラフのトップレベル nodes から、単一出口で `parts` へ安全に抽出できるまとまったサブグラフ候補（3〜10 ノード）を検出する。
 * `L_HIGH_NODE_COUNT` の提案および `fxgraph part extract --auto` で共有する。
 */
export function suggestPartClusters(rawNodes: JsonObject, rawParts: JsonObject, registry: Registry): PartClusterSuggestion[] {
  const nodeIds = Object.keys(rawNodes);
  const typeOf = new Map<string, string>();
  const inputsOf = new Map<string, string[]>();
  const consumersOf = new Map<string, Set<string>>();

  for (const id of nodeIds) consumersOf.set(id, new Set());
  for (const [id, raw] of Object.entries(rawNodes)) {
    if (!isObj(raw) || typeof raw.type !== "string") continue;
    typeOf.set(id, raw.type);
    const def = registry.get(raw.type);
    const deps: string[] = [];
    const inputKeys = def ? Object.keys(def.inputs) : Object.keys(raw).filter((k) => k !== "type" && k !== "comment" && k !== "disabled");
    for (const key of inputKeys) {
      const target = raw[key];
      if (typeof target === "string" && target in rawNodes) {
        deps.push(target);
        consumersOf.get(target)?.add(id);
      }
    }
    inputsOf.set(id, deps);
  }

  const isExtractable = (id: string): boolean => {
    const t = typeOf.get(id);
    if (!t) return false;
    if (t.startsWith("output.") || t.startsWith("part.")) return false;
    return true;
  };

  // 出力ノードから到達可能なノード集合に限定し、未使用ブランチを自動抽出候補にしない。
  const outputIds = nodeIds.filter((id) => typeOf.get(id)?.startsWith("output.") === true);
  const reachable = new Set<string>();
  if (outputIds.length > 0) {
    const stack = [...outputIds];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (reachable.has(cur)) continue;
      reachable.add(cur);
      for (const dep of inputsOf.get(cur) ?? []) stack.push(dep);
    }
  } else {
    for (const id of nodeIds) reachable.add(id);
  }
  const totalExtractable = nodeIds.filter((id) => reachable.has(id) && isExtractable(id)).length;

  // 単一出口になる連結ブランチ候補を探索する（出力ノード直前や合成ノードの入力枝を起点に上流へ辿る）
  const rawCandidates: { nodes: string[]; inputs: string[]; out: string; truncated: boolean }[] = [];
  for (const outId of nodeIds) {
    if (!reachable.has(outId) || !isExtractable(outId)) continue;
    const consumers = consumersOf.get(outId);
    if (!consumers || consumers.size === 0) continue;

    // outId から上流へ、「集めた集合の外から参照されないノード」を貪欲に吸い上げる
    const cluster = new Set<string>([outId]);
    let truncated = false;
    let changed = true;
    while (changed) {
      changed = false;
      for (const cur of [...cluster]) {
        for (const dep of inputsOf.get(cur) ?? []) {
          if (cluster.has(dep) || !reachable.has(dep) || !isExtractable(dep)) continue;
          const depConsumers = consumersOf.get(dep);
          if (!depConsumers || depConsumers.size === 0) continue;
          const allInside = [...depConsumers].every((c) => cluster.has(c));
          if (allInside) {
            if (cluster.size >= 10) {
              truncated = true;
              continue;
            }
            cluster.add(dep);
            changed = true;
          }
        }
      }
    }
    if (cluster.size < 3) continue;
    // 小規模グラフで「出力以外の全ノードを丸ごと 1 部品化」するような過大な切り出しを防ぐ。
    if (totalExtractable <= 10 && cluster.size >= totalExtractable) continue;

    // 外部出口が outId ちょうど 1 つか再確認
    const externalOuts = [...cluster].filter((id) => [...(consumersOf.get(id) ?? [])].some((c) => !cluster.has(c)));
    if (externalOuts.length !== 1 || externalOuts[0] !== outId) continue;

    const extInputs: string[] = [];
    for (const id of cluster) {
      for (const dep of inputsOf.get(id) ?? []) {
        if (!cluster.has(dep) && !extInputs.includes(dep)) extInputs.push(dep);
      }
    }
    const orderedNodes = nodeIds.filter((id) => cluster.has(id));
    rawCandidates.push({ nodes: orderedNodes, inputs: extInputs, out: outId, truncated });
  }

  // 境界が綺麗な候補（途中打ち切りなし・外部入力 0〜1 個の独立レイヤー枝）を最優先に並べ、重複しない上位 3 件を選ぶ。
  rawCandidates.sort(
    (a, b) =>
      Number(a.truncated) - Number(b.truncated) ||
      (a.inputs.length <= 1 ? 0 : 1) - (b.inputs.length <= 1 ? 0 : 1) ||
      a.inputs.length - b.inputs.length ||
      b.nodes.length - a.nodes.length ||
      a.out.localeCompare(b.out),
  );
  const picked: PartClusterSuggestion[] = [];
  const usedNodes = new Set<string>();
  const usedPartNames = new Set<string>(Object.keys(rawParts));
  for (const cand of rawCandidates) {
    if (cand.nodes.some((id) => usedNodes.has(id))) continue;
    const name = sanitizePartName(cand.out, usedPartNames);
    usedPartNames.add(name);
    for (const id of cand.nodes) usedNodes.add(id);
    picked.push({ name, nodes: cand.nodes, inputs: cand.inputs, out: cand.out });
    if (picked.length >= 3) break;
  }
  return picked;
}

/** `.fx.json` 本文を静的解析し、検証結果・ループ周期性・パラメータ衛生・未使用要素を報告する。 */
export function lintGraphText(text: string, registry: Registry): LintReport {
  const issues: LintIssue[] = [];
  const validated = validateText(text, registry);
  for (const vi of validated.issues) {
    issues.push({
      code: vi.code,
      severity: vi.severity === "error" ? "error" : "warning",
      path: vi.path,
      message: vi.message,
      ...(vi.hint ? { hint: vi.hint } : {}),
    });
  }

  const parsed = parseJson(text);
  const root = parsed.value;
  if (!isObj(root)) {
    const errors = issues.filter((i) => i.severity === "error").length;
    const warnings = issues.filter((i) => i.severity === "warning").length;
    const infos = issues.filter((i) => i.severity === "info").length;
    return { ok: errors === 0, errors, warnings, infos, issues };
  }

  const rawParams = isObj(root.params) ? root.params : {};
  const rawNodes = isObj(root.nodes) ? root.nodes : {};
  const rawParts = isObj(root.parts) ? root.parts : {};
  const rawVariants = isObj(root.variants) ? root.variants : {};
  const isLoop = isObj(root.canvas) && root.canvas.loop === true;

  // 1. params の min/max 欠落・未使用チェック
  const nodesJson = JSON.stringify(rawNodes);
  const partsJson = JSON.stringify(rawParts);
  let colorParamCount = 0;
  for (const [pName, rawP] of Object.entries(rawParams)) {
    const refRe = new RegExp(`\\$${pName}(?![a-zA-Z0-9_])`);
    const used = refRe.test(nodesJson) || refRe.test(partsJson);
    if (!used) {
      issues.push({
        code: "L_UNUSED_PARAM",
        severity: "warning",
        path: `params.${pName}`,
        message: `調整値 "$${pName}" がどのノードからも参照されていません。`,
        hint: "`fxgraph clean --write` で安全に整理できます。",
      });
    }
    if (typeof rawP === "string" && parseColor(rawP)) {
      colorParamCount++;
    } else if (isObj(rawP)) {
      if (rawP.type === "color") colorParamCount++;
      if ((rawP.type === "number" || rawP.type === "int") && (rawP.min === undefined || rawP.max === undefined)) {
        issues.push({
          code: "L_PARAM_NO_RANGE",
          severity: "info",
          path: `params.${pName}`,
          message: `数値パラメータ "$${pName}" に min または max が指定されていません。`,
          hint: "min / max を書くと GUI スライダー・--sweep bounds・evolve の品質が上がります。",
        });
      }
    } else if (typeof rawP === "number") {
      issues.push({
        code: "L_PARAM_NO_RANGE",
        severity: "info",
        path: `params.${pName}`,
        message: `省略記法の数値パラメータ "$${pName}" に min / max がありません。`,
        hint: "{ type, value, min, max, label } 形式にすると GUI で調整しやすくなります。",
      });
    }
  }

  // 連番の上流だけで使うノード。コマの時刻で 1 回だけ描くので、グラフがループしても、周期を持たなくてよい。
  const cellOnly = new Set<string>();
  if (validated.graph) {
    for (const book of validated.graph.flipbooks.values()) for (const id of book.order) cellOnly.add(id);
    for (const id of validated.graph.order) cellOnly.delete(id);
    checkFlipbookShading(validated.graph, issues);
  }

  // 2. 直書きカラー過多（color param が 0 個なのに固有色が 3 色以上）
  const hexLiterals = new Set<string>();
  for (const [id, rawNode] of Object.entries(rawNodes)) {
    if (!isObj(rawNode)) continue;
    const type = typeof rawNode.type === "string" ? rawNode.type : "";
    if (!type.startsWith("output.")) collectHexLiterals(rawNode, hexLiterals);
    if (isLoop && !type.startsWith("output.") && !cellOnly.has(id)) {
      checkNodeLoopPeriodicity(id, rawNode, "nodes", issues);
    }
  }
  if (colorParamCount === 0 && hexLiterals.size >= 3) {
    issues.push({
      code: "L_HARDCODED_COLORS",
      severity: "info",
      path: "params",
      message: `color 型の params が無いまま、直書きの色リテラルが ${hexLiterals.size} 色あります。`,
      hint: "`fxgraph parametrize --write` またはエディタの `$↑` ボタンで主要色を params へ昇格できます。",
    });
  }

  // 3. 未使用部品（parts）
  const usedParts = new Set<string>();
  for (const rawNode of Object.values(rawNodes)) {
    if (isObj(rawNode) && typeof rawNode.type === "string" && rawNode.type.startsWith("part.")) {
      usedParts.add(rawNode.type.slice("part.".length));
    }
  }
  for (const partName of Object.keys(rawParts)) {
    if (!usedParts.has(partName)) {
      issues.push({
        code: "L_UNUSED_PART",
        severity: "warning",
        path: `parts.${partName}`,
        message: `部品 "part.${partName}" がグラフ内で 1 回も使われていません。`,
        hint: "不要なら削除するか、nodes から参照してください。",
      });
    }
  }

  // 4. 空バリアント・未定義 param を指すバリアント
  for (const [vName, rawV] of Object.entries(rawVariants)) {
    if (!isObj(rawV) || Object.keys(rawV).length === 0) {
      issues.push({
        code: "L_EMPTY_VARIANT",
        severity: "warning",
        path: `variants.${vName}`,
        message: `バリアント "${vName}" に上書き項目が 1 つもありません。`,
      });
      continue;
    }
    for (const key of Object.keys(rawV)) {
      if (!(key in rawParams)) {
        issues.push({
          code: "L_UNKNOWN_VARIANT_PARAM",
          severity: "warning",
          path: `variants.${vName}.${key}`,
          message: `バリアント "${vName}" が未定義のパラメータ "${key}" を指定しています。`,
        });
      }
    }
  }

  // 5. 展開ノード過多（保守性ヒント + 自動パーツ化・共通部品推薦）
  const reachedCount = validated.graph ? drawnNodes(validated.graph).length : 0;
  if (reachedCount > 32) {
    const extendedRegistry = new Map(registry);
    for (const [pName, pDef] of validated.parts) extendedRegistry.set(`part.${pName}`, pDef);
    const clusters = suggestPartClusters(rawNodes, rawParts, extendedRegistry);
    const usedTypes = new Set<string>();
    for (const rawNode of Object.values(rawNodes)) {
      if (isObj(rawNode) && typeof rawNode.type === "string") usedTypes.add(rawNode.type);
    }
    const matchedCommon = COMMON_PART_MATCHERS.filter((m) => !(m.part in rawParts) && m.match(usedTypes)).slice(0, 3);
    const hintParts: string[] = [];
    if (clusters.length > 0) {
      const top = clusters[0]!;
      hintParts.push(
        `自動パーツ化候補: ${top.nodes.join(",")}（${top.nodes.length} ノード → \`fxgraph part extract <file> ${top.name} --nodes ${top.nodes.join(",")} --write\` または \`--auto --write\`）`,
      );
    }
    if (matchedCommon.length > 0) {
      const list = matchedCommon.map((m) => `part.${m.part}（${m.label}）`).join("、");
      hintParts.push(`共通部品ライブラリ（skills/fxgraph/parts/common.fx.json）の ${list} も利用できます`);
    }
    if (hintParts.length === 0) {
      hintParts.push("繰り返しパターンや仕上げ処理を `parts`（共通部品）へまとめると見通しが良くなります");
    }
    issues.push({
      code: "L_HIGH_NODE_COUNT",
      severity: "info",
      path: "nodes",
      message: `到達ノード数が ${reachedCount} 個あります。`,
      hint: `${hintParts.join("。")}。`,
    });
  }

  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  const infos = issues.filter((i) => i.severity === "info").length;
  return { ok: errors === 0, errors, warnings, infos, issues };
}
