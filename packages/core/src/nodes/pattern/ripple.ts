import { defineNode, p } from "../define";

// 多重干渉波紋パターン（水面リング・音波・障壁着弾リップル・Wave 16）。
export default defineNode({
  type: "pattern.ripple",
  summary:
    "複数の波源から広がる同心円波の干渉パターンを生成する。phase を 0→1（t）で動かすと継ぎ目なくループする。水面リング・音波・空間歪みマップ（distort.refract / distort.displace の入力）に使える。出力は白（プリマルチプライド）",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "波源の中心（UV）" }),
    sources: p.int({ default: 3, hardMin: 1, hardMax: 8, min: 1, max: 6, doc: "波源の数。1 で純粋な同心円、増やすと複雑な波紋干渉になる" }),
    spread: p.number({ default: 0.16, hardMin: 0, hardMax: 0.5, min: 0, max: 0.35, doc: "波源の広がり。2 個目以降の波源が中心から離れる半径" }),
    frequency: p.number({ default: 10, hardMin: 1, hardMax: 48, min: 3, max: 24, doc: "波の細かさ。1 単位長さあたりの波の数" }),
    phase: p.number({ default: 0, min: 0, max: 4, doc: "波の位相。0 から 1（整数）で外向きに 1 周期ループする" }),
    decay: p.number({ default: 2.2, hardMin: 0, hardMax: 10, min: 0, max: 6, doc: "距離の減衰。上げるほど中心付近に波紋が収まり端切れを防ぐ" }),
    contrast: p.number({ default: 1.8, hardMin: 0.4, hardMax: 6, min: 0.6, max: 4, doc: "波のコントラスト。高いほど波の頂点だけが鋭く光る" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると複数波源の配置が変わる" }),
  },
  gizmos: [{ kind: "point", param: "center", label: "波源" }],
  example: { center: [0.5, 0.5], sources: 3, spread: 0.14, frequency: 11, phase: "t", decay: 2.8, contrast: 2.0, seed: 2 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv);
  vec2 c = fx_unit(u_center);
  uint baseSeed = fx_hash(uint(u_seed) + 0x510e527fu);
  float phaseRad = u_phase * 6.28318530718;

  float sum = 0.0;
  float weightSum = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= u_sources) break;
    vec2 src = c;
    float phOff = 0.0;
    if (i > 0) {
      uint h = fx_hash(baseSeed + uint(i) * 0x9e3779b9u);
      float ang = (float(i - 1) + 0.25 + 0.5 * fx_hashToFloat(h)) * 6.28318530718 / float(max(u_sources - 1, 1));
      float rad = u_spread * (0.45 + 0.55 * fx_hashToFloat(fx_hash(h + 13u)));
      src = c + vec2(cos(ang), sin(ang)) * rad;
      phOff = fx_hashToFloat(fx_hash(h + 29u)) * 6.28318530718;
    }
    float dist = length(p - src);
    float env = exp(-dist * u_decay);
    float wave = 0.5 + 0.5 * sin(dist * u_frequency * 6.28318530718 - phaseRad + phOff);
    sum += wave * env;
    weightSum += 1.0;
  }
  float v = clamp(sum / max(weightSum, 1.0), 0.0, 1.0);
  v = pow(v, u_contrast);
  return vec4(v);
}
`,
});
