import { defineNode, p } from "../define";

// UI・カード枠向けの角丸矩形枠線＆外周周長トレース図形（Wave 22）。
// 単一パス GLSL で厳密な角丸矩形 SDF と外周弧長パラメータ化を行い、
// 枠線常灯・周回光トレース・複数トレース・片側テーパー・canvas.refSize の *Px 自動スケールに対応する。
export default defineNode({
  type: "shape.border",
  summary:
    "角丸矩形の枠線と、外周の周長に沿う光トレースを描く。出力は白でアルファが被覆率（色は color.ramp や color.fill で付ける）。UI カード枠・ボタンハイライト・レアリティ演出の周回光に使う",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "枠の中心（UV）" }),
    width: p.number({ default: 0.76, hardMin: 0.001, hardMax: 4, min: 0.05, max: 2, doc: "枠の幅（短辺を 1.0 とする長さ）" }),
    height: p.number({ default: 0.76, hardMin: 0.001, hardMax: 4, min: 0.05, max: 2, doc: "枠の高さ（短辺を 1.0 とする長さ）" }),
    cornerRadiusPx: p.number({
      default: 12,
      hardMin: 0,
      hardMax: 512,
      min: 0,
      max: 64,
      unit: "px",
      doc: "角丸の半径（px。canvas.refSize 指定時は短辺比で自動スケール。幅・高さの短いほうの半分で切り詰める）",
    }),
    thicknessPx: p.number({
      default: 3,
      hardMin: 0,
      hardMax: 256,
      min: 0.5,
      max: 32,
      unit: "px",
      doc: "枠線の太さ（px。canvas.refSize 指定時は自動スケール。0 で非表示）",
    }),
    softnessPx: p.number({
      default: 1.5,
      hardMin: 0,
      hardMax: 128,
      min: 0,
      max: 16,
      unit: "px",
      doc: "縁のぼかし幅（px。canvas.refSize 指定時は自動スケール。0 で硬い縁）",
    }),
    rotate: p.number({ default: 0, unit: "deg", doc: "回転角（度）。時計回りが正" }),
    traceStart: p.number({
      default: 0,
      min: -1,
      max: 2,
      doc: "光トレースの開始位置（外周を 0〜1 で正規化。0 が上辺中央で時計回り。\"t\" と書くと 1 ループで 1 周する）",
    }),
    traceLength: p.number({
      default: 1,
      hardMin: 0,
      hardMax: 1,
      min: 0,
      max: 1,
      doc: "光トレースの長さ（外周比 0〜1。1 で全周の閉じた枠線、0.3 等で外周を走る光帯になる）",
    }),
    copies: p.int({
      default: 1,
      hardMin: 1,
      hardMax: 8,
      min: 1,
      max: 4,
      doc: "トレース本数（外周に等間隔で並べる本数。2 で対角の 2 本が並走）",
    }),
    taper: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      doc: "トレース端の細まり具合（0 で等幅、1 で先端が 0 まで細くなる）",
    }),
    taperSide: p.enum({
      default: "start",
      options: ["both", "end", "start"],
      doc: "細くする側（start は尾が細く先頭が太い彗星型、end は先頭が細い、both は両端が細い）",
    }),
    headFade: p.number({
      default: 0.08,
      hardMin: 0,
      hardMax: 1,
      min: 0,
      max: 0.5,
      doc: "先頭のフェード幅（トレース長に対する割合。0 でフェードなし）",
    }),
    tailFade: p.number({
      default: 0.35,
      hardMin: 0,
      hardMax: 1,
      min: 0,
      max: 1,
      doc: "尾のフェード幅（トレース長に対する割合。0 でフェードなし）",
    }),
  },
  example: {
    width: 0.82,
    height: 0.62,
    cornerRadiusPx: 14,
    thicknessPx: 4,
    traceStart: "t",
    traceLength: 0.32,
    copies: 2,
    taper: 0.75,
    taperSide: "start",
    headFade: 0.08,
    tailFade: 0.5,
  },
  gizmos: [{ kind: "point", param: "center", label: "中心" }],
  fragment: /* glsl */ `
float border_perimeter_pos(vec2 p, float bx, float by, float r) {
  float arc = 0.5 * FX_PI * r;
  float ax = abs(p.x);
  float ay = abs(p.y);
  // 角の丸み象限（内側矩形の四隅より外）
  if (ax > bx && ay > by && r > 1e-6) {
    float dx = ax - bx;
    float dy = ay - by;
    if (p.x >= 0.0 && p.y < 0.0) {
      // 右上角（上辺から右辺へ時計回り）
      return bx + r * atan(dx, dy);
    }
    if (p.x >= 0.0 && p.y >= 0.0) {
      // 右下角（右辺から下辺へ）
      return bx + arc + 2.0 * by + r * atan(dy, dx);
    }
    if (p.x < 0.0 && p.y >= 0.0) {
      // 左下角（下辺から左辺へ）
      return 3.0 * bx + 2.0 * arc + 2.0 * by + r * atan(dx, dy);
    }
    // 左上角（左辺から上辺へ）
    return 3.0 * bx + 3.0 * arc + 4.0 * by + r * atan(dy, dx);
  }
  // 直線辺への最近接射影（角丸中心からの距離差で上下辺 vs 左右辺を厳密判定）
  bool verticalEdge = (ax - bx) > (ay - by);
  if (!verticalEdge) {
    float cx = clamp(p.x, -bx, bx);
    if (p.y < 0.0) {
      // 上辺（中央 0 から右へ bx、左半分は末尾側 3*bx+4*arc+4*by 〜 P）
      return cx >= 0.0 ? cx : (3.0 * bx + 4.0 * arc + 4.0 * by + (cx + bx));
    }
    // 下辺（右 bx から左 -bx へ）
    return bx + 2.0 * arc + 2.0 * by + (bx - cx);
  }
  float cy = clamp(p.y, -by, by);
  if (p.x >= 0.0) {
    // 右辺（上 -by から下 +by へ）
    return bx + arc + (cy + by);
  }
  // 左辺（下 +by から上 -by へ）
  return 3.0 * bx + 3.0 * arc + 2.0 * by + (by - cy);
}

vec4 node(vec2 uv) {
  if (u_thicknessPx <= 1e-5 || u_traceLength <= 1e-5) return vec4(0.0);
  float shortSide = max(min(u_size.x, u_size.y), 1.0);
  float thickness = u_thicknessPx / shortSide;
  float softness = u_softnessPx / shortSide;

  vec2 p = fx_rotate(fx_unit(uv) - fx_unit(u_center), -u_rotate);
  vec2 h = vec2(u_width, u_height) * 0.5;
  float r = clamp(u_cornerRadiusPx / shortSide, 0.0, min(h.x, h.y));
  vec2 q = abs(p) - h + r;
  float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  float dist = abs(sdf);

  if (u_traceLength >= 1.0) {
    return vec4(fx_edge(thickness * 0.5 - dist, softness));
  }

  float bx = max(0.0, h.x - r);
  float by = max(0.0, h.y - r);
  float perim = max(4.0 * (bx + by) + 2.0 * FX_PI * r, 1e-5);
  float sNorm = border_perimeter_pos(p, bx, by, r) / perim;

  int copies = clamp(u_copies, 1, 8);
  float outAlpha = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= copies) break;
    float start = u_traceStart + float(i) / float(copies);
    float local = fract(sNorm - start);
    float along = clamp(local / u_traceLength, 0.0, 1.0);

    float taperScale = 1.0;
    if (u_taperSide == TAPER_SIDE_END) taperScale = 1.0 - u_taper * along;
    else if (u_taperSide == TAPER_SIDE_START) taperScale = 1.0 - u_taper * (1.0 - along);
    else taperScale = 1.0 - u_taper * (1.0 - sin(FX_PI * along));

    float halfW = thickness * 0.5 * taperScale;
    float strokeA = fx_edge(halfW - dist, softness);

    float inside = local <= u_traceLength
      ? min(local, u_traceLength - local)
      : -min(local - u_traceLength, 1.0 - local);
    float capA = fx_edge(inside * perim, softness);

    float fade = 1.0;
    if (u_tailFade > 1e-4) fade *= smoothstep(0.0, u_tailFade, along);
    if (u_headFade > 1e-4) fade *= smoothstep(0.0, u_headFade, 1.0 - along);

    outAlpha = max(outAlpha, strokeA * capA * fade);
  }
  return vec4(outAlpha);
}
`,
});
