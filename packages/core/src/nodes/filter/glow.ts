import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

const COMBINE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_blurred;
uniform float u_strength;
uniform vec4 u_color;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  vec4 glow = texture(u_blurred, uv) * u_strength * u_color;
  // only: にじみだけ。
  if (u_mode == 2) return glow;
  // behind: にじみを像の後ろに置く。像の内側は明るくならない。
  if (u_mode == 1) return src + glow * (1.0 - clamp(src.a, 0.0, 1.0));
  // add: にじみを像に加算する。
  return src + glow;
}
`;

export default defineNode({
  type: "filter.glow",
  summary: "ぼかした像（にじみ）を元の像に足して光らせる。にじみの色と、足し方（加算、像の後ろに置く、にじみだけ）を選べる。発光、にじみ、ビームなど",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    radiusPx: p.number({ default: 6, hardMin: 0, hardMax: 64, unit: "px", doc: "ぼかしの半径（px）。光がにじむ広さ" }),
    strength: p.number({ default: 1, min: 0, max: 4, doc: "光の強さ。ぼかした像に掛ける倍率。白く飛びすぎるときは下げる" }),
    color: p.color({
      default: "#ffffff",
      doc: "にじみに掛ける色。#ffffff なら元の像と同じ色でにじむ。白い像に色を指定すると、その色のにじみになる（白い芯に青いにじみ、など）",
    }),
    mode: p.enum({
      default: "add",
      options: ["add", "behind", "only"],
      doc: "にじみの足し方。add は元の像に加算する（像の内側も明るくなり、白い部分があると色の階調まで白く飛ぶ）。behind はにじみを像の後ろに置く（像の内側は変わらず、周りだけが光る）。only はにじみだけを出力する（色もアルファも、ぼかした像の strength 倍。composite.blend などで自分で重ねるときや、color.hsv で暗くして影の層にするとき）",
    }),
  },
  example: { radiusPx: 8, strength: 1.2, color: "#3aa0ff", mode: "behind" },
  render(ctx) {
    const source = ctx.inputs.in;
    const { radiusPx, strength, color, mode } = ctx.params;
    const blurred = gaussianBlur(ctx, source, radiusPx);
    return ctx.pass(COMBINE, { u_strength: strength, u_color: color, u_mode: mode }, { u_src: source, u_blurred: blurred });
  },
});
