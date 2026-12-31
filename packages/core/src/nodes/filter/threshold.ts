import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.threshold",
  summary: "明るさが level 以上の部分を白、未満の部分を透明にする（二値化）。ノイズから斑点や欠けた形を作る、ぼけた縁を硬くする、noise.voronoi の edge から細い線を取り出す、などに使う。出力は白で、アルファが被覆率",
  inputs: {
    in: { doc: "元の画像。明るさ（白い図形なら被覆率）を読む" },
  },
  params: {
    level: p.number({ default: 0.5, min: 0, max: 1, doc: "境目の明るさ。動かすと、白い部分が広がったり縮んだりする" }),
    softness: p.number({ default: 0, min: 0, max: 1, doc: "境目のぼかし幅（明るさの幅）。0 で硬い縁。少し入れると、縁のぎざぎざが減る" }),
    invert: p.bool({ default: false, doc: "反転する（level 未満の部分を白にする）" }),
  },
  example: { level: { from: 0.3, to: 0.8 }, softness: 0.05 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  float v = fx_scalar(texture(u_in, uv));
  float a = u_softness > 0.0
    ? smoothstep(u_level - u_softness * 0.5, u_level + u_softness * 0.5, v)
    : (v >= u_level ? 1.0 : 0.0);
  return vec4(u_invert ? 1.0 - a : a);
}
`,
});
