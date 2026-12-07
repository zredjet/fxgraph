import { defineNode, p } from "../define";
import { gaussianBlur } from "../filter/gaussian";

// 2 枚の距離場・シルエットの滑らかブール合成（Smooth Boolean SDF・Wave 17）。
const SDF_COMBINE = /* glsl */ `
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform sampler2D u_fieldA;
uniform sampler2D u_fieldB;
uniform int u_op;
uniform float u_smoothness;
uniform float u_threshold;
uniform float u_softness;

// Inigo Quilez 多項式 smooth-min（結合距離と補間係数 h を返す）。
vec2 sdf_smin(float a, float b, float k) {
  if (k <= 1e-5) return vec2(min(a, b), a < b ? 0.0 : 1.0);
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  float d = mix(b, a, h) - k * h * (1.0 - h);
  return vec2(d, 1.0 - h);
}

vec4 node(vec2 uv) {
  vec4 rawA = texture(u_a, uv);
  vec4 rawB = texture(u_b, uv);
  float fa = texture(u_fieldA, uv).a;
  float fb = texture(u_fieldB, uv).a;
  // 内部が負・外部が正の符号付き疑似距離場（threshold が 0 等高線）。
  float da = u_threshold - fa;
  float db = u_threshold - fb;

  float k = u_smoothness;
  float d;
  float blendB = 0.0;
  if (u_op == 0) {
    // union（滑らか融合）
    vec2 r = sdf_smin(da, db, k);
    d = r.x;
    blendB = r.y;
  } else if (u_op == 1) {
    // subtract（a から b を滑らかにくり抜く: smax(da, -db) = -smin(-da, db)）
    vec2 r = sdf_smin(-da, db, k);
    d = -r.x;
    blendB = 0.0;
  } else if (u_op == 2) {
    // intersect（重なり領域: smax(da, db) = -smin(-da, -db)）
    vec2 r = sdf_smin(-da, -db, k);
    d = -r.x;
    blendB = r.y;
  } else {
    // xor（排他的結合: union から intersect をくり抜く）
    vec2 u = sdf_smin(da, db, k);
    vec2 i = sdf_smin(-da, -db, k);
    float dUnion = u.x;
    float dInter = -i.x;
    d = -sdf_smin(-dUnion, dInter, k * 0.5).x;
    blendB = u.y;
  }

  float aa = max(u_softness, 1.5 / fx_shortSide());
  float alpha = fx_edge(-d, aa);
  if (alpha <= 1e-5) return vec4(0.0);

  // 両入力の色情報を滑らかに引き継ぐ（白マスク同士なら白のまま）。
  vec3 colA = rawA.a > 1e-4 ? fx_straight(rawA) : (fa > 1e-4 ? fx_straight(texture(u_fieldA, uv)) : vec3(1.0));
  vec3 colB = rawB.a > 1e-4 ? fx_straight(rawB) : (fb > 1e-4 ? fx_straight(texture(u_fieldB, uv)) : vec3(1.0));
  vec3 col = mix(colA, colB, clamp(blendB, 0.0, 1.0));
  return vec4(col * alpha, alpha);
}
`;

export default defineNode({
  type: "composite.sdf",
  summary:
    "2 つの図形や距離場（filter.sdf）を滑らかに融合（union）・くり抜き（subtract）・交差（intersect）・排他結合（xor）する。液体合体・バリア欠損・有機シルエットのモーフィングに使える",
  inputs: {
    a: { doc: "1 枚目の形。アルファを距離場として扱う" },
    b: { doc: "2 枚目の形。a と融合・くり抜きする対象" },
  },
  params: {
    op: p.enum({
      default: "union",
      options: ["union", "subtract", "intersect", "xor"],
      doc: "演算の種類。union は融合、subtract は a から b をくり抜く、intersect は重なり",
    }),
    smoothness: p.number({ default: 0.18, hardMin: 0, hardMax: 0.8, min: 0, max: 0.5, doc: "滑らかさ。大きいほど境界が液体のように丸く繋がる" }),
    threshold: p.number({ default: 0.5, hardMin: 0.05, hardMax: 0.95, min: 0.2, max: 0.8, doc: "境界しきい値。融合後のシルエットを切り出す高さ" }),
    softness: p.number({ default: 0.04, hardMin: 0, hardMax: 0.4, min: 0.005, max: 0.15, doc: "縁のぼかし。再構成した輪郭の柔らかさ" }),
    radiusPx: p.number({ default: 6, hardMin: 0, hardMax: 24, min: 0, max: 14, unit: "px", doc: "距離場の広がり（px）。0 以外で硬い図形同士も滑らかに繋がる" }),
  },
  example: { op: "union", smoothness: 0.22, threshold: 0.48, softness: 0.03, radiusPx: 6 },
  render(ctx) {
    const fieldA = ctx.params.radiusPx > 0 ? gaussianBlur(ctx, ctx.inputs.a, ctx.params.radiusPx) : ctx.inputs.a;
    const fieldB = ctx.params.radiusPx > 0 ? gaussianBlur(ctx, ctx.inputs.b, ctx.params.radiusPx) : ctx.inputs.b;
    return ctx.pass(
      SDF_COMBINE,
      {
        u_op: ctx.params.op,
        u_smoothness: ctx.params.smoothness,
        u_threshold: ctx.params.threshold,
        u_softness: ctx.params.softness,
      },
      { u_a: ctx.inputs.a, u_b: ctx.inputs.b, u_fieldA: fieldA, u_fieldB: fieldB },
    );
  },
});
