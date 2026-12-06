// 値の解決。フレームごとに、パラメータを具体的な値にする（SPEC 3 章、4 章、6 章）。

import { ease } from "./easing";
import { evalAst, evalColorAst, type FrameTime } from "./expr";
import type { CompiledNode, Gradient, Lerpable, ResolvedValue, ValueExpr } from "./types";

/** フレーム番号から正規化時間 t を求める（SPEC 4 章）。 */
export function frameTime(frame: number, frames: number, loop: boolean): number {
  if (frames <= 1) return 0;
  return loop ? frame / frames : frame / (frames - 1);
}

/** あるフレームで、式が使える時間（t、frame、frames）。 */
export function timeAt(frame: number, canvas: { frames: number; loop: boolean }): FrameTime {
  return { t: frameTime(frame, canvas.frames, canvas.loop), frame, frames: canvas.frames };
}

function lerp(a: Lerpable, b: Lerpable, u: number): Lerpable {
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * u;
  if (typeof a !== "number" && typeof b !== "number") {
    // 色（プリマルチプライド RGBA の 4 要素）は、はみ出すイージング（outBack など）でも 0〜1 の範囲を保つ。
    const k = a.length === 4 ? Math.min(1, Math.max(0, u)) : u;
    return a.map((value, i) => value + ((b[i] ?? value) - value) * k);
  }
  // 検証で from と to の型をそろえてあるので、ここには来ない。
  throw new Error("補間する 2 つの値の型が違います。");
}

function noLocal(name: string): number {
  throw new Error(`式が "${name}" を参照していますが、同じノードのパラメータの値が渡されていません。`);
}

/**
 * 1 つの値を、時刻 t での具体的な値にする。
 * local は、式（SPEC 3.4）が同じノードの別のパラメータを参照したときに、その値を返す。
 */
export function evalExpr(expr: ValueExpr, time: number | FrameTime, local: (name: string) => number = noLocal): ResolvedValue {
  // 数値だけを渡されたときは t として扱う。tween と keys は t だけで決まる。
  const at = typeof time === "number" ? { t: time, frame: 0, frames: 1 } : time;
  const { t } = at;
  switch (expr.kind) {
    case "const":
      return expr.value;
    case "gradient":
      return expr.gradient;
    case "file":
      return expr.file;
    case "expr": {
      const values = expr.parts.map((part) => evalAst(part, at, local));
      return values.length === 1 ? values[0]! : values;
    }
    case "colorExpr":
      return evalColorAst(expr.color, at, local);
    case "tween": {
      const u = Math.min(1, Math.max(0, (t - expr.start) / (expr.end - expr.start)));
      return lerp(expr.from, expr.to, ease(expr.ease, u));
    }
    case "keys": {
      const keys = expr.keys;
      const first = keys[0]!;
      const last = keys[keys.length - 1]!;
      if (t <= first[0]) return first[1];
      if (t >= last[0]) return last[1];
      // t 以下の時刻を持つ最後のキー。同じ時刻のキーが続くときは後のものを採る。
      let index = 0;
      for (let i = 0; i < keys.length; i++) {
        if (keys[i]![0] <= t) index = i;
      }
      const [t0, v0, segmentEase] = keys[index]!;
      const [t1, v1] = keys[index + 1]!;
      return lerp(v0, v1, ease(segmentEase ?? expr.ease, (t - t0) / (t1 - t0)));
    }
  }
}

/**
 * ノードの全パラメータを、時刻 t での具体的な値にする。
 * 式が同じノードの別のパラメータを参照していれば、そちらを先に求める（循環は検証で止めてある）。
 */
export function resolveParams(node: CompiledNode, time: number | FrameTime): Record<string, ResolvedValue> {
  const result: Record<string, ResolvedValue> = {};
  const resolving = new Set<string>();
  const resolve = (name: string): ResolvedValue => {
    if (Object.hasOwn(result, name)) return result[name]!;
    const expr = node.params[name];
    if (!expr) throw new Error(`ノード "${node.id}" に "${name}" というパラメータはありません。`);
    if (resolving.has(name)) throw new Error(`ノード "${node.id}" の "${name}" の式が循環しています。`);
    resolving.add(name);
    const value = evalExpr(expr, time, local);
    resolving.delete(name);
    result[name] = value;
    return value;
  };
  const local = (name: string): number => {
    const value = resolve(name);
    if (typeof value !== "number") throw new Error(`ノード "${node.id}" の "${name}" は数値ではないので、式では使えません。`);
    return value;
  };
  for (const name of Object.keys(node.params)) resolve(name);
  return result;
}

/**
 * グラデーションを RGBA（プリマルチプライド、float）の表にする。
 * 表の i 番目は位置 i / (size − 1) の色。値は size × 4 個。
 */
export function gradientLut(gradient: Gradient, size = 256): Float32Array {
  const stops = gradient.stops;
  const lut = new Float32Array(size * 4);
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  for (let i = 0; i < size; i++) {
    const x = size === 1 ? 0 : i / (size - 1);
    let color: readonly number[];
    if (x <= first.pos) {
      color = first.color;
    } else if (x >= last.pos) {
      color = last.color;
    } else {
      let index = 0;
      for (let k = 0; k < stops.length; k++) {
        if (stops[k]!.pos <= x) index = k;
      }
      const a = stops[index]!;
      const b = stops[index + 1]!;
      const u = (x - a.pos) / (b.pos - a.pos);
      color = a.color.map((value, c) => value + (b.color[c]! - value) * u);
    }
    lut.set(color, i * 4);
  }
  return lut;
}
