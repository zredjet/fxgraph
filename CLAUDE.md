# fxgraph

2Dゲーム用のエフェクト作成と画像加工を、ノードグラフで行うツール。
Claude（CLI 経由）と人間（GUI エディタ経由）が、同じグラフファイルを編集する。

- 仕様: `docs/SPEC.md`。形式、ノード、CLI のここの定義を正式とする。実装や仕様判断の前に読む
- 進め方と完了条件: `docs/ROADMAP.md`
- ノードの一覧: `docs/NODES.md`（ノード定義から生成する）
- エフェクトを作る手順とレシピ: `skills/fxgraph/SKILL.md`。このリポジトリでエフェクトを作るときも、これに従う

## 現在のフェーズ

Phase 4（ゲーム連携）は終えた。2026-11-14 に人間の指示で着手し、作る物は同日に出そろい、完了条件の 2 つは 2026-12-05 に人間が OK と判定した（ROADMAP の Phase 4、SPEC 14.6）。
取り込み形式を作るエンジンは、人間が 2026-11-14 に決めた（Godot 4 と、Web の Phaser、PixiJS）。完了条件は、確認用の小さいゲームを、このリポジトリの隣のフォルダに作って確認した（場所は `../fxgraph-demo-game`、SPEC 14.6「確認用のゲーム」）。
成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す（`render --export`、`--format`）、ファイルを監視して書き出し直す（`render --watch`）、複数画像への一括適用（`render --image`）、プリセット集（`skills/fxgraph/presets/`）を実装した。MCP サーバーは、CLI とスキルだけで足りるため作らない（人間が決定）。
サンプル集の十字 16 個（`samples/`）も、2026-12-05 に人間が OK と判定した（ROADMAP の「サンプル集」）。さらに同日以降、Wave 1〜21 に続き、Wave 22（ノード単位差分キャッシュによる上流スキップ再描画、`color.paletteSwap`/`quantize` の LUT 化、`shape.border` 追加で計 110 ノード、`image.load` の `playback`/`speed`/`startFrame`、`sim.*` デバッグ可視化オーバーレイ、座標ピン留め付き AI レビュー指示、`compile-shader --target wgsl|pixi --verify`、`fxgraph init`、`evolve --only`/`--no-warnings`、`samples/` +15 本で計 76 プリセット）を実装し終えた。
2027-01-01 に、人間の指示で、連番のノード `image.flipbook`（計 111 ノード。塊 1 個の一生を連番に描き、粒として時間差で再生する。規則は SPEC 14.7）を追加した。見本 `samples/burst-water-flipbook.fx.json` と `samples/burst-poison-flipbook.fx.json`（計 78 プリセット）は、人間がまだ判定していない。
同じ日に、人間の指示で、立体のノード `image.volume`（計 112 ノード。断面の絵を縦に積み、光と影をつけて斜めから描く。規則は SPEC 14.8）と、断面の高さを表す式の名前 `z`、警告 `W_SLICE_CLIPPED` を追加した。見本は `examples/volume-blast.fx.json` だけで、サンプル集（`samples/`）には追加しない（人間が決定）。
Phase 3（表現力）は終えた。状態を持つノード（`particle.simulate`、`filter.trail`。規則は SPEC 14.2、ノードごとの式は SPEC 8.5）、曲線とグラデーションのハンドル（SPEC 14.3）、粒の補助線（SPEC 14.4）、サブグラフ（部品。形式は SPEC 2.6、画面は SPEC 14.5）を、2026-11-14 に作った。完了条件と、人間が確認した内容は、ROADMAP の Phase 3。
サンプル集（属性と、動きの型を軸にした、見本の集まり）は、エディタの作業と並行して進める。軸は、人間が 2026-11-14 に決めた（動きの型 7 つと、属性 10 個。最初は、十字に 16 個。ROADMAP の「サンプル集」）。見本は、`samples/` に置く（人間が、同じ日に決めた）。作った見本と、人間が絵を見たかは、ROADMAP の「サンプル集」の「作る順」。
Phase 2（エディタ）は終えた。画面（`packages/editor`）は 2026-11-13 に実装し、人間が確認した（「基本的に OK」。ROADMAP の Phase 2）。設計キャンバスにない操作（行を消す、`comment` と `description` を修正する、複数のノードをまとめて扱う）と、Aizome のフォントのファイルは、人間の指示で 2026-11-14 に追加した。
画面は、SPEC 14.1 と 14.3〜14.5 の「画面の設計」に従う。実装のときに決めた細部は、それぞれの「画面の実装」。設計にない画面や操作を追加するときは、先に人間へ確認する。
Phase 0 と Phase 1 の結果は `docs/PHASE0_REPORT.md` と `docs/PHASE1_REPORT.md`。
フェーズが進んだらこの節を書き換える。

## 設計の柱

次の 5 つは変えない。変える必要が出たら、実装する前に人間へ確認する。

1. グラフファイル（`*.fx.json`）が唯一の正式なデータとする。Claude も GUI もこのファイルを読み書きするだけで、ほかに状態を持たない。
2. Claude が結果を見られる。`render` は全フレームを 1 枚に並べたコンタクトシート PNG を必ず出力する。
3. 決定的である。同じグラフと同じ実行環境なら、出力は 1 バイトも変わらない。
4. ノード定義は 1 か所。検証、ノード一覧、GUI のインスペクタはすべてノード定義から生成する。
5. 調整用の値は `params` に出す。人間が後から修正するときは、まず `params` のスライダーで済むようにする。

## 構成

| 場所 | 役割 | 制約 |
|---|---|---|
| `packages/core/src/graph` | グラフの型、検証、値の解決、評価順の決定 | 純粋な TypeScript。Node でもブラウザでも動く |
| `packages/core/src/render` | WebGL2 レンダラ | ブラウザ専用。Node の API を使わない |
| `packages/core/src/nodes` | ノード定義（1 ノード 1 ファイル） | 定義の形式は SPEC 7 章 |
| `packages/core/src/edit` | エディタの画面に依らない部分。書き戻し、編集の操作、自動配置 | 純粋な TypeScript。変える値の文字だけを置き換える（SPEC 14.1） |
| `packages/cli` | `fxgraph` コマンド | Playwright でヘッドレス Chromium を起動し、core のレンダラを実行する |
| `packages/cli/src/editor` | `fxgraph editor` のサーバーと、画面を読み込むページ | 127.0.0.1 でだけ待ち受ける。状態はファイルにしか持たない |
| `packages/editor` | GUI エディタの画面（React、React Flow） | ブラウザ専用。状態はファイルにしか持たない。編集は `core/src/edit` の操作を通す。外部から何も読み込まない。色や余白は Aizome のトークンを使う。フォント（`src/aizome/fonts/`）は、内容も名前も変えない（SPEC 14.1） |
| `examples/` | サンプルのグラフと基準画像 | ノードごとに最低 1 つ。`recipe-*.fx.json` はスキルのレシピの原本 |
| `samples/` | サンプル集の見本（ROADMAP の「サンプル集」） | 名前は `<型>-<属性>.fx.json`。基準画像を持たない。テストは、名前と検証だけを確認する。スキルのプリセットの原本（`pnpm skill:sync` で、スキルへコピーする） |
| `skills/fxgraph/` | スキル（手順、形式の説明、レシピ、プリセット） | このフォルダだけで閉じる。ゲーム側のリポジトリの `.claude/skills/` へ、フォルダごと持ち出す |

言語は TypeScript（strict）、パッケージ管理は pnpm workspaces、テストは Vitest。

## コマンド

pnpm が入っていなければ、Node 同梱の corepack で有効にする（`corepack enable pnpm`）。

```sh
pnpm install
pnpm --filter fxgraph exec playwright install --only-shell chromium   # 初回だけ。ヘッドレス Chromium を入れる
pnpm build                                         # バンドル（esbuild。CLI、レンダラ、エディタの画面）と型検査を並列実行
pnpm typecheck                                     # 型検査だけ（5 プロジェクト並列）
pnpm test                                          # バンドル、型検査、全テスト。描画のテストはヘッドレス Chromium を使う
pnpm test:unit                                     # ブラウザ不要の単体テストのみ（core / editor / CLI エンコーダ等、数秒で完了）
pnpm test:cli                                      # CLI 検証・サンプル検査テストのみ（ブラウザ不要）
pnpm test:render                                   # 描画・状態ノード・Wave 統合テストのみ（共有テスト用常駐デーモン経由）
pnpm test:editor                                   # エディタ関連テストのみ（サーバー／編集／CLI 連携＋ヘッドレス Chromium 画面 E2E）
UPDATE_EXPECTED=1 pnpm test                        # 基準画像（examples/expected/）を作り直す
pnpm docs:nodes                                    # docs/NODES.md を作り直す
pnpm skill:sync                                    # スキルのレシピを examples/recipe-*.fx.json から、プリセットと一覧を samples/ からコピーする
pnpm build:playground                              # サーバー不要・外部 URL ゼロの静的 Web プレイグラウンドを out/playground/ へ出力
pnpm fxgraph init out/my-game --target godot|unity|phaser|pixi|web-ui [--force] [--json]  # ターゲット別の設定・ディレクトリ・予算・初期サンプル・CI テンプレートを安全に生成
pnpm fxgraph new out/try/spark.fx.json             # テンプレートを作る（--template loop、--from <プリセット|レシピ|パス>、--set 名前=値、--image <png>）
pnpm fxgraph presets [検索語]                      # 組み込みプリセット・レシピの一覧・検索
pnpm fxgraph validate examples/shockwave.fx.json
pnpm fxgraph info examples/hex-glitch.fx.json [--json | --mermaid]       # ブラウザなしで構造・コスト・params 使用箇所・Mermaid 図を表示
pnpm fxgraph set out/try/spark.fx.json color='#3090ff' canvas.refSize=256x144 canvas.size=512x288  # params や canvas.*（refSize 含む）を CST パッチで安全に書き換える
pnpm fxgraph render examples/shockwave.fx.json    # out/shockwave/ に出力（--out-dir <baseDir>、--show-anchor、--show-events、--diagnose、--disable <id>、--all-variants、--webp --webp-quality 80 --webp-mode lossy|near-lossless|lossless 可）
pnpm fxgraph render examples/wrap-aura.fx.json --ref silhouette   # 参照キャラ（silhouette または PNG）をコンタクトシートに重ねて確認
pnpm fxgraph render examples/shockwave.fx.json --node ring   # 途中のノードの出力を描く
pnpm fxgraph render examples/shockwave.fx.json --set power=2 # params を一時的に変えて描く（ファイルは変えない）
pnpm fxgraph render examples/trim-additive.fx.json --sweep bounds --strict # params の境界を一括検証し、警告があれば終了コード 1（CI 用）
pnpm fxgraph render examples/tonemap-bloom.fx.json --all-variants --export <ゲームの素材のフォルダ> --format godot --manifest <manifest.json> --codegen gd --runtime --flow --hitboxes --quantize 128  # 成果物＋型付きカタログ＆ゼロ依存プレイヤー（ts/gd/cs）＋モーションベクター＆補間シェーダ＋当たり判定 JSON＋減色 PNG を書き出す（--format godot|unity|texturepacker|aseprite|sheet、--variant / --all-variants / --webp / --jobs 可）
pnpm fxgraph compile-shader examples/card-border-trace.fx.json --target godot|glsl|unity|wgsl|pixi [--out <file>] [--verify] [--threshold <%>] [--json]  # ステートレスなグラフをネイティブシェーダへ変換し、--verify で実描画ピクセル一致／WGSL 構造を自動検証
pnpm fxgraph daemon start|status|stop [--browsers <1-8>] [--json]  # 常駐 Chromium レンダラを起動・確認・停止（WebGL2 シェーダー再利用＋マルチブラウザプールで連続 render/score 等を高速化）
pnpm fxgraph pack examples/sunburst-rim.fx.json --all-variants --out out/atlas --name orbs --format texturepacker --trim --extrude 2 --packer maxrects --dedupe --max-size 2048 --hitboxes --quantize 128 --webp --jobs 2 --codegen cs  # 複数グラフやバリアントを統合アトラスへ棚詰め（MaxRects・エッジ押し出し・自動マルチページ分割・重複排除・同期法線／発光・当たり判定・減色 PNG・WebP・Unity C#/Godot 対応）
pnpm fxgraph build [fxgraph.config.json] [--target <名前>] [--jobs <1-8>] [--no-cache] [--clean-cache] [--strict] [--watch]  # プロジェクト設定に従い export/pack/shader ターゲットをフレームキャッシュ・並列描画・マルチ解像度 scales LOD 付きで一括ビルド
pnpm fxgraph optimize samples [--threshold 5] [--collapse-holds] [--write] [--json]  # trim/dedupe 削減試算と連続同一フレームの frameDurations 圧縮
pnpm fxgraph score samples [--profile default|ui-glass|light-bg] [--min-score 75] [--jobs 2] [--json]      # 5 軸 100 点定量品質評価（明暗・リズム・明瞭度・構図・連続性）＋S〜D グレード＋改善提案
pnpm fxgraph recolor out/try/spark.fx.json --theme ice [--variant ice] [--themes ice,thunder,poison|all] [--from-chara hero.chara.json] [--out out/ice.fx.json | --write]  # 10 テーマ（複数テーマ一括 variants 生成可）・パレット・参照画像・charagraph から一括カラーリマッピング
pnpm fxgraph compare samples --out out/compare.png [--mode peak|strip] [--all-variants] [--cols 4] [--scale 1] [--jobs 2] [--json]  # 複数グラフやバリアントを 1 枚の並列比較グリッド（暗・明 PNG＋JSON）へ決定的に合成
pnpm fxgraph mutate-style out/try/spark.fx.json --style pixel|anime|painterly|holo|ink [--out out/styled.fx.json | --write] [--json]  # 既存グラフの出力直前に画風変換チェーンを自動挿入して一括スタイライズ
pnpm fxgraph compose a.fx.json b.fx.json --out out/merged.fx.json [--mode add] [--delay 0,3] [--json]  # 複数グラフを遅延・合成モード付きで 1 つのグラフへ自動合成
pnpm fxgraph evolve out/try/spark.fx.json --count 6 --mutate 0.3 --seed 1 [--only p1,p2] [--no-warnings] [--save-variants 2] [--jobs 2] [--json]  # params を決定的に変異させ自動採点ランキング＆上位を variants へ保存（--only で対象絞り込み、--no-warnings で警告候補除外）
pnpm fxgraph parametrize out/try/spark.fx.json [--write | --out out/p.fx.json] [--json]  # 直書きの色・数値・シードを解析し未定義 params へ自動昇格
pnpm fxgraph draft out/try/draft.fx.json --from-ref ref.gif [--embed-image] [--sprite-grid 4x2] [--from-chara hero.chara.json] [--cols 4 --rows 4] [--preset <名>] [--fit --fit-count 6] [--json]  # 参照 GIF/PNG を解析し最適プリセットへ転写（--embed-image/--sprite-grid で image.atlas 粒子 VFX 化、--fit で変異フィッティング）
pnpm fxgraph lint samples [--strict] [--json]                         # ブラウザ不要の静的リント（ループ周期性・params 範囲・直書き色・未使用要素）
pnpm fxgraph audit samples --strict [--bounds] [--budget max-vram=1MB,max-bytes=256KB,max-frames=16] [--json]  # プロジェクト全体の検証・描画警告・境界スイープ・アセット予算・--trim 削減率を一括監査
pnpm fxgraph fix out/try/spark.fx.json [--apply] [--out out/fix]  # 描画警告を自動診断して CST 修正パッチを提案・適用し前後比較シートを出力
pnpm fxgraph snapshot samples [--dir .fxgraph-snapshots]          # プロジェクト全体の回帰テスト用スナップショット基準を保存
pnpm fxgraph verify samples [--dir .fxgraph-snapshots] [--budget ...] [--report out/verify.html] [--markdown out/verify.md] [--update]  # 基準とピクセル比較＋予算検査し、HTML/PR 用 Markdown レポート出力＆--update で基準一括更新
pnpm fxgraph analyze ref.gif [--cols 4 --rows 4 --fps 24] [--json] # 参照 GIF / PNG / シートを定量解析（パレット・重心軌跡・ピークフレーム・ループ連続性）
pnpm fxgraph clean samples [--write] [--no-layout] [--no-groups]  # 未接続ノード・未使用 params・孤立 layout/groups を CST 編集で安全に掃除
pnpm fxgraph doctor [--json]                             # Node・登録ノード・バンドル・フォント・ヘッドレス Chromium WebGL2/RGBA16F 環境を診断
pnpm fxgraph preview examples/ribbon-slash.fx.json --interactive --all-variants --bg '#fafbfd' --ref silhouette --out out/gallery.html  # 外部 URL ゼロの HTML ギャラリー＆クリック発射プレイグラウンドを生成
pnpm fxgraph diff examples/shockwave.fx.json --set color='#3090ff' # 2 ファイル、または --set 前後の視覚差分シートと diff.json を出力（--structure でブラウザレス構造差分）
pnpm fxgraph render samples --watch                # フォルダのグラフを全部描き、変わったら描き直す（Ctrl+C で終わる。--export と一緒に使う）
pnpm fxgraph render examples/sprite-recolor.fx.json --image <PNG のフォルダ>   # 1 つのグラフを、画像ごとに描く（image.load が読む画像を差し替える）
pnpm fxgraph nodes                                 # ノード一覧
pnpm fxgraph nodes shape.ring                      # 1 ノードの詳細（種類をいくつでも並べて書ける）
pnpm fxgraph part list examples/parts.fx.json      # グラフ内の部品（parts）の一覧
pnpm fxgraph part import target.fx.json source.fx.json orb [--as <別名>] [--force]  # 別ファイルの部品を取り込む
pnpm fxgraph part extract out/try/fx.fx.json [partName] (--nodes a,b,c | --auto) [--write] [--json]  # まとまったノード群を parts.<partName> へ安全に抽出する
pnpm fxgraph editor out/try/spark.fx.json          # エディタを起動して、ブラウザで開く（フォルダ指定でファイル切替可、--ref silhouette|<png>、--no-open 可）
FXGRAPH_EDITOR_DEV=1 pnpm build                    # エディタの画面を、縮めずに、React の開発用の検査つきでまとめる（不具合を調べるとき）
```

- `pnpm fxgraph` は、ソースがバンドルより新しければ、まとめ直してから実行する。ノード定義やエディタの画面を修正した後に `pnpm build` を挟まなくてよい。
- 基準画像は、コンタクトシートを Read で確認してから作り直す。
- `render` は、コンタクトシートを暗い背景（`*.contact.png`）と明るい背景（`*.contact.light.png`）の 2 枚出す。両方を見る。
- `editor` は、開いたファイルへ、編集のたびに書き戻す。`examples/` のグラフを試しに直すときは、`out/` へコピーしてから開く（見本と基準画像が食い違って、テストが落ちる）。

## 作業のルール

- 描画に関わる変更をしたら `render` を実行し、出力されたコンタクトシート PNG を Read で開いて確認する。テストが通っただけでは完了にしない。
- エディタの画面を変えたら、ヘッドレス Chromium で画面を開いてスクリーンショットを撮り、Read で開いて、設計キャンバスの絵と見比べる。
  `EDITOR_SCREENSHOT=out/editor pnpm test:editor`（または特定画面だけなら `EDITOR_SCREENSHOT=out/editor pnpm exec vitest run packages/cli/test/editor.test.ts`）で、`out/editor-tune.png` などが出る。
- ノードを追加・変更するときは、定義ファイル、`examples/` のグラフ、テストをまとめて更新する。`docs/NODES.md` は生成物なので手で編集しない（`pnpm docs:nodes`）。
- 形式、ノード、CLI を変えたら、スキル（`skills/fxgraph/`）の説明も同じ変更の中で修正する。レシピ（`examples/recipe-*.fx.json`）か、サンプル集（`samples/`）を変えたら `pnpm skill:sync`。
- 仕様と実装が食い違ったら、どちらを正しいとするか決め、同じ変更の中で `docs/SPEC.md` を修正する。理由を SPEC 末尾の「決定の記録」に 1 行追加する。
- SPEC に書かれていない細部は自分で決めてよい。決めた内容は SPEC に追記する。
- 依存パッケージを入れるときは、最新の安定版と現行のドキュメントを確認する。記憶に頼らない。
- 現在のフェーズにない機能は作らない。必要だと思ったら提案にとどめる。
- エフェクトの見本を作っていて、ノードが足りないと分かったら、その場では作らない。`docs/ROADMAP.md` の「ノードと機能の追加の候補」に追加する（人間の指示、2026-11-14）。

## 規約

- `any` を使わない。型で表せない箇所は理由をコメントに書く。
- ノードの実装で `Math.random`、`Date`、`performance.now` を使わない。乱数は `seed` から整数ハッシュで作る（SPEC 6 章）。
- 状態を持つノード（SPEC 14.2）は、`ctx.state` を書き換えない。次の状態を新しく作って、`ctx.setState` で渡す。あるフレームの絵が、描く順で変わらないことを、テスト（`packages/cli/test/stateful.test.ts`）で確認する。
- CLI のエラーは「コード（英語の定数）、場所、メッセージ（日本語）、修正方法」の 4 点を出す（SPEC 10 章）。
- ヘッドレスブラウザで開くのはローカルのバンドルだけ。外部の URL を読み込まない。
