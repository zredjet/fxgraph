import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.curve",
  summary:
    "3 次ベジェ曲線のリボン。出力は白で、アルファが被覆率（色は color.ramp で付ける）。S 字にうねる風、しなやかな斬撃、カーブするビームや光跡に使う。trimStart と trimEnd を動かすと、曲線に沿って伸びて消える",
  inputs: {},
  params: {
    start: p.vec2({ default: [0.15, 0.7], doc: "始点（UV）" }),
    control1: p.vec2({ default: [0.35, 0.15], doc: "1 つ目の制御点（UV）。始点側の曲がり具合を決める" }),
    control2: p.vec2({ default: [0.65, 0.85], doc: "2 つ目の制御点（UV）。終点側の曲がり具合を決める" }),
    end: p.vec2({ default: [0.85, 0.3], doc: "終点（UV）" }),
    width: p.number({ default: 0.04, hardMin: 0, min: 0, max: 0.5, doc: "太さ" }),
    softness: p.number({ default: 0.006, hardMin: 0, min: 0, max: 0.25, doc: "縁のぼかし幅（短辺を 1.0 とする長さ）。0 で硬い縁。width の半分を超えると中心線でも薄くなる" }),
    trimStart: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "描き始める位置（曲線に沿った 0〜1）。動かすと尾から消えていく" }),
    trimEnd: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "描き終わる位置（曲線に沿った 0〜1）。動かすと頭から伸びていく" }),
    taper: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "端を細くする割合。1 で端がとがる。どの端を細くするかは taperSide で選ぶ" }),
    taperSide: p.enum({
      default: "both",
      options: ["both", "end", "start"],
      doc: "細くする端。both は両端（中央がいちばん太い）、end は終点ほど細い、start は始点ほど細い（斬撃やリボンの尾）",
    }),
  },
  example: {
    start: [0.12, 0.72],
    control1: [0.32, 0.12],
    control2: [0.68, 0.88],
    end: [0.88, 0.28],
    width: 0.05,
    trimStart: { from: 0, to: 1, start: 0.3, end: 1, ease: "inQuad" },
    trimEnd: { from: 0, to: 1, start: 0, end: 0.65, ease: "outCubic" },
    taper: 0.9,
    taperSide: "start",
  },
  gizmos: [{ kind: "bezier", start: "start", control1: "control1", control2: "control2", end: "end", label: "ベジェ曲線" }],
  fragment: /* glsl */ `
vec2 curve_bezier(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float u) {
  float v = 1.0 - u;
  return v * v * v * p0 + 3.0 * v * v * u * p1 + 3.0 * v * u * u * p2 + u * u * u * p3;
}

vec4 node(vec2 uv) {
  if (u_width <= 0.0 || u_trimEnd <= u_trimStart) return vec4(0.0);
  vec2 p0 = fx_unit(u_start);
  vec2 p1 = fx_unit(u_control1);
  vec2 p2 = fx_unit(u_control2);
  vec2 p3 = fx_unit(u_end);
  vec2 p = fx_unit(uv);
  const int STEPS = 32;
  vec2 prev = curve_bezier(p0, p1, p2, p3, u_trimStart);
  float best = -1e9;
  for (int i = 0; i < STEPS; i++) {
    float u1 = mix(u_trimStart, u_trimEnd, float(i + 1) / float(STEPS));
    vec2 curr = curve_bezier(p0, p1, p2, p3, u1);
    vec2 e = curr - prev;
    vec2 w = p - prev;
    float h = clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    float d = length(w - e * h);
    float along = (float(i) + h) / float(STEPS);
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
