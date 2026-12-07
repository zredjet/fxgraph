import { defineNode, p, type Tex } from "../define";

// Jump Flooding Algorithm（JFA）による厳密ユークリッド距離場（SDF）生成フィルタ（Wave 15）。
// 任意の図形・スプライトの輪郭から正確な距離場を生成し、filter.contour / color.ramp / filter.normalMap と組み合わせる。

const SDF_SEED = /* glsl */ `
uniform sampler2D u_src;
uniform float u_threshold;
uniform bool u_seedInside;

vec4 node(vec2 uv) {
  float a = texture(u_src, uv).a;
  bool isSeed = u_seedInside ? (a >= u_threshold) : (a < u_threshold);
  return isSeed ? vec4(uv.x, uv.y, 1.0, 1.0) : vec4(0.0, 0.0, 0.0, 1.0);
}
`;

const SDF_JUMP = /* glsl */ `
uniform sampler2D u_jfa;
uniform float u_step;

vec4 node(vec2 uv) {
  vec2 invSize = 1.0 / max(u_size, vec2(1.0));
  vec4 best = texture(u_jfa, uv);
  float bestDistSq = best.b > 0.5 ? dot((uv - best.rg) * u_size, (uv - best.rg) * u_size) : 1e20;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec2 sampleUv = uv + vec2(float(dx), float(dy)) * u_step * invSize;
      if (sampleUv.x < 0.0 || sampleUv.y < 0.0 || sampleUv.x > 1.0 || sampleUv.y > 1.0) continue;
      vec4 cand = texture(u_jfa, sampleUv);
      if (cand.b > 0.5) {
        vec2 diff = (uv - cand.rg) * u_size;
        float d2 = dot(diff, diff);
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          best = cand;
        }
      }
    }
  }
  return best;
}
`;

const SDF_RESOLVE_SINGLE = /* glsl */ `
uniform sampler2D u_jfa;
uniform float u_maxDist;
uniform float u_falloff;
uniform bool u_insideMode;
uniform bool u_invert;

vec4 node(vec2 uv) {
  vec4 s = texture(u_jfa, uv);
  float dist = s.b > 0.5 ? max(0.0, length((uv - s.rg) * u_size) - 0.5) : u_maxDist;
  float norm = clamp(dist / max(u_maxDist, 1e-4), 0.0, 1.0);
  // outside: 内側が 1、外側へ離れるほど 0。inside: 外側が 0、内側へ深いほど 1。
  float v = u_insideMode ? norm : (1.0 - norm);
  if (u_invert) v = 1.0 - v;
  v = pow(clamp(v, 0.0, 1.0), u_falloff);
  return vec4(v);
}
`;

const SDF_RESOLVE_SIGNED = /* glsl */ `
uniform sampler2D u_jfaIn;
uniform sampler2D u_jfaOut;
uniform float u_maxDist;
uniform float u_falloff;
uniform bool u_invert;

vec4 node(vec2 uv) {
  vec4 sIn = texture(u_jfaIn, uv);
  vec4 sOut = texture(u_jfaOut, uv);
  float dOut = sIn.b > 0.5 ? max(0.0, length((uv - sIn.rg) * u_size) - 0.5) : u_maxDist;
  float dIn = sOut.b > 0.5 ? max(0.0, length((uv - sOut.rg) * u_size) - 0.5) : u_maxDist;
  // 輪郭上（dIn=0, dOut=0）で 0.5、内側へ +maxDist で 1.0、外側へ -maxDist で 0.0。
  float signedDist = (dIn - dOut) / max(u_maxDist, 1e-4);
  float v = clamp(0.5 + 0.5 * signedDist, 0.0, 1.0);
  if (u_invert) v = 1.0 - v;
  v = pow(clamp(v, 0.0, 1.0), u_falloff);
  return vec4(v);
}
`;

function runJfa(
  ctx: {
    pass(fragment: string, uniforms: Record<string, number | boolean | readonly number[]>, inputs: Record<string, Tex | { tex: Tex; wrap?: "clamp"; filter?: "nearest" }>): Tex;
  },
  src: Tex,
  threshold: number,
  seedInside: boolean,
  maxStep: number,
): Tex {
  let cur = ctx.pass(SDF_SEED, { u_threshold: threshold, u_seedInside: seedInside }, { u_src: { tex: src, wrap: "clamp", filter: "nearest" } });
  let step = 1;
  while (step * 2 <= maxStep) step *= 2;
  while (step >= 1) {
    cur = ctx.pass(SDF_JUMP, { u_step: step }, { u_jfa: { tex: cur, wrap: "clamp", filter: "nearest" } });
    step = Math.floor(step / 2);
  }
  return cur;
}

export default defineNode({
  type: "filter.sdf",
  summary:
    "任意の図形・スプライトのアルファ輪郭から Jump Flooding（JFA）で厳密な距離場（SDF）を生成する。filter.contour で任意シルエット沿いの同心波紋オーラ、filter.normalMap で滑らかな広域 3D ベベル、color.ramp で広域リム発光を作れる",
  inputs: {
    in: { doc: "元の画像。アルファ輪郭から距離場を計算する" },
  },
  params: {
    mode: p.enum({
      default: "outside",
      options: ["outside", "inside", "signed"],
      doc: "距離場の種類。outside は外向き減衰、inside は内側への深さ、signed は境界 0.5 の符号付き距離場",
    }),
    maxDistancePx: p.number({
      default: 24,
      hardMin: 1,
      hardMax: 256,
      min: 4,
      max: 64,
      unit: "px",
      doc: "最大距離（px）。この距離で 0（または 1）に達する",
    }),
    threshold: p.number({ default: 0.5, hardMin: 0.01, hardMax: 0.99, doc: "輪郭しきい値。内側とみなすアルファの境界" }),
    falloff: p.number({ default: 1.0, hardMin: 0.2, hardMax: 4, min: 0.4, max: 2.5, doc: "減衰カーブ。1 で直線、上げると輪郭付近が鋭く落ちる" }),
    invert: p.bool({ default: false, doc: "距離を反転。明暗の向きを逆にする" }),
  },
  example: { mode: "outside", maxDistancePx: 28, threshold: 0.5, falloff: 1.0 },
  render(ctx) {
    const prm = ctx.params;
    const maxDim = Math.max(ctx.size[0], ctx.size[1]);
    const maxStep = Math.max(1, Math.min(maxDim, Math.ceil(prm.maxDistancePx)));
    if (prm.mode === 2) {
      // signed: 内側シード（外側距離 dOut）と外側シード（内側距離 dIn）の双方を JFA で求める。
      const jfaIn = runJfa(ctx, ctx.inputs.in, prm.threshold, true, maxStep);
      const jfaOut = runJfa(ctx, ctx.inputs.in, prm.threshold, false, maxStep);
      return ctx.pass(
        SDF_RESOLVE_SIGNED,
        { u_maxDist: prm.maxDistancePx, u_falloff: prm.falloff, u_invert: prm.invert },
        {
          u_jfaIn: { tex: jfaIn, wrap: "clamp", filter: "nearest" },
          u_jfaOut: { tex: jfaOut, wrap: "clamp", filter: "nearest" },
        },
      );
    }
    const insideMode = prm.mode === 1;
    // outsideMode は内側ピクセルをシードにして外側からの距離を求め、insideMode は外側ピクセルをシードにして内側深さを求める。
    const jfa = runJfa(ctx, ctx.inputs.in, prm.threshold, !insideMode, maxStep);
    return ctx.pass(
      SDF_RESOLVE_SINGLE,
      { u_maxDist: prm.maxDistancePx, u_falloff: prm.falloff, u_insideMode: insideMode, u_invert: prm.invert },
      { u_jfa: { tex: jfa, wrap: "clamp", filter: "nearest" } },
    );
  },
});
