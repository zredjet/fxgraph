// プレビューのピクセル・UV スポイト（PixelProbe）用の純粋な計算。
// 描画済みのフレーム画像から指定座標の色・アルファ・UV を読み取る。ファイルは一切書き換えない。

export interface ProbeSample {
  /** ピクセル X 座標（0〜width-1）。 */
  x: number;
  /** ピクセル Y 座標（0〜height-1）。 */
  y: number;
  /** 正規化 UV X（0〜1、ピクセル中心）。 */
  u: number;
  /** 正規化 UV Y（0〜1、ピクセル中心）。 */
  v: number;
  r: number;
  g: number;
  b: number;
  a: number;
  /** `#rrggbb`（不透明）または `#rrggbbaa`（半透明・透明）。 */
  hex: string;
  /** アルファ（0〜100%）。 */
  alphaPercent: number;
}

function hex2(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

/** 画像の `(x, y)` 画素を読み取り、色コード・UV・アルファを返す。 */
export function samplePixel(
  image: { width: number; height: number; data: Uint8ClampedArray | Uint8Array },
  x: number,
  y: number,
): ProbeSample | null {
  if (image.width <= 0 || image.height <= 0) return null;
  const px = Math.max(0, Math.min(image.width - 1, Math.floor(x)));
  const py = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
  const index = (py * image.width + px) * 4;
  if (index + 3 >= image.data.length) return null;
  const r = image.data[index]!;
  const g = image.data[index + 1]!;
  const b = image.data[index + 2]!;
  const a = image.data[index + 3]!;
  const rgb = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  const hex = a === 255 ? rgb : `${rgb}${hex2(a)}`;
  return {
    x: px,
    y: py,
    u: Number(((px + 0.5) / image.width).toFixed(4)),
    v: Number(((py + 0.5) / image.height).toFixed(4)),
    r,
    g,
    b,
    a,
    hex,
    alphaPercent: Math.round((a / 255) * 100),
  };
}

/** グラフの vec2 パラメータへそのまま貼れる `[u, v]` 形式の文字列。 */
export function formatUvArray(u: number, v: number): string {
  return `[${Number(u.toFixed(3))}, ${Number(v.toFixed(3))}]`;
}
