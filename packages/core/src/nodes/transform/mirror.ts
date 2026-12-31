import { defineNode, p } from "../define";

export default defineNode({
  type: "transform.mirror",
  summary: "画像を左右・上下・4 方向・放射状（万華鏡）に対称コピーする。片側の図形やノイズから、魔法陣・紋章・翼・対称シールドを作るときに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    mode: p.enum({
      default: "horizontal",
      options: ["horizontal", "vertical", "quad", "kaleidoscope"],
      doc: "対称の種類。horizontal は左右、vertical は上下、quad は 4 方向、kaleidoscope は中心まわりの万華鏡",
    }),
    center: p.vec2({
      default: [0.5, 0.5],
      doc: "対称の中心（UV）。既定はキャンバス中央",
    }),
    slices: p.int({
      default: 6,
      hardMin: 2,
      hardMax: 32,
      doc: "分割数（mode が kaleidoscope のとき。中心まわりを何等分して折り返すか）",
    }),
    angle: p.number({
      default: 0,
      min: -180,
      max: 180,
      unit: "度",
      doc: "対称軸の角度（度。時計回り）",
    }),
    flip: p.bool({
      default: false,
      doc: "反転してコピーする（horizontal は右側を左へ、vertical は下側を上へコピーする）",
    }),
  },
  example: { mode: "kaleidoscope", slices: 6, angle: 0 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 rel = fx_unit(uv - u_center);
  vec2 r = fx_rotate(rel, -u_angle);
  if (u_mode == MODE_HORIZONTAL) {
    r.x = u_flip ? abs(r.x) : -abs(r.x);
  } else if (u_mode == MODE_VERTICAL) {
    r.y = u_flip ? abs(r.y) : -abs(r.y);
  } else if (u_mode == MODE_QUAD) {
    r = u_flip ? abs(r) : -abs(r);
  } else {
    float radius = length(r);
    float a = atan(r.y, r.x);
    float sector = (2.0 * FX_PI) / float(u_slices);
    a = mod(a, sector);
    if (a > sector * 0.5) a = sector - a;
    if (u_flip) a = sector * 0.5 - a;
    r = vec2(cos(a), sin(a)) * radius;
  }
  vec2 srcUv = u_center + fx_unitToUv(fx_rotate(r, u_angle));
  if (srcUv.x < 0.0 || srcUv.y < 0.0 || srcUv.x > 1.0 || srcUv.y > 1.0) return vec4(0.0);
  return texture(u_in, srcUv);
}
`,
});
