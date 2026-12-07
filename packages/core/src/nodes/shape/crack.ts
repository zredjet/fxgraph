import { defineNode, p } from "../define";

// 放射状・枝分かれ亀裂／地割れ SDF 図形（Wave 15）。
export default defineNode({
  type: "shape.crack",
  summary:
    "中心から放射状に枝分かれして走る地割れ・氷／ガラスの亀裂を描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。progress を 0→1 へ動かすと着弾点から亀裂が伸び広がる演出を 1 ノードで作れる",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "亀裂の中心（UV）。ひび割れが広がる起点" }),
    branches: p.int({ default: 6, hardMin: 1, hardMax: 14, min: 3, max: 10, doc: "主亀裂の本数。中心から伸びる本線の数" }),
    forks: p.int({ default: 2, hardMin: 0, hardMax: 3, doc: "枝分かれの数。各本線から分岐する副亀裂の数" }),
    length: p.number({ default: 0.36, hardMin: 0.02, hardMax: 0.9, min: 0.1, max: 0.48, doc: "亀裂の長さ。中心から先端までの最大半径" }),
    width: p.number({ default: 0.018, hardMin: 0.002, hardMax: 0.12, min: 0.005, max: 0.05, doc: "亀裂の太さ。起点での線幅" }),
    jag: p.number({ default: 0.045, hardMin: 0, hardMax: 0.25, min: 0.01, max: 0.12, doc: "折れ曲がり。ジグザグの振れ幅" }),
    progress: p.number({ default: 1, hardMin: 0, hardMax: 1, doc: "進展度。0→1 で中心から外へ亀裂が伸びる" }),
    taper: p.number({ default: 0.85, hardMin: 0, hardMax: 1, doc: "先端の細り。1 で先端が針のように尖る" }),
    softness: p.number({ default: 0.005, hardMin: 0, hardMax: 0.1, min: 0, max: 0.03, doc: "縁のぼかし。0 で硬いひび割れ" }),
    seed: p.int({ default: 1, doc: "乱数の種。変えると亀裂の角度と折れ方が変わる" }),
  },
  example: { center: [0.5, 0.5], branches: 7, forks: 2, length: 0.36, width: 0.02, jag: 0.05, progress: { from: 0, to: 1, ease: "outExpo" }, taper: 0.9, seed: 4 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "length", center: "center", label: "長さ" },
  ],
  fragment: /* glsl */ `
float crack_rand(uint base, int a, int b, int c) {
  return fx_hashToFloat(fx_hash3(ivec3(a, b, c), base));
}

float crack_seg(vec2 p, vec2 a, vec2 b, float wa, float wb) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = max(dot(ba, ba), 1e-7);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  float w = mix(wa, wb, h);
  return length(pa - ba * h) - w * 0.5;
}

vec4 node(vec2 uv) {
  if (u_progress <= 1e-4) return vec4(0.0);
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  uint baseSeed = fx_hash(uint(u_seed) + 0x2c1b3c6du);
  float minD = 1e9;
  const int SEGS = 6;

  for (int b = 0; b < 14; b++) {
    if (b >= u_branches) break;
    float jitter = (crack_rand(baseSeed, b, 0, 1) - 0.5) * 0.72;
    float baseAngle = ((float(b) + 0.5 + jitter) / float(u_branches)) * 2.0 * FX_PI;
    float branchLen = u_length * (0.68 + 0.32 * crack_rand(baseSeed, b, 1, 2));
    vec2 dir = vec2(cos(baseAngle), sin(baseAngle));
    vec2 perp = vec2(-dir.y, dir.x);

    vec2 prev = vec2(0.0);
    for (int s = 1; s <= SEGS; s++) {
      float t0 = float(s - 1) / float(SEGS);
      float t1 = float(s) / float(SEGS);
      if (t0 >= u_progress) break;
      float lat = (crack_rand(baseSeed, b, s, 3) - 0.5) * 2.0 * u_jag * (0.45 + 0.55 * t1);
      vec2 next = dir * (branchLen * t1) + perp * lat;
      float frac = clamp((u_progress - t0) / max(t1 - t0, 1e-4), 0.0, 1.0);
      vec2 curEnd = mix(prev, next, frac);
      float curT = mix(t0, t1, frac);
      float w0 = u_width * mix(1.0, 1.0 - t0, u_taper);
      float w1 = u_width * mix(1.0, 1.0 - curT, u_taper);
      minD = min(minD, crack_seg(p, prev, curEnd, w0, w1));

      // 副亀裂（枝分かれ）: 本線が分岐点を通過した分だけ進展する。
      if (s >= 2 && s <= 4 && (s - 2) < u_forks && u_progress > t1) {
        int fk = s - 2;
        float side = crack_rand(baseSeed, b, fk, 11) > 0.5 ? 1.0 : -1.0;
        float fAng = baseAngle + side * (0.45 + 0.52 * crack_rand(baseSeed, b, fk, 12));
        float fLen = branchLen * (0.28 + 0.24 * crack_rand(baseSeed, b, fk, 13)) * (1.05 - 0.35 * t1);
        vec2 fDir = vec2(cos(fAng), sin(fAng));
        vec2 fPerp = vec2(-fDir.y, fDir.x);
        float fProg = clamp((u_progress - t1) / max(1.0 - t1, 0.15), 0.0, 1.0);
        float fW = w1 * 0.62;
        vec2 fPrev = next;
        for (int fs = 1; fs <= 3; fs++) {
          float ft0 = float(fs - 1) / 3.0;
          float ft1 = float(fs) / 3.0;
          if (ft0 >= fProg) break;
          float fLat = (crack_rand(baseSeed, b * 17 + fk, fs, 19) - 0.5) * 1.4 * u_jag * 0.6;
          vec2 fNext = next + fDir * (fLen * ft1) + fPerp * fLat;
          float fFrac = clamp((fProg - ft0) / max(ft1 - ft0, 1e-4), 0.0, 1.0);
          vec2 fEnd = mix(fPrev, fNext, fFrac);
          float fw0 = fW * mix(1.0, 1.0 - ft0, u_taper);
          float fw1 = fW * mix(1.0, 1.0 - mix(ft0, ft1, fFrac), u_taper);
          minD = min(minD, crack_seg(p, fPrev, fEnd, fw0, fw1));
          fPrev = fNext;
        }
      }
      prev = next;
    }
  }

  float aa = max(u_softness, 1.25 / fx_shortSide());
  float alpha = fx_edge(-minD, aa);
  return vec4(alpha);
}
`,
});
