import { defineNode, p } from "../define";

// アーチ曲げ・旗なびき・アクション斜行変形（Wave 17）。
export default defineNode({
  type: "distort.bend",
  summary:
    "画像を円弧状に曲げる（arc）、波打たせてなびかせる（wave）、または勢いよく斜行させる（shear）。直線の斬撃・ビーム・旗・スプライトに自然なしなりやテーパーを付けられる",
  inputs: {
    in: { doc: "変形する画像" },
  },
  params: {
    mode: p.enum({
      default: "arc",
      options: ["arc", "wave", "shear"],
      doc: "変形の種類。arc は弧曲げ、wave は旗なびき、shear は斜行",
    }),
    amount: p.number({ default: 0.45, hardMin: -2, hardMax: 2, min: -1.2, max: 1.2, doc: "曲がり量。正負で反る向きが変わる。0 で変化なし" }),
    angle: p.number({ default: 0, unit: "deg", doc: "基準の向き（度）。0 は横長の帯を上下へ曲げる" }),
    pivot: p.vec2({ default: [0.5, 0.5], doc: "変形の支点（UV）。ここを中心に曲がる" }),
    frequency: p.number({ default: 1.5, hardMin: 0.25, hardMax: 8, min: 0.5, max: 4, doc: "波の回数。wave モードでのうねり周期" }),
    phase: p.number({ default: 0, min: 0, max: 4, doc: "波の位相。wave モードで 0→1 でループする" }),
    taper: p.number({ default: 0, hardMin: -0.9, hardMax: 0.9, min: -0.6, max: 0.6, doc: "先端の絞り。片側を細く・太くテーパー変形する" }),
  },
  gizmos: [{ kind: "point", param: "pivot", label: "支点" }],
  example: { mode: "arc", amount: 0.65, angle: 0, pivot: [0.5, 0.5], taper: 0.25 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  if (abs(u_amount) < 1e-5 && abs(u_taper) < 1e-5) return texture(u_in, uv);
  vec2 piv = fx_unit(u_pivot);
  vec2 local = fx_rotate(fx_unit(uv) - piv, -u_angle);
  vec2 srcLocal = local;

  if (u_mode == MODE_ARC) {
    float k = u_amount * FX_PI;
    if (abs(k) > 1e-4) {
      float R = 1.0 / k;
      // 円弧中心 (0, R) から見た極座標を直線座標へ厳密逆写像する。
      vec2 rel = vec2(local.x, local.y - R);
      float dist = length(rel);
      float theta = atan(rel.x, -sign(R) * rel.y);
      srcLocal.x = theta * abs(R);
      srcLocal.y = (abs(R) - dist) * sign(R);
    }
  } else if (u_mode == MODE_WAVE) {
    float w = sin(2.0 * FX_PI * (local.x * u_frequency - u_phase));
    srcLocal.y = local.y - u_amount * 0.22 * w;
  } else {
    srcLocal.x = local.x - local.y * u_amount;
  }

  if (abs(u_taper) > 1e-5) {
    float scaleY = max(0.08, 1.0 - u_taper * (srcLocal.x + 0.5));
    srcLocal.y /= scaleY;
  }

  vec2 srcUv = fx_unitToUv(fx_rotate(srcLocal, u_angle) + piv);
  if (srcUv.x < 0.0 || srcUv.y < 0.0 || srcUv.x > 1.0 || srcUv.y > 1.0) return vec4(0.0);
  return texture(u_in, srcUv);
}
`,
});
