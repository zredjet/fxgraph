import type { EaseName } from "./types";

/** イージング。u は 0〜1。どれも 0 で 0、1 で 1 を返し、途中で 0〜1 の外へ出ない。 */
export function ease(name: EaseName, u: number): number {
  switch (name) {
    case "linear":
      return u;
    case "inQuad":
      return u * u;
    case "outQuad":
      return 1 - (1 - u) * (1 - u);
    case "inOutQuad":
      return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
    case "inCubic":
      return u * u * u;
    case "outCubic":
      return 1 - (1 - u) ** 3;
    case "inOutCubic":
      return u < 0.5 ? 4 * u * u * u : 1 - 4 * (1 - u) ** 3;
    case "inExpo":
      return u <= 0 ? 0 : 2 ** (10 * u - 10);
    case "outExpo":
      return u >= 1 ? 1 : 1 - 2 ** (-10 * u);
    case "step":
      return u < 1 ? 0 : 1;
  }
}
