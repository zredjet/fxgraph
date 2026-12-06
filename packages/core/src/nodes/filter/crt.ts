import { defineNode, p } from "../define";

// 走査線・RGB サブピクセル・バレル歪み・ビネット・フリッカーを付与する CRT / ホログラムフィルタ（Wave 13）。
export default defineNode({
  type: "filter.crt",
  summary:
    "走査線・RGB 色ずれ・ブラウン管湾曲・周辺減光・明滅を加えるレトロ／サイバー／ホログラム調フィルタ。SF エフェクト、通信ホログラム、レトロ UI 演出を 1 ノードで作る",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    scanlines: p.number({ default: 0.45, hardMin: 0, hardMax: 1, doc: "走査線の暗さ。0 でなし、上げると横縞がくっきり出る" }),
    lineDensity: p.number({ default: 1, hardMin: 0.25, hardMax: 4, min: 0.5, max: 2, doc: "走査線の細かさ倍率。1 で 2px 周期、0.5 で太い走査線" }),
    curvature: p.number({ default: 0.14, hardMin: 0, hardMax: 1, min: 0, max: 0.6, doc: "ブラウン管のバレル湾曲。0 で平面" }),
    chromatic: p.number({ default: 1.5, hardMin: 0, hardMax: 12, min: 0, max: 5, unit: "px", doc: "RGB の色ずれ（px）。水平方向のサブピクセルずれ" }),
    vignette: p.number({ default: 0.25, hardMin: 0, hardMax: 1, doc: "周辺の減光。ビネットの強さ" }),
    flicker: p.number({ default: 0.08, hardMin: 0, hardMax: 0.5, doc: "明滅の強さ。phase を動かすと同期してちらつく" }),
    phase: p.number({ default: 0, min: 0, max: 10, doc: "走査線の位相。スクロールと明滅の位相。loop: true では \"t\" や整数倍にする" }),
  },
  example: { scanlines: 0.5, lineDensity: 0.75, curvature: 0.15, chromatic: 1.8, vignette: 0.2, flicker: 0.1, phase: "t" },
  fragment: /* glsl */ `
vec4 crt_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 node(vec2 uv) {
  vec2 d = uv - 0.5;
  float r2 = dot(d, d);
  vec2 warped = 0.5 + d * (1.0 + u_curvature * 0.65 * r2);
  if (warped.x < 0.0 || warped.y < 0.0 || warped.x > 1.0 || warped.y > 1.0) {
    return vec4(0.0);
  }

  float shiftX = u_chromatic / max(u_size.x, 1.0);
  vec4 sR = crt_sample(warped + vec2(shiftX, 0.0));
  vec4 sG = crt_sample(warped);
  vec4 sB = crt_sample(warped - vec2(shiftX, 0.0));

  float outA = max(sG.a, max(sR.a, sB.a) * 0.85);
  if (outA <= 1e-5) return vec4(0.0);

  vec3 col = vec3(sR.r, sG.g, sB.b);
  // 画素中心 (N + 0.5) で lineDensity=1 のときに偶数行=明・奇数行=暗へ綺麗に分かれるよう sin を使う。
  float scanWave = 0.5 - 0.5 * sin((warped.y * u_size.y * u_lineDensity + u_phase * 4.0) * FX_PI);
  float scan = 1.0 - u_scanlines * scanWave;
  float flick = 1.0 - u_flicker * (0.5 + 0.5 * sin(u_phase * 2.0 * FX_PI * 3.0));
  float vig = 1.0 - u_vignette * clamp(r2 * 2.2, 0.0, 1.0);
  float modFactor = scan * flick * vig;
  return vec4(col * modFactor, clamp(outA, 0.0, 1.0));
}
`,
});
