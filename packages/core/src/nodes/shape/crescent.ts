import { defineNode, p } from "../define";

// 三日月・両端テーパー斬撃ブレード図形（Wave 14）。
export default defineNode({
  type: "shape.crescent",
  summary:
    "先端が鋭く細る三日月・剣閃ブレードを描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。2 円の差と内縁の柔らかさで、斬撃・月刃・衝撃弧を 1 ノードで作れる",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "三日月の中心（UV）" }),
    outerRadius: p.number({ default: 0.36, hardMin: 0.005, hardMax: 1, min: 0.05, max: 0.48, doc: "外側の半径。三日月の外弧の大きさ" }),
    innerRadius: p.number({ default: 0.31, hardMin: 0.001, hardMax: 1, min: 0.02, max: 0.46, doc: "内側の半径。くり抜く円の大きさ" }),
    offset: p.number({ default: 0.14, hardMin: 0, hardMax: 1, min: 0.02, max: 0.4, doc: "くり抜き距離。大きいほど太く、小さいほど細い刃になる" }),
    angle: p.number({ default: 0, unit: "deg", doc: "向き（度）。三日月の背が向く方向（0 で右）" }),
    softness: p.number({ default: 0.01, hardMin: 0, hardMax: 0.5, min: 0, max: 0.1, doc: "外縁のぼかし。0 で硬い刃" }),
    innerSoftness: p.number({ default: 0.04, hardMin: 0, hardMax: 0.5, min: 0, max: 0.18, doc: "内縁のぼかし。上げると内側へ柔らかな尾を引く" }),
  },
  example: { center: [0.5, 0.5], outerRadius: 0.36, innerRadius: 0.32, offset: 0.14, angle: -25, softness: 0.008, innerSoftness: 0.05 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "outerRadius", center: "center", label: "外半径" },
  ],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_angle);
  float outerInside = u_outerRadius - length(p);
  // くり抜き円の中心を背の反対側（−X 方向）へずらし、＋X 側に鋭い三日月の腹を残す。
  float innerOutside = length(p + vec2(u_offset, 0.0)) - u_innerRadius;
  float aOuter = fx_edge(outerInside, u_softness);
  float aInner = fx_edge(innerOutside, u_innerSoftness);
  float a = aOuter * aInner;
  return vec4(a);
}
`,
});
