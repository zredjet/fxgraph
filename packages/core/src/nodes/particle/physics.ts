// 粒の計算（SPEC 8.5）。particle.simulate が使う。
//
// 位置と速さは JavaScript（倍精度）で計算する。どの実行環境でも同じ値になる。
// 乱数は、seed と粒の番号の整数ハッシュ（SPEC 6 章）。Math.random は使わない。
// 状態（SimState）は書き換えない。1 フレーム進めるたびに、新しい状態を作る（SPEC 14.2）。

import type { Gradient, Rgba, Vec2 } from "../../graph/types";
import type { ForceFieldData } from "../define";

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
  /** 床で跳ね返って子粒を出した回数（subTrigger が bounce のとき）。 */
  readonly hits?: number;
}

export interface SimState {
  /** ここまで計算した時刻。まだ 1 度も進めていなければ null。ループ素材では、周をまたいで増え続ける通しの時刻。 */
  readonly time: number | null;
  /** 直前のフレームでの、粒が出る範囲の中心。フレームの間に出た粒の位置を、補間して決めるのに使う。 */
  readonly origin: Vec2 | null;
  /** 見えている親粒。番号の順。 */
  readonly particles: readonly Particle[];
  /** 見えている子粒（サブエミッタ。Wave 3）。出た時刻と番号の順。 */
  readonly children: readonly Particle[];
}

export const EMPTY_STATE: SimState = { time: null, origin: null, particles: [], children: [] };

/** 子粒を出すきっかけ。 */
export type SubTrigger = "death" | "floor" | "bounce";
/** 粒が出る範囲の形。 */
export type EmitShape = "rect" | "ring" | "circle";
/** 外部フォース場の解釈方法。 */
export type ForceMode = "direction" | "gradient";

/** 粒の出し方と、動かし方。長さは、短辺を 1.0 とする値。時間は、t の 0〜1。 */
export interface SimSettings {
  count: number;
  /** 粒が出る範囲の中心（短辺を 1.0 とする座標）。 */
  origin: Vec2;
  area: Vec2;
  /** 粒が出る範囲の形（rect / ring / circle）。 */
  emitShape?: EmitShape;
  /** 中心から外向きを基準に direction を解釈するか。 */
  radial?: boolean;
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
  /** 引力と回転力の中心（短辺を 1.0 とする座標）。 */
  attractor?: Vec2;
  /** 1 点へ引く力（加速度）。正で引き寄せ、負で弾く。 */
  attract?: number;
  /** 1 点のまわりを回す速さ（度。t が 1 進む間に回る角度。時計回りが正）。 */
  vortex?: number;
  /** 地面で跳ね返る強さ（0〜1）。0 で跳ねない。 */
  bounce?: number;
  /** 跳ね返る地面の高さ（短辺を 1.0 とする y 座標）。 */
  floorY?: number;
  /** 子粒の数（1 回の発火あたり）。0 で子粒を出さない。 */
  subCount?: number;
  /** 子粒を出すきっかけ。 */
  subTrigger?: SubTrigger;
  subDirection?: number;
  subSpread?: number;
  subSpeed?: number;
  /** 親粒の速さを子粒へ引き継ぐ割合（0〜1）。 */
  subInheritVel?: number;
  subLife?: number;
  subGravity?: Vec2;
  subDrag?: number;
  /** マスク放出の候補座標（短辺を 1.0 とする座標の配列）。指定時は area/emitShape の代わりにここから放出位置を選ぶ。 */
  maskPoints?: readonly Vec2[] | null;
  /** 外部フォース場データ（forceMap 入力）。 */
  forceField?: ForceFieldData | null;
  /** 外部フォース場の強さ（加速度倍率。0 で無効）。 */
  forceStrength?: number;
  /** 外部フォース場の解釈方法（direction: RG 方向ベクトル、gradient: 輝度勾配）。 */
  forceMode?: ForceMode;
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

/** 外部フォース場（RGBA8 グリッド）を双線形補間でサンプルし、加速度ベクトルを返す。 */
function sampleRgbaBilinear(field: ForceFieldData, u: number, v: number): [number, number, number, number] {
  const cu = Math.max(0, Math.min(1, u));
  const cv = Math.max(0, Math.min(1, v));
  const fx = cu * (field.width - 1);
  const fy = cv * (field.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(field.width - 1, x0 + 1);
  const y1 = Math.min(field.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const read = (px: number, py: number, ch: number): number => field.data[(py * field.width + px) * 4 + ch]! / 255;
  const lerp = (ch: number): number => {
    const a = read(x0, y0, ch) * (1 - tx) + read(x1, y0, ch) * tx;
    const b = read(x0, y1, ch) * (1 - tx) + read(x1, y1, ch) * tx;
    return a * (1 - ty) + b * ty;
  };
  return [lerp(0), lerp(1), lerp(2), lerp(3)];
}

export function sampleForceField(x: number, y: number, field: ForceFieldData, mode: ForceMode): Vec2 {
  const u = x / Math.max(field.unitSize[0], 1e-6);
  const v = y / Math.max(field.unitSize[1], 1e-6);
  if (u < 0 || u > 1 || v < 0 || v > 1) return [0, 0];
  if (mode === "direction") {
    const [r, g, , a] = sampleRgbaBilinear(field, u, v);
    if (a <= 1e-4) return [0, 0];
    return [(r * 2 - 1) * a, (g * 2 - 1) * a];
  }
  const du = 1 / Math.max(field.width, 2);
  const dv = 1 / Math.max(field.height, 2);
  const valAt = (su: number, sv: number): number => {
    const [r, g, b, a] = sampleRgbaBilinear(field, su, sv);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) * a;
  };
  const gx = (valAt(u + du, v) - valAt(u - du, v)) / (2 * du);
  const gy = (valAt(u, v + dv) - valAt(u, v - dv)) / (2 * dv);
  // 勾配値が大きくなりすぎないよう 0.25 倍して [-4, 4] に収める。
  return [Math.max(-4, Math.min(4, gx * 0.25)), Math.max(-4, Math.min(4, gy * 0.25))];
}

// ---- 1 フレーム進める ----

/** 引力の中心付近で加速度が発散しないようにする距離（短辺を 1.0 とする長さ）。 */
const ATTRACT_SOFT = 0.02;
/** 子粒の同時生存上限。親粒とは別に 256 個まで持つ。 */
const MAX_CHILDREN = 256;
/** 1 つの親粒が bounce で子粒を出せる最大回数。 */
const MAX_BOUNCE_HITS = 3;
/** bounce で子粒を出す最小の落下速度（床に落ち着いた後の微小バウンドで出続けないため）。 */
const MIN_BOUNCE_TRIGGER_VY = 0.15;

interface SubEvent {
  readonly parentIndex: number;
  readonly hitNum: number;
  readonly time: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

/**
 * 親粒を、時刻 from から to まで動かす。
 * 重力と抵抗による動きは、式で正確に求める（重力と抵抗が一定なら、区切りの数に依らない。同じ道筋になる）。
 * 回転力（vortex）は中心まわりの厳密な回転、引力（attract）は中点法で、乱流と地面バウンドとともにサブステップごとに進める。
 * subTrigger が floor のときに床へ当たったら、イベントを積んで null（親粒の消滅）を返す。
 */
function move(particle: Particle, from: number, to: number, settings: SimSettings, dt: number, events: SubEvent[]): Particle | null {
  const span = to - from;
  if (span <= 0) return particle;
  const steps = Math.max(1, Math.ceil((span / dt) * SUBSTEPS - EPSILON));
  const d = span / steps;
  const { drag } = settings;
  const [gx, gy] = settings.gravity;
  const attract = settings.attract ?? 0;
  const vortex = settings.vortex ?? 0;
  const bounce = settings.bounce ?? 0;
  const subCount = settings.subCount ?? 0;
  const subTrigger = settings.subTrigger ?? "death";
  const floorKill = subCount > 0 && subTrigger === "floor";
  const bounceEmit = subCount > 0 && subTrigger === "bounce" && bounce > 0;
  const [ax, ay] = settings.attractor ?? [0.5, 0.5];
  const floor = settings.floorY ?? 0.85;
  const omega = (vortex * Math.PI) / 180;
  const forceField = settings.forceField ?? null;
  const forceStrength = settings.forceStrength ?? 0;
  const forceMode = settings.forceMode ?? "direction";
  const hasForce = forceField !== null && forceStrength !== 0;
  const hasExtra = attract !== 0 || vortex !== 0 || bounce > 0 || floorKill || hasForce;
  let { x, y, vx, vy, heading } = particle;
  let hits = particle.hits ?? 0;
  for (let k = 0; k < steps; k++) {
    const prevX = x;
    const prevY = y;
    const t0 = from + d * k;
    if (omega !== 0) {
      const theta = omega * d;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const rx = x - ax;
      const ry = y - ay;
      x = ax + rx * cos - ry * sin;
      y = ay + rx * sin + ry * cos;
      const nvx = vx * cos - vy * sin;
      const nvy = vx * sin + vy * cos;
      vx = nvx;
      vy = nvy;
    }
    let axEff = gx;
    let ayEff = gy;
    if (attract !== 0) {
      const xm = x + vx * d * 0.5;
      const ym = y + vy * d * 0.5;
      const toX = ax - xm;
      const toY = ay - ym;
      const dist = Math.hypot(toX, toY, ATTRACT_SOFT);
      axEff += (attract * toX) / dist;
      ayEff += (attract * toY) / dist;
    }
    if (hasForce && forceField) {
      const xm = x + vx * d * 0.5;
      const ym = y + vy * d * 0.5;
      const [ffx, ffy] = sampleForceField(xm, ym, forceField, forceMode);
      axEff += ffx * forceStrength;
      ayEff += ffy * forceStrength;
    }
    let dx: number;
    let dy: number;
    if (drag > 1e-9) {
      // 抵抗があると、速さは、加速度 ÷ 抵抗（落ち着く先の速さ）へ、指数的に近づく。
      const decay = Math.exp(-drag * d);
      const reach = (1 - decay) / drag;
      const tx = axEff / drag;
      const ty = ayEff / drag;
      dx = tx * d + (vx - tx) * reach;
      dy = ty * d + (vy - ty) * reach;
      vx = tx + (vx - tx) * decay;
      vy = ty + (vy - ty) * decay;
    } else {
      dx = vx * d + (axEff * d * d) / 2;
      dy = vy * d + (ayEff * d * d) / 2;
      vx += axEff * d;
      vy += ayEff * d;
    }
    let fx = 0;
    let fy = 0;
    if (settings.turbulence > 0) {
      [fx, fy] = flow(x, y, t0 + d * 0.5, settings);
      dx += fx * d;
      dy += fy * d;
    }
    x += dx;
    y += dy;
    if (floorKill && y > floor && (vy > 0 || (vy === 0 && ayEff > 0))) {
      const hitU = prevY <= floor && y > prevY ? Math.max(0, Math.min(1, (floor - prevY) / (y - prevY))) : 0;
      events.push({ parentIndex: particle.index, hitNum: 0, time: t0 + d * hitU, x: mix(prevX, x, hitU), y: floor, vx, vy: 0 });
      return null;
    }
    if (bounce > 0 && y > floor && (vy > 0 || (vy === 0 && ayEff > 0))) {
      const impactVy = vy;
      const hitU = prevY <= floor && y > prevY ? Math.max(0, Math.min(1, (floor - prevY) / (y - prevY))) : 0;
      const hitX = mix(prevX, x, hitU);
      const hitTime = t0 + d * hitU;
      y = Math.min(floor, floor - (y - floor) * bounce);
      vy = -vy * bounce;
      if (Math.abs(vy) < Math.abs(ayEff) * d * 1.5 && bounce < 0.99) {
        vy = 0;
        y = floor;
      }
      vx *= 0.5 + 0.5 * bounce;
      if (bounceEmit && impactVy > MIN_BOUNCE_TRIGGER_VY && hits < MAX_BOUNCE_HITS) {
        events.push({ parentIndex: particle.index, hitNum: hits, time: hitTime, x: hitX, y: floor, vx, vy });
        hits++;
      }
    }
    const ux = hasExtra ? vx + fx - (y - ay) * omega : vx + fx;
    const uy = hasExtra ? vy + fy + (x - ax) * omega : vy + fy;
    if (ux * ux + uy * uy > 1e-12) heading = (Math.atan2(uy, ux) * 180) / Math.PI;
  }
  return hits !== (particle.hits ?? 0) ? { ...particle, x, y, vx, vy, heading, hits } : { ...particle, x, y, vx, vy, heading };
}

/** 子粒を、重力と抵抗の厳密な式で時刻 from から to まで進める。 */
function moveChild(child: Particle, from: number, to: number, gravity: Vec2, drag: number): Particle {
  const d = to - from;
  if (d <= 0) return child;
  const [gx, gy] = gravity;
  let { x, y, vx, vy, heading } = child;
  if (drag > 1e-9) {
    const decay = Math.exp(-drag * d);
    const reach = (1 - decay) / drag;
    const tx = gx / drag;
    const ty = gy / drag;
    x += tx * d + (vx - tx) * reach;
    y += ty * d + (vy - ty) * reach;
    vx = tx + (vx - tx) * decay;
    vy = ty + (vy - ty) * decay;
  } else {
    x += vx * d + (gx * d * d) / 2;
    y += vy * d + (gy * d * d) / 2;
    vx += gx * d;
    vy += gy * d;
  }
  if (vx * vx + vy * vy > 1e-12) heading = (Math.atan2(vy, vx) * 180) / Math.PI;
  return { ...child, x, y, vx, vy, heading };
}

function spawnChildren(events: readonly SubEvent[], now: number, settings: SimSettings, out: Particle[]): void {
  const subCount = settings.subCount ?? 0;
  if (subCount <= 0 || events.length === 0) return;
  const subDirection = settings.subDirection ?? -90;
  const subSpread = settings.subSpread ?? 360;
  const subSpeed = settings.subSpeed ?? 0.4;
  const subInheritVel = settings.subInheritVel ?? 0;
  const subLife = settings.subLife ?? 0.35;
  const subGravity: Vec2 = settings.subGravity ?? [0, 0];
  const subDrag = settings.subDrag ?? 1.5;
  const subSeed = hash(settings.seed + 0x2c1b3c6d);

  for (const ev of events) {
    const childLife = settings.loop ? subLife : Math.min(subLife, 1 - ev.time);
    if (childLife <= EPSILON) continue;
    for (let j = 0; j < subCount; j++) {
      // ループ素材の周番号に依らない番号にすることで、周をまたいでも同じ乱数・同じ継ぎ目になる。
      const slot = ev.parentIndex * 1024 + ev.hitNum * 32 + j;
      const ch = hash(slot + subSeed);
      const angle =
        subCount === 1
          ? subDirection + subSpread * (random(ch, 2) - 0.5)
          : subDirection + subSpread * ((j + 0.2 + 0.6 * random(ch, 2)) / subCount - 0.5);
      const rad = (angle * Math.PI) / 180;
      const spd = subCount === 1 ? subSpeed : subSpeed * (1 - 0.35 * random(ch, 5));
      const vx = Math.cos(rad) * spd + ev.vx * subInheritVel;
      const vy = Math.sin(rad) * spd + ev.vy * subInheritVel;
      const heading = vx * vx + vy * vy > 1e-12 ? (Math.atan2(vy, vx) * 180) / Math.PI : angle;
      const fresh: Particle = {
        index: slot,
        born: ev.time,
        life: childLife,
        x: ev.x,
        y: ev.y,
        vx,
        vy,
        heading,
      };
      const moved = moveChild(fresh, ev.time, now, subGravity, subDrag);
      if (now - moved.born < moved.life - EPSILON) out.push(moved);
    }
  }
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
 * 状態を、1 フレーム進める。見えている親粒・子粒を動かし、寿命の尽きた粒を除き、この間に出る親粒・子粒を足す。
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
  const subCount = settings.subCount ?? 0;
  const subTrigger = settings.subTrigger ?? "death";
  const subGravity: Vec2 = settings.subGravity ?? [0, 0];
  const subDrag = settings.subDrag ?? 1.5;
  const particles: Particle[] = [];
  const children: Particle[] = [];
  const events: SubEvent[] = [];

  if (now > prev) {
    for (const child of state.children) {
      if (now - child.born >= child.life - EPSILON) continue;
      children.push(moveChild(child, prev, now, subGravity, subDrag));
    }

    if (life > 0) {
      for (const particle of state.particles) {
        const deathTime = particle.born + particle.life;
        if (deathTime <= now + EPSILON) {
          if (subCount > 0 && deathTime > prev - EPSILON) {
            const atDeath = move(particle, prev, deathTime, settings, clock.dt, events);
            if (atDeath !== null && subTrigger === "death") {
              events.push({ parentIndex: particle.index, hitNum: 0, time: deathTime, x: atDeath.x, y: atDeath.y, vx: atDeath.vx, vy: atDeath.vy });
            }
          }
          continue;
        }
        const moved = move(particle, prev, now, settings, clock.dt, events);
        if (moved !== null) particles.push(moved);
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
        const deathTime = born + ownLife;
        // 向きと、出る位置の横は、一様な列に、seed ごとのずれと、粒ごとの小さな乱数（区切り 1 つ分）を足して決める。
        const turn = fract(scatter(i, 2) + turnShift + (random(h, 2) - 0.5) * slot);
        const side = fract(scatter(i, 3) + sideShift + (random(h, 3) - 0.5) * slot);
        const emitShape = settings.emitShape ?? "rect";
        const mask = settings.maskPoints;
        let ox: number;
        let oy: number;
        let spawnX: number;
        let spawnY: number;
        // フレームの間に出た粒は、その時刻に中心があった位置から出す。動く中心の後ろに、粒が等間隔に残る。
        const u = (born - prev) / (now - prev);
        if (mask && mask.length > 0) {
          const pick = mask[hash(h + 0x3c6ef372) % mask.length]!;
          spawnX = pick[0];
          spawnY = pick[1];
          ox = spawnX - settings.origin[0];
          oy = spawnY - settings.origin[1];
        } else {
          if (emitShape === "ring") {
            const theta = side * Math.PI * 2;
            ox = Math.cos(theta) * settings.area[0] * 0.5;
            oy = Math.sin(theta) * settings.area[1] * 0.5;
          } else if (emitShape === "circle") {
            const theta = side * Math.PI * 2;
            const r = Math.sqrt(random(h, 4));
            ox = Math.cos(theta) * r * settings.area[0] * 0.5;
            oy = Math.sin(theta) * r * settings.area[1] * 0.5;
          } else {
            ox = (side - 0.5) * settings.area[0];
            oy = (random(h, 4) - 0.5) * settings.area[1];
          }
          spawnX = mix(previousOrigin[0], settings.origin[0], u) + ox;
          spawnY = mix(previousOrigin[1], settings.origin[1], u) + oy;
        }
        const radialBase =
          settings.radial === true
            ? ox * ox + oy * oy > 1e-12
              ? (Math.atan2(oy, ox) * 180) / Math.PI
              : side * 360
            : 0;
        const angle = radialBase + settings.direction + settings.spread * (turn - 0.5);
        const radians = (angle * Math.PI) / 180;
        const speed = settings.speed * (1 - settings.speedJitter * random(h, 5));
        const fresh: Particle = {
          index: i,
          born,
          life: ownLife,
          x: spawnX,
          y: spawnY,
          vx: Math.cos(radians) * speed,
          vy: Math.sin(radians) * speed,
          heading: angle,
        };
        if (deathTime <= now + EPSILON) {
          if (subCount > 0) {
            const atDeath = move(fresh, born, deathTime, settings, clock.dt, events);
            if (atDeath !== null && subTrigger === "death") {
              events.push({ parentIndex: fresh.index, hitNum: 0, time: deathTime, x: atDeath.x, y: atDeath.y, vx: atDeath.vx, vy: atDeath.vy });
            }
          }
          continue;
        }
        const moved = move(fresh, born, now, settings, clock.dt, events);
        if (moved !== null) particles.push(moved);
      }
      particles.sort((a, b) => a.index - b.index);
    }

    spawnChildren(events, now, settings, children);
    if (children.length > 1) {
      children.sort((a, b) => a.born - b.born || a.index - b.index);
    }
    if (children.length > MAX_CHILDREN) {
      children.splice(0, children.length - MAX_CHILDREN);
    }
  }
  return { time: now, origin: settings.origin, particles, children };
}

// ---- 描く ----

/** スプライトシート粒のコマ選択モード。 */
export type CellMode = "random" | "life" | "index";

export interface DrawSettings {
  scaleStart: number;
  scaleEnd: number;
  scalePeak?: number;
  scaleJitter: number;
  fadeIn: number;
  fadeOut: number;
  twinkle?: number;
  align: boolean;
  /** 速度に応じて進行方向へ引き伸ばす倍率（0 で伸ばさない）。 */
  velocityStretch?: number;
  angleJitter: number;
  spin: number;
  colorOverLife?: Gradient;
  hueJitter?: number;
  valueJitter?: number;
  cellCols?: number;
  cellRows?: number;
  cellMode?: CellMode;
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
  /** 年齢に応じた乗算色（プリマルチプライド RGBA）。 */
  tint: Rgba;
  /** 色相のずれ（−0.5〜0.5。1 周を 1.0 とする）。 */
  hueShift: number;
  /** 明度の倍率（0〜1）。 */
  brightness: number;
  /** スプライトシート粒のコマ番号（0 始まり）。 */
  cell: number;
  /** 速度による進行方向への引き伸ばし倍率（1 以上）。 */
  stretch: number;
}

function pickCell(index: number, h: number, age: number, draw: DrawSettings): number {
  const total = Math.max(1, (draw.cellCols ?? 1) * (draw.cellRows ?? 1));
  if (total <= 1) return 0;
  if (draw.cellMode === "life") return Math.min(total - 1, Math.max(0, Math.floor(age * total)));
  if (draw.cellMode === "index") return ((index % total) + total) % total;
  return hash(h + 0x5f3759df) % total;
}

const WHITE: Rgba = [1, 1, 1, 1];

/** グラデーションの位置 x（0〜1）の色（プリマルチプライド RGBA）を補間して返す。 */
export function sampleGradient(gradient: Gradient, x: number): Rgba {
  const stops = gradient.stops;
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (x <= first.pos) return first.color;
  if (x >= last.pos) return last.color;
  let index = 0;
  for (let k = 0; k < stops.length; k++) {
    if (stops[k]!.pos <= x) index = k;
  }
  const a = stops[index]!;
  const b = stops[index + 1]!;
  const u = b.pos > a.pos ? (x - a.pos) / (b.pos - a.pos) : 0;
  return [
    a.color[0] + (b.color[0] - a.color[0]) * u,
    a.color[1] + (b.color[1] - a.color[1]) * u,
    a.color[2] + (b.color[2] - a.color[2]) * u,
    a.color[3] + (b.color[3] - a.color[3]) * u,
  ];
}

/** 今の状態から、描く粒を作る。番号の順。見えない粒（透明、大きさが 0）は含まない。 */
export function sprites(state: SimState, draw: DrawSettings): Sprite[] {
  const now = state.time;
  if (now === null) return [];
  const seedHash = hash(draw.seed);
  const scalePeak = draw.scalePeak ?? 0;
  const twinkle = draw.twinkle ?? 0;
  const hueJitter = draw.hueJitter ?? 0;
  const valueJitter = draw.valueJitter ?? 0;
  const result: Sprite[] = [];
  for (const particle of state.particles) {
    const h = hash(particle.index + seedHash);
    const elapsed = now - particle.born;
    // 年齢。0 で出て、1 で消える。
    const age = elapsed / particle.life;
    if (age < 0 || age >= 1 - EPSILON) continue;
    const baseFade = Math.min(draw.fadeIn > 0 ? age / draw.fadeIn : 1, draw.fadeOut > 0 ? (1 - age) / draw.fadeOut : 1, 1);
    const twinkleFactor = twinkle > 0 ? 1 - twinkle * 0.5 * (1 - Math.cos(Math.PI * 2 * (2 * age + random(h, 9)))) : 1;
    const opacity = baseFade * twinkleFactor;
    const baseScale = mix(draw.scaleStart, draw.scaleEnd, age) + (scalePeak > 0 ? scalePeak * Math.sin(Math.PI * age) : 0);
    const size = baseScale * (1 - draw.scaleJitter * random(h, 1));
    if (opacity <= 0 || size <= 0) continue;
    const velocityStretch = draw.velocityStretch ?? 0;
    const speed = velocityStretch > 0 ? Math.hypot(particle.vx, particle.vy) : 0;
    const stretch = velocityStretch > 0 ? Math.min(8, 1 + speed * velocityStretch) : 1;
    const useAlign = draw.align || velocityStretch > 0;
    const angle = (useAlign ? particle.heading : 0) + draw.angleJitter * (random(h, 7) - 0.5) + draw.spin * (2 * random(h, 8) - 1) * elapsed;
    const tint = draw.colorOverLife ? sampleGradient(draw.colorOverLife, age) : WHITE;
    const hueShift = hueJitter > 0 ? ((random(h, 10) * 2 - 1) * hueJitter) / 360 : 0;
    const brightness = valueJitter > 0 ? 1 - valueJitter * random(h, 11) : 1;
    const cell = pickCell(particle.index, h, age, draw);
    result.push({ index: particle.index, born: particle.born, heading: particle.heading, x: particle.x, y: particle.y, size, opacity, angle, tint, hueShift, brightness, cell, stretch });
  }
  return result;
}

/** 今の状態から、描く子粒を作る（Wave 3）。発火直後から見えるように fadeIn は 0 とする。 */
export function childSprites(state: SimState, draw: DrawSettings): Sprite[] {
  const now = state.time;
  if (now === null || state.children.length === 0) return [];
  const seedHash = hash(draw.seed + 0x2c1b3c6d);
  const twinkle = draw.twinkle ?? 0;
  const hueJitter = draw.hueJitter ?? 0;
  const valueJitter = draw.valueJitter ?? 0;
  const result: Sprite[] = [];
  for (const child of state.children) {
    const h = hash(child.index + seedHash);
    const elapsed = now - child.born;
    const age = elapsed / child.life;
    if (age < 0 || age >= 1 - EPSILON) continue;
    const baseFade = draw.fadeOut > 0 ? Math.min((1 - age) / draw.fadeOut, 1) : 1;
    const twinkleFactor = twinkle > 0 ? 1 - twinkle * 0.5 * (1 - Math.cos(Math.PI * 2 * (2 * age + random(h, 9)))) : 1;
    const opacity = baseFade * twinkleFactor;
    const size = mix(draw.scaleStart, draw.scaleEnd, age) * (1 - draw.scaleJitter * random(h, 1));
    if (opacity <= 0 || size <= 0) continue;
    const velocityStretch = draw.velocityStretch ?? 0;
    const speed = velocityStretch > 0 ? Math.hypot(child.vx, child.vy) : 0;
    const stretch = velocityStretch > 0 ? Math.min(8, 1 + speed * velocityStretch) : 1;
    const useAlign = draw.align || velocityStretch > 0;
    const angle = (useAlign ? child.heading : 0) + draw.angleJitter * (random(h, 7) - 0.5) + draw.spin * (2 * random(h, 8) - 1) * elapsed;
    const tint = draw.colorOverLife ? sampleGradient(draw.colorOverLife, age) : WHITE;
    const hueShift = hueJitter > 0 ? ((random(h, 10) * 2 - 1) * hueJitter) / 360 : 0;
    const brightness = valueJitter > 0 ? 1 - valueJitter * random(h, 11) : 1;
    const cell = pickCell(child.index, h, age, draw);
    result.push({ index: child.index, born: child.born, heading: child.heading, x: child.x, y: child.y, size, opacity, angle, tint, hueShift, brightness, cell, stretch });
  }
  return result;
}
