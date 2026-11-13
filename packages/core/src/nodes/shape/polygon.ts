import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.polygon",
  summary: "正多角形と星形。出力は白で、アルファが被覆率（色は color.ramp で付ける）。三角、六角、星、魔法陣の図形、きらめきなど",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    radius: p.number({ default: 0.3, min: 0, max: 1, doc: "頂点までの半径" }),
    sides: p.int({ default: 5, hardMin: 3, hardMax: 64, doc: "頂点の数。3 で三角形" }),
    star: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      doc: "星形にする度合い。0 で正多角形。大きいほど辺の中央がへこみ、頂点がとがる。0.5 前後で星、0.9 で細い針の放射",
    }),
    softness: p.number({ default: 0.01, min: 0, max: 0.5, doc: "縁から内側へのぼかし幅。S 字（smoothstep）でぼかす。0 で硬い縁" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "回転。時計回りが正。0 で頂点の 1 つが真上を向く" }),
  },
  example: { sides: 4, star: 0.8, radius: { from: 0.05, to: 0.4, ease: "outExpo" }, rotate: 45 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float sector = 2.0 * FX_PI / float(u_sides);
  // 頂点の向きを 0 とする角度に直し、頂点から隣の辺の中央までのくさび形（0〜sector/2）に折りたたむ。
  float angle = atan(p.y, p.x) - radians(u_rotate - 90.0);
  float folded = abs(mod(angle + sector * 0.5, sector) - sector * 0.5);
  vec2 q = length(p) * vec2(cos(folded), sin(folded));

  // 頂点 a と、辺の中央（星形ではへこんだ頂点）b を結ぶ線分までの距離。
  vec2 a = vec2(u_radius, 0.0);
  float innerRadius = u_radius * cos(sector * 0.5) * (1.0 - u_star);
  vec2 b = innerRadius * vec2(cos(sector * 0.5), sin(sector * 0.5));
  vec2 e = b - a;
  vec2 w = q - a;
  float along = clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
  float d = length(w - e * along);
  // 線分の、中心がある側が内側。
  float inside = (e.x * w.y - e.y * w.x) > 0.0 ? d : -d;
  return vec4(fx_edge(inside, u_softness));
}
`,
});
