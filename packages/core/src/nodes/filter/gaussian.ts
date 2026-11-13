// ガウスぼかし。filter.blur と filter.glow が使う。

import type { RenderContext, Tex } from "../define";

// 1 方向のガウスぼかし。横、縦の順に 2 回かける。
// σ は radiusPx の半分。±3σ（radiusPx の 1.5 倍）で打ち切り、重みの合計で割る。
const BLUR = /* glsl */ `
uniform sampler2D u_src;
uniform vec2 u_direction;
uniform float u_radiusPx;

vec4 node(vec2 uv) {
  float sigma = u_radiusPx * 0.5;
  int reach = int(ceil(u_radiusPx * 1.5));
  vec2 stepUv = u_direction / u_size;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -reach; i <= reach; i++) {
    float x = float(i) / sigma;
    float weight = exp(-0.5 * x * x);
    sum += texture(u_src, uv + stepUv * float(i)) * weight;
    total += weight;
  }
  return sum / total;
}
`;

/** source をぼかしたテクスチャを返す。radiusPx が 0 以下なら、source をそのまま返す。 */
export function gaussianBlur(ctx: Pick<RenderContext, "pass">, source: Tex, radiusPx: number): Tex {
  if (radiusPx <= 0) return source;
  const horizontal = ctx.pass(BLUR, { u_direction: [1, 0], u_radiusPx: radiusPx }, { u_src: source });
  return ctx.pass(BLUR, { u_direction: [0, 1], u_radiusPx: radiusPx }, { u_src: horizontal });
}
