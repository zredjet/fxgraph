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
    premultiplied: p.bool({ default: false, doc: "アルファを掛けて書き出す（色にアルファを掛けた形。プリマルチプライド）" }),
  },
  output: true,
});
