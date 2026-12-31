import { defineNode, p } from "../define";

const DISSOLVE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_map;
uniform bool u_useMap;
uniform float u_amount;
uniform float u_softness;
uniform float u_edgeWidth;
uniform vec4 u_edgeColor;
uniform float u_scale;
uniform int u_seed;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  float m = u_useMap
    ? clamp(fx_scalar(texture(u_map, uv)), 0.0, 1.0)
    : fx_fbm(vec3(fx_unit(uv) * u_scale, 0.0), 4, uint(u_seed), vec3(0.0));
  // amount が 0 のときは全体が残り、1 のときは全体が消えるように、しきい値を動かす。
  float soft = max(u_softness, 1e-4);
  float threshold = mix(-soft, 1.0, u_amount);
  float keep = smoothstep(threshold, threshold + soft, m);
  // 消える境目の手前（まだ残っている側）を、edgeColor に染める。
  float edge = u_edgeWidth > 0.0 ? 1.0 - smoothstep(threshold + soft, threshold + soft + u_edgeWidth, m) : 0.0;
  edge *= u_edgeColor.a;
  vec4 burned = vec4(fx_straight(u_edgeColor) * src.a, src.a);
  return mix(src, burned, edge) * keep;
}
`;

export default defineNode({
  type: "filter.dissolve",
  summary: "像を、ノイズの模様に沿って虫食いのように消していく（ディゾルブ）。amount を 0 から 1 へ動かすと、穴があいて広がり、消える。爆発や煙の消え際、焼け落ちる、溶ける、現れる（1 から 0）など。全体を薄くする color.opacity より、消え方に質感が出る",
  inputs: {
    in: { doc: "消していく画像" },
    map: { doc: "消える順番を決める画像。暗い部分から先に消える。つながなければ、内蔵のノイズ（scale、seed）を使う", optional: true },
  },
  params: {
    amount: p.number({ default: 0.5, hardMin: 0, hardMax: 1, doc: "消す割合。0 で全部残り、1 で全部消える" }),
    softness: p.number({ default: 0.05, min: 0, max: 1, doc: "穴の縁のぼかし幅（ノイズの明るさの幅）。0 で硬い縁、大きいと全体がむらになって薄れる" }),
    edgeWidth: p.number({ default: 0, min: 0, max: 0.5, doc: "穴の縁を染める幅（edgeColor に染める。ノイズの明るさの幅）。0 で染めない。焼け焦げる縁、溶ける縁に使う" }),
    edgeColor: p.color({ default: "#ffb347", doc: "穴の縁の色" }),
    scale: p.number({ default: 6, min: 0.5, max: 64, doc: "内蔵のノイズの細かさ（短辺あたりの模様の数）。map をつないだときは使わない" }),
    seed: p.int({ default: 0, doc: "内蔵のノイズの乱数の種。map をつないだときは使わない" }),
  },
  example: { amount: { from: 0, to: 1, start: 0.4, end: 1 }, softness: 0.08, edgeWidth: 0.1, edgeColor: "#ff7a1a", scale: 5 },
  render(ctx) {
    const { amount, softness, edgeWidth, edgeColor, scale, seed } = ctx.params;
    const map = ctx.inputs.map;
    return ctx.pass(
      DISSOLVE,
      { u_useMap: map !== null, u_amount: amount, u_softness: softness, u_edgeWidth: edgeWidth, u_edgeColor: edgeColor, u_scale: scale, u_seed: seed },
      { u_src: ctx.inputs.in, u_map: map ?? ctx.inputs.in },
    );
  },
});
