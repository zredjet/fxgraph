import { defineNode, p } from "../define";

// マルチ段ドメインワープノイズ（オーロラ・魔力霧・星雲・溶岩脈・液状マーブル・Wave 16）。
export default defineNode({
  type: "noise.warp",
  summary:
    "FBM ノイズの座標を別の FBM で多段に歪めるドメインワープノイズを生成する。出力は不透明なグレースケール（0〜1）。オーロラ・魔力霧・星雲・溶岩脈・液状マーブルをシームレスループ＆タイル対応で 1 ノード生成できる",
  inputs: {},
  params: {
    scale: p.number({ default: 3, hardMin: 0.2, hardMax: 24, min: 0.5, max: 12, doc: "模様の細かさ。大きいほど細かい渦模様になる" }),
    octaves: p.int({ default: 3, hardMin: 1, hardMax: 5, min: 1, max: 4, doc: "重ねる段数。上げるほど細かなディテールが増える" }),
    stages: p.int({ default: 2, hardMin: 1, hardMax: 3, doc: "歪みの段数。1 で緩やかなうねり、2〜3 で複雑なマーブル渦になる" }),
    warpStrength: p.number({ default: 1.2, hardMin: 0, hardMax: 4, min: 0.2, max: 2.5, doc: "歪みの強さ。大きいほど模様が強く巻き込む" }),
    stretch: p.vec2({ default: [1, 1], doc: "縦横の伸び（[横, 縦]）。[1, 3] で縦に流れるオーロラになる" }),
    offset: p.vec2({ default: [0, 0], doc: "位置のずれ。動かすと模様全体が流れる" }),
    evolution: p.number({ default: 0, min: 0, max: 4, doc: "時間の進み具合。loopPeriod > 0 で 0→1 がシームレスに循環" }),
    loopPeriod: p.int({ default: 2, hardMin: 0, hardMax: 16, min: 0, max: 8, doc: "ループ周期。evolution 1 周あたりの格子周期（0 で循環なし）" }),
    tile: p.bool({ default: false, doc: "タイル化。オンにすると上下左右が継ぎ目なくつながる" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると模様が変わる" }),
  },
  example: { scale: 3, octaves: 3, stages: 2, warpStrength: 1.35, evolution: "t", loopPeriod: 2, seed: 3 },
  fragment: /* glsl */ `
float warp_fbm(vec2 pos, float z, vec2 xyPer, float zPer, uint s, int oct) {
  float sum = 0.0;
  float norm = 0.0;
  float amp = 1.0;
  float freq = 1.0;
  for (int i = 0; i < 5; i++) {
    if (i >= oct) break;
    float n = fx_gradientNoiseTiled(vec3(pos * freq, z * freq), s + uint(i) * 1597u, vec3(xyPer * freq, zPer * freq));
    sum += n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.0;
  }
  return sum / max(norm, 1e-4);
}

vec4 node(vec2 uv) {
  uint baseSeed = fx_hash(uint(u_seed) + 0xbb67ae85u);
  vec2 st = max(abs(u_stretch), vec2(0.05));
  vec2 sc = u_tile ? max(vec2(1.0), floor(u_scale * st + 0.5)) : (u_scale * st);
  vec2 pos = (u_tile ? uv * sc : fx_unit(uv) * sc) + u_offset * sc;
  vec2 xyPer = u_tile ? sc : vec2(0.0);
  float zPer = float(u_loopPeriod);
  // z = 0 整数格子面での対称ゼロ交差を避ける位相オフセット（周期は不変）。
  float z = (zPer > 0.0 ? u_evolution * zPer : u_evolution * 2.0) + 0.317;
  int warpOct = max(1, min(u_octaves, 3));

  vec2 q = vec2(
    warp_fbm(pos, z, xyPer, zPer, baseSeed + 101u, warpOct),
    warp_fbm(pos + vec2(5.2, 1.3), z, xyPer, zPer, baseSeed + 211u, warpOct)
  );
  vec2 shift = q;
  if (u_stages >= 2) {
    vec2 p2 = pos + u_warpStrength * q;
    vec2 r = vec2(
      warp_fbm(p2 + vec2(1.7, 9.2), z, xyPer, zPer, baseSeed + 307u, warpOct),
      warp_fbm(p2 + vec2(8.3, 2.8), z, xyPer, zPer, baseSeed + 401u, warpOct)
    );
    shift = r;
    if (u_stages >= 3) {
      vec2 p3 = pos + u_warpStrength * r;
      shift = vec2(
        warp_fbm(p3 + vec2(3.1, 6.4), z, xyPer, zPer, baseSeed + 503u, warpOct),
        warp_fbm(p3 + vec2(6.9, 4.1), z, xyPer, zPer, baseSeed + 601u, warpOct)
      );
    }
  }
  float f = warp_fbm(pos + u_warpStrength * shift, z, xyPer, zPer, baseSeed + 709u, u_octaves);
  float v = clamp(f * 0.72 + 0.5, 0.0, 1.0);
  return vec4(v, v, v, 1.0);
}
`,
});
