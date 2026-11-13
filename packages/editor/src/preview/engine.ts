// プレビューの描画（SPEC 14.1「プレビューの描画」）。
//
// `render` と同じ core のレンダラを、ブラウザの WebGL2 で動かす。描いた絵は ImageData にして持ち、
// 画面は、それを自分の canvas へ写す。レンダラの canvas そのものは、画面には出さない。
//
// 検証を通らない間は、グラフを差し替えない。直前に描けた絵を出し続ける。

import { registry, type CompiledGraph } from "@fxgraph/core";
import { Renderer, type SourceImage } from "@fxgraph/core/render";

/** サムネイルの長辺（px）。ノードの上に 72px で出す。高精細の画面でも粗く見えないよう、2 倍で描く。 */
const THUMBNAIL_SIZE = 144;

export interface PreviewInfo {
  width: number;
  height: number;
  frames: number;
  fps: number;
  loop: boolean;
}

export class PreviewEngine {
  private readonly canvas = document.createElement("canvas");
  private readonly listeners = new Set<() => void>();
  private renderer: Renderer | null = null;
  private graph: CompiledGraph | null = null;
  private images: ReadonlyMap<string, SourceImage> | null = null;
  private frames: (ImageData | undefined)[] = [];
  private thumbnailFrame = -1;
  private thumbnailImages = new Map<string, ImageData>();
  private currentVersion = 0;
  private currentError: string | null = null;

  /** 描く内容が変わるたびに増える。画面は、これが変わったら描き直す。 */
  getVersion = (): number => this.currentVersion;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** 描けなかった理由。描けていれば null。 */
  get error(): string | null {
    return this.currentError;
  }

  /** 今出している絵の、キャンバスの設定。まだ 1 度も描けていなければ null。 */
  get info(): PreviewInfo | null {
    return this.graph ? { ...this.graph.canvas } : null;
  }

  /** 検証を通ったグラフを渡す。images は、グラフが読み込む画像。 */
  setGraph(graph: CompiledGraph, images: ReadonlyMap<string, SourceImage>): void {
    if (graph === this.graph && images === this.images) return;
    try {
      const sameSize = this.graph !== null && this.graph.canvas.width === graph.canvas.width && this.graph.canvas.height === graph.canvas.height;
      if (this.renderer && sameSize) {
        // シェーダーを使い回す。スライダーを動かしている間も、すぐに描き直せる。
        this.renderer.setGraph(graph, images === this.images ? undefined : images);
      } else {
        this.renderer?.dispose();
        this.renderer = null;
        this.renderer = new Renderer(this.canvas, graph, registry, images);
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
    this.thumbnailFrame = -1;
    this.thumbnailImages = new Map();
    this.currentVersion++;
    for (const listener of this.listeners) listener();
  }

  /** 1 フレームの絵。描けなければ null。 */
  frame(index: number): ImageData | null {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return null;
    const cached = this.frames[index];
    if (cached) return cached;
    try {
      const pixels = this.renderer.renderFrame(index);
      return this.store(index, pixels);
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  /** 1 フレームでの、各ノードの出力の小さい絵。キーはノード ID。 */
  thumbnails(index: number): ReadonlyMap<string, ImageData> {
    if (!this.renderer || !this.graph || index < 0 || index >= this.graph.canvas.frames) return new Map();
    if (this.thumbnailFrame === index) return this.thumbnailImages;
    try {
      const result = this.renderer.renderFrameWithThumbnails(index, THUMBNAIL_SIZE);
      this.store(index, result.pixels);
      const images = new Map<string, ImageData>();
      for (const [id, data] of result.thumbnails) {
        images.set(id, new ImageData(new Uint8ClampedArray(data.buffer as ArrayBuffer), result.thumbnailWidth, result.thumbnailHeight));
      }
      // 出力ノードは描画しない。つないでいるノードの絵を出す。
      for (const output of this.graph.outputs) {
        const source = Object.values(output.inputs).find((id) => id !== null);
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

  private store(index: number, pixels: Uint8Array): ImageData {
    const { width, height } = this.graph!.canvas;
    const image = new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height);
    this.frames[index] = image;
    return image;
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
