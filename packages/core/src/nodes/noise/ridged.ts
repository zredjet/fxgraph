import { defineNode, p } from "../define";

// リッジドマルチフラクタルノイズ（鋭い尾根・電撃フィラメント・炎の筋・マグマ脈・Wave 15）。
export default defineNode({
  type: "noise.ridged",
  summary:
    "1 − |noise| の鋭い尾根を重ねたリッジドマルチフラクタルノイズを生成する。出力は不透明なグレースケール（0〜1）。電撃フィラメント・炎の筋・マグマ脈・エネルギー亀裂をシームレスループ対応で 1 ノード生成できる",
  inputs: {},
  params: {
    scale: p.number({ default: 4, hardMin: 0.2, hardMax: 32, min: 0.5, max: 16, doc: "模様の細かさ。大きいほど細かい尾根になる" }),
    octaves: p.int({ default: 4, hardMin: 1, hardMax: 6, min: 1, max: 5, doc: "重ねる段数。上げるほど細かな枝分かれが増える" }),
    sharpness: p.number({ default: 2.2, hardMin: 0.5, hardMax: 8, min: 1, max: 5, doc: "尾根の鋭さ。高いほど細く鋭い光の筋になる" }),
    gain: p.number({ default: 0.5, hardMin: 0.1, hardMax: 1.0, doc: "段の重み。細かい段の強さの減衰率" }),
    stretch: p.vec2({ default: [1, 1], doc: "縦横の伸び（[横, 縦]）。[1, 4] で縦筋になる" }),
    offset: p.vec2({ default: [0, 0], doc: "位置のずれ。動かすと模様が流れる" }),
    evolution: p.number({ default: 0, min: 0, max: 4, doc: "時間の進み具合。loopPeriod > 0 で 0→1 がシームレスに循環" }),
    loopPeriod: p.int({ default: 2, hardMin: 0, hardMax: 16, min: 0, max: 8, doc: "ループ周期。evolution 1 周あたりの格子周期（0 で循環なし）" }),
    tile: p.bool({ default: false, doc: "タイル化。オンにすると上下左右が継ぎ目なくつながる" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると模様が変わる" }),
  },
  example: { scale: 4, octaves: 4, sharpness: 2.4, evolution: "t", loopPeriod: 2, seed: 7 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  uint baseSeed = fx_hash(uint(u_seed) + 0x6a09e667u);
  vec2 st = max(abs(u_stretch), vec2(0.05));
  vec2 sc = u_tile ? max(vec2(1.0), floor(u_scale * st + 0.5)) : (u_scale * st);
  vec2 pos = (u_tile ? uv * sc : fx_unit(uv) * sc) + u_offset * sc;
  vec2 xyPer = u_tile ? sc : vec2(0.0);
  float zPer = float(u_loopPeriod);
  // 整数格子面（z = 0）で勾配ノイズが対称に 0 を跨いで明るさが跳ねるのを防ぐ定数位相オフセット（ループ周期は不変）。
  float z = (zPer > 0.0 ? u_evolution * zPer : u_evolution * 2.0) + 0.317;

  float sum = 0.0;
  float norm = 0.0;
  float amp = 1.0;
  float freq = 1.0;
  float weight = 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= u_octaves) break;
    vec3 p = vec3(pos * freq, z * freq);
    vec3 per = vec3(xyPer * freq, zPer * freq);
    float n = fx_gradientNoiseTiled(p, baseSeed + uint(i) * 1597u, per);
    float ridge = pow(clamp(1.0 - abs(n), 0.0, 1.0), u_sharpness);
    ridge *= weight;
    weight = clamp(ridge * 1.85, 0.15, 1.0);
    sum += ridge * amp;
    norm += amp;
    amp *= u_gain;
    freq *= 2.0;
  }
  float v = clamp(sum / max(norm, 1e-4), 0.0, 1.0);
  return vec4(v, v, v, 1.0);
}
`,
});
