// ガウスぼかし。filter.blur と filter.glow が使う。

import type { RenderContext, Tex } from "../define";

// 1 方向のガウスぼかし。横、縦の順に 2 回かける。
// σ は radiusPx の半分。±3σ（radiusPx の 1.5 倍）で打ち切り、重みの合計で割る。
const BLUR = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_direction;
uniform float u_radiusPx;

vec4 node(vec2 uv) {
  float sigma = u_radiusPx * 0.5;
  int reach = int(ceil(u_radiusPx * 1.5));
  vec2 stepUv = u_direction / u_size;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -reach; i <= reach; i++) {
    float x = float(i) / sigma;
    float weight = exp(-0.5 * x * x);
    sum += texture(u_src, uv + stepUv * float(i)) * weight;
    total += weight;
  }
  return sum / total;
}
`;

// ストライド付き 1 方向ガウスぼかし。前段の帯域制限プレぼかしと組み合わせて 90.5px 超の大半径を
// 少ないパス数・最小の VRAM（常時 2 テクスチャ）でエイリアシングなく描画する。
const BLUR_STRIDED = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_direction;
uniform float u_radiusPx;
uniform float u_stepPx;

vec4 node(vec2 uv) {
  float sigma = u_radiusPx * 0.5;
  int reach = int(ceil((u_radiusPx * 1.5) / u_stepPx));
  vec2 stepUv = (u_direction * u_stepPx) / u_size;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -reach; i <= reach; i++) {
    float x = (float(i) * u_stepPx) / sigma;
    float weight = exp(-0.5 * x * x);
    sum += texture(u_src, uv + stepUv * float(i)) * weight;
    total += weight;
  }
  return sum / total;
}
`;

function blurPair(
  ctx: Pick<RenderContext, "pass" | "release">,
  source: Tex,
  radiusPx: number,
  stepPx: number,
  releaseSource: boolean,
): Tex {
  const horizontal =
    stepPx === 1
      ? ctx.pass(BLUR, { u_direction: [1, 0], u_radiusPx: radiusPx }, { u_src: source })
      : ctx.pass(BLUR_STRIDED, { u_direction: [1, 0], u_radiusPx: radiusPx, u_stepPx: stepPx }, { u_src: source });
  if (releaseSource) ctx.release?.(source);
  const vertical =
    stepPx === 1
      ? ctx.pass(BLUR, { u_direction: [0, 1], u_radiusPx: radiusPx }, { u_src: horizontal })
      : ctx.pass(BLUR_STRIDED, { u_direction: [0, 1], u_radiusPx: radiusPx, u_stepPx: stepPx }, { u_src: horizontal });
  ctx.release?.(horizontal);
  return vertical;
}

/** gaussianBlur が扱える半径の上限（px）。これより大きいと、ストライド（2 の levels 乗）が 32 ビットの整数に収まらない。 */
const MAX_BLUR_RADIUS_PX = 64 * 2 ** 30;

/**
 * 半径が max を超えたら、エラーにする（無限大を含む）。半径からパスの数を決める処理が、終わらなくなるため。
 * 検証が調べるのは、フレーム（連番ではコマ）の時刻だけ。substeps で区切った途中の時刻では、0 での割り算が残り、
 * 無限大か、10 の 16 乗のような値になることがある（SPEC 14.2）。
 */
export function limitRadius(radiusPx: number, max: number): void {
  if (radiusPx > max) {
    throw new Error(
      `半径が大きすぎます（${radiusPx.toPrecision(3)} px）。式に、0 か、0 に近い数での割り算がないか確認します。substeps で区切った、フレームとフレームの間の時刻でも計算します。`,
    );
  }
}

/**
 * source をぼかしたテクスチャを返す。radiusPx が 0 以下なら、source をそのまま返す。
 * - `radiusPx <= 64`: 従来の厳密 2 パス（100% バイト互換）。
 * - `64 < radiusPx <= 64 * √2`: 2 回連続ガウス（分散の和、従来の bloom 広域ぼかしと互換）。
 * - `radiusPx > 64 * √2`: 2 倍ごとの帯域制限プレぼかし＋ストライドガウス（上限キャップなし・中間 VRAM 常時 2 枚）。
 */
export function gaussianBlur(ctx: Pick<RenderContext, "pass" | "release">, source: Tex, radiusPx: number): Tex {
  if (radiusPx <= 0) return source;
  limitRadius(radiusPx, MAX_BLUR_RADIUS_PX);
  if (radiusPx <= 64) {
    return blurPair(ctx, source, radiusPx, 1, false);
  }
  const twoPassMax = 64 * Math.SQRT2;
  if (radiusPx <= twoPassMax) {
    const step = radiusPx / Math.SQRT2;
    const mid = blurPair(ctx, source, step, 1, false);
    return blurPair(ctx, mid, step, 1, true);
  }

  // 2^k ストライドで最終パスが 64 タップ基準内に収まるよう段階的に帯域制限する（1px 輝点でもリンギングゼロ）。
  const levels = Math.max(1, Math.ceil(Math.log2(radiusPx / 64)));
  let cur = source;
  let ownsCur = false;
  let usedVar = 0;
  for (let lv = 0; lv < levels; lv++) {
    const stride = 1 << lv;
    const preRadius = 2.5 * stride;
    cur = blurPair(ctx, cur, preRadius, stride, ownsCur);
    ownsCur = true;
    usedVar += preRadius * preRadius;
  }
  const finalStride = 1 << levels;
  const remRadius = Math.sqrt(Math.max(1, radiusPx * radiusPx - usedVar));
  return blurPair(ctx, cur, remRadius, finalStride, ownsCur);
}
