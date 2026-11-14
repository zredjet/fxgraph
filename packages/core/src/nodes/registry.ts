// ノードのレジストリ。ノードを足したら、ここに 1 行足す。

import colorFill from "./color/fill";
import colorHsv from "./color/hsv";
import colorLevels from "./color/levels";
import colorOpacity from "./color/opacity";
import colorQuantize from "./color/quantize";
import colorRamp from "./color/ramp";
import compositeBlend from "./composite/blend";
import compositeLayers from "./composite/layers";
import compositeMask from "./composite/mask";
import type { NodeDef } from "./define";
import distortDisplace from "./distort/displace";
import distortPolar from "./distort/polar";
import filterBlur from "./filter/blur";
import filterDissolve from "./filter/dissolve";
import filterGlow from "./filter/glow";
import filterOutline from "./filter/outline";
import filterPixelate from "./filter/pixelate";
import filterThreshold from "./filter/threshold";
import filterTrail from "./filter/trail";
import gradientAngular from "./gradient/angular";
import gradientLinear from "./gradient/linear";
import gradientRadial from "./gradient/radial";
import imageLoad from "./image/load";
import noiseFbm from "./noise/fbm";
import noiseVoronoi from "./noise/voronoi";
import outputGif from "./output/gif";
import outputSequence from "./output/sequence";
import outputSpritesheet from "./output/spritesheet";
import particleEmit from "./particle/emit";
import particleSimulate from "./particle/simulate";
import shapeCircle from "./shape/circle";
import shapeLine from "./shape/line";
import shapePolygon from "./shape/polygon";
import shapeRect from "./shape/rect";
import shapeRing from "./shape/ring";
import transformAffine from "./transform/affine";
import transformRadial from "./transform/radial";
import transformTile from "./transform/tile";

/** 並び順は `fxgraph nodes` の表示順。生成、変形、粒、フィルタ、色、合成、出力の順。 */
const all: NodeDef[] = [
  shapeCircle,
  shapeRing,
  shapeRect,
  shapePolygon,
  shapeLine,
  gradientLinear,
  gradientRadial,
  gradientAngular,
  noiseFbm,
  noiseVoronoi,
  imageLoad,
  transformAffine,
  transformRadial,
  transformTile,
  distortDisplace,
  distortPolar,
  particleEmit,
  particleSimulate,
  filterGlow,
  filterBlur,
  filterOutline,
  filterThreshold,
  filterDissolve,
  filterPixelate,
  filterTrail,
  colorRamp,
  colorOpacity,
  colorFill,
  colorHsv,
  colorLevels,
  colorQuantize,
  compositeBlend,
  compositeLayers,
  compositeMask,
  outputSpritesheet,
  outputGif,
  outputSequence,
];

export function createRegistry(defs: readonly NodeDef[]): Map<string, NodeDef> {
  const map = new Map<string, NodeDef>();
  for (const def of defs) {
    if (map.has(def.type)) throw new Error(`ノード "${def.type}" が 2 回登録されています。`);
    map.set(def.type, def);
  }
  return map;
}

export const registry: ReadonlyMap<string, NodeDef> = createRegistry(all);
