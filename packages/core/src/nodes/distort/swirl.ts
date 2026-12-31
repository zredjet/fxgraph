import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.swirl",
  summary: "画像を、中心のまわりに半径に応じてねじる。渦、竜巻、渦潮、闇の吸い込みなどに使う",
  inputs: {
    in: { doc: "ねじる画像" },
  },
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "ねじりの中心（UV）" }),
    radius: p.number({ default: 0.45, hardMin: 0.001, min: 0.05, max: 1, doc: "ねじりが適用される半径（短辺を 1.0 とする長さ）。これより外はねじれない" }),
    angle: p.number({ default: 180, min: -720, max: 720, unit: "deg", doc: "中心でのねじり角。正で時計回り、負で反時計回りにねじる。中心ほど強く、radius で 0 になる" }),
    falloff: p.number({ default: 1.5, hardMin: 0.1, min: 0.5, max: 4, doc: "外周へ向けた弱まり方。1 で直線的に弱まり、大きいほど中心付近だけが強くねじれる" }),
  },
  example: { radius: 0.45, angle: { from: 0, to: 300, ease: "outCubic" }, falloff: 1.5 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 center = fx_unit(u_center);
  vec2 p = fx_unit(uv) - center;
  float r = length(p);
  if (r >= u_radius || u_angle == 0.0) return texture(u_in, uv);
  float k = pow(1.0 - r / u_radius, u_falloff);
  vec2 src = fx_unitToUv(fx_rotate(p, -u_angle * k) + center);
  if (src.x < 0.0 || src.y < 0.0 || src.x > 1.0 || src.y > 1.0) return vec4(0.0);
  return texture(u_in, src);
}
`,
});
