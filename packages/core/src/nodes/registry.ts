// ノードのレジストリ。ノードを足したら、ここに 1 行足す。

import colorChannel from "./color/channel";
import colorDither from "./color/dither";
import colorFill from "./color/fill";
import colorHsv from "./color/hsv";
import colorLevels from "./color/levels";
import colorOpacity from "./color/opacity";
import colorPaletteSwap from "./color/paletteSwap";
import colorQuantize from "./color/quantize";
import colorRamp from "./color/ramp";
import colorTonemap from "./color/tonemap";
import compositeBlend from "./composite/blend";
import compositeLayers from "./composite/layers";
import compositeMask from "./composite/mask";
import type { NodeDef } from "./define";
import distortDisplace from "./distort/displace";
import distortFlow from "./distort/flow";
import distortGlitch from "./distort/glitch";
import distortPerspective from "./distort/perspective";
import distortPinch from "./distort/pinch";
import distortPolar from "./distort/polar";
import distortRefract from "./distort/refract";
import distortRibbon from "./distort/ribbon";
import distortShatter from "./distort/shatter";
import distortSwirl from "./distort/swirl";
import distortWave from "./distort/wave";
import filterBevel from "./filter/bevel";
import filterBloom from "./filter/bloom";
import filterBlur from "./filter/blur";
import filterChromatic from "./filter/chromatic";
import filterCrt from "./filter/crt";
import filterDissolve from "./filter/dissolve";
import filterDropShadow from "./filter/dropShadow";
import filterEcho from "./filter/echo";
import filterEdge from "./filter/edge";
import filterGlow from "./filter/glow";
import filterHalftone from "./filter/halftone";
import filterInnerGlow from "./filter/innerGlow";
import filterLensFlare from "./filter/lensFlare";
import filterMetaball from "./filter/metaball";
import filterMorphology from "./filter/morphology";
import filterMotionBlur from "./filter/motionBlur";
import filterNormalMap from "./filter/normalMap";
import filterOutline from "./filter/outline";
import filterPixelate from "./filter/pixelate";
import filterShade from "./filter/shade";
import filterThreshold from "./filter/threshold";
import filterTrail from "./filter/trail";
import gradientAngular from "./gradient/angular";
import gradientLinear from "./gradient/linear";
import gradientRadial from "./gradient/radial";
import imageLoad from "./image/load";
import noiseFbm from "./noise/fbm";
import noiseVoronoi from "./noise/voronoi";
import outputApng from "./output/apng";
import outputGif from "./output/gif";
import outputSequence from "./output/sequence";
import outputSpritesheet from "./output/spritesheet";
import outputWebp from "./output/webp";
import particleEmit from "./particle/emit";
import particleSimulate from "./particle/simulate";
import patternCaustics from "./pattern/caustics";
import patternGrid from "./pattern/grid";
import patternRays from "./pattern/rays";
import shapeArc from "./shape/arc";
import shapeBolt from "./shape/bolt";
import shapeCircle from "./shape/circle";
import shapeCurve from "./shape/curve";
import shapeLine from "./shape/line";
import shapePolygon from "./shape/polygon";
import shapeRect from "./shape/rect";
import shapeRing from "./shape/ring";
import shapeStar from "./shape/star";
import transformAffine from "./transform/affine";
import transformMirror from "./transform/mirror";
import transformRadial from "./transform/radial";
import transformTile from "./transform/tile";

/** 並び順は `fxgraph nodes` の表示順。生成、変形、粒、フィルタ、色、合成、出力の順。 */
const all: NodeDef[] = [
  shapeCircle,
  shapeRing,
  shapeArc,
  shapeRect,
  shapePolygon,
  shapeStar,
  shapeLine,
  shapeBolt,
  shapeCurve,
  gradientLinear,
  gradientRadial,
  gradientAngular,
  noiseFbm,
  noiseVoronoi,
  patternGrid,
  patternRays,
  patternCaustics,
  imageLoad,
  transformAffine,
  transformRadial,
  transformTile,
  transformMirror,
  distortDisplace,
  distortFlow,
  distortRibbon,
  distortRefract,
  distortShatter,
  distortPolar,
  distortSwirl,
  distortPinch,
  distortWave,
  distortPerspective,
  distortGlitch,
  particleEmit,
  particleSimulate,
  filterGlow,
  filterBloom,
  filterLensFlare,
  filterInnerGlow,
  filterBlur,
  filterMotionBlur,
  filterOutline,
  filterEdge,
  filterDropShadow,
  filterBevel,
  filterHalftone,
  filterCrt,
  filterThreshold,
  filterMetaball,
  filterDissolve,
  filterPixelate,
  filterChromatic,
  filterShade,
  filterNormalMap,
  filterMorphology,
  filterTrail,
  filterEcho,
  colorRamp,
  colorOpacity,
  colorFill,
  colorHsv,
  colorLevels,
  colorTonemap,
  colorQuantize,
  colorDither,
  colorPaletteSwap,
  colorChannel,
  compositeBlend,
  compositeLayers,
  compositeMask,
  outputSpritesheet,
  outputGif,
  outputSequence,
  outputApng,
  outputWebp,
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
