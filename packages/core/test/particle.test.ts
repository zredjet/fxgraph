// 粒の計算（SPEC 8.5）。particle.simulate が使う。ブラウザ不要。

import { describe, expect, it } from "vitest";
import { EMPTY_STATE, advance, gradientNoise, hash, sprites, type SimSettings, type SimState } from "../src/nodes/particle/physics";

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
  Object.freeze(state.particles);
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
    expect(state.particles[0]!.y - 0.5).toBeGreaterThan(0.24);
    expect(state.particles[0]!.y - 0.5).toBeLessThan(0.26);
  });

  it("抵抗: 速さが、指数的に落ちる", () => {
    const state = run({ ...base, speed: 1, drag: 3 }, 31, 10);
    const particle = state.particles[0]!;
    // t = 1/3 で、速さは e^-1 倍。進んだ距離は (1 − e^-1) ÷ 3。
    expect(particle.vx).toBeCloseTo(Math.exp(-1), 9);
    expect(particle.x - 0.5).toBeGreaterThan(0.2);
    expect(particle.x - 0.5).toBeLessThan(0.22);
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
});
