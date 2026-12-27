// キャラ重ね確認用の参照画像・アニメーション読み込み（Wave 12）。
// 静止シルエット / 静止 PNG / アニメーション GIF / スプライトシート PNG（横並び自動分割または cols×rows 指定）を統一的に扱う。

import { readFileSync } from "node:fs";
import { buildSilhouette, fitReferenceImage, type Image } from "./contact";
import { CliError } from "./errors";
import { decodeGif, isGifBytes } from "./gif-decode";
import { decodePng } from "./png";

export type RefSpec =
  | { kind: "silhouette" }
  | { kind: "frames"; path: string; frames: Image[]; delaysMs?: number[] };

/** スプライトシート PNG を cols × rows のコマ配列へ切り出す。 */
export function sliceSpriteSheet(image: Image, cols: number, rows: number): Image[] {
  const cellW = Math.floor(image.width / cols);
  const cellH = Math.floor(image.height / rows);
  if (cellW <= 0 || cellH <= 0) return [image];
  const frames: Image[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const data = new Uint8Array(cellW * cellH * 4);
      for (let y = 0; y < cellH; y++) {
        const srcRow = ((r * cellH + y) * image.width + c * cellW) * 4;
        const dstRow = y * cellW * 4;
        data.set(image.data.subarray(srcRow, srcRow + cellW * 4), dstRow);
      }
      frames.push({ width: cellW, height: cellH, data });
    }
  }
  return frames;
}

/** `--ref-grid <cols>x<rows>` を解析する。 */
export function parseRefGrid(text: string | undefined): [number, number] | null {
  if (text === undefined) return null;
  const match = /^(\d+)x(\d+)$/i.exec(text.trim());
  if (!match) {
    throw new CliError("E_ARGS", "--ref-grid", `--ref-grid "${text}" は "<列>x<行>" の形で書きます。`, "`--ref-grid 4x1` のように書く。");
  }
  const cols = Number(match[1]);
  const rows = Number(match[2]);
  if (cols < 1 || rows < 1 || cols > 64 || rows > 64) {
    throw new CliError("E_ARGS", "--ref-grid", `--ref-grid の列と行は 1〜64 です（実際は ${cols}×${rows}）。`);
  }
  return [cols, rows];
}

/** `--ref <silhouette|PNG|GIF>` を読み込む。GIF は全コマ展開、PNG は grid 指定または横並び正方形コマを自動分割する。 */
export function loadRefSpec(text: string | undefined, grid: readonly [number, number] | null = null): RefSpec | null {
  if (text === undefined) {
    if (grid !== null) {
      throw new CliError("E_ARGS", "--ref-grid", "--ref-grid は --ref と一緒に使います。", "`--ref <PNG> --ref-grid 4x1` のように指定する。");
    }
    return null;
  }
  if (text === "silhouette") return { kind: "silhouette" };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(text));
  } catch (error) {
    throw new CliError(
      "E_IMAGE",
      "--ref",
      `参照画像 "${text}" を読めませんでした（${error instanceof Error ? error.message : String(error)}）。`,
      "`--ref silhouette` か、読める PNG / GIF ファイルのパスを指定する。",
    );
  }

  if (isGifBytes(bytes)) {
    try {
      const gif = decodeGif(bytes);
      return {
        kind: "frames",
        path: text,
        frames: gif.frames.map((data) => ({ width: gif.width, height: gif.height, data })),
        ...(gif.delaysMs.length > 0 ? { delaysMs: gif.delaysMs } : {}),
      };
    } catch (error) {
      throw new CliError(
        "E_IMAGE",
        "--ref",
        `参照 GIF "${text}" をデコードできませんでした（${error instanceof Error ? error.message : String(error)}）。`,
        "有効な GIF87a / GIF89a、または PNG ファイルを指定する。",
      );
    }
  }

  try {
    const decoded = decodePng(bytes);
    if (grid) {
      return { kind: "frames", path: text, frames: sliceSpriteSheet(decoded, grid[0], grid[1]) };
    }
    // 横長で幅が高さの整数倍（2〜32 コマ）なら、アニメーション用の横並びスプライトシートとみなす。
    if (decoded.height > 0 && decoded.width > decoded.height && decoded.width % decoded.height === 0) {
      const count = decoded.width / decoded.height;
      if (count >= 2 && count <= 32) {
        return { kind: "frames", path: text, frames: sliceSpriteSheet(decoded, count, 1) };
      }
    }
    return { kind: "frames", path: text, frames: [decoded] };
  } catch (error) {
    throw new CliError(
      "E_IMAGE",
      "--ref",
      `参照画像 "${text}" を読めませんでした（${error instanceof Error ? error.message : String(error)}）。`,
      "`--ref silhouette`（組み込みシルエット）か、読める PNG / GIF ファイルのパスを指定する。",
    );
  }
}

/** 指定キャンバスサイズに合わせた参照フレーム列（または静止 1 枚）を返す。 */
export function fitRefSpec(spec: RefSpec | null, width: number, height: number): { ref?: Image; refFrames?: Image[]; frameCount: number } {
  if (!spec) return { frameCount: 0 };
  if (spec.kind === "silhouette") {
    return { ref: buildSilhouette(width, height), frameCount: 1 };
  }
  const fitted = spec.frames.map((frame) => fitReferenceImage(frame, width, height));
  if (fitted.length <= 1) return { ref: fitted[0], frameCount: fitted.length };
  return { refFrames: fitted, frameCount: fitted.length };
}
