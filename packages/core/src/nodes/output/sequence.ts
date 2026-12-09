import { defineNode, p } from "../define";

export default defineNode({
  type: "output.sequence",
  summary: "フレームごとに 1 枚ずつの PNG（連番）を書き出す。スプライトシートを読めないツールや、自前でアトラスを組む場合に使う",
  inputs: {
    in: { doc: "出力する画像。ほかの出力ノードと同じノードをつなぐ" },
    back: { optional: true, doc: "奥の絵（任意）。キャラクターの後ろに敷く層を同時に書き出すときにつなぐ" },
    normal: { optional: true, doc: "法線マップ（任意）。filter.normalMap の出力をつなぐと、連番ペア（<名前>-normal.frames/）を同時に書き出す" },
    emissive: { optional: true, doc: "発光マップ（任意）。2D ライティング用の発光領域（<名前>-emissive.frames/）を同時に書き出す" },
  },
  params: {
    digits: p.int({ default: 0, hardMin: 0, hardMax: 6, doc: "番号の桁数。0 は自動（2 桁。100 フレーム以上なら 3 桁）" }),
    startIndex: p.int({ default: 0, hardMin: 0, max: 1, doc: "最初のフレームの番号。0 か 1 が普通" }),
    scale: p.int({ default: 1, hardMin: 1, hardMax: 16, doc: "拡大する倍率（整数倍に拡大する。最近傍）" }),
    premultiplied: p.bool({ default: false, doc: "乗算済みアルファ（プリマルチプライド）。書き出す PNG の色を、その画素のアルファを掛けた値にする。絵の見た目と透明度は変えない（色の持ち方だけが変わる）。取り込み先がその形式を求めるときだけ使う" }),
    additive: p.bool({ default: false, doc: "加算合成用（黒背景、アルファなし）。透明な背景を黒に焼き込んだ不透明な画像として書き出す。ゲーム側で加算合成として再生する発光エフェクトに使う" }),
  },
  output: true,
});
