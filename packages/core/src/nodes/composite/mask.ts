import { defineNode, p } from "../define";

export default defineNode({
  type: "composite.mask",
  summary: "mask の形で in を切り抜く。mask のある部分だけ in が残る。図形の中だけにノイズや模様を出す、片側を薄くする、穴をあける（invert）、などに使う",
  inputs: {
    in: { doc: "切り抜かれる画像" },
    mask: { doc: "切り抜く形。channel が alpha ならアルファ（図形の被覆率）、luminance なら明るさ（ノイズやグラデーション）を、残す割合として使う" },
  },
  params: {
    channel: p.enum({
      default: "alpha",
      options: ["alpha", "luminance"],
      doc: "mask のどの値を使うか。alpha は、shape.* のような図形向き。luminance は、noise.* や gradient.* のような不透明なグレースケール向き",
    }),
    invert: p.bool({ default: false, doc: "切り抜きを反転する（mask のない部分だけを残す。mask の形に穴をあける）" }),
  },
  example: { channel: "luminance", invert: true },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  vec4 mask = texture(u_mask, uv);
  float keep = clamp(u_channel == CHANNEL_ALPHA ? mask.a : fx_scalar(mask), 0.0, 1.0);
  return texture(u_in, uv) * (u_invert ? 1.0 - keep : keep);
}
`,
});
