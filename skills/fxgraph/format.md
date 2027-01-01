# グラフファイルの書き方

`*.fx.json` は UTF-8 の JSON。コメントと末尾のカンマは書けない。ノードごとの入力とパラメータは `fxgraph nodes <type>` で確認する。

## 全体

```json
{
  "version": 1,
  "description": "中心から広がって消える衝撃波",
  "canvas": { "size": [128, 128], "frames": 16, "fps": 24, "loop": false },
  "params": {
    "color": { "type": "color", "value": "#ffb347", "label": "色" },
    "size": { "type": "number", "value": 0.36, "min": 0.1, "max": 0.45, "label": "大きさ" }
  },
  "nodes": {
    "ring": { "type": "shape.ring", "radius": { "from": "$size * 0.15", "to": "$size", "ease": "outCubic" }, "width": { "from": 0.08, "to": 0.01 } },
    "tint": { "type": "color.ramp", "in": "ring", "stops": ["#00000000", "$color", "#ffffff"] },
    "glow": { "type": "filter.glow", "in": "tint", "radiusPx": 6, "color": "$color", "mode": "behind" },
    "fade": { "type": "color.opacity", "in": "glow", "opacity": { "from": 1, "to": 0, "start": 0.5, "end": 1 } },
    "out": { "type": "output.spritesheet", "in": "fade" }
  }
}
```

| キー | 内容 |
|---|---|
| `version` | 必ず `1` |
| `description` | 何のエフェクトか。任意 |
| `canvas` | `size` は `[幅, 高さ]`（px、各 1〜2048）。`refSize` は基準解像度 `[基準幅, 基準高さ]`（任意。指定すると全描画ノードの `px` 単位パラメータを短辺比で自動スケール）。`frames` はフレーム数（1〜256）。`fps` は再生速度（既定 24）。`loop` はループ素材なら `true`。`anchor` は配置の基準点 `[x, y]`（各 0〜1、省略時 `[0.5, 0.5]`、足元基準なら `[0.5, 0.85]` など）。`frameDurations` は各フレームの表示倍率（長さ `frames` の正の数値配列。ヒットストップ等に使う。任意） |
| `params` | 人間が後から調整する値。ノードから `"$名前"` で参照する |
| `variants` | グラフ内の名前付きバリアント（`{ "ice": { "color": "#45d4ff" } }`）。`--all-variants` やエディタのバリアント切替・`audit` で使われる。任意 |
| `clips` | マルチクリップ区間（`[{ "name": "intro", "from": 0, "to": 3 }, { "name": "loop", "from": 4, "to": 11, "loop": true }]`）。全書き出し形式・`--codegen`・エディタに反映される。任意 |
| `events` | フレームイベントの配列（`[{ "frame": 4, "name": "hit", "comment": "ヒット判定" }]`）。全書き出し形式・`--codegen`・コンタクトシート `--show-events`・エディタに反映される。任意 |
| `parts` | 部品。同じ形のノードの並びを、1 つにまとめて、何回も使う（「parts（部品）」の節）。任意 |
| `nodes` | ノード ID をキーにしたノードの一覧 |
| `groups` | ノードグループ（`{ "core": { "label": "発光芯", "color": "#4f8cff", "nodes": ["a", "b"] } }`）。エディタの視覚フレームと `info --mermaid` の `subgraph` に使われる非描画メタデータ。任意 |
| `layout` | GUI が書くノードの位置。**書かない、触らない** |

1 フレームの大きさは 64〜256px、フレーム数は 8〜24 が普通。攻撃のエフェクトは 8〜16 フレームで足りる。
ファイルは、params とノードを 1 行に 1 つずつ書く（上の例の書き方）。

## nodes

```json
"fade": { "type": "color.opacity", "in": "glow", "opacity": 0.5, "comment": "消え際を薄くする" }
```

- キーがノード ID。英小文字で始め、英数字と `_`。役割が分かる名前にする（`fireBall`、`shockRing`）。
- `type` はノードの種類。必須。
- 入力（`in`、`a`、`b`、`map`、`mask` など）には、**接続元のノード ID を文字列で**書く。
- それ以外のキーはパラメータ。省略すると既定値。**定義にないキーはエラー**になる。
- `comment` は意図を書く欄。どのノードにも書ける。
- `disabled` に `true` を書くと、そのノードを一時的に無効化（バイパス）する。最初の入力があればそのまま素通し、入力のないノードは透明を出力する（出力ノードには書けない）。
- ノードの出力は 1 つ。1 つの出力を、いくつのノードにつないでもよい。循環は不可。
- 書く順番は自由（評価の順は、つなぎ方で決まる）。
- 出力ノード（`output.*`）が 1 つ以上要る。種類ごとに 1 つまで。どれも同じノードを `in` にする。
- `output.spritesheet` と `output.sequence` には、通常の `in` に加えて任意入力 `back`（キャラ奥の 2 層出力）・`normal`（同期法線マップペア）・`emissive`（同期発光マスクペア、`*-emissive` 同時出力＆全エンジン形式・`codegen` 連動）および（`output.spritesheet` のみ）`flow`（オプティカルフロー用速度場）をつなげる。
- 出力につながらないノードは警告になる（`W_UNREACHABLE`）。試しに外したノードは消す。

## 値の型

| 型 | 書き方 | 例 |
|---|---|---|
| `number` | 数値か、式 | `0.5`、`"$size * 0.5"` |
| `int` | 整数か、定数整数式 | `4`、`"$seed + 13"`、`"floor($scale * 2)"` |
| `bool` | 真偽値 | `true` |
| `vec2` | 2 要素の配列。要素は数値か式 | `[0.5, 0.5]`、`["0.5 + $size", 0.5]` |
| `color` | `#rgb`、`#rgba`、`#rrggbb`、`#rrggbbaa` か、色の式 | `"#ffb347"`、`"#00000000"`（透明）、`"darken($color, 0.4)"` |
| `enum` | 選択肢の文字列 | `"add"` |
| `gradient` | 色の配列か、`[位置, 色]` の配列 | 下 |
| `file` | 画像のパス（PNG / APNG / GIF / WebP。アニメーション画像は横並びストリップへ自動展開） | `"sprites/hero.png"`、`"assets/spinner.gif"` |
| 入力 | 接続元のノード ID | `"ring"` |

色の名前（`"white"`、`"transparent"`）は書けない。

`gradient` は 2 通り。色だけを並べると等間隔。位置（0〜1、昇順）を付けると、色の変わる場所を決められる。停止点は 2 個以上。

```json
"stops": ["#00000000", "#ffb347", "#ffffff"]
"stops": [[0, "#00000000"], [0.3, "#ff5500"], [0.7, "#ffb347"], [1, "#ffffff"]]
```

同じ位置に 2 色を続けて書くと、そこで色が切り替わる段になる（`[0.5, "#ff0000"], [0.5, "#0000ff"]`）。
位置は 0 から始めなくても、1 で終わらなくてもよい。最初の停止点より前と、最後の停止点より後は、端の色になる。

## params

```json
"params": {
  "power": 1.0,
  "color": { "type": "color", "value": "#ffb347", "label": "色" },
  "size": { "type": "number", "value": 0.36, "min": 0.1, "max": 0.45, "label": "大きさ" },
  "count": { "type": "int", "value": 8, "min": 3, "max": 16, "label": "数" },
  "blendMode": { "type": "enum", "value": "add", "options": ["normal", "add", "screen"], "label": "合成" },
  "palette": { "type": "gradient", "value": ["#00000000", "#ff6a20", "#fff4c0"], "label": "配色" }
}
```

- 短い書き方（値だけ）と、長い書き方（`type` と `value` が必須。`min`、`max`、`label` は任意、`enum` では `options` が必須）がある。人間が触る値は、長い書き方にして `label`、`min`、`max` を付ける。
- 型は `number`、`int`、`bool`、`vec2`、`color`、`enum`、`gradient`。`int`・`enum`・`gradient` は長い書き方で書く。
- params の値は定数。アニメーションも、式も、色の式も書けない。
- どのノードからも使われない params は警告になる（`W_UNUSED_PARAM`）。

参照の規則:

- 数値を書く場所には `"$名前"` と、それを使った式を書ける（次の節）。`int` の params も数値の場所で使える。
- 色を書く場所には `"$名前"` と、それを使った色の式を書ける（「色の式」の節）。gradient は、色の 1 つずつに書ける。
- `int` の場所には `"$名前"` に加えて定数整数式（`"$seed + 13"`、`"floor($scale * 2)"` など、結果が整数になる `t` 非依存の式）を書ける（単一参照 `"$名前"` は `int` 型の `params` のみ許可）。`bool`、`enum`、`gradient` の場所には `"$名前"` だけを書ける。`enum` の場合は、`params` の `options` がすべて接続先パラメータの許可値（別名含む）に含まれている必要がある。
- 入力（接続先ノード ID）には書けない。

## parts（部品）

同じ形のノードの並びを、値だけ変えて何回も使うときは、部品にまとめる。式を 1 か所に書けば済み、修正する箇所も 1 か所になる。

```json
{
  "version": 1,
  "canvas": { "size": [128, 128], "frames": 24, "loop": true },
  "params": {
    "color": { "type": "color", "value": "#6fd0ff", "label": "色" },
    "reach": { "type": "number", "value": 0.3, "min": 0.15, "max": 0.36, "label": "回る半径" }
  },
  "parts": {
    "orb": {
      "label": "回る玉",
      "params": {
        "phase": { "type": "number", "value": 0, "min": 0, "max": 1, "label": "回り始める位置" },
        "size": { "type": "number", "value": 0.05, "min": 0.02, "max": 0.08, "label": "玉の大きさ" }
      },
      "nodes": {
        "ball": { "type": "shape.circle", "center": ["0.5 + $reach * cos(TAU * (t + $phase))", "0.5 + $reach * 0.45 * sin(TAU * (t + $phase))"], "radius": "$size", "softness": "radius * 0.5" },
        "soft": { "type": "filter.blur", "in": "ball", "radiusPx": 1 }
      },
      "out": "soft"
    }
  },
  "nodes": {
    "orbA": { "type": "part.orb" },
    "orbB": { "type": "part.orb", "phase": 0.333, "size": 0.04 },
    "orbC": { "type": "part.orb", "phase": 0.667, "size": 0.03 },
    "orbs": { "type": "composite.layers", "in1": "orbA", "in2": "orbB", "in3": "orbC", "mode": "max" },
    "tint": { "type": "color.ramp", "in": "orbs", "stops": ["#00000000", "$color", "#ffffff"] },
    "out": { "type": "output.spritesheet", "in": "tint" }
  }
}
```

- 部品は `parts` に書く。`nodes`（中のノード）と、出力指定（単一出力の `out` または複数出力の `outputs: { "front": "nodeA", "back": "nodeB" }`。両方を書くと、`out` が主出力になる）が必須。`params`（部品の調整値）、`inputs`（入力の名前の並び。`["in", "mask"]`）、`label`、`comment` は任意。`outputs` の出力名に、中の別のノードの ID と同じ名前は使えない（`E_PART`）。中に `glow` というノードがあるとき、`{ "glow": "glow" }` は使え、`{ "glow": "soft" }` は使えない。中で使う部品 `sub` の出力を指す `{ "sub": "sub.back" }` も使えない。
- 使う側は `"type": "part.<部品の名前>"`。キーは、部品の調整値と、部品の入力（接続元のノード ID）。書かなかった調整値は、部品の `params` に書いた値になる。
- 部品の調整値に書けるのは、定数、`"$名前"`、時間を使わない式（`"$reach * 0.2"`）。tween、keys、`t` を使う式は書けない。
  動きは、部品の中に、`t` と調整値で書く。時刻をずらすなら `"fract(t + $phase)"`、ループ素材で回すなら `"TAU * (t + $phase)"`。
- 中のノードの `$名前` は、部品の調整値を先に探し、なければ、グラフの params を探す。グラフの params は、部品の中でも、そのまま使える（上の `$reach`）。
- 中のノードの入力には、同じ部品の中のノードの ID か、部品の入力の名前を書く。外のノードは、部品の入力を通してつなぐ。
- 単一出力の部品はノード ID をそのままつなぐ（上の `"in1": "orbA"`）。マルチ出力の部品（`outputs` を持つ部品）は `"<部品インスタンスID>.<出力名>"`（例: `"shield.front"`、`"shield.back"`）でつなぐ。出力名にない内部ノードへは外からつなげない。
- 部品の中から別の部品（`part.<別の部品>`）を入れ子で呼べる（循環呼び出しは `E_CYCLE` でエラー）。出力ノード（`output.*`）は部品内に置けない。別のファイルの部品は、そのままでは読めず `fxgraph part import` で取り込む。
- 途中を見るときは、`--node orbB`（部品の出力）か、`--node orbB.ball`（中のノード。「使っているノードの ID.中のノードの ID」）。
- 部品の中の誤りは、`parts.<名前>...` の場所に、1 回だけ出る。使う側に書いた値のときだけ起きる誤りは、そのノード（`nodes.<ID>`）の場所に出る。
- 使われていない部品は、警告になる（`W_UNUSED_PART`）。

使いどころは、時刻や角度だけが違う、同じ形の要素が 3 つ以上あるとき（回る玉、風の筋、舞う葉、順に光る輪）。
同じ絵を、時間をずらして次々に出すだけなら、`particle.emit` のほうが短い。1 回しか使わない並びは、部品にしない（読む場所が増えるだけ）。

## 式

数値を書く場所に、文字列で計算を書ける。

```json
"radius": "$size * 0.3"
"width": "max($size * 0.05, 0.01)"
"center": ["0.5 + $offset", 0.5]
```

| 書けるもの | 内容 |
|---|---|
| 数値、`$名前` | `$名前` は `number` か `int` の params |
| `+ - * /`、かっこ | 四則演算。数値や `$名前` の前の `-` も書ける（`"$size * -0.5"`、`"-$rise"`） |
| `PI`、`TAU`、`shortSide`、`canvasWidth`、`canvasHeight` | 円周率とその 2 倍、および現在のキャンバス短辺・幅・高さ（px）。`canvas.refSize` を使わず個別に短辺比で `*Px` を書くときに `shortSide * 0.05` のように使える |
| `min(a, b, ...)`、`max(a, b, ...)`、`clamp(x, 下限, 上限)` | 範囲に収める |
| `mix(a, b, 割合)`、`remap(x, 元下限, 元上限, 先下限, 先上限)` | a から b へ混ぜる / 範囲を線形に変換する |
| `abs(x)`、`sign(x)`、`floor(x)`、`ceil(x)`、`round(x)`、`fract(x)`、`mod(x, 周期)`、`pingpong(x)` | `pingpong` は 0〜1 を往復する三角波（周期 2） |
| `sqrt(x)`、`pow(x, 指数)` | `^` は使えない |
| `sin(x)`、`cos(x)`、`atan2(y, x)` | 角度は**ラジアン**。1 周は `TAU` |
| `step(境界, x)`、`smoothstep(下端, 上端, x)` | x が境界以上なら 1。smoothstep はなめらかに 0→1 |
| `hash(x)` | `floor(x)` から 0 以上 1 未満の決定的な疑似乱数を作る |

式を書ける場所: `number` のパラメータ、`int` のパラメータ（定数整数式のみ）、vec2 の要素、tween の `from`、`to`、`start`、`end`、keys の時刻と値、gradient の位置。

**時間と、同じノードのパラメータを使う式**。「動かせる」パラメータ（`fxgraph nodes <type>` の表で ○）に、定数の代わりとして式を書くときだけ、次の名前も使える。

| 名前 | 内容 |
|---|---|
| `t` | 時間。0〜1（下の「時間」） |
| `frame`、`frames` | フレーム番号（0 始まり）と、フレーム数 |
| `z` | 立体の断面の高さ。0 が下、1 が上。`image.volume` の上流のノードだけで使える（ほかで使うと `E_VOLUME`） |
| 同じノードの、`number` か `int` のパラメータ名 | そのフレームでの値。参照先が動けば、一緒に動く |

```json
"opacity": "0.85 + 0.15 * sin(t * TAU * 3)"
"softness": "radius * 0.75"
"center": ["0.5 + 0.2 * cos(t * TAU)", "0.5 + 0.2 * sin(t * TAU)"]
"hue": "frame * 90"
```

- `t`、`frame`、`z`、同じノードのパラメータ名は、tween の `from` や `to`、keys の中では使えない。
- 同じノードのパラメータの参照は、何段でもたどれる（`softness` が `width` を使い、その `width` が `arcLength` を使う、など）。互いに参照して輪になるとエラー（`E_EXPR`「式が循環しています」）。参照できるのは、`number` と `int` のパラメータだけ（vec2 や色は参照できない）。
- ほかのノードのパラメータは参照できない。共有したい値は params に出す。
- 式の結果は、全フレームで（`z` を使う式は、断面の全部の高さでも）範囲を調べる。厳密な範囲を外れるとエラーになるので、`clamp` で囲む。

## 色の式

色を書く場所に、文字列で色の計算を書ける。主役の色から、影、縁、明るい面の色を作るのに使う。色の params を変えると、全部が追従する。

```json
"color": "darken($color, 0.6)"
"stops": [[0, "#00000000"], [0.25, "darken($color, 0.6)"], [0.55, "$color"], [1, "lighten($color, 0.9)"]]
"edgeColor": "mix($color, #ffffff, 0.5)"
"color": "alpha(lighten($color, 0.5), 0.6)"
```

| 関数 | 内容 |
|---|---|
| `darken(色, 量)` | 黒へ寄せる。量 0 で元の色、1 で黒。影、濃い縁 |
| `lighten(色, 量)` | 白へ寄せる。量 0 で元の色、1 で白。明るい面、光の芯 |
| `alpha(色, 倍率)` | アルファに倍率を掛ける。1 で元の色、0 で透明。半透明にする |
| `mix(色, 色, 割合)` | 2 色を混ぜる。割合 0 で 1 つ目、1 で 2 つ目 |
| `hue(色, 度)` | 色相を回す。正で、赤 → 黄 → 緑 → 青の向き。負も書ける。影や光の色味をずらす |
| `saturate(色, 倍率)` | 彩度に倍率を掛ける。0 で灰色、1 で元の色、1 より大きいと鮮やか。影の濁りを取る |
| `rgb(赤, 緑, 青)` | 0〜1 の数値から不透明な色を作る。数値の式や `t` で色成分を直接計算できる |
| `hsl(度, 彩度, 明度)` | 色相（度。循環）、彩度（0〜1）、明度（0〜1）から不透明な色を作る。虹色変化や色相の連続遷移に使う |

- 色の引数には、色の値（`#rrggbb` など）、`$名前`（`color` の params）、色の関数を書ける。入れ子にできる（`"alpha(darken($color, 0.5), 0.6)"`、`"alpha(hsl(360 * t, 0.9, 0.6), 0.8)"`）。
- 数値の引数には、数値の式を書ける（`"darken($color, $shade)"`、`"mix($colorA, $colorB, $blend * 0.5)"`）。
- `darken`、`lighten`、`alpha`、`mix` の量、割合、倍率は 0〜1、`rgb` の各成分と `hsl` の彩度・明度も 0〜1。外は 0 か 1 に丸められる。`hue` と `hsl` の度数は丸められず何度でも回る。`saturate` の倍率は丸めず、彩度が上限に届いたらそれ以上は変わらない。
- 関数はこの 8 つだけ。色に `+ - * /` は使えない（`"$color * 0.5"` は書けない。`"darken($color, 0.5)"` と書く）。
- `darken` と `lighten` は、色相を変えない。**影や縁は、暗くするだけだと濁る**。色相を少し回して、彩度を上げてから、暗くする。

  ```json
  "color": "darken(saturate(hue($color, 16), 1.2), 0.45)"
  "stops": [[0, "#00000000"], [0.25, "darken(saturate(hue($fire, -16), 1.2), 0.5)"], [0.5, "$fire"], [0.8, "lighten(hue($fire, 21), 0.6)"], [1, "#ffffff"]]
  ```

  2 つ目は炎。橙（`#ff7a1a`）なら、暗い縁が赤（`#7a1200` の近く）へ、明るい芯が黄（`#ffe9a0` の近く）へ寄る。主役の色を青にすれば、同じずらし方で、青の濃淡になる。
- `hue` と `saturate` は、ノードの `color.hsv` と同じ計算。絵の全体の色を変えるなら `color.hsv`、色 1 つを作るなら色の式。
- 書ける場所: `color` のパラメータ、tween の `from` と `to`、keys の値、gradient の色の 1 つずつ、`output.gif` / `output.webp` / `output.apng` の `background`。params の値には書けない。
- 「動かせる」`color` のパラメータに、定数の代わりとして書くときは、量の式で `t`、`frame`、同じノードの数値のパラメータ名も使える（`"alpha($color, 1 - t)"`、`"mix($color, #ffffff, 0.5 + 0.5 * sin(t * TAU))"`）。tween や keys、gradient の中では使えない。

## アニメーション

「動かせる」パラメータには、定数の代わりに次のどれかを書ける。

**tween**: 2 つの値の間を動く。

```json
"radius": { "from": 0.05, "to": 0.36, "ease": "outCubic" }
"opacity": { "from": 1, "to": 0, "start": 0.5, "end": 1 }
```

`start`、`end` は動く時間の範囲（既定は 0 と 1）。範囲の外では端の値を保つ。`start` < `end`。

**keys**: いくつかの値を、順に通る。`[時刻, 値]` を時刻の順に並べる。キーは 1 個以上（2 個なら、時刻を指定した tween と同じ）。

```json
"opacity": { "keys": [[0, 0], [0.2, 1], [1, 0]], "ease": "outQuad" }
"radius": { "keys": [[0, 0.05, "outExpo"], [0.3, 0.3, "linear"], [1, 0.35]] }
"center": { "keys": [[0, [0.3, 0.5]], [1, [0.7, 0.5]]] }
"end": { "keys": [[0, ["0.5 + $lean * 0.5", "0.78 - $size * 0.5"], "outCubic"], [0.5, [0.5, "0.78 + $size * 0.1"]]] }
```

- キーの 3 つ目に、**そのキーから次のキーまで**の ease を書ける。書かなければ、keys 全体の `ease`。
- vec2 のキーの値は `[x, y]`。要素ごとに、params だけの式を書ける（上の 4 つ目の例。`t` は使えない）。
- 最初のキーより前と、最後のキーより後は、端の値を保つ。
- 同じ時刻のキーを続けて書くと、そこで値が跳ぶ（`[[0, 0], [0.5, 0], [0.5, 1], [1, 1]]`）。ちょうどその時刻のフレームは、後に書いたキーの値になる。

**式**: 上の節の、`t` を使う式。色のパラメータなら、`t` を使う色の式。

`ease` の指定（15 種類の名前、または 4 点配列のカスタム cubic-bezier `[x1, y1, x2, y2]`）:
`linear`（既定）、`inQuad`、`outQuad`、`inOutQuad`、`inCubic`、`outCubic`、`inOutCubic`、`inExpo`、`outExpo`、`inBack`、`outBack`、`outElastic`、`outBounce`、`spring`（減衰ばね）、`step`（区間の終わりで切り替わる）。
`[x1, y1, x2, y2]`（`x1`・`x2` は 0〜1、`y1`・`y2` は −3〜4）を書くと CSS `cubic-bezier(...)` と同じ自由な加減速・オーバーシュート曲線になる（例: `[0.22, 1, 0.36, 1]`）。
`out…` は速く始まってゆっくり止まる。`in…` はゆっくり始まって加速する。`Expo` が最も急。`inBack` は予備動作（引き）、`outBack` は行き過ぎ、`outElastic` / `spring` はばね振動、`outBounce` は着地バウンド。

## clips（マルチクリップ区間）

トップレベルに `"clips"` を書くと、1 つのグラフを `intro` / `loop` / `outro` などの複数アニメーション区間へ分割できる。Godot 4 の複数アニメーション `SpriteFrames`、Aseprite の `frameTags`、TexturePacker の `animations`、`sheet.json`、`--codegen ts|gd`、エディタのタイムライン区間ループ再生にそのまま反映される。

```json
"clips": [
  { "name": "intro", "from": 0, "to": 3 },
  { "name": "loop", "from": 4, "to": 11, "loop": true },
  { "name": "outro", "from": 12, "to": 15 }
]
```

- `name`: 英字・数字・`_`・`-`（英字始まり、重複不可）。`from` / `to`: 0 以上 `frames - 1` 以下で `from <= to`。`loop`: 任意（既定 `false`）。

`int`、`bool`、`enum`、`gradient` と、`seed` のような一部のパラメータは動かせない。

## 時間

フレーム番号を i（0 始まり）、フレーム数を N とする。

| 条件 | t |
|---|---|
| `loop: false` | i / (N − 1)。最後のフレームで t = 1 |
| `loop: true` | i / N。最後のフレームは 1 の手前。その次が先頭につながる |
| N = 1 | 0 |

## 座標と単位

- **位置**（`center`、`start`、`end`、`pivot`）は UV。左上が `[0, 0]`、右下が `[1, 1]`。x は右、y は**下**が正。中央は `[0.5, 0.5]`。
- **長さ**（`radius`、`width`、`softness`、`amount`、`translate` など）は、キャンバスの**短辺を 1.0** とする。半径 0.5 の円は、短辺いっぱい。
- 名前が `Px` で終わるパラメータ（`radiusPx`、`widthPx`、`sizePx`）は px。
- **角度**は度。0 度が右向きで、**時計回り**が正。上向きは −90（か 270）。式の `sin`、`cos` だけはラジアン。
- 図形（`shape.*`）の出力は白で、アルファが形。ノイズとグラデーション（`noise.*`、`gradient.*`）の出力は不透明なグレースケール。色は `color.ramp` で付ける。
- 色は内部で 1.0 を超えられる（`filter.glow` や加算）。書き出すときに 1.0 で切られ、超過分は白く飛ぶ。

## 検証のメッセージ

`validate` と `render` は、問題を次の形で出す。

```text
error E_UNKNOWN_KEY nodes.glow.radius
  ノード "glow"（filter.glow）に "radius" というパラメータはありません。
  修正方法: "radiusPx" を使う。
```

2 行目が場所（JSON の経路）、「修正方法」があればそのとおりに直す。`error` があると描画されない。`warning` は描画されるが、読んで修正する。

よく出るもの:

| コード | 意味 |
|---|---|
| `E_UNKNOWN_KEY` | そのノードにないパラメータ名。`fxgraph nodes <type>` で確認する |
| `E_UNKNOWN_TYPE` | ないノードの種類。`fxgraph nodes` で確認する |
| `E_MISSING_INPUT`、`E_BAD_REF` | 入力がつながっていない。指すノードや params がない |
| `E_TYPE` | 型が違う。動かせないパラメータに tween を書いた |
| `E_RANGE` | 厳密な範囲の外 |
| `E_ANIM` | tween、keys の形が違う（時刻が昇順でない、など） |
| `E_EXPR` | 式、色の式の誤り。何文字目かと、そこに何が要るかが出る |
| `E_OUTPUT` | 出力ノードがない。同じ種類が 2 つある。`in` がそろっていない |
| `E_IMAGE` | 画像がない、読めない、パスの形が違う |
| `E_PART` | 部品の規則に合わない。`out`/`outputs` がない、部品内に出力ノードがある、入力と調整値や中のノードが同じ名前、出力名が中の別のノードの ID と同じなど（部品の循環呼び出しは `E_CYCLE`） |
| `E_FLIPBOOK` | `image.flipbook` を、粒の `in` 以外につないだ。上流に別の `image.flipbook` がある。つないだ粒に `cellCols` か `cellRows` を書いた |
| `E_VOLUME` | `image.volume` の上流に、状態を持つノード（粒、残像、`sim.*`）、`image.flipbook`、別の `image.volume` がある。`image.flipbook` の上流に `image.volume` がある。`z` を使うノードが、`image.volume` を通らずに出力へつながっている |
| `W_FLIPBOOK_MODE` | `image.flipbook` をつないだ粒に `cellMode` がない。`"life"` を書く |
| `W_RANGE` | 目安の範囲の外。値はそのまま使われる |
| `W_PARAM_RANGE` | params をスライダーの端（`min`、`max`）にするとエラーになる。`min`、`max` を狭めるか、式を `clamp` で囲む |
| `W_UNREACHABLE`、`W_UNUSED_PARAM`、`W_UNUSED_PART` | 使われていないノード、params、部品 |

`W_PARAM_RANGE` が調べるのは、端でエラーになるかどうかだけ。端で絵が切れる、小さすぎて形がつぶれる、は分からない。`fxgraph render <file> --set <名前>=<値>` で描いて確認する。
