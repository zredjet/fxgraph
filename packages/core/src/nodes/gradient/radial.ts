import { defineNode, p } from "../define";

export default defineNode({
  type: "gradient.radial",
  summary: "放射状のグラデーション。出力は不透明なグレースケールで、中心で 0、radius の位置で 1。直線的に変わる（shape.circle のぼかしは S 字）。color.ramp で色を付ける、同心円の縞を作る、などに使う",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "値が 0 になる点（UV）" }),
    radius: p.number({ default: 0.5, min: 0.01, max: 1, hardMin: 0.0001, doc: "値が 1 になる半径" }),
    wrap: p.enum({
      default: "clamp",
      options: ["clamp", "repeat", "mirror"],
      doc: "radius より外の扱い。clamp は 1 のまま。repeat は 0→1 を繰り返す（同心円の縞）。mirror は 0→1→0 と折り返す",
    }),
  },
  example: { radius: 0.12, wrap: "repeat" },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  float v = length(fx_unit(uv) - fx_unit(u_center)) / u_radius;
  if (u_wrap == WRAP_REPEAT) v = fract(v);
  else if (u_wrap == WRAP_MIRROR) v = 1.0 - abs(mod(v, 2.0) - 1.0);
  else v = clamp(v, 0.0, 1.0);
  return vec4(v, v, v, 1.0);
}
`,
});
