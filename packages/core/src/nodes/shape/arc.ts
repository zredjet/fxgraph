import { defineNode, p } from "../define";

// 塗りつぶし扇形・円弧・AoE テレグラフ図形（Wave 13）。
export default defineNode({
  type: "shape.arc",
  summary:
    "塗りつぶしの扇形・円弧帯を描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。範囲攻撃（AoE）の予告コーン、スキルゲージ、扇形の斬撃面、シールド膜を 1 ノードで作る",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "扇形の中心（UV）" }),
    innerRadius: p.number({ default: 0, hardMin: 0, hardMax: 1, min: 0, max: 0.5, doc: "内側の半径。0 で中心まで詰まった扇形（パイ形）、正の値で円弧帯になる" }),
    outerRadius: p.number({ default: 0.4, hardMin: 0.001, hardMax: 1, min: 0.05, max: 0.5, doc: "外側の半径（短辺を 1.0 とする長さ）" }),
    startAngle: p.number({ default: -45, unit: "deg", doc: "開始角（度）。0 が右向きで時計回りが正" }),
    sweepAngle: p.number({ default: 90, hardMin: 0, hardMax: 360, unit: "deg", doc: "開き角（度）。360 で全周の円／ドーナツになる" }),
    cornerRadius: p.number({ default: 0, hardMin: 0, hardMax: 0.25, min: 0, max: 0.08, doc: "角の丸み。0 で鋭い角、上げると丸みのある扇形になる" }),
    softness: p.number({ default: 0.01, hardMin: 0, hardMax: 0.5, min: 0, max: 0.1, doc: "縁のぼかし幅。0 で硬い縁" }),
  },
  example: { center: [0.5, 0.5], innerRadius: 0.12, outerRadius: 0.42, startAngle: -60, sweepAngle: { from: 10, to: 120, ease: "outCubic" }, cornerRadius: 0.015 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "outerRadius", center: "center", label: "外半径" },
  ],
  fragment: /* glsl */ `
float arc_sdf(vec2 p, float rIn, float rOut, float halfAngleRad) {
  float r = length(p);
  if (halfAngleRad >= FX_PI - 1e-4) {
    return rIn <= 1e-5 ? (r - rOut) : max(r - rOut, rIn - r);
  }
  vec2 sc = vec2(cos(halfAngleRad), sin(halfAngleRad));
  float sideSign = sc.x * p.y - sc.y * p.x;
  if (rIn <= 1e-5) {
    float l = r - rOut;
    float m = length(p - sc * clamp(dot(p, sc), 0.0, rOut));
    return max(l, m * sign(sideSign));
  }
  float rMid = 0.5 * (rIn + rOut);
  float halfThick = 0.5 * (rOut - rIn);
  float dBand = abs(r - rMid) - halfThick;
  float dSide = length(p - sc * clamp(dot(p, sc), rIn, rOut));
  return sideSign > 0.0 ? dSide : max(dBand, -dSide);
}

vec4 node(vec2 uv) {
  if (u_sweepAngle <= 1e-4 || u_outerRadius <= 1e-5) return vec4(0.0);
  float rOut = max(u_outerRadius, u_innerRadius);
  float rIn = min(u_innerRadius, rOut);
  float thick = rOut - rIn;
  if (thick <= 1e-5) return vec4(0.0);

  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float midDeg = u_startAngle + u_sweepAngle * 0.5;
  p = fx_rotate(p, -midDeg);
  p.y = abs(p.y);

  float cr = min(u_cornerRadius, thick * 0.45);
  float halfRad = radians(clamp(u_sweepAngle, 0.0, 360.0) * 0.5);
  float d;
  if (cr > 1e-5) {
    float rInAdj = rIn > 1e-5 ? (rIn + cr) : 0.0;
    float rOutAdj = max(rInAdj + 1e-5, rOut - cr);
    d = arc_sdf(p, rInAdj, rOutAdj, halfRad) - cr;
  } else {
    d = arc_sdf(p, rIn, rOut, halfRad);
  }
  float a = fx_edge(-d, u_softness);
  return vec4(a);
}
`,
});
