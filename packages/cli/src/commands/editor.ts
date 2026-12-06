// fxgraph editor（SPEC 10.6、14.1）。グラフファイルを 1 つ開いて、ローカルサーバーを起動する。

import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../errors";
import { startEditorServer, type EditorServer } from "../editor/server";
import { loadRefSpec, parseRefGrid } from "../ref";

/** ポートを指定しなかったときに、最初に試すポート。使われていれば、次の番号を順に試す。 */
const DEFAULT_PORT = 5179;
const PORT_TRIES = 20;

function isInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

async function start(file: string, port: number | null, ref: string | undefined, refGrid: readonly [number, number] | null): Promise<EditorServer> {
  const extra = { ...(ref !== undefined ? { ref } : {}), ...(refGrid !== null ? { refGrid } : {}) };
  if (port !== null) {
    try {
      return await startEditorServer({ file, port, ...extra });
    } catch (error) {
      if (isInUse(error)) throw new CliError("E_PORT", "--port", `ポート ${port} は、ほかのプログラムが使っています。`, "別の番号を指定するか、--port を外す（空いているポートを探す）。");
      throw error;
    }
  }
  for (let candidate = DEFAULT_PORT; candidate < DEFAULT_PORT + PORT_TRIES; candidate++) {
    try {
      return await startEditorServer({ file, port: candidate, ...extra });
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
    options: {
      port: { type: "string" },
      "no-open": { type: "boolean", default: false },
      ref: { type: "string" },
      "ref-grid": { type: "string" },
    },
  });
  const target = positionals[0];
  if (target === undefined || positionals.length > 1) {
    throw new CliError("E_ARGS", "", "グラフファイルまたはフォルダを 1 つ指定してください。", "例: fxgraph editor examples/shockwave.fx.json または fxgraph editor examples/");
  }
  let path = resolve(target);
  if (!existsSync(path)) {
    throw new CliError("E_FILE", target, `${target} がありません。`, "パスを確かめる。新しく作るなら `fxgraph new <file>`。");
  }
  const stat = statSync(path);
  if (stat.isDirectory()) {
    const graphs = readdirSync(path)
      .filter((entry) => entry.endsWith(".fx.json") && statSync(join(path, entry)).isFile())
      .sort();
    if (graphs.length === 0) {
      throw new CliError("E_FILE", target, `${target} に .fx.json ファイルがありません。`, "`fxgraph new <file>` でグラフファイルを作る。");
    }
    path = join(path, graphs[0]!);
  } else if (!stat.isFile()) {
    throw new CliError("E_FILE", target, `${target} はファイルでもフォルダでもありません。`, "グラフファイルまたはフォルダのパスを確かめる。");
  }
  let ref = values.ref;
  const refGrid = parseRefGrid(values["ref-grid"]);
  if (ref !== undefined && ref !== "silhouette") {
    const refPath = resolve(ref);
    loadRefSpec(refPath, refGrid);
    ref = refPath;
  }
  let port: number | null = null;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CliError("E_ARGS", "--port", `--port の値 "${values.port}" は使えません。`, "1〜65535 の整数を指定する。");
    }
  }

  const server = await start(path, port, ref, refGrid);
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
