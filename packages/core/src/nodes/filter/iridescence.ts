import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

// 薄膜干渉・シャボン玉／プリズム虹光沢フィルタ（Wave 17）。
const IRIDESCENCE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_normalTex;
uniform bool u_hasNormal;
uniform float u_strength;
uniform float u_thickness;
uniform float u_shift;
uniform float u_fresnel;
uniform float u_saturation;
uniform int u_mode;
uniform float u_smoothPx;

float irid_h(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return texture(u_normalTex, uv).a;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  if (src.a <= 1e-5 || u_strength <= 0.0) return src;

  vec3 n;
  if (u_hasNormal) {
    vec4 nm = texture(u_normalTex, uv);
    vec3 rawN = nm.a > 1e-4 ? (fx_straight(nm) * 2.0 - 1.0) : vec3(0.0, 0.0, 1.0);
    n = normalize(vec3(rawN.xy, max(rawN.z, 0.05)));
  } else {
    vec2 texel = 1.0 / max(u_size, vec2(1.0));
    float dx = (irid_h(uv + vec2(texel.x, 0.0)) - irid_h(uv - vec2(texel.x, 0.0))) * 0.5;
    float dy = (irid_h(uv + vec2(0.0, texel.y)) - irid_h(uv - vec2(0.0, texel.y))) * 0.5;
    float gain = max(u_smoothPx, 0.5) * 3.4;
    n = normalize(vec3(-dx * gain, dy * gain, 1.0));
  }

  float ndv = clamp(n.z, 0.0, 1.0);
  float rim = pow(clamp(1.0 - ndv, 0.0, 1.0), max(u_fresnel, 0.1));
  // 薄膜干渉の光路差（厚み×角度＋位相シフト＋緩やかな表面方向変化）。u_shift 0->1 で完全ループ。
  float opd = u_thickness * (1.0 - ndv) + 0.18 * (n.x - n.y) + u_shift;
  vec3 spec = 0.5 + 0.5 * cos(6.28318530718 * (opd + vec3(0.0, 0.33333, 0.66667)));
  float specLuma = dot(spec, vec3(0.2126, 0.7152, 0.0722));
  spec = clamp(mix(vec3(specLuma), spec, u_saturation), 0.0, 1.0);

  vec3 base = fx_straight(src);
  float w = clamp((0.22 + 0.78 * rim) * u_strength, 0.0, 2.0);
  vec3 outCol;
  if (u_mode == 1) {
    // add: プリズム発光を加算
    outCol = base + spec * w;
  } else if (u_mode == 2) {
    // replace: 下地の明度を保ちつつ玉虫色へ置換
    float bLuma = max(0.15, dot(base, vec3(0.2126, 0.7152, 0.0722)));
    outCol = mix(base, spec * (0.45 + 0.75 * bLuma), clamp(w, 0.0, 1.0));
  } else {
    // overlay: 下地へ立体的に馴染ませる
    vec3 ov = mix(2.0 * base * spec, 1.0 - 2.0 * (1.0 - clamp(base, 0.0, 1.0)) * (1.0 - spec), step(0.5, base));
    outCol = mix(base, ov, clamp(w, 0.0, 1.0)) + spec * (rim * u_strength * 0.28);
  }
  return vec4(outCol * src.a, src.a);
}
`;

export default defineNode({
  type: "filter.iridescence",
  summary:
    "法線マップ（任意）または輪郭の丸みから薄膜干渉スペクトルを計算し、シャボン玉・結界バリア・プリズム結晶・真珠のような虹色光沢を焼き込む。shift を 0→1（t）で動かすと虹色が継ぎ目なく循環する",
  inputs: {
    in: { doc: "元の画像。輪郭は元のまま保つ" },
    normal: { optional: true, doc: "法線マップ（任意）。省略時は輪郭の丸みから自動計算する" },
  },
  params: {
    strength: p.number({ default: 0.75, hardMin: 0, hardMax: 2, min: 0, max: 1.5, doc: "虹光の強さ。0 で元のまま、1 で鮮やかな玉虫色" }),
    thickness: p.number({ default: 1.6, hardMin: 0.2, hardMax: 8, min: 0.5, max: 4, doc: "薄膜の厚み。高いほど虹の帯が細かく何重にも現れる" }),
    shift: p.number({ default: 0, min: 0, max: 4, doc: "色相の位相。0 から 1（整数）で虹色が滑らかにループする" }),
    fresnel: p.number({ default: 1.6, hardMin: 0.2, hardMax: 6, min: 0.5, max: 4, doc: "縁の強調。高いほどシルエット外周ほど強く虹色に光る" }),
    saturation: p.number({ default: 1.1, hardMin: 0, hardMax: 2, min: 0.3, max: 1.6, doc: "虹の彩度。下げると真珠のような淡い光沢になる" }),
    mode: p.enum({ default: "overlay", options: ["overlay", "add", "replace"], doc: "合成方法。overlay は下地と馴染み、add は発光、replace は玉虫色へ置換" }),
    smoothPx: p.number({ default: 4, hardMin: 0.5, hardMax: 24, min: 1, max: 12, unit: "px", doc: "自動法線の丸み（px）。normal 未接続時の丸め幅" }),
  },
  example: { strength: 0.85, thickness: 2.0, shift: "t", fresnel: 1.5, mode: "overlay" },
  render(ctx) {
    const hasNormal = ctx.inputs.normal != null;
    const normalTex = hasNormal ? ctx.inputs.normal! : gaussianBlur(ctx, ctx.inputs.in, ctx.params.smoothPx);
    return ctx.pass(
      IRIDESCENCE,
      {
        u_hasNormal: hasNormal,
        u_strength: ctx.params.strength,
        u_thickness: ctx.params.thickness,
        u_shift: ctx.params.shift,
        u_fresnel: ctx.params.fresnel,
        u_saturation: ctx.params.saturation,
        u_mode: ctx.params.mode,
        u_smoothPx: ctx.params.smoothPx,
      },
      { u_src: ctx.inputs.in, u_normalTex: normalTex },
    );
  },
});
