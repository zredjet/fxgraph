---
name: fxgraph
description: 2D ゲーム用のエフェクト（爆発、斬撃、ヒット、煙、オーラ、魔法陣など）を作るとき、既存のスプライトを加工するとき（アウトライン、ヒットフラッシュ、色替え）、fxgraph のグラフファイル（*.fx.json）を読み書きするときに使う。グラフを書き、描画し、画像を見て修正する手順と、レシピを収める。
---

# fxgraph でエフェクトを作る

fxgraph は、ノードグラフを書いた JSON（`*.fx.json`）から、スプライトシートを描き出すツール。
グラフを書くのはあなたで、後から人間が GUI で開いて調整する。同じファイルを両者が編集する。

あなたの仕事は、**描画した画像を自分の目で見て、使える絵になるまで修正する**こと。`validate` が通っただけ、`render` が成功しただけでは終わりではない。

このフォルダにあるもの:

| ファイル | 内容 |
|---|---|
| `SKILL.md` | 手順、絵作りの考え方、失敗の修正方法（このファイル） |
| `format.md` | グラフファイルの書き方（値、アニメーション、式、色の式、部品、座標と単位）。**グラフを書く前に読む** |
| `recipes/*.fx.json` | そのまま描画できるレシピ（爆発、斬撃、ヒット、煙、オーラ、魔法陣、砕ける結晶）。作り方の見本 |
| `presets.md` | プリセットの一覧。動きの型（放射、収束、線、上昇、落下、回転、滞留）と、属性（火、水、氷、雷、風、土、毒、光、闇、無）の組み合わせで並べてある |
| `presets/*.fx.json` | プリセット。仕上がったエフェクト。コピーして、修正して使う |
| `sprite-presets/*.fx.json` | スプライト加工プリセット 18 種（凍結・石化・毒・ホログラム・ディゾルブ・リム＋法線・破片飛散・コミック線画・CRT グリッチ・SDF 同心オーラ・ピクセルソート崩壊・集中線ヒット・動的ポイントライト・高速ダッシュスメア・玉ボケ煌めきオーラ・玉虫プリズム薄膜干渉・ドット絵色トレス整理・旗なびき曲げ揺れ）。`fxgraph new out.fx.json --from sprite-iridescence --image hero.png` でそのまま適用できる |
| `parts/common.fx.json` | 再利用可能な共通部品ライブラリ 23 種（`glowCore`・`shockRing`・`bloomFinish`・`celShade`・`silhouetteRim`・`lensFlareFinish`・`crtHologram`・`comicInk`・`curlFlow`・`godRayBacklight`・`sdfAura`・`relightRim`・`warpMist`・`bokehSparkle`・`crackImpact`・`gearSeal`・`iridescentRim`・`sparkleField`・`pixelCleanFinish`・`plexusSparks`・UI 透明プリズム 3 種 `glassHalo`・`hexBokehParticles`・`prismCaustics`）。`fxgraph part import` で取り込んで使う |

## コマンド

`fxgraph` リポジトリの中では `pnpm fxgraph <コマンド>`、ほかの場所では `node <fxgraph リポジトリ>/packages/cli/dist/fxgraph.js <コマンド>`（先にそのリポジトリで `pnpm install` と `pnpm build`）。以下では `fxgraph` と書く。
ゲームのリポジトリで作るときは、そのリポジトリの CLAUDE.md に、呼び方と、グラフを置く場所が書いてある。先に読む。

| コマンド | すること |
|---|---|
| `fxgraph nodes` | 使えるノードの一覧。**最初に必ず実行する** |
| `fxgraph nodes <type> [<type>...]` | ノードの入力、パラメータ、使用例。使う前に読む。種類を並べると、まとめて読める（値の書き方の注記は、最後に 1 回だけ出る） |
| `fxgraph nodes --all` | 全ノードの詳細を 1 回で出す（長い） |
| `fxgraph init [dir] --target godot\|unity\|phaser\|pixi\|web-ui [--force] [--json]` | 対象エンジン／Web UI 向けの `fxgraph.config.json`・推奨ディレクトリ構成・予算設定・初期サンプル・CI テンプレートを安全に生成する（既存ファイルは `--force` なしでは上書きしない） |
| `fxgraph new <file>` | テンプレートやプリセットから作る。`--template loop`、`--from <プリセット\|レシピ\|パス>`、`--set 名前=値`、`--image <png>`、`--size 128x128`、`--frames 16` |
| `fxgraph presets [<検索語>]` | 組み込みプリセット・レシピの一覧と検索（`--json` 可） |
| `fxgraph part list <file>` / `part import <target> <source> <partName>` / `part extract <file> [partName] (--nodes ... \| --auto) [--write]` | ファイル内の部品（`parts`）の一覧表示、別ファイルからの部品取り込み（`--as` / `--force`）、および既存グラフのまとまったノード群を `parts.<partName>` へ安全に抽出（`L_HIGH_NODE_COUNT` 改善補助） |
| `fxgraph validate <file>` | 検証だけ。ブラウザを起動しないので速い |
| `fxgraph info <file> [--json \| --mermaid]` | ブラウザなしで構造（ノード数・深さ・推定パス数・生 RGBA 容量・`params`/`parts` 参照元・Mermaid フローチャート）を解析して出す |
| `fxgraph set <file> <名前>=<値>...` | `params` や `canvas.*`（`canvas.size=512x288`、`canvas.refSize=256x144` 等）を未編集行を保ったまま安全に書き換える（検証に通った場合のみ保存） |
| `fxgraph render <file>` | 検証して描画する。`out/<名前>/` に出力する。`--out <dir>`（単一）・`--out-dir <baseDir>`（複数／`--all-variants` 可）、`--show-anchor`（基準点十字）、`--show-events`（イベントバッジ）、`--diagnose`（警告の原因ノード自動特定＋`*.diagnose.json`）、`--disable <id>`（一時バイパス）、`--all-variants`（`variants` 一括描画）、`--webp`（`--webp-quality <1-100>`・`--webp-mode lossy\|near-lossless\|lossless` 可）、`--strict`（警告で終了コード 1）に対応 |
| `fxgraph render <file> --ref <silhouette \| PNG \| GIF>` | 確認用コンタクトシートに人型シルエット・静止 PNG・動く GIF / スプライトシート（`--ref-grid <cols>x<rows>`）をフレーム同期で重ねて確認する（成果物には入らない） |
| `fxgraph render <file> --node <id>` | 途中のノードの出力だけを描く。何度でも付けられる |
| `fxgraph render <file> --set <名前>=<値>` | params を一時的に変えて描く。ファイルは変えない。何度でも付けられる（`--set size=0.2 --set 'color=#ff4040'`） |
| `fxgraph render <file> --sweep <bounds \| 名前=値…>` | params の境界（`bounds`）や範囲（`seed=0..9`、`size=0.2..0.4:0.05` など）を 1 回で一括検証し、警告一覧表と比較コンタクトシート（`*.sweep.contact.png`）を出す（`--strict`、`--disable` 併用可） |
| `fxgraph diff <before> <after>` / `<file> --set ...` | 2 つのグラフ（または `--set` 適用前後）を並べて比較し、ヒートマップ付き差分シート（`diff.contact.png`）と統計（`diff.json`）を出す（`--structure` でブラウザ不要の意味構造差分、`--json` 可） |
| `fxgraph score <file\|フォルダ>... [--profile default\|ui-glass\|light-bg] [--min-score <0-100>] [--jobs <1-8>] [--json]` | 明暗対比・時間リズム・輪郭明瞭度・構図収まり・連続性の 5 軸 100 点でエフェクト品質を定量採点し、S〜D グレードと改善提案を出力する（`--profile ui-glass` / `light-bg` で透明感・白背景 UI 演出を正当評価、`--min-score` 未満で終了コード 1） |
| `fxgraph recolor <file> (--theme <名> \| --themes <t1,t2,...\|all> \| --palette <#hex,...> \| --from-image <png\|gif> \| --from-chara <hero.chara.json>)` | 色パラメータ・色式・グラデーションの明度・彩度比を保って一括カラーリマッピングする（10 テーマ内蔵、`--variant <名>` で単一バリアント追記、`--themes` で複数テーマを `variants` へ一括生成、`--from-chara` でキャラ配色転写、`--out` / `--write` / `--json` 可） |
| `fxgraph compare <file\|フォルダ>... --out <grid.png> [--mode peak\|strip] [--profile default\|ui-glass\|light-bg] [--all-variants] [--cols N] [--scale N]` | 複数エフェクトや全バリアントのピークフレーム（または横ストリップ）を 1 枚の並列比較グリッド（暗背景＋明背景 PNG＋JSON）へ決定的に並べて比較する（`--jobs <1-8>`・`--json` 可） |
| `fxgraph mutate-style <file> --style pixel\|anime\|painterly\|holo\|ink [--out <file> \| --write] [--json]` | 既存グラフの出力直前に画風変換チェーン（ドット絵色トレス・アニメセル調・油彩筆致・玉虫ホログラム・マンガ網点インク）を自動挿入・再配線して一括スタイライズする |
| `fxgraph compose <a.fx.json> <b.fx.json>... --out <file> [--mode add] [--delay 0,3]` | 複数グラフのノード・`params`・`events` を衝突回避リネームし、遅延（フレーム）と合成モード付きで 1 つのグラフへ自動合成する（`--json` 可） |
| `fxgraph evolve <file> [--count 6] [--mutate 0.3] [--seed 1] [--only <p1,p2,...>] [--no-warnings] [--profile default\|ui-glass\|light-bg] [--save-variants <k>]` | `params` を決定的に変異させた複数候補を自動採点ランキングし、比較コンタクトシート出力＆上位候補を `variants` へ書き戻せる（`--only` で変異対象絞り込み、`--no-warnings` で警告候補を除外、`--out` / `--jobs` / `--json` 可） |
| `fxgraph parametrize <file> [--write \| --out <file>] [--json]` | グラフ内の直書きの色・主要数値・乱数シードを自動検出し、未定義の `params` へ安全に昇格する |
| `fxgraph optimize <file\|フォルダ>... [--threshold <%>] [--collapse-holds] [--write] [--json]` | `trim`・`dedupe` による面積の削減見積もりを算出し、`--collapse-holds` で連続同一フレームを安全な範囲で `canvas.frameDurations` へ統合・圧縮する |
| `fxgraph fix <file> [--apply] [--out <dir>] [--json]` | `render --diagnose` の結果から安全に直せる描画警告（端切れ・残り絵・白飛び）の CST 修正案を提案し、`--apply` で適用＆前後比較シートを出力する。修正案のない警告（`W_CELL_CLIPPED`、`W_SLICE_CLIPPED` など）は、修正方法だけを表示する |
| `fxgraph snapshot <file\|フォルダ>... [--dir <dir>] [--jobs <1-8>]` | プロジェクト全体の基準スプライトシートとハッシュを保存する（視覚回帰テストの基準作成） |
| `fxgraph verify <file\|フォルダ>... [--dir <dir>] [--budget ...] [--jobs <1-8>] [--report <html>] [--markdown <md>] [--update]` | 保存したスナップショット基準とのピクセル差分・アセット予算を一括検証し、外部 URL ゼロの HTML レポート・PR コメント用 Markdown テーブルを出力する（`--update` で基準を一括更新） |
| `fxgraph analyze <file.png\|file.gif> [--cols N --rows M] [--json]` | 参照 PNG / GIF / スプライトシートから解像度・フレーム数・有効領域・重心軌跡・k-means 代表色パレット（`color.ramp` 候補）・ピークイベント候補・ループ連続性を定量抽出する |
| `fxgraph draft <out.fx.json> --from-ref <file.gif\|file.png> [--embed-image] [--sprite-grid <列>x<行>] [--from-chara <hero.chara.json>] [--cols N --rows M] [--preset <名>] [--fit --fit-count 6] [--json]` | 参照 GIF / 静止 PNG / スプライトシートを解析し最適プリセットへ転写する（`--embed-image`・`--sprite-grid` で `image.atlas`＋`particle.simulate`＋`emissive` 粒子 VFX 化、`--from-chara` でキャラ配色転写、`--fit` で変異フィッティング） |
| `fxgraph lint <file\|フォルダ>... [--strict] [--json]` | ブラウザ不要の静的リント。検証結果に加え、ループ非周期式・`params` の `min`/`max` 欠落・直書き色過多・未使用 `params`/`parts`・空バリアントを検出する（`--strict` は警告でも終了コード 1） |
| `fxgraph clean <file\|フォルダ>... [--write] [--no-layout] [--no-groups]` | 未接続ノード・未使用 params・孤立 `layout` / `groups` エントリを CST 編集で安全に整理する（既定はドライラン、`--write` で保存） |
| `fxgraph render <file> --export <dir> --format <形式>` | 描画して、成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す。形式は `godot`（`additive: true` 時は `.additive.tres` 同梱）、`unity`（`.tpsheet` + `.unity.json`）、`texturepacker`、`aseprite`、`sheet`（`clips`・`events` 反映）。`--variant <名前>:<k>=<v>,...` で 1 グラフから複数バリエーションを量産、`--hitboxes`（`--hitbox-threshold <0-1>`）でフレーム別タイト当たり判定 JSON、`--flow` でオプティカルフロー・モーションベクター PNG（`*-flow.png`）＋60fps 補間シェーダ、`--quantize <16-256>` で決定的 4D メディアンカット減色 PNG、`--manifest <file>` で一覧 JSON、`--codegen ts\|gd\|cs`（`--runtime` でゼロ依存プレイヤー同梱、`--codegen-out <file>` 可）で TypeScript / Godot 4 / Unity C# 型付きカタログを自動生成、`--jobs <1-8>` で並列描画できる（下の「ゲームに入れる」） |
| `fxgraph compile-shader <file> --target godot\|glsl\|unity\|wgsl\|pixi [--out <file>] [--verify] [--threshold <%>] [--json]` | ステートレスなフラグメントグラフを `color` 型含む `params` uniform 付きのネイティブシェーダ（`.gdshader` / `.frag` / `.shader` / `.wgsl` / `.pixi.frag`）へトランスパイルし、`--verify` で実描画ピクセル一致や WGSL 構文・uniform 整合を自動検証する（状態ノード等は `E_SHADER_EXPORT` で拒否） |
| `fxgraph daemon start\|status\|stop [--browsers <1-8>] [--json]` | 127.0.0.1 常駐の Chromium レンダラを起動・状態確認・停止し、WebGL2 シェーダー再利用とマルチブラウザプールで連続する `render` / `score` 等の描画オーバーヘッドを省く |
| `fxgraph pack <file\|フォルダ>... --out <dir>` | 複数グラフや `--variant` / `--all-variants` バリアントを統合メガアトラス PNG へ決定的に棚詰めし、5 形式（`sheet`/`texturepacker`/`aseprite`/`godot`/`unity`）・`--hitboxes`・`--quantize <16-256>`・`--manifest`・`--codegen ts\|gd\|cs`（`--runtime` 可）を書き出す（`--name`・`--trim`・`--extrude <px>`・`--packer shelf\|maxrects`・`--dedupe`・`--max-size <n>` 自動マルチページ分割・`--webp`・`--webp-quality <1-100>`・`--webp-mode lossy\|near-lossless\|lossless`・`--pot`・`--padding`・`--margin`・`--scale`・`--jobs <1-8>`・同期法線／発光ペア対応） |
| `fxgraph build [fxgraph.config.json]` | プロジェクト設定に従い複数ターゲット（`export`/`pack`/`shader`）を決定的フレームキャッシュ・`--jobs <1-8>` 並列描画・マルチ解像度 `scales` LOD（`@2x` 等）・アセット予算ガード付きで一括ビルドする（`--target`・`--no-cache`・`--clean-cache`・`--strict`・`--watch` 対応） |
| `fxgraph audit <file\|フォルダ>... [--bounds] [--budget ...] [--jobs <1-8>] [--strict] [--json]` | プロジェクト全体の検証・描画警告・（`--bounds` で）params 境界チェック・（`--budget` / `--max-texture\|vram\|kb\|frames\|fill` で）アセット予算・`--trim` 削減見込を 1 回のブラウザ起動で一括監査する（`--strict` は警告・予算超過で終了コード 1） |
| `fxgraph doctor [--json]` | Node・登録ノード・バンドル・同梱フォント・ヘッドレス Chromium WebGL2 / `RGBA16F` 対応の環境診断を行う |
| `fxgraph preview <file\|フォルダ>... [--interactive] [--all-variants] [--bg <color>] [--ref <silhouette\|PNG\|GIF>] [--out <file.html>]` | 複数エフェクトや全バリアント（`--all-variants`）のアニメーションを一覧・比較できる、外部 URL ゼロの自己完結 HTML ギャラリー＆試し撃ちプレイグラウンドを生成する（初期背景色 `--bg`、参照カード／キャラ重ね `--ref`、`--scale`、`--title`、`--jobs` 対応） |
| `fxgraph render <フォルダ> [--out-dir <baseDir>]` | フォルダの直下の `*.fx.json` を、全部描く。ファイルを並べてもよい。既定の出力先は `out/<名前>/`、`--out-dir <baseDir>` で `<baseDir>/<名前>/` へ変更可（`--out`、`--node`、`--set` はグラフが 1 つのときだけ） |
| `fxgraph render <フォルダ> --watch --export <dir> --format <形式>` | 監視して、変わったグラフを書き出し直す。動き続けるので、人間が動かす（下の「ゲームに入れる」） |
| `fxgraph render <file> --image <PNG か、フォルダ>` | 1 つのグラフを、画像ごとに描く。`image.load` が読む画像を、差し替える（下の「スプライトの加工」） |

`render` が出すもの:

- `<名前>.contact.png`: 全フレームを並べた確認用の画像（暗い背景）。**これを Read で開いて見る**
- `<名前>.contact.light.png`: 同じものを明るい背景に置いた画像
- 標準出力: フレームごとの統計と警告（同じものが `<名前>.stats.json` にも入る）
- 成果物: `<名前>.sheet.png` と `<名前>.sheet.json`（出力ノードに応じて、GIF・フルアルファ APNG・連番も）

`--node` と `--set` を付けたときは、確認用の画像（`<名前>.node.<id>.contact.png`、`<名前>.set.contact.png`）だけを出し、成果物は書き出さない。
`--node` の出力には、`W_ENDS_VISIBLE`（最後のフレームに絵が残っている）は出ない。途中のノードは、消す前の絵なので。

コンタクトシートの拡大率は、フレーム数で決まる。128×128 なら、9 フレームまでが 4 倍、16 フレームまでが 3 倍、25 フレームまでが 2 倍。細部を見たいエフェクトは、16 フレーム以内に収めると見やすい。

## 手順

1. **語彙を確認する**。`fxgraph nodes` を実行する。使うノードは `fxgraph nodes <type>` で読む（`fxgraph nodes shape.ring transform.affine` のように、並べて 1 回で読める）。ノードの名前やパラメータを記憶で書かない。
2. **書き方を確認する**。`format.md` を読む。
3. **近いものを探す**。まず `presets.md` を読む。依頼された題材に合うプリセットがあれば、コピーして、修正する（下の「プリセット」）。
   なければ、`recipes/` に近い題材があるかを見て、そのファイルを読んで、構造を借りる。どちらにもなければ、下の「絵の組み立て方」から組む。
4. **グラフを書く**。`fxgraph new` でテンプレートを作って書き換えるか、新しく書く。最初から完成形を狙わず、主役の形 1 つと色だけの小さなグラフから始める。
5. **検証する**。`fxgraph validate <file>`。エラーには修正方法が付く。警告も読む。
6. **描画する**。`fxgraph render <file>`。
7. **見る**。`<名前>.contact.png` を Read で開く。統計と警告も読む。
8. **修正する**。画像から読み取ったことを 1〜2 行で言葉にしてから、修正する箇所を 1〜3 個に絞って変える。6 に戻る。
9. **仕上げを確認する**。下の「納品の前に」を 1 つずつ確認する。
10. **ゲームに入れる**（ゲームのリポジトリで作っているとき）。下の「ゲームに入れる」のとおりに書き出して、ゲームの側で再生されることを確認する。絵が仕上がる前に、書き出さない。

描画は 1 回 1 秒ほど。迷ったら、考え込むより描いて見る。
ただし、修正したのに良くならないことが 2 回続いたら、同じ位置をいじり続けない。

- 絵が壊れている（消える、白く飛ぶ、ずれる）なら、`--node` で途中のノードを見て、原因がどのノードにあるかを先に確認する。
- 題材に見えない（星や葉に見える、ただの円に見える）なら、値の調整ではなく、形の作り方を変える。

## 画像の見方

コンタクトシートは、左上の数字がフレーム番号。左から右、上から下へ進む。見る順番:

1. **題材に見えるか**。説明なしで何のエフェクトか分かるか。分からないなら、細部より先に、形と動きの大きな構成を修正する。
2. **時間の流れ**。出だし、最大、消え際があるか。同じ絵が何フレームも続いていないか。最後のフレームは（ループでなければ）空か、ほぼ空か。
3. **形**。輪郭が単純な円や帯のままになっていないか。大きさはキャンバスに対して適切か。端で切れていないか。
4. **色と明るさ**。白く飛んで色の階調が消えていないか。逆に、暗くて見えない部分がないか。
5. **明るい背景**。`contact.light.png` も開く。暗い背景でしか確認しないと、光るエフェクトが明るい背景で消える、煙の縁が汚く見える、といった問題を見落とす。

統計の読み方（標準出力の表）:

| 列 | 意味 | 使い方 |
|---|---|---|
| `coverage` | 少しでも絵のある画素の割合 | 薄いにじみも数えるので、大きさの目安にはならない |
| `solid` | アルファ 0.5 以上の画素の割合 | はっきり見える大きさ。小さすぎる、大きすぎるの判断に使う |
| `white` | 白く飛んだ画素の割合 | `solid` に近ければ、ほぼ真っ白。色が出ていない |
| `bbox` | 絵を囲む矩形 `x0,y0-x1,y1`。`x1`、`y1` は含まない（128px のキャンバスで端まで届くと 128） | 位置の偏りと、余白を確認する。薄いにじみも含む |
| `maxAlpha` | 最も濃い画素のアルファ | 低いフレームは「あるが薄くて見えない」 |
| `edge` | 最も外側の 1px に、アルファ 0.05 以上の画素がある | 端で切れている。薄いにじみが届いただけでは付かない |

ループ素材では、表の下に「ループの継ぎ目」の行が出る。最後→最初のフレームの変化が、隣り合うフレームの変化と同じくらいなら、つながっている。

警告は 7 つ。`W_EMPTY`（何も描かれていない）、`W_CLIPPED`（端で切れている）、`W_ENDS_VISIBLE`（ループでないのに、最後のフレームに絵が残っている）、`W_BLOWN_OUT`（ほぼ真っ白）、`W_LOOP_SEAM`（ループの継ぎ目で絵が大きく跳ぶ）、`W_CELL_CLIPPED`（`image.flipbook` のコマの端で、塊が切れている）、`W_SLICE_CLIPPED`（`image.volume` の断面の端で、絵が切れている）。意図したものでなければ直す。
警告の出ない失敗もある（つぶした輪が欠ける、線が点線になる、粒が早く出る）。画像でしか分からないので、「よくある失敗と修正方法」の症状と見比べる。

## 絵の組み立て方

エフェクトは、ほぼ次の順につないで作る。1 つの要素（火球、輪、火花など）ごとにこの列を作り、最後に重ねる。

```text
形 → ゆがめる → 欠けさせる → 色を付ける → 光らせる → 消す
```

| 段 | 使うノード | 要点 |
|---|---|---|
| 形 | `shape.*`（`shape.border` で角丸枠線＆外周光トレース、`shape.primitive3d` で立体 SDF、`shape.rune` で魔法陣ルーン文字帯）、`sim.*`（`sim.fluid` 流体煙・炎、`sim.wave` 浅水波紋・コースティクス、`sim.reaction` 反応拡散サンゴ・紋様）、`noise.*`、`gradient.*`、`pattern.*`（`pattern.grid`・`pattern.rays`） | 出力は白かグレー（`primitive3d` / `sim.*` は用途別 `outputMode` を選択可）。色はまだ付けない |
| ゆがめる | `distort.displace`（`map` に `noise.fbm`）、`distort.mosaic`（ステンドグラス／結晶ファセット屈折） | 円や帯の輪郭を、炎や煙、結晶らしく乱す |
| 欠けさせる | `composite.mask`、`composite.blend`（multiply）、`filter.threshold`、`color.levels`、`color.channel`（`lumaToAlpha` で輝度→アルファ変換） | 形にノイズを掛けて、むらや穴を作る |
| 色を付ける | `color.ramp`、`color.curves`（RGB/輝度トーンカーブ＋7 種ルック） | 明るさをグラデーションの色に置き換える。先頭の色は透明（`#00000000`）にする |
| 光らせる | `filter.glow`（`threshold` > 0 で高輝度だけ選択的ブルーム）、`filter.innerGlow`（図形の内側リム発光）、`filter.glint`（2〜8 条ダイヤモンドスター閃光） | `mode` を `behind`、`color` を主役の色にすると、白く飛ばずに周りだけ光る |
| 消す | `filter.dissolve`、`color.opacity` | 虫食い状に消すなら `filter.dissolve`。全体を薄くするなら `color.opacity` |
| 重ねる | `composite.layers`（3 枚以上）、`composite.blend`（2 枚） | 光るものは `add`、煙や影は `normal` で下に敷く |

覚えておくと効く定石:

- **色を付ける前の値が、絵の質を決める**。`color.ramp` は明るさを色に置き換えるだけなので、ramp に入る前のグレースケールに、濃淡と形の変化を作り込む。
- **白から色へ落として消す**。`color.opacity` を `color.ramp` の**前**に置くと、明るさが下がり、白→色→透明の順に変わる。ramp の後に置くと、色のまま全体が薄くなる。
  ramp の途中に濃い色（影の色）があるときは、前に置くと、消え際に全体がその濃い色を通って汚く見える。そのときは、ramp の後で消すか、縮めて消す、`filter.dissolve` で消す。
  `filter.dissolve` も、ramp の前に置くなら、`softness` を小さくする（0.03 前後）。大きいと、消えかけの部分が明るさを落としながら消えるので、やはり濃い色を通り、濃い板や帯として残る。やわらかく消したいときは、ramp の後に置く。
- **半透明にする**。`color.ramp` は、最初の不透明な停止点より明るい部分を不透明に塗る。半透明の霧や柱にしたいときは、ramp の後に `color.opacity` を置くか、停止点の色にアルファを付ける（`#rrggbbaa`）。
- **1 つ描いて、複製する**。火花、花びら、粒、目盛りは、右向きに 1 つ描いて `transform.radial` で放射状に並べる。`angleJitter` と `scaleJitter` でふぞろいにする。
  複製は、どれも同じフレームの同じ絵になる。1 つずつ時間をずらして出すなら、`particle.emit` を使う（下の「粒を次々に出す」）。
- **同じ形を、値だけ変えて何回も使う**。時刻や角度だけが違う、同じ形の要素（回る玉、風の筋、舞う葉、順に光る輪）が 3 つ以上あるときは、部品にまとめる（`format.md` の「parts（部品）」）。
  式を 1 か所に書けば済み、人間が修正するときも 1 か所で済む。違う箇所（回り始める位置、大きさ）を、部品の調整値にする。
- **細かい粒を散らす**。`noise.voronoi`（`distance`）を `filter.threshold`（`invert`、`level` 0.1 前後）に通すと、不規則に散った小さな粒になる。`offset` を動かすと、全部が同じ速さで流れる。一面のきらめき、雪に使う。出ては消える粒、速さのふぞろいな粒は、`particle.emit` で作る。
- **筋を作る**。`noise.fbm` の `stretch` を `[6, 1]` にすると横長の筋になる。`distort.polar` で巻くと、弧に沿った筋（斬撃）や、放射状の筋（`stretch` を `[1, 6]`）になる。
- **時間をずらす**。全部が同時に出て同時に消えると、単調になる。閃光は最初の 2 割、本体は中盤、煙は後半、のように `start` と `end` をずらす。
- **速く出て、ゆっくり消える**。出だしは `outExpo` か `outCubic` で一気に広げる。攻撃のエフェクトは、最初の 2〜3 フレームで最大になる。
- **主役の色から、暗い色や明るい色を作る**。色を書く場所には、色の式を書ける（`format.md` の「色の式」）。影と濃い縁は `"darken($color, 0.6)"`、明るい面と光の芯は `"lighten($color, 0.8)"`、半透明は `"alpha($color, 0.5)"`、2 色の中間は `"mix($colorA, $colorB, 0.5)"`。
  `color.ramp` の停止点、`filter.outline` や `filter.glow` の `color`、`filter.dissolve` の `edgeColor` に、そのまま書く。影や縁を固定の色や別の params で持つと、色の params を変えたときに、そこだけ元の色のまま残る。
  **影や縁は、暗くするだけだと濁る**。`darken` と `lighten` は色相を変えないので、手で選んだ色のような締まりが出ない。色相を少し回し、彩度を上げてから暗くする（`"darken(saturate(hue($color, 16), 1.2), 0.45)"`。青なら、影が少し紫へ寄って、深い青になる）。
  **回す向き**。影は青紫の側へ、明るい部分は黄の側へ寄せると、自然に見える。逆へ回すと濁る（黄の影を緑へ、青の影を水色へ寄せたとき）。どちらへ回せば近づくかは、主役の色で変わる。

  | 主役の色 | 影の `hue` | 明るい部分の `hue` |
  |---|---|---|
  | 赤、橙、黄 | マイナス（紅、赤、橙の側へ）。−10〜−18 | プラス（黄の側へ）。+10〜+20。黄は回さない |
  | 緑、青 | プラス（青緑、藍の側へ）。+10〜+18 | マイナス（黄緑、水色の側へ）。−10〜−20 |
  | 紫 | マイナス（藍の側へ） | プラス（桃色の側へ） |

  `recipes/explosion.fx.json`（橙。影を −16、芯を +21）と `recipes/shatter.fx.json`（青。影を +16）が例。回す角度は 10〜20 度で足りる。大きく回すと、別の色に見える。
  向きは、想定した色に合わせた決め打ちになる。主役の色が params で暖色から寒色へ大きく変わりうるなら、角度を小さくする（10 度以内）か、回さずに `saturate` と `darken` だけにする。どの色を想定して向きを決めたかを、`comment` に書く。

### 粒を次々に出す

泡、昇る粒、十字、きらめき、飛び散る破片のように、同じものが時間をずらして何個も出る絵は、`particle.emit` で作る。
粒 1 つの絵を、キャンバスの中央に小さく描いてつなぐ。粒ごとに、出る時刻、出る位置、向き、距離、大きさを変えて複製される。同じ式のノードを何個も並べなくてよい。

```json
"bubble": { "type": "shape.ring", "radius": "$size", "width": "$size * 0.3" },
"bubbles": { "type": "particle.emit", "in": "bubble", "count": 9, "origin": [0.5, 0.8], "area": [0.6, 0.05], "direction": -90, "spread": 16, "distance": 0.5, "distanceJitter": 0.45, "life": 0.6, "scaleStart": 0.35, "scaleEnd": 1.15, "scaleJitter": 0.5, "fadeOut": 0.08, "mode": "max", "seed": 4 }
```

| 作りたい動き | 要点になるパラメータ |
|---|---|
| 下から昇る（回復の十字、光の粒、泡） | `origin` を足元（`[0.5, 0.8]`）、`area` を横長（`[0.6, 0.05]`）、`direction` を −90、`spread` を 10〜25 |
| 中心から飛び散る（火花、破片） | `spread` を 360、`stagger` を 0（全部同時）、`ease` を `outCubic` か `outExpo`、`fadeIn` を 0、`scaleEnd` を小さく。線や、とがった形は、右向きに描いて `align` を `true` に |
| 途中の時刻から出す（砕けた瞬間の破片、着弾してからの火花） | `start` を、出始める時刻に。それより前は何も出ない。`stagger` を 0 にすれば、その時刻に一斉に出る。`life` を 1 にすれば、`start` から最後まで見えている |
| 降る（雨、雪、灰） | `origin` を上端、`area` を横長、`direction` を 90 |
| 沸き続ける、湧き続ける（ループ素材） | `canvas.loop` を `true`、`stagger` を 1。1 周の間に均等に散って出て、継ぎ目をまたいで続く |
| ふくらんでしぼむ、またたく（きらめき、泡） | `scaleStart` と `scaleEnd` を 0 にして `scalePeak` を上げる（山なりに変化）。`twinkle` を 0.5〜0.8 にすると、粒ごとに位相をずらしてまたたく |
| 色や明るさにばらつきを付ける（火の粉、紙吹雪、きらめき） | 色付きの粒に `hueJitter`（度）や `valueJitter`（0〜1）。白い図形でも `valueJitter` で明るさに差を付けて `color.ramp` へ渡せる |
| 端切れ（`W_CLIPPED`）を防ぐ | `edgeFade` を 0.08〜0.12 にすると、端へ届く前に薄く消え、`seed` を変えても切れにくくなる |
| 粒ごとに違う絵・フリップブックアニメを使う（破片、花びら、煙コマ） | `in` に `cellCols × cellRows` のスプライトシート（グラフ内で合成または `image.load`）をつなぎ、`cellMode` を `"random"`（粒ごとに別セル）・`"life"`（寿命に沿ってコマ再生）・`"index"`（粒番号順）から選ぶ（`particle.simulate` も同じ）。塊の一生（発生、変形、消滅）の連番は、下の「塊の一生を連番にして、時間差で重ねる」 |

- **時間**。`start` は、出始める時刻（既定は 0）。`life` は、粒 1 つが見えている長さ（全体の時間に対する割合）。`stagger` は、出る時刻の散らし方（0 で全部が `start` に同時、1 で、出せる時間の全体に均等）。
  ループでなければ、出る時刻は `start`〜(1 − `life`) に収まる。最後の粒も t = 1 までに消えるので、最終フレームは空になる。`life` が短いほど、出る時刻が後ろまで散る（`start` 0、`life` 0.5 なら、`stagger` 1 で前半に出て、後半に消えていく。`stagger` 0.3 なら、t = 0〜0.15 の間に出る）。
  `start` + `life` が 1 を超えたら、`life` が 1 − `start` に縮む（エラーにはならない）。粒を `color.opacity` で隠したり、`distance` を keys で 0 にしておいたりする必要はない。
- **位置**。粒の位置は、どのフレームでも「出る位置 ＋ 向き × `distance` × ease(年齢)」。年齢は、出た時が 0、消える時が 1。まっすぐ飛ぶ。
- **絵**。粒の絵は、白い図形のまま（色を付ける前）でつなぎ、`mode` を `max` にして、後で `color.ramp` で色を付ける。ほかの要素と同じ色の流れに乗り、消えかけの粒は暗い色へ落ちる。
- **2 種類を重ねる**。大きさと速さの違う 2 種類（十字と細かい粒、破片と火花）を、`seed` を変えた 2 つの `particle.emit` で出すと、単調にならない。`count` は 64 まで。
- **できないこと**。粒は状態を持たず、まっすぐ飛ぶ。重力（放物線）、引力・回転力、地面バウンド、風、ゆらぎ、尾（残像）はない。それらは、下の「粒を重力や風で動かす、尾を引かせる」の `particle.simulate` と `filter.trail` で作る。
  `origin` や `distance` を動かすと、すでに出ている粒も一緒に動く。

このノードで書けない動き（粒ごとに違うゆれ方、決めた位置と順番）は、1 個を 1 ノードとして、式で位相をずらして並べる。ループ素材なら、`fract(t + 位相)` が「0 から 1 へ進んで、また 0 に戻る」値になる。

```json
"bubbleA": { "type": "shape.circle", "center": ["0.4 + 0.03 * sin(t * TAU * 2)", "0.85 - 0.5 * fract(t + 0.0)"], "radius": "$size * 0.12 * sin(PI * fract(t + 0.0))" },
"bubbleB": { "type": "shape.circle", "center": ["0.6 + 0.03 * sin(t * TAU * 3)", "0.85 - 0.5 * fract(t + 0.35)"], "radius": "$size * 0.09 * sin(PI * fract(t + 0.35))" }
```

`sin(PI * …)` で、出るときと消えるときに大きさが 0 になる。個数が増えるとグラフが読みにくくなるので、この書き方は 3〜4 個までにする。

### 粒を重力や風で動かす、尾を引かせる

放物線を描いて落ちる火花、ゆらぎながら昇る煙、動く物の後ろに残る粒は、`particle.simulate` で作る。粒が、位置と速さを持って動く。
動く絵の後ろに尾を引かせるのは、`filter.trail`（残像）。この 2 つは、前のフレームの結果から、今のフレームを作る（状態を持つ）。

```json
"streak": { "type": "shape.line", "start": [0.47, 0.5], "end": [0.53, 0.5], "width": 0.02, "taper": 0.6 },
"sparks": { "type": "particle.simulate", "in": "streak", "count": 36, "origin": [0.5, 0.6], "direction": -90, "spread": 60, "speed": 2.1, "speedJitter": 0.5, "life": 1, "lifeJitter": 0.45, "stagger": 0.15, "gravity": [0, 2.6], "drag": 1.5, "scaleEnd": 0.5, "fadeIn": 0, "align": true, "mode": "max", "seed": 5 },
"tails": { "type": "filter.trail", "in": "sparks", "length": 0.22, "mode": "max" }
```

| 作りたい動き | 要点になるパラメータ |
|---|---|
| 噴き上がって落ちる（火花、しぶき、破片） | `direction` を −90、`spread` を 40〜80、`gravity` を `[0, 2〜4]`（下向き）、`drag` を 1〜2。線は右向きに描いて `align` を `true` に（落ちるときは、絵も下を向く） |
| ゆらぎながら昇る（煙、火の粉、湯気） | `gravity` を `[0, -0.1〜-0.3]`（上向き）、`drag` を 0.5〜1、`turbulence` を 0.15〜0.3。煙は `scaleEnd` を `scaleStart` の 3〜4 倍にして、広がりながら消す |
| 動く物の後ろに、粒が残る（流れ星のくず、魔法の粉） | `origin` に、動く物の位置と同じ式を書く。粒は、出た時に `origin` があった位置から出て、そこに残る。`speed` を小さく、`spread` を 360 に |
| 回りながら落ちる（岩の破片、葉、羽） | `angleJitter` を 360（ばらばらの向き）、`spin` を 180〜720、`gravity` を下向きに |
| 1 点へ吸い込む、渦を巻いて回る（チャージ、闇の吸収、竜巻） | `area` を広め、`speed` を小さく、`attractor` を中心に、`attract` を正（引き寄せ。負で弾く）、`vortex` に 1 周の回転角（例: 360）、`drag` を 1.5〜3。`filter.trail` と組み合わせると螺旋の尾になる |
| 地面で跳ねる（跳ねる石、火花、しぶき） | `gravity` を下向き（`[0, 3〜6]`）、`floorY` に地面の高さ（例: 0.82）、`bounce` に 0.4〜0.8 |
| 親粒が消えた位置・着弾した位置から子粒を出す（雨のしぶき・波紋、打ち上げ花火、跳ねる石の砂埃） | `subCount` を 1 以上にし、`subTrigger` を `"floor"`（床で親が消えて子粒が出る。雨のしぶき・波紋）、`"death"`（寿命の終わりで出る。花火・はじける泡）、`"bounce"`（跳ねるたびに出る）から選ぶ。親と別の絵にしたいときは任意入力 `subIn` につなぐ。飛ぶ弾の慣性を引き継ぐなら `subInheritVel`（0〜1）、子粒の色遷移は `subColorOverLife`。波紋のように広げたいときは `subSpeed` を 0 にして `subScaleStart` を小さく、`subScaleEnd` を大きくする。非ループ素材では子粒も `t = 1` までに消えるよう自動で縮むので、親の `life` と `stagger` を短めにして子粒の時間を残す |
| 寿命に沿って色を変える・円周や円内から外向きに出す | `colorOverLife`（白→黄→橙→暗赤など、重なりと独立に年齢で変色。白い粒のまま使える。`hueJitter` も効く）、`emitShape`（`"ring"` で魔法陣や輪の縁、`"circle"` で楕円の内側）、`radial: true`（`direction: 0` で外向き、180 で内向き、90 で接線方向）。いずれも `particle.emit` でも同じ |
| ふくらんでしぼむ・またたく・色と明るさのばらつき・端切れ防止 | `scalePeak`、`twinkle`、`hueJitter`、`valueJitter`、`edgeFade`（`particle.emit` と同じ） |
| 動く絵に尾を引かせる（軌跡、剣の残像、粒の尾） | 絵を `filter.trail` に通す。`length` が尾の長さ。白い図形のまま通して `mode` を `max` にし、後で `color.ramp` で色を付ける |

- **単位**。長さは、短辺を 1.0 とする値。時間は、全体（t の 0〜1）に対する割合。`speed` 1 は、全体の時間で、キャンバスの短辺 1 つ分を進む速さ。
  `gravity` `[0, 2]` は、止まっている粒が、全体の時間で、短辺 1 つ分を落ちる強さ。上向きに `speed` 1 で出して、`gravity` を `[0, 4]` にすると、t = 0.25 で頂点（0.125 だけ上）に達し、t = 0.5 で元の高さへ戻る。
  `drag` があると、その強さに応じて手前で失速する。キャンバスから出るなら、`speed` を下げるか、`drag` を上げる。
- **時間**。`start`、`life`、`stagger` は、`particle.emit` と同じ規則。`lifeJitter` を上げると、消える時刻がふぞろいになる。
- **絵**。粒の絵の作り方と、`mode` を `max` にして後で色を付ける流れも、`particle.emit` と同じ。`count` は 256 まで。
  煙は、陰影を付けたかたまり（明るい中心から暗い縁へのグラデーションを、でこぼこの円で切り抜く）を、`mode` を `normal` にして重ねると、もくもくして見える。ぼけた円を `add` で重ねると、一様な色のかたまりになる。
- **尾（`filter.trail`）**。前のフレームの絵が、`length` の時間をかけて、一定の速さで薄れて消える。暗い部分ほど早く消えるので、縁のぼけた絵の尾は、先へ向かって細くなる。
  - 尾の先ほど暗いので、`mode` を `max` にして `color.ramp` に通すと、色の階調が尾に沿って並ぶ（白い頭から、色、暗い色、透明へ）。
  - ループでない素材では、元の絵が消えてから `length` の時間が過ぎるまで、尾が残る。最後のフレームを空にするなら、元の絵を 1 − `length` までに消す。
  - 尾が点々に途切れるときは、`substeps` を増やす（既定は 4。1 フレームを区切って、間の時刻の絵も尾に足す）。絵が 1 フレームに進む距離が、絵の大きさの `substeps` 倍を超えると、途切れる。
    わざと分身のように残すなら、`substeps` を 1 にする。
  - `drift`（残像が流れる）、`scale`（残像が広がる）、`blurPx`（残像がぼける）で、尾が煙や炎のようにたなびく。
- **描画の時間と、途中のノード**。状態を持つノードは、フレーム 0 から順に計算する。`--node` で途中のノードを見るときも、絵は変わらない。
  `filter.trail` の `substeps` を増やすと、増やした数だけ、上流のノードを描く回数が増える。
- **ループ素材**。先頭のフレームの前に、2 周ぶんが計算される。フレーム 0 から、粒も尾も出ている。`particle.simulate` は `stagger` を 1 にすると、1 周の間に均等に出て、継ぎ目をまたいで続く。

まっすぐ飛ぶだけの粒（昇る十字、泡、飛び散る破片）は、`particle.emit` で足りる。位置を式で決められ、描画も軽い。

### 塊の一生を連番にして、時間差で重ねる（もや、しぶき、粘る液、炎）

1 枚の大きな塊を広げて消すだけの絵は、全体が同時に動いて、平らに見える。奥行きと、時間差のある動きを出すには、塊 1 個の一生を `image.flipbook` で連番にし、大小の粒にして重ねる。
塊の形は、グラフの中で描く。`seed` を変えれば、塊の形も変わる。

```json
"turb": { "type": "noise.fbm", "scale": 2.8, "evolve": { "from": 0, "to": 0.8 }, "seed": "$seed" },
"ball": { "type": "shape.circle", "radius": { "keys": [[0, 0.16, "outCubic"], [0.5, 0.3], [1, 0.35]] }, "softness": 0.18 },
"warp": { "type": "distort.displace", "in": "ball", "map": "turb", "amount": 0.2 },
"thick": { "type": "color.ramp", "in": "warp", "stops": [[0, "#00000000"], [0.24, "#00000000"], [0.42, "#3c3c3c"], [0.7, "#7a7a7a"], [1, "#9a9a9a"]] },
"puff": { "type": "filter.dissolve", "in": "thick", "amount": { "from": 0, "to": 1, "start": 0.45 }, "softness": 0.3 },
"puffSheet": { "type": "image.flipbook", "in": "puff", "cells": 16 },
"big": { "type": "particle.simulate", "in": "puffSheet", "cellMode": "life", "count": 9, "emitShape": "circle", "area": [0.2, 0.2], "radial": true, "speed": 0.35, "drag": 4, "life": 0.75, "lifeJitter": 0.3, "stagger": 0.9, "scaleStart": 0.45, "scaleEnd": 0.75, "scaleJitter": 0.35, "angleJitter": 360, "fadeIn": 0, "fadeOut": 0.05, "seed": "$seed" }
```

作り方の要点:

- **塊は、キャンバスの中央に、余白を残して描く**。`image.flipbook` の上流では、`t` が粒の一生（0 で発生、1 で消滅）になる。最後のコマまでに、`filter.dissolve` などで消し切る。
  コマの端に達すると、粒にまっすぐな切り口が出る（`W_CELL_CLIPPED`）。塊を小さくして、粒の `scaleStart` と `scaleEnd` で大きくする。`fxgraph render <file> --node puffSheet` で、コマだけを並べて確認できる。連番の上流のノードを `--node` に書くと、コマではなくフレームの時刻で描く。
- **連番には、厚みや濃さだけを、灰色で描く**。色と陰影は、粒を重ねた後に付ける。`filter.shade`（`channel` を `"luminance"`）で陰影を付け、`color.ramp`（`keepAlpha: true`）で色にする。
  連番に陰影を入れると、粒の向きごとに光の向きが変わる（リントの `L_FLIPBOOK_SHADE`）。色を後で付ければ、色を変えても連番を描き直さない。
- **重ね方は、材質で選ぶ**。もや、煙、粘る液は、粒の `mode` を `"normal"`（上書き）にして、前後を見せる。水のように透ける物は `"add"`（厚みの加算）にし、塊に `color.opacity`（0.3〜0.4）を掛けて、合計が `color.ramp` の範囲（0〜1）に収まるようにする。
- **2 組に分ける**。大きい塊を 8〜10 個と、遅れて出る小さい塊を 10〜15 個。模様の違う塊を混ぜるときは、塊を部品（`format.md` の「parts（部品）」）にして `seed` だけを変え、`image.flipbook` を 2 個置く。
- **粒の設定**。`cellMode` は `"life"`、`fadeIn` は 0、`fadeOut` は 0.05 前後（塊が自分で消えるので、不透明度で消さない）。`cellCols` と `cellRows` は書かない（連番から決まる）。`stagger` と `lifeJitter` で、消える時刻をばらけさせる。
- **向きのある塊**（しぶきの舌、炎の舌）は、右向きに描いて `align` を `true` にする。外へ向く側を丸くする。尖らせると、重ねたときに星形に見える。
- つなげるのは、`particle.simulate` か `particle.emit` の `in` だけ。間に別のノードを挟めない。

全体の例は、プリセットの `burst-water-flipbook`（加算）と `burst-poison-flipbook`（上書き。もや、毒液、泡の 3 種類）。

### 断面を積んで立体にする（大きな爆発、噴煙、回る紋章）

くぼみに落ちる影と、手前の塊が奥を隠す重なりがほしいときは、`image.volume` を使う。立体を水平に切った断面を、ふつうのノードで描くと、それを下から上へ積んで、光と影をつけて斜めから描く。
断面を描く式では、高さ `z`（0 が下、1 が上）を使える。

次の例は、明るい火球が膨らみ、冷えながら裂けて消える（16 フレーム、`params` は `size` が 0.36、`seed` が 4）。`lumps` から `hot` までが断面、`blast` が立体。

```json
"lumps": { "type": "noise.fbm", "scale": 6, "octaves": 2, "depth": "(z - 0.5) * 1.6 * $size * (1 - 0.75 * pow(1 - t, 3))", "evolve": "t * 1.2", "seed": "$seed" },
"puffs": { "type": "color.ramp", "in": "lumps", "stops": [[0.28, "#ffffff"], [0.43, "#b4b4b4"], [0.5, "#4d4d4d"], [0.57, "#b4b4b4"], [0.72, "#ffffff"]] },
"fine": { "type": "noise.fbm", "scale": 16, "octaves": 3, "depth": "(z - 0.5) * 1.6 * $size * (1 - 0.75 * pow(1 - t, 3))", "evolve": "t * 2", "seed": "$seed + 7" },
"rough": { "type": "composite.blend", "a": "puffs", "b": "fine", "mode": "multiply", "opacity": 0.6 },
"ball": { "type": "shape.circle", "radius": "$size * (1 - 0.75 * pow(1 - t, 3)) * sqrt(1 - pow(2 * z - 1, 2))", "softness": "0.75 * $size * (1 - 0.75 * pow(1 - t, 3))" },
"carved": { "type": "composite.mask", "in": "rough", "mask": "ball" },
"solid": { "type": "color.ramp", "in": "carved", "stops": [[0.16, "#00000000"], [0.26, "#ffffff"]] },
"burnt": { "type": "filter.dissolve", "in": "solid", "map": "lumps", "amount": { "from": 0, "to": 1, "start": 0.35 }, "softness": 0.2 },
"valley": { "type": "color.ramp", "in": "puffs", "stops": [[0.3, "#ffffff"], [0.8, "#000000"]] },
"hot": { "type": "composite.mask", "in": "valley", "mask": "ball" },
"blast": { "type": "image.volume", "in": "burnt", "glow": "hot", "height": "1.6 * $size * (1 - 0.75 * pow(1 - t, 3))", "shadow": { "from": 0.4, "to": 1.6, "end": 0.5 }, "ambient": { "from": 0.5, "to": 0.02, "end": 0.5 }, "glowStrength": { "from": 1.5, "to": 0, "end": 0.95 } },
"fire": { "type": "color.ramp", "in": "blast", "keepAlpha": true, "stops": [[0, "#1c0a12"], [0.2, "#6e1606"], [0.45, "#e0500a"], [0.75, "#ffa030"], [1, "#fff0b0"]] }
```

作り方の要点:

- **断面は、真上から見た図**。絵の右が立体の右、絵の下が手前、絵の中央が縦の軸。長さの単位は、断面と画面で同じ。白い部分が詰まった部分、透明な部分が空になる（明るさを濃さとして読む。断面の色は使わない）。
- **球は、半径の式に `z` を入れる**。`sqrt(1 - pow(2 * z - 1, 2))` が、高さ `z` での半径の比率。`height` は、直径に合わせて一緒に動かす。固定すると、出始めの小さい球が縦に伸びる。
  縁を大きくぼかした円では、ぼかした分だけ横幅が狭く見えるので、`height` を直径の 0.8 倍ほど（例では半径の 1.6 倍）にすると、丸くなる。
- **ノイズの `depth` に、断面の位置 `(z - 0.5) * 高さ` を渡す**。縦にも横と同じ細かさになる。`evolve` に `z` を渡すと、縦の筋になる。
- **ノイズ 1 つで削るだけだと、岩や粘土に見える**。`color.ramp` で、ノイズの中央の値（0.5）を暗くすると、丸い膨らみと、その間の細い溝になる（`puffs`）。そこへ細かいノイズを掛ける（`rough`）。
- **溝を `glow` につなぐと、奥が熱く光る**（`hot`）。`ambient` を下げ、`shadow` を上げていくと、冷えて見える。
- **色は、立体の後ろの `color.ramp` で付ける**（`keepAlpha: true`）。セル調にするなら、間に `color.quantize`（`levels` を 5、`hardAlpha` を `true`）をはさむ。
- **断面の上下左右に、余白を残す**。端に達すると、立体に垂直な切り口が出る（`W_SLICE_CLIPPED`）。一番上と一番下の断面に絵が残っていても警告は出ないので、平らな面が見えていないかは、コンタクトシートで確認する。
- **粒、残像、衝撃波は、立体を描いた後に重ねる**（`composite.blend`）。状態を持つノード、`image.flipbook`、別の `image.volume` は、断面に使えない（`E_VOLUME`）。
- `fxgraph render <file> --node carved` のように断面のノードを描くと、中央の高さ（`z` = 0.5）の断面が見える。

| ほかの形 | 断面 | 立体 |
|---|---|---|
| 回る紋章、コイン、星のアイテム | `z` を使わない図形（`shape.polygon` など）を 1 つ | `height` を 0.14、`tilt` を 50、`density` を 4、`sliceScale` を 1、`spin` を 0 から 360 |
| 昇る煙の柱 | 円の半径を `"0.12 + 0.24 * z"` にして上を広げ、`depth` に `"(z - 0.5) * 0.8 - t * 0.4"` を渡す（模様が上へ流れる）。上下の端は、`color.opacity` の式に `smoothstep` と `z` を書いて薄くする | `height` を 0.8、`tilt` を 10、`density` を 0.6 |

使うかどうかの目安:

- 向くのは、256px 以上の、大きな爆発、噴煙、煙の柱。128px の小さなヒットでは、平面の作り方（レシピの爆発、プリセットの `burst-fire`）のほうが、炎だと分かりやすい。
- 描画の時間は、`slices`（既定は 32）と、断面のノードの数に比例する。平面の作り方の 2〜3 倍かかる。上の面に横縞が見えるときは、`slices` を 48 か 64 にする。
- 螺旋を `z` でねじって積んだ竜巻は、筋が詰まって、コップのように見えた。竜巻は、`particle.simulate` の `vortex` か、`shape.spiral` を平面で回す。

### 折れ線（稲妻、放電、ひび）

`shape.bolt` を使う。始点（`start`）と終点（`end`）の位置を保ったまま、鋭い折れ線を 1 ノードで描ける。

```json
"bolt": { "type": "shape.bolt", "start": [0.5, 0.08], "end": [0.5, 0.85], "segments": 7, "jag": 0.09, "width": 0.035, "taper": 0.6, "taperSide": "end", "evolve": "floor(t * 3.8)", "seed": 4 }
```

- `start` と `end` は動かないので、着弾点や接続点に正確に合わせられる。
- `taperSide` を `"end"` にすると始点が太く終点へ向かって細くなり、稲妻の枝や地割れに向く。
- `evolve` を `"floor(t * 4)"` のように階段状にすると、稲妻がぱちぱちと形を入れ替えながら明滅する。連続して動かすと電撃がうねる。
- 放射状の放電は、横向きに 1 本描いて `transform.radial` で並べる。消え際は `width` を 0 にしすぎず、`color.opacity` で落とすと点線になりにくい。

### 自由曲線・片側テーパー・色収差（しなやかな斬撃、風のリボン、ヒット演出）

- **S 字や湾曲したリボン・斬撃**: `shape.curve` を使う。`start`・`control1`・`control2`・`end` で 3 次ベジェ曲線を決め、`trimEnd`（頭が伸びる）と `trimStart`（尾が消える）をずらして動かすと、曲線に沿って光跡が走る。
- **頭が太く尾だけとがる形**: `shape.curve`・`shape.ring`・`shape.line`・`shape.bolt` のすべてに `taperSide`（`"both"` / `"start"` / `"end"`）がある。斬撃や彗星は `"start"`（開始側が細い）にすると頭がくっきりして尾が鋭くなる。
- **衝撃・斬撃・グリッチの RGB ずれ**: 仕上げに `filter.chromatic` を挟む。衝撃波・爆発・ヒットは `mode: "radial"`（中心から外へ行くほどずれる）、斬撃やグリッチは `mode: "linear"`。頂点のフレームだけ `amount` を 0.015〜0.03 に上げて 0 へ戻すとキレが出る。

### 疑似ライティング・セル陰影（アニメ調の煙、水しぶき、岩や氷の立体感）

`filter.shade` を輪郭のしっかりした図形や煙（`filter.threshold` 後）に掛けると、光源の向き（`lightAngle`、左上は `-135`）に沿ったハイライトと影が自動で付く。

- **アニメ調のもくもくした煙**: `steps: 3`（影・中間・ハイライトの 3 段階）、`bevelPx: 8〜12`、`channel: "alpha"` にし、さらに `filter.outline` で濃い輪郭線を付ける。前後の煙クラスターを 2 層に分けて重ねると奥行きが出る。
- **水滴のつや・岩肌**: `steps: 0`（滑らか）や `channel: "luminance"`（ノイズの明暗を凹凸にする）を使い分ける。

### 回る軌道・渦・遠近パース・波（つむじ風、魔法陣、ブラックホール、水面）

- **中心へ巻き込む渦・竜巻**: 放射状の線（`shape.line` → `transform.radial`）やノイズを `distort.swirl` に通す。`angle` を大きくするほど強く巻き込む。`radius` は元絵より大きく保つ（元絵が `radius` をはみ出すと境界で折れる）。
- **衝撃波のレンズ膨張・ブラックホールの吸い込み**: `distort.pinch` を使う。`strength` が正で外へ膨らみ、負で中心へ吸い込む。
- **水面・熱気・同心円の波紋**: `distort.wave` を使う（`linear` で平行波、`ripple` で同心円波）。`phase` を 0 から整数まで動かすと継ぎ目なくループする。
- **床に寝かせる魔法陣・奥行きのある軌跡**: 平行につぶす `transform.affine`（`stretch`）ではなく **`distort.perspective`**（`tiltX` を 45〜65 度、`fov` を 1.4 前後）を使うと、奥が狭く手前が広い本物の遠近パースが付く。
- **斜め上から見た回る輪や帯**: 真上から見た形（`shape.ring`）をキャンバスの中央に描き、`transform.affine` の `stretch` で縦につぶして楕円にする。

```json
"streak": { "type": "shape.ring", "radius": 0.36, "width": 0.07, "softness": 0.02, "arcStart": "360 * t", "arcLength": 220, "taper": 0.7 },
"orbit": { "type": "transform.affine", "in": "streak", "stretch": [1, 0.3], "translate": [0, 0.28] }
```

- **中央に描いて、つぶしてから、動かす**。`transform.affine` が読めるのは、キャンバスに収まっている絵だけ。足元（`[0.5, 0.78]`）に直接描いた輪は、下半分がキャンバスの外で切れている。それをつぶしても、下の欠けた輪になる（警告は出ない）。中央に描けば切れない。`translate` は、つぶした後に掛かる。
- **つぶすと、線も細くなる**。輪の奥と手前（上下）は、太さが `stretch` 倍になる。1px を切った部分は、点線のように途切れる。つぶした後の太さ（`width` × 倍率 × 短辺の px）が 1.5px 以上になるように、太く描く（128px のキャンバスで 0.3 倍なら、`width` は 0.05 以上）。`taper` は 0.7 までにして、弧の先を細くしすぎない。それでも途切れる部分は、`filter.blur` を 1px ほど掛けてつなぐ。
- 回すには、`arcStart` を `"360 * t"` にする（ループ素材で 1 周。360 を超えてもよい）。位相をずらした弧を 2〜3 本重ねると、渦になる。昇らせるなら、`translate` の y を式で動かす。
- **キャラクターを前後から挟み込む 2 層エフェクト（オーラ、魔法陣、バリア、竜巻）**: 出力ノード（`output.spritesheet` / `output.sequence` / `output.gif`）の任意入力 `back` に「キャラの後ろに敷く絵」をつなぎ、`in` に「キャラの手前に重ねる絵」をつなぐ。
  - 地面の魔法陣や輪を 1 回描いて `distort.perspective` で床に寝かせたあと、`shape.rect` と `composite.mask`（`invert: false` / `true`）で奥半分と手前半分に分割すると、上流の描画を共有したまま正確に 2 層へ分けられる。
  - 確認時は `fxgraph render <file> --ref silhouette`（または実キャラの PNG パス）を付けると、コンタクトシート上で `奥(back) → キャラ → 手前(in)` の順に挟み込まれた絵が見られる（成果物には入らず、`<名前>-front` と `<名前>-back` の 2 組として書き出される）。
  - 単層シートのまま奥行き感を出したい場合は、奥の側を細く・薄く描いて疑似的に見せる。
- まわりを回る粒や、渦を巻いて集まる粒は、`particle.simulate` の `vortex` と `attract` で作れる。

### 硬い物（氷、岩、結晶、破片）

光や煙と違い、輪郭が硬く、面のある物は、作り方が変わる。`recipes/shatter.fx.json` が例。

- **輪郭**。`softness` を小さく（0.004 前後）して、硬い縁にする。岩や氷の破片・かけらは、`shape.polygon` の `jitter`（0.5〜0.85）と `seed` で不規則な多角形を作れる。先細りの形を放射状に並べると、星や花、葉に見えやすい。結晶は、縦長の形を 1 本立てるか、大きさの違う数本を束ねる。
- **面の塗り分け**。白い形に、不透明なグレー（`gradient.linear` を `color.levels` で 2 段にしたもの）を `composite.blend` の `multiply` で掛けると、形はそのままで、面ごとに明るさが変わる。`color.ramp` で、暗い面を濃い色（`"darken($color, 0.6)"`）、明るい面を淡い色（`"lighten($color, 0.9)"`）にする。
  `color.opacity` で明るさを下げると、不透明なグレーではなく、半透明の白になる。重ねたときに下が透けるので、面の塗り分けには使わない。
- **縁**。`filter.outline` で、濃い色の縁を付ける（`"color": "darken($color, 0.6)"`）。明るい背景でも輪郭が読める。
- **ひび**。`noise.voronoi`（`edge`）を `filter.threshold`（`invert`、`level` 0.05 前後）に通すと細い線になる。`composite.mask`（`invert`）で、形から切り抜く。大きさを params で変えるなら、`level` を区画の細かさに比例させる（「params に出す」の「取り残しやすい値」）。
- **砕ける**。同じ `scale` と `seed` の `noise.voronoi`（`cell`）を、`distort.displace` の `map` にすると、区画ごとに別の向きへずれて崩れる。`filter.dissolve` の `map` にすると、区画ごとに消える。破片は、その場でずれるだけで、回ったり遠くへ飛んだりはしない（`distort.displace` は、各画素が `amount` 以内の離れた位置を読むだけなので、絵は `amount` より遠くへ動かない）。飛び散る破片は、小さな三角形（`shape.polygon`。頂点を右へ向ける）を `particle.emit`（`spread` 360、`stagger` 0、`align`。`start` を砕ける時刻に）で飛ばして追加する。`recipes/shatter.fx.json` の `shards` が例。

## params に出す

人間が後から GUI のスライダーで修正できるように、見た目を決める値は `params` に出す。

- 必ず出すもの: 主役の色、全体の大きさ。
- 出すとよいもの: 光の強さ、速さ（何割の時間で出し切るか）、向き、数、模様の種（`seed`）。
- 長い書き方にして、`label`（日本語）と `min`、`max` を付ける。
- **大きさは 1 つの params にまとめ、ほかの寸法はその式で書く**（`"$size * 0.3"`）。`size` を変えたら全体が追従するようにする。寸法を直接の数値で書くと、スライダーを動かしても一部しか変わらない。
- 取り残しやすい値:
  - ノイズの細かさ（`noise.fbm`、`noise.voronoi`、`filter.dissolve` の `scale`）。大きさに**反比例**させる（`"1.3 / $size"`）。固定のままだと、小さくしたときに模様が粗すぎ、大きくしたときに細かすぎる。
  - px で書く値（`radiusPx`、`widthPx`）。`"$size * 19"` のように式にする。
  - `softness`、`offset` や `translate` の移動量。
  - `noise.voronoi` の `edge` から作る線（ひび、網目）の、`filter.threshold` の `level`。`level` は区画の幅に対する割合なので、大きさを下げて区画が細かくなると、線が 1px を切って点線になる。`noise.voronoi` の `scale` に比例させる（`scale` が `"$pieces / $size"` なら、`level` は `"0.007 * $pieces / $size"`）。線の太さは、およそ `level ÷ scale × 短辺の px`。
  - 影、縁、明るい面の色。主役の色の、色の式で書く（`"darken($color, 0.6)"`）。固定の色で書くと、色を変えたときに、そこだけ元の色のまま残る。影の濃さを人間に調整させたいなら、量を params に出す（`"darken($color, $shade)"`）。
- `min` と `max` は、その範囲で絵が破綻しない値にする。端にするとエラーになる場合は、`validate` が `W_PARAM_RANGE` で教える。
- **端の絵と耐性は、`--sweep bounds` や `--set` で描いて確認する**。`fxgraph render <file> --sweep bounds` なら、既定値・各数値の `min`/`max`・`bool` 反転・色相シフトを 1 回で一括検証でき、端切れ（`W_CLIPPED`）や色追従を 1 枚の比較コンタクトシート（`<名前>.sweep.contact.png`）で確認できる。乱数の種をまとめて試すなら `--sweep seed=0..19`。個別に試すときは `--set size=<値>` を使う。
  `--set` の画像は、名前が決まっている（`<名前>.set.contact.png`）。続けて描くと、上書きされる。見比べるなら、`--out` で出力先を分ける（`--out out/<名前>/size-min`）。

## ループ素材

`canvas.loop` を `true` にすると、最後のフレームの次が最初につながる前提になる（t は 0 から 1 の手前まで進む）。継ぎ目をつなげる方法:

- **流れるノイズ**: `noise.fbm` の `tile` を `true` にして、`offset` を整数だけ動かす（`{ "from": [0, 0], "to": [0, -1] }`）。1 ループでキャンバス 1 枚ぶん流れる（16 フレームなら 1 フレームに 8px）。
- **ゆっくり揺れるノイズ**: それより遅くしたいときは、流すのをやめて、`offset` を小さな円で回す（`["0.08 * cos(t * TAU)", "0.08 * sin(t * TAU)"]`）。`tile` は要らない。
- **沸き立つノイズ**: `evolveLoop` を 2 にして、`evolve` を 0 から 2 へ動かす。1 ループで模様が 2 回入れ替わる速さになる。16〜20 フレームでは速く、フレームごとに形が跳んで見えることがある。
- **ゆっくり沸くノイズ**: `evolve` を式で往復させる（`"0.4 + 0.4 * sin(t * TAU)"`）。`evolveLoop` は要らない。行って戻る動きなので、流れではなく「呼吸」に見える。
- **回転**: 対称な図形は、対称の角度だけ回す（三角形は 120 度、`repeat` が 2 の `distort.polar` は 180 度）。
- **脈動**: 式で `sin(t * TAU)` を使う（`"0.85 + 0.15 * sin(t * TAU)"`）。t が 1 周すると元に戻る。
- **湧き続ける粒**: `particle.emit`。ループ素材では、粒が 1 周の間に 1 回ずつ出て、継ぎ目をまたいで続く。`stagger` を 1 にする。
- **昇り続ける煙、舞い続ける火の粉**: `particle.simulate`。同じく `stagger` を 1 にする。先頭のフレームの前に 2 周ぶんが計算されるので、フレーム 0 から粒が出ている。`filter.trail` の尾も、継ぎ目をまたいで続く。
- **円運動**: `"center": ["0.5 + 0.2 * cos(t * TAU)", "0.5 + 0.2 * sin(t * TAU)"]`。

tween の `from` と `to` が違う値のままだと、継ぎ目で絵が跳ぶ。コンタクトシートで、最後のフレームと最初のフレームが続いて見えるかを確認する。標準出力の「ループの継ぎ目」の数字も見る。大きく跳ぶと `W_LOOP_SEAM` が出る。

## プリセット

`presets/` のファイルは、仕上がったエフェクト。動きの型と、属性の組み合わせで並べてある。一覧は `presets.md`（題材、絵の説明、用途、大きさと時間、調整値）。
依頼された題材に合うものがあれば、一から書かずに、コピーして、修正する。

1. `presets.md` で、型と属性の合うものを探す。「火の爆発」なら、放射 × 火の `burst-fire`。
2. グラフの保存場所へコピーして、名前を、依頼された名前に変える（`cp <このフォルダ>/presets/burst-fire.fx.json fx/fire-blast.fx.json`）。`presets/` の中のファイルは、書き換えない。
3. 描いて、見る（`fxgraph render fx/fire-blast.fx.json`）。プリセットも、自分の目で確認する。
4. 依頼された内容に合わせて、修正する。まず params（大きさ、色、数）。足りなければ、ノードを修正する。キャンバスの大きさ、フレーム数を変えたら、もう一度、端で切れないか、最後のフレームが空かを見る。
5. `description` を、依頼された題材の説明に書き換える。
6. 「納品の前に」を確認する。

- 選ぶ前に絵を見たいときは、そのまま描ける（`fxgraph render <このフォルダ>/presets/burst-ice.fx.json`。出力は `out/burst-ice/`）。
- 色を替えただけでは、別の属性にならない。属性の違いは、質感（炎のゆらぎ、氷の硬い縁、雷の折れ線）と、動きの癖（火は昇る、水は落ちる、氷は止まって砕ける）にある。
  合う組み合わせがないとき（収束 × 水がほしいが、あるのは収束 × 火と、放射 × 水）は、型の合うプリセットの骨組み（層の構成と、時間の割り方）に、属性の合うプリセットの層の作り方（グラデーション、質感、粒の動き）を、移す。
- プリセットは、128×128 で作ってある。小さいキャンバスに変えると、細い線や小さい粒が、点になる（「よくある失敗」の、小さいキャンバスの行）。
- レシピとの違い。レシピは、作り方の見本で、ノードが少なく、構造の説明が下にある。プリセットは、層が多い（閃光、本体、輪、粒、余韻）。構造を借りて一から組むなら、レシピのほうが読みやすい。

## レシピ

`recipes/` のファイルは、そのまま `render` できる。題材が近ければ、読んで構造を借りる。**丸ごとのコピーではなく、題材に合わせて形、色、時間を変える**。

| ファイル | 題材 | 構造 |
|---|---|---|
| `explosion.fx.json` | 爆発 | 閃光（円、すぐ消える）＋火球（円→displace→ramp→dissolve）＋衝撃波（ring）＋火花（line→radial）＋煙（円→displace→ramp→dissolve、遅れて出る）。光るものを layers（add）でまとめて glow、煙を下に敷く |
| `slash.fx.json` | 斬撃 | 弧（ring の `arcLength` を一気に伸ばし、`taper` で三日月形に）× 弧に沿った筋（fbm の stretch→polar）。振り切った後は `arcStart` を進めて尾を縮める |
| `hit.fx.json` | ヒット | 十字の閃光（polygon の `star`）2 枚＋芯（円）＋輪（ring）＋火花（line→radial）。10 フレームで終わる |
| `smoke.fx.json` | 煙 | かたまり（円、のぼりながら大きく）→displace で輪郭を乱す→濃淡のノイズで mask→blur→ramp（影の色と煙の色）→dissolve |
| `aura.fx.json` | オーラ（ループ） | 縦長の範囲（rect）から人の立つ位置をくり抜き、上へ流れる縦長のノイズ（tile）で mask。足元に、つぶした輪 |
| `magic-circle.fx.json` | 魔法陣（ループ） | 輪 2 本＋文字の帯（fbm→threshold→polar）＋六芒星（三角形 2 枚の outline）＋目盛り（rect→radial）。帯と星を逆向きに回す |
| `shatter.fx.json` | 砕ける結晶 | ひし形を縦に伸ばし、左右の面を塗り分ける。ひび（voronoi の edge）を切り抜き、区画ごとにずらして（displace）、区画ごとに消す（dissolve）。砕ける瞬間から、破片を飛び散らせる（particle.emit の `start`）。光や煙ではない、硬い物の例 |

レシピは、どれも主役の大きさを params 1 つにまとめてある。影、縁、明るい面の色は、主役の色から色の式で作ってある（`shatter` と `smoke` は、影の濃さも params にある）。
`explosion`（炎の縁と芯）、`shatter`（影と縁）、`smoke`（影）は、明るさだけでなく、色相と彩度もずらしている。
ただし、ノイズの細かさやにじみの半径まで式にしてあるのは `explosion` だけ。ほかのレシピをまねるときは、「params に出す」の「取り残しやすい値」を確認する。

レシピにない題材は、動きと質感の近いレシピを組み合わせて考える。1 つのレシピに当てはめようとしない。

- 広がって消える（衝撃、波紋、閃光）→ `hit`、`explosion` の輪と光
- 立ちのぼる、まとう（回復の光の柱、毒の霧、炎、冷気、バフ）→ `aura`（足元の輪、上へ流れる模様）、`smoke`
- 走る、切る（爪、斬撃、風の刃）→ `slash`
- 折れ曲がって走る（雷、放電、地割れ）→ どのレシピにもない。「折れ線」。着弾点の光は `hit`
- まわりを回る（つむじ風、回る帯、巻き上がる風）→ どのレシピにもない。「回る軌道」。足元の輪は `aura`
- 置かれて回る（結界、ターゲット、召喚）→ `magic-circle`
- 硬い物が現れる、砕ける（氷、岩、結晶、盾）→ `shatter`
- 粒が昇る、湧く、飛び散る（回復の粒、泡、きらめき、破片）→ どのレシピにもない。「粒を次々に出す」の `particle.emit`
- 粒が落ちる、ゆらぐ、尾を引く（放物線の火花、ゆらぐ煙や火の粉、流れ星、軌跡）→ どのレシピにもない。「粒を重力や風で動かす、尾を引かせる」の `particle.simulate` と `filter.trail`

題材の「らしさ」は、形と色と動きの組み合わせで決まる。書き始める前に、その題材を見分ける手がかりを 3 つ言葉にする（例: 雷なら「白から黄の鋭い色」「折れ曲がった細い線」「一瞬で走って、ちらついて消える」）。それが絵に出ているかを、毎回の画像で確認する。

キャラクターに重ねるエフェクトは、キャンバスのどこにキャラクターが立つかを先に決める（ふつうは中央。足元は、中央より少し下）。キャラクターを隠さないように、中央は薄くするか、空ける。

## スプライトの加工

既存の PNG を `image.load` で読み、加工して書き出す。`fxgraph new <file> --image <png>` でテンプレートが作れる。

```json
{
  "version": 1,
  "canvas": { "size": [20, 20], "frames": 8, "fps": 8, "loop": true },
  "nodes": {
    "sprite": { "type": "image.load", "path": "sprites/slime.png" },
    "hit": { "type": "color.fill", "in": "sprite", "color": "#ffffff", "amount": { "keys": [[0, 1, "outQuad"], [0.5, 0]] } },
    "edged": { "type": "filter.outline", "in": "hit", "widthPx": 1, "color": "#ffffff", "shape": "diamond" },
    "out": { "type": "output.spritesheet", "in": "edged" }
  }
}
```

- `path` は、**グラフファイルのあるフォルダからの相対パス**。PNG・APNG・GIF・WebP に対応（アニメーション GIF / APNG / WebP は全コマを自動で横並びストリップに展開し、フレーム順に再生または `cell` で制御できる）。
- キャンバスは、縁取りや光の幅だけ画像より大きくする（1px の縁なら、上下左右に 1〜2px）。等倍（`fit` が `none`）なら、画像は中央に置かれ、ドットはぼけない。
- 画像がスプライトシートなら、`columns` と `rows` を書くと、フレーム番号の順に 1 コマずつ切り出す。
- アウトライン: `filter.outline`。ドット絵の 1px の縁は、`shape` を `diamond`（斜めに付けない）か `square`（斜めにも付ける）にする。
- ヒットフラッシュ: `color.fill` の `amount` を、1 から 0 へ短い時間で戻す。
- 色替え: `color.hsv` の `hue`。決まった色に塗り替えるなら、`color.ramp` の `keepAlpha` を `true` にする。
- 色違いを 1 枚のシートに並べるには、式の `frame`（フレーム番号）を使う（`"hue": "frame * 90"`）。

同じ加工を、何枚ものスプライトに掛けるときは、グラフを 1 つ作って、`--image` で画像ごとに描く。グラフを、画像の数だけコピーしない。

```sh
fxgraph render fx/outline.fx.json --image sprites              # sprites/ の PNG の全部に掛ける
fxgraph render fx/outline.fx.json --image sprites/slime.png    # 1 枚だけ
```

- グラフは、どれか 1 枚の画像で作って、仕上げる（`image.load` の `path` に、その画像を書く）。`--image` は、その画像を差し替えて描く。グラフファイルは変わらない。
- 出力の名前は `<画像の名前>-<グラフの名前>`（`slime-outline`）。出力先は `out/<名前>/`。`--export` と一緒に使える。`--watch` も付けるときは、`--export` を、`--image` とは別のフォルダにする（同じだとエラー）。
- キャンバスは、画像の大きさに合わせて変わる（等倍で置いているとき）。グラフで取った余白は、そのまま残る。大きさを、px ではなく、キャンバスに対する割合で書いたノードは、画像の大きさで見た目が変わるので、縁取りやにじみは px で書く（`widthPx`、`radiusPx`）。
- スプライトシートの画像（`columns`、`rows`）は、どの画像も、同じコマの数として読む。
- `image.load` が 2 つ以上あるグラフは、`--image-node <ノード ID>` で、差し替えるノードを選ぶ。
- 大きさや絵柄の違う画像に掛けたら、コンタクトシートを、何枚か開いて確認する（いちばん小さい画像、いちばん大きい画像）。

## 書き出しの形式

出力ノードは、種類ごとに 1 つずつ置ける。どれも同じノードを `in` にする。

| ノード | 出すもの | 使い道 |
|---|---|---|
| `output.spritesheet` | `<名前>.sheet.png`、`<名前>.sheet.json` | ゲームに組み込む素材。必ず置く |
| `output.sequence` | `<名前>.frames/<名前>_00.png`…、`<名前>.frames.json` | 連番しか読めないツール向け |
| `output.gif` | `<名前>.gif` | 動きの確認と、人に見せる用。256 色に減色される |
| `output.apng` | `<名前>.apng` | フルカラー・フルアルファのアニメーション PNG（減色なし） |

取り込み先に合わせて、`output.spritesheet` のパラメータで並べ方や形式を変える。`columns`（フレーム数以上にすると横 1 列）、`paddingPx`（フレームの間）、`marginPx`（外周）、`scale`（整数倍に拡大）、`premultiplied`、`additive`（加算合成用・黒背景不透明）、`trim`（余白トリミング）、`powerOfTwo`。
`<名前>.sheet.json` の `rects` に各フレームの `[x, y, 幅, 高さ]` が入り、`trim: true` のときは `sourceRects` も出力される。取り込む側は、これを読めば切り出せる。

## ゲームに入れる

`render` に `--export <dir>` を付けると、成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す。
置くのは、絵（PNG）と、取り込み用のファイルの 2 つだけ。コンタクトシートや統計は、`--out`（既定は `out/<名前>/`）にだけ出るので、素材のフォルダには混ざらない。

```sh
fxgraph render fx/hit.fx.json --out out/hit --export assets/fx --format texturepacker
```

| `--format` | 置くファイル | 読む側 |
|---|---|---|
| `godot` | `<名前>.png`、`<名前>.tres` | Godot 4。`.tres` は `SpriteFrames`（`AnimatedSprite2D` の `sprite_frames` に入れる）。アニメーションは 1 つで、名前は `default` |
| `texturepacker` | `<名前>.png`、`<名前>.json` | Phaser、PixiJS。フレームの名前は `<名前>_00`、`<名前>_01`…。アニメーションの名前は `<名前>` |
| `aseprite` | `<名前>.png`、`<名前>.json` | Aseprite 互換 JSON（各フレームの `duration` ミリ秒、`meta.frameTags`、`meta.slices` のアンカー `pivot` 付き） |
| `sheet`（省いたとき） | `<名前>.sheet.png`、`<名前>.sheet.json` | そのほか。`rects`（各フレームの位置）を、ゲームの側のスクリプトで読む |

- 複数エフェクトをまとめて書き出すときに `--manifest <file>` を添えると、書き出した全シートのファイル名・フレーム数・`fps`・`loop`・`anchor`・`additive`・層（`front`/`back`）を名前順でまとめた決定的なマニフェスト JSON を一緒に出力できる。

- グラフ（`*.fx.json`）は、ゲームのリポジトリの、素材のフォルダの外に置く（`fx/` など）。原本はグラフで、素材のフォルダの内容は、いつでも書き出し直せる。
- どの形式で、どのフォルダへ書き出すかは、ゲームのリポジトリのルールに従う（そのリポジトリの CLAUDE.md や、スクリプトに書いてある）。書いていなければ、人間に聞く。
- グラフに `output.spritesheet` が要る。並べ方、余白、拡大は、そのノードのパラメータのとおりに出る。
- `--export` は、`--node`、`--set`、`--sweep` と一緒には使えない（確認用で、成果物を出さない）。
- `godot` は、書き出し先を、Godot のプロジェクト（`project.godot` のあるフォルダ）の中にする。`.tres` は、絵を `res://` からのパスで参照する。書き出した後で、ファイルを別のフォルダへ動かさない（動かすなら、`--export` を変えて、書き出し直す）。`trim: true` は `AtlasTexture.margin` に、非中央の `canvas.anchor` は `metadata/fxgraph_anchor`・`metadata/fxgraph_offset` に、`additive: true` は `metadata/fxgraph_additive` に出力される。
- 速さ（fps）と、繰り返すか（loop）は、取り込み用のファイルに入っている（`godot` は `speed` と `loop`、`texturepacker` は `meta.fps` と `meta.loop`）。ゲームの側のコードに、数字を転記しない。グラフを修正して書き出し直せば、ゲームの側は変えずに済む。
- 置く位置の基準は、`canvas.anchor`（省略時は `[0.5, 0.5]` の中央。足元基準なら `[0.5, 0.85]` など）。`texturepacker` では各フレームの `anchor`、`sheet.json` では `anchor`、`godot` では `metadata/fxgraph_offset` に反映される。
- ゲームの側のコード（エフェクトを出す部分）を書いたら、その動きも確認する。素材を再生する検査がリポジトリにあっても、それが見るのは、素材が再生できるかまでで、あなたが書いたコードは通らないことが多い。確認する方法がなければ、入力を送って、出たかどうかを調べる小さいスクリプトを書く。確認できなかったら、そう伝える。
- 絵は、ふつうのアルファ合成で、位置を整数にして、等倍で置くと、コンタクトシートと同じ見た目になる。

人間が、エディタ（`fxgraph editor`）で修正している間は、監視を動かしておくと、修正するたびに、ゲームの素材のフォルダへ書き出し直される。

```sh
fxgraph render fx --watch --export assets/fx --format godot
```

- 監視は、Ctrl+C を押すまで終わらない。あなたは、これを実行しない（終わるのを待ち続けることになる）。人間に、このコマンドを伝える。あなたが書き出すときは、`--watch` なしで実行する。
- 監視の出力は、1 回につき 1 行と、警告だけ。絵を確認するときは、`--watch` なしで描いて、コンタクトシートを見る。

Godot（4.7 で確認した）:

```gdscript
var sprite := AnimatedSprite2D.new()
sprite.sprite_frames = load("res://assets/fx/hit.tres")
sprite.position = hit_position
add_child(sprite)
sprite.animation_finished.connect(sprite.queue_free) # 1 回きりのエフェクトは、終わったら消す
sprite.play(&"default")
```

Godot は、PNG を、取り込んだものから読む。書き出し直した後は、エディタに戻る（取り込み直される）か、`godot --headless --path <プロジェクトのフォルダ> --import` を実行する。
PNG の隣に Godot が作る `<名前>.png.import` は、消さない。
Godot の取り込みの既定（Fix Alpha Border）は、ごく薄い画素の色を、近くの濃い画素の色に変える。にじみの裾の色が、わずかに変わる（測った例では、最大 16 階調、画素の 0.1%）。ふつうは、そのままでよい。

Phaser（4.2 で確認した）:

```js
// preload
this.load.atlas("hit", "assets/fx/hit.png", "assets/fx/hit.json");

// create。JSON の meta と animations は、テクスチャの customData に入っている
const data = this.textures.get("hit").customData;
this.anims.create({
  key: "hit",
  frames: data.animations.hit.map((frame) => ({ key: "hit", frame })),
  frameRate: data.meta.fps,
  repeat: data.meta.loop ? -1 : 0,
});
const sprite = this.add.sprite(x, y, "hit");
sprite.once(Phaser.Animations.Events.ANIMATION_COMPLETE, () => sprite.destroy()); // 1 回きりのエフェクトは、終わったら消す
sprite.play("hit");
```

PixiJS（8.23 で確認した）:

```js
const sheet = await Assets.load("assets/fx/hit.json"); // 絵（meta.image）も、一緒に読まれる
const sprite = new AnimatedSprite(sheet.animations.hit);
sprite.animationSpeed = sheet.data.meta.fps / 60; // animationSpeed は、1 で 60 フレーム毎秒
sprite.loop = sheet.data.meta.loop;
sprite.onComplete = () => sprite.destroy(); // 1 回きりのエフェクトは、終わったら消す
app.stage.addChild(sprite);
sprite.play();
```

## よくある失敗と修正方法

| 画像に出る症状 | 原因 | 修正方法 |
|---|---|---|
| 何も描かれない（`W_EMPTY`） | `color.ramp` の入力が暗い。`color.opacity` が 0。入力のつなぎ間違い | `--node` で上流から順に見て、絵が消えるノードを探す |
| ほぼ真っ白（`W_BLOWN_OUT`） | `filter.glow` の `add` で内側まで明るくなった。ramp の白い停止点が手前すぎる。`add` で何枚も重ねた | glow の `mode` を `behind` に、`strength` を下げる。ramp の白を 1 に近い位置へ。重ね方を `screen` か `max` に |
| 輪郭が単純な円のまま | ゆがめていない。ゆがみが弱い | `distort.displace` の `amount` を上げる。`map` の `scale` を 3〜6 にする |
| ゆがめたら、全体が一方向にずれた | `distort.displace` の `map` に、図形（何もない部分が 0 の画像）をつないだ | `map` には `noise.fbm` をつなぐ |
| つぶした輪や、動かした絵の一部が欠ける | `transform.affine` に入る前の絵が、キャンバスの外へはみ出して切れている（足元に描いた輪の下半分など）。警告は出ない | 図形をキャンバスの中央に描き、つぶしてから `translate` で動かす。`--node` で、つぶす前の絵を見る |
| つぶしたら、線が点線になった | 縮めた向きには、線も細くなる。1px を切った部分が途切れる | つぶす前に太く描く（太さ × 倍率が 1.5px 以上）。`taper` を下げる。`filter.blur` を 1px ほど掛ける |
| 消えかけの部分が、濃い色の板や帯になる | `color.ramp` の前で消している（`color.opacity`、`softness` の大きい `filter.dissolve`）。明るさが落ちて、ramp の影の色を通る | `filter.dissolve` の `softness` を 0.03 前後にする。または、ramp の後で消す |
| 何もない部分まで色が付く | `color.ramp` の先頭の色が透明でない | 先頭を `#00000000` にする |
| 端で切れる（`W_CLIPPED`） | 図形かにじみが大きい | 大きさの params を下げる。にじみの `radiusPx` だけ余白を取る |
| 最後のフレームに絵が残る（`W_ENDS_VISIBLE`） | 消す処理がないか、遅い | `filter.dissolve` の `amount` か `color.opacity` を、t = 1 で 1（0）にする |
| 明るい背景で消える | 明るい色と加算だけで作っている | 暗めの色の層（影、煙、濃い色の縁）を `normal` で下に敷く。ramp の途中に濃い色を入れる（`"darken($color, 0.5)"`）。硬い物なら `filter.outline` で濃い縁を付ける |
| 色を変えたら、縁や影だけ元の色のまま | 縁や影を、固定の色か別の params で書いている | 主役の色の、色の式にする（`"darken($color, 0.6)"`、`"lighten($color, 0.8)"`） |
| 影や縁が濁る。炎が、橙の濃淡だけで平板 | 影や芯を、`darken` と `lighten` だけで作っている（色相が全部同じ） | `hue` で色相を少し回し、`saturate` で彩度を上げる（`"darken(saturate(hue($color, -16), 1.2), 0.5)"`、`"lighten(hue($color, 21), 0.6)"`） |
| 小さく縮めたら、形がつぶれた | 数 px の大きさでは、十字が点や線になる。輪は、太さが 1px を切ると点線になる | 0 まで縮めずに、小さくなる手前で消す（`color.opacity`、同じ時刻のキーで跳ばす）。細い輪は、太さではなく不透明度で消す |
| 小さいキャンバス（64px 以下）で、星や十字が、点や玉になる | 腕の太さが 1px を切る。`shape.polygon` の星は、半径が 7px ほどだと、腕が残らない。レシピは、128px のキャンバスで作ってある | 小さい十字は、先のとがった線（`shape.line` の `taper` 1）を 2 本、`composite.layers` の `max` で重ねる。太さは 2px 以上にする。大きさを params の式で書くなら、下限を付ける（`"max($size * 0.09, 0.03)"`）。レシピを小さいキャンバスにコピーするときは、太さと `softness` が何 px になるかを確認する |
| 星や葉、花に見える | 先細りの形を、等間隔で放射状に並べた | 形を変える。本数を減らして大きさを変える。向きをそろえて束ねる |
| フレームごとに形が跳ぶ | ノイズの `evolve` が速い。`distort.displace` の `amount` が大きく、`map` の模様が大きい | `evolve` を 1 フレームに 0.03〜0.06 にする。`amount` を下げるか、`map` の `scale` を上げる |
| 動きが単調 | 全部が同じ時間で動いている。ease が linear | 要素ごとに `start`、`end` をずらす。出だしを `outExpo` に |
| `particle.emit` の粒が出ない、位置がずれる | `in` の絵が中央にない（ずれた量だけ、粒もずれる）。粒がキャンバスの外へ飛んでいる。`fadeIn` と `fadeOut` が長く、濃くなる前に消えている | 粒の絵は `[0.5, 0.5]` に小さく描く。`origin`、`distance` を確認する。`--node` で、粒の絵と、`particle.emit` の出力を別々に見る |
| 粒だけの絵で、最初のフレームが空 | `fadeIn` が 0 でないので、出た瞬間は透明 | `fadeIn` を 0 にする。または、最初のフレームに別の要素（閃光、輪）を置く |
| 粒が、出てほしい時刻より前から出ている | `particle.emit` は、`start`（既定は 0）から出る | `start` を、出始める時刻にする（稲妻が届く時刻、砕ける時刻） |
| 尾（`filter.trail`）が、点々に途切れる | 絵が 1 フレームに進む距離が、絵の大きさより大きい | `substeps` を増やす（8、16）。絵を、進む向きに長く描く。フレーム数を増やす |
| 尾が見えない、短い | `length` が短い。元の絵が暗い（暗い部分ほど早く消える） | `length` を上げる。元の絵の中心を明るくする |
| 最後のフレームに、尾や粒が残る（`W_ENDS_VISIBLE`） | 元の絵が、最後の近くまで出ている | 元の絵を 1 − `length` までに消す。粒は、`particle.simulate` の時間の規則で、t = 1 までに消える |
| `particle.simulate` の粒が、キャンバスの外へ出る（`W_CLIPPED`） | `speed` が大きい。`gravity` で落ちきっている | `speed` を下げる。`drag` を上げる。`origin` を上げる。`lifeJitter` で、落ちる前に消す |
| 連番の粒に、まっすぐな切り口が見える（`W_CELL_CLIPPED`） | `image.flipbook` の塊が、コマの端に達している | 塊の大きさ、ゆがみ、動きを小さくする。小さくした分は、粒の `scaleStart` と `scaleEnd` で大きくする |
| 連番の粒が、動かずに同じ絵のまま（`W_FLIPBOOK_MODE`） | 粒に `cellMode` がない | `"cellMode": "life"` を書く |
| 立体に、垂直に切れた面が見える（`W_SLICE_CLIPPED`） | `image.volume` の断面の絵が、断面の端に達している | 断面の図形、ゆがみ、動きを小さくして、上下左右に余白を残す |
| 立体が、縦に伸びて見える、縦の筋が出る | `height` が図形の直径と合っていない。ノイズの `evolve` に `z` を渡している | `height` を直径に合わせて動かす（縁を大きくぼかした円なら、直径の 0.8 倍ほど）。`z` は `depth` に渡す |
| 立体が、平らな円に見える | 影が弱い。光が正面から当たっている | `shadow` を 1 以上に、`ambient` を 0.1 前後に、`lightElevation` を 20 前後にする |
| 連番の粒が、ぼやける | コマの解像度より大きく表示している | `cellScale` を、粒の `scaleEnd` の最大値に近づける |
| 小さくて見えない | `solid` が 0.02 未満 | 大きさの params を上げる。細い線は `width` を上げるか glow を追加する |
| ループの継ぎ目で跳ぶ | 一周して戻らない値がある | 「ループ素材」の方法にする |
| エラー `E_EXPR` | 式、色の式の書き間違い | メッセージの位置と修正方法を読む。`t` は tween や keys の中では使えない。色に `* 0.5` は書けない（`darken`、`alpha` を使う） |

原因が分からないときは、`fxgraph render <file> --node <id>` で途中のノードを見る。上流から順に見れば、絵が壊れるノードが分かる。

## 納品の前に

- [ ] `validate` で、エラーも警告もない。
- [ ] `render` の警告がない（意図したものは、理由を言える）。
- [ ] コンタクトシートを開いて、説明なしで題材が分かる。
- [ ] `contact.light.png` を開いて、明るい背景でも読める。
- [ ] 主役の色と大きさが `params` にあり、`label`、`min`、`max` が付いている。
- [ ] 大きさを `min` と `max` にして描き（`--set`）、全体が追従し、形がつぶれず、端で切れない。
- [ ] 色を別の色にして描き（`--set`）、影、縁、明るい面が追従する。
- [ ] ノード ID が役割を表している（`fireBall`、`shockRing`。`n1` や `circle2` にしない）。意図が伝わりにくい箇所に `comment` がある。
- [ ] ループ素材なら、最後のフレームが最初につながる。ループでなければ、最後のフレームが空か、ほぼ空。
- [ ] `output.spritesheet` がある。
- [ ] ゲームに入れるなら、`--export` で書き出した（「ゲームに入れる」）。書き出した後で、グラフを修正していない（修正したら、書き出し直す）。ゲームの側で、再生されることを確認した。
