import { defineNode, p } from "../define";

// 2.5D 立体プリミティブ投影ノード（Wave 18）。
// 球・トーラス・円柱・円錐・八面体を SDF レイマーチングで 3 軸回転・透視投影し、
// 任意の入力テクスチャの UV マッピング、フレネル縁発光、立体法線マップ出力を行う。

export default defineNode({
  type: "shape.primitive3d",
  summary:
    "球・トーラス・円柱・円錐・八面体を 3 軸回転＆透視投影する 2.5D 立体ノード。任意テクスチャを UV 貼り付けして回転エネルギーバリア・立体リング・竜巻円錐・転がる結晶を作れるほか、outputMode=\"normal\" で立体法線マップをそのまま出せる",
  inputs: {
    texture: {
      optional: true,
      wrap: "repeat",
      doc: "表面テクスチャ（任意）。立体表面に貼り付ける画像。未接続なら白い立体＋フレネル陰影を出力する",
    },
  },
  params: {
    primitive: p.enum({
      default: "sphere",
      options: ["sphere", "torus", "cylinder", "cone", "octahedron"],
      doc: "立体の形。sphere（球）、torus（立体リング）、cylinder（円柱）、cone（円錐・竜巻）、octahedron（八面体・結晶）",
    }),
    center: p.vec2({ default: [0.5, 0.5], doc: "中心の位置（UV）" }),
    radius: p.number({
      default: 0.3,
      hardMin: 0.01,
      hardMax: 1.5,
      min: 0.05,
      max: 0.45,
      doc: "立体の大きさ（短辺を 1.0 とする半径）",
    }),
    thickness: p.number({
      default: 0.32,
      hardMin: 0.04,
      hardMax: 1.0,
      min: 0.1,
      max: 0.8,
      doc: "形状の厚み・比率。torus は輪の太さ、cylinder/cone は高さ比率",
    }),
    rotX: p.number({ default: 20, min: -360, max: 360, unit: "度", doc: "X 軸まわりの回転角（度。傾き）" }),
    rotY: p.number({ default: 0, min: -360, max: 360, unit: "度", doc: "Y 軸まわりの回転角（度。横スピン）" }),
    rotZ: p.number({ default: 0, min: -360, max: 360, unit: "度", doc: "Z 軸まわりの回転角（度。面内回転）" }),
    fov: p.number({
      default: 0.45,
      hardMin: 0.05,
      hardMax: 1.5,
      min: 0.1,
      max: 1.0,
      doc: "遠近パースの強さ。小さいほど平行投影寄り、大きいほど手前が強調される",
    }),
    uvRepeat: p.vec2({ default: [1, 1], doc: "UV 繰り返し（[横, 縦]）。貼り付けテクスチャの繰り返し回数" }),
    uvOffset: p.vec2({ default: [0, 0], doc: "UV スクロール（[横, 縦]）。貼り付けテクスチャのずらし量" }),
    fresnel: p.number({
      default: 0.6,
      hardMin: 0,
      hardMax: 3,
      min: 0,
      max: 1.5,
      doc: "縁が強く光るフレネル効果（バリアや球体エネルギーの立体感）",
    }),
    shade: p.number({
      default: 0.45,
      hardMin: 0,
      hardMax: 1,
      doc: "立体陰影の強さ。簡易ライティングの陰影比（0 でフラット、1 で強い明暗）",
    }),
    softness: p.number({
      default: 0.015,
      hardMin: 0,
      hardMax: 0.2,
      min: 0,
      max: 0.05,
      doc: "輪郭のぼかし幅。シルエットのアンチエイリアス幅",
    }),
    outputMode: p.enum({
      default: "color",
      options: ["color", "normal", "depth"],
      doc: "出力形式。color は立体テクスチャ＋フレネル、normal は接線空間法線マップ、depth は手前ほど明るい深度マスク",
    }),
  },
  example: { primitive: "sphere", radius: 0.3, rotX: 22, rotY: { from: 0, to: 360 }, fresnel: 0.8 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
mat3 p3_rotMat(float rx, float ry, float rz) {
  float cx = cos(rx), sx = sin(rx);
  float cy = cos(ry), sy = sin(ry);
  float cz = cos(rz), sz = sin(rz);
  mat3 mx = mat3(1.0, 0.0, 0.0,  0.0, cx, -sx,  0.0, sx, cx);
  mat3 my = mat3(cy, 0.0, sy,    0.0, 1.0, 0.0, -sy, 0.0, cy);
  mat3 mz = mat3(cz, -sz, 0.0,   sz, cz, 0.0,   0.0, 0.0, 1.0);
  return mz * my * mx;
}

float p3_sdShape(vec3 p, int prim, float thick) {
  if (prim == PRIMITIVE_SPHERE) {
    return length(p) - 1.0;
  }
  if (prim == PRIMITIVE_TORUS) {
    float rMinor = clamp(thick, 0.05, 0.48);
    float rMajor = 1.0 - rMinor;
    vec2 q = vec2(length(p.xz) - rMajor, p.y);
    return length(q) - rMinor;
  }
  if (prim == PRIMITIVE_CYLINDER) {
    float h = clamp(thick * 1.4, 0.15, 1.2);
    float r = 0.72;
    vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h);
    return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
  }
  if (prim == PRIMITIVE_CONE) {
    float h = clamp(thick * 1.6, 0.25, 1.2);
    float r = 0.82;
    vec3 q = vec3(p.x, p.y + h * 0.5, p.z);
    float distSide = dot(vec2(length(q.xz), q.y - h), normalize(vec2(h, r)));
    float capBottom = -q.y;
    float capTop = q.y - h;
    return max(distSide, max(capBottom, capTop));
  }
  // OCTAHEDRON（結晶）
  vec3 ap = abs(p);
  return (ap.x + ap.y + ap.z - 1.0) * 0.57735027;
}

vec3 p3_normal(vec3 p, int prim, float thick) {
  float e = 0.0025;
  return normalize(vec3(
    p3_sdShape(p + vec3(e, 0.0, 0.0), prim, thick) - p3_sdShape(p - vec3(e, 0.0, 0.0), prim, thick),
    p3_sdShape(p + vec3(0.0, e, 0.0), prim, thick) - p3_sdShape(p - vec3(0.0, e, 0.0), prim, thick),
    p3_sdShape(p + vec3(0.0, 0.0, e), prim, thick) - p3_sdShape(p - vec3(0.0, 0.0, e), prim, thick)
  ));
}

vec2 p3_surfaceUv(vec3 p, int prim, float thick) {
  if (prim == PRIMITIVE_TORUS) {
    float rMinor = clamp(thick, 0.05, 0.48);
    float rMajor = 1.0 - rMinor;
    float u = atan(p.z, p.x) / (2.0 * FX_PI) + 0.5;
    float v = atan(p.y, length(p.xz) - rMajor) / (2.0 * FX_PI) + 0.5;
    return vec2(u, v);
  }
  if (prim == PRIMITIVE_CYLINDER || prim == PRIMITIVE_CONE) {
    float u = atan(p.z, p.x) / (2.0 * FX_PI) + 0.5;
    float v = clamp(p.y * 0.5 + 0.5, 0.0, 1.0);
    return vec2(u, v);
  }
  // SPHERE / OCTAHEDRON
  vec3 np = normalize(p + vec3(1e-6));
  float u = atan(np.z, np.x) / (2.0 * FX_PI) + 0.5;
  float v = acos(clamp(-np.y, -1.0, 1.0)) / FX_PI;
  return vec2(u, v);
}

vec4 node(vec2 uv) {
  vec2 delta = fx_unit(uv) - fx_unit(u_center);
  // 画面の上下（fxgraph は +Y 下）を 3D 標準（+Y 上）に合わせる
  vec2 p2 = vec2(delta.x, -delta.y) / max(u_radius, 1e-4);

  // 外接球での早期棄却（計算量節約）
  if (length(p2) > 1.55) return vec4(0.0);

  float camDist = mix(6.0, 2.2, clamp(u_fov / 1.5, 0.0, 1.0));
  vec3 ro = vec3(0.0, 0.0, camDist);
  vec3 rd = normalize(vec3(p2 * (camDist / (camDist - 1.0)) / camDist, -1.0));

  mat3 invRot = transpose(p3_rotMat(radians(u_rotX), radians(u_rotY), radians(u_rotZ)));
  mat3 fwdRot = p3_rotMat(radians(u_rotX), radians(u_rotY), radians(u_rotZ));

  vec3 lro = invRot * ro;
  vec3 lrd = invRot * rd;

  float t = max(0.0, camDist - 1.8);
  float tMax = camDist + 1.8;
  float minDist = 1e9;
  bool hit = false;
  for (int i = 0; i < 48; i++) {
    vec3 pos = lro + lrd * t;
    float d = p3_sdShape(pos, u_primitive, u_thickness);
    minDist = min(minDist, d);
    if (d < 0.002) {
      hit = true;
      break;
    }
    t += d;
    if (t > tMax) break;
  }

  float aa = max(u_softness, 1.0 / (fx_shortSide() * max(u_radius, 0.01)));
  if (!hit) {
    // 縁の滑らかなアンチエイリアス
    float cov = 1.0 - smoothstep(0.0, aa * 1.6, minDist);
    if (cov <= 1e-4) return vec4(0.0);
    // 最近接点近傍で簡易シェーディング
    vec3 pos = lro + lrd * clamp(camDist - 0.2, 0.0, tMax);
    vec3 wn = normalize(fwdRot * p3_normal(pos, u_primitive, u_thickness));
    if (u_outputMode == OUTPUT_MODE_NORMAL) {
      vec3 nrgb = wn * 0.5 + 0.5;
      return vec4(nrgb * cov, cov);
    }
    if (u_outputMode == OUTPUT_MODE_DEPTH) {
      return vec4(vec3(0.35) * cov, cov);
    }
    return vec4(vec3(1.0) * cov, cov);
  }

  vec3 hitPos = lro + lrd * t;
  vec3 ln = p3_normal(hitPos, u_primitive, u_thickness);
  vec3 wn = normalize(fwdRot * ln);
  float cov = 1.0;

  if (u_outputMode == OUTPUT_MODE_NORMAL) {
    vec3 nrgb = wn * 0.5 + 0.5;
    return vec4(nrgb * cov, cov);
  }

  float depth = clamp(1.0 - (t - (camDist - 1.1)) / 2.2, 0.0, 1.0);
  if (u_outputMode == OUTPUT_MODE_DEPTH) {
    return vec4(vec3(depth) * cov, cov);
  }

  // 入力テクスチャがあれば UV マッピング、未接続（透明）なら白ベース
  vec2 surfUv = fract(p3_surfaceUv(hitPos, u_primitive, u_thickness) * u_uvRepeat + u_uvOffset);
  vec4 tex = texture(u_texture, surfUv);
  // テクスチャ未接続判定（全透明の 1x1 テクスチャが渡される）
  vec4 probe = texture(u_texture, vec2(0.5)) + texture(u_texture, vec2(0.25, 0.75)) + texture(u_texture, vec2(0.75, 0.25));
  bool hasTex = (probe.a + tex.a) > 1e-4;

  vec3 viewDir = normalize(-rd);
  float ndv = clamp(dot(wn, viewDir), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 2.2) * u_fresnel;
  vec3 lightDir = normalize(vec3(-0.45, 0.65, 0.8));
  float diff = clamp(dot(wn, lightDir) * 0.5 + 0.5, 0.0, 1.0);
  float lighting = mix(1.0, 0.35 + 0.85 * diff, u_shade);

  if (!hasTex) {
    float val = clamp(lighting * 0.78 + fres, 0.0, 1.5);
    return vec4(vec3(val) * cov, cov);
  }

  vec3 baseRgb = fx_straight(tex);
  float outA = clamp(max(tex.a, fres * 0.85), 0.0, 1.0) * cov;
  vec3 col = baseRgb * lighting + vec3(fres * 0.9);
  return vec4(col * outA, outA);
}
`,
});
