import { defineNode, p } from "../define";

export default defineNode({
  type: "noise.voronoi",
  summary: "セル状のノイズ（ボロノイ）。出力は不透明なグレースケール。mode で、点からの距離（泡、うろこ）、セルの境界（ひび、氷、網目）、セルごとの乱数（モザイク、結晶）を選ぶ",
  inputs: {},
  params: {
    scale: p.number({ default: 6, min: 0.5, max: 64, doc: "短辺あたりのセルの数。大きいほど細かい。模様の位置は、キャンバスの左上が基準（noise.fbm と同じ）。scale を変えると、左上を中心にセルが伸び縮みするので、キャンバスの中央の図形に掛かるセルの並びも変わる。図形の大きさを params で変えるときは、\"2.4 / $size\" のように反比例させると、図形に対するセルの細かさが保たれる" }),
    mode: p.enum({
      default: "distance",
      options: ["distance", "edge", "cell"],
      doc: "出力する値。distance は最も近い点からの距離（点で 0、境界に向けて明るい。セルの幅を 1 とする距離で、最大でも 0.7 ほど。filter.threshold の invert で level 0.1 にすると、点のまわりの小さな粒になる）。edge は境界で 0 になる値（同じくセルの幅が 1。filter.threshold の invert で level 0.05 前後にすると、1〜2px の線になり、ひびや網目になる）。cell はセルごとに一様な乱数（0〜1。distort.displace の map にすると区画ごとにずれて割れ、filter.dissolve の map にすると区画ごとに消える）",
    }),
    jitter: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "点の散らばり。0 で正方形の格子、1 で不規則" }),
    offset: p.vec2({ default: [0, 0], doc: "模様の位置（短辺を 1.0 とする長さ）。動かすと流れる。正で右、下へ動く" }),
    evolve: p.number({ default: 0, min: 0, max: 10, doc: "点の動き。点がそれぞれ小さな円を描いて動く。1 で 1 周して元に戻るので、loop: true の素材では 0 から 1（か整数）まで動かす" }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると別の模様になる" }),
    tile: p.bool({ default: false, doc: "模様の端をつなげる（キャンバスの左右、上下で、模様がつながる。scale は整数個に丸める）。noise.fbm の tile と同じ" }),
  },
  example: { scale: 5, mode: "edge", evolve: { from: 0, to: 1 }, seed: 3 },
  fragment: /* glsl */ `
// セル cell の中の点の位置（0〜1）。jitter で中央からの散らばりを決め、evolve で小さな円を描かせる。
vec2 featurePoint(vec2 cell, vec2 period, int seed, float evolve, float jitter) {
  uint h = fx_hash3(fx_wrapCell(vec3(cell, 0.0), vec3(period, 0.0)), uint(seed));
  vec2 base = vec2(fx_hashToFloat(h), fx_hashToFloat(fx_hash(h)));
  float phase = fx_hashToFloat(fx_hash(h + 0x9e3779b9u));
  float turn = 2.0 * FX_PI * (phase + evolve);
  // 点は、セルの中央寄りの位置を中心に、半径 0.25 の円を描く。常にセルの中（0〜1）に収まる。
  vec2 moved = 0.5 + (base - 0.5) * 0.5 + 0.25 * vec2(cos(turn), sin(turn));
  return mix(vec2(0.5), moved, jitter);
}

vec4 node(vec2 uv) {
  vec2 q;
  vec2 period = vec2(0.0);
  if (u_tile) {
    period = max(vec2(1.0), floor(u_scale * u_size / fx_shortSide() + 0.5));
    q = (uv - fx_unitToUv(u_offset)) * period;
  } else {
    q = (fx_unit(uv) - u_offset) * u_scale;
  }
  vec2 cell = floor(q);
  vec2 f = q - cell;

  // 最も近い点と、2 番目に近い点を探す。
  float first = 8.0;
  float second = 8.0;
  vec2 nearestCell = cell;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 neighbor = vec2(float(x), float(y));
      vec2 toPoint = neighbor + featurePoint(cell + neighbor, period, u_seed, u_evolve, u_jitter) - f;
      float d = dot(toPoint, toPoint);
      if (d < first) {
        second = first;
        first = d;
        nearestCell = cell + neighbor;
      } else if (d < second) {
        second = d;
      }
    }
  }

  float v;
  if (u_mode == MODE_CELL) {
    uint h = fx_hash3(fx_wrapCell(vec3(nearestCell, 1.0), vec3(period, 0.0)), uint(u_seed) + 0x85ebca6bu);
    v = fx_hashToFloat(h);
  } else if (u_mode == MODE_EDGE) {
    // 境界で 0 になる値。2 番目に近い点までの距離から、最も近い点までの距離を引く。
    v = clamp(sqrt(second) - sqrt(first), 0.0, 1.0);
  } else {
    v = clamp(sqrt(first), 0.0, 1.0);
  }
  return vec4(v, v, v, 1.0);
}
`,
});
