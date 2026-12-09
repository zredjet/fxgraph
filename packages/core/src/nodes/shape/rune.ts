import { defineNode, p } from "../define";

// 幾何学魔法陣・紋章ジェネレータ（Wave 19）。
// 多重リング・内接星型多角形・目盛り・放射スポーク・決定的幾何ルーン記号列を
// 1 ノードの解析 SDF で描画する（文字フォントを使わず任意解像度で鮮鋭）。

export default defineNode({
  type: "shape.rune",
  summary: "多重リング・内接多角形・目盛り・幾何学ルーン記号列を組み合わせた魔法陣や照準紋章を 1 ノードで描く",
  inputs: {},
  params: {
    center: p.vec2({
      default: [0.5, 0.5],
      animatable: true,
      doc: "中心の位置（UV）。[0.5, 0.5] がキャンバス中央",
    }),
    radius: p.number({
      default: 0.38,
      min: 0.08,
      max: 0.46,
      hardMin: 0.02,
      hardMax: 0.5,
      animatable: true,
      doc: "外周の半径。短辺を 1.0 とした比率",
    }),
    rings: p.int({
      default: 3,
      min: 1,
      max: 5,
      hardMin: 1,
      hardMax: 5,
      doc: "同心円の数。外周から内側へ配置する魔法陣リングの本数",
    }),
    sides: p.int({
      default: 6,
      min: 3,
      max: 12,
      hardMin: 3,
      hardMax: 12,
      doc: "内接多角形の角数。6 で六芒星・六角陣、5 で五芒星陣になる",
    }),
    starStep: p.int({
      default: 2,
      min: 1,
      max: 5,
      hardMin: 1,
      hardMax: 5,
      doc: "星型弦の飛び数。1 で正多角形、2 以上で星型に交差する弦を描く",
    }),
    ticks: p.int({
      default: 24,
      min: 0,
      max: 48,
      hardMin: 0,
      hardMax: 72,
      doc: "外周の目盛り数。方位や時計盤のような刻み線の本数",
    }),
    spokes: p.int({
      default: 6,
      min: 0,
      max: 12,
      hardMin: 0,
      hardMax: 16,
      doc: "放射スポーク数。中心方向へ伸びる軸線と頂点ノードの数",
    }),
    glyphs: p.int({
      default: 12,
      min: 0,
      max: 24,
      hardMin: 0,
      hardMax: 32,
      doc: "幾何記号の数。リング帯の内側へ並べる決定的ルーン紋様の個数",
    }),
    lineWidth: p.number({
      default: 0.008,
      min: 0.003,
      max: 0.025,
      hardMin: 0.001,
      hardMax: 0.05,
      animatable: true,
      doc: "線の太さ。魔法陣の輪郭・多角形・記号線の基本幅",
    }),
    softness: p.number({
      default: 0.006,
      min: 0,
      max: 0.02,
      hardMin: 0,
      hardMax: 0.06,
      animatable: true,
      doc: "縁のぼかし。0 に近いほど硬く鋭い線になる",
    }),
    rotation: p.number({
      default: 0,
      min: -360,
      max: 360,
      animatable: true,
      unit: "deg",
      doc: "全体の回転角。時計回りに度で指定する",
    }),
    innerSpin: p.number({
      default: 0,
      min: -360,
      max: 360,
      animatable: true,
      unit: "deg",
      doc: "内側の追加回転。多角形や記号帯を外周と逆回しにできる",
    }),
    seed: p.int({
      default: 7,
      min: 0,
      max: 9999,
      hardMin: 0,
      doc: "記号の種。並べる幾何ルーン紋様の形を決めるシード",
    }),
  },
  example: { radius: 0.38, rings: 3, sides: 6, starStep: 2, glyphs: 12, rotation: { from: 0, to: 60 } },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", center: "center", param: "radius", label: "半径" },
  ],
  fragment: /* glsl */ `
float rn_seg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

// セル内 [-1, 1]^2 に決定的ハッシュから 3〜4 画の幾何ルーン記号を描く
float rn_glyph(vec2 q, uint h) {
  float d = 1e5;
  // 共通の縦幹またはダイヤ軸
  if ((h & 1u) != 0u) d = min(d, rn_seg(q, vec2(0.0, -0.78), vec2(0.0, 0.78)));
  else d = min(d, abs(abs(q.x) + abs(q.y) - 0.62) * 0.7071);

  uint b1 = (h >> 1u) & 3u;
  if (b1 == 0u) d = min(d, rn_seg(q, vec2(-0.55, -0.55), vec2(0.55, -0.55)));
  else if (b1 == 1u) d = min(d, rn_seg(q, vec2(-0.55, -0.35), vec2(0.0, -0.78)));
  else if (b1 == 2u) d = min(d, rn_seg(q, vec2(0.0, -0.78), vec2(0.55, -0.2)));
  else d = min(d, rn_seg(q, vec2(-0.5, -0.65), vec2(0.5, 0.25)));

  uint b2 = (h >> 3u) & 3u;
  if (b2 == 0u) d = min(d, rn_seg(q, vec2(-0.55, 0.55), vec2(0.55, 0.55)));
  else if (b2 == 1u) d = min(d, rn_seg(q, vec2(-0.55, 0.2), vec2(0.55, 0.65)));
  else if (b2 == 2u) d = min(d, rn_seg(q, vec2(-0.45, 0.7), vec2(0.45, -0.15)));
  else d = min(d, abs(length(q - vec2(0.0, 0.35)) - 0.28));

  if (((h >> 5u) & 1u) != 0u) {
    d = min(d, rn_seg(q, vec2(-0.52, 0.0), vec2(0.52, 0.0)));
  }
  if (((h >> 6u) & 1u) != 0u) {
    d = min(d, length(q - vec2(0.0, -0.22)) - 0.14);
  }
  return d;
}

float rn_ringRadius(int i) {
  if (i == 0) return 1.0;
  if (i == 1) return 0.80;
  if (i == 2) return 0.62;
  if (i == 3) return 0.38;
  return 0.19;
}

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  vec2 po = fx_rotate(p, -u_rotation);
  vec2 pi = fx_rotate(p, -(u_rotation + u_innerSpin));

  float R = max(u_radius, 0.02);
  float r = length(p);
  float d = 1e5;

  // 1. 同心リング（外周＋内側装飾リング）
  for (int i = 0; i < 5; i++) {
    if (i >= u_rings) break;
    float rr = R * rn_ringRadius(i);
    float thickScale = (i == 0) ? 1.15 : (i == 1 ? 0.8 : 0.72);
    d = min(d, abs(r - rr) / thickScale);
  }

  // 2. 内接多角形・星型多角形（内輪にフィット）
  int n = clamp(u_sides, 3, 12);
  int stepN = clamp(u_starStep, 1, max(1, (n - 1) / 2));
  float polyR = R * (u_rings >= 3 ? 0.62 : (u_rings == 2 ? 0.80 : 0.96));
  float tau = 2.0 * FX_PI;
  for (int i = 0; i < 12; i++) {
    if (i >= n) break;
    float a0 = float(i) * tau / float(n) - FX_PI * 0.5;
    float a1 = float((i + stepN) % n) * tau / float(n) - FX_PI * 0.5;
    vec2 v0 = vec2(cos(a0), sin(a0)) * polyR;
    vec2 v1 = vec2(cos(a1), sin(a1)) * polyR;
    d = min(d, rn_seg(pi, v0, v1));
    // 頂点の小円ノード
    d = min(d, abs(length(pi - v0) - R * 0.042));
  }

  // 3. 外周の目盛り（ticks）
  if (u_ticks > 0) {
    float ang = atan(po.y, po.x);
    float normA = fract(ang / tau);
    float sector = tau / float(u_ticks);
    float idx = floor(normA * float(u_ticks));
    float localA = (normA * float(u_ticks) - idx - 0.5) * sector;
    vec2 tp = vec2(cos(localA), sin(localA)) * r;
    bool major = mod(idx, 4.0) < 0.5;
    float innerT = R * (major ? 0.84 : 0.90);
    float outerT = R * 0.985;
    d = min(d, rn_seg(tp, vec2(innerT, 0.0), vec2(outerT, 0.0)) / (major ? 0.85 : 0.6));
  }

  // 4. 放射スポーク（spokes）
  if (u_spokes > 0) {
    float ang = atan(po.y, po.x);
    float normA = fract(ang / tau);
    float sector = tau / float(u_spokes);
    float idx = floor(normA * float(u_spokes));
    float localA = (normA * float(u_spokes) - idx - 0.5) * sector;
    vec2 sp = vec2(cos(localA), sin(localA)) * r;
    float startR = u_rings >= 4 ? R * 0.19 : R * 0.12;
    d = min(d, rn_seg(sp, vec2(startR, 0.0), vec2(R * 0.80, 0.0)) / 0.68);
  }

  // 5. リング帯内の幾何ルーン記号列（glyphs）
  if (u_glyphs > 0 && u_rings >= 2) {
    float bandInner = R * (u_rings >= 3 ? 0.64 : 0.82);
    float bandOuter = R * (u_rings >= 3 ? 0.78 : 0.96);
    float bandMid = 0.5 * (bandInner + bandOuter);
    float bandHalf = 0.5 * (bandOuter - bandInner);
    if (abs(r - bandMid) < bandHalf * 1.45) {
      float ang = atan(pi.y, pi.x);
      float normA = fract(ang / tau);
      float gIdx = floor(normA * float(u_glyphs));
      float sector = tau / float(u_glyphs);
      float localA = (normA * float(u_glyphs) - gIdx - 0.5) * sector;
      float arcX = localA * bandMid;
      float arcY = r - bandMid;
      float scale = max(min(bandHalf * 0.85, bandMid * sector * 0.34), 0.005);
      vec2 q = vec2(arcX, arcY) / scale;
      if (abs(q.x) < 1.35 && abs(q.y) < 1.35) {
        uint gh = fx_hash(uint(int(gIdx)) * 2654435761u + fx_hash(uint(max(u_seed, 0)) + 1337u));
        float gd = rn_glyph(q, gh) * scale;
        d = min(d, gd / 0.75);
      }
    }
  }

  float a = fx_edge(u_lineWidth * 0.5 - d, u_softness);
  return vec4(vec3(a), a);
}
`,
});
