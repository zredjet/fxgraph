import { defineNode, p } from "../define";

// 鋭角閃光星・光芒スター図形（Wave 13）。
export default defineNode({
  type: "shape.star",
  summary:
    "星形・十字閃光・光芒スターを描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。sharpness を上げると辺が内側に反った鋭いアニメ調のきらめき・ヒット閃光を 1 ノードで作れる",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "星の中心（UV）" }),
    points: p.int({ default: 4, hardMin: 3, hardMax: 24, min: 3, max: 12, doc: "頂点の数。4 で十字閃光、5 で五芒星、8 で八芒星" }),
    outerRadius: p.number({ default: 0.4, hardMin: 0.001, hardMax: 1, min: 0.005, max: 0.5, doc: "外側の先端までの半径" }),
    innerRadius: p.number({ default: 0.14, hardMin: 0.001, hardMax: 1, min: 0.001, max: 0.45, doc: "内側の谷までの半径。小さいほど鋭い星になる" }),
    rotation: p.number({ default: 0, unit: "deg", doc: "回転角（度）。時計回りが正" }),
    sharpness: p.number({ default: 0.35, hardMin: 0, hardMax: 1, min: 0, max: 1, doc: "辺の内側への反り（0 で直線星、1 に近づくほど細い閃光針になる）" }),
    softness: p.number({ default: 0.01, hardMin: 0, hardMax: 0.5, min: 0, max: 0.12, doc: "縁のぼかし幅。0 で硬い縁" }),
  },
  example: { center: [0.5, 0.5], points: 4, outerRadius: 0.42, innerRadius: 0.1, sharpness: 0.55, softness: 0.015 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "outerRadius", center: "center", label: "外半径" },
  ],
  fragment: /* glsl */ `
vec2 star_quadBezier(vec2 a, vec2 b, vec2 c, float u) {
  float v = 1.0 - u;
  return v * v * a + 2.0 * v * u * b + u * u * c;
}

float star_cross(vec2 a, vec2 b) {
  return a.x * b.y - a.y * b.x;
}

vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_rotation);
  float an = FX_PI / float(u_points);
  float r = length(p);
  float angle = r > 1e-6 ? atan(p.y, p.x) : 0.0;
  float folded = abs(mod(angle + an, 2.0 * an) - an);
  vec2 q = vec2(cos(folded), sin(folded)) * r;

  float rOut = max(u_outerRadius, u_innerRadius);
  float rIn = min(u_innerRadius, rOut);
  vec2 v0 = vec2(rOut, 0.0);
  vec2 v1 = vec2(cos(an), sin(an)) * rIn;
  vec2 ctrl = mix(0.5 * (v0 + v1), vec2(0.0), u_sharpness * 0.88);

  const int SEGS = 6;
  float minDistSq = 1e9;
  bool inside = false;
  vec2 prev = v0;
  float prevAng = 0.0;
  for (int i = 1; i <= SEGS; i++) {
    float u = float(i) / float(SEGS);
    vec2 curr = u_sharpness > 1e-4 ? star_quadBezier(v0, ctrl, v1, u) : mix(v0, v1, u);
    vec2 e = curr - prev;
    float h = clamp(dot(q - prev, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    vec2 diff = (q - prev) - e * h;
    minDistSq = min(minDistSq, dot(diff, diff));
    float currAng = i == SEGS ? an : atan(curr.y, max(curr.x, 1e-6));
    if (folded >= prevAng - 1e-5 && folded <= currAng + 1e-5) {
      inside = star_cross(e, q - prev) >= 0.0;
    }
    prev = curr;
    prevAng = currAng;
  }
  float d = sqrt(minDistSq) * (inside ? -1.0 : 1.0);
  float a = fx_edge(-d, u_softness);
  return vec4(a);
}
`,
});
