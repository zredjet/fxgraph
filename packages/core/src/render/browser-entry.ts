// ブラウザ用バンドルの入口。CLI がヘッドレス Chromium の空のページに読み込む（SPEC 10.2）。

import type { BrowserApi, BrowserResult, EncodedImage } from "../browser-api";
import { compileGraph } from "../graph/compile";
import { registry } from "../nodes/registry";
import { RenderError, Renderer, type SourceImage } from "./renderer";

let renderer: Renderer | null = null;
let currentMeta: { width: number; height: number; frames: number; hasBack: boolean; hasNormal: boolean; hasFlow: boolean; hasEmissive: boolean } | null = null;
/** 非同期 open（WebP デコード等）の完了前に reset/別 open が走った場合に古い完了結果を破棄するための世代番号。 */
let openGen = 0;

function guard<T>(run: () => T): BrowserResult<T> {
  try {
    return { ok: true, value: run() };
  } catch (error) {
    if (error instanceof RenderError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: "E_RENDER", message: error instanceof Error ? error.message : String(error) };
  }
}

async function guardAsync<T>(run: () => Promise<T>): Promise<BrowserResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof RenderError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: "E_RENDER", message: error instanceof Error ? error.message : String(error) };
  }
}

async function decodeEncodedImage(image: EncodedImage): Promise<SourceImage> {
  if (!image.webpFrames || image.webpFrames.length === 0) {
    return {
      width: image.width,
      height: image.height,
      data: fromBase64(image.data),
      ...(image.frames !== undefined && image.frames > 1 ? { frames: image.frames } : {}),
    };
  }
  const frameCount = image.frames ?? image.webpFrames.length;
  const frameW = Math.max(1, Math.round(image.width / frameCount));
  const frameH = image.height;
  const work = document.createElement("canvas");
  work.width = frameW;
  work.height = frameH;
  const wctx = work.getContext("2d", { willReadFrequently: true });
  if (!wctx) throw new RenderError("E_RENDER", "WebP デコード用の 2D コンテキストを作れませんでした。");

  const strip = new Uint8Array(image.width * image.height * 4);
  for (let i = 0; i < image.webpFrames.length; i++) {
    const f = image.webpFrames[i]!;
    const bytes = fromBase64(f.data);
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const bmp = await createImageBitmap(new Blob([copy], { type: "image/webp" }));
    if (!f.blend) wctx.clearRect(f.x, f.y, f.width, f.height);
    wctx.drawImage(bmp, f.x, f.y, f.width, f.height);
    bmp.close();
    const imgData = wctx.getImageData(0, 0, frameW, frameH).data;
    for (let y = 0; y < frameH; y++) {
      const srcOff = y * frameW * 4;
      const dstOff = (y * image.width + i * frameW) * 4;
      strip.set(imgData.subarray(srcOff, srcOff + frameW * 4), dstOff);
    }
    if (f.dispose) wctx.clearRect(f.x, f.y, f.width, f.height);
  }
  return {
    width: image.width,
    height: image.height,
    data: strip,
    ...(frameCount > 1 ? { frames: frameCount } : {}),
  };
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const api: BrowserApi = {
  open(json, options = {}) {
    const myGen = ++openGen;
    currentMeta = null;
    const entries = Object.entries(options.images ?? {});
    const hasWebp = entries.some(([, img]) => img.webpFrames && img.webpFrames.length > 0);
    const finish = (images: Map<string, SourceImage>) => {
      if (myGen !== openGen) {
        throw new RenderError("E_RENDER", "描画ワーカーがリセットされたため、古いグラフの読み込みを中断しました。");
      }
      // Node 側で検証済みだが、同じ検証をここでも通して CompiledGraph を作る。規則を 2 か所に持たないため。
      // 画像はここでは読めないので、Node 側が読んで渡したものだけを使う。
      const { graph, issues } = compileGraph(json, registry, {
        ...(options.node !== undefined ? { target: options.node } : {}),
        ...(options.disabledNodes && options.disabledNodes.length > 0 ? { disabledNodes: new Set(options.disabledNodes) } : {}),
        image: (path) => images.get(path) ?? { error: `画像 "${path}" が、レンダラに渡されていません。` },
      });
      if (!graph) {
        const first = issues.find((issue) => issue.severity === "error");
        throw new RenderError("E_RENDER", `検証を通っていないグラフは描画できません。${first ? `${first.code} ${first.path}: ${first.message}` : ""}`);
      }
      currentMeta = null;
      if (renderer && !renderer.contextLost) {
        try {
          renderer.setGraph(graph, images);
        } catch (error) {
          renderer.dispose();
          renderer = null;
          throw error;
        }
      } else {
        renderer?.dispose();
        renderer = null;
        renderer = new Renderer(document.createElement("canvas"), graph, registry, images);
      }
      currentMeta = {
        width: graph.canvas.width,
        height: graph.canvas.height,
        frames: graph.canvas.frames,
        hasBack: graph.backSource !== null,
        hasNormal: graph.normalSource !== null,
        hasFlow: graph.flowSource !== null,
        hasEmissive: graph.emissiveSource !== null,
      };
      return {
        ...currentMeta,
        renderer: renderer.rendererName,
        floatTargets: renderer.floatTargets,
      };
    };

    if (!hasWebp) {
      return guard(() => {
        const images = new Map<string, SourceImage>();
        for (const [path, image] of entries) {
          images.set(path, {
            width: image.width,
            height: image.height,
            data: fromBase64(image.data),
            ...(image.frames !== undefined && image.frames > 1 ? { frames: image.frames } : {}),
          });
        }
        return finish(images);
      });
    }

    return guardAsync(async () => {
      const images = new Map<string, SourceImage>();
      for (const [path, image] of entries) {
        images.set(path, await decodeEncodedImage(image));
      }
      return finish(images);
    });
  },
  renderFrame(frame) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      return toBase64(renderer.renderFrame(frame));
    });
  },
  renderLayers(frame) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const layers = renderer.renderLayers(frame);
      return {
        front: toBase64(layers.front),
        back: layers.back ? toBase64(layers.back) : null,
        normal: layers.normal ? toBase64(layers.normal) : null,
        flow: layers.flow ? toBase64(layers.flow) : null,
        emissive: layers.emissive ? toBase64(layers.emissive) : null,
      };
    });
  },
  renderAllLayers(options = {}) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const { width, height, frames, hasBack, hasNormal, hasFlow, hasEmissive } = currentMeta;
      const startFrame = options.startFrame ?? 0;
      const endFrame = options.endFrame ?? frames;
      if (!Number.isInteger(startFrame) || !Number.isInteger(endFrame) || startFrame < 0 || endFrame > frames || startFrame >= endFrame) {
        throw new RenderError("E_RENDER", `フレーム範囲（${startFrame}..${endFrame}）が不正です（全 ${frames} フレーム）。`);
      }
      const want = options.layers ? new Set(options.layers) : null;
      const wantBack = hasBack && (want === null || want.has("back"));
      const wantNormal = hasNormal && (want === null || want.has("normal"));
      const wantFlow = hasFlow && (want === null || want.has("flow"));
      const wantEmissive = hasEmissive && (want === null || want.has("emissive"));
      const count = endFrame - startFrame;
      const stride = width * height * 4;
      const frontAll = new Uint8Array(stride * count);
      const backAll = wantBack ? new Uint8Array(stride * count) : null;
      const normalAll = wantNormal ? new Uint8Array(stride * count) : null;
      const flowAll = wantFlow ? new Uint8Array(stride * count) : null;
      const emissiveAll = wantEmissive ? new Uint8Array(stride * count) : null;
      for (let i = 0; i < count; i++) {
        const f = startFrame + i;
        const layers = renderer.renderLayers(f);
        frontAll.set(layers.front, i * stride);
        if (backAll) {
          if (!layers.back) throw new RenderError("E_RENDER", `フレーム ${f} の奥の層（back）を取得できませんでした。`);
          backAll.set(layers.back, i * stride);
        }
        if (normalAll) {
          if (!layers.normal) throw new RenderError("E_RENDER", `フレーム ${f} の法線マップ層（normal）を取得できませんでした。`);
          normalAll.set(layers.normal, i * stride);
        }
        if (flowAll) {
          if (!layers.flow) throw new RenderError("E_RENDER", `フレーム ${f} のフロー層（flow）を取得できませんでした。`);
          flowAll.set(layers.flow, i * stride);
        }
        if (emissiveAll) {
          if (!layers.emissive) throw new RenderError("E_RENDER", `フレーム ${f} の発光マップ層（emissive）を取得できませんでした。`);
          emissiveAll.set(layers.emissive, i * stride);
        }
      }
      return {
        front: toBase64(frontAll),
        back: backAll ? toBase64(backAll) : null,
        normal: normalAll ? toBase64(normalAll) : null,
        flow: flowAll ? toBase64(flowAll) : null,
        emissive: emissiveAll ? toBase64(emissiveAll) : null,
      };
    });
  },
  renderNode(frame, nodeId) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const pixels = renderer.renderNode(frame, nodeId);
      return pixels ? toBase64(pixels) : null;
    });
  },
  encodeWebp(rgbaBase64, width, height, quality = 0.95) {
    return guard(() => {
      const rgba = fromBase64(rgbaBase64);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new RenderError("E_RENDER", "WebP エンコード用の 2D コンテキストを作れませんでした。");
      const copy = new Uint8ClampedArray(rgba.length);
      copy.set(rgba);
      ctx.putImageData(new ImageData(copy, width, height), 0, 0);
      const url = canvas.toDataURL("image/webp", quality);
      if (!url.startsWith("data:image/webp;base64,")) {
        throw new RenderError("E_RENDER", "この環境では WebP エンコードに対応していません。");
      }
      return url.slice("data:image/webp;base64,".length);
    });
  },
  reset() {
    openGen++;
    currentMeta = null;
    if (renderer) {
      if (renderer.contextLost) {
        renderer.dispose();
        renderer = null;
      } else {
        renderer.releaseGraphResources();
      }
    }
  },
  close() {
    openGen++;
    currentMeta = null;
    renderer?.dispose();
    renderer = null;
  },
};

(globalThis as typeof globalThis & { __fxgraph: BrowserApi }).__fxgraph = api;
