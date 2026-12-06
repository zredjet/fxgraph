import { defineNode, p } from "../define";

// HDR トーンマップ／ソフトクリップ（Wave 11）。
// 内部の RGBA16F で 1.0 を超えた発光・加算合成の色を、白飛びさせずに色相と階調を保ったまま 0〜1 へ収める。
export default defineNode({
  type: "color.tonemap",
  summary:
    "1.0 を超える高輝度（HDR）の色を、白飛びさせずに滑らかに 0〜1 へ収める（トーンマップ）。加算合成やブルームを重ねた発光エフェクトの色相と鮮やかさを保つときに使う",
  inputs: {
    in: { doc: "元の画像（加算合成やブルームの後につなぐ）" },
  },
  params: {
    mode: p.enum({
      default: "aces",
      options: ["aces", "reinhard", "filmic", "agx"],
      doc: "圧縮カーブの種類。aces は映画的な締まり、reinhard は色相を保った素直な圧縮、filmic は暗部からハイライトまで緩やか、agx は高輝度で自然に淡色へ抜ける",
    }),
    exposure: p.number({
      default: 1,
      hardMin: 0.01,
      hardMax: 32,
      min: 0.2,
      max: 4,
      doc: "露出（明るさの倍率）。トーンマップを掛ける前に RGB へ掛ける",
    }),
    saturation: p.number({
      default: 1,
      hardMin: 0,
      hardMax: 2,
      min: 0,
      max: 1.5,
      doc: "トーンマップ後の彩度倍率。高輝度の色を残したいときは 1.1〜1.3 へ上げる",
    }),
  },
  example: { mode: "aces", exposure: 1.2, saturation: 1.1 },
  fragment: /* glsl */ `
vec3 tm_aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 tm_reinhard(vec3 x) {
  float luma = dot(x, vec3(0.2126, 0.7152, 0.0722));
  if (luma <= 1e-6) return vec3(0.0);
  float mapped = luma * (1.0 + luma / 4.0) / (1.0 + luma);
  return clamp(x * (mapped / luma), 0.0, 1.0);
}

vec3 tm_hablePartial(vec3 x) {
  const float A = 0.15;
  const float B = 0.50;
  const float C = 0.10;
  const float D = 0.20;
  const float E = 0.02;
  const float F = 0.30;
  return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
}

vec3 tm_filmic(vec3 x) {
  vec3 curr = tm_hablePartial(x * 2.0);
  vec3 whiteScale = vec3(1.0) / tm_hablePartial(vec3(11.2));
  return clamp(curr * whiteScale, 0.0, 1.0);
}

vec3 tm_agx(vec3 x) {
  // 高輝度で原色が張り付かず自然に淡色へ移る AgX 風の行列クロストーク＋ソフト肩カーブ。
  const mat3 inset = mat3(
    0.842479, 0.042328, 0.042376,
    0.078434, 0.878469, 0.078434,
    0.079224, 0.079166, 0.879143
  );
  const mat3 outset = mat3(
    1.196879, -0.052897, -0.052972,
    -0.098021, 1.151903, -0.098043,
    -0.099030, -0.098961, 1.151074
  );
  vec3 v = max(inset * x, vec3(0.0));
  v = v / (vec3(1.0) + v);
  v = pow(clamp(v, 0.0, 1.0), vec3(0.95));
  return clamp(outset * v, 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  if (src.a <= 1e-5) return vec4(0.0);
  float alpha = clamp(src.a, 0.0, 1.0);
  // sRGB 空間のプリマルチプライド HDR 色をリニア輝度へ変換してからトーンマップし、sRGB へ戻す。
  // これにより通常輝度（0〜1）の彩度と明るさを濁らせず、1.0 超の加算・ブルームだけ滑らかに圧縮する。
  vec3 srgb = max(src.rgb / alpha, vec3(0.0));
  vec3 rgb = pow(srgb, vec3(2.2)) * u_exposure;
  vec3 mapped;
  if (u_mode == MODE_REINHARD) mapped = tm_reinhard(rgb);
  else if (u_mode == MODE_FILMIC) mapped = tm_filmic(rgb);
  else if (u_mode == MODE_AGX) mapped = tm_agx(rgb);
  else mapped = tm_aces(rgb);
  mapped = pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2));
  if (u_saturation != 1.0) {
    float luma = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
    mapped = clamp(mix(vec3(luma), mapped, u_saturation), 0.0, 1.0);
  }
  return vec4(mapped * alpha, alpha);
}
`,
});
