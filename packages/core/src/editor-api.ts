// エディタのサーバー（Node）と画面（ブラウザ）の間でやり取りする形（SPEC 14.1「サーバー」）。
// 型だけなので、どちらの環境にも依存しない。

import type { EncodedImage } from "./browser-api";

/** グラフが読み込む画像。読めたときは、中身を `/api/image/<key>` で取るためのキーと大きさ。読めなければ、理由。 */
export type ImageEntry = { key: string; width: number; height: number; frames?: number } | { error: string; hint?: string };

/** キャラ重ね確認の初期参照（`fxgraph editor --ref`）。アニメーション参照の場合は frames / frameKeys を持つ。 */
export type RefInfo =
  | { kind: "silhouette" }
  | { kind: "image"; name: string; key: string; width: number; height: number; frames?: number; frameKeys?: string[] };

/** `GET /api/graph` の応答。 */
export interface GraphResponse {
  /** ファイル名（フォルダを含まない）。 */
  name: string;
  /** ファイルの絶対パス。 */
  path: string;
  /** ファイルの中身。 */
  text: string;
  /** 中身のハッシュ。書き戻すときに、どの中身を元に編集したかを示すために送り返す。 */
  revision: string;
  /** グラフが読み込む画像。キーはグラフに書かれたパス。中身は `/api/image/<key>` で取る。 */
  images: Record<string, ImageEntry>;
  /** `--ref` で指定された初期のキャラ参照。指定されていなければ省略。 */
  ref?: RefInfo;
  /** 同じフォルダにある *.fx.json のファイル名一覧（昇順）。ファイル切り替えに使う。 */
  files?: string[];
}

/** `/api/events` が送る `change` の中身。 */
export interface ChangeEvent {
  /** ファイルがなければ null。 */
  revision: string | null;
  /** 画像の中身が変わると変わる。 */
  imagesRevision: string;
  /** 開いているファイル名（ファイル切り替えの検知に使う）。 */
  file?: string;
}

/** `GET /api/gallery` の 1 ファイル分の情報。 */
export interface GalleryFileEntry {
  /** ファイル名（フォルダを含まない）。 */
  name: string;
  /** グラフの description。なければ空文字。 */
  description: string;
  /** キャンバス幅（読めなければ 0）。 */
  width: number;
  /** キャンバス高さ（読めなければ 0）。 */
  height: number;
  /** フレーム数（読めなければ 0）。 */
  frames: number;
  /** fps（読めなければ 0）。 */
  fps: number;
  /** ループ再生するか。 */
  loop: boolean;
  /** ノード数。 */
  nodeCount: number;
  /** 検証エラー数。 */
  errors: number;
  /** 検証警告数。 */
  warnings: number;
  /** ファイルの中身（クライアントでサムネイルを描画するために使う）。 */
  text: string;
  /** グラフが読み込む画像のエンコード済みデータ（キーはグラフ内の相対パス）。 */
  images: Record<string, EncodedImage>;
}

/** `GET /api/gallery` の応答。 */
export interface GalleryResponse {
  /** 同じフォルダにある *.fx.json の一覧（昇順）。 */
  files: GalleryFileEntry[];
}

/** `GET /api/presets` の 1 項目。 */
export interface EditorPresetSummary {
  name: string;
  kind: "preset" | "recipe" | "sprite";
  description: string;
}

/** `GET /api/presets` の応答。 */
export interface EditorPresetsResponse {
  presets: EditorPresetSummary[];
}

/** `GET /api/parts-library` の 1 項目（共通部品ライブラリから取り込める部品）。 */
export interface EditorPartLibraryEntry {
  name: string;
  label: string;
  comment: string;
  source: string;
  inputs: string[];
  params: string[];
  /** 元ファイルの部品定義を含むグラフ全文（`importPart` にそのまま渡せる）。 */
  sourceText: string;
}

/** `GET /api/parts-library` の応答。 */
export interface EditorPartsLibraryResponse {
  parts: EditorPartLibraryEntry[];
}

/** `POST /api/export-engine` の要求（GUI からのゲームエンジン向け書き出し・Wave 18）。 */
export interface EngineExportRequest {
  /** 出力先フォルダ（開いているグラフファイルからの相対パス）。 */
  outDir: string;
  format: "sheet" | "texturepacker" | "godot" | "aseprite" | "unity";
  trim?: boolean;
  extrudePx?: number;
  packer?: "shelf" | "maxrects";
  dedupe?: boolean;
  hitboxes?: boolean;
  flow?: boolean;
  quantize?: number;
  codegen?: "ts" | "gd" | "cs" | "";
  runtime?: boolean;
  /** 描画済みの各フレーム（base64 RGBA）。 */
  width: number;
  height: number;
  fps: number;
  loop: boolean;
  anchor: readonly [number, number];
  frameDurations?: readonly number[];
  events?: readonly { frame: number; name: string }[];
  clips?: readonly { name: string; from: number; to: number; loop: boolean }[];
  frames: readonly string[];
  backFrames?: readonly string[];
  normalFrames?: readonly string[];
  flowFrames?: readonly string[];
  emissiveFrames?: readonly string[];
  premultiplied?: boolean;
  additive?: boolean;
}

/** `POST /api/export-engine` の応答。 */
export interface EngineExportResponse {
  outDir: string;
  files: readonly { name: string; bytes: number; note: string }[];
}
