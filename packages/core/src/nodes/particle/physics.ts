// 粒の計算（SPEC 8.5）。particle.simulate が使う。
//
// 位置と速さは JavaScript（倍精度）で計算する。どの実行環境でも同じ値になる。
// 乱数は、seed と粒の番号の整数ハッシュ（SPEC 6 章）。Math.random は使わない。
// 状態（SimState）は書き換えない。1 フレーム進めるたびに、新しい状態を作る（SPEC 14.2）。

import type { Vec2 } from "../../graph/types";

/** 粒 1 つ。位置と速さは、短辺を 1.0 とする座標（原点は左上、y は下向き）。 */
export interface Particle {
  /** 粒の番号（0 始まり）。乱数と、重ねる順を決める。 */
  readonly index: number;
  /** 出た時刻。ループ素材では、周の数を足した通しの時刻。 */
  readonly born: number;
  /** 見えている長さ（時刻の幅）。 */
  readonly life: number;
  readonly x: number;
  readonly y: number;
  /** 粒自身の速さ。乱流の流れは含まない。 */
  readonly vx: number;
  readonly vy: number;
  /** 進んでいる向き（度。0 が右、時計回りが正）。乱流の流れを含む。 */
  readonly heading: number;
}

export interface SimState {
  /** ここまで計算した時刻。まだ 1 度も進めていなければ null。ループ素材では、周をまたいで増え続ける通しの時刻。 */
  readonly time: number | null;
  /** 直前のフレームでの、粒が出る範囲の中心。フレームの間に出た粒の位置を、補間して決めるのに使う。 */
  readonly origin: Vec2 | null;
  /** 見えている粒。番号の順。 */
  readonly particles: readonly Particle[];
}

export const EMPTY_STATE: SimState = { time: null, origin: null, particles: [] };

/** 粒の出し方と、動かし方。長さは、短辺を 1.0 とする値。時間は、t の 0〜1。 */
export interface SimSettings {
  count: number;
  /** 粒が出る範囲の中心（短辺を 1.0 とする座標）。 */
  origin: Vec2;
  area: Vec2;
  direction: number;
  spread: number;
  speed: number;
  speedJitter: number;
  start: number;
  life: number;
  lifeJitter: number;
  stagger: number;
  gravity: Vec2;
  drag: number;
  turbulence: number;
  turbulenceScale: number;
  seed: number;
  loop: boolean;
}

export interface Clock {
  t: number;
  /** 1 回で進む t の幅。 */
  dt: number;
}

/** 1 フレームを、この数に区切って計算する。重力と乱流で曲がる道筋を、なめらかにたどる。 */
const SUBSTEPS = 4;
/** 乱流の流れが変わる速さ。t が 1 進む間に、流れの模様がこの数だけ入れ替わる。ループ素材では、この値で一周する（整数にする）。 */
const FLOW_RATE = 2;
/** 寿命の終わりの判定に使う、丸めの誤差の幅。 */
const EPSILON = 1e-9;

// ---- 乱数（glsl.ts の fx_hash、particle.emit と同じ式） ----

/** 整数ハッシュ。 */
export function hash(x: number): number {
  x >>>= 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** ハッシュを 0 以上 1 未満にする。 */
function hashToFloat(h: number): number {
  return (h >>> 8) / 16777216;
}

/** ハッシュ h の、k 番目の乱数（0 以上 1 未満）。 */
function random(h: number, k: number): number {
  return hashToFloat(hash(h + Math.imul(k, 0x9e3779b9)));
}

/** 粒の番号を、0 以上 1 未満に、固まらないように散らす（base を底とする van der Corput 列）。 */
function scatter(index: number, base: number): number {
  let value = 0;
  let digit = 1 / base;
  let i = index;
  for (let k = 0; k < 10 && i > 0; k++) {
    value += (i % base) * digit;
    i = Math.floor(i / base);
    digit /= base;
  }
  return value;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

// ---- 乱流（勾配ノイズの回転。渦を巻き、湧き出しも吸い込みもない流れ） ----

function corner(ix: number, iy: number, iz: number, seed: number, fx: number, fy: number, fz: number): number {
  const h = hash(ix + hash(iy + hash(iz + hash(seed))));
  const gx = (h & 1023) / 511.5 - 1;
  const gy = ((h >>> 10) & 1023) / 511.5 - 1;
  const gz = ((h >>> 20) & 1023) / 511.5 - 1;
  return gx * fx + gy * fy + gz * fz;
}

function fade(f: number): number {
  return f * f * f * (f * (f * 6 - 15) + 10);
}

function mix(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

/** 3 次元の勾配ノイズ。およそ −1〜1。periodZ が正なら、z はその周期で繰り返す。 */
export function gradientNoise(x: number, y: number, z: number, seed: number, periodZ: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const wrap = (cell: number): number => (periodZ > 0 ? ((cell % periodZ) + periodZ) % periodZ : cell);
  const z0 = wrap(iz);
  const z1 = wrap(iz + 1);
  const wx = fade(fx);
  const wy = fade(fy);
  const wz = fade(fz);
  const near = mix(
    mix(corner(ix, iy, z0, seed, fx, fy, fz), corner(ix + 1, iy, z0, seed, fx - 1, fy, fz), wx),
    mix(corner(ix, iy + 1, z0, seed, fx, fy - 1, fz), corner(ix + 1, iy + 1, z0, seed, fx - 1, fy - 1, fz), wx),
    wy,
  );
  const far = mix(
    mix(corner(ix, iy, z1, seed, fx, fy, fz - 1), corner(ix + 1, iy, z1, seed, fx - 1, fy, fz - 1), wx),
    mix(corner(ix, iy + 1, z1, seed, fx, fy - 1, fz - 1), corner(ix + 1, iy + 1, z1, seed, fx - 1, fy - 1, fz - 1), wx),
    wy,
  );
  return mix(near, far, wz);
}

/** 位置 (x, y)、時刻 time での、乱流の流れの速さ。大きさは、およそ settings.turbulence。 */
function flow(x: number, y: number, time: number, settings: SimSettings): Vec2 {
  const qx = x * settings.turbulenceScale;
  const qy = y * settings.turbulenceScale;
  const z = time * FLOW_RATE;
  const period = settings.loop ? FLOW_RATE : 0;
  const seed = hash(settings.seed + 0x51ed270b);
  const e = 0.01;
  const dx = (gradientNoise(qx + e, qy, z, seed, period) - gradientNoise(qx - e, qy, z, seed, period)) / (2 * e);
  const dy = (gradientNoise(qx, qy + e, z, seed, period) - gradientNoise(qx, qy - e, z, seed, period)) / (2 * e);
  // ノイズを高さと見たとき、等高線に沿って流す。
  return [dy * settings.turbulence, -dx * settings.turbulence];
}

// ---- 1 フレーム進める ----

/**
 * 粒を、時刻 from から to まで動かす。
 * 重力と抵抗による動きは、式で正確に求める（重力と抵抗が一定なら、区切りの数に依らない。同じ道筋になる）。
 * 乱流の流れは、区切りごとに、その始まりの位置での流れを足す。
 */
function move(particle: Particle, from: number, to: number, settings: SimSettings, dt: number): Particle {
  const span = to - from;
  if (span <= 0) return particle;
  const steps = Math.max(1, Math.ceil((span / dt) * SUBSTEPS - EPSILON));
  const d = span / steps;
  const { drag } = settings;
  const [gx, gy] = settings.gravity;
  let { x, y, vx, vy, heading } = particle;
  for (let k = 0; k < steps; k++) {
    let dx: number;
    let dy: number;
    if (drag > 1e-9) {
      // 抵抗があると、速さは、重力 ÷ 抵抗（落ち着く先の速さ）へ、指数的に近づく。
      const decay = Math.exp(-drag * d);
      const reach = (1 - decay) / drag;
      const tx = gx / drag;
      const ty = gy / drag;
      dx = tx * d + (vx - tx) * reach;
      dy = ty * d + (vy - ty) * reach;
      vx = tx + (vx - tx) * decay;
      vy = ty + (vy - ty) * decay;
    } else {
      dx = vx * d + (gx * d * d) / 2;
      dy = vy * d + (gy * d * d) / 2;
      vx += gx * d;
      vy += gy * d;
    }
    let ux = vx;
    let uy = vy;
    if (settings.turbulence > 0) {
      const [fx, fy] = flow(x, y, from + d * (k + 0.5), settings);
      dx += fx * d;
      dy += fy * d;
      ux += fx;
      uy += fy;
    }
    x += dx;
    y += dy;
    if (ux * ux + uy * uy > 1e-12) heading = (Math.atan2(uy, ux) * 180) / Math.PI;
  }
  return { ...particle, x, y, vx, vy, heading };
}

/** seed から決まる、全部の粒に共通の値。 */
function common(settings: SimSettings): { seedHash: number; turnShift: number; sideShift: number; firstDelay: number } {
  const seedHash = hash(settings.seed);
  return {
    seedHash,
    turnShift: hashToFloat(hash(seedHash + 0x68bc21eb)),
    sideShift: hashToFloat(hash(seedHash + 0x02e5be93)),
    // 粒 0 の、出る時刻の乱数。全部の粒から引いて、最初の粒が start ちょうどに出るようにする。
    firstDelay: random(hash(seedHash), 0),
  };
}

/**
 * 状態を、1 フレーム進める。見えている粒を動かし、寿命の尽きた粒を除き、この間に出る粒を足す。
 * 時間の規則（start、life、stagger）は、particle.emit と同じ（SPEC 8.4）。
 */
export function advance(state: SimState, settings: SimSettings, clock: Clock): SimState {
  const prev = state.time ?? clock.t - clock.dt;
  let now = clock.t;
  if (settings.loop) {
    // ループ素材では、t が 1 周して先頭へ戻る。前の時刻から、t に重なる次の時刻まで進める。時刻は、通しで増え続ける。
    const ahead = fract(clock.t - prev);
    now = prev + (ahead > 1 - EPSILON ? 0 : ahead);
  }
  const previousOrigin = state.origin ?? settings.origin;

  // 粒 1 つが見えている長さ。ループでなければ、start に出た粒も t = 1 までに寿命を終えるように縮める。
  const life = settings.loop ? settings.life : Math.min(settings.life, 1 - settings.start);
  const particles: Particle[] = [];
  if (life > 0 && now > prev) {
    for (const particle of state.particles) {
      if (now - particle.born >= particle.life - EPSILON) continue;
      particles.push(move(particle, prev, now, settings, clock.dt));
    }

    const { seedHash, turnShift, sideShift, firstDelay } = common(settings);
    const count = settings.count;
    const slot = 1 / count;
    // 出る時刻を散らす幅。ループなら 1 周。ループでなければ、最後の粒も t = 1 までに寿命を終える幅。
    const window = settings.stagger * (settings.loop ? 1 : 1 - settings.start - life);
    for (let i = 0; i < count; i++) {
      const h = hash(i + seedHash);
      const base = settings.start + window * (i + random(h, 0) - firstDelay) * slot;
      // ループ素材では、粒は 1 周ごとに 1 回ずつ出る。今の時刻までで、いちばん新しい出番。
      const born = settings.loop ? base + Math.floor(now - base) : base;
      if (!(born > prev && born <= now)) continue;
      const ownLife = Math.max(life * (1 - settings.lifeJitter * random(h, 6)), 1e-6);
      if (now - born >= ownLife - EPSILON) continue;
      // 向きと、出る位置の横は、一様な列に、seed ごとのずれと、粒ごとの小さな乱数（区切り 1 つ分）を足して決める。
      const turn = fract(scatter(i, 2) + turnShift + (random(h, 2) - 0.5) * slot);
      const side = fract(scatter(i, 3) + sideShift + (random(h, 3) - 0.5) * slot);
      const angle = settings.direction + settings.spread * (turn - 0.5);
      const radians = (angle * Math.PI) / 180;
      const speed = settings.speed * (1 - settings.speedJitter * random(h, 5));
      // フレームの間に出た粒は、その時刻に中心があった位置から出す。動く中心の後ろに、粒が等間隔に残る。
      const u = (born - prev) / (now - prev);
      const fresh: Particle = {
        index: i,
        born,
        life: ownLife,
        x: mix(previousOrigin[0], settings.origin[0], u) + (side - 0.5) * settings.area[0],
        y: mix(previousOrigin[1], settings.origin[1], u) + (random(h, 4) - 0.5) * settings.area[1],
        vx: Math.cos(radians) * speed,
        vy: Math.sin(radians) * speed,
        heading: angle,
      };
      particles.push(move(fresh, born, now, settings, clock.dt));
    }
    particles.sort((a, b) => a.index - b.index);
  }
  return { time: now, origin: settings.origin, particles };
}

// ---- 描く ----

export interface DrawSettings {
  scaleStart: number;
  scaleEnd: number;
  scaleJitter: number;
  fadeIn: number;
  fadeOut: number;
  align: boolean;
  angleJitter: number;
  spin: number;
  seed: number;
}

/** 描く粒 1 つ。位置は、短辺を 1.0 とする座標。 */
export interface Sprite {
  /** 粒の番号と、出た時刻。同じ粒を、フレームをまたいで見分けるのに使う。 */
  index: number;
  born: number;
  /** 進んでいる向き（度。0 が右、時計回りが正）。 */
  heading: number;
  x: number;
  y: number;
  /** 粒の絵に対する倍率。 */
  size: number;
  opacity: number;
  /** 絵の向き（度。時計回りが正）。 */
  angle: number;
}

/** 今の状態から、描く粒を作る。番号の順。見えない粒（透明、大きさが 0）は含まない。 */
export function sprites(state: SimState, draw: DrawSettings): Sprite[] {
  const now = state.time;
  if (now === null) return [];
  const seedHash = hash(draw.seed);
  const result: Sprite[] = [];
  for (const particle of state.particles) {
    const h = hash(particle.index + seedHash);
    const elapsed = now - particle.born;
    // 年齢。0 で出て、1 で消える。
    const age = elapsed / particle.life;
    if (age < 0 || age >= 1 - EPSILON) continue;
    const opacity = Math.min(draw.fadeIn > 0 ? age / draw.fadeIn : 1, draw.fadeOut > 0 ? (1 - age) / draw.fadeOut : 1, 1);
    const size = mix(draw.scaleStart, draw.scaleEnd, age) * (1 - draw.scaleJitter * random(h, 1));
    if (opacity <= 0 || size <= 0) continue;
    const angle = (draw.align ? particle.heading : 0) + draw.angleJitter * (random(h, 7) - 0.5) + draw.spin * (2 * random(h, 8) - 1) * elapsed;
    result.push({ index: particle.index, born: particle.born, heading: particle.heading, x: particle.x, y: particle.y, size, opacity, angle });
  }
  return result;
}
