// サーバーとのやり取り（SPEC 14.1「サーバー」）。画面は、ここを通してだけファイルを読み書きする。
// テストでは、同じ形の偽物に差し替える。

import type {
  ChangeEvent,
  EditorPartsLibraryResponse,
  EditorPresetsResponse,
  EncodedImage,
  EngineExportRequest,
  EngineExportResponse,
  GalleryResponse,
  GraphResponse,
} from "@fxgraph/core";

export type PutResult =
  /** 書けた。 */
  | { kind: "ok"; revision: string }
  /** 元にした内容と、今のファイルが違う（409）。file は今の内容。ファイルがなければ null。 */
  | { kind: "conflict"; file: GraphResponse | null }
  /** サーバーが拒否した（JSON として読めない内容など）。やり直しても通らない。 */
  | { kind: "rejected"; message: string }
  /** サーバーに届かなかった。後でやり直す。 */
  | { kind: "offline"; message: string };

export interface CreateFileRequest {
  name: string;
  source: "current" | "preset";
  preset?: string;
}

export interface ExportFileRequest {
  kind: "gif" | "apng" | "sheet" | "webp";
  width: number;
  height: number;
  fps: number;
  loop: boolean;
  frameDurations?: number[];
  frames?: string[];
  frameWebps?: string[];
}

export interface Transport {
  /** ファイルを読む。ファイルがなければ null。サーバーに届かなければ例外。 */
  get(): Promise<GraphResponse | null>;
  /** 書き戻す。baseRevision は、編集の元にした内容のハッシュ。 */
  put(text: string, baseRevision: string | null): Promise<PutResult>;
  /** 画像の内容を取る。 */
  image(key: string): Promise<EncodedImage>;
  /** 同じフォルダの別の .fx.json ファイルへ切り替える。 */
  switchFile?(file: string): Promise<GraphResponse>;
  /** 同じフォルダにある *.fx.json の一覧（ギャラリー用）。 */
  gallery?(): Promise<GalleryResponse>;
  /** 組み込みプリセット一覧（新規作成・合成用）。 */
  presets?(): Promise<EditorPresetsResponse>;
  /** プリセットまたは同フォルダ内ファイルのグラフ JSON 本文を取得（GUI 合成用）。 */
  presetText?(query: { name?: string; file?: string }): Promise<{ name: string; text: string }>;
  /** 共通部品ライブラリ一覧（GUI から 1 クリック取込用）。 */
  partsLibrary?(): Promise<EditorPartsLibraryResponse>;
  /** 現在のグラフ複製またはプリセットから新規ファイルを作成して切り替える。 */
  createFile?(req: CreateFileRequest): Promise<GraphResponse>;
  /** レンダリング済みフレーム群をサーバーで GIF / APNG / スプライトシート PNG へエンコードする。 */
  exportFile?(req: ExportFileRequest): Promise<Blob>;
  /** ゲームエンジン向けフルパッケージ書き出し（Godot / Unity / TexturePacker / Aseprite + flow + runtime）。 */
  exportEngine?(req: EngineExportRequest): Promise<EngineExportResponse>;
  /** ファイルの変更の通知を受ける。返り値を呼ぶと、止める。 */
  subscribe(onChange: (event: ChangeEvent) => void, onConnection: (connected: boolean) => void): () => void;
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch {
    // 本文が JSON でない。
  }
  return `サーバーが ${response.status} を返しました。`;
}

/** 同じサーバーの `/api/*` を使う。 */
export function httpTransport(): Transport {
  return {
    async get() {
      const response = await fetch("/api/graph", { cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GraphResponse;
    },

    async put(text, baseRevision) {
      let response: Response;
      try {
        response = await fetch("/api/graph", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, baseRevision }),
        });
      } catch (error) {
        return { kind: "offline", message: error instanceof Error ? error.message : String(error) };
      }
      if (response.ok) return { kind: "ok", revision: ((await response.json()) as { revision: string }).revision };
      if (response.status === 409) {
        const body = (await response.json()) as GraphResponse | { error: string };
        return { kind: "conflict", file: "text" in body ? body : null };
      }
      if (response.status >= 500) return { kind: "offline", message: await errorMessage(response) };
      return { kind: "rejected", message: await errorMessage(response) };
    },

    async image(key) {
      const response = await fetch(`/api/image/${key}`);
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EncodedImage;
    },

    async switchFile(file) {
      const response = await fetch("/api/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GraphResponse;
    },

    async gallery() {
      const response = await fetch("/api/gallery", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GalleryResponse;
    },

    async presets() {
      const response = await fetch("/api/presets", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorPresetsResponse;
    },

    async presetText(query) {
      const qs = query.name
        ? `name=${encodeURIComponent(query.name)}`
        : query.file
          ? `file=${encodeURIComponent(query.file)}`
          : "";
      const response = await fetch(`/api/preset-text?${qs}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as { name: string; text: string };
    },

    async partsLibrary() {
      const response = await fetch("/api/parts-library", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorPartsLibraryResponse;
    },

    async createFile(req) {
      const response = await fetch("/api/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GraphResponse;
    },

    async exportFile(req) {
      const response = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return await response.blob();
    },

    async exportEngine(req) {
      const response = await fetch("/api/export-engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EngineExportResponse;
    },

    subscribe(onChange, onConnection) {
      const events = new EventSource("/api/events");
      events.addEventListener("open", () => onConnection(true));
      events.addEventListener("error", () => onConnection(false));
      events.addEventListener("change", (event) => onChange(JSON.parse((event as MessageEvent<string>).data) as ChangeEvent));
      return () => events.close();
    },
  };
}
