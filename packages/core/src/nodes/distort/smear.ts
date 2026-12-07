import { defineNode, p } from "../define";

// カートゥーン方向性スメア歪み（2D アクションの高速移動・オバケ残像・Wave 16）。
export default defineNode({
  type: "distort.smear",
  summary:
    "進行方向の後ろ側へ、ノイズ擦れ条線を伴って絵を引き伸ばすカートゥーン方向性スメア歪み。高速ダッシュ・剣振り・打撃インパクトの 2D アニメ調スメアフレームを 1 ノードで作れる",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    angle: p.number({ default: 0, unit: "deg", doc: "移動の向き（度）。0 が右へ進む動き（左後方へ尾を引く）" }),
    length: p.number({ default: 0.18, hardMin: 0, hardMax: 0.7, min: 0, max: 0.4, doc: "スメアの長さ。後方へ引き伸ばす距離（短辺比）" }),
    streak: p.number({ default: 0.65, hardMin: 0, hardMax: 1, doc: "擦れの強さ。高いほど尾の縁がアニメ調のギザギザ擦れになる" }),
    density: p.number({ default: 22, hardMin: 3, hardMax: 64, min: 6, max: 40, doc: "擦れの細かさ。後方へ走る擦れ筋の本数" }),
    fade: p.number({ default: 0.65, hardMin: 0, hardMax: 1, doc: "尾の減衰。0 でベタ塗り残像、1 で後方へ向かって滑らかに消える" }),
    samples: p.int({ default: 14, hardMin: 4, hardMax: 24, min: 6, max: 20, doc: "サンプル数。上げるほど滑らかなスメアになる" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると擦れ筋のパターンが変わる" }),
  },
  example: { angle: 0, length: 0.2, streak: 0.7, density: 24, fade: 0.6, samples: 14, seed: 3 },
  fragment: /* glsl */ `
float smear_lineNoise(float x, uint s) {
  float xi = floor(x);
  float xf = fract(x);
  float u = xf * xf * (3.0 - 2.0 * xf);
  float a = fx_hashToFloat(fx_hash(uint(int(xi) + 4096) ^ s));
  float b = fx_hashToFloat(fx_hash(uint(int(xi) + 4097) ^ s));
  return mix(a, b, u);
}

vec4 node(vec2 uv) {
  vec4 head = texture(u_in, uv);
  if (u_length <= 1e-4) return head;

  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 p = fx_unit(uv);
  uint baseSeed = fx_hash(uint(u_seed) + 0x9b05688cu);

  // 進行方向と直交する座標から決定的な擦れ長さを算出する。
  float lane = dot(p, perp) * u_density;
  float n1 = smear_lineNoise(lane, baseSeed);
  float n2 = smear_lineNoise(lane * 2.3 + 17.0, baseSeed + 97u);
  float streakFactor = mix(1.0, 0.22 + 0.78 * clamp(n1 * 0.7 + n2 * 0.3, 0.0, 1.0), u_streak);

  vec4 trail = vec4(0.0);
  int count = max(u_samples, 4);
  float fadeExp = mix(0.25, 2.2, u_fade);
  for (int i = 1; i < 24; i++) {
    if (i >= count) break;
    float k = float(i) / float(count - 1);
    if (k > streakFactor) break;
    // 現在画素が「後方」にあるため、元の絵は進行方向 +dir 側にある。
    vec2 srcUv = fx_unitToUv(p + dir * (u_length * k));
    if (srcUv.x < 0.0 || srcUv.y < 0.0 || srcUv.x > 1.0 || srcUv.y > 1.0) continue;
    vec4 s = texture(u_in, srcUv);
    if (s.a <= 1e-4) continue;
    float tNorm = k / max(streakFactor, 1e-4);
    float w = pow(clamp(1.0 - tNorm, 0.0, 1.0), fadeExp);
    vec4 contrib = s * w;
    // 後ろへ重ねる（先頭に近いサンプルを優先して色濁りを防ぐ）。
    trail = trail + contrib * (1.0 - clamp(trail.a, 0.0, 1.0));
  }
  return head + trail * (1.0 - clamp(head.a, 0.0, 1.0));
}
`,
});
