import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.displace",
  summary: "map の値で in をずらして、形をゆがめる。map には noise.fbm をつなぐ。ゆがみの細かさは map の模様の大きさで決まる（noise.fbm の scale が小さいと全体が大きくたわみ、大きいと輪郭が細かく波打つ）",
  inputs: {
    in: { doc: "ずらす画像" },
    map: { doc: "ずらし量の元になる画像。値 0.5 がずれなし。noise.fbm が向く（図形をつなぐと、図形の外は全体が一方向にずれる）。noise.voronoi の cell をつなぐと、区画ごとに別の向きへずれて、割れて崩れる表現になる", wrap: "mirror" },
  },
  params: {
    amount: p.number({
      default: 0.05,
      min: 0,
      max: 0.5,
      doc: "最大のずれ（短辺を 1.0 とする長さ）。横のずれは、その位置の map の値で決まる。縦のずれは、そこから右へキャンバスの幅の 0.37、下へ高さの 0.61 だけ離れた位置の map の値で決まる（端を越えたら折り返す）。どちらも (値 − 0.5) × 2 × amount。別々の場所を読むので、ずれる向きは場所ごとに変わる。縦の線を横へ折り曲げるような使い方では、横のずれだけが形を決める。絵は、amount より遠くへは動かない（各画素が、amount 以内の離れた位置の in を読むだけ）。map が noise.voronoi の cell なら、区画ごとに平行にずれるだけで、回ったり、飛んだりはしない。横のずれは区画ごとに一定、縦のずれは離れた位置の区画で決まるので、1 つの区画が 2〜3 片に分かれてずれることがある。飛び散る破片は、particle.emit で追加する。map の模様が図形より大きいと、輪郭が乱れるのではなく、図形ごと動く。輪郭を乱したいときは、map の scale を上げる",
    }),
  },
  example: { amount: 0.04 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  // x 方向と y 方向で、map の違う場所を読む。同じ場所を読むと斜め一方向にしかずれない。
  // ずらした先がキャンバスの外に出た部分は、折り返して読む（入力の wrap が mirror）。
  // 繰り返しで読むと、周期的でない map の端と端がつながらず、x = 0.63 と y = 0.39 にまっすぐな段差が出る。
  float dx = fx_scalar(texture(u_map, uv)) - 0.5;
  float dy = fx_scalar(texture(u_map, uv + vec2(0.37, 0.61))) - 0.5;
  vec2 shift = vec2(dx, dy) * 2.0 * u_amount;
  return texture(u_in, uv + fx_unitToUv(shift));
}
`,
});
