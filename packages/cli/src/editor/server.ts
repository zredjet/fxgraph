// `fxgraph editor` のローカルサーバー（SPEC 14.1）。
//
// 役目は 3 つだけ。グラフファイルを読んで渡す、書き戻す、外部で変わったら知らせる。
// グラフの状態はファイルにしかない（設計の柱 1）。サーバーが覚えているのは、最後に読んだ中身とそのハッシュだけ。
//
// 127.0.0.1 でだけ待ち受ける。ほかのサイトのページからファイルを書き換えられないように、
// Host と Origin を確かめる（DNS リバインディングと、別サイトからのリクエストへの対策）。

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileGraph, parseJson, registry, type ChangeEvent, type EncodedImage, type GraphResponse, type ImageEntry } from "@fxgraph/core";
import { ImageStore } from "../images";
import { EDITOR_HTML } from "./page";

/** グラフファイルの大きさの上限（バイト）。 */
const MAX_GRAPH_BYTES = 4 * 1024 * 1024;
/** ファイルの変更を見に行く間隔（ミリ秒）。fs.watch が知らせてこない環境のための保険。 */
const POLL_MS = 1000;
/** 変更の通知をまとめる時間（ミリ秒）。エディタの保存は、短い間に何度か通知が来る。 */
const DEBOUNCE_MS = 40;

// 画面とやり取りする形は、core に置いてある（画面の側も同じ型を見る）。
export type { ChangeEvent, GraphResponse, ImageEntry };

interface Snapshot {
  text: string;
  revision: string;
  images: Record<string, ImageEntry>;
  imagesRevision: string;
  imageData: Map<string, EncodedImage>;
  /** 見張るファイル（グラフと画像）の絶対パスと、読んだときの更新時刻。 */
  watched: Map<string, number>;
}

export interface EditorServerOptions {
  /** グラフファイル。 */
  file: string;
  /** 待ち受けるポート。0 なら空いているポート。 */
  port: number;
  /** 画面のバンドル（editor.js と editor.css）のあるフォルダ。省略すると、CLI のバンドルの隣を探す。 */
  bundleDir?: string;
}

export interface EditorServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

function hash(...parts: string[]): string {
  const h = createHash("sha256");
  for (const part of parts) h.update(part).update("\0");
  return h.digest("hex").slice(0, 16);
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** 画面のバンドルのあるフォルダ。ビルド後は dist/fxgraph.js の隣。テストでソースから読み込んだときは dist。 */
function findBundleDir(): string | null {
  for (const relative of ["./", "../dist/", "../../dist/"]) {
    const dir = fileURLToPath(new URL(relative, import.meta.url));
    if (existsSync(join(dir, "editor.js"))) return dir;
  }
  return null;
}

/** 画面のバンドルとして渡すファイル。これと、書体のファイルのほかは渡さない。 */
const BUNDLE_FILES: Record<string, string> = { "/editor.js": "text/javascript", "/editor.css": "text/css", "/IBMPlex-LICENSE.txt": "text/plain" };
/** 書体のファイル（IBM Plex。SPEC 14.1）。名前がこの形のものだけを渡す。 */
const FONT_FILE = /^\/IBMPlex[A-Za-z]+-[A-Za-z]+\.woff2$/;

/** ファイルを読む。なければ null。 */
function load(file: string): Snapshot | null {
  let text: string;
  try {
    if (statSync(file).size > MAX_GRAPH_BYTES) return null;
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const watched = new Map([[file, mtime(file)]]);
  const images: Record<string, ImageEntry> = {};
  const imageData = new Map<string, EncodedImage>();

  // グラフが読み込む画像を集める。検証と同じ手順で、どのパスが使われているかを調べる。
  const parsed = parseJson(text);
  if (parsed.value !== undefined) {
    const store = new ImageStore(file);
    const paths = new Set<string>();
    compileGraph(parsed.value, registry, {
      image: (path) => {
        paths.add(path);
        return store.info(path);
      },
    });
    const encoded = store.encoded();
    for (const path of paths) {
      const absolute = resolve(dirname(file), path);
      watched.set(absolute, mtime(absolute));
      const image = encoded[path];
      if (image) {
        const key = hash(String(image.width), String(image.height), image.data);
        images[path] = { key, width: image.width, height: image.height };
        imageData.set(key, image);
      } else {
        const info = store.info(path);
        images[path] = "error" in info ? info : { error: `画像 "${path}" を読めません。` };
      }
    }
  }
  const imagesRevision = hash(
    ...Object.entries(images)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, entry]) => `${path}=${"key" in entry ? entry.key : entry.error}`),
  );
  return { text, revision: hash(text), images, imagesRevision, imageData, watched };
}

/** 途中で切れた中身を残さないように、別名で書いてから置き換える。 */
function writeAtomic(file: string, text: string): void {
  const temporary = join(dirname(file), `.${basename(file)}.${randomBytes(4).toString("hex")}.tmp`);
  let mode: number | undefined;
  try {
    mode = statSync(file).mode;
  } catch {
    mode = undefined;
  }
  try {
    writeFileSync(temporary, text, mode === undefined ? {} : { mode });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function readBody(request: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) over = true;
      else chunks.push(chunk);
    });
    request.on("end", () => done(over ? null : Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => done(null));
  });
}

/** サーバーを起動する。ポートが使われていれば、例外（code が EADDRINUSE）。 */
export async function startEditorServer(options: EditorServerOptions): Promise<EditorServer> {
  const file = resolve(options.file);
  const bundleDir = options.bundleDir ?? findBundleDir();
  let snapshot = load(file);
  const clients = new Set<ServerResponse>();
  let port = options.port;

  const changeEvent = (): ChangeEvent => ({ revision: snapshot?.revision ?? null, imagesRevision: snapshot?.imagesRevision ?? "" });
  const send = (client: ServerResponse): void => {
    client.write(`event: change\ndata: ${JSON.stringify(changeEvent())}\n\n`);
  };

  /** ファイルを読み直す。中身が変わっていれば、つないでいるページに知らせる。 */
  const refresh = (): void => {
    const before = changeEvent();
    snapshot = load(file);
    const after = changeEvent();
    if (before.revision !== after.revision || before.imagesRevision !== after.imagesRevision) {
      for (const client of clients) send(client);
    }
  };

  let debounce: NodeJS.Timeout | undefined;
  const schedule = (): void => {
    clearTimeout(debounce);
    debounce = setTimeout(refresh, DEBOUNCE_MS);
  };
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(dirname(file), (_event, name) => {
      if (name === null || name === basename(file)) schedule();
    });
    watcher.on("error", () => undefined);
  } catch {
    watcher = undefined;
  }
  const poll = setInterval(() => {
    const watched = snapshot?.watched ?? new Map([[file, 0]]);
    for (const [path, time] of watched) {
      if (mtime(path) !== time) {
        schedule();
        return;
      }
    }
  }, POLL_MS);

  const json = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    response.end(JSON.stringify(body));
  };
  const text = (response: ServerResponse, status: number, type: string, body: string): void => {
    response.writeHead(status, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      // ページが読み込めるのは、このサーバーのものだけ。外部の URL は読み込ませない。
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    });
    response.end(body);
  };

  const graphResponse = (current: Snapshot): GraphResponse => ({
    name: basename(file),
    path: file,
    text: current.text,
    revision: current.revision,
    images: current.images,
  });

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
    if (!origins.some((origin) => origin === `http://${request.headers.host}`)) {
      return json(response, 403, { error: "このサーバーは、127.0.0.1 か localhost の名前でだけ使えます。" });
    }
    const url = new URL(request.url ?? "/", origins[0]);
    const method = request.method ?? "GET";

    if (method === "GET" && url.pathname === "/") return text(response, 200, "text/html", EDITOR_HTML);
    const bundleType = method === "GET" ? BUNDLE_FILES[url.pathname] : undefined;
    if (bundleType !== undefined) {
      const path = bundleDir === null ? null : join(bundleDir, url.pathname.slice(1));
      if (path === null || !existsSync(path)) return json(response, 404, { error: "画面のバンドルがありません。`pnpm build` を実行してください。" });
      return text(response, 200, bundleType, readFileSync(path, "utf8"));
    }

    if (method === "GET" && FONT_FILE.test(url.pathname)) {
      const path = bundleDir === null ? null : join(bundleDir, url.pathname.slice(1));
      if (path === null || !existsSync(path)) return json(response, 404, { error: "書体のファイルがありません。`pnpm build` を実行してください。" });
      response.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(readFileSync(path));
      return;
    }

    if (method === "GET" && url.pathname === "/api/graph") {
      if (!snapshot) return json(response, 404, { error: `${basename(file)} がありません。`, path: file });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "GET" && url.pathname.startsWith("/api/image/")) {
      const image = snapshot?.imageData.get(url.pathname.slice("/api/image/".length));
      return image ? json(response, 200, image) : json(response, 404, { error: "その画像は、今のグラフでは使われていません。" });
    }

    if (method === "GET" && url.pathname === "/api/events") {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
      clients.add(response);
      send(response);
      request.on("close", () => clients.delete(response));
      return;
    }

    if (method === "PUT" && url.pathname === "/api/graph") {
      // ブラウザは、別のサイトからのリクエストに Origin を付ける。自分のページ以外からの書き込みは断る。
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) return json(response, 403, { error: "このページからは書き込めません。" });
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, MAX_GRAPH_BYTES * 2);
      let payload: { text?: unknown; baseRevision?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { text?: unknown; baseRevision?: unknown });
      } catch {
        payload = null;
      }
      if (payload === null || typeof payload.text !== "string" || !(typeof payload.baseRevision === "string" || payload.baseRevision === null)) {
        return json(response, 400, { error: "本文は { text, baseRevision } の形にしてください。" });
      }
      if (Buffer.byteLength(payload.text) > MAX_GRAPH_BYTES) return json(response, 413, { error: "グラフファイルが大きすぎます。" });
      // 壊れた中身でファイルを上書きしない。検証エラーのあるグラフは書ける（編集の途中の状態）。
      if (parseJson(payload.text).value === undefined) return json(response, 422, { error: "JSON として読めない中身は書き込めません。" });

      // 送り元が見ていた中身と、今のファイルが違えば、書かずに今の中身を返す（外部の変更を上書きしない）。
      refresh();
      if ((snapshot?.revision ?? null) !== payload.baseRevision) {
        return json(response, 409, snapshot ? graphResponse(snapshot) : { error: `${basename(file)} がありません。`, path: file });
      }
      try {
        writeAtomic(file, payload.text);
      } catch (error) {
        return json(response, 500, { error: `書き込めませんでした。${error instanceof Error ? error.message : String(error)}` });
      }
      refresh();
      return json(response, 200, { revision: snapshot?.revision ?? null });
    }

    return json(response, 404, { error: "その場所には何もありません。" });
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) json(response, 500, { error: error instanceof Error ? error.message : String(error) });
      else response.end();
    });
  });

  /** ファイルの見張りを止める。止めないと、プロセスが終わらない。 */
  const stopWatching = (): void => {
    clearInterval(poll);
    clearTimeout(debounce);
    watcher?.close();
  };

  try {
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(options.port, "127.0.0.1", () => {
        server.off("error", fail);
        done();
      });
    });
  } catch (error) {
    // ポートが使われていた、など。
    stopWatching();
    throw error;
  }
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : options.port;

  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close: () =>
      new Promise<void>((done) => {
        stopWatching();
        for (const client of clients) client.end();
        clients.clear();
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
