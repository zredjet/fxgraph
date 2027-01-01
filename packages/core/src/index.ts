// core のうち、Node でもブラウザでも動く部分の入口。レンダラは `@fxgraph/core/render` から読む。

export * from "./graph/types";
export { parseColor, premultiply, rgbToHsv, hsvToRgb, hslToRgb } from "./graph/color";
export { compileGraph, validateText, type CompileOptions, type CompileResult, type ImageInfo, type Registry, type ValidateResult } from "./graph/compile";
export { computeNodeFingerprints } from "./graph/fingerprint";
export { cubicBezierEase, ease, formatEaseSpec, isCubicBezierEase, isEaseSpec } from "./graph/easing";
export {
  COLOR_EXPR_FUNCTIONS,
  COLOR_SIGNATURES,
  EXPR_CONSTANTS,
  EXPR_FUNCTIONS,
  evalAst,
  evalColorAst,
  parseColorExpr,
  parseExpr,
  type ColorAst,
  type ColorExprScope,
  type ColorFunction,
  type ExprAst,
  type ExprFunction,
  type ExprProblem,
  type ExprScope,
  type FrameTime,
} from "./graph/expr";
export { parseJson, type JsonParseResult } from "./graph/json";
export { canvasPxScale, evalExpr, frameTime, gradientLut, resolveParams, scalePxParams, timeAt } from "./graph/resolve";
export { MAX_SLICES, PREROLL_LAPS, frameMoments, frameSlices, frameStep, type Moment } from "./graph/pace";
export { traceGuides, type GuideTrace } from "./graph/trace";
export {
  MAX_SHEET_SIZE,
  extrudeRectPixels,
  frameTrimBox,
  packAtlasPages,
  packAtlasRects,
  packTrimmedSheet,
  sheetCell,
  sheetLayout,
  sheetOptions,
  type AtlasPackOptions,
  type AtlasPage,
  type AtlasPageOptions,
  type PackedAtlasLayout,
  type PackedAtlasPages,
  type SheetLayout,
  type SheetOptions,
  type SheetPacker,
  type TrimmedSheetLayout,
} from "./graph/sheet";
export {
  SCORE_PROFILES,
  evaluateVisualScore,
  gradeOfScore,
  type QualityBreakdown,
  type QualityGrade,
  type ScoreProfile,
  type VisualScoreOptions,
  type VisualScoreResult,
} from "./graph/score";
export { extractAllHitboxes, extractFrameHitbox, type FrameHitbox } from "./graph/hitbox";
export { computeOpticalFlowFrames, generateFlowBlendShader, type FlowShaderTarget, type OpticalFlowResult } from "./graph/flow";
export {
  SHADER_TARGETS,
  exportGraphShader,
  type ShaderExportError,
  type ShaderExportOutput,
  type ShaderExportResult,
  type ShaderTarget,
  type ShaderUniformMeta,
} from "./graph/shaderExport";
export { validateWgslStructure, type WgslValidationResult } from "./graph/wgsl";
export { lintGraphText, suggestPartClusters, type LintIssue, type LintReport, type LintSeverity, type PartClusterSuggestion } from "./graph/lint";
export {
  cellWarnings,
  formatFrameRanges,
  frameDifference,
  frameStats,
  loopSeam,
  renderWarnings,
  sliceWarnings,
  type ClippedSlices,
  type FrameStats,
  type LoopSeam,
  type RenderWarning,
} from "./graph/stats";
export { suggest } from "./graph/suggest";
export { drawnNodes, flipbookSheetSize, frameInputs } from "./graph/flipbook";
export { sliceZ } from "./graph/volume";
export { constParams, defineNode, isAnimatable, p } from "./nodes/define";
export type {
  ColliderData,
  Filter,
  FlipbookLayout,
  ForceFieldData,
  GizmoDef,
  GuidePoint,
  InputDef,
  InputSpec,
  NodeDef,
  NodeImpl,
  ParamDef,
  PassInput,
  RenderContext,
  SheetInputSpec,
  StepContext,
  Tex,
  UniformValue,
  Wrap,
} from "./nodes/define";
export { createRegistry, registry } from "./nodes/registry";
export type {
  BrowserApi,
  BrowserCacheStats,
  BrowserResult,
  EncodedImage,
  EncodedLayers,
  EncodedWebpFrame,
  OpenOptions,
  OpenResult,
  RenderAllLayersOptions,
  RenderLayerName,
  ShaderVerifyRequest,
  ShaderVerifyResponse,
  ShaderVerifyUniform,
} from "./browser-api";
export type {
  ChangeEvent,
  EditorPartLibraryEntry,
  EditorPartsLibraryResponse,
  EditorPresetSummary,
  EditorPresetsResponse,
  EngineExportRequest,
  EngineExportResponse,
  GalleryFileEntry,
  GalleryResponse,
  GraphResponse,
  ImageEntry,
  RefInfo,
} from "./editor-api";
