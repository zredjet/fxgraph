import { defineNode, p } from "../define";

export default defineNode({
  type: "composite.blend",
  summary: "2 枚を重ねる。a が下、b が上。複数の要素（芯と煙、リングと閃光など）を 1 枚にまとめる",
  inputs: {
    a: { doc: "下の画像" },
    b: { doc: "上の画像" },
  },
  params: {
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "multiply", "screen"],
      doc: "重ね方。normal は上書き。add は加算（色もアルファも足す。光を足す）。screen は明るく重ねる（加算より白く飛びにくい）。multiply は乗算（色もアルファも掛ける。b が透明な場所は a も消えるので、b の形で a を切り抜ける）",
    }),
    opacity: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "b の不透明度。multiply では掛ける強さ（0 で a のまま）" }),
  },
  example: { mode: "add", opacity: 0.8 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec4 a = texture(u_a, uv);
  vec4 b = texture(u_b, uv);
  vec4 top = b * u_opacity;
  if (u_mode == MODE_ADD) return a + top;
  if (u_mode == MODE_MULTIPLY) return mix(a, a * b, u_opacity);
  if (u_mode == MODE_SCREEN) return a + top - a * top;
  // normal。グローでアルファが 1 を超えていても、下の画像が負にならないように切り詰める。
  return top + a * (1.0 - clamp(top.a, 0.0, 1.0));
}
`,
});
