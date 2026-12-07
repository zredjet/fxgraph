import { defineNode, p } from "../define";

// パス 1: アルファ二値化（半透明フリンジ除去）と孤立 1px ゴミ除去。
const CLEAN_PASS = /* glsl */ `
uniform sampler2D u_src;
uniform float u_alphaCut;
uniform bool u_removeOrphans;

vec4 fetchPx(ivec2 coord, ivec2 lim) {
  if (coord.x < 0 || coord.y < 0 || coord.x >= lim.x || coord.y >= lim.y) return vec4(0.0);
  return texelFetch(u_src, coord, 0);
}

vec4 node(vec2 uv) {
  ivec2 lim = ivec2(u_size + 0.5);
  ivec2 c = clamp(ivec2(floor(uv * u_size)), ivec2(0), lim - ivec2(1));
  vec4 p0 = fetchPx(c, lim);
  if (p0.a < u_alphaCut) return vec4(0.0);

  if (u_removeOrphans) {
    int n = 0;
    if (fetchPx(c + ivec2(1, 0), lim).a >= u_alphaCut) n++;
    if (fetchPx(c + ivec2(-1, 0), lim).a >= u_alphaCut) n++;
    if (fetchPx(c + ivec2(0, 1), lim).a >= u_alphaCut) n++;
    if (fetchPx(c + ivec2(0, -1), lim).a >= u_alphaCut) n++;
    if (n == 0) return vec4(0.0);
  }
  return vec4(fx_straight(p0), 1.0);
}
`;

// パス 2: 4 近傍／8 近傍の 1px ドット絵アウトライン（色トレス selective / 単色 solid）。
const OUTLINE_PASS = /* glsl */ `
uniform sampler2D u_src;
uniform int u_outlineMode;
uniform int u_outlineStyle;
uniform vec4 u_outlineColor;
uniform float u_outlineDarken;

vec4 fetchPx(ivec2 coord, ivec2 lim) {
  if (coord.x < 0 || coord.y < 0 || coord.x >= lim.x || coord.y >= lim.y) return vec4(0.0);
  return texelFetch(u_src, coord, 0);
}

vec4 node(vec2 uv) {
  ivec2 lim = ivec2(u_size + 0.5);
  ivec2 c = clamp(ivec2(floor(uv * u_size)), ivec2(0), lim - ivec2(1));
  vec4 p0 = fetchPx(c, lim);
  if (p0.a >= 0.5 || u_outlineMode == 0) return p0;

  vec3 sumCol = vec3(0.0);
  float count = 0.0;
  // 4 近傍（上下左右）
  ivec2 d4[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  for (int i = 0; i < 4; i++) {
    vec4 nb = fetchPx(c + d4[i], lim);
    if (nb.a >= 0.5) {
      sumCol += fx_straight(nb);
      count += 1.0;
    }
  }
  // 8 近傍（斜め 4 方向）
  if (u_outlineMode == 2) {
    ivec2 d8[4] = ivec2[4](ivec2(1, 1), ivec2(-1, 1), ivec2(1, -1), ivec2(-1, -1));
    for (int i = 0; i < 4; i++) {
      vec4 nb = fetchPx(c + d8[i], lim);
      if (nb.a >= 0.5) {
        sumCol += fx_straight(nb);
        count += 1.0;
      }
    }
  }
  if (count <= 0.0) return vec4(0.0);

  if (u_outlineStyle == 1) {
    return u_outlineColor;
  }
  // 色トレス（selective outline）: 隣接ドット色を暗く・わずかに彩度を締めた縁色にする。
  vec3 avg = sumCol / count;
  vec3 dark = avg * (1.0 - u_outlineDarken);
  return vec4(dark, 1.0);
}
`;

export default defineNode({
  type: "filter.pixelClean",
  summary:
    "半透明フリンジを除去してアルファを二値化し、孤立 1px ゴミを取り除いたうえで、4 近傍／8 近傍のくっきりした 1px ドット絵アウトライン（隣接色を暗く馴染ませる色トレス対応）を仕上げる",
  inputs: {
    in: { doc: "整える画像。半透明フリンジを除去してドット絵風に仕上げる" },
  },
  params: {
    alphaCut: p.number({ default: 0.45, hardMin: 0.02, hardMax: 0.98, min: 0.15, max: 0.85, doc: "透明しきい値。これ未満の半透明フリンジを完全に消す" }),
    outlineMode: p.enum({ default: "4way", options: ["none", "4way", "8way"], doc: "1px 輪郭。4way は上下左右（ドット絵標準）、8way は斜めも含む" }),
    outlineStyle: p.enum({ default: "selective", options: ["selective", "solid"], doc: "輪郭の色。selective は隣接色を暗くした色トレス、solid は単色" }),
    outlineColor: p.color({ default: "#141020", doc: "輪郭の単色。outlineStyle が solid のときに使う色" }),
    outlineDarken: p.number({ default: 0.55, hardMin: 0.1, hardMax: 0.95, min: 0.25, max: 0.85, doc: "色トレス暗さ。selective 時に元の色から暗くする割合" }),
    removeOrphans: p.bool({ default: true, doc: "孤立点除去。周囲 4 近傍がすべて透明な 1px ゴミを消す" }),
  },
  example: { alphaCut: 0.42, outlineMode: "4way", outlineStyle: "selective", outlineDarken: 0.6, removeOrphans: true },
  render(ctx) {
    const cleaned = ctx.pass(
      CLEAN_PASS,
      { u_alphaCut: ctx.params.alphaCut, u_removeOrphans: ctx.params.removeOrphans },
      { u_src: ctx.inputs.in },
    );
    if (ctx.params.outlineMode === 0) return cleaned;
    return ctx.pass(
      OUTLINE_PASS,
      {
        u_outlineMode: ctx.params.outlineMode,
        u_outlineStyle: ctx.params.outlineStyle,
        u_outlineColor: ctx.params.outlineColor,
        u_outlineDarken: ctx.params.outlineDarken,
      },
      { u_src: cleaned },
    );
  },
});
