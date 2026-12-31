// 決定的オプティカルフロー（モーションベクター）推定＆フリップブック補間シェーダ生成（Wave 18）。
// 純粋 TypeScript（Node・DOM 非依存、100% 決定的）。
// 8〜16 コマの軽量スプライトシートから、ゲームエンジン内で 60fps 滑らか補間再生するための
// RG フローマップ（R=0.5+0.5*dx/maxDisp, G=0.5+0.5*dy/maxDisp, B=0.5, A=1）を生成する。

export interface OpticalFlowResult {
  /** 各フレーム i → i+1 のモーションベクター RGBA8 画像列（幅×高さ×4）。 */
  readonly frames: Uint8Array[];
  /** エンコード時の最大変位（px）。シェーダ側で `flow_strength = maxDisp / frameSize` として復号する。 */
  readonly maxDisp: number;
}

function lumaAlphaField(rgba: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = rgba[o + 3]! / 255;
    if (a <= 0.002) continue;
    const luma = (0.2126 * rgba[o]! + 0.7152 * rgba[o + 1]! + 0.0722 * rgba[o + 2]!) / 255;
    out[i] = (0.65 * luma + 0.35) * a;
  }
  return out;
}

function boxBlur3(src: Float32Array, width: number, height: number): Float32Array {
  const dst = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let sum = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * width;
        sum += src[row + x0]! + src[row + x]! + src[row + x1]!;
      }
      dst[y * width + x] = sum / 9;
    }
  }
  return dst;
}

function downsample2(src: Float32Array, width: number, height: number): { data: Float32Array; width: number; height: number } {
  const dw = Math.max(2, Math.floor(width / 2));
  const dh = Math.max(2, Math.floor(height / 2));
  const data = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.min(height - 1, y * 2);
    const sy1 = Math.min(height - 1, sy0 + 1);
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.min(width - 1, x * 2);
      const sx1 = Math.min(width - 1, sx0 + 1);
      data[y * dw + x] =
        (src[sy0 * width + sx0]! + src[sy0 * width + sx1]! + src[sy1 * width + sx0]! + src[sy1 * width + sx1]!) * 0.25;
    }
  }
  return { data, width: dw, height: dh };
}

function sampleBilinear(field: Float32Array, width: number, height: number, x: number, y: number): number {
  const cx = Math.max(0, Math.min(width - 1.0001, x));
  const cy = Math.max(0, Math.min(height - 1.0001, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const a = field[y0 * width + x0]!;
  const b = field[y0 * width + x1]!;
  const c = field[y1 * width + x0]!;
  const d = field[y1 * width + x1]!;
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

function lucasKanadeLevel(
  i0: Float32Array,
  i1: Float32Array,
  width: number,
  height: number,
  initVx: Float32Array | null,
  initVy: Float32Array | null,
  maxStep: number,
): { vx: Float32Array; vy: Float32Array } {
  const n = width * height;
  const ix = new Float32Array(n);
  const iy = new Float32Array(n);
  const it = new Float32Array(n);

  for (let y = 0; y < height; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(width - 1, x + 1);
      const idx = y * width + x;
      const u0 = initVx ? initVx[idx]! : 0;
      const v0 = initVy ? initVy[idx]! : 0;
      const w1 = sampleBilinear(i1, width, height, x + u0, y + v0);
      const w1L = sampleBilinear(i1, width, height, xm + u0, y + v0);
      const w1R = sampleBilinear(i1, width, height, xp + u0, y + v0);
      const w1T = sampleBilinear(i1, width, height, x + u0, ym + v0);
      const w1B = sampleBilinear(i1, width, height, x + u0, yp + v0);
      const gx0 = (i0[y * width + xp]! - i0[y * width + xm]!) * 0.5;
      const gy0 = (i0[yp * width + x]! - i0[ym * width + x]!) * 0.5;
      const gx1 = (w1R - w1L) * 0.5;
      const gy1 = (w1B - w1T) * 0.5;
      ix[idx] = (gx0 + gx1) * 0.5;
      iy[idx] = (gy0 + gy1) * 0.5;
      it[idx] = w1 - i0[idx]!;
    }
  }

  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  const rad = 2;
  const reg = 0.012;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - rad);
    const y1 = Math.min(height - 1, y + rad);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - rad);
      const x1 = Math.min(width - 1, x + rad);
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      let sxt = 0;
      let syt = 0;
      let energy = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          const k = row + xx;
          const gx = ix[k]!;
          const gy = iy[k]!;
          const gt = it[k]!;
          sxx += gx * gx;
          syy += gy * gy;
          sxy += gx * gy;
          sxt += gx * gt;
          syt += gy * gt;
          energy += i0[k]! + i1[k]!;
        }
      }
      const idx = y * width + x;
      const baseU = initVx ? initVx[idx]! : 0;
      const baseV = initVy ? initVy[idx]! : 0;
      if (energy < 0.02) {
        vx[idx] = baseU;
        vy[idx] = baseV;
        continue;
      }
      const a = sxx + reg;
      const d = syy + reg;
      const det = a * d - sxy * sxy;
      let du = 0;
      let dv = 0;
      if (Math.abs(det) > 1e-6) {
        du = -(d * sxt - sxy * syt) / det;
        dv = -(a * syt - sxy * sxt) / det;
      }
      const mag = Math.hypot(du, dv);
      if (mag > maxStep) {
        const s = maxStep / mag;
        du *= s;
        dv *= s;
      }
      vx[idx] = baseU + du;
      vy[idx] = baseV + dv;
    }
  }
  return { vx: boxBlur3(vx, width, height), vy: boxBlur3(vy, width, height) };
}

/**
 * 連続フレーム列から決定的 2 段階ピラミッド Lucas-Kanade オプティカルフローを推定する。
 * R チャンネルに横変位（0.5 が静止、+X 右）、G チャンネルに縦変位（0.5 が静止、+Y 下）をエンコードする。
 */
export function computeOpticalFlowFrames(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  loop: boolean,
  maxDisp = 8,
): OpticalFlowResult {
  const count = frames.length;
  const clampedMax = Math.max(1, Math.min(64, maxDisp));
  if (count === 0) return { frames: [], maxDisp: clampedMax };

  const fields = frames.map((buf) => boxBlur3(lumaAlphaField(buf, width, height), width, height));
  const halfFields = width >= 8 && height >= 8 ? fields.map((f) => downsample2(f, width, height)) : null;

  const outFrames: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const nextIdx = loop ? (i + 1) % count : Math.min(count - 1, i + 1);
    const rgba = new Uint8Array(width * height * 4);
    if (nextIdx === i) {
      for (let p = 0; p < width * height; p++) {
        const o = p * 4;
        rgba[o] = 128;
        rgba[o + 1] = 128;
        rgba[o + 2] = 128;
        rgba[o + 3] = 255;
      }
      outFrames.push(rgba);
      continue;
    }

    let initVx: Float32Array | null = null;
    let initVy: Float32Array | null = null;
    if (halfFields) {
      const h0 = halfFields[i]!;
      const h1 = halfFields[nextIdx]!;
      const coarse = lucasKanadeLevel(h0.data, h1.data, h0.width, h0.height, null, null, clampedMax * 0.5);
      initVx = new Float32Array(width * height);
      initVy = new Float32Array(width * height);
      for (let y = 0; y < height; y++) {
        const hy = (y / height) * h0.height;
        for (let x = 0; x < width; x++) {
          const hx = (x / width) * h0.width;
          const idx = y * width + x;
          initVx[idx] = sampleBilinear(coarse.vx, h0.width, h0.height, hx, hy) * 2;
          initVy[idx] = sampleBilinear(coarse.vy, h0.width, h0.height, hx, hy) * 2;
        }
      }
    }

    const fine = lucasKanadeLevel(fields[i]!, fields[nextIdx]!, width, height, initVx, initVy, Math.max(2, clampedMax * 0.5));
    const vx = boxBlur3(fine.vx, width, height);
    const vy = boxBlur3(fine.vy, width, height);

    for (let p = 0; p < width * height; p++) {
      const dx = Math.max(-clampedMax, Math.min(clampedMax, vx[p]!));
      const dy = Math.max(-clampedMax, Math.min(clampedMax, vy[p]!));
      const o = p * 4;
      rgba[o] = Math.max(0, Math.min(255, Math.round((0.5 + 0.5 * (dx / clampedMax)) * 255)));
      rgba[o + 1] = Math.max(0, Math.min(255, Math.round((0.5 + 0.5 * (dy / clampedMax)) * 255)));
      rgba[o + 2] = 128;
      rgba[o + 3] = 255;
    }
    outFrames.push(rgba);
  }

  return { frames: outFrames, maxDisp: clampedMax };
}

export type FlowShaderTarget = "godot" | "unity" | "glsl";

/** フリップブック＋オプティカルフロー（`*.flow.png`）で 60fps 滑らかフレーム補間再生するシェーダテンプレートを返す。 */
export function generateFlowBlendShader(target: FlowShaderTarget): string {
  if (target === "godot") {
    return `// Generated by fxgraph (--flow). Smooth optical-flow flipbook interpolation for Godot 4 CanvasItem.
shader_type canvas_item;

uniform sampler2D flow_tex : filter_linear;
uniform int columns = 4;
uniform int rows = 4;
uniform int frame_count = 16;
uniform float fps = 24.0;
uniform float flow_strength = 0.0625; // maxDisp / frameWidth
uniform bool loop_anim = true;

vec2 frame_uv(vec2 local_uv, int idx) {
  int col = idx % columns;
  int row = idx / columns;
  return (vec2(float(col), float(row)) + local_uv) / vec2(float(columns), float(rows));
}

void fragment() {
  float raw = TIME * fps;
  float total = float(frame_count);
  float f = loop_anim ? mod(raw, total) : clamp(raw, 0.0, max(total - 1.0001, 0.0));
  int idx_a = int(floor(f));
  int idx_b = loop_anim ? ((idx_a + 1) % frame_count) : min(idx_a + 1, frame_count - 1);
  float blend = fract(f);

  vec2 uv_a = frame_uv(UV, idx_a);
  vec2 uv_b = frame_uv(UV, idx_b);
  vec2 flow = (texture(flow_tex, uv_a).rg * 2.0 - 1.0) * flow_strength;
  vec2 cell_scale = 1.0 / vec2(float(columns), float(rows));

  vec4 col_a = texture(TEXTURE, uv_a - flow * blend * cell_scale);
  vec4 col_b = texture(TEXTURE, uv_b + flow * (1.0 - blend) * cell_scale);
  COLOR = mix(col_a, col_b, blend);
}
`;
  }
  if (target === "unity") {
    return `// Generated by fxgraph (--flow). Smooth optical-flow flipbook interpolation for Unity URP 2D.
Shader "FxGraph/FlipbookFlowBlend" {
  Properties {
    _MainTex ("Flipbook Sheet", 2D) = "white" {}
    _FlowTex ("Flow Map", 2D) = "bump" {}
    _Columns ("Columns", Float) = 4
    _Rows ("Rows", Float) = 4
    _FrameCount ("Frame Count", Float) = 16
    _Fps ("FPS", Float) = 24
    _FlowStrength ("Flow Strength", Float) = 0.0625
    _Loop ("Loop (1=true)", Float) = 1
  }
  SubShader {
    Tags { "Queue"="Transparent" "RenderType"="Transparent" }
    Blend SrcAlpha OneMinusSrcAlpha
    ZWrite Off
    Cull Off
    Pass {
      HLSLPROGRAM
      #pragma vertex vert
      #pragma fragment frag
      #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
      struct appdata { float4 vertex : POSITION; float2 uv : TEXCOORD0; };
      struct v2f { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; };
      TEXTURE2D(_MainTex); SAMPLER(sampler_MainTex);
      TEXTURE2D(_FlowTex); SAMPLER(sampler_FlowTex);
      float _Columns, _Rows, _FrameCount, _Fps, _FlowStrength, _Loop;
      v2f vert(appdata v) {
        v2f o;
        o.pos = TransformObjectToHClip(v.vertex.xyz);
        o.uv = v.uv;
        return o;
      }
      float2 frameUv(float2 localUv, float idx) {
        float col = fmod(idx, _Columns);
        float row = floor(idx / _Columns);
        return (float2(col, row) + localUv) / float2(_Columns, _Rows);
      }
      half4 frag(v2f i) : SV_Target {
        float raw = _Time.y * _Fps;
        float f = _Loop > 0.5 ? fmod(raw, _FrameCount) : clamp(raw, 0.0, max(_FrameCount - 1.0001, 0.0));
        float idxA = floor(f);
        float idxB = _Loop > 0.5 ? fmod(idxA + 1.0, _FrameCount) : min(idxA + 1.0, _FrameCount - 1.0);
        float blend = frac(f);
        float2 uvA = frameUv(i.uv, idxA);
        float2 uvB = frameUv(i.uv, idxB);
        float2 flow = (SAMPLE_TEXTURE2D(_FlowTex, sampler_FlowTex, uvA).rg * 2.0 - 1.0) * _FlowStrength;
        float2 cellScale = 1.0 / float2(_Columns, _Rows);
        half4 colA = SAMPLE_TEXTURE2D(_MainTex, sampler_MainTex, uvA - flow * blend * cellScale);
        half4 colB = SAMPLE_TEXTURE2D(_MainTex, sampler_MainTex, uvB + flow * (1.0 - blend) * cellScale);
        return lerp(colA, colB, blend);
      }
      ENDHLSL
    }
  }
}
`;
  }
  return `// Generated by fxgraph (--flow). Smooth optical-flow flipbook interpolation (WebGL2 / GLSL ES 3.00).
#version 300 es
precision highp float;

uniform sampler2D u_sheet;
uniform sampler2D u_flow;
uniform int u_columns;
uniform int u_rows;
uniform int u_frameCount;
uniform float u_fps;
uniform float u_time;
uniform float u_flowStrength;
uniform bool u_loop;

in vec2 v_uv;
out vec4 fragColor;

vec2 frameUv(vec2 localUv, int idx) {
  int col = idx % u_columns;
  int row = idx / u_columns;
  return (vec2(float(col), float(row)) + localUv) / vec2(float(u_columns), float(u_rows));
}

void main() {
  float raw = u_time * u_fps;
  float total = float(u_frameCount);
  float f = u_loop ? mod(raw, total) : clamp(raw, 0.0, max(total - 1.0001, 0.0));
  int idxA = int(floor(f));
  int idxB = u_loop ? ((idxA + 1) % u_frameCount) : min(idxA + 1, u_frameCount - 1);
  float blend = fract(f);

  vec2 uvA = frameUv(v_uv, idxA);
  vec2 uvB = frameUv(v_uv, idxB);
  vec2 flow = (texture(u_flow, uvA).rg * 2.0 - 1.0) * u_flowStrength;
  vec2 cellScale = 1.0 / vec2(float(u_columns), float(u_rows));

  vec4 colA = texture(u_sheet, uvA - flow * blend * cellScale);
  vec4 colB = texture(u_sheet, uvB + flow * (1.0 - blend) * cellScale);
  fragColor = mix(colA, colB, blend);
}
`;
}
