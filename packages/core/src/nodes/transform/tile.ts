import { defineNode, p } from "../define";

export default defineNode({
  type: "transform.tile",
  summary: "画像を縮めて、格子状に繰り返して並べる。模様、背景の柄、流れる帯などに使う。offset を動かすと、並びごと流れる",
  inputs: {
    in: { doc: "元の画像。1 コマ分になる" },
  },
  params: {
    columns: p.int({ default: 2, hardMin: 1, hardMax: 64, doc: "横に並べる数" }),
    rows: p.int({ default: 2, hardMin: 1, hardMax: 64, doc: "縦に並べる数" }),
    offset: p.vec2({ default: [0, 0], doc: "並びをずらす量（コマ 1 つ分を 1.0 とする）。正で右、下へ動く。整数だけ動かすと元に戻るので、loop: true の素材で流せる" }),
    mirror: p.bool({ default: false, doc: "true なら、1 コマおきに左右と上下を反転する。コマの境目がつながる" }),
  },
  example: { columns: 4, rows: 4, offset: { from: [0, 0], to: [1, 0] } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 q = uv * vec2(float(u_columns), float(u_rows)) - u_offset;
  vec2 cell = floor(q);
  vec2 local = q - cell;
  if (u_mirror) {
    // 奇数番目のコマを反転する。
    vec2 odd = mod(cell, 2.0);
    local = mix(local, 1.0 - local, odd);
  }
  return texture(u_in, local);
}
`,
});
