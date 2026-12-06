import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.motionBlur",
  summary: "一方向または中心からの放射状に画像をぼかす（方向ブラー・放射ブラー）。斬撃、突進、光条、爆発インパクトのスピード感に使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({
      default: "directional",
      options: ["directional", "radial"],
      doc: "ぼかしの向き。directional は一方向の残像、radial は中心からの放射ブラー",
    }),
    amount: p.number({
      default: 0.06,
      hardMin: 0,
      hardMax: 0.5,
      min: 0,
      max: 0.25,
      doc: "ぼかしの長さ（大きいほど勢いのある残像になる）",
    }),
    angle: p.number({
      default: 0,
      min: -180,
      max: 180,
      unit: "度",
      doc: "流れる向き（度。directional のとき。0 が右、90 が下）",
    }),
    center: p.vec2({
      default: [0.5, 0.5],
      doc: "放射の中心（UV。radial のとき）",
    }),
    samples: p.int({
      default: 12,
      hardMin: 4,
      hardMax: 32,
      doc: "サンプル数（多いほど滑らか）",
    }),
    centered: p.bool({
      default: true,
      doc: "前後両側にぼかす（オフにすると片側へ尾を引く）",
    }),
  },
  example: { mode: "radial", amount: 0.08, center: [0.5, 0.5], samples: 14 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  if (u_amount <= 1e-5) return texture(u_in, uv);
  vec2 delta;
  if (u_mode == MODE_RADIAL) {
    delta = (uv - u_center) * (u_amount * 2.0);
  } else {
    float rad = radians(u_angle);
    delta = fx_unitToUv(vec2(cos(rad), sin(rad)) * u_amount);
  }

  int count = clamp(u_samples, 4, 32);
  float denom = float(max(1, count - 1));
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 32; i++) {
    if (i >= count) break;
    float f = float(i) / denom;
    float offset = u_centered ? (f - 0.5) : -f;
    vec2 p = uv + delta * offset;
    if (p.x >= 0.0 && p.y >= 0.0 && p.x <= 1.0 && p.y <= 1.0) {
      acc += texture(u_in, p);
    }
  }
  return acc / float(count);
}
`,
});
