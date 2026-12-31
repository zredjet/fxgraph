import { parseArgs } from "node:util";
import { COLOR_EXPR_FUNCTIONS, COLOR_SIGNATURES, EXPR_FUNCTIONS, isAnimatable, registry, suggest, type NodeDef, type ParamDef } from "@fxgraph/core";
import { CliError } from "../errors";
import { formatTable, inlineJson } from "../format";

function rangeText(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return `${min}〜${max}`;
  if (min !== undefined) return `${min} 以上`;
  if (max !== undefined) return `${max} 以下`;
  return "";
}

function paramType(def: ParamDef): string {
  const unit = "unit" in def && def.unit ? `（${def.unit}）` : "";
  return `${def.kind}${unit}`;
}

/** 既定の列。file には既定値がなく、必ず書く。 */
function paramDefault(def: ParamDef): string {
  return def.kind === "file" ? "必須" : inlineJson(def.default);
}

/** 範囲の列。かっこなしがスライダーの目安、「厳密」と付くものは外れるとエラー。 */
function paramRange(def: ParamDef): string {
  if (def.kind === "enum") {
    const opts = def.options.map((option) => `"${option}"`).join(" | ");
    if (!def.aliases || Object.keys(def.aliases).length === 0) return opts;
    const aliasText = Object.entries(def.aliases)
      .map(([from, to]) => `"${from}"→"${to}"`)
      .join("、");
    return `${opts}（別名: ${aliasText}）`;
  }
  if (def.kind !== "number" && def.kind !== "int") return "";
  const hard = rangeText(def.hardMin, def.hardMax);
  const soft = rangeText(def.min, def.max);
  return [hard && `厳密 ${hard}`, soft].filter(Boolean).join("、");
}

/** 使用例。type と必須の入力に、extra のパラメータを追加したノード。 */
function example(def: NodeDef, extra: Record<string, unknown> = {}): string {
  const id = def.type.slice(def.type.indexOf(".") + 1);
  const node: Record<string, unknown> = { type: def.type };
  for (const [name, input] of Object.entries(def.inputs)) {
    if (!input.optional) node[name] = "<接続元のノード ID>";
  }
  for (const [name, param] of Object.entries(def.params)) {
    if (param.kind === "file" && !(name in extra)) node[name] = "<画像のパス>";
  }
  return `"${id}": ${inlineJson({ ...node, ...extra })}`;
}

/** パラメータの表の下に出す、値の書き方の要約。詳しくはスキルと SPEC 3 章。 */
const VALUE_NOTES = [
  "範囲: 「厳密」は外れるとエラー。それ以外は目安で、外れても警告だけ。",
  '動かせる: ○ のパラメータには、定数の代わりに { "from": a, "to": b, "ease": "outCubic" } や { "keys": [[0, a], [0.5, b], [1, c]] }、',
  '          t（0〜1 の時間）、frame（フレーム番号）、同じノードの別のパラメータ名を使った式（"0.8 + 0.2 * sin(t * TAU)"、"radius * 0.5"、色なら "alpha($color, 1 - t)"）を書ける。',
  '数値を書く場所（from、to、start、end、keys の時刻と値、vec2 の要素を含む）には、"$名前" と式（"$size * 0.5"）を書ける。',
  `式で使える関数: ${EXPR_FUNCTIONS.join("、")}。定数: PI、TAU、shortSide、canvasWidth、canvasHeight。`,
  '色を書く場所（color のパラメータ、from、to、keys の値、gradient の色の 1 つずつ）には、色の値、"$名前"、色の式（"darken($color, 0.4)"）を書ける。',
  `色の式の関数: ${COLOR_EXPR_FUNCTIONS.map((name) => COLOR_SIGNATURES[name]).join("、")}。数値の引数には、数値の式を書ける。`,
  "          mix、darken、lighten、alpha の割合、量、倍率は 0〜1（外は丸める）。hue の度は、色相を回す角度（負も書ける）。saturate の倍率は、彩度に掛ける値（0 で灰色、1 でそのまま、1 より大きくてもよい）。rgb の各成分と hsl の彩度・明度は 0〜1、hsl の度は色相角。",
  'int の場所には "$名前" や定数整数式（"$seed + 13"、"floor($scale * 2)" など）を書ける。bool の場所には "$名前" だけを書ける。',
  "px 単位の描画パラメータは、canvas.refSize を指定すると短辺比（min(size) / min(refSize)）で自動スケールされる。",
];

/** 状態を持つノード（SPEC 14.2）に付ける注記。 */
const STATEFUL_NOTE = "状態を持つ: 前のフレームの結果から、今のフレームを作る。フレーム 0 から順に計算するので、途中のフレームだけを描くときも、絵は変わらない。ループ素材では、先頭の前に 2 周ぶんを計算して、継ぎ目をつなぐ。";

function describe(def: NodeDef, withNotes = true): string {
  const lines = [def.type, `  ${def.summary}`, ""];
  if (def.stateful) lines.push(STATEFUL_NOTE, "");

  const inputs = Object.entries(def.inputs);
  if (inputs.length === 0) {
    lines.push("入力: なし");
  } else {
    lines.push("入力（接続元のノード ID を文字列で書く）:");
    lines.push(formatTable([["名前", "必須", "説明"], ...inputs.map(([name, input]) => [name, input.optional ? "任意" : "必須", input.doc])]));
  }
  lines.push("");

  const params = Object.entries(def.params);
  if (params.length === 0) {
    lines.push("パラメータ: なし");
  } else {
    lines.push("パラメータ（省略すると既定値）:");
    const rows = params.map(([name, param]) => [name, paramType(param), paramDefault(param), paramRange(param), isAnimatable(param) ? "○" : "×", param.doc]);
    lines.push(formatTable([["名前", "型", "既定", "範囲", "動かせる", "説明"], ...rows]));
    if (withNotes) {
      lines.push("");
      for (const note of VALUE_NOTES) lines.push(`  ${note}`);
    }
  }
  lines.push("");
  lines.push("使用例（最小）:");
  lines.push(`  ${example(def)}`);
  if (def.example) {
    lines.push("使用例（よく使う形）:");
    lines.push(`  ${example(def, def.example)}`);
  }
  return lines.join("\n");
}

function toJson(def: NodeDef): object {
  return {
    type: def.type,
    summary: def.summary,
    ...(def.stateful ? { stateful: true } : {}),
    inputs: Object.fromEntries(Object.entries(def.inputs).map(([name, input]) => [name, { required: !input.optional, doc: input.doc }])),
    params: Object.fromEntries(
      Object.entries(def.params).map(([name, param]) => {
        const { kind, ...rest } = param;
        return [name, { type: kind, ...rest, animatable: isAnimatable(param), ...(kind === "file" ? { required: true } : {}) }];
      }),
    ),
    example: example(def),
    ...(def.example ? { typicalExample: example(def, def.example) } : {}),
  };
}

const CATEGORY_TITLES: Record<string, string> = {
  shape: "図形（shape）",
  gradient: "グラデーション（gradient）",
  noise: "ノイズ（noise）",
  pattern: "模様（pattern）",
  image: "画像の読み込み（image）",
  transform: "変形（transform）",
  distort: "ゆがみ（distort）",
  particle: "粒（particle）",
  filter: "フィルタ（filter）",
  color: "色（color）",
  composite: "合成（composite）",
  output: "出力（output）",
};

/** 表のセルに入れる文字列。縦棒は表の区切りと読まれるので、逃がす。 */
function cell(text: string): string {
  return text.replaceAll("|", "\\|");
}

function markdownTable(rows: readonly (readonly string[])[]): string[] {
  const [head, ...body] = rows;
  return [`| ${head!.join(" | ")} |`, `|${head!.map(() => "---").join("|")}|`, ...body.map((row) => `| ${row.map(cell).join(" | ")} |`)];
}

/** `docs/NODES.md` の内容。ノード定義から作るので、手では編集しない（SPEC 7 章）。 */
function markdown(defs: readonly NodeDef[]): string {
  const lines = [
    "# fxgraph ノード一覧",
    "",
    "このファイルはノード定義から生成している。手で編集しない。作り直すには `pnpm docs:nodes`。",
    "同じ内容は `pnpm fxgraph nodes`（一覧）と `pnpm fxgraph nodes <type>`（1 ノードの詳細）でも見られる。",
    "",
    "表の読み方:",
    "",
    ...VALUE_NOTES.map((note) => `- ${note.trim()}`),
    "- 値の書き方の全体は `docs/SPEC.md` の 3 章。",
    "",
    "## 一覧",
    "",
    ...markdownTable([["種類", "説明"], ...defs.map((def) => [`[\`${def.type}\`](#${def.type.replace(".", "")})`, def.summary])]),
  ];
  let category = "";
  for (const def of defs) {
    if (def.category !== category) {
      category = def.category;
      lines.push("", `## ${CATEGORY_TITLES[category] ?? category}`);
    }
    lines.push("", `### ${def.type}`, "", def.summary, "");
    if (def.stateful) lines.push(STATEFUL_NOTE, "");
    const inputs = Object.entries(def.inputs);
    if (inputs.length > 0) {
      lines.push("入力:", "", ...markdownTable([["名前", "必須", "説明"], ...inputs.map(([name, input]) => [`\`${name}\``, input.optional ? "任意" : "必須", input.doc])]), "");
    }
    const params = Object.entries(def.params);
    if (params.length > 0) {
      const rows = params.map(([name, param]) => [
        `\`${name}\``,
        paramType(param),
        param.kind === "file" ? "必須" : `\`${paramDefault(param)}\``,
        paramRange(param),
        isAnimatable(param) ? "○" : "×",
        param.doc,
      ]);
      lines.push("パラメータ:", "", ...markdownTable([["名前", "型", "既定", "範囲", "動かせる", "説明"], ...rows]), "");
    }
    lines.push("使用例:", "", "```json", example(def));
    if (def.example) lines.push(example(def, def.example));
    lines.push("```");
  }
  return `${lines.join("\n")}\n`;
}

/** `fxgraph nodes [<type>...] [--json] [--all] [--markdown]`（SPEC 10.3）。 */
export function runNodes(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: { json: { type: "boolean" }, all: { type: "boolean" }, markdown: { type: "boolean" } },
    allowPositionals: true,
  });
  const types = positionals;
  const defs = [...registry.values()];

  if (values.markdown) {
    process.stdout.write(markdown(defs));
    return 0;
  }

  if (types.length === 0) {
    if (values.all) {
      if (values.json) {
        console.log(JSON.stringify(defs.map(toJson), null, 2));
      } else {
        // 値の書き方の注記は、全ノードに共通なので、最初に 1 回だけ出す。
        console.log(`パラメータの表の読み方（全ノードに共通）:\n${VALUE_NOTES.map((note) => `  ${note}`).join("\n")}\n\n────────\n`);
        console.log(defs.map((def) => describe(def, false)).join("\n\n────────\n\n"));
      }
    } else if (values.json) {
      console.log(JSON.stringify(defs.map((def) => ({ type: def.type, summary: def.summary })), null, 2));
    } else {
      console.log(formatTable(defs.map((def) => [def.type, def.summary]), ""));
      console.log("");
      console.log("入力、パラメータ、使用例は `fxgraph nodes <type>` で見る（種類は、いくつでも並べて書ける）。全ノードの詳細をまとめて見るには `fxgraph nodes --all`。");
    }
    return 0;
  }

  // 種類は、いくつでも並べて書ける。どれか 1 つでも未知なら、何も出さずにエラーにする。
  const found = types.map((type) => {
    const def = registry.get(type);
    if (!def) {
      const near = suggest(type, registry.keys());
      throw new CliError("E_UNKNOWN_TYPE", type, `"${type}" というノードの種類はありません。`, near ? `"${near}" を使う。` : "`fxgraph nodes` で一覧を見る。");
    }
    return def;
  });
  const [first, ...rest] = found;
  if (rest.length === 0) {
    console.log(values.json ? JSON.stringify(toJson(first!), null, 2) : describe(first!));
  } else if (values.json) {
    console.log(JSON.stringify(found.map(toJson), null, 2));
  } else {
    // 値の書き方の注記は、どのノードにも共通なので、最後に 1 回だけ出す（ノードごとに繰り返すと、数個で長くなる）。
    console.log(found.map((def) => describe(def, false)).join("\n\n────────\n\n"));
    console.log(`\n────────\n\nパラメータの表の読み方（上のノードに共通）:\n${VALUE_NOTES.map((note) => `  ${note}`).join("\n")}`);
  }
  return 0;
}
