# fxgraph

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org/)
[![Nodes](https://img.shields.io/badge/Nodes-100-7c5cff.svg)](docs/NODES.md)

**AI（CLI）と人間（GUI エディタ）が同じ JSON ノードグラフ（`*.fx.json`）を編集して、2D ゲーム用のエフェクトとスプライト加工を作るツール。**

> *A deterministic WebGL2 node-graph VFX & sprite-processing tool for 2D games, designed for seamless collaboration between AI agents (CLI + visual contact sheets) and humans (local GUI editor) on a single `*.fx.json` file.*

WebGL2 ベースの決定的なレンダラ、**全 100 種のノード**、タイムライン・波形スパークライン・当たり判定枠・自動変異探索・ループ継ぎ目チェックを備えたローカル GUI エディタ、Godot 4 / Unity / Phaser / PixiJS / Aseprite 向けの書き出し・MaxRects メガアトラス化・当たり判定 JSON・パレット減色 PNG・品質監査 CLI、そして AI エージェント向けスキル（`skills/fxgraph/`）をひとまとめに備えています。

![fxgraph GUI エディタ（調整画面：ヒットボックス枠・エネルギー波形・品質スコア・タイムライン）](docs/images/editor-tune.png)

---

## 作成例

すべて単一の `*.fx.json` グラフファイルから WebGL2 でプロシージャルに生成（または既存スプライトを加工）した例です。

| 爆発 | 落雷 | 斬撃 |
| :---: | :---: | :---: |
| ![爆発](docs/images/fx-explosion.gif) | ![落雷](docs/images/fx-bolt.gif) | ![斬撃](docs/images/fx-curve-slash.gif) |
| [`recipe-explosion.fx.json`](examples/recipe-explosion.fx.json)<br>閃光・火球・衝撃波・火花・煙 | [`bolt.fx.json`](examples/bolt.fx.json)<br>稲妻・地面リング・破片 | [`curve-slash.fx.json`](examples/curve-slash.fx.json)<br>ベジェ曲線軌跡・色収差 |

| 玉虫歯車魔法陣 | 液状 SDF ドット融合 | 曲げ電弧＆Plexus 放電網 |
| :---: | :---: | :---: |
| ![玉虫歯車魔法陣](docs/images/fx-gear-iridescence.gif) | ![液状 SDF ドット融合](docs/images/fx-blob-sdf-pixel.gif) | ![曲げ電弧＆Plexus 放電網](docs/images/fx-sparkle-bend-plexus.gif) |
| [`gear-iridescence.fx.json`](examples/gear-iridescence.fx.json)<br>歯車 SDF・薄膜干渉虹光沢・閃光 | [`blob-sdf-pixel.fx.json`](examples/blob-sdf-pixel.fx.json)<br>有機塊・Smooth SDF 融合・色トレス整理 | [`sparkle-bend-plexus.fx.json`](examples/sparkle-bend-plexus.fx.json)<br>アーチ曲げ・近接粒連結 Plexus・閃光 |

| セル調煙 | グリッチバリア | スプライト加工 |
| :---: | :---: | :---: |
| ![セル調煙](docs/images/fx-cel-smoke.gif) | ![グリッチバリア](docs/images/fx-hex-glitch.gif) | ![スプライト加工](docs/images/fx-sprite-hit.gif) |
| [`cel-smoke.fx.json`](examples/cel-smoke.fx.json)<br>疑似ライティング・セル陰影・輪郭 | [`hex-glitch.fx.json`](examples/hex-glitch.fx.json)<br>六角パターン・色ずれグリッチ | [`sprite-hit.fx.json`](examples/sprite-hit.fx.json)<br>既存 PNG への白縁取り・ヒット閃光 |

このほか、[`samples/`](samples/) に **45 種** のプリセット、[`examples/`](examples/) に **66 種** のサンプルグラフ、[`skills/fxgraph/sprite-presets/`](skills/fxgraph/sprite-presets/) に **18 種** のスプライト加工プリセット、[`skills/fxgraph/parts/common.fx.json`](skills/fxgraph/parts/common.fx.json) に **20 種** の再利用可能な共通部品を収録しています。

---

## 主な特徴

- **単一の JSON ファイルが唯一の正**: グラフファイル（`*.fx.json`）だけを AI（CLI）と人間（GUI エディタ）が共有して編集します。GUI からの変更は未編集行の書式を保ったまま書き戻し、外部からの変更はリアルタイムにプレビューへ反映されます（UI 確認状態は一切 `.fx.json` に書きません）。
- **AI が自分の目で見て直せる**: `fxgraph render` は暗背景・明背景のコンタクトシート PNG とフレーム統計・描画警告（端切れ・残り絵・白飛び・ループ継ぎ目等）を必ず出力し、さらに 5 軸 100 点品質採点（`score`）・静的リント（`lint`）・参照 GIF/PNG からの自動ドラフト生成（`draft`）・画風一括変換（`mutate-style`）を備えています。
- **決定的レンダリング**: ヘッドレス Chromium（Playwright）＋ SwiftShader による WebGL2 描画を採用し、並列描画（`--jobs`）やキャッシュ利用時も含め、同じグラフ・環境なら出力がバイト単位で再現されます。
- **100 種のノード & サブグラフ部品**: 形状・ドメインワープ／カールノイズ・パターン・歪み・物理パーティクル（マスク放出／輪郭エッジ放出・外部フォース・障害物衝突・目標シルエット集合・カーブ軌跡リボン・近接連結 Plexus）・JFA 距離場・薄膜干渉・2D 再ライティング・玉ボケ・ドット絵色トレス整理・Smooth Boolean SDF 合成・再利用可能なサブグラフ（`parts`）をサポート。
- **ゲームパイプライン連携**: スプライトシート / GIF / APNG / WebP / 連番 PNG に加え、Godot 4（`.tres`・加算用 `.additive.tres`・法線ペア `CanvasTexture`）・Unity（`.tpsheet` + `.unity.json`）・TexturePacker（Phaser / PixiJS 等）・Aseprite の 5 形式書き出し、MaxRects ビンパッキング＆エッジ押し出し（`--extrude`）対応の統合メガアトラス（`pack`）、マルチ解像度 LOD 一括ビルド（`build`）、フレーム別タイト当たり判定 JSON（`--hitboxes`）、決定的 4D メディアンカット索引色 PNG 減色（`--quantize`）、TypeScript / Godot 4 GDScript / Unity C# の型付きカタログ自動生成（`--codegen ts|gd|cs`）に対応。

---

## GUI エディタ

`fxgraph editor` はローカル専用サーバー（`127.0.0.1` 限定、外部通信ゼロ）を起動し、ブラウザ上でリアルタイムにグラフを編集できます。

### ノードグラフ & インスペクタ（「グラフ」画面）
全ノードの現在フレーム出力をサムネイルでライブ表示し、選択ノードの上流・下流データフローや `$param` 影響範囲をハイライト。下流ノードを固定監視できる **ノードピン留め（`📌`）**、上流チェーン比較の **工程帯**、出力ハンドルを空白へドラッグして自動配線追加するクイックメニュー、右クリックからの **ノード種別ワンクリック差し替え**、定数ラベルのドラッグスクラブ＆`$param` 昇格に対応しています。

![ノードグラフ画面（ノードピン留め・データフローハイライト・キーフレーム曲線）](docs/images/editor-graph.png)

### 自動変異探索（GUI Evolve）＆ ライブ品質スコア
グラフの `params` を決定的に変異させた 6 候補をライブ 5 軸採点（明暗・リズム・明瞭度・構図・連続性）付きでランキング表示。ファイルを汚さずに見比べ、気に入った案をワンクリックで適用または `variants` へ保存できます。

![GUI Evolve 自動変異探索モーダル](docs/images/editor-evolve.png)

### ループ継ぎ目チェック・3×3 タイル確認・ライブ静的リント
`loop: true` 素材の最終フレーム・先頭フレーム・差分ヒートマップ（×4.5）を 3 枚並べで数値診断する **継ぎ目チェック**、背景パターン検証用の **3×3 タイル確認**、クリック連射できる **試射（Playtest）**、さらに TopBar の **ライブ静的リント**（ワンクリック整理／`$param` 昇格）と **Undo 履歴ポップオーバー**（多段ジャンプ）を備えています。

![ループ継ぎ目チェック（最終・先頭・差分ヒートマップ）](docs/images/editor-seam.png)

### バリアント同時比較マトリクス & GUI リカラー
1 つのグラフ内に定義した属性違い・色違いバリアント（`variants`）をグリッドで同期再生・比較できます。10 属性テーマの GUI リカラー、色覚多様性シミュレーション、抽出カラーパレットバー、A/B スナップショット比較、2D 法線ライト試照も備えています。

![バリアント同時比較マトリクス](docs/images/editor-variants.png)

### 参照キャラ重ね合わせ & 2 層出力（手前 / 奥）
`--ref silhouette`（または任意の PNG / GIF / スプライトシート）を指定すると、キャラクターを重ねた状態でエフェクトの大きさや前後関係（`front` / `back` の 2 層出力）を確認しながら調整できます。

![参照キャラ重ね合わせ](docs/images/editor-wrap-ref.png)

---

## クイックスタート

### 動作要件

- **Node.js** `>= 22.12`
- **pnpm**（未導入の場合は `corepack enable pnpm`）

### セットアップ

```sh
# 依存パッケージのインストール
pnpm install

# 初回のみ: レンダリング用のヘッドレス Chromium を導入
pnpm --filter fxgraph exec playwright install --only-shell chromium

# ビルド & 型検査
pnpm build

# 環境診断（任意）
pnpm fxgraph doctor
```

### 基本的な使い方

```sh
# 1. サンプルを描画する（out/gear-iridescence/ にスプライトシート・コンタクトシート・統計を出力）
pnpm fxgraph render examples/gear-iridescence.fx.json

# 2. GUI エディタで開く（編集はファイルへ自動書き戻し）
#    ※ examples/ を試しに編集する場合は out/ にコピーしてから開くのがおすすめです
cp examples/gear-iridescence.fx.json out/try-gear.fx.json
pnpm fxgraph editor out/try-gear.fx.json

# 参照キャラを重ねて 2 層オーラをプレビューする
pnpm fxgraph editor examples/wrap-aura.fx.json --ref silhouette

# 3. 組み込みプリセットを検索し、ベースにして新規作成する（スプライト加工も同様）
pnpm fxgraph presets thunder
pnpm fxgraph new out/my-thunder.fx.json --from burst-thunder-plexus --set thunderColor='#ff66aa'
pnpm fxgraph new out/my-slime.fx.json --from sprite-iridescence --image skills/fxgraph/sprite-presets/assets/slime.png

# 4. パラメータ変更・リカラー・画風変換（pixel / anime / painterly / holo / ink）
pnpm fxgraph set out/my-thunder.fx.json canvas.frames=12
pnpm fxgraph recolor out/my-thunder.fx.json --theme ice --variant ice --write
pnpm fxgraph mutate-style out/my-thunder.fx.json --style pixel --out out/my-thunder-pixel.fx.json

# 5. ゲームエンジン向けに書き出す（Godot 4 / Unity / TexturePacker / Aseprite / sheet）
pnpm fxgraph render examples/smear-slash.fx.json --all-variants \
  --export out/game-assets --format unity --hitboxes --quantize 128 \
  --manifest out/game-assets/fx.json --codegen cs

# 6. 複数エフェクトを 1 枚の共有メガアトラスにパックする（MaxRects + エッジ押し出し + 並列描画）
pnpm fxgraph pack samples --out out/atlas --name vfx \
  --format texturepacker --trim --extrude 2 --packer maxrects --dedupe \
  --max-size 2048 --hitboxes --webp --jobs 4 --codegen ts

# 7. 外部通信ゼロの単一 HTML ギャラリー（クリック発射プレイグラウンド付き）を書き出す
pnpm fxgraph preview samples --interactive --out out/gallery.html
```

---

## グラフファイルの例（`*.fx.json`）

以下は衝撃波（[`examples/shockwave.fx.json`](examples/shockwave.fx.json)）の完全な定義です。調整したい値を `params` に切り出しておくと、GUI のスライダーや CLI の `--set` / `variants` からそのまま操作できます。

```json
{
  "version": 1,
  "description": "中心から広がって消える衝撃波",
  "canvas": { "size": [128, 128], "frames": 16, "fps": 24, "loop": false },
  "params": {
    "color": { "type": "color", "value": "#ffb347", "label": "色" },
    "power": { "type": "number", "value": 1.0, "min": 0, "max": 3, "label": "光の強さ" }
  },
  "nodes": {
    "ring":  { "type": "shape.ring", "radius": { "from": 0.05, "to": 0.36, "ease": "outCubic" }, "width": { "from": 0.08, "to": 0.01 }, "softness": 0.02 },
    "noise": { "type": "noise.fbm", "scale": 6, "seed": 42 },
    "warp":  { "type": "distort.displace", "in": "ring", "map": "noise", "amount": 0.03 },
    "tint":  { "type": "color.ramp", "in": "warp", "stops": ["#00000000", "$color", "#ffffff"] },
    "glow":  { "type": "filter.glow", "in": "tint", "radiusPx": 6, "strength": "$power" },
    "fade":  { "type": "color.opacity", "in": "glow", "opacity": { "from": 1, "to": 0, "start": 0.5, "end": 1.0 } },
    "out":   { "type": "output.spritesheet", "in": "fade" }
  }
}
```

---

## AI エージェント（Claude）との協業

[`skills/fxgraph/`](skills/fxgraph/) フォルダには、手順書・形式リファレンス・45 種のプリセット・7 種のレシピ・18 種のスプライト加工・20 種の共通部品ライブラリがすべて自己完結で収められています。ゲーム側リポジトリの `.claude/skills/fxgraph/` へフォルダごとコピーするだけで、AI が以下のループでエフェクトを作成・改善できます。

1. `fxgraph presets` / `fxgraph nodes` で既存のプリセットやノード仕様を確認（参考 GIF/PNG がある場合は `fxgraph draft --from-ref` で自動下書き生成）
2. `*.fx.json` を作成・編集して `fxgraph lint --strict` / `fxgraph validate` で高速に静的検証
3. `fxgraph render` で全フレームを 1 枚に並べたコンタクトシート PNG（暗背景・明背景）と統計・警告を出力
4. コンタクトシートを画像として読み取り、`fxgraph score` の定量評価も参照しながら崩れやタイミングを反復修正
5. 仕上げたグラフを人間が `fxgraph editor` で微調整し、ゲーム素材として書き出し

<p align="center">
  <img src="docs/images/contact-explosion.png" alt="render が出力するコンタクトシート PNG の例" width="560">
  <br>
  <sub><code>fxgraph render</code> が出力するフレーム番号付きコンタクトシート（暗背景）。AI が全フレームの推移を一目で確認できます。</sub>
</p>

---

## 主な CLI コマンド

| コマンド | 概要 |
| --- | --- |
| `fxgraph new <file>` | ひな形・プリセット・レシピ・スプライト加工から新規グラフを作成 |
| `fxgraph presets [検索語]` | 組み込みプリセット・レシピ・スプライト加工の一覧・検索 |
| `fxgraph nodes [type...]` | 利用可能な全 100 ノードの一覧・パラメータ詳細を表示 |
| `fxgraph validate <file>` | ブラウザを起動せず高速にグラフを構文・型検証 |
| `fxgraph lint <file\|dir>...` | ブラウザ不要の静的リント（ループ周期性・`params` 範囲・直書き色・未使用要素、`--strict` 可） |
| `fxgraph info <file>` | ノード構造・推定負荷・`params` 使用箇所・Mermaid 図を表示 |
| `fxgraph set <file> <k>=<v>...` | `params` や `canvas.*` を未編集行を保ったまま安全に書き換え |
| `fxgraph render <file\|dir>...` | 描画・コンタクトシート・`--ref` 重ね合わせ・`--sweep` 境界検証・`--export` 書き出し（`--hitboxes` / `--quantize` / `--codegen ts\|gd\|cs`）・`--jobs` 並列・`--watch`・`--image` |
| `fxgraph editor <file\|dir>` | ローカル GUI エディタを起動 |
| `fxgraph pack <file\|dir>...` | 複数グラフ・バリアントを統合メガアトラスへ棚詰め（`--trim` / `--extrude` / `--packer maxrects` / `--dedupe` / `--hitboxes` / `--quantize` / マルチページ / `--jobs`） |
| `fxgraph build [fxgraph.config.json]` | フレームキャッシュ・並列描画・マルチ解像度 `scales` LOD・バイト予算ガード付き一括ビルド |
| `fxgraph preview <file\|dir>...` | 外部通信ゼロの単一 HTML 確認ギャラリー＆クリック発射プレイグラウンドを生成 |
| `fxgraph diff <before> <after>` | 視覚差分ヒートマップシート（`--structure` で高速な構造差分）を出力 |
| `fxgraph score <file\|dir>...` | 明暗・リズム・明瞭度・構図・連続性の 5 軸 100 点で品質評価＋改善提案 |
| `fxgraph recolor <file>` | 10 テーマ / 指定パレット / 参照画像から明度・彩度比を保って一括カラーリマッピング |
| `fxgraph mutate-style <file>` | 既存グラフの出力直前に画風変換チェーン（`pixel` / `anime` / `painterly` / `holo` / `ink`）を自動挿入・再配線 |
| `fxgraph compose <a.fx.json> <b.fx.json>...` | 複数グラフを遅延フレーム・合成モード付きで衝突回避しながら 1 つのグラフへ自動合成 |
| `fxgraph evolve <file>` | `params` を決定的に変異させ自動採点ランキング＆上位候補を `variants` へ保存 |
| `fxgraph parametrize <file>` | 直書きの色・主要数値・シードを解析し未定義 `params` へ自動昇格 |
| `fxgraph draft <out.fx.json> --from-ref <gif\|png>` | 参照アニメーションを解析し最適プリセットへ尺・パレット・イベントを転写したドラフトを自動生成 |
| `fxgraph optimize <file\|dir>...` | `trim` / `dedupe` 削減試算と連続同一フレームの `frameDurations` 圧縮 |
| `fxgraph audit <file\|dir>...` | プロジェクト全体の検証・警告・境界耐性・アセット予算（`max-bytes` 含む）を一括監査 |
| `fxgraph fix <file>` | 描画警告の原因ノードを自動診断し CST 修正案を提示・適用 |
| `fxgraph snapshot` / `verify` | 視覚回帰テスト用の基準スナップショット保存とピクセル差分・HTML / PR 用 `--markdown` レポート出力・`--update` 基準更新 |
| `fxgraph analyze <png\|gif>` | 参考 GIF / スプライトシートから尺・代表色パレット・重心軌跡・イベント候補を抽出 |
| `fxgraph clean <file\|dir>...` | 未接続ノード・未使用 `params`・孤立レイアウトを安全に整理 |
| `fxgraph part list` / `import` | サブグラフ部品（`parts`）の一覧表示・別ファイルからの取り込み |
| `fxgraph doctor` | Node・全 100 ノード・バンドル・フォント・ヘッドレス Chromium WebGL2 環境の診断 |

詳細は `pnpm fxgraph --help` を参照してください。

---

## ノードカテゴリ（全 100 ノード）

| カテゴリ | 数 | ノード一覧 |
| --- | :---: | --- |
| `shape` | 15 | `circle`, `ring`, `arc`, `crescent`, `rect`, `polygon`, `star`, `line`, `bolt`, `curve`, `crack`, `spiral`, `drop`, `gear`, `blob` |
| `gradient` | 3 | `linear`, `radial`, `angular` |
| `noise` | 5 | `fbm`, `voronoi`, `curl`, `ridged`, `warp` |
| `pattern` | 7 | `grid`, `rays`, `caustics`, `truchet`, `speedlines`, `ripple`, `sparkle` |
| `image` | 1 | `load`（PNG / スプライトシート入力） |
| `transform` | 4 | `affine`, `radial`, `tile`, `mirror` |
| `distort` | 13 | `displace`, `flow`, `ribbon`, `refract`, `shatter`, `smear`, `bend`, `polar`, `swirl`, `pinch`, `wave`, `perspective`, `glitch` |
| `particle` | 2 | `emit`, `simulate`（物理・バウンド・サブエミッタ・マスク／輪郭放出・外部フォース・障害物衝突・目標集合・軌跡リボン・Plexus 連結） |
| `filter` | 31 | `glow`, `bloom`, `lensFlare`, `godRays`, `innerGlow`, `blur`, `bokeh`, `motionBlur`, `outline`, `edge`, `contour`, `sdf`, `dropShadow`, `bevel`, `halftone`, `painterly`, `crt`, `pixelSort`, `threshold`, `metaball`, `dissolve`, `pixelate`, `pixelClean`, `chromatic`, `shade`, `relight`, `iridescence`, `normalMap`, `morphology`, `trail`, `echo` |
| `color` | 10 | `ramp`, `opacity`, `fill`, `hsv`, `levels`, `tonemap`, `quantize`, `dither`, `paletteSwap`, `channel` |
| `composite` | 4 | `blend`, `layers`, `mask`, `sdf` |
| `output` | 5 | `spritesheet`, `gif`, `sequence`, `apng`, `webp` |

全ノードのパラメータ仕様と使用例は [`docs/NODES.md`](docs/NODES.md) にまとまっています。

---

## テスト & 開発コマンド

```sh
pnpm build        # バンドル（CLI・WebGL2 レンダラ・GUI エディタ）と型検査
pnpm typecheck    # TypeScript 型検査のみ
pnpm test         # ビルド・型検査・全テスト（Vitest + ヘッドレス Chromium 描画回帰テスト）
pnpm docs:nodes   # ノード定義から docs/NODES.md を再生成
pnpm skill:sync   # examples/recipe-* と samples/ を skills/fxgraph/ へ同期
```

### リポジトリ構成

```text
packages/
  core/     グラフ型・検証・静的リント・式評価・CST 編集・ノード定義（100 種）・WebGL2 レンダラ
  cli/      fxgraph コマンド本体・Playwright 描画実行・エディタ用ローカルサーバー
  editor/   GUI エディタ（React 19 + React Flow + Aizome デザインシステム）
examples/   サンプルグラフ（66 種）と回帰テスト用基準画像
samples/    動きの型 × 属性のプリセット原本（45 種）
skills/     AI エージェントへそのまま持ち出せるスキル一式（skills/fxgraph/）
docs/       仕様書（SPEC.md）・ノード一覧（NODES.md）・ロードマップ（ROADMAP.md）
```

---

## ライセンス

- 本リポジトリのソースコード・ドキュメント・サンプルグラフは **[MIT License](LICENSE)** のもとで公開されています。
- エディタの UI には再配布可能なデザインシステム **Aizome** を組み込んでいます。
- `packages/editor/src/aizome/fonts/` に同梱している **IBM Plex Sans JP** および **IBM Plex Mono** のフォントファイルは **[SIL Open Font License 1.1](packages/editor/src/aizome/fonts/LICENSE.txt)**（Copyright © 2017 IBM Corp.）のライセンスに従い、無改変で同梱しています。
