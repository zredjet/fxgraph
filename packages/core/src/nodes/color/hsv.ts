import { defineNode, p } from "../define";

export default defineNode({
  type: "color.hsv",
  summary: "色相、彩度、明度を変える。形（アルファ）は変わらない。読み込んだスプライトの色替え、属性ごとの色違い（炎を青く、など）、色あせ、点滅などに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    hue: p.number({ default: 0, unit: "deg", doc: "色相をずらす角度。120 で赤が緑に、240 で赤が青になる。動かすと虹色に変わる" }),
    saturation: p.number({ default: 1, min: 0, max: 2, hardMin: 0, doc: "彩度の倍率。0 で灰色、1 でそのまま" }),
    value: p.number({ default: 1, min: 0, max: 2, hardMin: 0, doc: "明度の倍率。0 で黒、1 でそのまま" }),
  },
  example: { hue: 180, saturation: 1.2 },
  fragment: /* glsl */ `
vec3 rgbToHsv(vec3 c) {
  float high = max(c.r, max(c.g, c.b));
  float low = min(c.r, min(c.g, c.b));
  float delta = high - low;
  float h = 0.0;
  if (delta > 0.0) {
    if (high == c.r) h = mod((c.g - c.b) / delta, 6.0);
    else if (high == c.g) h = (c.b - c.r) / delta + 2.0;
    else h = (c.r - c.g) / delta + 4.0;
  }
  return vec3(h / 6.0, high > 0.0 ? delta / high : 0.0, high);
}

vec3 hsvToRgb(vec3 c) {
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + c.x * 6.0, 6.0);
  return c.z - c.z * c.y * clamp(min(k, 4.0 - k), 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  if (src.a <= 0.0) return src;
  vec3 hsv = rgbToHsv(fx_straight(src));
  hsv.x = fract(hsv.x + u_hue / 360.0);
  hsv.y = clamp(hsv.y * u_saturation, 0.0, 1.0);
  hsv.z *= u_value;
  return vec4(hsvToRgb(hsv) * src.a, src.a);
}
`,
});
