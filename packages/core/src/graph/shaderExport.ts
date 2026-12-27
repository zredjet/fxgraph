// ステートレスグラフのネイティブシェーダ直接トランスパイル（Wave 18）。
// 単一パス fragment ノード（および主要マルチパスフィルタの単一パス展開）からなるグラフを
// Godot 4 `.gdshader` / WebGL2・PixiJS GLSL / Unity URP HLSL へ決定的にコンパイルする。

import type { NodeDef, ParamDef } from "../nodes/define";
import { parseColor } from "./color";
import type { ColorAst, ExprAst } from "./expr";
import type { Registry } from "./compile";
import type { CompiledGraph, CompiledNode, EaseSpec, Gradient, JsonObject, JsonValue, Lerpable, ValueExpr } from "./types";

export const SHADER_TARGETS = ["glsl", "godot", "unity"] as const;
export type ShaderTarget = (typeof SHADER_TARGETS)[number];

export interface ShaderUniformMeta {
  readonly name: string;
  readonly paramName: string;
  readonly type: "float" | "int" | "bool" | "vec2" | "vec4";
  readonly defaultValue: number | boolean | readonly number[];
  readonly isColor?: boolean;
  readonly min?: number;
  readonly max?: number;
}

export interface ShaderExportResult {
  readonly ok: true;
  readonly target: ShaderTarget;
  readonly code: string;
  readonly uniforms: readonly ShaderUniformMeta[];
  readonly warnings: readonly string[];
  readonly fusedNodes: number;
}

export interface ShaderExportError {
  readonly ok: false;
  readonly unsupportedNodes: readonly { id: string; type: string; reason: string }[];
  readonly message: string;
}

export type ShaderExportOutput = ShaderExportResult | ShaderExportError;

function safeIdent(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, "_");
}

function fLit(n: number): string {
  if (!Number.isFinite(n)) return "0.0";
  const rounded = Math.round(n * 1e6) / 1e6;
  const s = String(rounded);
  return s.includes(".") || s.includes("e") || s.includes("E") ? s : `${s}.0`;
}

function vecLit(v: Lerpable): string {
  if (typeof v === "number") return fLit(v);
  if (v.length === 2) return `vec2(${fLit(v[0]!)}, ${fLit(v[1]!)})`;
  if (v.length === 4) return `vec4(${fLit(v[0]!)}, ${fLit(v[1]!)}, ${fLit(v[2]!)}, ${fLit(v[3]!)})`;
  return fLit(v[0] ?? 0);
}

function easeCall(ease: EaseSpec, xExpr: string): string {
  if (Array.isArray(ease)) {
    const [x1, y1, x2, y2] = ease;
    return `fx_ease_bezier(${xExpr}, ${fLit(x1)}, ${fLit(y1)}, ${fLit(x2)}, ${fLit(y2)})`;
  }
  switch (ease) {
    case "linear":
      return `clamp(${xExpr}, 0.0, 1.0)`;
    case "inQuad":
      return `fx_ease_inQuad(${xExpr})`;
    case "outQuad":
      return `fx_ease_outQuad(${xExpr})`;
    case "inOutQuad":
      return `fx_ease_inOutQuad(${xExpr})`;
    case "inCubic":
      return `fx_ease_inCubic(${xExpr})`;
    case "outCubic":
      return `fx_ease_outCubic(${xExpr})`;
    case "inOutCubic":
      return `fx_ease_inOutCubic(${xExpr})`;
    case "inExpo":
      return `fx_ease_inExpo(${xExpr})`;
    case "outExpo":
      return `fx_ease_outExpo(${xExpr})`;
    case "inBack":
      return `fx_ease_inBack(${xExpr})`;
    case "outBack":
      return `fx_ease_outBack(${xExpr})`;
    case "outElastic":
      return `fx_ease_outElastic(${xExpr})`;
    case "outBounce":
      return `fx_ease_outBounce(${xExpr})`;
    case "spring":
      return `fx_ease_spring(${xExpr})`;
    case "step":
      return `step(1.0, ${xExpr})`;
    default:
      return `clamp(${xExpr}, 0.0, 1.0)`;
  }
}

function compileExprAst(ast: ExprAst, localPrefix: string): string {
  switch (ast.op) {
    case "num":
      return fLit(ast.value);
    case "t":
      return "u_t";
    case "frame":
      return "float(u_frame)";
    case "frames":
      return "float(u_frames)";
    case "local":
      return `${localPrefix}_${ast.name}`;
    case "neg":
      return `(-(${compileExprAst(ast.arg, localPrefix)}))`;
    case "add":
      return `(${compileExprAst(ast.a, localPrefix)} + ${compileExprAst(ast.b, localPrefix)})`;
    case "sub":
      return `(${compileExprAst(ast.a, localPrefix)} - ${compileExprAst(ast.b, localPrefix)})`;
    case "mul":
      return `(${compileExprAst(ast.a, localPrefix)} * ${compileExprAst(ast.b, localPrefix)})`;
    case "div":
      return `(${compileExprAst(ast.a, localPrefix)} / max(abs(${compileExprAst(ast.b, localPrefix)}), 1e-6) * (${compileExprAst(ast.b, localPrefix)} < 0.0 ? -1.0 : 1.0))`;
    case "call": {
      const a = ast.args.map((arg) => compileExprAst(arg, localPrefix));
      switch (ast.fn) {
        case "min":
          return a.reduce((acc, cur) => `min(${acc}, ${cur})`);
        case "max":
          return a.reduce((acc, cur) => `max(${acc}, ${cur})`);
        case "remap":
          return `mix(${a[3]}, ${a[4]}, (${a[0]} - ${a[1]}) / (${a[2]} - ${a[1]}))`;
        case "pingpong":
          return `(1.0 - abs(mod(${a[0]}, 2.0) - 1.0))`;
        case "atan2":
          return `atan(${a[0]}, ${a[1]})`;
        case "hash":
          return `fx_hashToFloat(fx_hash(uint(floor(${a[0]}))))`;
        default:
          return `${ast.fn}(${a.join(", ")})`;
      }
    }
  }
}

function compileColorAst(ast: ColorAst, localPrefix: string): string {
  switch (ast.op) {
    case "color":
      return vecLit(ast.value);
    case "mix":
      return `mix(${compileColorAst(ast.a, localPrefix)}, ${compileColorAst(ast.b, localPrefix)}, clamp(${compileExprAst(ast.amount, localPrefix)}, 0.0, 1.0))`;
    case "darken":
      return `fx_col_darken(${compileColorAst(ast.color, localPrefix)}, clamp(${compileExprAst(ast.amount, localPrefix)}, 0.0, 1.0))`;
    case "lighten":
      return `fx_col_lighten(${compileColorAst(ast.color, localPrefix)}, clamp(${compileExprAst(ast.amount, localPrefix)}, 0.0, 1.0))`;
    case "alpha":
      return `(${compileColorAst(ast.color, localPrefix)} * clamp(${compileExprAst(ast.amount, localPrefix)}, 0.0, 1.0))`;
    case "hue":
      return `fx_col_hue(${compileColorAst(ast.color, localPrefix)}, ${compileExprAst(ast.amount, localPrefix)})`;
    case "saturate":
      return `fx_col_saturate(${compileColorAst(ast.color, localPrefix)}, ${compileExprAst(ast.amount, localPrefix)})`;
    case "rgb":
      return `vec4(clamp(${compileExprAst(ast.c1, localPrefix)}, 0.0, 1.0), clamp(${compileExprAst(ast.c2, localPrefix)}, 0.0, 1.0), clamp(${compileExprAst(ast.c3, localPrefix)}, 0.0, 1.0), 1.0)`;
    case "hsl":
      return `fx_col_hsl(${compileExprAst(ast.c1, localPrefix)}, ${compileExprAst(ast.c2, localPrefix)}, ${compileExprAst(ast.c3, localPrefix)})`;
  }
}

function compileValueExpr(expr: ValueExpr, def: ParamDef, localPrefix: string, paramOverride?: string): string {
  if (paramOverride) return paramOverride;
  switch (expr.kind) {
    case "const":
      if (def.kind === "bool") return expr.value ? "true" : "false";
      if (def.kind === "int" || def.kind === "enum") return String(Math.trunc(Number(expr.value)));
      return vecLit(expr.value as Lerpable);
    case "tween": {
      const span = Math.max(1e-6, expr.end - expr.start);
      const frac = `clamp((u_t - ${fLit(expr.start)}) / ${fLit(span)}, 0.0, 1.0)`;
      return `mix(${vecLit(expr.from)}, ${vecLit(expr.to)}, ${easeCall(expr.ease, frac)})`;
    }
    case "keys": {
      const ks = expr.keys;
      if (ks.length === 0) return def.kind === "vec2" ? "vec2(0.0)" : def.kind === "color" ? "vec4(0.0)" : "0.0";
      if (ks.length === 1) return vecLit(ks[0]![1]);
      let out = vecLit(ks[ks.length - 1]![1]);
      for (let i = ks.length - 2; i >= 0; i--) {
        const [t0, v0, segEase] = ks[i]!;
        const [t1, v1] = ks[i + 1]!;
        const span = Math.max(1e-6, t1 - t0);
        const frac = `clamp((u_t - ${fLit(t0)}) / ${fLit(span)}, 0.0, 1.0)`;
        const interp = `mix(${vecLit(v0)}, ${vecLit(v1)}, ${easeCall(segEase ?? expr.ease, frac)})`;
        out = `(u_t <= ${fLit(t1)} ? ${interp} : ${out})`;
      }
      return `(u_t <= ${fLit(ks[0]![0])} ? ${vecLit(ks[0]![1])} : ${out})`;
    }
    case "expr":
      if (expr.parts.length === 1) return compileExprAst(expr.parts[0]!, localPrefix);
      return `vec2(${compileExprAst(expr.parts[0]!, localPrefix)}, ${compileExprAst(expr.parts[1]!, localPrefix)})`;
    case "colorExpr":
      return compileColorAst(expr.color, localPrefix);
    case "gradient":
    case "file":
      return "0.0";
  }
}

/**
 * 文字列の色式（`$color`、`darken($color, 0.4)`、`mix($a, #ffffff, 0.5)` 等）から
 * color 型 params の uniform 参照（`fx_premul(u_param_...)`）を含む GLSL 式を組み立てる。
 * color uniform 参照を含まない場合や解析不能な場合は null を返し、コンパイル済み定数にフォールバックする。
 */
function compileRawColorExprWithUniforms(
  raw: string,
  rawParams: ReadonlyMap<string, ShaderUniformMeta>,
  usedUniforms: Map<string, ShaderUniformMeta>,
): string | null {
  const s = raw.trim();
  if (!s.includes("$")) return null;
  let referencedColor = false;

  const splitTopArgs = (inner: string): string[] => {
    const args: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i]!;
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        args.push(inner.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = inner.slice(start).trim();
    if (tail) args.push(tail);
    return args;
  };

  const compileNumArg = (tok: string): string | null => {
    const t = tok.trim();
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t)) return fLit(Number(t));
    if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(t)) {
      const meta = rawParams.get(t.slice(1));
      if (meta && (meta.type === "float" || meta.type === "int")) {
        usedUniforms.set(meta.paramName, meta);
        return meta.type === "int" ? `float(${meta.name})` : meta.name;
      }
    }
    return null;
  };

  const compileCol = (expr: string): string | null => {
    const t = expr.trim();
    if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(t)) {
      const meta = rawParams.get(t.slice(1));
      if (meta && meta.type === "vec4" && meta.isColor) {
        usedUniforms.set(meta.paramName, meta);
        referencedColor = true;
        return `fx_premul(${meta.name})`;
      }
      return null;
    }
    const parsedHex = parseColor(t);
    if (parsedHex) {
      const [r, g, b, a] = parsedHex;
      return vecLit([r * a, g * a, b * a, a]);
    }
    const fnMatch = /^([a-z]+)\((.*)\)$/.exec(t);
    if (!fnMatch) return null;
    const fn = fnMatch[1]!;
    const args = splitTopArgs(fnMatch[2]!);
    if (fn === "darken" && args.length === 2) {
      const c = compileCol(args[0]!);
      const amt = compileNumArg(args[1]!);
      return c && amt ? `fx_col_darken(${c}, clamp(${amt}, 0.0, 1.0))` : null;
    }
    if (fn === "lighten" && args.length === 2) {
      const c = compileCol(args[0]!);
      const amt = compileNumArg(args[1]!);
      return c && amt ? `fx_col_lighten(${c}, clamp(${amt}, 0.0, 1.0))` : null;
    }
    if (fn === "alpha" && args.length === 2) {
      const c = compileCol(args[0]!);
      const amt = compileNumArg(args[1]!);
      return c && amt ? `(${c} * clamp(${amt}, 0.0, 1.0))` : null;
    }
    if (fn === "hue" && args.length === 2) {
      const c = compileCol(args[0]!);
      const deg = compileNumArg(args[1]!);
      return c && deg ? `fx_col_hue(${c}, ${deg})` : null;
    }
    if (fn === "saturate" && args.length === 2) {
      const c = compileCol(args[0]!);
      const mul = compileNumArg(args[1]!);
      return c && mul ? `fx_col_saturate(${c}, ${mul})` : null;
    }
    if (fn === "mix" && args.length === 3) {
      const ca = compileCol(args[0]!);
      const cb = compileCol(args[1]!);
      const amt = compileNumArg(args[2]!);
      return ca && cb && amt ? `mix(${ca}, ${cb}, clamp(${amt}, 0.0, 1.0))` : null;
    }
    return null;
  };

  const compiled = compileCol(s);
  return compiled && referencedColor ? compiled : null;
}

function compileGradientFn(
  fnName: string,
  gradient: Gradient,
  rawStops: JsonValue | undefined,
  rawParams: ReadonlyMap<string, ShaderUniformMeta>,
  usedUniforms: Map<string, ShaderUniformMeta>,
): string {
  const stops = gradient.stops;
  if (stops.length === 0) return `vec4 ${fnName}(float v) { return vec4(0.0); }`;
  // rawStops の各要素から色文字列を取り出し、$color uniform 参照があれば動的に埋め込む
  const rawArr = Array.isArray(rawStops) ? rawStops : null;
  const stopExprs = stops.map((stop, i) => {
    let rawColorStr: string | null = null;
    if (rawArr && rawArr.length === stops.length) {
      const item = rawArr[i];
      if (typeof item === "string") rawColorStr = item;
      else if (Array.isArray(item) && item.length >= 2 && typeof item[1] === "string") rawColorStr = item[1];
    }
    if (rawColorStr) {
      const dyn = compileRawColorExprWithUniforms(rawColorStr, rawParams, usedUniforms);
      if (dyn) return dyn;
    }
    return vecLit(stop.color);
  });

  const lines: string[] = [`vec4 ${fnName}(float v) {`, `  float x = clamp(v, 0.0, 1.0);`];
  lines.push(`  if (x <= ${fLit(stops[0]!.pos)}) return ${stopExprs[0]!};`);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    const span = Math.max(1e-6, b.pos - a.pos);
    lines.push(
      `  if (x <= ${fLit(b.pos)}) return mix(${stopExprs[i]!}, ${stopExprs[i + 1]!}, (x - ${fLit(a.pos)}) / ${fLit(span)});`,
    );
  }
  lines.push(`  return ${stopExprs[stops.length - 1]!};`, `}`);
  return lines.join("\n");
}

function constantName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

/** 複数パスフィルタの代表的なものを単一パス近似 GLSL として展開するマップ。 */
const INLINE_MULTIPASS_FRAGMENTS: Record<string, string> = {
  "filter.blur": /* glsl */ `
vec4 node(vec2 uv) {
  if (u_radiusPx <= 0.1) return texture(u_in, uv);
  vec2 stepUv = (u_radiusPx * 0.5) / u_size;
  vec4 sum = texture(u_in, uv) * 0.22;
  sum += texture(u_in, uv + vec2(stepUv.x, 0.0)) * 0.12;
  sum += texture(u_in, uv - vec2(stepUv.x, 0.0)) * 0.12;
  sum += texture(u_in, uv + vec2(0.0, stepUv.y)) * 0.12;
  sum += texture(u_in, uv - vec2(0.0, stepUv.y)) * 0.12;
  sum += texture(u_in, uv + vec2(stepUv.x, stepUv.y)) * 0.075;
  sum += texture(u_in, uv + vec2(-stepUv.x, stepUv.y)) * 0.075;
  sum += texture(u_in, uv + vec2(stepUv.x, -stepUv.y)) * 0.075;
  sum += texture(u_in, uv + vec2(-stepUv.x, -stepUv.y)) * 0.075;
  return sum;
}
`,
  "filter.glow": /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  if (u_radiusPx <= 0.1 || u_strength <= 0.0) return src;
  vec2 r1 = (u_radiusPx * 0.45) / u_size;
  vec2 r2 = (u_radiusPx * 0.95) / u_size;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 8; i++) {
    float a = float(i) * (FX_PI * 0.25);
    vec2 dir = vec2(cos(a), sin(a));
    vec4 s1 = texture(u_in, uv + dir * r1);
    vec4 s2 = texture(u_in, uv + dir * r2);
    float l1 = max(fx_scalar(s1) - u_threshold, 0.0);
    float l2 = max(fx_scalar(s2) - u_threshold, 0.0);
    acc += s1 * (l1 > 0.0 ? 0.08 : 0.0) + s2 * (l2 > 0.0 ? 0.045 : 0.0);
  }
  vec4 glow = acc * u_strength;
  if (u_color.a > 0.0) {
    vec3 tint = fx_straight(u_color);
    glow = vec4(tint * max(glow.a, fx_scalar(glow)), glow.a);
  }
  if (u_mode == MODE_ONLY) return glow;
  if (u_mode == MODE_BEHIND) return src + glow * (1.0 - clamp(src.a, 0.0, 1.0));
  return src + glow;
}
`,
  "filter.bloom": /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  vec2 r1 = (u_radiusPx * 0.5) / u_size;
  vec2 r2 = (u_radiusPx * 1.1) / u_size;
  vec4 bloom = vec4(0.0);
  for (int i = 0; i < 8; i++) {
    float a = float(i) * (FX_PI * 0.25);
    vec2 dir = vec2(cos(a), sin(a));
    vec4 s1 = texture(u_in, uv + dir * r1);
    vec4 s2 = texture(u_in, uv + dir * r2);
    float w1 = smoothstep(u_threshold, u_threshold + max(u_knee, 0.01), fx_scalar(s1));
    float w2 = smoothstep(u_threshold, u_threshold + max(u_knee, 0.01), fx_scalar(s2));
    bloom += s1 * w1 * 0.085 + s2 * w2 * 0.04;
  }
  return src + bloom * u_strength;
}
`,
  "filter.outline": /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  vec2 r = vec2(u_widthPx) / u_size;
  float maxA = src.a;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * (FX_PI * 0.25);
    maxA = max(maxA, texture(u_in, uv + vec2(cos(a), sin(a)) * r).a);
  }
  float ring = clamp(maxA - src.a, 0.0, 1.0);
  return src + u_color * ring * (1.0 - clamp(src.a, 0.0, 1.0));
}
`,
  "filter.dropShadow": /* glsl */ `
vec4 node(vec2 uv) {
  vec4 src = texture(u_in, uv);
  vec2 shUv = uv - u_offsetPx / max(u_size, vec2(1.0));
  float shA = texture(u_in, shUv).a;
  if (u_radiusPx > 0.0) {
    vec2 rad = vec2(u_radiusPx) / max(u_size, vec2(1.0));
    float accA = shA * 0.36;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * (FX_PI * 0.25);
      accA += texture(u_in, shUv + vec2(cos(a), sin(a)) * rad).a * 0.08;
    }
    shA = accA;
  }
  shA = clamp(shA * u_opacity, 0.0, 1.0);
  vec4 shadow = vec4(fx_straight(u_color) * shA, shA);
  if (u_only) return shadow;
  return src + shadow * (1.0 - clamp(src.a, 0.0, 1.0));
}
`,
  "filter.morphology": /* glsl */ `
float morph_dist(vec2 d, int shape) {
  if (shape == 1) return max(abs(d.x), abs(d.y));
  if (shape == 2) return abs(d.x) + abs(d.y);
  return length(d);
}

vec4 node(vec2 uv) {
  vec4 center = texture(u_in, uv);
  if (u_radiusPx <= 0.0) return center;
  vec2 texel = 1.0 / max(u_size, vec2(1.0));
  float stepPx = u_radiusPx > 16.0 ? (u_radiusPx / 16.0) : 1.0;
  int r = min(16, int(ceil(u_radiusPx / stepPx)));
  if (u_mode == MODE_ERODE) {
    float minA = clamp(center.a, 0.0, 1.0);
    if (minA <= 1e-5) return vec4(0.0);
    for (int y = -16; y <= 16; y++) {
      if (y < -r || y > r) continue;
      for (int x = -16; x <= 16; x++) {
        if (x < -r || x > r) continue;
        vec2 offPx = vec2(float(x), float(y)) * stepPx;
        if (morph_dist(offPx, u_shape) > u_radiusPx + 0.001) continue;
        minA = min(minA, clamp(texture(u_in, uv + offPx * texel).a, 0.0, 1.0));
      }
    }
    return vec4(fx_straight(center) * minA, minA);
  }
  float bestA = clamp(center.a, 0.0, 1.0);
  float bestDist = 0.0;
  vec4 bestColor = center;
  for (int y = -16; y <= 16; y++) {
    if (y < -r || y > r) continue;
    for (int x = -16; x <= 16; x++) {
      if (x < -r || x > r) continue;
      if (x == 0 && y == 0) continue;
      vec2 offPx = vec2(float(x), float(y)) * stepPx;
      float dist = morph_dist(offPx, u_shape);
      if (dist > u_radiusPx + 0.001) continue;
      vec4 s = texture(u_in, uv + offPx * texel);
      float a = clamp(s.a, 0.0, 1.0);
      if (a > bestA + 1e-4 || (abs(a - bestA) <= 1e-4 && dist < bestDist)) {
        bestA = a;
        bestDist = dist;
        bestColor = s;
      }
    }
  }
  return bestColor;
}
`,
};

/** テキスト内の括弧バランスを取りながら `texture(u_name, arg)` を書き換える。 */
function rewriteTextureCalls(
  code: string,
  inputs: Record<string, string | null>,
  inputDefs: Record<string, { wrap: string }>,
  gradFns: Map<string, string>,
): string {
  let out = code;
  // 1. fx_gradient(u_<name>, <v>) → <fnName>(<v>)
  for (const [paramName, fnName] of gradFns) {
    const re = new RegExp(`fx_gradient\\s*\\(\\s*u_${paramName}\\s*,`, "g");
    out = out.replace(re, `${fnName}(`);
  }
  // 2. texture(u_<input>, <uvExpr>) → upstream call or vec4(0.0)
  for (const [inputName, upstreamId] of Object.entries(inputs)) {
    const token = `texture(u_${inputName},`;
    const wrap = inputDefs[inputName]?.wrap ?? "clamp";
    let searchFrom = 0;
    while (true) {
      const idx = out.indexOf(token, searchFrom);
      if (idx < 0) break;
      let depth = 1;
      let pos = idx + token.length;
      while (pos < out.length && depth > 0) {
        const ch = out[pos]!;
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        pos++;
      }
      const uvExpr = out.slice(idx + token.length, pos - 1).trim();
      const wrappedUv =
        wrap === "repeat"
          ? `fract(${uvExpr})`
          : wrap === "mirror"
            ? `(1.0 - abs(mod(${uvExpr}, 2.0) - 1.0))`
            : `clamp(${uvExpr}, vec2(0.0), vec2(1.0))`;
      const replacement = upstreamId ? `fx_eval_${safeIdent(upstreamId)}(${wrappedUv})` : "vec4(0.0)";
      out = out.slice(0, idx) + replacement + out.slice(pos);
      searchFrom = idx + replacement.length;
    }
    // 3. texelFetch(u_<input>, <coordExpr>, <lod>) → upstream UV evaluation (e.g. filter.pixelate)
    const fetchToken = `texelFetch(u_${inputName},`;
    let fetchFrom = 0;
    while (true) {
      const idx = out.indexOf(fetchToken, fetchFrom);
      if (idx < 0) break;
      let depth = 1;
      let pos = idx + fetchToken.length;
      let splitComma = -1;
      while (pos < out.length && depth > 0) {
        const ch = out[pos]!;
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (ch === "," && depth === 1 && splitComma < 0) splitComma = pos;
        pos++;
      }
      const coordExpr = out.slice(idx + fetchToken.length, splitComma >= 0 ? splitComma : pos - 1).trim();
      const uvFromPx = `clamp((vec2(${coordExpr}) + 0.5) / max(u_size, vec2(1.0)), vec2(0.0), vec2(1.0))`;
      const replacement = upstreamId ? `fx_eval_${safeIdent(upstreamId)}(${uvFromPx})` : "vec4(0.0)";
      out = out.slice(0, idx) + replacement + out.slice(pos);
      fetchFrom = idx + replacement.length;
    }
  }
  return out;
}

/** 関数外のヘルパー関数名をノード専用プレフィックスでリネームして衝突を防ぐ。 */
function prefixNodeBody(body: string, prefix: string): { helpers: string; mainBody: string } {
  const nodeMatch = /vec4\s+node\s*\(\s*vec2\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\{/.exec(body);
  if (!nodeMatch) return { helpers: "", mainBody: "return vec4(0.0);" };
  const nodeStart = nodeMatch.index;
  const openBrace = nodeStart + nodeMatch[0].length - 1;
  let depth = 1;
  let pos = openBrace + 1;
  while (pos < body.length && depth > 0) {
    if (body[pos] === "{") depth++;
    else if (body[pos] === "}") depth--;
    pos++;
  }
  let helpers = body.slice(0, nodeStart).trim();
  let mainBody = body.slice(openBrace + 1, pos - 1).trim();
  const uvArg = nodeMatch[1]!;
  if (uvArg !== "uv") {
    mainBody = mainBody.replace(new RegExp(`\\b${uvArg}\\b`, "g"), "uv");
  }
  // ヘルパー関数名を収集して衝突回避リネーム
  const fnNames: string[] = [];
  for (const m of helpers.matchAll(/\b(?:float|vec2|vec3|vec4|int|uint|bool|mat2|mat3|void)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)) {
    const fn = m[1]!;
    if (!fn.startsWith("fx_")) fnNames.push(fn);
  }
  for (const fn of new Set(fnNames)) {
    const re = new RegExp(`\\b${fn}\\b`, "g");
    helpers = helpers.replace(re, `${prefix}_${fn}`);
    mainBody = mainBody.replace(re, `${prefix}_${fn}`);
  }
  return { helpers, mainBody };
}

const SHARED_HELPERS_GLSL = `
const float FX_PI = 3.14159265358979;

float fx_scalar(vec4 color) { return dot(color.rgb, vec3(0.2126, 0.7152, 0.0722)); }
float fx_shortSide() { return min(u_size.x, u_size.y); }
vec2 fx_unit(vec2 uv) { return uv * u_size / fx_shortSide(); }
vec2 fx_unitToUv(vec2 v) { return v * fx_shortSide() / u_size; }
float fx_edge(float inside, float softness) { return softness > 0.0 ? smoothstep(0.0, softness, inside) : (inside > 0.0 ? 1.0 : 0.0); }
vec2 fx_rotate(vec2 v, float degreesClockwise) {
  float a = radians(degreesClockwise);
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}
vec3 fx_straight(vec4 color) { return color.a > 0.0 ? color.rgb / color.a : vec3(0.0); }
vec4 fx_premul(vec4 color) { return vec4(color.rgb * color.a, color.a); }

uint fx_hash(uint x) {
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
uint fx_hash3(ivec3 p, uint seed) { return fx_hash(uint(p.x) + fx_hash(uint(p.y) + fx_hash(uint(p.z) + fx_hash(seed)))); }
float fx_hashToFloat(uint h) { return float(h >> 8u) / 16777216.0; }
vec3 fx_hashGradient(uint h) { return vec3(float(h & 1023u), float((h >> 10u) & 1023u), float((h >> 20u) & 1023u)) / 511.5 - 1.0; }

float fx_gradientNoise(vec3 p, uint seed) {
  vec3 cell = floor(p);
  vec3 f = p - cell;
  ivec3 i = ivec3(cell);
  vec3 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(fx_hashGradient(fx_hash3(i, seed)), f);
  float n100 = dot(fx_hashGradient(fx_hash3(i + ivec3(1, 0, 0), seed)), f - vec3(1.0, 0.0, 0.0));
  float n010 = dot(fx_hashGradient(fx_hash3(i + ivec3(0, 1, 0), seed)), f - vec3(0.0, 1.0, 0.0));
  float n110 = dot(fx_hashGradient(fx_hash3(i + ivec3(1, 1, 0), seed)), f - vec3(1.0, 1.0, 0.0));
  float n001 = dot(fx_hashGradient(fx_hash3(i + ivec3(0, 0, 1), seed)), f - vec3(0.0, 0.0, 1.0));
  float n101 = dot(fx_hashGradient(fx_hash3(i + ivec3(1, 0, 1), seed)), f - vec3(1.0, 0.0, 1.0));
  float n011 = dot(fx_hashGradient(fx_hash3(i + ivec3(0, 1, 1), seed)), f - vec3(0.0, 1.0, 1.0));
  float n111 = dot(fx_hashGradient(fx_hash3(i + ivec3(1, 1, 1), seed)), f - vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, w.x), mix(n010, n110, w.x), w.y), mix(mix(n001, n101, w.x), mix(n011, n111, w.x), w.y), w.z);
}
ivec3 fx_wrapCell(vec3 cell, vec3 period) {
  vec3 safe = max(period, vec3(1.0));
  return ivec3(mix(cell, cell - safe * floor(cell / safe), step(0.5, period)));
}
float fx_gradientNoiseTiled(vec3 p, uint seed, vec3 period) {
  vec3 cell = floor(p);
  vec3 f = p - cell;
  vec3 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell, period), seed)), f);
  float n100 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(1.0, 0.0, 0.0), period), seed)), f - vec3(1.0, 0.0, 0.0));
  float n010 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(0.0, 1.0, 0.0), period), seed)), f - vec3(0.0, 1.0, 0.0));
  float n110 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(1.0, 1.0, 0.0), period), seed)), f - vec3(1.0, 1.0, 0.0));
  float n001 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(0.0, 0.0, 1.0), period), seed)), f - vec3(0.0, 0.0, 1.0));
  float n101 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(1.0, 0.0, 1.0), period), seed)), f - vec3(1.0, 0.0, 1.0));
  float n011 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(0.0, 1.0, 1.0), period), seed)), f - vec3(0.0, 1.0, 1.0));
  float n111 = dot(fx_hashGradient(fx_hash3(fx_wrapCell(cell + vec3(1.0, 1.0, 1.0), period), seed)), f - vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, w.x), mix(n010, n110, w.x), w.y), mix(mix(n001, n101, w.x), mix(n011, n111, w.x), w.y), w.z);
}
float fx_fbm(vec3 q, int octaves, uint seed, vec3 period) {
  float sum = 0.0;
  float amplitude = 0.5;
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amplitude * fx_gradientNoiseTiled(q, seed + uint(i) * 0x9e3779b9u, period);
    total += amplitude;
    amplitude *= 0.5;
    q.xy *= 2.0;
    period.xy *= 2.0;
  }
  return clamp(0.5 + 0.5 * 2.8 * sum / total, 0.0, 1.0);
}

float fx_ease_inQuad(float x) { x = clamp(x, 0.0, 1.0); return x * x; }
float fx_ease_outQuad(float x) { x = clamp(x, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x); }
float fx_ease_inOutQuad(float x) { x = clamp(x, 0.0, 1.0); return x < 0.5 ? 2.0 * x * x : 1.0 - pow(-2.0 * x + 2.0, 2.0) * 0.5; }
float fx_ease_inCubic(float x) { x = clamp(x, 0.0, 1.0); return x * x * x; }
float fx_ease_outCubic(float x) { x = clamp(x, 0.0, 1.0); return 1.0 - pow(1.0 - x, 3.0); }
float fx_ease_inOutCubic(float x) { x = clamp(x, 0.0, 1.0); return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5; }
float fx_ease_inExpo(float x) { x = clamp(x, 0.0, 1.0); return x == 0.0 ? 0.0 : pow(2.0, 10.0 * x - 10.0); }
float fx_ease_outExpo(float x) { x = clamp(x, 0.0, 1.0); return x == 1.0 ? 1.0 : 1.0 - pow(2.0, -10.0 * x); }
float fx_ease_inBack(float x) { x = clamp(x, 0.0, 1.0); return 2.70158 * x * x * x - 1.70158 * x * x; }
float fx_ease_outBack(float x) { x = clamp(x, 0.0, 1.0); float d = x - 1.0; return 1.0 + 2.70158 * d * d * d + 1.70158 * d * d; }
float fx_ease_outElastic(float x) { x = clamp(x, 0.0, 1.0); return (x == 0.0 || x == 1.0) ? x : pow(2.0, -10.0 * x) * sin((x * 10.0 - 0.75) * (2.0 * FX_PI / 3.0)) + 1.0; }
float fx_ease_outBounce(float x) {
  x = clamp(x, 0.0, 1.0);
  float n1 = 7.5625, d1 = 2.75;
  if (x < 1.0 / d1) return n1 * x * x;
  if (x < 2.0 / d1) { x -= 1.5 / d1; return n1 * x * x + 0.75; }
  if (x < 2.5 / d1) { x -= 2.25 / d1; return n1 * x * x + 0.9375; }
  x -= 2.625 / d1; return n1 * x * x + 0.984375;
}
float fx_ease_spring(float x) { x = clamp(x, 0.0, 1.0); return x >= 1.0 ? 1.0 : 1.0 - exp(-6.0 * x) * cos(18.0 * x); }
float fx_ease_bezier(float x, float x1, float y1, float x2, float y2) {
  x = clamp(x, 0.0, 1.0);
  float t = x;
  for (int i = 0; i < 6; i++) {
    float u = 1.0 - t;
    float cx = 3.0 * u * u * t * x1 + 3.0 * u * t * t * x2 + t * t * t;
    float dx = 3.0 * u * u * x1 + 6.0 * u * t * (x2 - x1) + 3.0 * t * t * (1.0 - x2);
    t = clamp(t - (cx - x) / max(abs(dx), 1e-4), 0.0, 1.0);
  }
  float u = 1.0 - t;
  return 3.0 * u * u * t * y1 + 3.0 * u * t * t * y2 + t * t * t;
}

vec4 fx_col_darken(vec4 c, float a) { return vec4(c.rgb * (1.0 - a), c.a); }
vec4 fx_col_lighten(vec4 c, float a) { return vec4(mix(c.rgb, vec3(c.a), a), c.a); }
vec4 fx_col_hue(vec4 c, float deg) {
  vec3 s = fx_straight(c);
  float rad = radians(deg);
  float co = cos(rad), si = sin(rad);
  vec3 k = vec3(0.57735);
  vec3 r = s * co + cross(k, s) * si + k * dot(k, s) * (1.0 - co);
  return vec4(clamp(r, 0.0, 1.0) * c.a, c.a);
}
vec4 fx_col_saturate(vec4 c, float m) {
  vec3 s = fx_straight(c);
  float l = dot(s, vec3(0.2126, 0.7152, 0.0722));
  return vec4(clamp(mix(vec3(l), s, m), 0.0, 1.0) * c.a, c.a);
}
vec4 fx_col_hsl(float h, float s, float l) {
  float c = (1.0 - abs(2.0 * l - 1.0)) * clamp(s, 0.0, 1.0);
  float hp = mod(h / 60.0, 6.0);
  float x = c * (1.0 - abs(mod(hp, 2.0) - 1.0));
  vec3 rgb = hp < 1.0 ? vec3(c, x, 0.0) : hp < 2.0 ? vec3(x, c, 0.0) : hp < 3.0 ? vec3(0.0, c, x) : hp < 4.0 ? vec3(0.0, x, c) : hp < 5.0 ? vec3(x, 0.0, c) : vec3(c, 0.0, x);
  return vec4(clamp(rgb + (l - c * 0.5), 0.0, 1.0), 1.0);
}
`;

function extractRawParams(rawGraph: JsonValue | undefined): Map<string, ShaderUniformMeta> {
  const result = new Map<string, ShaderUniformMeta>();
  if (!rawGraph || typeof rawGraph !== "object" || Array.isArray(rawGraph)) return result;
  const params = (rawGraph as JsonObject).params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return result;

  for (const [paramName, rawVal] of Object.entries(params)) {
    const uniformName = `u_param_${safeIdent(paramName)}`;
    if (typeof rawVal === "number") {
      result.set(paramName, { name: uniformName, paramName, type: "float", defaultValue: rawVal });
    } else if (typeof rawVal === "boolean") {
      result.set(paramName, { name: uniformName, paramName, type: "bool", defaultValue: rawVal });
    } else if (typeof rawVal === "string") {
      const col = parseColor(rawVal);
      if (col) result.set(paramName, { name: uniformName, paramName, type: "vec4", defaultValue: col, isColor: true });
    } else if (Array.isArray(rawVal) && rawVal.length === 2 && typeof rawVal[0] === "number" && typeof rawVal[1] === "number") {
      result.set(paramName, { name: uniformName, paramName, type: "vec2", defaultValue: [rawVal[0], rawVal[1]] });
    } else if (rawVal && typeof rawVal === "object" && !Array.isArray(rawVal)) {
      const obj = rawVal as JsonObject;
      const t = obj.type;
      const v = obj.value;
      const min = typeof obj.min === "number" ? obj.min : undefined;
      const max = typeof obj.max === "number" ? obj.max : undefined;
      if (t === "number" && typeof v === "number") {
        result.set(paramName, { name: uniformName, paramName, type: "float", defaultValue: v, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
      } else if (t === "int" && typeof v === "number") {
        result.set(paramName, { name: uniformName, paramName, type: "int", defaultValue: Math.trunc(v), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
      } else if (t === "bool" && typeof v === "boolean") {
        result.set(paramName, { name: uniformName, paramName, type: "bool", defaultValue: v });
      } else if (t === "vec2" && Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "number") {
        result.set(paramName, { name: uniformName, paramName, type: "vec2", defaultValue: [v[0], v[1]] });
      } else if (t === "color" && typeof v === "string") {
        const col = parseColor(v);
        if (col) result.set(paramName, { name: uniformName, paramName, type: "vec4", defaultValue: col, isColor: true });
      }
    }
  }
  return result;
}

function glslToHlsl(glsl: string): string {
  return glsl
    .replace(/\bvec2\b/g, "float2")
    .replace(/\bvec3\b/g, "float3")
    .replace(/\bvec4\b/g, "float4")
    .replace(/\bivec2\b/g, "int2")
    .replace(/\bivec3\b/g, "int3")
    .replace(/\bivec4\b/g, "int4")
    .replace(/\bmat2\b/g, "float2x2")
    .replace(/\bmat3\b/g, "float3x3")
    .replace(/\bmix\s*\(/g, "lerp(")
    .replace(/\bfract\s*\(/g, "frac(")
    .replace(/\bmod\s*\(/g, "fx_mod(")
    .replace(/\batan\s*\(([^,()]+),([^()]+)\)/g, "atan2($1,$2)")
    .replace(/\binverse\s*\(/g, "inverse(");
}

/**
 * ステートレスな CompiledGraph をリアルタイム実行可能なネイティブシェーダコードへ変換する。
 */
export function exportGraphShader(
  graph: CompiledGraph,
  registry: Registry,
  target: ShaderTarget,
  options: { name?: string; rawGraph?: JsonValue } = {},
): ShaderExportOutput {
  const unsupported: { id: string; type: string; reason: string }[] = [];
  const warnings: string[] = [];

  for (const id of graph.order) {
    const node = graph.nodes[id]!;
    if (node.disabled) continue;
    const def = registry.get(node.type);
    if (!def) continue;
    if (def.stateful) {
      unsupported.push({
        id,
        type: def.type,
        reason: "状態を持つノード（物理・流体・残像）は単一リアルタイムシェーダへ変換できません。スプライトシート書き出し（--flow 併用可）を使用してください。",
      });
    } else if (def.impl.kind === "render" && !(def.type in INLINE_MULTIPASS_FRAGMENTS)) {
      unsupported.push({
        id,
        type: def.type,
        reason: `マルチパス専用ノード "${def.type}" は単一シェーダ展開に未対応です。`,
      });
    } else if (def.type === "image.load" || def.type === "image.atlas") {
      warnings.push(`ノード "${id}"（${def.type}）はシェーダ出力時に u_tex_${safeIdent(id)} サンプラーとして外部バインドが必要です。`);
    }
  }

  if (unsupported.length > 0) {
    return {
      ok: false,
      unsupportedNodes: unsupported,
      message: `リアルタイムシェーダへ変換できないノードが ${unsupported.length} 件あります: ${unsupported.map((u) => `${u.id}(${u.type})`).join("、")}`,
    };
  }

  const rawParams = extractRawParams(options.rawGraph);
  const rawRoot =
    options.rawGraph && typeof options.rawGraph === "object" && !Array.isArray(options.rawGraph)
      ? (options.rawGraph as JsonObject)
      : null;
  const rawNodes =
    rawRoot && rawRoot.nodes && typeof rawRoot.nodes === "object" && !Array.isArray(rawRoot.nodes)
      ? (rawRoot.nodes as JsonObject)
      : null;
  const rawParts =
    rawRoot && rawRoot.parts && typeof rawRoot.parts === "object" && !Array.isArray(rawRoot.parts)
      ? (rawRoot.parts as JsonObject)
      : null;

  /** 部品展開後のノード ID（例: `myPart.inner`）から元の raw ノード定義を辿って $param uniform 化を維持する。 */
  const lookupRawNode = (nodeId: string): JsonObject | null => {
    if (!rawNodes) return null;
    const direct = rawNodes[nodeId];
    if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct as JsonObject;
    if (!rawParts || !nodeId.includes(".")) return null;
    const segments = nodeId.split(".");
    let curNodes: JsonObject | null = rawNodes;
    for (let s = 0; s < segments.length; s++) {
      if (!curNodes) return null;
      const entry = curNodes[segments[s]!];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
      const obj = entry as JsonObject;
      if (s === segments.length - 1) return obj;
      if (typeof obj.type !== "string" || !obj.type.startsWith("part.")) return null;
      const partDef = rawParts[obj.type.slice("part.".length)];
      if (!partDef || typeof partDef !== "object" || Array.isArray(partDef)) return null;
      const pNodes = (partDef as JsonObject).nodes;
      curNodes = pNodes && typeof pNodes === "object" && !Array.isArray(pNodes) ? (pNodes as JsonObject) : null;
    }
    return null;
  };

  const refShort = graph.canvas.refSize ? Math.min(graph.canvas.refSize[0], graph.canvas.refSize[1]) : null;
  const pxScaleHelper =
    refShort !== null
      ? `\nfloat fx_pxScale() { return fx_shortSide() / ${fLit(refShort)}; }\nfloat fx_scalePx(float v, float minVal) { return v == 0.0 ? 0.0 : (minVal > 0.0 && v > 0.0 ? max(minVal, v * fx_pxScale()) : v * fx_pxScale()); }\n`
      : "";

  const usedUniforms = new Map<string, ShaderUniformMeta>();
  const shaderBlocks: string[] = [];
  const extraSamplers: string[] = [];

  for (let idx = 0; idx < graph.order.length; idx++) {
    const id = graph.order[idx]!;
    const node: CompiledNode = graph.nodes[id]!;
    const safeId = safeIdent(id);
    if (node.disabled) {
      const primary = node.inputs.in ?? Object.values(node.inputs).find((v) => v !== null) ?? null;
      shaderBlocks.push(
        `vec4 fx_eval_${safeId}(vec2 uv) {\n  return ${primary ? `fx_eval_${safeIdent(primary)}(uv)` : "vec4(0.0)"};\n}`,
      );
      continue;
    }

    const def: NodeDef = registry.get(node.type)!;
    const rawNodeObj = lookupRawNode(id);
    const fragment = def.impl.kind === "fragment" ? def.impl.fragment : INLINE_MULTIPASS_FRAGMENTS[def.type]!;
    if (def.impl.kind === "render") {
      warnings.push(`ノード "${id}"（${def.type}）はリアルタイム実行向けに単一パス近似へ展開されました。`);
    }

    const prefix = `n${idx}`;
    const gradFns = new Map<string, string>();
    const enumConsts: string[] = [];
    const localDecls: string[] = [];
    const pxScaleStmts: string[] = [];

    for (const [paramName, paramDef] of Object.entries(def.params)) {
      const expr = node.params[paramName]!;
      if (paramDef.kind === "gradient" && expr.kind === "gradient") {
        const gfn = `fx_grad_${prefix}_${paramName}`;
        gradFns.set(paramName, gfn);
        shaderBlocks.push(compileGradientFn(gfn, expr.gradient, rawNodeObj?.[paramName], rawParams, usedUniforms));
        continue;
      }
      if (paramDef.kind === "file" && expr.kind === "file") {
        const texUniform = `u_tex_${safeId}`;
        extraSamplers.push(texUniform);
        localDecls.push(`  vec2 u_${paramName}Size = vec2(${fLit(expr.file.width || 128)}, ${fLit(expr.file.height || 128)});`);
        localDecls.push(`  int u_${paramName}Frames = ${expr.file.frames ?? 1};`);
        continue;
      }
      if (paramDef.kind === "enum") {
        paramDef.options.forEach((opt, oi) => {
          enumConsts.push(`  const int ${constantName(paramName)}_${constantName(opt)} = ${oi};`);
        });
      }
      // 直接 $paramName や color 式での $color 参照を uniform 化
      let uniformOverride: string | undefined;
      const rawParamVal = rawNodeObj?.[paramName];
      if (typeof rawParamVal === "string") {
        if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(rawParamVal)) {
          const refName = rawParamVal.slice(1);
          const meta = rawParams.get(refName);
          if (
            meta &&
            ((paramDef.kind === "number" && meta.type === "float") ||
              (paramDef.kind === "int" && meta.type === "int") ||
              (paramDef.kind === "bool" && meta.type === "bool") ||
              (paramDef.kind === "vec2" && meta.type === "vec2"))
          ) {
            usedUniforms.set(meta.paramName, meta);
            uniformOverride = meta.name;
          } else if (meta && paramDef.kind === "color" && meta.type === "vec4" && meta.isColor) {
            usedUniforms.set(meta.paramName, meta);
            uniformOverride = `fx_premul(${meta.name})`;
          }
        } else if (paramDef.kind === "color") {
          const dynColor = compileRawColorExprWithUniforms(rawParamVal, rawParams, usedUniforms);
          if (dynColor) uniformOverride = dynColor;
        }
      }
      const glslType =
        paramDef.kind === "bool"
          ? "bool"
          : paramDef.kind === "int" || paramDef.kind === "enum"
            ? "int"
            : paramDef.kind === "vec2"
              ? "vec2"
              : paramDef.kind === "color"
                ? "vec4"
                : "float";
      const valCode = compileValueExpr(expr, paramDef, `u`, uniformOverride);
      localDecls.push(`  ${glslType} u_${paramName} = ${valCode};`);
      // 兄弟パラメータの式（例: strength: "radiusPx * 0.1"）がスケール前の値を参照できるよう、
      // 全パラメータ宣言を完了してから canvas.refSize による px スケールを後段で適用する（レンダラと完全一致）。
      if (refShort !== null && "unit" in paramDef && paramDef.unit === "px") {
        if (paramDef.kind === "number") {
          const minBound = paramDef.hardMin !== undefined ? paramDef.hardMin : 0;
          pxScaleStmts.push(`  u_${paramName} = fx_scalePx(u_${paramName}, ${fLit(minBound)});`);
        } else if (paramDef.kind === "vec2") {
          pxScaleStmts.push(`  u_${paramName} = u_${paramName} * fx_pxScale();`);
        } else if (paramDef.kind === "int") {
          const scaledInt = `int(floor(float(u_${paramName}) * fx_pxScale() + 0.5))`;
          const guarded =
            paramDef.hardMin !== undefined
              ? `(u_${paramName} == 0 ? 0 : (u_${paramName} > 0 ? max(${Math.trunc(paramDef.hardMin)}, ${scaledInt}) : ${scaledInt}))`
              : `(u_${paramName} == 0 ? 0 : ${scaledInt})`;
          pxScaleStmts.push(`  u_${paramName} = ${guarded};`);
        }
      }
    }

    let rewritten = rewriteTextureCalls(fragment, node.inputs, def.inputs, gradFns);
    if (def.type === "image.load" || def.type === "image.atlas") {
      rewritten = rewritten.replace(/\bu_path\b/g, `u_tex_${safeId}`);
    }
    const { helpers, mainBody } = prefixNodeBody(rewritten, prefix);
    if (helpers) shaderBlocks.push(helpers);
    shaderBlocks.push(
      `vec4 fx_eval_${safeId}(vec2 uv) {\n${[...enumConsts, ...localDecls, ...pxScaleStmts].join("\n")}\n${mainBody}\n}`,
    );
  }

  const uniformsList = [...usedUniforms.values()];
  const srcFn = `fx_eval_${safeIdent(graph.source)}`;
  const { width, height, frames, fps, loop } = graph.canvas;
  const shaderName = safeIdent(options.name ?? "FxGraphEffect");

  if (target === "godot") {
    const uDecls: string[] = [
      `uniform vec2 u_size = vec2(${fLit(width)}, ${fLit(height)});`,
      `uniform float u_fps = ${fLit(fps)};`,
      `uniform int u_frames = ${frames};`,
      `uniform bool u_loop = ${loop ? "true" : "false"};`,
      ...extraSamplers.map((s) => `uniform sampler2D ${s};`),
    ];
    for (const u of uniformsList) {
      if (u.type === "float") {
        const hint = u.min !== undefined && u.max !== undefined ? ` : hint_range(${fLit(u.min)}, ${fLit(u.max)})` : "";
        uDecls.push(`uniform float ${u.name}${hint} = ${fLit(Number(u.defaultValue))};`);
      } else if (u.type === "int") {
        const hint = u.min !== undefined && u.max !== undefined ? ` : hint_range(${Math.trunc(u.min)}, ${Math.trunc(u.max)})` : "";
        uDecls.push(`uniform int ${u.name}${hint} = ${Math.trunc(Number(u.defaultValue))};`);
      } else if (u.type === "bool") {
        uDecls.push(`uniform bool ${u.name} = ${u.defaultValue ? "true" : "false"};`);
      } else if (u.type === "vec2") {
        uDecls.push(`uniform vec2 ${u.name} = ${vecLit(u.defaultValue as readonly number[])};`);
      } else if (u.type === "vec4") {
        const hint = u.isColor ? " : source_color" : "";
        uDecls.push(`uniform vec4 ${u.name}${hint} = ${vecLit(u.defaultValue as readonly number[])};`);
      }
    }
    // Godot 4 ではグローバル可変変数を関数内で読めるよう u_t / u_frame は fragment 内で計算してグローバルへ渡す代わりに uniform 駆動関数へ
    const code = [
      `// Generated by fxgraph compile-shader (--target godot).`,
      `shader_type canvas_item;`,
      ``,
      ...uDecls,
      `varying float v_fx_t;`,
      `varying flat int v_fx_frame;`,
      ``,
      `void vertex() {`,
      `  float dur = max(float(u_frames) / max(u_fps, 1.0), 0.001);`,
      `  float phase = TIME / dur;`,
      `  v_fx_t = u_loop ? fract(phase) : clamp(phase, 0.0, 1.0);`,
      `  v_fx_frame = int(floor(v_fx_t * float(u_frames)));`,
      `}`,
      ``,
      `${SHARED_HELPERS_GLSL}${pxScaleHelper}`.replace(/\bu_t\b/g, "v_fx_t").replace(/\bu_frame\b/g, "v_fx_frame"),
      ...shaderBlocks.map((b) => b.replace(/\bu_t\b/g, "v_fx_t").replace(/\bu_frame\b/g, "v_fx_frame")),
      ``,
      `void fragment() {`,
      `  vec4 c = clamp(${srcFn}(UV), vec4(0.0), vec4(1.0));`,
      `  if (c.a < 0.5 / 255.0) {`,
      `    COLOR = vec4(0.0);`,
      `  } else {`,
      `    COLOR = vec4(min(c.rgb / c.a, vec3(1.0)), c.a);`,
      `  }`,
      `}`,
      ``,
    ].join("\n");
    return { ok: true, target, code, uniforms: uniformsList, warnings, fusedNodes: graph.order.length };
  }

  if (target === "unity") {
    const props: string[] = [
      `    _Size ("Canvas Size", Vector) = (${fLit(width)}, ${fLit(height)}, 0, 0)`,
      `    _Fps ("FPS", Float) = ${fLit(fps)}`,
      `    _Frames ("Frames", Float) = ${frames}`,
      `    _Loop ("Loop", Float) = ${loop ? 1 : 0}`,
      ...extraSamplers.map((s) => `    _${s} ("${s}", 2D) = "white" {}`),
    ];
    const hlslUniforms: string[] = [
      `float4 _Size;`,
      `float _Fps;`,
      `float _Frames;`,
      `float _Loop;`,
      `#define u_size (_Size.xy)`,
      `#define u_frames (int(_Frames))`,
      `#define u_loop (_Loop > 0.5)`,
    ];
    for (const u of uniformsList) {
      if (u.type === "float") {
        props.push(`    ${u.name} ("${u.paramName}", Float) = ${fLit(Number(u.defaultValue))}`);
        hlslUniforms.push(`float ${u.name};`);
      } else if (u.type === "int") {
        props.push(`    ${u.name} ("${u.paramName}", Float) = ${Math.trunc(Number(u.defaultValue))}`);
        hlslUniforms.push(`int ${u.name};`);
      } else if (u.type === "bool") {
        props.push(`    ${u.name} ("${u.paramName}", Float) = ${u.defaultValue ? 1 : 0}`);
        hlslUniforms.push(`bool ${u.name};`);
      } else if (u.type === "vec2") {
        const v = u.defaultValue as readonly number[];
        props.push(`    ${u.name} ("${u.paramName}", Vector) = (${fLit(v[0]!)}, ${fLit(v[1]!)}, 0, 0)`);
        hlslUniforms.push(`float4 ${u.name}_vec;`);
        hlslUniforms.push(`#define ${u.name} (${u.name}_vec.xy)`);
      } else if (u.type === "vec4") {
        const v = u.defaultValue as readonly number[];
        const propType = u.isColor ? "Color" : "Vector";
        props.push(`    ${u.name} ("${u.paramName}", ${propType}) = (${fLit(v[0]!)}, ${fLit(v[1]!)}, ${fLit(v[2]!)}, ${fLit(v[3]!)})`);
        hlslUniforms.push(`float4 ${u.name};`);
      }
    }
    const bodyGlsl = [`${SHARED_HELPERS_GLSL}${pxScaleHelper}`, ...shaderBlocks].join("\n\n");
    const bodyHlsl = glslToHlsl(bodyGlsl);
    const code = [
      `// Generated by fxgraph compile-shader (--target unity).`,
      `Shader "FxGraph/${shaderName}" {`,
      `  Properties {`,
      ...props,
      `  }`,
      `  SubShader {`,
      `    Tags { "Queue"="Transparent" "RenderType"="Transparent" }`,
      `    Blend SrcAlpha OneMinusSrcAlpha`,
      `    ZWrite Off`,
      `    Cull Off`,
      `    Pass {`,
      `      HLSLPROGRAM`,
      `      #pragma vertex vert`,
      `      #pragma fragment frag`,
      `      #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"`,
      `      struct appdata { float4 vertex : POSITION; float2 uv : TEXCOORD0; };`,
      `      struct v2f { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; };`,
      `      float fx_mod(float x, float y) { return x - y * floor(x / y); }`,
      `      float2 fx_mod(float2 x, float2 y) { return x - y * floor(x / y); }`,
      ...hlslUniforms.map((l) => `      ${l}`),
      `      static float u_t;`,
      `      static int u_frame;`,
      bodyHlsl,
      `      v2f vert(appdata v) {`,
      `        v2f o;`,
      `        o.pos = TransformObjectToHClip(v.vertex.xyz);`,
      `        o.uv = float2(v.uv.x, 1.0 - v.uv.y);`,
      `        return o;`,
      `      }`,
      `      half4 frag(v2f i) : SV_Target {`,
      `        float dur = max(_Frames / max(_Fps, 1.0), 0.001);`,
      `        float phase = _Time.y / dur;`,
      `        u_t = u_loop ? frac(phase) : clamp(phase, 0.0, 1.0);`,
      `        u_frame = int(floor(u_t * _Frames));`,
      `        float4 c = clamp(${srcFn}(i.uv), 0.0, 1.0);`,
      `        if (c.a < 0.5 / 255.0) return half4(0, 0, 0, 0);`,
      `        return half4(min(c.rgb / c.a, 1.0), c.a);`,
      `      }`,
      `      ENDHLSL`,
      `    }`,
      `  }`,
      `}`,
      ``,
    ].join("\n");
    return { ok: true, target, code, uniforms: uniformsList, warnings, fusedNodes: graph.order.length };
  }

  // GLSL ES 3.00 (WebGL2 / PixiJS / Phaser)
  const uDecls: string[] = [
    `uniform float u_time;`,
    `uniform vec2 u_size;`,
    `uniform float u_fps;`,
    `uniform int u_frames;`,
    `uniform bool u_loop;`,
    ...extraSamplers.map((s) => `uniform sampler2D ${s};`),
    ...uniformsList.map((u) => `uniform ${u.type} ${u.name};`),
  ];
  const code = [
    `// Generated by fxgraph compile-shader (--target glsl; default canvas ${width}x${height}, ${frames}f @ ${fps}fps).`,
    `#version 300 es`,
    `precision highp float;`,
    `precision highp int;`,
    ``,
    ...uDecls,
    `in vec2 v_uv;`,
    `out vec4 fx_fragColor;`,
    ``,
    `float u_t;`,
    `int u_frame;`,
    `${SHARED_HELPERS_GLSL}${pxScaleHelper}`,
    ...shaderBlocks,
    ``,
    `void main() {`,
    `  float dur = max(float(u_frames) / max(u_fps, 1.0), 0.001);`,
    `  float phase = u_time / dur;`,
    `  u_t = u_loop ? fract(phase) : clamp(phase, 0.0, 1.0);`,
    `  u_frame = int(floor(u_t * float(u_frames)));`,
    `  vec4 c = clamp(${srcFn}(v_uv), vec4(0.0), vec4(1.0));`,
    `  if (c.a < 0.5 / 255.0) {`,
    `    fx_fragColor = vec4(0.0);`,
    `  } else {`,
    `    fx_fragColor = vec4(min(c.rgb / c.a, vec3(1.0)), c.a);`,
    `  }`,
    `}`,
    ``,
  ].join("\n");

  return { ok: true, target, code, uniforms: uniformsList, warnings, fusedNodes: graph.order.length };
}
