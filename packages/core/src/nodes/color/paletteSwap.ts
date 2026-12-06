import { defineNode, p } from "../define";

/** 置き換えペアの上限。 */
const MAX_SWAPS = 32;

function swapShader(fromColors: readonly (readonly [number, number, number])[], toColors: readonly (readonly [number, number, number, number])[]): string {
  const count = fromColors.length;
  const fromList = fromColors.map((c) => `vec3(${c.map((v) => v.toFixed(6)).join(", ")})`).join(", ");
  const toList = toColors.map((c) => `vec4(${c.map((v) => v.toFixed(6)).join(", ")})`).join(", ");
  return /* glsl */ `
uniform sampler2D u_src;
uniform float u_tolerance;
uniform float u_softness;

vec4 node(vec2 uv) {
  vec4 c = texture(u_src, uv);
  float alpha = clamp(c.a, 0.0, 1.0);
  if (alpha <= 0.0) return vec4(0.0);
  vec3 src = clamp(fx_straight(c), 0.0, 1.0);
  const vec3 FROM[${count}] = vec3[${count}](${fromList});
  const vec4 TO[${count}] = vec4[${count}](${toList});

  float bestDist = 1e9;
  vec4 bestTo = vec4(src, 1.0);
  for (int i = 0; i < ${count}; i++) {
    float dist = length(src - FROM[i]);
    if (dist < bestDist) {
      bestDist = dist;
      bestTo = TO[i];
    }
  }
  float w = u_softness > 0.0
    ? 1.0 - smoothstep(u_tolerance, u_tolerance + u_softness, bestDist)
    : (bestDist <= u_tolerance ? 1.0 : 0.0);
  vec3 outRgb = mix(src, bestTo.rgb, w);
  float outA = alpha * mix(1.0, bestTo.a, w);
  return vec4(outRgb * outA, outA);
}
`;
}

export default defineNode({
  type: "color.paletteSwap",
  summary: "指定した色だけを別の色に置き換える。既存スプライトの服や体色だけを変え、目・縁取り・光沢を保つ色替えに使う",
  inputs: {
    in: { doc: "元の画像" },
  },
  params: {
    from: p.gradient({
      default: ["#44cc66", "#228844"],
      doc: `置き換え元の色（並べて書く。to と同じ数にする。2〜${MAX_SWAPS} 色）`,
    }),
    to: p.gradient({
      default: ["#ee5544", "#992222"],
      doc: `置き換え先の色（from と同じ順・同じ数で並べる。$名前や色の式も書ける）`,
    }),
    tolerance: p.number({
      default: 0.08,
      hardMin: 0,
      hardMax: 2,
      min: 0,
      max: 0.5,
      doc: "一致とみなす色差（RGB の距離。ドット絵なら 0.02〜0.08、アンチエイリアス付きなら 0.15〜0.3）",
    }),
    softness: p.number({
      default: 0.02,
      hardMin: 0,
      hardMax: 1,
      min: 0,
      max: 0.3,
      doc: "境界のなじませ幅（色差が tolerance 付近の画素を滑らかになじませる。ドット絵なら 0）",
    }),
  },
  example: { from: ["#44cc66", "#228844"], to: ["#ee5544", "#992222"], tolerance: 0.08, softness: 0 },
  check({ params }) {
    const from = params.from;
    const to = params.to;
    if (typeof from !== "object" || !("stops" in from) || typeof to !== "object" || !("stops" in to)) return [];
    const issues: { code: string; path: string; message: string; hint?: string }[] = [];
    if (from.stops.length > MAX_SWAPS) {
      issues.push({ code: "E_RANGE", path: "from", message: `from に書ける色は ${MAX_SWAPS} 色までです（実際は ${from.stops.length} 色）。` });
    }
    if (to.stops.length > MAX_SWAPS) {
      issues.push({ code: "E_RANGE", path: "to", message: `to に書ける色は ${MAX_SWAPS} 色までです（実際は ${to.stops.length} 色）。` });
    }
    if (from.stops.length !== to.stops.length) {
      issues.push({
        code: "E_RANGE",
        path: "to",
        message: `from（${from.stops.length} 色）と to（${to.stops.length} 色）の色の数が合っていません。`,
        hint: "from と to を同じ色数にして、同じ順で対応させる。",
      });
    }
    return issues;
  },
  render(ctx) {
    const { from, to, tolerance, softness } = ctx.params;
    const count = Math.min(MAX_SWAPS, from.stops.length, to.stops.length);
    const fromColors = from.stops.slice(0, count).map(({ color }): readonly [number, number, number] =>
      color[3] > 0 ? [color[0] / color[3], color[1] / color[3], color[2] / color[3]] : [0, 0, 0],
    );
    const toColors = to.stops.slice(0, count).map(({ color }): readonly [number, number, number, number] =>
      color[3] > 0 ? [color[0] / color[3], color[1] / color[3], color[2] / color[3], color[3]] : [0, 0, 0, 0],
    );
    return ctx.pass(swapShader(fromColors, toColors), { u_tolerance: tolerance, u_softness: softness }, { u_src: ctx.inputs.in });
  },
});
