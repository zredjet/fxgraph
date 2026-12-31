// 「調整」画面（SPEC 14.1。キャンバスの「C 画面を切り替える（調整）」）。
// 大きいプレビューとフレームの並び。右の列に、調整値（params）とキャンバスの設定。

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { evaluateVisualScore, extractFrameHitbox, parseColor, type CompiledGraph, type FrameHitbox, type JsonObject, type JsonValue, type VisualScoreResult } from "@fxgraph/core";
import { RECOLOR_THEMES, RECOLOR_THEME_LABELS, collectMutableParams, proposeQuickFixes, setGraphParamValue } from "@fxgraph/core/edit";
import { Button, Icon, Select, Switch } from "../aizome/components";
import { buildModel, type ParamView } from "../model/graph";
import { readGradient, toPairs } from "../model/gradient";
import { DEFAULT_NORMAL_LIGHT, shadeNormalMapImage } from "../model/normalLight";
import {
  addParamOp,
  applyVariantOp,
  autoFixOp,
  canvasOp,
  descriptionOp,
  editParamOp,
  paramValueOp,
  recolorGraphOp,
  removeParamOp,
  removeVariantOp,
  replaceHexOp,
  setVariantOp,
} from "../model/ops";
import { extractGraphPalette, type PaletteSwatch } from "../model/palette";
import { registryFor } from "../model/parts";
import { formatUvArray, samplePixel, type ProbeSample } from "../model/probe";
import { cssColor, decimalsOf, formatNumber, parseNumber, round4, sliderStep } from "../model/values";
import { SFX_PRESETS, decodeAudioFile, playAudioBuffer, playProceduralSfx, type SfxPreset } from "../preview/audio";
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
  type ScrubConfig,
} from "./common";
import { EvolveModal } from "./EvolveModal";
import { GizmoOverlay } from "./GizmoOverlay";
import { GuideNotes, GuideOverlay, GuideToggle, useGuideView } from "./Guides";
import { EMPTY_DRAFT, ParamForm, type ParamDraft } from "./ParamForm";
import { LayerSwitch, RefOverlay, RefToggle } from "./RefOverlay";
import { useDoc, useEditor, usePreviewVersion, useSession, useUi, type Background, type GridOverlay, type VisionMode } from "./state";
import { TimelinePanel } from "./TimelinePanel";
import { AiReviewPopover, ComposeModal, EngineExportModal, StyleMutatePopover } from "./Wave18Tools";
import { ShaderExportModal } from "./Wave19Tools";
import { ReviewPinsOverlay, SIM_DEBUG_LAYERS, SimDebugOverlay, collectSimDebugNodes } from "./Wave22Tools";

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

/** インゲーム風クリック／ドラッグ試射（Playtest）ステージ（UI 専用・ファイルに一切書かない）。 */
function PlaytestStage({ visionFilter }: { visionFilter: string | undefined }): ReactNode {
  const { engine } = useEditor();
  const { layerView, sfxPreset, audioClip, screenShake } = useUi();
  const { model } = useSession();
  const previewVersion = usePreviewVersion();
  const info = engine.info;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [backdrop, setBackdrop] = useState<"dark" | "arena" | "light">("arena");
  const [additive, setAdditive] = useState(false);
  const [burstScale, setBurstScale] = useState(1.5);
  const [activeCount, setActiveCount] = useState(0);
  const [recentEvents, setRecentEvents] = useState<{ id: number; name: string; x: number; y: number }[]>([]);
  const draggingRef = useRef(false);
  const lastDragSpawnRef = useRef(0);
  const shakeUntilRef = useRef(0);
  const nextIdRef = useRef(1);
  const instancesRef = useRef<{ id: number; x: number; y: number; startMs: number; fired: Set<number> }[]>([]);

  // 編集中の全フレームをオフスクリーン Canvas にキャッシュ（スライダー変更が即座に反映される）。
  const frameCanvases = useMemo<HTMLCanvasElement[]>(() => {
    void previewVersion;
    if (!info) return [];
    const list: HTMLCanvasElement[] = [];
    for (let i = 0; i < info.frames; i++) {
      const f = engine.frame(i);
      const b = info.hasBack ? engine.backFrame(i) : null;
      const img = captureFrameImage(f, b, info.hasBack, layerView);
      const off = document.createElement("canvas");
      off.width = info.width;
      off.height = info.height;
      const octx = off.getContext("2d");
      if (octx && img) octx.putImageData(img, 0, 0);
      list.push(off);
    }
    return list;
  }, [engine, info, previewVersion, layerView]);

  const frameTimeline = useMemo(() => {
    const fps = info?.fps ?? 24;
    const count = info?.frames ?? 1;
    const durs = model.canvas.frameDurations;
    const baseMs = 1000 / Math.max(1, fps);
    const ends: number[] = [];
    let acc = 0;
    for (let i = 0; i < count; i++) {
      acc += baseMs * (durs?.[i] ?? 1);
      ends.push(acc);
    }
    return { ends, totalMs: Math.max(1, acc) };
  }, [info, model.canvas.frameDurations]);

  const fireFeedback = (): void => {
    if (audioClip) playAudioBuffer(audioClip.buffer);
    else if (sfxPreset !== "off") playProceduralSfx(sfxPreset);
    if (screenShake) shakeUntilRef.current = performance.now() + 180;
  };

  const spawnAt = (x: number, y: number): void => {
    const id = nextIdRef.current++;
    instancesRef.current.push({ id, x, y, startMs: performance.now(), fired: new Set() });
    if (instancesRef.current.length > 32) instancesRef.current.shift();
    setActiveCount(instancesRef.current.length);
    if (model.events.length === 0) fireFeedback();
  };

  // 初回表示時に中央へ 1 発試し撃ちを出す。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = canvas.clientWidth || 480;
    const h = canvas.clientHeight || 360;
    instancesRef.current = [{ id: nextIdRef.current++, x: w * 0.5, y: h * 0.5, startMs: performance.now(), fired: new Set() }];
    setActiveCount(1);
  }, []);

  useEffect(() => {
    let rafId = 0;
    const eventsByFrame = new Map<number, string[]>();
    for (const ev of model.events) {
      const arr = eventsByFrame.get(ev.frame) ?? [];
      arr.push(ev.name);
      eventsByFrame.set(ev.frame, arr);
    }
    const anchorX = info?.anchor[0] ?? 0.5;
    const anchorY = info?.anchor[1] ?? 0.5;
    const isLoop = info?.loop ?? false;

    const tick = (): void => {
      const canvas = canvasRef.current;
      if (canvas) {
        const cw = Math.max(1, canvas.clientWidth);
        const ch = Math.max(1, canvas.clientHeight);
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.globalCompositeOperation = "source-over";
          ctx.fillStyle = backdrop === "light" ? "#e9edf5" : backdrop === "arena" ? "#111622" : "#080b12";
          ctx.fillRect(0, 0, cw, ch);
          if (backdrop === "arena") {
            ctx.strokeStyle = "rgba(120, 150, 210, 0.14)";
            ctx.lineWidth = 1;
            const step = 32;
            for (let gx = 0; gx < cw; gx += step) {
              ctx.beginPath();
              ctx.moveTo(gx + 0.5, 0);
              ctx.lineTo(gx + 0.5, ch);
              ctx.stroke();
            }
            for (let gy = 0; gy < ch; gy += step) {
              ctx.beginPath();
              ctx.moveTo(0, gy + 0.5);
              ctx.lineTo(cw, gy + 0.5);
              ctx.stroke();
            }
          }

          const now = performance.now();
          const alive: typeof instancesRef.current = [];
          const popped: { id: number; name: string; x: number; y: number }[] = [];

          ctx.save();
          if (screenShake && now < shakeUntilRef.current) {
            const rem = (shakeUntilRef.current - now) / 180;
            const amp = 7 * rem;
            const sx = Math.sin(now * 0.085) * amp;
            const sy = Math.cos(now * 0.115) * amp;
            ctx.translate(sx, sy);
          }
          ctx.imageSmoothingEnabled = false;
          ctx.globalCompositeOperation = additive ? "lighter" : "source-over";
          for (const inst of instancesRef.current) {
            const elapsed = now - inst.startMs;
            const maxLife = isLoop ? frameTimeline.totalMs * 2 : frameTimeline.totalMs;
            if (elapsed >= maxLife) continue;
            const loopMs = elapsed % frameTimeline.totalMs;
            let frameIdx = 0;
            while (frameIdx < frameTimeline.ends.length - 1 && loopMs >= frameTimeline.ends[frameIdx]!) {
              frameIdx++;
            }
            const sprite = frameCanvases[frameIdx];
            if (sprite && info) {
              const dw = info.width * burstScale;
              const dh = info.height * burstScale;
              ctx.drawImage(sprite, inst.x - dw * anchorX, inst.y - dh * anchorY, dw, dh);
            }
            const evNames = eventsByFrame.get(frameIdx);
            if (evNames && !inst.fired.has(frameIdx)) {
              inst.fired.add(frameIdx);
              if (audioClip) playAudioBuffer(audioClip.buffer);
              else if (sfxPreset !== "off") playProceduralSfx(sfxPreset);
              if (screenShake) shakeUntilRef.current = now + 180;
              for (const name of evNames) popped.push({ id: inst.id * 100 + frameIdx, name, x: inst.x, y: inst.y });
            }
            alive.push(inst);
          }
          ctx.restore();
          if (alive.length !== instancesRef.current.length) {
            instancesRef.current = alive;
            setActiveCount(alive.length);
          }
          if (popped.length > 0) {
            setRecentEvents((cur) => [...cur.slice(-4), ...popped]);
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [backdrop, additive, burstScale, frameCanvases, frameTimeline, info, model.events, audioClip, sfxPreset, screenShake]);

  useEffect(() => {
    if (recentEvents.length === 0) return;
    const t = setTimeout(() => setRecentEvents([]), 900);
    return () => clearTimeout(t);
  }, [recentEvents]);

  const toLocal = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };

  return (
    <div className="fx-playtest" data-testid="playtest-stage" role="region" aria-label="クリック試射プレイテスト">
      <div className="fx-playtest__bar">
        <span className="fx-playtest__hint">クリック・ドラッグで試射（再生中 {activeCount}）</span>
        <div className="fx-segment" role="group" aria-label="試射ステージ背景">
          <button type="button" aria-pressed={backdrop === "dark"} onClick={() => setBackdrop("dark")}>
            暗闇
          </button>
          <button type="button" aria-pressed={backdrop === "arena"} onClick={() => setBackdrop("arena")}>
            格子
          </button>
          <button type="button" aria-pressed={backdrop === "light"} onClick={() => setBackdrop("light")}>
            明
          </button>
        </div>
        <button
          type="button"
          className={`fx-tl__pill${additive ? " fx-tl__pill--active" : ""}`}
          data-testid="playtest-additive"
          aria-pressed={additive}
          onClick={() => setAdditive((v) => !v)}
        >
          加算合成
        </button>
        <div className="fx-segment" role="group" aria-label="表示倍率">
          {[1, 1.5, 2].map((sc) => (
            <button key={sc} type="button" aria-pressed={burstScale === sc} onClick={() => setBurstScale(sc)}>
              {sc}×
            </button>
          ))}
        </div>
        <button
          type="button"
          className="fx-tl__pill"
          data-testid="playtest-clear"
          onClick={() => {
            instancesRef.current = [];
            setActiveCount(0);
            setRecentEvents([]);
          }}
        >
          消去
        </button>
      </div>
      <div className="fx-playtest__canvas-wrap">
        <canvas
          ref={canvasRef}
          className="fx-playtest__canvas"
          data-testid="playtest-canvas"
          style={visionFilter ? { filter: visionFilter } : undefined}
          onPointerDown={(e) => {
            draggingRef.current = true;
            lastDragSpawnRef.current = performance.now();
            const [x, y] = toLocal(e);
            spawnAt(x, y);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            const now = performance.now();
            if (now - lastDragSpawnRef.current < 110) return;
            lastDragSpawnRef.current = now;
            const [x, y] = toLocal(e);
            spawnAt(x, y);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onPointerLeave={() => {
            draggingRef.current = false;
          }}
        />
        {recentEvents.map((ev) => (
          <span key={ev.id} className="fx-playtest__event" style={{ left: ev.x, top: Math.max(8, ev.y - 24) }}>
            ⚡ {ev.name}
          </span>
        ))}
      </div>
    </div>
  );
}

const SCORE_AXIS_LABELS: readonly { key: keyof VisualScoreResult["breakdown"]; label: string }[] = [
  { key: "contrast", label: "明暗対比" },
  { key: "rhythm", label: "時間リズム" },
  { key: "clarity", label: "輪郭明瞭度" },
  { key: "framing", label: "余白構図" },
  { key: "continuity", label: "連続性" },
];

/** グラフの使用色パレットバー＋GUI リカラースタジオ＋試射切替＋ライブ品質スコア＆自動修正。 */
function PaletteBar({
  swatches,
  score,
}: {
  swatches: readonly PaletteSwatch[];
  score: VisualScoreResult | null;
}): ReactNode {
  const { ui } = useEditor();
  const { playtest, seamCheck, tileCheck, reviewPins } = useUi();
  const doc = useDoc();
  const { model, editable, edit, transport } = useSession();
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  const [selectedTheme, setSelectedTheme] = useState<string>("fire");
  const recolorLayer = useLayer();
  const styleLayer = useLayer();
  const aiReviewLayer = useLayer();
  const scoreLayer = useLayer();
  const [evolveOpen, setEvolveOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);

  const hasColorParams = useMemo(() => model.params.some((p) => p.type === "color"), [model.params]);
  const hasMutableParams = useMemo(() => (model.json ? collectMutableParams(model.json).length > 0 : false), [model.json]);
  const quickFixes = useMemo(
    () => (editable && score && score.warnings.length > 0 ? proposeQuickFixes(doc.text, registryFor(doc.text), score.warnings) : []),
    [editable, score, doc.text],
  );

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

  const applyTheme = (asVariant: boolean): void => {
    const palette = RECOLOR_THEMES[selectedTheme];
    if (!palette) return;
    const label = RECOLOR_THEME_LABELS[selectedTheme] ?? selectedTheme;
    if (asVariant) {
      if (edit(recolorGraphOp(palette, `バリアント「${selectedTheme}」を作成（${label}）`, selectedTheme)) === null) {
        ui.set({ activeVariant: selectedTheme });
        recolorLayer.setOpen(false);
      }
    } else {
      if (edit(recolorGraphOp(palette, `テーマ「${label}」へリカラー`)) === null) {
        recolorLayer.setOpen(false);
      }
    }
  };

  return (
    <div className="fx-palette-bar" data-testid="palette-bar" role="region" aria-label="パレット・リカラー・品質スコア">
      {swatches.length > 0 && (
        <>
          <span className="fx-palette-bar__title">パレット</span>
          <div className="fx-palette-bar__list">
            {swatches.map((swatch) => (
              <span key={swatch.hex} className="fx-palette-chip-wrap">
                <button
                  type="button"
                  className="fx-palette-chip"
                  data-testid={`palette-chip-${swatch.hex.slice(1)}`}
                  title={`${swatch.label}（${swatch.hex}）— クリックで参照元へ移動＆コピー`}
                  onClick={() => onPick(swatch)}
                >
                  <span className="fx-palette-chip__dot" style={{ backgroundColor: swatch.hex }} aria-hidden="true" />
                  <span className="fx-mono">{copiedHex === swatch.hex ? "コピー済" : swatch.hex}</span>
                </button>
                {editable && (
                  <label className="fx-palette-chip__pick" title={`${swatch.hex} をグラフ全体で一括差し替え`}>
                    <input
                      type="color"
                      value={swatch.hex.slice(0, 7)}
                      data-testid={`palette-replace-${swatch.hex.slice(1)}`}
                      aria-label={`${swatch.hex} を一括差し替え`}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (next && next.toLowerCase() !== swatch.hex.slice(0, 7).toLowerCase()) {
                          edit(replaceHexOp(swatch.hex, next));
                        }
                      }}
                    />
                  </label>
                )}
              </span>
            ))}
          </div>
        </>
      )}
      <span className="fx-grow" />
      <div className="fx-studio-actions">
        <button
          type="button"
          className={`fx-tl__pill${playtest ? " fx-tl__pill--active" : ""}`}
          data-testid="playtest-toggle"
          aria-pressed={playtest}
          title="クリック・ドラッグでインゲーム風に連続試し撃ち（ファイルは変えません）"
          onClick={() => ui.set({ playtest: !playtest, ...(playtest ? {} : { variantMatrix: false, seamCheck: false, tileCheck: false, probe: false, normalLight: false, gizmos: false, reviewPinMode: false }) })}
        >
          試射
        </button>
        <button
          type="button"
          className={`fx-tl__pill${seamCheck ? " fx-tl__pill--active" : ""}`}
          data-testid="seam-check-toggle"
          aria-pressed={seamCheck}
          title="ループ継ぎ目確認：最終フレーム・先頭フレーム・差分ヒートマップを並列表示（UI 専用）"
          onClick={() => ui.set({ seamCheck: !seamCheck, ...(seamCheck ? {} : { tileCheck: false, playtest: false, variantMatrix: false, probe: false, normalLight: false, gizmos: false, reviewPinMode: false }) })}
        >
          継ぎ目
        </button>
        <button
          type="button"
          className={`fx-tl__pill${tileCheck ? " fx-tl__pill--active" : ""}`}
          data-testid="tile-check-toggle"
          aria-pressed={tileCheck}
          title="3×3 タイリング敷き詰め表示で空間の継ぎ目を確認（UI 専用）"
          onClick={() => ui.set({ tileCheck: !tileCheck, ...(tileCheck ? {} : { seamCheck: false, playtest: false, variantMatrix: false, probe: false, normalLight: false, gizmos: false, reviewPinMode: false }) })}
        >
          タイル
        </button>
        {editable && (
          <button
            type="button"
            className={`fx-tl__pill${evolveOpen ? " fx-tl__pill--active" : ""}`}
            data-testid="evolve-toggle"
            disabled={!hasMutableParams}
            title={hasMutableParams ? "params を自動変異させた 6 候補を採点・比較（探索中はファイル未変更）" : "自動変異できる数値・色 params がありません"}
            onClick={() => setEvolveOpen(true)}
          >
            エボルブ
          </button>
        )}
        {evolveOpen && <EvolveModal onClose={() => setEvolveOpen(false)} />}
        {editable && (
          <span ref={recolorLayer.setAnchor}>
            <button
              type="button"
              className={`fx-tl__pill${recolorLayer.open ? " fx-tl__pill--active" : ""}`}
              data-testid="recolor-toggle"
              aria-haspopup="dialog"
              aria-expanded={recolorLayer.open}
              title="10 属性テーマへ明度順を保ったまま一括リカラー"
              onClick={() => recolorLayer.setOpen(!recolorLayer.open)}
            >
              リカラー
            </button>
          </span>
        )}
        {recolorLayer.open && (
          <Layer anchor={recolorLayer.anchor} align="end" onClose={() => recolorLayer.setOpen(false)}>
            <div className="fx-pop fx-recolor-pop" role="dialog" aria-label="ワンクリック・リカラー" data-testid="recolor-popover">
              <h3 className="fx-pop__title">カラーテーマ転写（リカラー）</h3>
              <div className="fx-recolor-grid">
                {Object.entries(RECOLOR_THEMES).map(([key, cols]) => (
                  <button
                    key={key}
                    type="button"
                    className={`fx-recolor-theme${selectedTheme === key ? " fx-recolor-theme--active" : ""}`}
                    data-testid={`recolor-theme-${key}`}
                    onClick={() => setSelectedTheme(key)}
                  >
                    <span className="fx-recolor-theme__swatches" aria-hidden="true">
                      {cols.map((c) => (
                        <span key={c} style={{ backgroundColor: c }} />
                      ))}
                    </span>
                    <span className="fx-recolor-theme__name">{RECOLOR_THEME_LABELS[key] ?? key}</span>
                  </button>
                ))}
              </div>
              <div className="fx-recolor-actions">
                <Button variant="primary" size="sm" data-testid="recolor-apply" onClick={() => applyTheme(false)}>
                  グラフに適用
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="recolor-save-variant"
                  disabled={!hasColorParams}
                  title={hasColorParams ? `variants.${selectedTheme} として保存` : "color 型の params があるグラフでバリアント保存できます"}
                  onClick={() => applyTheme(true)}
                >
                  バリアント保存
                </Button>
              </div>
            </div>
          </Layer>
        )}
        {editable && (
          <span ref={styleLayer.setAnchor}>
            <button
              type="button"
              className={`fx-tl__pill${styleLayer.open ? " fx-tl__pill--active" : ""}`}
              data-testid="style-mutate-toggle"
              aria-haspopup="dialog"
              aria-expanded={styleLayer.open}
              title="画風チェンジャー：ドット絵・アニメ・油彩・ホロ・インク調へワンクリック変換"
              onClick={() => styleLayer.setOpen(!styleLayer.open)}
            >
              画風
            </button>
          </span>
        )}
        {styleLayer.open && (
          <Layer anchor={styleLayer.anchor} align="end" onClose={() => styleLayer.setOpen(false)}>
            <StyleMutatePopover onClose={() => styleLayer.setOpen(false)} />
          </Layer>
        )}
        {editable && transport.presetText && (
          <button
            type="button"
            className={`fx-tl__pill${composeOpen ? " fx-tl__pill--active" : ""}`}
            data-testid="compose-toggle"
            title="プリセットや別エフェクトをレイヤー合成（1 Undo）"
            onClick={() => setComposeOpen(true)}
          >
            合成
          </button>
        )}
        {composeOpen && <ComposeModal onClose={() => setComposeOpen(false)} />}
        <span ref={aiReviewLayer.setAnchor}>
          <button
            type="button"
            className={`fx-tl__pill${aiReviewLayer.open || reviewPins.length > 0 ? " fx-tl__pill--active" : ""}`}
            data-testid="ai-review-toggle"
            aria-haspopup="dialog"
            aria-expanded={aiReviewLayer.open}
            title="現在のフレーム・座標ピン・params・スコア・リントを構造化して AI 修正指示をコピー"
            onClick={() => aiReviewLayer.setOpen(!aiReviewLayer.open)}
          >
            {reviewPins.length > 0 ? `AI指示 (${reviewPins.length})` : "AI指示"}
          </button>
        </span>
        {aiReviewLayer.open && (
          <Layer anchor={aiReviewLayer.anchor} align="end" onClose={() => aiReviewLayer.setOpen(false)}>
            <AiReviewPopover score={score} onClose={() => aiReviewLayer.setOpen(false)} />
          </Layer>
        )}
        {score && (
          <span ref={scoreLayer.setAnchor}>
            <button
              type="button"
              className={`fx-score-badge fx-score-badge--${score.grade.toLowerCase()}`}
              data-testid="score-badge"
              aria-haspopup="dialog"
              aria-expanded={scoreLayer.open}
              title={`ビジュアル品質スコア ${score.score} 点（ランク ${score.grade}）— クリックで内訳と改善提案を表示`}
              onClick={() => scoreLayer.setOpen(!scoreLayer.open)}
            >
              <span className="fx-tabular">{score.score}</span>
              <span className="fx-score-badge__grade">{score.grade}</span>
            </button>
          </span>
        )}
        {scoreLayer.open && score && (
          <Layer anchor={scoreLayer.anchor} align="end" onClose={() => scoreLayer.setOpen(false)}>
            <div className="fx-pop fx-score-pop" role="dialog" aria-label="ビジュアル品質スコア内訳" data-testid="score-popover">
              <div className="fx-score-pop__head">
                <h3 className="fx-pop__title">品質スコア</h3>
                <span className={`fx-score-badge fx-score-badge--${score.grade.toLowerCase()}`}>
                  {score.score} 点 / ランク {score.grade}
                </span>
              </div>
              <div className="fx-score-bars">
                {SCORE_AXIS_LABELS.map(({ key, label }) => {
                  const val = score.breakdown[key];
                  return (
                    <div key={key} className="fx-score-row">
                      <span className="fx-score-row__label">{label}</span>
                      <div className="fx-score-row__track">
                        <div className="fx-score-row__fill" style={{ width: `${val}%` }} />
                      </div>
                      <span className="fx-score-row__val fx-tabular">{val}</span>
                    </div>
                  );
                })}
              </div>
              {score.suggestions.length > 0 ? (
                <ul className="fx-score-tips">
                  {score.suggestions.map((tip, idx) => (
                    <li key={idx}>{tip}</li>
                  ))}
                </ul>
              ) : (
                <p className="fx-caption">明暗・リズム・輪郭・余白・連続性すべて良好です。</p>
              )}
              {quickFixes.length > 0 && (
                <div className="fx-score-fix">
                  <p className="fx-score-fix__title">ワンクリック自動修正（{quickFixes.length} 件）</p>
                  <ul className="fx-score-tips">
                    {quickFixes.map((f, idx) => (
                      <li key={idx}>{f.summary}</li>
                    ))}
                  </ul>
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid="score-autofix-btn"
                    onClick={() => {
                      if (edit(autoFixOp(score.warnings)) === null) scoreLayer.setOpen(false);
                    }}
                  >
                    警告を自動修正
                  </Button>
                </div>
              )}
            </div>
          </Layer>
        )}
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

/** ループ継ぎ目比較ビュー：最終フレーム｜先頭フレーム｜差分ヒートマップを並列表示（UI 専用・Wave 17）。 */
function SeamCheckView({ background, visionFilter }: { background: Background; visionFilter: string | undefined }): ReactNode {
  const { engine } = useEditor();
  const { layerView } = useUi();
  const previewVersion = usePreviewVersion();
  const info = engine.info;

  const seam = useMemo(() => {
    void previewVersion;
    if (!info || info.frames < 1) return null;
    const count = info.frames;
    const grab = (idx: number): ImageData | null => {
      const f = engine.frame(idx);
      const b = info.hasBack ? engine.backFrame(idx) : null;
      return captureFrameImage(f, b, info.hasBack, layerView);
    };
    const first = grab(0);
    const last = grab(count - 1);
    if (!first || !last) return null;

    const meanDiff = (a: ImageData, b: ImageData): number => {
      const da = a.data;
      const db = b.data;
      let acc = 0;
      const pixels = Math.max(1, a.width * a.height);
      for (let i = 0; i < da.length; i += 4) {
        const aa = da[i + 3]! / 255;
        const ba = db[i + 3]! / 255;
        acc +=
          Math.abs(da[i]! * aa - db[i]! * ba) +
          Math.abs(da[i + 1]! * aa - db[i + 1]! * ba) +
          Math.abs(da[i + 2]! * aa - db[i + 2]! * ba) +
          Math.abs(da[i + 3]! - db[i + 3]!);
      }
      return acc / (pixels * 4);
    };

    const diffData = new Uint8ClampedArray(first.width * first.height * 4);
    for (let i = 0; i < diffData.length; i += 4) {
      const aa = last.data[i + 3]! / 255;
      const ba = first.data[i + 3]! / 255;
      const d =
        (Math.abs(last.data[i]! * aa - first.data[i]! * ba) +
          Math.abs(last.data[i + 1]! * aa - first.data[i + 1]! * ba) +
          Math.abs(last.data[i + 2]! * aa - first.data[i + 2]! * ba) +
          Math.abs(last.data[i + 3]! - first.data[i + 3]!)) /
        4;
      const v = Math.min(1, (d / 255) * 4.5);
      if (v <= 0.01) {
        diffData[i + 3] = 0;
      } else if (v < 0.5) {
        const t = v * 2;
        diffData[i] = Math.round(40 + 215 * t);
        diffData[i + 1] = Math.round(220 + 20 * t);
        diffData[i + 2] = Math.round(255 * (1 - t));
        diffData[i + 3] = Math.round(140 + 115 * v);
      } else {
        const t = (v - 0.5) * 2;
        diffData[i] = 255;
        diffData[i + 1] = Math.round(240 * (1 - t));
        diffData[i + 2] = Math.round(190 * t);
        diffData[i + 3] = 255;
      }
    }
    const heatmap = new ImageData(diffData, first.width, first.height);
    const seamDiff = meanDiff(last, first);

    const stepDiffs: number[] = [];
    const limit = Math.min(count - 1, 24);
    let prev = first;
    for (let i = 1; i <= limit; i++) {
      const cur = i === count - 1 ? last : grab(i);
      if (cur) {
        stepDiffs.push(meanDiff(prev, cur));
        prev = cur;
      }
    }
    stepDiffs.sort((x, y) => x - y);
    const medianStep = stepDiffs.length > 0 ? stepDiffs[Math.floor(stepDiffs.length / 2)]! : 0;
    const ratio = medianStep > 0.25 ? seamDiff / medianStep : seamDiff > 2 ? 9 : 1;
    const smooth = !info.loop ? seamDiff < 1.5 : ratio <= 2.2;

    return { first, last, heatmap, seamDiff, medianStep, smooth, frames: count, loop: info.loop };
  }, [engine, info, layerView, previewVersion]);

  if (!seam) return null;
  return (
    <div className="fx-seam" data-testid="seam-check-view" role="region" aria-label="ループ継ぎ目チェック">
      <div className="fx-seam__head" data-testid="seam-stats">
        <span className={`fx-seam__badge${seam.smooth ? " fx-seam__badge--ok" : " fx-seam__badge--warn"}`}>
          {seam.smooth ? "継ぎ目 滑らか" : "継ぎ目 ジャンプあり"}
        </span>
        <span className="fx-mono">最終→先頭: {seam.seamDiff.toFixed(2)}</span>
        <span className="fx-mono">隣接中央値: {seam.medianStep.toFixed(2)}</span>
        <span className="fx-caption">{seam.loop ? "loop: true" : "loop: false（単発）"}</span>
      </div>
      <div className="fx-seam__grid">
        <div className="fx-seam__card" data-background={background}>
          <div className="fx-seam__stage" style={visionFilter ? { filter: visionFilter } : undefined}>
            <ImageCanvas image={seam.last} className="fx-seam__canvas" label={`最終フレーム ${seam.frames}`} />
          </div>
          <span className="fx-seam__label fx-mono">最終 (f{seam.frames})</span>
        </div>
        <div className="fx-seam__card" data-background={background}>
          <div className="fx-seam__stage" style={visionFilter ? { filter: visionFilter } : undefined}>
            <ImageCanvas image={seam.first} className="fx-seam__canvas" label="先頭フレーム 1" />
          </div>
          <span className="fx-seam__label fx-mono">先頭 (f1)</span>
        </div>
        <div className="fx-seam__card" data-background="dark">
          <div className="fx-seam__stage">
            <ImageCanvas image={seam.heatmap} className="fx-seam__canvas" label="最終と先頭の差分ヒートマップ" />
          </div>
          <span className="fx-seam__label fx-mono">差分ヒートマップ (×4.5)</span>
        </div>
      </div>
    </div>
  );
}

/** 3×3 タイリング確認ビュー（空間シームレス検証・UI 専用・Wave 17）。 */
function TileCheckView({
  image,
  background,
  visionFilter,
}: {
  image: ImageData | null;
  background: Background;
  visionFilter: string | undefined;
}): ReactNode {
  const [showGrid, setShowGrid] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    const w = image.width;
    const h = image.height;
    canvas.width = w * 3;
    canvas.height = h * 3;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const tile = document.createElement("canvas");
    tile.width = w;
    tile.height = h;
    tile.getContext("2d")?.putImageData(image, 0, 0);
    for (let ry = 0; ry < 3; ry++) {
      for (let rx = 0; rx < 3; rx++) {
        ctx.drawImage(tile, rx * w, ry * h);
      }
    }
    if (showGrid) {
      ctx.strokeStyle = "rgba(86, 204, 242, 0.45)";
      ctx.lineWidth = Math.max(1, Math.round(Math.min(w, h) / 128));
      ctx.setLineDash([4, 3]);
      for (let i = 1; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(i * w + 0.5, 0);
        ctx.lineTo(i * w + 0.5, h * 3);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i * h + 0.5);
        ctx.lineTo(w * 3, i * h + 0.5);
        ctx.stroke();
      }
    }
  }, [image, showGrid]);

  return (
    <div className="fx-tile" data-testid="tile-check-view" role="region" aria-label="3×3 タイリング確認">
      <div className="fx-tile__bar">
        <span className="fx-caption">3×3 タイル敷き詰め（上下左右のシームレス確認）</span>
        <button
          type="button"
          className={`fx-tl__pill${showGrid ? " fx-tl__pill--active" : ""}`}
          data-testid="tile-grid-toggle"
          aria-pressed={showGrid}
          onClick={() => setShowGrid((v) => !v)}
        >
          境界線
        </button>
      </div>
      <div className="fx-tile__stage" data-background={background}>
        <canvas ref={canvasRef} className="fx-tile__canvas" style={visionFilter ? { filter: visionFilter } : undefined} />
      </div>
    </div>
  );
}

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
    playtest,
    showHitbox,
    seamCheck,
    tileCheck,
    selection,
    timeline,
    playing,
    sfxPreset,
    audioClip,
    screenShake,
    hitstop,
    simDebugLayer,
    simDebugNodeId,
    reviewPinMode,
    reviewPins,
  } = useUi();
  const { model, transport } = useSession();
  const simNodes = useMemo(() => collectSimDebugNodes(model.compiled), [model.compiled]);
  const activeSimNode = useMemo(
    () => (simDebugNodeId ? simNodes.find((n) => n.id === simDebugNodeId) : null) ?? simNodes[0] ?? null,
    [simNodes, simDebugNodeId],
  );
  const paletteSwatches = useMemo(() => extractGraphPalette(model), [model]);
  const visionFilter = visionFilterCss(visionMode);
  const visionMeta = VISION_MODES.find((m) => m.value === visionMode) ?? VISION_MODES[0]!;
  const previewVersion = usePreviewVersion();
  const info = engine.info;
  const visualScore = useMemo<VisualScoreResult | null>(() => {
    void previewVersion;
    if (!info || info.frames <= 0) return null;
    const count = Math.min(info.frames, 32);
    const frameBytes: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const f = engine.frame(i);
      const b = info.hasBack ? engine.backFrame(i) : null;
      const combined = captureFrameImage(f, b, info.hasBack, "all");
      if (!combined) return null;
      frameBytes.push(new Uint8Array(combined.data.buffer, combined.data.byteOffset, combined.data.byteLength));
    }
    return evaluateVisualScore(frameBytes, info.width, info.height, info.loop);
  }, [engine, info, previewVersion]);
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
  const [engineExportOpen, setEngineExportOpen] = useState(false);
  const [shaderExportOpen, setShaderExportOpen] = useState(false);
  const [shakePx, setShakePx] = useState<readonly [number, number]>([0, 0]);
  const [audioError, setAudioError] = useState<string | null>(null);
  const zoomMenu = useLayer();
  const exportMenu = useLayer();
  const visionMenu = useLayer();
  const feelMenu = useLayer();
  // 粒の補助線（SPEC 14.4）。出力につながる、補助線を出せるノードの全部。
  const guides = useGuideView(null);
  // 補助線の読み方と通知は、プレビューのすぐ下に出す。そのため、プレビューの表示領域が低くなるので、
  // 画面に合わせる拡大率は、通知の高さを足した高さで決める（通知が出ても、絵の大きさは変えない）。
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

  // ヒットストップ判定用のイベントフレーム集合を UiStore へ同期（UI 専用）。
  useEffect(() => {
    ui.setEventFrames(model.events.map((e) => e.frame));
  }, [model.events, ui]);

  // 手触りプレイテスト：再生中にイベントフレーム（なければ f0）を通過した瞬間に SE と画面揺れを発火する（UI 専用）。
  useEffect(() => {
    if (!playing) {
      setShakePx([0, 0]);
      return;
    }
    const triggerFrames = model.events.length > 0 ? model.events.map((e) => e.frame) : [0];
    if (!triggerFrames.includes(frame)) return;
    if (audioClip) playAudioBuffer(audioClip.buffer);
    else if (sfxPreset !== "off") playProceduralSfx(sfxPreset);
    if (!screenShake) return;
    let raf = 0;
    const start = performance.now();
    const duration = 180;
    const stepShake = (): void => {
      const elapsed = performance.now() - start;
      if (elapsed >= duration) {
        setShakePx([0, 0]);
        return;
      }
      const rem = 1 - elapsed / duration;
      const amp = 6 * rem;
      setShakePx([Math.round(Math.sin(elapsed * 0.09) * amp), Math.round(Math.cos(elapsed * 0.13) * amp)]);
      raf = requestAnimationFrame(stepShake);
    };
    raf = requestAnimationFrame(stepShake);
    return () => {
      cancelAnimationFrame(raf);
      setShakePx([0, 0]);
    };
  }, [playing, frame, model.events, audioClip, sfxPreset, screenShake]);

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
  const currentHitbox = useMemo<FrameHitbox | null>(() => {
    if (!showHitbox || !info) return null;
    const combined = captureFrameImage(image, backImage, info.hasBack, layerView);
    if (!combined) return null;
    return extractFrameHitbox(combined.data, info.width, info.height, info.anchor, frame, 0.2);
  }, [showHitbox, info, image, backImage, layerView, frame]);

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
    return [u, v];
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
        <Button
          variant={showHitbox ? "secondary" : "ghost"}
          size="sm"
          className={showHitbox ? "fx-ref-active" : undefined}
          aria-label="当たり判定枠"
          aria-pressed={showHitbox}
          data-testid="hitbox-toggle"
          title="可視アルファ領域のタイト当たり判定矩形と重心を表示（UI 専用）"
          onClick={() => ui.set({ showHitbox: !showHitbox })}
        >
          判定枠
        </Button>
        {simNodes.length > 0 && (
          <Button
            variant={simDebugLayer !== "off" ? "secondary" : "ghost"}
            size="sm"
            className={simDebugLayer !== "off" ? "fx-ref-active" : undefined}
            aria-label="シミュレーション可視化"
            aria-pressed={simDebugLayer !== "off"}
            data-testid="sim-debug-toggle"
            title="sim.fluid / sim.wave / sim.reaction の速度場・波高・ソース・障害物マスクを半透明表示（UI 専用）"
            onClick={() =>
              ui.set({
                simDebugLayer: simDebugLayer === "off" ? "all" : "off",
                ...(simDebugLayer === "off" ? { playtest: false, seamCheck: false, tileCheck: false, variantMatrix: false } : {}),
              })
            }
          >
            Sim可視化
          </Button>
        )}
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
          onClick={() => ui.set({ probe: !probe, ...(probe ? {} : { normalLight: false, gizmos: false, reviewPinMode: false }) })}
        >
          スポイト
        </Button>
        <Button
          variant={normalLight ? "secondary" : "ghost"}
          size="sm"
          className={normalLight ? "fx-ref-active" : undefined}
          aria-label="2D ライト試照"
          aria-pressed={normalLight}
          onClick={() => ui.set({ normalLight: !normalLight, ...(normalLight ? {} : { probe: false, gizmos: false, reviewPinMode: false }) })}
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
          onClick={() => ui.set({ gizmos: !gizmos, ...(gizmos ? {} : { probe: false, normalLight: false, reviewPinMode: false }) })}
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
            onClick={() => ui.set({ variantMatrix: !variantMatrix, ...(variantMatrix ? {} : { playtest: false, seamCheck: false, tileCheck: false, reviewPinMode: false }) })}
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
              <span className="fx-menu__rule" />
              <button
                type="button"
                className="fx-menu__item"
                role="menuitem"
                data-testid="export-shader-open"
                onClick={() => {
                  exportMenu.setOpen(false);
                  setShaderExportOpen(true);
                }}
              >
                シェーダ書き出し…
              </button>
              {transport.exportEngine && (
                <button
                  type="button"
                  className="fx-menu__item"
                  role="menuitem"
                  data-testid="export-engine-open"
                  onClick={() => {
                    exportMenu.setOpen(false);
                    setEngineExportOpen(true);
                  }}
                >
                  ゲームエンジン書き出し…
                </button>
              )}
            </div>
          </Layer>
        )}
        {engineExportOpen && <EngineExportModal onClose={() => setEngineExportOpen(false)} />}
        {shaderExportOpen && <ShaderExportModal onClose={() => setShaderExportOpen(false)} />}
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
        {playtest && info ? (
          <PlaytestStage visionFilter={visionFilter} />
        ) : seamCheck && info ? (
          <SeamCheckView background={background} visionFilter={visionFilter} />
        ) : tileCheck && info ? (
          <TileCheckView image={captureFrameImage(image, backImage, info.hasBack, layerView)} background={background} visionFilter={visionFilter} />
        ) : variantMatrix && model.variants.length > 0 ? (
          <VariantMatrixView
            frame={frame}
            background={background}
            visionFilter={visionFilter}
            onPickVariant={(name) => ui.set({ activeVariant: name, variantMatrix: false })}
          />
        ) : info ? (
          <div
            ref={frameRef}
            className={`fx-view__frame${probe || normalLight || reviewPinMode ? " fx-view__frame--probe" : ""}`}
            data-testid="preview-frame"
            data-pin-mode={reviewPinMode ? "true" : undefined}
            style={{
              width: width * scale,
              height: height * scale,
              ...(visionFilter ? { filter: visionFilter } : {}),
              ...(shakePx[0] !== 0 || shakePx[1] !== 0 ? { transform: `translate(${shakePx[0]}px, ${shakePx[1]}px)` } : {}),
            }}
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
              reviewPinMode
                ? (event) => {
                    const uv = uvFromEvent(event);
                    if (!uv) return;
                    const id = `pin-${Date.now().toString(36)}-${reviewPins.length + 1}`;
                    ui.set({
                      reviewPins: [...reviewPins, { id, frame, uv, comment: "" }],
                    });
                  }
                : probe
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
            {simDebugLayer !== "off" && activeSimNode && !playtest && !seamCheck && !tileCheck && !variantMatrix && (
              <SimDebugOverlay
                node={activeSimNode}
                frame={frame}
                layer={simDebugLayer}
                displayWidth={width * scale}
                displayHeight={height * scale}
              />
            )}
            <GizmoOverlay width={width * scale} height={height * scale} selectedNodeId={selection.length === 1 ? selection[0]! : null} includeAnchor />
            <ReviewPinsOverlay
              pins={reviewPins}
              currentFrame={frame}
              maxFrame={Math.max(0, frames - 1)}
              interactive={!reviewPinMode && !probe && !normalLight && !gizmos}
              onSelectPin={(pin) => {
                if (pin.frame >= 0 && pin.frame < frames) ui.setFrame(pin.frame);
              }}
            />
            {showHitbox && currentHitbox && (
              <svg
                className="fx-hitbox-overlay"
                data-testid="hitbox-overlay"
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {!currentHitbox.empty && (
                  <>
                    <rect
                      x={currentHitbox.x}
                      y={currentHitbox.y}
                      width={currentHitbox.w}
                      height={currentHitbox.h}
                      className="fx-hitbox-rect"
                    />
                    <line x1={currentHitbox.cx - 3} y1={currentHitbox.cy} x2={currentHitbox.cx + 3} y2={currentHitbox.cy} className="fx-hitbox-cross" />
                    <line x1={currentHitbox.cx} y1={currentHitbox.cy - 3} x2={currentHitbox.cx} y2={currentHitbox.cy + 3} className="fx-hitbox-cross" />
                  </>
                )}
              </svg>
            )}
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
      <PaletteBar swatches={paletteSwatches} score={visualScore} />
      {simDebugLayer !== "off" && activeSimNode && !playtest && !seamCheck && !tileCheck && !variantMatrix && (
        <div className="fx-probe-bar fx-sim-debug-bar" data-testid="sim-debug-bar" role="region" aria-label="シミュレーション可視化設定">
          <span className="fx-probe-val">Sim可視化</span>
          {simNodes.length > 1 ? (
            <select
              className="fx-inline-select fx-mono"
              aria-label="可視化する sim ノード"
              data-testid="sim-debug-node-select"
              value={activeSimNode.id}
              onChange={(e) => ui.set({ simDebugNodeId: e.target.value })}
            >
              {simNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.id} ({n.type})
                </option>
              ))}
            </select>
          ) : (
            <span className="fx-probe-meta fx-mono">
              {activeSimNode.id} ({activeSimNode.type})
            </span>
          )}
          <div className="fx-segment" role="group" aria-label="シミュレーション可視化レイヤー">
            {SIM_DEBUG_LAYERS.map((item) => (
              <button
                key={item.value}
                type="button"
                data-testid={`sim-debug-layer-${item.value}`}
                aria-pressed={simDebugLayer === item.value}
                onClick={() => ui.set({ simDebugLayer: item.value })}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="fx-sim-debug-legend" data-testid="sim-debug-legend">
            <span className="fx-sim-dot fx-sim-dot--field" />
            {activeSimNode.type === "sim.fluid" ? "速度場" : activeSimNode.type === "sim.wave" ? "波高場" : "濃度場"}
            <span className="fx-sim-dot fx-sim-dot--source" />
            ソース
            <span className="fx-sim-dot fx-sim-dot--obs" />
            {activeSimNode.type === "sim.reaction" ? "マスク" : "障害物"}
            {!(activeSimNode.type === "sim.reaction" ? activeSimNode.inputs.mask : activeSimNode.inputs.obstacle) && "（未接続）"}
          </span>
          <span className="fx-grow" />
          <Button variant="ghost" size="sm" data-testid="sim-debug-close" onClick={() => ui.set({ simDebugLayer: "off" })}>
            閉じる
          </Button>
        </div>
      )}
      {reviewPinMode && (
        <div className="fx-probe-bar fx-pin-bar" data-testid="review-pin-bar" role="region" aria-label="AI レビュー座標ピン留めモード">
          <span className="fx-probe-val">AIピン留め</span>
          <span className="fx-probe-meta">
            プレビューをクリックして座標ピンを追加できます（現在 {reviewPins.length} 件・.fx.json 非書き込み）
          </span>
          <span className="fx-grow" />
          <Button variant="secondary" size="sm" data-testid="review-pin-done" onClick={() => ui.set({ reviewPinMode: false })}>
            ピン留め終了
          </Button>
        </div>
      )}
      {showHitbox && currentHitbox && (
        <div className="fx-probe-bar fx-hitbox-bar" data-testid="hitbox-readout" role="region" aria-label="当たり判定枠情報">
          <span className="fx-probe-val">判定枠</span>
          {currentHitbox.empty ? (
            <span className="fx-probe-meta">空フレーム（可視画素なし）</span>
          ) : (
            <span className="fx-probe-meta fx-mono">
              {currentHitbox.w}×{currentHitbox.h}px · 位置 ({currentHitbox.x}, {currentHitbox.y}) · 基準相対 ({currentHitbox.relX}, {currentHitbox.relY}) · 重心 ({currentHitbox.relCx}, {currentHitbox.relCy})
            </span>
          )}
        </div>
      )}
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
          <span ref={feelMenu.setAnchor}>
            <Button
              variant={sfxPreset !== "off" || audioClip !== null || screenShake || hitstop ? "secondary" : "ghost"}
              size="sm"
              className={sfxPreset !== "off" || audioClip !== null || screenShake || hitstop ? "fx-ref-active" : undefined}
              data-testid="feel-toggle"
              aria-haspopup="dialog"
              aria-expanded={feelMenu.open}
              title="SE・画面揺れ・ヒットストップ連動の手触り確認（UI 専用・ファイル非変更）"
              onClick={() => feelMenu.setOpen(!feelMenu.open)}
            >
              手触り
            </Button>
          </span>
          {feelMenu.open && (
            <Layer anchor={feelMenu.anchor} align="start" onClose={() => feelMenu.setOpen(false)}>
              <div className="fx-pop fx-feel-pop" role="dialog" aria-label="手触りプレイテスト設定" data-testid="feel-popover">
                <h3 className="fx-pop__title">手触り確認（SE・揺れ・ヒットストップ）</h3>
                <p className="fx-caption">再生中や試射時のイベント／発火タイミングに連動します（.fx.json には書きません）。</p>
                <div className="fx-feel__row">
                  <select
                    className="fx-inline-select"
                    data-testid="feel-sfx-select"
                    aria-label="プロシージャル SE"
                    value={sfxPreset}
                    onChange={(e) => {
                      const next = e.target.value as SfxPreset;
                      ui.set({ sfxPreset: next });
                      if (next !== "off") playProceduralSfx(next);
                    }}
                  >
                    {SFX_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="feel-sfx-test"
                    disabled={sfxPreset === "off" && audioClip === null}
                    onClick={() => {
                      if (audioClip) playAudioBuffer(audioClip.buffer);
                      else playProceduralSfx(sfxPreset);
                    }}
                  >
                    試聴
                  </Button>
                </div>
                <div className="fx-feel__wav">
                  <label className="fx-feel__file-btn">
                    <span>WAV / 音声を読込</span>
                    <input
                      type="file"
                      accept="audio/*"
                      data-testid="feel-wav-input"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        setAudioError(null);
                        void decodeAudioFile(file).then(
                          (clip) => {
                            ui.set({ audioClip: clip, timeline: true });
                            playAudioBuffer(clip.buffer);
                          },
                          (err: unknown) => setAudioError(err instanceof Error ? err.message : String(err)),
                        );
                      }}
                    />
                  </label>
                  {audioClip && (
                    <span className="fx-feel__clip fx-mono">
                      {audioClip.name}
                      <button
                        type="button"
                        className="fx-probe-pin"
                        data-testid="feel-wav-clear"
                        onClick={() => ui.set({ audioClip: null })}
                      >
                        ×
                      </button>
                    </span>
                  )}
                </div>
                {audioError && <p className="fx-caption fx-text-danger">{audioError}</p>}
                <div className="fx-feel__switches">
                  <Switch
                    label="画面揺れ（イベント／発火時）"
                    checked={screenShake}
                    onChange={(checked) => ui.set({ screenShake: checked })}
                  />
                  <Switch
                    label="ヒットストップ（イベントで 2.5× 溜め）"
                    checked={hitstop}
                    onChange={(checked) => ui.set({ hitstop: checked })}
                  />
                </div>
              </div>
            </Layer>
          )}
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
  if (param.type === "gradient" && Array.isArray(value)) {
    const { stops } = readGradient(value);
    const colors = stops.map((s) => (typeof s.color === "string" ? s.color : "")).filter(Boolean);
    if (colors.length >= 2) return `${colors[0]} → ${colors[colors.length - 1]} (${colors.length}色)`;
    return `${stops.length}色`;
  }
  if (typeof value === "number") return formatNumber(value, param.type === "int" ? 0 : 2);
  if (typeof value === "boolean") return value ? "オン" : "オフ";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function ParamRow({ param, used }: { param: ParamView; used: readonly string[] }): ReactNode {
  const { ui } = useEditor();
  const { focusParam } = useUi();
  const { model, editable, edit, preview } = useSession();
  const label = param.label ?? param.name;
  const menu = useLayer();
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const id = useId();

  // 「グラフ」画面で、つないである調整値を押して移ってきた。その調整値を見える位置へ出す。
  useEffect(() => {
    if (focusParam !== param.name) return;
    row.current?.scrollIntoView({ block: "center" });
    row.current?.querySelector<HTMLElement>("input, button[role=switch]")?.focus();
    ui.set({ focusParam: null });
  }, [focusParam, param.name, ui]);

  const set = (value: JsonValue): void => void edit(paramValueOp(param.name, label, value));
  let scrub: ScrubConfig | undefined;
  if ((param.type === "number" || param.type === "int") && typeof param.value === "number") {
    const integer = param.type === "int";
    const minVal = Math.min(param.min ?? Math.min(0, param.value), param.value);
    const maxVal = Math.max(param.max ?? Math.max(1, param.value * 2), param.value);
    scrub = {
      value: param.value,
      step: sliderStep(minVal, maxVal, integer),
      min: param.min,
      max: param.max,
      integer,
      disabled: !editable,
      onPreview: (next) => preview(next === null ? null : paramValueOp(param.name, label, next)),
      onCommit: (next) => void edit(paramValueOp(param.name, label, next, false)),
    };
  }
  const initial: ParamDraft = {
    ...EMPTY_DRAFT,
    name: param.name,
    label: param.label ?? "",
    type: param.type,
    value: typeof param.value === "number" || typeof param.value === "string" ? String(param.value) : EMPTY_DRAFT.value,
    min: param.min === undefined ? "" : String(param.min),
    max: param.max === undefined ? "" : String(param.max),
    options: param.options ? param.options.join(", ") : EMPTY_DRAFT.options,
    gradient: param.type === "gradient" ? JSON.stringify(param.value) : EMPTY_DRAFT.gradient,
  };

  return (
    <div className="fx-field" ref={row} data-param={param.name}>
      <FieldHead label={label} name={`$${param.name}`} htmlFor={id} scrub={scrub}>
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
                {isReferenced(model.json, param.name) && <span className="fx-menu__note">使用箇所は、今の値（{paramValueText(param)}）に置き換わります。</span>}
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
  if (param.type === "enum" && typeof value === "string") {
    const opts = param.options && param.options.length > 0 ? param.options : [value];
    const options = opts.includes(value) ? opts : [value, ...opts];
    return (
      <Select
        id={id}
        size="sm"
        aria-label={label}
        options={options}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  if (param.type === "gradient" && Array.isArray(value)) {
    const { paired, stops } = readGradient(value);
    const cssStops = stops
      .map((s, idx) => {
        const pos = typeof s.pos === "number" ? s.pos : stops.length <= 1 ? 0 : idx / (stops.length - 1);
        const col = typeof s.color === "string" ? cssColor(s.color) ?? "#ffffff" : "#ffffff";
        return `${col} ${(pos * 100).toFixed(1)}%`;
      })
      .join(", ");
    const setStopColor = (idx: number, nextColor: string): void => {
      if (paired) {
        const pairs = toPairs(stops);
        onChange(pairs.map((p, i) => (i === idx ? [p[0]!, nextColor] : p)));
      } else {
        onChange(stops.map((s, i) => (i === idx ? nextColor : s.color)));
      }
    };
    const addStop = (): void => {
      const last = stops[stops.length - 1];
      const lastColor = typeof last?.color === "string" ? last.color : "#ffffff";
      if (paired) {
        const pairs = toPairs(stops);
        onChange([...pairs.slice(0, -1), [0.5, lastColor], pairs[pairs.length - 1]!]);
      } else {
        onChange([...stops.map((s) => s.color), lastColor]);
      }
    };
    const removeStopAt = (idx: number): void => {
      if (stops.length <= 2) return;
      if (paired) {
        const pairs = toPairs(stops);
        onChange(pairs.filter((_, i) => i !== idx));
      } else {
        onChange(stops.filter((_, i) => i !== idx).map((s) => s.color));
      }
    };
    return (
      <div className="fx-grad-param" data-testid={`param-gradient-${param.name}`}>
        <div className="fx-grad-param__bar fx-checker">
          <span style={{ background: `linear-gradient(90deg, ${cssStops})` }} />
        </div>
        <div className="fx-grad-param__stops">
          {stops.map((s, idx) => {
            const hex = typeof s.color === "string" ? s.color : "#ffffff";
            return (
              <div key={idx} className="fx-row">
                <ColorSwatch color={hex} label={`${label} ${idx + 1}番目の色`} small disabled={disabled} onChange={(c) => setStopColor(idx, c)} />
                <CommitField
                  fieldClassName="fx-w104"
                  aria-label={`${label} ${idx + 1}番目のコード`}
                  value={hex}
                  disabled={disabled}
                  spellCheck={false}
                  onCommit={(text) => {
                    if (!parseColor(text.trim())) return false;
                    setStopColor(idx, text.trim());
                    return true;
                  }}
                />
                {stops.length > 2 && (
                  <Button variant="ghost" size="sm" iconStart="x" aria-label={`${idx + 1}番目の色を削除`} disabled={disabled} onClick={() => removeStopAt(idx)} />
                )}
              </div>
            );
          })}
          <Button variant="ghost" size="sm" iconStart="plus" disabled={disabled} onClick={addStop}>
            色を追加
          </Button>
        </div>
      </div>
    );
  }
  return <p className="fx-caption">この値は、ここでは変更できません。ファイルを確認してください。</p>;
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
