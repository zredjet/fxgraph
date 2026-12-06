import { defineNode, p, type Tex } from "../define";

// コマ残像・分身エコー（Wave 11）。
// 状態を持つ（SPEC 14.2）。filter.trail が毎フレーム蓄積して滲むのに対し、
// 過去の明確なフレーム（delay フレームごと）をくっきりした分身・色相シフト残像として重ねる。

const ECHO_LAYER = /* glsl */ `
uniform sampler2D u_base;
uniform sampler2D u_echo;
uniform vec2 u_shift;
uniform float u_opacity;
uniform vec4 u_tint;
uniform float u_hueShift;
uniform int u_mode;

vec3 echo_rgbToHsv(vec3 c) {
  float high = max(c.r, max(c.g, c.b));
  float low = min(c.r, min(c.g, c.b));
  float delta = high - low;
  float h = 0.0;
  if (delta > 0.0) {
    if (high == c.r) h = mod((c.g - c.b) / delta, 6.0);
    else if (high == c.g) h = (c.b - c.r) / delta + 2.0;
    else h = (c.r - c.g) / delta + 4.0;
  }
  return vec3(h / 6.0, high > 0.0 ? delta / high : 0.0, high);
}

vec3 echo_hsvToRgb(vec3 c) {
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + c.x * 6.0, 6.0);
  return c.z - c.z * c.y * clamp(min(k, 4.0 - k), 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec4 base = texture(u_base, uv);
  vec2 srcUv = uv - fx_unitToUv(u_shift);
  vec4 ghost = (srcUv.x < 0.0 || srcUv.y < 0.0 || srcUv.x > 1.0 || srcUv.y > 1.0) ? vec4(0.0) : texture(u_echo, srcUv);
  if (ghost.a > 1e-5) {
    if (u_hueShift != 0.0) {
      vec3 hsv = echo_rgbToHsv(fx_straight(ghost));
      hsv.x = fract(hsv.x + u_hueShift);
      ghost.rgb = echo_hsvToRgb(hsv) * ghost.a;
    }
    ghost *= u_tint;
    ghost *= u_opacity;
  } else {
    ghost = vec4(0.0);
  }
  if (u_mode == 1) return base + ghost;
  if (u_mode == 2) return max(base, ghost);
  return ghost + base * (1.0 - clamp(ghost.a, 0.0, 1.0));
}
`;

const MERGE_CURRENT = /* glsl */ `
uniform sampler2D u_base;
uniform sampler2D u_cur;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec4 base = texture(u_base, uv);
  vec4 cur = texture(u_cur, uv);
  if (u_mode == 1) return base + cur;
  if (u_mode == 2) return max(base, cur);
  return cur + base * (1.0 - clamp(cur.a, 0.0, 1.0));
}
`;

const CLEAR = /* glsl */ `
vec4 node(vec2 uv) {
  return vec4(0.0);
}
`;

export default defineNode({
  type: "filter.echo",
  summary:
    "過去フレームの絵を一定間隔でくっきり重ねるコマ残像（分身エコー）。filter.trail の滑らかな尾と違い、高速移動の分身・サイバー色ずれ残像・時間差ヒット演出に使う。前のフレームに依存する",
  inputs: {
    in: { doc: "元の画像（動くスプライトや図形）" },
  },
  params: {
    copies: p.int({
      default: 3,
      hardMin: 1,
      hardMax: 8,
      doc: "後ろへ並べる過去分身の数",
    }),
    delay: p.int({
      default: 1,
      hardMin: 1,
      hardMax: 8,
      doc: "分身の間隔（フレーム）。1 で 1 フレームごと、2 で 2 フレームおき",
    }),
    decay: p.number({
      default: 0.65,
      hardMin: 0.05,
      hardMax: 1,
      doc: "分身の減衰率。1 体古くなるごとの不透明度倍率（0.65 なら 65%、42%、27%…）",
    }),
    offset: p.vec2({
      default: [0, 0],
      doc: "分身のずらし量（[横, 縦]、短辺 1.0 基準）。止まった絵にも分身を出せる",
    }),
    tint: p.color({
      default: "#ffffff",
      doc: "分身へ掛ける色。青や紫にするとシルエット分身になる",
    }),
    hueStep: p.number({
      default: 0,
      hardMin: -180,
      hardMax: 180,
      unit: "deg",
      doc: "分身の色相ずれ（度）。40〜60 にすると虹色・サンデビスタン風の分身残像になる",
    }),
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "max"],
      doc: "重ね方。normal は手前の分身を上書き、add は発光加算、max は明るい方を採る",
    }),
  },
  example: { copies: 3, delay: 1, decay: 0.65, tint: "#60c8ff", hueStep: 25, mode: "normal" },
  stateful: true,
  historyFrames: (params) => params.copies * params.delay,
  render(ctx) {
    const current = ctx.inputs.in;
    const { copies, delay, decay, offset, tint, hueStep, mode } = ctx.params;
    const history = ctx.history;

    let acc: Tex | null = null;
    for (let k = copies; k >= 1; k--) {
      const past = history[k * delay - 1] ?? null;
      if (!past) continue;
      const base = acc ?? ctx.pass(CLEAR, {}, {});
      acc = ctx.pass(
        ECHO_LAYER,
        {
          u_shift: [offset[0] * k, offset[1] * k],
          u_opacity: Math.pow(decay, k),
          u_tint: tint,
          u_hueShift: (hueStep * k) / 360,
          u_mode: mode,
        },
        { u_base: base, u_echo: past },
      );
    }
    if (!acc) return current;
    return ctx.pass(MERGE_CURRENT, { u_mode: mode }, { u_base: acc, u_cur: current });
  },
});
