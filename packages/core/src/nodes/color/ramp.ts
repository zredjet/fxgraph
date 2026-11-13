import { defineNode, p } from "../define";

export default defineNode({
  type: "color.ramp",
  summary: "in の明るさ（白い図形なら被覆率）をグラデーションの色に置き換える。図形やノイズに色を付ける。位置つきの停止点を使えば、コントラストを上げる、明るさがある値より低い所を透明にして欠けさせる、といった使い方もできる",
  inputs: {
    in: { doc: "元の画像。明るさ 0〜1 を読む（1 を超えた分は 1 として扱う）。半透明の画素は、色にアルファを掛けた値を明るさとして読む（半透明の白は、グレーと同じ）" },
  },
  params: {
    stops: p.gradient({
      default: ["#00000000", "#ffffff"],
      doc: "値 0 から 1 への色。アルファもここで決まる。先頭を透明（#00000000）にしないと、何もない場所まで塗られる。透明な停止点と色の停止点の間は、色を保ったまま薄くなる（黒く濁らない）。最初の不透明な停止点より明るい所は、不透明になる。半透明の絵にしたいときは、入力の明るさをその停止点より下に抑えるか、停止点の色にアルファを付ける（#rrggbbaa）。最初の停止点より前と、最後の停止点より後は、端の色",
    }),
    keepAlpha: p.bool({
      default: false,
      doc: "true なら、元の画像のアルファ（形）を保ち、色だけを置き換える。読み込んだスプライトの色替えに使う。このときは、半透明の縁でも元の色の明るさを読む",
    }),
  },
  example: { stops: [[0, "#00000000"], [0.4, "#ff5500"], [0.8, "#ffd060"], [1, "#ffffff"]] },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  if (u_keepAlpha) {
    float alpha = clamp(src.a, 0.0, 1.0);
    return fx_gradient(u_stops, fx_scalar(vec4(fx_straight(src), 1.0))) * alpha;
  }
  return fx_gradient(u_stops, fx_scalar(src));
}
`,
});
