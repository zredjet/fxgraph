# fxgraph

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org/)
[![Nodes](https://img.shields.io/badge/Nodes-112-7c5cff.svg)](docs/NODES.md)

**AI（CLI）と人間（GUI エディタ）が同じ JSON ノードグラフ（`*.fx.json`）を編集して、2D ゲーム用のエフェクトとスプライト加工を作るツール。**

> *A deterministic WebGL2 node-graph VFX & sprite-processing tool for 2D games, built for seamless collaboration between AI agents (CLI + visual contact sheets) and humans (local GUI editor & static Web Playground) on a single `*.fx.json` file.*

[作成例](#作成例) · [主な特徴](#主な特徴) · [GUI エディタ](#gui-エディタ--web-プレイグラウンド) · [クイックスタート](#クイックスタート) · [AI 協業](#ai-エージェントclaudeとの協業) · [CLI リファレンス](#cli-リファレンス) · [ノード一覧](#ノードカテゴリ全-110-ノード)

![fxgraph GUI エディタ（調整画面：3 クリップタイムライン・手触り SE／画面揺れ／ヒットストップ・ヒットボックス枠・品質スコア）](docs/images/editor-tune.png)

---

## 作成例

すべて単一の `*.fx.json` ファイルから WebGL2 でプロシージャルに生成（または既存スプライトを加工）した例です。

| 爆発 | 落雷 | 斬撃 |
| :---: | :---: | :---: |
| ![爆発](docs/images/fx-explosion.gif) | ![落雷](docs/images/fx-bolt.gif) | ![斬撃](docs/images/fx-curve-slash.gif) |
| [`recipe-explosion.fx.json`](examples/recipe-explosion.fx.json)<br>閃光・火球・衝撃波・火花・煙 | [`bolt.fx.json`](examples/bolt.fx.json)<br>稲妻・地面リング・破片 | [`curve-slash.fx.json`](examples/curve-slash.fx.json)<br>3 次ベジェ軌跡・色収差 |

| 2D 流体煙 | 2D 浅水波紋 | Gray-Scott 反応拡散 |
| :---: | :---: | :---: |
| ![2D 流体煙](docs/images/fx-fluid-smoke.gif) | ![2D 浅水波紋](docs/images/fx-wave-ripples.gif) | ![Gray-Scott 反応拡散](docs/images/fx-reaction-coral.gif) |
| [`fluid-smoke.fx.json`](examples/fluid-smoke.fx.json)<br>`sim.fluid` 渦度閉じ込め・煙柱 | [`wave-ripples.fx.json`](examples/wave-ripples.fx.json)<br>`sim.wave` 浅水波・障害物反射 | [`reaction-coral.fx.json`](examples/reaction-coral.fx.json)<br>`sim.reaction` サンゴ有機成長 |

| 3D 魔法盾 | ルーン魔法陣 | 3 連撃コンボ火球 |
| :---: | :---: | :---: |
| ![3D 魔法盾](docs/images/fx-primitive3d-shield.gif) | ![ルーン魔法陣](docs/images/fx-rune-circle.gif) | ![3 連撃コンボ火球](docs/images/fx-line-fire-combo.gif) |
| [`primitive3d-shield.fx.json`](examples/primitive3d-shield.fx.json)<br>`shape.primitive3d` SDF・フレネル | [`rune-circle.fx.json`](examples/rune-circle.fx.json)<br>`shape.rune` フォント不要ルーン帯 | [`line-fire-combo.fx.json`](samples/line-fire-combo.fx.json)<br>3 クリップ（詠唱→飛翔→爆発） |

| 液状 SDF ドット融合 | セル調煙 | スプライト加工 |
| :---: | :---: | :---: |
| ![液状 SDF ドット融合](docs/images/fx-blob-sdf-pixel.gif) | ![セル調煙](docs/images/fx-cel-smoke.gif) | ![スプライト加工](docs/images/fx-sprite-hit.gif) |
| [`blob-sdf-pixel.fx.json`](examples/blob-sdf-pixel.fx.json)<br>Smooth SDF 融合・色トレス整理 | [`cel-smoke.fx.json`](examples/cel-smoke.fx.json)<br>疑似ライティング・セル陰影 | [`sprite-hit.fx.json`](examples/sprite-hit.fx.json)<br>既存 PNG への白縁取り・閃光 |

| カード枠・周長光トレース | UI 透明感ガラス波紋 | 氷プリズム回転枠 |
| :---: | :---: | :---: |
| ![カード枠・周長光トレース](docs/images/fx-card-border-trace.gif) | ![UI 透明感ガラス波紋](docs/images/fx-ui-glass.gif) | ![氷プリズム回転枠](docs/images/fx-prism-frame.gif) |
| [`card-border-trace.fx.json`](examples/card-border-trace.fx.json)<br>`shape.border` 角丸枠線・2 条光トレース | [`burst-plain-ui-glass.fx.json`](samples/burst-plain-ui-glass.fx.json)<br>UI 向け透明感クリック波紋 | [`spin-ice-prism-frame.fx.json`](samples/spin-ice-prism-frame.fx.json)<br>4 条周回プリズム枠トレース |

このほか、[`samples/`](samples/) に **78 種** のプリセット、[`examples/`](examples/) に **79 種** のサンプルグラフ、[`skills/fxgraph/sprite-presets/`](skills/fxgraph/sprite-presets/) に **18 種** のスプライト加工プリセット、[`skills/fxgraph/parts/common.fx.json`](skills/fxgraph/parts/common.fx.json) に **23 種** の再利用可能な共通部品を収録しています。

---

## 主な特徴

- **単一 JSON ファイルが唯一の正**: AI（CLI）と人間（GUI）は同じ `*.fx.json` のみを共有編集します。GUI からの変更は未編集行の書式を保ったまま書き戻し、外部からの変更は即座にプレビューへ反映されます（SE・画面揺れ・パレット開閉・グループ折りたたみ等の UI 状態は `.fx.json` へ一切書きません）。
- **AI が自分の目で見て品質検証できる**: `fxgraph render` は暗背景・明背景のコンタクトシート PNG とフレーム統計・描画警告を毎回出力します。5 軸 100 点採点（`score --profile default|ui-glass|light-bg`）・静的リント＆自動パーツ化補助（`lint` / `part extract --auto`）・並列比較グリッド（`compare`）・参照 GIF/PNG からのドラフト＆粒子化（`draft --from-ref --embed-image --fit`）・複数テーマ＆キャラ配色同期（`recolor --themes` / `--from-chara`）により反復改善を自動化できます。
- **決定的 WebGL2 レンダリング & 高速化**: Playwright ＋ SwiftShader による決定的な描画を基盤とし、ノード単位の差分キャッシュ（上流スキップ再描画）・パレット LUT による色変更時の再コンパイルゼロ化・並列描画（`--jobs`）・常駐レンダラデーモン（`fxgraph daemon`）・フレームキャッシュ付きビルド（`fxgraph build`）でも出力がバイト単位で再現されます。
- **全 112 ノード & 高度なグラフ言語**: 2D 物理シミュレーション（流体 `sim.fluid`・浅水波 `sim.wave`・反応拡散 `sim.reaction`）、解析 SDF 3D プリミティブ、プロシージャル魔法陣ルーン、角丸矩形枠線＆外周光トレース（`shape.border`）、物理パーティクル（マスク／輪郭放出・外部フォース・衝突・目標集合・軌跡リボン・Plexus 連結）、トーンカーブ・ダイヤモンド閃光・ステンドグラス屈折、アニメ GIF/APNG/WebP 直接入力＆再生モード制御（`image.load`: `loop`/`fit`/`pingpong`/`once`・`speed`・`startFrame`）＆マルチモチーフ透過シート正規化・デフリンジ・発光抽出（`image.atlas`）に加え、`canvas.refSize` による解像度非依存 `*Px` 自動スケール・`shortSide` 定数・`int` 定数整数式（`"$seed + 13"` 等）・合成モードエイリアス・`enum` / `gradient` 型 `params`・入れ子＆マルチ出力部品（`parts`）を備えます。
- **ゲームパイプライン & Web UI 書き出し・シェーダ出力**: プロジェクト初期化（`fxgraph init --target godot|unity|phaser|pixi|web-ui`）、Godot 4 / Unity / TexturePacker / Aseprite / シートの 5 形式書き出し（`normal` / `emissive` 同期ペア・MaxRects メガアトラス・減色 PNG・当たり判定 JSON・オプティカルフロー 60fps 補間シェーダ・型付きカタログ＆ゼロ依存プレイヤー `ts`/`gd`/`cs`）、高解像度 WebP 品質／モード制御（`webpQuality`・`webpMode`）＋自動バイト削減ガイド・背景合成プレビュー（`output.webp` / `apng`）、および `color` 型 `params` の GPU uniform・`canvas.refSize` に対応したネイティブシェーダ書き出し＆実描画検証（`compile-shader --target glsl|godot|unity|wgsl|pixi --verify`・`build` shader ターゲット・GUI モーダル）に対応します。

---

## GUI エディタ & Web プレイグラウンド

`fxgraph editor` はローカル専用サーバー（`127.0.0.1` 限定、外部通信ゼロ）を起動し、ブラウザ上でリアルタイムに編集できます。

### ノードグラフ（パレット・グループ折りたたみ・ライブサムネイル）
左側の折りたたみ式 **ノードパレット**（全 112 ノード検索・カテゴリ絞り込み・クリック／ドラッグ＆ドロップ配置）と **ノードグループ折りたたみ／展開** に対応。全ノードの現在フレーム出力をサムネイル表示し、データフローハイライト・ノードピン留め・ドラッグ接続・種別差し替え・定数スクラブ＆`$param` 昇格を行えます。調整画面では `sim.*`（流体・波・反応拡散）の速度場／障害物／ソース領域デバッグオーバーレイや、プレビュー上の特定フレーム・座標をピン留めして上流ノード候補を自動添付する AI レビュー指示コピーも UI 専用状態（`.fx.json` 非書き込み）で利用できます。

![ノードグラフ画面（ノードパレット・グループ折りたたみ・インスペクタ）](docs/images/editor-graph.png)

### タイムライン展開式 2D カーブエディタ
数値 `tween` / `keys` トラックを展開して、時間×値の 2D ドラッグハンドルとイージング選択で動きを直接調整できます。ドラッグ中はプレビューのみ更新し、離した瞬間に 1 回の CST 書き戻し・1 Undo として保存されます。

![タイムライン展開式 2D カーブエディタとカラー調整](docs/images/editor-curve.png)

### ゲームエンジン書き出し & ネイティブシェーダ書き出し
GUI の「書き出し」メニューから 5 形式のエンジン向け書き出し（`normal` / `emissive` 同期・MaxRects・減色・当たり判定・フロー補間・カタログ＆ランタイム同梱）と、Godot 4 / GLSL / PixiJS v8 Filter / WebGPU WGSL / Unity URP ネイティブシェーダのコードプレビュー＆保存（`color` uniform 対応・オフライン動作）を 1 画面で行えます。

| ゲームエンジン向け一括書き出し | ネイティブシェーダ書き出し（`compile-shader`） |
| :---: | :---: |
| ![ゲームエンジン向け書き出しモーダル](docs/images/editor-export.png) | ![ネイティブシェーダ書き出しモーダル](docs/images/editor-shader.png) |

### 物理シミュレーション可視化 & 座標ピン留め AI レビュー（UI 専用）
`sim.fluid` / `sim.wave` / `sim.reaction` を含むグラフではプレビュー上に速度場・場分布・ソース領域・障害物マスクを半透明オーバーレイ切替でき、AI 指示ポップオーバーではプレビュー上の複数フレーム・座標をピン留めして「フレーム番号・正規化 UV・寄与上流ノード候補・解決済み現在値」付きのプロンプトをコピーできます（いずれも UI 専用状態で `.fx.json` には一切書き込みません）。

| `sim.*` デバッグ可視化オーバーレイ | 座標ピン留め付き AI レビュー指示 |
| :---: | :---: |
| ![sim.* デバッグ可視化オーバーレイ](docs/images/editor-sim-debug.png) | ![座標ピン留め付き AI レビュー指示](docs/images/editor-ai-pins.png) |

### ゼロインストール静的 Web プレイグラウンド & 試し撃ち HTML プレビュー
`pnpm build:playground` でサーバー不要・外部 URL ゼロの静的 Web プレイグラウンド（`out/playground/`）をビルドできます。**85 種** の自己完結プリセットと共通部品を内蔵し、ブラウザ内 WebGL2 描画・シェーダ書き出し・`localStorage` 自動保存・File System Access API によるローカル `.fx.json` 開閉に対応します（GitHub Pages 用ワークフロー [`.github/workflows/playground.yml`](.github/workflows/playground.yml) 同梱）。

![ゼロインストール静的 Web プレイグラウンド](docs/images/editor-playground.png)

また `fxgraph preview --interactive --all-variants --bg '#fafbfd' --ref silhouette` により、複数バリアントの切替チップ・任意の初期背景色＆カラーピッカー・参照キャラ／カード重ね合わせを備えた **ゼロ依存の試し撃ち HTML** を単一ファイルで書き出し、アプリ組み込み前の検証や共有にそのまま使えます。

![インタラクティブ HTML プレビュー（全バリアント切替・白背景 UI 指定・参照シルエット重ね）](docs/images/preview-interactive.png)

<details>
<summary>その他のエディタ確認ツール（自動変異 Evolve・ループ継ぎ目・バリアント比較・参照キャラ重ね）</summary>

| 自動変異探索（GUI Evolve） | ループ継ぎ目チェック（差分ヒートマップ） |
| :---: | :---: |
| ![GUI Evolve 自動変異探索モーダル](docs/images/editor-evolve.png) | ![ループ継ぎ目チェック](docs/images/editor-seam.png) |
| 6 候補をライブ 5 軸採点・`--only` 変異対象絞り込み＆警告除外付きで比較し、適用または `variants` 保存 | 最終／先頭フレームと差分ヒートマップでループの継ぎ目を数値診断 |

| バリアント同時比較マトリクス | 参照キャラ重ね合わせ（2 層 front / back） |
| :---: | :---: |
| ![バリアント同時比較マトリクス](docs/images/editor-variants.png) | ![参照キャラ重ね合わせ](docs/images/editor-wrap-ref.png) |
| 属性・色違い `variants` を同期再生（10 テーマ GUI リカラー・色覚模擬対応） | `--ref silhouette` / PNG / GIF を重ねて前後関係とサイズ感を確認 |

</details>

---

## クイックスタート

### 動作要件 & セットアップ

- **Node.js** `>= 22.12` / **pnpm**（未導入の場合は `corepack enable pnpm`）

```sh
pnpm install
pnpm --filter fxgraph exec playwright install --only-shell chromium  # 初回のみ
pnpm build
pnpm fxgraph doctor                                                  # 環境診断（任意）
```

### よく使うワークフロー

```sh
# 1. サンプルを描画する（out/rune-circle/ にスプライトシート・コンタクトシート・統計を出力）
pnpm fxgraph render examples/rune-circle.fx.json

# 2. GUI エディタで編集する（examples/ を試す場合は out/ へコピー推奨）
cp examples/rune-circle.fx.json out/try-rune.fx.json
pnpm fxgraph editor out/try-rune.fx.json

# 3. 組み込みプリセットから作成し、複数テーマの variants を一括生成する
pnpm fxgraph presets thunder
pnpm fxgraph new out/my-thunder.fx.json --from gather-thunder-charge
pnpm fxgraph recolor out/my-thunder.fx.json --themes ice,fire,poison --write

# 4. 複数エフェクトやバリアントを 1 枚の並列比較グリッドで確認する
pnpm fxgraph compare out/my-thunder.fx.json --all-variants --out out/compare.png

# 5. ゲームエンジン向けに書き出す（Godot 4 / Unity / TexturePacker / Aseprite / sheet）
pnpm fxgraph render examples/emissive-shader.fx.json --all-variants \
  --export out/game-assets --format unity --hitboxes --flow --quantize 128 \
  --manifest out/game-assets/fx.json --codegen cs --runtime

# 6. ステートレスなグラフをネイティブシェーダへ変換＆実描画／WebGPU 検証する（color uniform 対応）
pnpm fxgraph compile-shader examples/card-border-trace.fx.json --target wgsl --verify --out out/card.wgsl
pnpm fxgraph compile-shader examples/card-border-trace.fx.json --target pixi --verify --out out/card.pixi.frag

# 7. 新規プロジェクト構成（config・サンプル・予算・CI テンプレート）をターゲット別に初期化する
pnpm fxgraph init out/my-web-ui --target web-ui

# 8. 複数エフェクトを共有メガアトラスにパックする（MaxRects + Extrude + 並列描画）
pnpm fxgraph pack samples --out out/atlas --name vfx \
  --format texturepacker --trim --extrude 2 --packer maxrects --dedupe \
  --max-size 2048 --hitboxes --webp --jobs 4 --codegen ts --runtime

# 9. 常駐デーモンで連続描画を高速化する / 静的 Web プレイグラウンドをビルドする
pnpm fxgraph daemon start
pnpm build:playground

# 10. 高解像度 Web UI 演出の一括出力・スコープ付き自動変異探索・試し撃ちプレビュー・透明感プロファイル採点
pnpm fxgraph set out/my-thunder.fx.json canvas.refSize=256x144 canvas.size=512x288
pnpm fxgraph evolve out/my-thunder.fx.json --only color --no-warnings --save-variants 2
pnpm fxgraph render out/my-thunder.fx.json --all-variants --out-dir dist/vfx --webp --webp-quality 80
pnpm fxgraph preview out/my-thunder.fx.json --interactive --all-variants --bg '#fafbfd' --ref silhouette --out out/preview.html
pnpm fxgraph score out/my-thunder.fx.json --profile ui-glass
```

---

## グラフファイルの例（`*.fx.json`）

衝撃波（[`examples/shockwave.fx.json`](examples/shockwave.fx.json)）の完全な定義です。調整したい値を `params` に切り出しておくと、GUI スライダー・CLI `--set`・`variants`・ネイティブシェーダの uniform からそのまま操作できます。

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

[`skills/fxgraph/`](skills/fxgraph/) には、手順書・形式リファレンス・78 種のプリセット・7 種のレシピ・18 種のスプライト加工・23 種の共通部品ライブラリが自己完結で収められています。ゲーム側リポジトリの `.claude/skills/fxgraph/` へフォルダごとコピーするだけで、以下の反復ループを回せます。

1. `fxgraph presets` / `fxgraph nodes` でプリセットやノード仕様を確認（参考 GIF/PNG がある場合は `fxgraph draft --from-ref --fit` で下書き生成）
2. `*.fx.json` を編集し、`fxgraph lint --strict` / `fxgraph validate` で高速検証
3. `fxgraph render` で暗背景・明背景のコンタクトシート PNG と統計・警告を出力
4. 画像と `fxgraph score` / `fxgraph compare` を確認しながら反復修正
5. 仕上げたグラフを人間が `fxgraph editor` で微調整し、ゲーム素材またはシェーダとして書き出し

<p align="center">
  <img src="docs/images/contact-explosion.png" alt="render が出力するコンタクトシート PNG の例" width="560">
  <br>
  <sub><code>fxgraph render</code> が出力するフレーム番号付きコンタクトシート（暗背景）。AI が全フレームの推移を一目で確認できます。</sub>
</p>

---

## CLI リファレンス

詳細は `pnpm fxgraph --help` を参照してください。

### 作成・編集・描画
| コマンド | 概要 |
| --- | --- |
| `fxgraph init [dir]` | ターゲット別（`godot\|unity\|phaser\|pixi\|web-ui`）に `fxgraph.config.json`・構成・予算・テンプレート・CI 雛形を安全に初期化（`--force` なしでは上書きしない） |
| `fxgraph new <file>` | テンプレート・プリセット・レシピ・スプライト加工から新規グラフを作成 |
| `fxgraph presets [検索語]` | 組み込みプリセット・レシピ・スプライト加工の一覧・検索 |
| `fxgraph nodes [type...]` | 全 112 ノードの一覧・パラメータ詳細を表示 |
| `fxgraph validate <file>` | ブラウザ不要の高速な構文・型検証 |
| `fxgraph lint <file\|dir>...` | 静的リント（ループ周期性・`params` 範囲・直書き色・未使用要素、`--strict` 可） |
| `fxgraph info <file>` | ノード構造・推定負荷・`params` 使用箇所・Mermaid 図を出力 |
| `fxgraph set <file> <k>=<v>...` | `params` や `canvas.*`（`canvas.refSize` 含む）を未編集行を保ったまま安全に書き換え |
| `fxgraph render <file\|dir>...` | 描画・コンタクトシート・`--out-dir`（複数／全バリアント出力先）・`--ref` 重ね合わせ・`--sweep` 境界検証・`--export` 書き出し（`normal`/`emissive` 同期・`--hitboxes`・`--flow`・`--quantize`・`--webp-quality`/`--webp-mode`・`--codegen ts\|gd\|cs --runtime`）・`--jobs`・`--watch`・`--image` |
| `fxgraph editor <file\|dir>` | ローカル GUI エディタを起動 |
| `fxgraph part list` / `import` / `extract` | サブグラフ部品（`parts`）の一覧・別ファイルからの取り込み・既存ノード群の自動抽出（`--auto` / `--nodes`） |

### 書き出し・ビルド・シェーダ
| コマンド | 概要 |
| --- | --- |
| `fxgraph compile-shader <file>` | ステートレスグラフを `color` 型含む `params` uniform 付きのネイティブシェーダ（`--target godot\|glsl\|unity\|wgsl\|pixi`）へ変換、`--verify` で実描画／構造検証 |
| `fxgraph pack <file\|dir>...` | 複数グラフ・バリアントを共有メガアトラスへ棚詰め（`--trim` / `--extrude` / `--packer maxrects` / `--dedupe` / 同期 `normal`・`emissive` / `--hitboxes` / `--quantize` / `--webp-quality`・`--webp-mode` / `--codegen --runtime` / マルチページ / `--jobs`） |
| `fxgraph build [fxgraph.config.json]` | `export` / `pack` / `shader` ターゲットをフレームキャッシュ・並列描画・マルチ解像度 `scales` LOD・バイト予算ガード付きで一括ビルド |
| `fxgraph preview <file\|dir>...` | 外部通信ゼロの単一 HTML ギャラリー＆クリック発射プレイグラウンド（`--interactive`・`--all-variants`・`--bg`・`--ref`）を生成 |
| `fxgraph daemon start\|status\|stop [--browsers <1-8>]` | 常駐 Chromium レンダラを起動・確認・停止して連続描画を高速化 |

### 比較・リカラー・AI 協業
| コマンド | 概要 |
| --- | --- |
| `fxgraph compare <file\|dir>... --out <grid.png>` | 複数エフェクトや全バリアントのピーク／横ストリップを暗・明並列比較グリッド（PNG＋JSON）へ合成（`--profile ui-glass` / `light-bg` 対応） |
| `fxgraph diff <before> <after>` | 視覚差分ヒートマップシート（`--structure` でブラウザ不要の構造差分）を出力 |
| `fxgraph score <file\|dir>...` | 明暗・リズム・明瞭度・構図・連続性の 5 軸 100 点で品質採点＋改善提案（`--profile ui-glass` / `light-bg` 対応） |
| `fxgraph recolor <file>` | 10 テーマ（`--themes <t1,t2,...\|all>` で複数 `variants` 一括生成可） / 指定パレット / 参照画像 / `*.chara.json`（`--from-chara`）から明度・彩度比を保って色替え |
| `fxgraph mutate-style <file>` | 出力直前に画風変換チェーン（`pixel` / `anime` / `painterly` / `holo` / `ink`）を自動挿入 |
| `fxgraph compose <a.fx.json> <b.fx.json>...` | 複数グラフを遅延フレーム・合成モード付きで 1 つのグラフへ自動合成 |
| `fxgraph evolve <file>` | `params` を決定的に変異させ自動採点ランキング＆上位候補を `variants` へ保存（`--only <params>`・`--no-warnings`・`--profile ui-glass` / `light-bg` 対応） |
| `fxgraph parametrize <file>` | 直書きの色・主要数値・シードを解析し未定義 `params` へ自動昇格 |
| `fxgraph draft <out.fx.json> --from-ref <gif\|png>` | 参照アニメ／静止 PNG を解析し最適プリセットへ転写（`--embed-image`・`--sprite-grid` で `image.atlas` 粒子 VFX 化、`--from-chara`・`--fit` 対応） |
| `fxgraph analyze <png\|gif>` | 参照 GIF / スプライトシートから尺・代表色パレット・重心軌跡・イベント候補を抽出 |

### 最適化・品質監査・保守
| コマンド | 概要 |
| --- | --- |
| `fxgraph optimize <file\|dir>...` | `trim` / `dedupe` 削減試算と連続同一フレームの `frameDurations` 圧縮 |
| `fxgraph audit <file\|dir>...` | プロジェクト全体の検証・警告・境界耐性・アセット予算（`max-bytes` 含む）を一括監査 |
| `fxgraph fix <file>` | 描画警告の原因ノードを自動診断し CST 修正案を提示・適用 |
| `fxgraph snapshot` / `verify` | 視覚回帰テスト用スナップショット保存と差分検証（HTML / PR 用 `--markdown`・`--update` 対応） |
| `fxgraph clean <file\|dir>...` | 未接続ノード・未使用 `params`・孤立レイアウトを安全に整理 |
| `fxgraph doctor` | Node・全 112 ノード・バンドル・フォント・Chromium WebGL2 環境の診断 |

---

## ノードカテゴリ（全 112 ノード）

| カテゴリ | 数 | ノード一覧 |
| --- | :---: | --- |
| `shape` | 18 | `circle`, `ring`, `arc`, `crescent`, `rect`, `border`, `polygon`, `star`, `line`, `bolt`, `curve`, `crack`, `spiral`, `drop`, `gear`, `blob`, `primitive3d`, `rune` |
| `gradient` | 3 | `linear`, `radial`, `angular` |
| `noise` | 5 | `fbm`, `voronoi`, `curl`, `ridged`, `warp` |
| `pattern` | 7 | `grid`, `rays`, `caustics`, `truchet`, `speedlines`, `ripple`, `sparkle` |
| `image` | 4 | `load`（PNG / APNG / GIF / WebP・スプライトシート入力・`playback`/`speed`/`startFrame` 再生制御）, `atlas`（マルチモチーフ透過シート正規化・デフリンジ・発光抽出）, `flipbook`（塊 1 個の一生を連番に描き、粒で時間差に再生）, `volume`（断面の絵を積んで立体にし、光と影をつけて斜めから描く） |
| `transform` | 4 | `affine`, `radial`, `tile`, `mirror` |
| `distort` | 14 | `displace`, `flow`, `ribbon`, `refract`, `shatter`, `smear`, `bend`, `polar`, `swirl`, `pinch`, `wave`, `perspective`, `glitch`, `mosaic` |
| `particle` | 2 | `emit`, `simulate`（物理・バウンド・サブエミッタ・マスク／輪郭放出・外部フォース・障害物衝突・目標集合・軌跡リボン・Plexus 連結） |
| `sim` | 3 | `fluid`（2D Stable Fluids 流体）, `wave`（2D 浅水波・障害物反射・コースティクス）, `reaction`（Gray-Scott 反応拡散） |
| `filter` | 32 | `glow`, `bloom`, `glint`, `lensFlare`, `godRays`, `innerGlow`, `blur`, `bokeh`, `motionBlur`, `outline`, `edge`, `contour`, `sdf`, `dropShadow`, `bevel`, `halftone`, `painterly`, `crt`, `pixelSort`, `threshold`, `metaball`, `dissolve`, `pixelate`, `pixelClean`, `chromatic`, `shade`, `relight`, `iridescence`, `normalMap`, `morphology`, `trail`, `echo` |
| `color` | 11 | `ramp`, `opacity`, `fill`, `hsv`, `levels`, `curves`, `tonemap`, `quantize`, `dither`, `paletteSwap`, `channel` |
| `composite` | 4 | `blend`, `layers`, `mask`, `sdf` |
| `output` | 5 | `spritesheet`, `gif`, `sequence`, `apng`, `webp` |

全ノードのパラメータ仕様と使用例は [`docs/NODES.md`](docs/NODES.md) にまとまっています。

---

## 開発コマンド & リポジトリ構成

```sh
pnpm build             # バンドル（CLI・WebGL2 レンダラ・GUI エディタ）と型検査
pnpm typecheck         # TypeScript 型検査のみ
pnpm test              # ビルド・型検査・全テスト（Vitest + ヘッドレス Chromium 回帰テスト）
pnpm docs:nodes        # ノード定義から docs/NODES.md を再生成
pnpm skill:sync        # examples/recipe-* と samples/ を skills/fxgraph/ へ同期
pnpm build:playground  # サーバー不要・外部 URL ゼロの静的 Web プレイグラウンドを out/playground/ へ出力
```

```text
packages/
  core/     グラフ型・検証・静的リント・式評価・CST 編集・ノード定義（112 種）・WebGL2 レンダラ・シェーダ書き出し
  cli/      fxgraph コマンド本体・Playwright 描画実行・常駐デーモン・エディタ用ローカルサーバー
  editor/   GUI エディタ＆静的 Web プレイグラウンド（React 19 + React Flow + Aizome デザインシステム）
examples/   サンプルグラフ（79 種）と回帰テスト用基準画像
samples/    動きの型 × 属性のプリセット原本（78 種）
skills/     AI エージェントへそのまま持ち出せるスキル一式（skills/fxgraph/）
docs/       仕様書（SPEC.md）・ノード一覧（NODES.md）・ロードマップ（ROADMAP.md）
```

---

## ライセンス

- 本リポジトリのソースコード・ドキュメント・サンプルグラフは **[MIT License](LICENSE)** のもとで公開されています。
- エディタの UI には再配布可能なデザインシステム **Aizome** を組み込んでいます。
- `packages/editor/src/aizome/fonts/` に同梱している **IBM Plex Sans JP** および **IBM Plex Mono** のフォントファイルは **[SIL Open Font License 1.1](packages/editor/src/aizome/fonts/LICENSE.txt)**（Copyright © 2017 IBM Corp.）のライセンスに従い、無改変で同梱しています。
