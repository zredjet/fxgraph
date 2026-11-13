import { defineNode, p } from "../define";

export default defineNode({
  type: "color.opacity",
  summary: "全体に不透明度を掛ける（色とアルファの両方が薄くなる）。フェードイン、フェードアウトに使う。color.ramp の前に置くと、ramp が読む明るさを下げる操作になる",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    opacity: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "不透明度。0 で完全に消える" }),
  },
  example: { opacity: { from: 1, to: 0, start: 0.6, end: 1 } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  return texture(u_in, uv) * u_opacity;
}
`,
});
