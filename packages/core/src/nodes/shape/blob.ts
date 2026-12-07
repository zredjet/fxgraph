import { defineNode, p } from "../define";

// 有機アメーバ・雲・花びら塊 SDF 図形（Wave 17）。
export default defineNode({
  type: "shape.blob",
  summary:
    "フーリエ高調波で輪郭が有機的にうねるアメーバ・雲・花びらの塊を解析 SDF で描く。phase を 0→1（t）で動かすと継ぎ目なく呼吸ループする。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心の位置（UV）" }),
    radius: p.number({ default: 0.28, hardMin: 0.02, hardMax: 0.8, min: 0.06, max: 0.44, doc: "基本の半径。ゆらぎの基準になる大きさ" }),
    lobes: p.int({ default: 5, hardMin: 2, hardMax: 16, min: 3, max: 10, doc: "こぶの数。周囲に並ぶ輪郭の山の数" }),
    wobble: p.number({ default: 0.22, hardMin: 0, hardMax: 0.75, min: 0.02, max: 0.5, doc: "ゆらぎ量。0 で真円、上げるほど有機的に波打つ" }),
    harmonics: p.int({ default: 3, hardMin: 1, hardMax: 5, min: 1, max: 4, doc: "細かさ。重ねる高調波の段数" }),
    phase: p.number({ default: 0, min: 0, max: 4, doc: "うねり位相。0 から 1（整数）で継ぎ目なくループする" }),
    rotation: p.number({ default: 0, unit: "deg", doc: "回転角（度）。図形全体の向き" }),
    softness: p.number({ default: 0.012, hardMin: 0, hardMax: 0.25, min: 0, max: 0.08, doc: "縁のぼかし。大きくすると煙のように柔らかい" }),
    seed: p.int({ default: 1, doc: "乱数の種。高調波の位相と形を変える" }),
  },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  example: { center: [0.5, 0.5], radius: 0.28, lobes: 5, wobble: 0.24, harmonics: 3, phase: "t", softness: 0.015, seed: 3 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_rotation);
  float r = length(p);
  float theta = atan(p.y, p.x);

  uint baseSeed = fx_hash(uint(u_seed) + 0x9b05688cu);
  float phRad = u_phase * 2.0 * FX_PI;
  float rWave = 0.0;
  float drdTheta = 0.0;
  float ampSum = 0.0;

  for (int i = 0; i < 5; i++) {
    if (i >= u_harmonics) break;
    uint h = fx_hash(baseSeed + uint(i) * 0x9e3779b9u);
    float freq = float(u_lobes + i * max(2, u_lobes - 1));
    float amp = pow(0.55, float(i));
    float offset = fx_hashToFloat(h) * 2.0 * FX_PI;
    // 整数倍の位相進行なので u_phase が 0->1 で完全に同じ形へ戻る。
    float dir = (i % 2 == 0) ? 1.0 : -1.0;
    float rate = float(i + 1) * dir;
    float arg = theta * freq + phRad * rate + offset;
    rWave += amp * sin(arg);
    drdTheta += amp * freq * cos(arg);
    ampSum += amp;
  }

  float norm = max(ampSum, 1.0);
  float rad = u_radius * (1.0 + u_wobble * (rWave / norm));
  float dRad = u_radius * u_wobble * (drdTheta / norm);
  // 曲線の接線傾きで正規化し、こぶの谷でも縁幅が一定になる SDF を計算する。
  float slope = dRad / max(rad, 0.02);
  float d = (r - rad) / sqrt(1.0 + slope * slope);

  float aa = max(u_softness, 1.25 / fx_shortSide());
  return vec4(fx_edge(-d, aa));
}
`,
});
