import { MAX_SHEET_SIZE, sheetLayout, sheetOptions } from "../../graph/sheet";
import { defineNode, p } from "../define";

export default defineNode({
  type: "output.spritesheet",
  summary: "最終出力。in の画像を全フレーム並べたスプライトシート（PNG）と、各フレームの位置を書いた JSON にする。並べ方、余白、拡大、アルファの形式を選べる",
  inputs: {
    in: { doc: "出力する画像" },
  },
  params: {
    columns: p.int({ default: 0, hardMin: 0, max: 16, doc: "列数。0 は自動（フレーム数の平方根の切り上げ）。フレーム数以上にすると横 1 列、1 にすると縦 1 列" }),
    paddingPx: p.int({ default: 0, hardMin: 0, max: 16, unit: "px", doc: "フレーム間の余白（px）。外周には付かない。拡大しても変わらない" }),
    marginPx: p.int({ default: 0, hardMin: 0, max: 16, unit: "px", doc: "外周の余白（px）。拡大しても変わらない" }),
    scale: p.int({ default: 1, hardMin: 1, hardMax: 16, doc: "拡大する倍率（フレームを整数倍に拡大する。最近傍）。ドット絵を大きく書き出すときに使う" }),
    premultiplied: p.bool({ default: false, doc: "乗算済みアルファ（プリマルチプライド）。書き出す PNG の色を、その画素のアルファを掛けた値にする。絵の見た目と透明度は変えない（色の持ち方だけが変わる）。取り込み先がその形式を求めるときだけ使う" }),
    powerOfTwo: p.bool({ default: false, doc: "2 のべき乗に切り上げる（シートの幅と高さ）。増えた分は右と下の透明な余白になる" }),
  },
  output: true,
  check({ canvas, params }) {
    const layout = sheetLayout(canvas.frames, canvas.width, canvas.height, sheetOptions(params));
    if (Math.max(layout.width, layout.height) <= MAX_SHEET_SIZE) return [];
    return [
      {
        code: "E_CANVAS",
        path: "canvas",
        message: `スプライトシートが ${layout.width}×${layout.height}px になり、上限の ${MAX_SHEET_SIZE}px を超えます。canvas.size か canvas.frames、出力ノードの scale を小さくします。`,
      },
    ];
  },
});
