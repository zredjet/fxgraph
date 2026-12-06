import { defineNode, p } from "../define";

export default defineNode({
  type: "pattern.rays",
  summary:
    "中心から放射状に伸びる光条・サンバースト・集中線を生成する。出力は白で、アルファが明るさ（色は color.ramp で付ける）。会心の一撃、レベルアップ、ガチャ演出、アニメ集中線に使う",
  inputs: {},
  params: {
    center: p.vec2({
      default: [0.5, 0.5],
      doc: "中心の位置（UV）",
    }),
    count: p.int({
      default: 12,
      hardMin: 2,
      hardMax: 64,
      doc: "光条の本数",
    }),
    width: p.number({
      default: 0.35,
      hardMin: 0.02,
      hardMax: 0.98,
      doc: "光条の太さ（1 区画に対する割合）",
    }),
    innerRadius: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      min: 0,
      max: 0.6,
      doc: "内側の空き（上げるとドーナツ状の集中線になる）",
    }),
    outerRadius: p.number({
      default: 0.45,
      hardMin: 0.02,
      hardMax: 1.5,
      min: 0.1,
      max: 0.8,
      doc: "外側の長さ（短辺を 1.0 とする半径）",
    }),
    rotate: p.number({
      default: 0,
      min: -360,
      max: 360,
      unit: "deg",
      doc: "全体の回転角（度。時計回り）",
    }),
    jitter: p.number({
      default: 0.35,
      hardMin: 0,
      hardMax: 1,
      doc: "太さと長さのばらつき（0 で均等なサンバースト）",
    }),
    softness: p.number({
      default: 0.15,
      hardMin: 0,
      hardMax: 1,
      doc: "縁のやわらかさ",
    }),
    seed: p.int({
      default: 1,
      hardMin: 0,
      hardMax: 9999,
      doc: "乱数の種",
    }),
  },
  example: { count: 14, width: 0.32, innerRadius: 0.04, outerRadius: 0.44, jitter: 0.4, softness: 0.15, seed: 3 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "outerRadius", center: "center", label: "外半径" },
  ],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 delta = fx_unit(uv - u_center);
  float r = length(delta);
  if (r > u_outerRadius) return vec4(0.0);

  float angle = atan(delta.y, delta.x) - radians(u_rotate);
  float normA = fract(angle / (2.0 * FX_PI));
  float fCount = float(max(2, u_count));
  float sectorPos = normA * fCount;
  int idx = int(floor(sectorPos)) % max(2, u_count);
  float localA = fract(sectorPos) - 0.5;

  uint key = fx_hash(uint(idx) * 374761393u + uint(u_seed) * 668265263u + 19u);
  float rWidth = 1.0 - u_jitter * 0.6 * fx_hashToFloat(key);
  float rLen = 1.0 - u_jitter * 0.45 * fx_hashToFloat(fx_hash(key + 41u));
  float rShift = (fx_hashToFloat(fx_hash(key + 97u)) - 0.5) * u_jitter * 0.35;

  float halfW = clamp(u_width * rWidth * 0.5, 0.01, 0.48);
  float softA = max(u_softness * halfW, 0.02);
  float angular = 1.0 - smoothstep(halfW - softA, halfW + softA, abs(localA - rShift));

  float maxR = max(u_innerRadius + 0.01, u_outerRadius * rLen);
  float radialOuter = 1.0 - smoothstep(maxR * (1.0 - max(0.08, u_softness * 0.65)), maxR, r);
  float radialInner = u_innerRadius > 1e-4
    ? smoothstep(u_innerRadius * 0.85, u_innerRadius * (1.0 + max(0.05, u_softness * 0.25)), r)
    : 1.0;

  // 中心付近でのモアレを抑える。
  float centerBlend = u_innerRadius <= 1e-4 ? smoothstep(0.0, 0.025, r) : 1.0;
  float v = mix(1.0, angular, centerBlend) * radialOuter * radialInner;
  v = clamp(v, 0.0, 1.0);
  return vec4(v);
}
`,
});
