import { defineNode, p } from "../define";

// 高輝度クロス閃光・ダイアモンドスターグレア（Wave 19）。
// 輝度しきい値を超えた光点から 2/4/6/8 本の鋭い星形ストリークを単一パスで放射生成する。
// 単一パス fragment ノードのため compile-shader でもそのまま動作する。

export default defineNode({
  type: "filter.glint",
  summary: "高輝度ピクセルから鋭い 4〜8 本のクロス閃光（スターフィルタ）を発生させる。宝石・クリティカル・魔法の輝きに使う",
  inputs: {
    in: { doc: "閃光を足す画像" },
  },
  params: {
    threshold: p.number({
      default: 0.65,
      min: 0.1,
      max: 1.5,
      hardMin: 0,
      hardMax: 3,
      animatable: true,
      doc: "発火のしきい値。この明るさを超えた点だけから閃光が出る",
    }),
    intensity: p.number({
      default: 1.4,
      min: 0,
      max: 3.5,
      hardMin: 0,
      hardMax: 8,
      animatable: true,
      doc: "閃光の強さ。光条の明るさの倍率",
    }),
    lengthPx: p.number({
      default: 22,
      min: 4,
      max: 64,
      hardMin: 1,
      hardMax: 128,
      animatable: true,
      unit: "px",
      doc: "光条の長さ（px）。星形に伸びる最大のリーチ",
    }),
    spikes: p.int({
      default: 4,
      min: 2,
      max: 8,
      hardMin: 2,
      hardMax: 8,
      doc: "光条の本数。4 で十字星、6 で六芒閃光、8 で八方スターになる",
    }),
    angle: p.number({
      default: 0,
      min: -180,
      max: 180,
      animatable: true,
      unit: "deg",
      doc: "光条の傾き。基準角度（度）。45 で斜めクロスになる",
    }),
    falloff: p.number({
      default: 2.2,
      min: 0.8,
      max: 4.5,
      hardMin: 0.5,
      hardMax: 6,
      animatable: true,
      doc: "先端の鋭さ。大きいほど芯が強く先がすっと細く消える",
    }),
    chromatic: p.number({
      default: 0.2,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: true,
      doc: "虹にじみの強さ。光条に沿ってわずかに RGB を分光する",
    }),
    tint: p.color({
      default: "#ffffff",
      animatable: true,
      doc: "光条の色。白なら元画像の色を保ち、色指定で染められる",
    }),
    only: p.bool({
      default: false,
      doc: "閃光だけ出力。元画像を省き、加算や emissive チャンネル用に光条だけ取り出す",
    }),
  },
  example: { threshold: 0.6, intensity: 1.6, lengthPx: 24, spikes: 6, angle: 15, chromatic: 0.25 },
  fragment: /* glsl */ `
vec3 fxglint_bright(vec2 p, float thr) {
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) return vec3(0.0);
  vec4 s = texture(u_in, p);
  float l = fx_scalar(s);
  float ex = max(0.0, l - thr) / max(1.0 - min(thr, 0.92), 0.12);
  return s.rgb * ex;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  int axes = max(1, (u_spikes + 1) / 2);
  vec2 texel = 1.0 / u_size;
  float reach = max(u_lengthPx, 1.0);
  float baseRad = radians(u_angle);
  float stepRad = FX_PI / float(axes);

  vec3 accum = vec3(0.0);
  const int TAPS = 12;
  float weightNorm = 0.0;

  for (int a = 0; a < 4; a++) {
    if (a >= axes) break;
    float ang = baseRad + float(a) * stepRad;
    vec2 dir = vec2(cos(ang), sin(ang)) * texel;
    for (int i = 1; i <= TAPS; i++) {
      float frac = float(i) / float(TAPS);
      float distPx = frac * reach;
      float w = pow(1.0 - frac * 0.92, u_falloff);
      weightNorm += w * 2.0;

      if (u_chromatic > 0.01) {
        float shift = 1.0 + u_chromatic * 0.22;
        float shiftB = max(0.2, 1.0 - u_chromatic * 0.22);
        vec3 pR = fxglint_bright(uv + dir * (distPx * shift), u_threshold) + fxglint_bright(uv - dir * (distPx * shift), u_threshold);
        vec3 pG = fxglint_bright(uv + dir * distPx, u_threshold) + fxglint_bright(uv - dir * distPx, u_threshold);
        vec3 pB = fxglint_bright(uv + dir * (distPx * shiftB), u_threshold) + fxglint_bright(uv - dir * (distPx * shiftB), u_threshold);
        accum += vec3(pR.r, pG.g, pB.b) * w;
      } else {
        vec3 s = fxglint_bright(uv + dir * distPx, u_threshold) + fxglint_bright(uv - dir * distPx, u_threshold);
        accum += s * w;
      }
    }
  }

  vec3 tintRgb = u_tint.a > 1e-5 ? (u_tint.rgb / u_tint.a) : vec3(1.0);
  vec3 streak = (accum / max(weightNorm * 0.35, 1e-4)) * u_intensity * tintRgb * u_tint.a;
  float streakA = clamp(max(streak.r, max(streak.g, streak.b)), 0.0, 1.0);

  if (u_only) {
    return vec4(streak, streakA);
  }
  // 元の絵へ加算しつつアルファを自然に広げる
  float outA = clamp(src.a + streakA * (1.0 - src.a), 0.0, 1.0);
  return vec4(src.rgb + streak, outA);
}
`,
});
