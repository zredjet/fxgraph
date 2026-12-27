import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

const DROP_SHADOW = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_shadow;
uniform vec2 u_offsetPx;
uniform vec4 u_color;
uniform float u_opacity;
uniform bool u_only;

vec4 node(vec2 uv) {
  vec2 shUv = uv - u_offsetPx / u_size;
  float shAlpha = 0.0;
  if (shUv.x >= 0.0 && shUv.y >= 0.0 && shUv.x <= 1.0 && shUv.y <= 1.0) {
    shAlpha = clamp(texture(u_shadow, shUv).a, 0.0, 1.0) * clamp(u_opacity, 0.0, 1.0) * clamp(u_color.a, 0.0, 1.0);
  }
  vec4 shadow = vec4(fx_straight(u_color) * shAlpha, shAlpha);
  if (u_only) return shadow;
  vec4 src = texture(u_src, uv);
  return src + shadow * (1.0 - clamp(src.a, 0.0, 1.0));
}
`;

export default defineNode({
  type: "filter.dropShadow",
  summary: "画像の後ろにずらした影（ドロップシャドウ・接地影）を落とす。スプライトの立体感や UI アイコン・文字の視認性向上に使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    offsetPx: p.vec2({
      default: [4, 4],
      unit: "px",
      doc: "影のずれ（px。右と下が正）",
    }),
    radiusPx: p.number({
      default: 3,
      hardMin: 0,
      hardMax: 32,
      min: 0,
      max: 16,
      unit: "px",
      doc: "影のぼかし（px。0 でくっきりした影）",
    }),
    color: p.color({
      default: "#000000",
      doc: "影の色",
    }),
    opacity: p.number({
      default: 0.65,
      hardMin: 0,
      hardMax: 1,
      doc: "影の濃さ",
    }),
    only: p.bool({
      default: false,
      doc: "影だけを取り出す（元の絵を描かず影のみ出力する）",
    }),
  },
  example: { offsetPx: [4, 5], radiusPx: 3, color: "#0b1024", opacity: 0.7 },
  render(ctx) {
    const { offsetPx, radiusPx, color, opacity, only } = ctx.params;
    const blurred = radiusPx > 0 ? gaussianBlur(ctx, ctx.inputs.in, radiusPx) : ctx.inputs.in;
    return ctx.pass(
      DROP_SHADOW,
      { u_offsetPx: offsetPx, u_color: color, u_opacity: opacity, u_only: only },
      { u_src: ctx.inputs.in, u_shadow: blurred },
    );
  },
});
