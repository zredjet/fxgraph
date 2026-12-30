import { defineNode, p } from "../define";

export default defineNode({
  type: "image.atlas",
  summary:
    "Nano Banana 3 等で生成した複数モチーフ入り透過スプライトシートを、各タイルの縦横比を保ったまま粒子用アトラス（sheet）または単一タイル（tile）へ正規化して読み込む。エッジのマット色除去（defringe）と輝度ベースの発光抽出（emissiveThreshold）にも対応する",
  inputs: {},
  params: {
    path: p.file({
      doc: '画像のパス。透過スプライトシート画像の相対パス（"assets/petals-sheet.png" 等）。PNG / APNG / GIF / WebP に対応',
    }),
    columns: p.int({
      default: 4,
      hardMin: 1,
      hardMax: 64,
      doc: "シートの横タイル数（列数）。particle.simulate の cellCols と同じ値にする",
    }),
    rows: p.int({
      default: 2,
      hardMin: 1,
      hardMax: 64,
      doc: "シートの縦タイル数（行数）。particle.simulate の cellRows と同じ値にする",
    }),
    mode: p.enum({
      default: "sheet",
      options: ["sheet", "tile"],
      doc: "読み込み形式。sheet は全タイルをキャンバス全体の等分割グリッドへ再配置し particle.simulate / particle.emit の入力へ直結できる。tile は tile 番号の 1 枚だけを縦横比を保って中央へ取り出す",
    }),
    tile: p.number({
      default: 0,
      min: -1,
      max: 64,
      doc: "タイル番号。mode=tile のときに表示する番号（0 始まり）。負の値にするとフレーム番号で自動送りされる",
    }),
    pad: p.number({
      default: 0.04,
      min: 0,
      max: 0.25,
      doc: "セル内余白。各セル内側に確保する透明余白の割合。粒子を回転・縮小したときの隣セル色滲みを防ぐ",
    }),
    alphaCutoff: p.number({
      default: 0.03,
      min: 0,
      max: 0.5,
      doc: "背景ゴミ除去。このアルファ未満の微弱な背景ゴミを 0 へ切り落とす",
    }),
    defringe: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      doc: "縁マット除去。AI 生成 PNG の半透明縁に残る白・黒マット色を周囲の不透明色へ寄せて除去する強さ（0 で無効）",
    }),
    emissiveThreshold: p.number({
      default: 0,
      min: 0,
      max: 1,
      doc: "発光抽出のしきい値。0 より大きくすると、この輝度を超える明るい画素だけを発光（emissive）マップとして抽出する",
    }),
    filter: p.enum({
      default: "linear",
      options: ["linear", "nearest"],
      doc: "拡大縮小時の補間。ドット絵タイルには nearest、手描き・水彩タイルには linear を選ぶ",
    }),
  },
  example: { path: "assets/painterly-sparks.png", columns: 4, rows: 2, mode: "sheet", defringe: 0.6 },
  fragment: /* glsl */ `
vec4 atlas_sampleCell(vec2 gridCell, vec2 localPx, vec2 tileSize, int filt, vec2 pathSize) {
  vec2 clamped = (filt == FILTER_NEAREST)
    ? (floor(clamp(localPx, vec2(0.0), tileSize - 1.0)) + 0.5)
    : clamp(localPx, vec2(0.5), tileSize - 0.5);
  return texture(u_path, (gridCell * tileSize + clamped) / pathSize);
}

vec4 node(vec2 uv) {
  int cols = max(1, u_columns);
  int rows = max(1, u_rows);
  vec2 grid = vec2(float(cols), float(rows));
  vec2 tileSize = u_pathSize / grid;

  vec2 gridCell = vec2(0.0);
  vec2 cellUv = uv;
  vec2 dstCellSize = u_size;

  if (u_mode == MODE_SHEET) {
    vec2 scaled = uv * grid;
    gridCell = clamp(floor(scaled), vec2(0.0), grid - 1.0);
    cellUv = fract(scaled);
    dstCellSize = u_size / grid;
  } else {
    int count = cols * rows;
    int rawIdx = u_tile < 0.0 ? u_frame : int(floor(u_tile + 1e-5));
    int idx = rawIdx - (rawIdx / count) * count;
    if (idx < 0) idx += count;
    gridCell = vec2(float(idx - (idx / cols) * cols), float(idx / cols));
    cellUv = uv;
    dstCellSize = u_size;
  }

  float pad = clamp(u_pad, 0.0, 0.4);
  vec2 innerUv = (cellUv - vec2(pad)) / max(1e-4, 1.0 - 2.0 * pad);
  if (innerUv.x < 0.0 || innerUv.y < 0.0 || innerUv.x > 1.0 || innerUv.y > 1.0) return vec4(0.0);

  // 縦横比を保ってセル中央へ収める（長方形タイルや横長シートの歪みを防止）
  vec2 ratio = dstCellSize / max(tileSize, vec2(1.0));
  float zoom = min(ratio.x, ratio.y);
  vec2 origin = (dstCellSize - tileSize * zoom) * 0.5;
  vec2 localPx = (innerUv * dstCellSize - origin) / max(zoom, 1e-5);
  if (localPx.x < 0.0 || localPx.y < 0.0 || localPx.x >= tileSize.x || localPx.y >= tileSize.y) return vec4(0.0);

  vec4 c = atlas_sampleCell(gridCell, localPx, tileSize, u_filter, u_pathSize);
  float a = c.a;
  if (a <= u_alphaCutoff) return vec4(0.0);
  if (u_alphaCutoff > 0.001) {
    a = smoothstep(u_alphaCutoff, min(1.0, u_alphaCutoff + 0.06), a) * a;
  }
  vec3 rgb = fx_straight(c);

  // 半透明縁のデフリンジ（周囲の不透明ピクセル色へ寄せる）
  if (u_defringe > 0.01 && a < 0.88) {
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    vec2 dirs[4] = vec2[4](vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0));
    for (int i = 0; i < 4; i++) {
      vec4 nb = atlas_sampleCell(gridCell, localPx + dirs[i] * 1.5, tileSize, u_filter, u_pathSize);
      if (nb.a > 0.65) {
        acc += fx_straight(nb) * nb.a;
        wSum += nb.a;
      }
    }
    if (wSum > 0.01) {
      float pull = clamp((1.0 - a / 0.88) * u_defringe, 0.0, 1.0);
      rgb = mix(rgb, acc / wSum, pull);
    }
  }

  // 輝度しきい値による自発光エミッシブ抽出
  if (u_emissiveThreshold > 0.001) {
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    float mask = smoothstep(u_emissiveThreshold, min(1.0, u_emissiveThreshold + 0.18), luma);
    a *= mask;
    if (a <= 0.001) return vec4(0.0);
  }

  return vec4(rgb * a, a);
}
`,
});
