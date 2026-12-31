import { defineNode, p } from "../define";

// RGB / 輝度トーンカーブ＆ルック統一フィルタ（Wave 19）。
// シャドウ・ミッドトーン・ハイライト別の明暗・色味調整と、シネマティック／レトロゲーム調の
// 組み込みカラールックを 1 ノードで適用する。

export default defineNode({
  type: "color.curves",
  summary: "シャドウ・ミッドトーン・ハイライト別のトーンカーブと色味、およびレトロ／映画調のルックを適用して色調を統一する",
  inputs: {
    in: { doc: "色調を整える画像" },
  },
  params: {
    look: p.enum({
      default: "none",
      options: ["none", "warmFilm", "coolNoir", "cyber", "retroGB", "pico8", "snes", "arcane"],
      doc: "組み込みルック。none はカーブのみ、warmFilm・cyber・retroGB 等は固有の色調へ寄せる",
    }),
    shadow: p.number({
      default: 0,
      min: -0.8,
      max: 0.8,
      hardMin: -1,
      hardMax: 1,
      animatable: true,
      doc: "暗部の持ち上げ。負で影を締め、正で暗い部分を持ち上げる",
    }),
    midtone: p.number({
      default: 0,
      min: -0.8,
      max: 0.8,
      hardMin: -1,
      hardMax: 1,
      animatable: true,
      doc: "中間調の曲がり。正で明るく、負で重厚なトーンになる",
    }),
    highlight: p.number({
      default: 0,
      min: -0.8,
      max: 0.8,
      hardMin: -1,
      hardMax: 1,
      animatable: true,
      doc: "明部の伸び。正で輝きを強調し、負で白飛びを抑える",
    }),
    shadowTint: p.color({
      default: "#808080",
      animatable: true,
      doc: "暗部の色味。#808080 は無補正。青紫等にすると影に深みが出る",
    }),
    highlightTint: p.color({
      default: "#808080",
      animatable: true,
      doc: "明部の色味。#808080 は無補正。暖色や水色で光の色気を追加できる",
    }),
    contrast: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.2,
      hardMin: 0.1,
      hardMax: 3.5,
      animatable: true,
      doc: "S 字コントラスト。1 が元のまま、大きいほど明暗のメリハリが強まる",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: true,
      doc: "適用量。0 で元の絵のまま、1 で完全に適用する",
    }),
  },
  example: { look: "warmFilm", shadow: -0.1, highlight: 0.15, contrast: 1.15 },
  fragment: /* glsl */ `
vec3 cc_applyLook(vec3 c, int look) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (look == 1) {
    // warmFilm: 深い藍の影と黄金のハイライト
    vec3 sh = vec3(0.04, 0.06, 0.14);
    vec3 hi = vec3(1.06, 0.99, 0.86);
    vec3 g = mix(c * 0.92 + sh * (1.0 - l), c * hi, smoothstep(0.25, 0.85, l));
    return clamp(g, 0.0, 1.0);
  }
  if (look == 2) {
    // coolNoir: 引き締まった青銀ノワール
    vec3 g = mix(vec3(l), c, 0.35);
    g = pow(clamp(g, 0.0, 1.0), vec3(1.15, 1.08, 0.95));
    return clamp(g * vec3(0.92, 0.98, 1.08), 0.0, 1.0);
  }
  if (look == 3) {
    // cyber: 影をティール・中間をマゼンタ・ハイライトをシアンへ振る
    vec3 lo = vec3(0.02, 0.20, 0.30);
    vec3 md = vec3(0.95, 0.22, 0.78);
    vec3 hi = vec3(0.45, 0.98, 1.0);
    vec3 grad = l < 0.5 ? mix(lo, md, l * 2.0) : mix(md, hi, (l - 0.5) * 2.0);
    return clamp(mix(c, grad, 0.65), 0.0, 1.0);
  }
  if (look == 4) {
    // retroGB: クラシック 4 階調オリーブグリーン液晶
    float q = floor(clamp(l, 0.0, 0.999) * 4.0);
    if (q < 0.5) return vec3(0.059, 0.220, 0.059);
    if (q < 1.5) return vec3(0.188, 0.384, 0.188);
    if (q < 2.5) return vec3(0.545, 0.675, 0.059);
    return vec3(0.608, 0.737, 0.059);
  }
  if (look == 5) {
    // pico8: 高彩度アーケード 16 色風の階調＆彩度ブースト
    vec3 boosted = mix(vec3(l), c, 1.35);
    vec3 snapped = floor(clamp(boosted, 0.0, 1.0) * 5.0 + 0.5) / 5.0;
    return clamp(mix(boosted, snapped, 0.55), 0.0, 1.0);
  }
  if (look == 6) {
    // snes: 16bit 温かみのある鮮やかさ（5bit/ch 相当の繊細な丸め）
    vec3 warm = clamp(pow(clamp(c, 0.0, 1.0), vec3(0.95, 0.97, 1.04)), 0.0, 1.0);
    warm = mix(vec3(l), warm, 1.18);
    return clamp(floor(warm * 31.0 + 0.5) / 31.0, 0.0, 1.0);
  }
  if (look == 7) {
    // arcane: 神秘的な紫影と黄金芯
    vec3 lo = vec3(0.16, 0.04, 0.34);
    vec3 hi = vec3(1.0, 0.90, 0.55);
    vec3 g = mix(c * 0.85 + lo * (1.0 - l) * 0.65, mix(c, hi, 0.45), smoothstep(0.45, 0.95, l));
    return clamp(g, 0.0, 1.0);
  }
  return c;
}

vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  if (src.a <= 1e-5) return vec4(0.0);

  vec3 orig = clamp(src.rgb / src.a, 0.0, 4.0);
  vec3 c = cc_applyLook(clamp(orig, 0.0, 1.0), u_look);

  // シャドウ / ミッドトーン / ハイライトの二次重み付きトーンカーブ
  float l = clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  float wS = (1.0 - l) * (1.0 - l);
  float wM = 4.0 * l * (1.0 - l);
  float wH = l * l;

  c += vec3(u_shadow * 0.35 * wS + u_midtone * 0.35 * wM + u_highlight * 0.40 * wH);

  // S 字コントラスト（0.5 中心）
  vec3 sc = clamp(c, 0.0, 1.0);
  vec3 sCurve = sc * sc * (3.0 - 2.0 * sc);
  float k = clamp(u_contrast, 0.1, 3.5);
  c = (k >= 1.0) ? mix(c, sCurve, clamp((k - 1.0) * 0.75, 0.0, 1.0)) : mix(vec3(0.5), c, k);
  if (k > 1.8) {
    c = (c - 0.5) * (1.0 + (k - 1.8) * 0.6) + 0.5;
  }

  // シャドウ／ハイライトの色味ティント（#808080 を中立 0 として適用）
  vec3 st = u_shadowTint.a > 1e-5 ? (u_shadowTint.rgb / u_shadowTint.a) : vec3(0.5);
  vec3 ht = u_highlightTint.a > 1e-5 ? (u_highlightTint.rgb / u_highlightTint.a) : vec3(0.5);
  c += (st - 0.5) * (wS * 0.75) + (ht - 0.5) * (wH * 0.75);

  vec3 finalRgb = mix(orig, clamp(c, 0.0, 1.0), clamp(u_mix, 0.0, 1.0));
  return vec4(finalRgb * src.a, src.a);
}
`,
});
