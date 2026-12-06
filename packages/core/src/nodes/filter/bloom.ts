import { defineNode, p, type Tex } from "../define";
import { gaussianBlur } from "./gaussian";

// 多段ピラミッド・ブルーム（Wave 11）。
// 高輝度部分を抽出し、複数スケール（狭い芯から広いハローまで）のガウスぼかしを重ねることで、
// 単一半径の filter.glow では出せない奥行きのある発光と広い光暈を 1 ノードで描く。

const EXTRACT = /* glsl */ `
uniform sampler2D u_src;
uniform float u_threshold;
uniform float u_knee;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  if (src.a <= 1e-5) return vec4(0.0);
  float a = clamp(src.a, 0.0, 1.0);
  vec3 straight = src.rgb / a;
  float peak = max(straight.r, max(straight.g, straight.b));
  float knee = max(u_knee, 1e-4);
  float soft = clamp((peak - u_threshold + knee) / (2.0 * knee), 0.0, 1.0);
  float contrib = max(peak - u_threshold, soft * soft * knee) / max(peak, 1e-5);
  float w = clamp(contrib, 0.0, 1.0);
  return vec4(src.rgb * w, a * w);
}
`;

const SCALE = /* glsl */ `
uniform sampler2D u_src;
uniform float u_weight;

vec4 node(vec2 uv) {
  return texture(u_src, uv) * u_weight;
}
`;

const ACCUM = /* glsl */ `
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform float u_weight;

vec4 node(vec2 uv) {
  return texture(u_a, uv) + texture(u_b, uv) * u_weight;
}
`;

const COMBINE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_bloom;
uniform float u_strength;
uniform vec4 u_tint;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  vec4 raw = texture(u_bloom, uv);
  vec3 bloomRgb = raw.rgb * u_strength * u_tint.rgb;
  float bloomA = clamp(raw.a * u_strength * u_tint.a, 0.0, 1.0);
  if (u_mode == 2) return vec4(bloomRgb, bloomA);
  float srcA = clamp(src.a, 0.0, 1.0);
  float outA = clamp(srcA + bloomA * (1.0 - srcA), 0.0, 1.0);
  if (u_mode == 1) {
    // screen: 元の絵が暗い所ほど強く光り、白飛びを抑える。
    vec3 clamped = clamp(src.rgb, 0.0, 1.0);
    return vec4(src.rgb + bloomRgb * (1.0 - clamped), outA);
  }
  return vec4(src.rgb + bloomRgb, outA);
}
`;

export default defineNode({
  type: "filter.bloom",
  summary:
    "多段スケール（ピラミッド）のぼかしを重ねて、鋭い芯の光と広い光暈（ハロー）を同時に作るブルーム。filter.glow を何段も並べる代わりに 1 ノードで高品質な発光を作れる",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    threshold: p.number({
      default: 0.45,
      hardMin: 0,
      hardMax: 4,
      min: 0,
      max: 1.5,
      doc: "発光しきい値。0 で全体を光らせ、上げると明るい芯だけから光暈が出る",
    }),
    knee: p.number({
      default: 0.25,
      hardMin: 0,
      hardMax: 1,
      doc: "しきい値付近の滑らかさ（ソフトニー）。大きいほど発光の立ち上がりが柔らかくなる",
    }),
    radiusPx: p.number({
      default: 16,
      hardMin: 0,
      hardMax: 128,
      min: 2,
      max: 48,
      unit: "px",
      doc: "最も広い光暈の半径（px）。この半径に向けて levels 段のぼかしを重ねる",
    }),
    levels: p.int({
      default: 4,
      hardMin: 2,
      hardMax: 5,
      doc: "重ねるスケールの段数。多いほど芯の締まりと広いハローのグラデーションが滑らかになる",
    }),
    strength: p.number({
      default: 0.85,
      hardMin: 0,
      hardMax: 8,
      min: 0,
      max: 3,
      doc: "ブルームの強さ",
    }),
    tint: p.color({
      default: "#ffffff",
      doc: "ブルームの光暈に掛ける色",
    }),
    mode: p.enum({
      default: "add",
      options: ["add", "screen", "only"],
      doc: "重ね方。add は HDR 加算、screen は白飛びを抑えるスクリーン合成、only はブルーム成分だけ出力",
    }),
  },
  example: { threshold: 0.4, radiusPx: 18, levels: 4, strength: 0.9 },
  render(ctx) {
    const source = ctx.inputs.in;
    const { threshold, knee, radiusPx, levels, strength, tint, mode } = ctx.params;
    if (strength <= 0 || radiusPx <= 0) {
      return mode === 2 ? ctx.pass(COMBINE, { u_strength: 0, u_tint: tint, u_mode: 2 }, { u_src: source, u_bloom: source }) : source;
    }
    const bright = threshold > 0 ? ctx.pass(EXTRACT, { u_threshold: threshold, u_knee: knee }, { u_src: source }) : source;

    // 幾何級数的にスケールする多段ぼかし（狭い芯 → 中域 → 広いハロー）。
    // 64px を超える広域ハローは 2 回連続ガウス（分散の和）でアーティファクトなく広げる。
    const blurWide = (tex: Tex, radius: number): Tex => {
      if (radius <= 64) return gaussianBlur(ctx, tex, radius);
      const step = radius / Math.SQRT2;
      return gaussianBlur(ctx, gaussianBlur(ctx, tex, Math.min(64, step)), Math.min(64, step));
    };

    let accum: Tex | null = null;
    let totalWeight = 0;
    const scales: { radius: number; weight: number }[] = [];
    for (let i = 0; i < levels; i++) {
      const ratio = Math.pow(0.48, levels - 1 - i);
      const r = Math.max(1, radiusPx * ratio);
      const w = 1 / Math.pow(1.15, i);
      scales.push({ radius: r, weight: w });
      totalWeight += w;
    }
    for (const { radius, weight } of scales) {
      const layer = blurWide(bright, radius);
      const normW = weight / totalWeight;
      if (accum === null) {
        accum = ctx.pass(SCALE, { u_weight: normW }, { u_src: layer });
      } else {
        accum = ctx.pass(ACCUM, { u_weight: normW }, { u_a: accum, u_b: layer });
      }
    }
    return ctx.pass(COMBINE, { u_strength: strength, u_tint: tint, u_mode: mode }, { u_src: source, u_bloom: accum! });
  },
});
