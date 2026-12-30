import { defineNode, p } from "../define";

export default defineNode({
  type: "color.dither",
  summary: "Bayer 行列による組織的ディザリングで色を減らす。filter.pixelate と組み合わせて、滑らかな炎やグラデーションをドット絵の網点階調に仕上げる",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    matrix: p.enum({
      default: "4x4",
      options: ["2x2", "4x4", "8x8"],
      doc: "ディザの模様。2x2 は粗い網点、4x4 は標準のドット絵、8x8 はなめらかな階調",
    }),
    levels: p.int({
      default: 4,
      hardMin: 2,
      hardMax: 16,
      doc: "色ごとの階調数。小さいほどレトロなドット絵の質感になる",
    }),
    spread: p.number({
      default: 1,
      hardMin: 0,
      hardMax: 2,
      doc: "ディザの強さ。0 で単純な減色、1 で標準の組織的ディザリング",
    }),
    pixelSize: p.int({
      default: 1,
      hardMin: 1,
      hardMax: 16,
      unit: "px",
      doc: "ディザの粒度（px。filter.pixelate と同じサイズにするとドットが揃う）",
    }),
    alphaDither: p.bool({
      default: false,
      doc: "アルファもディザで抜く（半透明のにじみをドット絵の網点抜きにする）",
    }),
  },
  example: { matrix: "4x4", levels: 4, spread: 1, pixelSize: 2, alphaDither: true },
  fragment: /* glsl */ `
int dither_b2(int x, int y) {
  return (((x ^ y) & 1) << 1) | (y & 1);
}

float dither_threshold(ivec2 cell, int matrixMode) {
  int x = cell.x;
  int y = cell.y;
  if (matrixMode == MATRIX_2X2) {
    return (float(dither_b2(x & 1, y & 1)) + 0.5) / 4.0;
  }
  if (matrixMode == MATRIX_4X4) {
    int v = 4 * dither_b2(x & 1, y & 1) + dither_b2((x >> 1) & 1, (y >> 1) & 1);
    return (float(v) + 0.5) / 16.0;
  }
  int v = 16 * dither_b2(x & 1, y & 1)
        + 4 * dither_b2((x >> 1) & 1, (y >> 1) & 1)
        + dither_b2((x >> 2) & 1, (y >> 2) & 1);
  return (float(v) + 0.5) / 64.0;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  float alpha = clamp(src.a, 0.0, 1.0);
  if (alpha <= 1e-5) return vec4(0.0);

  ivec2 px = ivec2(floor(uv * u_size));
  ivec2 cell = px / max(1, u_pixelSize);
  float threshold = dither_threshold(cell, u_matrix);

  vec3 rgb = clamp(fx_straight(src), 0.0, 1.0);
  float steps = float(max(2, u_levels) - 1);
  vec3 dithered = clamp(floor(rgb * steps + 0.5 + (threshold - 0.5) * u_spread) / steps, 0.0, 1.0);

  float outA = alpha;
  if (u_alphaDither) {
    if (alpha <= 0.001) outA = 0.0;
    else if (alpha >= 0.999) outA = 1.0;
    else outA = alpha > threshold ? 1.0 : 0.0;
  }
  return vec4(dithered * outA, outA);
}
`,
});
