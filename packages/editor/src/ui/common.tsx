// 2 つの画面で使う部品。浮いている面、確定してから書き込む入力欄、絵を写す canvas、再生のボタン。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, TextField, type TextFieldProps } from "../aizome/components";
import { useEditor, usePreviewVersion, useUi } from "./state";

// ---- 浮いている面（メニュー、入力の小窓） ----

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
    // 中身が入れ替わって大きさが変わったら（メニューから入力の小窓へ、など）、置き直す。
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

/** ImageData を、そのままの大きさの canvas に写す。表示の大きさは CSS で決める。 */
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

/** あるフレームの絵。グラフが変わると、描き直す。 */
export function useFrameImage(frame: number): ImageData | null {
  const { engine } = useEditor();
  const version = usePreviewVersion();
  // version は、同じフレームでも描き直すために依存に入れている。
  return useMemo(() => engine.frame(frame), [engine, frame, version]);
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

/** 「7 / 16」。 */
export function frameCount(frame: number, frames: number): string {
  return `${Math.min(frame + 1, frames)} / ${frames}`;
}

/**
 * 欄の見出し。項目の名前、ファイルでのキー、右端の操作（値の種類のメニューなど）。
 * 名前とキーは、ひとまとまりで折り返す（名前が長くても、キーに押されて細い柱にならない）。右端の操作は、1 行目に置いたまま。
 */
export function FieldHead({ label, name, htmlFor, doc, children }: { label: string; name: string; htmlFor?: string; doc?: string; children?: ReactNode }): ReactNode {
  return (
    <div className="fx-field__head" title={doc}>
      <span className="fx-field__name">
        {htmlFor ? (
          <label className="fx-field__label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="fx-field__label">{label}</span>
        )}
        <span className="fx-field__key">{name}</span>
      </span>
      {children}
    </div>
  );
}

/** 折りたたんである中身。見出しのボタンを押すと、開く（キーの一覧、色の一覧）。 */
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
