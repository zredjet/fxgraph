// 2 つの画面で使う部品。浮いている面、確定してから書き込む入力欄、絵を描きコピーする canvas、再生のボタン。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Badge, Button, Icon, TextField, type TextFieldProps } from "../aizome/components";
import { useEditor, usePreviewVersion, useUi, type PlaybackSpeed } from "./state";

// ---- 浮いている面（メニュー、入力のポップオーバー） ----

export interface LayerProps {
  /** この要素の下に出す。 */
  anchor?: HTMLElement | null;
  /** 画面上のこの位置に出す（ノードのメニュー）。 */
  point?: { x: number; y: number };
  /** anchor のどちらの端にそろえるか。 */
  align?: "start" | "end";
  onClose: () => void;
  children: ReactNode;
}

/** メニューなどを、ほかの部品の上に出す。外側を押すか、Esc で閉じる。 */
export function Layer({ anchor, point, align = "start", onClose, children }: LayerProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const layer = ref.current;
    if (!layer) return;
    const place = (): void => {
      const margin = 8;
      const { offsetWidth: width, offsetHeight: height } = layer;
      let left: number;
      let top: number;
      if (anchor) {
        const rect = anchor.getBoundingClientRect();
        left = align === "end" ? rect.right - width : rect.left;
        top = rect.bottom + 4;
        // 下に入らなければ、上に出す。
        if (top + height > window.innerHeight - margin && rect.top - 4 - height >= margin) top = rect.top - 4 - height;
      } else {
        left = point?.x ?? 0;
        top = point?.y ?? 0;
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
      top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
      setPosition({ left, top });
    };
    place();
    // 内容が入れ替わって大きさが変わったら（メニューから入力のポップオーバーへ、など）、置き直す。
    const observer = new ResizeObserver(place);
    observer.observe(layer);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, point?.x, point?.y, align]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (ref.current?.contains(target) || anchor?.contains(target)) return;
      close.current();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
        anchor?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor]);

  // 開いたら、中の最初の操作要素にフォーカスを移す（キーボードで続けて操作できるように）。
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, select, button")?.focus();
  }, []);

  return createPortal(
    <div ref={ref} className="fx-layer" style={position ? position : { left: 0, top: 0, visibility: "hidden" }}>
      {children}
    </div>,
    document.body,
  );
}

/** ボタンと、その下に開く面。 */
export function useLayer(): { anchor: HTMLElement | null; setAnchor: (element: HTMLElement | null) => void; open: boolean; setOpen: (open: boolean) => void } {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  return { anchor, setAnchor, open, setOpen };
}

// ---- 入力欄 ----

export interface CommitFieldProps extends Omit<TextFieldProps, "value" | "onChange" | "defaultValue"> {
  value: string;
  /** 確定したとき（フォーカスが外れた、Enter を押した）。false を返すと、元の値に戻す。 */
  onCommit: (text: string) => boolean | void;
}

/** 入力している間はファイルに書かず、確定したときに 1 回だけ書く入力欄。Esc で元に戻す。 */
export function CommitField({ value, onCommit, ...rest }: CommitFieldProps): ReactNode {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = (): void => {
    if (draft === value) return;
    if (onCommit(draft) === false) setDraft(value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter") commit();
    else if (event.key === "Escape") setDraft(value);
  };
  return <TextField size="sm" {...rest} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={onKeyDown} />;
}

// ---- 絵 ----

/** ImageData を、そのままの大きさの canvas に描きコピーする。表示の大きさは CSS で決める。 */
export function ImageCanvas({ image, className, style, label }: { image: ImageData | null | undefined; className?: string; style?: CSSProperties; label?: string }): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || !image) return;
    if (canvas.width !== image.width) canvas.width = image.width;
    if (canvas.height !== image.height) canvas.height = image.height;
    canvas.getContext("2d")?.putImageData(image, 0, 0);
  }, [image]);
  return <canvas ref={ref} width={1} height={1} className={className} style={style} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })} />;
}

/** あるフレームの絵（手前の層）。グラフが変わると、描き直す。 */
export function useFrameImage(frame: number): ImageData | null {
  const { engine } = useEditor();
  const version = usePreviewVersion();
  // version は、同じフレームでも描き直すために依存に入れている。
  return useMemo(() => engine.frame(frame), [engine, frame, version]);
}

/** あるフレームの奥の層（output.*.back）。2 層出力でなければ null。 */
export function useBackFrameImage(frame: number): ImageData | null {
  const { engine } = useEditor();
  const version = usePreviewVersion();
  return useMemo(() => engine.backFrame(frame), [engine, frame, version]);
}

/** 指定した 1 ノードの出力（ソロプレビュー用）。 */
export function useNodeFrameImage(nodeId: string | null, frame: number): ImageData | null {
  const { engine } = useEditor();
  const version = usePreviewVersion();
  return useMemo(() => (nodeId !== null ? engine.nodeFrame(nodeId, frame) : null), [engine, nodeId, frame, version]);
}

/** 描画統計・警告の更新を受け取る。 */
export function useRenderStatsVersion(): number {
  const { engine } = useEditor();
  return useSyncExternalStore(engine.subscribeStats, engine.getStatsVersion);
}

/** 前のフレーム、再生と停止、次のフレーム。 */
export function TransportButtons(): ReactNode {
  const { ui } = useEditor();
  const { playing } = useUi();
  return (
    <>
      <Button variant="ghost" size="sm" iconStart="frame-prev" aria-label="前のフレーム" onClick={() => ui.step(-1)} />
      <Button variant="ghost" size="sm" iconStart={playing ? "pause" : "play"} aria-label={playing ? "停止" : "再生"} onClick={() => ui.setPlaying(!playing)} />
      <Button variant="ghost" size="sm" iconStart="frame-next" aria-label="次のフレーム" onClick={() => ui.step(1)} />
    </>
  );
}

const SPEEDS: readonly PlaybackSpeed[] = [0.25, 0.5, 1];

/** 再生速度の切り替え（0.25×、0.5×、1×）。 */
export function SpeedButton(): ReactNode {
  const { ui } = useEditor();
  const { speed } = useUi();
  const menu = useLayer();
  return (
    <>
      <span ref={menu.setAnchor}>
        <Button
          variant="ghost"
          size="sm"
          className="fx-speed-btn"
          data-testid="speed"
          aria-label="再生速度"
          aria-haspopup="menu"
          aria-expanded={menu.open}
          onClick={() => menu.setOpen(!menu.open)}
        >
          {speed}×
        </Button>
      </span>
      {menu.open && (
        <Layer anchor={menu.anchor} align="start" onClose={() => menu.setOpen(false)}>
          <div className="fx-menu" role="menu" aria-label="再生速度">
            {SPEEDS.map((value) => (
              <button
                key={value}
                type="button"
                className="fx-menu__item"
                role="menuitemradio"
                aria-checked={speed === value}
                onClick={() => {
                  ui.setSpeed(value);
                  menu.setOpen(false);
                }}
              >
                {value}×{value === 1 ? "（等倍）" : "（スロー）"}
              </button>
            ))}
          </div>
        </Layer>
      )}
    </>
  );
}

/** 1 フレームの画像を単色で薄く着色した ImageData を作る（オニオンスキン用）。 */
function tintImage(image: ImageData | null, rgb: readonly [number, number, number], opacity: number): ImageData | null {
  if (!image) return null;
  const out = new Uint8ClampedArray(image.data.length);
  const src = image.data;
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3]!;
    if (a === 0) continue;
    out[i] = Math.round(src[i]! * 0.25 + rgb[0] * 0.75);
    out[i + 1] = Math.round(src[i + 1]! * 0.25 + rgb[1] * 0.75);
    out[i + 2] = Math.round(src[i + 2]! * 0.25 + rgb[2] * 0.75);
    out[i + 3] = Math.round(a * opacity);
  }
  return new ImageData(out, image.width, image.height);
}

/**
 * オニオンスキン。前フレーム（シアン）と次フレーム（マゼンタ）を薄く重ねる。
 * ループ素材では先頭と末尾がつながるので、継ぎ目のズレもその場で確認できる。
 */
export function OnionSkinOverlay({ frame, frames, loop }: { frame: number; frames: number; loop: boolean }): ReactNode {
  const { onionSkin } = useUi();
  const prevIndex = frame > 0 ? frame - 1 : loop && frames > 1 ? frames - 1 : -1;
  const nextIndex = frame + 1 < frames ? frame + 1 : loop && frames > 1 ? 0 : -1;
  const prevRaw = useFrameImage(onionSkin && prevIndex >= 0 ? prevIndex : -1);
  const nextRaw = useFrameImage(onionSkin && nextIndex >= 0 ? nextIndex : -1);
  const prev = useMemo(() => tintImage(prevRaw, [72, 204, 255], 0.42), [prevRaw]);
  const next = useMemo(() => tintImage(nextRaw, [255, 118, 186], 0.36), [nextRaw]);
  if (!onionSkin || frames <= 1) return null;
  return (
    <>
      {prev && <ImageCanvas image={prev} className="fx-onion fx-onion--prev" />}
      {next && <ImageCanvas image={next} className="fx-onion fx-onion--next" />}
    </>
  );
}

/** 基準点（canvas.anchor）が中央 [0.5, 0.5] 以外のときに重ねる十字マーカー。ファイルにも成果物にも入らない。 */
export function AnchorOverlay({ anchor }: { anchor: readonly [number, number] }): ReactNode {
  if (anchor[0] === 0.5 && anchor[1] === 0.5) return null;
  const left = `${anchor[0] * 100}%`;
  const top = `${anchor[1] * 100}%`;
  return (
    <div className="fx-anchor" data-anchor="true" style={{ left, top }} aria-hidden="true">
      <svg viewBox="-10 -10 20 20" width={20} height={20}>
        <line x1={-8} y1={0} x2={8} y2={0} className="fx-anchor__outline" />
        <line x1={0} y1={-8} x2={0} y2={8} className="fx-anchor__outline" />
        <line x1={-7} y1={0} x2={7} y2={0} className="fx-anchor__line" />
        <line x1={0} y1={-7} x2={0} y2={7} className="fx-anchor__line" />
        <circle cx={0} cy={0} r={2} className="fx-anchor__dot" />
      </svg>
    </div>
  );
}

/** 描画結果のリアルタイム警告（W_CLIPPED / W_BLOWN_OUT / W_ENDS_VISIBLE / W_LOOP_SEAM / W_EMPTY）。 */
export function RenderWarningsButton(): ReactNode {
  const { ui, engine } = useEditor();
  useRenderStatsVersion();
  const warnings = engine.warnings();
  const layer = useLayer();
  if (warnings.length === 0) return null;
  return (
    <>
      <span ref={layer.setAnchor}>
        <button
          type="button"
          className="fx-warn-btn"
          data-testid="render-warnings"
          aria-haspopup="dialog"
          aria-expanded={layer.open}
          onClick={() => layer.setOpen(!layer.open)}
        >
          <Icon name="alert-triangle" size={14} />
          <span>描画警告 {warnings.length} 件</span>
        </button>
      </span>
      {layer.open && (
        <Layer anchor={layer.anchor} align="end" onClose={() => layer.setOpen(false)}>
          <div className="fx-problems" role="dialog" aria-label="描画警告">
            <div className="fx-problems__head">
              <span>描画警告</span>
              <span className="fx-caption">{warnings.length} 件</span>
            </div>
            <div className="fx-problems__list">
              {warnings.map((warning, index) => (
                <div key={index} className="fx-problem">
                  <div className="fx-problem__code">
                    <Badge>警告</Badge>
                    <span>{warning.code}</span>
                  </div>
                  <p>{warning.message}</p>
                  {warning.hint && <p className="fx-problem__hint">修正方法: {warning.hint}</p>}
                  {warning.frames && warning.frames.length > 0 && (
                    <div className="fx-problem__frames">
                      {warning.frames.slice(0, 6).map((frameIndex) => (
                        <Button
                          key={frameIndex}
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            ui.setPlaying(false);
                            ui.setFrame(frameIndex);
                            layer.setOpen(false);
                          }}
                        >
                          フレーム {frameIndex + 1}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </Layer>
      )}
    </>
  );
}

/** 「7 / 16」。 */
export function frameCount(frame: number, frames: number): string {
  return `${Math.min(frame + 1, frames)} / ${frames}`;
}

/** 数値ラベルの左右ドラッグ・スクラブ設定（Shift で微調整、ドラッグ中はプレビュー、離すと 1 Undo 確定・Wave 15）。 */
export interface ScrubConfig {
  value: number;
  step: number;
  min?: number;
  max?: number;
  integer?: boolean;
  disabled?: boolean;
  onPreview: (next: number | null) => void;
  onCommit: (next: number) => void;
}

/**
 * 欄の見出し。項目の名前、ファイルでのキー、右端の操作（値の種類のメニューなど）。
 * 名前とキーは、ひとまとまりで折り返す（名前が長くても、キーに押されて細い柱にならない）。右端の操作は、1 行目に置いたまま。
 */
export function FieldHead({
  label,
  name,
  htmlFor,
  doc,
  scrub,
  children,
}: {
  label: string;
  name: string;
  htmlFor?: string;
  doc?: string;
  scrub?: ScrubConfig;
  children?: ReactNode;
}): ReactNode {
  const scrubRef = useRef(scrub);
  scrubRef.current = scrub;
  const [scrubbing, setScrubbing] = useState(false);

  const canScrub = Boolean(scrub && !scrub.disabled);
  const handleScrubDown = (event: React.PointerEvent<HTMLElement>): void => {
    const cfg = scrubRef.current;
    if (!cfg || cfg.disabled || event.button !== 0) return;
    const startX = event.clientX;
    const startVal = cfg.value;
    let moved = false;
    let lastVal = startVal;
    const clampVal = (v: number): number => {
      let next = v;
      if (cfg.min !== undefined) next = Math.max(cfg.min, next);
      if (cfg.max !== undefined) next = Math.min(cfg.max, next);
      return cfg.integer ? Math.round(next) : Math.round(next * 10000) / 10000;
    };
    const onMove = (e: PointerEvent): void => {
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) {
        moved = true;
        setScrubbing(true);
      }
      const mult = e.shiftKey ? 0.1 : 1;
      const next = clampVal(startVal + (dx / 4) * cfg.step * mult);
      if (next !== lastVal) {
        lastVal = next;
        scrubRef.current?.onPreview(next);
      }
    };
    const cleanup = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setScrubbing(false);
    };
    const onUp = (): void => {
      cleanup();
      if (moved && lastVal !== startVal) {
        scrubRef.current?.onCommit(lastVal);
      } else if (moved) {
        scrubRef.current?.onPreview(null);
      }
    };
    const onCancel = (): void => {
      cleanup();
      if (moved) scrubRef.current?.onPreview(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const labelClass = `fx-field__label${canScrub ? " fx-field__label--scrub" : ""}${scrubbing ? " fx-field__label--scrubbing" : ""}`;
  const labelTitle = canScrub ? `${doc ? `${doc}\n` : ""}左右ドラッグで数値スクラブ（Shift で微調整）` : doc;
  const scrubProps = canScrub
    ? {
        "data-testid": `scrub-${name.replace(/^\$/, "")}`,
        onPointerDown: handleScrubDown,
      }
    : {};

  return (
    <div className="fx-field__head" title={labelTitle}>
      <span className="fx-field__name">
        {htmlFor ? (
          <label className={labelClass} htmlFor={htmlFor} {...scrubProps}>
            {label}
          </label>
        ) : (
          <span className={labelClass} {...scrubProps}>
            {label}
          </span>
        )}
        <span className="fx-field__key">{name}</span>
      </span>
      {children}
    </div>
  );
}

/** 折りたたんである内容。見出しのボタンを押すと、開く（キーの一覧、色の一覧）。 */
export function Disclosure({ label, children }: { label: string; children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="fx-row">
        <Button variant="ghost" size="sm" iconEnd="chevron-down" className={open ? "fx-disclosure fx-disclosure--open" : "fx-disclosure"} aria-expanded={open} onClick={() => setOpen(!open)}>
          {label}
        </Button>
      </div>
      {open && children}
    </>
  );
}
