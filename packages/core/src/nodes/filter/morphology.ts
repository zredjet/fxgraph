import { defineNode, p, type Tex } from "../define";
import { limitRadius } from "./gaussian";

/** 半径の上限（px）。検証を通る最大の値（radiusPx の 16 × canvas.refSize による拡大の最大 2048 倍）。 */
const MAX_RADIUS_PX = 16 * 2048;

// 厳密 1px ステップの膨張・収縮パス（radiusPx <= 16 で従来と 100% バイト互換）。
// radiusPx > 16（canvas.refSize 拡大時）は Minkowski 和の性質により radiusPx / k <= 16 を k 回連鎖し、
// ストライド間引きによる点抜け・ドット飛びを完全に防ぐ。
const MORPH_PASS = /* glsl */ `
uniform sampler2D u_in;
uniform int u_mode;
uniform float u_radiusPx;
uniform int u_shape;

float morph_dist(vec2 d, int shape) {
  if (shape == 1) return max(abs(d.x), abs(d.y));
  if (shape == 2) return abs(d.x) + abs(d.y);
  return length(d);
}

vec4 morph_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 node(vec2 uv) {
  vec4 center = morph_sample(uv);
  if (u_radiusPx <= 0.0) return center;
  vec2 texel = 1.0 / u_size;
  int r = min(16, int(ceil(u_radiusPx)));

  if (u_mode == 1) {
    float minA = clamp(center.a, 0.0, 1.0);
    if (minA <= 1e-5) return vec4(0.0);
    for (int y = -16; y <= 16; y++) {
      if (y < -r || y > r) continue;
      for (int x = -16; x <= 16; x++) {
        if (x < -r || x > r) continue;
        float dist = morph_dist(vec2(float(x), float(y)), u_shape);
        if (dist > u_radiusPx + 0.001) continue;
        float a = clamp(morph_sample(uv + vec2(float(x), float(y)) * texel).a, 0.0, 1.0);
        minA = min(minA, a);
      }
    }
    vec3 rgb = fx_straight(center);
    return vec4(rgb * minA, minA);
  }

  // dilate: 最大アルファの画素を採用し、同点なら最も近い画素の色を保つ（内部の色を崩さない）。
  float bestA = clamp(center.a, 0.0, 1.0);
  float bestDist = 0.0;
  vec4 bestColor = center;
  for (int y = -16; y <= 16; y++) {
    if (y < -r || y > r) continue;
    for (int x = -16; x <= 16; x++) {
      if (x < -r || x > r) continue;
      if (x == 0 && y == 0) continue;
      float dist = morph_dist(vec2(float(x), float(y)), u_shape);
      if (dist > u_radiusPx + 0.001) continue;
      vec4 s = morph_sample(uv + vec2(float(x), float(y)) * texel);
      float a = clamp(s.a, 0.0, 1.0);
      if (a > bestA + 1e-4 || (abs(a - bestA) <= 1e-4 && dist < bestDist)) {
        bestA = a;
        bestDist = dist;
        bestColor = s;
      }
    }
  }
  return bestColor;
}
`;

export default defineNode({
  type: "filter.morphology",
  summary: "画像のシルエットを膨張（太らせる）または収縮（細らせる）する。ドット絵の線幅調整、内側マスク作成、シャープな削れ表現に使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({
      default: "dilate",
      options: ["dilate", "erode"],
      doc: "処理の種類。dilate は膨張（太らせる）、erode は収縮（削って細らせる）",
    }),
    radiusPx: p.number({
      default: 2,
      hardMin: 0,
      hardMax: 16,
      min: 0,
      max: 8,
      unit: "px",
      doc: "半径（px。0 なら元のまま）",
    }),
    shape: p.enum({
      default: "circle",
      options: ["circle", "square", "diamond"],
      doc: "形の計測方法。circle は丸く、square は四角く、diamond はひし形に膨張・収縮する",
    }),
  },
  example: { mode: "erode", radiusPx: 2, shape: "circle" },
  render(ctx) {
    const source = ctx.inputs.in;
    const { mode, radiusPx, shape } = ctx.params;
    if (radiusPx <= 0) return source;
    limitRadius(radiusPx, MAX_RADIUS_PX);
    const passes = radiusPx <= 16 ? 1 : Math.ceil(radiusPx / 16);
    const stepRadius = radiusPx / passes;
    let cur: Tex = source;
    for (let i = 0; i < passes; i++) {
      const next = ctx.pass(
        MORPH_PASS,
        { u_mode: mode, u_radiusPx: stepRadius, u_shape: shape },
        { u_in: cur },
      );
      if (i > 0) ctx.release?.(cur);
      cur = next;
    }
    return cur;
  },
});
