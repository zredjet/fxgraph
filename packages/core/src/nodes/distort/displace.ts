import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.displace",
  summary: "map の値で in をずらして、形をゆがめる。map には noise.fbm をつなぐ。ゆがみの細かさは map の模様の大きさで決まる（noise.fbm の scale が小さいと全体が大きくたわみ、大きいと輪郭が細かく波打つ）",
  inputs: {
    in: { doc: "ずらす画像" },
    map: { doc: "ずらし量の元になる画像。値 0.5 がずれなし。noise.fbm が向く（図形をつなぐと、図形の外は全体が一方向にずれる）。noise.voronoi の cell をつなぐと、区画ごとに別の向きへずれて、割れて崩れる表現になる", wrap: "mirror" },
  },
  params: {
    amount: p.number({ default: 0.05, min: 0, max: 0.5, doc: "最大のずれ（短辺を 1.0 とする長さ）。ずれる向きは場所ごとに変わる（x 方向と y 方向で、map の別々の場所の値を使う）。map の模様が図形より大きいと、輪郭が乱れるのではなく、図形ごと動く。輪郭を乱したいときは、map の scale を上げる" }),
  },
  example: { amount: 0.04 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  // x 方向と y 方向で、map の違う場所を読む。同じ場所を読むと斜め一方向にしかずれない。
  // ずらした先がキャンバスの外に出た分は、折り返して読む（入力の wrap が mirror）。
  // 繰り返しで読むと、周期的でない map の端と端がつながらず、x = 0.63 と y = 0.39 にまっすぐな段差が出る。
  float dx = fx_scalar(texture(u_map, uv)) - 0.5;
  float dy = fx_scalar(texture(u_map, uv + vec2(0.37, 0.61))) - 0.5;
  vec2 shift = vec2(dx, dy) * 2.0 * u_amount;
  return texture(u_in, uv + fx_unitToUv(shift));
}
`,
});
