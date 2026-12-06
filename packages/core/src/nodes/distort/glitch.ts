import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.glitch",
  summary: "画像を横方向の帯ごとにずらし、色ずれと走査線を加える（デジタルグリッチ）。ヒットストップ、サイバー攻撃、状態異常やノイズ演出に使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    amount: p.number({
      default: 0.06,
      hardMin: 0,
      hardMax: 0.5,
      min: 0,
      max: 0.25,
      doc: "ずれの強さ（横方向の最大シフト量）",
    }),
    slices: p.int({
      default: 12,
      hardMin: 2,
      hardMax: 64,
      doc: "帯の分割数（縦方向を何段に分けてずらすか）",
    }),
    density: p.number({
      default: 0.4,
      hardMin: 0,
      hardMax: 1,
      doc: "発生する割合（ずれが起きる帯の多さ）",
    }),
    rgbSplitPx: p.number({
      default: 2,
      hardMin: 0,
      hardMax: 16,
      min: 0,
      max: 8,
      unit: "px",
      doc: "色ずれの幅（px。グリッチした帯の赤青ずれ）",
    }),
    scanlines: p.number({
      default: 0.15,
      hardMin: 0,
      hardMax: 1,
      doc: "走査線の濃さ（横縞の暗さ）",
    }),
    speed: p.number({
      default: 8,
      hardMin: 0,
      hardMax: 32,
      doc: "切り替わる速さ（全体の中で何回パターンが変わるか）",
    }),
    seed: p.int({
      default: 1,
      hardMin: 0,
      hardMax: 9999,
      doc: "乱数の種",
    }),
  },
  example: { amount: 0.08, slices: 14, density: 0.45, rgbSplitPx: 3, scanlines: 0.2, speed: 8, seed: 3 },
  fragment: /* glsl */ `
vec4 glitch_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 node(vec2 uv) {
  uint slice = uint(clamp(floor(uv.y * float(u_slices)), 0.0, float(u_slices - 1)));
  uint stepIdx = u_speed > 0.0 ? uint(floor(u_t * u_speed)) : 0u;
  uint key = slice * 374761393u + stepIdx * 668265263u + uint(u_seed) * 2147483647u;

  float trigger = fx_hashToFloat(fx_hash(key));
  float shift = 0.0;
  float splitPx = 0.0;
  if (trigger < u_density && u_amount > 0.0) {
    float dir = fx_hashToFloat(fx_hash(key + 17u)) * 2.0 - 1.0;
    float mag = 0.35 + 0.65 * fx_hashToFloat(fx_hash(key + 53u));
    shift = dir * mag * u_amount;
    splitPx = u_rgbSplitPx * (dir >= 0.0 ? 1.0 : -1.0);
  }

  vec2 baseUv = vec2(uv.x + shift, uv.y);
  vec4 outColor;
  if (abs(splitPx) > 1e-4) {
    float du = splitPx / u_size.x;
    vec4 rS = glitch_sample(baseUv + vec2(du, 0.0));
    vec4 gS = glitch_sample(baseUv);
    vec4 bS = glitch_sample(baseUv - vec2(du, 0.0));
    float a = max(max(rS.a, gS.a), bS.a);
    outColor = vec4(rS.r, gS.g, bS.b, a);
  } else {
    outColor = glitch_sample(baseUv);
  }

  if (u_scanlines > 0.0 && outColor.a > 1e-5) {
    float row = mod(floor(uv.y * u_size.y), 2.0);
    float dim = 1.0 - row * clamp(u_scanlines, 0.0, 1.0);
    outColor.rgb *= dim;
  }
  return outColor;
}
`,
});
