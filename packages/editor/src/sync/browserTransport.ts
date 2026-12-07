// 静的 Web プレイグラウンド用のブラウザ完結 Transport（Wave 18）。
// Node サーバーなしで、localStorage・バンドル済みプリセット・File System Access API によるローカル .fx.json 読み書きを提供する。

import {
  parseJson,
  registry,
  validateText,
  type ChangeEvent,
  type EditorPartsLibraryResponse,
  type EditorPresetSummary,
  type GalleryFileEntry,
  type GraphResponse,
  type JsonObject,
} from "@fxgraph/core";
import { decodeBase64 } from "../preview/engine";
import type { CreateFileRequest, ExportFileRequest, Transport } from "./transport";

export interface PlaygroundPresetEntry extends EditorPresetSummary {
  text: string;
}

export interface PlaygroundBundle {
  presets: readonly PlaygroundPresetEntry[];
  partsLibrary?: EditorPartsLibraryResponse;
  defaultFile?: string;
}

const STORAGE_KEY = "fxgraph.playground.files.v1";

function hashRevision(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `pg-${(h >>> 0).toString(16).padStart(8, "0")}-${text.length}`;
}

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function normalizeName(raw: string): string {
  const trimmed = raw.trim().replace(/^.*[\\/]/, "");
  if (!trimmed) return "untitled.fx.json";
  return trimmed.endsWith(".fx.json") ? trimmed : `${trimmed.replace(/\.json$/i, "")}.fx.json`;
}

function loadStoredFiles(storageKey: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!isObject(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveStoredFiles(storageKey: string, files: ReadonlyMap<string, string>): void {
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of files) obj[k] = v;
    localStorage.setItem(storageKey, JSON.stringify(obj));
  } catch {
    // 容量超過・プライベートモードではメモリ内のみで継続
  }
}

/** 複数フレーム RGBA からブラウザ内 Canvas でスプライトシート PNG Blob を生成する。 */
async function buildSheetBlobInBrowser(req: ExportFileRequest): Promise<Blob> {
  if (!req.frames || req.frames.length === 0) {
    throw new Error("フレームデータが空です。");
  }
  const count = req.frames.length;
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const canvas = document.createElement("canvas");
  canvas.width = req.width * cols;
  canvas.height = req.height * rows;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D コンテキストを作成できませんでした。");
  for (let i = 0; i < count; i++) {
    const rgba = decodeBase64(req.frames[i]!);
    const imgData = new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), req.width, req.height);
    const cx = (i % cols) * req.width;
    const cy = Math.floor(i / cols) * req.height;
    ctx.putImageData(imgData, cx, cy);
  }
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG の書き出しに失敗しました。"));
    }, "image/png");
  });
}

export interface BrowserTransportController {
  transport: Transport;
  /** ローカルファイル（File System Access API / file input）を読み込んで現在ファイルとして開く。 */
  openLocalText(name: string, text: string): void;
  /** 現在開いているファイル名と本文を返す（ローカル保存用）。 */
  getCurrent(): { name: string; text: string };
}

export function createBrowserTransport(
  bundle: PlaygroundBundle,
  options: { storageKey?: string } = {},
): BrowserTransportController {
  const storageKey = options.storageKey ?? STORAGE_KEY;
  const files = new Map<string, string>();
  const presetByKey = new Map<string, PlaygroundPresetEntry>();

  for (const preset of bundle.presets) {
    presetByKey.set(`${preset.kind}:${preset.name}`, preset);
    presetByKey.set(preset.name, preset);
    const fileName = normalizeName(preset.name);
    if (!files.has(fileName)) files.set(fileName, preset.text);
  }

  // localStorage に保存済みのユーザー編集・新規ファイルで上書き復元
  for (const [k, v] of Object.entries(loadStoredFiles(storageKey))) {
    files.set(normalizeName(k), v);
  }

  if (files.size === 0) {
    files.set(
      "demo.fx.json",
      JSON.stringify(
        {
          version: 1,
          description: "Web Playground デモ",
          canvas: { size: [128, 128], frames: 16, fps: 24, loop: true },
          params: { color: { type: "color", value: "#ff8833", label: "主色" } },
          nodes: {
            orb: { type: "shape.circle", radius: { from: 0.12, to: 0.28, ease: "inOutSine" }, color: "$color" },
            glow: { type: "filter.glow", in: "orb", radiusPx: 14, intensity: 1.4 },
            sheet: { type: "output.spritesheet", in: "glow" },
          },
        },
        null,
        2,
      ) + "\n",
    );
  }

  const defaultName =
    bundle.defaultFile && files.has(normalizeName(bundle.defaultFile))
      ? normalizeName(bundle.defaultFile)
      : files.keys().next().value!;
  let activeName = defaultName;
  const listeners = new Set<(event: ChangeEvent) => void>();

  const sortedFiles = (): string[] => [...files.keys()].sort((a, b) => a.localeCompare(b));

  const buildResponse = (name: string): GraphResponse => {
    const text = files.get(name) ?? "";
    return {
      name,
      path: `playground/${name}`,
      text,
      revision: hashRevision(text),
      images: {},
      files: sortedFiles(),
    };
  };

  const emitChange = (name: string): void => {
    const text = files.get(name) ?? "";
    const ev: ChangeEvent = { revision: hashRevision(text), imagesRevision: "pg-0", file: name };
    for (const listener of listeners) listener(ev);
  };

  const transport: Transport = {
    async get() {
      return buildResponse(activeName);
    },

    async put(text, _baseRevision) {
      files.set(activeName, text);
      saveStoredFiles(storageKey, files);
      return { kind: "ok", revision: hashRevision(text) };
    },

    async image(key) {
      throw new Error(`Web Playground では外部画像 "${key}" は未対応です。`);
    },

    async switchFile(file) {
      const normalized = normalizeName(file);
      if (!files.has(normalized)) throw new Error(`ファイル "${file}" が見つかりません。`);
      activeName = normalized;
      return buildResponse(activeName);
    },

    async gallery() {
      const entries: GalleryFileEntry[] = sortedFiles().map((name) => {
        const text = files.get(name) ?? "";
        const parsed = parseJson(text);
        const obj = isObject(parsed.value) ? parsed.value : null;
        const canvas = obj && isObject(obj.canvas) ? obj.canvas : null;
        const size = canvas && Array.isArray(canvas.size) ? canvas.size : [];
        const validated = validateText(text, registry);
        const errors = validated.issues.filter((i) => i.severity === "error").length;
        const warnings = validated.issues.length - errors;
        const nodeCount = obj && isObject(obj.nodes) ? Object.keys(obj.nodes).length : 0;
        return {
          name,
          description: obj && typeof obj.description === "string" ? obj.description : "",
          width: typeof size[0] === "number" ? size[0] : 0,
          height: typeof size[1] === "number" ? size[1] : 0,
          frames: canvas && typeof canvas.frames === "number" ? canvas.frames : 0,
          fps: canvas && typeof canvas.fps === "number" ? canvas.fps : 0,
          loop: canvas?.loop === true,
          nodeCount,
          errors,
          warnings,
          text,
          images: {},
        };
      });
      return { files: entries };
    },

    async presets() {
      return {
        presets: bundle.presets.map(({ kind, name, description }) => ({ kind, name, description })),
      };
    },

    async presetText(query) {
      if (query.file) {
        const name = normalizeName(query.file);
        const text = files.get(name);
        if (text === undefined) throw new Error(`ファイル "${query.file}" が見つかりません。`);
        return { name, text };
      }
      if (query.name) {
        const found = presetByKey.get(query.name);
        if (!found) throw new Error(`プリセット "${query.name}" が見つかりません。`);
        return { name: found.name, text: found.text };
      }
      throw new Error("name または file を指定してください。");
    },

    async partsLibrary() {
      return bundle.partsLibrary ?? { parts: [] };
    },

    async createFile(req: CreateFileRequest) {
      const nextName = normalizeName(req.name);
      if (files.has(nextName)) throw new Error(`ファイル "${nextName}" はすでに存在します。`);
      let text: string;
      if (req.source === "preset" && req.preset) {
        const found = presetByKey.get(req.preset);
        if (!found) throw new Error(`プリセット "${req.preset}" が見つかりません。`);
        text = found.text;
      } else {
        text = files.get(activeName) ?? "";
      }
      files.set(nextName, text);
      activeName = nextName;
      saveStoredFiles(storageKey, files);
      return buildResponse(activeName);
    },

    async exportFile(req: ExportFileRequest) {
      if (req.kind === "sheet") {
        return await buildSheetBlobInBrowser(req);
      }
      throw new Error(
        `静的 Web プレイグラウンドでは PNG / スプライトシート書き出しに対応しています。${req.kind.toUpperCase()} は .fx.json を保存して CLI（fxgraph render）で書き出してください。`,
      );
    },

    subscribe(onChange, onConnection) {
      listeners.add(onChange);
      onConnection(true);
      return () => {
        listeners.delete(onChange);
      };
    },
  };

  return {
    transport,
    openLocalText(name: string, text: string): void {
      const normalized = normalizeName(name);
      files.set(normalized, text);
      activeName = normalized;
      saveStoredFiles(storageKey, files);
      emitChange(normalized);
    },
    getCurrent(): { name: string; text: string } {
      return { name: activeName, text: files.get(activeName) ?? "" };
    },
  };
}
