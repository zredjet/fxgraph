import { defineNode, p } from "../define";

export default defineNode({
  type: "pattern.grid",
  summary: "格子・縞・水玉・市松・六角形の幾何学模様を生成する。出力は白で、アルファが被覆率（色は color.ramp で付ける）。SF シールド、六角バリア、ホログラム走査線、魔法陣の背景模様に使う",
  inputs: {},
  params: {
    mode: p.enum({
      default: "grid",
      options: ["grid", "lines", "dots", "checker", "hex"],
      doc: "模様の種類。grid は格子、lines は縞、dots は水玉、checker は市松、hex は六角形",
    }),
    scale: p.number({
      default: 8,
      hardMin: 1,
      hardMax: 64,
      min: 2,
      max: 32,
      doc: "繰り返しの数。大きいほど細かい模様になる",
    }),
    thickness: p.number({
      default: 0.16,
      hardMin: 0.02,
      hardMax: 0.98,
      doc: "線や点の太さ。lines・grid・hex は線幅、dots は点の大きさ",
    }),
    offset: p.vec2({
      default: [0, 0],
      doc: "模様のずらし。動かすと模様全体が流れる",
    }),
    rotate: p.number({
      default: 0,
      min: -180,
      max: 180,
      unit: "度",
      doc: "模様の角度（度。時計回り）",
    }),
    softness: p.number({
      default: 0.04,
      hardMin: 0,
      hardMax: 0.5,
      doc: "縁のやわらかさ。0 でくっきり、大きくするとぼける",
    }),
    invert: p.bool({
      default: false,
      doc: "白と透明を反転する",
    }),
  },
  example: { mode: "hex", scale: 6, thickness: 0.14, softness: 0.04 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_rotate(fx_unit(uv - vec2(0.5)), -u_rotate) * u_scale + u_offset;
  float soft = max(u_softness, 1.0 / max(min(u_size.x, u_size.y) / max(u_scale, 1.0), 1.0));
  float v = 0.0;

  if (u_mode == MODE_LINES) {
    float d = abs(fract(p.y) - 0.5);
    float halfT = u_thickness * 0.5;
    v = 1.0 - smoothstep(halfT - soft, halfT + soft, d);
  } else if (u_mode == MODE_GRID) {
    vec2 d = abs(fract(p) - 0.5);
    float m = min(d.x, d.y);
    float halfT = u_thickness * 0.5;
    v = 1.0 - smoothstep(halfT - soft, halfT + soft, m);
  } else if (u_mode == MODE_DOTS) {
    float d = length(fract(p) - 0.5);
    float r = u_thickness * 0.5;
    v = 1.0 - smoothstep(r - soft, r + soft, d);
  } else if (u_mode == MODE_CHECKER) {
    vec2 f = fract(p);
    vec2 edge = min(f, 1.0 - f);
    float parity = mod(floor(p.x) + floor(p.y), 2.0);
    float border = smoothstep(0.0, soft, min(edge.x, edge.y));
    v = mix(0.5, parity < 0.5 ? 1.0 : 0.0, border);
  } else {
    // hex: 六角格子の境界線。
    vec2 s = vec2(1.0, 1.7320508);
    vec2 a = mod(p, s) - s * 0.5;
    vec2 b = mod(p - s * 0.5, s) - s * 0.5;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    vec2 av = abs(gv);
    float hexDist = max(dot(av, normalize(s)), av.x);
    float edgeDist = 0.5 - hexDist;
    float halfT = u_thickness * 0.5;
    v = 1.0 - smoothstep(halfT - soft, halfT + soft, edgeDist);
  }

  v = clamp(v, 0.0, 1.0);
  if (u_invert) v = 1.0 - v;
  return vec4(v);
}
`,
});
