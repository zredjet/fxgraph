# fxgraph ロードマップ

フェーズは順番に進める。各フェーズは「完了条件」を満たし、人間が確認してから次へ進む。
仕様は `docs/SPEC.md`。

| Phase | 作るもの | 完了条件 |
|---|---|---|
| 0 検証 | グラフ形式、ノード 8 個、CLI | Claude が画像を見ながら、爆発と斬撃を使える絵まで自力で直せる |
| 1 コアと CLI | ノード約 30 個、スキル | GUI なしで Claude がエフェクトを納品できる |
| 2 エディタ | GUI エディタ | Claude が作ったエフェクトを、人間が GUI で開いて直せる |
| 3 表現力 | パーティクル、残像 | 煙、火花、軌跡が作れる |
| 4 ゲーム連携 | エンジン別出力、MCP | ゲーム開発の中で「依頼する、出る、直す」が回る |

## Phase 0 検証

最大のリスクは「この方式で Claude が見栄えのするエフェクトを作れるか」。GUI を作る前に確認する。

### 作業

順番に進める。各項目が終わるたびに、テストを通し、動作を確認する。

1. リポジトリの骨組み。pnpm workspaces、TypeScript、Vitest、ビルド。
2. graph 部分。型、パース、値の解決（`$` 参照、tween、keys、イージング）、検証、評価順。SPEC 2〜6 章、12 章。
3. ノード定義の仕組みと `fxgraph nodes`。SPEC 7 章、10.3。
4. WebGL2 レンダラ。単一パス、複数パス、テクスチャの使い回し、最終読み出し。SPEC 9 章。
5. `fxgraph render`。ヘッドレス Chromium の起動、PNG の書き出し、コンタクトシート、統計。SPEC 10.2、11 章。
6. ノード 8 個と `output.spritesheet`。SPEC 8.1。
7. `examples/shockwave.fx.json`（SPEC 2.1 の例）と基準画像、決定性のテスト。SPEC 13 章。
8. 下の「検証の手順」を実施し、`docs/PHASE0_REPORT.md` を書く。

### 検証の手順

実装が終わったら、Claude Code 自身が次を行う。

1. `fxgraph nodes` の出力と SPEC 2〜5 章だけを手がかりに、`examples/explosion.fx.json`（爆発）と `examples/slash.fx.json`（斬撃）を新しく書く。どちらも 128×128、16 フレーム前後。色と強さは `params` に出す。
2. それぞれについて、`validate`、`render`、コンタクトシートを Read で確認、修正、を繰り返す。上限は各 8 回。
3. 各回について「画像から何を読み取ったか」「何を変えたか」を 1〜2 行で記録する。
4. `docs/PHASE0_REPORT.md` に次を書く。
   - それぞれ何回で止めたか、最終のコンタクトシートのパス
   - 今のノードでは表現しにくかったこと、欲しかったノードやパラメータ
   - コンタクトシート、統計、警告のうち、修正の判断に役立ったものと役立たなかったもの
   - 検証エラーの修正方法（hint）だけで直せたか
   - `render` 1 回の所要時間
5. 人間に報告し、判定を待つ。Phase 1 には進まない。

### 完了条件

- [x] `pnpm test` が通る。
- [x] 同じグラフを 2 回描画して、出力がバイト単位で一致する。
- [x] `render` 1 回が 10 秒以内（128×128、16 フレーム。目安）。
- [x] 爆発と斬撃が、説明なしでそれと分かる（人間が判定）。2026-11-13 に「分かる」と判定。
- [x] `docs/PHASE0_REPORT.md` がある。

### 判定後の進め方

使える絵にならなかった場合は、原因を次の 3 つに分けて対処し、検証をやり直す。

| 原因 | 対処 |
|---|---|
| 語彙が足りない（表現に必要なノードがない） | 足りないノードを Phase 1 の先頭に入れる |
| 見えていない（コンタクトシートから問題を読み取れない） | 拡大率、背景、コマの切り出し、統計の項目を見直す |
| 形式が書きにくい（同じ間違いを繰り返す） | グラフ形式かエラーの出し方を見直す。設計の柱に関わる変更は人間に確認する |

## Phase 1 コアと CLI

- SPEC 8.2 のノードを追加する。Phase 0 の報告で挙がったノードを優先する。
- 画像の読み込み（`image.load`）と、画像加工の例（アウトライン、ヒットフラッシュ、色替え）。
- `output.gif`、`output.sequence`。
- `fxgraph new`（テンプレートの作成）。
- スキルを書く。手順と、爆発、斬撃、ヒット、煙、オーラ、魔法陣のレシピ。SPEC 14 章。（検証の後で、砕ける結晶を追加した）
- `docs/NODES.md` の生成。
- 対象のゲームエンジンが決まっていれば、その取り込み形式。

完了条件（2026-11-13 に、人間が「満たした」と判定。報告は `docs/PHASE1_REPORT.md`）:

- [x] 新しいセッションの Claude が、スキルと `fxgraph nodes` だけで、レシピにない題材（例: 回復、毒、氷）のエフェクトを 3 つ作れる。
  → 回復、毒、氷。グラフは `examples/verification/`。
- [x] 既存のスプライトに、アウトラインとヒットフラッシュを付けて書き出せる。
  → `examples/sprite-hit.fx.json`。
- [x] 全ノードに `examples/` のグラフと基準画像がある。
  → 34 種類すべてを、17 個のグラフのどれかが使う。テストで確認している。

報告書の 9 章「人間に確認したいこと」は、2026-11-13 に人間が決めた。

| 確認したこと | 決定 |
|---|---|
| コミットの切り方 | Phase 0 と Phase 1 を 1 つのコミットにまとめる |
| TexturePacker 互換の JSON | 今は追加しない。Phase 4 で決める |
| 粒を、時間をずらして出す手段 | Phase 2 の GUI の前に、状態を持たない簡易版のノードを 1 つ追加する。重力や乱流を持つパーティクルは Phase 3 のまま |
| 色の式 | 入れる |
| レシピを 7 つにしたこと | このままでよい |
| 直した後の再検証 | 粒のノードと色の式を追加した後に、別の題材（雷、岩、風）で 1 回行う |

粒のノード（`particle.emit`）、色の式、再検証は、2026-11-13 に終えた。結果は報告書の 11 章。グラフは `examples/verification/`（`thunder`、`rock`、`wind`）。

## Phase 2 エディタ

2026-11-13 に、人間の指示で着手した。GUI の画面（配置、操作、見た目）は、人間と一緒に設計した。設計は 2026-11-13 に決まり、人間が実装へ進むと決めた（SPEC 14.1「画面の設計」）。
先に、画面に依らない部分（サーバー、ファイルの読み書きと変更監視、書き戻し、編集の操作、自動配置）を作り、その上に画面（`packages/editor`）を載せた。
画面は、2026-11-13 に実装した（SPEC 14.1「画面の実装」）。同じ日に、人間が画面を確認した（「画面は基本的に OK」）。

- `fxgraph editor <file>`。ローカルサーバー、ファイルの読み書き、変更監視。
- ノードグラフの表示、配線、追加、削除。位置のないノードの自動配置。
- インスペクタ。ノード定義からスライダー、色、グラデーション、選択肢の編集 UI を生成する。
- プレビュー。再生、停止、フレーム送り、拡大、背景の切り替え。
- params パネル。グラフを開かなくても調整できる。
- 書き戻しで、差分に無関係な行を出さない。SPEC 14.1。
  （当初は「整形を固定する」としていた。変える値の文字だけを置き換える方式に変えた。SPEC 16 章）
- 次の 3 つは、画面の設計の中で、人間が追加を決めた（2026-11-13）。SPEC 14.1「画面の設計」。
  - ノードごとのサムネイル。そのノードの出力を、ノードの上に小さく出す。
  - トゥイーン、キー、式の動きを示す小さい曲線。表示だけ。曲線をドラッグして直すのは Phase 3。
  - 元に戻す、やり直す。

完了条件（実装した Claude が、画面を操作するテストで確認した。人間は、2026-11-13 に画面を確認して、「基本的に OK」とした）:

- [x] Claude が作った `.fx.json` を開き、params の調整、ノードのパラメータ変更、配線の変更ができる。
  → `examples/shockwave.fx.json` を開いて、調整値、ノードのパラメータ、値の種類、配線を変える。ノードの追加、名前の変更、削除もできる。
- [x] エディタを開いたまま Claude がファイルを編集すると、数秒以内に画面へ反映される。
  → ファイルを書き換えてから、画面が変わり、何が変わったかを通知するまでが 3 秒以内。
- [x] エディタで保存したファイルを Claude が読んで、続きを編集できる。差分に無関係な行が出ない。
  → 画面で書き戻したファイルは、変えた行だけが変わり、検証を通る。元に戻すと、元のファイルと 1 バイトも違わない。

確認方法は、SPEC 13 章と、14.1「完了条件との対応」。爆発のレシピ（23 ノード）が、1440×900 の「グラフ」画面に収まることも確認した。

実装のときに Claude が決めて、人間が確認したこと（2026-11-13。「このままでよい」。SPEC 14.1、16 章）:

- 自動配置の規則を変えた。位置のないノードを、動かしたノードに合わせてずらさない、よけない。
- 明るさ（ダークとライト）を切り替えるボタンを、上部のバーの右端に置いた。設計キャンバスにはない。

人間が画面を確認したときに、決めたこと（2026-11-13。SPEC 14.1「画面の実装」、16 章）:

- 設計キャンバスにない操作も作る。キーや色の行を消す、`comment` と `description` を直す、複数のノードをまとめて選ぶ、動かす、消す。
  → 2026-11-14 に作った。「tint に追加した色を、削除できない」という指摘への対応を含む。
- Aizome のフォント（IBM Plex）のファイルを、リポジトリに置く。ライセンスに問題があれば、置かない。
  → 2026-11-14 に置いた。SIL Open Font License 1.1 で、同梱して配れる。IBM が配っているファイルを、変えずに置いている。

## Phase 3 表現力

2026-11-14 に、人間の指示で着手した。完了条件に要る、状態を持つノード（パーティクルと残像）から作った。
同じ日に終えた。人間が、Phase 4 へ進むと決めた（2026-11-14）。

- パーティクル（エミッタ、重力、抵抗、乱流、描画）。
  → `particle.simulate`（2026-11-14）。SPEC 8.5。
- 残像（前フレームの参照）。
  → `filter.trail`（2026-11-14）。SPEC 8.5。自分の前のフレームだけを読む。別のノードの前のフレームを読む形は、作っていない（SPEC 14.2「作らなかったもの」）。
- カーブエディタ、グラデーションエディタ。
  → 画面の設計は、2026-11-14 に決まった（SPEC 14.3。設計キャンバスの 4 段目）。曲線は、インスペクタの中で、その場でドラッグする（案 A。人間が決定）。グラデーションは、バーの下のハンドルで直す。
    vec2 と色の、キーとトゥイーンの操作方法も、人間が同じ日に確認した（4 枚目の絵のとおり）。
    数値、vec2、色の、キーとトゥイーンの曲線、動きを選ぶメニュー、グラデーションを、2026-11-14 に実装した（SPEC 14.3「画面の実装」）。画面を操作するテストで確認した。
    人間も、同じ日に画面を確認した（「曲線のハンドルは確認しました。OK」）。
- 粒の補助線（人間が、2026-11-14 に追加を決めた。SPEC 14.4）。プレビューに、粒の位置、進む向き、道筋を重ねる。
  → 粒の位置を、絵を描かずに求める仕組み（`traceGuides`）は、2026-11-14 に作った。画面は、プレビューに重ねる（案 A。人間が 2026-11-14 に決定。設計キャンバスの 5 段目）。同じ日に実装した（SPEC 14.4「画面の実装」）。画面を操作するテストで確認した。人間も、同じ日に画面を確認した（「補助線の対応は問題無いことを確認しました」）。
    粒の絵を回す軸（キャンバスの中央）は、変えない（人間が決定。「OK。今のままで。」）。
- サブグラフ（部品化）。
  → 形式は、人間が 2026-11-14 に決めた（グラフファイルの `parts` に書く。SPEC 2.6）。同じ日に、検証（展開）と CLI を作った。見本は `examples/parts.fx.json`。
    エディタの画面は、設計が 2026-11-14 に決まった（SPEC 14.5、設計キャンバスの 6 段目）。中を直すときは、「グラフ」画面を、部品の中へ切り替える（案 A。人間が決定）。部品にする、解く、消す操作も、同じ段の絵のとおり。同じ日に実装した（SPEC 14.5「画面の実装」）。画面を操作するテストで確認した。人間も、同じ日に画面を確認した（「画面の確認もできました」）。

状態を持つノードの規則（計算の順、途中のフレーム、ループ素材、フレームの区切り）は、SPEC 14.2。

完了条件（Claude が確認した。見本は、人間が 2026-11-14 に「OK」と判定した）:

- [x] 煙、火花、軌跡のエフェクトが `examples/` にある。
  → `examples/smoke.fx.json`、`examples/sparks.fx.json`、`examples/trail.fx.json`。人間が、2026-11-14 に「OK」と判定した。
- [x] 状態を持つノードを含むグラフでも、決定性のテストが通る。
  → 2 回描画して、バイト単位で一致する。途中のフレームだけを描いても、戻っても、同じフレームを続けて描いても、順に描いたときと同じ絵になる（`packages/cli/test/stateful.test.ts`）。

## Phase 4 ゲーム連携

2026-11-14 に、人間の指示で着手した。進め方、決めたこと、作ったものは、SPEC 14.6。

- エンジン別の取り込み形式。
  → 作るエンジンは、人間が 2026-11-14 に決めた。Godot 4 と、Web（Phaser、PixiJS）。Unity は、作らない（選ばれなかった）。
- ファイル監視による自動再書き出し。
- 複数画像への一括適用。
- プリセット集。
- MCP サーバー。CLI とスキルで足りていれば作らない。
  → 作らない（人間が、2026-11-14 に決めた）。確認用のゲームで、CLI とスキルだけで、依頼してから再生されるまでが、一続きでできた。

完了条件は、確認用の小さいゲームで確認する（人間が 2026-11-14 に決めた）。選んだエンジンで、エフェクトを 1 つ再生するだけのプロジェクトを、このリポジトリの隣のフォルダに作る。手元のゲームには触らない。

作る順（Claude が決めた。SPEC 14.6「進め方」）:

1. 成果物を、ゲームの素材のフォルダへ、取り込み形式で書き出す（`render --export`、`--format`）。
   → 2026-11-14 に作った。形式は、`sheet`、`texturepacker`、`godot`（SPEC 14.6「ゲームへの書き出し」）。
2. 確認用のゲームを作り、書き出したものを、実際のエンジンで再生する。
   → 隣のフォルダ `../fxgraph-demo-game` に作った（2026-11-14）。Phaser 4.2.1 と PixiJS 8.23.0 では、再生して、絵が成果物と同じことを確認した（SPEC 14.6「確認用のゲーム」）。
     Godot 4.7.2 でも、同じ日に確認した（Homebrew で入れた。人間が決定）。`SpriteFrames` として読めて、再生でき、絵が成果物と同じ。
     グラフの色を書き換えて、書き出し直すと、3 つのエンジンとも、絵が変わることも確認した。
3. ファイルを監視して、変わったら書き出し直す。
   → 2026-11-14 に作った（`render --watch`。SPEC 14.6「監視して、書き出し直す」）。`render` は、グラフをいくつでも、フォルダでも受けるようにした。
     エディタの画面で色を直すと、監視が書き出し直して、3 つのエンジンに反映されることを、確認用のゲームで確認した（画面を操作したのは、スクリプト）。
4. スキルに、ゲームのリポジトリでの手順を追加する。完了条件の 2 つを確認する。
   → 2026-11-14。スキルの手順と、納品の前の確認に、「ゲームに入れる」を追加した。確認用のゲームに、ルール（CLAUDE.md）と、スキルのコピーを入れた。
     別の Claude に、レシピにない題材（アイテムを取ったときの、金色のきらめき）を 1 題依頼した。グラフを書き、書き出し、3 つのエンジンの検査を通し、Godot の場面に、クリックした位置に出すコードを追加する部分まで、一続きでできた。
     つまずいた 4 か所は、スキルと、確認用のゲームのルールに反映した（SPEC 14.6「確認用のゲーム」）。
5. 複数画像への一括適用。
   → 2026-11-14 に作った（`render --image`。SPEC 14.6「画像ごとに描く」）。1 つのグラフを、フォルダの PNG ごとに描く。キャンバスは、画像の大きさに合わせて変える。
6. プリセット集。内容（サンプル集、レシピとの関係）は、そのときに人間が決める。
   → 人間が、2026-11-14 に決めた。サンプル集を、スキルと一緒に持ち出せるようにする。同じ日に作った（`skills/fxgraph/presets/` と、一覧の `presets.md`。SPEC 14.6「プリセット集」）。
     十字の 16 個を全部入れた。2026-12-05 に、人間が 16 個すべて OK と判定した。
7. MCP サーバーが要るかを決める。
   → 作らない（人間が、2026-11-14 に決めた）。

作る物は、2026-11-14 に出そろった。完了条件の 2 つは、人間が 2026-12-05 に OK と判定し、Phase 4 を終えた。

完了条件（2026-12-05 に、人間が OK と判定）:

- [x] ゲームのリポジトリで、Claude にエフェクトを依頼してから、ゲーム内で再生されるまでが一続きで動く。
  → Claude が、確認用のゲームで確認した（2026-11-14。SPEC 14.6「確認用のゲーム」）。この会話の中の、別の Claude（サブエージェント）に、1 題依頼した。人間が 2026-12-05 に OK と判定した。
- [x] 人間が GUI で直した内容が、再書き出しでゲームに反映される。
  → Claude が、確認用のゲームで確認した（2026-11-14。SPEC 14.6「確認用のゲーム」）。エディタの画面を、スクリプトで操作した。人間が 2026-12-05 に OK と判定した。

## サンプル集

属性と、動きの型を軸にした、見本の集まり。エディタの作業と並行して進める（人間の指示、2026-11-14）。
軸は、人間が 2026-11-14 に決めた（主軸は、動きの型 7 つと、属性 10 個。最初は、十字に 16 個）。見本は、`samples/` に置く。作った見本と、人間が絵を見たかは、下の「作る順」。

### 軸

主軸 1: 動きの型。グラフの骨組みを決める。斬撃、魔方陣のような題材は、型ではなく、型の中の例として扱う。

| 型 | 動き | 題材の例 |
|---|---|---|
| 放射 | 中心から外へ。速ければ爆発、遅ければ拡散 | 爆発、ヒット、衝撃波 |
| 収束 | 外から中心へ | 集約、チャージ、吸い込み |
| 線 | 一方向に走る | 斬撃、ビーム、弾の尾 |
| 上昇 | 下から上へ | 火柱、回復、オーラ |
| 落下 | 上から下へ | 雨、落石、落雷 |
| 回転 | 中心のまわりを回る | 魔方陣、渦、竜巻 |
| 滞留 | その場に留まる（ループ素材） | もや、毒沼、バリア |

主軸 2: 属性。グラデーション、質感、動きの癖の 3 つで決める。
型が同じなら、層の構成（閃光、本体、輪、粒、余韻）は同じで、層ごとの作り方が属性で変わる。グラデーションは `params` で差し替えられる。質感と動きの癖は、ノードと重ね方が変わるので、属性ごとに別のグラフになる（1 個目の見本「放射 × 水」で確認した。2026-11-14。下の「作る順」）。

| 属性 | グラデーション | 質感 | 動きの癖 |
|---|---|---|---|
| 火 | 白、黄、橙、赤、黒煙 | ゆらぐ炎 | 上へ昇る |
| 水 | 白、水色、青 | 丸いしずく、輪 | 放物線で落ちる |
| 氷 | 白、水色 | 鋭い結晶、硬い縁 | 止まる、砕ける |
| 雷 | 白、黄または紫 | 折れ線 | 明滅する |
| 風 | 白、薄緑 | 流線、弧 | 回る、流れる |
| 土 | 茶、灰 | 塊と砂煙 | 重く落ちる |
| 毒 | 紫、黄緑 | 泡、もや | ゆっくり湧く |
| 光 | 白、金 | 光条、きらめき | 放射、上昇 |
| 闇 | 紫、黒 | 吸い込むもや | 収束 |
| 無 | 白、灰 | 衝撃波、線 | 速く消える |

- 岩は、土に含める。違いは塊の大きさで、`params` で変える。
- 無は、物理の衝撃。

タグ（主軸にしない。見本ごとに付ける）:

- 用途: 攻撃、ヒット、強化と弱体、回復、出現と消滅、UI、環境。
- 時間: 1 回か、ループか。
- 技術: 図形だけ、ノイズのゆがみ、粒、残像、画像の加工、部品。
- 絵柄: 発光、ピクセル、フラット。最初は、発光に固定する。

### 置き場所、名前、タグの書き方

人間が 2026-11-14 に決めた。

- 置き場所は、リポジトリの直下の `samples/`。`examples/` には置かない（`examples/` の直下のグラフは、テストが描いて、基準画像と比べる。見本の数だけ、基準画像とテストの時間が増える）。
- 基準画像は、作らない。テストは、名前と、検証（エラーも警告もない）だけを確認する（`packages/cli/test/cli.test.ts` の「サンプル集」）。
- 名前は、`<型>-<属性>.fx.json`。同じ升に 2 つ目を置くときは、後ろに題材を追加する（`line-fire-slash.fx.json`）。

  | 型 | 名前 | 属性 | 名前 |
  |---|---|---|---|
  | 放射 | `burst` | 火 | `fire` |
  | 収束 | `gather` | 水 | `water` |
  | 線 | `line` | 氷 | `ice` |
  | 上昇 | `rise` | 雷 | `thunder` |
  | 落下 | `fall` | 風 | `wind` |
  | 回転 | `spin` | 土 | `earth` |
  | 滞留 | `linger` | 毒 | `poison` |
  | | | 光 | `light` |
  | | | 闇 | `dark` |
  | | | 無 | `plain` |

- タグは、グラフに書かない（最上位に知らないキーを追加すると、`E_UNKNOWN_KEY` になる。形式は変えない）。型と属性は名前から、時間は `canvas.loop` から、技術は使っているノードの種類から読む。用途だけ、`description` に文で書く。
- `description` は、「題材。絵の説明。用途。サンプル集の「型 × 属性」」の順に書く。
- 出力は、シート（`output.spritesheet`）と、動きを見る GIF（`output.gif`）の両方を置く。
- 描くときは、出力先を `out/samples/` にそろえる（`pnpm fxgraph render samples/burst-water.fx.json --out out/samples/burst-water`）。

### 作る順

升目（70 個）を、全部は埋めない。最初は、十字に 16 個を作る。

- 型「放射」を、全部の属性で（10 個）。同じ骨組みで、属性を差し替えられることを確認する。
- 属性「火」を、全部の型で（7 個。「放射」は、上と重なる）。

その後に追加する升は、16 個を見てから決める。

型「放射」の 10 個は、2026-11-14 に作った（`samples/burst-*.fx.json`）。どれも、既定値で、検証と描画が警告なしに通る。2026-12-05 に、人間が 10 個とも OK と判定した。

| 見本 | 題材 | 層ごとの作り方（閃光、本体、輪、粒、余韻） | 動きの癖の出し方 | 重ね方 |
|---|---|---|---|---|
| `burst-fire` | 炎の爆発 | 爆発のレシピと同じ。粒に、火の粉（`particle.simulate`）を追加した | 火球と煙が、下から消えて上へ抜ける。火の粉が昇る | 加算 |
| `burst-water` | 水しぶき | 本体は、縁が明るく、中の透ける膜。粒は、しずく（`particle.simulate` と `filter.trail`）。余韻は、霧 | しずくが、放物線で落ちる | 上書き |
| `burst-ice` | 氷の炸裂 | 本体は、2 面に塗り分けた、ひし形のとげ。粒は、三角の破片。余韻は、きらめき | 突き出して止まり、ひびが入って砕ける（`noise.voronoi`） | 上書き |
| `burst-thunder` | 放電 | 本体は、放射状の稲妻。粒は、火花と、小さな放電 | 形を変えながら、3 回光る | 加算 |
| `burst-wind` | 突風 | 本体は、風車の形の刃。輪は、弧に沿った細い筋。粒は、木の葉と塵 | 全体を回す | 上書き |
| `burst-earth` | 地面の炸裂 | 本体は、砂煙。輪は、つぶした砂の輪と、地割れ。粒は、岩の塊と小石 | 重力で、重く落ちる。にじみを付けない | 上書き |
| `burst-poison` | 毒の破裂 | 本体は、毒液と、紫のもや。輪は、ゆがんだ輪。粒は、しぶきと泡 | 遅く広がる。泡が湧く | 上書き |
| `burst-light` | 光の炸裂 | 本体は、光条（星形と、巻いたノイズ）。粒は、きらめき | きらめきが昇る | 加算 |
| `burst-dark` | 闇の炸裂 | 本体は、芯が暗く、縁の明るい玉。輪は、広がる輪と、縮む輪。粒は、中心へ走る線 | ふくらんでから、中心へしぼむ | 上書き |
| `burst-plain` | 衝撃 | 本体は、とげの閃光。輪は、太い衝撃波。粒は、スピード線とかけら | 速く消える | 上書き |

10 個を作って、分かったこと:

- 層の構成（閃光、本体、輪、粒、余韻）は、10 個とも使えた。属性で変わるのは、層ごとのノードと、重ね方。グラデーションを替えるだけで済んだ属性は、なかった。
- 重ね方は、自分で光る物（火、雷、光）が加算、光らない物が上書き。重ね方は `enum` なので、`params` では替えられない。
- 動きの癖は、時間の割り方にも出る。毒は遅く（20 フレーム、20 fps）、無は速い（10 フレーム、24 fps）。ほかは、16 フレーム、24 fps。
- 大きさの上限は、粒がキャンバスの端で切れない位置で決まる。粒の飛ぶ向きは模様（`seed`）で変わるので、上限は、模様を変えながら描いて確認する（下の「ノードと機能の追加の候補」の 9）。
- 色を `color.ramp` でまとめて付ける見本では、ぼかした図形の薄い部分が、グラデーションの暗い色の、平らな面になる（無の見本で、ぼかした円の閃光が、灰色の円盤になった）。硬い縁の絵柄には、ぼかした図形を混ぜない。
- ノードが足りずに作れなかった見本は、なかった。回り道を使った箇所は、下の「ノードと機能の追加の候補」の「確認」に書いた。

属性「火」の残りの 6 個も、2026-11-14 に作った（`samples/*-fire.fx.json`）。これで、十字の 16 個がそろった。どれも、既定値で、検証と描画が警告なしに通る。2026-12-05 に、人間が 6 個とも OK と判定した（十字の 16 個すべて OK）。

| 見本 | 題材 | 骨組み（層） | 時間 |
|---|---|---|---|
| `gather-fire` | 炎のチャージ | 中心へ走る火の粉（3 組を、時間をずらす）、縮む輪 2 本、育つ火の玉、ためきった瞬間の十字の光 | 1 回。16 フレーム |
| `line-fire` | 火炎弾 | 左から右へ走る頭、残像の尾（`filter.trail`）、こぼれて残る火の粉、撃ち出す閃光 | 1 回。16 フレーム |
| `rise-fire` | 火柱 | 柱の形に、上へ流れる模様を掛けた炎、欠けない芯、足元の輪と照り返し、昇る火の粉 | 1 回。20 フレーム |
| `fall-fire` | 火の隕石 | 落ちる火の玉と尾。当たった後は、放射の骨組み（閃光、炎、輪、火花、煙） | 1 回。18 フレーム |
| `spin-fire` | 炎の輪 | 巻いた模様（`distort.polar`）の炎、輪の上を走る頭、頭の後ろに残る火の粉 | ループ。16 フレーム、16 fps |
| `linger-fire` | 燃え続ける炎 | 炎の形に、上へ流れる模様を掛けた炎、縮めて重ねた芯、昇る火の粉、足元の照り返し | ループ。16 フレーム、16 fps |

6 個を作って、分かったこと:

- 型が変わると、層の構成そのものが変わる。放射の 5 層（閃光、本体、輪、粒、余韻）を使えたのは、落下の、当たった後だけ。型ごとの骨組みは、上の表の「骨組み」。
- 属性の部品（炎のグラデーション、流れる模様で欠けさせる炎、火の粉）は、型が変わっても、同じ書き方で使えた。6 個には、同じノードをコピーして書いた。部品（`parts`。SPEC 2.6）にまとめられるかは、まだ試していない。
- 上へ流れる模様を形に掛ける作り方（レシピ `aura` と、`examples/pixel-fire.fx.json` の作り方）は、上昇と滞留の両方に使えた。違いは、1 回で終わるか、ループか。
- ループの見本（回転、滞留）は、模様を `tile` と `evolveLoop` でつなぎ、粒は `particle.simulate` に任せた。継ぎ目は、コンタクトシートの最初と最後のフレームを見比べただけで、動く絵では確認していない。
- 滞留の炎は、模様の細かさで絵が変わった。模様が炎の幅より細かいと、卵形のかたまりになる。炎の幅と同じくらいの大きさにすると、舌になる。

既存のゲームのエフェクトを参考にするときは、構成をコピーする（予備動作、本体、余韻の時間の割り方と、核、輪、粒、煙の層の重ね方）。特定の作品の見た目や名前を、そのまま再現しない。

決めていないこと: 16 個の次に追加する升。
スキルには、レシピではなく、プリセットとして入れる（人間が決定。2026-11-14。上の Phase 4 の「作る順」の 6）。`samples/` を直したら、`pnpm skill:sync` で、スキルのコピーと一覧を作り直す。

## ノードと機能の追加の候補（Wave 計画）

サンプル集（上の「サンプル集」）を作るときに挙がったノードと機能の候補。2026-12-05 に、人間が優先度と進め方（Wave 1〜3）を決めた。

| Wave | 項目 | 方針 |
|---|---|---|
| Wave 1（実装済み・2026-12-05） | 1（引力・回転力）、10（山なりサイズ・またたき）、9（端切れ対策）、7a（地面バウンド）、4a（色・明度のばらつき） | パーティクル系（`particle.simulate`、`particle.emit`）をまとめて強化。見本は `examples/vortex.fx.json`、`examples/bounce.fx.json` |
| Wave 2（実装済み・2026-12-05） | 2（折れ線の図形：`shape.bolt`）、3（ねじるゆがみ：`distort.swirl`）、5（不規則な多角形：`shape.polygon` の `jitter`・`seed`） | 単一パス GLSL の図形・ゆがみノードを追加・強化。見本は `examples/bolt.fx.json`、`examples/swirl.fx.json` |
| Wave 3（実装済み・2026-12-05） | 7b（粒が消えた位置・着弾した位置から次の粒を出す：サブエミッタ） | `particle.simulate` に任意入力 `subIn` と `subTrigger`（`death` / `floor` / `bounce`）等の子粒設定を追加。見本は `examples/rain-splash.fx.json`、`examples/firework.fx.json` |
| Wave 4（実装済み・2026-12-05） | 表現力拡張 1〜7：寿命色（`colorOverLife` / `subColorOverLife`）、円周・円内エミッタ（`emitShape`・`radial`）、親速度継承（`subInheritVel`）、自由曲線（`shape.curve`）と片側テーパー（`shape.ring` / `shape.line` の `taperSide`）、色収差（`filter.chromatic`）、疑似ライティング・セル陰影（`filter.shade`）、遠近パース（`distort.perspective`）、レンズ膨張収縮・規則波（`distort.pinch`・`distort.wave`） | 新規 6 ノード追加（計 45 ノード）＋既存ノード強化。見本は `examples/color-sparks.fx.json`、`examples/curve-slash.fx.json`、`examples/cel-smoke.fx.json`、`examples/portal-distort.fx.json` |
| Wave 5（実装済み・2026-12-05） | 表現力拡張 8・9：キャラ重ね確認（`render --ref` / `editor --ref`・UI メニュー）、前景／背景の 2 層同時出力（`output.*.back`・`-front`/`-back` 書き出し・エディタ層切り替え） | 確認専用の参照キャラ重ねと、キャラを挟み込む 2 層エフェクトの同時出力。見本は `examples/wrap-aura.fx.json` |
| Wave 6（実装済み・2026-12-05） | 実戦ワークフロー強化 Top 3：① エディタ再生・デバッグ強化（0.25×/0.5× スロー再生、キーボード操作、オニオンスキン、選択ノードのソロプレビュー、リアルタイム描画警告＋端切れマーク）② 基準点（`canvas.anchor`）・余白トリミング（`output.spritesheet` の `trim`）・加算合成用書き出し（`output.spritesheet` / `output.sequence` の `additive`）と各エンジン形式反映 ③ パラメータ／シード一括スイープ検証（`render --sweep`） | 日々の調整・品質検証・ゲーム組み込みの摩擦をまとめて解消。見本は `examples/trim-additive.fx.json` |
| Wave 7（実装済み・2026-12-05） | 表現力・スプライト加工・AI 協業・量産ワークフロー強化 Top 3：① イージング 4 種追加（`inBack` / `outBack` / `outElastic` / `outBounce`）・式関数 4 種追加（`hash` / `remap` / `pingpong` / `atan2`）・`image.load.cell` コマ制御・`color.paletteSwap` 色置換 ② グラフ画面でのノード複製（単一／複数）＆線の間へのノード挿入・`fxgraph editor <dir>` フォルダ起動＆TopBar ファイル切り替え・外部変更ビフォーアフター比較トグル ③ `fxgraph presets` ＆ `new --from`（`--set` 対応）・別ファイル `parts` 取り込み（`fxgraph part list/import`）・フルアルファ APNG 出力（`output.apng`） | 新規 2 ノード追加（計 47 ノード）＋エディタ＆CLI 強化。見本は `examples/palette-swap.fx.json`、`examples/elastic-pop.fx.json` |
| Wave 8（実装済み・2026-12-06） | タイミング編集・ピクセル検査・視覚差分＆CI・2D ゲーム素材ノード＆書き出し拡張 Top 3：① エディタ「調整」画面の複数ノード・タイミング一覧パネル（`tween` / `keys` / `particle` 区間の横棒表示、ルーラー連動＆スクラブ、ノードへジャンプ、`tween` の `start`/`end` ドラッグ編集）＆プレビューのピクセル・UV スポイト（RGBA・HEX・アルファ%・px・UV 表示、クリック固定、色/UV コピー、UI 専用状態） ② `fxgraph diff`（2 ファイル比較＆`--set` 比較、BEFORE/AFTER/DIFF ヒートマップ比較シート＋`diff.json`）、`render --strict`（警告で終了コード 1、単体・`--sweep` 両対応）、`fxgraph set`（`params`・`canvas.*` の CST 安全書き換え） ③ 新規 3 ノード（`transform.mirror`、`filter.normalMap`、`filter.morphology`。計 50 ノード）＋`--format aseprite`（Aseprite JSON、`duration`・`frameTags`・`slices` 付き）＋`--manifest <file>`（一括書き出しマニフェスト JSON） | 計 50 ノード達成＋視覚差分・CI ゲート・エディタ精密検査を実装。見本は `examples/mirror-crest.fx.json`、`examples/normal-morph.fx.json` |
| Wave 9（実装済み・2026-12-06） | 表現語彙・エディタ高速 UX＆2D ライト試照・量産メガアトラス＆ギャラリー拡張（項目 1〜3・4〜5・7〜9）：① 新規 5 ノード（`color.dither`、`pattern.grid`、`filter.dropShadow`、`distort.glitch`、`filter.motionBlur`。計 55 ノード）＋色の式 `rgb()`/`hsl()`＋`composite.blend` 4 モード追加（`subtract`/`overlay`/`darken`/`lighten`） ② TimelinePanel v2（`keys` ひし形＆`particle` の `start` 直接ドラッグ）・グラフ画面高速 UX（`Ctrl/Cmd+K` ノード検索ジャンプ、`Ctrl/Cmd+D` 複製、`F` 全体表示、`?` ショートカット一覧）・プレビュー 2D ライト試照（法線マップへの仮想ポイントライト確認、UI 専用） ③ `fxgraph pack`（複数グラフ統合メガアトラス、4 形式＋`--manifest`）、`fxgraph info`（構造/コスト解析・`--json`・`--mermaid`）、`render --show-anchor`（コンタクトシート基準点十字）、`fxgraph preview`（外部 URL ゼロの自己完結 HTML アニメーションギャラリー） | 計 55 ノード達成＋量産パッキング・構造可視化・エディタ高速化＆法線検証を一括実装。見本は `examples/hex-glitch.fx.json`、`examples/dither-flame.fx.json`、`examples/motion-dash.fx.json` |
| Wave 10（実装済み・2026-12-06） | マルチセル粒・新 3 ノード＆選択的ブルーム・次世代プリセット 8 種・エディタ比較/解析/ギャラリー・量産＆監査＆診断（項目 1〜9）：① `particle.emit`/`particle.simulate` マルチセル／フリップブック粒（`cellCols`/`cellRows`/`cellMode`、旧候補 4b 解消） ② 新規 3 ノード（`pattern.rays`、`filter.innerGlow`、`color.channel`。計 58 ノード）＋`filter.glow.threshold` 選択的 HDR ブルーム ③ 次世代フラッグシッププリセット 8 種追加（`samples/` 計 24 プリセット、`pnpm skill:sync` 同期済み） ④ プレビュー A/B スナップショット比較（A 表示・ワイプ比較）＋補助グリッド（ガイド／格子） ⑤ 式のライブ評価＆`$params`/関数クイック挿入チップ＋グラフ上流/下流データフローハイライト ⑥ フォルダギャラリーオーバーレイ（`GET /api/gallery`、WebGL2 サムネイル一覧） ⑦ `--variant` バリアント量産（`render`・`pack` 両対応） ⑧ `--codegen ts\|gd` 型付きカタログ自動生成（`render --export`・`pack` 両対応） ⑨ `fxgraph audit` 一括品質監査＆`fxgraph doctor` 環境診断 | 計 58 ノード・24 プリセット達成。見本は `examples/sunburst-rim.fx.json`、`examples/flipbook-debris.fx.json` |
| Wave 11（実装済み・2026-12-06） | 4 軸フル拡張：① ゲームパイプライン＆量産（`events` フレームイベント＋`--show-events`＋4 形式/コード生成反映、`variants` グラフ内バリアント＋`--all-variants`＋`audit` 自動検証、`fxgraph.config.json`＋`fxgraph build` 決定的フレームキャッシュ、`output.spritesheet.dedupe`・`pack --dedupe` 重複フレーム排除、`pack --max-size` 自動マルチページ分割、`output.spritesheet.webp`・`--webp` WebP 出力、`output.*.normal` 同期法線ペア書き出し＋Godot 4 `CanvasTexture` 自動紐づけ） ② エディタ UX 飛躍（`NodeDef.gizmos` 駆動のプレビュー直接操作ギズモ、ノード無効化/バイパス `disabled`＆`M` キー、視覚ノードグループフレーム `groups`＋`info --mermaid` subgraph、クイック書き出し PNG/GIF/APNG/シート＆ギャラリーからの新規作成/複製） ③ 表現力ブレイクスルー（新 5 ノード `color.tonemap`・`distort.flow`・`filter.bloom`・`filter.metaball`・`filter.echo` で計 63 ノード、マスクベースパーティクル放出 `emitMask`、可変フレーム長 `canvas.frameDurations`） ④ AI × 人間協業（`render --diagnose` 警告原因ノード自動特定＆`*.diagnose.json`、スプライト加工プリセット 6 種 `skills/fxgraph/sprite-presets/`＆`new --from ... --image`、再利用共通部品ライブラリ `skills/fxgraph/parts/common.fx.json`、新サンプル 3 種で計 27 プリセット） | 計 63 ノード・27 プリセット＋6 スプライト加工プリセット＋共通部品 5 種達成。見本は `examples/tonemap-bloom.fx.json`、`examples/flow-metaball.fx.json`、`examples/echo-mask.fx.json` |
| Wave 12（実装済み・2026-12-06） | 4 軸フル拡張：① 表現力ブレイクスルー（新 6 ノード `distort.ribbon`・`distort.refract`・`pattern.caustics`・`filter.halftone`・`filter.bevel`・`output.webp` で計 69 ノード、カスタムイージング `spring`＆4 点 cubic-bezier `[x1, y1, x2, y2]`、パーティクル `velocityStretch`） ② ゲームパイプライン＆エンジン連携（マルチクリップ定義 `clips` と Godot 4 複数アニメ `SpriteFrames`・Aseprite `frameTags`・TexturePacker `animations`・`--codegen ts\|gd` 全反映、フルアルファアニメーション WebP エンコーダ、アセット予算ガード `audit --budget`/`build`/`verify --budget`、`preview --interactive` ゲーム内試し撃ちプレイグラウンド） ③ エディタ UX＆スピード（動く参照キャラ同期 `--ref <gif\|sheet.png>`＋`--ref-grid`、Timeline v3 `clips` 編集＆区間ループ再生＋`frameDurations` コマ尺、GraphScreen Pro ミニマップ・`Ctrl/Cmd+C/V` 貼付・ノード負荷ヒートマップ・共通部品ライブラリ GUI ワンクリック取込、式オートコンプリート＆ライブ構文診断、カスタム cubic-bezier 編集、WebP クイック書き出し） ④ AI × 人間協業＆自動化（`fxgraph fix` 警告自動修復、`fxgraph snapshot`/`verify` 視覚回帰テスト＆差分 HTML レポート、`fxgraph analyze` 参照 GIF/PNG 定量解析、`fxgraph clean` 未使用ノード/params 整理、新サンプル 3 種で計 30 プリセット） | 計 69 ノード・30 プリセット達成。見本は `examples/ribbon-slash.fx.json`、`examples/refract-crystal.fx.json`、`examples/halftone-pop.fx.json` |
| Wave 13（実装済み・2026-12-06） | 4 軸厳選拡張：① 表現力ブレイクスルー（新 6 ノード `distort.shatter`・`filter.lensFlare`・`shape.arc`・`shape.star`・`filter.edge`・`filter.crt` で計 75 ノード、`particle.simulate` 外部フォースフィールド入力 `forceMap`/`forceStrength`/`forceMode`） ② パイプライン最適化＆LOD（`fxgraph optimize` トリム／重複排除削減解析＆連続同一フレーム `frameDurations` 圧縮、`fxgraph.config.json` マルチ解像度 `scales` LOD 一括ビルド・`@2x` 書き出し・統合マニフェスト `scale`・予算検査） ③ エディタ比較・配色・レイアウト UX（`TuneScreen` バリアント・マトリクス同時比較ビュー、色覚多様性シミュレーション 5 種＋グラフ抽出パレットバー、`GraphScreen` 複数選択整列バー 8 種・Drag-on-Edge ドラッグ自動挿入・ワンクリック整理ボタン） ④ AI × 人間協業＆自動化（`fxgraph score` 5 軸 100 点定量品質採点＋S〜D グレード＋改善提案、`fxgraph recolor` 10 テーマ／任意パレット／参照画像からの一括カラーリマッピング＆バリアント追記、`fxgraph diff --structure` ブラウザレス構造差分、新サンプル 3 種で計 33 プリセット＋スプライト加工プリセット 3 種追加で計 9 種） | 計 75 ノード・33 プリセット・9 スプライト加工プリセット達成。見本は `examples/shatter-flare.fx.json`、`examples/cyber-arc.fx.json`、`examples/vortex-force.fx.json` |
| Wave 14（実装済み・2026-12-06） | 4 軸一括拡張：① 表現力ブレイクスルー（新 6 ノード `noise.curl`・`shape.crescent`・`filter.godRays`・`filter.contour`・`filter.painterly`・`pattern.truchet` で計 81 ノード、`particle.simulate` 障害物シルエット衝突 `colliderMask`/`colliderBounce`/`subTrigger: "collide"`） ② ゲームパイプライン＆高速化・最適化（エッジ押し出しパディング `--extrude` / `output.spritesheet.extrudePx`、単一 Chromium 内マルチページ並列描画 `--jobs <1-8>`、決定的 MaxRects ビンパッキング `--packer shelf\|maxrects` / `output.spritesheet.packer`、Unity 書き出し `--format unity` `.tpsheet`+`.unity.json`＆Godot 加算用 `CanvasItemMaterial` `.additive.tres` 自動同梱） ③ エディタ UX＆デバッグスピード（`TuneScreen` GUI リカラー 10 属性テーマ＆パレット一括色置換、ライブ品質スコアバッジ 5 軸メーター＆ワンクリック警告自動修正、プレビュー試射 Playtest モード、`GraphScreen` パイプライン工程帯＆`$param` 影響ハイライト） ④ AI × 人間協業＆自動化（`fxgraph compose` 複数グラフ合成、`fxgraph evolve` 自動変異探索＆採点ランキング、`fxgraph parametrize` 定数の `params` 自動昇格、新見本 3 種＋新サンプル 3 種で計 36 プリセット＋共通部品ライブラリ 5→10 部品拡充） | 計 81 ノード・36 プリセット・共通部品 10 種達成。見本は `examples/painterly-crescent.fx.json`、`examples/curl-collider.fx.json`、`examples/truchet-contour.fx.json` |
| Wave 15（実装済み・2026-12-07） | 厳選拡張（軸 1 全・軸 3-3〜4・軸 4-4）：① 表現力ブレイクスルー（新 6 ノード `filter.sdf`・`shape.crack`・`shape.spiral`・`noise.ridged`・`pattern.speedlines`・`filter.pixelSort` で計 87 ノード、`particle.simulate` 目標シルエット集合 `targetMask`/`targetStrength`/`targetDamping`） ② エディタ UX（インスペクタからのワンクリック「`$param` へ昇格」＆数値ラベルの左右ドラッグスクラブ、`TuneScreen` GUI Evolve 探索モーダルで 6 候補自動変異＋ライブ採点＋適用／バリアント保存） ③ コンテンツ拡充（新見本 3 種＋手薄な収束・落下・回転を補う新サンプル 3 種で計 39 プリセット＋スプライト加工プリセット 3 種追加で計 12 種） | 計 87 ノード・39 プリセット・12 スプライト加工プリセット達成。見本は `examples/sdf-shock-aura.fx.json`、`examples/crack-speedlines.fx.json`、`examples/spiral-morph-sort.fx.json` |
| Wave 16（実装済み・2026-12-07） | 4 軸一括拡張：① 表現力ブレイクスルー（新 6 ノード `noise.warp`・`shape.drop`・`pattern.ripple`・`distort.smear`・`filter.relight`・`filter.bokeh` で計 93 ノード、`particle.simulate` カーブ軌跡リボン描画 `trailSteps`/`trailWidth`/`trailTaper`＆輪郭エッジ放出 `emitMaskMode: "fill" \| "edge"`） ② ゲームパイプライン＆エンジン連携・最適化（フレーム別タイト当たり判定 JSON 自動書き出し `--hitboxes`/`--hitbox-threshold`、Unity C# 型付きカタログ `--codegen cs`、決定的 4D メディアンカット PNG パレット減色 `--quantize <16-256>`＆厳密バイト予算ガード `--budget max-bytes=...`、視覚回帰 `verify --update`＆PR コメント用 `--markdown <file.md>`） ③ エディタ UX（プレビュー「ノードピン留め（Pin Preview）」、グラフ画面エッジ空白ドロップでクイックノード追加＆自動配線（1 Undo）、タイムライン波形スパークライン＆プレビューヒットボックス枠オーバーレイ、TopBar Undo 履歴ポップオーバー多段ジャンプ） ④ AI × 人間協業＆コンテンツ拡充（`fxgraph draft --from-ref` 参照アニメ自動ドラフト生成、`fxgraph lint [--strict] [--json]` 静的リント、共通部品ライブラリ 10→15 部品、新見本 3 種＋新サンプル 3 種で計 42 プリセット＋スプライト加工プリセット 3 種追加で計 15 種） | 計 93 ノード・42 プリセット・15 スプライト加工プリセット・共通部品 15 種達成。見本は `examples/warp-bokeh-aura.fx.json`、`examples/ripple-relight.fx.json`、`examples/smear-slash.fx.json` |
| Wave 17（実装済み・2026-12-07） | 表現＆制作スピード重視拡張（軸 1 全・軸 3-1〜3・軸 4-1/4）：① 表現力ブレイクスルー（新 7 ノード `shape.gear`・`shape.blob`・`pattern.sparkle`・`distort.bend`・`filter.iridescence`・`filter.pixelClean`・`composite.sdf` で**計 100 ノード達成**、`particle.simulate` 近接パーティクル連結線 Plexus `linkDistance`/`linkWidth`/`linkMax`/`linkOpacity`） ② エディタ UX（グラフ画面ノード種別ワンクリック差し替え `ReplaceNodeMenu`＆`replaceNodeTypeOp`（入出力配線・共通 params 維持、1 Undo）、プレビュー「ループ継ぎ目チェック（継ぎ目）」＆「3×3 タイル確認（タイル）」、TopBar ライブ静的リントパネル＆ワンクリック修正） ③ スタイライズ＆100 ノード記念コンテンツ拡充（`fxgraph mutate-style <file> --style pixel\|anime\|painterly\|holo\|ink`、新見本 3 種＋新サンプル 3 種で計 45 プリセット、スプライト加工プリセット 3 種追加で計 18 種、共通部品ライブラリ 15→20 部品） | 計 **100 ノード**・45 プリセット・18 スプライト加工プリセット・共通部品 20 種達成。見本は `examples/gear-iridescence.fx.json`、`examples/blob-sdf-pixel.fx.json`、`examples/sparkle-bend-plexus.fx.json` |
| Wave 18（実装済み・2026-12-07） | 14 件一括拡張：① 新 2 ノード `sim.fluid`（決定的 2D Stable Fluids 流体シミュレーション、`sim` カテゴリ新設）・`shape.primitive3d`（解析 SDF 3D レイマーチング＋テクスチャ貼り付け＋normal/depth 出力）で計 102 ノード＋`image.load` アニメ GIF/APNG/WebP 直接入力 ② グラフ言語拡張（`params` に `enum`/`gradient` 型、`parts` 入れ子展開＆循環検出 `E_CYCLE`・マルチ出力 `outputs` `"inst.out"` 参照） ③ ゲーム実行パイプライン（`--runtime` ゼロ依存プレイヤー `ts`/`gd`/`cs`、`--flow` オプティカルフロー・モーションベクター PNG＋60fps 補間シェーダ、`fxgraph compile-shader` ネイティブシェーダ `.gdshader`/`.frag`/`.shader` 書き出し） ④ GUI＆Web プレイグラウンド（画風チェンジャー・レイヤー合成・エンジン書き出しモーダル、Web Audio プロシージャル SE 7 種＋WAV 読込＆波形・画面揺れ・ヒットストップ、AI 構造化レビュー指示コピー、ゼロインストール静的 Web プレイグラウンド `pnpm build:playground`＋GitHub Pages） ⑤ 高速化＆AI 協業＆コンテンツ（`fxgraph daemon` 常駐 Chromium レンダラ＋バッチ転送、`fxgraph draft --from-ref --fit` 全プリセット照合＆参照ガイド変異フィッティング、新見本 4 種＋新サンプル 8 種で計 53 プリセット・70 見本） | 計 **102 ノード**・53 プリセット・70 見本達成。見本は `examples/fluid-smoke.fx.json`、`examples/primitive3d-shield.fx.json`、`examples/nested-parts-params.fx.json`、`examples/gif-sprite-fx.fx.json` |
| Wave 19（実装済み・2026-12-09） | 11 件厳選拡張（項目 1〜8・12〜14）：① 新 6 ノード `sim.wave`（2D 浅水波シミュレーション、`height`/`normal`/`caustics`/`foam`＋障害物反射）・`sim.reaction`（Gray-Scott 反応拡散、`coral`/`mitosis`/`maze`/`spots`/`waves`/`custom`）・`shape.rune`（フォント不要のプロシージャル魔法陣・幾何学ルーン文字帯）・`color.curves`（RGB/輝度トーンカーブ＋シャドウ／ハイライトティント＋7 ルック）・`filter.glint`（2〜8 条ダイヤモンドスター閃光＋色収差＋`only`）・`distort.mosaic`（Voronoi ステンドグラス／結晶ファセット屈折）で計 108 ノード ② 2D ライティング `emissive` 発光マスク同期書き出し（`output.spritesheet`/`output.sequence` の任意入力 `emissive` → `render`/`pack`/`build`/`export` 全 5 形式・Godot `CanvasTexture`・`codegen` `ts`/`gd`/`cs`・GUI `EngineExportModal`） ③ `compile-shader` 大幅強化（`color` 型 `params` の GPU uniform 化 `source_color`/`Color`/`vec4`・`fxgraph build` の `"kind": "shader"` ターゲット・GUI `ShaderExportModal`） ④ エディタ UX 飛躍（`GraphScreen` 折りたたみ式ノードパレット＋ドラッグ＆ドロップ配置・ノードグループ折りたたみ／展開、`TimelinePanel` 数値トラック展開式 SVG 2D カーブエディタ） ⑤ AI 協業＆コンテンツ（`recolor --themes <t1,t2,...\|all>` 複数テーマ一括バリアント生成、`fxgraph compare` 複数エフェクト並列比較グリッド生成、新見本 6 種＋新サンプル 8 種で計 61 プリセット・76 見本） | 計 **108 ノード**・61 プリセット・76 見本達成。見本は `examples/wave-ripples.fx.json`、`examples/reaction-coral.fx.json`、`examples/rune-circle.fx.json`、`examples/curves-glint.fx.json`、`examples/mosaic-crystal.fx.json`、`examples/emissive-shader.fx.json` |
| Wave 20（実装済み・2026-12-09） | 透過マルチモチーフシート連携 & charagraph 配色同期：① 新規ノード `image.atlas`（複数モチーフ入り透過シートの縦横比保持正規化・`defringe` マット除去・`emissiveThreshold` 発光抽出）で計 109 ノード ② `recolor --from-chara <hero.chara.json>` キャラ固有パレット自動抽出＆色替え ③ `draft --from-ref <static.png> --embed-image [--sprite-grid <列>x<行>] [--from-chara ...]` 静止 PNG 自動 16 コマ化＆`image.atlas` 粒子 VFX 化＋`new --image` 対応 | 計 **109 ノード**・61 プリセット・77 見本達成。見本は `examples/painterly-atlas.fx.json` |
| Wave 21（実装済み・2026-12-27） | 高解像度 × 透明感 × モダン Web UI 演出向け実戦改善（8 件）：① `canvas.refSize` による全 `px` パラメータ短辺比自動スケール（`gaussianBlur`・`outline`・`morphology`・`compile-shader` 対応）＋式定数 `shortSide`/`canvasWidth`/`canvasHeight` ② `render --out-dir <baseDir>`（`--all-variants`・複数ファイル対応） ③ `preview --interactive` の `--all-variants`（バリアント切替チップ）・`--bg <color>`（カスタム背景＆ピッカー）・`--ref`（ダミーカード／キャラ重ね）対応 ④ `score`/`compare`/`evolve` に `--profile ui-glass` / `light-bg` プロファイル追加 ⑤ `output.spritesheet`/`output.webp` の `webpQuality`・`webpMode`（`lossy`/`near-lossless`/`lossless`）・CLI `--webp-quality`/`--webp-mode`・自動バイト削減ガイド ⑥ `composite.blend`/`composite.layers` の `max`↔`lighten` エイリアス対称化＆`int` パラメータの定数整数式（`"$seed + 13"` 等）許容 ⑦ `output.webp`/`output.apng` の `background` 合成オプション ⑧ `L_HIGH_NODE_COUNT` の自動パーツ化クラスタ提案・`fxgraph part extract [--auto] [--write]`・`common.fx.json` UI 透明プリズム部品 3 種（`glassHalo`・`hexBokehParticles`・`prismCaustics`、計 23 部品） | 高解像度 UI / カードゲーム等の白背景・透明感演出の実運用ワークフローを全面強化 |
| Wave 22（実装済み・2026-12-30） | 10 項目一括拡張：① レンダラ高速化（ノード単位の差分キャッシュによる上流スキップ再描画・`color.paletteSwap` / `color.quantize` の 1D `RGBA32F` LUT 化でシェーダー再コンパイルゼロ） ② 表現力拡張（角丸矩形枠線＆周長光トレース `shape.border` 追加で**計 110 ノード**・`canvas.refSize` 対応・見本 `examples/card-border-trace.fx.json`、`image.load` の `playback: loop\|fit\|pingpong\|once`・`speed`・`startFrame`） ③ エディタ UX（`sim.fluid`/`wave`/`reaction` デバッグ可視化オーバーレイ、`AiReviewPopover` 座標ピン留めコメント＆寄与上流ノード自動添付。いずれも UI 専用状態） ④ パイプライン＆AI 協業 CLI（`compile-shader --target wgsl\|pixi`・`--verify` 実描画／構造検証＋`build`/GUI 反映、`fxgraph init --target godot\|unity\|phaser\|pixi\|web-ui` 安全プロジェクト生成、`evolve --only`/`--no-warnings`＋GUI フィルタ） ⑤ コンテンツ拡充（`samples/` 未充足 12 升＋UI 透明感・カード枠 3 種＝15 本追加で**計 76 プリセット**・78 見本） | 計 **110 ノード**・**76 プリセット**・**78 見本**達成。見本は `examples/card-border-trace.fx.json` |
| 保留・見送り | 8（文字・記号の図形） | 既存の構成や `image.load` で代替できるため対応しない（魔法陣用の幾何学ルーン文字帯は Wave 19 の `shape.rune` として実装） |
| 連番のノード（実装済み・2027-01-01） | 塊 1 個の一生を連番に描き、粒として時間差で再生する `image.flipbook`（計 111 ノード） | 水と毒の試作で、既存ノードだけでは、塊の形がグラフの調整値に連動しないと分かった。人間の指示で実装した（SPEC 14.7。検討の経緯は `docs/FLIPBOOK_PROPOSAL.md`）。見本は `examples/flipbook-mist.fx.json` と、`samples/burst-water-flipbook.fx.json`、`samples/burst-poison-flipbook.fx.json`。**見本 2 つの絵と動きは、人間がまだ判定していない。** 現状の `burst-water`、`burst-poison` は、置き換えずに残した |
| 立体のノード（実装済み・2027-01-01） | 断面の絵を縦に積んで立体にし、光と影をつけて斜めから描く `image.volume`（計 112 ノード）。式の名前 `z`、`noise.fbm` の `depth`、警告 `W_SLICE_CLIPPED` | 平面の絵に陰影をつける方法では、くぼみに落ちる影と、前後の重なりが出ないため。人間の指示で実装した（SPEC 14.8。検討の経緯は `docs/VOLUME_PROPOSAL.md`）。見本は `examples/volume-blast.fx.json`。`samples/burst-fire.fx.json` の火球を置き換えた絵と見比べて、人間が残すと決めた。サンプル集には追加しない（人間が決定）。**作っていない候補:** 断面を並べて見る `render --slices`、`info` の立体ごとの欄、時刻や `z` によらない上流の使い回し、連番の上流に立体を置くこと（立体の煙を、粒として何個も出す） |

- 作るときは、ノードの追加・変更の手順（定義、`examples/`、テスト、`docs/NODES.md`、スキル）に従う。
- 下の一覧は、元の候補 10 件と確認の記録。

1. **粒に掛ける力（1 点へ引く、1 点のまわりを回す）**。`particle.simulate` に追加する。
   - 要る見本: 型「収束」の全属性（チャージ、吸い込み）。型「回転」の、まわりを回る粒。
   - 今: 粒は、出た位置から離れるだけ。`particle.emit` の位置は「出る位置 ＋ 向き × distance × ease(年齢)」。`particle.simulate` の `gravity` は、全体に同じ向き。乱流は、粒が 1 か所に集まらない流れにしてある（SPEC 8.5）。
   - 回り道: 線を `transform.radial` で並べて、端を内へ動かす。輪を縮める。玉 1 個なら、位置を式で動かせる（`examples/trail.fx.json`）。粒が、ばらばらの時刻に集まる絵は、作り方が見つかっていない。
   - 確認: 放射の 2 個で、回り道を使った（2026-11-14）。闇（`burst-dark`）は、線を放射状に並べて、端を内へ動かした。粒は、全部が同時に中心へ着く。風（`burst-wind`）は、粒の層ごと `transform.affine` で回した。粒は、全部が同じ速さで回る。どちらも、放射の型では、読める絵になった。収束の火（`gather-fire`）は、線を 3 組に分けて、時間をずらした。ばらばらに集まって見える。組の中の粒は、同時に着く。`filter.trail` の `scale` を 1 より小さくして、残像を中心へ縮める方法も試した。目安の下限（0.25）では引きが弱く、0.1 にすると検証が `W_RANGE` を出すので、やめた。回転の火（`spin-fire`）は、粒の出る位置を、円に沿って動かした。粒は、出た位置に残り、回らない。
2. **折れ線の図形**（点の列、または、折れ目の数と振れ幅）。
   - 要る見本: 属性「雷」の全部の型。属性「土」の地割れ。
   - 回り道: まっすぐな線を、三角波でずらす（スキルの「折れ線」）。太さがふぞろいになり、端が狙った位置に合わない（`docs/PHASE1_REPORT.md` 6 章の提案 3）。
   - 確認: 雷の検証（2026-11-13）で、弱い点が報告されている。放射の雷（`burst-thunder`。2026-11-14）は、縦の線を三角波でずらしてから `distort.polar` で巻いて、放射状の稲妻にした。図形がなくても、読める絵になった。巻くと、外へ行くほど太くなるので、針の形の線で補った。折れ目には、丸みが出る。
3. **ねじるゆがみ**（中心のまわりに、半径に応じて回す）。
   - 要る見本: 型「回転」の渦、竜巻、渦潮。属性「闇」の吸い込み。
   - 回り道: 位相をずらした弧を重ねる（スキルの「回る軌道」）。筋を `distort.polar` で巻く。風の渦は、これで読めた（`docs/phase1-reverification/wind.log.md`）。
   - 確認: 放射の風（`burst-wind`。2026-11-14）は、中心を通る円の弧を放射状に並べて、全体を回した。風車の形になり、ねじるゆがみなしで読めた。回転の火（`spin-fire`）は、巻いた模様を、横と上へ流して、輪に沿って回る炎にした。これも、ねじるゆがみなしで読めた。中心へ巻き込む渦は、まだ作っていない。
4. **粒ごとに、絵や色を変える**（絵を何枚かから選ぶ、色をばらつかせる）。
   - 要る見本: 属性「土」の破片、属性「光」のきらめき、属性「風」の葉。
   - 今: 粒は、同じ絵の複製。変わるのは、位置、向き、大きさ、不透明度（スキルの `particle.emit` の節）。
   - 回り道: 粒のノードを、絵ごとに分けて、重ねる。
   - 確認: 放射の土（`burst-earth`。2026-11-14）で、回り道を使った（大きい塊と小石を、2 つのノードに分けた）。塊は、どれも同じ形で、向きと大きさだけが違う。光のきらめきは、同じ絵で足りた。
5. **不規則な多角形**（岩、破片、氷のかけら）。
   - 要る見本: 属性「土」と「氷」の、塊と破片。
   - 回り道: 正多角形を引き伸ばす。ノイズでゆがめる。`noise.voronoi` の cell で切り抜く。
   - 確認: 放射の氷と土（2026-11-14）で、回り道を使った。氷は、ひし形を引き伸ばしたとげを、`noise.voronoi` の区画で割った。土は、五角形をつぶした。塊と破片は、どれも同じ形になる。`docs/PHASE1_REPORT.md` 6 章の提案 5 にも挙がっている。
6. **放射ぼかし、向きのあるぼかし**。`filter.blur` は、ガウスぼかしだけ。
   - 要る見本: 属性「光」の光条。型「放射」の勢い。型「線」の速さ。
   - 回り道: 引き伸ばしたノイズを `distort.polar` で巻く。動く物は `filter.trail`。
   - 確認: 放射の光（`burst-light`。2026-11-14）は、縦に引き伸ばしたノイズを巻いて、光条にした。回り道で足りた。線の火（`line-fire`）は、`filter.trail` の尾で足りた。
7. **粒が消えた位置から、次の粒を出す。地面で跳ねる**。
   - 要る見本: 型「落下」の、雨のしぶき（水）、跳ねる石（土）。
   - 回り道: 落ちる時刻と位置を決めて、別の粒のノードを `start` で合わせる。1 か所にしか、合わせられない。
   - 確認: 落下の火（`fall-fire`。2026-11-14）で、回り道を使った。落ちるのが 1 個なので、足りた。雨のように、何か所にも落ちる絵は、まだ作っていない。
8. **文字や記号の図形**。
   - 要る見本: 魔方陣の文字の帯。
   - 回り道: `image.load` で絵を読む。多角形と線で、模様を作る（レシピ `magic-circle`）。
   - 確認: まだ。今のレシピは、文字なしで魔方陣と読める。
9. **粒を、キャンバスの中に収める**（端へ届く前に消す。または、端で切れる模様を、描く前に通知する）。放射の 10 個を作って、追加した（2026-11-14）。順には、まだ入れていない。
   - 要る見本: 粒を飛ばす見本の全部。
   - 今: 粒が端へ届くと、描いた後で `W_CLIPPED` が出る。届くかどうかは、模様（`seed`）で変わる。既定の模様で通っても、ほかの模様では切れることがある。
   - 回り道: 速さ、寿命、出る範囲、大きさの上限を、模様を変えながら描いて、詰める。
   - 確認: 放射の 10 個（2026-11-14）。既定の模様だけで詰めた段階では、大きさを上限にして、模様 0〜99 で描くと、火が 63 通り、水が 25 通り、氷が 1 通り、端で切れた。既定値のままでも、火が 1 通り切れた。詰め直した後は、10 個とも、既定値と、上限の値（大きさと、粒の広がる調整値 1 つを端にした組み合わせ）の両方で、模様 0〜99 の全部が切れない。調整値の全部の組み合わせは、試していない。火の残りの 6 個（同じ日）も、同じ手順で詰めた。既定値では、6 個とも切れなかった。上限の値では、火炎弾が 100 通りの全部、隕石が 5 通り、切れた。詰め直した後は、どちらも切れない。
10. **粒の大きさと濃さを、一生の途中で山なりに変える**（またたき。ふくらんで、しぼむ）。放射の 10 個を作って、追加した（2026-11-14）。順には、まだ入れていない。
   - 要る見本: 属性「光」のきらめき。属性「毒」の泡。
   - 今: 大きさは、`scaleStart` から `scaleEnd` へ、一定の速さで変わるだけ。
   - 回り道: 大きく出して縮め、`fadeIn` で濃くする。
   - 確認: 放射の光（`burst-light`。2026-11-14）で、回り道を使った。またたきには見える。
