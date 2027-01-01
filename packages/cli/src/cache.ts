// 決定的フレーム描画キャッシュ（Wave 11: `fxgraph build`）。
// 設計の柱 3（完全決定性）を活かし、グラフ内容・参照画像・レンダラバンドルのハッシュが一致する限り
// Chromium を起動せずに過去の描画結果（front / back / normal フレーム群）をミリ秒単位で復元する。

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import type { EncodedImage, JsonValue, RenderWarning } from "@fxgraph/core";

const CACHE_FORMAT_VERSION = 1;
const MAGIC = Buffer.from("FXC1", "ascii");

let cachedBundleHash: string | null = null;

/** レンダラバンドル（renderer.js）の内容ハッシュ。ツール更新時に自動でキャッシュを無効化する。 */
function rendererBundleHash(): string {
  if (cachedBundleHash !== null) return cachedBundleHash;
  const candidates = [new URL("./renderer.js", import.meta.url), new URL("../dist/renderer.js", import.meta.url)];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate);
    if (existsSync(path)) {
      cachedBundleHash = createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);
      return cachedBundleHash;
    }
  }
  cachedBundleHash = "dev";
  return cachedBundleHash;
}

export interface CachedFrames {
  width: number;
  height: number;
  front: Uint8Array[];
  back: Uint8Array[] | null;
  normal: Uint8Array[] | null;
  emissive?: Uint8Array[] | null;
  /** 連番のコマからの警告（SPEC 14.7）。フレームの絵からは計算し直せないので、一緒に保存する。 */
  cellWarnings?: RenderWarning[];
}

/** グラフと参照画像・オプションから決定的なキャッシュキー（32 文字 hex）を算出する。 */
export function computeRenderCacheKey(
  graphJson: JsonValue,
  images: Readonly<Record<string, EncodedImage>>,
  disabledNodes: readonly string[] = [],
): string {
  const h = createHash("sha256");
  h.update(`v${CACHE_FORMAT_VERSION}\0`);
  h.update(rendererBundleHash()).update("\0");
  h.update(JSON.stringify(graphJson)).update("\0");
  const sortedImages = Object.keys(images).sort();
  for (const key of sortedImages) {
    const img = images[key]!;
    h.update(key).update("\0").update(String(img.width)).update("x").update(String(img.height)).update("\0").update(img.data).update("\0");
  }
  if (disabledNodes.length > 0) {
    h.update([...disabledNodes].sort().join(",")).update("\0");
  }
  return h.digest("hex").slice(0, 32);
}

/** キャッシュからフレーム群を読み込む。未ヒットや破損時は null。 */
export function readRenderCache(cacheDir: string, key: string): CachedFrames | null {
  const path = join(cacheDir, `${key}.fxcache`);
  if (!existsSync(path)) return null;
  try {
    const compressed = readFileSync(path);
    const raw = inflateSync(compressed);
    if (raw.length < 8 || !raw.subarray(0, 4).equals(MAGIC)) return null;
    const headerLen = raw.readUInt32BE(4);
    if (8 + headerLen > raw.length) return null;
    const header = JSON.parse(raw.subarray(8, 8 + headerLen).toString("utf8")) as {
      v: number;
      width: number;
      height: number;
      frames: number;
      hasBack: boolean;
      hasNormal: boolean;
      hasEmissive?: boolean;
      cellWarnings?: RenderWarning[];
    };
    if (header.v !== CACHE_FORMAT_VERSION) return null;
    const frameBytes = header.width * header.height * 4;
    const layers = 1 + (header.hasBack ? 1 : 0) + (header.hasNormal ? 1 : 0) + (header.hasEmissive ? 1 : 0);
    const expected = 8 + headerLen + frameBytes * header.frames * layers;
    if (raw.length !== expected) return null;

    let cursor = 8 + headerLen;
    const readLayer = (): Uint8Array[] => {
      const list: Uint8Array[] = [];
      for (let i = 0; i < header.frames; i++) {
        const slice = new Uint8Array(frameBytes);
        slice.set(raw.subarray(cursor, cursor + frameBytes));
        list.push(slice);
        cursor += frameBytes;
      }
      return list;
    };
    const front = readLayer();
    const back = header.hasBack ? readLayer() : null;
    const normal = header.hasNormal ? readLayer() : null;
    const emissive = header.hasEmissive ? readLayer() : null;
    return { width: header.width, height: header.height, front, back, normal, emissive, cellWarnings: header.cellWarnings ?? [] };
  } catch {
    return null;
  }
}

/** 描画済みフレーム群をキャッシュへ書き出す。 */
export function writeRenderCache(cacheDir: string, key: string, data: CachedFrames): void {
  mkdirSync(cacheDir, { recursive: true });
  const headerBuf = Buffer.from(
    JSON.stringify({
      v: CACHE_FORMAT_VERSION,
      width: data.width,
      height: data.height,
      frames: data.front.length,
      hasBack: data.back !== null,
      hasNormal: data.normal !== null,
      hasEmissive: data.emissive !== undefined && data.emissive !== null,
      ...(data.cellWarnings && data.cellWarnings.length > 0 ? { cellWarnings: data.cellWarnings } : {}),
    }),
    "utf8",
  );
  const head = Buffer.alloc(8);
  MAGIC.copy(head, 0);
  head.writeUInt32BE(headerBuf.length, 4);
  const chunks: Buffer[] = [head, headerBuf];
  for (const frame of data.front) chunks.push(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  if (data.back) for (const frame of data.back) chunks.push(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  if (data.normal) for (const frame of data.normal) chunks.push(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  if (data.emissive) for (const frame of data.emissive) chunks.push(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  const compressed = deflateSync(Buffer.concat(chunks), { level: 6 });
  writeFileSync(join(cacheDir, `${key}.fxcache`), compressed);
}

/** キャッシュフォルダを空にする（`--clean-cache`）。 */
export function clearRenderCache(cacheDir: string): void {
  rmSync(cacheDir, { recursive: true, force: true });
}

/**
 * 切り出したフレーム領域の内容ハッシュ（SHA-256）を作る（`--dedupe` / `output.spritesheet.dedupe` 用）。
 * 同一内容（サイズ・全画素が一致）なら同じキーを返す。
 */
export function frameSliceHash(
  rgba: Uint8Array,
  srcWidth: number,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  normalRgba?: Uint8Array | null,
  emissiveRgba?: Uint8Array | null,
): string {
  const h = createHash("sha256");
  h.update(`${srcW}x${srcH}\0`);
  for (let y = 0; y < srcH; y++) {
    const start = ((srcY + y) * srcWidth + srcX) * 4;
    h.update(rgba.subarray(start, start + srcW * 4));
  }
  if (normalRgba) {
    h.update("\0N\0");
    for (let y = 0; y < srcH; y++) {
      const start = ((srcY + y) * srcWidth + srcX) * 4;
      h.update(normalRgba.subarray(start, start + srcW * 4));
    }
  }
  if (emissiveRgba) {
    h.update("\0E\0");
    for (let y = 0; y < srcH; y++) {
      const start = ((srcY + y) * srcWidth + srcX) * 4;
      h.update(emissiveRgba.subarray(start, start + srcW * 4));
    }
  }
  return h.digest("hex");
}
