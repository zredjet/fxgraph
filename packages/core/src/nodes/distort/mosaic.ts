import { defineNode, p } from "../define";

// Voronoi ステンドグラス／クリスタル屈折モザイク（Wave 19）。
// 破片を飛ばさずに Voronoi セル単位で UV 屈折・フラット色サンプリング・結晶ファセット境界線を与える。

export default defineNode({
  type: "distort.mosaic",
  summary: "Voronoi 結晶セル単位で屈折・ステンドグラス化・ファセット境界線を加える。氷結・石化・空間ひび割れに使う",
  inputs: {
    in: { doc: "モザイク屈折させる画像" },
  },
  params: {
    cells: p.number({
      default: 12,
      min: 3,
      max: 48,
      hardMin: 2,
      hardMax: 80,
      animatable: true,
      doc: "結晶の細かさ。大きいほど細かいファセットになる",
    }),
    jitter: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: true,
      doc: "形の不規則さ。0 で四角タイル、1 で有機的な結晶破片になる",
    }),
    refract: p.number({
      default: 0.03,
      min: 0,
      max: 0.12,
      hardMin: 0,
      hardMax: 0.25,
      animatable: true,
      doc: "屈折のずれ量。セルごとに画像を屈折させる強さ",
    }),
    cellSample: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: true,
      doc: "セル単色化の強さ。1 に近いほどステンドグラス風のフラットな色面になる",
    }),
    edgeWidth: p.number({
      default: 0.06,
      min: 0,
      max: 0.2,
      hardMin: 0,
      hardMax: 0.35,
      animatable: true,
      doc: "境界線の太さ。結晶の合わせ目・目地ラインの幅",
    }),
    edgeColor: p.color({
      default: "#ffffff80",
      animatable: true,
      doc: "境界線の色。ハイライトやステンドグラス鉛線の色",
    }),
    edgeMode: p.enum({
      default: "highlight",
      options: ["highlight", "darken", "color"],
      doc: "境界の描き方。highlight は結晶の反射光、darken は暗い鉛線、color は指定色へ置換",
    }),
    seed: p.int({
      default: 3,
      min: 0,
      max: 9999,
      hardMin: 0,
      doc: "結晶の種。ファセットの割れ方を決めるシード",
    }),
  },
  example: { cells: 14, refract: 0.035, cellSample: 0.5, edgeWidth: 0.07, edgeMode: "highlight" },
  fragment: /* glsl */ `
vec2 ms_cellOffset(ivec2 cell, uint seed) {
  uint h1 = fx_hash3(ivec3(cell, 11), seed);
  uint h2 = fx_hash3(ivec3(cell, 29), seed + 97u);
  return vec2(fx_hashToFloat(h1), fx_hashToFloat(h2));
}

vec4 node(vec2 uv) {
  vec2 unitP = fx_unit(uv);
  float scale = max(u_cells, 2.0);
  vec2 p = unitP * scale;
  ivec2 base = ivec2(floor(p));
  vec2 frac = p - vec2(base);
  uint seed = uint(max(u_seed, 0));

  float minD = 1e5;
  vec2 bestR = vec2(0.0);
  ivec2 bestCell = base;

  // 1 パス目: 最近接 Voronoi 母点を探索
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 g = ivec2(dx, dy);
      ivec2 cell = base + g;
      vec2 rnd = ms_cellOffset(cell, seed);
      vec2 pt = vec2(g) + mix(vec2(0.5), rnd, clamp(u_jitter, 0.0, 1.0));
      vec2 r = pt - frac;
      float d2 = dot(r, r);
      if (d2 < minD) {
        minD = d2;
        bestR = r;
        bestCell = cell;
      }
    }
  }

  // 2 パス目: 厳密ユークリッド垂直二等分線までの距離（均一太さのファセット境界）
  float edgeDist = 1e5;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 g = ivec2(dx, dy);
      ivec2 cell = base + g;
      if (cell.x == bestCell.x && cell.y == bestCell.y) continue;
      vec2 rnd = ms_cellOffset(cell, seed);
      vec2 pt = vec2(g) + mix(vec2(0.5), rnd, clamp(u_jitter, 0.0, 1.0));
      vec2 r = pt - frac;
      vec2 diff = r - bestR;
      float len = length(diff);
      if (len > 1e-5) {
        float dist = dot(0.5 * (bestR + r), diff / len);
        edgeDist = min(edgeDist, dist);
      }
    }
  }

  vec2 bestRnd = ms_cellOffset(bestCell, seed);
  vec2 cellCenterUnit = (vec2(bestCell) + mix(vec2(0.5), bestRnd, clamp(u_jitter, 0.0, 1.0))) / scale;
  vec2 cellCenterUv = fx_unitToUv(cellCenterUnit);

  // セルごとの決定的な屈折方向ベクトル
  vec2 refractDir = (bestRnd - 0.5) * 2.0;
  vec2 refractedUv = uv + fx_unitToUv(refractDir * u_refract);
  vec2 sampleUv = mix(refractedUv, cellCenterUv, clamp(u_cellSample, 0.0, 1.0));

  vec4 col = (sampleUv.x >= 0.0 && sampleUv.x <= 1.0 && sampleUv.y >= 0.0 && sampleUv.y <= 1.0)
    ? texture(u_in, sampleUv)
    : vec4(0.0);

  if (col.a <= 1e-5 || u_edgeWidth <= 1e-5) return col;

  // ファセットごとのわずかな明暗揺らぎで結晶の面立ちを出す
  float facetTilt = (bestRnd.x - 0.5) * 0.16 * clamp(u_cellSample + 0.3, 0.0, 1.0);
  vec3 rgb = clamp(col.rgb + facetTilt * col.a, 0.0, 1.5);

  float edgeMask = 1.0 - smoothstep(0.0, max(u_edgeWidth, 0.002), edgeDist);
  float ecA = u_edgeColor.a * edgeMask;
  vec3 ecStraight = u_edgeColor.a > 1e-5 ? (u_edgeColor.rgb / u_edgeColor.a) : vec3(1.0);

  if (u_edgeMode == 0) {
    // highlight: 結晶の稜線ハイライトを加算
    rgb = rgb + ecStraight * ecA * col.a;
  } else if (u_edgeMode == 1) {
    // darken: ステンドグラスの鉛線のように暗く締める
    rgb = mix(rgb, rgb * (1.0 - ecA * 0.85), edgeMask);
  } else {
    // color: 境界を指定色へ置換
    rgb = mix(rgb, ecStraight * col.a, ecA);
  }

  return vec4(rgb, col.a);
}
`,
});
