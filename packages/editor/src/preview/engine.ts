// プレビューの描画（SPEC 14.1「プレビューの描画」）。
//
// `render` と同じ core のレンダラを、ブラウザの WebGL2 で動かす。描いた絵は ImageData にして持ち、
// 画面は、それを自分の canvas へ描きコピーする。レンダラの canvas そのものは、画面には出さない。
//
// 検証を通らない間は、グラフを差し替えない。直前に描けた絵を出し続ける。

import {
  cellWarnings,
  sliceWarnings,
  frameStats,
  loopSeam,
  registry,
  renderWarnings,
  type CompiledGraph,
  type EncodedImage,
  type FrameStats,
  type RenderWarning,
} from "@fxgraph/core";
import { Renderer, type NodeCacheStats, type NodeProfile, type NodeUvSample, type SourceImage } from "@fxgraph/core/render";

/** サムネイルの長辺（px）。ノードの上に 72px で出す。高精細の画面でも粗く見えないよう、2 倍で描く。 */
const THUMBNAIL_SIZE = 144;
/** nodeFrame / simBuffer の補助 ImageData キャッシュ上限（32 MiB・LRU 解放）。 */
const MAX_AUX_IMAGE_BYTES = 32 * 1024 * 1024;

export interface PreviewInfo {
  width: number;
  height: number;
  frames: number;
  fps: number;
  loop: boolean;
  anchor: readonly [number, number];
  /** 奥の層（output.*.back）がつながっているか。 */
  hasBack: boolean;
  /** 同期発光マップ層（output.*.emissive）がつながっているか。 */
  hasEmissive: boolean;
}

/** 2 層出力（back + front）を合成して統計用の画素配列を作る。 */
function compositeOverRgba(bottom: Uint8Array, top: Uint8Array): Uint8Array {
  const out = new Uint8Array(bottom.length);
  for (let i = 0; i < bottom.length; i += 4) {
    const ta = top[i + 3]! / 255;
    if (ta <= 0) {
      out[i] = bottom[i]!;
      out[i + 1] = bottom[i + 1]!;
      out[i + 2] = bottom[i + 2]!;
      out[i + 3] = bottom[i + 3]!;
      continue;
    }
    if (ta >= 1) {
      out[i] = top[i]!;
      out[i + 1] = top[i + 1]!;
      out[i + 2] = top[i + 2]!;
      out[i + 3] = 255;
      continue;
    }
    const ba = bottom[i + 3]! / 255;
    const oa = ta + ba * (1 - ta);
    if (oa <= 0) continue;
    const inv = 1 / oa;
    out[i] = Math.round((top[i]! * ta + bottom[i]! * ba * (1 - ta)) * inv);
    out[i + 1] = Math.round((top[i + 1]! * ta + bottom[i + 1]! * ba * (1 - ta)) * inv);
    out[i + 2] = Math.round((top[i + 2]! * ta + bottom[i + 2]! * ba * (1 - ta)) * inv);
    out[i + 3] = Math.round(oa * 255);
  }
  return out;
}

export class PreviewEngine {
  private readonly listeners = new Set<() => void>();
  private readonly statsListeners = new Set<() => void>();
  private renderer: Renderer | null = null;
  private graph: CompiledGraph | null = null;
  private images: ReadonlyMap<string, SourceImage> | null = null;
  private frames: (ImageData | undefined)[] = [];
  private backFrames: (ImageData | null | undefined)[] = [];
  private emissiveFrames: (ImageData | null | undefined)[] = [];
  private combinedPixels: (Uint8Array | undefined)[] = [];
  private statsCache: (FrameStats | undefined)[] = [];
  private warningsCache: RenderWarning[] = [];
  /** `${kind}:${nodeId}:${extra}@${frame}` → バイト上限付き LRU 補助画像キャッシュ。 */
  private auxImages = new Map<string, { image: ImageData | null; bytes: number }>();
  private auxImageBytes = 0;
  private thumbnailFrame = -1;
  private thumbnailImages = new Map<string, ImageData>();
  private currentVersion = 0;
  private currentStatsVersion = 0;
  private statsScheduled = false;
  private currentError: string | null = null;

  /** 描く内容が変わるたびに増える。画面は、これが変わったら描き直す。 */
  getVersion = (): number => this.currentVersion;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** 描画統計・警告が更新されるたびに増える。 */
  getStatsVersion = (): number => this.currentStatsVersion;

  subscribeStats = (listener: () => void): (() => void) => {
    this.statsListeners.add(listener);
    return () => this.statsListeners.delete(listener);
  };

  /** 描けなかった理由。描けていれば null。 */
  get error(): string | null {
    return this.currentError;
  }

  /** 今出している絵の、キャンバスの設定。まだ 1 度も描けていなければ null。 */
  get info(): PreviewInfo | null {
    return this.graph
      ? { ...this.graph.canvas, hasBack: this.graph.backSource !== null, hasEmissive: this.graph.emissiveSource !== null }
      : null;
  }

  /** 現在ロード済みのソース画像マップ（バリアントマトリクス等の補助描画用）。 */
  get loadedImages(): ReadonlyMap<string, SourceImage> | null {
    return this.images;
  }

  /** 現在プレビューエンジンに適用されているコンパイル済みグラフ（バリアント・変更前比較を含む）。 */
  get compiledGraph(): CompiledGraph | null {
    return this.graph;
  }

  /** ノード単位差分キャッシュの統計（診断・テスト用）。 */
  get cacheStats(): NodeCacheStats | null {
    return this.renderer ? this.renderer.cacheStats : null;
  }

  private getAuxImage(key: string): { hit: true; image: ImageData | null } | { hit: false } {
    const entry = this.auxImages.get(key);
    if (!entry) return { hit: false };
    this.auxImages.delete(key);
    this.auxImages.set(key, entry);
    return { hit: true, image: entry.image };
  }

  private putAuxImage(key: string, image: ImageData | null): void {
    const bytes = image ? image.data.byteLength : 0;
    const prev = this.auxImages.get(key);
    if (prev) {
      this.auxImageBytes -= prev.bytes;
      this.auxImages.delete(key);
    }
    if (bytes > MAX_AUX_IMAGE_BYTES) return;
    while (this.auxImageBytes + bytes > MAX_AUX_IMAGE_BYTES && this.auxImages.size > 0) {
      const oldestKey = this.auxImages.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.auxImages.get(oldestKey)!;
      this.auxImages.delete(oldestKey);
      this.auxImageBytes -= oldest.bytes;
    }
    this.auxImages.set(key, { image, bytes });
    this.auxImageBytes += bytes;
  }

  /** 検証を通ったグラフを渡す。images は、グラフが読み込む画像。 */
  setGraph(graph: CompiledGraph, images: ReadonlyMap<string, SourceImage>): void {
    if (graph === this.graph && images === this.images && this.renderer && !this.renderer.contextLost) return;
    try {
      if (this.renderer && !this.renderer.contextLost) {
        // シェーダーを使い回す。スライダー操作・キャンバスサイズ変更・ファイル切替でも再コンパイルを避ける。
        this.renderer.setGraph(graph, images === this.images ? undefined : images);
      } else {
        this.renderer?.dispose();
        this.renderer = null;
        // コンテキストロスト後の復旧では同一 canvas を再利用すると失われたコンテキストが返るため新規 canvas を作る。
        this.renderer = new Renderer(document.createElement("canvas"), graph, registry, images);
      }
      this.currentError = null;
    } catch (error) {
      this.renderer?.dispose();
      this.renderer = null;
      this.currentError = error instanceof Error ? error.message : String(error);
    }
    this.graph = graph;
    this.images = images;
    this.frames = [];
    this.backFrames = [];
    this.emissiveFrames = [];
    this.combinedPixels = [];
    this.statsCache = [];
    this.warningsCache = [];
    this.auxImages.clear();
    this.auxImageBytes = 0;
    this.thumbnailFrame = -1;
    this.thumbnailImages = new Map();
    this.currentVersion++;
    this.currentStatsVersion++;
    for (const listener of this.listeners) listener();
    for (const listener of this.statsListeners) listener();
  }

  /** 1 フレームの絵（手前の層）。描けなければ null。 */
  frame(index: number): ImageData | null {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return null;
    const cached = this.frames[index];
    if (cached) return cached;
    try {
      const layers = this.renderer.renderLayers(index);
      return this.store(index, layers.front, layers.back, layers.emissive);
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  /** 指定フレームの各ノード（出力ノードを除く）の WebGL 描画時間とパス数を実測する（プロファイラ用）。 */
  profileFrame(index: number): Record<string, NodeProfile> | null {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return null;
    try {
      return this.renderer.profileFrame(index);
    } catch {
      return null;
    }
  }

  /** 1 フレームの奥の層（output.*.back）。2 層出力でなければ null。 */
  backFrame(index: number): ImageData | null {
    if (!this.renderer || !this.graph || this.graph.backSource === null || index < 0 || index >= this.graph.canvas.frames) return null;
    if (this.backFrames[index] === undefined) this.frame(index);
    return this.backFrames[index] ?? null;
  }

  /** 1 フレームの同期発光マップ層（output.*.emissive）。未接続なら null。 */
  emissiveFrame(index: number): ImageData | null {
    if (!this.renderer || !this.graph || this.graph.emissiveSource === null || index < 0 || index >= this.graph.canvas.frames) return null;
    if (this.emissiveFrames[index] === undefined) {
      try {
        const layers = this.renderer.renderLayers(index);
        this.store(index, layers.front, layers.back, layers.emissive);
      } catch (error) {
        this.fail(error);
        return null;
      }
    }
    return this.emissiveFrames[index] ?? null;
  }

  /** 指定した 1 ノードの出力（ソロプレビュー用）。バイト上限付き LRU でキャッシュして返す。 */
  nodeFrame(nodeId: string, index: number): ImageData | null {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return null;
    const key = `node:${nodeId}@${index}`;
    const cached = this.getAuxImage(key);
    if (cached.hit) return cached.image;
    try {
      const pixels = this.renderer.renderNode(index, nodeId);
      if (!pixels) {
        this.putAuxImage(key, null);
        return null;
      }
      const { width, height } = this.graph.canvas;
      const image = new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height);
      this.putAuxImage(key, image);
      return image;
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  /** `sim.*` ノードの内部バッファ（vel / curr / state 等）を読み出す（エディタデバッグオーバーレイ専用）。 */
  simBuffer(nodeId: string, bufferName: string, index: number): ImageData | null {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return null;
    const key = `sim:${nodeId}:${bufferName}@${index}`;
    const cached = this.getAuxImage(key);
    if (cached.hit) return cached.image;
    try {
      const pixels = this.renderer.renderSimBuffer(index, nodeId, bufferName);
      const { width, height } = this.graph.canvas;
      const image = pixels ? new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height) : null;
      this.putAuxImage(key, image);
      return image;
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  /** 指定フレーム・UV 座標（3×3 近傍）のノード群寄与を 1 回の走査・36 バイト読み出しで高速取得する。 */
  sampleNodesAtUv(index: number, u: number, v: number, nodeIds: readonly string[]): ReadonlyMap<string, NodeUvSample> | null {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return null;
    try {
      return this.renderer.sampleNodesAtUv(index, u, v, nodeIds);
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  /** 描画済みフレームの統計。まだ描かれていなければ null。 */
  frameStat(index: number): FrameStats | null {
    return this.statsCache[index] ?? null;
  }

  /** 全フレームの統計がそろったときの描画警告（W_CLIPPED / W_BLOWN_OUT / W_ENDS_VISIBLE / W_LOOP_SEAM / W_EMPTY）。 */
  warnings(): readonly RenderWarning[] {
    return this.warningsCache;
  }

  /** 1 フレームでの、各ノードの出力の小さい絵。キーはノード ID。 */
  thumbnails(index: number): ReadonlyMap<string, ImageData> {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return new Map();
    if (this.thumbnailFrame === index) return this.thumbnailImages;
    try {
      const result = this.renderer.renderFrameWithThumbnails(index, THUMBNAIL_SIZE);
      this.store(index, result.pixels, result.backPixels);
      const images = new Map<string, ImageData>();
      for (const [id, data] of result.thumbnails) {
        images.set(id, new ImageData(new Uint8ClampedArray(data.buffer as ArrayBuffer), result.thumbnailWidth, result.thumbnailHeight));
      }
      // 出力ノードは描画しない。つないでいるノード（in）の絵を出す。
      for (const output of this.graph.outputs) {
        const source = output.inputs.in ?? null;
        const image = source ? images.get(source) : undefined;
        if (image) images.set(output.id, image);
      }
      this.thumbnailFrame = index;
      this.thumbnailImages = images;
      return images;
    } catch (error) {
      this.fail(error);
      return new Map();
    }
  }

  private store(index: number, pixels: Uint8Array, backPixels: Uint8Array | null, emissivePixels?: Uint8Array | null): ImageData {
    const { width, height, frames: totalFrames, loop } = this.graph!.canvas;
    const image = new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height);
    this.frames[index] = image;
    this.backFrames[index] = backPixels ? new ImageData(new Uint8ClampedArray(backPixels.buffer as ArrayBuffer), width, height) : null;
    if (emissivePixels !== undefined) {
      this.emissiveFrames[index] = emissivePixels ? new ImageData(new Uint8ClampedArray(emissivePixels.buffer as ArrayBuffer), width, height) : null;
    }
    if (this.statsCache[index] === undefined) {
      const combined = backPixels ? compositeOverRgba(backPixels, pixels) : pixels;
      this.combinedPixels[index] = combined;
      this.statsCache[index] = frameStats(index, combined, width, height);
      let ready = true;
      for (let i = 0; i < totalFrames; i++) {
        if (this.statsCache[i] === undefined) {
          ready = false;
          break;
        }
      }
      if (ready) {
        const allStats = Array.from({ length: totalFrames }, (_, i) => this.statsCache[i]!);
        const allPixels = Array.from({ length: totalFrames }, (_, i) => this.combinedPixels[i]!);
        const seam = loop ? loopSeam(allPixels) : null;
        this.warningsCache = [...renderWarnings(allStats, loop, seam), ...this.flipbookWarnings(), ...this.sliceWarnings()];
      }
      this.notifyStats();
    }
    return image;
  }

  /** 描画に使う連番のコマの端切れ（W_CELL_CLIPPED。SPEC 14.7）。シートは描いてあるので、読み出すだけで済む。 */
  private flipbookWarnings(): RenderWarning[] {
    const { graph, renderer } = this;
    if (!graph || !renderer) return [];
    return graph.order.flatMap((id) => {
      const book = graph.flipbooks.get(id);
      const cells = book ? renderer.renderFlipbook(id) : null;
      if (!book || !cells) return [];
      return cellWarnings(id, cells.map((cell, index) => frameStats(index, cell, book.canvas.width, book.canvas.height)));
    });
  }

  /** 描画に使う立体の断面の端切れ（W_SLICE_CLIPPED。SPEC 14.8）。立体を描いたときの結果を使うので、断面を描き直さない。 */
  private sliceWarnings(): RenderWarning[] {
    const { graph, renderer } = this;
    return graph && renderer && graph.volumes.size > 0 ? sliceWarnings(renderer.clippedSlices()) : [];
  }

  private notifyStats(): void {
    if (this.statsScheduled) return;
    this.statsScheduled = true;
    queueMicrotask(() => {
      this.statsScheduled = false;
      this.currentStatsVersion++;
      for (const listener of this.statsListeners) listener();
    });
  }

  /** WebGL リソースを解放する。 */
  dispose(): void {
    this.renderer?.dispose();
    this.renderer = null;
    this.graph = null;
    this.images = null;
    this.frames = [];
    this.backFrames = [];
    this.emissiveFrames = [];
    this.combinedPixels = [];
    this.statsCache = [];
    this.warningsCache = [];
    this.auxImages.clear();
    this.auxImageBytes = 0;
    this.thumbnailImages.clear();
  }

  private fail(error: unknown): void {
    this.currentError = error instanceof Error ? error.message : String(error);
    this.renderer?.dispose();
    this.renderer = null;
    this.currentVersion++;
    queueMicrotask(() => {
      for (const listener of this.listeners) listener();
    });
  }
}

/** base64 を、バイト列にする。 */
export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * サーバーから受け取った EncodedImage を SourceImage へ変換する。
 * 静止/アニメ WebP（webpFrames あり）の場合はブラウザの createImageBitmap で横一列ストリップへ合成する。
 */
export async function decodeEncodedImage(image: EncodedImage): Promise<SourceImage> {
  if (!image.webpFrames || image.webpFrames.length === 0) {
    return {
      width: image.width,
      height: image.height,
      data: decodeBase64(image.data),
      ...(image.frames !== undefined ? { frames: image.frames } : {}),
    };
  }
  const frameW = Math.max(1, Math.round(image.width / Math.max(1, image.frames ?? image.webpFrames.length)));
  const frameH = image.height;
  const count = image.webpFrames.length;
  const strip = document.createElement("canvas");
  strip.width = frameW * count;
  strip.height = frameH;
  const sctx = strip.getContext("2d");
  if (!sctx) throw new Error("Canvas 2D context unavailable for WebP decode.");
  const comp = document.createElement("canvas");
  comp.width = frameW;
  comp.height = frameH;
  const cctx = comp.getContext("2d");
  if (!cctx) throw new Error("Canvas 2D context unavailable for WebP composition.");
  cctx.clearRect(0, 0, frameW, frameH);
  for (let i = 0; i < count; i++) {
    const f = image.webpFrames[i]!;
    const bytes = decodeBase64(f.data);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "image/webp" });
    const bmp = await createImageBitmap(blob);
    if (!f.blend) cctx.clearRect(f.x, f.y, f.width, f.height);
    cctx.drawImage(bmp, f.x, f.y);
    bmp.close();
    sctx.drawImage(comp, i * frameW, 0);
    if (f.dispose) cctx.clearRect(f.x, f.y, f.width, f.height);
  }
  const pixels = sctx.getImageData(0, 0, strip.width, strip.height).data;
  return {
    width: strip.width,
    height: strip.height,
    data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
    frames: count,
  };
}
