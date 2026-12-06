import { defineNode, p, type Tex } from "../define";
import type { Vec2 } from "../../graph/types";
import { EMPTY_STATE, advance, childSprites, sprites, type CellMode, type DrawSettings, type EmitShape, type ForceMode, type SimState, type Sprite, type SubTrigger } from "./physics";

// 粒を出して、重力、抵抗、乱流、引力、回転力、地面バウンド、サブエミッタ、外部フォース場で動かす（SPEC 8.5）。
// 状態を持つ（SPEC 14.2）。粒の位置と速さを、フレームをまたいで持つ。フレーム 0 から順に計算する。
// 位置の計算は JavaScript（physics.ts）。ここでは、その結果を数値の表にして、シェーダーで粒の絵を重ねる。

/** 粒の数の上限。シェーダーのループの回数と、数値の表の幅。 */
const MAX_PARTICLES = 256;
const SUB_TRIGGERS: readonly SubTrigger[] = ["death", "floor", "bounce"];
const EMIT_SHAPES: readonly EmitShape[] = ["rect", "ring", "circle"];
const CELL_MODES: readonly CellMode[] = ["random", "life", "index"];
const FORCE_MODES: readonly ForceMode[] = ["direction", "gradient"];

// 親粒の層と子粒の層を重ねる。
const MERGE = /* glsl */ `
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec4 a = texelFetch(u_a, ivec2(gl_FragCoord.xy), 0);
  vec4 b = texelFetch(u_b, ivec2(gl_FragCoord.xy), 0);
  if (u_mode == 1) return a + b;
  if (u_mode == 2) return max(a, b);
  return b + a * (1.0 - clamp(b.a, 0.0, 1.0));
}
`;

// 数値の表の 1 行目は [x, y, 大きさ, 不透明度]、2 行目は [cos, sin, 色相のずれ, 明度]、3 行目は [r, g, b, a]（寿命色）、4 行目は [cell, 0, 0, 0]。列が粒。
const DRAW = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_particles;
uniform int u_alive;
uniform int u_mode;
uniform float u_edgeFade;
uniform int u_cellCols;
uniform int u_cellRows;

vec3 sim_rgbToHsv(vec3 c) {
  float high = max(c.r, max(c.g, c.b));
  float low = min(c.r, min(c.g, c.b));
  float delta = high - low;
  float h = 0.0;
  if (delta > 0.0) {
    if (high == c.r) h = mod((c.g - c.b) / delta, 6.0);
    else if (high == c.g) h = (c.b - c.r) / delta + 2.0;
    else h = (c.r - c.g) / delta + 4.0;
  }
  return vec3(h / 6.0, high > 0.0 ? delta / high : 0.0, high);
}

vec3 sim_hsvToRgb(vec3 c) {
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + c.x * 6.0, 6.0);
  return c.z - c.z * c.y * clamp(min(k, 4.0 - k), 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv);
  vec2 middle = fx_unit(vec2(0.5));
  vec4 result = vec4(0.0);
  int totalCells = u_cellCols * u_cellRows;
  vec2 cellGrid = vec2(float(u_cellCols), float(u_cellRows));
  vec2 halfTexel = 0.5 / max(u_size / cellGrid, vec2(1.0));
  for (int i = 0; i < ${MAX_PARTICLES}; i++) {
    if (i >= u_alive) break;
    vec4 place = texelFetch(u_particles, ivec2(i, 0), 0);
    vec4 turn = texelFetch(u_particles, ivec2(i, 1), 0);
    vec4 tint = texelFetch(u_particles, ivec2(i, 2), 0);
    vec4 extra = texelFetch(u_particles, ivec2(i, 3), 0);
    // 出力の位置を、粒 i の位置、向き、大きさの分だけ戻して、元の絵（キャンバスの中央に描いてある）を読む。
    vec2 local = p - place.xy;
    local = vec2(turn.x * local.x + turn.y * local.y, -turn.y * local.x + turn.x * local.y);
    float stretch = max(extra.y, 1.0);
    local.x /= stretch;
    vec2 source = fx_unitToUv(local / place.z + middle);
    if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) continue;
    vec2 sampleUv = source;
    if (totalCells > 1) {
      int cellIdx = clamp(int(floor(extra.x + 0.5)), 0, totalCells - 1);
      int cx = cellIdx % u_cellCols;
      int cy = cellIdx / u_cellCols;
      vec2 inner = clamp(source, halfTexel, vec2(1.0) - halfTexel);
      sampleUv = (vec2(float(cx), float(cy)) + inner) / cellGrid;
    }
    vec4 copy = texture(u_src, sampleUv) * tint;
    if (turn.z != 0.0 && copy.a > 0.0) {
      vec3 hsv = sim_rgbToHsv(fx_straight(copy));
      hsv.x = fract(hsv.x + turn.z);
      copy.rgb = sim_hsvToRgb(hsv) * copy.a;
    }
    if (turn.w < 1.0) copy.rgb *= turn.w;
    copy *= place.w;
    if (u_mode == 1) result += copy;
    else if (u_mode == 2) result = max(result, copy);
    else result = copy + result * (1.0 - clamp(copy.a, 0.0, 1.0));
  }
  if (u_edgeFade > 0.0) {
    vec2 unitSize = u_size / fx_shortSide();
    float margin = min(min(p.x, unitSize.x - p.x), min(p.y, unitSize.y - p.y)) - 0.5 / fx_shortSide();
    result *= smoothstep(0.0, u_edgeFade, margin);
  }
  return result;
}
`;

/** UV を、短辺を 1.0 とする座標にする（シェーダーの fx_unit と同じ）。 */
function toUnit(uv: Vec2, size: Vec2): Vec2 {
  const short = Math.min(size[0], size[1]);
  return [(uv[0] * size[0]) / short, (uv[1] * size[1]) / short];
}

/** 粒の描き方に関わる値。 */
function drawSettings(params: Omit<DrawSettings, "cellMode"> & { cellMode?: number }): DrawSettings {
  return {
    scaleStart: params.scaleStart,
    scaleEnd: params.scaleEnd,
    scalePeak: params.scalePeak,
    scaleJitter: params.scaleJitter,
    fadeIn: params.fadeIn,
    fadeOut: params.fadeOut,
    twinkle: params.twinkle,
    align: params.align,
    velocityStretch: params.velocityStretch,
    angleJitter: params.angleJitter,
    spin: params.spin,
    colorOverLife: params.colorOverLife,
    hueJitter: params.hueJitter,
    valueJitter: params.valueJitter,
    cellCols: params.cellCols,
    cellRows: params.cellRows,
    cellMode: params.cellMode !== undefined ? (CELL_MODES[params.cellMode] ?? "random") : "random",
    seed: params.seed,
  };
}

/** 粒の並びを、シェーダーへ渡す 256×4 の数値の表にする。 */
function packSprites(drawn: readonly Sprite[]): Float32Array {
  const table = new Float32Array(MAX_PARTICLES * 4 * 4);
  const limit = Math.min(drawn.length, MAX_PARTICLES);
  for (let i = 0; i < limit; i++) {
    const sprite = drawn[i]!;
    const radians = (sprite.angle * Math.PI) / 180;
    table.set([sprite.x, sprite.y, sprite.size, sprite.opacity], i * 4);
    table.set([Math.cos(radians), Math.sin(radians), sprite.hueShift, sprite.brightness], (MAX_PARTICLES + i) * 4);
    table.set(sprite.tint, (MAX_PARTICLES * 2 + i) * 4);
    table.set([sprite.cell, sprite.stretch, 0, 0], (MAX_PARTICLES * 3 + i) * 4);
  }
  return table;
}

export default defineNode({
  type: "particle.simulate",
  summary:
    "粒 1 つの絵を次々に出して、重力、抵抗、乱流、引力、回転力、地面バウンド、サブエミッタ（消滅や着弾から子粒を出す）で動かす。放物線を描いて落ちる火花や跳ねる石、雨のしぶきや花火、1 点へ集まるチャージ、渦を巻く粒、風に流されてゆらぐ煙、動く物の後ろに残る粒（origin を動かす）を作る。粒の位置と速さを、フレームをまたいで持つ（前のフレームに依存する。フレーム 0 から順に計算する）。まっすぐ飛ぶだけなら、particle.emit のほうが軽く、位置を式で決められる",
  inputs: {
    in: { doc: "粒 1 つの絵。キャンバスの中央（[0.5, 0.5]）に、小さく描く。この絵を、粒の位置へ動かして複製する。align を true にするなら、右向きに描く" },
    subIn: {
      optional: true,
      doc: "子粒 1 つの絵（任意）。subCount が 1 以上のときに使う。つないでいなければ in の絵を使う。雨のしぶきや波紋、花火の星など、親と別の絵にしたいときにつなぐ",
    },
    emitMask: {
      optional: true,
      doc: "放出マスク画像（任意）。つなぐと area / emitShape の代わりに、この画像の不透明な画素（キャラのシルエットやアウトライン等）から粒を放出する",
    },
    forceMap: {
      optional: true,
      doc: "外部フォース場画像（任意）。法線マップやフローマップ（R=横・G=縦、0.5 が無風）または明暗勾配をつなぐと、粒がその流れに沿って加速する",
    },
  },
  params: {
    count: p.int({ default: 24, hardMin: 1, hardMax: MAX_PARTICLES, doc: "粒の数。loop: true の素材では、1 周の間に、この数の粒が 1 回ずつ出る" }),
    origin: p.vec2({
      default: [0.5, 0.5],
      doc: "粒が出る範囲の中心（UV）。動かすと、粒は、出た時に中心があった所から出て、そこから自分で動く（すでに出ている粒は、一緒には動かない）。動く物の後ろに、粒が残る",
    }),
    area: p.vec2({ default: [0, 0], doc: "粒が出る範囲の大きさ（[幅, 高さ]）。emitShape に応じて長方形・楕円の縁・楕円の内側から出る。[0, 0] なら 1 点から出る" }),
    emitShape: p.enum({
      default: "rect",
      options: ["rect", "ring", "circle"],
      doc: "粒が出る範囲の形。rect は area の長方形、ring は area の楕円の縁（魔法陣や輪から出す）、circle は楕円の内側",
    }),
    radial: p.bool({
      default: false,
      doc: "外向きを基準に飛ばす（emitShape が ring か circle のとき）。direction が 0 で外向き、180 で内向き、90 で接線方向になる",
    }),
    direction: p.number({ default: -90, unit: "deg", doc: "出るときの向き。0 が右、時計回りが正。上は −90、下は 90" }),
    spread: p.number({ default: 360, hardMin: 0, hardMax: 360, unit: "deg", doc: "向きの広がり。粒ごとに、direction を中心とするこの角度の範囲の、どこかへ出る。360 で全方向（飛び散る）。40 前後で、噴き上がる。0 で全部同じ向き" }),
    speed: p.number({ default: 0.5, min: 0, max: 3, doc: "出るときの速さ。t が 0 から 1 へ進む間に進む距離（短辺を 1.0 とする長さ）。抵抗と重力がなければ、粒は一生の間に speed × life だけ進む" }),
    speedJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "速さのばらつき。粒ごとに、速さを 1〜(1 − この値) 倍にする" }),
    start: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "粒が出始める時刻（t の 0〜1）。最初の粒が、ちょうどこの時刻に出る。particle.emit と同じ規則。loop: true の素材では、出る時刻の全体を、この分だけ後ろへずらす",
    }),
    life: p.number({
      default: 0.5,
      hardMin: 0.01,
      hardMax: 1,
      animatable: false,
      doc: "粒 1 つが見えている長さ。全体の時間（t の 0〜1）に対する割合。loop: false の素材では、start + life が 1 を超える分を縮める（どの粒も t = 1 までに消える）",
    }),
    lifeJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, animatable: false, doc: "寿命のばらつき。粒ごとに、見えている長さを 1〜(1 − この値) 倍にする。消える時刻がふぞろいになる" }),
    stagger: p.number({
      default: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "出る時刻のずれ。0 で全部が同時に出る（start の時刻。はじける火花）。1 で、出せる時間の全体に、均等に散らす（噴き出し続ける）。loop: false の素材では、出せる時間は start〜(1 − life)。loop: true の素材では 1 周",
    }),
    gravity: p.vec2({
      default: [0, 0],
      doc: "重力（[横, 縦]。加速度）。[0, 2] で下へ引く。止まっている粒は、t が 0 から 1 へ進む間に、この値の半分の距離（短辺を 1.0 とする長さ）だけ落ちる。上向きに出して下へ引くと、放物線になる。[0, -1] のように上へ引くと、浮き上がる（煙、火の粉）。横の成分は、風",
    }),
    drag: p.number({ default: 0, hardMin: 0, min: 0, max: 10, doc: "抵抗。粒の速さを落とす。0 で落ちない。3 なら、全体の時間の 3 分の 1 が過ぎるごとに、速さが約 3 分の 1 になる。勢いよく出て、すぐに減速する（火花、煙の吹き出し）" }),
    turbulence: p.number({ default: 0, hardMin: 0, min: 0, max: 1, doc: "乱流の強さ。粒を、渦を巻く流れに乗せてゆらがせる。値は、流れの速さ（speed と同じ単位）。0 でゆらがない。0.1〜0.3 で、煙や火の粉がたなびく" }),
    turbulenceScale: p.number({ default: 3, hardMin: 0.01, min: 0.5, max: 12, doc: "渦の細かさ。短辺に、渦がおよそこの数だけ並ぶ。小さいと、全体が大きくうねる。大きいと、粒ごとに細かくゆれる" }),
    attractor: p.vec2({ default: [0.5, 0.5], doc: "引力と回転力の中心（UV）。attract か vortex が 0 でないときに効く" }),
    attract: p.number({ default: 0, min: -10, max: 10, doc: "1 点へ引く力（加速度）。正で attractor へ引き寄せ、負で外へ弾く。収束、チャージ、吸い込みに使う" }),
    vortex: p.number({ default: 0, min: -720, max: 720, unit: "deg", doc: "1 点のまわりを回す速さ（度）。t が 0 から 1 へ進む間に attractor のまわりを回る角度。正で時計回り、負で反時計回り。渦、竜巻、回る粒に使う" }),
    forceStrength: p.number({
      default: 0,
      min: -8,
      max: 8,
      doc: "フォース場の強さ。外部フォース場（forceMap）の倍率。0 で無効。正で場の向きに押し、負で逆向きに引く",
    }),
    forceMode: p.enum({
      default: "direction",
      options: ["direction", "gradient"],
      doc: "forceMap の解釈。direction は RG（0.5 基準の法線／フローマップ）を力ベクトルとして使い、gradient は明暗の勾配方向へ押す",
    }),
    bounce: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "地面で跳ね返る強さ。0 で跳ねない（床を素通り）。0.5 で半分の速さで跳ね返り、1 で勢いを保って跳ねる。跳ねる石、火花、しぶきに使う" }),
    floorY: p.number({ default: 0.85, hardMin: 0, hardMax: 1, doc: "跳ね返る地面の高さ（UV の y）。0 が上端、1 が下端。bounce が 0 より大きいときに効く" }),
    scaleStart: p.number({ default: 1, hardMin: 0, min: 0, max: 4, doc: "出るときの大きさ（in の絵に対する倍率）" }),
    scaleEnd: p.number({ default: 1, hardMin: 0, min: 0, max: 4, doc: "消えるときの大きさ。scaleStart から、一生をかけて一定の速さで変わる。0 にすると、縮んで消える。大きくすると、広がりながら消える（煙）" }),
    scalePeak: p.number({ default: 0, hardMin: 0, min: 0, max: 4, doc: "途中のふくらみ（in の絵に対する倍率）。粒の一生の中ほど（年齢 0.5）で最大になる山なりの大きさを、scaleStart〜scaleEnd に足す。scaleStart と scaleEnd を 0 にしてこれを上げると、ふくらんでしぼむ" }),
    scaleJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "大きさのばらつき。粒ごとに、大きさを 1〜(1 − この値) 倍にする" }),
    fadeIn: p.number({ default: 0.1, hardMin: 0, hardMax: 1, doc: "出るときに濃くなる長さ（粒の一生に対する割合）。0 で、いきなり出る" }),
    fadeOut: p.number({ default: 0.3, hardMin: 0, hardMax: 1, doc: "消えるときに薄くなる長さ（粒の一生に対する割合）。0 で、いきなり消える" }),
    twinkle: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "またたきの強さ。0 で変化なし。上げると、粒ごとに位相をずらして濃さが波打ち、きらめいて見える" }),
    edgeFade: p.number({ default: 0, hardMin: 0, hardMax: 0.5, doc: "端で薄く消す幅（短辺を 1.0 とする長さ）。0 で消さない。0.1 前後にすると、キャンバスの端へ届く前に粒が消えて、seed を変えても端で切れにくくなる" }),
    align: p.bool({ default: false, doc: "絵を進む向きに回す（in の絵の右向きが、進む向きになる）。重力や回転力で曲がると、絵の向きも曲がる。火花の線、とがった破片に使う" }),
    velocityStretch: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 8,
      min: 0,
      max: 3,
      doc: "速度による引き伸ばし。速く動く粒ほど進行方向へ細長く伸ばす（火花・雨粒・高速飛沫に使う）",
    }),
    angleJitter: p.number({ default: 0, hardMin: 0, hardMax: 360, unit: "deg", doc: "絵の向きのばらつき。粒ごとに、この角度の範囲で、絵を回して出す。360 で、ばらばらの向き（岩の破片、葉）" }),
    spin: p.number({ default: 0, unit: "deg", doc: "回る速さ。t が 0 から 1 へ進む間に回る角度。粒ごとに、−spin〜spin の間でばらつく（右回りと左回りが混ざる）。0 で回らない" }),
    colorOverLife: p.gradient({
      default: ["#ffffff", "#ffffff"],
      doc: "寿命に沿った色（年齢 0〜1 で掛ける色）。既定は白のまま。白い粒に付けると、生まれた時の色から消える時の色へ移り変わる",
    }),
    hueJitter: p.number({ default: 0, hardMin: 0, hardMax: 180, unit: "deg", doc: "色相のばらつき。粒ごとに −この値〜＋この値 の範囲で色相をずらす。色付きの粒や colorOverLife と組み合わせて使う" }),
    valueJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "明るさのばらつき。粒ごとに明度を 1〜(1 − この値) 倍にする（不透明度は変えない）。火の粉、きらめき、岩の明暗差に使う" }),
    cellCols: p.int({ default: 1, hardMin: 1, hardMax: 16, doc: "粒の絵の横コマ数（スプライトシート入力の列数。1 で 1 枚絵）" }),
    cellRows: p.int({ default: 1, hardMin: 1, hardMax: 16, doc: "粒の絵の縦コマ数（スプライトシート入力の行数。1 で 1 枚絵）" }),
    cellMode: p.enum({
      default: "random",
      options: ["random", "life", "index"],
      doc: "コマの選び方（random は粒ごとにランダム、life は年齢で順に再生、index は連番）",
    }),
    subCount: p.int({ default: 0, hardMin: 0, hardMax: 32, doc: "子粒の数（1 回の発火あたり）。0 で子粒を出さない。親粒が消えた所や床へ当たった所から、この数だけ子粒が出る（全体で最大 256 個まで）" }),
    subTrigger: p.enum({
      default: "death",
      options: ["death", "floor", "bounce"],
      doc: "子粒を出すきっかけ。death は親粒の寿命が尽きた瞬間（花火、はじける泡）。floor は親粒が floorY の床へ当たった瞬間（親粒はそこで消える。雨のしぶき、着弾の波紋）。bounce は bounce > 0 で床へ跳ね返った瞬間（親粒は跳ね続け、跳ねるたびに子粒を出す）",
    }),
    subDirection: p.number({ default: -90, unit: "deg", doc: "子粒が飛び出す向き。0 が右、時計回りが正。上は −90（床からのしぶき）。subSpread が 360 なら全方向へ散る" }),
    subSpread: p.number({ default: 360, hardMin: 0, hardMax: 360, unit: "deg", doc: "子粒の向きの広がり。360 で全方向（花火、破裂）。90〜140 で上向きに扇状に跳ねる（雨のしぶき、着弾の火花）" }),
    subSpeed: p.number({ default: 0.4, min: 0, max: 3, doc: "子粒が出るときの速さ。0 にするとその場に留まる（波紋、着弾の輪）" }),
    subInheritVel: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "親の速さを引き継ぐ割合。0 で引き継がない、1 で親粒の速さに子粒の初速を足す。飛ぶ弾からの破片や火花に使う" }),
    subLife: p.number({
      default: 0.35,
      hardMin: 0.01,
      hardMax: 1,
      animatable: false,
      doc: "子粒の寿命（t の 0〜1 に対する割合）。loop: false では、発火から t = 1 までの残り時間より長い分を縮める",
    }),
    subGravity: p.vec2({ default: [0, 0], doc: "子粒に掛かる重力（[横, 縦]。加速度）。[0, 3] でしぶきが放物線を描いて落ちる。[0, 0] ならそのまま広がる" }),
    subDrag: p.number({ default: 1.5, hardMin: 0, min: 0, max: 10, doc: "子粒の抵抗。上げると勢いよく出てすぐ減速する（花火、しぶき）" }),
    subScaleStart: p.number({ default: 0.8, hardMin: 0, min: 0, max: 4, doc: "子粒が出るときの大きさ（subIn または in に対する倍率）" }),
    subScaleEnd: p.number({ default: 0.1, hardMin: 0, min: 0, max: 4, doc: "子粒が消えるときの大きさ。波紋なら subScaleStart を小さく、これを大きくする" }),
    subAlign: p.bool({ default: false, doc: "子粒の絵を進む向きに回す（subIn または in の右向きが進む向きになる）" }),
    subColorOverLife: p.gradient({
      default: ["#ffffff", "#ffffff"],
      doc: "子粒の寿命に沿った色（年齢 0〜1 で掛ける色）。既定は白のまま",
    }),
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "max"],
      doc: "粒どうしの重ね方。normal は上書き（番号が後の粒が上）。add は加算（重なった所が明るくなる）。max は明るいほうを採る（重なっても明るさが変わらない。白い図形の粒を、後で color.ramp で色付けするときに向く）",
    }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると、粒ごとの時刻、位置、向き、速さ、大きさと、乱流の模様が変わる" }),
  },
  example: { count: 32, origin: [0.5, 0.7], spread: 50, speed: 1.4, speedJitter: 0.5, life: 0.6, stagger: 0.3, gravity: [0, 3], drag: 1, scaleEnd: 0.3, align: true, mode: "max", seed: 5 },
  gizmos: [
    { kind: "point", param: "origin", label: "放出点" },
    { kind: "point", param: "attractor", label: "引力点" },
    { kind: "hline", param: "floorY", label: "床" },
  ],
  stateful: true,
  maskInput: "emitMask",
  forceInput: "forceMap",
  state: (): SimState => EMPTY_STATE,
  // 状態（粒の位置と速さ）を進める。WebGL を使わないので、絵を描かずに、粒の位置だけを求めるとき（補助線。SPEC 14.4）にも使う。
  advance(state, step) {
    const params = step.params;
    const maskPoints = step.maskPoints && step.maskPoints.length > 0 ? step.maskPoints.map((pt) => toUnit(pt, step.size)) : null;
    return advance(
      state,
      {
        count: params.count,
        origin: toUnit(params.origin, step.size),
        area: params.area,
        emitShape: EMIT_SHAPES[params.emitShape] ?? "rect",
        radial: params.radial,
        direction: params.direction,
        spread: params.spread,
        speed: params.speed,
        speedJitter: params.speedJitter,
        start: params.start,
        life: params.life,
        lifeJitter: params.lifeJitter,
        stagger: params.stagger,
        gravity: params.gravity,
        drag: params.drag,
        turbulence: params.turbulence,
        turbulenceScale: params.turbulenceScale,
        attractor: toUnit(params.attractor, step.size),
        attract: params.attract,
        vortex: params.vortex,
        bounce: params.bounce,
        floorY: toUnit([0, params.floorY], step.size)[1],
        subCount: params.subCount,
        subTrigger: SUB_TRIGGERS[params.subTrigger] ?? "death",
        subDirection: params.subDirection,
        subSpread: params.subSpread,
        subSpeed: params.subSpeed,
        subInheritVel: params.subInheritVel,
        subLife: params.subLife,
        subGravity: params.subGravity,
        subDrag: params.subDrag,
        maskPoints,
        forceField: step.forceField ?? null,
        forceStrength: params.forceStrength,
        forceMode: FORCE_MODES[params.forceMode] ?? "direction",
        seed: params.seed,
        loop: step.loop,
      },
      { t: step.t, dt: step.dt },
    );
  },
  guides(state, step) {
    const [width, height] = step.size;
    const short = Math.min(width, height);
    const toPoint = (sprite: Sprite, prefix: string) => ({
      // ループ素材では、粒は 1 周ごとに出直す。出た時刻の、周の中での位置で見分ける。
      key: `${prefix}${sprite.index}@${(step.loop ? sprite.born - Math.floor(sprite.born) : sprite.born).toFixed(6)}`,
      x: (sprite.x * short) / width,
      y: (sprite.y * short) / height,
      heading: sprite.heading,
      angle: sprite.angle,
      size: sprite.size,
      opacity: sprite.opacity,
    });
    const parents = sprites(state, drawSettings(step.params)).map((sprite) => toPoint(sprite, ""));
    if (state.children.length === 0) return parents;
    const subDraw: DrawSettings = {
      ...drawSettings(step.params),
      scaleStart: step.params.subScaleStart,
      scaleEnd: step.params.subScaleEnd,
      align: step.params.subAlign,
      colorOverLife: step.params.subColorOverLife,
    };
    const subs = childSprites(state, subDraw).map((sprite) => toPoint(sprite, "sub:"));
    return [...parents, ...subs];
  },
  render(ctx) {
    // ctx.state は、advance で進めた後の、このフレームの状態。
    const drawn = sprites(ctx.state, drawSettings(ctx.params));
    const subDraw: DrawSettings = {
      ...drawSettings(ctx.params),
      scaleStart: ctx.params.subScaleStart,
      scaleEnd: ctx.params.subScaleEnd,
      align: ctx.params.subAlign,
      colorOverLife: ctx.params.subColorOverLife,
      cellCols: ctx.inputs.subIn ? 1 : ctx.params.cellCols,
      cellRows: ctx.inputs.subIn ? 1 : ctx.params.cellRows,
    };
    const subDrawn = childSprites(ctx.state, subDraw);
    const drawLayer = (layer: readonly Sprite[], src: Tex, cellCols: number, cellRows: number): Tex =>
      ctx.pass(
        DRAW,
        { u_alive: Math.min(layer.length, MAX_PARTICLES), u_mode: ctx.params.mode, u_edgeFade: ctx.params.edgeFade, u_cellCols: cellCols, u_cellRows: cellRows },
        { u_src: src, u_particles: ctx.data(packSprites(layer), MAX_PARTICLES, 4) },
      );
    if (subDrawn.length === 0) return drawLayer(drawn, ctx.inputs.in, ctx.params.cellCols, ctx.params.cellRows);
    const subSrc = ctx.inputs.subIn ?? ctx.inputs.in;
    const subCols = ctx.inputs.subIn ? 1 : ctx.params.cellCols;
    const subRows = ctx.inputs.subIn ? 1 : ctx.params.cellRows;
    if (drawn.length === 0) return drawLayer(subDrawn, subSrc, subCols, subRows);
    const parentTex = drawLayer(drawn, ctx.inputs.in, ctx.params.cellCols, ctx.params.cellRows);
    const subTex = drawLayer(subDrawn, subSrc, subCols, subRows);
    return ctx.pass(MERGE, { u_mode: ctx.params.mode }, { u_a: parentTex, u_b: subTex });
  },
});
