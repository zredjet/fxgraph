import { defineNode, p } from "../define";

export default defineNode({
  type: "color.fill",
  summary: "形（アルファ）を保ったまま、全体を 1 色で塗る。amount で元の色と混ぜる。スプライトのヒットフラッシュ（一瞬、白く光らせる）、シルエット、影、色かぶりなどに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    color: p.color({ default: "#ffffff", doc: "塗る色" }),
    amount: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "塗る割合。0 で元の色のまま、1 で完全に塗りつぶす。ヒットフラッシュでは、1 から 0 へ短い時間で戻す" }),
  },
  example: { color: "#ffffff", amount: { keys: [[0, 0], [0.1, 1], [0.5, 0]] } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  vec4 filled = vec4(fx_straight(u_color) * src.a, src.a);
  return mix(src, filled, u_amount * u_color.a);
}
`,
});
