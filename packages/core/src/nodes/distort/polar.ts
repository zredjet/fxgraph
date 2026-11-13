import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.polar",
  summary: "画像を、中心のまわりに輪の形に巻きつける。画像の横方向が角度に、縦方向が半径になる。縦縞は放射状の線に、横縞は同心円になるので、横に引き伸ばしたノイズを巻くと、弧に沿った筋（斬撃の刷毛目、渦、スピード線）になる。文字や模様の帯を輪にして魔法陣にも",
  inputs: {
    in: {
      doc: "巻きつける画像。左端が rotate の向き、右へ進むと時計回り。上端が外周（radius）、下端が内周（innerRadius）。左右がつながる画像（noise.fbm の tile など）なら継ぎ目が出ない",
      wrap: "repeat",
    },
  },
  params: {
    center: p.vec2({ default: [0.5, 0.5], doc: "中心（UV）" }),
    radius: p.number({ default: 0.5, min: 0, max: 1, doc: "外周の半径。画像の上端がここに来る。これより外は透明" }),
    innerRadius: p.number({ default: 0, min: 0, max: 1, doc: "内周の半径。画像の下端がここに来る。これより内側は透明。0 なら中心まで" }),
    repeat: p.int({ default: 1, hardMin: 1, hardMax: 64, doc: "1 周の繰り返しの数（1 周の間に、画像を何回繰り返すか）" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "画像の左端を置く向き。0 が右向きで、時計回りが正。動かすと回る" }),
  },
  example: { radius: 0.45, innerRadius: 0.25, repeat: 2, rotate: { from: 0, to: 90 } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv) - fx_unit(u_center);
  float span = u_radius - u_innerRadius;
  if (span <= 0.0) return vec4(0.0);
  // 0 が外周（画像の上端）、1 が内周（画像の下端）。
  float v = (u_radius - length(p)) / span;
  if (v < 0.0 || v > 1.0) return vec4(0.0);
  float turn = mod(degrees(atan(p.y, p.x)) - u_rotate, 360.0) / 360.0;
  // 横は繰り返しで読む（入力の wrap が repeat）。縦は繰り返さないように、画素の中心までに切り詰める。
  float texel = 0.5 / u_size.y;
  return texture(u_in, vec2(turn * float(u_repeat), clamp(v, texel, 1.0 - texel)));
}
`,
});
