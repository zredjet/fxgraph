import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

// 残像（SPEC 8.5）。前のフレームの自分の出力を、動かし、ぼかし、薄くしてから、今のフレームの絵と重ねる。
// 状態を持つ（SPEC 14.2）。フレーム 0 から順に計算する。

// 前のフレームの絵を、流し（u_shift）、広げて（u_zoom）読む。キャンバスの外は透明。
const CARRY = /* glsl */ `
uniform sampler2D u_prev;
uniform vec2 u_shift;
uniform float u_zoom;
uniform vec2 u_center;

vec4 node(vec2 uv) {
  // 出力の位置から、前のフレームでの位置を求める。
  vec2 source = (uv - fx_unitToUv(u_shift) - u_center) / u_zoom + u_center;
  if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) return vec4(0.0);
  return texture(u_prev, source);
}
`;

// 1 画素に満たないぼかし。隣の画素を u_side の重みで混ぜる。分散は 2 × u_side。
// ガウスぼかし（gaussian.ts）は、半径が 1 画素より小さいと、ほとんどぼけない。
const SOFTEN = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_direction;
uniform float u_side;

vec4 node(vec2 uv) {
  vec2 stepUv = u_direction / u_size;
  return texture(u_src, uv) * (1.0 - 2.0 * u_side) + (texture(u_src, uv + stepUv) + texture(u_src, uv - stepUv)) * u_side;
}
`;

const COMBINE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_trail;
uniform float u_fade;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  vec4 trail = texture(u_trail, uv);
  // 明るさ（いちばん大きい成分）を、1 フレームにつき u_fade ずつ下げる。色合いは変えない。
  // 一定の割合を掛ける方法（指数的に薄れる）は、すぐに暗くなるのに、見えない明るさのまま長く残る。
  float peak = max(max(trail.r, trail.g), max(trail.b, trail.a));
  trail *= peak > u_fade ? (peak - u_fade) / peak : 0.0;
  // max: 明るいほうを採る。
  if (u_mode == 1) return max(src, trail);
  // normal: 今の絵を、残像の上に重ねる。
  return src + trail * (1.0 - clamp(src.a, 0.0, 1.0));
}
`;

export default defineNode({
  type: "filter.trail",
  summary:
    "残像。前のフレームの絵を、薄くしながら残す。動く物の後ろに尾を引かせる（軌跡、流れ星、振った剣の残像、粒の尾）。残像を流し、広げ、ぼかすと、煙や炎のように尾がたなびく。前のフレームに依存する（フレーム 0 から順に計算する。ループ素材では、継ぎ目がつながるように、先頭の前に 2 周ぶんを計算しておく）",
  inputs: {
    in: { doc: "元の画像。動いている絵をつなぐ。止まっている絵は、同じ位置に残像が重なるだけで、変わらない" },
  },
  params: {
    length: p.number({
      default: 0.3,
      hardMin: 0,
      min: 0,
      max: 1,
      doc: "残像が残る長さ（全体の時間に対する割合）。0.3 なら、明るさ 1 の絵が、全体の 3 割の時間をかけて、一定の速さで薄れて消える。暗い部分ほど早く消えるので、縁のぼけた絵の残像は、先へ向かって細くなる（尾の形になる）。0 で残像なし。ループでない素材では、元の絵が消えてからこの時間が過ぎるまで、残像が残る（最後のフレームを空にするなら、元の絵を 1 − length までに消す）",
    }),
    drift: p.vec2({
      default: [0, 0],
      doc: "残像が流れる速さ（[横, 縦]。短辺を 1.0 とする長さ）。t が 0 から 1 へ進む間に、残像がこの距離だけ流れる。[0, -0.4] で上へ流れる（煙、炎）。[0, 0] なら、その場に残る",
    }),
    scale: p.number({
      default: 1,
      hardMin: 0.05,
      min: 0.25,
      max: 4,
      doc: "残像が広がる速さ。t が 0 から 1 へ進む間の拡大率。1 で変わらない。2 なら、center を中心に 2 倍へ広がっていく（衝撃、煙）。1 より小さければ、縮んでいく（吸い込まれる）",
    }),
    center: p.vec2({ default: [0.5, 0.5], doc: "広がる中心（UV）。scale が 1 なら使わない" }),
    blurPx: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 64,
      unit: "px",
      doc: "残像がぼける速さ（px）。古い残像ほどぼける。t が 0 から 1 へ進む間ずっと残った残像の、ぼかしの半径。0 でぼかさない（形のはっきりした残像）。8 前後で、煙のようにほどける",
    }),
    mode: p.enum({
      default: "normal",
      options: ["normal", "max"],
      doc: "今の絵と残像の重ね方。normal は、今の絵を残像の上に重ねる（色の付いた絵に向く）。max は明るいほうを採る（白い図形に尾を引かせて、後で color.ramp で色付けするときに向く。尾の先ほど暗いので、色の階調が尾に沿って並ぶ）",
    }),
    substeps: p.int({
      default: 4,
      hardMin: 1,
      hardMax: 16,
      doc: "1 フレームを区切る数。前のフレームとの間の時刻でも、元の絵を描いて残像に足す。速く動く絵の残像が、点々にならずにつながる。絵が 1 フレームに進む距離が、絵の大きさのこの倍数を超えると、点々になる（そのときは増やす）。増やした数だけ、このノードより前のノードを描く回数が増える。1 にすると、フレームごとの絵がそのまま残る（分身のような残像）",
    }),
  },
  example: { length: 0.4, mode: "max" },
  stateful: true,
  substeps: (params) => params.substeps,
  render(ctx) {
    const source = ctx.inputs.in;
    const { length, drift, scale, center, blurPx, mode } = ctx.params;
    const previous = ctx.previous;
    // 最初のフレームには、残像がない。残像を残さないときも、元の絵のまま。
    if (!previous || length <= 0) return source;

    const dt = ctx.dt;
    let trail = previous;
    const zoom = Math.pow(scale, dt);
    if (drift[0] !== 0 || drift[1] !== 0 || zoom !== 1) {
      trail = ctx.pass(CARRY, { u_shift: [drift[0] * dt, drift[1] * dt], u_zoom: zoom, u_center: center }, { u_prev: trail });
    }
    // ぼかしを重ねると、分散が加算される。1 フレームの半径を √dt 倍にすると、t が 1 進む間に、半径 blurPx のぼかしになる。
    const radius = blurPx * Math.sqrt(dt);
    if (radius > Math.SQRT2) {
      trail = gaussianBlur(ctx, trail, radius);
    } else if (radius > 0) {
      // ガウスぼかしの σ は半径の半分。同じ分散になる重み。
      const side = (radius * radius) / 8;
      const horizontal = ctx.pass(SOFTEN, { u_direction: [1, 0], u_side: side }, { u_src: trail });
      trail = ctx.pass(SOFTEN, { u_direction: [0, 1], u_side: side }, { u_src: horizontal });
    }
    // length の時間が過ぎると、明るさ 1 の絵が、ちょうど消える。
    return ctx.pass(COMBINE, { u_fade: dt / length, u_mode: mode }, { u_src: source, u_trail: trail });
  },
});
