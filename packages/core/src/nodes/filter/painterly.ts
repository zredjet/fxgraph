import { defineNode, p } from "../define";

// Kuwahara 絵画・水彩／アニメ背景調ブラシフィルタ（Wave 14）。
export default defineNode({
  type: "filter.painterly",
  summary:
    "輪郭を保ちながら色面を筆致でまとめる Kuwahara 絵画調フィルタ。煙・炎・斬撃やスプライトを Hades / アニメ背景風の手描き油彩・水彩テイストへ 1 ノードで仕上げる",
  inputs: {
    in: { doc: "元の画像。筆致でまとめた絵画調に変換する" },
  },
  params: {
    radiusPx: p.int({ default: 3, hardMin: 1, hardMax: 6, min: 1, max: 5, unit: "px", doc: "筆の大きさ（px）。大きいほど大胆な油彩・水彩タッチになる" }),
    sharpness: p.number({ default: 6, hardMin: 0.5, hardMax: 16, min: 1, max: 12, doc: "輪郭の硬さ。高いほど領域境界がくっきり分かれる" }),
    mix: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "適用量。0 で元のまま、1 で完全に絵画調" }),
  },
  example: { radiusPx: 3, sharpness: 6, mix: 1 },
  fragment: /* glsl */ `
vec4 paint_sample(vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(u_in, uv);
}

vec4 node(vec2 uv) {
  vec4 src = paint_sample(uv);
  if (u_mix <= 1e-5) return src;
  vec2 px = 1.0 / max(u_size, vec2(1.0));
  int rad = clamp(u_radiusPx, 1, 6);
  float stepPx = u_radiusPx > 6 ? (float(u_radiusPx) / 6.0) : 1.0;

  vec4 means[4];
  float vars[4];
  for (int q = 0; q < 4; q++) {
    int sx = (q == 0 || q == 2) ? -rad : 0;
    int ex = (q == 0 || q == 2) ? 0 : rad;
    int sy = (q == 0 || q == 1) ? -rad : 0;
    int ey = (q == 0 || q == 1) ? 0 : rad;
    vec4 sum = vec4(0.0);
    vec4 sumSq = vec4(0.0);
    float count = 0.0;
    for (int dy = -6; dy <= 6; dy++) {
      if (dy < sy || dy > ey) continue;
      for (int dx = -6; dx <= 6; dx++) {
        if (dx < sx || dx > ex) continue;
        vec4 s = paint_sample(uv + vec2(float(dx), float(dy)) * stepPx * px);
        sum += s;
        sumSq += s * s;
        count += 1.0;
      }
    }
    vec4 m = sum / max(count, 1.0);
    vec4 v = max(sumSq / max(count, 1.0) - m * m, vec4(0.0));
    means[q] = m;
    vars[q] = v.r + v.g + v.b + v.a * 0.5;
  }

  // 分散が最小の象限を滑らかに重み付け選択（sharpness が高いほど硬い筆致）。
  float minV = min(min(vars[0], vars[1]), min(vars[2], vars[3]));
  vec4 acc = vec4(0.0);
  float wSum = 0.0;
  for (int q = 0; q < 4; q++) {
    float w = exp(-u_sharpness * max(0.0, vars[q] - minV) * 8.0);
    acc += means[q] * w;
    wSum += w;
  }
  vec4 painted = acc / max(wSum, 1e-5);
  return mix(src, painted, u_mix);
}
`,
});
