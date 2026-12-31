import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

const EXTRACT = /* glsl */ `
uniform sampler2D u_src;
uniform float u_threshold;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  if (src.a <= 1e-5) return vec4(0.0);
  // プリマルチプライド RGB の明るさ（最大成分）からしきい値以上を抽出する。
  vec3 straight = fx_straight(src);
  float peak = max(straight.r, max(straight.g, straight.b));
  float knee = max(u_threshold * 0.25, 0.05);
  float soft = clamp((peak - u_threshold + knee) / (2.0 * knee), 0.0, 1.0);
  float contrib = max(peak - u_threshold, soft * soft * knee) / max(peak, 1e-5);
  return src * clamp(contrib, 0.0, 1.0);
}
`;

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
  summary: "ぼかした像（にじみ）を元の像に足して光らせる。にじみの色と、合成方法（加算、像の後ろに置く、にじみだけ）、発光しきい値（選択的ブルーム）を選べる。発光、にじみ、ビームなど",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    radiusPx: p.number({ default: 6, hardMin: 0, hardMax: 64, unit: "px", doc: "ぼかしの半径（px）。光がにじむ広さ" }),
    strength: p.number({ default: 1, min: 0, max: 4, doc: "光の強さ。ぼかした像に掛ける倍率。白く飛びすぎるときは下げる" }),
    threshold: p.number({ default: 0, hardMin: 0, hardMax: 2, min: 0, max: 1, doc: "発光しきい値（0 で全体を光らせる。上げると明るい芯だけを光らせる選択的ブルームになる）" }),
    color: p.color({
      default: "#ffffff",
      doc: "にじみに掛ける色。#ffffff なら元の像と同じ色でにじむ。白い像に色を指定すると、その色のにじみになる（白い芯に青いにじみ、など）",
    }),
    mode: p.enum({
      default: "add",
      options: ["add", "behind", "only"],
      doc: "にじみの合成方法。add は元の像に加算する（像の内側も明るくなり、白い部分があると色の階調まで白く飛ぶ）。behind はにじみを像の後ろに置く（像の内側は変わらず、周りだけが光る）。only はにじみだけを出力する（色もアルファも、ぼかした像の strength 倍。composite.blend などで自分で重ねるときや、color.hsv で暗くして影の層にするとき）",
    }),
  },
  example: { radiusPx: 8, strength: 1.2, color: "#3aa0ff", mode: "behind" },
  render(ctx) {
    const source = ctx.inputs.in;
    const { radiusPx, strength, threshold, color, mode } = ctx.params;
    const bright = threshold > 0 ? ctx.pass(EXTRACT, { u_threshold: threshold }, { u_src: source }) : source;
    const blurred = gaussianBlur(ctx, bright, radiusPx);
    return ctx.pass(COMBINE, { u_strength: strength, u_color: color, u_mode: mode }, { u_src: source, u_blurred: blurred });
  },
});
