import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.circle",
  summary: "円。出力は白で、アルファが被覆率（色は color.ramp で付ける）。光の玉、爆発の芯、閃光など",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    radius: p.number({ default: 0.25, min: 0, max: 1, doc: "半径。0 で何も描かれない" }),
    softness: p.number({
      default: 0.02,
      min: 0,
      max: 1,
      doc: "縁から内側へのぼかし幅。S 字（smoothstep）でぼかすので、半分の濃さになるのは幅の中央。0 で硬い縁。radius と同じにすると、中心が最も濃い放射グラデーションになる",
    }),
  },
  example: { radius: { from: 0.05, to: 0.3, ease: "outCubic" }, softness: 0.1 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  float d = length(fx_unit(uv) - fx_unit(u_center));
  return vec4(fx_edge(u_radius - d, u_softness));
}
`,
});
