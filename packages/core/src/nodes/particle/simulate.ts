import { defineNode, p } from "../define";
import type { Vec2 } from "../../graph/types";
import { EMPTY_STATE, advance, sprites, type DrawSettings, type SimState } from "./physics";

// 粒を出して、重力、抵抗、乱流で動かす（SPEC 8.5）。
// 状態を持つ（SPEC 14.2）。粒の位置と速さを、フレームをまたいで持つ。フレーム 0 から順に計算する。
// 位置の計算は JavaScript（physics.ts）。ここでは、その結果を数値の表にして、シェーダーで粒の絵を重ねる。

/** 粒の数の上限。シェーダーのループの回数と、数値の表の幅。 */
const MAX_PARTICLES = 256;

// 数値の表の 1 行目は [x, y, 大きさ, 不透明度]、2 行目は [cos, sin, 0, 0]（絵の向き）。列が粒。
const DRAW = /* glsl */ `
uniform sampler2D u_src;
uniform sampler2D u_particles;
uniform int u_alive;
uniform int u_mode;

vec4 node(vec2 uv) {
  vec2 p = fx_unit(uv);
  vec2 middle = fx_unit(vec2(0.5));
  vec4 result = vec4(0.0);
  for (int i = 0; i < ${MAX_PARTICLES}; i++) {
    if (i >= u_alive) break;
    vec4 place = texelFetch(u_particles, ivec2(i, 0), 0);
    vec4 turn = texelFetch(u_particles, ivec2(i, 1), 0);
    // 出力の位置を、粒 i の位置、向き、大きさの分だけ戻して、元の絵（キャンバスの中央に描いてある）を読む。
    vec2 local = p - place.xy;
    local = vec2(turn.x * local.x + turn.y * local.y, -turn.y * local.x + turn.x * local.y);
    vec2 source = fx_unitToUv(local / place.z + middle);
    if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) continue;
    vec4 copy = texture(u_src, source) * place.w;
    if (u_mode == 1) result += copy;
    else if (u_mode == 2) result = max(result, copy);
    else result = copy + result * (1.0 - clamp(copy.a, 0.0, 1.0));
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
function drawSettings(params: DrawSettings): DrawSettings {
  return {
    scaleStart: params.scaleStart,
    scaleEnd: params.scaleEnd,
    scaleJitter: params.scaleJitter,
    fadeIn: params.fadeIn,
    fadeOut: params.fadeOut,
    align: params.align,
    angleJitter: params.angleJitter,
    spin: params.spin,
    seed: params.seed,
  };
}

export default defineNode({
  type: "particle.simulate",
  summary:
    "粒 1 つの絵を次々に出して、重力、抵抗、乱流で動かす。放物線を描いて落ちる火花や破片、風に流されてゆらぐ煙や火の粉、動く物の後ろに残る粒（origin を動かす）を作る。粒の位置と速さを、フレームをまたいで持つ（前のフレームに依存する。フレーム 0 から順に計算する）。まっすぐ飛ぶだけなら、particle.emit のほうが軽く、位置を式で決められる",
  inputs: {
    in: { doc: "粒 1 つの絵。キャンバスの中央（[0.5, 0.5]）に、小さく描く。この絵を、粒の位置へ動かして複製する。align を true にするなら、右向きに描く" },
  },
  params: {
    count: p.int({ default: 24, hardMin: 1, hardMax: MAX_PARTICLES, doc: "粒の数。loop: true の素材では、1 周の間に、この数の粒が 1 回ずつ出る" }),
    origin: p.vec2({
      default: [0.5, 0.5],
      doc: "粒が出る範囲の中心（UV）。動かすと、粒は、出た時に中心があった所から出て、そこから自分で動く（すでに出ている粒は、一緒には動かない）。動く物の後ろに、粒が残る",
    }),
    area: p.vec2({ default: [0, 0], doc: "粒が出る範囲の大きさ（[幅, 高さ]）。origin を中心とする長方形の中の、粒ごとに違う位置から出る。[0, 0] なら 1 点から出る" }),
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
    scaleStart: p.number({ default: 1, hardMin: 0, min: 0, max: 4, doc: "出るときの大きさ（in の絵に対する倍率）" }),
    scaleEnd: p.number({ default: 1, hardMin: 0, min: 0, max: 4, doc: "消えるときの大きさ。scaleStart から、一生をかけて一定の速さで変わる。0 にすると、縮んで消える。大きくすると、広がりながら消える（煙）" }),
    scaleJitter: p.number({ default: 0, hardMin: 0, hardMax: 1, doc: "大きさのばらつき。粒ごとに、大きさを 1〜(1 − この値) 倍にする" }),
    fadeIn: p.number({ default: 0.1, hardMin: 0, hardMax: 1, doc: "出るときに濃くなる長さ（粒の一生に対する割合）。0 で、いきなり出る" }),
    fadeOut: p.number({ default: 0.3, hardMin: 0, hardMax: 1, doc: "消えるときに薄くなる長さ（粒の一生に対する割合）。0 で、いきなり消える" }),
    align: p.bool({ default: false, doc: "絵を進む向きに回す（in の絵の右向きが、進む向きになる）。重力で曲がると、絵の向きも曲がる。火花の線、とがった破片に使う" }),
    angleJitter: p.number({ default: 0, hardMin: 0, hardMax: 360, unit: "deg", doc: "絵の向きのばらつき。粒ごとに、この角度の範囲で、絵を回して出す。360 で、ばらばらの向き（岩の破片、葉）" }),
    spin: p.number({ default: 0, unit: "deg", doc: "回る速さ。t が 0 から 1 へ進む間に回る角度。粒ごとに、−spin〜spin の間でばらつく（右回りと左回りが混ざる）。0 で回らない" }),
    mode: p.enum({
      default: "normal",
      options: ["normal", "add", "max"],
      doc: "粒どうしの重ね方。normal は上書き（番号が後の粒が上）。add は加算（重なった所が明るくなる）。max は明るいほうを採る（重なっても明るさが変わらない。白い図形の粒を、後で color.ramp で色付けするときに向く）",
    }),
    seed: p.int({ default: 0, doc: "乱数の種。変えると、粒ごとの時刻、位置、向き、速さ、大きさと、乱流の模様が変わる" }),
  },
  example: { count: 32, origin: [0.5, 0.7], spread: 50, speed: 1.4, speedJitter: 0.5, life: 0.6, stagger: 0.3, gravity: [0, 3], drag: 1, scaleEnd: 0.3, align: true, mode: "max", seed: 5 },
  stateful: true,
  state: (): SimState => EMPTY_STATE,
  // 状態（粒の位置と速さ）を進める。WebGL を使わないので、絵を描かずに、粒の位置だけを求めるとき（補助線。SPEC 14.4）にも使う。
  advance(state, step) {
    const params = step.params;
    return advance(
      state,
      {
        count: params.count,
        origin: toUnit(params.origin, step.size),
        area: params.area,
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
        seed: params.seed,
        loop: step.loop,
      },
      { t: step.t, dt: step.dt },
    );
  },
  guides(state, step) {
    const [width, height] = step.size;
    const short = Math.min(width, height);
    return sprites(state, drawSettings(step.params)).map((sprite) => ({
      // ループ素材では、粒は 1 周ごとに出直す。出た時刻の、周の中での位置で見分ける。
      key: `${sprite.index}@${(step.loop ? sprite.born - Math.floor(sprite.born) : sprite.born).toFixed(6)}`,
      x: (sprite.x * short) / width,
      y: (sprite.y * short) / height,
      heading: sprite.heading,
      angle: sprite.angle,
      size: sprite.size,
      opacity: sprite.opacity,
    }));
  },
  render(ctx) {
    // ctx.state は、advance で進めた後の、このフレームの状態。
    const drawn = sprites(ctx.state, drawSettings(ctx.params));
    const table = new Float32Array(MAX_PARTICLES * 2 * 4);
    drawn.forEach((sprite, i) => {
      const radians = (sprite.angle * Math.PI) / 180;
      table.set([sprite.x, sprite.y, sprite.size, sprite.opacity], i * 4);
      table.set([Math.cos(radians), Math.sin(radians), 0, 0], (MAX_PARTICLES + i) * 4);
    });
    return ctx.pass(DRAW, { u_alive: drawn.length, u_mode: ctx.params.mode }, { u_src: ctx.inputs.in, u_particles: ctx.data(table, MAX_PARTICLES, 2) });
  },
});
