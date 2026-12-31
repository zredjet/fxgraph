import { defineNode, p } from "../define";

// アニメ・コミック調 内部線画抽出フィルタ（Wave 13）。
// Sobel 勾配により外周だけでなく内部の明暗・色差の境界にもインク線を描く。
export default defineNode({
  type: "filter.edge",
  summary:
    "輝度・色差・アルファの勾配（Sobel）から画像の内部輪郭まで線画を抽出して重ねる。外周だけを囲む filter.outline と違い、アニメ調エフェクトやスプライトのコミック線画化に使える",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({
      default: "all",
      options: ["all", "luma", "color", "alpha"],
      doc: "輪郭の検出元。all は色差とアルファの両方、luma は明暗差、color は RGB 色差、alpha はアルファ境界のみ",
    }),
    threshold: p.number({ default: 0.22, hardMin: 0.01, hardMax: 2, min: 0.05, max: 1, doc: "線を引く強さのしきい値。小さいほど細かい内部線まで検出する" }),
    softness: p.number({ default: 0.14, hardMin: 0, hardMax: 1, min: 0, max: 0.5, doc: "線画の柔らかさ。0 でくっきり二値的なインク線" }),
    thicknessPx: p.number({ default: 1.2, hardMin: 0.5, hardMax: 6, min: 0.75, max: 3, unit: "px", doc: "サンプリング幅（線の太さの目安）" }),
    color: p.color({ default: "#101624", doc: "抽出する線画の色" }),
    opacity: p.number({ default: 0.9, hardMin: 0, hardMax: 1, doc: "線画の不透明度" }),
    only: p.bool({ default: false, doc: "線画だけ出す。オンにすると元画像を省き、抽出した線画だけを出す" }),
  },
  example: { mode: "all", threshold: 0.2, softness: 0.1, thicknessPx: 1.2, color: "#121828", opacity: 0.9 },
  fragment: /* glsl */ `
vec4 edge_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 edge_feature(vec4 s) {
  vec3 rgb = fx_straight(s) * clamp(s.a, 0.0, 1.0);
  return vec4(rgb, clamp(s.a, 0.0, 1.0));
}

vec4 node(vec2 uv) {
  vec4 src = edge_sample(uv);
  vec2 stepUv = vec2(u_thicknessPx) / max(u_size, vec2(1.0));

  vec4 tl = edge_feature(edge_sample(uv + vec2(-stepUv.x, -stepUv.y)));
  vec4 tc = edge_feature(edge_sample(uv + vec2(0.0, -stepUv.y)));
  vec4 tr = edge_feature(edge_sample(uv + vec2(stepUv.x, -stepUv.y)));
  vec4 ml = edge_feature(edge_sample(uv + vec2(-stepUv.x, 0.0)));
  vec4 mr = edge_feature(edge_sample(uv + vec2(stepUv.x, 0.0)));
  vec4 bl = edge_feature(edge_sample(uv + vec2(-stepUv.x, stepUv.y)));
  vec4 bc = edge_feature(edge_sample(uv + vec2(0.0, stepUv.y)));
  vec4 br = edge_feature(edge_sample(uv + vec2(stepUv.x, stepUv.y)));

  vec4 gx = (-tl - 2.0 * ml - bl + tr + 2.0 * mr + br) * 0.25;
  vec4 gy = (-tl - 2.0 * tc - tr + bl + 2.0 * bc + br) * 0.25;

  float grad = 0.0;
  if (u_mode == MODE_ALPHA) {
    grad = length(vec2(gx.a, gy.a));
  } else if (u_mode == MODE_LUMA) {
    float lx = dot(gx.rgb, vec3(0.2126, 0.7152, 0.0722));
    float ly = dot(gy.rgb, vec3(0.2126, 0.7152, 0.0722));
    grad = length(vec2(lx, ly));
  } else if (u_mode == MODE_COLOR) {
    float gr = length(vec2(gx.r, gy.r));
    float gg = length(vec2(gx.g, gy.g));
    float gb = length(vec2(gx.b, gy.b));
    grad = max(gr, max(gg, gb));
  } else {
    float gr = length(vec2(gx.r, gy.r));
    float gg = length(vec2(gx.g, gy.g));
    float gb = length(vec2(gx.b, gy.b));
    float ga = length(vec2(gx.a, gy.a));
    grad = max(max(gr, gg), max(gb, ga));
  }

  float maxA = max(src.a, max(max(tl.a, tr.a), max(max(tc.a, bc.a), max(max(ml.a, mr.a), max(bl.a, br.a)))));
  if (maxA <= 1e-4) return vec4(0.0);

  float s = max(u_softness * 0.5, 1e-4);
  float lineMask = u_softness > 0.0
    ? smoothstep(u_threshold - s, u_threshold + s, grad)
    : (grad >= u_threshold ? 1.0 : 0.0);
  float inkA = clamp(lineMask * u_opacity * u_color.a, 0.0, 1.0);
  vec3 inkRgb = fx_straight(u_color);
  vec4 ink = vec4(inkRgb * inkA, inkA);
  if (u_only) return ink;
  return ink + src * (1.0 - inkA);
}
`,
});
