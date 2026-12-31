import { defineNode, p, type Tex } from "../define";

// 決定的 2D Eulerian 流体シミュレーション（Stable Fluids・Wave 18）。
// 状態を持つ（SPEC 14.2）。速度場（buffers.vel）と密度場（buffers.den）を
// フレームをまたいで WebGL2 テクスチャとして保持し、渦度閉じ込め＋圧力投影＋移流を実行する。
// RGBA16F / RGBA8 のどちらでも負の速度が切れないよう、速度は 0.5 + v * 0.125（範囲 [-4, 4]）でエンコードする。

const CLEAR_VEL = /* glsl */ `
vec4 node(vec2 uv) {
  return vec4(0.5, 0.5, 0.0, 1.0);
}
`;

const CLEAR_DEN = /* glsl */ `
vec4 node(vec2 uv) {
  return vec4(0.0);
}
`;

const INJECT_VEL = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_den;
uniform sampler2D u_src;
uniform sampler2D u_velIn;
uniform sampler2D u_obs;
uniform int u_hasVelIn;
uniform int u_hasObs;
uniform float u_dt;
uniform float u_velDecay;
uniform float u_buoyancy;
uniform float u_swirl;
uniform float u_turbulence;
uniform float u_turbScale;
uniform float u_forceScale;
uniform vec2 u_center;
uniform int u_seed;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }
vec2 fl_enc(vec2 v) { return clamp(v * 0.125 + 0.5, 0.0, 1.0); }

float fl_noise(vec2 uv, float z, float periodZ, uint seed) {
  vec3 q = vec3(uv * u_turbScale, z);
  vec3 per = vec3(0.0, 0.0, periodZ);
  return fx_gradientNoiseTiled(q, seed, per);
}

vec4 node(vec2 uv) {
  if (u_hasObs > 0 && texture(u_obs, uv).a > 0.5) {
    return vec4(0.5, 0.5, 0.0, 1.0);
  }
  vec2 v = fl_dec(texture(u_vel, uv).rg);
  v *= pow(clamp(u_velDecay, 0.001, 1.0), u_dt);

  vec4 den = texture(u_den, uv);
  vec4 src = texture(u_src, uv);
  float mass = clamp(max(den.a, src.a) + fx_scalar(den) * 0.5 + fx_scalar(src) * 0.5, 0.0, 2.0);

  // 浮力（画面上方向は -Y）
  v.y -= u_buoyancy * mass * u_dt;

  // 中心まわりの渦回転力
  if (abs(u_swirl) > 1e-5) {
    vec2 rel = fx_unit(uv) - fx_unit(u_center);
    float r = length(rel);
    float falloff = exp(-r * r * 6.0);
    vec2 tangent = vec2(-rel.y, rel.x) / max(r, 0.02);
    v += tangent * (u_swirl * falloff * (0.25 + mass)) * u_dt;
  }

  // 決定的 2D カール乱流
  if (u_turbulence > 1e-5) {
    float eps = 0.015;
    float periodZ = u_loop ? 2.0 : 0.0;
    float z = u_t * 2.0;
    uint seed = uint(max(u_seed, 0));
    float n1 = fl_noise(uv + vec2(0.0, eps), z, periodZ, seed);
    float n2 = fl_noise(uv - vec2(0.0, eps), z, periodZ, seed);
    float n3 = fl_noise(uv + vec2(eps, 0.0), z, periodZ, seed);
    float n4 = fl_noise(uv - vec2(eps, 0.0), z, periodZ, seed);
    vec2 curlForce = vec2((n1 - n2) / (2.0 * eps), -(n3 - n4) / (2.0 * eps));
    v += curlForce * (u_turbulence * 0.35 * (0.3 + mass)) * u_dt;
  }

  // 任意外部速度マップ入力（R=vx, G=vy、0.5 中心）
  if (u_hasVelIn > 0) {
    vec4 vin = texture(u_velIn, uv);
    vec2 ext = (vin.rg - 0.5) * 2.0 * vin.a;
    v += ext * u_forceScale * u_dt;
  }

  // ソースの縁から外側への軽い押し出し
  vec2 texel = 1.0 / u_size;
  float sx = texture(u_src, uv + vec2(texel.x, 0.0)).a - texture(u_src, uv - vec2(texel.x, 0.0)).a;
  float sy = texture(u_src, uv + vec2(0.0, texel.y)).a - texture(u_src, uv - vec2(0.0, texel.y)).a;
  v -= vec2(sx, sy) * (0.6 * u_forceScale) * u_dt;

  return vec4(fl_enc(v), 0.0, 1.0);
}
`;

const CURL_PASS = /* glsl */ `
uniform sampler2D u_vel;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }

vec4 node(vec2 uv) {
  vec2 texel = 1.0 / u_size;
  float L = fl_dec(texture(u_vel, uv - vec2(texel.x, 0.0)).rg).y;
  float R = fl_dec(texture(u_vel, uv + vec2(texel.x, 0.0)).rg).y;
  float T = fl_dec(texture(u_vel, uv - vec2(0.0, texel.y)).rg).x;
  float B = fl_dec(texture(u_vel, uv + vec2(0.0, texel.y)).rg).x;
  float vorticity = 0.5 * ((R - L) - (B - T));
  return vec4(clamp(vorticity * 0.05 + 0.5, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;

const VORTICITY_PASS = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_curl;
uniform float u_vorticity;
uniform float u_dt;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }
vec2 fl_enc(vec2 v) { return clamp(v * 0.125 + 0.5, 0.0, 1.0); }
float fl_decCurl(float c) { return (c - 0.5) * 20.0; }

vec4 node(vec2 uv) {
  vec2 texel = 1.0 / u_size;
  float L = abs(fl_decCurl(texture(u_curl, uv - vec2(texel.x, 0.0)).r));
  float R = abs(fl_decCurl(texture(u_curl, uv + vec2(texel.x, 0.0)).r));
  float T = abs(fl_decCurl(texture(u_curl, uv - vec2(0.0, texel.y)).r));
  float B = abs(fl_decCurl(texture(u_curl, uv + vec2(0.0, texel.y)).r));
  float C = fl_decCurl(texture(u_curl, uv).r);

  vec2 grad = vec2(R - L, B - T) * 0.5;
  float len = length(grad);
  vec2 force = len > 1e-5 ? vec2(grad.y, -grad.x) / len * (C * u_vorticity) : vec2(0.0);
  vec2 v = fl_dec(texture(u_vel, uv).rg) + force * u_dt;
  return vec4(fl_enc(v), 0.0, 1.0);
}
`;

const DIVERGENCE_PASS = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_obs;
uniform int u_hasObs;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }

vec4 node(vec2 uv) {
  vec2 texel = 1.0 / u_size;
  vec2 C = fl_dec(texture(u_vel, uv).rg);
  vec2 L = fl_dec(texture(u_vel, uv - vec2(texel.x, 0.0)).rg);
  vec2 R = fl_dec(texture(u_vel, uv + vec2(texel.x, 0.0)).rg);
  vec2 T = fl_dec(texture(u_vel, uv - vec2(0.0, texel.y)).rg);
  vec2 B = fl_dec(texture(u_vel, uv + vec2(0.0, texel.y)).rg);

  if (uv.x - texel.x < 0.0 || (u_hasObs > 0 && texture(u_obs, uv - vec2(texel.x, 0.0)).a > 0.5)) L.x = -C.x;
  if (uv.x + texel.x > 1.0 || (u_hasObs > 0 && texture(u_obs, uv + vec2(texel.x, 0.0)).a > 0.5)) R.x = -C.x;
  if (uv.y - texel.y < 0.0 || (u_hasObs > 0 && texture(u_obs, uv - vec2(0.0, texel.y)).a > 0.5)) T.y = -C.y;
  if (uv.y + texel.y > 1.0 || (u_hasObs > 0 && texture(u_obs, uv + vec2(0.0, texel.y)).a > 0.5)) B.y = -C.y;

  float div = 0.5 * ((R.x - L.x) + (B.y - T.y));
  return vec4(clamp(div * 0.05 + 0.5, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;

const PRESSURE_PASS = /* glsl */ `
uniform sampler2D u_pressure;
uniform sampler2D u_div;

float fl_decP(float p) { return (p - 0.5) * 20.0; }
float fl_encP(float p) { return clamp(p * 0.05 + 0.5, 0.0, 1.0); }

vec4 node(vec2 uv) {
  vec2 texel = 1.0 / u_size;
  float L = fl_decP(texture(u_pressure, uv - vec2(texel.x, 0.0)).r);
  float R = fl_decP(texture(u_pressure, uv + vec2(texel.x, 0.0)).r);
  float T = fl_decP(texture(u_pressure, uv - vec2(0.0, texel.y)).r);
  float B = fl_decP(texture(u_pressure, uv + vec2(0.0, texel.y)).r);
  float div = fl_decP(texture(u_div, uv).r);
  float p = (L + R + T + B - div) * 0.25;
  return vec4(fl_encP(p), 0.0, 0.0, 1.0);
}
`;

const GRAD_SUB_PASS = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_pressure;
uniform sampler2D u_obs;
uniform int u_hasObs;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }
vec2 fl_enc(vec2 v) { return clamp(v * 0.125 + 0.5, 0.0, 1.0); }
float fl_decP(float p) { return (p - 0.5) * 20.0; }

vec4 node(vec2 uv) {
  if (u_hasObs > 0 && texture(u_obs, uv).a > 0.5) {
    return vec4(0.5, 0.5, 0.0, 1.0);
  }
  vec2 texel = 1.0 / u_size;
  float L = fl_decP(texture(u_pressure, uv - vec2(texel.x, 0.0)).r);
  float R = fl_decP(texture(u_pressure, uv + vec2(texel.x, 0.0)).r);
  float T = fl_decP(texture(u_pressure, uv - vec2(0.0, texel.y)).r);
  float B = fl_decP(texture(u_pressure, uv + vec2(0.0, texel.y)).r);
  vec2 v = fl_dec(texture(u_vel, uv).rg) - 0.5 * vec2(R - L, B - T);
  return vec4(fl_enc(v), 0.0, 1.0);
}
`;

const ADVECT_VEL_PASS = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_obs;
uniform int u_hasObs;
uniform float u_dt;
uniform float u_speed;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }
vec2 fl_enc(vec2 v) { return clamp(v * 0.125 + 0.5, 0.0, 1.0); }

vec4 node(vec2 uv) {
  if (u_hasObs > 0 && texture(u_obs, uv).a > 0.5) {
    return vec4(0.5, 0.5, 0.0, 1.0);
  }
  vec2 v = fl_dec(texture(u_vel, uv).rg);
  vec2 prevUv = uv - fx_unitToUv(v * u_dt * u_speed);
  if (prevUv.x < 0.0 || prevUv.y < 0.0 || prevUv.x > 1.0 || prevUv.y > 1.0) {
    return vec4(0.5, 0.5, 0.0, 1.0);
  }
  return texture(u_vel, prevUv);
}
`;

const ADVECT_DEN_PASS = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_den;
uniform sampler2D u_src;
uniform sampler2D u_obs;
uniform int u_hasObs;
uniform float u_dt;
uniform float u_speed;
uniform float u_dissipation;
uniform float u_injection;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }

vec4 node(vec2 uv) {
  if (u_hasObs > 0 && texture(u_obs, uv).a > 0.5) {
    return vec4(0.0);
  }
  vec2 v = fl_dec(texture(u_vel, uv).rg);
  vec2 prevUv = uv - fx_unitToUv(v * u_dt * u_speed);
  vec4 adv = (prevUv.x < 0.0 || prevUv.y < 0.0 || prevUv.x > 1.0 || prevUv.y > 1.0)
    ? vec4(0.0)
    : texture(u_den, prevUv);
  adv *= pow(clamp(u_dissipation, 0.001, 1.0), u_dt);
  // わずかな裾を切り落として、終了フレームで確実に透明へ戻せるようにする
  float peak = max(max(adv.r, adv.g), max(adv.b, adv.a));
  if (peak < 0.004) adv = vec4(0.0);

  vec4 src = texture(u_src, uv) * u_injection;
  // ソースをアルファブレンド＋加算寄りで注ぎ込む
  vec4 outCol = src + adv * (1.0 - clamp(src.a * 0.75, 0.0, 1.0));
  return clamp(outCol, 0.0, 4.0);
}
`;

const OUTPUT_VELOCITY = /* glsl */ `
uniform sampler2D u_vel;
uniform sampler2D u_den;

vec2 fl_dec(vec2 e) { return (e - 0.5) * 8.0; }

vec4 node(vec2 uv) {
  vec2 v = fl_dec(texture(u_vel, uv).rg);
  vec2 mapped = clamp(0.5 + v * 0.35, 0.0, 1.0);
  float a = clamp(length(v) * 0.6 + texture(u_den, uv).a, 0.0, 1.0);
  // フローマップとしてそのまま使える RG 出力（0.5 が静止）
  return vec4(mix(vec2(0.5), mapped, a), 0.5, 1.0);
}
`;

const OUTPUT_CURL = /* glsl */ `
uniform sampler2D u_curl;

vec4 node(vec2 uv) {
  float c = abs((texture(u_curl, uv).r - 0.5) * 20.0);
  float v = clamp(c * 0.45, 0.0, 1.0);
  return vec4(v);
}
`;

export default defineNode({
  type: "sim.fluid",
  summary:
    "決定的 2D 流体シミュレーション（Stable Fluids）。煙・炎の巻き上がり、魔法の霧、墨の滲みなど、渦度閉じ込めと非圧縮圧力投影による自然な流体挙動を生成する。outputMode=\"velocity\" で速度場を distort.flow や output.spritesheet.flow へ渡せる。前のフレームに依存する",
  inputs: {
    source: { doc: "供給源。流体へ注ぎ込む煙・炎・インクの元画像。動かすか、途中のフレームで消すと巻き上がって散る" },
    velocity: { optional: true, doc: "外部速度場（任意）。R=横、G=縦、0.5 が静止（noise.curl 等）" },
    obstacle: { optional: true, doc: "障害物マスク（任意）。流体を遮って回り込ませる壁（アルファ 0.5 以上）" },
  },
  params: {
    buoyancy: p.number({
      default: 1.4,
      min: -4,
      max: 6,
      hardMin: -12,
      hardMax: 12,
      doc: "熱浮力（正で上へ昇り、負で下へ沈む）",
    }),
    vorticity: p.number({
      default: 2.2,
      min: 0,
      max: 8,
      hardMin: 0,
      hardMax: 20,
      doc: "渦度閉じ込めの強さ。大きいほど煙や炎の縁がくるくると細かく巻き上がる",
    }),
    swirl: p.number({
      default: 0,
      min: -6,
      max: 6,
      hardMin: -20,
      hardMax: 20,
      doc: "center まわりの回転力（正で時計回り、負で反時計回り）",
    }),
    turbulence: p.number({
      default: 1.2,
      min: 0,
      max: 6,
      hardMin: 0,
      hardMax: 16,
      doc: "決定的カール乱流の強さ。煙や炎に自然な揺らぎを追加する",
    }),
    turbScale: p.number({
      default: 4,
      min: 1,
      max: 16,
      hardMin: 0.5,
      hardMax: 64,
      doc: "乱流の細かさ（大きいほど細かい渦になる）",
    }),
    speed: p.number({
      default: 0.45,
      min: 0.05,
      max: 1.5,
      hardMin: 0,
      hardMax: 4,
      doc: "移流の速さ倍率。大きいほど流体が速く運ばれる",
    }),
    dissipation: p.number({
      default: 0.25,
      min: 0.01,
      max: 1,
      hardMin: 0.001,
      hardMax: 1,
      doc: "密度の残りやすさ（1 秒相当あたり。小さいほど早く薄れて消え、1 で減衰しない）",
    }),
    velocityDecay: p.number({
      default: 0.55,
      min: 0.05,
      max: 1,
      hardMin: 0.01,
      hardMax: 1,
      doc: "速度の残りやすさ（粘性の逆。小さいほどすぐ止まる）",
    }),
    injection: p.number({
      default: 0.85,
      min: 0.1,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      doc: "注ぎ込む濃さ。source から毎ステップ流体へ加える密度の倍率",
    }),
    forceScale: p.number({
      default: 1.5,
      min: 0,
      max: 6,
      hardMin: 0,
      hardMax: 20,
      doc: "外力の強さ。velocity 入力および source 縁押し出しの強さ",
    }),
    center: p.vec2({
      default: [0.5, 0.5],
      doc: "渦の中心（UV）。swirl 回転力の中心位置",
    }),
    pressureSteps: p.int({
      default: 8,
      min: 4,
      max: 16,
      hardMin: 2,
      hardMax: 24,
      doc: "圧力の反復回数。非圧縮圧力投影のヤコビ反復回数。多いほど正確な渦になるが負荷も増える",
    }),
    substeps: p.int({
      default: 2,
      min: 1,
      max: 4,
      hardMin: 1,
      hardMax: 8,
      doc: "計算の分割数。1 フレームあたりのサブステップ数。速い流体が破綻しにくくなる",
    }),
    seed: p.int({
      default: 7,
      min: 0,
      max: 9999,
      hardMin: 0,
      doc: "乱数の種。乱流の模様を決めるシード",
    }),
    outputMode: p.enum({
      default: "density",
      options: ["density", "velocity", "curl"],
      doc: "出力する場。density は煙・炎の画像、velocity は RG 速度場マップ（distort.flow や output.spritesheet.flow 用）、curl は渦の強さマスク",
    }),
  },
  example: { buoyancy: 1.6, vorticity: 2.5, turbulence: 1.2, dissipation: 0.25 },
  gizmos: [{ kind: "point", param: "center", label: "渦の中心" }],
  stateful: true,
  substeps: (params) => Math.max(1, Math.trunc(Number(params.substeps ?? 2))),
  render(ctx) {
    const {
      buoyancy,
      vorticity,
      swirl,
      turbulence,
      turbScale,
      speed,
      dissipation,
      velocityDecay,
      injection,
      forceScale,
      center,
      pressureSteps,
      seed,
      outputMode,
    } = ctx.params;

    const src = ctx.inputs.source;
    const velIn = ctx.inputs.velocity;
    const obs = ctx.inputs.obstacle;
    const dt = Math.max(ctx.dt, 1 / 256);

    let vel: Tex = ctx.buffers.vel ?? ctx.pass(CLEAR_VEL, {}, {});
    let den: Tex = ctx.buffers.den ?? ctx.pass(CLEAR_DEN, {}, {});

    // 1. 浮力・渦・乱流・外部速度の注入
    vel = ctx.pass(
      INJECT_VEL,
      {
        u_hasVelIn: velIn ? 1 : 0,
        u_hasObs: obs ? 1 : 0,
        u_dt: dt,
        u_velDecay: velocityDecay,
        u_buoyancy: buoyancy,
        u_swirl: swirl,
        u_turbulence: turbulence,
        u_turbScale: turbScale,
        u_forceScale: forceScale,
        u_center: center,
        u_seed: seed,
      },
      {
        u_vel: vel,
        u_den: den,
        u_src: src,
        u_velIn: velIn ?? vel,
        u_obs: obs ?? den,
      },
    );

    // 2. 渦度（Curl）計算 & 渦度閉じ込め
    const curl = ctx.pass(CURL_PASS, {}, { u_vel: vel });
    if (vorticity > 0) {
      vel = ctx.pass(VORTICITY_PASS, { u_vorticity: vorticity, u_dt: dt }, { u_vel: vel, u_curl: curl });
    }

    // 3. 発散計算 & 非圧縮圧力投影（Jacobi 反復）
    const div = ctx.pass(DIVERGENCE_PASS, { u_hasObs: obs ? 1 : 0 }, { u_vel: vel, u_obs: obs ?? den });
    let pressure = ctx.pass(CLEAR_VEL, {}, {});
    const iters = Math.max(2, Math.min(24, Math.trunc(pressureSteps)));
    for (let i = 0; i < iters; i++) {
      pressure = ctx.pass(PRESSURE_PASS, {}, { u_pressure: pressure, u_div: div });
    }
    vel = ctx.pass(GRAD_SUB_PASS, { u_hasObs: obs ? 1 : 0 }, { u_vel: vel, u_pressure: pressure, u_obs: obs ?? den });

    // 4. 速度場・密度場の Semi-Lagrangian 移流
    vel = ctx.pass(ADVECT_VEL_PASS, { u_hasObs: obs ? 1 : 0, u_dt: dt, u_speed: speed }, { u_vel: vel, u_obs: obs ?? den });
    den = ctx.pass(
      ADVECT_DEN_PASS,
      {
        u_hasObs: obs ? 1 : 0,
        u_dt: dt,
        u_speed: speed,
        u_dissipation: dissipation,
        u_injection: injection,
      },
      { u_vel: vel, u_den: den, u_src: src, u_obs: obs ?? den },
    );

    // 次のサブステップ／フレームへ速度場・密度場を引き継ぐ
    ctx.setBuffer("vel", vel);
    ctx.setBuffer("den", den);

    if (outputMode === 1) {
      return ctx.pass(OUTPUT_VELOCITY, {}, { u_vel: vel, u_den: den });
    }
    if (outputMode === 2) {
      const finalCurl = ctx.pass(CURL_PASS, {}, { u_vel: vel });
      return ctx.pass(OUTPUT_CURL, {}, { u_curl: finalCurl });
    }
    return den;
  },
});
