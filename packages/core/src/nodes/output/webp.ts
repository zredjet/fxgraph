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
    background: p.color({
      default: "#00000000",
      animatable: false,
      doc: "背景色。既定の #00000000 はフルアルファ透過のまま書き出す。色を指定するとその背景へ合成して書き出す（白背景 UI 共有確認などに使う）",
    }),
    webpQuality: p.int({ default: 95, hardMin: 1, hardMax: 100, min: 50, max: 100, doc: "WebP の品質（1〜100）。既定 95。75〜85 で高解像度アニメ WebP を大幅に軽量化できる" }),
    webpMode: p.enum({
      default: "lossy",
      options: ["lossy", "near-lossless", "lossless"],
      doc: "WebP の圧縮方式。lossy は webpQuality に従う非可逆圧縮（最軽量）、near-lossless は色滲みを抑えた VP8L 準可逆圧縮、lossless は VP8L 可逆圧縮（極低アルファ画素は Canvas 乗算経由の微小丸めあり）",
    }),
    repeat: p.bool({ default: true, doc: "繰り返し再生。オフなら 1 回だけ再生して止まる" }),
  },
  output: true,
});
