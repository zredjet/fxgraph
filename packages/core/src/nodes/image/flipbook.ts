import { MAX_SHEET_SIDE, MIN_CELL_SIDE, flipbookCanvas, flipbookGrid, flipbookSheetSize } from "../../graph/flipbook";
import { defineNode, p } from "../define";

export default defineNode({
  type: "image.flipbook",
  summary:
    "塊 1 個の一生（発生、変形、消滅）を、上流のノードから連番に描く。particle.simulate / particle.emit の in につなぎ cellMode を life にすると、粒ごとに時間差で再生する。もや、しぶき、炎のように、形を変えながら消える塊を重ねるときに使う",
  inputs: {
    in: { doc: "塊 1 個の絵。キャンバスの中央に描き、t が 0 で発生し 1 で消えるようにする。上流のノードは、フレームではなくコマの時刻で描く" },
  },
  params: {
    cells: p.int({
      default: 16,
      hardMin: 2,
      hardMax: 64,
      min: 4,
      max: 32,
      doc: "コマの数。粒の寿命を、この数に分けて表示する。動きが粗く見えるときに増やす",
    }),
    cellScale: p.number({
      default: 0.5,
      hardMin: 0.0625,
      hardMax: 1,
      min: 0.25,
      max: 1,
      animatable: false,
      doc: "コマの解像度（キャンバスの大きさに対する倍率）。粒の scaleEnd の最大値が目安。小さいと、拡大されてぼける",
    }),
  },
  example: { cells: 16 },
  check({ canvas, params, path }) {
    const cells = Number(params.cells);
    const cellScale = Number(params.cellScale);
    const cell = flipbookCanvas(canvas, cells, cellScale);
    const sheet = flipbookSheetSize({ canvas: cell, ...flipbookGrid(cells) });
    if (Math.min(cell.width, cell.height) < MIN_CELL_SIDE) {
      return [
        {
          code: "E_RANGE",
          path: `${path}.cellScale`,
          message: `コマの大きさが ${cell.width}×${cell.height} になります。短辺は ${MIN_CELL_SIDE} px 以上にします。`,
          hint: "cellScale を大きくするか、canvas.size を大きくする。",
        },
      ];
    }
    if (Math.max(sheet.width, sheet.height) > MAX_SHEET_SIDE) {
      return [
        {
          code: "E_RANGE",
          path: `${path}.cellScale`,
          message: `連番のシートの大きさが ${sheet.width}×${sheet.height} になります。1 辺は ${MAX_SHEET_SIDE} px までです。`,
          hint: "cellScale か cells を小さくする。",
        },
      ];
    }
    return [];
  },
  flipbook: true,
});
