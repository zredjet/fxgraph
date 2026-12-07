// 粒の計算（SPEC 8.5）。particle.simulate が使う。ブラウザ不要。

import { describe, expect, it } from "vitest";
import { EMPTY_STATE, advance, childSprites, gradientNoise, hash, plexusLinks, ribbons, sampleCollider, sampleForceField, sprites, type SimSettings, type SimState } from "../src/nodes/particle/physics";

const base: SimSettings = {
  count: 1,
  origin: [0.5, 0.5],
  area: [0, 0],
  direction: 0,
  spread: 0,
  speed: 0,
  speedJitter: 0,
  start: 0,
  life: 1,
  lifeJitter: 0,
  stagger: 0,
  gravity: [0, 0],
  drag: 0,
  turbulence: 0,
  turbulenceScale: 3,
  seed: 1,
  loop: false,
};

/** フレーム 0 から frame まで、順に進める。frames は全体のフレーム数。 */
function run(settings: SimSettings, frames: number, frame: number, laps = 0): SimState {
  const dt = settings.loop ? 1 / frames : 1 / (frames - 1);
  let state = EMPTY_STATE;
  for (let lap = 0; lap <= laps; lap++) {
    const last = lap === laps ? frame : frames - 1;
    for (let f = 0; f <= last; f++) state = advance(state, settings, { t: f * dt, dt });
  }
  return state;
}

function freeze(state: SimState): SimState {
  for (const particle of state.particles) Object.freeze(particle);
  for (const child of state.children) Object.freeze(child);
  Object.freeze(state.particles);
  Object.freeze(state.children);
  return Object.freeze(state);
}

describe("乱数", () => {
  it("整数ハッシュは、32 ビットの符号なし整数を返す。同じ入力なら同じ値", () => {
    for (const x of [0, 1, 2, 0x7fffffff, 0xffffffff, -1]) {
      const h = hash(x);
      expect(Number.isInteger(h) && h >= 0 && h <= 0xffffffff, String(x)).toBe(true);
      expect(hash(x)).toBe(h);
    }
    expect(hash(1)).not.toBe(hash(2));
  });

  it("勾配ノイズは、格子点で 0。z は、周期で繰り返す", () => {
    expect(gradientNoise(3, 5, 2, 7, 0)).toBe(0);
    const a = gradientNoise(0.3, 1.7, 0.4, 7, 2);
    expect(Math.abs(a)).toBeGreaterThan(0);
    expect(gradientNoise(0.3, 1.7, 2.4, 7, 2)).toBeCloseTo(a, 12);
    expect(gradientNoise(0.3, 1.7, 2.4, 7, 0)).not.toBeCloseTo(a, 3);
  });
});

describe("粒を動かす", () => {
  it("重力: 止まっている粒は、t が進む間に、重力 × t² ÷ 2 だけ落ちる", () => {
    const state = run({ ...base, gravity: [0, 2] }, 21, 10);
    expect(state.time).toBeCloseTo(0.5, 12);
    expect(state.particles).toHaveLength(1);
    expect(state.particles[0]!.x).toBeCloseTo(0.5, 12);
    expect(state.particles[0]!.y - 0.5).toBeCloseTo(0.25, 9);
  });

  it("抵抗: 速さが、指数的に落ちる", () => {
    const state = run({ ...base, speed: 1, drag: 3 }, 31, 10);
    const particle = state.particles[0]!;
    // t = 1/3 で、速さは e^-1 倍。進んだ距離は (1 − e^-1) ÷ 3。
    expect(particle.vx).toBeCloseTo(Math.exp(-1), 9);
    expect(particle.x - 0.5).toBeCloseTo((1 - Math.exp(-1)) / 3, 9);
    expect(particle.heading).toBeCloseTo(0, 9);
  });

  it("向き: 0 が右、時計回りが正。−90 は上（y が減る）", () => {
    const up = run({ ...base, speed: 1, direction: -90 }, 11, 5).particles[0]!;
    expect(up.y).toBeCloseTo(0, 9);
    expect(up.x).toBeCloseTo(0.5, 9);
  });

  it("乱流: 粒が、まっすぐな道筋から外れる。同じ設定なら、同じ道筋", () => {
    const settings = { ...base, count: 8, speed: 0.5, spread: 360, turbulence: 0.3 };
    const straight = run({ ...settings, turbulence: 0 }, 21, 12);
    const swayed = run(settings, 21, 12);
    const offsets = swayed.particles.map((particle, i) => Math.hypot(particle.x - straight.particles[i]!.x, particle.y - straight.particles[i]!.y));
    expect(Math.max(...offsets)).toBeGreaterThan(0.02);
    expect(run(settings, 21, 12)).toEqual(swayed);
  });

  it("状態を書き換えない。同じ状態から進めれば、同じ結果になる（同じフレームを描き直せる）", () => {
    const settings = { ...base, count: 12, speed: 0.6, spread: 360, stagger: 1, life: 0.4, gravity: [0, 1] as const, turbulence: 0.2 };
    const before = freeze(run(settings, 16, 6));
    const clock = { t: 7 / 15, dt: 1 / 15 };
    const first = advance(before, settings, clock);
    expect(advance(before, settings, clock)).toEqual(first);
    expect(first).not.toBe(before);
  });
});

describe("粒を出す", () => {
  it("ループでない素材: 最初の粒は start ちょうどに出て、どの粒も t = 1 までに消える", () => {
    const settings = { ...base, count: 20, speed: 0.5, spread: 360, start: 0.25, life: 0.5, lifeJitter: 0.3, stagger: 1, seed: 4 };
    const frames = 21;
    expect(run(settings, frames, 4).particles).toHaveLength(0);
    const atStart = run(settings, frames, 5);
    expect(atStart.particles.map((particle) => particle.index)).toEqual([0]);
    expect(atStart.particles[0]!.born).toBeCloseTo(0.25, 12);
    expect(run(settings, frames, 12).particles.length).toBeGreaterThan(5);
    expect(run(settings, frames, 20).particles).toHaveLength(0);
  });

  it("start + life が 1 を超えたら、見えている長さを縮める", () => {
    const settings = { ...base, count: 6, start: 0.6, life: 1, stagger: 0 };
    const state = run(settings, 11, 6);
    expect(state.particles).toHaveLength(6);
    for (const particle of state.particles) expect(particle.life).toBeCloseTo(0.4, 12);
    expect(run(settings, 11, 10).particles).toHaveLength(0);
  });

  it("ループ素材: 1 周ぶん空回しすれば、次の周と同じ絵になる（継ぎ目がつながる）", () => {
    const settings = { ...base, count: 24, speed: 0.5, spread: 60, direction: -90, life: 0.8, lifeJitter: 0.3, stagger: 1, gravity: [0, -0.2] as const, drag: 1, turbulence: 0.2, loop: true, seed: 9 };
    const draw = { scaleStart: 1, scaleEnd: 2, scaleJitter: 0.3, fadeIn: 0.1, fadeOut: 0.5, align: false, angleJitter: 360, spin: 90, seed: 9 };
    const frames = 12;
    for (const frame of [0, 5, 11]) {
      const second = sprites(run(settings, frames, frame, 1), draw);
      const third = sprites(run(settings, frames, frame, 2), draw);
      expect(second.length).toBeGreaterThan(10);
      expect(third).toHaveLength(second.length);
      second.forEach((sprite, i) => {
        for (const key of ["x", "y", "size", "opacity"] as const) expect(third[i]![key], `${frame}/${i}/${key}`).toBeCloseTo(sprite[key], 6);
        // 向きは、回った分（1 周ぶんの時間 × spin）を除いて同じ。
        expect(Math.cos(((third[i]!.angle - sprite.angle) * Math.PI) / 180)).toBeCloseTo(1, 6);
      });
    }
  });

  it("動く origin: フレームの間に出た粒は、その時刻に中心があった位置から出る", () => {
    // life が 0.5 なら、粒は t = 0〜0.5 の間に出る。
    const settings = { ...base, count: 40, life: 0.5, stagger: 1, seed: 2 };
    const dt = 1 / 4;
    let state = advance(EMPTY_STATE, { ...settings, origin: [0, 0.5] }, { t: 0, dt });
    state = advance(state, { ...settings, origin: [1, 0.5] }, { t: dt, dt });
    // 止まっている粒が、0〜1 の間に、出た順に並ぶ。
    const xs = state.particles.map((particle) => particle.x);
    expect(xs.length).toBeGreaterThan(5);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(1);
    expect(new Set(xs).size).toBe(xs.length);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("細かく区切って進めても、出る粒と、出る時刻は同じ", () => {
    const settings = { ...base, count: 16, speed: 0.4, spread: 360, life: 0.5, stagger: 1, seed: 6 };
    const whole = run(settings, 11, 6);
    let sliced = EMPTY_STATE;
    const dt = 1 / 40;
    for (let k = 0; k <= 24; k++) sliced = advance(sliced, settings, { t: k * dt, dt });
    expect(sliced.time).toBeCloseTo(whole.time!, 12);
    expect(sliced.particles.map((particle) => [particle.index, particle.born])).toEqual(whole.particles.map((particle) => [particle.index, particle.born]));
    sliced.particles.forEach((particle, i) => {
      expect(particle.x).toBeCloseTo(whole.particles[i]!.x, 9);
      expect(particle.y).toBeCloseTo(whole.particles[i]!.y, 9);
    });
  });
});

describe("粒を描く", () => {
  it("年齢で、大きさと不透明度が変わる。見えない粒は含まない", () => {
    const settings = { ...base, count: 1, life: 1 };
    const draw = { scaleStart: 1, scaleEnd: 3, scaleJitter: 0, fadeIn: 0.2, fadeOut: 0.5, align: false, angleJitter: 0, spin: 0, seed: 1 };
    // 出た瞬間は透明なので、描かない。
    expect(sprites(run(settings, 11, 0), draw)).toEqual([]);
    const young = sprites(run(settings, 11, 1), draw)[0]!;
    expect(young.opacity).toBeCloseTo(0.5, 9);
    expect(young.size).toBeCloseTo(1.2, 9);
    const old = sprites(run(settings, 11, 8), draw)[0]!;
    expect(old.opacity).toBeCloseTo(0.4, 9);
    expect(old.size).toBeCloseTo(2.6, 9);
  });

  it("align: 絵の向きが、進む向きになる。重力で曲がれば、向きも曲がる", () => {
    const settings = { ...base, speed: 1, direction: -90, gravity: [0, 4] as const };
    const draw = { scaleStart: 1, scaleEnd: 1, scaleJitter: 0, fadeIn: 0, fadeOut: 0, align: true, angleJitter: 0, spin: 0, seed: 1 };
    expect(sprites(run(settings, 21, 2), draw)[0]!.angle).toBeCloseTo(-90, 6);
    // t = 0.25 で頂点。その後は、下（90）を向く。
    expect(sprites(run(settings, 21, 10), draw)[0]!.angle).toBeCloseTo(90, 6);
  });

  it("scalePeak: 一生の中ほどで膨らみ、両端へしぼむ。0 なら線形と同じ", () => {
    const settings = { ...base, count: 1, life: 1 };
    const draw = { scaleStart: 0, scaleEnd: 0, scalePeak: 1.5, scaleJitter: 0, fadeIn: 0, fadeOut: 0, align: false, angleJitter: 0, spin: 0, seed: 1 };
    // age = 0 は大きさ 0 で描かない。
    expect(sprites(run(settings, 11, 0), draw)).toEqual([]);
    // age = 0.5 で最大（1.5）。
    const peak = sprites(run(settings, 11, 5), draw)[0]!;
    expect(peak.size).toBeCloseTo(1.5, 9);
    // age = 0.2 と 0.8 で対称。
    const early = sprites(run(settings, 11, 2), draw)[0]!;
    const late = sprites(run(settings, 11, 8), draw)[0]!;
    expect(early.size).toBeCloseTo(late.size, 9);
    expect(early.size).toBeLessThan(peak.size);
  });

  it("twinkle: 粒ごとに位相をずらして濃さが波打つ。0 なら変わらない", () => {
    const settings = { ...base, count: 6, life: 1, stagger: 0, seed: 3 };
    const plain = { scaleStart: 1, scaleEnd: 1, scaleJitter: 0, fadeIn: 0, fadeOut: 0, align: false, angleJitter: 0, spin: 0, seed: 3 };
    const twinkled = { ...plain, twinkle: 0.8 };
    const state = run(settings, 21, 7);
    const plainSprites = sprites(state, plain);
    const twinkledSprites = sprites(state, twinkled);
    expect(plainSprites.every((s) => s.opacity === 1)).toBe(true);
    // 位相が違うので、同じフレームでも粒によって濃さが異なる。最小でも 1 − twinkle 以上。
    const opacities = twinkledSprites.map((s) => s.opacity);
    expect(Math.min(...opacities)).toBeGreaterThanOrEqual(0.2 - 1e-9);
    expect(Math.max(...opacities) - Math.min(...opacities)).toBeGreaterThan(0.2);
  });

  it("hueJitter と valueJitter: 粒ごとに色相のずれと明度が決まり、0 なら変化なし", () => {
    const settings = { ...base, count: 8, life: 1, stagger: 0, seed: 4 };
    const plain = { scaleStart: 1, scaleEnd: 1, scaleJitter: 0, fadeIn: 0, fadeOut: 0, align: false, angleJitter: 0, spin: 0, seed: 4 };
    const state = run(settings, 11, 5);
    for (const s of sprites(state, plain)) {
      expect(s.hueShift).toBe(0);
      expect(s.brightness).toBe(1);
    }
    const varied = sprites(state, { ...plain, hueJitter: 60, valueJitter: 0.5 });
    const hues = varied.map((s) => s.hueShift);
    const brights = varied.map((s) => s.brightness);
    expect(Math.max(...hues.map(Math.abs))).toBeLessThanOrEqual(60 / 360 + 1e-12);
    expect(Math.max(...hues) - Math.min(...hues)).toBeGreaterThan(0.05);
    expect(Math.min(...brights)).toBeGreaterThanOrEqual(0.5 - 1e-12);
    expect(Math.max(...brights)).toBeLessThanOrEqual(1);
    expect(Math.max(...brights) - Math.min(...brights)).toBeGreaterThan(0.1);
  });

  it("cellCols / cellRows / cellMode: random・life・index のセル番号が決定的に割り当てられ、1×1 なら常に 0（Wave 10）", () => {
    const settings = { ...base, count: 8, life: 1, stagger: 0, seed: 5 };
    const plain = { scaleStart: 1, scaleEnd: 1, scaleJitter: 0, fadeIn: 0, fadeOut: 0, align: false, angleJitter: 0, spin: 0, seed: 5 };
    const mid = run(settings, 11, 5);
    // 既定（1×1）は常にセル 0。
    expect(sprites(mid, plain).every((s) => s.cell === 0)).toBe(true);

    // index: 粒番号 % 4 で順番に並ぶ。
    const byIndex = sprites(mid, { ...plain, cellCols: 2, cellRows: 2, cellMode: "index" });
    expect(byIndex.map((s) => s.cell)).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);

    // life: 寿命の進行度に応じて 0 → 1 → 2 → 3 と進む。
    const lifeDraw = { ...plain, cellCols: 2, cellRows: 2, cellMode: "life" as const };
    expect(sprites(run({ ...settings, count: 1 }, 11, 1), lifeDraw)[0]!.cell).toBe(0);
    expect(sprites(run({ ...settings, count: 1 }, 11, 4), lifeDraw)[0]!.cell).toBe(1);
    expect(sprites(run({ ...settings, count: 1 }, 11, 6), lifeDraw)[0]!.cell).toBe(2);
    expect(sprites(run({ ...settings, count: 1 }, 11, 9), lifeDraw)[0]!.cell).toBe(3);

    // random: 決定的に 0..3 に分布し、同じ粒は寿命中同じセルを保つ。
    const randDraw = { ...plain, cellCols: 2, cellRows: 2, cellMode: "random" as const };
    const earlyRand = sprites(run(settings, 11, 2), randDraw).map((s) => s.cell);
    const lateRand = sprites(run(settings, 11, 8), randDraw).map((s) => s.cell);
    expect(earlyRand).toEqual(lateRand);
    expect(earlyRand.every((c) => c >= 0 && c < 4)).toBe(true);
    expect(new Set(earlyRand).size).toBeGreaterThan(1);
  });
});

describe("Wave 1 の力とバウンド", () => {
  it("attract: 正で attractor へ引き寄せ、負で外へ弾く。中心付近で発散しない", () => {
    const pull = run({ ...base, origin: [0.8, 0.5], attractor: [0.5, 0.5], attract: 4, drag: 3 }, 21, 10).particles[0]!;
    expect(pull.x).toBeLessThan(0.7);
    expect(pull.x).toBeGreaterThan(0.45);
    expect(pull.y).toBeCloseTo(0.5, 9);
    expect(pull.heading).toBeCloseTo(180, 6);

    const push = run({ ...base, origin: [0.8, 0.5], attractor: [0.5, 0.5], attract: -4 }, 21, 5).particles[0]!;
    expect(push.x).toBeGreaterThan(0.9);
    expect(push.heading).toBeCloseTo(0, 6);

    // 中心ちょうどに置いても NaN や発散にならない。
    const center = run({ ...base, origin: [0.5, 0.5], attractor: [0.5, 0.5], attract: 10 }, 21, 10).particles[0]!;
    expect(center.x).toBeCloseTo(0.5, 12);
    expect(center.y).toBeCloseTo(0.5, 12);
  });

  it("vortex: 半径を保ったまま時計回りに回り、heading は接線方向になる", () => {
    const settings: SimSettings = { ...base, origin: [0.8, 0.5], attractor: [0.5, 0.5], vortex: 360 };
    // t = 0.25 で 90 度時計回り → 下（[0.5, 0.8]）。heading は左向き（180 度）。
    const quarter = run(settings, 21, 5).particles[0]!;
    expect(quarter.x).toBeCloseTo(0.5, 9);
    expect(quarter.y).toBeCloseTo(0.8, 9);
    expect(Math.abs(quarter.heading)).toBeCloseTo(180, 6);

    // t = 0.5 で 180 度時計回り → 左（[0.2, 0.5]）。heading は上向き（−90 度）。
    const half = run(settings, 21, 10).particles[0]!;
    expect(half.x).toBeCloseTo(0.2, 9);
    expect(half.y).toBeCloseTo(0.5, 9);
    expect(half.heading).toBeCloseTo(-90, 6);
  });

  it("attract + vortex: 渦を巻きながら中心へ吸い込まれる。ループでも継ぎ目がつながる", () => {
    const settings: SimSettings = { ...base, count: 16, origin: [0.5, 0.5], area: [0.6, 0.6], life: 0.7, stagger: 1, attractor: [0.5, 0.5], attract: 3, vortex: 240, drag: 2, loop: true, seed: 7 };
    const draw = { scaleStart: 0.5, scaleEnd: 0, scalePeak: 0.5, scaleJitter: 0.2, fadeIn: 0.1, fadeOut: 0.3, twinkle: 0.5, align: true, angleJitter: 0, spin: 0, seed: 7 };
    const second = sprites(run(settings, 16, 4, 1), draw);
    const third = sprites(run(settings, 16, 4, 2), draw);
    expect(second.length).toBeGreaterThan(6);
    expect(third).toHaveLength(second.length);
    second.forEach((s, i) => {
      for (const key of ["x", "y", "size", "opacity"] as const) expect(third[i]![key]).toBeCloseTo(s[key], 6);
    });
  });

  it("bounce + floorY: 地面に当たると上へ跳ね返る。bounce が 0 なら素通りする", () => {
    const falling: SimSettings = { ...base, origin: [0.5, 0.5], gravity: [0, 4], floorY: 0.75 };
    const pass = run({ ...falling, bounce: 0 }, 21, 12).particles[0]!;
    expect(pass.y).toBeGreaterThan(0.9);

    const bounced = run({ ...falling, bounce: 0.7 }, 21, 12).particles[0]!;
    expect(bounced.y).toBeLessThanOrEqual(0.75 + 1e-9);
    // t = 0.354 で床（0.75）へ着地して上へ跳ね返る。t = 0.45 付近では上向きに進んでいる。
    const rising = run({ ...falling, bounce: 0.7 }, 21, 9).particles[0]!;
    expect(rising.vy).toBeLessThan(0);
    expect(rising.y).toBeLessThan(0.75);
  });
});

describe("Wave 3 サブエミッタ（消滅・着弾・バウンドからの子粒発生）", () => {
  it("subTrigger = death: 親粒の寿命が尽きた瞬間に、その場所から子粒が出る。t = 1 で子粒も消える", () => {
    const settings: SimSettings = {
      ...base,
      origin: [0.5, 0.8],
      direction: -90,
      speed: 1,
      life: 0.4,
      subCount: 6,
      subTrigger: "death",
      subSpread: 360,
      subSpeed: 0.5,
      subLife: 0.4,
      subDrag: 0,
      seed: 2,
    };
    // 親は t = 0.4 まで生きている（y = 0.8 − 0.4 = 0.4）。その手前では子粒は 0 個。
    const beforeDeath = run(settings, 21, 7);
    expect(beforeDeath.particles).toHaveLength(1);
    expect(beforeDeath.children).toHaveLength(0);

    // t = 0.45（フレーム 9）: 親は消え、子粒 6 個が (0.5, 0.4) から広がっている。
    const afterDeath = run(settings, 21, 9);
    expect(afterDeath.particles).toHaveLength(0);
    expect(afterDeath.children).toHaveLength(6);
    for (const c of afterDeath.children) {
      expect(c.born).toBeCloseTo(0.4, 12);
      expect(Math.hypot(c.x - 0.5, c.y - 0.4)).toBeGreaterThan(0.01);
      expect(Math.hypot(c.x - 0.5, c.y - 0.4)).toBeLessThan(0.05);
    }

    // t = 1.0（最終フレーム）では、子粒もすべて消えている。
    const end = run(settings, 21, 20);
    expect(end.particles).toHaveLength(0);
    expect(end.children).toHaveLength(0);
  });

  it("subTrigger = floor: 親粒が床（floorY）に当たった瞬間に消え、その着弾点から子粒が出る", () => {
    const settings: SimSettings = {
      ...base,
      origin: [0.4, 0.4],
      direction: 90,
      speed: 1,
      life: 1,
      floorY: 0.7,
      subCount: 4,
      subTrigger: "floor",
      subDirection: -90,
      subSpread: 90,
      subSpeed: 0.5,
      subLife: 0.3,
      subGravity: [0, 2],
      subDrag: 0,
      seed: 5,
    };
    // t = 0.3 で床（y = 0.7）へ到達。フレーム 5（t = 0.25）はまだ落下中。
    const falling = run(settings, 21, 5);
    expect(falling.particles).toHaveLength(1);
    expect(falling.children).toHaveLength(0);

    // フレーム 7（t = 0.35）: 親は消滅し、着弾点 (0.4, 0.7) から上向きに 4 個の子粒が飛び出している。
    const splashed = run(settings, 21, 7);
    expect(splashed.particles).toHaveLength(0);
    expect(splashed.children).toHaveLength(4);
    for (const c of splashed.children) {
      expect(c.born).toBeCloseTo(0.3, 3);
      expect(c.y).toBeLessThan(0.7);
    }
  });

  it("subTrigger = bounce: 親粒は跳ね続け、床へ当たるたびに子粒を出す", () => {
    const settings: SimSettings = {
      ...base,
      origin: [0.5, 0.5],
      gravity: [0, 6],
      bounce: 0.65,
      floorY: 0.75,
      subCount: 3,
      subTrigger: "bounce",
      subDirection: -90,
      subSpread: 120,
      subSpeed: 0.3,
      subLife: 0.5,
      seed: 3,
    };
    // 最初の着地後、親は生き残ったまま上へ跳ね返り、子粒 3 個が出ている。
    const afterFirst = run(settings, 21, 7);
    expect(afterFirst.particles).toHaveLength(1);
    expect(afterFirst.particles[0]!.vy).toBeLessThan(0);
    expect(afterFirst.children.length).toBeGreaterThanOrEqual(3);
  });

  it("ループ素材: サブエミッタの子粒も 1 周空回しすれば次の周と一致する（継ぎ目がつながる）", () => {
    const settings: SimSettings = {
      ...base,
      count: 10,
      origin: [0.5, 0.1],
      area: [0.7, 0.05],
      direction: 80,
      spread: 8,
      speed: 1.8,
      life: 0.9,
      stagger: 1,
      gravity: [0, 1.5],
      floorY: 0.82,
      subCount: 4,
      subTrigger: "floor",
      subDirection: -90,
      subSpread: 120,
      subSpeed: 0.5,
      subLife: 0.28,
      subGravity: [0, 3.5],
      subDrag: 1,
      loop: true,
      seed: 8,
    };
    const draw = { scaleStart: 0.8, scaleEnd: 0.2, scaleJitter: 0.2, fadeIn: 0, fadeOut: 0.4, align: true, angleJitter: 0, spin: 0, seed: 8 };
    for (const frame of [0, 6, 15]) {
      const second = childSprites(run(settings, 16, frame, 1), draw);
      const third = childSprites(run(settings, 16, frame, 2), draw);
      expect(second.length).toBeGreaterThan(2);
      expect(third).toHaveLength(second.length);
      second.forEach((s, i) => {
        for (const key of ["x", "y", "size", "opacity"] as const) expect(third[i]![key]).toBeCloseTo(s[key], 6);
      });
    }
  });

  it("状態を書き換えない（children も不変）", () => {
    const settings: SimSettings = { ...base, origin: [0.5, 0.5], life: 0.4, subCount: 4, subTrigger: "death", subSpeed: 0.5, subLife: 0.4, seed: 1 };
    const before = freeze(run(settings, 21, 7));
    const clock = { t: 8 / 20, dt: 1 / 20 };
    const first = advance(before, settings, clock);
    expect(advance(before, settings, clock)).toEqual(first);
    expect(first.children).toHaveLength(4);
  });

  it("emitShape = ring と radial: 楕円の縁から出て、中心から外向きへ飛ぶ", () => {
    const settings: SimSettings = {
      ...base,
      count: 16,
      origin: [0.5, 0.5],
      area: [0.4, 0.4],
      emitShape: "ring",
      radial: true,
      direction: 0,
      spread: 0,
      speed: 0.5,
      life: 1,
      stagger: 0,
      seed: 2,
    };
    // フレーム 0: 全部の粒が半径 0.2 の円周上にあり、速度ベクトルが外向き（中心→位置と同じ向き）。
    const atStart = run(settings, 21, 0);
    expect(atStart.particles).toHaveLength(16);
    for (const pt of atStart.particles) {
      const dx = pt.x - 0.5;
      const dy = pt.y - 0.5;
      expect(Math.hypot(dx, dy)).toBeCloseTo(0.2, 5);
      // 外向き速度: (dx, dy) と (vx, vy) が同方向。
      const dot = (dx * pt.vx + dy * pt.vy) / (Math.hypot(dx, dy) * Math.hypot(pt.vx, pt.vy));
      expect(dot).toBeCloseTo(1, 5);
    }
  });

  it("emitShape = circle: 全部の粒が楕円の内側（半径以内）から出る", () => {
    const settings: SimSettings = {
      ...base,
      count: 32,
      origin: [0.5, 0.5],
      area: [0.4, 0.2],
      emitShape: "circle",
      speed: 0,
      life: 1,
      stagger: 0,
      seed: 4,
    };
    const atStart = run(settings, 11, 0);
    expect(atStart.particles).toHaveLength(32);
    for (const pt of atStart.particles) {
      const nx = (pt.x - 0.5) / 0.2;
      const ny = (pt.y - 0.5) / 0.1;
      expect(nx * nx + ny * ny).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it("subInheritVel: 子粒が親粒の速度を引き継ぐ", () => {
    const commonSettings: SimSettings = {
      ...base,
      origin: [0.2, 0.5],
      direction: 0,
      spread: 0,
      speed: 1.0,
      life: 0.4,
      stagger: 0,
      subCount: 1,
      subTrigger: "death",
      subDirection: 0,
      subSpread: 0,
      subSpeed: 0,
      subLife: 0.5,
      subDrag: 0,
      seed: 1,
    };
    const still = run({ ...commonSettings, subInheritVel: 0 }, 21, 10);
    const inherited = run({ ...commonSettings, subInheritVel: 0.8 }, 21, 10);
    expect(still.children[0]!.vx).toBeCloseTo(0, 6);
    expect(inherited.children[0]!.vx).toBeCloseTo(0.8, 6);
    expect(inherited.children[0]!.x).toBeGreaterThan(still.children[0]!.x + 0.05);
  });

  it("colorOverLife: 年齢 0〜1 に応じて粒の tint が補間される", () => {
    const settings: SimSettings = { ...base, origin: [0.5, 0.5], speed: 0, life: 1, stagger: 0 };
    const grad = {
      stops: [
        { pos: 0, color: [1, 0, 0, 1] as const },
        { pos: 1, color: [0, 0, 1, 1] as const },
      ],
    };
    const draw = { scaleStart: 1, scaleEnd: 1, scaleJitter: 0, fadeIn: 0, fadeOut: 0, align: false, angleJitter: 0, spin: 0, colorOverLife: grad, seed: 0 };
    const s0 = sprites(run(settings, 11, 0), draw)[0]!;
    const sMid = sprites(run(settings, 11, 5), draw)[0]!;
    expect(s0.tint[0]).toBeCloseTo(1, 5);
    expect(s0.tint[2]).toBeCloseTo(0, 5);
    expect(sMid.tint[0]).toBeCloseTo(0.5, 5);
    expect(sMid.tint[2]).toBeCloseTo(0.5, 5);
  });

  it("Wave 13 forceField: direction（RG ベクトル）と gradient（明暗勾配）が粒を加速させる", () => {
    // 4×4 一様右向きフォース場（R=255 -> +1, G=128 -> ~0, A=255）
    const dirData = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      dirData[i * 4] = 255;
      dirData[i * 4 + 1] = 128;
      dirData[i * 4 + 2] = 128;
      dirData[i * 4 + 3] = 255;
    }
    const dirField = { width: 4, height: 4, unitSize: [1, 1] as const, data: dirData };
    const [fx, fy] = sampleForceField(0.5, 0.5, dirField, "direction");
    expect(fx).toBeCloseTo(1, 2);
    expect(Math.abs(fy)).toBeLessThan(0.02);

    const moved = run(
      { ...base, origin: [0.3, 0.5], speed: 0, life: 1, stagger: 0, forceField: dirField, forceStrength: 2, forceMode: "direction" },
      11,
      5,
    );
    expect(moved.particles[0]!.x).toBeGreaterThan(0.5);
    expect(moved.particles[0]!.vx).toBeGreaterThan(0.8);

    // 左から右へ明るくなる勾配場 -> gradient モードは +X 方向の力を返す。
    const gradData = new Uint8Array(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const v = Math.round((x / 3) * 255);
        const i = (y * 4 + x) * 4;
        gradData[i] = v;
        gradData[i + 1] = v;
        gradData[i + 2] = v;
        gradData[i + 3] = 255;
      }
    }
    const gradField = { width: 4, height: 4, unitSize: [1, 1] as const, data: gradData };
    const [gx, gy] = sampleForceField(0.5, 0.5, gradField, "gradient");
    expect(gx).toBeGreaterThan(0.15);
    expect(Math.abs(gy)).toBeLessThan(0.01);
  });

  it("Wave 14 colliderMask: 障害物シルエットで反射し、subTrigger: collide で子粒を発火する", () => {
    // 右半分（x >= 0.5）が壁（alpha = 255、外向き法線 nx = -1, ny = 0）の 8×8 コライダ。
    const width = 8;
    const height = 8;
    const alpha = new Uint8Array(width * height);
    const nx = new Float32Array(width * height);
    const ny = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (x >= 4) {
          alpha[i] = 255;
          nx[i] = -1;
          ny[i] = 0;
        }
      }
    }
    const collider = { width, height, unitSize: [1, 1] as const, alpha, nx, ny };
    const [aIn, nInX] = sampleCollider(0.75, 0.5, collider);
    expect(aIn).toBeGreaterThan(0.9);
    expect(nInX).toBeCloseTo(-1, 3);
    const [aOut] = sampleCollider(0.2, 0.5, collider);
    expect(aOut).toBeLessThan(0.05);

    const bounced = run(
      {
        ...base,
        origin: [0.3, 0.5],
        direction: 0,
        spread: 0,
        speed: 1.0,
        life: 1,
        stagger: 0,
        collider,
        colliderBounce: 0.8,
        subCount: 2,
        subTrigger: "collide",
        subSpeed: 0.3,
        subLife: 0.4,
        seed: 3,
      },
      21,
      8,
    );
    // 壁に当たって跳ね返るため x < 0.55 にとどまり、速度は負（左向き）に反転する。
    expect(bounced.particles[0]!.x).toBeLessThan(0.55);
    expect(bounced.particles[0]!.vx).toBeLessThan(-0.3);
    // 衝突イベントにより子粒が発火している。
    expect(bounced.children.length).toBeGreaterThanOrEqual(2);
  });

  it("Wave 15 targetPoints: バネ・ダンパで目標シルエット点へ収束し、targetStrength=0 なら完全同一", () => {
    const targetPoints: readonly (readonly [number, number])[] = [
      [0.78, 0.25],
      [0.82, 0.28],
    ];
    const common: SimSettings = {
      ...base,
      count: 16,
      origin: [0.22, 0.78],
      area: [0.18, 0.18],
      speed: 0.2,
      spread: 360,
      life: 1,
      stagger: 0,
      seed: 11,
    };
    const withoutTarget = run(common, 21, 18);
    const disabledTarget = run({ ...common, targetPoints, targetStrength: 0, targetDamping: 0.9 }, 21, 18);
    expect(disabledTarget).toEqual(withoutTarget);

    const morphed = run({ ...common, targetPoints, targetStrength: 8, targetDamping: 0.95 }, 21, 18);
    expect(morphed.particles).toHaveLength(16);
    const avgDist = (state: SimState): number =>
      state.particles.reduce((acc, pt) => acc + Math.hypot(pt.x - 0.8, pt.y - 0.265), 0) / state.particles.length;
    expect(avgDist(morphed)).toBeLessThan(0.05);
    expect(avgDist(withoutTarget)).toBeGreaterThan(0.5);
    // 同じ設定なら完全に決定的。
    expect(run({ ...common, targetPoints, targetStrength: 8, targetDamping: 0.95 }, 21, 18)).toEqual(morphed);
  });

  it("Wave 16 trailSteps / ribbons: 軌跡履歴を記録しテーパー付きリボン線分を生成、trailSteps=0 は完全後方互換", () => {
    const common: SimSettings = {
      ...base,
      count: 4,
      origin: [0.3, 0.5],
      direction: -30,
      spread: 20,
      speed: 0.6,
      gravity: [0, 1.5],
      life: 1,
      stagger: 0,
      seed: 7,
    };
    const noTrail = run(common, 16, 8);
    const zeroTrail = run({ ...common, trailSteps: 0 }, 16, 8);
    expect(zeroTrail).toEqual(noTrail);
    expect(zeroTrail.particles[0]!.trail).toBeUndefined();

    const withTrail = run({ ...common, trailSteps: 5 }, 16, 8);
    expect(withTrail.particles[0]!.trail).toBeDefined();
    expect(withTrail.particles[0]!.trail!.length).toBeGreaterThanOrEqual(5);

    const draw = {
      scaleStart: 1,
      scaleEnd: 0.5,
      scaleJitter: 0,
      fadeIn: 0,
      fadeOut: 0,
      align: false,
      angleJitter: 0,
      spin: 0,
      seed: 7,
    };
    const segs = ribbons(withTrail, draw, 0.02, 0.8);
    expect(segs.length).toBeGreaterThanOrEqual(16);
    // 同じ粒の先端線分は末尾線分より太く、不透明度も高い（taper=0.8）。
    const p0 = segs.filter((s) => s.group === 0);
    expect(p0.length).toBeGreaterThanOrEqual(4);
    expect(p0[0]!.widthA).toBeGreaterThan(p0[p0.length - 1]!.widthB);
    expect(p0[0]!.opacityA).toBeGreaterThan(p0[p0.length - 1]!.opacityB);
  });

  it("Wave 17 plexusLinks: 近接パーティクル同士を距離しきい値＆linkMax 内で決定的に連結し、linkDistance=0 は空を返す", () => {
    const mk = (index: number, x: number, y: number, opacity = 1) => ({
      index,
      born: 0,
      x,
      y,
      size: 1,
      stretch: 1,
      angle: 0,
      heading: 0,
      opacity,
      hueShift: 0,
      brightness: 1,
      tint: [1, 1, 1, 1] as const,
      cell: 0,
    });
    const drawn = [mk(0, 0.2, 0.5), mk(1, 0.3, 0.5), mk(2, 0.25, 0.6), mk(3, 0.85, 0.5)];
    expect(plexusLinks(drawn, 0, 0.01, 3, 0.8)).toEqual([]);

    const links = plexusLinks(drawn, 0.2, 0.012, 2, 0.9);
    // 左側クラスタ 3 点（距離 ~0.10〜0.112）が相互に連結され、離れた点 3（x=0.85）は繋がらない。
    expect(links).toHaveLength(3);
    for (const seg of links) {
      expect(seg.ax).toBeLessThan(0.5);
      expect(seg.bx).toBeLessThan(0.5);
      expect(seg.widthA).toBeGreaterThan(0);
      expect(seg.widthA).toBeLessThanOrEqual(0.006);
      expect(seg.opacityA).toBeGreaterThan(0);
    }
    // 最短距離ペア（0.10）は少し遠いペア（~0.112）より太く・濃い。
    expect(links[0]!.widthA).toBeGreaterThan(links[1]!.widthA);
    expect(links[0]!.opacityA).toBeGreaterThan(links[1]!.opacityA);

    // linkMax=1 に絞ると、各粒子あたり最大 1 本の最近接ペアのみ連結される。
    const capped = plexusLinks(drawn, 0.2, 0.01, 1, 0.9);
    expect(capped).toHaveLength(1);
    // 同じ入力なら 100% 決定的。
    expect(plexusLinks(drawn, 0.2, 0.012, 2, 0.9)).toEqual(links);
  });
});
