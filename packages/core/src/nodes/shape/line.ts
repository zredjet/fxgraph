import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.line",
  summary: "2 点を結ぶ線分。両端は丸い。出力は白で、アルファが被覆率（色は color.ramp で付ける）。火花、スピード線、ビーム、ひびなど。transform.radial で放射状に複製できる",
  inputs: {},
  params: {
    start: p.vec2({ default: [0.3, 0.5], doc: "始点（UV）" }),
    end: p.vec2({ default: [0.7, 0.5], doc: "終点（UV）" }),
    width: p.number({ default: 0.03, min: 0, max: 0.5, doc: "太さ" }),
    softness: p.number({ default: 0.005, min: 0, max: 0.25, doc: "縁から内側へのぼかし幅。0 で硬い縁。width の半分を超えると、中心線でも薄くなる" }),
    taper: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "両端へ向けて細くする割合。1 で両端がとがり、中央が最も太い針の形になる" }),
  },
  example: { start: [0.5, 0.5], end: { from: [0.55, 0.5], to: [0.9, 0.5], ease: "outCubic" }, width: 0.02, taper: 1 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 a = fx_unit(u_start);
  vec2 e = fx_unit(u_end) - a;
  vec2 w = fx_unit(uv) - a;
  // 線分に沿った位置。0 が始点、1 が終点。
  float along = clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
  float d = length(w - e * along);
  float halfWidth = u_width * 0.5 * (1.0 - u_taper * (1.0 - sin(FX_PI * along)));
  return vec4(fx_edge(halfWidth - d, u_softness));
}
`,
});
