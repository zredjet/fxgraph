import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

// 液状融合（メタボール。Wave 11）。
// 近い図形や粒どうしをガウス融合させてから輪郭を滑らかに切り出し、水しぶき・毒液・スライム・アニメ煙をぬるっと繋ぐ。

const RECONSTRUCT = /* glsl */ `
uniform sampler2D u_blurred;
uniform float u_threshold;
uniform float u_softness;
uniform bool u_preserveColor;

vec4 node(vec2 uv) {
  vec4 b = texture(u_blurred, uv);
  float a;
  if (u_softness <= 0.0) {
    a = b.a >= u_threshold ? 1.0 : 0.0;
  } else {
    float lo = clamp(u_threshold - u_softness, 0.0, 1.0);
    float hi = clamp(u_threshold + u_softness, 0.0, 1.0);
    a = smoothstep(lo, max(hi, lo + 1e-5), b.a);
  }
  if (a <= 1e-5) return vec4(0.0);
  if (!u_preserveColor) return vec4(a);
  vec3 rgb = b.a > 1e-5 ? clamp(b.rgb / b.a, 0.0, 1.0) : vec3(1.0);
  return vec4(rgb * a, a);
}
`;

export default defineNode({
  type: "filter.metaball",
  summary:
    "近接する図形やパーティクルを液状にぬるっと融合させる（メタボール）。水しぶき、スライム、毒液、溶岩、アニメ調のもくもくした雲や煙の結合に使う",
  inputs: {
    in: { doc: "融合する画像。液状に繋げたい図形や粒" },
  },
  params: {
    blurPx: p.number({
      default: 6,
      hardMin: 0.5,
      hardMax: 32,
      min: 1,
      max: 20,
      unit: "px",
      doc: "融合の届く距離（px）。大きいほど離れた粒どうしが橋を作って繋がる",
    }),
    threshold: p.number({
      default: 0.45,
      hardMin: 0.05,
      hardMax: 0.95,
      min: 0.15,
      max: 0.85,
      doc: "輪郭のしきい値。下げると太く繋がり、上げると細く絞られる",
    }),
    softness: p.number({
      default: 0.06,
      hardMin: 0,
      hardMax: 0.4,
      min: 0,
      max: 0.25,
      doc: "復元した輪郭の柔らかさ。0 でくっきり硬い縁、0.04〜0.08 で滑らかなアンチエイリアス",
    }),
    preserveColor: p.bool({
      default: true,
      doc: "元の色を保って融合する。false にすると白マスクとして出力する（後段で color.ramp や filter.shade を掛けるとき）",
    }),
  },
  example: { blurPx: 6, threshold: 0.45, softness: 0.05, preserveColor: true },
  render(ctx) {
    const { blurPx, threshold, softness, preserveColor } = ctx.params;
    const blurred = gaussianBlur(ctx, ctx.inputs.in, blurPx);
    return ctx.pass(
      RECONSTRUCT,
      { u_threshold: threshold, u_softness: softness, u_preserveColor: preserveColor },
      { u_blurred: blurred },
    );
  },
});
