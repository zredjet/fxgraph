import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.polygon",
  summary: "正多角形と星形。出力は白で、アルファが被覆率（色は color.ramp で付ける）。jitter を上げると岩、破片、氷のかけらのような不規則な多角形になる。三角、六角、星、魔法陣の図形、きらめきなど",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    radius: p.number({ default: 0.3, min: 0, max: 1, doc: "頂点までの半径" }),
    sides: p.int({ default: 5, hardMin: 3, hardMax: 64, doc: "頂点の数。3 で三角形" }),
    star: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      doc: "星形にする度合い。0 で正多角形。大きいほど辺の中央がへこみ、頂点がとがる。0.5 前後で星、0.9 で細い針の放射",
    }),
    jitter: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      doc: "頂点の不規則さ。0 で正多角形・星形。上げると頂点ごとの半径と角度がばらつき、岩、破片、氷のかけらの形になる",
    }),
    softness: p.number({ default: 0.01, min: 0, max: 0.5, doc: "縁から内側へのぼかし幅。S 字（smoothstep）でぼかす。0 で硬い縁" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "回転。時計回りが正。0 で頂点の 1 つが真上を向く" }),
    seed: p.int({ default: 0, doc: "不規則な形の乱数の種。jitter が 0 より大きいときに効く" }),
  },
  example: { sides: 4, star: 0.8, radius: { from: 0.05, to: 0.4, ease: "outExpo" }, rotate: 45 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
vec2 poly_vertex(int k, int total, float stepAngle, float baseAngle, float innerRadius, uint s, float jitter, int sides, float radius) {
  float nominal = baseAngle + stepAngle * float(k);
  uint h = fx_hash(uint(k) + fx_hash(s));
  float rAng = fx_hashToFloat(h);
  float rRad = fx_hashToFloat(fx_hash(h + 0x9e3779b9u));
  // 角度のずれを半区間の 7 割までに抑え、頂点の並びが入れ替わらない（自己交差しない）ようにする。
  float angle = nominal + (rAng - 0.5) * 0.7 * stepAngle * jitter;
  bool isInner = total > sides && (k & 1) == 1;
  float baseR = isInner ? innerRadius : radius;
  float rad = baseR * (1.0 - 0.55 * jitter * rRad);
  return rad * vec2(cos(angle), sin(angle));
}

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float sector = 2.0 * FX_PI / float(u_sides);
  if (u_jitter <= 0.0) {
    // 頂点の向きを 0 とする角度に直し、頂点から隣の辺の中央までのくさび形（0〜sector/2）に折りたたむ。
    float angle = atan(p.y, p.x) - radians(u_rotate - 90.0);
    float folded = abs(mod(angle + sector * 0.5, sector) - sector * 0.5);
    vec2 q = length(p) * vec2(cos(folded), sin(folded));

    // 頂点 a と、辺の中央（星形ではへこんだ頂点）b を結ぶ線分までの距離。
    vec2 a = vec2(u_radius, 0.0);
    float innerRadius = u_radius * cos(sector * 0.5) * (1.0 - u_star);
    vec2 b = innerRadius * vec2(cos(sector * 0.5), sin(sector * 0.5));
    vec2 e = b - a;
    vec2 w = q - a;
    float along = clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    float d = length(w - e * along);
    // 線分の、中心がある側が内側。
    float inside = (e.x * w.y - e.y * w.x) > 0.0 ? d : -d;
    return vec4(fx_edge(inside, u_softness));
  }

  uint s = fx_hash(uint(u_seed));
  int total = u_star > 0.0 ? u_sides * 2 : u_sides;
  float stepAngle = 2.0 * FX_PI / float(total);
  float baseAngle = radians(u_rotate - 90.0);
  float innerRadius = u_radius * cos(sector * 0.5) * (1.0 - u_star);
  vec2 first = poly_vertex(0, total, stepAngle, baseAngle, innerRadius, s, u_jitter, u_sides, u_radius);
  vec2 a = first;
  float d2 = 1e9;
  float outside = 1.0;
  for (int i = 0; i < 128; i++) {
    if (i >= total) break;
    vec2 b = (i + 1 < total) ? poly_vertex(i + 1, total, stepAngle, baseAngle, innerRadius, s, u_jitter, u_sides, u_radius) : first;
    vec2 e = b - a;
    vec2 w = p - a;
    vec2 seg = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    d2 = min(d2, dot(seg, seg));
    bvec3 cond = bvec3(p.y >= a.y, p.y < b.y, e.x * w.y > e.y * w.x);
    if (all(cond) || all(not(cond))) outside = -outside;
    a = b;
  }
  float inside = -outside * sqrt(d2);
  return vec4(fx_edge(inside, u_softness));
}
`,
});
