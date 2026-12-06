import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

const NORMAL_MAP = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_height;
uniform float u_bevelPx;
uniform float u_strength;
uniform int u_channel;
uniform bool u_invertY;
uniform bool u_keepAlpha;

float nm_height(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  vec4 c = texture(u_height, uv);
  return u_channel == 1 ? fx_scalar(c) : c.a;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  float alpha = clamp(src.a, 0.0, 1.0);
  if (u_keepAlpha && alpha <= 1e-5) return vec4(0.0);
  vec2 texel = 1.0 / u_size;
  float dx = (nm_height(uv + vec2(texel.x, 0.0)) - nm_height(uv - vec2(texel.x, 0.0))) * 0.5;
  float dy = (nm_height(uv + vec2(0.0, texel.y)) - nm_height(uv - vec2(0.0, texel.y))) * 0.5;
  float gain = u_bevelPx * 2.5 * u_strength;
  // OpenGL / Godot 標準の接線空間法線（+X 右、+Y 上、+Z 手前）。invertY で DirectX 系の +Y 下に反転。
  float ny = u_invertY ? (-dy * gain) : (dy * gain);
  vec3 n = normalize(vec3(-dx * gain, ny, 1.0));
  vec3 rgb = n * 0.5 + 0.5;
  if (u_keepAlpha) return vec4(rgb * alpha, alpha);
  vec3 flatNormal = vec3(0.5, 0.5, 1.0);
  return vec4(mix(flatNormal, rgb, alpha), 1.0);
}
`;

export default defineNode({
  type: "filter.normalMap",
  summary: "画像の輪郭や明るさの高さ場から接線空間法線マップ（RGB）を生成する。Godot 4 の CanvasTexture や Unity URP 2D の動的 2D ライティング対応素材に使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    bevelPx: p.number({
      default: 4,
      hardMin: 0.5,
      hardMax: 32,
      min: 1,
      max: 16,
      unit: "px",
      doc: "縁の丸みの幅（px。大きいほど、なだらかな法線になる）",
    }),
    strength: p.number({
      default: 1.2,
      hardMin: 0,
      hardMax: 10,
      min: 0.2,
      max: 4,
      doc: "法線の傾きの強さ（大きいほど凹凸がくっきりする）",
    }),
    channel: p.enum({
      default: "alpha",
      options: ["alpha", "luma"],
      doc: "高さとして使う値。alpha は形の縁の丸み、luma は明るさの起伏",
    }),
    invertY: p.bool({
      default: false,
      doc: "緑チャンネルを反転する（DirectX 系など +Y 下向きの法線マップに合わせる）",
    }),
    keepAlpha: p.bool({
      default: true,
      doc: "元のアルファを保つ（オフにすると透明部分も平坦な法線 #8080ff で埋める）",
    }),
  },
  example: { bevelPx: 4, strength: 1.5, channel: "alpha" },
  render(ctx) {
    const { bevelPx, strength, channel, invertY, keepAlpha } = ctx.params;
    const height = gaussianBlur(ctx, ctx.inputs.in, bevelPx);
    return ctx.pass(
      NORMAL_MAP,
      { u_bevelPx: bevelPx, u_strength: strength, u_channel: channel, u_invertY: invertY, u_keepAlpha: keepAlpha },
      { u_src: ctx.inputs.in, u_height: height },
    );
  },
});
