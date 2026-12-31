import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

// アルファ輪郭から立体的なベベル・金属エンボスと光沢ハイライトを付ける（Wave 12）。
const BEVEL_PASS = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_height;
uniform float u_widthPx;
uniform float u_angle;
uniform float u_elevation;
uniform float u_strength;
uniform vec4 u_highlight;
uniform vec4 u_shadow;
uniform float u_specular;
uniform float u_shininess;

float bevel_h(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return texture(u_height, uv).a;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  float alpha = clamp(src.a, 0.0, 1.0);
  if (alpha <= 1e-5) return vec4(0.0);

  vec2 texel = 1.0 / max(u_size, vec2(1.0));
  float dx = (bevel_h(uv + vec2(texel.x, 0.0)) - bevel_h(uv - vec2(texel.x, 0.0))) * 0.5;
  float dy = (bevel_h(uv + vec2(0.0, texel.y)) - bevel_h(uv - vec2(0.0, texel.y))) * 0.5;
  float gain = u_widthPx * 3.0 * u_strength;
  vec3 n = normalize(vec3(-dx * gain, -dy * gain, 1.0));

  float az = radians(u_angle);
  float el = radians(u_elevation);
  vec3 lDir = normalize(vec3(cos(az) * cos(el), sin(az) * cos(el), sin(el)));
  vec3 vDir = vec3(0.0, 0.0, 1.0);
  vec3 hDir = normalize(lDir + vDir);

  // 平坦面（z=1）での基準拡散光を差し引き、縁の傾きだけに明暗を乗せる。
  float ndl = dot(n, lDir);
  float flatNdl = lDir.z;
  float relief = (ndl - flatNdl) * u_strength;

  vec3 base = fx_straight(src);
  vec3 hiCol = fx_straight(u_highlight);
  vec3 shCol = fx_straight(u_shadow);
  if (relief > 0.0) {
    base = mix(base, hiCol, clamp(relief * u_highlight.a, 0.0, 1.0));
  } else {
    base = mix(base, shCol, clamp(-relief * u_shadow.a, 0.0, 1.0));
  }

  // ベベル斜面にのみ Blinn-Phong スペキュラ光沢を追加する。
  float slope = clamp(1.0 - n.z, 0.0, 1.0);
  float spec = pow(max(dot(n, hDir), 0.0), u_shininess) * u_specular * smoothstep(0.01, 0.2, slope);
  vec3 finalRgb = base + hiCol * spec;
  return vec4(finalRgb * alpha, alpha);
}
`;

export default defineNode({
  type: "filter.bevel",
  summary:
    "画像の輪郭に立体的なベベル（面取り）の明暗とスペキュラ光沢を付ける。宝石、クリスタル、魔法陣、金属刃、UI アイコンの質感演出に使う",
  inputs: {
    in: { doc: "元の画像。アルファの輪郭に沿って立体ベベルを付ける" },
  },
  params: {
    widthPx: p.number({ default: 4, hardMin: 0.5, hardMax: 32, min: 1, max: 14, unit: "px", doc: "ベベルの幅。大きいほど丸みのある立体になる" }),
    angle: p.number({ default: -135, unit: "deg", doc: "光源の角度。−135 度で左上から光が当たる" }),
    elevation: p.number({ default: 45, hardMin: 5, hardMax: 85, unit: "deg", doc: "光源の高さ。低いほど縁の陰影が強調される" }),
    strength: p.number({ default: 1.2, hardMin: 0, hardMax: 5, min: 0.2, max: 3, doc: "立体の強さ。大きいほどハイライトと影がくっきりする" }),
    highlight: p.color({ default: "#ffffff", doc: "ハイライト色。光が当たる縁に乗る色" }),
    shadow: p.color({ default: "#0b1224", doc: "シャドウ色。影になる縁に乗る色" }),
    specular: p.number({ default: 0.65, hardMin: 0, hardMax: 4, min: 0, max: 2, doc: "光沢の強さ。金属や宝石らしい鋭い反射を加える" }),
    shininess: p.number({ default: 24, hardMin: 2, hardMax: 128, min: 6, max: 64, doc: "光沢の鋭さ。大きいほど反射が細く鋭くなる" }),
  },
  example: { widthPx: 4, angle: -135, elevation: 42, strength: 1.4, specular: 0.8, shininess: 28 },
  render(ctx) {
    const { widthPx, angle, elevation, strength, highlight, shadow, specular, shininess } = ctx.params;
    const height = gaussianBlur(ctx, ctx.inputs.in, widthPx);
    return ctx.pass(
      BEVEL_PASS,
      {
        u_widthPx: widthPx,
        u_angle: angle,
        u_elevation: elevation,
        u_strength: strength,
        u_highlight: highlight,
        u_shadow: shadow,
        u_specular: specular,
        u_shininess: shininess,
      },
      { u_src: ctx.inputs.in, u_height: height },
    );
  },
});
