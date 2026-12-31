// `fxgraph editor` のローカルサーバー（SPEC 14.1）。
//
// 役目は 3 つだけ。グラフファイルを読んで渡す、書き戻す、外部で変わったら通知する。
// グラフの状態はファイルにしかない（設計の柱 1）。サーバーが覚えているのは、最後に読んだ内容とそのハッシュだけ。
//
// 127.0.0.1 でだけ待ち受ける。ほかのサイトのページからファイルを書き換えられないように、
// Host と Origin を確認する（DNS リバインディングと、別サイトからのリクエストへの対策）。

import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileGraph,
  parseJson,
  registry,
  sheetLayout,
  type ChangeEvent,
  type CompiledCanvas,
  type EditorPartLibraryEntry,
  type EditorPartsLibraryResponse,
  type EditorPresetsResponse,
  type EncodedImage,
  type EngineExportRequest,
  type EngineExportResponse,
  type GalleryFileEntry,
  type GalleryResponse,
  type GraphResponse,
  type ImageEntry,
  type JsonObject,
  type RefInfo,
} from "@fxgraph/core";
import { encodeApng } from "../apng";
import { defaultCodegenFileName, defaultRuntimeFileName, generateCatalogCode, generateRuntimePlayer } from "../codegen";
import { findSkillDir, loadPresets } from "../commands/presets";
import { buildSheet } from "../commands/render";
import { composeSheet } from "../contact";
import { EXPORT_FORMATS, exportFiles, findGodotProject, manifestEntry, type ExportFormat } from "../export";
import { encodeGif } from "../gif";
import { ImageStore } from "../images";
import { encodePng } from "../png";
import { loadRefSpec } from "../ref";
import { encodeAnimatedWebp } from "../webp";
import { EDITOR_HTML } from "./page";

/** グラフファイルの大きさの上限（バイト）。 */
const MAX_GRAPH_BYTES = 4 * 1024 * 1024;
/** ファイルの変更を見に行く間隔（ミリ秒）。fs.watch が通知してこない環境のための保険。 */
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
  /** 監視するファイル（グラフと画像）の絶対パスと、読んだときの更新時刻。 */
  watched: Map<string, number>;
}

export interface EditorServerOptions {
  /** グラフファイル。 */
  file: string;
  /** 待ち受けるポート。0 なら空いているポート。 */
  port: number;
  /** 画面のバンドル（editor.js と editor.css）のあるフォルダ。省略すると、CLI のバンドルの隣を探す。 */
  bundleDir?: string;
  /** 初期のキャラ重ね参照（"silhouette" または PNG / GIF ファイルのパス）。 */
  ref?: string;
  /** スプライトシート参照キャラのグリッド分割 [cols, rows]。 */
  refGrid?: readonly [number, number];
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

/** 画面のバンドルとして渡すファイル。これと、フォントのファイルのほかは渡さない。 */
const BUNDLE_FILES: Record<string, string> = { "/editor.js": "text/javascript", "/editor.css": "text/css", "/IBMPlex-LICENSE.txt": "text/plain" };
/** フォントのファイル（IBM Plex。SPEC 14.1）。名前がこの形のものだけを渡す。 */
const FONT_FILE = /^\/IBMPlex[A-Za-z]+-[A-Za-z]+\.woff2$/;

/** 単一ファイル記述子からメタデータと内容を一貫取得し、同一タイムスタンプ上書きや書込み途中キャッシュを防ぐ。 */
function createStaticFileCache(): {
  readText(path: string): string | null;
  readBuffer(path: string): Buffer | null;
  clear(): void;
} {
  const textCache = new Map<string, { stamp: string; content: string }>();
  const bufferCache = new Map<string, { stamp: string; content: Buffer }>();
  const fileStamp = (st: ReturnType<typeof fstatSync>): string => `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
  const isMissing = (error: unknown): boolean =>
    typeof error === "object" && error !== null && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";

  const readBuffer = (path: string): Buffer | null => {
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch (error) {
      if (isMissing(error)) {
        bufferCache.delete(path);
        return null;
      }
      throw error;
    }
    try {
      const st = fstatSync(fd);
      const stamp = fileStamp(st);
      const cached = bufferCache.get(path);
      if (cached && cached.stamp === stamp) return cached.content;
      const content = readFileSync(fd);
      const after = fstatSync(fd);
      if (fileStamp(after) === stamp && content.byteLength === st.size) {
        bufferCache.set(path, { stamp, content });
      }
      return content;
    } finally {
      closeSync(fd);
    }
  };

  const readText = (path: string): string | null => {
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch (error) {
      if (isMissing(error)) {
        textCache.delete(path);
        return null;
      }
      throw error;
    }
    try {
      const st = fstatSync(fd);
      const stamp = fileStamp(st);
      const cached = textCache.get(path);
      if (cached && cached.stamp === stamp) return cached.content;
      const buf = readFileSync(fd);
      const content = buf.toString("utf8");
      const after = fstatSync(fd);
      if (fileStamp(after) === stamp && buf.byteLength === st.size) {
        textCache.set(path, { stamp, content });
      }
      return content;
    } finally {
      closeSync(fd);
    }
  };

  return {
    readText,
    readBuffer,
    clear(): void {
      textCache.clear();
      bufferCache.clear();
    },
  };
}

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
        const key = hash(
          String(image.width),
          String(image.height),
          String(image.frames ?? 1),
          image.data,
          image.webpFrames ? String(image.webpFrames.length) : "",
        );
        images[path] = {
          key,
          width: image.width,
          height: image.height,
          ...(image.frames !== undefined && image.frames > 1 ? { frames: image.frames } : {}),
        };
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

/** ギャラリー一覧用の 1 ファイル分の情報を読む（読み取り専用）。 */
function loadGalleryEntry(filePath: string): GalleryFileEntry {
  const name = basename(filePath);
  let rawText = "";
  try {
    if (statSync(filePath).size > MAX_GRAPH_BYTES) {
      return { name, description: "", width: 0, height: 0, frames: 0, fps: 0, loop: false, nodeCount: 0, errors: 1, warnings: 0, text: "", images: {} };
    }
    rawText = readFileSync(filePath, "utf8");
  } catch {
    return { name, description: "", width: 0, height: 0, frames: 0, fps: 0, loop: false, nodeCount: 0, errors: 1, warnings: 0, text: "", images: {} };
  }
  const parsed = parseJson(rawText);
  if (parsed.value === undefined) {
    return { name, description: "", width: 0, height: 0, frames: 0, fps: 0, loop: false, nodeCount: 0, errors: Math.max(1, parsed.issues.length), warnings: 0, text: rawText, images: {} };
  }
  const obj = typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value) ? parsed.value : null;
  const description = typeof obj?.description === "string" ? obj.description : "";
  const nodesObj = obj?.nodes && typeof obj.nodes === "object" && !Array.isArray(obj.nodes) ? obj.nodes : null;
  const rawNodeCount = nodesObj ? Object.keys(nodesObj).length : 0;
  const store = new ImageStore(filePath);
  const compiled = compileGraph(parsed.value, registry, { image: (path) => store.info(path) });
  const errors = compiled.issues.filter((i) => i.severity === "error").length;
  const warnings = compiled.issues.length - errors;
  const canvas = compiled.graph?.canvas;
  const rawCanvas = obj?.canvas && typeof obj.canvas === "object" && !Array.isArray(obj.canvas) ? obj.canvas : null;
  return {
    name,
    description,
    width: canvas?.width ?? (typeof rawCanvas?.width === "number" ? rawCanvas.width : 0),
    height: canvas?.height ?? (typeof rawCanvas?.height === "number" ? rawCanvas.height : 0),
    frames: canvas?.frames ?? (typeof rawCanvas?.frames === "number" ? rawCanvas.frames : 0),
    fps: canvas?.fps ?? (typeof rawCanvas?.fps === "number" ? rawCanvas.fps : 0),
    loop: canvas?.loop ?? rawCanvas?.loop === true,
    nodeCount: rawNodeCount,
    errors,
    warnings,
    text: rawText,
    images: store.encoded(),
  };
}

/** 途中で切れた内容を残さないように、別名で書いてから置き換える。 */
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
  let file = resolve(options.file);
  const dir = dirname(file);
  const bundleDir = options.bundleDir ?? findBundleDir();
  let snapshot = load(file);
  const clients = new Set<ServerResponse>();
  let port = options.port;

  /** 同じフォルダにある *.fx.json の一覧（昇順）。 */
  const siblingFiles = (): string[] => {
    try {
      return readdirSync(dir)
        .filter((entry) => entry.endsWith(".fx.json") && statSync(join(dir, entry)).isFile())
        .sort();
    } catch {
      return [basename(file)];
    }
  };

  const changeEvent = (): ChangeEvent => ({
    revision: snapshot?.revision ?? null,
    imagesRevision: snapshot?.imagesRevision ?? "",
    file: basename(file),
  });
  const send = (client: ServerResponse): void => {
    client.write(`event: change\ndata: ${JSON.stringify(changeEvent())}\n\n`);
  };

  /** ファイルを読み直す。内容が変わっていれば、つないでいるページに通知する。 */
  const refresh = (forceNotify = false): void => {
    const before = changeEvent();
    snapshot = load(file);
    const after = changeEvent();
    if (forceNotify || before.revision !== after.revision || before.imagesRevision !== after.imagesRevision || before.file !== after.file) {
      for (const client of clients) send(client);
    }
  };

  let debounce: NodeJS.Timeout | undefined;
  const schedule = (): void => {
    clearTimeout(debounce);
    debounce = setTimeout(() => refresh(), DEBOUNCE_MS);
  };
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(dir, (_event, name) => {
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

  let refInfo: RefInfo | undefined;
  const refBytesMap = new Map<string, Buffer>();
  if (options.ref === "silhouette") {
    refInfo = { kind: "silhouette" };
  } else if (options.ref !== undefined) {
    const refPath = resolve(options.ref);
    try {
      const spec = loadRefSpec(refPath, options.refGrid ?? null);
      if (spec && spec.kind === "frames" && spec.frames.length > 0) {
        const first = spec.frames[0]!;
        if (spec.frames.length === 1) {
          const png = encodePng(first.width, first.height, first.data);
          const key = createHash("sha256").update(png).digest("hex").slice(0, 16);
          refBytesMap.set(key, png);
          refInfo = { kind: "image", name: basename(refPath), key, width: first.width, height: first.height };
        } else {
          const frameKeys: string[] = [];
          const baseKey = createHash("sha256").update(readFileSync(refPath)).digest("hex").slice(0, 12);
          spec.frames.forEach((frame, idx) => {
            const k = `${baseKey}-f${idx}`;
            refBytesMap.set(k, encodePng(frame.width, frame.height, frame.data));
            frameKeys.push(k);
          });
          refInfo = {
            kind: "image",
            name: basename(refPath),
            key: frameKeys[0]!,
            width: first.width,
            height: first.height,
            frames: frameKeys.length,
            frameKeys,
          };
        }
      }
    } catch {
      refInfo = undefined;
    }
  }

  const graphResponse = (current: Snapshot): GraphResponse => ({
    name: basename(file),
    path: file,
    text: current.text,
    revision: current.revision,
    images: current.images,
    files: siblingFiles(),
    ...(refInfo !== undefined ? { ref: refInfo } : {}),
  });

  const staticCache = createStaticFileCache();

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
      const content = path === null ? null : staticCache.readText(path);
      if (content === null) return json(response, 404, { error: "画面のバンドルがありません。`pnpm build` を実行してください。" });
      return text(response, 200, bundleType, content);
    }

    if (method === "GET" && FONT_FILE.test(url.pathname)) {
      const path = bundleDir === null ? null : join(bundleDir, url.pathname.slice(1));
      // 読み込み完了前に 200 + immutable ヘッダを送らない（欠損・競合時の 0 バイト長期キャッシュを防ぐ）。
      const buf = path === null ? null : staticCache.readBuffer(path);
      if (buf === null) return json(response, 404, { error: "フォントのファイルがありません。`pnpm build` を実行してください。" });
      // IBM Plex フォントは不変のためブラウザキャッシュを許可し、再読込ごとの 7MB 再展開を避ける。
      response.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=86400, immutable", "X-Content-Type-Options": "nosniff" });
      response.end(buf);
      return;
    }

    if (method === "GET" && url.pathname === "/api/graph") {
      if (!snapshot) return json(response, 404, { error: `${basename(file)} がありません。`, path: file });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "GET" && url.pathname === "/api/gallery") {
      const files = siblingFiles().map((name) => loadGalleryEntry(join(dir, name)));
      return json(response, 200, { files } satisfies GalleryResponse);
    }

    if (method === "GET" && url.pathname === "/api/presets") {
      const presets = loadPresets().map((p) => ({ name: p.name, kind: p.kind, description: p.description }));
      return json(response, 200, { presets } satisfies EditorPresetsResponse);
    }

    if (method === "GET" && url.pathname === "/api/preset-text") {
      const presetName = url.searchParams.get("name");
      const fileName = url.searchParams.get("file");
      if (presetName) {
        const hit = loadPresets().find((p) => p.name === presetName || `${p.kind}:${p.name}` === presetName);
        if (!hit) return json(response, 404, { error: `プリセット "${presetName}" が見つかりません。` });
        return json(response, 200, { name: hit.name, text: readFileSync(hit.path, "utf8") });
      }
      if (fileName) {
        if (basename(fileName) !== fileName || !fileName.endsWith(".fx.json")) {
          return json(response, 400, { error: "無効なファイル名です。" });
        }
        const targetPath = join(dir, fileName);
        if (!existsSync(targetPath)) return json(response, 404, { error: `ファイル "${fileName}" が見つかりません。` });
        return json(response, 200, { name: fileName, text: readFileSync(targetPath, "utf8") });
      }
      return json(response, 400, { error: "name または file を指定してください。" });
    }

    if (method === "POST" && url.pathname === "/api/export-engine") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) return json(response, 403, { error: "このページからは書き出せません。" });
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 64 * 1024 * 1024);
      let reqPayload: Partial<EngineExportRequest> | null = null;
      try {
        reqPayload = body === null ? null : (JSON.parse(body) as Partial<EngineExportRequest>);
      } catch {
        reqPayload = null;
      }
      if (!reqPayload || typeof reqPayload.outDir !== "string" || reqPayload.outDir.trim() === "") {
        return json(response, 400, { error: "出力先フォルダ（outDir）を指定してください。" });
      }
      const rawOutDir = reqPayload.outDir.trim();
      if (rawOutDir.startsWith("/") || rawOutDir.startsWith("~") || /^[a-zA-Z]:/.test(rawOutDir)) {
        return json(response, 400, { error: "安全のため、出力先はグラフフォルダからの相対パスで指定してください（例: out/export）。" });
      }
      const format = EXPORT_FORMATS.find((f) => f === reqPayload!.format) as ExportFormat | undefined;
      if (!format) return json(response, 400, { error: `書き出し形式 "${String(reqPayload.format)}" は未対応です。` });
      const width = Number(reqPayload.width ?? 0);
      const height = Number(reqPayload.height ?? 0);
      const fps = Number(reqPayload.fps ?? 24);
      const loop = reqPayload.loop === true;
      const framesB64 = Array.isArray(reqPayload.frames) ? reqPayload.frames : [];
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || framesB64.length === 0) {
        return json(response, 400, { error: "フレームデータが不正です。" });
      }
      const decodeFrames = (arr: readonly string[] | undefined): Uint8Array[] | null =>
        Array.isArray(arr) && arr.length === framesB64.length ? arr.map((b) => new Uint8Array(Buffer.from(b, "base64"))) : null;
      const frontFrames = decodeFrames(framesB64);
      if (!frontFrames) return json(response, 400, { error: "フレームデータのデコードに失敗しました。" });
      const backFrames = decodeFrames(reqPayload.backFrames);
      const normalFrames = decodeFrames(reqPayload.normalFrames);
      const flowFrames = decodeFrames(reqPayload.flowFrames);
      const emissiveFrames = decodeFrames(reqPayload.emissiveFrames);

      const targetDir = resolve(dir, rawOutDir);
      const resDir = format === "godot" ? (findGodotProject(targetDir)?.resDir ?? "res://") : null;
      const anchor: readonly [number, number] =
        Array.isArray(reqPayload.anchor) && reqPayload.anchor.length === 2 ? [Number(reqPayload.anchor[0]), Number(reqPayload.anchor[1])] : [0.5, 0.5];
      const canvas: CompiledCanvas = {
        width,
        height,
        frames: frontFrames.length,
        fps: Number.isFinite(fps) && fps >= 1 ? fps : 24,
        loop,
        anchor,
        ...(Array.isArray(reqPayload.frameDurations) && reqPayload.frameDurations.length === frontFrames.length ? { frameDurations: reqPayload.frameDurations } : {}),
      };
      const baseName = basename(file).replace(/\.fx\.json$/i, "").replace(/\.json$/i, "");
      const sheetParams = {
        columns: 0,
        paddingPx: 0,
        marginPx: 0,
        extrudePx: Math.max(0, Math.min(8, Math.trunc(Number(reqPayload.extrudePx ?? 0)))),
        scale: 1,
        premultiplied: reqPayload.premultiplied === true,
        additive: reqPayload.additive === true,
        trim: reqPayload.trim === true,
        packer: reqPayload.packer === "maxrects" ? 1 : 0,
        dedupe: reqPayload.dedupe === true,
        webp: false,
        opticalFlow: reqPayload.flow === true,
        powerOfTwo: false,
      };
      const quantize =
        typeof reqPayload.quantize === "number" && Number.isInteger(reqPayload.quantize) && reqPayload.quantize >= 16 && reqPayload.quantize <= 256
          ? reqPayload.quantize
          : undefined;
      const extra = {
        ...(quantize !== undefined ? { quantize } : {}),
        ...(reqPayload.hitboxes ? { hitboxes: true, hitboxThreshold: 0.2 } : {}),
        ...(reqPayload.flow ? { opticalFlow: true } : {}),
      };
      const source = basename(file);
      const events = reqPayload.events ?? [];
      const clips = reqPayload.clips ?? [];

      try {
        mkdirSync(targetDir, { recursive: true });
        const writtenFiles: { name: string; bytes: number; note: string }[] = [];
        const manifestEntries = [];
        const layersToWrite = backFrames
          ? [
              { sheet: buildSheet({ params: sheetParams, frames: frontFrames, normalFrames, flowFrames, emissiveFrames, canvas, events, clips, name: `${baseName}-front`, ...extra }).sheet, layer: "front" as const },
              { sheet: buildSheet({ params: sheetParams, frames: backFrames, canvas, events, clips, name: `${baseName}-back`, ...extra }).sheet, layer: "back" as const },
            ]
          : [{ sheet: buildSheet({ params: sheetParams, frames: frontFrames, normalFrames, flowFrames, emissiveFrames, canvas, events, clips, name: baseName, ...extra }).sheet, layer: undefined }];

        for (const { sheet, layer } of layersToWrite) {
          const items = exportFiles(format, sheet, { source, resDir });
          for (const item of items) {
            const p = join(targetDir, item.name);
            writeFileSync(p, item.data);
            writtenFiles.push({
              name: item.name,
              bytes: typeof item.data === "string" ? Buffer.byteLength(item.data, "utf8") : item.data.byteLength,
              note: item.note,
            });
          }
          manifestEntries.push(manifestEntry(sheet, items, source, layer));
        }

        const cg = reqPayload.codegen;
        if (cg === "ts" || cg === "gd" || cg === "cs") {
          const cgName = defaultCodegenFileName(cg);
          const cgCode = generateCatalogCode(cg, manifestEntries, { format, resDir });
          writeFileSync(join(targetDir, cgName), cgCode, "utf8");
          writtenFiles.push({ name: cgName, bytes: Buffer.byteLength(cgCode, "utf8"), note: `型付きカタログ（${cg}）` });
          if (reqPayload.runtime) {
            const rtName = defaultRuntimeFileName(cg);
            const rtCode = generateRuntimePlayer(cg, { catalogFile: cgName });
            writeFileSync(join(targetDir, rtName), rtCode, "utf8");
            writtenFiles.push({ name: rtName, bytes: Buffer.byteLength(rtCode, "utf8"), note: `ゼロ依存ランタイムプレイヤー（${cg}）` });
          }
        }
        return json(response, 200, { outDir: targetDir, files: writtenFiles } satisfies EngineExportResponse);
      } catch (error) {
        return json(response, 500, { error: `エンジン書き出しに失敗しました: ${error instanceof Error ? error.message : String(error)}` });
      }
    }

    if (method === "GET" && url.pathname === "/api/parts-library") {
      const entries: EditorPartLibraryEntry[] = [];
      const skillDir = findSkillDir();
      const commonPath = skillDir ? join(skillDir, "parts", "common.fx.json") : null;
      if (commonPath && existsSync(commonPath)) {
        try {
          const sourceText = readFileSync(commonPath, "utf8");
          const parsed = parseJson(sourceText);
          if (parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
            const partsObj = (parsed.value as JsonObject).parts;
            if (partsObj && typeof partsObj === "object" && !Array.isArray(partsObj)) {
              for (const [name, raw] of Object.entries(partsObj)) {
                if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
                const obj = raw as JsonObject;
                const label = typeof obj.label === "string" && obj.label !== "" ? obj.label : name;
                const comment = typeof obj.comment === "string" ? obj.comment : "";
                const inputs = Array.isArray(obj.inputs) ? obj.inputs.filter((x): x is string => typeof x === "string") : [];
                const params =
                  obj.params && typeof obj.params === "object" && !Array.isArray(obj.params) ? Object.keys(obj.params) : [];
                entries.push({ name, label, comment, source: "common.fx.json", inputs, params, sourceText });
              }
            }
          }
        } catch {
          // 読めない場合は空で返す。
        }
      }
      return json(response, 200, { parts: entries } satisfies EditorPartsLibraryResponse);
    }

    if (method === "POST" && url.pathname === "/api/files") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) return json(response, 403, { error: "このページからは作成できません。" });
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 8192);
      let payload: { name?: unknown; source?: unknown; preset?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { name?: unknown; source?: unknown; preset?: unknown });
      } catch {
        payload = null;
      }
      const rawName = typeof payload?.name === "string" ? payload.name.trim() : "";
      const nextName = rawName.endsWith(".fx.json") ? rawName : `${rawName}.fx.json`;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.fx\.json$/.test(nextName) || basename(nextName) !== nextName) {
        return json(response, 400, { error: "ファイル名は英数字・ドット・ハイフン・アンダースコアで指定してください。" });
      }
      const targetPath = join(dir, nextName);
      if (existsSync(targetPath)) {
        return json(response, 409, { error: `${nextName} はすでに存在します。` });
      }
      let content: string | null = null;
      if (payload?.source === "current") {
        content = snapshot?.text ?? null;
      } else if (payload?.source === "preset" && typeof payload.preset === "string") {
        const hit = loadPresets().find((p) => p.name === payload!.preset || `${p.kind}:${p.name}` === payload!.preset);
        if (hit) content = readFileSync(hit.path, "utf8");
      }
      if (content === null) {
        return json(response, 400, { error: "複製元またはプリセットが見つかりません。" });
      }
      try {
        writeAtomic(targetPath, content);
      } catch (error) {
        return json(response, 500, { error: `作成できませんでした。${error instanceof Error ? error.message : String(error)}` });
      }
      file = targetPath;
      refresh(true);
      if (!snapshot) return json(response, 500, { error: `${nextName} を読めませんでした。` });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "POST" && url.pathname === "/api/export") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) return json(response, 403, { error: "このページからは書き出せません。" });
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 64 * 1024 * 1024);
      interface ExportPayload {
        kind?: unknown;
        width?: unknown;
        height?: unknown;
        fps?: unknown;
        loop?: unknown;
        frameDurations?: unknown;
        frames?: unknown;
        frameWebps?: unknown;
      }
      let payload: ExportPayload | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as ExportPayload);
      } catch {
        payload = null;
      }
      const kind = payload?.kind;
      const width = typeof payload?.width === "number" && Number.isInteger(payload.width) && payload.width >= 1 && payload.width <= 2048 ? payload.width : 0;
      const height = typeof payload?.height === "number" && Number.isInteger(payload.height) && payload.height >= 1 && payload.height <= 2048 ? payload.height : 0;
      const fps = typeof payload?.fps === "number" && Number.isFinite(payload.fps) && payload.fps >= 1 && payload.fps <= 60 ? payload.fps : 24;
      const loop = payload?.loop !== false;

      if (kind === "webp") {
        const rawWebps: unknown[] = Array.isArray(payload?.frameWebps) ? payload.frameWebps : [];
        if (width === 0 || height === 0 || rawWebps.length === 0 || !rawWebps.every((f): f is string => typeof f === "string")) {
          return json(response, 400, { error: "WebP 書き出しパラメータが不正です。" });
        }
        const webpFrames = rawWebps.map((b64) => new Uint8Array(Buffer.from(b64, "base64")));
        const rawDurations = payload?.frameDurations;
        const baseMs = Math.max(10, Math.round(1000 / fps));
        const durationsMs = webpFrames.map((_, i) => {
          const mult =
            Array.isArray(rawDurations) && typeof rawDurations[i] === "number" && Number.isFinite(rawDurations[i]) && (rawDurations[i] as number) > 0
              ? (rawDurations[i] as number)
              : 1;
          return Math.max(10, Math.round(baseMs * mult));
        });
        try {
          const animated = encodeAnimatedWebp(webpFrames, width, height, durationsMs, loop);
          response.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          response.end(Buffer.from(animated));
        } catch (error) {
          return json(response, 400, { error: `WebP 組み立てに失敗しました: ${error instanceof Error ? error.message : String(error)}` });
        }
        return;
      }

      const rawFrames: unknown[] = Array.isArray(payload?.frames) ? payload.frames : [];
      if (
        (kind !== "gif" && kind !== "apng" && kind !== "sheet") ||
        width === 0 ||
        height === 0 ||
        rawFrames.length === 0 ||
        !rawFrames.every((f): f is string => typeof f === "string")
      ) {
        return json(response, 400, { error: "書き出しパラメータが不正です。" });
      }
      const frameBuffers = rawFrames.map((b64) => new Uint8Array(Buffer.from(b64, "base64")));
      const expectedLen = width * height * 4;
      if (frameBuffers.some((buf) => buf.length !== expectedLen)) {
        return json(response, 400, { error: "フレームデータの大きさが一致しません。" });
      }
      const rawDurations = payload?.frameDurations;
      const frameDurations =
        Array.isArray(rawDurations) &&
        rawDurations.length === frameBuffers.length &&
        rawDurations.every((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)
          ? rawDurations
          : undefined;

      let binary: Buffer;
      let contentType: string;
      if (kind === "gif") {
        const delayCs = Math.max(2, Math.round(100 / fps));
        const frameDelaysCs = frameDurations?.map((m) => Math.max(2, Math.round((100 * m) / fps)));
        binary = encodeGif({ width, height, frames: frameBuffers, delayCs, ...(frameDelaysCs ? { frameDelaysCs } : {}), repeat: loop, background: null });
        contentType = "image/gif";
      } else if (kind === "apng") {
        binary = encodeApng({ width, height, frames: frameBuffers, fps, ...(frameDurations ? { frameDurations } : {}), repeat: loop });
        contentType = "image/png";
      } else {
        const layout = sheetLayout(frameBuffers.length, width, height, { columns: 0, padding: 0, margin: 0, scale: 1, powerOfTwo: false });
        const img = composeSheet(frameBuffers, width, height, layout, false, false);
        binary = encodePng(img.width, img.height, img.data);
        contentType = "image/png";
      }
      response.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(binary);
      return;
    }

    if (method === "GET" && url.pathname.startsWith("/api/image/")) {
      const image = snapshot?.imageData.get(url.pathname.slice("/api/image/".length));
      return image ? json(response, 200, image) : json(response, 404, { error: "その画像は、今のグラフでは使われていません。" });
    }

    if (method === "GET" && url.pathname.startsWith("/api/ref/")) {
      const key = url.pathname.slice("/api/ref/".length);
      const data = refBytesMap.get(key);
      if (data) {
        response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        response.end(data);
        return;
      }
      return json(response, 404, { error: "参照画像はありません。" });
    }

    if (method === "GET" && url.pathname === "/api/events") {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
      clients.add(response);
      send(response);
      request.on("close", () => clients.delete(response));
      return;
    }

    if (method === "POST" && url.pathname === "/api/switch") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) return json(response, 403, { error: "このページからは切り替えられません。" });
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 4096);
      let payload: { file?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { file?: unknown });
      } catch {
        payload = null;
      }
      const nextName = payload?.file;
      if (
        typeof nextName !== "string" ||
        !nextName.endsWith(".fx.json") ||
        nextName.includes("/") ||
        nextName.includes("\\") ||
        basename(nextName) !== nextName
      ) {
        return json(response, 400, { error: "同じフォルダの .fx.json ファイル名を指定してください。" });
      }
      const nextPath = join(dir, nextName);
      if (!existsSync(nextPath) || !statSync(nextPath).isFile()) {
        return json(response, 404, { error: `${nextName} が見つかりません。` });
      }
      file = nextPath;
      refresh(true);
      if (!snapshot) return json(response, 404, { error: `${nextName} を読めませんでした。` });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "PUT" && url.pathname === "/api/graph") {
      // ブラウザは、別のサイトからのリクエストに Origin を付ける。自分のページ以外からの書き込みは拒否する。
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
      // 壊れた内容でファイルを上書きしない。検証エラーのあるグラフは書ける（編集の途中の状態）。
      if (parseJson(payload.text).value === undefined) return json(response, 422, { error: "JSON として読めない内容は書き込めません。" });

      // 送り元が見ていた内容と、今のファイルが違えば、書かずに今の内容を返す（外部の変更を上書きしない）。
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

  /** ファイルの監視を止める。止めないと、プロセスが終わらない。 */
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
        staticCache.clear();
        for (const client of clients) client.end();
        clients.clear();
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
