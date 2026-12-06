import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.perspective",
  summary:
    "画像を奥行きのある平面として傾ける（遠近パース変形）。魔法陣や波紋、足元オーラを床に寝かせて奥を狭く手前を広く見せる、手前へ飛ぶビームや斬撃にパースを付ける、などに使う",
  inputs: {
    in: { doc: "傾ける画像。キャンバスの外から来る部分は透明になる" },
  },
  params: {
    tiltX: p.number({
      default: 0,
      min: -75,
      max: 75,
      hardMin: -85,
      hardMax: 85,
      unit: "deg",
      doc: "奥へ倒す角度（上下の傾き）。正で上端が奥へ狭まり（床に寝かせる）、負で下端が奥へ狭まる",
    }),
    tiltY: p.number({
      default: 0,
      min: -75,
      max: 75,
      hardMin: -85,
      hardMax: 85,
      unit: "deg",
      doc: "横へ傾ける角度（左右の傾き）。正で右端が奥へ狭まり、負で左端が奥へ狭まる",
    }),
    fov: p.number({
      default: 1.5,
      hardMin: 0.3,
      min: 0.5,
      max: 5,
      doc: "遠近の強さ（カメラの距離）。小さいほど手前が大きく奥が狭く、強いパースが付く",
    }),
    pivot: p.vec2({ default: [0.5, 0.5], doc: "傾ける中心（UV）。この点の位置と大きさは変わらない" }),
    scale: p.number({ default: 1, hardMin: 0.01, min: 0.1, max: 4, doc: "全体の倍率。傾けた後の大きさを調整する" }),
  },
  example: { tiltX: 55, fov: 1.4, pivot: [0.5, 0.65], scale: 0.9 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 pivot = fx_unit(u_pivot);
  vec2 p = (fx_unit(uv) - pivot) / u_scale;
  float rx = radians(u_tiltX);
  float ry = radians(u_tiltY);
  float cx = cos(rx), sx = sin(rx);
  float cy = cos(ry), sy = sin(ry);
  // 傾けた平面の正規直交基底と法線。tiltX > 0 で上（v < 0）が奥（z > 0）へ倒れる。
  vec3 eU = vec3(cy, 0.0, sy);
  vec3 eV = vec3(sx * sy, cx, -sx * cy);
  vec3 n = vec3(-cx * sy, sx, cx * cy);
  float d = u_fov;
  vec3 ray = vec3(p, d);
  float denom = dot(ray, n);
  if (denom <= 1e-6) return vec4(0.0);
  float hit = (d * n.z) / denom;
  if (hit <= 0.0) return vec4(0.0);
  vec3 pos = vec3(hit * p, hit * d - d);
  vec2 src = fx_unitToUv(vec2(dot(pos, eU), dot(pos, eV)) + pivot);
  if (src.x < 0.0 || src.y < 0.0 || src.x > 1.0 || src.y > 1.0) return vec4(0.0);
  return texture(u_in, src);
}
`,
});
