import { defineNode, p } from "../define";

/** パレットの色数の上限。 */
const MAX_PALETTE = 64;

const HEAD = /* glsl */ `
uniform sampler2D u_src;
uniform int u_levels;
uniform float u_dither;
uniform bool u_hardAlpha;

// 4×4 の配列ディザ。画素の位置だけで決まるので、フレームが変わってもちらつかない。-0.5〜0.5。
float bayer(ivec2 pixel) {
  const float M[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  ivec2 q = ivec2(pixel.x - (pixel.x / 4) * 4, pixel.y - (pixel.y / 4) * 4);
  return (M[q.y * 4 + q.x] + 0.5) / 16.0 - 0.5;
}
`;

const BODY = /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  float alpha = clamp(src.a, 0.0, 1.0);
  if (u_hardAlpha) alpha = alpha >= 0.5 ? 1.0 : 0.0;
  if (alpha <= 0.0) return vec4(0.0);
  vec3 color = clamp(fx_straight(src), 0.0, 1.0);
  float offset = bayer(ivec2(gl_FragCoord.xy)) * u_dither;
  return vec4(quantize(color, offset) * alpha, alpha);
}
`;

// 色ごとに、等間隔の階調へ丸める。
const LEVELS = /* glsl */ `
vec3 quantize(vec3 color, float offset) {
  float steps = float(u_levels - 1);
  return clamp(floor(color * steps + 0.5 + offset) / steps, 0.0, 1.0);
}
`;

/** パレットの中で、最も近い色を選ぶシェーダー。パレットは定数として埋め込む（グラフの中で変わらないので）。 */
function paletteShader(colors: readonly (readonly number[])[]): string {
  const list = colors.map((color) => `vec3(${color.map((value) => value.toFixed(6)).join(", ")})`).join(", ");
  return /* glsl */ `
vec3 quantize(vec3 color, float offset) {
  const vec3 P[${colors.length}] = vec3[${colors.length}](${list});
  vec3 target = color + offset * 0.25;
  vec3 best = P[0];
  float bestDistance = 1e9;
  for (int i = 0; i < ${colors.length}; i++) {
    vec3 d = target - P[i];
    float distance2 = dot(d, d);
    if (distance2 < bestDistance) {
      bestDistance = distance2;
      best = P[i];
    }
  }
  return best;
}
`;
}

export default defineNode({
  type: "color.quantize",
  summary: "色数を減らす。色ごとの階調を減らす（ポスタリゼーション）か、決まったパレットの色だけにする。ドット絵風にする（filter.pixelate と組み合わせる）、セル画風の段のある塗りにする、などに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({ default: "levels", options: ["levels", "palette"], doc: "levels は、赤、緑、青のそれぞれを levels 段階にする。palette は、palette の中で最も近い色に置き換える" }),
    levels: p.int({ default: 4, hardMin: 2, hardMax: 64, doc: "mode が levels のときの、色ごとの段階の数。2 で各色が 0 か 1 になる" }),
    palette: p.gradient({
      default: ["#000000", "#555555", "#aaaaaa", "#ffffff"],
      doc: `mode が palette のときに使う色の一覧。色を並べて書く（位置を書いても、位置は使わない）。${MAX_PALETTE} 色まで`,
    }),
    dither: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "ディザリングの強さ。0 でなし。入れると、段の境目が市松状の点の並びになり、なだらかに見える" }),
    hardAlpha: p.bool({ default: false, doc: "true なら、アルファを 0 か 1 にする（0.5 以上が 1）。半透明のないドット絵にするときに使う" }),
  },
  example: { mode: "palette", palette: ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75"], dither: 0.5, hardAlpha: true },
  check({ params }) {
    const palette = params.palette;
    if (typeof palette !== "object" || !("stops" in palette) || palette.stops.length <= MAX_PALETTE) return [];
    return [{ code: "E_RANGE", path: "palette", message: `palette に書ける色は ${MAX_PALETTE} 色までです（実際は ${palette.stops.length} 色）。` }];
  },
  render(ctx) {
    const { mode, levels, palette, dither, hardAlpha } = ctx.params;
    // パレットの色はプリマルチプライドで持っているので、ストレートに戻す。
    const colors = palette.stops.slice(0, MAX_PALETTE).map(({ color }) => (color[3] > 0 ? [color[0] / color[3], color[1] / color[3], color[2] / color[3]] : [0, 0, 0]));
    // mode は選択肢の番号。0 が levels、1 が palette。
    const quantize = mode === 1 ? paletteShader(colors) : LEVELS;
    return ctx.pass(HEAD + quantize + BODY, { u_levels: levels, u_dither: dither, u_hardAlpha: hardAlpha }, { u_src: ctx.inputs.in });
  },
});
