import { defineNode, p } from "../define";

// 発散ゼロの 2D カールノイズ（流体ベクトル場生成・Wave 14）。
// distort.flow や particle.simulate の forceMap へそのまま接続できる RG 方向場（0.5 基準）を出力する。
export default defineNode({
  type: "noise.curl",
  summary:
    "発散ゼロの 2D カールノイズ（渦流体ベクトル場）を生成する。vector モードの RG 出力は particle.simulate.forceMap や distort.flow.map（mapMode: rg）へそのまま接続でき、煙・水・炎・風の自然な渦流れをシームレスループで作れる",
  inputs: {},
  params: {
    scale: p.number({ default: 3, hardMin: 0.2, hardMax: 32, min: 0.5, max: 12, doc: "模様の細かさ。大きいほど細かい渦になる" }),
    octaves: p.int({ default: 3, hardMin: 1, hardMax: 6, min: 1, max: 5, doc: "重ねる段数。上げるほど細かい乱流が加わる" }),
    evolution: p.number({ default: 0, min: 0, max: 4, doc: "時間の進み具合。動かすと渦がうねる（loop: true では 0→1 等でシームレスに循環）" }),
    loopPeriod: p.int({ default: 2, hardMin: 0, hardMax: 16, min: 0, max: 8, doc: "ループ周期。evolution の 1 周あたりの格子周期（整数。0 で循環なし）" }),
    strength: p.number({ default: 1.0, hardMin: 0, hardMax: 4, min: 0, max: 2.5, doc: "ベクトルの強さ。出力の振幅倍率" }),
    mode: p.enum({
      default: "vector",
      options: ["vector", "magnitude"],
      doc: "出力の形式。vector は RG 方向場（forceMap/flow 向け）、magnitude は渦の速さをグレースケール出力",
    }),
    tile: p.bool({ default: false, doc: "タイル化。オンにすると上下左右が継ぎ目なくつながる" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると渦の模様が変わる" }),
  },
  example: { scale: 3, octaves: 3, evolution: "t", loopPeriod: 2, strength: 1.2, mode: "vector", seed: 4 },
  fragment: /* glsl */ `
float curl_fbm(vec2 pos, float z, float zPeriod, vec2 xyPeriod, uint baseSeed, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  float norm = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    vec3 p = vec3(pos * freq, z * freq);
    vec3 per = vec3(xyPeriod * freq, zPeriod * freq);
    float n = fx_gradientNoiseTiled(p, baseSeed + uint(i) * 1013u, per);
    sum += n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.0;
  }
  return sum / max(norm, 1e-4);
}

vec4 node(vec2 uv) {
  uint baseSeed = fx_hash(uint(u_seed) + 0x517cc1b7u);
  float sc = u_tile ? max(1.0, floor(u_scale + 0.5)) : u_scale;
  vec2 pos = u_tile ? uv * sc : fx_unit(uv) * sc;
  vec2 xyPeriod = u_tile ? vec2(sc) : vec2(0.0);
  float zPeriod = float(u_loopPeriod);
  float z = zPeriod > 0.0 ? u_evolution * zPeriod : u_evolution * 2.0;

  // 有限差分で 2D カール (dN/dy, -dN/dx) を求め、発散ゼロの渦場を作る。
  float eps = 0.02;
  float nL = curl_fbm(pos - vec2(eps, 0.0), z, zPeriod, xyPeriod, baseSeed, u_octaves);
  float nR = curl_fbm(pos + vec2(eps, 0.0), z, zPeriod, xyPeriod, baseSeed, u_octaves);
  float nD = curl_fbm(pos - vec2(0.0, eps), z, zPeriod, xyPeriod, baseSeed, u_octaves);
  float nU = curl_fbm(pos + vec2(0.0, eps), z, zPeriod, xyPeriod, baseSeed, u_octaves);
  float dndx = (nR - nL) / (2.0 * eps);
  float dndy = (nU - nD) / (2.0 * eps);
  vec2 curl = vec2(dndy, -dndx) * 0.42 * u_strength;

  if (u_mode == MODE_MAGNITUDE) {
    float mag = clamp(length(curl), 0.0, 1.0);
    return vec4(mag, mag, mag, 1.0);
  }
  vec2 encoded = clamp(0.5 + 0.5 * curl, 0.0, 1.0);
  return vec4(encoded.x, encoded.y, 0.5, 1.0);
}
`,
});
