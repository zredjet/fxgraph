import { defineNode, p } from "../define";

export default defineNode({
  type: "output.webp",
  summary:
    "アニメーション WebP を書き出す。GIF と違いフルカラー・8 ビット半透明アルファを保ったまま軽量な動く画像を作れる。Web UI 演出や仕様共有に使う",
  inputs: {
    in: { doc: "出力する画像。ほかの出力ノードと同じノードをつなぐ" },
    back: { optional: true, doc: "奥の絵（任意）。キャラクターの後ろに敷く層を同時に合成して書き出すときにつなぐ" },
  },
  params: {
    scale: p.int({ default: 1, hardMin: 1, hardMax: 8, doc: "拡大倍率。整数倍に最近傍拡大して書き出す" }),
    repeat: p.bool({ default: true, doc: "繰り返し再生。オフなら 1 回だけ再生して止まる" }),
  },
  output: true,
});
