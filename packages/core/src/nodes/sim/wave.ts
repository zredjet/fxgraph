import { defineNode, p, type Tex } from "../define";

// 決定的 2D 浅水波・波動方程式シミュレーション（Wave 19）。
// 状態を持つ（SPEC 14.2）。前ステップ（buffers.prev）と現ステップ（buffers.curr）の
// 高さ場を保持し、9 点等方ラプラシアンによる波動伝播・障害物反射・吸収境界を実行する。
// 高さ h ∈ [-2, 2] を 0.5 + h * 0.25 へ安全にエンコードして RGBA16F / RGBA8 双方で破綻しないようにする。

const CLEAR_WAVE = /* glsl */ `
vec4 node(vec2 uv) {
  return vec4(0.5, 0.5, 0.0, 1.0);
}
`;

const STEP_WAVE = /* glsl */ `
uniform sampler2D u_prev;
uniform sampler2D u_curr;
uniform sampler2D u_src;
uniform sampler2D u_obs;
uniform int u_hasObs;
uniform float u_speed;
uniform float u_damping;
uniform float u_impulse;
uniform int u_reflect;

float wv_dec(float e) { return (e - 0.5) * 4.0; }
float wv_enc(float h) { return clamp(h * 0.25 + 0.5, 0.0, 1.0); }

float wv_sample(vec2 p, float fallback) {
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) {
    return u_reflect > 0 ? fallback : 0.0;
  }
  if (u_hasObs > 0 && texture(u_obs, p).a > 0.5) {
    return 0.0;
  }
  return wv_dec(texture(u_curr, p).r);
}

vec4 node(vec2 uv) {
  if (u_hasObs > 0 && texture(u_obs, uv).a > 0.5) {
    return vec4(0.5, 0.5, 0.0, 1.0);
  }
  vec2 px = 1.0 / u_size;
  float C = wv_dec(texture(u_curr, uv).r);
  float P = wv_dec(texture(u_prev, uv).r);

  // 9 点等方ラプラシアン（円形波の格子異方性を抑える）
  float L = wv_sample(uv - vec2(px.x, 0.0), C);
  float R = wv_sample(uv + vec2(px.x, 0.0), C);
  float T = wv_sample(uv - vec2(0.0, px.y), C);
  float B = wv_sample(uv + vec2(0.0, px.y), C);
  float TL = wv_sample(uv + vec2(-px.x, -px.y), C);
  float TR = wv_sample(uv + vec2(px.x, -px.y), C);
  float BL = wv_sample(uv + vec2(-px.x, px.y), C);
  float BR = wv_sample(uv + vec2(px.x, px.y), C);
  float lap = (L + R + T + B) * 0.2 + (TL + TR + BL + BR) * 0.05 - C;

  // CFL 安定条件: c2 <= 0.85
  float c = clamp(u_speed, 0.02, 0.45);
  float c2 = c * c * 4.0;
  float next = (2.0 * C - P + c2 * lap) * clamp(u_damping, 0.5, 0.9995);

  // 入力波源の注入（自己飽和付きで連続波源でも発散しない）
  vec4 src = texture(u_src, uv);
  float emit = max(src.a, fx_scalar(src));
  if (emit > 1e-4 && u_impulse > 0.0) {
    float head = 1.0 - clamp(abs(next) * 0.45, 0.0, 0.92);
    next += emit * u_impulse * 0.24 * head;
  }

  // 非反射モード時は外周 7% で滑らかに吸収し W_CLIPPED を防ぐ
  if (u_reflect == 0) {
    float margin = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    float sponge = smoothstep(0.0, 0.075, margin);
    next *= mix(0.6, 1.0, sponge);
  }

  return vec4(wv_enc(next), wv_enc(next - C), 0.0, 1.0);
}
`;

const OUTPUT_WAVE = /* glsl */ `
uniform sampler2D u_curr;
uniform sampler2D u_obs;
uniform int u_hasObs;
uniform int u_mode;
uniform float u_gain;
uniform int u_reflect;

float wv_dec(float e) { return (e - 0.5) * 4.0; }

vec4 node(vec2 uv) {
  if (u_hasObs > 0 && texture(u_obs, uv).a > 0.5) {
    if (u_mode == 1) return vec4(0.0);
    return vec4(0.0);
  }
  vec2 px = 1.0 / u_size;
  float C = wv_dec(texture(u_curr, uv).r);
  float L = wv_dec(texture(u_curr, clamp(uv - vec2(px.x, 0.0), 0.0, 1.0)).r);
  float R = wv_dec(texture(u_curr, clamp(uv + vec2(px.x, 0.0), 0.0, 1.0)).r);
  float T = wv_dec(texture(u_curr, clamp(uv - vec2(0.0, px.y), 0.0, 1.0)).r);
  float B = wv_dec(texture(u_curr, clamp(uv + vec2(0.0, px.y), 0.0, 1.0)).r);

  float edgeFade = 1.0;
  if (u_reflect == 0) {
    float m = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    edgeFade = smoothstep(0.0, 0.04, m);
  }

  float dhdx = (R - L) * 0.5;
  float dhdy = (B - T) * 0.5;
  float grad = length(vec2(dhdx, dhdy));

  if (u_mode == 1) {
    // OpenGL / Godot 4 互換の +Y 上向き法線マップ
    vec3 n = normalize(vec3(-dhdx * u_gain * 5.0, dhdy * u_gain * 5.0, 1.0));
    float a = clamp(smoothstep(0.008, 0.06, grad * u_gain + abs(C) * u_gain * 0.35) * edgeFade, 0.0, 1.0);
    vec3 rgb = n * 0.5 + 0.5;
    return vec4(rgb * a, a);
  }

  if (u_mode == 2) {
    // 集光コースティクス（波の曲率による光束集中）
    float lap = (L + R + T + B) * 0.25 - C;
    float focus = clamp((-lap * 9.0 + max(C, 0.0) * 0.45) * u_gain * edgeFade, 0.0, 1.0);
    float a = smoothstep(0.02, 0.18, focus) * focus;
    return vec4(vec3(a), a);
  }

  if (u_mode == 3) {
    // 波頭と急勾配の泡・白波マスク
    float foam = clamp((max(C, 0.0) * 1.15 + grad * 4.5) * u_gain * edgeFade, 0.0, 1.0);
    float a = smoothstep(0.12, 0.55, foam);
    return vec4(vec3(a * foam), a);
  }

  // mode 0: height（波の高さ。正の山を明るく、谷にもわずかな陰影）
  float amp = clamp((max(C, 0.0) * 1.1 + abs(C) * 0.35 + grad * 1.4) * u_gain * edgeFade, 0.0, 1.0);
  float val = clamp((0.45 + C * 0.75 * u_gain), 0.0, 1.0);
  float a = smoothstep(0.02, 0.12, amp) * amp;
  return vec4(vec3(val * a), a);
}
`;

export default defineNode({
  type: "sim.wave",
  summary: "決定的 2D 波動方程式シミュレーション（状態を持つ）。水面の波紋反射・衝撃波干渉・法線マップ・コースティクスを物理計算で生成する",
  inputs: {
    in: { doc: "波源の画像。明るい部分・不透明部分から波紋が発生する" },
    obstacle: { optional: true, doc: "障害物マスク（任意）。アルファ 0.5 以上の領域が壁になり波を反射する" },
  },
  params: {
    speed: p.number({
      default: 0.34,
      min: 0.05,
      max: 0.45,
      hardMin: 0.02,
      hardMax: 0.45,
      animatable: true,
      doc: "波の伝わる速さ。大きいほど速く広がる（CFL 安定範囲 0.45 まで）",
    }),
    damping: p.number({
      default: 0.96,
      min: 0.85,
      max: 0.995,
      hardMin: 0.5,
      hardMax: 0.999,
      animatable: true,
      doc: "波の残りやすさ。1 に近いほど波紋が長く減衰せず響き続ける",
    }),
    impulse: p.number({
      default: 1.0,
      min: 0,
      max: 2.5,
      hardMin: 0,
      hardMax: 6,
      animatable: true,
      doc: "波源の押し込み。in から波を起こす強さ。0 にすると既存の波だけが広がる",
    }),
    substeps: p.int({
      default: 3,
      min: 1,
      max: 8,
      hardMin: 1,
      hardMax: 12,
      doc: "計算の分割数。1 フレームあたりの波動ステップ数。多いほど遠くまで届く",
    }),
    reflect: p.bool({
      default: false,
      doc: "枠で跳ね返す。オンにするとキャンバス端で波が反射する。オフなら端で吸収される",
    }),
    outputMode: p.enum({
      default: "height",
      options: ["height", "normal", "caustics", "foam"],
      doc: "出力する場。height は波紋の明暗、normal は法線マップ、caustics は集光模様、foam は白波マスク",
    }),
    gain: p.number({
      default: 1.4,
      min: 0.2,
      max: 4,
      hardMin: 0.1,
      hardMax: 10,
      animatable: true,
      doc: "出力の強調倍率。波紋のコントラストや法線の凹凸の強さ",
    }),
  },
  example: { speed: 0.35, damping: 0.96, impulse: 1.1, outputMode: "height" },
  stateful: true,
  substeps: (params) => Math.max(1, Math.trunc(Number(params.substeps ?? 2))),
  render(ctx) {
    const { speed, damping, impulse, reflect, outputMode, gain } = ctx.params;
    const src = ctx.inputs.in;
    const obs = ctx.inputs.obstacle;

    const prev: Tex = ctx.buffers.prev ?? ctx.pass(CLEAR_WAVE, {}, {});
    const curr: Tex = ctx.buffers.curr ?? ctx.pass(CLEAR_WAVE, {}, {});

    const next = ctx.pass(
      STEP_WAVE,
      {
        u_hasObs: obs ? 1 : 0,
        u_speed: speed,
        u_damping: damping,
        u_impulse: impulse,
        u_reflect: reflect ? 1 : 0,
      },
      {
        u_prev: prev,
        u_curr: curr,
        u_src: src,
        u_obs: obs ?? curr,
      },
    );

    ctx.setBuffer("prev", curr);
    ctx.setBuffer("curr", next);

    return ctx.pass(
      OUTPUT_WAVE,
      {
        u_hasObs: obs ? 1 : 0,
        u_mode: outputMode,
        u_gain: gain,
        u_reflect: reflect ? 1 : 0,
      },
      {
        u_curr: next,
        u_obs: obs ?? next,
      },
    );
  },
});
