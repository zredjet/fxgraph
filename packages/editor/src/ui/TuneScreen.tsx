// 「調整」画面（SPEC 14.1。キャンバスの「C 画面を切り替える（調整）」）。
// 大きいプレビューとフレームの並び。右の列に、調整値（params）とキャンバスの設定。

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { parseColor, type CompiledGraph, type JsonObject, type JsonValue } from "@fxgraph/core";
import { setGraphParamValue } from "@fxgraph/core/edit";
import { Button, Icon, Switch } from "../aizome/components";
import { buildModel, type ParamView } from "../model/graph";
import { DEFAULT_NORMAL_LIGHT, shadeNormalMapImage } from "../model/normalLight";
import {
  addParamOp,
  applyVariantOp,
  canvasOp,
  descriptionOp,
  editParamOp,
  paramValueOp,
  removeParamOp,
  removeVariantOp,
  setVariantOp,
} from "../model/ops";
import { extractGraphPalette, type PaletteSwatch } from "../model/palette";
import { formatUvArray, samplePixel, type ProbeSample } from "../model/probe";
import { cssColor, decimalsOf, formatNumber, parseNumber, round4, sliderStep } from "../model/values";
import { PreviewEngine } from "../preview/engine";
import {
  AnchorOverlay,
  CommitField,
  FieldHead,
  ImageCanvas,
  Layer,
  OnionSkinOverlay,
  RenderWarningsButton,
  SpeedButton,
  TransportButtons,
  frameCount,
  useBackFrameImage,
  useFrameImage,
  useLayer,
  useRenderStatsVersion,
} from "./common";
import { GizmoOverlay } from "./GizmoOverlay";
import { GuideNotes, GuideOverlay, GuideToggle, useGuideView } from "./Guides";
import { EMPTY_DRAFT, ParamForm, type ParamDraft } from "./ParamForm";
import { LayerSwitch, RefOverlay, RefToggle } from "./RefOverlay";
import { useDoc, useEditor, usePreviewVersion, useSession, useUi, type Background, type GridOverlay, type VisionMode } from "./state";
import { TimelinePanel } from "./TimelinePanel";

const BACKGROUNDS: { value: Background; label: string }[] = [
  { value: "dark", label: "暗" },
  { value: "light", label: "明" },
  { value: "checker", label: "市松" },
];

const VISION_MODES: { value: VisionMode; label: string; short: string }[] = [
  { value: "normal", label: "通常色覚", short: "色覚" },
  { value: "protanopia", label: "P型（1型色覚）", short: "P型" },
  { value: "deuteranopia", label: "D型（2型色覚）", short: "D型" },
  { value: "tritanopia", label: "T型（3型色覚）", short: "T型" },
  { value: "grayscale", label: "明度（グレースケール）", short: "明度" },
];

function visionFilterCss(mode: VisionMode): string | undefined {
  if (mode === "normal") return undefined;
  return `url(#fx-cvd-${mode})`;
}

/** 色覚特性シミュレーション用のインライン SVG フィルタ定義（外部通信ゼロ・表示専用）。 */
function VisionFilterDefs(): ReactNode {
  return (
    <svg className="fx-cvd-defs" aria-hidden="true" focusable="false">
      <defs>
        <filter id="fx-cvd-protanopia">
          <feColorMatrix type="matrix" values="0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0" />
        </filter>
        <filter id="fx-cvd-deuteranopia">
          <feColorMatrix type="matrix" values="0.625 0.375 0 0 0  0.700 0.300 0 0 0  0 0.300 0.700 0 0  0 0 0 1 0" />
        </filter>
        <filter id="fx-cvd-tritanopia">
          <feColorMatrix type="matrix" values="0.950 0.050 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0" />
        </filter>
        <filter id="fx-cvd-grayscale">
          <feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0 0 0 1 0" />
        </filter>
      </defs>
    </svg>
  );
}

/** 既定＋全バリアントを 1 つの共有 WebGL2 エンジンで同期グリッド比較するパネル（UI 専用）。 */
function VariantMatrixView({
  frame,
  background,
  visionFilter,
  onPickVariant,
}: {
  frame: number;
  background: Background;
  visionFilter: string | undefined;
  onPickVariant: (name: string | null) => void;
}): ReactNode {
  const { engine } = useEditor();
  const { activeVariant } = useUi();
  const doc = useDoc();
  const { model } = useSession();

  const entries = useMemo<{ key: string; name: string | null; label: string; compiled: CompiledGraph | null }[]>(() => {
    const list: { key: string; name: string | null; label: string; compiled: CompiledGraph | null }[] = [
      { key: "__default__", name: null, label: "既定", compiled: model.compiled },
    ];
    for (const v of model.variants.slice(0, 5)) {
      let patched = doc.text;
      for (const [paramName, value] of Object.entries(v.overrides)) {
        try {
          patched = setGraphParamValue(patched, paramName, value);
        } catch {
          // 削除済み param は無視する。
        }
      }
      list.push({
        key: v.name,
        name: v.name,
        label: v.name,
        compiled: buildModel(patched, doc.images)?.compiled ?? null,
      });
    }
    return list;
  }, [model.compiled, model.variants, doc.text, doc.images]);

  const auxRef = useRef<PreviewEngine | null>(null);
  const cacheRef = useRef<Map<string, ImageData | null>>(new Map());
  const [cells, setCells] = useState<Map<string, ImageData | null>>(new Map());

  useEffect(() => {
    cacheRef.current = new Map();
  }, [entries]);

  useEffect(() => {
    return () => {
      auxRef.current?.dispose();
      auxRef.current = null;
    };
  }, []);

  useEffect(() => {
    const imgs = engine.loadedImages;
    if (!imgs) return;
    if (!auxRef.current) auxRef.current = new PreviewEngine();
    const aux = auxRef.current;
    const next = new Map<string, ImageData | null>();
    for (const entry of entries) {
      if (!entry.compiled) {
        next.set(entry.key, null);
        continue;
      }
      const cKey = `${entry.key}#${frame}`;
      if (cacheRef.current.has(cKey)) {
        next.set(entry.key, cacheRef.current.get(cKey) ?? null);
        continue;
      }
      const fIdx = Math.max(0, Math.min(entry.compiled.canvas.frames - 1, frame));
      aux.setGraph(entry.compiled, imgs);
      const front = aux.frame(fIdx);
      const back = entry.compiled.backSource !== null ? aux.backFrame(fIdx) : null;
      const combined = captureFrameImage(front, back, entry.compiled.backSource !== null, "all");
      cacheRef.current.set(cKey, combined);
      next.set(entry.key, combined);
    }
    setCells(next);
  }, [entries, frame, engine]);

  return (
    <div className="fx-matrix" data-testid="variant-matrix" role="region" aria-label="バリアント同時比較マトリクス">
      {entries.map((entry) => {
        const selected = activeVariant === entry.name;
        return (
          <button
            key={entry.key}
            type="button"
            className={`fx-matrix__cell${selected ? " fx-matrix__cell--active" : ""}`}
            data-testid={`variant-matrix-cell-${entry.name ?? "default"}`}
            data-background={background}
            onClick={() => onPickVariant(entry.name)}
          >
            <div className="fx-matrix__stage" style={visionFilter ? { filter: visionFilter } : undefined}>
              <ImageCanvas image={cells.get(entry.key) ?? null} className="fx-matrix__canvas" label={`${entry.label} のフレーム ${frame + 1}`} />
            </div>
            <span className="fx-matrix__label fx-mono">{entry.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** グラフ内の使用色一覧バー（クリックで参照元へジャンプ、コピー可。UI 専用）。 */
function PaletteBar({ swatches }: { swatches: readonly PaletteSwatch[] }): ReactNode {
  const { ui } = useEditor();
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  if (swatches.length === 0) return null;

  const onPick = (swatch: PaletteSwatch): void => {
    if (swatch.source.kind === "param") {
      ui.set({ focusParam: swatch.source.name });
    } else {
      ui.set({ screen: "graph", selection: [swatch.source.nodeId] });
    }
    try {
      void navigator.clipboard?.writeText(swatch.hex);
      setCopiedHex(swatch.hex);
      setTimeout(() => setCopiedHex((cur) => (cur === swatch.hex ? null : cur)), 1100);
    } catch {
      // クリップボード不可環境ではジャンプのみ行う。
    }
  };

  return (
    <div className="fx-palette-bar" data-testid="palette-bar" role="region" aria-label="グラフの使用色パレット">
      <span className="fx-palette-bar__title">パレット</span>
      <div className="fx-palette-bar__list">
        {swatches.map((swatch) => (
          <button
            key={swatch.hex}
            type="button"
            className="fx-palette-chip"
            data-testid={`palette-chip-${swatch.hex.slice(1)}`}
            title={`${swatch.label}（${swatch.hex}）— クリックで参照元へ移動＆コピー`}
            onClick={() => onPick(swatch)}
          >
            <span className="fx-palette-chip__dot" style={{ backgroundColor: swatch.hex }} aria-hidden="true" />
            <span className="fx-mono">{copiedHex === swatch.hex ? "コピー済" : swatch.hex}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const ZOOMS = [1, 2, 4, 8];

export function TuneScreen(): ReactNode {
  return (
    <div className="fx-main">
      <PreviewStage />
      <aside className="fx-side" aria-label="調整値、キャンバス、説明">
        <ParamsSection />
        <CanvasSection />
        <DescriptionSection />
      </aside>
    </div>
  );
}

// ---- プレビュー ----

/** 入る範囲で、最も大きい拡大率。等倍以上は整数、入らなければ 4 分の 1 刻みで縮める。 */
function fitZoom(width: number, height: number, viewWidth: number, viewHeight: number): number {
  const scale = Math.min((viewWidth - 32) / width, (viewHeight - 32) / height);
  if (scale >= 1) return Math.floor(scale);
  return Math.max(0.25, Math.floor(scale * 4) / 4);
}

function sampleStagePixel(
  front: ImageData | null,
  back: ImageData | null,
  hasBack: boolean,
  layerView: "all" | "front" | "back",
  x: number,
  y: number,
): ProbeSample | null {
  if (hasBack && layerView === "back") return back ? samplePixel(back, x, y) : null;
  if (!hasBack || layerView === "front" || !back) return front ? samplePixel(front, x, y) : null;
  if (!front) return samplePixel(back, x, y);
  const f = samplePixel(front, x, y);
  const b = samplePixel(back, x, y);
  if (!f || !b) return f ?? b;
  const fa = f.a / 255;
  const ba = b.a / 255;
  const oa = fa + ba * (1 - fa);
  if (oa <= 0) return f;
  const r = Math.round((f.r * fa + b.r * ba * (1 - fa)) / oa);
  const g = Math.round((f.g * fa + b.g * ba * (1 - fa)) / oa);
  const bl = Math.round((f.b * fa + b.b * ba * (1 - fa)) / oa);
  const a = Math.round(oa * 255);
  const hex2 = (v: number): string => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0");
  const rgb = `#${hex2(r)}${hex2(g)}${hex2(bl)}`;
  return {
    ...f,
    r,
    g,
    b: bl,
    a,
    hex: a === 255 ? rgb : `${rgb}${hex2(a)}`,
    alphaPercent: Math.round((a / 255) * 100),
  };
}

interface AbSnapshot {
  width: number;
  height: number;
  images: ReadonlyMap<number, ImageData>;
  fallback: ImageData;
}

type AbMode = "off" | "showA" | "wipe";

/** スナップショット記憶用に 1 フレームの画像（必要なら back + front を合成）を複製する。 */
function captureFrameImage(
  front: ImageData | null,
  back: ImageData | null,
  hasBack: boolean,
  layerView: "all" | "front" | "back",
): ImageData | null {
  if (hasBack && layerView === "back") {
    return back ? new ImageData(new Uint8ClampedArray(back.data), back.width, back.height) : null;
  }
  if (!hasBack || layerView === "front" || !back) {
    return front ? new ImageData(new Uint8ClampedArray(front.data), front.width, front.height) : null;
  }
  if (!front) {
    return new ImageData(new Uint8ClampedArray(back.data), back.width, back.height);
  }
  const out = new Uint8ClampedArray(front.data.length);
  for (let i = 0; i < out.length; i += 4) {
    const fa = front.data[i + 3]! / 255;
    if (fa <= 0) {
      out[i] = back.data[i]!;
      out[i + 1] = back.data[i + 1]!;
      out[i + 2] = back.data[i + 2]!;
      out[i + 3] = back.data[i + 3]!;
      continue;
    }
    if (fa >= 1) {
      out[i] = front.data[i]!;
      out[i + 1] = front.data[i + 1]!;
      out[i + 2] = front.data[i + 2]!;
      out[i + 3] = 255;
      continue;
    }
    const ba = back.data[i + 3]! / 255;
    const oa = fa + ba * (1 - fa);
    if (oa <= 0) continue;
    const inv = 1 / oa;
    out[i] = Math.round((front.data[i]! * fa + back.data[i]! * ba * (1 - fa)) * inv);
    out[i + 1] = Math.round((front.data[i + 1]! * fa + back.data[i + 1]! * ba * (1 - fa)) * inv);
    out[i + 2] = Math.round((front.data[i + 2]! * fa + back.data[i + 2]! * ba * (1 - fa)) * inv);
    out[i + 3] = Math.round(oa * 255);
  }
  return new ImageData(out, front.width, front.height);
}

/** 補助グリッド・セーフマージンガイドのオーバーレイ（表示のみ。ファイルには書かない）。 */
function PreviewGridOverlay({ mode, width, height }: { mode: GridOverlay; width: number; height: number }): ReactNode {
  if (mode === "off" || width <= 0 || height <= 0) return null;
  if (mode === "guides") {
    const mx = width * 0.1;
    const my = height * 0.1;
    return (
      <svg className="fx-grid-overlay" data-testid="grid-overlay" data-grid-mode="guides" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1={width / 2} y1={0} x2={width / 2} y2={height} className="fx-grid-overlay__center" vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={height / 2} x2={width} y2={height / 2} className="fx-grid-overlay__center" vectorEffect="non-scaling-stroke" />
        <rect x={mx} y={my} width={width - mx * 2} height={height - my * 2} className="fx-grid-overlay__safe" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  const step = Math.max(width, height) >= 128 ? 16 : 8;
  const xs: number[] = [];
  for (let x = step; x < width; x += step) xs.push(x);
  const ys: number[] = [];
  for (let y = step; y < height; y += step) ys.push(y);
  return (
    <svg className="fx-grid-overlay" data-testid="grid-overlay" data-grid-mode="grid" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {xs.map((x) => (
        <line key={`x-${x}`} x1={x} y1={0} x2={x} y2={height} className="fx-grid-overlay__cell" vectorEffect="non-scaling-stroke" />
      ))}
      {ys.map((y) => (
        <line key={`y-${y}`} x1={0} y1={y} x2={width} y2={y} className="fx-grid-overlay__cell" vectorEffect="non-scaling-stroke" />
      ))}
      <line x1={width / 2} y1={0} x2={width / 2} y2={height} className="fx-grid-overlay__center" vectorEffect="non-scaling-stroke" />
      <line x1={0} y1={height / 2} x2={width} y2={height / 2} className="fx-grid-overlay__center" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function bytesToBase64(bytes: Uint8Array | Uint8ClampedArray): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function PreviewStage(): ReactNode {
  const { ui, engine } = useEditor();
  const doc = useDoc();
  const {
    background,
    zoom,
    frame,
    layerView,
    onionSkin,
    compareBefore,
    probe,
    normalLight,
    gridOverlay,
    gizmos,
    activeVariant,
    variantMatrix,
    visionMode,
    selection,
    timeline,
  } = useUi();
  const { model, transport } = useSession();
  const paletteSwatches = useMemo(() => extractGraphPalette(model), [model]);
  const visionFilter = visionFilterCss(visionMode);
  const visionMeta = VISION_MODES.find((m) => m.value === visionMode) ?? VISION_MODES[0]!;
  usePreviewVersion();
  const info = engine.info;
  const image = useFrameImage(frame);
  const backImage = useBackFrameImage(frame);
  const view = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [viewSize, setViewSize] = useState<[number, number]>([0, 0]);
  const [probeHover, setProbeHover] = useState<readonly [number, number] | null>(null);
  const [probePinned, setProbePinned] = useState<readonly [number, number] | null>(null);
  const [copiedKind, setCopiedKind] = useState<"color" | "uv" | null>(null);
  const [lightPos, setLightPos] = useState<readonly [number, number]>([DEFAULT_NORMAL_LIGHT.lightX, DEFAULT_NORMAL_LIGHT.lightY]);
  const [lightPinned, setLightPinned] = useState(false);
  const [lightZ, setLightZ] = useState(DEFAULT_NORMAL_LIGHT.lightZ);
  const [lightColorHex, setLightColorHex] = useState("#ffebc7");
  const [lightInvertY, setLightInvertY] = useState(false);
  const [snapshotA, setSnapshotA] = useState<AbSnapshot | null>(null);
  const [abMode, setAbMode] = useState<AbMode>("off");
  const [wipeX, setWipeX] = useState(0.5);
  const [exporting, setExporting] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const zoomMenu = useLayer();
  const exportMenu = useLayer();
  const visionMenu = useLayer();
  // 粒の補助線（SPEC 14.4）。出力につながる、補助線を出せるノードの全部。
  const guides = useGuideView(null);
  // 補助線の読み方と知らせは、プレビューのすぐ下に出す。その分、絵を出す所が低くなるので、
  // 画面に合わせる拡大率は、知らせの高さを足した高さで決める（知らせが出ても、絵の大きさは変えない）。
  const [notes, setNotes] = useState<HTMLDivElement | null>(null);
  const [notesHeight, setNotesHeight] = useState(0);
  useLayoutEffect(() => {
    if (!notes) return setNotesHeight(0);
    const observer = new ResizeObserver(() => setNotesHeight(notes.offsetHeight));
    observer.observe(notes);
    setNotesHeight(notes.offsetHeight);
    return () => observer.disconnect();
  }, [notes]);

  useLayoutEffect(() => {
    const element = view.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewSize([element.clientWidth, element.clientHeight]));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!probe) {
      setProbeHover(null);
      setProbePinned(null);
    }
  }, [probe]);

  useEffect(() => {
    setSnapshotA(null);
    setAbMode("off");
  }, [doc.path]);

  useEffect(() => {
    if (!copiedKind) return;
    const timer = setTimeout(() => setCopiedKind(null), 1200);
    return () => clearTimeout(timer);
  }, [copiedKind]);

  const width = info?.width ?? 1;
  const height = info?.height ?? 1;
  const frames = info?.frames ?? 1;
  const scale = zoom ?? (viewSize[0] > 0 ? fitZoom(width, height, viewSize[0], viewSize[1] + notesHeight) : 1);
  const showNotes = guides.on && guides.sets.length > 0;
  const stale = info !== null && model.compiled === null;

  const activeCoord = probe ? (probePinned ?? probeHover) : null;
  const probeSample = activeCoord ? sampleStagePixel(image, backImage, info?.hasBack ?? false, layerView, activeCoord[0], activeCoord[1]) : null;

  const litImage = useMemo<ImageData | null>(() => {
    if (!normalLight) return null;
    const src = info?.hasBack && layerView === "back" ? backImage : image;
    if (!src) return null;
    const parsed = parseColor(lightColorHex);
    const color: readonly [number, number, number] = parsed ? [parsed[0], parsed[1], parsed[2]] : DEFAULT_NORMAL_LIGHT.color;
    const shaded = shadeNormalMapImage(src, {
      ...DEFAULT_NORMAL_LIGHT,
      lightX: lightPos[0],
      lightY: lightPos[1],
      lightZ,
      color,
      invertY: lightInvertY,
    });
    return new ImageData(new Uint8ClampedArray(shaded), src.width, src.height);
  }, [normalLight, info?.hasBack, layerView, backImage, image, lightPos, lightZ, lightColorHex, lightInvertY]);

  const coordFromEvent = (event: ReactMouseEvent<HTMLDivElement>): [number, number] | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(width - 1, Math.floor(((event.clientX - rect.left) / rect.width) * width)));
    const y = Math.max(0, Math.min(height - 1, Math.floor(((event.clientY - rect.top) / rect.height) * height)));
    return [x, y];
  };

  const uvFromEvent = (event: ReactMouseEvent<HTMLDivElement>): [number, number] | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const u = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    return [Number(u.toFixed(3)), Number(v.toFixed(3))];
  };

  const copyText = (text: string, kind: "color" | "uv"): void => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKind(kind);
  };

  /** 現在のフレーム PNG または全フレームの GIF / APNG / アニメ WebP / スプライトシートを書き出す。 */
  const handleQuickExport = async (kind: "frame" | "gif" | "apng" | "webp" | "sheet"): Promise<void> => {
    if (!info) return;
    exportMenu.setOpen(false);
    setExportError(null);
    const baseName = (doc.name || "effect").replace(/\.fx\.json$/, "") + (activeVariant ? `-${activeVariant}` : "");
    if (kind === "frame") {
      const current = captureFrameImage(image, backImage, info.hasBack, layerView);
      if (!current) return;
      const canvas = document.createElement("canvas");
      canvas.width = current.width;
      canvas.height = current.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.putImageData(current, 0, 0);
      canvas.toBlob((blob) => {
        if (blob) triggerDownload(blob, `${baseName}-f${String(frame + 1).padStart(2, "0")}.png`);
      }, "image/png");
      return;
    }
    if (!transport.exportFile) {
      setExportError("この環境ではサーバー書き出しに対応していません。");
      return;
    }
    setExporting(kind);
    try {
      if (kind === "webp") {
        const frameWebps: string[] = [];
        const tmpCanvas = document.createElement("canvas");
        tmpCanvas.width = info.width;
        tmpCanvas.height = info.height;
        const ctx = tmpCanvas.getContext("2d");
        if (!ctx) throw new Error("Canvas 2D コンテキストを作成できませんでした。");
        for (let i = 0; i < info.frames; i++) {
          const f = engine.frame(i);
          const b = info.hasBack ? engine.backFrame(i) : null;
          const combined = captureFrameImage(f, b, info.hasBack, layerView);
          if (!combined) throw new Error(`フレーム ${i + 1} を描画できませんでした。`);
          ctx.clearRect(0, 0, info.width, info.height);
          ctx.putImageData(combined, 0, 0);
          const dataUrl = tmpCanvas.toDataURL("image/webp", 1.0);
          const comma = dataUrl.indexOf(",");
          if (comma < 0 || !dataUrl.startsWith("data:image/webp")) {
            throw new Error("このブラウザでは WebP エンコードに対応していません。");
          }
          frameWebps.push(dataUrl.slice(comma + 1));
        }
        const blob = await transport.exportFile({
          kind: "webp",
          width: info.width,
          height: info.height,
          fps: info.fps,
          loop: info.loop,
          ...(model.canvas.frameDurations ? { frameDurations: model.canvas.frameDurations } : {}),
          frameWebps,
        });
        triggerDownload(blob, `${baseName}.webp`);
      } else {
        const encodedFrames: string[] = [];
        for (let i = 0; i < info.frames; i++) {
          const f = engine.frame(i);
          const b = info.hasBack ? engine.backFrame(i) : null;
          const combined = captureFrameImage(f, b, info.hasBack, layerView);
          if (!combined) throw new Error(`フレーム ${i + 1} を描画できませんでした。`);
          encodedFrames.push(bytesToBase64(combined.data));
        }
        const blob = await transport.exportFile({
          kind,
          width: info.width,
          height: info.height,
          fps: info.fps,
          loop: info.loop,
          ...(model.canvas.frameDurations ? { frameDurations: model.canvas.frameDurations } : {}),
          frames: encodedFrames,
        });
        const ext = kind === "gif" ? ".gif" : kind === "apng" ? ".apng.png" : ".sheet.png";
        triggerDownload(blob, `${baseName}${ext}`);
      }
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(null);
    }
  };

  /** 今のプレビュー状態を A スナップショットとしてメモリに記憶する（ファイルには書かない）。 */
  const captureSnapshotA = (): void => {
    if (!info) return;
    const hasBack = info.hasBack;
    const current = captureFrameImage(image, backImage, hasBack, layerView);
    if (!current) return;
    const images = new Map<number, ImageData>();
    images.set(frame, current);
    const total = Math.min(info.frames, 64);
    for (let i = 0; i < total; i++) {
      if (i === frame) continue;
      const f = engine.frame(i);
      const b = hasBack ? engine.backFrame(i) : null;
      const captured = captureFrameImage(f, b, hasBack, layerView);
      if (captured) images.set(i, captured);
    }
    setSnapshotA({ width: info.width, height: info.height, images, fallback: current });
  };

  const snapshotAImage = snapshotA ? (snapshotA.images.get(frame) ?? snapshotA.fallback) : null;

  const updateWipeFromClientX = (clientX: number): void => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    setWipeX(Math.max(0.02, Math.min(0.98, ratio)));
  };

  const onWipePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    updateWipeFromClientX(event.clientX);
  };

  const onWipePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.stopPropagation();
    updateWipeFromClientX(event.clientX);
  };

  const onWipeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setWipeX((v) => Math.max(0.02, Math.round((v - 0.05) * 100) / 100));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setWipeX((v) => Math.min(0.98, Math.round((v + 0.05) * 100) / 100));
    }
  };

  return (
    <section className="fx-stage" aria-label="プレビュー">
      <VisionFilterDefs />
      <div className="fx-head fx-head--preview">
        <h2>プレビュー</h2>
        <span className="fx-grow" />
        <LayerSwitch hasBack={info?.hasBack ?? false} />
        {doc.beforeExternalText !== null && (
          <Button
            variant={compareBefore ? "secondary" : "ghost"}
            size="sm"
            className={compareBefore ? "fx-ref-active" : undefined}
            aria-label="外部変更前と比較"
            aria-pressed={compareBefore}
            onClick={() => ui.set({ compareBefore: !compareBefore })}
          >
            変更前
          </Button>
        )}
        <Button
          variant={snapshotA !== null ? "secondary" : "ghost"}
          size="sm"
          className={snapshotA !== null ? "fx-ref-active" : undefined}
          aria-label="A スナップショットを記憶"
          aria-pressed={snapshotA !== null}
          data-testid="ab-capture"
          disabled={!info || !image}
          onClick={captureSnapshotA}
        >
          A記憶
        </Button>
        <Button
          variant={gridOverlay !== "off" ? "secondary" : "ghost"}
          size="sm"
          className={gridOverlay !== "off" ? "fx-ref-active" : undefined}
          aria-label="補助グリッド"
          aria-pressed={gridOverlay !== "off"}
          data-testid="grid-toggle"
          onClick={() =>
            ui.set({
              gridOverlay: gridOverlay === "off" ? "guides" : gridOverlay === "guides" ? "grid" : "off",
            })
          }
        >
          {gridOverlay === "guides" ? "ガイド" : gridOverlay === "grid" ? "格子" : "グリッド"}
        </Button>
        <RefToggle />
        <Button
          variant={onionSkin ? "secondary" : "ghost"}
          size="sm"
          className={onionSkin ? "fx-ref-active" : undefined}
          aria-label="オニオンスキン"
          aria-pressed={onionSkin}
          disabled={frames <= 1}
          onClick={() => ui.set({ onionSkin: !onionSkin })}
        >
          前後
        </Button>
        <Button
          variant={probe ? "secondary" : "ghost"}
          size="sm"
          className={probe ? "fx-ref-active" : undefined}
          aria-label="色と座標を調べる"
          aria-pressed={probe}
          onClick={() => ui.set({ probe: !probe, ...(probe ? {} : { normalLight: false, gizmos: false }) })}
        >
          スポイト
        </Button>
        <Button
          variant={normalLight ? "secondary" : "ghost"}
          size="sm"
          className={normalLight ? "fx-ref-active" : undefined}
          aria-label="2D ライト試照"
          aria-pressed={normalLight}
          onClick={() => ui.set({ normalLight: !normalLight, ...(normalLight ? {} : { probe: false, gizmos: false }) })}
        >
          ライト
        </Button>
        <Button
          variant={gizmos ? "secondary" : "ghost"}
          size="sm"
          className={gizmos ? "fx-ref-active" : undefined}
          aria-label="空間ギズモ"
          aria-pressed={gizmos}
          data-testid="gizmo-toggle"
          title="プレビュー上で基準点や選択ノードの座標・半径・曲線を直接ドラッグ操作"
          onClick={() => ui.set({ gizmos: !gizmos, ...(gizmos ? {} : { probe: false, normalLight: false }) })}
        >
          ギズモ
        </Button>
        <Button
          variant={timeline ? "secondary" : "ghost"}
          size="sm"
          className={timeline ? "fx-ref-active" : undefined}
          aria-label="タイミング一覧"
          aria-pressed={timeline}
          onClick={() => ui.set({ timeline: !timeline })}
        >
          タイミング
        </Button>
        <GuideToggle view={guides} />
        {model.variants.length > 0 && (
          <Button
            variant={variantMatrix ? "secondary" : "ghost"}
            size="sm"
            className={variantMatrix ? "fx-ref-active" : undefined}
            aria-label="バリアント同時比較マトリクス"
            aria-pressed={variantMatrix}
            data-testid="variant-matrix-toggle"
            title="既定と全バリアントをグリッドで同期比較"
            onClick={() => ui.set({ variantMatrix: !variantMatrix })}
          >
            マトリクス
          </Button>
        )}
        <span ref={visionMenu.setAnchor}>
          <Button
            variant={visionMode !== "normal" ? "secondary" : "ghost"}
            size="sm"
            className={visionMode !== "normal" ? "fx-ref-active" : undefined}
            iconEnd="chevron-down"
            aria-label="色覚特性シミュレーション"
            aria-haspopup="menu"
            aria-expanded={visionMenu.open}
            data-testid="vision-toggle"
            onClick={() => visionMenu.setOpen(!visionMenu.open)}
          >
            {visionMeta.short}
          </Button>
        </span>
        {visionMenu.open && (
          <Layer anchor={visionMenu.anchor} align="end" onClose={() => visionMenu.setOpen(false)}>
            <div className="fx-menu" role="menu" aria-label="色覚特性シミュレーション" style={{ width: 204 }}>
              {VISION_MODES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className="fx-menu__item"
                  role="menuitemradio"
                  aria-checked={visionMode === item.value}
                  data-testid={`vision-mode-${item.value}`}
                  onClick={() => {
                    ui.set({ visionMode: item.value });
                    visionMenu.setOpen(false);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </Layer>
        )}
        <span ref={exportMenu.setAnchor}>
          <Button
            variant="ghost"
            size="sm"
            iconEnd="chevron-down"
            aria-label="書き出し"
            aria-haspopup="menu"
            aria-expanded={exportMenu.open}
            data-testid="quick-export-btn"
            disabled={!info || !image || exporting !== null}
            onClick={() => exportMenu.setOpen(!exportMenu.open)}
          >
            {exporting ? "書き出し中…" : "書き出し"}
          </Button>
        </span>
        {exportMenu.open && (
          <Layer anchor={exportMenu.anchor} align="end" onClose={() => exportMenu.setOpen(false)}>
            <div className="fx-menu" role="menu" aria-label="クイック書き出し" style={{ width: 204 }}>
              <button type="button" className="fx-menu__item" role="menuitem" data-testid="export-frame-png" onClick={() => void handleQuickExport("frame")}>
                現在フレーム (PNG)
              </button>
              {transport.exportFile && (
                <>
                  <button type="button" className="fx-menu__item" role="menuitem" data-testid="export-gif" onClick={() => void handleQuickExport("gif")}>
                    アニメーション GIF
                  </button>
                  <button type="button" className="fx-menu__item" role="menuitem" data-testid="export-webp" onClick={() => void handleQuickExport("webp")}>
                    アニメーション WebP
                  </button>
                  <button type="button" className="fx-menu__item" role="menuitem" data-testid="export-apng" onClick={() => void handleQuickExport("apng")}>
                    アニメーション APNG
                  </button>
                  <button type="button" className="fx-menu__item" role="menuitem" data-testid="export-sheet" onClick={() => void handleQuickExport("sheet")}>
                    スプライトシート (PNG)
                  </button>
                </>
              )}
            </div>
          </Layer>
        )}
        <div className="fx-segment" role="group" aria-label="背景">
          {BACKGROUNDS.map((item) => (
            <button key={item.value} type="button" aria-pressed={background === item.value} onClick={() => ui.set({ background: item.value })}>
              {item.label}
            </button>
          ))}
        </div>
        <span ref={zoomMenu.setAnchor}>
          <Button variant="ghost" size="sm" iconEnd="chevron-down" aria-label="拡大率" aria-haspopup="menu" aria-expanded={zoomMenu.open} onClick={() => zoomMenu.setOpen(!zoomMenu.open)}>
            {Math.round(scale * 100)}%
          </Button>
        </span>
        {zoomMenu.open && (
          <Layer anchor={zoomMenu.anchor} align="end" onClose={() => zoomMenu.setOpen(false)}>
            <div className="fx-menu" role="menu" aria-label="拡大率">
              <button
                type="button"
                className="fx-menu__item"
                role="menuitemradio"
                aria-checked={zoom === null}
                onClick={() => {
                  ui.set({ zoom: null });
                  zoomMenu.setOpen(false);
                }}
              >
                画面に合わせる
              </button>
              {ZOOMS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="fx-menu__item"
                  role="menuitemradio"
                  aria-checked={zoom === value}
                  onClick={() => {
                    ui.set({ zoom: value });
                    zoomMenu.setOpen(false);
                  }}
                >
                  {value * 100}%
                </button>
              ))}
            </div>
          </Layer>
        )}
      </div>
      <div ref={view} className="fx-view" data-background={background} data-vision-mode={visionMode}>
        {variantMatrix && model.variants.length > 0 ? (
          <VariantMatrixView
            frame={frame}
            background={background}
            visionFilter={visionFilter}
            onPickVariant={(name) => ui.set({ activeVariant: name, variantMatrix: false })}
          />
        ) : info ? (
          <div
            ref={frameRef}
            className={`fx-view__frame${probe || normalLight ? " fx-view__frame--probe" : ""}`}
            style={{ width: width * scale, height: height * scale, ...(visionFilter ? { filter: visionFilter } : {}) }}
            onMouseMove={
              probe
                ? (event) => {
                    const coord = coordFromEvent(event);
                    if (coord) setProbeHover(coord);
                  }
                : normalLight
                  ? (event) => {
                      if (lightPinned) return;
                      const uv = uvFromEvent(event);
                      if (uv) setLightPos(uv);
                    }
                  : undefined
            }
            onMouseLeave={probe ? () => setProbeHover(null) : undefined}
            onClick={
              probe
                ? (event) => {
                    const coord = coordFromEvent(event);
                    if (!coord) return;
                    setProbePinned((current) => (current && current[0] === coord[0] && current[1] === coord[1] ? null : coord));
                  }
                : normalLight
                  ? (event) => {
                      const uv = uvFromEvent(event);
                      if (!uv) return;
                      setLightPos(uv);
                      setLightPinned((pinned) => !pinned);
                    }
                  : undefined
            }
          >
            {info.hasBack && layerView !== "front" && (
              <ImageCanvas
                image={normalLight && layerView === "back" ? litImage : backImage}
                className="fx-view__back"
                label={layerView === "back" ? `${model.description || "プレビュー"}の ${frame + 1} フレーム目（奥）` : undefined}
              />
            )}
            <OnionSkinOverlay frame={frame} frames={frames} loop={info.loop} />
            <RefOverlay canvasWidth={width} canvasHeight={height} />
            {(!info.hasBack || layerView !== "back") && (
              <ImageCanvas
                image={normalLight ? litImage : image}
                className="fx-view__canvas"
                label={`${model.description || "プレビュー"}の ${frame + 1} フレーム目`}
              />
            )}
            <AnchorOverlay anchor={info.anchor} />
            <PreviewGridOverlay mode={gridOverlay} width={width} height={height} />
            {snapshotAImage && (abMode === "showA" || abMode === "wipe") && (
              <>
                <div
                  className="fx-ab-layer"
                  data-testid="ab-layer"
                  data-background={background}
                  style={abMode === "wipe" ? { clipPath: `inset(0 ${(1 - wipeX) * 100}% 0 0)` } : undefined}
                >
                  <ImageCanvas image={snapshotAImage} className="fx-ab-canvas" />
                </div>
                <span className="fx-ab-badge fx-ab-badge--a" aria-hidden="true">
                  A
                </span>
                {abMode === "wipe" && (
                  <>
                    <span className="fx-ab-badge fx-ab-badge--b" aria-hidden="true">
                      B
                    </span>
                    <div
                      className="fx-ab-wipe"
                      data-testid="ab-wipe"
                      role="slider"
                      tabIndex={0}
                      aria-label="A/B 比較の境目"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(wipeX * 100)}
                      style={{ left: `${wipeX * 100}%` }}
                      onPointerDown={onWipePointerDown}
                      onPointerMove={onWipePointerMove}
                      onKeyDown={onWipeKeyDown}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <span className="fx-ab-wipe__knob" aria-hidden="true" />
                    </div>
                  </>
                )}
              </>
            )}
            <GuideOverlay view={guides} width={width * scale} height={height * scale} />
            <GizmoOverlay width={width * scale} height={height * scale} selectedNodeId={selection.length === 1 ? selection[0]! : null} includeAnchor />
            {probe && probeSample && (
              <span
                className={`fx-probe-marker${probePinned ? " fx-probe-marker--pinned" : ""}`}
                style={{
                  left: `${((probeSample.x + 0.5) / width) * 100}%`,
                  top: `${((probeSample.y + 0.5) / height) * 100}%`,
                }}
                aria-hidden="true"
              />
            )}
            {normalLight && (
              <span
                className={`fx-light-handle${lightPinned ? " fx-light-handle--pinned" : ""}`}
                style={{
                  left: `${lightPos[0] * 100}%`,
                  top: `${lightPos[1] * 100}%`,
                  background: lightColorHex,
                }}
                aria-hidden="true"
              />
            )}
          </div>
        ) : null}
      </div>
      <PaletteBar swatches={paletteSwatches} />
      {snapshotA !== null && (
        <div className="fx-probe-bar fx-ab-bar" data-testid="ab-bar" role="region" aria-label="A/B スナップショット比較">
          <span className="fx-probe-val">A/B 比較</span>
          <div className="fx-segment" role="group" aria-label="比較モード">
            <button type="button" aria-pressed={abMode === "off"} onClick={() => setAbMode("off")}>
              B（現在）
            </button>
            <button type="button" data-testid="ab-show-a" aria-pressed={abMode === "showA"} onClick={() => setAbMode("showA")}>
              A 表示
            </button>
            <button type="button" data-testid="ab-wipe-btn" aria-pressed={abMode === "wipe"} onClick={() => setAbMode("wipe")}>
              ワイプ比較
            </button>
          </div>
          {abMode === "wipe" && <span className="fx-probe-meta fx-tabular">境目 {Math.round(wipeX * 100)}%</span>}
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" onClick={captureSnapshotA}>
            A を更新
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="ab-clear"
            onClick={() => {
              setSnapshotA(null);
              setAbMode("off");
            }}
          >
            A を消去
          </Button>
        </div>
      )}
      {normalLight && (
        <div className="fx-probe-bar" data-testid="light-bar" role="region" aria-label="2D ライト試照の設定">
          <span className="fx-probe-val">2D ライト試照</span>
          <span className="fx-probe-meta" data-testid="light-uv">
            光源 {formatUvArray(lightPos[0], lightPos[1])}
          </span>
          <label className="fx-light-ctrl">
            <span className="fx-probe-meta">高さ Z</span>
            <input
              type="range"
              min={0.15}
              max={1.5}
              step={0.05}
              value={lightZ}
              aria-label="光源の高さ"
              onChange={(event) => setLightZ(Number(event.target.value))}
            />
          </label>
          <label className="fx-light-ctrl">
            <span className="fx-probe-meta">色</span>
            <input
              type="color"
              className="fx-light-color"
              value={lightColorHex}
              aria-label="光源の色"
              onChange={(event) => setLightColorHex(event.target.value)}
            />
          </label>
          <Button
            variant={lightInvertY ? "secondary" : "ghost"}
            size="sm"
            className={lightInvertY ? "fx-ref-active" : undefined}
            aria-pressed={lightInvertY}
            onClick={() => setLightInvertY((v) => !v)}
          >
            Y 反転
          </Button>
          {lightPinned && (
            <button type="button" className="fx-probe-pin" onClick={() => setLightPinned(false)} title="クリックで光源固定を解除">
              固定中 ×
            </button>
          )}
        </div>
      )}
      {probe && (
        <div className="fx-probe-bar" data-testid="probe-bar" role="status" aria-live="polite">
          {probeSample ? (
            <>
              <span className="fx-probe-swatch fx-checker" aria-hidden="true">
                <span style={{ background: `rgba(${probeSample.r}, ${probeSample.g}, ${probeSample.b}, ${probeSample.a / 255})` }} />
              </span>
              <span className="fx-probe-val" data-testid="probe-hex">
                {probeSample.hex}
              </span>
              <span className="fx-probe-meta">A {probeSample.alphaPercent}%</span>
              <span className="fx-probe-meta" data-testid="probe-px">
                px ({probeSample.x}, {probeSample.y})
              </span>
              <span className="fx-probe-meta" data-testid="probe-uv">
                UV {formatUvArray(probeSample.u, probeSample.v)}
              </span>
              {probePinned && (
                <button type="button" className="fx-probe-pin" onClick={() => setProbePinned(null)} title="クリックで固定を解除">
                  固定中 ×
                </button>
              )}
              <span className="fx-grow" />
              <Button variant="ghost" size="sm" onClick={() => copyText(probeSample.hex, "color")}>
                {copiedKind === "color" ? "コピーしました" : "色をコピー"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => copyText(formatUvArray(probeSample.u, probeSample.v), "uv")}>
                {copiedKind === "uv" ? "コピーしました" : "UV をコピー"}
              </Button>
            </>
          ) : (
            <span className="fx-probe-meta">プレビュー上にカーソルを合わせると色・座標・UV を表示します（クリックで固定）。</span>
          )}
        </div>
      )}
      {showNotes && (
        <div ref={setNotes} className="fx-guide-notes">
          <GuideNotes view={guides} />
        </div>
      )}
      {exportError && (
        <div className="fx-view__note" role="alert">
          <Icon name="alert-triangle" size={16} />
          <span>書き出し失敗: {exportError}</span>
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" onClick={() => setExportError(null)}>
            閉じる
          </Button>
        </div>
      )}
      {activeVariant !== null && (
        <div className="fx-view__note fx-view__note--compare" data-testid="variant-banner">
          <Icon name="info" size={16} />
          <span>バリアント「{activeVariant}」をプレビュー中です（ファイルは書き換わっていません）。</span>
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" onClick={() => ui.set({ activeVariant: null })}>
            既定に戻す
          </Button>
        </div>
      )}
      {compareBefore && doc.beforeExternalText !== null && (
        <div className="fx-view__note fx-view__note--compare" data-testid="compare-banner">
          <Icon name="info" size={16} />
          <span>外部変更前のプレビューを表示しています（ファイルは変更後のままです）。</span>
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" onClick={() => ui.set({ compareBefore: false })}>
            変更後に戻す
          </Button>
        </div>
      )}
      {stale && (
        <p className="fx-view__note">
          <Icon name="info" size={16} />
          <span>検証を通るまで、プレビューは直前に描けた絵を表示します。</span>
        </p>
      )}
      <div className="fx-transport">
        <div className="fx-transport__buttons">
          <TransportButtons />
          <SpeedButton />
        </div>
        <span className="fx-transport__count" data-testid="frame-count">
          {frameCount(frame, frames)}
        </span>
        <span className="fx-grow" />
        <RenderWarningsButton />
      </div>
      {timeline && <TimelinePanel />}
      <Filmstrip frames={frames} />
    </section>
  );
}

/** フレームの並び。押すと、そのフレームへ移る。 */
function Filmstrip({ frames }: { frames: number }): ReactNode {
  const { ui, engine } = useEditor();
  const { frame, background, layerView, activeClip } = useUi();
  const { model } = useSession();
  const version = usePreviewVersion();
  useRenderStatsVersion();
  const hasBack = engine.info?.hasBack ?? false;
  const activeClipObj = activeClip !== null ? model.clips.find((c) => c.name === activeClip) ?? null : null;
  const eventsByFrame = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const ev of model.events) {
      const list = map.get(ev.frame) ?? [];
      list.push(ev.name);
      map.set(ev.frame, list);
    }
    return map;
  }, [model.events]);
  const [images, setImages] = useState<(ImageData | null)[]>([]);
  const [backImages, setBackImages] = useState<(ImageData | null)[]>([]);

  // 全フレームを描くのは時間がかかる。スライダーを動かしている間も操作を止めないよう、少しずつ描く。
  // 描き終わるまでは、前の絵を出したままにする。
  useEffect(() => {
    let cancelled = false;
    let next = 0;
    let handle = 0;
    const work = (): void => {
      if (cancelled) return;
      const started = performance.now();
      const drawn: [number, ImageData | null][] = [];
      const drawnBack: [number, ImageData | null][] = [];
      while (next < frames && performance.now() - started < 8) {
        drawn.push([next, engine.frame(next)]);
        if (hasBack) drawnBack.push([next, engine.backFrame(next)]);
        next++;
      }
      setImages((current) => {
        const result = current.slice(0, frames);
        for (const [index, image] of drawn) result[index] = image;
        return result;
      });
      if (hasBack) {
        setBackImages((current) => {
          const result = current.slice(0, frames);
          for (const [index, image] of drawnBack) result[index] = image;
          return result;
        });
      }
      if (next < frames) handle = requestAnimationFrame(work);
    };
    handle = requestAnimationFrame(work);
    return () => {
      cancelled = true;
      cancelAnimationFrame(handle);
    };
  }, [engine, frames, hasBack, version]);

  return (
    <div className="fx-film" role="group" aria-label="フレーム">
      {Array.from({ length: frames }, (_, index) => {
        const clipped = engine.frameStat(index)?.touchesEdge === true;
        const evNames = eventsByFrame.get(index);
        const dur = model.canvas.frameDurations?.[index];
        const hasCustomDur = dur !== undefined && Math.abs(dur - 1) > 0.01;
        const outsideClip = activeClipObj !== null && (index < activeClipObj.from || index > activeClipObj.to);
        const titleParts: string[] = [];
        if (clipped) titleParts.push("端で切れています");
        if (evNames && evNames.length > 0) titleParts.push(`イベント: ${evNames.join(", ")}`);
        if (hasCustomDur) titleParts.push(`コマ尺: ${dur}×`);
        return (
          <button
            key={index}
            type="button"
            className={`fx-frame${outsideClip ? " fx-frame--outside" : ""}`}
            data-background={background}
            data-clipped={clipped ? "true" : undefined}
            data-has-event={evNames && evNames.length > 0 ? "true" : undefined}
            title={titleParts.length > 0 ? `フレーム ${index + 1}（${titleParts.join(" / ")}）` : undefined}
            aria-label={`フレーム ${index + 1}`}
            aria-current={index === frame ? "true" : undefined}
            onClick={() => {
              ui.setPlaying(false);
              ui.setFrame(index);
            }}
          >
            {hasBack && layerView !== "front" && <ImageCanvas image={backImages[index]} className="fx-frame__back" />}
            {(!hasBack || layerView !== "back") && <ImageCanvas image={images[index]} className={hasBack ? "fx-frame__front" : undefined} />}
            {clipped && <span className="fx-frame__clip" aria-hidden="true" />}
            {evNames && evNames.length > 0 && <span className="fx-frame__event" aria-hidden="true" />}
            {hasCustomDur && (
              <span className="fx-frame__dur fx-mono" aria-hidden="true">
                {dur}×
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ---- 列の中の区切り ----

/** タイトル行を押すと、折りたたむ。 */
export function Section({ title, sectionKey, action, children }: { title: string; sectionKey: string; action?: ReactNode; children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(true);
  const id = useId();
  return (
    <>
      <div className="fx-sec__head">
        <h2 className="fx-sec__title">
          <button type="button" className="fx-sec__toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
            <span>{title}</span>
            <span className="fx-sec__key">{sectionKey}</span>
          </button>
        </h2>
        {action}
      </div>
      {open && (
        <div id={id} className="fx-sec__body">
          {children}
        </div>
      )}
    </>
  );
}

// ---- 調整値 ----

function ParamsSection(): ReactNode {
  const { ui } = useEditor();
  const { activeVariant } = useUi();
  const { model, editable, edit } = useSession();
  const add = useLayer();
  const saveVariant = useLayer();
  const [variantName, setVariantName] = useState("");
  const [variantError, setVariantError] = useState<string | null>(null);
  const used = model.params.map((param) => param.name);
  const currentVariant = activeVariant !== null ? model.variants.find((v) => v.name === activeVariant) : undefined;

  const handleSaveVariant = (): void => {
    const trimmed = variantName.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(trimmed)) {
      setVariantError("英数字で始め、英数字・ハイフン・_ のみ使えます。");
      return;
    }
    const overrides: Record<string, JsonValue> = {};
    for (const p of model.params) overrides[p.name] = p.value;
    const err = edit(setVariantOp(trimmed, overrides));
    if (err !== null) {
      setVariantError(err);
      return;
    }
    setVariantName("");
    setVariantError(null);
    saveVariant.setOpen(false);
  };

  return (
    <Section
      title="調整値"
      sectionKey="params"
      action={
        <span ref={add.setAnchor}>
          <Button variant="ghost" size="sm" iconStart="plus" aria-label="調整値を追加" disabled={!editable} onClick={() => add.setOpen(!add.open)} />
          {add.open && (
            <Layer anchor={add.anchor} align="end" onClose={() => add.setOpen(false)}>
              <ParamForm
                mode="add"
                initial={EMPTY_DRAFT}
                used={used}
                onCancel={() => add.setOpen(false)}
                onSubmit={(result) => {
                  const error = edit(addParamOp(result.name, { type: result.type, value: result.value, ...result.meta }));
                  if (error === null) add.setOpen(false);
                  return error;
                }}
              />
            </Layer>
          )}
        </span>
      }
    >
      {(model.variants.length > 0 || model.params.length > 0) && (
        <div className="fx-variants" data-testid="variants-bar">
          <div className="fx-variants__head">
            <span className="fx-caption">バリアント</span>
            <span className="fx-grow" />
            {model.params.length > 0 && (
              <span ref={saveVariant.setAnchor}>
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="variant-save-btn"
                  disabled={!editable}
                  onClick={() => {
                    setVariantError(null);
                    saveVariant.setOpen(!saveVariant.open);
                  }}
                >
                  + 保存
                </Button>
                {saveVariant.open && (
                  <Layer anchor={saveVariant.anchor} align="end" onClose={() => saveVariant.setOpen(false)}>
                    <form
                      className="fx-pop"
                      role="dialog"
                      aria-label="現在の調整値をバリアントとして保存"
                      onSubmit={(event) => {
                        event.preventDefault();
                        handleSaveVariant();
                      }}
                    >
                      <h3 className="fx-pop__title">バリアントを保存</h3>
                      <input
                        type="text"
                        className="fx-inline-input fx-mono"
                        data-testid="variant-name-input"
                        placeholder="例: ice / lv2 / dark"
                        value={variantName}
                        autoFocus
                        onChange={(e) => {
                          setVariantName(e.target.value);
                          setVariantError(null);
                        }}
                      />
                      {variantError && <p className="fx-caption fx-text-danger">{variantError}</p>}
                      <p className="fx-caption">今の params（{model.params.length} 件）をそのまま名前付きバリアントへ保存します。</p>
                      <div className="fx-pop__actions">
                        <Button variant="ghost" size="sm" onClick={() => saveVariant.setOpen(false)}>
                          キャンセル
                        </Button>
                        <Button variant="primary" size="sm" type="submit" data-testid="variant-save-confirm">
                          保存
                        </Button>
                      </div>
                    </form>
                  </Layer>
                )}
              </span>
            )}
          </div>
          {model.variants.length > 0 && (
            <div className="fx-variants__pills" role="group" aria-label="バリアント切替">
              <button
                type="button"
                className="fx-variant-pill"
                data-testid="variant-pill-default"
                aria-pressed={activeVariant === null}
                onClick={() => ui.set({ activeVariant: null })}
              >
                既定
              </button>
              {model.variants.map((v) => (
                <button
                  key={v.name}
                  type="button"
                  className="fx-variant-pill fx-mono"
                  data-testid={`variant-pill-${v.name}`}
                  aria-pressed={activeVariant === v.name}
                  onClick={() => ui.set({ activeVariant: activeVariant === v.name ? null : v.name })}
                >
                  {v.name}
                </button>
              ))}
            </div>
          )}
          {currentVariant && (
            <div className="fx-variants__actions">
              <Button
                variant="secondary"
                size="sm"
                data-testid="variant-apply-btn"
                disabled={!editable}
                onClick={() => {
                  edit(applyVariantOp(currentVariant.name, currentVariant.overrides));
                  ui.set({ activeVariant: null });
                }}
              >
                params へ適用
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-testid="variant-delete-btn"
                disabled={!editable}
                onClick={() => {
                  edit(removeVariantOp(currentVariant.name));
                  ui.set({ activeVariant: null });
                }}
              >
                削除
              </Button>
            </div>
          )}
        </div>
      )}
      {model.params.length === 0 && <p className="fx-caption">調整値はありません。右上の「＋」で追加できます。</p>}
      {model.params.map((param) => (
        <ParamRow key={param.name} param={param} used={used.filter((name) => name !== param.name)} />
      ))}
    </Section>
  );
}

/**
 * 調整値が、ノードから使われているか。部品（SPEC 2.6）の中のノードも見る。
 * 部品が、同じ名前の調整値を持つなら、その部品の中の `$名前` は、部品の調整値を指すので、数えない。
 */
function isReferenced(json: JsonObject, name: string): boolean {
  const reference = new RegExp(`\\$${name}(?![a-zA-Z0-9_])`);
  if (reference.test(JSON.stringify(json.nodes ?? null))) return true;
  const parts = json.parts;
  if (typeof parts !== "object" || parts === null || Array.isArray(parts)) return false;
  return Object.values(parts).some((part) => {
    if (typeof part !== "object" || part === null || Array.isArray(part)) return false;
    const own = part.params;
    const shadowed = typeof own === "object" && own !== null && !Array.isArray(own) && Object.hasOwn(own, name);
    return !shadowed && reference.test(JSON.stringify(part.nodes ?? null));
  });
}

/** 調整値の今の値を、短い文字にする。 */
export function paramValueText(param: ParamView): string {
  const { value } = param;
  if (typeof value === "number") return formatNumber(value, param.type === "int" ? 0 : 2);
  if (typeof value === "boolean") return value ? "オン" : "オフ";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function ParamRow({ param, used }: { param: ParamView; used: readonly string[] }): ReactNode {
  const { ui } = useEditor();
  const { focusParam } = useUi();
  const { model, editable, edit } = useSession();
  const label = param.label ?? param.name;
  const menu = useLayer();
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const id = useId();

  // 「グラフ」画面で、つないである調整値を押して移ってきた。その調整値を見える所へ出す。
  useEffect(() => {
    if (focusParam !== param.name) return;
    row.current?.scrollIntoView({ block: "center" });
    row.current?.querySelector<HTMLElement>("input, button[role=switch]")?.focus();
    ui.set({ focusParam: null });
  }, [focusParam, param.name, ui]);

  const set = (value: JsonValue): void => void edit(paramValueOp(param.name, label, value));
  const initial: ParamDraft = {
    ...EMPTY_DRAFT,
    name: param.name,
    label: param.label ?? "",
    type: param.type,
    min: param.min === undefined ? "" : String(param.min),
    max: param.max === undefined ? "" : String(param.max),
  };

  return (
    <div className="fx-field" ref={row} data-param={param.name}>
      <FieldHead label={label} name={`$${param.name}`} htmlFor={id}>
        <span ref={menu.setAnchor}>
          <Button
            variant="ghost"
            size="sm"
            iconStart="more"
            aria-label={`${label}の操作`}
            aria-haspopup="menu"
            aria-expanded={menu.open}
            disabled={!editable}
            onClick={() => {
              setEditing(false);
              menu.setOpen(!menu.open);
            }}
          />
        </span>
        {menu.open && (
          <Layer anchor={menu.anchor} align="end" onClose={() => menu.setOpen(false)}>
            {editing ? (
              <ParamForm
                mode="edit"
                initial={initial}
                used={used}
                onCancel={() => menu.setOpen(false)}
                onSubmit={(result) => {
                  const error = edit(editParamOp(param.name, result.name, result.meta));
                  if (error === null) menu.setOpen(false);
                  return error;
                }}
              />
            ) : (
              <div className="fx-menu" role="menu" aria-label={`${label}の操作`} style={{ width: 232 }}>
                <button type="button" className="fx-menu__item" role="menuitem" onClick={() => setEditing(true)}>
                  名前、ラベル、範囲を変える
                </button>
                <button
                  type="button"
                  className="fx-menu__item fx-menu__item--danger"
                  role="menuitem"
                  onClick={() => {
                    edit(removeParamOp(param.name));
                    menu.setOpen(false);
                  }}
                >
                  削除する
                </button>
                {isReferenced(model.json, param.name) && <span className="fx-menu__note">使っている所は、今の値（{paramValueText(param)}）に置き換わります。</span>}
              </div>
            )}
          </Layer>
        )}
      </FieldHead>
      <ParamControl param={param} label={label} id={id} disabled={!editable} onChange={set} />
    </div>
  );
}

function ParamControl({ param, label, id, disabled, onChange }: { param: ParamView; label: string; id: string; disabled: boolean; onChange: (value: JsonValue) => void }): ReactNode {
  const { value } = param;
  if ((param.type === "number" || param.type === "int") && typeof value === "number") {
    const integer = param.type === "int";
    const min = Math.min(param.min ?? Math.min(0, value), value);
    const max = Math.max(param.max ?? Math.max(1, value * 2), value);
    const step = sliderStep(min, max, integer);
    return (
      <div className="fx-row">
        <input
          id={id}
          type="range"
          className="fx-range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(integer ? Math.round(Number(event.target.value)) : round4(Number(event.target.value)))}
        />
        <CommitField
          fieldClassName="fx-w72"
          aria-label={`${label}の値`}
          value={formatNumber(value, decimalsOf(step))}
          disabled={disabled}
          onCommit={(text) => {
            const number = parseNumber(text);
            if (number === null || (integer && !Number.isInteger(number))) return false;
            onChange(number);
            return true;
          }}
        />
      </div>
    );
  }
  if (param.type === "color" && typeof value === "string") {
    return (
      <div className="fx-row">
        <ColorSwatch color={value} label="色を選ぶ" disabled={disabled} onChange={onChange} />
        <CommitField
          id={id}
          fieldClassName="fx-w104"
          aria-label={`${label}のコード`}
          value={value}
          disabled={disabled}
          spellCheck={false}
          onCommit={(text) => {
            if (!parseColor(text.trim())) return false;
            onChange(text.trim());
            return true;
          }}
        />
      </div>
    );
  }
  if (param.type === "bool" && typeof value === "boolean") {
    return <Switch aria-label={label} checked={value} disabled={disabled} onChange={onChange} />;
  }
  if (param.type === "vec2" && Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") {
    const [x, y] = value as [number, number];
    const commit = (index: 0 | 1) => (text: string) => {
      const number = parseNumber(text);
      if (number === null) return false;
      onChange(index === 0 ? [number, y] : [x, number]);
      return true;
    };
    return (
      <div className="fx-row">
        <span className="fx-axis">X</span>
        <CommitField id={id} aria-label={`${label}の X`} value={String(x)} disabled={disabled} onCommit={commit(0)} />
        <span className="fx-axis">Y</span>
        <CommitField aria-label={`${label}の Y`} value={String(y)} disabled={disabled} onCommit={commit(1)} />
      </div>
    );
  }
  return <p className="fx-caption">この値は、ここでは直せません。ファイルを確かめてください。</p>;
}

/**
 * 色の見本。押すと、色を選べる。透明度は選べないので、元の透明度を保つ。
 * onChange を渡さなければ、見本を出すだけ。
 */
export function ColorSwatch({
  color,
  label,
  disabled,
  small,
  onChange,
}: {
  color: string | null;
  label?: string;
  disabled?: boolean;
  small?: boolean;
  onChange?: (value: string) => void;
}): ReactNode {
  const css = color === null ? null : cssColor(color);
  const alpha = css !== null && css.length === 9 && css.slice(7) !== "ff" ? css.slice(7) : "";
  return (
    <span className={`fx-swatch fx-checker${small ? " fx-swatch--small" : ""}`}>
      <span style={css ? { background: css } : undefined} />
      {onChange && css && (
        <input type="color" aria-label={label} value={css.slice(0, 7)} disabled={disabled} onChange={(event) => onChange(`${event.target.value}${alpha}`)} />
      )}
    </span>
  );
}

// ---- キャンバス ----

function CanvasSection(): ReactNode {
  const { model, editable, edit } = useSession();
  const { canvas } = model;

  /** 整数で、範囲の中なら書く。 */
  const integer =
    (min: number, max: number, write: (value: number) => void) =>
    (text: string): boolean => {
      const number = parseNumber(text);
      if (number === null || !Number.isInteger(number) || number < min || number > max) return false;
      write(number);
      return true;
    };

  return (
    <Section title="キャンバス" sectionKey="canvas">
      <div className="fx-field">
        <FieldHead label="大きさ" name="size" />
        <div className="fx-row">
          <CommitField
            fieldClassName="fx-w96"
            aria-label="幅"
            suffix="px"
            value={String(canvas.width)}
            disabled={!editable}
            onCommit={integer(1, 2048, (width) => void edit(canvasOp("size", "キャンバスの大きさ", [width, canvas.height])))}
          />
          <span className="fx-value">×</span>
          <CommitField
            fieldClassName="fx-w96"
            aria-label="高さ"
            suffix="px"
            value={String(canvas.height)}
            disabled={!editable}
            onCommit={integer(1, 2048, (height) => void edit(canvasOp("size", "キャンバスの大きさ", [canvas.width, height])))}
          />
        </div>
      </div>
      <div className="fx-field">
        <FieldHead label="フレーム数" name="frames" />
        <div className="fx-row">
          <CommitField
            fieldClassName="fx-w96"
            aria-label="フレーム数"
            value={String(canvas.frames)}
            disabled={!editable}
            onCommit={integer(1, 256, (frames) => void edit(canvasOp("frames", "フレーム数", frames)))}
          />
        </div>
      </div>
      <div className="fx-field">
        <FieldHead label="再生の速さ" name="fps" />
        <div className="fx-row">
          <CommitField
            fieldClassName="fx-w96"
            aria-label="再生の速さ"
            suffix="fps"
            value={String(canvas.fps)}
            disabled={!editable}
            onCommit={(text) => {
              const number = parseNumber(text);
              if (number === null || number < 1 || number > 60) return false;
              edit(canvasOp("fps", "再生の速さ", number));
              return true;
            }}
          />
        </div>
      </div>
      <Switch
        label="ループ"
        description="最後のフレームの次が、先頭につながります。"
        checked={canvas.loop}
        disabled={!editable}
        onChange={(loop) => void edit(canvasOp("loop", "ループ", loop))}
      />
      <div className="fx-field">
        <FieldHead label="基準点" name="anchor" doc="ゲーム内で配置する基準点（0〜1）。[0.5, 0.5] が中央、[0.5, 0.85] が足元など" />
        <div className="fx-row">
          <span className="fx-axis">X</span>
          <CommitField
            fieldClassName="fx-w72"
            aria-label="基準点の X"
            value={String(canvas.anchor[0])}
            disabled={!editable}
            onCommit={(text) => {
              const number = parseNumber(text);
              if (number === null || number < 0 || number > 1) return false;
              const x = round4(number);
              const y = canvas.anchor[1];
              edit(canvasOp("anchor", "基準点", x === 0.5 && y === 0.5 ? undefined : [x, y]));
              return true;
            }}
          />
          <span className="fx-axis">Y</span>
          <CommitField
            fieldClassName="fx-w72"
            aria-label="基準点の Y"
            value={String(canvas.anchor[1])}
            disabled={!editable}
            onCommit={(text) => {
              const number = parseNumber(text);
              if (number === null || number < 0 || number > 1) return false;
              const x = canvas.anchor[0];
              const y = round4(number);
              edit(canvasOp("anchor", "基準点", x === 0.5 && y === 0.5 ? undefined : [x, y]));
              return true;
            }}
          />
        </div>
      </div>
    </Section>
  );
}

// ---- 説明 ----

/** グラフの説明（description）。上部のバーの、ファイル名の横に出る。空にすると、ファイルから消す。 */
function DescriptionSection(): ReactNode {
  const { model, editable, edit } = useSession();
  return (
    <Section title="説明" sectionKey="description">
      <CommitField
        aria-label="グラフの説明"
        value={model.description}
        placeholder="このエフェクトの説明"
        disabled={!editable}
        onCommit={(text) => void edit(descriptionOp(text.trim() === "" ? undefined : text.trim()))}
      />
    </Section>
  );
}
