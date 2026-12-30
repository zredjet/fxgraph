import { defineNode, p } from "../define";

export default defineNode({
  type: "color.channel",
  summary:
    "色チャンネルの抽出・反転や、明るさから透明度への変換（lumaToAlpha）を行う。黒背景の加算素材を透過に変換したり、RGB・アルファからマスクを取り出すのに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({
      default: "lumaToAlpha",
      options: ["lumaToAlpha", "alphaMask", "red", "green", "blue", "luma", "invertColor", "invertAlpha"],
      doc: "変換の種類（lumaToAlpha は明るさを透明度へ、alphaMask/red/green/blue/luma は白黒マスク抽出）",
    }),
    gain: p.number({
      default: 1,
      hardMin: 0,
      hardMax: 8,
      min: 0,
      max: 4,
      doc: "強さの倍率",
    }),
    gamma: p.number({
      default: 1,
      hardMin: 0.1,
      hardMax: 4,
      min: 0.25,
      max: 3,
      doc: "階調のカーブ（1 でそのまま、小さいほど明るく・濃い）",
    }),
    unmultiply: p.bool({
      default: true,
      doc: "黒背景の色味を復元する（lumaToAlpha のとき、暗い炎や光の色を鮮やかに保つ）",
    }),
  },
  example: { mode: "lumaToAlpha", gain: 1.2, gamma: 1, unmultiply: true },
  fragment: /* glsl */ `
float chan_curve(float v, float gain, float gamma) {
  return clamp(pow(clamp(v * gain, 0.0, 1.0), gamma), 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  float a = clamp(src.a, 0.0, 1.0);
  vec3 premul = max(src.rgb, 0.0);
  vec3 rgb = fx_straight(src);

  if (u_mode == MODE_LUMA_TO_ALPHA) {
    // 加算・黒背景の絵から明るさをアルファとして取り出す（プリマルチプライ済みの src.rgb を直接使うため、加算後に alpha > 1 でも暗くならない）。
    float peak = max(premul.r, max(premul.g, premul.b));
    float outA = chan_curve(peak, u_gain, u_gamma);
    if (outA <= 1e-5) return vec4(0.0);
    vec3 outRgb = u_unmultiply ? clamp(premul / max(peak, 1e-5), 0.0, 1.0) : clamp(rgb, 0.0, 1.0);
    return vec4(outRgb * outA, outA);
  }
  if (u_mode == MODE_ALPHA_MASK) {
    float v = chan_curve(a, u_gain, u_gamma);
    return vec4(v);
  }
  if (u_mode == MODE_RED) {
    float v = chan_curve(premul.r, u_gain, u_gamma);
    return vec4(v);
  }
  if (u_mode == MODE_GREEN) {
    float v = chan_curve(premul.g, u_gain, u_gamma);
    return vec4(v);
  }
  if (u_mode == MODE_BLUE) {
    float v = chan_curve(premul.b, u_gain, u_gamma);
    return vec4(v);
  }
  if (u_mode == MODE_LUMA) {
    float luma = dot(premul, vec3(0.2126, 0.7152, 0.0722));
    float v = chan_curve(luma, u_gain, u_gamma);
    return vec4(v);
  }
  if (u_mode == MODE_INVERT_COLOR) {
    vec3 inv = clamp(1.0 - clamp(rgb, 0.0, 1.0), 0.0, 1.0);
    return vec4(inv * a, a);
  }
  // invertAlpha
  float outA = chan_curve(1.0 - a, u_gain, u_gamma);
  return vec4(outA);
}
`,
});
