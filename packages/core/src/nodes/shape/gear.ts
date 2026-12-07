import { defineNode, p } from "../define";

// 歯車・ルーン環・ロックオン照準 SDF 図形（Wave 17）。
export default defineNode({
  type: "shape.gear",
  summary:
    "外周に歯（または目盛り）を備えた歯車・ルーン環・ロックオン照準を解析 SDF で描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。魔法陣の回転環・クロックワーク・SF 照準を 1 ノードで作れる",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心の位置（UV）" }),
    teeth: p.int({ default: 12, hardMin: 3, hardMax: 48, min: 4, max: 24, doc: "歯の本数。外周に並ぶ歯や目盛りの数" }),
    outerRadius: p.number({ default: 0.36, hardMin: 0.04, hardMax: 0.9, min: 0.1, max: 0.46, doc: "外側の半径。歯の先端までの半径" }),
    innerRadius: p.number({ default: 0.16, hardMin: 0, hardMax: 0.85, min: 0, max: 0.38, doc: "内側の穴。0 で中実、上げるとリング歯車になる" }),
    toothDepth: p.number({ default: 0.06, hardMin: 0, hardMax: 0.3, min: 0.01, max: 0.14, doc: "歯の高さ。外周から飛び出す歯の深さ" }),
    toothWidth: p.number({ default: 0.48, hardMin: 0.1, hardMax: 0.9, min: 0.2, max: 0.8, doc: "歯の幅比。1 周期の中で歯が占める割合" }),
    bevel: p.number({ default: 0.25, hardMin: 0, hardMax: 0.9, min: 0, max: 0.7, doc: "歯先の面取り。0 で四角い歯、上げるほど台形に尖る" }),
    spokes: p.int({ default: 0, hardMin: 0, hardMax: 12, min: 0, max: 8, doc: "スポーク数。穴の中を放射状につなぐ桟の本数" }),
    spokeWidth: p.number({ default: 0.03, hardMin: 0.004, hardMax: 0.15, min: 0.01, max: 0.08, doc: "スポーク幅。中心から伸びる桟の太さ" }),
    rotation: p.number({ default: 0, unit: "deg", doc: "回転角（度）。loop では 360 * t 等で回す" }),
    softness: p.number({ default: 0.008, hardMin: 0, hardMax: 0.15, min: 0, max: 0.04, doc: "縁のぼかし。0 で硬い輪郭" }),
  },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "outerRadius", center: "center", label: "外半径" },
  ],
  example: { center: [0.5, 0.5], teeth: 12, outerRadius: 0.36, innerRadius: 0.2, toothDepth: 0.055, bevel: 0.3, spokes: 4, rotation: "360 * t" },
  fragment: /* glsl */ `
float gear_toothSdf(vec2 q, float rBase, float depth, float halfBaseW, float halfTipW) {
  // 歯を x 軸正方向（右）へ突き出した台形として厳密 SDF を求める。
  float x0 = rBase - 0.01;
  float x1 = rBase + depth;
  float px = q.x;
  float py = abs(q.y);
  // x0..x1 での上辺線分 A=(x0, halfBaseW) -> B=(x1, halfTipW)
  vec2 a = vec2(x0, halfBaseW);
  vec2 b = vec2(x1, halfTipW);
  vec2 ab = b - a;
  vec2 ap = vec2(px, py) - a;
  float t = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  vec2 cSide = a + ab * t;
  float dSide = length(vec2(px, py) - cSide);
  float dTip = length(vec2(px - x1, max(py - halfTipW, 0.0)));
  float dBack = x0 - px;
  // 内側判定（台形領域内か）
  float edgeY = mix(halfBaseW, halfTipW, clamp((px - x0) / max(x1 - x0, 1e-5), 0.0, 1.0));
  bool inside = (px >= x0 && px <= x1 && py <= edgeY);
  float dOut = min(dSide, dTip);
  if (px < x0) dOut = min(dOut, length(vec2(x0 - px, max(py - halfBaseW, 0.0))));
  if (inside) {
    float sDist = min(dSide, x1 - px);
    return -min(sDist, px - x0);
  }
  return max(dOut, dBack);
}

vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_rotation);
  float r = length(p);
  float rOut = u_outerRadius;
  float depth = min(u_toothDepth, rOut * 0.65);
  float rBase = max(0.01, rOut - depth);
  float rIn = min(u_innerRadius, rBase - 0.005);

  float n = float(u_teeth);
  float sector = (2.0 * FX_PI) / n;
  float ang = atan(p.y, p.x);
  float folded = mod(ang + 0.5 * sector, sector) - 0.5 * sector;
  vec2 q = vec2(cos(folded), sin(folded)) * r;

  float arcHalf = 0.5 * sector * u_toothWidth * rBase;
  float halfBaseW = max(0.002, arcHalf);
  float halfTipW = max(0.001, arcHalf * (1.0 - u_bevel * 0.72));

  float dBody = r - rBase;
  float dTooth = depth > 1e-4 ? gear_toothSdf(q, rBase, depth, halfBaseW, halfTipW) : 1e5;
  float dOuter = min(dBody, dTooth);
  float d = rIn > 1e-4 ? max(dOuter, rIn - r) : dOuter;

  if (u_spokes > 0 && rIn > 0.02) {
    float sn = float(u_spokes);
    float sSec = (2.0 * FX_PI) / sn;
    float sFold = mod(ang + 0.5 * sSec, sSec) - 0.5 * sSec;
    vec2 sq = vec2(cos(sFold), sin(sFold)) * r;
    float halfSw = 0.5 * u_spokeWidth;
    float dSpoke = max(abs(sq.y) - halfSw, max(-sq.x, sq.x - rBase));
    float hubR = min(rIn * 0.42, max(0.03, u_spokeWidth * 1.4));
    float dHub = max(r - hubR, hubR * 0.45 - r);
    d = min(d, min(dSpoke, dHub));
  }

  float aa = max(u_softness, 1.25 / fx_shortSide());
  return vec4(fx_edge(-d, aa));
}
`,
});
