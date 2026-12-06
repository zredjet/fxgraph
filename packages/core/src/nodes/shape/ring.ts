import { defineNode, p } from "../define";

export default defineNode({
  type: "shape.ring",
  summary: "リング。弧にもできる。出力は白で、アルファが被覆率（色は color.ramp で付ける）。衝撃波、斬撃の軌跡など",
  inputs: {},
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    radius: p.number({ default: 0.3, min: 0, max: 1, doc: "中心線の半径" }),
    width: p.number({ default: 0.05, min: 0, max: 1, doc: "太さ。0 で何も描かれない。1px より細くなると、点線のように途切れて見える" }),
    softness: p.number({
      default: 0.01,
      min: 0,
      max: 0.5,
      doc: "縁のぼかし幅（短辺を 1.0 とする長さ）。両縁と弧の端から内側へ、S 字（smoothstep）でぼかす。0 で硬い縁。width の半分を超えると、中心線でも薄くなる",
    }),
    arcStart: p.number({ default: 0, unit: "deg", doc: "弧の開始角。0 が右向きで、時計回りが正。360 を超えても、負でもよい（\"360 * t\" と書くと、1 ループで 1 周する）" }),
    arcLength: p.number({ default: 360, hardMin: 0, hardMax: 360, unit: "deg", doc: "弧の長さ。開始角から時計回りに伸びる。360 で全周" }),
    taper: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      doc: "弧の端を細くする割合。taperSide が both なら中央が width で両端が width × (1 − taper)、start は開始側が細く（斬撃の尾）、end は終端側が細い。細くなった先が 1px を切ると点線のように途切れる",
    }),
    taperSide: p.enum({
      default: "both",
      options: ["both", "end", "start"],
      doc: "細くする端。both は両端（三日月形）、start は弧の開始側ほど細い（頭が太い斬撃）、end は弧の終端側ほど細い",
    }),
  },
  example: { radius: 0.35, width: 0.12, arcStart: -120, arcLength: { from: 20, to: 160, ease: "outCubic" }, taper: 1 },
  gizmos: [
    { kind: "point", param: "center", label: "中心" },
    { kind: "radius", param: "radius", center: "center", label: "半径" },
  ],
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float d = length(p);

  // 開始角から時計回りに測った角度（0〜360）。y が下向きなので、atan の向きがそのまま時計回りになる。
  float angle = mod(degrees(atan(p.y, p.x)) - u_arcStart, 360.0);
  // 弧に沿った位置。0 が開始、1 が終わり。
  float along = u_arcLength > 0.0 ? clamp(angle / u_arcLength, 0.0, 1.0) : 0.0;

  float taperScale = 1.0;
  if (u_taperSide == TAPER_SIDE_END) taperScale = 1.0 - u_taper * along;
  else if (u_taperSide == TAPER_SIDE_START) taperScale = 1.0 - u_taper * (1.0 - along);
  else taperScale = 1.0 - u_taper * (1.0 - sin(FX_PI * along));
  float halfWidth = u_width * 0.5 * taperScale;
  float alpha = fx_edge(halfWidth - abs(d - u_radius), u_softness);

  if (u_arcLength < 360.0) {
    // 弧の端までの距離を、弧の長さ（短辺を 1.0 とする）で測る。弧の外は負。
    float inside = angle <= u_arcLength
      ? min(angle, u_arcLength - angle)
      : -min(angle - u_arcLength, 360.0 - angle);
    alpha *= fx_edge(radians(inside) * u_radius, u_softness);
  }
  return vec4(alpha);
}
`,
});
