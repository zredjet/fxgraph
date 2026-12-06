import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

const SHADE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_height;
uniform float u_lightAngle;
uniform float u_bevelPx;
uniform float u_strength;
uniform float u_highlight;
uniform vec4 u_highlightColor;
uniform float u_shadow;
uniform vec4 u_shadowColor;
uniform int u_steps;
uniform int u_channel;

float shade_height(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  vec4 c = texture(u_height, uv);
  return u_channel == 1 ? fx_scalar(c) : c.a;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  if (src.a <= 1e-5) return vec4(0.0);
  vec2 texel = 1.0 / u_size;
  float dx = (shade_height(uv + vec2(texel.x, 0.0)) - shade_height(uv - vec2(texel.x, 0.0))) * 0.5;
  float dy = (shade_height(uv + vec2(0.0, texel.y)) - shade_height(uv - vec2(0.0, texel.y))) * 0.5;
  float gain = u_bevelPx * 2.5 * u_strength;
  vec3 normal = normalize(vec3(-dx * gain, -dy * gain, 1.0));
  float rad = radians(u_lightAngle);
  vec2 lightDir = vec2(cos(rad), sin(rad));
  float lit = clamp(dot(normal.xy, lightDir), -1.0, 1.0);
  if (u_steps >= 2) {
    float u = lit * 0.5 + 0.5;
    float s = float(u_steps);
    float scaled = u * s;
    float band = floor(scaled);
    float frac = scaled - band;
    float soft = smoothstep(0.92, 1.0, frac);
    float q = min(band + soft, s - 1.0) / (s - 1.0);
    lit = q * 2.0 - 1.0;
  }
  vec3 col = fx_straight(src);
  if (lit > 0.0) {
    col = mix(col, fx_straight(u_highlightColor), lit * u_highlight * u_highlightColor.a);
  } else if (lit < 0.0) {
    col = mix(col, fx_straight(u_shadowColor), (-lit) * u_shadow * u_shadowColor.a);
  }
  return vec4(col * src.a, src.a);
}
`;

export default defineNode({
  type: "filter.shade",
  summary:
    "形の縁や模様の明るさから傾きを求め、光の向きに沿ったハイライトと影を付ける（疑似ライティング・セル陰影）。アニメ調のもくもくした煙、水しぶきのつや、岩や氷の立体感に使う",
  inputs: {
    in: { doc: "陰影を付ける画像。輪郭（アルファ）は元のまま保つ" },
  },
  params: {
    lightAngle: p.number({ default: -135, unit: "deg", doc: "光の向き（光源のある側）。0 が右、−90 が上、−135 が左上" }),
    bevelPx: p.number({
      default: 6,
      hardMin: 0.5,
      hardMax: 32,
      unit: "px",
      doc: "立体感の幅（px）。大きいほど丸く膨らんだ陰影になり、小さいほど縁だけの硬い面取りになる",
    }),
    strength: p.number({ default: 1.5, hardMin: 0, min: 0, max: 6, doc: "凹凸の強さ。大きいほどわずかな傾きでもくっきり明暗が付く" }),
    highlight: p.number({ default: 0.6, hardMin: 0, hardMax: 1, doc: "明るい側の強さ。光が当たる面に highlightColor を混ぜる割合" }),
    highlightColor: p.color({ default: "#ffffff", doc: "明るい側の色" }),
    shadow: p.number({ default: 0.6, hardMin: 0, hardMax: 1, doc: "影の強さ。光の反対側に shadowColor を混ぜる割合" }),
    shadowColor: p.color({ default: "#1b2440", doc: "影の色。青紫寄りの暗い色にすると、煙や水、岩に自然な立体感が出る" }),
    steps: p.int({
      default: 0,
      hardMin: 0,
      hardMax: 8,
      doc: "陰影の段数。0 で滑らか、3 でアニメ調の 3 段階（影・中間・ハイライト）、2 で 2 段階のセル塗り",
    }),
    channel: p.enum({
      default: "alpha",
      options: ["alpha", "luminance"],
      doc: "高さとして読む値。alpha は形の縁から丸く盛り上がる（水滴、煙のシルエット）、luminance は模様の明るさを凹凸にする（岩肌、もくもくした雲）",
    }),
  },
  example: { lightAngle: -135, bevelPx: 8, strength: 2, highlight: 0.7, shadow: 0.75, shadowColor: "#253050", steps: 3 },
  render(ctx) {
    const height = gaussianBlur(ctx, ctx.inputs.in, ctx.params.bevelPx);
    return ctx.pass(
      SHADE,
      {
        u_lightAngle: ctx.params.lightAngle,
        u_bevelPx: ctx.params.bevelPx,
        u_strength: ctx.params.strength,
        u_highlight: ctx.params.highlight,
        u_highlightColor: ctx.params.highlightColor,
        u_shadow: ctx.params.shadow,
        u_shadowColor: ctx.params.shadowColor,
        u_steps: ctx.params.steps,
        u_channel: ctx.params.channel,
      },
      { u_src: ctx.inputs.in, u_height: height },
    );
  },
});
