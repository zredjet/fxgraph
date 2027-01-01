// ノードのレジストリ。ノードを追加したら、ここに 1 行追加する。

import colorChannel from "./color/channel";
import colorCurves from "./color/curves";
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
import compositeSdf from "./composite/sdf";
import type { NodeDef } from "./define";
import distortBend from "./distort/bend";
import distortDisplace from "./distort/displace";
import distortFlow from "./distort/flow";
import distortGlitch from "./distort/glitch";
import distortMosaic from "./distort/mosaic";
import distortPerspective from "./distort/perspective";
import distortPinch from "./distort/pinch";
import distortPolar from "./distort/polar";
import distortRefract from "./distort/refract";
import distortRibbon from "./distort/ribbon";
import distortShatter from "./distort/shatter";
import distortSmear from "./distort/smear";
import distortSwirl from "./distort/swirl";
import distortWave from "./distort/wave";
import filterBevel from "./filter/bevel";
import filterBloom from "./filter/bloom";
import filterBlur from "./filter/blur";
import filterBokeh from "./filter/bokeh";
import filterChromatic from "./filter/chromatic";
import filterContour from "./filter/contour";
import filterCrt from "./filter/crt";
import filterDissolve from "./filter/dissolve";
import filterDropShadow from "./filter/dropShadow";
import filterEcho from "./filter/echo";
import filterEdge from "./filter/edge";
import filterGlint from "./filter/glint";
import filterGlow from "./filter/glow";
import filterGodRays from "./filter/godRays";
import filterHalftone from "./filter/halftone";
import filterInnerGlow from "./filter/innerGlow";
import filterIridescence from "./filter/iridescence";
import filterLensFlare from "./filter/lensFlare";
import filterMetaball from "./filter/metaball";
import filterMorphology from "./filter/morphology";
import filterMotionBlur from "./filter/motionBlur";
import filterNormalMap from "./filter/normalMap";
import filterOutline from "./filter/outline";
import filterPainterly from "./filter/painterly";
import filterPixelClean from "./filter/pixelClean";
import filterPixelate from "./filter/pixelate";
import filterPixelSort from "./filter/pixelSort";
import filterRelight from "./filter/relight";
import filterSdf from "./filter/sdf";
import filterShade from "./filter/shade";
import filterThreshold from "./filter/threshold";
import filterTrail from "./filter/trail";
import gradientAngular from "./gradient/angular";
import gradientLinear from "./gradient/linear";
import gradientRadial from "./gradient/radial";
import imageAtlas from "./image/atlas";
import imageFlipbook from "./image/flipbook";
import imageVolume from "./image/volume";
import imageLoad from "./image/load";
import noiseCurl from "./noise/curl";
import noiseFbm from "./noise/fbm";
import noiseRidged from "./noise/ridged";
import noiseVoronoi from "./noise/voronoi";
import noiseWarp from "./noise/warp";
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
import patternRipple from "./pattern/ripple";
import patternSparkle from "./pattern/sparkle";
import patternSpeedlines from "./pattern/speedlines";
import patternTruchet from "./pattern/truchet";
import shapeArc from "./shape/arc";
import shapeBlob from "./shape/blob";
import shapeBolt from "./shape/bolt";
import shapeBorder from "./shape/border";
import shapeCircle from "./shape/circle";
import shapeCrack from "./shape/crack";
import shapeCrescent from "./shape/crescent";
import shapeCurve from "./shape/curve";
import shapeDrop from "./shape/drop";
import shapeGear from "./shape/gear";
import shapeLine from "./shape/line";
import shapePolygon from "./shape/polygon";
import shapePrimitive3d from "./shape/primitive3d";
import shapeRect from "./shape/rect";
import shapeRing from "./shape/ring";
import shapeRune from "./shape/rune";
import shapeSpiral from "./shape/spiral";
import shapeStar from "./shape/star";
import simFluid from "./sim/fluid";
import simReaction from "./sim/reaction";
import simWave from "./sim/wave";
import transformAffine from "./transform/affine";
import transformMirror from "./transform/mirror";
import transformRadial from "./transform/radial";
import transformTile from "./transform/tile";

/** 並び順は `fxgraph nodes` の表示順。生成、変形、粒、フィルタ、色、合成、出力の順。 */
const all: NodeDef[] = [
  shapeCircle,
  shapeRing,
  shapeArc,
  shapeCrescent,
  shapeRect,
  shapeBorder,
  shapePolygon,
  shapeStar,
  shapeLine,
  shapeBolt,
  shapeCurve,
  shapeCrack,
  shapeSpiral,
  shapeDrop,
  shapeGear,
  shapeBlob,
  shapePrimitive3d,
  shapeRune,
  gradientLinear,
  gradientRadial,
  gradientAngular,
  noiseFbm,
  noiseVoronoi,
  noiseCurl,
  noiseRidged,
  noiseWarp,
  patternGrid,
  patternRays,
  patternCaustics,
  patternTruchet,
  patternSpeedlines,
  patternRipple,
  patternSparkle,
  imageLoad,
  imageAtlas,
  imageFlipbook,
  imageVolume,
  transformAffine,
  transformRadial,
  transformTile,
  transformMirror,
  distortDisplace,
  distortFlow,
  distortRibbon,
  distortRefract,
  distortShatter,
  distortSmear,
  distortBend,
  distortPolar,
  distortSwirl,
  distortPinch,
  distortWave,
  distortPerspective,
  distortGlitch,
  distortMosaic,
  particleEmit,
  particleSimulate,
  simFluid,
  simWave,
  simReaction,
  filterGlow,
  filterBloom,
  filterLensFlare,
  filterGlint,
  filterGodRays,
  filterInnerGlow,
  filterBlur,
  filterBokeh,
  filterMotionBlur,
  filterOutline,
  filterEdge,
  filterContour,
  filterSdf,
  filterDropShadow,
  filterBevel,
  filterHalftone,
  filterPainterly,
  filterCrt,
  filterPixelSort,
  filterThreshold,
  filterMetaball,
  filterDissolve,
  filterPixelate,
  filterPixelClean,
  filterChromatic,
  filterShade,
  filterRelight,
  filterIridescence,
  filterNormalMap,
  filterMorphology,
  filterTrail,
  filterEcho,
  colorRamp,
  colorOpacity,
  colorFill,
  colorHsv,
  colorLevels,
  colorCurves,
  colorTonemap,
  colorQuantize,
  colorDither,
  colorPaletteSwap,
  colorChannel,
  compositeBlend,
  compositeLayers,
  compositeMask,
  compositeSdf,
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
