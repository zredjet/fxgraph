// グラフが読み込む画像（image.load の path）を、Node 側で読む（SPEC 3.5）。
// ブラウザには画像のデコードをさせない。デコード結果が環境で変わるのを避けるためと、
// ページにローカルのバンドル以外を読み込ませないため。

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { EncodedImage, ImageInfo } from "@fxgraph/core";
import { decodePng, type DecodedPng } from "./png";

/** 読み込める画像の長辺の上限（px）。 */
const MAX_IMAGE_SIZE = 4096;

type Loaded = { ok: true; image: DecodedPng } | { ok: false; error: string; hint?: string };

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
      const image = decodePng(readFileSync(absolute));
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

  /** 検証に渡す関数。画像の大きさか、読めない理由を返す。 */
  readonly info = (path: string): ImageInfo | { error: string; hint?: string } => {
    const loaded = this.load(path);
    if (!loaded.ok) return { error: loaded.error, ...(loaded.hint ? { hint: loaded.hint } : {}) };
    return { width: loaded.image.width, height: loaded.image.height };
  };

  /** 読もうとした画像の、絶対パス。読めなかったものも含む。見張るとき（render --watch）に使う。 */
  files(): string[] {
    return [...this.cache.keys()].map((path) => resolve(this.baseDir, path));
  }

  /** 読めた画像を、ブラウザへ渡す形にする。 */
  encoded(): Record<string, EncodedImage> {
    const result: Record<string, EncodedImage> = {};
    for (const [path, loaded] of this.cache) {
      if (!loaded.ok) continue;
      const { width, height, data } = loaded.image;
      result[path] = { width, height, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64") };
    }
    return result;
  }
}
