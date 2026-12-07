import { defineNode, p } from "../define";

// 多腕アルキメデス／対数螺旋・竜巻ブレード SDF 図形（Wave 15）。
export default defineNode({
  type: "shape.spiral",
  summary:
    "中心から外へ巻く多腕の螺旋（アルキメデス／対数螺旋）を解析 SDF でくっきり描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。竜巻・渦魔法陣・吸収渦・風の刃を 1 ノードで作れる",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "渦の中心（UV）" }),
    arms: p.int({ default: 3, hardMin: 1, hardMax: 12, min: 1, max: 8, doc: "腕の本数。放射状に並ぶ螺旋の本数" }),
    turns: p.number({ default: 1.8, hardMin: 0.25, hardMax: 8, min: 0.5, max: 4, doc: "巻き数。内径から外径までに回る周数" }),
    innerRadius: p.number({ default: 0.04, hardMin: 0, hardMax: 0.8, min: 0.01, max: 0.25, doc: "内側の半径。螺旋が始まる半径" }),
    outerRadius: p.number({ default: 0.36, hardMin: 0.02, hardMax: 1, min: 0.1, max: 0.46, doc: "外側の半径。螺旋が終わる半径" }),
    width: p.number({ default: 0.032, hardMin: 0.002, hardMax: 0.25, min: 0.008, max: 0.1, doc: "帯の太さ。螺旋アームの最大幅" }),
    taper: p.number({ default: 0.75, hardMin: 0, hardMax: 1, doc: "先端の細り。両端へ向かって細く絞る度合い" }),
    rotation: p.number({ default: 0, unit: "deg", doc: "回転角（度）。動かすと渦が回る（loop では 360 * t 等）" }),
    logarithmic: p.number({ default: 0.2, hardMin: 0, hardMax: 1, doc: "対数広がり。0 で等間隔、1 で外側ほど広く開く銀河螺旋" }),
    softness: p.number({ default: 0.008, hardMin: 0, hardMax: 0.2, min: 0, max: 0.05, doc: "縁のぼかし。0 で硬い渦の刃" }),
  },
  example: { center: [0.5, 0.5], arms: 3, turns: 1.6, innerRadius: 0.04, outerRadius: 0.36, width: 0.035, taper: 0.8, rotation: "360 * t", logarithmic: 0.25 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "outerRadius", center: "center", label: "外半径" },
  ],
  fragment: /* glsl */ `
float spiral_r(float s, float rIn, float rOut, float logMix) {
  float expSpan = exp(2.2) - 1.0;
  float logF = (exp(2.2 * s) - 1.0) / expSpan;
  return mix(rIn, rOut, mix(s, logF, logMix));
}

float spiral_drds(float s, float rIn, float rOut, float logMix) {
  float expSpan = exp(2.2) - 1.0;
  float dLogF = (2.2 * exp(2.2 * s)) / expSpan;
  return (rOut - rIn) * mix(1.0, dLogF, logMix);
}

vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_rotation);
  float r = length(p);
  float rIn = min(u_innerRadius, u_outerRadius - 0.005);
  float rOut = max(u_outerRadius, rIn + 0.005);
  float theta = atan(p.y, p.x);
  if (theta < 0.0) theta += 2.0 * FX_PI;

  float armsF = float(u_arms);
  float armPitch = (2.0 * FX_PI) / armsF;
  // 腕どうしは回転対称なので、角度を 1 本ぶん [0, armPitch) へ畳み込む。
  float aFold = mod(theta, armPitch);
  float totalAng = 2.0 * FX_PI * u_turns;

  // 現在半径に対応するおおよそのパラメータ sEst を求める（線形近似で十分近い）。
  float uLin = clamp((r - rIn) / max(rOut - rIn, 1e-4), 0.0, 1.0);
  float uLog = log(1.0 + uLin * (exp(2.2) - 1.0)) / 2.2;
  float sApprox = mix(uLin, uLog, u_logarithmic);
  float baseWrap = floor((sApprox * totalAng - aFold) / armPitch + 0.5);

  float minD = 1e9;
  for (int dk = -2; dk <= 2; dk++) {
    float wrapAng = aFold + (baseWrap + float(dk)) * armPitch;
    float sRaw = wrapAng / max(totalAng, 1e-4);
    float s = clamp(sRaw, 0.0, 1.0);
    float rc = spiral_r(s, rIn, rOut, u_logarithmic);
    float halfW = 0.5 * u_width * mix(1.0, sin(s * FX_PI), u_taper);
    float d;
    if (sRaw >= 0.0 && sRaw <= 1.0) {
      // 曲線法線方向の近似距離: |r - r(s)| / sqrt(1 + (dr/dθ / r)^2)
      float drdTheta = spiral_drds(s, rIn, rOut, u_logarithmic) / max(totalAng, 1e-4);
      float slope = drdTheta / max(rc, 0.015);
      d = abs(r - rc) / sqrt(1.0 + slope * slope) - halfW;
    } else {
      // 両端（s=0, s=1）の丸い先端キャップ距離
      float capAng = s * totalAng;
      float dAng = capAng - wrapAng;
      vec2 tip = vec2(rc * cos(dAng), rc * sin(dAng));
      d = length(vec2(r, 0.0) - tip) - halfW;
    }
    minD = min(minD, d);
  }

  float aa = max(u_softness, 1.25 / fx_shortSide());
  float alpha = fx_edge(-minD, aa);
  return vec4(alpha);
}
`,
});
