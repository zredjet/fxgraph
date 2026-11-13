import { defineNode, p } from "../define";

/** 調べる範囲の上限（px）。widthPx の上限より 2 大きくする。 */
const REACH = 34;

// 横方向に、最も近い「絵のある画素」までの距離を求める。
// 距離は、不透明な画素なら画素数そのまま、半透明な画素ならその分だけ遠いものとして数える。
// 絵がなければ大きな値。結果は r に、1/128 にして入れる（8 ビットのテクスチャでも持てるように）。
const HORIZONTAL = /* glsl */ `
uniform sampler2D u_src;
uniform int u_reach;

vec4 node(vec2 uv) {
  ivec2 here = ivec2(gl_FragCoord.xy);
  int width = int(u_size.x);
  float best = 127.0;
  for (int dx = -${REACH}; dx <= ${REACH}; dx++) {
    if (dx < -u_reach || dx > u_reach) continue;
    int x = here.x + dx;
    if (x < 0 || x >= width) continue;
    float alpha = clamp(texelFetch(u_src, ivec2(x, here.y), 0).a, 0.0, 1.0);
    if (alpha > 0.0) best = min(best, abs(float(dx)) + 1.0 - alpha);
  }
  return vec4(best / 128.0, 0.0, 0.0, 1.0);
}
`;

// 縦方向に調べて 2 次元の距離にし、縁取りを元の像の後ろに置く。
const COMPOSE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_distance;
uniform int u_reach;
uniform float u_widthPx;
uniform vec4 u_color;
uniform int u_shape;
uniform bool u_only;

vec4 node(vec2 uv) {
  ivec2 here = ivec2(gl_FragCoord.xy);
  int height = int(u_size.y);
  float best = 127.0;
  for (int dy = -${REACH}; dy <= ${REACH}; dy++) {
    if (dy < -u_reach || dy > u_reach) continue;
    int y = here.y + dy;
    if (y < 0 || y >= height) continue;
    float across = texelFetch(u_distance, ivec2(here.x, y), 0).r * 128.0;
    float down = abs(float(dy));
    float d;
    if (u_shape == 1) d = max(across, down);        // square: 斜めも同じ太さ（8 方向）
    else if (u_shape == 2) d = across + down;       // diamond: 上下左右だけ（4 方向）
    else d = sqrt(across * across + down * down);   // round
    best = min(best, d);
  }
  // 絵のある画素から widthPx 以内なら縁取り。境目の 1px でなめらかに薄くする。
  float outline = clamp(u_widthPx - best + 1.0, 0.0, 1.0);
  vec4 src = texture(u_src, uv);
  vec4 behind = u_color * outline * (1.0 - clamp(src.a, 0.0, 1.0));
  return u_only ? behind : src + behind;
}
`;

export default defineNode({
  type: "filter.outline",
  summary: "像の外側に縁取りを付ける。スプライトのアウトライン、文字や図形の縁、選択中の強調など。縁取りだけを取り出すこともできる",
  inputs: {
    in: { doc: "元の画像。アルファのある所を「絵」として、その外側に縁を付ける" },
  },
  params: {
    widthPx: p.number({ default: 1, hardMin: 0, hardMax: 32, unit: "px", doc: "縁の太さ（px）。0 で縁なし" }),
    color: p.color({ default: "#000000", doc: "縁の色" }),
    shape: p.enum({
      default: "round",
      options: ["round", "square", "diamond"],
      doc: "角の形。round は丸い（太い縁向き）。square は斜めも同じ太さで、角が四角くなる（ドット絵の 1px の縁を、斜めの隣まで付ける）。diamond は上下左右にだけ広がる（ドット絵の 1px の縁を、斜めには付けない）",
    }),
    only: p.bool({ default: false, doc: "true なら、縁取りだけを出力する（元の像は出さない）" }),
  },
  example: { widthPx: 1, color: "#ffffff", shape: "diamond" },
  render(ctx) {
    const source = ctx.inputs.in;
    const { widthPx, color, shape, only } = ctx.params;
    const reach = Math.min(REACH, Math.ceil(widthPx) + 1);
    const distance = ctx.pass(HORIZONTAL, { u_reach: reach }, { u_src: { tex: source, filter: "nearest" } });
    return ctx.pass(
      COMPOSE,
      { u_reach: reach, u_widthPx: widthPx, u_color: color, u_shape: shape, u_only: only },
      { u_src: { tex: source, filter: "nearest" }, u_distance: { tex: distance, filter: "nearest" } },
    );
  },
});
