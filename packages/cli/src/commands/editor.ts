// fxgraph editor（SPEC 10.6、14.1）。グラフファイルを 1 つ開いて、ローカルサーバーを起動する。

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../errors";
import { startEditorServer, type EditorServer } from "../editor/server";

/** ポートを指定しなかったときに、最初に試すポート。使われていれば、次の番号を順に試す。 */
const DEFAULT_PORT = 5179;
const PORT_TRIES = 20;

function isInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

async function start(file: string, port: number | null): Promise<EditorServer> {
  if (port !== null) {
    try {
      return await startEditorServer({ file, port });
    } catch (error) {
      if (isInUse(error)) throw new CliError("E_PORT", "--port", `ポート ${port} は、ほかのプログラムが使っています。`, "別の番号を指定するか、--port を外す（空いているポートを探す）。");
      throw error;
    }
  }
  for (let candidate = DEFAULT_PORT; candidate < DEFAULT_PORT + PORT_TRIES; candidate++) {
    try {
      return await startEditorServer({ file, port: candidate });
    } catch (error) {
      if (!isInUse(error)) throw error;
    }
  }
  throw new CliError("E_PORT", "", `ポート ${DEFAULT_PORT}〜${DEFAULT_PORT + PORT_TRIES - 1} が、すべて使われています。`, "--port で空いている番号を指定する。");
}

/** 既定のブラウザで開く。開けなくても、エラーにはしない（URL は表示してある）。 */
function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(command, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // 開けない環境（ブラウザのないサーバーなど）。
  }
}

export async function runEditor(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { port: { type: "string" }, "no-open": { type: "boolean", default: false } },
  });
  const file = positionals[0];
  if (file === undefined || positionals.length > 1) {
    throw new CliError("E_ARGS", "", "グラフファイルを 1 つ指定してください。", "例: fxgraph editor examples/shockwave.fx.json");
  }
  const path = resolve(file);
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new CliError("E_FILE", file, `${file} がありません。`, "パスを確かめる。新しく作るなら `fxgraph new <file>`。");
  }
  let port: number | null = null;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CliError("E_ARGS", "--port", `--port の値 "${values.port}" は使えません。`, "1〜65535 の整数を指定する。");
    }
  }

  const server = await start(path, port);
  console.log(`エディタ: ${server.url}`);
  console.log(`ファイル: ${path}`);
  console.log("終了するには Ctrl+C。");
  if (!values["no-open"]) openBrowser(server.url);

  await new Promise<void>((done) => {
    const stop = (): void => {
      server.close().then(done, done);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
