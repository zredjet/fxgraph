import { defineNode, p } from "../define";

export default defineNode({
  type: "output.sequence",
  summary: "フレームごとに 1 枚ずつの PNG（連番）を書き出す。スプライトシートを読めないツールや、自前でアトラスを組む場合に使う",
  inputs: {
    in: { doc: "出力する画像。ほかの出力ノードと同じノードをつなぐ" },
  },
  params: {
    digits: p.int({ default: 0, hardMin: 0, hardMax: 6, doc: "番号の桁数。0 は自動（2 桁。100 フレーム以上なら 3 桁）" }),
    startIndex: p.int({ default: 0, hardMin: 0, max: 1, doc: "最初のフレームの番号。0 か 1 が普通" }),
    scale: p.int({ default: 1, hardMin: 1, hardMax: 16, doc: "拡大する倍率（整数倍に拡大する。最近傍）" }),
    premultiplied: p.bool({ default: false, doc: "乗算済みアルファ（プリマルチプライド）。書き出す PNG の色を、その画素のアルファを掛けた値にする。絵の見た目と透明度は変えない（色の持ち方だけが変わる）。取り込み先がその形式を求めるときだけ使う" }),
  },
  output: true,
});
