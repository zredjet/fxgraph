import { defineNode, p } from "../define";

export default defineNode({
  type: "gradient.angular",
  summary: "中心のまわりを 1 周するグラデーション。出力は不透明なグレースケールで、rotate の向きで 0、時計回りに 1 周して 1。弧に沿って薄くする、時計の針のように現れる、放射状の縞を作る、などに使う",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "値が 0 になる向き。0 が右向きで、時計回りが正。動かすと回る" }),
    repeat: p.int({ default: 1, hardMin: 1, hardMax: 256, doc: "1 周の繰り返しの数（1 周の間に、0→1 を何回繰り返すか）。2 以上で放射状の縞になる" }),
    mirror: p.bool({ default: false, doc: "0→1→0 と折り返す。1 から 0 へ戻る位置の段差がなくなる。回る明暗のむらを付けるときに使う" }),
  },
  example: { rotate: { from: 0, to: 360 }, repeat: 1 },
  gizmos: [{ kind: "point", param: "center", label: "中心" }],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float turn = mod(degrees(atan(p.y, p.x)) - u_rotate, 360.0) / 360.0;
  float v = fract(turn * float(u_repeat));
  if (u_mirror) v = 1.0 - abs(v * 2.0 - 1.0);
  return vec4(v, v, v, 1.0);
}
`,
});
