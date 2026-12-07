// グラフ保守性・ループ継ぎ目・パラメータ衛生の静的リント（Wave 16）。
// ブラウザ不要の純粋 TypeScript。`fxgraph lint` およびエディタ診断で共通利用可能。

import { parseColor } from "./color";
import { validateText, type Registry } from "./compile";
import { parseJson } from "./json";
import type { JsonObject, JsonValue } from "./types";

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
  for (const [key, val] of Object.entries(rawNode)) {
    if (key === "type" || key === "comment" || key === "disabled" || PERIODIC_PARAMS.has(key)) continue;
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

  // 2. 直書きカラー過多（color param が 0 個なのに固有色が 3 色以上）
  const hexLiterals = new Set<string>();
  for (const [id, rawNode] of Object.entries(rawNodes)) {
    if (!isObj(rawNode)) continue;
    const type = typeof rawNode.type === "string" ? rawNode.type : "";
    if (!type.startsWith("output.")) collectHexLiterals(rawNode, hexLiterals);
    if (isLoop && !type.startsWith("output.")) {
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

  // 5. 展開ノード過多（保守性ヒント）
  if (validated.graph && validated.graph.order.length > 32) {
    issues.push({
      code: "L_HIGH_NODE_COUNT",
      severity: "info",
      path: "nodes",
      message: `到達ノード数が ${validated.graph.order.length} 個あります。`,
      hint: "繰り返しパターンや仕上げ処理を `parts`（共通部品）へまとめると見通しが良くなります。",
    });
  }

  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  const infos = issues.filter((i) => i.severity === "info").length;
  return { ok: errors === 0, errors, warnings, infos, issues };
}
