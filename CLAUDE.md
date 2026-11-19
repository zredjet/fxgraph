# fxgraph（仮称）

2Dゲーム用のエフェクト作成と画像加工を、ノードグラフで行うツール。
Claude（CLI 経由）と人間（GUI エディタ経由）が、同じグラフファイルを編集する。

- 仕様: `docs/SPEC.md`。形式、ノード、CLI の定義はここが正。実装や仕様判断の前に読む
- 進め方と完了条件: `docs/ROADMAP.md`
- ノードの一覧: `docs/NODES.md`（ノード定義から生成する）
- エフェクトを作る手順とレシピ: `skills/fxgraph/SKILL.md`。このリポジトリでエフェクトを作るときも、これに従う
- 構成図（人間向け）: https://claude.ai/artifact/CmHbxKP8cDz928eJX8bV32

名称 `fxgraph` と拡張子 `.fx.json` は仮。変えるときは全ファイルで一括して変える。

## 現在のフェーズ

Phase 4（ゲーム連携）。2026-11-14 に、人間の指示で着手した。作るものは、ROADMAP の Phase 4。進め方、決めたこと、作ったものは、SPEC 14.6。
取り込み形式を作るエンジンは、人間が 2026-11-14 に決めた（Godot 4 と、Web の Phaser、PixiJS）。完了条件は、確認用の小さいゲームを、このリポジトリの隣のフォルダに作って確かめる（人間が、同じ日に決めた）。場所は `../fxgraph-demo-game`（SPEC 14.6「確認用のゲーム」）。
成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す（`render --export`、`--format`）のは、同じ日に作った。Phaser、PixiJS、Godot の 3 つとも、確認用のゲームで再生を確かめた（Godot は、Homebrew で入れた 4.7.2）。ファイルを見張って、書き出し直す（`render --watch`）のも、同じ日に作った。エディタの画面で直すと、3 つのエンジンに反映されることを、確認用のゲームで確かめた（画面を操作したのは、スクリプト。人間は、まだ確かめていない）。
完了条件の 1 つ目（頼んでから、ゲームの中で再生されるまで）は、確認用のゲームで、別の Claude に 1 題頼んで確かめた（同じ日。人間は、まだ、絵と動きを見ていない）。複数画像への一括適用（`render --image`）も、同じ日に作った。
プリセット集は、サンプル集を、スキルと一緒に持ち出せるようにしたもの（人間が、同じ日に決めた。`skills/fxgraph/presets/`。SPEC 14.6「プリセット集」）。同じ日に作った。
残りは、MCP の要否（SPEC 14.6「進め方」の 7。Claude の見立ては「要らない」。人間は、まだ決めていない）と、人間の確認（完了条件の 2 つ、サンプル集の絵）。
MCP サーバーは、CLI とスキルで足りていれば作らない。要るかどうかは、確認用のゲームで一続きに動かしてから決める。
Phase 3（表現力）は終えた。状態を持つノード（`particle.simulate`、`filter.trail`。規則は SPEC 14.2、ノードごとの式は SPEC 8.5）、曲線と色の帯のつまみ（SPEC 14.3）、粒の補助線（SPEC 14.4）、サブグラフ（部品。形式は SPEC 2.6、画面は SPEC 14.5）を、2026-11-14 に作った。完了条件と、人間が確かめた内容は、ROADMAP の Phase 3。
サンプル集（属性と、動きの型を軸にした、見本の集まり）は、エディタの作業と並行して進める。軸は、人間が 2026-11-14 に決めた（動きの型 7 つと、属性 10 個。最初は、十字に 16 個。ROADMAP の「サンプル集」）。見本は、`samples/` に置く（人間が、同じ日に決めた）。作った見本と、人間が絵を見たかは、ROADMAP の「サンプル集」の「作る順」。
Phase 2（エディタ）は終えた。画面（`packages/editor`）は 2026-11-13 に実装し、人間が確かめた（「基本的に OK」。ROADMAP の Phase 2）。設計キャンバスにない操作（行を消す、`comment` と `description` を直す、複数のノードをまとめて扱う）と、Aizome の書体のファイルは、人間の指示で 2026-11-14 に足した。
画面は、SPEC 14.1 と 14.3〜14.5 の「画面の設計」と、14.1 に URL のある設計キャンバスに従う。実装のときに決めた細部は、それぞれの「画面の実装」。設計にない画面や操作を足すときは、先に人間へ確認する。
Phase 0 と Phase 1 の結果は `docs/PHASE0_REPORT.md` と `docs/PHASE1_REPORT.md`。
フェーズが進んだらこの節を書き換える。

## 設計の柱

次の 5 つは変えない。変える必要が出たら、実装する前に人間へ確認する。

1. グラフファイル（`*.fx.json`）が唯一の正。Claude も GUI もこのファイルを読み書きするだけで、ほかに状態を持たない。
2. Claude が結果を見られる。`render` は全フレームを 1 枚に並べたコンタクトシート PNG を必ず出力する。
3. 決定的である。同じグラフと同じ実行環境なら、出力は 1 バイトも変わらない。
4. ノード定義は 1 か所。検証、ノード一覧、GUI のインスペクタはすべてノード定義から生成する。
5. 調整用の値は `params` に出す。人間が後から直すときは、まず `params` のスライダーで済むようにする。

## 構成

| 場所 | 役割 | 制約 |
|---|---|---|
| `packages/core/src/graph` | グラフの型、検証、値の解決、評価順の決定 | 純粋な TypeScript。Node でもブラウザでも動く |
| `packages/core/src/render` | WebGL2 レンダラ | ブラウザ専用。Node の API を使わない |
| `packages/core/src/nodes` | ノード定義（1 ノード 1 ファイル） | 定義の形式は SPEC 7 章 |
| `packages/core/src/edit` | エディタの画面に依らない部分。書き戻し、編集の操作、自動配置 | 純粋な TypeScript。変える値の文字だけを置き換える（SPEC 14.1） |
| `packages/cli` | `fxgraph` コマンド | Playwright でヘッドレス Chromium を起動し、core のレンダラを実行する |
| `packages/cli/src/editor` | `fxgraph editor` のサーバーと、画面を読み込むページ | 127.0.0.1 でだけ待ち受ける。状態はファイルにしか持たない |
| `packages/editor` | GUI エディタの画面（React、React Flow） | ブラウザ専用。状態はファイルにしか持たない。編集は `core/src/edit` の操作を通す。外部から何も読み込まない。色や余白は Aizome のトークンを使う。書体（`src/aizome/fonts/`）は、中身も名前も変えない（SPEC 14.1） |
| `examples/` | サンプルのグラフと基準画像 | ノードごとに最低 1 つ。`recipe-*.fx.json` はスキルのレシピの原本 |
| `samples/` | サンプル集の見本（ROADMAP の「サンプル集」） | 名前は `<型>-<属性>.fx.json`。基準画像を持たない。テストは、名前と検証だけを確かめる。スキルのプリセットの原本（`pnpm skill:sync` で、スキルへ写す） |
| `skills/fxgraph/` | スキル（手順、形式の説明、レシピ、プリセット） | このフォルダだけで閉じる。ゲーム側のリポジトリの `.claude/skills/` へ、フォルダごと持ち出す |

言語は TypeScript（strict）、パッケージ管理は pnpm workspaces、テストは Vitest。

## コマンド

pnpm が入っていなければ、Node 同梱の corepack で有効にする（`corepack enable pnpm`）。

```sh
pnpm install
pnpm --filter fxgraph exec playwright install --only-shell chromium   # 初回だけ。ヘッドレス Chromium を入れる
pnpm build                                         # バンドル（esbuild。CLI、レンダラ、エディタの画面）と型検査
pnpm typecheck                                     # 型検査だけ
pnpm test                                          # バンドル、型検査、全テスト。描画のテストはヘッドレス Chromium を使う
UPDATE_EXPECTED=1 pnpm test                        # 基準画像（examples/expected/）を作り直す
pnpm docs:nodes                                    # docs/NODES.md を作り直す
pnpm skill:sync                                    # スキルのレシピを examples/recipe-*.fx.json から、プリセットと一覧を samples/ から写す
pnpm fxgraph new out/try/spark.fx.json             # ひな形を作る（--template loop、--image <png>）
pnpm fxgraph validate examples/shockwave.fx.json
pnpm fxgraph render examples/shockwave.fx.json    # out/shockwave/ に出力
pnpm fxgraph render examples/shockwave.fx.json --node ring   # 途中のノードの出力を描く
pnpm fxgraph render examples/shockwave.fx.json --set power=2 # params を一時的に変えて描く（ファイルは変えない）
pnpm fxgraph render examples/shockwave.fx.json --export <ゲームの素材のフォルダ> --format godot   # 成果物を、取り込み形式で書き出す（texturepacker、sheet もある）
pnpm fxgraph render samples --watch                # フォルダのグラフを全部描き、変わったら描き直す（Ctrl+C で終わる。--export と一緒に使う）
pnpm fxgraph render examples/sprite-recolor.fx.json --image <PNG のフォルダ>   # 1 つのグラフを、画像ごとに描く（image.load が読む画像を差し替える）
pnpm fxgraph nodes                                 # ノード一覧
pnpm fxgraph nodes shape.ring                      # 1 ノードの詳細（種類をいくつでも並べて書ける）
pnpm fxgraph editor out/try/spark.fx.json          # エディタを起動して、ブラウザで開く（--no-open で開かない。Ctrl+C で終わる）
FXGRAPH_EDITOR_DEV=1 pnpm build                    # エディタの画面を、縮めずに、React の開発用の検査つきでまとめる（不具合を調べるとき）
```

- `pnpm fxgraph` は、ソースがバンドルより新しければ、まとめ直してから実行する。ノード定義やエディタの画面を直した後に `pnpm build` を挟まなくてよい。
- 基準画像は、コンタクトシートを Read で確認してから作り直す。
- `render` は、コンタクトシートを暗い背景（`*.contact.png`）と明るい背景（`*.contact.light.png`）の 2 枚出す。両方を見る。
- `editor` は、開いたファイルへ、編集のたびに書き戻す。`examples/` のグラフを試しに直すときは、`out/` へ写してから開く（見本と基準画像が食い違って、テストが落ちる）。

## 作業のルール

- 描画に関わる変更をしたら `render` を実行し、出力されたコンタクトシート PNG を Read で開いて確認する。テストが通っただけでは完了にしない。
- エディタの画面を変えたら、ヘッドレス Chromium で画面を開いてスクリーンショットを撮り、Read で開いて、設計キャンバスの絵と見比べる。
  `EDITOR_SCREENSHOT=out/editor pnpm exec vitest run packages/cli/test/editor.test.ts` で、`out/editor-tune.png` などが出る。
- ノードを追加・変更するときは、定義ファイル、`examples/` のグラフ、テストをまとめて更新する。`docs/NODES.md` は生成物なので手で編集しない（`pnpm docs:nodes`）。
- 形式、ノード、CLI を変えたら、スキル（`skills/fxgraph/`）の説明も同じ変更の中で直す。レシピ（`examples/recipe-*.fx.json`）か、サンプル集（`samples/`）を変えたら `pnpm skill:sync`。
- 仕様と実装が食い違ったら、どちらを正とするか決め、同じ変更の中で `docs/SPEC.md` を直す。理由を SPEC 末尾の「決定の記録」に 1 行足す。
- SPEC に書かれていない細部は自分で決めてよい。決めた内容は SPEC に書き足す。
- 依存パッケージを入れるときは、最新の安定版と現行のドキュメントを確認する。記憶に頼らない。
- 現在のフェーズにない機能は作らない。必要だと思ったら提案にとどめる。
- エフェクトの見本を作っていて、ノードが足りないと分かったら、その場では作らない。`docs/ROADMAP.md` の「ノードと機能の追加の候補」に足す（人間の指示、2026-11-14）。

## 規約

- `any` を使わない。型で表せない箇所は理由をコメントに書く。
- ノードの実装で `Math.random`、`Date`、`performance.now` を使わない。乱数は `seed` から整数ハッシュで作る（SPEC 6 章）。
- 状態を持つノード（SPEC 14.2）は、`ctx.state` を書き換えない。次の状態を新しく作って、`ctx.setState` で渡す。あるフレームの絵が、描く順で変わらないことを、テスト（`packages/cli/test/stateful.test.ts`）で確かめる。
- CLI のエラーは「コード（英語の定数）、場所、メッセージ（日本語）、直し方」の 4 点を出す（SPEC 10 章）。
- ヘッドレスブラウザで開くのはローカルのバンドルだけ。外部の URL を読み込まない。
