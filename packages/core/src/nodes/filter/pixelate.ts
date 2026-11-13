import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.pixelate",
  summary: "モザイクにする。sizePx 四方のます目ごとに、中央の色 1 つで塗る。ドット絵風にする（color.quantize と組み合わせる）、モザイクで現れる、消える、などに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    sizePx: p.number({ default: 4, hardMin: 1, hardMax: 256, unit: "px", doc: "ます目の大きさ（px）。1 で変化なし" }),
  },
  example: { sizePx: { from: 16, to: 1, ease: "outCubic" } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 px = uv * u_size;
  vec2 center = (floor(px / u_sizePx) + 0.5) * u_sizePx;
  // ます目の中央が半端な位置でも、いちばん近い画素 1 つの色を採る。
  return texelFetch(u_in, ivec2(clamp(center, vec2(0.0), u_size - 1.0)), 0);
}
`,
});
