import { defineNode, p } from "../define";

// 粒を、時間をずらして次々に出す（SPEC 8.4）。
// 状態を持たない。各フレームの絵は、t と、粒の番号と、seed だけから決まる（前のフレームに依存しない。SPEC 6 章）。
// 粒ごとの乱数は、seed と番号の整数ハッシュ。重力、抵抗、乱流はない（状態を持つパーティクルは Phase 3）。
export default defineNode({
  type: "particle.emit",
  summary:
    "粒 1 つの絵を、時間をずらして次々に出す。粒ごとに、出る時刻、出る位置、飛ぶ向き、飛ぶ距離、大きさが違う。下から昇る光の粒や十字（回復、オーラ）、中心から飛び散る火花や破片（ヒット、砕ける）、沸き続ける泡（毒。ループ素材）を、1 ノードで作る。途中の時刻から出すこともできる（start。砕ける瞬間の破片、着弾してからの火花）。同じ式のノードを何個も並べる代わりに使う",
  inputs: {
    in: { doc: "粒 1 つの絵。キャンバスの中央（[0.5, 0.5]）に、小さく描く。この絵を、粒の位置へ動かして複製する。align を true にするなら、右向きに描く" },
  },
  params: {
    count: p.int({ default: 12, hardMin: 1, hardMax: 64, doc: "粒の数。loop: true の素材では、1 周の間に、この数の粒が 1 回ずつ出る" }),
    origin: p.vec2({ default: [0.5, 0.5], doc: "粒が出る範囲の中心（UV）" }),
    area: p.vec2({ default: [0, 0], doc: "粒が出る範囲の大きさ（[幅, 高さ]）。origin を中心とする長方形の中の、粒ごとに違う位置から出る（横は、粒どうしが固まらないように散らす）。[0, 0] なら 1 点から出る。足元から昇らせるなら [0.5, 0.05] のように横長にする" }),
    direction: p.number({ default: -90, unit: "deg", doc: "飛ぶ向き。0 が右、時計回りが正。上は −90、下は 90" }),
    spread: p.number({ default: 360, hardMin: 0, hardMax: 360, unit: "deg", doc: "向きの広がり。粒ごとに、direction を中心とするこの角度の範囲の、どこかへ飛ぶ（粒どうしが同じ向きに固まらないように散らす。等間隔にはならない）。360 で全方向（飛び散る）。20 前後で、ほぼ同じ向き（昇る、降る）。0 で全部同じ向き" }),
    distance: p.number({ default: 0.3, min: 0, max: 1, doc: "一生の間に飛ぶ距離。粒の位置は、どのフレームでも「出る位置 ＋ 向き × distance × ease(年齢)」で決まる（年齢は、出た時が 0、消える時が 1）。まっすぐ飛ぶ。動かすと、すでに出ている粒の位置も一緒に変わる（粒は状態を持たず、その時点のパラメータから計算し直すため。origin、direction なども同じ）" }),
    distanceJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "飛ぶ距離のばらつき。粒ごとに、距離を 1〜(1 − この値) 倍にする。速さがふぞろいになる" }),
    start: p.number({
      default: 0,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "粒が出始める時刻（t の 0〜1）。最初の粒が、ちょうどこの時刻に出る。loop: false の素材では、これより前は何も出ない。途中の時刻に一斉に出すなら、start をその時刻に、stagger を 0 にする（砕ける瞬間に破片を飛ばす、稲妻が届いてから火花を出す）。loop: true の素材では、出る時刻の全体を、この分だけ後ろへずらす",
    }),
    life: p.number({
      default: 0.5,
      hardMin: 0.01,
      hardMax: 1,
      animatable: false,
      doc: "粒 1 つが見えている長さ。全体の時間（t の 0〜1）に対する割合。0.5 なら、全体の半分の間、見えている。loop: false の素材では、start + life が 1 を超える分を縮める（どの粒も t = 1 までに消える。エラーにはならない）。1 にしておけば、start から最後まで見えている。loop: true の素材で 1 にすると、消えた瞬間に次が出る",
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
    scaleJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "大きさのばらつき。粒ごとに、大きさを 1〜(1 − この値) 倍にする" }),
    fadeIn: p.number({ default: 0.1, hardMin: 0, hardMax: 1, doc: "出るときに濃くなる長さ（透明から濃くなるまで。粒の一生に対する割合）。0 で、いきなり出る。0 でなければ、出た瞬間は透明なので、粒だけの絵は、出始めのフレーム（start の時刻）が空になる" }),
    fadeOut: p.number({ default: 0.3, hardMin: 0, hardMax: 1, doc: "消えるときに薄くなる長さ（薄くなり始めてから消えるまで。粒の一生に対する割合）。0 で、いきなり消える（泡がはじける）" }),
    align: p.bool({ default: false, doc: "絵を飛ぶ向きに回す（in の絵の右向きが、進む向きになる）。火花の線、とがった破片に使う。false なら、絵の向きは変えない（十字、泡）" }),
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "max"],
      doc: "粒どうしの重ね方。normal は上書き（番号が後の粒が上）。add は加算（重なった所が明るくなる）。max は明るいほうを採る（重なっても明るさが変わらない。白い図形の粒を、後で color.ramp で色付けするときに向く）",
    }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると、粒ごとの時刻、位置、向き、距離、大きさが変わる。同じ seed の particle.emit を 2 つ置くと、同じ番号の粒が同じ時刻に出るので、別の出方にしたいときは seed を変える" }),
  },
  example: { count: 10, origin: [0.5, 0.85], area: [0.5, 0.06], spread: 20, distance: 0.55, distanceJitter: 0.4, life: 0.5, scaleStart: 0.4, scaleJitter: 0.4, mode: "max", seed: 3 },
  fragment: /* glsl */ `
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

// 粒 i の、k 番目の乱数（0 以上 1 未満）。
float emit_random(uint h, uint k) {
  return fx_hashToFloat(fx_hash(h + k * 0x9e3779b9u));
}

// 粒の番号 i（0〜63）を、0 以上 1 未満に、固まらないように散らす（base を底とする van der Corput 列）。
// 番号が続く粒どうしは、離れた値になる。向きと、出る位置の横を決めるのに使う。
// 乱数だけで決めると、粒が 10 個前後のときに、同じ向きや同じ場所に固まることが多い。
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

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv);
  vec2 origin = fx_unit(u_origin);
  vec2 middle = fx_unit(vec2(0.5));
  // 粒 1 つが見えている長さ。ループでなければ、start に出た粒も t = 1 までに寿命を終えるように縮める。
  float life = u_loop ? u_life : min(u_life, 1.0 - u_start);
  if (life <= 0.0) return vec4(0.0);
  // 出る時刻を散らす幅。ループなら 1 周。ループでなければ、最後の粒も t = 1 までに寿命を終える幅。
  float window = u_stagger * (u_loop ? 1.0 : 1.0 - u_start - life);
  // 向きと、出る位置の横の、seed ごとのずれ。
  uint s = fx_hash(uint(u_seed));
  float turnShift = fx_hashToFloat(fx_hash(s + 0x68bc21ebu));
  float sideShift = fx_hashToFloat(fx_hash(s + 0x02e5be93u));
  float slot = 1.0 / float(u_count);
  // 粒 0 の、出る時刻の乱数。全部の粒から引いて、最初の粒が start ちょうどに出るようにする。
  float firstDelay = emit_random(fx_hash(s), 0u);
  vec4 result = vec4(0.0);
  for (int i = 0; i < 64; i++) {
    if (i >= u_count) break;
    uint h = fx_hash(uint(i) + s);
    // 出る時刻。幅を count 個に区切り、粒 i は、i 番目の区切りのあたりで出る。start 以上、start + window 未満。
    float birth = u_start + window * (float(i) + emit_random(h, 0u) - firstDelay) * slot;
    // 年齢。0 で出て、1 で消える。ループなら、継ぎ目をまたいで続く。
    float age = (u_loop ? fract(u_t - birth) : u_t - birth) / life;
    if (age < 0.0 || age >= 1.0) continue;
    float fade = min(u_fadeIn > 0.0 ? age / u_fadeIn : 1.0, u_fadeOut > 0.0 ? (1.0 - age) / u_fadeOut : 1.0);
    float size = mix(u_scaleStart, u_scaleEnd, age) * (1.0 - u_scaleJitter * emit_random(h, 1u));
    if (fade <= 0.0 || size <= 0.0) continue;
    // 向きと、出る位置の横は、一様な列に、seed ごとのずれと、粒ごとの小さな乱数（区切り 1 つ分）を足して決める。
    float turn = fract(emit_scatter(i, 2) + turnShift + (emit_random(h, 2u) - 0.5) * slot);
    float side = fract(emit_scatter(i, 3) + sideShift + (emit_random(h, 3u) - 0.5) * slot);
    float angle = u_direction + u_spread * (turn - 0.5);
    vec2 start = origin + (vec2(side, emit_random(h, 4u)) - 0.5) * u_area;
    float travel = u_distance * (1.0 - u_distanceJitter * emit_random(h, 5u)) * emit_ease(age);
    // 出力の位置を、粒 i の位置、向き、大きさの分だけ戻して、元の絵（キャンバスの中央に描いてある）を読む。
    vec2 local = p - (start + fx_rotate(vec2(1.0, 0.0), angle) * travel);
    if (u_align) local = fx_rotate(local, -angle);
    vec2 source = fx_unitToUv(local / size + middle);
    if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) continue;
    vec4 copy = texture(u_in, source) * min(fade, 1.0);
    if (u_mode == MODE_ADD) result += copy;
    else if (u_mode == MODE_MAX) result = max(result, copy);
    else result = copy + result * (1.0 - clamp(copy.a, 0.0, 1.0));
  }
  return result;
}
`,
});
