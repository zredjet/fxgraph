import { runEditor } from "./commands/editor";
import { runNew } from "./commands/new";
import { runNodes } from "./commands/nodes";
import { runRender } from "./commands/render";
import { runValidate } from "./commands/validate";
import { CliError } from "./errors";
import { formatIssue } from "./format";

const USAGE = `使い方:
  fxgraph new <file> [--template effect|loop|sprite] [--size <幅>x<高さ>] [--frames <n>] [--image <png>] [--force]
                                          ひな形からグラフファイルを作る
  fxgraph validate <file> [--json]        検証する
  fxgraph render <file または フォルダ>... [--out <dir>] [--scale <n>] [--bg <color>] [--node <id>]... [--set <名前>=<値>]...
                        [--export <dir> [--format sheet|texturepacker|godot]] [--watch]
                        [--image <PNG または フォルダ>]... [--image-node <id>]
                                          検証して描画する。フォルダを指定すると、直下の *.fx.json を全部描く。
                                          --node は、途中のノードの出力を描く。
                                          --set は、params を一時的に変えて描く（ファイルは変えない）。
                                          --export は、成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す。
                                          --watch は、グラフと、読み込む画像を見張って、変わったら描き直す（Ctrl+C で終わる）。
                                          --image は、1 つのグラフを、画像ごとに描く（image.load が読む画像を差し替える）
  fxgraph nodes [<type>] [--json] [--all] ノードの一覧、または 1 ノードの詳細。--all は全ノードの詳細
  fxgraph editor <file> [--port <n>] [--no-open]
                                          エディタのサーバーを起動する。ファイルの変更を見張り、ブラウザへ反映する

終了コード: 0 成功、1 入力の誤り（検証エラー、引数、ファイル）、2 描画時のエラー`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "validate":
      return runValidate(rest);
    case "render":
      return runRender(rest);
    case "nodes":
      return runNodes(rest);
    case "new":
      return runNew(rest);
    case "editor":
      return runEditor(rest);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return command === undefined ? 1 : 0;
    default:
      throw new CliError("E_ARGS", command, `"${command}" というコマンドはありません。`, "new、validate、render、nodes、editor のどれかを使う。");
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof CliError) {
    console.error(formatIssue({ severity: "error", code: error.code, path: error.path, message: error.message, ...(error.hint ? { hint: error.hint } : {}) }));
    process.exitCode = error.exitCode;
  } else if (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")) {
    // node:util の parseArgs が投げる、引数の誤り。
    const hint = error.message.includes("--bg") ? "色は `--bg '#ffffff'` のように引用符で囲む（# 以降がシェルのコメントになるため）。" : "`fxgraph --help` で使い方を確かめる。";
    console.error(formatIssue({ severity: "error", code: "E_ARGS", path: "", message: `引数が正しくありません: ${error.message}`, hint }));
    process.exitCode = 1;
  } else {
    console.error(formatIssue({ severity: "error", code: "E_INTERNAL", path: "", message: error instanceof Error ? (error.stack ?? error.message) : String(error) }));
    process.exitCode = 2;
  }
}
