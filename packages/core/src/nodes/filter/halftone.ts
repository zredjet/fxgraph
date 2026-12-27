import { defineNode, p } from "../define";

// コミック・ポップ演出向けハーフトーン網点フィルタ（Wave 12）。
export default defineNode({
  type: "filter.halftone",
  summary:
    "画像をコミック調の網点（ハーフトーン）やスクリーントーンへ変換する。ヒットエフェクト、ポップな爆発、マンガ風演出に使う",
  inputs: {
    in: { doc: "元の画像。色や明るさに応じて網点の大きさが決まる" },
  },
  params: {
    sizePx: p.number({ default: 6, hardMin: 2, hardMax: 48, min: 3, max: 16, unit: "px", doc: "網点の大きさ。セル 1 辺のピクセル数" }),
    angle: p.number({ default: 30, unit: "deg", doc: "網点の角度。30〜45 度でコミックらしい並びになる" }),
    shape: p.enum({
      default: "dot",
      options: ["dot", "line", "diamond"],
      doc: "網点の形。dot は丸、line は線トーン、diamond はひし形",
    }),
    mode: p.enum({
      default: "mono",
      options: ["mono", "color", "cmyk"],
      doc: "色の表現方法。mono は明るさで網点を作り元色を保つ、color は RGB 個別角度、cmyk は印刷風の 4 版色分解",
    }),
    softness: p.number({ default: 0.15, hardMin: 0, hardMax: 1, min: 0, max: 0.5, doc: "ドットの柔らかさ。0 でくっきり、上げると柔らかい網点" }),
    contrast: p.number({ default: 1.1, hardMin: 0.25, hardMax: 4, min: 0.5, max: 2.5, doc: "網点の強弱。大きいほど明るい部分のドットが太く濃くなる" }),
  },
  example: { sizePx: 6, angle: 30, shape: "dot", mode: "mono", softness: 0.12, contrast: 1.15 },
  fragment: /* glsl */ `
float ht_shapeMetric(vec2 cellPos, int shape) {
  vec2 d = cellPos - 0.5;
  if (shape == 1) return abs(d.y) * 2.0;
  if (shape == 2) return (abs(d.x) + abs(d.y)) * 1.41421356;
  return length(d) * 1.41421356;
}

float ht_screen(vec2 px, float deg, float level, int shape, float sizePx, float contrast, float softness) {
  float rad = radians(deg);
  float c = cos(rad);
  float s = sin(rad);
  mat2 rot = mat2(c, -s, s, c);
  vec2 rpx = rot * px;
  vec2 cellPos = fract(rpx / sizePx);
  float metric = ht_shapeMetric(cellPos, shape);
  float radius = sqrt(clamp(pow(clamp(level, 0.0, 1.0), 1.0 / max(contrast, 0.01)), 0.0, 1.0));
  float aa = max(1.0 / sizePx, softness * 0.5);
  return 1.0 - smoothstep(radius - aa, radius + aa, metric);
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  float alpha = clamp(src.a, 0.0, 1.0);
  if (alpha <= 1e-5) return vec4(0.0);
  vec3 rgb = fx_straight(src);
  vec2 px = uv * u_size;

  if (u_mode == MODE_MONO) {
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    float dotMask = ht_screen(px, u_angle, luma * alpha, u_shape, u_sizePx, u_contrast, u_softness);
    float outA = clamp(alpha * dotMask, 0.0, 1.0);
    return vec4(rgb * outA, outA);
  }

  if (u_mode == MODE_COLOR) {
    float r = ht_screen(px, u_angle, rgb.r * alpha, u_shape, u_sizePx, u_contrast, u_softness);
    float g = ht_screen(px, u_angle + 15.0, rgb.g * alpha, u_shape, u_sizePx, u_contrast, u_softness);
    float b = ht_screen(px, u_angle + 30.0, rgb.b * alpha, u_shape, u_sizePx, u_contrast, u_softness);
    vec3 outRgb = vec3(r, g, b);
    float outA = clamp(max(max(r, g), b) * alpha, 0.0, 1.0);
    return vec4(outRgb * outA, outA);
  }

  // CMYK 4 版色分解（白地の上にシアン・マゼンタ・イエロー・黒の網点を重ねる）。
  float k = 1.0 - max(max(rgb.r, rgb.g), rgb.b);
  float invK = max(1.0 - k, 1e-4);
  float cVal = (1.0 - rgb.r - k) / invK;
  float mVal = (1.0 - rgb.g - k) / invK;
  float yVal = (1.0 - rgb.b - k) / invK;
  float cDot = ht_screen(px, u_angle + 15.0, cVal, u_shape, u_sizePx, u_contrast, u_softness);
  float mDot = ht_screen(px, u_angle + 75.0, mVal, u_shape, u_sizePx, u_contrast, u_softness);
  float yDot = ht_screen(px, u_angle, yVal, u_shape, u_sizePx, u_contrast, u_softness);
  float kDot = ht_screen(px, u_angle + 45.0, k, u_shape, u_sizePx, u_contrast, u_softness);
  vec3 paper = (1.0 - vec3(cDot, mDot, yDot)) * (1.0 - kDot);
  return vec4(paper * alpha, alpha);
}
`,
});
