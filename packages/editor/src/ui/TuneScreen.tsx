// 「調整」画面（SPEC 14.1。キャンバスの「C 画面を切り替える（調整）」）。
// 大きいプレビューとフレームの並び。右の列に、調整値（params）とキャンバスの設定。

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { parseColor, type JsonObject, type JsonValue } from "@fxgraph/core";
import { Button, Icon, Switch } from "../aizome/components";
import type { ParamView } from "../model/graph";
import { addParamOp, canvasOp, descriptionOp, editParamOp, paramValueOp, removeParamOp } from "../model/ops";
import { cssColor, decimalsOf, formatNumber, parseNumber, round4, sliderStep } from "../model/values";
import { CommitField, FieldHead, ImageCanvas, Layer, TransportButtons, frameCount, useFrameImage, useLayer } from "./common";
import { GuideNotes, GuideOverlay, GuideToggle, useGuideView } from "./Guides";
import { EMPTY_DRAFT, ParamForm, type ParamDraft } from "./ParamForm";
import { useEditor, usePreviewVersion, useSession, useUi, type Background } from "./state";

const BACKGROUNDS: { value: Background; label: string }[] = [
  { value: "dark", label: "暗" },
  { value: "light", label: "明" },
  { value: "checker", label: "市松" },
];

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

function PreviewStage(): ReactNode {
  const { ui, engine } = useEditor();
  const { background, zoom, frame } = useUi();
  const { model } = useSession();
  usePreviewVersion();
  const info = engine.info;
  const image = useFrameImage(frame);
  const view = useRef<HTMLDivElement>(null);
  const [viewSize, setViewSize] = useState<[number, number]>([0, 0]);
  const zoomMenu = useLayer();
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

  const width = info?.width ?? 1;
  const height = info?.height ?? 1;
  const frames = info?.frames ?? 1;
  const scale = zoom ?? (viewSize[0] > 0 ? fitZoom(width, height, viewSize[0], viewSize[1] + notesHeight) : 1);
  const showNotes = guides.on && guides.sets.length > 0;
  const stale = info !== null && model.compiled === null;

  return (
    <section className="fx-stage" aria-label="プレビュー">
      <div className="fx-head">
        <h2>プレビュー</h2>
        <span className="fx-grow" />
        <GuideToggle view={guides} />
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
      <div ref={view} className="fx-view" data-background={background}>
        {info && (
          <div className="fx-view__frame" style={{ width: width * scale, height: height * scale }}>
            <ImageCanvas image={image} className="fx-view__canvas" label={`${model.description || "プレビュー"}の ${frame + 1} フレーム目`} />
            <GuideOverlay view={guides} width={width * scale} height={height * scale} />
          </div>
        )}
      </div>
      {showNotes && (
        <div ref={setNotes} className="fx-guide-notes">
          <GuideNotes view={guides} />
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
        </div>
        <span className="fx-transport__count" data-testid="frame-count">
          {frameCount(frame, frames)}
        </span>
      </div>
      <Filmstrip frames={frames} />
    </section>
  );
}

/** フレームの並び。押すと、そのフレームへ移る。 */
function Filmstrip({ frames }: { frames: number }): ReactNode {
  const { ui, engine } = useEditor();
  const { frame, background } = useUi();
  const version = usePreviewVersion();
  const [images, setImages] = useState<(ImageData | null)[]>([]);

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
      while (next < frames && performance.now() - started < 8) {
        drawn.push([next, engine.frame(next)]);
        next++;
      }
      setImages((current) => {
        const result = current.slice(0, frames);
        for (const [index, image] of drawn) result[index] = image;
        return result;
      });
      if (next < frames) handle = requestAnimationFrame(work);
    };
    handle = requestAnimationFrame(work);
    return () => {
      cancelled = true;
      cancelAnimationFrame(handle);
    };
  }, [engine, frames, version]);

  return (
    <div className="fx-film" role="group" aria-label="フレーム">
      {Array.from({ length: frames }, (_, index) => (
        <button
          key={index}
          type="button"
          className="fx-frame"
          data-background={background}
          aria-label={`フレーム ${index + 1}`}
          aria-current={index === frame ? "true" : undefined}
          onClick={() => {
            ui.setPlaying(false);
            ui.setFrame(index);
          }}
        >
          <ImageCanvas image={images[index]} />
        </button>
      ))}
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
  const { model, editable, edit } = useSession();
  const add = useLayer();
  const used = model.params.map((param) => param.name);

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
