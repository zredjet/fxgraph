import { defineNode, p } from "../define";

// 多層クロス閃光・グリッター瞬きフィールド（Wave 17）。
export default defineNode({
  type: "pattern.sparkle",
  summary:
    "鋭い 4 芒星／6 芒星のきらめき（グリッター）を多層に敷き詰め、粒ごとに独立位相で明滅させる。phase を 0→1（t）で動かすと継ぎ目なくループする。回復・聖光・宝箱・星空の仕上げに使える。出力は白（プリマルチプライド）",
  inputs: {},
  params: {
    density: p.number({ default: 5, hardMin: 1, hardMax: 24, min: 2, max: 14, doc: "格子密度。大きいほど細かい閃光がたくさん並ぶ" }),
    starSize: p.number({ default: 0.42, hardMin: 0.05, hardMax: 1.0, min: 0.15, max: 0.75, doc: "閃光の大きさ。セル内での星の広がり" }),
    points: p.int({ default: 4, hardMin: 4, hardMax: 8, min: 4, max: 6, doc: "光芒の本数。4 で十字星、6 で六芒星" }),
    sharpness: p.number({ default: 3.2, hardMin: 1.2, hardMax: 8, min: 1.8, max: 5, doc: "光芒の鋭さ。高いほど細い針状の輝きになる" }),
    layers: p.int({ default: 2, hardMin: 1, hardMax: 4, min: 1, max: 3, doc: "重ねる層数。大小の閃光を重ねて奥行きを出す" }),
    twinkle: p.number({ default: 0.85, hardMin: 0, hardMax: 1, doc: "明滅の強さ。粒ごとに位相をずらしてまたたく" }),
    phase: p.number({ default: 0, min: 0, max: 4, doc: "明滅の位相。0 から 1（整数）で継ぎ目なくループする" }),
    drift: p.vec2({ default: [0, 0], doc: "流れのずれ。動かすと星空がスクロールする" }),
    seed: p.int({ default: 1, doc: "乱数の種。配置と明滅タイミングを変える" }),
  },
  example: { density: 5, starSize: 0.45, points: 4, sharpness: 3.4, layers: 2, twinkle: 0.9, phase: "t", seed: 2 },
  fragment: /* glsl */ `
float sparkle_star(vec2 q, float rad, int pts, float sharp) {
  float d = length(q) / max(rad, 1e-4);
  if (d > 1.35) return 0.0;
  float core = exp(-d * d * 12.0);
  // 光芒: pts が 4 なら 2 本の直交軸、6 なら 3 本、8 なら 4 本の軸で鋭いクロス光線を描く。
  int axes = max(2, pts / 2);
  float rayMax = 0.0;
  float stepAng = FX_PI / float(axes);
  for (int k = 0; k < 4; k++) {
    if (k >= axes) break;
    float a = float(k) * stepAng;
    vec2 dir = vec2(cos(a), sin(a));
    float along = abs(dot(q, dir)) / max(rad, 1e-4);
    float across = abs(dot(q, vec2(-dir.y, dir.x))) / max(rad, 1e-4);
    float beam = exp(-across * sharp * 5.2) * max(0.0, 1.0 - along);
    rayMax = max(rayMax, beam);
  }
  return clamp(core + rayMax * 0.95, 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec2 unit = fx_unit(uv) - u_drift;
  uint baseSeed = fx_hash(uint(u_seed) + 0x1f83d9abu);
  float phRad = u_phase * 2.0 * FX_PI;
  float val = 0.0;

  for (int layer = 0; layer < 4; layer++) {
    if (layer >= u_layers) break;
    float scale = u_density * (1.0 + float(layer) * 0.55);
    vec2 g = unit * scale + vec2(float(layer) * 13.7, float(layer) * 7.3);
    ivec2 cell = ivec2(floor(g));
    vec2 frac = fract(g);
    float layerScale = pow(0.76, float(layer));

    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        ivec2 c = cell + ivec2(dx, dy);
        uint h = fx_hash(uint(c.x * 73856093) ^ uint(c.y * 19349663) ^ baseSeed ^ uint(layer * 83492791));
        // 全セルの約 65% に星を置く（疎密が出て自然に見える）。
        if (fx_hashToFloat(h) > 0.65) continue;
        vec2 j = vec2(fx_hashToFloat(fx_hash(h + 11u)), fx_hashToFloat(fx_hash(h + 23u)));
        vec2 pos = vec2(float(dx), float(dy)) + 0.15 + 0.7 * j;
        vec2 q = frac - pos;
        float sizeVar = 0.45 + 0.55 * fx_hashToFloat(fx_hash(h + 37u));
        float rotDeg = fx_hashToFloat(fx_hash(h + 53u)) * (360.0 / float(max(u_points, 4)));
        float phOff = fx_hashToFloat(fx_hash(h + 71u)) * 2.0 * FX_PI;
        float rate = 1.0 + floor(fx_hashToFloat(fx_hash(h + 89u)) * 2.0);
        float blink = 0.5 + 0.5 * sin(phRad * rate + phOff);
        float amp = mix(1.0, pow(blink, 2.2), u_twinkle);
        if (amp < 0.02) continue;

        float rad = u_starSize * sizeVar * layerScale * (0.45 + 0.55 * amp);
        vec2 qr = fx_rotate(q, rotDeg);
        float s = sparkle_star(qr, rad, u_points, u_sharpness) * amp;
        val = max(val, s);
      }
    }
  }
  return vec4(clamp(val, 0.0, 1.0));
}
`,
});
