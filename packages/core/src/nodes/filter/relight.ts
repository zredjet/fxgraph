import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

// 2D 動的ポイントライト＆スペキュラ照射フィルタ（Wave 16）。
const RELIGHT = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_normalTex;
uniform bool u_hasNormal;
uniform vec2 u_lightPos;
uniform float u_lightZ;
uniform vec4 u_lightColor;
uniform float u_intensity;
uniform float u_radius;
uniform float u_specular;
uniform float u_shininess;
uniform float u_ambient;
uniform float u_rim;
uniform float u_smoothPx;

float relight_h(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return texture(u_normalTex, uv).a;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  if (src.a <= 1e-5) return vec4(0.0);

  vec3 n;
  if (u_hasNormal) {
    vec4 nm = texture(u_normalTex, uv);
    vec3 rawN = nm.a > 1e-4 ? (fx_straight(nm) * 2.0 - 1.0) : vec3(0.0, 0.0, 1.0);
    n = normalize(vec3(rawN.xy, max(rawN.z, 0.05)));
  } else {
    vec2 texel = 1.0 / max(u_size, vec2(1.0));
    float dx = (relight_h(uv + vec2(texel.x, 0.0)) - relight_h(uv - vec2(texel.x, 0.0))) * 0.5;
    float dy = (relight_h(uv + vec2(0.0, texel.y)) - relight_h(uv - vec2(0.0, texel.y))) * 0.5;
    float gain = max(u_smoothPx, 0.5) * 3.0;
    // OpenGL 標準（+X 右、+Y 上、+Z 手前）。filter.normalMap と同じ向き。
    n = normalize(vec3(-dx * gain, dy * gain, 1.0));
  }

  vec2 diffUv = fx_unit(u_lightPos) - fx_unit(uv);
  vec3 lVec = vec3(diffUv.x, -diffUv.y, max(u_lightZ, 0.02));
  float dist = length(lVec);
  vec3 lDir = lVec / max(dist, 1e-5);
  float atten = 1.0 / (1.0 + pow(dist / max(u_radius, 0.05), 2.0));

  float ndl = max(dot(n, lDir), 0.0);
  vec3 viewDir = vec3(0.0, 0.0, 1.0);
  vec3 halfVec = normalize(lDir + viewDir);
  float spec = pow(max(dot(n, halfVec), 0.0), max(u_shininess, 1.0)) * u_specular;
  float rimFactor = pow(clamp(1.0 - max(n.z, 0.0), 0.0, 1.0), 1.8) * (0.35 + 0.65 * ndl) * u_rim;

  vec3 baseCol = fx_straight(src);
  vec3 lightCol = fx_straight(u_lightColor) * u_lightColor.a;
  vec3 lit = baseCol * (vec3(u_ambient) + lightCol * (ndl * u_intensity * atten));
  lit += lightCol * ((spec + rimFactor) * u_intensity * atten);
  return vec4(lit * src.a, src.a);
}
`;

export default defineNode({
  type: "filter.relight",
  summary:
    "法線マップ（任意）または輪郭の丸みから、移動する 2D ポイントライトの拡散光・鏡面ハイライト・リム光を実出力に焼き込む。filter.normalMap と組み合わせた立体エフェクトやキャラ演出に使う",
  inputs: {
    in: { doc: "元の画像。輪郭（アルファ）は元のまま保つ" },
    normal: { optional: true, doc: "法線マップ（任意）。省略時は元の画像の輪郭から自動で丸み法線を計算する" },
  },
  params: {
    lightPos: p.vec2({ default: [0.35, 0.3], doc: "光源の位置（UV）。動かすと光が表面を移動する" }),
    lightZ: p.number({ default: 0.35, hardMin: 0.02, hardMax: 2.0, min: 0.08, max: 1.0, doc: "光源の高さ。低いほど斜光になり凹凸とリムが際立つ" }),
    lightColor: p.color({ default: "#fff2d6", doc: "光の色。点光源の拡散光・鏡面反射の色" }),
    intensity: p.number({ default: 1.4, hardMin: 0, hardMax: 6, min: 0.2, max: 3, doc: "光の強さ。点光源全体の明るさ倍率" }),
    radius: p.number({ default: 0.8, hardMin: 0.05, hardMax: 4, min: 0.2, max: 2, doc: "光の届く半径。小さいほどスポットライトのように減衰する" }),
    specular: p.number({ default: 0.45, hardMin: 0, hardMax: 3, min: 0, max: 1.5, doc: "鏡面ハイライト。光沢反射の強さ" }),
    shininess: p.number({ default: 24, hardMin: 2, hardMax: 128, min: 4, max: 64, doc: "光沢の鋭さ。高いほど宝石・金属のような鋭いハイライトになる" }),
    ambient: p.number({ default: 0.28, hardMin: 0, hardMax: 1.5, min: 0, max: 1, doc: "環境光の強さ。光の当たらない暗部のベース明るさ" }),
    rim: p.number({ default: 0.35, hardMin: 0, hardMax: 3, min: 0, max: 1.5, doc: "縁のリム光。シルエット外周に回り込む光の強さ" }),
    smoothPx: p.number({
      default: 4,
      hardMin: 0.5,
      hardMax: 24,
      min: 1,
      max: 12,
      unit: "px",
      doc: "自動法線の丸み（px）。normal 未接続時の輪郭丸め幅",
    }),
  },
  gizmos: [{ kind: "point", param: "lightPos", label: "光源" }],
  example: { lightPos: ["0.5 + 0.3 * cos(TAU * t)", "0.5 + 0.3 * sin(TAU * t)"], lightZ: 0.3, lightColor: "#ffdca8", intensity: 1.6, specular: 0.65, rim: 0.5 },
  render(ctx) {
    const hasNormal = ctx.inputs.normal != null;
    const normalTex = hasNormal ? ctx.inputs.normal! : gaussianBlur(ctx, ctx.inputs.in, ctx.params.smoothPx);
    return ctx.pass(
      RELIGHT,
      {
        u_hasNormal: hasNormal,
        u_lightPos: ctx.params.lightPos,
        u_lightZ: ctx.params.lightZ,
        u_lightColor: ctx.params.lightColor,
        u_intensity: ctx.params.intensity,
        u_radius: ctx.params.radius,
        u_specular: ctx.params.specular,
        u_shininess: ctx.params.shininess,
        u_ambient: ctx.params.ambient,
        u_rim: ctx.params.rim,
        u_smoothPx: ctx.params.smoothPx,
      },
      { u_src: ctx.inputs.in, u_normalTex: normalTex },
    );
  },
});
