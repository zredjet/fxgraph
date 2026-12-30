import { defineNode, p } from "../define";

export default defineNode({
  type: "color.levels",
  summary: "明るさの範囲を引き伸ばす、縮める（レベル補正）。ノイズのコントラストを上げる、暗部を切り捨てる、全体を明るく、暗くする、などに使う。channel を alpha にすると、色ではなく形（被覆率）に掛かる",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    inMin: p.number({ default: 0, min: 0, max: 1, doc: "暗い側の境目。この明るさ以下を、最も暗い値（outMin）にする" }),
    inMax: p.number({ default: 1, min: 0, max: 1, doc: "明るい側の境目。この明るさ以上を、最も明るい値（outMax）にする。inMin との間が狭いほど、コントラストが上がる" }),
    gamma: p.number({ default: 1, min: 0.1, max: 4, hardMin: 0.01, doc: "中間の明るさ。1 でそのまま、1 より大きいと明るく、小さいと暗くなる" }),
    outMin: p.number({ default: 0, min: 0, max: 1, doc: "出力の最も暗い値" }),
    outMax: p.number({ default: 1, min: 0, max: 1, doc: "出力の最も明るい値" }),
    channel: p.enum({
      default: "color",
      options: ["color", "alpha"],
      doc: "掛ける対象。color は色（RGB のそれぞれ）に掛ける。アルファは変えない。noise.fbm のような不透明な画像向き。alpha はアルファに掛ける。色は変えない。shape.circle のような、白くてアルファが被覆率の画像向き（ぼけた縁を締める、など）",
    }),
  },
  example: { inMin: 0.35, inMax: 0.65 },
  fragment: /* glsl */ `
float level(float x, float inMin, float inMax, float outMin, float outMax, float gamma) {
  float span = inMax - inMin;
  float u = span > 0.0 ? clamp((x - inMin) / span, 0.0, 1.0) : (x >= inMin ? 1.0 : 0.0);
  return mix(outMin, outMax, pow(u, 1.0 / gamma));
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  vec3 color = fx_straight(src);
  if (u_channel == CHANNEL_ALPHA) {
    float alpha = level(src.a, u_inMin, u_inMax, u_outMin, u_outMax, u_gamma);
    return vec4(color * alpha, alpha);
  }
  return vec4(
    vec3(
      level(color.r, u_inMin, u_inMax, u_outMin, u_outMax, u_gamma),
      level(color.g, u_inMin, u_inMax, u_outMin, u_outMax, u_gamma),
      level(color.b, u_inMin, u_inMax, u_outMin, u_outMax, u_gamma)
    ) * src.a,
    src.a
  );
}
`,
});
