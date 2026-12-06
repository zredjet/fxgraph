import { defineNode, p } from "../define";

export default defineNode({
  type: "gradient.linear",
  summary: "直線のグラデーション。出力は不透明なグレースケールで、start で 0、end で 1。color.ramp で色を付ける、composite.blend（multiply）や composite.mask で片側を薄くする、縞模様を作る、などに使う",
  inputs: {},
  params: {
    start: p.vec2({ default: [0.5, 1], doc: "値が 0 になる点（UV）" }),
    end: p.vec2({ default: [0.5, 0], doc: "値が 1 になる点（UV）" }),
    wrap: p.enum({
      default: "clamp",
      options: ["clamp", "repeat", "mirror"],
      doc: "start〜end の外の扱い。clamp は端の値のまま。repeat は 0→1 を繰り返す（縞）。mirror は 0→1→0 と折り返す",
    }),
  },
  example: { start: [0.5, 0.9], end: [0.5, 0.3] },
  gizmos: [{ kind: "line", start: "start", end: "end", label: "方向" }],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 a = fx_unit(u_start);
  vec2 e = fx_unit(u_end) - a;
  float v = dot(fx_unit(uv) - a, e) / max(dot(e, e), 1e-12);
  if (u_wrap == WRAP_REPEAT) v = fract(v);
  else if (u_wrap == WRAP_MIRROR) v = 1.0 - abs(mod(v, 2.0) - 1.0);
  else v = clamp(v, 0.0, 1.0);
  return vec4(v, v, v, 1.0);
}
`,
});
