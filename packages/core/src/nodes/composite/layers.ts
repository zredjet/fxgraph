import { defineNode, p } from "../define";

export default defineNode({
  type: "composite.layers",
  summary: "最大 8 枚を、同じ重ね方で 1 度に重ねる。in1 が最も下で、番号が大きいほど上。3 枚以上をまとめるときに、composite.blend を何個も連ねる代わりに使う。重ね方を 1 枚ごとに変えたいときは composite.blend を使う",
  inputs: {
    in1: { doc: "最も下の画像" },
    in2: { doc: "その上の画像", optional: true },
    in3: { doc: "その上の画像", optional: true },
    in4: { doc: "その上の画像", optional: true },
    in5: { doc: "その上の画像", optional: true },
    in6: { doc: "その上の画像", optional: true },
    in7: { doc: "その上の画像", optional: true },
    in8: { doc: "最も上の画像", optional: true },
  },
  params: {
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "screen", "max"],
      aliases: { lighten: "max" },
      doc: "重ね方。normal は上書き。add は加算（光を足す。重なった部分が白く飛びやすい）。screen は明るく重ねる（加算より白く飛びにくい）。max は明るいほうを採る（色もアルファも、大きいほう。白い図形どうしなら、重なっても濃くならない。lighten は max の別名として指定可）",
    }),
  },
  example: { in2: "<2 枚目のノード ID>", in3: "<3 枚目のノード ID>", mode: "add" },
  fragment: /* glsl */ `
vec4 over(vec4 below, vec4 above, int mode) {
  if (mode == MODE_ADD) return below + above;
  if (mode == MODE_SCREEN) return below + above - below * above;
  if (mode == MODE_MAX) return max(below, above);
  return above + below * (1.0 - clamp(above.a, 0.0, 1.0));
}

vec4 node(vec2 uv) {
  // つないでいない入力は透明で、どの重ね方でも結果を変えない。
  vec4 result = texture(u_in1, uv);
  result = over(result, texture(u_in2, uv), u_mode);
  result = over(result, texture(u_in3, uv), u_mode);
  result = over(result, texture(u_in4, uv), u_mode);
  result = over(result, texture(u_in5, uv), u_mode);
  result = over(result, texture(u_in6, uv), u_mode);
  result = over(result, texture(u_in7, uv), u_mode);
  result = over(result, texture(u_in8, uv), u_mode);
  return result;
}
`,
});
