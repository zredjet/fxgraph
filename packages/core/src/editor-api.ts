// エディタのサーバー（Node）と画面（ブラウザ）の間でやり取りする形（SPEC 14.1「サーバー」）。
// 型だけなので、どちらの環境にも依存しない。

/** グラフが読み込む画像。読めたときは、中身を `/api/image/<key>` で取るためのキーと大きさ。読めなければ、理由。 */
export type ImageEntry = { key: string; width: number; height: number } | { error: string; hint?: string };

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
}

/** `/api/events` が送る `change` の中身。 */
export interface ChangeEvent {
  /** ファイルがなければ null。 */
  revision: string | null;
  /** 画像の中身が変わると変わる。 */
  imagesRevision: string;
}
