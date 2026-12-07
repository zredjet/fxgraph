// ノード定義の説明文（doc、summary）から、画面に出す短い名前を作る（設計の柱 4。画面用の名前を別に持たない）。

/** 文に分ける。区切りは「。」。かっこの中の「。」では分けない。 */
export function sentences(text: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "（" || char === "(") depth++;
    else if (char === "）" || char === ")") depth = Math.max(0, depth - 1);
    else if (char === "。" && depth === 0) {
      result.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (start < text.length) result.push(text.slice(start));
  return result.map((sentence) => sentence.trim()).filter((sentence) => sentence !== "");
}

/**
 * パラメータや入力の名前。説明の最初の文から、末尾のかっこ書きを除いたもの。
 * 「ぼかしの半径（px）。光がにじむ広さ」なら「ぼかしの半径」。
 */
export function shortLabel(doc: string): string {
  const first = sentences(doc)[0] ?? doc;
  return first.replace(/[（(][^（）()]*[）)]$/, "").trim() || first;
}

/**
 * ノードの種類の一覧と、インスペクタの見出しに出す説明。出力の形の説明（「出力は…」で始まる文）より前の文。
 * そういう文がなければ、最初の文。「リング。弧にもできる。出力は白で…」なら「リング。弧にもできる」。
 */
export function shortSummary(summary: string): string {
  const all = sentences(summary);
  const output = all.findIndex((sentence) => sentence.startsWith("出力は"));
  return (output > 0 ? all.slice(0, output) : all.slice(0, 1)).join("。");
}

/** ノードの種類の分類の名前。ノード定義にあるのは英語の分類（type の前半）だけなので、ここで対応させる。 */
const CATEGORY_LABELS: Record<string, string> = {
  shape: "図形",
  gradient: "グラデーション",
  noise: "ノイズ",
  pattern: "模様",
  image: "画像",
  transform: "変形",
  distort: "ゆがみ",
  particle: "粒",
  sim: "流体・物理",
  filter: "フィルタ",
  color: "色",
  composite: "合成",
  output: "出力",
  // このグラフの部品（SPEC 2.6）。「ノードを追加」の一覧に、ふつうの種類と並べて出す。
  part: "部品",
};

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

const ORDINALS = ["1 つ目", "2 つ目", "3 つ目", "4 つ目", "5 つ目", "6 つ目", "7 つ目", "8 つ目"];

/** 「1 つ目」「2 つ目」…。 */
export function ordinal(index: number): string {
  return ORDINALS[index] ?? `${index + 1} つ目`;
}
