import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.wave",
  summary:
    "画像を規則的な正弦波で揺らす。平行な波（水面、熱気、旗、ビームの脈動）と同心円の波紋（衝撃波、水面の波）を選べる。phase を 0 から整数まで動かすと継ぎ目なくループする",
  inputs: {
    in: { doc: "揺らす画像" },
  },
  params: {
    mode: p.enum({
      default: "linear",
      options: ["linear", "ripple"],
      doc: "波の形。linear は平行な波（水面、熱気、レーザーの揺らぎ）、ripple は中心から広がる同心円の波紋（衝撃波、水面の波）",
    }),
    amplitude: p.number({ default: 0.03, hardMin: 0, min: 0, max: 0.25, doc: "揺れの大きさ（短辺を 1.0 とする長さ）" }),
    frequency: p.number({ default: 6, hardMin: 0.1, min: 1, max: 32, doc: "波の細かさ（短辺あたりの波の数）" }),
    phase: p.number({ default: 0, min: 0, max: 10, doc: "波の進み具合。1 増えると波 1 つぶん進み、同じ形に戻る（ループ素材では 0 から整数まで動かす）" }),
    angle: p.number({ default: 0, unit: "deg", doc: "波が進む向き（linear のとき）。0 で右へ進み、縦に揺れる。90 で下へ進み、横に揺れる" }),
    center: p.vec2({ default: [0.5, 0.5], doc: "波紋の中心（UV。ripple のとき）" }),
  },
  example: { mode: "ripple", amplitude: 0.025, frequency: 6, phase: { from: 0, to: 1 } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  if (u_amplitude <= 0.0) return texture(u_in, uv);
  vec2 p = fx_unit(uv);
  vec2 offset;
  if (u_mode == MODE_RIPPLE) {
    vec2 d = p - fx_unit(u_center);
    float r = length(d);
    vec2 dir = r > 1e-6 ? d / r : vec2(0.0);
    float wave = sin(2.0 * FX_PI * (r * u_frequency - u_phase));
    offset = dir * (u_amplitude * wave * smoothstep(0.0, 0.02, r));
  } else {
    vec2 dir = fx_rotate(vec2(1.0, 0.0), u_angle);
    vec2 perp = vec2(-dir.y, dir.x);
    float wave = sin(2.0 * FX_PI * (dot(p, dir) * u_frequency - u_phase));
    offset = perp * (u_amplitude * wave);
  }
  vec2 src = fx_unitToUv(p - offset);
  if (src.x < 0.0 || src.y < 0.0 || src.x > 1.0 || src.y > 1.0) return vec4(0.0);
  return texture(u_in, src);
}
`,
});
