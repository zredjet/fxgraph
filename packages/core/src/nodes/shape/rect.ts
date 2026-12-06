import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.rect",
  summary: "長方形。角を丸められ、回せる。出力は白で、アルファが被覆率（色は color.ramp で付ける）。帯、板、ビーム、枠の元など",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    width: p.number({ default: 0.5, min: 0, max: 2, doc: "幅（短辺を 1.0 とする長さ）" }),
    height: p.number({ default: 0.3, min: 0, max: 2, doc: "高さ（短辺を 1.0 とする長さ）" }),
    cornerRadius: p.number({ default: 0, min: 0, max: 0.5, doc: "角の丸みの半径。幅と高さの短いほうの半分を超えた分は切り詰める" }),
    softness: p.number({ default: 0.01, min: 0, max: 0.5, doc: "縁から内側へのぼかし幅。S 字（smoothstep）でぼかす。0 で硬い縁" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "回転。時計回りが正" }),
  },
  example: { width: 0.7, height: { from: 0.02, to: 0.2, ease: "outCubic" }, cornerRadius: 0.01, rotate: 30 },
  gizmos: [{ kind: "point", param: "center", label: "中心" }],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_rotate);
  vec2 h = vec2(u_width, u_height) * 0.5;
  float r = min(u_cornerRadius, min(h.x, h.y));
  vec2 q = abs(p) - h + r;
  // 縁までの距離。内側が正。
  float inside = r - length(max(q, 0.0)) - min(max(q.x, q.y), 0.0);
  return vec4(fx_edge(inside, u_softness));
}
`,
});
