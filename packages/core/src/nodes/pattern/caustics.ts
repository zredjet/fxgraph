import { defineNode, p } from "../define";

// シームレスループ対応・多層波紋コースティクス模様（Wave 12）。
// 周期セル内の点が位相 phase の 1 周で円軌道を描くため、phase: "t" で継ぎ目なく揺らぎ続ける。
export default defineNode({
  type: "pattern.caustics",
  summary:
    "水面の光網や魔法障壁の揺らぎを描く多層コースティクス模様。phase を 0 から整数（t など）へ動かすと継ぎ目なくループする。出力は白黒で、color.ramp や composite.blend と合わせて使う",
  inputs: {},
  params: {
    scale: p.number({ default: 4, hardMin: 1, hardMax: 32, min: 2, max: 12, doc: "波紋の細かさ。大きいほど細かい光の網目になる" }),
    phase: p.number({ default: 0, min: 0, max: 4, doc: "波紋の位相。0 から 1（または整数）で 1 周ループする（loop: true では \"t\"）" }),
    contrast: p.number({ default: 3.2, hardMin: 0.5, hardMax: 16, min: 1, max: 8, doc: "光筋の鋭さ。大きいほど細い光線だけが際立つ" }),
    layers: p.int({ default: 2, hardMin: 1, hardMax: 3, doc: "重ねる波の層数。増やすほど複雑な水面の重なりになる" }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると波紋の配置が変わる" }),
    offset: p.vec2({ default: [0, 0], doc: "模様の位置ずれ（UV）。動かすと水面が流れる" }),
  },
  example: { scale: 4.5, phase: "t", contrast: 3.5, layers: 2, seed: 1 },
  fragment: /* glsl */ `
float caustics_layer(vec2 p, float period, float phaseRad, uint layerSeed, float contrast) {
  vec2 cell = floor(p);
  vec2 frac = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 neighbor = vec2(float(dx), float(dy));
      vec2 wrapped = mod(cell + neighbor, period);
      uint h = fx_hash3(ivec3(int(wrapped.x), int(wrapped.y), 0), layerSeed);
      float a0 = fx_hashToFloat(h) * 6.28318530718;
      float r = 0.22 + 0.20 * fx_hashToFloat(fx_hash(h + 0x9e3779b9u));
      float dir = (h & 1u) == 0u ? 1.0 : -1.0;
      vec2 pt = vec2(0.5) + vec2(cos(a0 + phaseRad * dir), sin(a0 + phaseRad * dir)) * r;
      vec2 diff = neighbor + pt - frac;
      float dist = length(diff);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  // 2 点の境界（d2 - d1 ≈ 0）に鋭い光の筋を作る。
  float ridge = clamp(1.0 - (d2 - d1) * 2.2, 0.0, 1.0);
  return pow(ridge, contrast);
}

vec4 node(vec2 uv) {
  float period = max(floor(u_scale + 0.5), 1.0);
  float phaseRad = u_phase * 6.28318530718;
  uint baseSeed = fx_hash(uint(u_seed) + 0x243f6a88u);
  vec2 baseUv = uv + u_offset;

  float acc = 0.0;
  for (int i = 0; i < 3; i++) {
    if (i >= u_layers) break;
    float fi = float(i);
    float pScale = period + fi;
    vec2 shift = vec2(fi * 0.37, fi * 0.61);
    float v = caustics_layer((baseUv + shift) * pScale, pScale, phaseRad * (i == 1 ? -1.0 : 1.0), baseSeed + uint(i) * 0x85ebca6bu, u_contrast);
    acc = 1.0 - (1.0 - acc) * (1.0 - v);
  }
  float a = clamp(acc, 0.0, 1.0);
  return vec4(a);
}
`,
});
