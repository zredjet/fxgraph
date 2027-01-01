import { MAX_SHEET_SIDE } from "../../graph/flipbook";
import { MAX_VOLUME_SLICES, MIN_SLICE_SIDE, volumeCanvas, volumeGrid, volumeSheetSize } from "../../graph/volume";
import { defineNode, p } from "../define";

export default defineNode({
  type: "image.volume",
  summary:
    "上流で描いた断面の絵を縦に積んで立体（ボリューム）にし、光と影をつけて斜めから描く。くぼみに落ちる影と、手前の塊が奥を隠す重なりが出る。出力は明るさとアルファなので、後ろに color.ramp（keepAlpha: true）をつないで色を付ける。爆発、煙、竜巻に",
  inputs: {
    in: {
      doc: "断面の濃さ。明るさ 0〜1 を読む（白い図形なら被覆率）。立体を真上から見た図として描き、絵の下が手前、中央が縦の軸になる。上流の式では、断面の高さ z（0 が下、1 が上）を使える。例: 球の半径 \"0.3 * sqrt(1 - pow(2 * z - 1, 2))\"",
    },
    glow: { doc: "断面の発光の強さ。明るさ 0〜1 を読む。影の中でも光らせる部分（爆発の芯など）に使う", optional: true },
  },
  params: {
    slices: p.int({
      default: 32,
      hardMin: 8,
      hardMax: MAX_VOLUME_SLICES,
      doc: "断面の数。強くねじれた形や、縦に細かい形では増やす。描画の時間は、断面の数に比例する",
    }),
    sliceScale: p.number({
      default: 0.5,
      hardMin: 0.0625,
      hardMax: 1,
      min: 0.25,
      max: 1,
      animatable: false,
      doc: "断面の解像度（キャンバスの大きさに対する倍率）",
    }),
    center: p.vec2({ default: [0.5, 0.5], doc: "立体の中心を置く位置（UV）" }),
    height: p.number({ default: 0.6, hardMin: 0.01, hardMax: 2, min: 0.1, max: 1, doc: "立体の高さ（短辺を 1.0 とする長さ）。断面の図形の大きさと同じ単位なので、球なら直径に合わせる（縁を大きくぼかした円なら、直径の 0.8 倍ほど）。図形が大きくなるときは、一緒に動かす" }),
    tilt: p.number({ default: 20, hardMin: 0, hardMax: 90, unit: "deg", doc: "見下ろす角度（度）。0 で真横、90 で真上から見る" }),
    spin: p.number({ default: 0, unit: "deg", doc: "縦の軸まわりの回転（度）。上から見て時計回りが正。光の向きは回らない" }),
    density: p.number({ default: 1, hardMin: 0, min: 0.1, max: 4, doc: "濃さの倍率。1 のとき、明るさ 1 の部分は、厚さ 0.0625 で 95% 不透明になる。小さくすると、煙のように透ける" }),
    lightAngle: p.number({ default: -135, unit: "deg", doc: "光の向き（光源のある側）。0 が右、−90 が上、−135 が左上" }),
    lightElevation: p.number({ default: 20, hardMin: 0, hardMax: 90, unit: "deg", doc: "光源の手前への角度（度）。0 で画面に沿った光、90 で正面からの光。大きいほど、影が減って平らに見える" }),
    shadow: p.number({ default: 1, hardMin: 0, min: 0, max: 3, doc: "自己影の強さ。0 で影なし。小さくすると、光が中まで通る" }),
    ambient: p.number({ default: 0.12, hardMin: 0, hardMax: 1, doc: "影の中に残る明るさ" }),
    glowStrength: p.number({ default: 1, hardMin: 0, min: 0, max: 3, doc: "glow の倍率。glow をつながないときは使わない" }),
  },
  example: { slices: 32, height: 0.6, tilt: 20 },
  check({ canvas, params, path }) {
    const slices = Number(params.slices);
    const slice = volumeCanvas(canvas, Number(params.sliceScale));
    const sheet = volumeSheetSize({ canvas: slice, ...volumeGrid(slices) });
    if (Math.min(slice.width, slice.height) < MIN_SLICE_SIDE) {
      return [
        {
          code: "E_RANGE",
          path: `${path}.sliceScale`,
          message: `断面の大きさが ${slice.width}×${slice.height} になります。短辺は ${MIN_SLICE_SIDE} px 以上にします。`,
          hint: "sliceScale を大きくするか、canvas.size を大きくする。",
        },
      ];
    }
    if (Math.max(sheet.width, sheet.height) > MAX_SHEET_SIDE) {
      return [
        {
          code: "E_RANGE",
          path: `${path}.sliceScale`,
          message: `断面のシートの大きさが ${sheet.width}×${sheet.height} になります。1 辺は ${MAX_SHEET_SIDE} px までです。`,
          hint: "sliceScale か slices を小さくする。",
        },
      ];
    }
    return [];
  },
  // 座標は、x が右、y が上、z が奥。単位は短辺を 1.0 とする長さ。断面のシートの R が濃さ、G が発光。
  volume: /* glsl */ `
const int VIEW_STEPS = 64;
const int LIGHT_STEPS = 16;
// 影を調べる距離。
const float LIGHT_REACH = 0.35;

vec2 readSlice(vec2 uv, float index) {
  vec2 origin = vec2(mod(index, u_grid.x), floor(index / u_grid.x));
  // 隣の断面と混ざらないように、端の画素の中央までにとどめる。
  vec2 px = clamp(uv * u_sliceSize, vec2(0.5), u_sliceSize - 0.5);
  return texture(u_sheet, (origin * u_sliceSize + px) / (u_grid * u_sliceSize)).rg;
}

// 立体の中の点の、濃さと発光。halfSize は、横と奥行きの範囲の半分。
vec2 readVolume(vec3 p, vec2 halfSize) {
  float h = p.y / u_height + 0.5;
  if (abs(p.x) > halfSize.x || abs(p.z) > halfSize.y || h < 0.0 || h > 1.0) return vec2(0.0);
  float last = float(u_slices) - 1.0;
  float k = clamp(h * float(u_slices) - 0.5, 0.0, last);
  float below = floor(k);
  vec2 uv = vec2(0.5 + 0.5 * p.x / halfSize.x, 0.5 - 0.5 * p.z / halfSize.y);
  return clamp(mix(readSlice(uv, below), readSlice(uv, min(below + 1.0, last)), k - below), 0.0, 1.0);
}

vec4 node(vec2 uv) {
  vec2 halfSize = 0.5 * u_size / fx_shortSide();
  float tilt = radians(u_tilt);
  float spin = radians(u_spin);
  // 画面の上と、画面の奥の向き。
  vec3 up = vec3(0.0, cos(tilt), sin(tilt));
  vec3 forward = vec3(0.0, -sin(tilt), cos(tilt));
  // 立体を時計回りに回す代わりに、視線と光を逆に回す。
  mat3 turn = mat3(cos(spin), 0.0, sin(spin), 0.0, 1.0, 0.0, -sin(spin), 0.0, cos(spin));
  vec2 screen = fx_unit(uv - u_center);
  vec3 from = turn * (vec3(screen.x, 0.0, 0.0) - up * screen.y);
  vec3 ray = turn * forward;
  float angle = radians(u_lightAngle);
  float elevation = radians(u_lightElevation);
  vec3 light = turn * (cos(elevation) * (vec3(cos(angle), 0.0, 0.0) - up * sin(angle)) - sin(elevation) * forward);

  // 視線と、立体の範囲（直方体）が重なる区間。
  vec3 extent = vec3(halfSize.x, 0.5 * u_height, halfSize.y);
  vec3 safeRay = mix(ray, vec3(1e-6), lessThan(abs(ray), vec3(1e-6)));
  vec3 a = (-extent - from) / safeRay;
  vec3 b = (extent - from) / safeRay;
  vec3 near = min(a, b);
  vec3 far = max(a, b);
  float start = max(near.x, max(near.y, near.z));
  float end = min(far.x, min(far.y, far.z));
  if (end <= start) return vec4(0.0);

  float stepLength = (end - start) / float(VIEW_STEPS);
  float lightStep = LIGHT_REACH / float(LIGHT_STEPS);
  float visible = 1.0;
  float sum = 0.0;
  for (int i = 0; i < VIEW_STEPS; i++) {
    vec3 p = from + ray * (start + (float(i) + 0.5) * stepLength);
    vec2 here = readVolume(p, halfSize);
    if (here.x < 0.004) continue;
    float shade = 1.0;
    if (u_shadow > 0.0) {
      float blocked = 0.0;
      for (int j = 0; j < LIGHT_STEPS; j++) blocked += readVolume(p + light * (float(j) + 0.5) * lightStep, halfSize).x;
      shade = exp(-12.0 * u_shadow * blocked * lightStep);
    }
    // 濃さを 2 乗して、断面の縁の薄い部分が霧のように広がることを防ぐ。
    float opacity = 1.0 - exp(-48.0 * u_density * here.x * here.x * stepLength);
    sum += visible * opacity * (u_ambient + (1.0 - u_ambient) * shade + u_glowStrength * here.y);
    visible *= 1.0 - opacity;
    if (visible < 0.003) break;
  }
  return vec4(vec3(sum), 1.0 - visible);
}
`,
});
