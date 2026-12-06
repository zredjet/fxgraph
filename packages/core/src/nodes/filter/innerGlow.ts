import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

const INVERT_ALPHA = /* glsl */ `
uniform sampler2D u_src;

vec4 node(vec2 uv) {
  float inv = 1.0 - clamp(texture(u_src, uv).a, 0.0, 1.0);
  return vec4(inv);
}
`;

const INNER_COMBINE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_invBlur;
uniform float u_strength;
uniform float u_choke;
uniform vec4 u_color;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  float a = clamp(src.a, 0.0, 1.0);
  if (a <= 1e-5) return vec4(0.0);

  // 外側（透明側）がぼけて内側へ染み込んだ量をリム強度にする。
  float blurInv = clamp(texture(u_invBlur, uv).a, 0.0, 1.0);
  float lo = clamp(u_choke * 0.85, 0.0, 0.9);
  float rim = smoothstep(lo, 1.0, blurInv) * clamp(u_strength, 0.0, 5.0);
  float colA = clamp(u_color.a, 0.0, 1.0);
  vec3 rimColor = fx_straight(u_color);

  if (u_mode == 3) {
    // only: 内側リムのみ出力。
    float outA = clamp(rim * colA, 0.0, 1.0) * a;
    return vec4(rimColor * rim * colA * a, outA);
  }
  if (u_mode == 2) {
    // normal: 元画像の内側へリム色をアルファ合成。
    float mixAmt = clamp(rim * colA, 0.0, 1.0);
    vec3 mixed = mix(fx_straight(src), rimColor, mixAmt);
    return vec4(mixed * a, a);
  }
  if (u_mode == 1) {
    // screen: スクリーン合成で白飛びを抑えながら内側を明るくする。
    vec3 base = clamp(fx_straight(src), 0.0, 1.0);
    vec3 addRgb = clamp(rimColor * rim * colA, 0.0, 1.0);
    vec3 screened = 1.0 - (1.0 - base) * (1.0 - addRgb);
    return vec4(screened * a, a);
  }
  // add: 内側へ光を加算する。
  return vec4(src.rgb + rimColor * rim * colA * a, a);
}
`;

export default defineNode({
  type: "filter.innerGlow",
  summary:
    "図形やスプライトの内側の縁を光らせる（内側グロー・リムライト）。エネルギーバリアの内縁発光、キャラのオーラ纏い、ヒット時のリムフラッシュに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    radiusPx: p.number({
      default: 6,
      hardMin: 0,
      hardMax: 64,
      min: 0,
      max: 24,
      unit: "px",
      doc: "内側の広がり（px。縁から内側へ光が染み込む幅）",
    }),
    strength: p.number({
      default: 1.4,
      hardMin: 0,
      hardMax: 5,
      min: 0,
      max: 3,
      doc: "光の強さ",
    }),
    choke: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 0.95,
      doc: "縁の締まり（上げると光の帯が輪郭際へくっきり締まる）",
    }),
    color: p.color({
      default: "#66d9ff",
      doc: "リムの色",
    }),
    mode: p.enum({
      default: "add",
      options: ["add", "screen", "normal", "only"],
      doc: "重ね方（add は加算、screen は白飛び抑制、normal は塗り重ね、only は内側光のみ）",
    }),
  },
  example: { radiusPx: 7, strength: 1.5, choke: 0.15, color: "#66d9ff", mode: "add" },
  render(ctx) {
    const source = ctx.inputs.in;
    const { radiusPx, strength, choke, color, mode } = ctx.params;
    const inv = ctx.pass(INVERT_ALPHA, {}, { u_src: source });
    const invBlur = radiusPx > 0 ? gaussianBlur(ctx, inv, radiusPx) : inv;
    return ctx.pass(
      INNER_COMBINE,
      { u_strength: strength, u_choke: choke, u_color: color, u_mode: mode },
      { u_src: source, u_invBlur: invBlur },
    );
  },
});
