import { runAnalyze } from "./commands/analyze";
import { runAudit } from "./commands/audit";
import { runBuild } from "./commands/build";
import { runClean } from "./commands/clean";
import { runCompare } from "./commands/compare";
import { runCompileShader } from "./commands/compileShader";
import { runCompose } from "./commands/compose";
import { runDaemon } from "./commands/daemon";
import { runDiff } from "./commands/diff";
import { runDoctor } from "./commands/doctor";
import { runDraft } from "./commands/draft";
import { runEditor } from "./commands/editor";
import { runEvolve } from "./commands/evolve";
import { runFix } from "./commands/fix";
import { runInfo } from "./commands/info";
import { runInit } from "./commands/init";
import { runLint } from "./commands/lint";
import { runMutateStyle } from "./commands/mutateStyle";
import { runNew } from "./commands/new";
import { runNodes } from "./commands/nodes";
import { runOptimize } from "./commands/optimize";
import { runPack } from "./commands/pack";
import { runParametrize } from "./commands/parametrize";
import { runPart } from "./commands/part";
import { runPresets } from "./commands/presets";
import { runPreview } from "./commands/preview";
import { runRecolor } from "./commands/recolor";
import { runRender } from "./commands/render";
import { runScore } from "./commands/score";
import { runSet } from "./commands/set";
import { runSnapshot, runVerify } from "./commands/snapshot";
import { runValidate } from "./commands/validate";
import { CliError } from "./errors";
import { formatIssue } from "./format";

const USAGE = `使い方:
  fxgraph init [dir] [--target godot|unity|phaser|pixi|web-ui] [--name <プロジェクト名>] [--force] [--json]
                                          ターゲット別の設定・ディレクトリ・予算・初期サンプル・CI テンプレートを安全に生成する
  fxgraph new <file> [--template effect|loop|sprite | --from <プリセット|レシピ|パス>]
                     [--size <幅>x<高さ>] [--frames <n>] [--set <名前>=<値>]... [--image <png>] [--force]
                                          テンプレート、またはプリセット・レシピからグラフファイルを作る
  fxgraph presets [<検索語>] [--json]      組み込みプリセット・レシピの一覧と検索
  fxgraph validate <file> [--json]        検証する
  fxgraph lint <file または フォルダ>... [--strict] [--json]
                                          ループ周期性・params 範囲・未使用要素・直書きカラーを静的リントする
  fxgraph info <file> [--json | --mermaid] グラフ構造・推定コスト・params 参照・Mermaid 図を出力する
  fxgraph audit <file または フォルダ>... [--bounds] [--budget <spec>] [--jobs <n>] [--strict] [--json]
                                          複数グラフを一括検証・描画監査し、警告・境界耐性・予算・trim 削減見込を集計する
  fxgraph doctor [--json]                 Node・バンドル・Chromium・WebGL2 / RGBA16F 環境を一発診断する
  fxgraph set <file> <名前>=<値>...        params や canvas.* を安全に書き換える（未編集行を保持し、検証してから保存）
  fxgraph render <file または フォルダ>... [--out <dir> | --out-dir <baseDir>] [--scale <n>] [--bg <color>] [--ref <silhouette|PNG|GIF>] [--ref-grid <列>x<行>] [--show-anchor] [--show-events]
                        [--node <id>]... [--disable <id>]... [--set <名前>=<値>]... [--variant <名前>:<k>=<v>,...]... [--all-variants]
                        [--sweep <bounds|名前=値…>]... [--diagnose] [--strict] [--webp] [--webp-quality <1-100>] [--webp-mode lossy|near-lossless|lossless] [--quantize <16-256>] [--hitboxes] [--hitbox-threshold <0-1>] [--flow] [--jobs <n>]
                        [--export <dir> [--format sheet|texturepacker|godot|aseprite|unity] [--manifest <file>] [--codegen ts|gd|cs [--codegen-out <file>] [--runtime]]] [--watch]
                        [--image <PNG/GIF/APNG/WebP または フォルダ>]... [--image-node <id>]
                                          検証して描画する。フォルダを指定すると、直下の *.fx.json を全部描く。
                                          --out-dir は、複数ファイルや --all-variants でも使える出力ベースフォルダを指定する（既定 out）。
                                          --ref は、確認用コンタクトシートに参照キャラを重ねる（成果物には入らない）。
                                          --show-anchor / --show-events は、コンタクトシートに基準点十字やイベントバッジを重ねる。
                                          --node は、途中のノードの出力を描く。--disable は指定ノードを一時バイパスして描く。
                                          --set は、params を一時的に変えて描く（ファイルは変えない）。
                                          --variant / --all-variants は、グラフから色・サイズ違いを名前付きで一括書き出しする。
                                          --sweep は、params の境界（bounds）や範囲（seed=0..9 等）を一括検証し、比較シートを出す。
                                          --diagnose は、描画警告が出たフレームの上流ノードを自動計測し、初発の原因ノードを特定する。
                                          --strict は、描画時の警告（端切れ等）が 1 件でもあれば終了コード 1 で終わる（CI 用）。
                                          --webp は、WebP 形式のスプライトシート画像もあわせて書き出す（--webp-quality / --webp-mode で品質・圧縮方式を指定可）。
                                          --quantize は、PNG シートを 16〜256 色のインデックス PNG へ減色圧縮する。
                                          --hitboxes は、フレーム別のタイト当たり判定（*.hitboxes.json・カタログ同梱）を書き出す。
                                          --export は、成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す。
                                          --manifest は、--export で書き出した一覧を 1 つの JSON にまとめる。
                                          --codegen は、--export の一覧から TypeScript / Godot 4 GDScript / Unity C# の型付きカタログを自動生成する。
                                          --watch は、グラフと、読み込む画像を監視して、変わったら描き直す（Ctrl+C で終わる）。
                                          --image は、1 つのグラフを、画像ごとに描く（image.load が読む画像を差し替える）
  fxgraph pack <file または フォルダ>... --out <dir> [--name <atlas>] [--format sheet|texturepacker|godot|aseprite|unity]
                        [--variant <名前>:<k>=<v>,...]... [--all-variants] [--trim] [--dedupe] [--webp] [--webp-quality <1-100>] [--webp-mode lossy|near-lossless|lossless] [--quantize <16-256>] [--hitboxes] [--packer shelf|maxrects] [--extrude <px>] [--max-size <n>]
                        [--padding <n>] [--margin <n>] [--pot] [--scale <n>] [--jobs <n>] [--manifest <file>] [--codegen ts|gd|cs [--codegen-out <file>]]
                                          複数グラフを 1 枚（または --max-size 超過時はマルチページ）の共有アトラスへ決定的にパックする
  fxgraph build [fxgraph.config.json] [--target <名前>]... [--jobs <n>] [--no-cache] [--clean-cache] [--strict] [--watch]
                                          プロジェクト設定ファイルに従い、決定的フレームキャッシュ付きで複数ターゲットを一括ビルドする
  fxgraph preview <file または フォルダ>... [--out <file.html>] [--scale <n>] [--title <題名>] [--interactive] [--all-variants] [--variant <名前>:<k>=<v>,...]... [--bg <color>] [--ref <silhouette|PNG|GIF>] [--ref-grid <列>x<行>] [--jobs <n>]
                                          外部通信ゼロの単一 HTML 確認ギャラリー（＋バリアント切替・背景色・参照画像重ね対応プレイグラウンド）を書き出す
  fxgraph diff <before> <after> [--structure] [--out <dir>] [--scale <n>] [--bg <color>] [--json]
  fxgraph diff <file> --set <名前>=<値>... [--structure] [--out <dir>] [--scale <n>] [--bg <color>] [--json]
                                          2 つのグラフ（または --set 前後）の視覚差分シートと統計 JSON を出す（--structure で高速な構造差分のみ表示）
  fxgraph compare <file または フォルダ>... --out <grid.png> [--mode peak|strip] [--all-variants] [--profile default|ui-glass|light-bg] [--cols <n>] [--scale <n>] [--jobs <n>] [--json]
                                          複数エフェクトやバリアントのピーク／代表 4 コマを 1 枚の一覧 PNG へ並べて比較する
  fxgraph optimize <file または フォルダ>... [--threshold <%>] [--collapse-holds] [--write] [--json]
                                          trim / dedupe / 連続同一コマの frameDurations 畳み込みで VRAM・容量を最適化する
  fxgraph score <file または フォルダ>... [--profile default|ui-glass|light-bg] [--min-score <0-100>] [--jobs <n>] [--json]
                                          明暗コントラスト・時間リズム・シルエット明瞭度・余白・連続性を 0〜100 点で定量評価する（--profile ui-glass / light-bg で透明感・白 UI 評価可）
  fxgraph recolor <file> (--theme <属性> | --themes <属性1,...|all> | --palette <#hex,...> | --from-image <png|gif> | --from-chara <hero.chara.json>) [--variant <名前>] [--out <file>] [--write] [--json]
                                          既存グラフの色構造を別属性テーマ・抽出パレット・charagraph キャラ色へ安全に転写する
  fxgraph compose <a.fx.json> <b.fx.json>... --out <merged.fx.json> [--mode screen|add|normal|...] [--delay 0,2,4] [--json]
                                          複数の既存グラフを衝突自動回避＋フレーム遅延＋グループ枠付きで 1 ファイルへ統合する
  fxgraph evolve <file> [--count <1-24>] [--mutate <0.05-1>] [--seed <n>] [--only <p1,p2,...>] [--no-warnings] [--profile default|ui-glass|light-bg] [--out <dir>] [--save-variants <k>] [--jobs <n>] [--json]
                                          params を決定的に変異探索して一括描画・score 採点し、比較シート＆上位 variants を出力する
  fxgraph parametrize <file> [--write | --out <file>] [--json]
                                          直書きの色・主要サイズ・強度・seed を解析し、GUI で調整しやすい params へ自動昇格する
  fxgraph mutate-style <file> --style pixel|anime|painterly|holo|ink [--out <file> | --write] [--json]
                                          既存グラフの末尾へ検証済みスタイル段（ドット絵色トレス・アニメ・油彩・ホログラム・網点）を自動挿入する
  fxgraph fix <file> [--apply] [--out <dir>] [--json]
                                          警告の原因ノードを診断し、CST 修正パッチ案の提示（--apply で適用＆比較シート出力）を行う
  fxgraph snapshot <file または フォルダ>... [--dir <dir>] [--json]
                                          ビジュアル回帰テスト用の基準スナップショットとマニフェストを保存する
  fxgraph verify <file または フォルダ>... [--dir <dir>] [--out <dir>] [--report <file.html>] [--markdown <file.md>] [--update] [--threshold <%>] [--budget <spec>] [--json]
                                          現在の描画結果を基準スナップショットと照合し、差分や予算違反があれば HTML / Markdown レポートを出す（--update で基準更新）
  fxgraph analyze <file.png|file.gif> [--cols <n>] [--rows <n>] [--fps <n>] [--json]
                                          参考 GIF / スプライトシートから尺・パレット・重心軌跡・イベント候補を定量抽出する
  fxgraph draft <out.fx.json> --from-ref <file.gif|file.png> [--preset <名前>] [--embed-image] [--sprite-grid <列>x<行>] [--from-chara <hero.chara.json>] [--fit] [--fit-count <2-12>] [--cols <n>] [--rows <n>] [--fps <n>] [--size <W>x<H>] [--force] [--json]
                                          参考 GIF / スプライトシート / 静止コンセプト PNG から .fx.json たたき台を自動生成する（--embed-image / --sprite-grid で image.atlas 粒子化可）
  fxgraph compile-shader <file> [--target glsl|godot|unity|wgsl|pixi] [--out <file>] [--verify] [--threshold <0-100>] [--json]
                                          ステートレスグラフを Godot 4 / GLSL / Unity HLSL / WebGPU WGSL / PixiJS v8 へ変換・検証する
  fxgraph daemon start|status|stop [--idle <秒>] [--browsers <1-8>] [--json]
                                          ヘッドレス Chromium ワーカーをローカル常駐させて連続 render を高速化する
  fxgraph clean <file または フォルダ>... [--write] [--no-layout] [--no-groups] [--json]
                                          未使用ノード・未使用 params・孤立 layout / groups を CST 編集で安全に整理する
  fxgraph nodes [<type>] [--json] [--all] ノードの一覧、または 1 ノードの詳細。--all は全ノードの詳細
  fxgraph part list <file> [--json]       ファイル内の部品（parts）の一覧
  fxgraph part import <target> <source> <partName> [--as <別名>] [--force]
                                          別ファイルの部品を <target> へ取り込む
  fxgraph part extract <file> [partName] (--nodes <id1,id2,...> | --auto) [--label <表示名>] [--write] [--json]
                                          既存グラフのノード群を parts.<partName> へ安全に抽出して 1 ノードへ置き換える
  fxgraph editor <file または フォルダ> [--port <n>] [--ref <silhouette|PNG|GIF>] [--ref-grid <列>x<行>] [--no-open]
                                          エディタのサーバーを起動する。ファイルの変更を監視し、ブラウザへ反映する

終了コード: 0 成功、1 入力の誤り（検証エラー、引数、ファイル、--strict の警告）、2 描画時のエラー`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "validate":
      return runValidate(rest);
    case "lint":
      return runLint(rest);
    case "info":
      return runInfo(rest);
    case "init":
      return runInit(rest);
    case "audit":
      return runAudit(rest);
    case "build":
      return runBuild(rest);
    case "doctor":
      return runDoctor(rest);
    case "set":
      return runSet(rest);
    case "render":
      return runRender(rest);
    case "pack":
      return runPack(rest);
    case "preview":
      return runPreview(rest);
    case "diff":
      return runDiff(rest);
    case "compare":
      return runCompare(rest);
    case "optimize":
      return runOptimize(rest);
    case "score":
      return runScore(rest);
    case "recolor":
      return runRecolor(rest);
    case "compose":
      return runCompose(rest);
    case "compile-shader":
      return runCompileShader(rest);
    case "daemon":
      return runDaemon(rest);
    case "evolve":
      return runEvolve(rest);
    case "parametrize":
      return runParametrize(rest);
    case "mutate-style":
      return runMutateStyle(rest);
    case "fix":
      return runFix(rest);
    case "snapshot":
      return runSnapshot(rest);
    case "verify":
      return runVerify(rest);
    case "analyze":
      return runAnalyze(rest);
    case "draft":
      return runDraft(rest);
    case "clean":
      return runClean(rest);
    case "nodes":
      return runNodes(rest);
    case "presets":
      return runPresets(rest);
    case "part":
      return runPart(rest);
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
      throw new CliError("E_ARGS", command, `"${command}" というコマンドはありません。`, "init、new、presets、validate、lint、info、audit、build、doctor、set、render、pack、preview、diff、optimize、score、recolor、compose、compile-shader、daemon、evolve、parametrize、mutate-style、fix、snapshot、verify、analyze、draft、clean、nodes、part、editor のどれかを使う。");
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
    const hint = error.message.includes("--bg") ? "色は `--bg '#ffffff'` のように引用符で囲む（# 以降がシェルのコメントになるため）。" : "`fxgraph --help` で使い方を確認する。";
    console.error(formatIssue({ severity: "error", code: "E_ARGS", path: "", message: `引数が正しくありません: ${error.message}`, hint }));
    process.exitCode = 1;
  } else {
    console.error(formatIssue({ severity: "error", code: "E_INTERNAL", path: "", message: error instanceof Error ? (error.stack ?? error.message) : String(error) }));
    process.exitCode = 2;
  }
}
