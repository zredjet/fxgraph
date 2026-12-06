// キャラ重ね確認と 2 層プレビュー切り替え（Wave 5）。
// 参照キャラは確認専用。グラフファイルにも、書き出すスプライトシートにも入らない（設計の柱 1）。

import { useEffect, useRef, type ChangeEvent, type ReactNode } from "react";
import { Button } from "../aizome/components";
import { Layer, useLayer } from "./common";
import { useEditor, useUi, type LayerView } from "./state";

const LAYER_VIEWS: { value: LayerView; label: string }[] = [
  { value: "all", label: "全体" },
  { value: "front", label: "手前" },
  { value: "back", label: "奥" },
];

/** 2 層出力（output.*.back あり）のときにだけ出す、全体／手前／奥の切り替え。 */
export function LayerSwitch({ hasBack }: { hasBack: boolean }): ReactNode {
  const { ui } = useEditor();
  const { layerView } = useUi();
  if (!hasBack) return null;
  return (
    <div className="fx-segment" role="group" aria-label="表示する層">
      {LAYER_VIEWS.map((item) => (
        <button key={item.value} type="button" aria-pressed={layerView === item.value} onClick={() => ui.set({ layerView: item.value })}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** プレビューに重ねる参照キャラ（なし／シルエット／任意の画像）を選ぶメニュー。 */
export function RefToggle(): ReactNode {
  const { ui } = useEditor();
  const { refMode, refCustom } = useUi();
  const menu = useLayer();
  const fileInput = useRef<HTMLInputElement>(null);

  const onFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : null;
      if (!url) return;
      const img = new Image();
      img.onload = () => {
        ui.set({ refCustom: { name: file.name, url, width: img.naturalWidth, height: img.naturalHeight }, refMode: "custom" });
      };
      img.src = url;
    };
    reader.readAsDataURL(file);
  };

  return (
    <>
      <span ref={menu.setAnchor}>
        <Button
          variant={refMode !== "off" ? "secondary" : "ghost"}
          size="sm"
          className={refMode !== "off" ? "fx-ref-active" : undefined}
          iconEnd="chevron-down"
          aria-label="キャラ重ね"
          aria-haspopup="menu"
          aria-expanded={menu.open}
          onClick={() => menu.setOpen(!menu.open)}
        >
          キャラ
        </Button>
      </span>
      <input ref={fileInput} type="file" accept="image/png,image/webp,image/gif" hidden onChange={onFile} />
      {menu.open && (
        <Layer anchor={menu.anchor} align="end" onClose={() => menu.setOpen(false)}>
          <div className="fx-menu" role="menu" aria-label="キャラ重ね">
            <button
              type="button"
              className="fx-menu__item"
              role="menuitemradio"
              aria-checked={refMode === "off"}
              onClick={() => {
                ui.set({ refMode: "off" });
                menu.setOpen(false);
              }}
            >
              なし
            </button>
            <button
              type="button"
              className="fx-menu__item"
              role="menuitemradio"
              aria-checked={refMode === "silhouette"}
              onClick={() => {
                ui.set({ refMode: "silhouette" });
                menu.setOpen(false);
              }}
            >
              シルエット
            </button>
            {refCustom && (
              <button
                type="button"
                className="fx-menu__item"
                role="menuitemradio"
                aria-checked={refMode === "custom"}
                onClick={() => {
                  ui.set({ refMode: "custom" });
                  menu.setOpen(false);
                }}
              >
                {refCustom.name}
              </button>
            )}
            <span className="fx-menu__rule" />
            <button
              type="button"
              className="fx-menu__item"
              role="menuitem"
              onClick={() => {
                menu.setOpen(false);
                fileInput.current?.click();
              }}
            >
              画像を選ぶ…
            </button>
          </div>
        </Layer>
      )}
    </>
  );
}

/**
 * プレビューの枠内に重ねる参照キャラ（canvas ではなく SVG / img なので、プレビューの絵の取得に影響しない）。
 * 2 層出力のときは、奥の層（back）と手前の層（in）の間に挟む。
 */
export function RefOverlay({ canvasWidth, canvasHeight }: { canvasWidth: number; canvasHeight: number }): ReactNode {
  const { refMode, refCustom, frame } = useUi();

  // アニメーション参照（複数コマ）の場合は全コマを事前プリロードして再生中のちらつきを防ぐ。
  useEffect(() => {
    if (!refCustom?.frameUrls || refCustom.frameUrls.length <= 1) return;
    for (const url of refCustom.frameUrls) {
      const preload = new Image();
      preload.src = url;
    }
  }, [refCustom]);

  if (refMode === "off") return null;

  if (refMode === "custom" && refCustom) {
    const scale = refCustom.width <= canvasWidth && refCustom.height <= canvasHeight ? 1 : Math.min(canvasWidth / refCustom.width, canvasHeight / refCustom.height);
    const widthPct = ((refCustom.width * scale) / canvasWidth) * 100;
    const heightPct = ((refCustom.height * scale) / canvasHeight) * 100;
    const urls = refCustom.frameUrls;
    const activeUrl = urls && urls.length > 0 ? urls[frame % urls.length]! : refCustom.url;
    return (
      <div className="fx-ref" data-ref="custom" data-ref-frames={urls ? urls.length : 1} aria-hidden="true">
        <img className="fx-ref__img" src={activeUrl} alt="" style={{ width: `${widthPct}%`, height: `${heightPct}%` }} />
      </div>
    );
  }

  // CLI の buildSilhouette と同じ比率の人型シルエット（足元 y = 0.775 付近に基準線）。
  const short = Math.min(canvasWidth, canvasHeight);
  const cx = canvasWidth * 0.5;
  const cy = canvasHeight * 0.5;
  const strokeW = Math.max(1.2, short * 0.018);
  const s = (v: number): number => v * short;

  return (
    <svg className="fx-ref" data-ref="silhouette" viewBox={`0 0 ${canvasWidth} ${canvasHeight}`} aria-hidden="true">
      <line x1={cx - s(0.18)} y1={cy + s(0.275)} x2={cx + s(0.18)} y2={cy + s(0.275)} stroke="rgba(140, 152, 176, 0.55)" strokeWidth={Math.max(1, short * 0.01)} />
      <g fill="rgba(98, 110, 134, 0.9)" stroke="rgba(28, 34, 48, 0.9)" strokeWidth={strokeW} strokeLinecap="round" strokeLinejoin="round">
        {/* 腕と脚 */}
        <line x1={cx - s(0.086)} y1={cy - s(0.085)} x2={cx - s(0.112)} y2={cy + s(0.06)} strokeWidth={s(0.05) + strokeW} stroke="rgba(28, 34, 48, 0.9)" />
        <line x1={cx + s(0.086)} y1={cy - s(0.085)} x2={cx + s(0.112)} y2={cy + s(0.06)} strokeWidth={s(0.05) + strokeW} stroke="rgba(28, 34, 48, 0.9)" />
        <line x1={cx - s(0.036)} y1={cy + s(0.045)} x2={cx - s(0.052)} y2={cy + s(0.245)} strokeWidth={s(0.058) + strokeW} stroke="rgba(28, 34, 48, 0.9)" />
        <line x1={cx + s(0.036)} y1={cy + s(0.045)} x2={cx + s(0.052)} y2={cy + s(0.245)} strokeWidth={s(0.058) + strokeW} stroke="rgba(28, 34, 48, 0.9)" />
        {/* 胴体・肩・頭（縁取り） */}
        <rect x={cx - s(0.08)} y={cy - s(0.125)} width={s(0.16)} height={s(0.205)} rx={s(0.055)} />
        <circle cx={cx} cy={cy - s(0.195)} r={s(0.072)} />
      </g>
      <g fill="rgba(104, 116, 140, 0.92)" strokeLinecap="round">
        {/* 内側の塗り（縁取りの重なりを消して一体に見せる） */}
        <line x1={cx - s(0.086)} y1={cy - s(0.085)} x2={cx - s(0.112)} y2={cy + s(0.06)} stroke="rgba(104, 116, 140, 0.92)" strokeWidth={s(0.046)} />
        <line x1={cx + s(0.086)} y1={cy - s(0.085)} x2={cx + s(0.112)} y2={cy + s(0.06)} stroke="rgba(104, 116, 140, 0.92)" strokeWidth={s(0.046)} />
        <line x1={cx - s(0.036)} y1={cy + s(0.045)} x2={cx - s(0.052)} y2={cy + s(0.245)} stroke="rgba(104, 116, 140, 0.92)" strokeWidth={s(0.054)} />
        <line x1={cx + s(0.036)} y1={cy + s(0.045)} x2={cx + s(0.052)} y2={cy + s(0.245)} stroke="rgba(104, 116, 140, 0.92)" strokeWidth={s(0.054)} />
        <rect x={cx - s(0.076)} y={cy - s(0.121)} width={s(0.152)} height={s(0.197)} rx={s(0.05)} />
        <circle cx={cx} cy={cy - s(0.195)} r={s(0.068)} />
      </g>
    </svg>
  );
}
