import { defineNode, p } from "../define";

// ボロノイ破片粉砕ディストーション（Wave 13）。
// 任意の入力画像・スプライトを Voronoi セルごとに剛体破片へ分割し、拡散・回転・重力落下・フェードアウトさせる。
export default defineNode({
  type: "distort.shatter",
  summary:
    "入力画像をボロノイ破片に分割して爆散・回転・落下させる破砕変形。氷や結晶の破壊、ボス撃破・キャラの粉砕消滅、ガラス割れの演出を 1 ノードで作る",
  inputs: {
    in: { doc: "元の画像。粉砕する画像・スプライト" },
  },
  params: {
    cells: p.number({ default: 6, hardMin: 2, hardMax: 24, min: 3, max: 14, doc: "破片の細かさ（短辺あたりのセル数）。大きいほど細かい破片になる" }),
    progress: p.number({ default: 0.35, hardMin: 0, hardMax: 1, doc: "破砕の進行度。0 で元のまま、1 で最大距離まで飛散する（tween や t で動かす）" }),
    spread: p.number({ default: 0.42, hardMin: 0, hardMax: 2, min: 0, max: 1.2, doc: "中心からの飛散距離（短辺を 1.0 とする長さ）" }),
    gravity: p.number({ default: 0.35, min: -2, max: 2, doc: "破片に掛かる重力。正で下へ落ち、負で上へ舞い上がる" }),
    spin: p.number({ default: 180, min: -720, max: 720, unit: "deg", doc: "破片の最大回転角（度）。破片ごとに −spin〜＋spin で回転する" }),
    center: p.vec2({ default: [0.5, 0.5], doc: "爆心（UV）。ここを中心に放射状に破片が飛び散る" }),
    edgeGap: p.number({ default: 0.03, hardMin: 0, hardMax: 0.35, min: 0, max: 0.15, doc: "破片どうしの割れ目の幅。0 で隙間なく噛み合い、上げると亀裂がはっきり出る" }),
    fade: p.number({ default: 0.55, hardMin: 0, hardMax: 1, doc: "破片の消えやすさ。進行に伴うフェード量。0 で消えず、1 で progress=1 付近でほぼ消える" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると割れ方と飛び方が変わる" }),
  },
  example: {
    cells: 6,
    progress: { from: 0, to: 1, ease: "outCubic" },
    spread: 0.38,
    gravity: 0.45,
    spin: 220,
    edgeGap: 0.04,
    fade: 0.8,
    seed: 2,
  },
  gizmos: [{ kind: "point", param: "center", label: "爆心" }],
  fragment: /* glsl */ `
vec2 shatter_site(vec2 cid, uint baseSeed, float cells) {
  uint h = fx_hash3(ivec3(int(cid.x), int(cid.y), 0), baseSeed);
  float rx = fx_hashToFloat(h);
  float ry = fx_hashToFloat(fx_hash(h + 0x9e3779b9u));
  return (cid + 0.16 + 0.68 * vec2(rx, ry)) / cells;
}

vec4 node(vec2 uv) {
  if (u_progress <= 1e-5 && u_edgeGap <= 1e-5) {
    return texture(u_in, uv);
  }
  uint baseSeed = fx_hash(uint(u_seed) + 0x6a09e667u);
  vec2 p = fx_unit(uv);
  vec2 c = fx_unit(u_center);
  float invCells = 1.0 / u_cells;
  float gravY = 0.5 * u_gravity * u_progress * u_progress;

  // 逆探索の起点セルを概算する（重力と平均的な放射拡散を差し戻す）。
  vec2 pApprox = p - vec2(0.0, gravY);
  vec2 relApprox = pApprox - c;
  float rApprox = length(relApprox);
  if (rApprox > 1e-4) {
    pApprox -= (relApprox / rApprox) * min(rApprox, u_spread * u_progress * 0.85);
  }
  vec2 baseCell = floor(pApprox * u_cells);
  float aa = 1.25 / fx_shortSide();
  float gapUnit = u_edgeGap * invCells;

  vec4 bestCol = vec4(0.0);
  float bestZ = -1.0;

  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      vec2 cid = baseCell + vec2(float(dx), float(dy));
      vec2 site = shatter_site(cid, baseSeed, u_cells);
      uint h = fx_hash3(ivec3(int(cid.x), int(cid.y), 1), baseSeed);
      float rSpd = 0.55 + 0.9 * fx_hashToFloat(h);
      float rSpin = fx_hashToFloat(fx_hash(h + 0x85ebca6bu)) * 2.0 - 1.0;
      float rFade = 0.72 + 0.56 * fx_hashToFloat(fx_hash(h + 0xc2b2ae35u));
      float zOrder = fx_hashToFloat(fx_hash(h + 0x27d4eb2fu));

      vec2 toSite = site - c;
      float distC = length(toSite);
      vec2 dir = distC > 1e-4 ? (toSite / distC) : vec2(cos(rSpin * FX_PI), sin(rSpin * FX_PI));
      vec2 disp = dir * (u_spread * rSpd * u_progress) + vec2(0.0, gravY);
      vec2 movedSite = site + disp;
      if (length(p - movedSite) > 1.48 * invCells) continue;

      float deg = u_spin * rSpin * u_progress;
      vec2 origP = site + fx_rotate(p - movedSite, -deg);

      // origP が本当にこのセル cid のボロノイ領域内にあるか厳密判定する。
      float minBisector = 1e9;
      for (int ny = -1; ny <= 1; ny++) {
        for (int nx = -1; nx <= 1; nx++) {
          if (nx == 0 && ny == 0) continue;
          vec2 otherSite = shatter_site(cid + vec2(float(nx), float(ny)), baseSeed, u_cells);
          vec2 mid = 0.5 * (site + otherSite);
          vec2 axis = normalize(site - otherSite);
          float distToEdge = dot(origP - mid, axis);
          minBisector = min(minBisector, distToEdge);
        }
      }
      if (minBisector <= gapUnit - aa) continue;

      vec2 srcUv = fx_unitToUv(origP);
      if (srcUv.x < 0.0 || srcUv.y < 0.0 || srcUv.x > 1.0 || srcUv.y > 1.0) continue;
      vec4 sampled = texture(u_in, srcUv);
      if (sampled.a <= 1e-4) continue;

      float edgeMask = smoothstep(gapUnit - aa, gapUnit + aa, minBisector);
      float fadeOut = 1.0 - clamp(u_progress * u_fade * rFade, 0.0, 1.0);
      vec4 shardCol = sampled * (edgeMask * fadeOut);
      if (shardCol.a > 1e-4 && zOrder >= bestZ) {
        bestZ = zOrder;
        bestCol = shardCol;
      }
    }
  }
  return bestCol;
}
`,
});
