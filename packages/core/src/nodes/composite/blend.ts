import { defineNode, p } from "../define";

export default defineNode({
  type: "composite.blend",
  summary: "2 枚を重ねる。a が下、b が上。複数の要素（芯と煙、リングと閃光など）を 1 枚にまとめる",
  inputs: {
    a: { doc: "下の画像" },
    b: { doc: "上の画像" },
  },
  params: {
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "multiply", "screen", "subtract", "overlay", "darken", "lighten"],
      aliases: { max: "lighten" },
      doc: "重ね方。normal は上書き。add は加算。screen は明るく重ねる。multiply は乗算。subtract は減算（暗く削る）。overlay はコントラスト強調。darken / lighten は暗い側・明るい側を残す（max は lighten の別名として指定可）",
    }),
    opacity: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "b の不透明度。multiply では掛ける強さ（0 で a のまま）" }),
  },
  example: { mode: "add", opacity: 0.8 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec4 a = texture(u_a, uv);
  vec4 b = texture(u_b, uv);
  vec4 top = b * u_opacity;
  if (u_mode == MODE_ADD) return a + top;
  if (u_mode == MODE_MULTIPLY) return mix(a, a * b, u_opacity);
  if (u_mode == MODE_SCREEN) return a + top - a * top;
  if (u_mode == MODE_SUBTRACT) return vec4(max(a.rgb - top.rgb, vec3(0.0)), a.a);
  if (u_mode == MODE_OVERLAY || u_mode == MODE_DARKEN || u_mode == MODE_LIGHTEN) {
    float aa = clamp(a.a, 0.0, 1.0);
    float ba = clamp(top.a, 0.0, 1.0);
    vec3 sa = fx_straight(a);
    vec3 sb = fx_straight(b);
    vec3 blended;
    if (u_mode == MODE_OVERLAY) {
      vec3 ca = clamp(sa, 0.0, 1.0);
      vec3 cb = clamp(sb, 0.0, 1.0);
      blended = mix(2.0 * ca * cb, 1.0 - 2.0 * (1.0 - ca) * (1.0 - cb), step(vec3(0.5), ca));
    } else if (u_mode == MODE_DARKEN) {
      blended = min(sa, sb);
    } else {
      blended = max(sa, sb);
    }
    vec3 outRgb = blended * aa * ba + a.rgb * (1.0 - ba) + top.rgb * (1.0 - aa);
    float outA = ba + aa * (1.0 - ba);
    return vec4(outRgb, outA);
  }
  // normal。グローでアルファが 1 を超えていても、下の画像が負にならないように切り詰める。
  return top + a * (1.0 - clamp(top.a, 0.0, 1.0));
}
`,
});
