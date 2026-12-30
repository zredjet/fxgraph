import { defineNode, p } from "../define";

// 等高線・トポグラフィック発光バンド抽出フィルタ（Wave 14）。
export default defineNode({
  type: "filter.contour",
  summary:
    "入力画像の輝度またはアルファの段差から等高線リングを抽出して重ねる。ノイズや放射グラデーションにつなぐと、ソナー探査、SF エネルギー障壁、トポグラフィック魔法陣波紋を 1 ノードで作れる",
  inputs: {
    in: { doc: "元の画像。明暗やアルファから等高線を抽出する" },
  },
  params: {
    source: p.enum({
      default: "luma",
      options: ["luma", "alpha"],
      doc: "抽出の元。luma は輝度、alpha はアルファ値から等高線を作る",
    }),
    levels: p.number({ default: 6, hardMin: 1, hardMax: 32, min: 2, max: 16, doc: "等高線の本数。0〜1 の間に引く帯の数" }),
    thickness: p.number({ default: 0.16, hardMin: 0.01, hardMax: 0.5, min: 0.04, max: 0.35, doc: "線の太さ。帯の幅に対する割合（0〜0.5）" }),
    phase: p.number({ default: 0, min: -4, max: 4, doc: "位相のずれ。動かすと等高線が波紋のように流れる" }),
    softness: p.number({ default: 0.08, hardMin: 0, hardMax: 0.5, min: 0, max: 0.25, doc: "線の柔らかさ。0 でくっきり、上げると発光帯になる" }),
    color: p.color({ default: "#58f0ff", doc: "線の色。等高線に塗る色" }),
    opacity: p.number({ default: 0.95, hardMin: 0, hardMax: 1, doc: "線の不透明度。0〜1 の濃さ" }),
    only: p.bool({ default: true, doc: "線だけ出す。オンにすると元画像を省き等高線のみ出力" }),
  },
  example: { source: "luma", levels: 6, thickness: 0.16, phase: "t", softness: 0.08, color: "#48f0ff", opacity: 0.95, only: true },
  fragment: /* glsl */ `
float contour_val(vec4 c, int srcMode) {
  return srcMode == SOURCE_ALPHA ? clamp(c.a, 0.0, 1.0) : fx_scalar(c);
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  float v = contour_val(src, u_source);
  // 完全に透明またはゼロ領域には等高線を引かない。
  float mask = smoothstep(0.01, 0.05, v);
  if (mask <= 1e-4) return u_only ? vec4(0.0) : src;

  float scaled = v * u_levels - u_phase;
  float f = fract(scaled);
  float dist = min(f, 1.0 - f);

  // GPU ドライバ差のある fwidth を避け、決定的有限差分でアンチエイリアス幅を算出する。
  vec2 px = 1.0 / max(u_size, vec2(1.0));
  float vx = contour_val(texture(u_in, clamp(uv + vec2(px.x, 0.0), 0.0, 1.0)), u_source) * u_levels;
  float vy = contour_val(texture(u_in, clamp(uv + vec2(0.0, px.y), 0.0, 1.0)), u_source) * u_levels;
  float grad = length(vec2(vx - v * u_levels, vy - v * u_levels));
  float halfW = u_thickness * 0.5;
  float aa = max(u_softness, min(0.25, grad * 0.65));
  float line = (1.0 - smoothstep(max(0.0, halfW - aa * 0.5), halfW + aa * 0.5 + 1e-4, dist)) * mask;

  float lineA = clamp(line * u_opacity * u_color.a, 0.0, 1.0);
  vec3 lineRgb = fx_straight(u_color) * lineA;
  if (u_only) {
    return vec4(lineRgb, lineA);
  }
  return vec4(lineRgb + src.rgb * (1.0 - lineA), lineA + src.a * (1.0 - lineA));
}
`,
});
