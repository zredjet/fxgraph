// WebGPU WGSL トランスパイルおよび構造検証ヘルパー（Wave 22）。
// shaderExport.ts が生成するステートレス GLSL ES 3.00 ブロックを WebGPU WGSL へ変換し、
// 構造・uniform 整合性・禁止 GLSL 構文の残存を静的に検証する。

import type { ShaderUniformMeta } from "./shaderExport";

export interface WgslValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly uniformsChecked: number;
  readonly bindings: number;
}

const GLSL_TO_WGSL_TYPE: Record<string, string> = {
  float: "f32",
  int: "i32",
  uint: "u32",
  bool: "bool",
  vec2: "vec2<f32>",
  vec3: "vec3<f32>",
  vec4: "vec4<f32>",
  ivec2: "vec2<i32>",
  ivec3: "vec3<i32>",
  ivec4: "vec4<i32>",
  uvec2: "vec2<u32>",
  uvec3: "vec3<u32>",
  uvec4: "vec4<u32>",
  bvec2: "vec2<bool>",
  bvec3: "vec3<bool>",
  bvec4: "vec4<bool>",
  mat2: "mat2x2<f32>",
  mat3: "mat3x3<f32>",
  void: "",
};

const CALL_RENAME: Record<string, string> = {
  float: "f32",
  int: "i32",
  uint: "u32",
  vec2: "vec2<f32>",
  vec3: "vec3<f32>",
  vec4: "vec4<f32>",
  ivec2: "vec2<i32>",
  ivec3: "vec3<i32>",
  ivec4: "vec4<i32>",
  uvec2: "vec2<u32>",
  uvec3: "vec3<u32>",
  uvec4: "vec4<u32>",
  bvec2: "vec2<bool>",
  bvec3: "vec3<bool>",
  bvec4: "vec4<bool>",
  mat2: "mat2x2<f32>",
  mat3: "mat3x3<f32>",
  dFdx: "dpdx",
  dFdy: "dpdy",
  inversesqrt: "inverseSqrt",
};

/** WebGPU WGSL 準拠の共通ヘルパー関数群（引数不変・厳密型・select/atan2 対応）。 */
export const SHARED_HELPERS_WGSL = `
const FX_PI: f32 = 3.14159265358979;

fn fx_scalar(color: vec4<f32>) -> f32 { return dot(color.rgb, vec3<f32>(0.2126, 0.7152, 0.0722)); }
fn fx_shortSide() -> f32 { return min(u_size.x, u_size.y); }
fn fx_unit(uv: vec2<f32>) -> vec2<f32> { return uv * u_size / fx_shortSide(); }
fn fx_unitToUv(v: vec2<f32>) -> vec2<f32> { return v * fx_shortSide() / u_size; }
fn fx_edge(inside: f32, softness: f32) -> f32 {
  if (softness > 0.0) { return smoothstep(0.0, softness, inside); }
  return select(0.0, 1.0, inside > 0.0);
}
fn fx_rotate(v: vec2<f32>, degreesClockwise: f32) -> vec2<f32> {
  let a: f32 = degreesClockwise * (FX_PI / 180.0);
  let c: f32 = cos(a);
  let s: f32 = sin(a);
  return vec2<f32>(c * v.x - s * v.y, s * v.x + c * v.y);
}
fn fx_straight(color: vec4<f32>) -> vec3<f32> {
  return select(vec3<f32>(0.0), color.rgb / max(color.a, 1e-6), color.a > 0.0);
}
fn fx_premul(color: vec4<f32>) -> vec4<f32> { return vec4<f32>(color.rgb * color.a, color.a); }

fn fx_hash(x_in: u32) -> u32 {
  var x: u32 = x_in;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
fn fx_hash3(p: vec3<i32>, seed: u32) -> u32 {
  return fx_hash(u32(p.x) + fx_hash(u32(p.y) + fx_hash(u32(p.z) + fx_hash(seed))));
}
fn fx_hashToFloat(h: u32) -> f32 { return f32(h >> 8u) / 16777216.0; }
fn fx_hashGradient(h: u32) -> vec3<f32> {
  return vec3<f32>(f32(h & 1023u), f32((h >> 10u) & 1023u), f32((h >> 20u) & 1023u)) / 511.5 - vec3<f32>(1.0);
}

fn fx_gradientNoise(p: vec3<f32>, seed: u32) -> f32 {
  let cell: vec3<f32> = floor(p);
  let f: vec3<f32> = p - cell;
  let i: vec3<i32> = vec3<i32>(cell);
  let w: vec3<f32> = f * f * f * (f * (f * 6.0 - vec3<f32>(15.0)) + vec3<f32>(10.0));
  let n000: f32 = dot(fx_hashGradient(fx_hash3(i, seed)), f);
  let n100: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(1, 0, 0), seed)), f - vec3<f32>(1.0, 0.0, 0.0));
  let n010: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(0, 1, 0), seed)), f - vec3<f32>(0.0, 1.0, 0.0));
  let n110: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(1, 1, 0), seed)), f - vec3<f32>(1.0, 1.0, 0.0));
  let n001: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(0, 0, 1), seed)), f - vec3<f32>(0.0, 0.0, 1.0));
  let n101: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(1, 0, 1), seed)), f - vec3<f32>(1.0, 0.0, 1.0));
  let n011: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(0, 1, 1), seed)), f - vec3<f32>(0.0, 1.0, 1.0));
  let n111: f32 = dot(fx_hashGradient(fx_hash3(i + vec3<i32>(1, 1, 1), seed)), f - vec3<f32>(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, w.x), mix(n010, n110, w.x), w.y), mix(mix(n001, n101, w.x), mix(n011, n111, w.x), w.y), w.z);
}
fn fx_wrapCell(cell: vec3<f32>, period: vec3<f32>) -> vec3<i32> {
  let safe: vec3<f32> = max(period, vec3<f32>(1.0));
  return vec3<i32>(mix(cell, cell - safe * floor(cell / safe), step(vec3<f32>(0.5), period)));
}
fn fx_gradientNoiseTiled(p: vec3<f32>, seed: u32, period: vec3<f32>) -> f32 {
  let cell: vec3<f32> = floor(p);
  let f: vec3<f32> = p - cell;
  let w: vec3<f32> = f * f * f * (f * (f * 6.0 - vec3<f32>(15.0)) + vec3<f32>(10.0));
  let n000: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell, period), seed)), f);
  let n100: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(1.0, 0.0, 0.0), period), seed)), f - vec3<f32>(1.0, 0.0, 0.0));
  let n010: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(0.0, 1.0, 0.0), period), seed)), f - vec3<f32>(0.0, 1.0, 0.0));
  let n110: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(1.0, 1.0, 0.0), period), seed)), f - vec3<f32>(1.0, 1.0, 0.0));
  let n001: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(0.0, 0.0, 1.0), period), seed)), f - vec3<f32>(0.0, 0.0, 1.0));
  let n101: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(1.0, 0.0, 1.0), period), seed)), f - vec3<f32>(1.0, 0.0, 1.0));
  let n011: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(0.0, 1.0, 1.0), period), seed)), f - vec3<f32>(0.0, 1.0, 1.0));
  let n111: f32 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3<f32>(1.0, 1.0, 1.0), period), seed)), f - vec3<f32>(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, w.x), mix(n010, n110, w.x), w.y), mix(mix(n001, n101, w.x), mix(n011, n111, w.x), w.y), w.z);
}
fn fx_fbm(q_in: vec3<f32>, octaves: i32, seed: u32, period_in: vec3<f32>) -> f32 {
  var q: vec3<f32> = q_in;
  var period: vec3<f32> = period_in;
  var sum: f32 = 0.0;
  var amplitude: f32 = 0.5;
  var total: f32 = 0.0;
  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (i >= octaves) { break; }
    sum += amplitude * fx_gradientNoiseTiled(q, seed + u32(i) * 0x9e3779b9u, period);
    total += amplitude;
    amplitude *= 0.5;
    q = vec3<f32>(q.xy * 2.0, q.z);
    period = vec3<f32>(period.xy * 2.0, period.z);
  }
  return clamp(0.5 + 0.5 * 2.8 * sum / max(total, 1e-6), 0.0, 1.0);
}

fn fx_ease_inQuad(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return x * x; }
fn fx_ease_outQuad(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x); }
fn fx_ease_inOutQuad(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return select(1.0 - pow(-2.0 * x + 2.0, 2.0) * 0.5, 2.0 * x * x, x < 0.5); }
fn fx_ease_inCubic(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return x * x * x; }
fn fx_ease_outCubic(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return 1.0 - pow(1.0 - x, 3.0); }
fn fx_ease_inOutCubic(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return select(1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5, 4.0 * x * x * x, x < 0.5); }
fn fx_ease_inExpo(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return select(pow(2.0, 10.0 * x - 10.0), 0.0, x == 0.0); }
fn fx_ease_outExpo(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return select(1.0 - pow(2.0, -10.0 * x), 1.0, x == 1.0); }
fn fx_ease_inBack(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); return 2.70158 * x * x * x - 1.70158 * x * x; }
fn fx_ease_outBack(x_in: f32) -> f32 { let x = clamp(x_in, 0.0, 1.0); let d = x - 1.0; return 1.0 + 2.70158 * d * d * d + 1.70158 * d * d; }
fn fx_ease_outElastic(x_in: f32) -> f32 {
  let x = clamp(x_in, 0.0, 1.0);
  return select(pow(2.0, -10.0 * x) * sin((x * 10.0 - 0.75) * (2.0 * FX_PI / 3.0)) + 1.0, x, x == 0.0 || x == 1.0);
}
fn fx_ease_outBounce(x_in: f32) -> f32 {
  var x = clamp(x_in, 0.0, 1.0);
  let n1: f32 = 7.5625;
  let d1: f32 = 2.75;
  if (x < 1.0 / d1) { return n1 * x * x; }
  if (x < 2.0 / d1) { x -= 1.5 / d1; return n1 * x * x + 0.75; }
  if (x < 2.5 / d1) { x -= 2.25 / d1; return n1 * x * x + 0.9375; }
  x -= 2.625 / d1;
  return n1 * x * x + 0.984375;
}
fn fx_ease_spring(x_in: f32) -> f32 {
  let x = clamp(x_in, 0.0, 1.0);
  if (x <= 0.0) { return 0.0; }
  if (x >= 1.0) { return 1.0; }
  let norm = 1.0 - exp(-6.5) * cos(FX_PI * 2.5);
  return (1.0 - exp(-6.5 * x) * cos(x * FX_PI * 2.5)) / norm;
}
fn fx_ease_bezier(x_in: f32, x1: f32, y1: f32, x2: f32, y2: f32) -> f32 {
  let x = clamp(x_in, 0.0, 1.0);
  var t: f32 = x;
  for (var i: i32 = 0; i < 6; i = i + 1) {
    let u = 1.0 - t;
    let cx = 3.0 * u * u * t * x1 + 3.0 * u * t * t * x2 + t * t * t;
    let dx = 3.0 * u * u * x1 + 6.0 * u * t * (x2 - x1) + 3.0 * t * t * (1.0 - x2);
    t = clamp(t - (cx - x) / max(abs(dx), 1e-4), 0.0, 1.0);
  }
  let u = 1.0 - t;
  return 3.0 * u * u * t * y1 + 3.0 * u * t * t * y2 + t * t * t;
}

fn fx_rgbToHsv(c: vec3<f32>) -> vec3<f32> {
  let cmax = max(c.r, max(c.g, c.b));
  let cmin = min(c.r, min(c.g, c.b));
  let d = cmax - cmin;
  var h: f32 = 0.0;
  if (d > 1e-6) {
    if (cmax == c.r) {
      let raw = (c.g - c.b) / d;
      h = (raw - 6.0 * floor(raw / 6.0)) / 6.0;
    } else if (cmax == c.g) {
      h = ((c.b - c.r) / d + 2.0) / 6.0;
    } else {
      h = ((c.r - c.g) / d + 4.0) / 6.0;
    }
  }
  let s = select(0.0, d / cmax, cmax > 1e-6);
  return vec3<f32>(h, s, cmax);
}
fn fx_hsvToRgb(hsv: vec3<f32>) -> vec3<f32> {
  let h = (hsv.x - floor(hsv.x)) * 6.0;
  let c = hsv.z * hsv.y;
  let hp2 = h - 2.0 * floor(h / 2.0);
  let x = c * (1.0 - abs(hp2 - 1.0));
  var rgb: vec3<f32>;
  if (h < 1.0) { rgb = vec3<f32>(c, x, 0.0); }
  else if (h < 2.0) { rgb = vec3<f32>(x, c, 0.0); }
  else if (h < 3.0) { rgb = vec3<f32>(0.0, c, x); }
  else if (h < 4.0) { rgb = vec3<f32>(0.0, x, c); }
  else if (h < 5.0) { rgb = vec3<f32>(x, 0.0, c); }
  else { rgb = vec3<f32>(c, 0.0, x); }
  return rgb + vec3<f32>(hsv.z - c);
}
fn fx_col_darken(c: vec4<f32>, a: f32) -> vec4<f32> { return vec4<f32>(c.rgb * (1.0 - a), c.a); }
fn fx_col_lighten(c: vec4<f32>, a: f32) -> vec4<f32> { return vec4<f32>(mix(c.rgb, vec3<f32>(c.a), a), c.a); }
fn fx_col_hue(c: vec4<f32>, deg: f32) -> vec4<f32> {
  if (c.a <= 0.0) { return c; }
  let hsv = fx_rgbToHsv(c.rgb / c.a);
  let turned = hsv.x + deg / 360.0;
  let r = fx_hsvToRgb(vec3<f32>(turned - floor(turned), hsv.y, hsv.z));
  return vec4<f32>(r * c.a, c.a);
}
fn fx_col_saturate(c: vec4<f32>, m: f32) -> vec4<f32> {
  if (c.a <= 0.0) { return c; }
  let hsv = fx_rgbToHsv(c.rgb / c.a);
  let r = fx_hsvToRgb(vec3<f32>(hsv.x, clamp(hsv.y * m, 0.0, 1.0), hsv.z));
  return vec4<f32>(r * c.a, c.a);
}
fn fx_col_hsl(h: f32, s: f32, l: f32) -> vec4<f32> {
  let c = (1.0 - abs(2.0 * l - 1.0)) * clamp(s, 0.0, 1.0);
  let h6 = h / 60.0;
  let hp = h6 - 6.0 * floor(h6 / 6.0);
  let hp2 = hp - 2.0 * floor(hp / 2.0);
  let x = c * (1.0 - abs(hp2 - 1.0));
  var rgb: vec3<f32>;
  if (hp < 1.0) { rgb = vec3<f32>(c, x, 0.0); }
  else if (hp < 2.0) { rgb = vec3<f32>(x, c, 0.0); }
  else if (hp < 3.0) { rgb = vec3<f32>(0.0, c, x); }
  else if (hp < 4.0) { rgb = vec3<f32>(0.0, x, c); }
  else if (hp < 5.0) { rgb = vec3<f32>(x, 0.0, c); }
  else { rgb = vec3<f32>(c, 0.0, x); }
  return vec4<f32>(clamp(rgb + vec3<f32>(l - c * 0.5), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

export function wgslPxScaleHelpers(refShortLit: string): string {
  return `
fn fx_pxScale() -> f32 { return fx_shortSide() / ${refShortLit}; }
fn fx_scalePx(v: f32, minVal: f32) -> f32 {
  return select(select(v * fx_pxScale(), max(minVal, v * fx_pxScale()), minVal > 0.0 && v > 0.0), 0.0, v == 0.0);
}
`;
}

function stripLineComments(code: string): string {
  return code
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("//");
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join("\n");
}

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let angle = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "<" && depth === 0 && /(?:vec[234]|mat[23]x[23]|array)$/.test(input.slice(Math.max(0, i - 6), i))) angle++;
    else if (ch === ">" && angle > 0) angle--;
    else if (ch === sep && depth === 0 && angle === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function findMatchingParen(s: string, openIdx: number): number {
  let depth = 1;
  for (let i = openIdx + 1; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return s.length - 1;
}

function findMatchingBrace(s: string, openIdx: number): number {
  let depth = 1;
  for (let i = openIdx + 1; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return s.length - 1;
}

function parseWgslVecType(t: string | undefined): { dim: 1 | 2 | 3 | 4; elem: "f32" | "i32" | "u32" } | null {
  if (!t) return null;
  const m = /^vec([234])<(f32|i32|u32)>$/.exec(t);
  if (m) return { dim: Number(m[1]) as 2 | 3 | 4, elem: m[2] as "f32" | "i32" | "u32" };
  if (t === "f32" || t === "i32" || t === "u32") return { dim: 1, elem: t };
  return null;
}

/** 単純な型推論（ベクトルの次元 1〜4 を返す。スカラー昇格判定用）。 */
function inferVecDim(expr: string, env: ReadonlyMap<string, string>): { dim: 1 | 2 | 3 | 4; elem: "f32" | "i32" | "u32" } {
  const s = expr.trim();
  if (!s) return { dim: 1, elem: "f32" };
  // 外側の括弧を剥がす
  if (s.startsWith("(") && findMatchingParen(s, 0) === s.length - 1) {
    return inferVecDim(s.slice(1, -1), env);
  }
  // トップレベルの二項演算（+ - * /）をスウィズルより先に判定する（例: `src.rgb / src.a` が `.a` でスカラー誤認されるのを防ぐ）
  let opDepth = 0;
  let opAngle = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(" || ch === "[") opDepth++;
    else if (ch === ")" || ch === "]") opDepth = Math.max(0, opDepth - 1);
    else if (ch === "<" && opDepth === 0 && /(?:vec[234]|mat[23]x[23]|array)$/.test(s.slice(Math.max(0, i - 6), i))) opAngle++;
    else if (ch === ">" && opAngle > 0) opAngle--;
    else if (opDepth === 0 && opAngle === 0 && (ch === "+" || ch === "-" || ch === "*" || ch === "/")) {
      if ((ch === "+" || ch === "-") && (i === 0 || /[+\-*/(,=<>!&|eE?:]/.test(s[i - 1]!))) continue;
      const l = inferVecDim(s.slice(0, i), env);
      const r = inferVecDim(s.slice(i + 1), env);
      if (l.dim > 1) return l;
      if (r.dim > 1) return r;
      if (l.elem !== "f32") return l;
      return r;
    }
  }
  // vecN<T>(...) コンストラクタ
  const vecCtor = /^(?:vec([234])<(f32|i32|u32)>|vec([234])|ivec([234])|uvec([234]))\s*\(/.exec(s);
  if (vecCtor && findMatchingParen(s, s.indexOf("(")) === s.length - 1) {
    const dim = Number(vecCtor[1] ?? vecCtor[3] ?? vecCtor[4] ?? vecCtor[5]) as 2 | 3 | 4;
    const elem = vecCtor[2] ? (vecCtor[2] as "f32" | "i32" | "u32") : vecCtor[4] ? "i32" : vecCtor[5] ? "u32" : "f32";
    return { dim, elem };
  }
  // 配列要素参照 `arr[idx]`
  const idxMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*\[[\s\S]+\]$/.exec(s);
  if (idxMatch) {
    const arrType = env.get(idxMatch[1]!);
    const elemMatch = arrType ? /^array<([^,>]+),\s*\d+>$/.exec(arrType) : null;
    const parsed = parseWgslVecType(elemMatch?.[1]?.trim());
    if (parsed) return parsed;
  }
  // 末尾スウィズル（例: c.rgb, uv.xy, p.x）— ベース式の要素型も引き継ぐ
  const swiz = /^([\s\S]+)\.([xyzwrgba]{1,4})$/.exec(s);
  if (swiz) {
    const baseInfo = inferVecDim(swiz[1]!, env);
    const len = swiz[2]!.length as 1 | 2 | 3 | 4;
    return { dim: len, elem: baseInfo.elem };
  }
  // 識別子
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s)) {
    const parsed = parseWgslVecType(env.get(s));
    if (parsed) return parsed;
    return { dim: 1, elem: "f32" };
  }
  // 既知の関数呼び出し
  const fnCall = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/.exec(s);
  if (fnCall && findMatchingParen(s, s.indexOf("(")) === s.length - 1) {
    const fn = fnCall[1]!;
    if (
      fn.startsWith("fx_eval_") ||
      fn.startsWith("fx_grad_") ||
      fn.startsWith("fx_col_") ||
      fn === "fx_premul" ||
      fn === "textureSample" ||
      fn === "textureSampleLevel"
    ) {
      return { dim: 4, elem: "f32" };
    }
    if (fn === "fx_straight" || fn === "fx_hashGradient" || fn === "fx_rgbToHsv" || fn === "fx_hsvToRgb" || fn === "cross") {
      return { dim: 3, elem: "f32" };
    }
    if (fn === "fx_unit" || fn === "fx_unitToUv" || fn === "fx_rotate") return { dim: 2, elem: "f32" };
    if (fn === "length" || fn === "dot" || fn === "distance" || fn === "fx_scalar" || fn === "fx_edge" || fn === "f32") {
      return { dim: 1, elem: "f32" };
    }
    if (fn === "i32") return { dim: 1, elem: "i32" };
    if (fn === "u32") return { dim: 1, elem: "u32" };
    const knownFnRet = parseWgslVecType(env.get(`__fn__${fn}`));
    if (knownFnRet) return knownFnRet;
    if (
      fn === "abs" ||
      fn === "floor" ||
      fn === "ceil" ||
      fn === "round" ||
      fn === "trunc" ||
      fn === "fract" ||
      fn === "sign" ||
      fn === "sin" ||
      fn === "cos" ||
      fn === "tan" ||
      fn === "asin" ||
      fn === "acos" ||
      fn === "atan" ||
      fn === "atan2" ||
      fn === "sqrt" ||
      fn === "inverseSqrt" ||
      fn === "exp" ||
      fn === "exp2" ||
      fn === "log" ||
      fn === "log2" ||
      fn === "pow" ||
      fn === "normalize" ||
      fn === "reflect" ||
      fn === "min" ||
      fn === "max" ||
      fn === "clamp" ||
      fn === "mix" ||
      fn === "select" ||
      fn === "step" ||
      fn === "smoothstep"
    ) {
      const inner = s.slice(s.indexOf("(") + 1, -1);
      const args = splitTopLevel(inner, ",");
      for (const a of args) {
        const d = inferVecDim(a, env);
        if (d.dim > 1) return d;
      }
      return { dim: 1, elem: "f32" };
    }
  }
  return { dim: 1, elem: "f32" };
}

function promoteToVec(expr: string, dim: 2 | 3 | 4, elem: "f32" | "i32" | "u32", env: ReadonlyMap<string, string>): string {
  const cur = inferVecDim(expr, env);
  if (cur.dim === dim) return expr;
  return `vec${dim}<${elem}>(${expr.trim()})`;
}

/** 括弧・ネスト対応の三項演算子 `cond ? a : b` → `select(b, a, cond)` 書き換え。 */
function rewriteTernary(expr: string): string {
  const s = expr.trim();
  if (!s.includes("?")) return expr;

  // トップレベルの `?` と対応する `:` を探す
  let depth = 0;
  let qIdx = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "?" && depth === 0) {
      qIdx = i;
      break;
    }
  }
  if (qIdx < 0) {
    // 括弧の内部に三項演算子がある
    let out = "";
    let i = 0;
    while (i < expr.length) {
      if (expr[i] === "(") {
        const end = findMatchingParen(expr, i);
        const inner = expr.slice(i + 1, end);
        // カンマ区切り引数ごとに個別に三項演算子を書き換える
        const args = splitTopLevel(inner, ",").map((a) => rewriteTernary(a));
        out += `(${args.join(", ")})`;
        i = end + 1;
      } else {
        out += expr[i]!;
        i++;
      }
    }
    return out;
  }

  let nested = 0;
  let colonIdx = -1;
  depth = 0;
  for (let i = qIdx + 1; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (ch === "?") nested++;
      else if (ch === ":") {
        if (nested === 0) {
          colonIdx = i;
          break;
        }
        nested--;
      }
    }
  }
  if (colonIdx < 0) return expr;

  const cond = rewriteTernary(s.slice(0, qIdx).trim());
  const truePart = rewriteTernary(s.slice(qIdx + 1, colonIdx).trim());
  const falsePart = rewriteTernary(s.slice(colonIdx + 1).trim());
  return `select(${falsePart}, ${truePart}, ${cond})`;
}

/** 関数呼び出し名・引数の変換（mod, atan2, radians, textureSample, vecN 昇格）。 */
function rewriteCalls(expr: string, env: ReadonlyMap<string, string>): string {
  let out = "";
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i + 1;
      while (j < expr.length && /[a-zA-Z0-9_]/.test(expr[j]!)) j++;
      const ident = expr.slice(i, j);
      let k = j;
      while (k < expr.length && expr[k] === " ") k++;
      // GLSL 配列コンストラクタ `vec2[4](...)` / `float[16](...)` → `array<vec2<f32>, 4>(...)`
      if (expr[k] === "[" && ident in GLSL_TO_WGSL_TYPE) {
        const arrCtor = /^\[\s*(\d+)\s*\]\s*\(/.exec(expr.slice(k));
        if (arrCtor) {
          const openP = k + arrCtor[0].length - 1;
          const closeIdx = findMatchingParen(expr, openP);
          const inner = expr.slice(openP + 1, closeIdx);
          const rawArgs = inner.trim() === "" ? [] : splitTopLevel(inner, ",");
          const args = rawArgs.map((a) => rewriteExpr(a.trim(), env));
          const wgslElem = GLSL_TO_WGSL_TYPE[ident]!;
          out += `array<${wgslElem}, ${arrCtor[1]!}>(${args.join(", ")})`;
          i = closeIdx + 1;
          continue;
        }
      }
      if (expr[k] === "(" && ident !== "if" && ident !== "for" && ident !== "while" && ident !== "switch" && ident !== "return") {
        const closeIdx = findMatchingParen(expr, k);
        const inner = expr.slice(k + 1, closeIdx);
        const rawArgs = inner.trim() === "" ? [] : splitTopLevel(inner, ",");
        const args = rawArgs.map((a) => rewriteExpr(a.trim(), env));
        if (ident === "mod" && args.length === 2) {
          out += `((${args[0]!}) - (${args[1]!}) * floor((${args[0]!}) / (${args[1]!})))`;
        } else if (ident === "atan" && args.length === 2) {
          out += `atan2(${args[0]!}, ${args[1]!})`;
        } else if (ident === "radians" && args.length === 1) {
          out += `((${args[0]!}) * (FX_PI / 180.0))`;
        } else if (ident === "not" && args.length === 1) {
          out += `(!(${args[0]!}))`;
        } else if (ident === "texture" && args.length === 2) {
          // 非一様制御フロー（UV 依存 return / if の内側）でも合法な textureSampleLevel(..., 0.0) を使用する。
          out += `textureSampleLevel(${args[0]!}, ${args[0]!}_sampler, ${args[1]!}, 0.0)`;
        } else if (ident === "min" || ident === "max" || ident === "clamp" || ident === "step" || ident === "smoothstep" || ident === "pow") {
          const dims = args.map((a) => inferVecDim(a, env));
          const vecInfo = dims.find((d) => d.dim > 1);
          const finalArgs = vecInfo
            ? args.map((a) => promoteToVec(a, vecInfo.dim as 2 | 3 | 4, vecInfo.elem, env))
            : args;
          out += `${ident}(${finalArgs.join(", ")})`;
        } else if (ident === "mix" && args.length === 3) {
          const d0 = inferVecDim(args[0]!, env);
          const d1 = inferVecDim(args[1]!, env);
          const vecInfo = d0.dim > 1 ? d0 : d1.dim > 1 ? d1 : null;
          const a0 = vecInfo ? promoteToVec(args[0]!, vecInfo.dim as 2 | 3 | 4, vecInfo.elem, env) : args[0]!;
          const a1 = vecInfo ? promoteToVec(args[1]!, vecInfo.dim as 2 | 3 | 4, vecInfo.elem, env) : args[1]!;
          out += `mix(${a0}, ${a1}, ${args[2]!})`;
        } else if (ident === "select" && args.length === 3) {
          const d0 = inferVecDim(args[0]!, env);
          const d1 = inferVecDim(args[1]!, env);
          const vecInfo = d0.dim > 1 ? d0 : d1.dim > 1 ? d1 : null;
          const a0 = vecInfo ? promoteToVec(args[0]!, vecInfo.dim as 2 | 3 | 4, vecInfo.elem, env) : args[0]!;
          const a1 = vecInfo ? promoteToVec(args[1]!, vecInfo.dim as 2 | 3 | 4, vecInfo.elem, env) : args[1]!;
          out += `select(${a0}, ${a1}, ${args[2]!})`;
        } else {
          const mapped = CALL_RENAME[ident] ?? ident;
          // WGSL 文法では `fn(a < b, c > d)` がテンプレート引数リスト `<...>` と誤解釈されるため、
          // 比較演算 `<` / `>` を含む引数は括弧で包む。
          const safeArgs = args.map((a) => (/[<>]/.test(a) && !/^(?:vec|mat|array)/.test(a) && !(a.startsWith("(") && a.endsWith(")")) ? `(${a})` : a));
          out += `${mapped}(${safeArgs.join(", ")})`;
        }
        i = closeIdx + 1;
        continue;
      }
      out += ident;
      i = j;
      continue;
    }
    if (ch === "(") {
      const closeIdx = findMatchingParen(expr, i);
      const inner = expr.slice(i + 1, closeIdx);
      out += `(${rewriteExpr(inner, env)})`;
      i = closeIdx + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** WGSL で禁止される `vecN<f32> + f32` / `vecN<f32> - f32` を自動昇格する。 */
function promoteVecAddSub(expr: string, env: ReadonlyMap<string, string>): string {
  // 比較・論理演算子を含む場合は各項ごとに処理する
  const terms: { text: string; op: string }[] = [];
  let depth = 0;
  let angle = 0;
  let start = 0;
  let prevOp = "";
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "<" && depth === 0 && /(?:vec[234]|mat[23]x[23]|array)$/.test(expr.slice(Math.max(0, i - 6), i))) angle++;
    else if (ch === ">" && angle > 0) angle--;
    else if (depth === 0 && angle === 0) {
      if ((ch === "+" || ch === "-") && i > start) {
        // 科学表記 1e-5 や単項演算子・論理/比較の直後はスキップ
        const prevNonSpace = expr.slice(start, i).trimEnd();
        const lastCh = prevNonSpace[prevNonSpace.length - 1] ?? "";
        const isSci = /[0-9][eE]$/.test(prevNonSpace) || /^[0-9.]+[eE]$/.test(prevNonSpace);
        if (!isSci && lastCh !== "" && !/[+\-*/(,=<>!&|?:]/.test(lastCh) && expr[i + 1] !== ch && expr[i + 1] !== "=") {
          terms.push({ text: expr.slice(start, i).trim(), op: prevOp });
          prevOp = ch;
          start = i + 1;
        }
      } else if ((ch === "<" || ch === ">" || ch === "=" || ch === "!" || ch === "&" || ch === "|") && expr.slice(i, i + 2) !== "->") {
        // 比較や論理演算がある場合はここでの結合を止める
        return expr;
      }
    }
  }
  if (terms.length === 0) return expr;
  terms.push({ text: expr.slice(start).trim(), op: prevOp });
  const dims = terms.map((t) => inferVecDim(t.text, env));
  const vecInfo = dims.find((d) => d.dim > 1);
  if (!vecInfo) return expr;
  return terms
    .map((t, idx) => {
      const promoted = promoteToVec(t.text, vecInfo.dim as 2 | 3 | 4, vecInfo.elem, env);
      return idx === 0 ? promoted : ` ${t.op} ${promoted}`;
    })
    .join("");
}

function rewriteExpr(expr: string, env: ReadonlyMap<string, string>): string {
  const noTernary = rewriteTernary(expr);
  const rewrittenCalls = rewriteCalls(noTernary, env);
  return promoteVecAddSub(rewrittenCalls, env);
}

/** 括弧なしの `if (...) stmt;` / `else stmt;` / `for (...) stmt;` を `{ stmt; }` で囲む。 */
function wrapBracelessControlFlow(code: string): string {
  let out = "";
  let i = 0;
  const skipWs = (pos: number): number => {
    let p = pos;
    while (p < code.length && /\s/.test(code[p]!)) p++;
    return p;
  };
  const readSingleStmt = (start: number): { stmt: string; next: number } => {
    const p = skipWs(start);
    if (code[p] === "{") {
      const end = findMatchingBrace(code, p);
      return { stmt: wrapBracelessControlFlow(code.slice(p, end + 1)), next: end + 1 };
    }
    // 入れ子の if / for
    const nested = /^(if|for)\b/.exec(code.slice(p));
    if (nested) {
      const openP = code.indexOf("(", p + nested[1]!.length);
      const closeP = findMatchingParen(code, openP);
      const body = readSingleStmt(closeP + 1);
      let full = `${code.slice(p, closeP + 1)} ${body.stmt}`;
      let cur = body.next;
      if (nested[1] === "if") {
        const after = skipWs(cur);
        if (/^else\b/.test(code.slice(after))) {
          const elseBody = readSingleStmt(after + 4);
          full += ` else ${elseBody.stmt}`;
          cur = elseBody.next;
        }
      }
      return { stmt: `{ ${full} }`, next: cur };
    }
    let depth = 0;
    let q = p;
    while (q < code.length) {
      const ch = code[q]!;
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      else if (ch === ";" && depth === 0) {
        return { stmt: `{ ${code.slice(p, q + 1).trim()} }`, next: q + 1 };
      }
      q++;
    }
    return { stmt: `{ ${code.slice(p).trim()} }`, next: code.length };
  };

  while (i < code.length) {
    const sub = code.slice(i);
    const mIfFor = /^(if|for)\s*\(/.exec(sub);
    if (mIfFor && (i === 0 || !/[a-zA-Z0-9_]/.test(code[i - 1]!))) {
      const kw = mIfFor[1]!;
      const openP = i + mIfFor[0].length - 1;
      const closeP = findMatchingParen(code, openP);
      const header = code.slice(i, closeP + 1);
      const nextPos = skipWs(closeP + 1);
      if (code[nextPos] === "{") {
        const closeB = findMatchingBrace(code, nextPos);
        out += `${header} {${wrapBracelessControlFlow(code.slice(nextPos + 1, closeB))}}`;
        i = closeB + 1;
      } else {
        const body = readSingleStmt(nextPos);
        out += `${header} ${body.stmt}`;
        i = body.next;
      }
      void kw;
      continue;
    }
    const mElse = /^else\b/.exec(sub);
    if (mElse && (i === 0 || !/[a-zA-Z0-9_]/.test(code[i - 1]!))) {
      const nextPos = skipWs(i + 4);
      if (/^if\b/.test(code.slice(nextPos))) {
        out += "else ";
        i = nextPos;
      } else if (code[nextPos] === "{") {
        const closeB = findMatchingBrace(code, nextPos);
        out += `else {${wrapBracelessControlFlow(code.slice(nextPos + 1, closeB))}}`;
        i = closeB + 1;
      } else {
        const body = readSingleStmt(nextPos);
        out += `else ${body.stmt}`;
        i = body.next;
      }
      continue;
    }
    out += code[i]!;
    i++;
  }
  return out;
}

const DECL_TYPE_RE = /^(const\s+)?(float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[23])\s+([\s\S]+)$/;

const SWIZ_INDEX: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };
const COMP_NAMES = ["x", "y", "z", "w"] as const;

/** WGSL で禁止される複数成分スウィズル代入（例: `period.xy = cells;`, `outColor.rgb *= dim;`）をベクトル再構築へ変換する。 */
function rewriteMultiSwizzleAssign(lhs: string, op: string, rhs: string, env: ReadonlyMap<string, string>): string | null {
  const m = /^([a-zA-Z_][a-zA-Z0-9_]*)\.([xyzwrgba]{2,4})$/.exec(lhs);
  if (!m) return null;
  const base = m[1]!;
  const swiz = m[2]!;
  const baseType = parseWgslVecType(env.get(base));
  if (!baseType || baseType.dim < 2) return null;
  const indices = [...swiz].map((ch) => SWIZ_INDEX[ch]!);
  const swizDim = swiz.length as 2 | 3 | 4;
  let valExpr = rhs;
  if (op !== "=") {
    const binOp = op[0]!;
    const promotedRhs = binOp === "+" || binOp === "-" ? promoteToVec(rhs, swizDim, baseType.elem, env) : rhs;
    valExpr = `(${lhs} ${binOp} (${promotedRhs}))`;
  } else {
    valExpr = promoteToVec(rhs, swizDim, baseType.elem, env);
  }
  const vecCtor = `vec${baseType.dim}<${baseType.elem}>`;
  // 連番先頭・末尾のよく使うパターン（.xy on vec3, .rgb on vec4, .zw on vec4 等）は 1 行の簡潔な再構築にする
  if (indices.length === baseType.dim && indices.every((v, idx) => v === idx)) {
    return `${base} = ${valExpr};`;
  }
  if (baseType.dim === 3 && indices.length === 2 && indices[0] === 0 && indices[1] === 1) {
    return `${base} = ${vecCtor}(${valExpr}, ${base}.z);`;
  }
  if (baseType.dim === 3 && indices.length === 2 && indices[0] === 1 && indices[1] === 2) {
    return `${base} = ${vecCtor}(${base}.x, ${valExpr});`;
  }
  if (baseType.dim === 4 && indices.length === 3 && indices[0] === 0 && indices[1] === 1 && indices[2] === 2) {
    return `${base} = ${vecCtor}(${valExpr}, ${base}.w);`;
  }
  if (baseType.dim === 4 && indices.length === 2 && indices[0] === 0 && indices[1] === 1) {
    return `${base} = ${vecCtor}(${valExpr}, ${base}.zw);`;
  }
  if (baseType.dim === 4 && indices.length === 2 && indices[0] === 2 && indices[1] === 3) {
    return `${base} = ${vecCtor}(${base}.xy, ${valExpr});`;
  }
  // 汎用: 一時変数 _sw へ 1 回評価して各成分を組み立てる
  const slots: string[] = Array.from({ length: baseType.dim }, (_, ci) => `${base}.${COMP_NAMES[ci]!}`);
  for (let si = 0; si < indices.length; si++) {
    slots[indices[si]!] = `_sw.${COMP_NAMES[si]!}`;
  }
  return `{ let _sw = ${valExpr}; ${base} = ${vecCtor}(${slots.join(", ")}); }`;
}

/** 関数本体（波括弧の内容）をステートメント単位で WGSL へ変換する。 */
function translateBlockBody(rawBody: string, env: Map<string, string>): string {
  const braced = wrapBracelessControlFlow(rawBody);
  let out = "";
  let i = 0;

  while (i < braced.length) {
    const ch = braced[i]!;
    if (/\s/.test(ch)) {
      out += ch;
      i++;
      continue;
    }
    if (ch === "{") {
      const closeB = findMatchingBrace(braced, i);
      const childEnv = new Map(env);
      out += `{${translateBlockBody(braced.slice(i + 1, closeB), childEnv)}}`;
      i = closeB + 1;
      continue;
    }
    if (ch === "}") {
      out += ch;
      i++;
      continue;
    }

    const sub = braced.slice(i);
    // if (...) { ... }
    const mIf = /^if\s*\(/.exec(sub);
    if (mIf) {
      const openP = i + mIf[0].length - 1;
      const closeP = findMatchingParen(braced, openP);
      const cond = rewriteExpr(braced.slice(openP + 1, closeP).trim(), env);
      out += `if (${cond})`;
      i = closeP + 1;
      continue;
    }
    // else
    if (/^else\b/.test(sub)) {
      out += "else";
      i += 4;
      continue;
    }
    // for (init; cond; step)
    const mFor = /^for\s*\(/.exec(sub);
    if (mFor) {
      const openP = i + mFor[0].length - 1;
      const closeP = findMatchingParen(braced, openP);
      const parts = splitTopLevel(braced.slice(openP + 1, closeP), ";");
      const loopEnv = new Map(env);
      const initRaw = (parts[0] ?? "").trim();
      let initOut = initRaw;
      const dm = DECL_TYPE_RE.exec(initRaw);
      if (dm) {
        const wgslT = GLSL_TO_WGSL_TYPE[dm[2]!] ?? dm[2]!;
        const rest = dm[3]!.trim();
        const eqIdx = rest.indexOf("=");
        if (eqIdx > 0) {
          const vName = rest.slice(0, eqIdx).trim();
          const vInit = rewriteExpr(rest.slice(eqIdx + 1).trim(), loopEnv);
          loopEnv.set(vName, wgslT);
          initOut = `var ${vName}: ${wgslT} = ${vInit}`;
        }
      }
      const condOut = rewriteExpr((parts[1] ?? "").trim(), loopEnv);
      const stepRaw = (parts[2] ?? "").trim();
      const stepOut = /^([a-zA-Z_][a-zA-Z0-9_]*)\+\+$/.test(stepRaw)
        ? `${stepRaw.slice(0, -2)} = ${stepRaw.slice(0, -2)} + 1`
        : /^([a-zA-Z_][a-zA-Z0-9_]*)--$/.test(stepRaw)
          ? `${stepRaw.slice(0, -2)} = ${stepRaw.slice(0, -2)} - 1`
          : rewriteExpr(stepRaw, loopEnv);
      out += `for (${initOut}; ${condOut}; ${stepOut})`;
      i = closeP + 1;
      // 次の `{ ... }` を loopEnv で処理する
      while (i < braced.length && /\s/.test(braced[i]!)) {
        out += braced[i]!;
        i++;
      }
      if (braced[i] === "{") {
        const closeB = findMatchingBrace(braced, i);
        out += `{${translateBlockBody(braced.slice(i + 1, closeB), loopEnv)}}`;
        i = closeB + 1;
      }
      continue;
    }

    // 通常ステートメント（`;` まで）
    let depth = 0;
    let end = i;
    while (end < braced.length) {
      const c = braced[end]!;
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
      else if ((c === ";" || c === "}") && depth === 0) break;
      end++;
    }
    const stmt = braced.slice(i, end).trim();
    const hasSemi = braced[end] === ";";
    i = hasSemi ? end + 1 : end;

    if (!stmt) {
      if (hasSemi) out += ";";
      continue;
    }

    // return expr
    const mRet = /^return\b([\s\S]*)$/.exec(stmt);
    if (mRet) {
      const expr = mRet[1]!.trim();
      out += expr ? `return ${rewriteExpr(expr, env)};` : "return;";
      continue;
    }

    // break / continue
    if (stmt === "break" || stmt === "continue") {
      out += `${stmt};`;
      continue;
    }

    // 変数宣言（複数宣言 `float a = 1.0, b = 2.0` を含む）
    const mDecl = DECL_TYPE_RE.exec(stmt);
    if (mDecl) {
      const isConst = Boolean(mDecl[1]);
      const wgslType = GLSL_TO_WGSL_TYPE[mDecl[2]!] ?? mDecl[2]!;
      const declarators = splitTopLevel(mDecl[3]!, ",");
      const rendered: string[] = [];
      for (const rawDecl of declarators) {
        const d = rawDecl.trim();
        if (!d) continue;
        // トップレベルの `=` を探す
        let eqIdx = -1;
        let dDepth = 0;
        for (let p = 0; p < d.length; p++) {
          if (d[p] === "(" || d[p] === "[") dDepth++;
          else if (d[p] === ")" || d[p] === "]") dDepth = Math.max(0, dDepth - 1);
          else if (d[p] === "=" && dDepth === 0) {
            eqIdx = p;
            break;
          }
        }
        if (eqIdx > 0) {
          const rawName = d.slice(0, eqIdx).trim();
          const init = rewriteExpr(d.slice(eqIdx + 1).trim(), env);
          const arrM = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*\[\s*(\d+)\s*\]$/.exec(rawName);
          if (arrM) {
            const arrName = arrM[1]!;
            const arrType = `array<${wgslType}, ${arrM[2]!}>`;
            env.set(arrName, arrType);
            const kw = isConst ? "const" : "var";
            rendered.push(`${kw} ${arrName}: ${arrType} = ${init};`);
          } else {
            env.set(rawName, wgslType);
            const kw = isConst ? "const" : "var";
            rendered.push(`${kw} ${rawName}: ${wgslType} = ${init};`);
          }
        } else {
          const arrM = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*\[\s*(\d+)\s*\]$/.exec(d);
          if (arrM) {
            const arrName = arrM[1]!;
            const arrType = `array<${wgslType}, ${arrM[2]!}>`;
            env.set(arrName, arrType);
            rendered.push(`var ${arrName}: ${arrType};`);
          } else {
            env.set(d, wgslType);
            rendered.push(`var ${d}: ${wgslType};`);
          }
        }
      }
      out += rendered.join(" ");
      continue;
    }

    // 代入文（`lhs = rhs`, `lhs += rhs`, ...）
    const mAssign = /^([a-zA-Z_][a-zA-Z0-9_.\[\]]*)\s*([+\-*/&|^]?=)\s*([\s\S]+)$/.exec(stmt);
    if (mAssign && mAssign[2] !== "==" && mAssign[2] !== "!=" && mAssign[2] !== "<=" && mAssign[2] !== ">=") {
      const lhs = mAssign[1]!;
      const op = mAssign[2]!;
      let rhs = rewriteExpr(mAssign[3]!.trim(), env);
      const swizRewritten = rewriteMultiSwizzleAssign(lhs, op, rhs, env);
      if (swizRewritten) {
        out += swizRewritten;
        continue;
      }
      // `vec += scalar` / `vec -= scalar` の昇格
      if (op === "+=" || op === "-=") {
        const lhsDim = inferVecDim(lhs, env);
        if (lhsDim.dim > 1) {
          rhs = promoteToVec(rhs, lhsDim.dim as 2 | 3 | 4, lhsDim.elem, env);
        }
      }
      out += `${lhs} ${op} ${rhs};`;
      continue;
    }

    out += `${rewriteExpr(stmt, env)}${hasSemi ? ";" : ""}`;
  }

  return out;
}

/**
 * 1 つ以上の GLSL 関数定義を含むブロックを WGSL 関数群へ変換する。
 */
export function translateGlslBlockToWgsl(block: string, globalTypes: Map<string, string>): string {
  const clean = stripLineComments(block).trim();
  if (!clean) return "";
  const out: string[] = [];
  let i = 0;

  while (i < clean.length) {
    while (i < clean.length && /\s/.test(clean[i]!)) i++;
    if (i >= clean.length) break;

    const sub = clean.slice(i);
    const fnMatch = /^(float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[23]|void)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/.exec(sub);
    if (!fnMatch) {
      // 関数外の const 宣言等
      const semi = clean.indexOf(";", i);
      if (semi < 0) break;
      const line = clean.slice(i, semi).trim();
      const env = new Map(globalTypes);
      out.push(translateBlockBody(`${line};`, env).trim());
      // モジュールレベル定数の型を後続ブロックへ引き継ぐ
      for (const [k, v] of env) {
        if (!globalTypes.has(k)) globalTypes.set(k, v);
      }
      i = semi + 1;
      continue;
    }

    const retGlsl = fnMatch[1]!;
    const fnName = fnMatch[2]!;
    const openP = i + fnMatch[0].length - 1;
    const closeP = findMatchingParen(clean, openP);
    let openB = closeP + 1;
    while (openB < clean.length && /\s/.test(clean[openB]!)) openB++;
    if (clean[openB] !== "{") break;
    const closeB = findMatchingBrace(clean, openB);

    const rawParams = clean.slice(openP + 1, closeP).trim();
    const rawBody = clean.slice(openB + 1, closeB);
    const retWgsl = GLSL_TO_WGSL_TYPE[retGlsl] ?? retGlsl;
    if (retWgsl) globalTypes.set(`__fn__${fnName}`, retWgsl);
    const env = new Map(globalTypes);
    const wgslParams: string[] = [];
    const paramShadowCopies: string[] = [];

    if (rawParams && rawParams !== "void") {
      for (const p of splitTopLevel(rawParams, ",")) {
        const pm = /^(?:const\s+)?(?:in\s+)?(float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[23])\s+([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(p.trim());
        if (!pm) continue;
        const pType = GLSL_TO_WGSL_TYPE[pm[1]!] ?? pm[1]!;
        const pName = pm[2]!;
        env.set(pName, pType);
        // WGSL の関数引数は不変のため、関数内で代入される引数だけローカル var へコピーする
        const mutated = new RegExp(`\\b${pName}(?:\\.[xyzwrgba]+)?\\s*(?:[+\\-*/&|^]?=(?!=)|\\+\\+|--)`).test(rawBody);
        if (mutated) {
          wgslParams.push(`${pName}_in: ${pType}`);
          paramShadowCopies.push(`  var ${pName}: ${pType} = ${pName}_in;`);
        } else {
          wgslParams.push(`${pName}: ${pType}`);
        }
      }
    }

    const retSuffix = retWgsl ? ` -> ${retWgsl}` : "";
    const translatedBody = translateBlockBody(rawBody, env);
    const prefixLines = paramShadowCopies.length > 0 ? `\n${paramShadowCopies.join("\n")}` : "";
    out.push(`fn ${fnName}(${wgslParams.join(", ")})${retSuffix} {${prefixLines}\n${translatedBody.trim()}\n}`);
    i = closeB + 1;
  }

  return out.join("\n\n");
}

/**
 * 生成された WGSL コードの構文・括弧バランス・uniform 定義・残存 GLSL 構文を静的に厳密検証する。
 */
export function validateWgslStructure(code: string, expectedUniforms: readonly ShaderUniformMeta[]): WgslValidationResult {
  const errors: string[] = [];
  const stripped = stripLineComments(code);

  // 1. 括弧バランス
  const stack: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "}": "{", "]": "[" };
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (ch === "(" || ch === "{" || ch === "[") stack.push(ch);
    else if (ch === ")" || ch === "}" || ch === "]") {
      if (stack.pop() !== pairs[ch]) {
        errors.push(`括弧の対応が崩れています（文字位置 ${i}: '${ch}'）。`);
        break;
      }
    }
  }
  if (stack.length > 0) errors.push(`閉じられていない括弧が ${stack.length} 個残っています。`);

  // 2. 必須 WGSL 構造
  const structMatch = /struct\s+FxUniforms\s*\{([\s\S]*?)\};/.exec(stripped);
  if (!structMatch) errors.push("`struct FxUniforms { ... };` が見つかりません。");
  if (!/@group\(0\)\s*@binding\(0\)\s*var<uniform>\s+u:\s*FxUniforms;/.test(stripped)) {
    errors.push("`@group(0) @binding(0) var<uniform> u: FxUniforms;` バインディングがありません。");
  }
  if (!/@fragment\s+fn\s+fs_main\s*\(/.test(stripped)) {
    errors.push("`@fragment fn fs_main(...)` エントリポイントがありません。");
  }

  // 3. Uniform 整合性
  const structBody = structMatch?.[1] ?? "";
  let uniformsChecked = 0;
  for (const requiredCore of ["u_size", "u_time", "u_fps", "u_frames", "u_loop"]) {
    if (!new RegExp(`\\b${requiredCore}\\s*:`).test(structBody)) {
      errors.push(`FxUniforms に必須フィールド "${requiredCore}" がありません。`);
    }
  }
  if (/\bbool\b/.test(structBody)) {
    errors.push("WebGPU WGSL の uniform 構造体では bool 型を直接使えません（u32 を使用）。");
  }
  for (const meta of expectedUniforms) {
    uniformsChecked++;
    if (!new RegExp(`\\b${meta.name}\\s*:`).test(structBody)) {
      errors.push(`FxUniforms にパラメータ uniform "${meta.name}"（${meta.paramName}）がありません。`);
    }
  }

  // 4. 変換漏れ GLSL 構文の検出
  const forbidden: readonly [RegExp, string][] = [
    [/#version\b/, "GLSL の #version ディレクティブが残っています。"],
    [/\bprecision\s+highp\b/, "GLSL の precision 宣言が残っています。"],
    [/\buniform\s+(?:float|int|bool|vec[234]|sampler2D)\b/, "GLSL の uniform 宣言が残っています。"],
    [/\bsampler2D\b/, "GLSL の sampler2D 型が残っています。"],
    [/\b(?:float|int|uint)\s+[a-zA-Z_]/, "GLSL のスカラー型宣言が残っています。"],
    [/\b(?:vec|ivec|uvec|bvec)[234]\s*\(/, "GLSL のベクトルコンストラクタが残っています（vecN<T> へ変換が必要）。"],
    [/\bbvec[234]\b/, "GLSL の bvec 型が残っています（vecN<bool> へ変換が必要）。"],
    [/\bnot\s*\(/, "GLSL の not() 呼び出しが残っています（! へ変換が必要）。"],
    [/\b(?:var|let|const)\s+[a-zA-Z_][a-zA-Z0-9_]*\s*\[/, "GLSL 形式の配列宣言が残っています（array<T, N> へ変換が必要）。"],
    [/\b(?:float|int|uint|bool|vec[234]|ivec[234]|uvec[234])\s*\[\s*\d+\s*\]\s*\(/, "GLSL 形式の配列コンストラクタが残っています。"],
    [/\b[a-zA-Z_][a-zA-Z0-9_]*\.[xyzwrgba]{2,4}\s*[+\-*/&|^]?=(?!=)/, "WGSL で禁止される複数成分スウィズル代入が残っています。"],
    [/\btexture\s*\(/, "GLSL の texture() 呼び出しが残っています（textureSampleLevel() へ変換が必要）。"],
    [/\bmod\s*\(/, "GLSL の mod() 呼び出しが残っています。"],
    [/\?/, "GLSL の三項演算子 '?' が残っています（select() へ変換が必要）。"],
  ];
  for (const [re, msg] of forbidden) {
    if (re.test(stripped)) errors.push(msg);
  }

  const bindings = (stripped.match(/@binding\(\d+\)/g) ?? []).length;
  return { ok: errors.length === 0, errors, uniformsChecked, bindings };
}
