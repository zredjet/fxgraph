import { defineNode, p } from "../define";

// ツルシェ曲線・サイバー回路・魔法織模様パターン（Wave 14）。
export default defineNode({
  type: "pattern.truchet",
  summary:
    "タイルごとのランダム反転で途切れない曲線・電子回路・織模様・迷路を描くプロシージャルパターン。phase を動かすと線に沿って光パルスが走り、SF 魔法陣・サイバー背景・結界テクスチャを 1 ノードで作れる",
  inputs: {},
  params: {
    mode: p.enum({
      default: "arc",
      options: ["arc", "circuit", "weave", "diagonal"],
      doc: "模様の種類。arc は曲線織、circuit は電子回路、weave は交差織り、diagonal は迷路",
    }),
    cells: p.number({ default: 6, hardMin: 1, hardMax: 32, min: 2, max: 16, doc: "格子の細かさ。短辺あたりのタイル数" }),
    thickness: p.number({ default: 0.14, hardMin: 0.01, hardMax: 0.45, min: 0.04, max: 0.3, doc: "線の太さ。タイル幅に対する割合" }),
    pulse: p.number({ default: 0.35, hardMin: 0, hardMax: 1, doc: "パルスの強さ。線を走る光の波を強調する" }),
    phase: p.number({ default: 0, min: -4, max: 4, doc: "波の位相。動かすと線に沿って光が流れる" }),
    softness: p.number({ default: 0.02, hardMin: 0, hardMax: 0.2, min: 0, max: 0.08, doc: "縁のぼかし。0 で硬い線" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えるとタイルの向きが変わる" }),
  },
  example: { mode: "circuit", cells: 6, thickness: 0.12, pulse: 0.5, phase: "t", softness: 0.02, seed: 3 },
  fragment: /* glsl */ `
float tr_segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

vec4 node(vec2 uv) {
  vec2 g = fx_unit(uv) * u_cells;
  vec2 cid = floor(g);
  vec2 f = fract(g);
  uint baseSeed = fx_hash(uint(u_seed) + 0x9e3779b9u);
  uint h = fx_hash3(ivec3(int(cid.x), int(cid.y), 0), baseSeed);
  bool flip = (h & 1u) == 1u;
  float checker = mod(cid.x + cid.y, 2.0) * 2.0 - 1.0;

  vec2 q = flip ? vec2(1.0 - f.x, f.y) : f;
  float halfW = u_thickness * 0.5;
  float dist = 1.0;
  float pathCoord = 0.0;
  float shade = 1.0;

  if (u_mode == MODE_ARC) {
    float d1 = abs(length(q) - 0.5);
    float d2 = abs(length(q - vec2(1.0)) - 0.5);
    if (d1 < d2) {
      dist = d1;
      pathCoord = atan(q.y, q.x) / (0.5 * FX_PI);
    } else {
      dist = d2;
      vec2 r = vec2(1.0) - q;
      pathCoord = atan(r.y, r.x) / (0.5 * FX_PI);
    }
  } else if (u_mode == MODE_CIRCUIT) {
    // 45° 面取り配線＋ビア（円形パッド）
    float d1 = min(tr_segDist(q, vec2(0.0, 0.5), vec2(0.25, 0.5)),
               min(tr_segDist(q, vec2(0.25, 0.5), vec2(0.5, 0.25)),
                   tr_segDist(q, vec2(0.5, 0.25), vec2(0.5, 0.0))));
    float d2 = min(tr_segDist(q, vec2(1.0, 0.5), vec2(0.75, 0.5)),
               min(tr_segDist(q, vec2(0.75, 0.5), vec2(0.5, 0.75)),
                   tr_segDist(q, vec2(0.5, 0.75), vec2(0.5, 1.0))));
    float pad = min(length(q - vec2(0.25, 0.5)), length(q - vec2(0.75, 0.5))) - halfW * 1.1;
    dist = min(min(d1, d2), max(pad, 0.0));
    pathCoord = d1 < d2 ? (q.x + (0.5 - q.y)) : ((1.0 - q.x) + (q.y - 0.5));
  } else if (u_mode == MODE_WEAVE) {
    // 水平・垂直バンドが交互に上下へ潜り込む織り模様
    float dh = abs(f.y - 0.5);
    float dv = abs(f.x - 0.5);
    bool horizOver = (checker > 0.0) != flip;
    if (horizOver) {
      float underMask = smoothstep(halfW * 0.7, halfW * 1.45, dh);
      dist = min(dh, dv);
      if (dv < dh) shade = mix(0.35, 1.0, underMask);
      pathCoord = dh < dv ? f.x : f.y;
    } else {
      float underMask = smoothstep(halfW * 0.7, halfW * 1.45, dv);
      dist = min(dh, dv);
      if (dh < dv) shade = mix(0.35, 1.0, underMask);
      pathCoord = dv < dh ? f.y : f.x;
    }
  } else {
    // diagonal 迷路
    float d1 = tr_segDist(q, vec2(0.0, 0.5), vec2(0.5, 0.0));
    float d2 = tr_segDist(q, vec2(0.5, 1.0), vec2(1.0, 0.5));
    dist = min(d1, d2);
    pathCoord = d1 < d2 ? (q.x + (0.5 - q.y)) : (q.x - 0.5 + (1.0 - q.y));
  }

  float aa = max(u_softness, 1.25 * u_cells / fx_shortSide());
  float alpha = fx_edge(halfW - dist, aa);
  float wave = 0.5 + 0.5 * sin((pathCoord * checker * 2.0 + (cid.x + cid.y) * 0.5 - u_phase * 2.0) * FX_PI);
  float lum = shade * mix(1.0, 0.45 + 0.55 * wave, u_pulse);
  float outA = clamp(alpha * lum, 0.0, 1.0);
  return vec4(outA);
}
`,
});
