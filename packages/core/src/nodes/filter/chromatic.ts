import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.chromatic",
  summary:
    "赤・緑・青のチャンネルをわずかにずらす（色収差・RGB ずれ）。衝撃波やヒットの瞬間、斬撃、雷、闇、グリッチ演出にパンチとキレを出す",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({
      default: "radial",
      options: ["radial", "linear"],
      doc: "ずらし方。radial は中心から外側ほど強くずれる（衝撃波、爆発、ヒット）、linear は全体を一方向へずらす（斬撃、グリッチ）",
    }),
    amount: p.number({
      default: 0.015,
      hardMin: 0,
      min: 0,
      max: 0.1,
      doc: "ずれの大きさ（短辺を 1.0 とする長さ）。0.01〜0.03 でキレのある色収差、大きくするとグリッチ風になる",
    }),
    angle: p.number({ default: 0, unit: "deg", doc: "ずらす向き（linear のとき）。0 が右、時計回りが正" }),
    center: p.vec2({ default: [0.5, 0.5], doc: "収差の中心（UV。radial のとき）。中心はほとんどずれず、離れるほど強くずれる" }),
  },
  example: { mode: "radial", amount: { from: 0.025, to: 0, ease: "outCubic" } },
  fragment: /* glsl */ `
vec4 chromatic_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 node(vec2 uv) {
  if (u_amount <= 0.0) return texture(u_in, uv);
  vec2 shift;
  if (u_mode == MODE_LINEAR) {
    shift = fx_rotate(vec2(u_amount, 0.0), u_angle);
  } else {
    // 中心から半径 0.5 の位置で u_amount 分ずれる。
    shift = (fx_unit(uv) - fx_unit(u_center)) * (u_amount * 2.0);
  }
  vec2 delta = fx_unitToUv(shift);
  vec4 r = chromatic_sample(uv - delta);
  vec4 g = texture(u_in, uv);
  vec4 b = chromatic_sample(uv + delta);
  return vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
}
`,
});
