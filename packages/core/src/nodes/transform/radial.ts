import { defineNode, p } from "../define";

export default defineNode({
  type: "transform.radial",
  summary: "画像を、中心のまわりに回しながら複製して重ねる。火花 1 本、花びら 1 枚、粒 1 つを描いて、放射状に count 個並べる。角度と大きさを複製ごとにばらつかせられる",
  inputs: {
    in: { doc: "複製する画像。複製 1 つ目は、この画像そのまま（rotate が 0 のとき）" },
  },
  params: {
    count: p.int({ default: 8, hardMin: 1, hardMax: 64, doc: "複製の数" }),
    center: p.vec2({ default: [0.5, 0.5], doc: "回転の中心（UV）" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "全体の回転。時計回りが正。動かすと全体が回る" }),
    spread: p.number({ default: 360, hardMin: 0, hardMax: 360, unit: "deg", doc: "複製を並べる角度の範囲。これを count 等分した角度ずつ、時計回りに回して置く。360 で全周に等間隔。扇形に並べるとき、最後の複製は範囲の終わりより 1 つ手前で止まる（90 度に 3 個なら 0、30、60 度）" }),
    angleJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "角度のばらつき。1 で、隣との間隔いっぱいまで不規則にずれる" }),
    scaleJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "大きさのばらつき。複製ごとに、中心から見た大きさを 1〜(1 − この値) 倍にする。大きさと、中心からの距離が一緒に縮む。火花の長さや飛ぶ距離をふぞろいにできる。複製は、どれも同じフレームの同じ絵なので、時間をずらすことはできない" }),
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "max"],
      doc: "複製どうしの重ね方。normal は上書き（後の複製が上）。add は加算（重なった所が明るくなる。中心が白く飛びやすい）。max は明るいほうを採る（重なっても明るさが変わらない）",
    }),
    seed: p.int({ default: 0, doc: "ばらつきの乱数の種" }),
  },
  example: { count: 12, angleJitter: 0.6, scaleJitter: 0.5, mode: "add", seed: 3 },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 center = fx_unit(u_center);
  vec2 p = fx_unit(uv) - center;
  float spacing = u_spread / float(u_count);
  vec4 result = vec4(0.0);
  for (int i = 0; i < 64; i++) {
    if (i >= u_count) break;
    uint h = fx_hash(uint(i) + fx_hash(uint(u_seed)));
    float angle = u_rotate + spacing * (float(i) + u_angleJitter * (fx_hashToFloat(h) - 0.5));
    float size = 1.0 - u_scaleJitter * fx_hashToFloat(fx_hash(h + 0x9e3779b9u));
    if (size <= 0.0) continue;
    // 出力の位置を、複製 i の回転と大きさの分だけ戻して、元の画像を読む。
    vec2 source = fx_unitToUv(fx_rotate(p, -angle) / size + center);
    if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) continue;
    vec4 copy = texture(u_in, source);
    if (u_mode == MODE_ADD) result += copy;
    else if (u_mode == MODE_MAX) result = max(result, copy);
    else result = copy + result * (1.0 - clamp(copy.a, 0.0, 1.0));
  }
  return result;
}
`,
});
