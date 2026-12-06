# fxgraph

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org/)

**AI（CLI）と人間（GUI エディタ）が同じ JSON ノードグラフ（`*.fx.json`）を編集して、2D ゲーム用のエフェクトとスプライト加工を作るツール。**

> *A deterministic WebGL2 node-graph VFX & sprite-processing tool for 2D games, designed for seamless collaboration between AI agents (CLI + visual contact sheets) and humans (local GUI editor) on a single `*.fx.json` file.*

WebGL2 ベースの決定的なレンダラ、全 75 種のノード、タイムライン＆ノードグラフ対応のローカル GUI エディタ、Godot 4 / Phaser / PixiJS / Aseprite 向けの書き出し・メガアトラス化・品質監査 CLI、そして AI エージェント向けスキル（`skills/fxgraph/`）をひとまとめに備えています。

![fxgraph GUI エディタ（調整画面）](docs/images/editor-tune.png)

---

## 作成例

すべて単一の `*.fx.json` グラフファイルから WebGL2 でプロシージャルに生成（または既存スプライトを加工）した例です。

| 爆発 | 落雷 | 斬撃 |
| :---: | :---: | :---: |
| ![爆発](docs/images/fx-explosion.gif) | ![落雷](docs/images/fx-bolt.gif) | ![斬撃](docs/images/fx-curve-slash.gif) |
| [`recipe-explosion.fx.json`](examples/recipe-explosion.fx.json)<br>閃光・火球・衝撃波・火花・煙 | [`bolt.fx.json`](examples/bolt.fx.json)<br>稲妻・地面リング・破片 | [`curve-slash.fx.json`](examples/curve-slash.fx.json)<br>ベジェ曲線軌跡・色収差 |

| セル調煙 | グリッチバリア | スプライト加工 |
| :---: | :---: | :---: |
| ![セル調煙](docs/images/fx-cel-smoke.gif) | ![グリッチバリア](docs/images/fx-hex-glitch.gif) | ![スプライト加工](docs/images/fx-sprite-hit.gif) |
| [`cel-smoke.fx.json`](examples/cel-smoke.fx.json)<br>疑似ライティング・セル陰影・輪郭 | [`hex-glitch.fx.json`](examples/hex-glitch.fx.json)<br>六角パターン・色ずれグリッチ | [`sprite-hit.fx.json`](examples/sprite-hit.fx.json)<br>既存 PNG への白縁取り・ヒット閃光 |

このほか、[`samples/`](samples/) に 33 種のプリセット、[`examples/`](examples/) に 54 種のサンプルグラフ、[`skills/fxgraph/sprite-presets/`](skills/fxgraph/sprite-presets/) に 9 種のスプライト加工プリセットを収録しています。

---

## 主な特徴

- **単一の JSON ファイルが唯一の正**: グラフファイル（`*.fx.json`）だけを AI（CLI）と人間（GUI エディタ）が共有して編集します。GUI からの変更は未編集行の書式を保ったまま書き戻し、外部からの変更はリアルタイムにプレビューへ反映されます。
- **AI が自分の目で見て直せる**: `fxgraph render` は暗背景・明背景のコンタクトシート PNG とフレーム統計・描画警告（端切れ・残り絵・白飛び等）を必ず出力するため、Claude などの AI が結果画像を視覚確認しながら自力で仕上げられます。
- **決定的レンダリング**: ヘッドレス Chromium（Playwright）＋ SwiftShader による WebGL2 描画を採用し、同じグラフ・環境なら出力がバイト単位で再現されます。
- **75 種のノード & サブグラフ部品**: 形状・ノイズ・パターン・歪み・物理パーティクル・光学／セル／レトロフィルタ・HDR トーンマップ・スプライト加工・再利用可能なサブグラフ（`parts`）をサポート。
- **ゲームパイプライン連携**: スプライトシート / GIF / APNG / WebP / 連番 PNG の書き出しに加え、Godot 4（`.tres`）・TexturePacker（Phaser / PixiJS 等）・Aseprite 形式、複数グラフ統合メガアトラス（`pack`）、マルチ解像度 LOD 一括ビルド（`build`）、TypeScript / GDScript の型付きカタログ自動生成（`--codegen`）に対応。

---

## GUI エディタ

`fxgraph editor` はローカル専用サーバー（`127.0.0.1` 限定、外部通信ゼロ）を起動し、ブラウザ上でリアルタイムにグラフを編集できます。

### ノードグラフ & インスペクタ（「グラフ」画面）
全ノードの現在フレーム出力をサムネイルでライブ表示し、選択ノードの上流・下流データフローをハイライト。カラーグラデーション帯、イージング曲線、キーフレーム、式（ライブ評価つき）、サブグラフ部品を直感的に編集できます。

![ノードグラフ画面](docs/images/editor-graph.png)

### バリアント同時比較マトリクス
1 つのグラフ内に定義した属性違い・色違いバリアント（`variants`）をグリッドで同期再生・比較できます。色覚多様性シミュレーション、抽出カラーパレットバー、A/B スナップショット比較、2D 法線ライト試照も備えています。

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
# 1. サンプルを描画する（out/recipe-explosion/ にスプライトシート・コンタクトシート・統計を出力）
pnpm fxgraph render examples/recipe-explosion.fx.json

# 2. GUI エディタで開く（編集はファイルへ自動書き戻し）
#    ※ examples/ を試しに編集する場合は out/ にコピーしてから開くのがおすすめです
cp examples/tonemap-bloom.fx.json out/try-bloom.fx.json
pnpm fxgraph editor out/try-bloom.fx.json

# 参照キャラを重ねて 2 層オーラをプレビューする
pnpm fxgraph editor examples/wrap-aura.fx.json --ref silhouette

# 3. 組み込みプリセットを検索し、ベースにして新規作成する
pnpm fxgraph presets fire
pnpm fxgraph new out/my-fire.fx.json --from burst-fire --set color='#38a8ff'

# 4. パラメータや属性カラーを安全に書き換える / バリアント化する
pnpm fxgraph set out/my-fire.fx.json canvas.frames=12
pnpm fxgraph recolor out/my-fire.fx.json --theme ice --variant ice --write

# 5. ゲームエンジン向けに書き出す（Godot 4 / TexturePacker / Aseprite / sheet）
pnpm fxgraph render examples/tonemap-bloom.fx.json --all-variants \
  --export out/game-assets --format godot --manifest out/game-assets/fx.json --codegen gd

# 6. 複数エフェクトを 1 枚の共有アトラスにパックする
pnpm fxgraph pack samples --out out/atlas --name vfx \
  --format texturepacker --trim --dedupe --max-size 2048 --webp --codegen ts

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

[`skills/fxgraph/`](skills/fxgraph/) フォルダには、手順書・形式リファレンス・プリセット集・レシピ集・共通部品ライブラリがすべて自己完結で収められています。ゲーム側リポジトリの `.claude/skills/fxgraph/` へフォルダごとコピーするだけで、AI が以下のループでエフェクトを作成・改善できます。

1. `fxgraph presets` / `fxgraph nodes` で既存のプリセットやノード仕様を確認
2. `*.fx.json` を作成・編集して `fxgraph validate` で高速検証
3. `fxgraph render` で全フレームを 1 枚に並べたコンタクトシート PNG（暗背景・明背景）と統計・警告を出力
4. コンタクトシートを画像として読み取り、崩れやタイミングを確認して反復修正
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
| `fxgraph new <file>` | ひな形・プリセット・レシピから新規グラフを作成 |
| `fxgraph presets [検索語]` | 組み込みプリセット・レシピの一覧・検索 |
| `fxgraph nodes [type...]` | 利用可能な全 75 ノードの一覧・パラメータ詳細を表示 |
| `fxgraph validate <file>` | ブラウザを起動せず高速にグラフを構文・型検証 |
| `fxgraph info <file>` | ノード構造・推定負荷・`params` 使用箇所・Mermaid 図を表示 |
| `fxgraph set <file> <k>=<v>...` | `params` や `canvas.*` を未編集行を保ったまま安全に書き換え |
| `fxgraph render <file\|dir>...` | 描画・コンタクトシート出力・`--ref` 重ね合わせ・`--sweep` 境界検証・`--export` 書き出し・`--watch` 監視・`--image` 画像一括加工 |
| `fxgraph editor <file\|dir>` | ローカル GUI エディタを起動 |
| `fxgraph pack <file\|dir>...` | 複数グラフ・バリアントを統合メガアトラスへ棚詰め（`--trim` / `--dedupe` / マルチページ対応） |
| `fxgraph build [fxgraph.config.json]` | フレームキャッシュ・マルチ解像度 `scales` LOD・予算チェック付き一括ビルド |
| `fxgraph preview <file\|dir>...` | 外部通信ゼロの単一 HTML 確認ギャラリー＆クリック発射プレイグラウンドを生成 |
| `fxgraph diff <before> <after>` | 視覚差分ヒートマップシート（`--structure` で高速な構造差分）を出力 |
| `fxgraph score <file\|dir>...` | 明暗・リズム・明瞭度・構図・連続性の 5 軸 100 点で品質評価＋改善提案 |
| `fxgraph recolor <file>` | 10 テーマ / 指定パレット / 参照画像から明度・彩度比を保って一括カラーリマッピング |
| `fxgraph optimize <file\|dir>...` | `trim` / `dedupe` 削減試算と連続同一フレームの `frameDurations` 圧縮 |
| `fxgraph audit <file\|dir>...` | プロジェクト全体の検証・警告・境界耐性・アセット予算を一括監査 |
| `fxgraph fix <file>` | 描画警告の原因ノードを自動診断し CST 修正案を提示・適用 |
| `fxgraph snapshot` / `verify` | 視覚回帰テスト用の基準スナップショット保存とピクセル差分・HTML レポート出力 |
| `fxgraph analyze <png\|gif>` | 参考 GIF / スプライトシートから尺・代表色パレット・重心軌跡・イベント候補を抽出 |
| `fxgraph clean <file\|dir>...` | 未接続ノード・未使用 `params`・孤立レイアウトを安全に整理 |
| `fxgraph part list` / `import` | サブグラフ部品（`parts`）の一覧表示・別ファイルからの取り込み |
| `fxgraph doctor` | Node・バンドル・フォント・ヘッドレス Chromium WebGL2 環境の診断 |

詳細は `pnpm fxgraph --help` を参照してください。

---

## ノードカテゴリ（全 75 ノード）

| カテゴリ | 数 | 代表ノード |
| --- | :---: | --- |
| `shape` | 9 | `circle`, `ring`, `arc`, `rect`, `polygon`, `star`, `line`, `bolt`, `curve` |
| `gradient` | 3 | `linear`, `radial`, `angular` |
| `noise` | 2 | `fbm`, `voronoi` |
| `pattern` | 3 | `grid`, `rays`, `caustics` |
| `image` | 1 | `load`（PNG / スプライトシート入力） |
| `transform` | 4 | `affine`, `radial`, `tile`, `mirror` |
| `distort` | 11 | `displace`, `flow`, `ribbon`, `refract`, `shatter`, `polar`, `swirl`, `pinch`, `wave`, `perspective`, `glitch` |
| `particle` | 2 | `emit`, `simulate`（物理・地面バウンド・サブエミッタ・外部フォースフィールド） |
| `filter` | 22 | `glow`, `bloom`, `lensFlare`, `innerGlow`, `blur`, `motionBlur`, `outline`, `edge`, `dropShadow`, `bevel`, `halftone`, `crt`, `threshold`, `metaball`, `dissolve`, `pixelate`, `chromatic`, `shade`, `normalMap`, `morphology`, `trail`, `echo` |
| `color` | 10 | `ramp`, `opacity`, `fill`, `hsv`, `levels`, `tonemap`, `quantize`, `dither`, `paletteSwap`, `channel` |
| `composite` | 3 | `blend`, `layers`, `mask` |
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
  core/     グラフ型・検証・式評価・CST 編集・ノード定義（75 種）・WebGL2 レンダラ
  cli/      fxgraph コマンド本体・Playwright 描画実行・エディタ用ローカルサーバー
  editor/   GUI エディタ（React 19 + React Flow + Aizome デザインシステム）
examples/   サンプルグラフ（54 種）と回帰テスト用基準画像
samples/    動きの型 × 属性のプリセット原本（33 種）
skills/     AI エージェントへそのまま持ち出せるスキル一式（skills/fxgraph/）
docs/       仕様書（SPEC.md）・ノード一覧（NODES.md）・ロードマップ（ROADMAP.md）
```

---

## ライセンス

- 本リポジトリのソースコード・ドキュメント・サンプルグラフは **[MIT License](LICENSE)** のもとで公開されています。
- エディタの UI には再配布可能なデザインシステム **Aizome** を組み込んでいます。
- `packages/editor/src/aizome/fonts/` に同梱している **IBM Plex Sans JP** および **IBM Plex Mono** のフォントファイルは **[SIL Open Font License 1.1](packages/editor/src/aizome/fonts/LICENSE.txt)**（Copyright © 2017 IBM Corp.）のライセンスに従い、無改変で同梱しています。
