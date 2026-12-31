import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.pinch",
  summary:
    "画像を、中心のまわりでレンズのように膨らませたり吸い込んだりする。衝撃波の空気屈折、ブラックホールの吸い込み、はじける瞬間の膨張インパクトなどに使う",
  inputs: {
    in: { doc: "ゆがませる画像" },
  },
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "ゆがみの中心（UV）" }),
    radius: p.number({ default: 0.45, hardMin: 0.001, min: 0.05, max: 1, doc: "ゆがみが適用される半径（短辺を 1.0 とする長さ）。これより外は変わらない" }),
    strength: p.number({
      default: 0.5,
      hardMin: -1,
      hardMax: 1,
      doc: "膨張と収縮の強さ。正で外へ膨らむ（衝撃波のレンズ、拡大）、負で中心へ吸い込む（ブラックホール、収縮）",
    }),
    falloff: p.number({ default: 1.5, hardMin: 0.1, min: 0.5, max: 4, doc: "外周へ向けた弱まり方。大きいほど中心付近だけが強くゆがむ" }),
  },
  example: { radius: 0.45, strength: { from: 0, to: 0.8, ease: "outCubic" }, falloff: 1.5 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
// 0〜1 上で常に狭義単調増加な膨張写像（折り返しや境界の段差が出ない）。
float pinch_bulge(float x, float a, float f) {
  return x * exp(-a * pow(max(1.0 - x, 0.0), f));
}

vec4 node(vec2 uv) {
  vec2 center = fx_unit(u_center);
  vec2 p = fx_unit(uv) - center;
  float r = length(p);
  if (r >= u_radius || r <= 1e-6 || u_strength == 0.0) return texture(u_in, uv);
  float rn = r / u_radius;
  float a = 1.5 * abs(u_strength);
  float rnSrc;
  if (u_strength > 0.0) {
    rnSrc = pinch_bulge(rn, a, u_falloff);
  } else {
    // 収縮は膨張の厳密な逆写像を二分探索で求める。
    float lo = rn;
    float hi = 1.0;
    for (int i = 0; i < 12; i++) {
      float mid = 0.5 * (lo + hi);
      if (pinch_bulge(mid, a, u_falloff) < rn) lo = mid;
      else hi = mid;
    }
    rnSrc = 0.5 * (lo + hi);
  }
  vec2 src = fx_unitToUv(p * (rnSrc / rn) + center);
  if (src.x < 0.0 || src.y < 0.0 || src.x > 1.0 || src.y > 1.0) return vec4(0.0);
  return texture(u_in, src);
}
`,
});
