// グラフが読み込む画像（image.load の path）を、Node 側で読む（SPEC 3.5 + Wave 18: PNG / APNG / GIF / WebP 対応）。
// 複数フレームのアニメ画像（GIF / APNG / WebP）は横一列ストリップとして結合し、frames を添えて返す。

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { EncodedImage, EncodedWebpFrame, ImageInfo } from "@fxgraph/core";
import { decodeApng, isApngBytes } from "./apng-decode";
import { decodeGif, isGifBytes } from "./gif-decode";
import { decodePng } from "./png";
import { isWebpBytes, parseWebpContainer } from "./webp-container";

/** 読み込める画像の長辺の上限（px）。 */
const MAX_IMAGE_SIZE = 4096;

interface LoadedImage {
  width: number;
  height: number;
  frames: number;
  data: Uint8Array;
  webpFrames?: EncodedWebpFrame[];
}

type Loaded = { ok: true; image: LoadedImage } | { ok: false; error: string; hint?: string };

function stitchHorizontal(frames: readonly Uint8Array[], frameW: number, frameH: number): Uint8Array {
  if (frames.length === 1) return frames[0]!;
  const totalW = frameW * frames.length;
  const out = new Uint8Array(totalW * frameH * 4);
  for (let i = 0; i < frames.length; i++) {
    const src = frames[i]!;
    for (let y = 0; y < frameH; y++) {
      const srcOff = y * frameW * 4;
      const dstOff = (y * totalW + i * frameW) * 4;
      out.set(src.subarray(srcOff, srcOff + frameW * 4), dstOff);
    }
  }
  return out;
}

export function decodeAnyImage(bytes: Uint8Array): LoadedImage {
  if (isGifBytes(bytes)) {
    const gif = decodeGif(bytes);
    const maxFrames = Math.max(1, Math.min(gif.frames.length, Math.floor(MAX_IMAGE_SIZE / Math.max(1, gif.width))));
    const used = gif.frames.slice(0, maxFrames);
    return {
      width: gif.width * used.length,
      height: gif.height,
      frames: used.length,
      data: stitchHorizontal(used, gif.width, gif.height),
    };
  }
  if (isWebpBytes(bytes)) {
    const parsed = parseWebpContainer(bytes);
    const maxFrames = Math.max(1, Math.min(parsed.frames.length, Math.floor(MAX_IMAGE_SIZE / Math.max(1, parsed.width))));
    const used = parsed.frames.slice(0, maxFrames);
    return {
      width: parsed.width * used.length,
      height: parsed.height,
      frames: used.length,
      data: new Uint8Array(0),
      webpFrames: used.map((f) => ({
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        blend: f.blend,
        dispose: f.dispose,
        data: Buffer.from(f.webp.buffer, f.webp.byteOffset, f.webp.byteLength).toString("base64"),
      })),
    };
  }
  if (isApngBytes(bytes)) {
    const apng = decodeApng(bytes);
    const maxFrames = Math.max(1, Math.min(apng.frames.length, Math.floor(MAX_IMAGE_SIZE / Math.max(1, apng.width))));
    const used = apng.frames.slice(0, maxFrames);
    return {
      width: apng.width * used.length,
      height: apng.height,
      frames: used.length,
      data: stitchHorizontal(used, apng.width, apng.height),
    };
  }
  const png = decodePng(bytes);
  return { width: png.width, height: png.height, frames: 1, data: png.data };
}

/**
 * ブラウザへ渡す画像の内容ハッシュ（SHA-256）。描画に関わる項目をすべて含める。
 * WebP は data が空で、内容が webpFrames にあるため、両方を含める。
 * 先頭に寸法と各データの長さを JSON で書き、項目やフレームの区切りがあいまいにならないようにする。
 */
export function encodedImageHash(image: EncodedImage): string {
  const webpFrames = image.webpFrames ?? [];
  const h = createHash("sha256");
  h.update(
    JSON.stringify([
      image.width,
      image.height,
      image.frames ?? null,
      image.data.length,
      webpFrames.map((f) => [f.x, f.y, f.width, f.height, f.blend, f.dispose, f.data.length]),
    ]),
  ).update("\0");
  h.update(image.data);
  for (const frame of webpFrames) h.update(frame.data);
  return h.digest("hex");
}

export class ImageStore {
  private readonly baseDir: string;
  private readonly cache = new Map<string, Loaded>();

  /** graphFile は、グラフファイルのパス。画像のパスは、このファイルのあるフォルダからの相対パス。 */
  constructor(graphFile: string) {
    this.baseDir = dirname(resolve(graphFile));
  }

  private load(path: string): Loaded {
    const cached = this.cache.get(path);
    if (cached) return cached;
    const absolute = resolve(this.baseDir, path);
    let loaded: Loaded;
    try {
      const image = decodeAnyImage(readFileSync(absolute));
      if (image.width > MAX_IMAGE_SIZE || image.height > MAX_IMAGE_SIZE) {
        loaded = { ok: false, error: `画像 "${path}" は ${image.width}×${image.height}px で、上限の ${MAX_IMAGE_SIZE}px を超えています。`, hint: "画像を縮小する。" };
      } else {
        loaded = { ok: true, image };
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        loaded = { ok: false, error: `画像 "${path}" がありません（探した場所: ${absolute}）。`, hint: "パスは、グラフファイルのあるフォルダからの相対パスで書く。" };
      } else if (code === "EISDIR") {
        loaded = { ok: false, error: `"${path}" はファイルではなくフォルダです。` };
      } else if (code !== undefined) {
        loaded = { ok: false, error: `画像 "${path}" を読めません（${code}）。` };
      } else {
        loaded = { ok: false, error: `画像 "${path}" を読めません。${error instanceof Error ? error.message : String(error)}` };
      }
    }
    this.cache.set(path, loaded);
    return loaded;
  }

  /** 検証に渡す関数。画像の大きさ（とフレーム数）か、読めない理由を返す。 */
  readonly info = (path: string): ImageInfo | { error: string; hint?: string } => {
    const loaded = this.load(path);
    if (!loaded.ok) return { error: loaded.error, ...(loaded.hint ? { hint: loaded.hint } : {}) };
    return {
      width: loaded.image.width,
      height: loaded.image.height,
      ...(loaded.image.frames > 1 ? { frames: loaded.image.frames } : {}),
    };
  };

  /** 読もうとした画像の、絶対パス。読めなかったものも含む。監視するとき（render --watch）に使う。 */
  files(): string[] {
    return [...this.cache.keys()].map((path) => resolve(this.baseDir, path));
  }

  /** 読めた画像を、ブラウザへ渡す形にする。 */
  encoded(): Record<string, EncodedImage> {
    const result: Record<string, EncodedImage> = {};
    for (const [path, loaded] of this.cache) {
      if (!loaded.ok) continue;
      const { width, height, frames, data, webpFrames } = loaded.image;
      result[path] = {
        width,
        height,
        data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64"),
        ...(frames > 1 ? { frames } : {}),
        ...(webpFrames ? { webpFrames } : {}),
      };
    }
    return result;
  }
}
