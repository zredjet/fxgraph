import { MAX_SHEET_SIZE, sheetLayout, sheetOptions } from "../../graph/sheet";
import { defineNode, p } from "../define";

export default defineNode({
  type: "output.spritesheet",
  summary: "最終出力。in の画像を全フレーム並べたスプライトシート（PNG）と、各フレームの位置を書いた JSON にする。並べ方、余白、拡大、アルファの形式を選べる",
  inputs: {
    in: { doc: "出力する画像（2 層出力のときは手前の絵）" },
    back: { optional: true, doc: "奥の絵（任意）。キャラクターの後ろに敷く層を同時に書き出すときにつなぐ" },
    normal: { optional: true, doc: "法線マップ（任意）。filter.normalMap や shape.primitive3d（normal）の出力をつなぐと、in と完全に同じトリム矩形・アトラス配置で同期ペア書き出しする" },
    flow: { optional: true, doc: "フローマップ（任意）。sim.fluid（velocity）等の速度場をつなぐと、フリップブック補間用の同期フローマップ（*.flow.png）を書き出す" },
    emissive: { optional: true, doc: "発光マップ（任意）。2D ライティング用の発光・ブルーム領域（*-emissive.png）を同期ペア書き出しする" },
  },
  params: {
    columns: p.int({ default: 0, hardMin: 0, max: 16, doc: "列数。0 は自動（フレーム数の平方根の切り上げ）。フレーム数以上にすると横 1 列、1 にすると縦 1 列" }),
    paddingPx: p.int({ default: 0, hardMin: 0, max: 16, unit: "px", doc: "フレーム間の余白（px）。外周には付かない。拡大しても変わらない" }),
    marginPx: p.int({ default: 0, hardMin: 0, max: 16, unit: "px", doc: "外周の余白（px）。拡大しても変わらない" }),
    extrudePx: p.int({ default: 0, hardMin: 0, hardMax: 8, min: 0, max: 4, unit: "px", doc: "端の押し出し（px）。各コマの外周へ端ピクセルを複製し、拡大補間時の境界滲みを防ぐ" }),
    scale: p.int({ default: 1, hardMin: 1, hardMax: 16, doc: "拡大する倍率（フレームを整数倍に拡大する。最近傍）。ドット絵を大きく書き出すときに使う" }),
    premultiplied: p.bool({ default: false, doc: "乗算済みアルファ（プリマルチプライド）。書き出す PNG の色を、その画素のアルファを掛けた値にする。絵の見た目と透明度は変えない（色の持ち方だけが変わる）。取り込み先がその形式を求めるときだけ使う" }),
    additive: p.bool({ default: false, doc: "加算合成用（黒背景、アルファなし）。透明な背景を黒に焼き込んだ不透明な画像として書き出す。ゲーム側で加算合成（Godot の BLEND_MODE_ADD、Phaser / PixiJS の add）として再生する発光エフェクトに使う" }),
    trim: p.bool({ default: false, doc: "余白の切り詰め（トリミング）。フレームごとの透明（加算合成用では黒）な余白を削ってシートを小さく詰める。元の位置は sheet.json の sourceRects、TexturePacker の spriteSourceSize、Godot の AtlasTexture.margin に記録する" }),
    packer: p.enum({ default: "shelf", options: ["shelf", "maxrects"], doc: "詰め方。shelf は従来の棚詰め、maxrects はトリム時の面積をさらに小さく詰める" }),
    dedupe: p.bool({ default: false, doc: "重複フレームの共有（デデュープ）。内容が完全に一致するフレームをシート上に 1 回だけ配置し、rects で同じ矩形を参照して面積を削減する" }),
    webp: p.bool({ default: false, doc: "WebP も出力。PNG に加えて *.sheet.webp も書き出す（Web 向けの容量削減）" }),
    webpQuality: p.int({ default: 95, hardMin: 1, hardMax: 100, min: 50, max: 100, doc: "WebP の品質（1〜100）。既定 95。75〜85 で HD スプライトシートを大幅に軽量化できる" }),
    webpMode: p.enum({
      default: "lossy",
      options: ["lossy", "near-lossless", "lossless"],
      doc: "WebP の圧縮方式。lossy は webpQuality に従う非可逆圧縮（最軽量）、near-lossless は色滲みを抑えた VP8L 準可逆圧縮、lossless は VP8L 可逆圧縮（極低アルファ画素は Canvas 乗算経由の微小丸めあり）",
    }),
    opticalFlow: p.bool({ default: false, doc: "フローマップも出力。オプティカルフローを自動推定して *.flow.png を同期書き出しする（ゲーム内 60fps 滑らか補間シェーダ用）" }),
    powerOfTwo: p.bool({ default: false, doc: "2 のべき乗に切り上げる（シートの幅と高さ）。増えた領域は右と下の余白になる" }),
  },
  output: true,
  check({ canvas, params }) {
    const layout = sheetLayout(canvas.frames, canvas.width, canvas.height, sheetOptions(params));
    if (Math.max(layout.width, layout.height) <= MAX_SHEET_SIZE) return [];
    return [
      {
        code: "E_CANVAS",
        path: "canvas",
        message: `スプライトシートが ${layout.width}×${layout.height}px になり、上限の ${MAX_SHEET_SIZE}px を超えます。canvas.size か canvas.frames、出力ノードの scale を小さくします。`,
      },
    ];
  },
});
