import { defineNode, p } from "../define";

// 有機しずく・花びら・炎の舌・剣先 SDF（Wave 16）。
export default defineNode({
  type: "shape.drop",
  summary:
    "しずく・花びら・炎の舌・羽・剣先などの有機シルエットを 1 ノードで描く。taper で先端の尖り、bend で反り、notch で根元の切れ込みを自在に調整できる。出力は白（プリマルチプライド）",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心の位置（UV）" }),
    length: p.number({ default: 0.42, hardMin: 0.02, hardMax: 1.5, min: 0.08, max: 0.8, doc: "全体の長さ。根元から先端までの長さ" }),
    width: p.number({ default: 0.22, hardMin: 0.01, hardMax: 1.2, min: 0.04, max: 0.6, doc: "最大の幅。いちばん膨らんだ部分の太さ" }),
    taper: p.number({ default: 0.7, hardMin: 0, hardMax: 1, doc: "先端の尖り。0 で丸い花びら、1 で鋭いしずく・炎の舌になる" }),
    bend: p.number({ default: 0, hardMin: -1, hardMax: 1, doc: "全体の反り。左右へしなやかに曲げる" }),
    notch: p.number({ default: 0, hardMin: 0, hardMax: 0.6, doc: "根元の切れ込み。上げると桜の花びらやハート型のくびれができる" }),
    rotation: p.number({ default: 0, unit: "deg", doc: "回転角（度）。0 で先端が上向き、時計回りに回る" }),
    softness: p.number({ default: 0.008, hardMin: 0, hardMax: 0.2, min: 0, max: 0.06, doc: "縁のぼかし。0 でくっきり、上げると柔らかい光になる" }),
  },
  gizmos: [{ kind: "point", param: "center", label: "中心" }],
  example: { center: [0.5, 0.5], length: 0.46, width: 0.22, taper: 0.75, bend: 0.15, rotation: 0, softness: 0.008 },
  fragment: /* glsl */ `
float drop_halfWidth(float s, float pBase, float pTip, float peak, float maxHw) {
  float sc = clamp(s, 0.0, 1.0);
  if (sc <= 0.0 || sc >= 1.0) return 0.0;
  float raw = pow(sc, pBase) * pow(1.0 - sc, pTip);
  return (raw / max(peak, 1e-5)) * maxHw;
}

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float rad = radians(-u_rotation);
  float cs = cos(rad);
  float sn = sin(rad);
  p = vec2(cs * p.x - sn * p.y, sn * p.x + cs * p.y);

  float halfLen = max(u_length * 0.5, 1e-4);
  float maxHw = max(u_width * 0.5, 1e-4);
  float pBase = 0.52;
  float pTip = mix(0.52, 1.75, u_taper);
  float sMax = pBase / (pBase + pTip);
  float peak = pow(sMax, pBase) * pow(1.0 - sMax, pTip);

  // s = 0 が根元（+halfLen）、s = 1 が先端（-halfLen）。
  float sRaw = (halfLen - p.y) / (2.0 * halfLen);
  float sClamped = clamp(sRaw, 0.0, 1.0);

  // 二次曲線で先端方向へ反らせる。
  float bendAmp = u_bend * u_length * 0.42;
  float spineX = bendAmp * sClamped * sClamped;
  float dSpineDy = -bendAmp * sClamped / halfLen;
  float invSlopeX = inversesqrt(1.0 + dSpineDy * dSpineDy);
  float dx = abs(p.x - spineX) * invSlopeX;

  // 根元の切れ込み（花びら・ハート）。
  float notchDepth = u_notch * halfLen * exp(-pow(dx / max(maxHw * 0.45, 1e-4), 2.0));
  float baseY = halfLen - notchDepth;

  float d;
  if (p.y < -halfLen) {
    float dy = -halfLen - p.y;
    d = length(vec2(dx, dy));
  } else if (p.y > baseY) {
    float dy = p.y - baseY;
    float hwNear = drop_halfWidth(0.02, pBase, pTip, peak, maxHw);
    d = length(vec2(max(dx - hwNear * 0.5, 0.0), dy));
  } else {
    float sEff = clamp((baseY - p.y) / max(baseY + halfLen, 1e-4), 0.0, 1.0);
    float hw = drop_halfWidth(sEff, pBase, pTip, peak, maxHw);
    float eps = 0.005;
    float hwNext = drop_halfWidth(min(1.0, sEff + eps), pBase, pTip, peak, maxHw);
    float hwPrev = drop_halfWidth(max(0.0, sEff - eps), pBase, pTip, peak, maxHw);
    float dHwDy = (hwNext - hwPrev) / max(2.0 * eps * (baseY + halfLen), 1e-4);
    float gradNorm = sqrt(1.0 + dHwDy * dHwDy);
    float dSide = (dx - hw) / gradNorm;
    float dTop = -halfLen - p.y;
    float dBot = p.y - baseY;
    d = max(dSide, max(dTop, dBot));
  }

  float aa = max(u_softness, 1.2 / fx_shortSide());
  float a = 1.0 - smoothstep(-aa * 0.5, aa * 0.5, d);
  return vec4(a);
}
`,
});
