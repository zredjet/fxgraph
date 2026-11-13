// サーバーとのやり取り（SPEC 14.1「サーバー」）。画面は、ここを通してだけファイルを読み書きする。
// テストでは、同じ形の偽物に差し替える。

import type { ChangeEvent, EncodedImage, GraphResponse } from "@fxgraph/core";

export type PutResult =
  /** 書けた。 */
  | { kind: "ok"; revision: string }
  /** 元にした中身と、今のファイルが違う（409）。file は今の中身。ファイルがなければ null。 */
  | { kind: "conflict"; file: GraphResponse | null }
  /** サーバーが断った（JSON として読めない中身など）。やり直しても通らない。 */
  | { kind: "rejected"; message: string }
  /** サーバーに届かなかった。後でやり直す。 */
  | { kind: "offline"; message: string };

export interface Transport {
  /** ファイルを読む。ファイルがなければ null。サーバーに届かなければ例外。 */
  get(): Promise<GraphResponse | null>;
  /** 書き戻す。baseRevision は、編集の元にした中身のハッシュ。 */
  put(text: string, baseRevision: string | null): Promise<PutResult>;
  /** 画像の中身を取る。 */
  image(key: string): Promise<EncodedImage>;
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

    subscribe(onChange, onConnection) {
      const events = new EventSource("/api/events");
      events.addEventListener("open", () => onConnection(true));
      events.addEventListener("error", () => onConnection(false));
      events.addEventListener("change", (event) => onChange(JSON.parse((event as MessageEvent<string>).data) as ChangeEvent));
      return () => events.close();
    },
  };
}
