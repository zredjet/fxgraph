import { defineNode, p } from "../define";

export default defineNode({
  type: "output.apng",
  summary: "アニメーション PNG（APNG）を書き出す。GIF と違いフルカラー・半透明（8 ビットアルファ）を保ったまま動く画像を作れる。確認用やドキュメント共有、UI 演出の書き出しに使う",
  inputs: {
    in: { doc: "出力する画像。ほかの出力ノードと同じノードをつなぐ" },
    back: { optional: true, doc: "奥の絵（任意）。キャラクターの後ろに敷く層を同時に書き出すときにつなぐ" },
  },
  params: {
    scale: p.int({ default: 1, hardMin: 1, hardMax: 8, doc: "拡大する倍率（整数倍に拡大する。最近傍）" }),
    repeat: p.bool({ default: true, doc: "繰り返し再生する（オフなら 1 回だけ）" }),
  },
  output: true,
});
