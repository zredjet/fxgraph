import { defineNode, p, type Tex } from "../define";

// 決定的 2D Gray-Scott 反応拡散シミュレーション（Wave 19）。
// 状態を持つ（SPEC 14.2）。2 種の化学濃度 (u, v) を buffers.state の RG チャンネルで保持し、
// 9 点等方ラプラシアンによる拡散・反応でサンゴ・迷路・斑点・浸食紋様を決定的に成長させる。

const INIT_STATE = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_mask;
uniform int u_hasMask;
uniform int u_seed;

vec4 node(vec2 uv) {
  if (u_hasMask > 0 && texture(u_mask, uv).a < 0.05) {
    return vec4(1.0, 0.0, 0.0, 1.0);
  }
  vec4 src = texture(u_src, uv);
  float s = clamp(max(src.a, fx_scalar(src)), 0.0, 1.0);
  // 3px ブロック単位＋1px 微細の決定的ハッシュで初期対称性を破り、早いフレームから分岐を立ち上げる
  ivec3 coarse = ivec3(floor(uv * u_size / 3.0), 0);
  ivec3 fine = ivec3(floor(uv * u_size), 1);
  float hc = fx_hashToFloat(fx_hash3(coarse, uint(max(u_seed, 0)) + 17u));
  float hf = fx_hashToFloat(fx_hash3(fine, uint(max(u_seed, 0)) + 53u));
  float n = hc * 0.75 + hf * 0.25;
  float v = s > 0.05 && n > 0.28 ? clamp(s * (0.35 + 0.5 * n), 0.0, 1.0) : 0.0;
  float u = clamp(1.0 - v * 0.9, 0.0, 1.0);
  return vec4(u, v, 0.0, 1.0);
}
`;

const STEP_REACTION = /* glsl */ `
uniform sampler2D u_state;
uniform sampler2D u_src;
uniform sampler2D u_mask;
uniform int u_hasMask;
uniform float u_feed;
uniform float u_kill;
uniform float u_inject;
uniform int u_seed;

vec2 rd_read(vec2 p) {
  vec2 q = clamp(p, vec2(0.0), vec2(1.0));
  if (u_hasMask > 0 && texture(u_mask, q).a < 0.05) {
    return vec2(1.0, 0.0);
  }
  return texture(u_state, q).rg;
}

vec4 node(vec2 uv) {
  float domain = u_hasMask > 0 ? smoothstep(0.05, 0.25, texture(u_mask, uv).a) : 1.0;
  if (domain <= 0.0) {
    return vec4(1.0, 0.0, 0.0, 1.0);
  }

  vec2 px = 1.0 / u_size;
  vec2 C = texture(u_state, uv).rg;
  vec2 L = rd_read(uv - vec2(px.x, 0.0));
  vec2 R = rd_read(uv + vec2(px.x, 0.0));
  vec2 T = rd_read(uv - vec2(0.0, px.y));
  vec2 B = rd_read(uv + vec2(0.0, px.y));
  vec2 TL = rd_read(uv + vec2(-px.x, -px.y));
  vec2 TR = rd_read(uv + vec2(px.x, -px.y));
  vec2 BL = rd_read(uv + vec2(-px.x, px.y));
  vec2 BR = rd_read(uv + vec2(px.x, px.y));

  vec2 lap = (L + R + T + B) * 0.2 + (TL + TR + BL + BR) * 0.05 - C;

  float u = C.x;
  float v = C.y;
  float uvv = u * v * v;
  float dt = 1.0;
  float nu = u + (1.0 * lap.x - uvv + u_feed * (1.0 - u)) * dt;
  float nv = v + (0.5 * lap.y + uvv - (u_feed + u_kill) * v) * dt;

  if (u_inject > 1e-4) {
    vec4 src = texture(u_src, uv);
    float s = clamp(max(src.a, fx_scalar(src)), 0.0, 1.0);
    if (s > 0.05) {
      ivec3 cell = ivec3(floor(uv * u_size / 3.0), u_frame);
      float h = fx_hashToFloat(fx_hash3(cell, uint(max(u_seed, 0)) + 91u));
      if (h > 0.45) {
        float addV = s * (0.25 + 0.35 * h) * u_inject * 0.45;
        nv = clamp(nv + addV, 0.0, 1.0);
        nu = clamp(nu - addV * 0.5, 0.0, 1.0);
      }
    }
  }

  // 外周の端切れを防ぐソフト吸収
  float margin = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float edge = smoothstep(0.0, 0.035, margin) * domain;
  nv *= edge;
  nu = mix(1.0, nu, edge);

  return vec4(clamp(nu, 0.0, 1.0), clamp(nv, 0.0, 1.0), 0.0, 1.0);
}
`;

const OUTPUT_REACTION = /* glsl */ `
uniform sampler2D u_state;
uniform float u_contrast;

vec4 node(vec2 uv) {
  float v = texture(u_state, uv).g;
  float edgeHi = mix(0.36, 0.16, clamp((u_contrast - 0.5) / 3.5, 0.0, 1.0));
  float a = smoothstep(0.06, max(0.11, edgeHi), v);
  float ridge = smoothstep(0.06, 0.44, v);
  float lum = clamp(pow(ridge, mix(1.2, 0.75, clamp((u_contrast - 0.5) / 3.5, 0.0, 1.0))), 0.0, 1.0);
  return vec4(vec3(lum * a), a);
}
`;

const PRESET_FK: readonly (readonly [number, number])[] = [
  [0.037, 0.060], // 0: coral（枝分かれサンゴ・成長が明瞭）
  [0.0367, 0.0649], // 1: mitosis（細胞分裂）
  [0.029, 0.057], // 2: maze（迷路縞）
  [0.030, 0.062], // 3: spots（斑点）
  [0.014, 0.045], // 4: waves（脈動波）
];

export default defineNode({
  type: "sim.reaction",
  summary: "決定的 2D 反応拡散（Gray-Scott）シミュレーション（状態を持つ）。サンゴ・迷路・斑点・呪印・毒浸食の有機模様をフレームごとに成長させる",
  inputs: {
    in: { doc: "種の画像。最初のフレームと継続注入で反応が始まる領域を与える" },
    mask: { optional: true, doc: "成長範囲マスク（任意）。アルファのある領域内に反応を閉じ込める" },
  },
  params: {
    preset: p.enum({
      default: "coral",
      options: ["coral", "mitosis", "maze", "spots", "waves", "custom"],
      doc: "模様の型。coral は枝分かれサンゴ、mitosis は細胞分裂、maze は迷路、spots は斑点、waves は脈動波、custom は feed/kill を直接使う",
    }),
    feed: p.number({
      default: 0.0545,
      min: 0.01,
      max: 0.08,
      hardMin: 0.005,
      hardMax: 0.12,
      animatable: true,
      doc: "供給率 f。preset が custom のときに使う反応拡散パラメータ",
    }),
    kill: p.number({
      default: 0.062,
      min: 0.04,
      max: 0.07,
      hardMin: 0.02,
      hardMax: 0.09,
      animatable: true,
      doc: "消滅率 k。preset が custom のときに使う反応拡散パラメータ",
    }),
    steps: p.int({
      default: 24,
      min: 4,
      max: 64,
      hardMin: 1,
      hardMax: 80,
      doc: "反復ステップ数。1 フレームに進める反応拡散の計算回数。多いほど成長が速い",
    }),
    inject: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: true,
      doc: "継続注入の強さ。フレームごとに in から新しい種を追加する量。0 なら初回のみ",
    }),
    contrast: p.number({
      default: 1.8,
      min: 0.5,
      max: 3.5,
      hardMin: 0.5,
      hardMax: 4,
      animatable: true,
      doc: "模様のくっきり度。高いほど境界が鋭く明瞭になる",
    }),
    seed: p.int({
      default: 1,
      min: 0,
      max: 9999,
      hardMin: 0,
      doc: "乱数の種。初期の微小ゆらぎを決めるシード",
    }),
  },
  example: { preset: "coral", steps: 10, inject: 0.3, contrast: 2.0 },
  stateful: true,
  render(ctx) {
    const { preset, feed, kill, steps, inject, contrast, seed } = ctx.params;
    const src = ctx.inputs.in;
    const mask = ctx.inputs.mask;

    const fk = preset < PRESET_FK.length ? PRESET_FK[preset]! : [feed, kill];
    const f = fk[0]!;
    const k = fk[1]!;

    let state: Tex =
      ctx.buffers.state ??
      ctx.pass(
        INIT_STATE,
        { u_hasMask: mask ? 1 : 0, u_seed: seed },
        { u_src: src, u_mask: mask ?? src },
      );

    const iters = Math.max(1, Math.min(80, Math.trunc(steps)));
    for (let i = 0; i < iters; i++) {
      state = ctx.pass(
        STEP_REACTION,
        {
          u_hasMask: mask ? 1 : 0,
          u_feed: f,
          u_kill: k,
          // 継続注入はフレーム先頭反復だけで行い、ステップ数による過剰飽和を避ける
          u_inject: i === 0 ? inject : 0,
          u_seed: seed + i * 31,
        },
        { u_state: state, u_src: src, u_mask: mask ?? src },
      );
    }

    ctx.setBuffer("state", state);
    return ctx.pass(OUTPUT_REACTION, { u_contrast: contrast }, { u_state: state });
  },
});
