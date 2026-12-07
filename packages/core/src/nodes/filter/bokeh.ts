import { defineNode, p } from "../define";

// 円形・多角形絞り玉ボケブラー（Wave 16）。
export default defineNode({
  type: "filter.bokeh",
  summary:
    "円形または多角形（六角・八角等）の絞り形状で玉ボケを作る被写界深度ブラー。ガウスぼかしと異なり、高輝度の光点がくっきりした玉ボケディスクへ膨らむ。魔法の光玉・幻想オーラに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    radiusPx: p.number({ default: 7, hardMin: 0, hardMax: 28, min: 0, max: 18, unit: "px", doc: "ボケの半径（px）。玉ボケディスクの大きさ" }),
    blades: p.int({ default: 6, hardMin: 0, hardMax: 12, min: 0, max: 8, doc: "絞りの羽根数。0 で真円、6 で六角形ボケになる" }),
    rotation: p.number({ default: 0, unit: "deg", doc: "絞りの回転（度）。多角形ボケの向きを回す" }),
    threshold: p.number({ default: 0.45, hardMin: 0, hardMax: 1, doc: "高輝度しきい値。この明るさを超える画素を玉ボケとして強調する" }),
    boost: p.number({ default: 1.5, hardMin: 0, hardMax: 5, min: 0, max: 3, doc: "玉ボケ強調。高輝度ディスクを周囲へ際立たせる強さ" }),
    rings: p.int({ default: 4, hardMin: 2, hardMax: 6, doc: "サンプル環数。増やすほど玉ボケが滑らかになる" }),
  },
  example: { radiusPx: 8, blades: 6, rotation: 15, threshold: 0.4, boost: 1.8, rings: 4 },
  fragment: /* glsl */ `
float bokeh_polyRadius(float angle, int blades) {
  if (blades < 3) return 1.0;
  float n = float(blades);
  float sector = 6.28318530718 / n;
  float a = mod(angle, sector) - sector * 0.5;
  return cos(sector * 0.5) / max(cos(a), 0.15);
}

vec4 node(vec2 uv) {
  vec4 center = texture(u_in, uv);
  if (u_radiusPx <= 0.05) return center;

  vec2 texel = 1.0 / max(u_size, vec2(1.0));
  float rotRad = radians(u_rotation);
  int rings = clamp(u_rings, 2, 6);

  vec4 sumCol = vec4(0.0);
  float sumW = 0.0;

  // 中心サンプル。
  float cLuma = fx_scalar(center);
  float cW = 1.0 + u_boost * smoothstep(u_threshold, 1.0, cLuma) * cLuma;
  sumCol += center * cW;
  sumW += cW;

  for (int r = 1; r <= 6; r++) {
    if (r > rings) break;
    float frac = float(r) / float(rings);
    int steps = r * 6;
    for (int k = 0; k < 36; k++) {
      if (k >= steps) break;
      float ang = (float(k) + 0.5) * (6.28318530718 / float(steps));
      float shapeR = bokeh_polyRadius(ang, u_blades);
      float theta = ang + rotRad;
      vec2 off = vec2(cos(theta), sin(theta)) * (frac * shapeR * u_radiusPx) * texel;
      vec2 suv = uv + off;
      vec4 s = (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) ? vec4(0.0) : texture(u_in, suv);
      float luma = fx_scalar(s);
      float w = 1.0 + u_boost * smoothstep(u_threshold, 1.0, luma) * luma;
      sumCol += s * w;
      sumW += w;
    }
  }
  return sumCol / max(sumW, 1e-5);
}
`,
});
