// 外部依存ゼロの純粋 TypeScript GIF87a / GIF89a デコーダ（Wave 12）。
// アニメーション参照キャラ（--ref <file.gif>）と、参考素材解析（fxgraph analyze <file.gif>）で使う。

export interface DecodedGif {
  width: number;
  height: number;
  /** 各フレームの RGBA8 ストレートアルファ画像（行 0 が上端、幅×高さ×4 バイト）。 */
  frames: Uint8Array[];
  /** 各フレームの表示時間（ミリ秒）。 */
  delaysMs: number[];
  /** NETSCAPE2.0 拡張または複数フレームに基づくループ有無。 */
  loop: boolean;
}

function readU16LE(data: Uint8Array, offset: number): number {
  return data[offset]! | (data[offset + 1]! << 8);
}

/** GIF の LZW 圧縮ビットストリームをインデックス配列へ展開する。 */
function decodeLzw(minCodeSize: number, bytes: Uint8Array, expectedPixels: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4096);
  for (let i = 0; i < clearCode; i++) {
    prefix[i] = -1;
    suffix[i] = i;
  }

  const out = new Uint8Array(expectedPixels);
  let outPos = 0;
  let bitBuf = 0;
  let bitCount = 0;
  let bytePos = 0;
  let prevCode = -1;
  let firstChar = 0;

  const readCode = (): number => {
    while (bitCount < codeSize) {
      if (bytePos >= bytes.length) return eoiCode;
      bitBuf |= bytes[bytePos++]! << bitCount;
      bitCount += 8;
    }
    const code = bitBuf & ((1 << codeSize) - 1);
    bitBuf >>>= codeSize;
    bitCount -= codeSize;
    return code;
  };

  while (outPos < expectedPixels) {
    const code = readCode();
    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      nextCode = eoiCode + 1;
      prevCode = -1;
      continue;
    }
    if (code === eoiCode) break;

    let cur = code;
    let stackLen = 0;
    if (cur >= nextCode) {
      if (prevCode < 0) break;
      stack[stackLen++] = firstChar;
      cur = prevCode;
    }
    while (cur >= clearCode && stackLen < 4096) {
      stack[stackLen++] = suffix[cur]!;
      cur = prefix[cur]!;
    }
    firstChar = suffix[cur]!;
    stack[stackLen++] = firstChar;

    for (let i = stackLen - 1; i >= 0 && outPos < expectedPixels; i--) {
      out[outPos++] = stack[i]!;
    }

    if (prevCode >= 0 && nextCode < 4096) {
      prefix[nextCode] = prevCode;
      suffix[nextCode] = firstChar;
      nextCode++;
      if (nextCode === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prevCode = code;
  }
  return out;
}

/** バイト列が GIF87a / GIF89a か判定する。 */
export function isGifBytes(data: Uint8Array): boolean {
  if (data.length < 6) return false;
  const sig = String.fromCharCode(data[0]!, data[1]!, data[2]!, data[3]!, data[4]!, data[5]!);
  return sig === "GIF87a" || sig === "GIF89a";
}

/** GIF87a / GIF89a を全フレーム RGBA8 へデコードする。 */
export function decodeGif(data: Uint8Array): DecodedGif {
  if (!isGifBytes(data) || data.length < 13) {
    throw new Error("GIF ファイルのヘッダが正しくありません。");
  }
  const width = readU16LE(data, 6);
  const height = readU16LE(data, 8);
  if (width <= 0 || height <= 0 || width * height > 16_777_216) {
    throw new Error(`GIF のキャンバスサイズ（${width}×${height}）が不正です。`);
  }
  const packed = data[10]!;
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = hasGct ? 1 << ((packed & 0x07) + 1) : 0;

  let pos = 13;
  let globalPalette: Uint8Array | null = null;
  if (hasGct) {
    if (pos + gctSize * 3 > data.length) {
      throw new Error("GIF のグローバルカラーテーブルが途中で切れています。");
    }
    globalPalette = data.subarray(pos, pos + gctSize * 3);
    pos += gctSize * 3;
  }

  const readSubBlocks = (): Uint8Array => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (pos < data.length) {
      const len = data[pos++]!;
      if (len === 0) break;
      const slice = data.subarray(pos, Math.min(data.length, pos + len));
      chunks.push(slice);
      total += slice.length;
      pos += len;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  };

  const frames: Uint8Array[] = [];
  const delaysMs: number[] = [];
  let loop = false;

  // Graphic Control Extension 状態
  let gceDelay = 100;
  let gceTransparentIndex = -1;
  let gceDisposal = 0;

  const canvas = new Uint8Array(width * height * 4);

  while (pos < data.length) {
    const introducer = data[pos++]!;
    if (introducer === 0x3b) break; // Trailer

    if (introducer === 0x21) {
      // Extension
      if (pos >= data.length) break;
      const label = data[pos++]!;
      if (label === 0xf9) {
        // Graphic Control Extension
        if (pos >= data.length) break;
        const blockSize = data[pos++]!;
        if (pos + blockSize > data.length) break;
        if (blockSize >= 4) {
          const flags = data[pos]!;
          gceDisposal = (flags >> 2) & 0x07;
          const hasTrans = (flags & 0x01) !== 0;
          const delayCs = readU16LE(data, pos + 1);
          gceDelay = delayCs > 0 ? delayCs * 10 : 100;
          gceTransparentIndex = hasTrans ? data[pos + 3]! : -1;
        }
        pos += blockSize;
        if (pos < data.length && data[pos] === 0) pos++;
      } else if (label === 0xff) {
        // Application Extension (NETSCAPE2.0)
        if (pos >= data.length) break;
        const blockSize = data[pos++]!;
        if (pos + blockSize > data.length) break;
        const appId = String.fromCharCode(...data.subarray(pos, pos + blockSize));
        pos += blockSize;
        const sub = readSubBlocks();
        if (appId === "NETSCAPE2.0" && sub.length >= 3 && sub[0] === 1) {
          const repeatCount = readU16LE(sub, 1);
          loop = repeatCount === 0;
        }
      } else {
        readSubBlocks();
      }
      continue;
    }

    if (introducer === 0x2c) {
      // Image Descriptor
      if (pos + 9 > data.length) break;
      const left = readU16LE(data, pos);
      const top = readU16LE(data, pos + 2);
      const iw = readU16LE(data, pos + 4);
      const ih = readU16LE(data, pos + 6);
      const imgPacked = data[pos + 8]!;
      pos += 9;

      const hasLct = (imgPacked & 0x80) !== 0;
      const interlaced = (imgPacked & 0x40) !== 0;
      const lctSize = hasLct ? 1 << ((imgPacked & 0x07) + 1) : 0;
      let palette = globalPalette;
      if (hasLct) {
        if (pos + lctSize * 3 > data.length) {
          throw new Error("GIF のローカルカラーテーブルが途中で切れています。");
        }
        palette = data.subarray(pos, pos + lctSize * 3);
        pos += lctSize * 3;
      }

      if (pos >= data.length) break;
      const minCodeSize = data[pos++]!;
      if (minCodeSize < 2 || minCodeSize > 11) {
        throw new Error(`GIF の LZW 最小コード長（${minCodeSize}）が不正です。`);
      }
      const compressed = readSubBlocks();
      const indices = decodeLzw(minCodeSize, compressed, iw * ih);

      const previousSnapshot = gceDisposal === 3 ? new Uint8Array(canvas) : null;

      // インターレース行順マップ
      const rowMap = new Int32Array(ih);
      if (interlaced) {
        const starts = [0, 4, 2, 1];
        const steps = [8, 8, 4, 2];
        let srcY = 0;
        for (let pass = 0; pass < 4; pass++) {
          for (let y = starts[pass]!; y < ih; y += steps[pass]!) {
            rowMap[srcY++] = y;
          }
        }
      } else {
        for (let y = 0; y < ih; y++) rowMap[y] = y;
      }

      if (palette) {
        for (let sy = 0; sy < ih; sy++) {
          const dy = top + rowMap[sy]!;
          if (dy < 0 || dy >= height) continue;
          for (let sx = 0; sx < iw; sx++) {
            const dx = left + sx;
            if (dx < 0 || dx >= width) continue;
            const idx = indices[sy * iw + sx]!;
            if (idx === gceTransparentIndex) continue;
            const pi = idx * 3;
            const dst = (dy * width + dx) * 4;
            canvas[dst] = palette[pi] ?? 0;
            canvas[dst + 1] = palette[pi + 1] ?? 0;
            canvas[dst + 2] = palette[pi + 2] ?? 0;
            canvas[dst + 3] = 255;
          }
        }
      }

      frames.push(new Uint8Array(canvas));
      delaysMs.push(gceDelay);

      if (gceDisposal === 2) {
        for (let y = top; y < Math.min(height, top + ih); y++) {
          for (let x = left; x < Math.min(width, left + iw); x++) {
            const dst = (y * width + x) * 4;
            canvas[dst] = 0;
            canvas[dst + 1] = 0;
            canvas[dst + 2] = 0;
            canvas[dst + 3] = 0;
          }
        }
      } else if (gceDisposal === 3 && previousSnapshot) {
        canvas.set(previousSnapshot);
      }

      // Reset GCE for next frame
      gceDelay = 100;
      gceTransparentIndex = -1;
      gceDisposal = 0;
      continue;
    }

    // 未知のバイトは終了
    break;
  }

  if (frames.length === 0) {
    throw new Error("GIF ファイルに画像フレームが含まれていません。");
  }
  return { width, height, frames, delaysMs, loop };
}
