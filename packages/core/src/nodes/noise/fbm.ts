import { defineNode, p } from "../define";

export default defineNode({
  type: "noise.fbm",
  summary: "フラクタルノイズ。出力は不透明なグレースケール。値は 0.5 を中心に 0〜1 のほぼ全域へ広がる（9 割が 0.2〜0.8）。distort.displace の map や、color.ramp で色を付けて炎や煙に",
  inputs: {},
  params: {
    scale: p.number({ default: 4, min: 0.1, max: 64, doc: "短辺あたりの模様の数。大きいほど細かい。模様の位置は、キャンバスの左上が基準。図形の大きさを params で変えるときは、\"1.2 / $size\" のように反比例させると、図形に対する模様の細かさが保たれる（模様そのものは変わる）" }),
    stretch: p.vec2({ default: [1, 1], doc: "模様を引き伸ばす倍率（[横, 縦]）。[6, 1] で横に長い筋になる。筋のあるノイズを distort.polar で巻くと、弧に沿った筋や放射状の筋になる" }),
    octaves: p.int({ default: 4, hardMin: 1, hardMax: 8, doc: "重ねる回数。多いほど細部が増える" }),
    offset: p.vec2({ default: [0, 0], doc: "模様の位置（短辺を 1.0 とする長さ）。動かすと流れる。正で右、下へ動く" }),
    evolve: p.number({ default: 0, min: 0, max: 10, doc: "模様そのものの変化。動かすと沸き立つ。1 増えると別の模様になる。1 フレームに 0.03〜0.06 ほど動かすと、ゆっくり沸く。0.1 を超えると、フレームごとに形が跳んで見える" }),
    depth: p.number({
      default: 0,
      min: -1,
      max: 1,
      doc: "奥行き方向の位置（短辺を 1.0 とする長さ）。image.volume の断面で使い、\"(z - 0.5) * 立体の高さ\" を渡すと、縦にも横と同じ細かさの模様になる。evolve に z を渡すと、細かい凹凸だけが縦に伸びて筋になる。evolveLoop と一緒に使うと、奥行き方向にも同じ周期で繰り返す",
    }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると別の模様になる" }),
    tile: p.bool({
      default: false,
      doc: "模様の端をつなげる（キャンバスの左右、上下で、模様がつながる。scale は、キャンバスにちょうど整数個の模様が入るように丸める）。正方形のキャンバスなら、offset を整数だけ動かすと元の模様に戻るので、loop: true の素材で模様を流せる。distort.polar で円に巻くときも継ぎ目が出ない",
    }),
    evolveLoop: p.int({
      default: 0,
      hardMin: 0,
      hardMax: 64,
      doc: "変化が一周する値。0 以外にすると、evolve がこの値で一周して元の模様に戻る。loop: true の素材で沸き立たせるときに、evolve を 0 からこの値まで動かす。2 以上にする（1 ではほとんど変化しない）。フレーム数が少ないと速すぎるので、ゆっくり沸かせたいときは、これを使わずに evolve を式で往復させる（\"0.4 + 0.4 * sin(t * TAU)\"）",
    }),
  },
  example: { scale: 6, offset: { from: [0, 0], to: [0, -0.5] }, evolve: { from: 0, to: 1 }, seed: 7 },
  fragment: /* glsl */ `
// fx_fbm と同じ計算で、奥行きの位置だけを、オクターブごとに 2 倍の細かさで進める。evolve は、どのオクターブでも同じ速さで進む。
float deepFbm(vec3 q, float depth, int octaves, uint seed, vec3 period) {
  float sum = 0.0;
  float amplitude = 0.5;
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amplitude * fx_gradientNoiseTiled(vec3(q.xy, q.z + depth), seed + uint(i) * 0x9e3779b9u, period);
    total += amplitude;
    amplitude *= 0.5;
    q.xy *= 2.0;
    depth *= 2.0;
    period.xy *= 2.0;
  }
  return clamp(0.5 + 0.5 * 2.8 * sum / total, 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec3 q;
  vec3 period = vec3(0.0, 0.0, float(u_evolveLoop));
  if (u_tile) {
    // キャンバスの幅と高さに、整数個の格子を割り当てる。
    vec2 cells = max(vec2(1.0), floor(u_scale * u_size / fx_shortSide() / u_stretch + 0.5));
    q = vec3((uv - fx_unitToUv(u_offset)) * cells, u_evolve);
    period.xy = cells;
  } else {
    q = vec3((fx_unit(uv) - u_offset) * u_scale / u_stretch, u_evolve);
  }
  float v = u_depth == 0.0 ? fx_fbm(q, u_octaves, uint(u_seed), period) : deepFbm(q, u_depth * u_scale, u_octaves, uint(u_seed), period);
  return vec4(v, v, v, 1.0);
}
`,
});
