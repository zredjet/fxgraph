import { defineNode, p } from "../define";

// 光学アナモルフィックフレア・スターバースト・虹ゴースト（Wave 13）。
const BRIGHT_EXTRACT = /* glsl */ `
uniform sampler2D u_src;
uniform float u_threshold;

vec4 node(vec2 uv) {
  vec4 c = texture(u_src, uv);
  if (c.a <= 1e-5) return vec4(0.0);
  float luma = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  float mask = smoothstep(u_threshold * 0.75, u_threshold + 0.25, luma);
  return vec4(c.rgb * mask, c.a * mask);
}
`;

const FLARE_COMPOSITE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_bright;
uniform float u_intensity;
uniform float u_streakLength;
uniform float u_streakAngle;
uniform int u_rays;
uniform int u_ghosts;
uniform float u_ghostSpread;
uniform vec4 u_tint;
uniform vec2 u_center;

vec3 flare_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(0.0);
  return texture(u_bright, uv).rgb;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_src, uv);
  if (u_intensity <= 1e-5) return src;

  vec3 tintRgb = fx_straight(u_tint);
  vec3 acc = vec3(0.0);

  // 1. アナモルフィック水平／斜め光条
  if (u_streakLength > 1e-4) {
    vec2 dir = fx_unitToUv(fx_rotate(vec2(1.0, 0.0), u_streakAngle));
    const int STREAK_STEPS = 12;
    vec3 streak = vec3(0.0);
    float wSum = 0.0;
    for (int i = 1; i <= STREAK_STEPS; i++) {
      float frac = float(i) / float(STREAK_STEPS);
      float w = exp(-frac * 3.1);
      vec2 off = dir * (frac * u_streakLength);
      streak += (flare_sample(uv + off) + flare_sample(uv - off)) * w;
      wSum += 2.0 * w;
    }
    acc += (streak / max(wSum, 1e-4)) * tintRgb * 2.2;
  }

  // 2. 多角スターバースト光条
  if (u_rays > 0 && u_streakLength > 1e-4) {
    float rayLen = u_streakLength * 0.62;
    const int RAY_STEPS = 7;
    vec3 starAcc = vec3(0.0);
    float rayNorm = 0.0;
    for (int r = 0; r < 12; r++) {
      if (r >= u_rays) break;
      float deg = u_streakAngle + 180.0 * float(r) / float(u_rays);
      vec2 dir = fx_unitToUv(fx_rotate(vec2(1.0, 0.0), deg));
      for (int i = 1; i <= RAY_STEPS; i++) {
        float frac = float(i) / float(RAY_STEPS);
        float w = exp(-frac * 3.4);
        vec2 off = dir * (frac * rayLen);
        starAcc += (flare_sample(uv + off) + flare_sample(uv - off)) * w;
        rayNorm += 2.0 * w;
      }
    }
    acc += (starAcc / max(rayNorm, 1e-4)) * mix(vec3(1.0), tintRgb, 0.55) * 1.9;
  }

  // 3. 光学レンズゴースト（center を対称軸に RGB 分散付きで反転投影）
  if (u_ghosts > 0) {
    vec2 toCenter = u_center - uv;
    float edgeFade = smoothstep(0.0, 0.2, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
    vec3 ghostAcc = vec3(0.0);
    for (int g = 1; g <= 5; g++) {
      if (g > u_ghosts) break;
      float scale = (0.35 + float(g) * 0.42) * u_ghostSpread;
      vec2 baseUv = u_center + toCenter * scale;
      vec2 disp = toCenter * 0.025;
      float rCh = flare_sample(baseUv + disp).r;
      float gCh = flare_sample(baseUv).g;
      float bCh = flare_sample(baseUv - disp).b;
      vec3 gCol = vec3(rCh, gCh, bCh);
      float weight = 0.36 / float(g);
      ghostAcc += gCol * weight;
    }
    acc += ghostAcc * mix(tintRgb, vec3(1.0, 0.86, 0.95), 0.35) * edgeFade;
  }

  vec3 flare = acc * u_intensity;
  float flareA = clamp(max(flare.r, max(flare.g, flare.b)), 0.0, 1.0);
  // 加算光として重ねつつ、透明背景上でも視認できるアルファを与える。
  float outA = clamp(src.a + flareA * (1.0 - src.a * 0.35), 0.0, 1.0);
  return vec4(src.rgb + flare, outA);
}
`;

export default defineNode({
  type: "filter.lensFlare",
  summary:
    "高輝度部分からアナモルフィック光条・多角スターバースト・虹色レンズゴーストを重ねる光学フレア。クリティカルヒット、必殺技、回復、アイテム獲得の輝きを 1 ノードで演出する",
  inputs: {
    in: { doc: "元の画像。threshold を超える明るい画素がフレアの光源になる" },
  },
  params: {
    threshold: p.number({ default: 0.65, hardMin: 0, hardMax: 4, min: 0.2, max: 1.5, doc: "発生しきい値。フレアを出す明るさの境界" }),
    intensity: p.number({ default: 1.1, hardMin: 0, hardMax: 5, min: 0, max: 3, doc: "フレア全体の強さ" }),
    streakLength: p.number({ default: 0.34, hardMin: 0, hardMax: 1, min: 0.05, max: 0.7, doc: "光条の長さ（短辺を 1.0 とする割合）。アナモルフィック光条の長さ" }),
    streakAngle: p.number({ default: 0, unit: "deg", doc: "光条の角度（度）。アナモルフィック光条の向き。0 で横一文字" }),
    rays: p.int({ default: 4, hardMin: 0, hardMax: 12, min: 0, max: 8, doc: "放射スターバーストの本数。0 でアナモルフィック光条のみ" }),
    ghosts: p.int({ default: 3, hardMin: 0, hardMax: 5, doc: "レンズゴーストの個数。0 でオフ" }),
    ghostSpread: p.number({ default: 0.6, hardMin: 0.1, hardMax: 1.5, doc: "ゴーストの広がり。レンズゴーストの広がり倍率" }),
    tint: p.color({ default: "#9ad8ff", doc: "光条の色味" }),
    center: p.vec2({ default: [0.5, 0.5], doc: "レンズ光学中心（UV）。ゴーストの反転対称軸になる" }),
  },
  example: { threshold: 0.6, intensity: 1.3, streakLength: 0.38, streakAngle: 0, rays: 4, ghosts: 3, tint: "#8ee6ff" },
  gizmos: [{ kind: "point", param: "center", label: "光学中心" }],
  render(ctx) {
    const p = ctx.params;
    const bright = ctx.pass(BRIGHT_EXTRACT, { u_threshold: p.threshold }, { u_src: ctx.inputs.in });
    return ctx.pass(
      FLARE_COMPOSITE,
      {
        u_intensity: p.intensity,
        u_streakLength: p.streakLength,
        u_streakAngle: p.streakAngle,
        u_rays: p.rays,
        u_ghosts: p.ghosts,
        u_ghostSpread: p.ghostSpread,
        u_tint: p.tint,
        u_center: p.center,
      },
      { u_src: ctx.inputs.in, u_bright: bright },
    );
  },
});
