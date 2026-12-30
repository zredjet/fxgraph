import { defineNode, p } from "../define";

// 2 位相クロスフェード・フローマップ歪み（Wave 11）。
// phase を 0 から整数まで動かすと、2 つの位相が滑らかに入れ替わり、継ぎ目なく流れ続けるループ素材になる。
export default defineNode({
  type: "distort.flow",
  summary:
    "2 つの位相をクロスフェードさせながら map に沿って画像を流し続ける歪み（フローマップ）。phase を 0 から整数（t など）へ動かすと、継ぎ目のない無限ループの炎・水面・毒沼・オーラを作れる",
  inputs: {
    in: { doc: "歪ませる元の画像" },
    map: {
      wrap: "mirror",
      doc: "流れを決めるマップ。noise.fbm をそのままつなぐと curl / gradient モードで自動的に渦や流れに変換される。rg モードでは R=横流れ・G=縦流れ（0.5 が静止）として読む",
    },
  },
  params: {
    strength: p.number({
      default: 0.08,
      hardMin: 0,
      hardMax: 1,
      min: 0,
      max: 0.35,
      doc: "流れによる歪みの強さ（短辺を 1.0 とする長さ）",
    }),
    phase: p.number({
      default: 0,
      min: 0,
      max: 4,
      doc: "流れの位相。0 から 1（または整数）へ動かすと 1 周して完全に元の絵へつながる（loop: true では \"t\" を書く）",
    }),
    mapMode: p.enum({
      default: "curl",
      options: ["curl", "gradient", "rg"],
      doc: "map の読み方。curl はグレースケールノイズの回転勾配（渦を巻く流体）、gradient は明暗の勾配方向、rg は R/G チャンネルを直接 2D ベクトルとして読む",
    }),
    speed: p.number({
      default: 1,
      min: -4,
      max: 4,
      doc: "位相の倍率。整数（1、2、-1 など）にするとループの継ぎ目が保たれる。負で逆向きに流れる",
    }),
  },
  example: { strength: 0.08, phase: "t", mapMode: "curl" },
  fragment: /* glsl */ `
vec4 flow_sampleIn(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec2 flow_vector(vec2 uv, int mapMode) {
  if (mapMode == MAP_MODE_RG) {
    vec2 rg = texture(u_map, uv).rg * 2.0 - 1.0;
    return rg;
  }
  vec2 eps = vec2(2.0) / max(u_size, vec2(1.0));
  float l = fx_scalar(texture(u_map, uv - vec2(eps.x, 0.0)));
  float r = fx_scalar(texture(u_map, uv + vec2(eps.x, 0.0)));
  float u = fx_scalar(texture(u_map, uv - vec2(0.0, eps.y)));
  float d = fx_scalar(texture(u_map, uv + vec2(0.0, eps.y)));
  vec2 grad = vec2(r - l, d - u) * 4.0;
  float len = length(grad);
  if (len > 1.0) grad /= len;
  if (mapMode == MAP_MODE_GRADIENT) return grad;
  // curl: 勾配を 90 度回して発散ゼロの渦フローを作る。
  return vec2(grad.y, -grad.x);
}

vec4 node(vec2 uv) {
  if (u_strength <= 0.0) return texture(u_in, uv);
  vec2 flow = fx_unitToUv(flow_vector(uv, u_mapMode) * u_strength);
  float ph = u_phase * u_speed;
  float p0 = fract(ph);
  float p1 = fract(ph + 0.5);
  // 余弦クロスフェードにより、折り返し点（p0=0, 0.5）での変化率が滑らかになりループ継ぎ目が目立たない。
  float w = 0.5 + 0.5 * cos(6.28318530718 * p0);
  vec4 c0 = flow_sampleIn(uv - flow * (p0 - 0.5));
  vec4 c1 = flow_sampleIn(uv - flow * (p1 - 0.5));
  return mix(c0, c1, w);
}
`,
});
