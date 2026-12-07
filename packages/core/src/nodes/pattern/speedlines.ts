import { defineNode, p } from "../define";

// マンガ／アニメ調の集中線・平行スピード線パターン（Wave 15）。
export default defineNode({
  type: "pattern.speedlines",
  summary:
    "マンガ・アニメ調の放射状集中線または平行スピード線を生成する。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。内径のばらつきや明滅位相でヒット衝撃・必殺技・ダッシュ演出の迫力を 1 ノードで加える",
  inputs: {},
  params: {
    mode: p.enum({
      default: "radial",
      options: ["radial", "parallel"],
      doc: "線の種類。radial は中心を囲む放射集中線、parallel は一方向へ走る平行スピード線",
    }),
    center: p.vec2({ default: [0.5, 0.5], doc: "集中点の中心（UV）。radial モードの焦点位置" }),
    angle: p.number({ default: 0, unit: "deg", doc: "線の向き（度）。radial は回転角、parallel は線の方向" }),
    density: p.number({ default: 36, hardMin: 4, hardMax: 160, min: 12, max: 96, doc: "線の本数。多いほど密な集中線になる" }),
    innerRadius: p.number({ default: 0.24, hardMin: 0, hardMax: 0.85, min: 0.05, max: 0.55, doc: "中心の空き半径。radial モードで中央を抜く半径" }),
    lengthJitter: p.number({ default: 0.55, hardMin: 0, hardMax: 1, doc: "長さのばらつき。線ごとの突き出し長さにランダム差を付ける" }),
    thickness: p.number({ default: 0.38, hardMin: 0.05, hardMax: 0.95, doc: "線の太さ。1 本あたりの幅の割合" }),
    phase: p.number({ default: 0, min: 0, max: 24, doc: "動きの位相。radial は整数ごとに線パターンが明滅、parallel は線方向へ高速スクロール" }),
    softness: p.number({ default: 0.06, hardMin: 0, hardMax: 0.5, min: 0, max: 0.25, doc: "縁のぼかし。0 で硬いインク線" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると線の配置が変わる" }),
  },
  example: { mode: "radial", center: [0.5, 0.5], density: 42, innerRadius: 0.22, lengthJitter: 0.6, thickness: 0.36, phase: "floor(t * 6)", seed: 3 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "innerRadius", center: "center", label: "空き半径" },
  ],
  fragment: /* glsl */ `
float sl_rand(uint base, int a, int b) {
  return fx_hashToFloat(fx_hash3(ivec3(a, b, 0), base));
}

vec4 node(vec2 uv) {
  uint baseSeed = fx_hash(uint(u_seed) + 0x9e3779b9u);
  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_angle);

  if (u_mode == MODE_RADIAL) {
    float r = length(p);
    float ang = atan(p.y, p.x);
    if (ang < 0.0) ang += 2.0 * FX_PI;
    float sectorF = (ang / (2.0 * FX_PI)) * u_density;
    int sec = int(floor(sectorF));
    float frac = fract(sectorF) - 0.5;
    int stepPhase = int(floor(u_phase));

    float hPresent = sl_rand(baseSeed, sec, stepPhase * 3 + 1);
    if (hPresent < 0.18) return vec4(0.0);
    float hStart = sl_rand(baseSeed, sec, stepPhase * 3 + 2);
    float hThick = sl_rand(baseSeed, sec, stepPhase * 3 + 3);

    float startR = max(0.02, u_innerRadius + (hStart - 0.5) * 2.0 * u_innerRadius * 0.55 * u_lengthJitter);
    if (r < startR) return vec4(0.0);
    // 中心側の先端は針のように細く、外側へ行くほど太くなる楔形プロファイル。
    float grow = smoothstep(startR, startR + 0.26, r);
    float halfW = 0.5 * u_thickness * (0.35 + 0.65 * hThick) * grow;
    float aa = max(u_softness * 0.4, 0.03);
    float lineA = fx_edge(halfW - abs(frac), aa) * smoothstep(startR, startR + 0.025, r);
    return vec4(clamp(lineA, 0.0, 1.0));
  }

  // parallel モード: 横方向へ走る鋭いスピード線
  float laneF = (p.y + 0.5) * u_density;
  int lane = int(floor(laneF));
  float fracY = fract(laneF) - 0.5;
  float hSpeed = 0.7 + 0.6 * sl_rand(baseSeed, lane, 1);
  float hThick = sl_rand(baseSeed, lane, 2);
  float hOff = sl_rand(baseSeed, lane, 3);
  float dashFreq = 1.2 + 1.8 * u_lengthJitter * sl_rand(baseSeed, lane, 4);
  float xCoord = (p.x + 0.5) * dashFreq - u_phase * hSpeed + hOff * 3.0;
  int seg = int(floor(xCoord));
  float fx = fract(xCoord);
  float hVis = sl_rand(baseSeed, lane * 97 + seg, 7);
  if (hVis < 0.35) return vec4(0.0);

  // 両端が細く尖るスピード線ストリーク
  float taperX = sin(fx * FX_PI);
  float halfW = 0.5 * u_thickness * (0.3 + 0.7 * hThick) * taperX;
  float aa = max(u_softness * 0.4, 0.03);
  float lineA = fx_edge(halfW - abs(fracY), aa) * smoothstep(0.0, 0.12, taperX);
  return vec4(clamp(lineA, 0.0, 1.0));
}
`,
});
