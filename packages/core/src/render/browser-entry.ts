// ブラウザ用バンドルの入口。CLI がヘッドレス Chromium の空のページに読み込む（SPEC 10.2）。

import type { BrowserApi, BrowserResult } from "../browser-api";
import { compileGraph } from "../graph/compile";
import { registry } from "../nodes/registry";
import { RenderError, Renderer, type SourceImage } from "./renderer";

let renderer: Renderer | null = null;

function guard<T>(run: () => T): BrowserResult<T> {
  try {
    return { ok: true, value: run() };
  } catch (error) {
    if (error instanceof RenderError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: "E_RENDER", message: error instanceof Error ? error.message : String(error) };
  }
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
    return guard(() => {
      const images = new Map<string, SourceImage>();
      for (const [path, image] of Object.entries(options.images ?? {})) {
        images.set(path, { width: image.width, height: image.height, data: fromBase64(image.data) });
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
      renderer?.dispose();
      renderer = new Renderer(document.createElement("canvas"), graph, registry, images);
      return {
        width: graph.canvas.width,
        height: graph.canvas.height,
        frames: graph.canvas.frames,
        hasBack: graph.backSource !== null,
        hasNormal: graph.normalSource !== null,
        renderer: renderer.rendererName,
        floatTargets: renderer.floatTargets,
      };
    });
  },
  renderFrame(frame) {
    return guard(() => {
      if (!renderer) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      return toBase64(renderer.renderFrame(frame));
    });
  },
  renderLayers(frame) {
    return guard(() => {
      if (!renderer) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const layers = renderer.renderLayers(frame);
      return {
        front: toBase64(layers.front),
        back: layers.back ? toBase64(layers.back) : null,
        normal: layers.normal ? toBase64(layers.normal) : null,
      };
    });
  },
  renderNode(frame, nodeId) {
    return guard(() => {
      if (!renderer) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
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
  close() {
    renderer?.dispose();
    renderer = null;
  },
};

(globalThis as typeof globalThis & { __fxgraph: BrowserApi }).__fxgraph = api;
