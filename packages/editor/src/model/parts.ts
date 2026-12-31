// 部品（SPEC 2.6）を、画面と、編集の操作から使うための道具。
//
// 部品を使っているノード（"type": "part.<部品の名前>"）は、画面では 1 つのノードとして扱う。
// 部品は、検証の結果が、ノード定義の形（入力と調整値）でも返す。それを、ふつうのノード定義と同じように使う。

import {
  evalExpr,
  parseColor,
  parseColorExpr,
  parseExpr,
  premultiply,
  registry,
  validateText,
  type ColorExprScope,
  type JsonObject,
  type JsonValue,
  type NodeDef,
  type ParamDef,
  type ResolvedValue,
} from "@fxgraph/core";
import { addNode, connectInput } from "@fxgraph/core/edit";
import { referenceName } from "./values";

/** 部品を使うノードの種類の、先頭。`part.<部品の名前>`。 */
export const PART_PREFIX = "part.";

/** 種類が、部品を使うノードなら、その部品の名前。そうでなければ null。 */
export function partName(type: string): string | null {
  return type.startsWith(PART_PREFIX) ? type.slice(PART_PREFIX.length) : null;
}

type Registry = ReadonlyMap<string, NodeDef>;

/** 内容（文字列）ごとの、ノード定義の一覧。同じ内容を、何度も検証しないために覚えておく。 */
const cache = new Map<string, Registry>();
const CACHE_SIZE = 8;

function merge(parts: ReadonlyMap<string, NodeDef>): Registry {
  if (parts.size === 0) return registry;
  return new Map<string, NodeDef>([...registry, ...[...parts.values()].map((def): [string, NodeDef] => [def.type, def])]);
}

function remember(text: string, value: Registry): Registry {
  cache.set(text, value);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return value;
}

/** 検証の結果から、その内容のノード定義の一覧を覚えておく（画面用の形を作るときに呼ぶ。検証は 1 回で済む）。 */
export function rememberParts(text: string, parts: ReadonlyMap<string, NodeDef>): Registry {
  return remember(text, merge(parts));
}

/**
 * その内容に対する、ノード定義の一覧。ふつうのノード定義に、その内容の部品（`part.<名前>`）を追加したもの。
 * 編集の操作（つなぐ、値を書く、追加する、消す、名前を変える）は、これを使う。部品を使っているノードも、
 * ふつうのノードと同じ操作で直せる。部品のない内容なら、ふつうのノード定義の一覧そのもの。
 */
export function registryFor(text: string): Registry {
  // 部品がなければ、検証しない（ほとんどのグラフは、ここで終わる）。
  if (!text.includes('"parts"')) return registry;
  return cache.get(text) ?? remember(text, merge(validateText(text, registry).parts));
}

/** 定数を、値を求めた後の形にする。その型の定数でなければ undefined。 */
function constantValue(kind: ParamDef["kind"], value: JsonValue | undefined): ResolvedValue | undefined {
  switch (kind) {
    case "number":
    case "int":
      return typeof value === "number" ? value : undefined;
    case "bool":
      return typeof value === "boolean" ? value : undefined;
    case "vec2":
      return Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number" ? [value[0], value[1]] : undefined;
    case "color": {
      const color = typeof value === "string" ? parseColor(value) : null;
      // ファイルに書く色はストレートアルファ。値を求めた後の形は、プリマルチプライド。
      return color ? premultiply(color) : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * 部品を使っているノードに書いた値を、今の値にする。インスペクタで、値の種類を変えるときに、今の値を引き継ぐために使う
 * （ふつうのノードは、検証を通ったグラフから求める。部品を使っているノードは、展開されて、グラフには残らない）。
 * 部品の調整値に書けるのは、定数、`"$名前"`、定数の式、色の値、時間を使わない色の式（SPEC 2.6）。どれも、時間で変わらない。
 * 書かれていない値は、部品の調整値の既定値。求められなかった値は、入れない。
 * params は、グラフの調整値（`$名前` の参照先）。
 */
export function partValues(def: NodeDef, raw: JsonObject, params: readonly { name: string; type: string; value: JsonValue }[]): Record<string, ResolvedValue> {
  const byName = new Map(params.map((param) => [param.name, param]));
  // 求められない参照。メッセージは使わない（誤りは、検証が通知する）。
  const unknown = { pos: -1, message: "" };
  const scope: ColorExprScope = {
    ref: (name) => {
      const param = byName.get(name);
      return param && (param.type === "number" || param.type === "int") && typeof param.value === "number" ? param.value : unknown;
    },
    isParam: (name) => byName.has(name),
    locals: null,
    colorRef: (name) => {
      const param = byName.get(name);
      const color = param?.type === "color" && typeof param.value === "string" ? parseColor(param.value) : null;
      return color ? premultiply(color) : unknown;
    },
  };
  const result: Record<string, ResolvedValue> = {};
  for (const [name, param] of Object.entries(def.params)) {
    const written = raw[name];
    let value = constantValue(param.kind, written === undefined ? (param.default as JsonValue) : written);
    if (value === undefined && typeof written === "string") {
      const reference = referenceName(written);
      try {
        if (reference !== null) {
          value = constantValue(param.kind, byName.get(reference)?.value);
        } else if (param.kind === "number" || param.kind === "int") {
          const parsed = parseExpr(written, scope);
          if (parsed.ok) {
            const evaluated = evalExpr({ kind: "expr", parts: [parsed.ast] }, 0);
            if (typeof evaluated === "number" && (param.kind === "number" || Number.isSafeInteger(evaluated))) {
              value = evaluated;
            }
          }
        } else if (param.kind === "color") {
          const parsed = parseColorExpr(written, scope);
          if (parsed.ok) value = evalExpr({ kind: "colorExpr", color: parsed.ast }, 0);
        }
      } catch {
        value = undefined;
      }
    }
    if (value !== undefined) result[name] = value;
  }
  return result;
}

/**
 * どこでも使っていない部品の絵を出すための、仮の内容（SPEC 14.5）。部品を使うノードを 1 つ追加する。調整値は、既定値のまま。
 * 入力には、透明な絵（半径 0 の円。何も描かれない）をつなぐ。追加したノードは、出力につながらないので、最終の絵は変わらない。
 * ファイルには書かない。作れなければ null。
 */
export function shadowText(text: string, part: string, inputs: readonly string[]): { text: string; site: string; sources: Record<string, string | null> } | null {
  try {
    const added = addNode(text, registryFor(text), `${PART_PREFIX}${part}`);
    let result = added.text;
    const sources: Record<string, string | null> = {};
    for (const input of inputs) {
      const blank = addNode(result, registry, "shape.circle", { values: { radius: 0, softness: 0 } });
      result = connectInput(blank.text, registryFor(blank.text), added.id, input, blank.id);
      sources[input] = blank.id;
    }
    return { text: result, site: added.id, sources };
  } catch {
    return null;
  }
}
