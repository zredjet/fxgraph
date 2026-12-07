import { defineNode, p } from "../define";

// 放射状ボリュームライト／ゴッドレイフィルタ（Wave 14）。
const GODRAYS_BRIGHT = /* glsl */ `
uniform sampler2D u_src;
uniform float u_threshold;

vec4 node(vec2 uv) {
  vec4 c = texture(u_src, uv);
  if (c.a <= 1e-5) return vec4(0.0);
  float luma = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  float m = smoothstep(u_threshold * 0.7, u_threshold + 0.25, luma);
  return vec4(c.rgb * m, c.a * m);
}
`;

const GODRAYS_MARCH = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_bright;
uniform vec2 u_center;
uniform float u_density;
uniform float u_decay;
uniform float u_weight;
uniform int u_samples;
uniform vec4 u_tint;
uniform bool u_only;

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  int count = clamp(u_samples, 4, 48);
  vec2 delta = (uv - u_center) * (u_density / float(count));
  vec2 coord = uv;
  float illum = 1.0;
  vec3 acc = vec3(0.0);
  float norm = 0.0;
  for (int i = 0; i < 48; i++) {
    if (i >= count) break;
    coord -= delta;
    if (coord.x >= 0.0 && coord.y >= 0.0 && coord.x <= 1.0 && coord.y <= 1.0) {
      acc += texture(u_bright, coord).rgb * illum;
    }
    norm += illum;
    illum *= u_decay;
  }
  vec3 tintRgb = fx_straight(u_tint);
  vec3 rays = (acc / max(norm, 1e-4)) * u_weight * tintRgb;
  // キャンバス端で急に切れないよう、ごく狭い外周 2% で光柱だけを滑らかに減衰する。
  float border = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  rays *= smoothstep(0.0, 0.04, border);
  float raysA = clamp(max(rays.r, max(rays.g, rays.b)), 0.0, 1.0);
  if (u_only) {
    return vec4(rays, raysA);
  }
  float outA = clamp(src.a + raysA * (1.0 - src.a * 0.35), 0.0, 1.0);
  return vec4(src.rgb + rays, outA);
}
`;

export default defineNode({
  type: "filter.godRays",
  summary:
    "指定した光源位置から高輝度画素を貫く放射状の光柱（ボリュームライト／ゴッドレイ）を重ねる。魔法陣の昇華、レベルアップ光柱、雲や結晶の割れ目から溢れる光を 1 ノードで演出する",
  inputs: {
    in: { doc: "元の画像。明るい画素から中心方向へ光柱を伸ばす" },
  },
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "光源の位置（UV）。光柱が広がる中心" }),
    threshold: p.number({ default: 0.35, hardMin: 0, hardMax: 4, min: 0, max: 1.5, doc: "発生しきい値。光柱を出す明るさの境界" }),
    density: p.number({ default: 0.65, hardMin: 0.05, hardMax: 2, min: 0.1, max: 1.2, doc: "光柱の長さ。大きいほど遠くまで光が伸びる" }),
    decay: p.number({ default: 0.94, hardMin: 0.5, hardMax: 0.995, min: 0.8, max: 0.98, doc: "減衰率。1 に近いほど光柱が長く残る" }),
    weight: p.number({ default: 1.2, hardMin: 0, hardMax: 6, min: 0, max: 3, doc: "光の強さ。放射光柱の明るさ倍率" }),
    samples: p.int({ default: 24, hardMin: 4, hardMax: 48, min: 12, max: 36, doc: "サンプル数。多いほど滑らかな光柱になる" }),
    tint: p.color({ default: "#fff0b8", doc: "光柱の色。乗算する光の色味" }),
    only: p.bool({ default: false, doc: "光柱だけ出す。オンにすると元画像を省き光柱のみ出力" }),
  },
  example: { center: [0.5, 0.5], threshold: 0.3, density: 0.6, decay: 0.93, weight: 1.4, samples: 24, tint: "#ffe6a0" },
  gizmos: [{ kind: "point", param: "center", label: "光源" }],
  render(ctx) {
    const prm = ctx.params;
    const bright = ctx.pass(GODRAYS_BRIGHT, { u_threshold: prm.threshold }, { u_src: ctx.inputs.in });
    return ctx.pass(
      GODRAYS_MARCH,
      {
        u_center: prm.center,
        u_density: prm.density,
        u_decay: prm.decay,
        u_weight: prm.weight,
        u_samples: prm.samples,
        u_tint: prm.tint,
        u_only: prm.only,
      },
      { u_src: ctx.inputs.in, u_bright: bright },
    );
  },
});
