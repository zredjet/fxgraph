import { defineNode, p } from "../define";

export default defineNode({
  type: "output.gif",
  summary: "アニメーション GIF を書き出す。動きの確認や、人に見せるときに使う。256 色に減色されるので、ゲームに組み込む素材には output.spritesheet を使う",
  inputs: {
    in: { doc: "出力する画像。ほかの出力ノードと同じノードをつなぐ" },
    back: { optional: true, doc: "奥の絵（任意）。キャラクターの後ろに敷く層を同時に書き出すときにつなぐ" },
  },
  params: {
    scale: p.int({ default: 2, hardMin: 1, hardMax: 8, doc: "拡大する倍率（整数倍に拡大する。最近傍）" }),
    background: p.color({
      default: "#202228",
      animatable: false,
      doc: "背景色。GIF は半透明を持てないので、この色に重ねて不透明にする。#00000000 にすると透明な GIF になる（アルファ 0.5 未満の画素が抜け、光のにじみは切れる）",
    }),
    repeat: p.bool({ default: true, doc: "繰り返し再生する。false なら 1 回だけ" }),
  },
  output: true,
});
