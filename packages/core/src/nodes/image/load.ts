import { defineNode, p } from "../define";

export default defineNode({
  type: "image.load",
  summary:
    "PNG / APNG / GIF / WebP 画像を読み込む。既存のスプライトやアニメ GIF に、アウトライン、ヒットフラッシュ、色替えなどの加工をするときの入口。アニメ画像（複数フレームの GIF / APNG / WebP）は自動でコマ進行する",
  inputs: {},
  params: {
    path: p.file({
      doc: '画像のパス。PNG / APNG / GIF / WebP をグラフファイルのあるフォルダからの相対パスで書く（"sprites/hero.png"、"sprites/walk.gif"）。絶対パスと URL は書けない',
    }),
    fit: p.enum({
      default: "none",
      options: ["none", "contain", "cover", "stretch"],
      doc: "キャンバスへの置き方。none は等倍で中央に置く（1 画素が 1 画素になるので、ドット絵がぼけない。キャンバスより大きい場合は、はみ出した部分が切れる）。contain は全体が収まるように、cover はキャンバスを埋めるように、縦横比を保って拡大縮小する。stretch は縦横比を無視して引き伸ばす",
    }),
    filter: p.enum({ default: "linear", options: ["linear", "nearest"], doc: "拡大縮小したときの補間。ドット絵を拡大するときは nearest。fit が none なら、どちらでも同じ" }),
    columns: p.int({
      default: 1,
      hardMin: 1,
      hardMax: 256,
      doc: "シートの列数（画像がスプライトシートのとき）。1 コマずつ、フレーム番号の順（左から右、上から下）に切り出す。アニメ GIF / APNG / WebP を読み込んだ場合は columns=1・rows=1 のまま自動で全フレームを展開する",
    }),
    rows: p.int({ default: 1, hardMin: 1, hardMax: 256, doc: "シートの行数（画像がスプライトシートのとき）" }),
    cell: p.number({
      default: -1,
      min: -1,
      max: 64,
      doc: "表示するコマ番号（0 始まり、端数切り捨て）。負のときは playback / speed / startFrame に従って自動で進む。0 以上を明示するとそのコマを直接表示（式やキーで制御可能）",
    }),
    playback: p.enum({
      default: "loop",
      options: ["loop", "fit", "pingpong", "once"],
      doc: "自動再生モード（cell が負のときに適用）。loop は 1 フレームごとに進み末尾で先頭へ戻る（既定）、fit はグラフ全体の尺（t: 0〜1）に合わせて全コマを 1 周再生、pingpong は往復再生、once は最終コマで停止",
    }),
    speed: p.number({
      default: 1,
      hardMin: -16,
      hardMax: 16,
      min: 0.25,
      max: 4,
      doc: "再生速度の倍率（cell が負のとき、既定 1。負の値で逆再生）",
    }),
    startFrame: p.int({
      default: 0,
      hardMin: -256,
      hardMax: 256,
      min: 0,
      max: 64,
      doc: "開始コマ番号（再生開始オフセット。cell が負のとき、既定 0）",
    }),
  },
  example: { path: "sprites/hero.png", fit: "contain", filter: "nearest" },
  fragment: /* glsl */ `
vec4 node(vec2 uv) {
  int cols = (u_columns == 1 && u_rows == 1 && u_pathFrames > 1) ? u_pathFrames : u_columns;
  int rows = u_rows;
  vec2 cellSize = u_pathSize / vec2(float(cols), float(rows));
  // キャンバスの 1px が、画像の何 px にあたるか。
  vec2 ratio = u_size / cellSize;
  vec2 zoom = vec2(1.0);
  if (u_fit == FIT_STRETCH) zoom = ratio;
  else if (u_fit == FIT_CONTAIN) zoom = vec2(min(ratio.x, ratio.y));
  else if (u_fit == FIT_COVER) zoom = vec2(max(ratio.x, ratio.y));
  vec2 origin = (u_size - cellSize * zoom) * 0.5;
  // 等倍のときは、画素の位置をそろえる。半端な位置に置くと、線形補間でぼける。
  if (u_fit == FIT_NONE) origin = floor(origin);
  vec2 local = (uv * u_size - origin) / zoom;
  if (local.x < 0.0 || local.y < 0.0 || local.x >= cellSize.x || local.y >= cellSize.y) return vec4(0.0);

  int count = cols * rows;
  int index = 0;
  if (u_cell >= 0.0) {
    int rawIndex = int(floor(u_cell + 1e-5));
    index = rawIndex - (rawIndex / count) * count;
    if (index < 0) index += count;
  } else if (u_playback == PLAYBACK_FIT) {
    if (u_loop) {
      float raw = (float(u_frame) * u_speed * float(count)) / float(max(u_frames, 1));
      int step = int(floor(raw + 1e-4)) + u_startFrame;
      index = step - (step / count) * count;
      if (index < 0) index += count;
    } else {
      float denom = float(max(u_frames - 1, 1));
      float scaled = u_speed >= 0.0
        ? (u_frames > 1 ? (float(u_frame) * u_speed * float(count)) / denom : 0.0)
        : (float(count) + (u_frames > 1 ? (float(u_frame) * u_speed * float(count)) / denom : 0.0));
      int step = min(count - 1, int(floor(clamp(scaled, 0.0, float(count)) + 1e-4))) + u_startFrame;
      index = clamp(step, 0, count - 1);
    }
  } else if (u_playback == PLAYBACK_PINGPONG) {
    int step = int(floor(float(u_frame) * u_speed + 1e-5)) + u_startFrame;
    if (count <= 1) {
      index = 0;
    } else {
      int span = 2 * (count - 1);
      int m = step - (step / span) * span;
      if (m < 0) m += span;
      index = m < count ? m : span - m;
    }
  } else if (u_playback == PLAYBACK_ONCE) {
    int base = (u_speed < 0.0 && u_startFrame == 0) ? (count - 1) : u_startFrame;
    int step = int(floor(float(u_frame) * u_speed + 1e-5)) + base;
    index = clamp(step, 0, count - 1);
  } else {
    // 既定: loop（speed == 1, startFrame == 0 で既存 u_frame % count と 100% バイト一致）
    int step = int(floor(float(u_frame) * u_speed + 1e-5)) + u_startFrame;
    index = step - (step / count) * count;
    if (index < 0) index += count;
  }
  vec2 gridCell = vec2(float(index - (index / cols) * cols), float(index / cols));
  if (u_filter == FILTER_NEAREST) local = floor(local) + 0.5;
  // 隣のコマの色が混ざらないように、コマの中の画素の中心までに切り詰める。
  else local = clamp(local, vec2(0.5), cellSize - 0.5);
  return texture(u_path, (gridCell * cellSize + local) / u_pathSize);
}
`,
});
