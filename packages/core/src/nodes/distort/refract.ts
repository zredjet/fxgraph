import { defineNode, p } from "../define";

// 法線マップ連動の屈折＋色収差＋フレネル光沢（Wave 12）。
// filter.normalMap の出力を normal につなぐだけで、水滴・氷塊・クリスタル・衝撃波バリアの空気歪みを作れる。
export default defineNode({
  type: "distort.refract",
  summary:
    "法線マップ（filter.normalMap 等）に従って背景や元画像を屈折させ、色収差と縁のフレネル光沢を加える。氷塊、水滴、クリスタル、魔法バリア、熱波の空気歪みに使う",
  inputs: {
    in: { doc: "屈折させる画像。背景や模様、スプライトなど" },
    normal: { doc: "法線マップ画像。filter.normalMap の出力をつなぐ" },
  },
  params: {
    strength: p.number({ default: 0.08, hardMin: -1, hardMax: 1, min: -0.3, max: 0.3, doc: "屈折の強さ。短辺を 1.0 とする最大ずれ幅" }),
    dispersion: p.number({ default: 0.15, hardMin: 0, hardMax: 1, min: 0, max: 0.5, doc: "RGB の色収差量。上げるとクリスタル風の虹色の縁が出る" }),
    fresnel: p.number({ default: 0.45, hardMin: 0, hardMax: 3, min: 0, max: 1.5, doc: "縁の光沢の強さ。法線が横を向く輪郭ほど明るく光る" }),
    fresnelColor: p.color({ default: "#d8f6ff", doc: "光沢の色。氷なら水色、バリアなら白や青にする" }),
    fresnelPower: p.number({ default: 2.5, hardMin: 0.5, hardMax: 12, min: 1, max: 6, doc: "光沢の鋭さ。大きいほど輪郭の細い縁だけが光る" }),
    maskByNormal: p.bool({ default: true, doc: "法線の形だけ残す。オフにすると法線の外も元画像をそのまま残す（熱波・空間歪み向け）" }),
  },
  example: { strength: 0.09, dispersion: 0.2, fresnel: 0.55, fresnelColor: "#ccf4ff", fresnelPower: 2.5, maskByNormal: true },
  fragment: /* glsl */ `
vec4 refract_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 node(vec2 uv) {
  vec4 nSample = texture(u_normal, uv);
  float nAlpha = clamp(nSample.a, 0.0, 1.0);
  if (nAlpha <= 1e-5) {
    return u_maskByNormal ? vec4(0.0) : texture(u_in, uv);
  }
  vec3 nRaw = fx_straight(nSample);
  vec3 n = normalize(vec3(nRaw.x * 2.0 - 1.0, nRaw.y * 2.0 - 1.0, max(nRaw.z * 2.0 - 1.0, 0.05)));
  vec2 baseOff = fx_unitToUv(vec2(n.x, -n.y) * u_strength * nAlpha);

  vec4 refracted;
  if (u_dispersion > 0.0) {
    vec4 rS = refract_sample(uv + baseOff * (1.0 + u_dispersion));
    vec4 gS = refract_sample(uv + baseOff);
    vec4 bS = refract_sample(uv + baseOff * (1.0 - u_dispersion));
    float a = clamp((rS.a + gS.a + bS.a) / 3.0, 0.0, 1.0);
    refracted = vec4(rS.r, gS.g, bS.b, a);
  } else {
    refracted = refract_sample(uv + baseOff);
  }

  float fres = pow(1.0 - clamp(n.z, 0.0, 1.0), u_fresnelPower) * u_fresnel * nAlpha;
  vec3 fresRgb = u_fresnelColor.rgb * fres;
  float fresA = clamp(u_fresnelColor.a * fres, 0.0, 1.0);

  vec4 outCol;
  if (u_maskByNormal) {
    vec4 masked = refracted * nAlpha;
    float outA = clamp(masked.a + fresA * (1.0 - masked.a), 0.0, 1.0);
    outCol = vec4(masked.rgb + fresRgb, outA);
  } else {
    float outA = clamp(refracted.a + fresA * (1.0 - refracted.a), 0.0, 1.0);
    outCol = vec4(refracted.rgb + fresRgb, outA);
  }
  return outCol;
}
`,
});
