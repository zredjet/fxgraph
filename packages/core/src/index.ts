// core のうち、Node でもブラウザでも動く部分の入口。レンダラは `@fxgraph/core/render` から読む。

export * from "./graph/types";
export { parseColor, premultiply } from "./graph/color";
export { compileGraph, validateText, type CompileOptions, type CompileResult, type ImageInfo, type Registry, type ValidateResult } from "./graph/compile";
export { ease } from "./graph/easing";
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
export { evalExpr, frameTime, gradientLut, resolveParams, timeAt } from "./graph/resolve";
export { MAX_SLICES, PREROLL_LAPS, frameMoments, frameSlices, frameStep, type Moment } from "./graph/pace";
export { traceGuides, type GuideTrace } from "./graph/trace";
export { MAX_SHEET_SIZE, sheetCell, sheetLayout, sheetOptions, type SheetLayout, type SheetOptions } from "./graph/sheet";
export { suggest } from "./graph/suggest";
export { constParams, defineNode, isAnimatable, p } from "./nodes/define";
export type {
  Filter,
  GuidePoint,
  InputDef,
  InputSpec,
  NodeDef,
  NodeImpl,
  ParamDef,
  PassInput,
  RenderContext,
  StepContext,
  Tex,
  UniformValue,
  Wrap,
} from "./nodes/define";
export { createRegistry, registry } from "./nodes/registry";
export type { BrowserApi, BrowserResult, EncodedImage, OpenOptions, OpenResult } from "./browser-api";
export type { ChangeEvent, GraphResponse, ImageEntry } from "./editor-api";
