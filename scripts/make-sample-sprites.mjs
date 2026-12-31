// examples/assets/ のサンプル画像（スライム）を作る。画像加工の例（アウトライン、ヒットフラッシュ、色替え）が読み込む。
// 絵は下の文字の並びで決まる。作り直しても、同じファイルになる。
//   node scripts/make-sample-sprites.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const PALETTE = {
  ".": [0, 0, 0, 0],
  o: [27, 42, 58, 255], // 輪郭
  g: [79, 192, 79, 255], // 体
  l: [143, 224, 143, 255], // 明るい部分
  d: [47, 143, 63, 255], // 影
  w: [255, 255, 255, 255], // 白目、つや
  k: [16, 24, 32, 255], // 黒目
};

// 16×14。上下に 1 行ずつ追加して、16×16 のコマにする。
const BODY = [
  "................",
  ".....oooooo.....",
  "...oollllllgoo..",
  "..olllwlgggggdo.",
  ".ollwwlggggggddo",
  ".olllggggggggddo",
  "olggkwggggkwgddo",
  "olggkkggggkkgddo",
  "olggggggggggdddo",
  "olgggggoogggdddo",
  ".odggggggggdddo.",
  ".oddddddddddddo.",
  "..oooooooooooo..",
  "................",
];
const EMPTY = "................";

/** 通常、つぶれる、通常、伸びる、の 4 コマ。足元（下端）の位置は変えない。 */
const FRAMES = [
  [EMPTY, ...BODY, EMPTY],
  [EMPTY, EMPTY, ...BODY.slice(0, 5), ...BODY.slice(6), EMPTY],
  [EMPTY, ...BODY, EMPTY],
  [...BODY.slice(0, 6), BODY[5], ...BODY.slice(6), EMPTY],
];

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(data, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, data, tail]);
}

/** 8 ビット RGBA、フィルタなしの PNG。 */
function png(rows) {
  const width = rows[0].length;
  const height = rows.length;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  rows.forEach((row, y) => {
    [...row].forEach((char, x) => raw.set(PALETTE[char], y * (width * 4 + 1) + 1 + x * 4));
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const dir = join(fileURLToPath(new URL("..", import.meta.url)), "examples/assets");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "slime.png"), png(FRAMES[0]));
// 4 コマを横に並べたスプライトシート。
writeFileSync(join(dir, "slime-bounce.png"), png(FRAMES[0].map((_, y) => FRAMES.map((frame) => frame[y]).join(""))));
