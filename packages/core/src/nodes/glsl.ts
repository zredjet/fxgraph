// シェーダーの枠組み（SPEC 7 章「枠組みが用意するもの」）。
// ノードは `vec4 node(vec2 uv)` だけを書く。前後はここで追加する。

import type { NodeDef } from "./define";

/** 全ノード共通の頂点シェーダー。画面全体を覆う三角形 1 枚（SPEC 9 章）。 */
export const VERTEX_SHADER = `#version 300 es
out vec2 v_uv;
void main() {
  // 頂点 0、1、2 が (0,0)、(2,0)、(0,2)。フレームバッファの行 0 を画像の上端として扱うので、
  // UV の y はそのままクリップ座標の下から上へ増やす。
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** 組み込みの uniform と共通関数。一覧は SPEC 7 章にも書いてある。変えたら両方を直す。 */
const PRELUDE = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float u_t;      // 正規化時間 0〜1
uniform int u_frame;    // フレーム番号
uniform int u_frames;   // フレーム数
uniform vec2 u_size;    // キャンバスの大きさ（px）
uniform bool u_loop;    // ループ素材か（canvas.loop）。true なら、t は 1 の手前まで進み、先頭に続く

in vec2 v_uv;
out vec4 fx_fragColor;

const float FX_PI = 3.14159265358979;

// 画像をスカラー値として読む。プリマルチプライ済み RGB の輝度（SPEC 5 章）。
float fx_scalar(vec4 color) {
  return dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
}

// キャンバスの短辺（px）。
float fx_shortSide() {
  return min(u_size.x, u_size.y);
}

// UV を、短辺を 1.0 とする座標にする。原点は左上のまま。長さの計算はこの座標で行う。
vec2 fx_unit(vec2 uv) {
  return uv * u_size / fx_shortSide();
}

// 短辺を 1.0 とする長さのベクトルを、UV の差分にする。
vec2 fx_unitToUv(vec2 v) {
  return v * fx_shortSide() / u_size;
}

// 縁のぼかし。inside は縁から内側への距離（外側は負）。softness が 0 なら硬い縁。
float fx_edge(float inside, float softness) {
  return softness > 0.0 ? smoothstep(0.0, softness, inside) : (inside > 0.0 ? 1.0 : 0.0);
}

// グラデーション（256×1 のテクスチャ）から、値 v（0〜1 に切り詰める）の色を読む。
vec4 fx_gradient(sampler2D lut, float v) {
  return texture(lut, vec2((clamp(v, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5));
}

// 整数ハッシュ。乱数はすべてここから作る（SPEC 6 章）。
uint fx_hash(uint x) {
  x ^= x >> 16;
  x *= 0x7feb352du;
  x ^= x >> 15;
  x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}

// 格子点と seed からハッシュを作る。
uint fx_hash3(ivec3 p, uint seed) {
  return fx_hash(uint(p.x) + fx_hash(uint(p.y) + fx_hash(uint(p.z) + fx_hash(seed))));
}

// ハッシュを 0 以上 1 未満の float にする。
float fx_hashToFloat(uint h) {
  return float(h >> 8) / 16777216.0;
}

// ハッシュから勾配ベクトルを作る。各成分 -1〜1。
vec3 fx_hashGradient(uint h) {
  return vec3(float(h & 1023u), float((h >> 10) & 1023u), float((h >> 20) & 1023u)) / 511.5 - 1.0;
}

// 3 次元の勾配ノイズ。およそ -1〜1。格子の間隔は 1。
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
  return mix(
    mix(mix(n000, n100, w.x), mix(n010, n110, w.x), w.y),
    mix(mix(n001, n101, w.x), mix(n011, n111, w.x), w.y),
    w.z);
}

// 格子点を周期で折り返す。period の成分が 0 の軸は折り返さない。
ivec3 fx_wrapCell(vec3 cell, vec3 period) {
  vec3 safe = max(period, vec3(1.0));
  return ivec3(mix(cell, cell - safe * floor(cell / safe), step(0.5, period)));
}

// 周期つきの 3 次元の勾配ノイズ。period の各成分が正なら、その軸は period（整数）ごとに繰り返す。
// period が 0 の軸は fx_gradientNoise と同じ。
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
  return mix(
    mix(mix(n000, n100, w.x), mix(n010, n110, w.x), w.y),
    mix(mix(n001, n101, w.x), mix(n011, n111, w.x), w.y),
    w.z);
}

// フラクタルノイズ（noise.fbm と同じ計算）。0〜1。q は格子の座標、period は q.xy と q.z の周期（0 なら周期なし）。
// 勾配ノイズを重ねた値は 0 の近くに集まるので、2.8 倍に広げてから 0.5 を中心に切り詰める。
float fx_fbm(vec3 q, int octaves, uint seed, vec3 period) {
  float sum = 0.0;
  float amplitude = 0.5;
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    // オクターブごとに seed を変えて、同じ模様が重ならないようにする。
    sum += amplitude * fx_gradientNoiseTiled(q, seed + uint(i) * 0x9e3779b9u, period);
    total += amplitude;
    amplitude *= 0.5;
    q.xy *= 2.0;
    period.xy *= 2.0;
  }
  return clamp(0.5 + 0.5 * 2.8 * sum / total, 0.0, 1.0);
}

// 角度（度）だけ、画面上で時計回りに回す。
vec2 fx_rotate(vec2 v, float degreesClockwise) {
  float a = radians(degreesClockwise);
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

// プリマルチプライドの色を、ストレートアルファの RGB にする。アルファが 0 なら 0。
vec3 fx_straight(vec4 color) {
  return color.a > 0.0 ? color.rgb / color.a : vec3(0.0);
}
`;

const MAIN = `
void main() {
  fx_fragColor = node(v_uv);
}
`;

/** `radiusPx` → `RADIUS_PX`。enum の選択肢を GLSL の定数名にするのに使う。 */
function constantName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

/**
 * ノード定義から uniform の宣言を作る。
 * 入力とパラメータは `u_<名前>`。enum は選択肢の番号（int）で、`<名前>_<選択肢>` の定数も用意する。
 */
export function uniformDeclarations(def: NodeDef): string {
  const lines: string[] = [];
  for (const name of Object.keys(def.inputs)) lines.push(`uniform sampler2D u_${name};`);
  for (const [name, param] of Object.entries(def.params)) {
    switch (param.kind) {
      case "number":
        lines.push(`uniform float u_${name};`);
        break;
      case "int":
        lines.push(`uniform int u_${name};`);
        break;
      case "bool":
        lines.push(`uniform bool u_${name};`);
        break;
      case "vec2":
        lines.push(`uniform vec2 u_${name};`);
        break;
      case "color":
        lines.push(`uniform vec4 u_${name};`);
        break;
      case "enum":
        lines.push(`uniform int u_${name};`);
        param.options.forEach((option, index) => {
          lines.push(`const int ${constantName(name)}_${constantName(option)} = ${index};`);
        });
        break;
      case "gradient":
        lines.push(`uniform sampler2D u_${name};`);
        break;
      case "file":
        // 読み込んだ画像と、その大きさ（px）・アニメーション画像のフレーム数。
        lines.push(`uniform sampler2D u_${name};`);
        lines.push(`uniform vec2 u_${name}Size;`);
        lines.push(`uniform int u_${name}Frames;`);
        break;
    }
  }
  return lines.join("\n");
}

/** `vec4 node(vec2 uv)` を含む本体から、フラグメントシェーダー全体を組み立てる。 */
export function fragmentSource(body: string, declarations = ""): string {
  // #line 1 を入れて、コンパイルエラーの行番号をノードが書いた本体の行に合わせる。
  return `${PRELUDE}\n${declarations}\n#line 1\n${body}\n${MAIN}`;
}
