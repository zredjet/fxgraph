import { defineNode, p } from "../define";

// 輝度しきい値連動の決定的ピクセルソートフィルタ（Wave 15）。
// 走査線ごとの決定区間内で、輝度帯に該当する連続画素列を 1 対 1 置換（厳密ランク選択）でソートする。
export default defineNode({
  type: "filter.pixelSort",
  summary:
    "指定した輝度帯（minLuma〜maxLuma）の連続画素を 4 方向へ決定的にソート流しするピクセルソートフィルタ。デジタル崩壊・ワープ消失・サイバーグリッチ演出を 1 パスで作れる",
  inputs: {
    in: { doc: "元の画像。輝度帯に合う画素をソートして流す" },
  },
  params: {
    direction: p.enum({
      default: "right",
      options: ["right", "left", "down", "up"],
      doc: "ソートの向き。明るい画素が流れる方向",
    }),
    minLuma: p.number({ default: 0.15, hardMin: 0, hardMax: 1, doc: "最小輝度。ソート対象に含める明るさの下限" }),
    maxLuma: p.number({ default: 0.92, hardMin: 0, hardMax: 1, doc: "最大輝度。ソート対象に含める明るさの上限" }),
    lengthPx: p.int({ default: 20, hardMin: 2, hardMax: 32, min: 4, max: 32, unit: "px", doc: "ソート幅（px）。連続して並べ替える最大長さ" }),
    strength: p.number({ default: 1.0, hardMin: 0, hardMax: 1, doc: "適用量。0 で元のまま、1 で完全にソート" }),
    reverse: p.bool({ default: false, doc: "暗い順へ反転。オンにすると明るい画素が手前側へ集まる" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると行ごとのソート区間の区切りが変わる" }),
  },
  example: { direction: "right", minLuma: 0.15, maxLuma: 0.9, lengthPx: 22, strength: 1.0, seed: 3 },
  fragment: /* glsl */ `
bool ps_inBand(vec4 c, float minLuma, float maxLuma) {
  if (c.a <= 0.05) return false;
  float luma = fx_scalar(c) / max(c.a, 1e-4);
  return luma >= minLuma && luma <= maxLuma;
}

float ps_key(vec4 c, int idx) {
  float luma = fx_scalar(c) / max(c.a, 1e-4);
  return luma + float(idx) * 1e-5;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  if (u_strength <= 1e-4 || !ps_inBand(src, u_minLuma, u_maxLuma)) return src;

  vec2 invSize = 1.0 / max(u_size, vec2(1.0));
  bool vertical = (u_direction == DIRECTION_DOWN || u_direction == DIRECTION_UP);
  bool flipDir = (u_direction == DIRECTION_LEFT || u_direction == DIRECTION_UP);
  vec2 axis = vertical ? vec2(0.0, 1.0) : vec2(1.0, 0.0);
  int cellStep = u_lengthPx > 32 ? int(ceil(float(u_lengthPx) / 32.0)) : 1;
  int effLen = u_lengthPx > 32 ? int(floor(float(u_lengthPx) / float(cellStep) + 0.5)) : u_lengthPx;
  int lineIdx = int(floor(vertical ? (uv.x * u_size.x) : (uv.y * u_size.y))) / cellStep;
  int pxCoord = int(floor(vertical ? (uv.y * u_size.y) : (uv.x * u_size.x))) / cellStep;
  int axisLen = (int(vertical ? u_size.y : u_size.x) + cellStep - 1) / cellStep;

  uint baseSeed = fx_hash(uint(u_seed) + 0x517cc1b7u);
  float rSpan = fx_hashToFloat(fx_hash3(ivec3(lineIdx, 1, 0), baseSeed));
  float rOff = fx_hashToFloat(fx_hash3(ivec3(lineIdx, 2, 0), baseSeed));
  int span = clamp(int(floor(float(effLen) * (0.55 + 0.45 * rSpan) + 0.5)), 2, 32);
  int phaseOff = int(floor(rOff * float(span)));

  // 同じ行・同じバケットに属する画素は完全に同じ開始位置を共有し、1 対 1 置換を保証する。
  int shifted = pxCoord + phaseOff;
  int bucketStart = shifted - ((shifted % span + span) % span) - phaseOff;
  int posInBucket = pxCoord - bucketStart;

  float keys[32];
  bool valid[32];
  for (int i = 0; i < 32; i++) {
    valid[i] = false;
    keys[i] = 0.0;
  }

  for (int i = 0; i < 32; i++) {
    if (i >= span) break;
    int c = bucketStart + i;
    if (c < 0 || c >= axisLen) continue;
    vec2 sUv = uv + axis * float((c - pxCoord) * cellStep) * invSize;
    vec4 sc = texture(u_in, clamp(sUv, vec2(0.0), vec2(1.0)));
    if (ps_inBand(sc, u_minLuma, u_maxLuma)) {
      valid[i] = true;
      keys[i] = ps_key(sc, i);
    }
  }

  // 現在画素を含む連続した有効区間 [runL, runR] を特定する。
  int runL = posInBucket;
  for (int step = 1; step < 32; step++) {
    int j = posInBucket - step;
    if (j < 0 || !valid[j]) break;
    runL = j;
  }
  int runR = posInBucket;
  for (int step = 1; step < 32; step++) {
    int j = posInBucket + step;
    if (j >= span || !valid[j]) break;
    runR = j;
  }

  if (runL == runR) return src;
  bool desc = (u_reverse != flipDir);
  int targetRank = desc ? (runR - posInBucket) : (posInBucket - runL);

  int bestJ = posInBucket;
  for (int j = 0; j < 32; j++) {
    if (j < runL || j > runR) continue;
    int rank = 0;
    float kj = keys[j];
    for (int m = 0; m < 32; m++) {
      if (m < runL || m > runR) continue;
      if (keys[m] < kj) rank++;
    }
    if (rank == targetRank) {
      bestJ = j;
      break;
    }
  }

  vec2 targetUv = clamp(uv + axis * float((bestJ - posInBucket) * cellStep) * invSize, vec2(0.0), vec2(1.0));
  vec4 sorted = texture(u_in, targetUv);
  return mix(src, sorted, u_strength);
}
`,
});
