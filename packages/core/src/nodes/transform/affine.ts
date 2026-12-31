import { defineNode, p } from "../define";

export default defineNode({
  type: "transform.affine",
  summary: "画像を移動、回転、拡大縮小する。掛かる順は、拡大縮小（scale と stretch）、回転、移動。拡大縮小と回転は pivot が中心。全体の大きさを params 1 つで変える、図形を回す、位置を動かす、つぶす、などに使う。キャンバスの外から来る部分は透明になる",
  inputs: {
    in: { doc: "元の画像。読めるのは、キャンバスに収まっている部分だけ。前のノードでキャンバスの外へはみ出して切れた絵は、縮めても動かしても戻らない（足元に描いた輪を、その場で縦につぶすと、下半分が欠けたままになる。警告は出ない）。図形はキャンバスの中央に描き、つぶしてから translate で動かす" },
  },
  params: {
    translate: p.vec2({ default: [0, 0], doc: "移動量（短辺を 1.0 とする長さ）。正で右、下へ動く" }),
    rotate: p.number({ default: 0, unit: "deg", doc: "回転。時計回りが正" }),
    scale: p.number({ default: 1, min: 0, max: 4, hardMin: 0, doc: "拡大率。1 で等倍。0 で消える。小さな図形を 0 近くまで縮めると、数 px になって形がつぶれる（十字が点になる、など）。消すときは、0.3 倍あたりで color.opacity や keys の跳びを使って消す" }),
    stretch: p.vec2({ default: [1, 1], doc: "横と縦の倍率（[横, 縦]。別々に掛ける）。[2, 1] で横に 2 倍。[1, 0.3] で縦につぶす（輪が、斜め上から見た楕円の軌道になる）。scale と掛け合わせる。負の値で反転する（[-1, 1] で左右反転、[1, -1] で上下反転）。0 で消える。縮めた向きには線も細くなる（太さ × 倍率）。1px を切った部分は、点線のように途切れる。つぶす前に、細くなる割合に合わせて太く描く" }),
    pivot: p.vec2({ default: [0.5, 0.5], doc: "回転と拡大縮小の中心（UV）" }),
  },
  example: { scale: { from: 0.5, to: 1.2, ease: "outCubic" }, rotate: { from: 0, to: 90 } },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec2 factor = u_scale * u_stretch;
  if (factor.x == 0.0 || factor.y == 0.0) return vec4(0.0);
  // 出力の位置から、元の画像の位置を逆算する。移動、回転、拡大縮小の順に戻す。
  vec2 pivot = fx_unit(u_pivot);
  vec2 p = fx_unit(uv) - pivot - u_translate;
  p = fx_rotate(p, -u_rotate) / factor;
  vec2 source = fx_unitToUv(p + pivot);
  if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) return vec4(0.0);
  return texture(u_in, source);
}
`,
});
