// フレームごとの統計と、描画結果からの警告（SPEC 11 章）。
// Node でもブラウザ（エディタ）でも動く純粋な TypeScript。

export interface FrameStats {
  frame: number;
  /** アルファが 0 より大きい画素の割合。薄いにじみも数える。 */
  coverage: number;
  /** アルファが 0.5 以上の画素の割合。はっきり見える部分の大きさの目安。 */
  solid: number;
  /** 白く飛んだ画素（アルファが 0.5 以上で、RGB がどれも 250 以上）の割合。 */
  white: number;
  /** その画素を囲む矩形 [x0, y0, x1, y1]。x1 と y1 は含まない。何もなければ null。 */
  bbox: [number, number, number, number] | null;
  /** アルファの最大値（0〜1）。 */
  maxAlpha: number;
  /** 絵がキャンバスの端に達しているか。 */
  touchesEdge: boolean;
}

export interface RenderWarning {
  code: string;
  message: string;
  hint?: string;
  frames?: number[];
  /** 警告が 1 つのノードについてのものなら、その ID（W_CELL_CLIPPED、W_SLICE_CLIPPED）。 */
  node?: string;
}

export interface LoopSeam {
  /** 最後のフレームから最初のフレームへの変化。 */
  seam: number;
  /** 隣り合うフレームの変化の中央値。 */
  typical: number;
}

/**
 * 端に達していると見なすアルファ（8 ビット）。0.05 以上。
 * グローの裾のような、見えないほど薄い画素では警告しない。
 */
export const EDGE_ALPHA = 13;
/** 「はっきり見える」と見なすアルファ（8 ビット）。0.5 以上。 */
const SOLID_ALPHA = 128;
/** 「白く飛んだ」と見なす RGB の下限（8 ビット）。 */
const WHITE_LEVEL = 250;

/** 継ぎ目の変化が、ふつうの変化の何倍を超えたら警告するか。 */
const SEAM_RATIO = 2;
/** 継ぎ目の変化が、ふつうの変化よりこれ以上大きいときだけ警告する（階調）。ほぼ動かない絵で、わずかな差に反応しないように。 */
const SEAM_MARGIN = 0.5;

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

/** 連続する番号をまとめる。[9, 10, 11, 12, 15] → "9〜12、15"。 */
export function formatFrameRanges(frames: readonly number[]): string {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < frames.length; i++) {
    if (i + 1 < frames.length && frames[i + 1] === frames[i]! + 1) continue;
    parts.push(start === i ? `${frames[i]}` : `${frames[start]}〜${frames[i]}`);
    start = i + 1;
  }
  return parts.join("、");
}

export function frameStats(frame: number, rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): FrameStats {
  let covered = 0;
  let solid = 0;
  let white = 0;
  let maxAlpha = 0;
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  let touchesEdge = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const alpha = rgba[offset + 3]!;
      if (alpha === 0) continue;
      covered++;
      if (alpha >= SOLID_ALPHA) {
        solid++;
        if (rgba[offset]! >= WHITE_LEVEL && rgba[offset + 1]! >= WHITE_LEVEL && rgba[offset + 2]! >= WHITE_LEVEL) white++;
      }
      if (alpha > maxAlpha) maxAlpha = alpha;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x >= x1) x1 = x + 1;
      if (y >= y1) y1 = y + 1;
      if (alpha >= EDGE_ALPHA && (x === 0 || y === 0 || x === width - 1 || y === height - 1)) touchesEdge = true;
    }
  }
  return {
    frame,
    coverage: round(covered / (width * height), 4),
    solid: round(solid / (width * height), 4),
    white: round(white / (width * height), 4),
    bbox: covered === 0 ? null : [x0, y0, x1, y1],
    maxAlpha: round(maxAlpha / 255, 3),
    touchesEdge,
  };
}

/** 2 つのフレームの違い。プリマルチプライドにした色とアルファの、差が最も大きいチャンネルの値を、全画素で平均する（階調）。 */
export function frameDifference(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray): number {
  let total = 0;
  for (let i = 0; i < a.length; i += 4) {
    const alphaA = a[i + 3]!;
    const alphaB = b[i + 3]!;
    let worst = Math.abs(alphaA - alphaB);
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs((a[i + c]! * alphaA - b[i + c]! * alphaB) / 255));
    total += worst;
  }
  return total / (a.length / 4);
}

/**
 * ループの継ぎ目の変化を、ふつうの隣り合うフレームの変化と比べる（SPEC 11 章）。
 * 継ぎ目で絵が跳ぶかどうかは、並べた画像からは読み取りにくいので、数字で出す。フレームが 3 枚未満なら null。
 */
export function loopSeam(frames: readonly (Uint8Array | Uint8ClampedArray)[]): LoopSeam | null {
  if (frames.length < 3) return null;
  const steps = frames.slice(1).map((frame, i) => frameDifference(frames[i]!, frame)).sort((a, b) => a - b);
  const middle = steps.length >> 1;
  const typical = steps.length % 2 === 1 ? steps[middle]! : (steps[middle - 1]! + steps[middle]!) / 2;
  return { seam: round(frameDifference(frames[frames.length - 1]!, frames[0]!), 3), typical: round(typical, 3) };
}

/** 連番（SPEC 14.7）のコマからの警告。cells は、コマごとの統計（frame はコマの番号）。端の判定は W_CLIPPED と同じ。 */
export function cellWarnings(id: string, cells: readonly FrameStats[]): RenderWarning[] {
  const clipped = cells.filter((cell) => cell.touchesEdge).map((cell) => cell.frame);
  if (clipped.length === 0) return [];
  return [
    {
      code: "W_CELL_CLIPPED",
      message: `連番 "${id}" のコマ ${formatFrameRanges(clipped)} で、絵がコマの端に達しています。粒にすると、まっすぐな切り口が見えます。`,
      hint: "塊を小さく描くか、動きやゆがみを弱めて、コマの端に余白を残す。小さくした分は、粒の scaleStart と scaleEnd で大きくする。",
      node: id,
    },
  ];
}

/** 立体（image.volume）の、1 フレームの断面のうち、絵が端に達しているもの。 */
export interface ClippedSlices {
  /** 立体のノード ID。 */
  node: string;
  frame: number;
  /** 断面の番号（0 が一番下）。昇順で、1 つ以上。 */
  slices: number[];
}

/** 立体の断面からの警告。立体ごとに 1 つ。端の判定は W_CLIPPED と同じで、濃さ（in）だけを見る。 */
export function sliceWarnings(clipped: readonly ClippedSlices[]): RenderWarning[] {
  const byNode = new Map<string, { frames: number[]; slices: Set<number> }>();
  for (const { node, frame, slices } of clipped) {
    const found = byNode.get(node) ?? { frames: [], slices: new Set<number>() };
    found.frames.push(frame);
    for (const slice of slices) found.slices.add(slice);
    byNode.set(node, found);
  }
  return [...byNode].map(([node, { frames, slices }]) => ({
    code: "W_SLICE_CLIPPED",
    message: `立体 "${node}" のフレーム ${formatFrameRanges(frames)} で、断面 ${formatFrameRanges([...slices].sort((a, b) => a - b))}（0 が一番下）の絵が、断面の端に達しています。立体に、垂直に切れた面が見えます。`,
    hint: "断面の図形を小さく描くか、ゆがみや動きを弱めて、断面の上下左右に余白を残す。",
    frames,
    node,
  }));
}

export function renderWarnings(stats: readonly FrameStats[], loop: boolean, seam: LoopSeam | null = null): RenderWarning[] {
  const warnings: RenderWarning[] = [];
  if (stats.every((frame) => frame.coverage === 0)) {
    warnings.push({ code: "W_EMPTY", message: "全フレームが空です。何も描かれていません。" });
    return warnings;
  }
  const clipped = stats.filter((frame) => frame.touchesEdge).map((frame) => frame.frame);
  if (clipped.length > 0) {
    warnings.push({
      code: "W_CLIPPED",
      message: `フレーム ${formatFrameRanges(clipped)} で絵がキャンバスの端に達しています。端で切れて見えます。`,
      frames: clipped,
    });
  }
  const last = stats[stats.length - 1]!;
  const peak = Math.max(...stats.map((frame) => frame.coverage));
  if (!loop && stats.length > 1 && last.coverage > peak * 0.2) {
    warnings.push({
      code: "W_ENDS_VISIBLE",
      message: `loop が false ですが、最終フレームに絵が残っています（coverage ${last.coverage}、最大は ${peak}）。再生が終わる瞬間に、絵が突然消えて見えます。`,
      hint: "最後に向けて color.opacity を 0 にするか、図形を小さくして消す。",
      frames: [last.frame],
    });
  }
  if (loop && seam && seam.seam > seam.typical * SEAM_RATIO && seam.seam - seam.typical > SEAM_MARGIN) {
    warnings.push({
      code: "W_LOOP_SEAM",
      message: `loop が true ですが、最後のフレームから最初のフレームへの変化（${seam.seam}）が、隣り合うフレームのふつうの変化（${seam.typical}）の ${round(seam.seam / Math.max(seam.typical, 0.001), 1)} 倍あります。繰り返し再生すると、継ぎ目で絵が跳びます。`,
      hint: "一周して元に戻る動きにする。tween の from と to を同じ絵になる値にするか、式の sin(t * TAU)、noise.fbm の tile と evolveLoop を使う。",
      frames: [stats.length - 1, 0],
    });
  }
  // はっきり見える画素の 8 割以上が白く飛んでいるフレーム。小さすぎる絵（1% 未満）は数えない。
  // 白い芯のある絵（衝撃波のリングで 6〜7 割）では出さず、色の階調がほぼ残っていないときだけ出す。
  const blown = stats.filter((frame) => frame.solid >= 0.01 && frame.white >= frame.solid * 0.8).map((frame) => frame.frame);
  const visible = stats.filter((frame) => frame.solid >= 0.01).length;
  // 最初の閃光のように、数フレームだけ白いのは普通なので、見えるフレームの 3 分の 1 を超えたときだけ警告する。
  if (blown.length > 0 && blown.length * 3 > visible) {
    warnings.push({
      code: "W_BLOWN_OUT",
      message: `フレーム ${formatFrameRanges(blown)} で、はっきり見える画素の 8 割以上が白く飛んでいます。色の階調がほとんど出ていません。`,
      hint: "filter.glow の strength を下げるか mode を behind にする。color.ramp の白い停止点を後ろへずらす。白い絵にしたいなら、このままでよい。",
      frames: blown,
    });
  }
  return warnings;
}
