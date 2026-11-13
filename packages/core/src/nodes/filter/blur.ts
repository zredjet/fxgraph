import { defineNode, p } from "../define";
import { gaussianBlur } from "./gaussian";

export default defineNode({
  type: "filter.blur",
  summary: "ぼかす（ガウスぼかし）。煙や霧をやわらかくする、硬い縁をなじませる、影を作る、などに使う。光らせたいときは filter.glow",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    radiusPx: p.number({ default: 4, hardMin: 0, hardMax: 64, unit: "px", doc: "ぼかしの半径（px）。0 でぼかさない" }),
  },
  example: { radiusPx: { from: 0, to: 10 } },
  render(ctx) {
    return gaussianBlur(ctx, ctx.inputs.in, ctx.params.radiusPx);
  },
});
