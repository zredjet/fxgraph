import { defineNode, p } from "../define";
import { hash } from "./physics";

const MAX_EMIT = 64;

const EMIT_SHADER = /* glsl */ `
uniform sampler2D u_in;
uniform sampler2D u_colorOverLife;
uniform sampler2D u_maskTable;
uniform bool u_hasMask;
uniform int u_count;
uniform vec2 u_origin;
uniform vec2 u_area;
uniform int u_emitShape;
uniform bool u_radial;
uniform float u_direction;
uniform float u_spread;
uniform float u_distance;
uniform float u_distanceJitter;
uniform float u_start;
uniform float u_life;
uniform float u_stagger;
uniform int u_ease;
uniform float u_scaleStart;
uniform float u_scaleEnd;
uniform float u_scalePeak;
uniform float u_scaleJitter;
uniform float u_fadeIn;
uniform float u_fadeOut;
uniform float u_twinkle;
uniform float u_edgeFade;
uniform bool u_align;
uniform float u_velocityStretch;
uniform float u_hueJitter;
uniform float u_valueJitter;
uniform int u_cellCols;
uniform int u_cellRows;
uniform int u_cells;
uniform int u_cellMode;
uniform int u_mode;
uniform int u_seed;

const int EMIT_SHAPE_RECT = 0;
const int EMIT_SHAPE_RING = 1;
const int EMIT_SHAPE_CIRCLE = 2;
const int EASE_LINEAR = 0;
const int EASE_IN_QUAD = 1;
const int EASE_OUT_QUAD = 2;
const int EASE_IN_OUT_QUAD = 3;
const int EASE_IN_CUBIC = 4;
const int EASE_OUT_CUBIC = 5;
const int EASE_IN_OUT_CUBIC = 6;
const int EASE_IN_EXPO = 7;
const int EASE_OUT_EXPO = 8;
const int CELL_MODE_RANDOM = 0;
const int CELL_MODE_LIFE = 1;
const int CELL_MODE_INDEX = 2;
const int MODE_NORMAL = 0;
const int MODE_ADD = 1;
const int MODE_MAX = 2;

// 位置の進み方。式は、tween と keys の ease（SPEC 3.3）と同じ。
float emit_ease(float u) {
  float v = 1.0 - u;
  if (u_ease == EASE_IN_QUAD) return u * u;
  if (u_ease == EASE_OUT_QUAD) return 1.0 - v * v;
  if (u_ease == EASE_IN_OUT_QUAD) return u < 0.5 ? 2.0 * u * u : 1.0 - 2.0 * v * v;
  if (u_ease == EASE_IN_CUBIC) return u * u * u;
  if (u_ease == EASE_OUT_CUBIC) return 1.0 - v * v * v;
  if (u_ease == EASE_IN_OUT_CUBIC) return u < 0.5 ? 4.0 * u * u * u : 1.0 - 4.0 * v * v * v;
  if (u_ease == EASE_IN_EXPO) return u <= 0.0 ? 0.0 : exp2(10.0 * u - 10.0);
  if (u_ease == EASE_OUT_EXPO) return u >= 1.0 ? 1.0 : 1.0 - exp2(-10.0 * u);
  return u;
}

// 位置の進み方の時間微分（速度ストレッチ用）。
float emit_easeDeriv(float u) {
  float v = 1.0 - u;
  if (u_ease == EASE_IN_QUAD) return 2.0 * u;
  if (u_ease == EASE_OUT_QUAD) return 2.0 * v;
  if (u_ease == EASE_IN_OUT_QUAD) return u < 0.5 ? 4.0 * u : 4.0 * v;
  if (u_ease == EASE_IN_CUBIC) return 3.0 * u * u;
  if (u_ease == EASE_OUT_CUBIC) return 3.0 * v * v;
  if (u_ease == EASE_IN_OUT_CUBIC) return u < 0.5 ? 12.0 * u * u : 12.0 * v * v;
  if (u_ease == EASE_IN_EXPO) return u <= 0.0 ? 0.0 : 6.9314718 * exp2(10.0 * u - 10.0);
  if (u_ease == EASE_OUT_EXPO) return u >= 1.0 ? 0.0 : 6.9314718 * exp2(-10.0 * u);
  return 1.0;
}

// 粒 i の、k 番目の乱数（0 以上 1 未満）。
float emit_random(uint h, uint k) {
  return fx_hashToFloat(fx_hash(h + k * 0x9e3779b9u));
}

// 粒の番号 i（0〜63）を、0 以上 1 未満に、固まらないように散らす（base を底とする van der Corput 列）。
float emit_scatter(int i, int base) {
  float value = 0.0;
  float digit = 1.0 / float(base);
  for (int k = 0; k < 6; k++) {
    value += float(i % base) * digit;
    i /= base;
    digit /= float(base);
  }
  return value;
}

vec3 emit_rgbToHsv(vec3 c) {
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

vec3 emit_hsvToRgb(vec3 c) {
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + c.x * 6.0, 6.0);
  return c.z - c.z * c.y * clamp(min(k, 4.0 - k), 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv);
  vec2 origin = fx_unit(u_origin);
  vec2 middle = fx_unit(vec2(0.5));
  float life = u_loop ? u_life : min(u_life, 1.0 - u_start);
  if (life <= 0.0) return vec4(0.0);
  float window = u_stagger * (u_loop ? 1.0 : 1.0 - u_start - life);
  uint s = fx_hash(uint(u_seed));
  float turnShift = fx_hashToFloat(fx_hash(s + 0x68bc21ebu));
  float sideShift = fx_hashToFloat(fx_hash(s + 0x02e5be93u));
  float slot = 1.0 / float(u_count);
  float firstDelay = emit_random(fx_hash(s), 0u);
  vec4 result = vec4(0.0);
  for (int i = 0; i < 64; i++) {
    if (i >= u_count) break;
    uint h = fx_hash(uint(i) + s);
    float birth = u_start + window * (float(i) + emit_random(h, 0u) - firstDelay) * slot;
    float age = (u_loop ? fract(u_t - birth) : u_t - birth) / life;
    if (age < 0.0 || age >= 1.0) continue;
    float fade = min(u_fadeIn > 0.0 ? age / u_fadeIn : 1.0, u_fadeOut > 0.0 ? (1.0 - age) / u_fadeOut : 1.0);
    float twinkle = u_twinkle > 0.0 ? 1.0 - u_twinkle * 0.5 * (1.0 - cos(2.0 * FX_PI * (2.0 * age + emit_random(h, 6u)))) : 1.0;
    float opacity = min(fade, 1.0) * twinkle;
    float baseScale = mix(u_scaleStart, u_scaleEnd, age) + (u_scalePeak > 0.0 ? u_scalePeak * sin(FX_PI * age) : 0.0);
    float size = baseScale * (1.0 - u_scaleJitter * emit_random(h, 1u));
    if (opacity <= 0.0 || size <= 0.0) continue;
    float turn = fract(emit_scatter(i, 2) + turnShift + (emit_random(h, 2u) - 0.5) * slot);
    float side = fract(emit_scatter(i, 3) + sideShift + (emit_random(h, 3u) - 0.5) * slot);
    vec2 spawnOffset;
    vec2 start;
    if (u_hasMask) {
      vec2 maskUv = texelFetch(u_maskTable, ivec2(i, 0), 0).xy;
      start = fx_unit(maskUv);
      spawnOffset = start - origin;
    } else {
      if (u_emitShape == EMIT_SHAPE_RING) {
        float theta = side * 2.0 * FX_PI;
        spawnOffset = vec2(cos(theta), sin(theta)) * u_area * 0.5;
      } else if (u_emitShape == EMIT_SHAPE_CIRCLE) {
        float theta = side * 2.0 * FX_PI;
        float r = sqrt(emit_random(h, 4u));
        spawnOffset = vec2(cos(theta), sin(theta)) * r * u_area * 0.5;
      } else {
        spawnOffset = (vec2(side, emit_random(h, 4u)) - 0.5) * u_area;
      }
      start = origin + spawnOffset;
    }
    float radialBase = u_radial ? (dot(spawnOffset, spawnOffset) > 1e-12 ? degrees(atan(spawnOffset.y, spawnOffset.x)) : side * 360.0) : 0.0;
    float angle = radialBase + u_direction + u_spread * (turn - 0.5);
    float dist = u_distance * (1.0 - u_distanceJitter * emit_random(h, 5u));
    float travel = dist * emit_ease(age);
    vec2 local = p - (start + fx_rotate(vec2(1.0, 0.0), angle) * travel);
    if (u_align || u_velocityStretch > 0.0) local = fx_rotate(local, -angle);
    if (u_velocityStretch > 0.0) {
      float speed = (dist * emit_easeDeriv(age)) / max(life, 0.01);
      local.x /= 1.0 + clamp(speed * u_velocityStretch, 0.0, 7.0);
    }
    vec2 source = fx_unitToUv(local / size + middle);
    if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) continue;
    vec2 sampleUv = source;
    int totalCells = u_cells;
    if (totalCells > 1) {
      int cellIdx = 0;
      if (u_cellMode == CELL_MODE_LIFE) {
        cellIdx = clamp(int(floor(age * float(totalCells))), 0, totalCells - 1);
      } else if (u_cellMode == CELL_MODE_INDEX) {
        cellIdx = i % totalCells;
      } else {
        cellIdx = int(fx_hash(h + 0x5f3759dfu) % uint(totalCells));
      }
      int cx = cellIdx % u_cellCols;
      int cy = cellIdx / u_cellCols;
      vec2 grid = vec2(float(u_cellCols), float(u_cellRows));
      vec2 halfTexel = 0.5 / max(vec2(textureSize(u_in, 0)) / grid, vec2(1.0));
      vec2 inner = clamp(source, halfTexel, vec2(1.0) - halfTexel);
      sampleUv = (vec2(float(cx), float(cy)) + inner) / grid;
    }
    vec4 copy = texture(u_in, sampleUv) * fx_gradient(u_colorOverLife, age);
    if (u_hueJitter > 0.0 && copy.a > 0.0) {
      float hueShift = (emit_random(h, 7u) * 2.0 - 1.0) * (u_hueJitter / 360.0);
      vec3 hsv = emit_rgbToHsv(fx_straight(copy));
      hsv.x = fract(hsv.x + hueShift);
      copy.rgb = emit_hsvToRgb(hsv) * copy.a;
    }
    if (u_valueJitter > 0.0) copy.rgb *= 1.0 - u_valueJitter * emit_random(h, 8u);
    copy *= opacity;
    if (u_mode == MODE_ADD) result += copy;
    else if (u_mode == MODE_MAX) result = max(result, copy);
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

// 粒を、時間をずらして次々に出す（SPEC 8.4）。
// 状態を持たない。各フレームの絵は、t と、粒の番号と、seed だけから決まる（前のフレームに依存しない。SPEC 6 章）。
export default defineNode({
  type: "particle.emit",
  summary:
    "粒 1 つの絵を、時間をずらして次々に出す。粒ごとに、出る時刻、出る位置、飛ぶ向き、飛ぶ距離、大きさが違う。下から昇る光の粒や十字（回復、オーラ）、中心から飛び散る火花や破片（ヒット、砕ける）、沸き続ける泡（毒。ループ素材）、emitMask によるシルエットからの放出を 1 ノードで作る",
  inputs: {
    in: {
      doc: "粒 1 つの絵。キャンバスの中央（[0.5, 0.5]）に、小さく描く。この絵を、粒の位置へ動かして複製する。align を true にするなら、右向きに描く。image.flipbook をつなぐと、塊の一生の連番になる（cellMode は life。cellCols と cellRows は書かない）",
      sheet: { grid: ["cellCols", "cellRows"], mode: "cellMode" },
    },
    emitMask: {
      optional: true,
      doc: "放出マスク画像（任意）。つなぐと area / emitShape の代わりに、この画像の不透明な画素（キャラのシルエットやアウトライン等）から粒を放出する",
    },
  },
  params: {
    count: p.int({ default: 12, hardMin: 1, hardMax: MAX_EMIT, doc: "粒の数。loop: true の素材では、1 周の間に、この数の粒が 1 回ずつ出る" }),
    origin: p.vec2({ default: [0.5, 0.5], doc: "粒が出る範囲の中心（UV）" }),
    area: p.vec2({ default: [0, 0], doc: "粒が出る範囲の大きさ（[幅, 高さ]）。emitShape に応じて長方形・楕円の縁・楕円の内側から出る。[0, 0] なら 1 点から出る。足元から昇らせるなら [0.5, 0.05] のように横長にする" }),
    emitShape: p.enum({
      default: "rect",
      options: ["rect", "ring", "circle"],
      doc: "粒が出る範囲の形。rect は area の長方形、ring は area の楕円の縁（魔法陣や輪から出す）、circle は楕円の内側",
    }),
    radial: p.bool({
      default: false,
      doc: "外向きを基準に飛ばす（emitShape が ring か circle、または emitMask 接続時）。direction が 0 で外向き、180 で内向き、90 で接線方向になる",
    }),
    direction: p.number({ default: -90, unit: "deg", doc: "飛ぶ向き。0 が右、時計回りが正。上は −90、下は 90" }),
    spread: p.number({ default: 360, hardMin: 0, hardMax: 360, unit: "deg", doc: "向きの広がり。粒ごとに、direction を中心とするこの角度の範囲の、どこかへ飛ぶ（粒どうしが同じ向きに固まらないように散らす。等間隔にはならない）。360 で全方向（飛び散る）。20 前後で、ほぼ同じ向き（昇る、降る）。0 で全部同じ向き" }),
    distance: p.number({ default: 0.3, min: 0, max: 1, doc: "一生の間に飛ぶ距離。粒の位置は、どのフレームでも「出る位置 ＋ 向き × distance × ease(年齢)」で決まる（年齢は、出た時が 0、消える時が 1）。まっすぐ飛ぶ。動かすと、すでに出ている粒の位置も一緒に変わる（粒は状態を持たず、その時点のパラメータから計算し直すため。origin、direction なども同じ）" }),
    distanceJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "飛ぶ距離のばらつき。粒ごとに、距離を 1〜(1 − この値) 倍にする。速さがふぞろいになる" }),
    start: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "粒が出始める時刻（t の 0〜1）。最初の粒が、ちょうどこの時刻に出る。loop: false の素材では、これより前は何も出ない。途中の時刻に一斉に出すなら、start をその時刻に、stagger を 0 にする（砕ける瞬間に破片を飛ばす、稲妻が届いてから火花を出す）。loop: true の素材では、出る時刻の全体を、この時間だけ後ろへずらす",
    }),
    life: p.number({
      default: 0.5,
      hardMin: 0.01,
      hardMax: 1,
      animatable: false,
      doc: "粒 1 つが見えている長さ。全体の時間（t の 0〜1）に対する割合。0.5 なら、全体の半分の間、見えている。loop: false の素材では、start + life が 1 を超過分を縮める（どの粒も t = 1 までに消える。エラーにはならない）。1 にしておけば、start から最後まで見えている。loop: true の素材で 1 にすると、消えた瞬間に次が出る",
    }),
    stagger: p.number({
      default: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "出る時刻のずれ。0 で全部が同時に出る（start の時刻）。1 で、出せる時間の全体に、均等に散らす。中間の値は、出せる時間の、その割合までに出る。loop: false の素材では、出せる時間は start〜(1 − life)。最後の粒も t = 1 までに消える（最終フレームは空になる）。start 0、life 0.5 なら、stagger 1 で t = 0〜0.5、0.3 で t = 0〜0.15 の間に出る。loop: true の素材では、出せる時間は 1 周。1 で 1 周に散り、継ぎ目をまたいで続く。0.3 なら、1 周の 3 割の間に出て、残りは出ない",
    }),
    ease: p.enum({
      default: "linear",
      options: ["linear", "inQuad", "outQuad", "inOutQuad", "inCubic", "outCubic", "inOutCubic", "inExpo", "outExpo"],
      doc: "位置の進み方。linear は一定の速さ（泡、昇る粒）。outQuad、outCubic、outExpo は、勢いよく出て減速する（火花、破片）。inQuad、inCubic は、ゆっくり出て加速する",
    }),
    scaleStart: p.number({ default: 1, hardMin: 0, min: 0, max: 4, doc: "出るときの大きさ（in の絵に対する倍率）" }),
    scaleEnd: p.number({ default: 1, hardMin: 0, min: 0, max: 4, doc: "消えるときの大きさ。scaleStart から、一生をかけて一定の速さで変わる。0 にすると、縮んで消える" }),
    scalePeak: p.number({ default: 0, hardMin: 0, min: 0, max: 4, doc: "途中のふくらみ（in の絵に対する倍率）。粒の一生の中ほど（年齢 0.5）で最大になる山なりの大きさを、scaleStart〜scaleEnd に足す。scaleStart と scaleEnd を 0 にしてこれを上げると、ふくらんでしぼむ" }),
    scaleJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "大きさのばらつき。粒ごとに、大きさを 1〜(1 − この値) 倍にする" }),
    fadeIn: p.number({ default: 0.1, hardMin: 0, hardMax: 1, doc: "出るときに濃くなる長さ（透明から濃くなるまで。粒の一生に対する割合）。0 で、いきなり出る。0 でなければ、出た瞬間は透明なので、粒だけの絵は、出始めのフレーム（start の時刻）が空になる" }),
    fadeOut: p.number({ default: 0.3, hardMin: 0, hardMax: 1, doc: "消えるときに薄くなる長さ（薄くなり始めてから消えるまで。粒の一生に対する割合）。0 で、いきなり消える（泡がはじける）" }),
    twinkle: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "またたきの強さ。0 で変化なし。上げると、粒ごとに位相をずらして濃さが波打ち、きらめいて見える" }),
    edgeFade: p.number({ default: 0, hardMin: 0, hardMax: 0.5, doc: "端で薄く消す幅（短辺を 1.0 とする長さ）。0 で消さない。0.1 前後にすると、キャンバスの端へ届く前に粒が消えて、seed を変えても端で切れにくくなる" }),
    align: p.bool({ default: false, doc: "絵を飛ぶ向きに回す（in の絵の右向きが、進む向きになる）。火花の線、とがった破片に使う。false なら、絵の向きは変えない（十字、泡）" }),
    velocityStretch: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 8,
      min: 0,
      max: 3,
      doc: "速度による引き伸ばし。速く動く粒ほど進行方向へ細長く伸ばす（火花・飛沫に使う）",
    }),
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
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "max"],
      doc: "粒どうしの重ね方。normal は上書き（番号が後の粒が上）。add は加算（重なった部分が明るくなる）。max は明るいほうを採る（重なっても明るさが変わらない。白い図形の粒を、後で color.ramp で色付けするときに向く）",
    }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると、粒ごとの時刻、位置、向き、距離、大きさが変わる。同じ seed の particle.emit を 2 つ置くと、同じ番号の粒が同じ時刻に出るので、別の出方にしたいときは seed を変える" }),
  },
  example: { count: 10, origin: [0.5, 0.85], area: [0.5, 0.06], spread: 20, distance: 0.55, distanceJitter: 0.4, life: 0.5, scaleStart: 0.4, scaleJitter: 0.4, mode: "max", seed: 3 },
  gizmos: [{ kind: "point", param: "origin", label: "放出点" }],
  maskInput: "emitMask",
  render(ctx) {
    const p = ctx.params;
    const sheet = ctx.sheets.in ?? { columns: p.cellCols, rows: p.cellRows, cells: p.cellCols * p.cellRows };
    const mask = ctx.maskPoints;
    const hasMask = mask !== null && mask.length > 0;
    const maskData = new Float32Array(MAX_EMIT * 4);
    if (hasMask) {
      const seedHash = hash(p.seed);
      for (let i = 0; i < MAX_EMIT; i++) {
        const h = hash(i + seedHash);
        const pt = mask[hash(h + 0x3c6ef372) % mask.length]!;
        maskData[i * 4] = pt[0];
        maskData[i * 4 + 1] = pt[1];
      }
    }
    return ctx.pass(
      EMIT_SHADER,
      {
        u_hasMask: hasMask,
        u_count: p.count,
        u_origin: p.origin,
        u_area: p.area,
        u_emitShape: p.emitShape,
        u_radial: p.radial,
        u_direction: p.direction,
        u_spread: p.spread,
        u_distance: p.distance,
        u_distanceJitter: p.distanceJitter,
        u_start: p.start,
        u_life: p.life,
        u_stagger: p.stagger,
        u_ease: p.ease,
        u_scaleStart: p.scaleStart,
        u_scaleEnd: p.scaleEnd,
        u_scalePeak: p.scalePeak,
        u_scaleJitter: p.scaleJitter,
        u_fadeIn: p.fadeIn,
        u_fadeOut: p.fadeOut,
        u_twinkle: p.twinkle,
        u_edgeFade: p.edgeFade,
        u_align: p.align,
        u_velocityStretch: p.velocityStretch,
        u_hueJitter: p.hueJitter,
        u_valueJitter: p.valueJitter,
        u_cellCols: sheet.columns,
        u_cellRows: sheet.rows,
        u_cells: sheet.cells,
        u_cellMode: p.cellMode,
        u_mode: p.mode,
        u_seed: p.seed,
      },
      {
        u_in: ctx.inputs.in,
        u_colorOverLife: ctx.gradient(p.colorOverLife),
        u_maskTable: ctx.data(maskData, MAX_EMIT, 1),
      },
    );
  },
});
