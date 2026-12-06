import { defineNode, p } from "../define";

// 3 次ベジェ曲線に沿った UV リボン変形（Wave 12）。
// 任意の入力テクスチャ（炎・雷・ノイズ・グラデーション帯）を曲線の (along, across) 座標へ流し込む。
export default defineNode({
  type: "distort.ribbon",
  summary:
    "3 次ベジェ曲線に沿って入力画像を UV リボンとして流し込む変形。炎の斬撃、雷の鞭、竜巻の帯、流水の軌跡など、テクスチャが曲線に沿って流れる表現を 1 ノードで作る",
  inputs: {
    in: {
      wrap: "repeat",
      doc: "流し込む元の画像。横方向（U）が曲線の進行方向、縦方向（V）がリボンの幅方向になる",
    },
  },
  params: {
    start: p.vec2({ default: [0.12, 0.72], doc: "始点（UV）" }),
    control1: p.vec2({ default: [0.32, 0.14], doc: "制御点 1（UV）。始点側の曲がり具合" }),
    control2: p.vec2({ default: [0.68, 0.86], doc: "制御点 2（UV）。終点側の曲がり具合" }),
    end: p.vec2({ default: [0.88, 0.28], doc: "終点（UV）" }),
    width: p.number({ default: 0.14, hardMin: 0, min: 0.01, max: 0.6, doc: "リボンの太さ。短辺を 1.0 とする幅" }),
    softness: p.number({ default: 0.012, hardMin: 0, min: 0, max: 0.2, doc: "縁のぼかし幅。0 で硬い縁" }),
    trimStart: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "始点側の切り詰め。曲線に沿った開始位置（0〜1）" }),
    trimEnd: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "終点側の切り詰め。曲線に沿った終了位置（0〜1）" }),
    taper: p.number({ default: 0.75, hardMin: 0, hardMax: 1, doc: "端の細まり率。1 で端が鋭く尖る" }),
    taperSide: p.enum({
      default: "both",
      options: ["both", "end", "start"],
      doc: "細める端。both は両端、start は始点側（尾）、end は終点側",
    }),
    scroll: p.number({ default: 0, min: -4, max: 4, doc: "長さ方向の移動量。t を書くと曲線に沿って模様が流れる" }),
    repeat: p.number({ default: 1, hardMin: 0.1, hardMax: 16, min: 0.5, max: 4, doc: "長さ方向の繰り返し。大きいほど模様が細かく並ぶ" }),
    vMirror: p.bool({ default: false, doc: "幅方向を対称折り返し。オンにすると中心線から両端へ同じ模様が対称に出る" }),
  },
  example: {
    start: [0.12, 0.74],
    control1: [0.3, 0.14],
    control2: [0.7, 0.86],
    end: [0.88, 0.26],
    width: 0.16,
    taper: 0.85,
    taperSide: "start",
    scroll: "t",
    repeat: 1.5,
  },
  gizmos: [{ kind: "bezier", start: "start", control1: "control1", control2: "control2", end: "end", label: "リボン曲線" }],
  fragment: /* glsl */ `
vec2 ribbon_bezier(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float u) {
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
  const int STEPS = 44;
  vec2 prev = ribbon_bezier(p0, p1, p2, p3, u_trimStart);
  float bestScore = -1e9;
  float bestAlong = 0.0;
  float bestSigned = 0.0;
  float bestHalfW = 1e-4;
  for (int i = 0; i < STEPS; i++) {
    float u1 = mix(u_trimStart, u_trimEnd, float(i + 1) / float(STEPS));
    vec2 curr = ribbon_bezier(p0, p1, p2, p3, u1);
    vec2 e = curr - prev;
    float eLenSq = max(dot(e, e), 1e-12);
    vec2 w = p - prev;
    float h = clamp(dot(w, e) / eLenSq, 0.0, 1.0);
    vec2 diff = w - e * h;
    float d = length(diff);
    float along = (float(i) + h) / float(STEPS);
    float taperScale = 1.0;
    if (u_taperSide == TAPER_SIDE_END) taperScale = 1.0 - u_taper * along;
    else if (u_taperSide == TAPER_SIDE_START) taperScale = 1.0 - u_taper * (1.0 - along);
    else taperScale = 1.0 - u_taper * (1.0 - sin(FX_PI * along));
    float halfW = max(u_width * 0.5 * taperScale, 1e-5);
    float score = halfW - d;
    if (score > bestScore) {
      bestScore = score;
      bestAlong = along;
      vec2 tangent = e * inversesqrt(eLenSq);
      vec2 normal = vec2(-tangent.y, tangent.x);
      bestSigned = dot(diff, normal);
      bestHalfW = halfW;
    }
    prev = curr;
  }
  float mask = fx_edge(bestScore, u_softness);
  if (mask <= 0.0) return vec4(0.0);
  float endFade = smoothstep(0.0, 0.04, bestAlong) * smoothstep(0.0, 0.04, 1.0 - bestAlong);
  float uCoord = fract(bestAlong * u_repeat - u_scroll);
  float vCoord = clamp(0.5 + bestSigned / (2.0 * bestHalfW), 0.0, 1.0);
  if (u_vMirror) vCoord = 1.0 - abs(vCoord * 2.0 - 1.0);
  vec4 tex = texture(u_in, vec2(uCoord, vCoord));
  return tex * (mask * endFade);
}
`,
});
