// エディタの 2D ライト試照プレビュー（法線マップ検証モード）用の純粋な計算。
// filter.normalMap で生成した接線空間法線マップ（RGB）に対し、仮想ポイントライトの拡散＋鏡面反射を計算する。
// UI 専用の確認表示であり、ファイルや書き出しには一切影響しない。

export interface NormalLightOptions {
  /** ライトの X 位置（UV、0〜1）。 */
  lightX: number;
  /** ライトの Y 位置（UV、0〜1、上が 0）。 */
  lightY: number;
  /** ライトの高さ Z（大きいほど正面から広く照らす）。 */
  lightZ: number;
  /** ライトの色（RGB、0〜1）。 */
  color: readonly [number, number, number];
  /** 環境光の強さ（0〜1）。 */
  ambient: number;
  /** ハイライトの強さ（0〜1）。 */
  specular: number;
  /** 法線マップの G チャンネルを反転して読む（DirectX 系 +Y 下向き法線の確認用）。 */
  invertY: boolean;
}

export const DEFAULT_NORMAL_LIGHT: NormalLightOptions = {
  lightX: 0.3,
  lightY: 0.25,
  lightZ: 0.45,
  color: [1, 0.92, 0.78],
  ambient: 0.22,
  specular: 0.45,
  invertY: false,
};

function clamp255(value: number): number {
  return value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
}

/**
 * 接線空間法線マップ画像（ストレート RGBA）に仮想 2D ポイントライトを適用した RGBA バッファを返す。
 * OpenGL / Godot 4 既定の +X 右・+Y 上・+Z 手前の法線座標系で計算する。
 */
export function shadeNormalMapImage(
  src: { width: number; height: number; data: Uint8ClampedArray | Uint8Array },
  options: NormalLightOptions,
): Uint8ClampedArray {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(width * height * 4);
  if (width <= 0 || height <= 0) return out;

  const [lr, lg, lb] = options.color;
  const { lightX, lightY, lightZ, ambient, specular, invertY } = options;
  const albedo = 0.78;
  const invW = 1 / width;
  const invH = 1 / height;

  for (let y = 0; y < height; y++) {
    const py = (y + 0.5) * invH;
    // UV は下向きが +Y、OpenGL 接線空間法線は上向きが +Y なので符号を反転する。
    const dy = -(lightY - py);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3]!;
      if (a === 0) continue;

      let nx = data[i]! / 127.5 - 1;
      let ny = data[i + 1]! / 127.5 - 1;
      if (invertY) ny = -ny;
      let nz = Math.max(0.01, data[i + 2]! / 127.5 - 1);
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-6) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      }

      const px = (x + 0.5) * invW;
      const dx = lightX - px;
      const dist2 = dx * dx + dy * dy;
      const lLen = Math.hypot(dx, dy, lightZ);
      const lx = dx / lLen;
      const ly = dy / lLen;
      const lz = lightZ / lLen;

      const att = 1 / (1 + 1.4 * dist2);
      const ndotl = Math.max(0, nx * lx + ny * ly + nz * lz);
      const diff = ndotl * att;

      // Blinn-Phong ハーフベクトル（視線は正面 (0, 0, 1)）。
      let spec = 0;
      if (ndotl > 0 && specular > 0) {
        const hx = lx;
        const hy = ly;
        const hz = lz + 1;
        const hLen = Math.hypot(hx, hy, hz);
        const ndoth = Math.max(0, (nx * hx + ny * hy + nz * hz) / hLen);
        spec = Math.pow(ndoth, 24) * specular * att;
      }

      out[i] = clamp255((albedo * (ambient + diff * lr) + spec * lr) * 255);
      out[i + 1] = clamp255((albedo * (ambient + diff * lg) + spec * lg) * 255);
      out[i + 2] = clamp255((albedo * (ambient + diff * lb) + spec * lb) * 255);
      out[i + 3] = a;
    }
  }
  return out;
}
