import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.bolt",
  summary: "始点と終点を結ぶ折れ線。出力は白で、アルファが被覆率（色は color.ramp で付ける）。稲妻、放電、地割れ、ひびなど。transform.radial で放射状の稲妻にもできる",
  inputs: {},
  params: {
    start: p.vec2({ default: [0.2, 0.5], doc: "始点（UV）。折れ曲がってもこの点は動かない" }),
    end: p.vec2({ default: [0.8, 0.5], doc: "終点（UV）。折れ曲がってもこの点は動かない" }),
    segments: p.int({ default: 6, hardMin: 2, hardMax: 32, doc: "区間の数。折れ目の数はこれより 1 少ない。大きいほど細かく折れ曲がる" }),
    jag: p.number({ default: 0.08, hardMin: 0, min: 0, max: 0.5, doc: "折れ曲がる振れ幅（短辺を 1.0 とする長さ）。0 でまっすぐな線分" }),
    width: p.number({ default: 0.025, hardMin: 0, min: 0, max: 0.5, doc: "太さ" }),
    softness: p.number({ default: 0.005, hardMin: 0, min: 0, max: 0.25, doc: "縁から内側へのぼかし幅。0 で硬い縁。width の半分を超えると中心線でも薄くなる" }),
    taper: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "端を細くする割合。1 で端がとがる。どの端を細くするかは taperSide で選ぶ" }),
    taperSide: p.enum({
      default: "both",
      options: ["both", "end", "start"],
      doc: "細くする端。both は両端（中央がいちばん太い）、end は終点ほど細い（稲妻の枝、地割れ）、start は始点ほど細い",
    }),
    evolve: p.number({
      default: 0,
      min: 0,
      max: 10,
      doc: "形の変化。整数が増えるごとに別の折れ方へ移る。\"floor(t * 4)\" で稲妻のぱちぱちした入れ替わり、連続して動かすと電撃がうねる",
    }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると折れ方が変わる" }),
  },
  example: { start: [0.5, 0.08], end: [0.5, 0.92], segments: 7, jag: 0.09, width: 0.03, taper: 0.8, taperSide: "end", evolve: "floor(t * 3)", seed: 4 },
  gizmos: [{ kind: "line", start: "start", end: "end", label: "折れ線" }],
  fragment: /* glsl */ `
vec2 bolt_vertex(int i, vec2 a, vec2 ab, vec2 perp, uint s, int segments, float jag) {
  if (i <= 0) return a;
  if (i >= segments) return a + ab;
  float frac = float(i) / float(segments);
  uint h = fx_hash(uint(i) + fx_hash(s));
  float r1 = fx_hashToFloat(h);
  float r2 = fx_hashToFloat(fx_hash(h + 0x9e3779b9u));
  // 交互に左右へ折れる傾向と不規則な振れ幅を混ぜ、自然なジグザグを作る。
  float flip = (fx_hash(s) & 1u) == 0u ? 1.0 : -1.0;
  float alt = ((i & 1) == 0 ? 1.0 : -1.0) * flip;
  float lat = mix(r1 * 2.0 - 1.0, alt * (0.35 + 0.65 * r1), 0.55);
  float along = clamp(frac + (r2 - 0.5) * 0.55 / float(segments), 0.01, 0.99);
  return a + ab * along + perp * (jag * lat);
}

vec2 bolt_point(int i, vec2 a, vec2 ab, vec2 perp, int segments, float jag, float evolve, int seed) {
  float fl = floor(evolve);
  float f = fract(evolve);
  uint s0 = uint(seed) + uint(int(fl)) * 1013u;
  vec2 v0 = bolt_vertex(i, a, ab, perp, s0, segments, jag);
  if (f <= 0.0) return v0;
  vec2 v1 = bolt_vertex(i, a, ab, perp, s0 + 1013u, segments, jag);
  return mix(v0, v1, f);
}

vec4 node(vec2 uv) {
  vec2 a = fx_unit(u_start);
  vec2 b = fx_unit(u_end);
  vec2 ab = b - a;
  float len = length(ab);
  if (len <= 1e-6 || u_width <= 0.0) return vec4(0.0);
  vec2 dir = ab / len;
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 p = fx_unit(uv);
  vec2 prev = a;
  float best = -1e9;
  for (int i = 0; i < 32; i++) {
    if (i >= u_segments) break;
    vec2 curr = bolt_point(i + 1, a, ab, perp, u_segments, u_jag, u_evolve, u_seed);
    vec2 e = curr - prev;
    vec2 w = p - prev;
    float h = clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    float d = length(w - e * h);
    float along = (float(i) + h) / float(u_segments);
    float taperScale = 1.0;
    if (u_taperSide == TAPER_SIDE_END) taperScale = 1.0 - u_taper * along;
    else if (u_taperSide == TAPER_SIDE_START) taperScale = 1.0 - u_taper * (1.0 - along);
    else taperScale = 1.0 - u_taper * (1.0 - sin(FX_PI * along));
    float halfWidth = u_width * 0.5 * taperScale;
    best = max(best, halfWidth - d);
    prev = curr;
  }
  return vec4(fx_edge(best, u_softness));
}
`,
});
