// Wave 18 GUI ツール群：
// - StyleMutatePopover（画風チェンジャー：pixel / anime / painterly / holo / ink）
// - ComposeModal（GUI レイヤー合成：プリセットまたは同フォルダ別ファイル）
// - EngineExportModal（ゲームエンジン向けフル書き出し：Godot / Unity / TexturePacker / Aseprite + flow + runtime）
// - AiReviewPopover（GUI → AI 構造化レビュー指示コピー。UI 専用、.fx.json 非変更）

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  lintGraphText,
  registry,
  type EditorPresetSummary,
  type EngineExportRequest,
  type EngineExportResponse,
  type RenderWarning,
  type VisualScoreResult,
} from "@fxgraph/core";
import { STYLE_PRESETS, STYLE_PRESET_NAMES, type ComposeOptions, type StylePresetName } from "@fxgraph/core/edit";
import { Button } from "../aizome/components";
import { composeGraphOp, mutateStyleOp } from "../model/ops";
import type { GraphModel } from "../model/graph";
import { useDoc, useEditor, usePreviewVersion, useSession, useUi } from "./state";
import { inspectContributingNodesAtUv, type AiReviewPinBrief, type ContributingNodeInfo, type PinInspectStatus } from "./Wave22Tools";

/** 画風チェンジャーポップオーバー（1 クリック適用・1 Undo）。 */
export function StyleMutatePopover({ onClose }: { onClose: () => void }): ReactNode {
  const { editable, edit } = useSession();
  const [error, setError] = useState<string | null>(null);

  const apply = (style: StylePresetName): void => {
    setError(null);
    const err = edit(mutateStyleOp(style));
    if (err !== null) {
      setError(err);
      return;
    }
    onClose();
  };

  return (
    <div className="fx-pop fx-style-pop" role="dialog" aria-label="画風チェンジャー" data-testid="style-mutate-popover">
      <h3 className="fx-pop__title">画風チェンジャー（mutate-style）</h3>
      <p className="fx-caption">出力直前に検証済みのポストプロセス段を組み込みます（Ctrl+Z で 1 回で戻せます）。</p>
      <div className="fx-style-list">
        {STYLE_PRESET_NAMES.map((style) => {
          const def = STYLE_PRESETS[style];
          return (
            <button
              key={style}
              type="button"
              className="fx-style-item"
              data-testid={`style-apply-${style}`}
              disabled={!editable}
              onClick={() => apply(style)}
            >
              <span className="fx-style-item__head">
                <strong>{def.label}</strong>
                <span className="fx-mono fx-style-item__id">{style}</span>
              </span>
              <span className="fx-style-item__desc">{def.description}</span>
            </button>
          );
        })}
      </div>
      {error && <p className="fx-caption fx-text-danger">{error}</p>}
    </div>
  );
}

const COMPOSE_MODES: readonly { value: NonNullable<ComposeOptions["mode"]>; label: string }[] = [
  { value: "screen", label: "スクリーン (screen)" },
  { value: "add", label: "加算 (add)" },
  { value: "normal", label: "通常 (normal)" },
  { value: "overlay", label: "オーバーレイ (overlay)" },
  { value: "lighten", label: "比較（明）(lighten)" },
  { value: "multiply", label: "乗算 (multiply)" },
];

/** 現在のグラフと別プリセット／同フォルダ別ファイルをレイヤー合成するモーダル（1 Undo）。 */
export function ComposeModal({ onClose }: { onClose: () => void }): ReactNode {
  const doc = useDoc();
  const { editable, edit, transport } = useSession();
  const [sourceKind, setSourceKind] = useState<"preset" | "file">("preset");
  const [presets, setPresets] = useState<EditorPresetSummary[] | null>(null);
  const [selectedPreset, setSelectedPreset] = useState("");
  const siblingFiles = useMemo(() => doc.files.filter((f) => f !== doc.name), [doc.files, doc.name]);
  const [selectedFile, setSelectedFile] = useState(() => siblingFiles[0] ?? "");
  const [mode, setMode] = useState<NonNullable<ComposeOptions["mode"]>>("screen");
  const [delay, setDelay] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => {
    if (!transport.presets) {
      setPresets([]);
      return;
    }
    let cancelled = false;
    transport.presets().then(
      (res) => {
        if (cancelled) return;
        setPresets(res.presets);
        if (res.presets.length > 0) {
          const first = res.presets[0]!;
          setSelectedPreset(`${first.kind}:${first.name}`);
        }
      },
      () => {
        if (!cancelled) setPresets([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [transport]);

  const submit = async (): Promise<void> => {
    if (!editable || !transport.presetText) {
      setError("この環境ではレイヤー合成の読み込みに対応していません。");
      return;
    }
    const query = sourceKind === "preset" ? { name: selectedPreset } : { file: selectedFile };
    if ((sourceKind === "preset" && !selectedPreset) || (sourceKind === "file" && !selectedFile)) {
      setError("合成する相手を選んでください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const fetched = await transport.presetText(query);
      const err = edit(composeGraphOp(doc.name, fetched.name, fetched.text, { mode, delay: Math.max(0, Math.round(delay)) }));
      if (err !== null) {
        setError(err);
      } else {
        onClose();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fx-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fx-modal fx-w18-modal" role="dialog" aria-modal="true" aria-label="レイヤー合成" data-testid="compose-modal">
        <div className="fx-w18-modal__head">
          <h2>レイヤー合成（compose）</h2>
          <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        <div className="fx-w18-modal__body">
          <p className="fx-caption">現在のグラフに別のエフェクトをノード・params 衝突回避しつつ合成します（Ctrl+Z で 1 回で戻せます）。</p>
          <div className="fx-w18-row">
            <span className="fx-w18-label">重ねる相手</span>
            <div className="fx-segment" role="group" aria-label="合成ソース種別">
              <button type="button" aria-pressed={sourceKind === "preset"} onClick={() => setSourceKind("preset")}>
                プリセット
              </button>
              <button
                type="button"
                aria-pressed={sourceKind === "file"}
                disabled={siblingFiles.length === 0}
                onClick={() => setSourceKind("file")}
              >
                同フォルダ ({siblingFiles.length})
              </button>
            </div>
          </div>
          {sourceKind === "preset" ? (
            <label className="fx-w18-field">
              <span className="fx-w18-label">プリセット</span>
              <select
                className="fx-inline-select"
                data-testid="compose-preset-select"
                value={selectedPreset}
                onChange={(e) => setSelectedPreset(e.target.value)}
              >
                {(presets ?? []).map((p) => (
                  <option key={`${p.kind}:${p.name}`} value={`${p.kind}:${p.name}`}>
                    [{p.kind}] {p.name} — {p.description}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="fx-w18-field">
              <span className="fx-w18-label">ファイル</span>
              <select
                className="fx-inline-select fx-mono"
                data-testid="compose-file-select"
                value={selectedFile}
                onChange={(e) => setSelectedFile(e.target.value)}
              >
                {siblingFiles.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="fx-w18-grid2">
            <label className="fx-w18-field">
              <span className="fx-w18-label">合成モード</span>
              <select
                className="fx-inline-select"
                data-testid="compose-mode-select"
                value={mode}
                onChange={(e) => setMode(e.target.value as NonNullable<ComposeOptions["mode"]>)}
              >
                {COMPOSE_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="fx-w18-field">
              <span className="fx-w18-label">開始遅延（フレーム）</span>
              <input
                type="number"
                className="fx-inline-input fx-mono"
                data-testid="compose-delay-input"
                min={0}
                max={64}
                value={delay}
                onChange={(e) => setDelay(Number(e.target.value) || 0)}
              />
            </label>
          </div>
          {error && <p className="fx-caption fx-text-danger" data-testid="compose-error">{error}</p>}
        </div>
        <div className="fx-w18-modal__foot">
          <Button variant="ghost" size="sm" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="compose-submit"
            disabled={busy || !editable || (sourceKind === "preset" ? !selectedPreset : !selectedFile)}
            onClick={() => void submit()}
          >
            {busy ? "合成中…" : "合成する"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** ゲームエンジン向けフル書き出しモーダル（Godot / Unity / TexturePacker / Aseprite + flow + runtime）。 */
export function EngineExportModal({ onClose }: { onClose: () => void }): ReactNode {
  const { engine } = useEditor();
  const doc = useDoc();
  const { model, transport } = useSession();

  const [format, setFormat] = useState<EngineExportRequest["format"]>("godot");
  const [outDir, setOutDir] = useState("out/export");
  const [trim, setTrim] = useState(true);
  const [extrudePx, setExtrudePx] = useState(1);
  const [packer, setPacker] = useState<"shelf" | "maxrects">("maxrects");
  const [dedupe, setDedupe] = useState(true);
  const [hitboxes, setHitboxes] = useState(true);
  const [flow, setFlow] = useState(false);
  const [quantize, setQuantize] = useState(0);
  const [codegen, setCodegen] = useState<"none" | "ts" | "gd" | "cs">("gd");
  const [runtime, setRuntime] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EngineExportResponse | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const toBase64 = (bytes: Uint8ClampedArray): string => {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  };

  const runExport = async (): Promise<void> => {
    const info = engine.info;
    if (!info || !transport.exportEngine) {
      setError("この環境ではゲームエンジン向け書き出しに対応していません。");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const frames: string[] = [];
      const backFrames: string[] = [];
      const emissiveFrames: string[] = [];
      for (let i = 0; i < info.frames; i++) {
        const f = engine.frame(i);
        if (!f) throw new Error(`フレーム ${i + 1} の描画に失敗しました。`);
        frames.push(toBase64(f.data));
        if (info.hasBack) {
          const b = engine.backFrame(i);
          if (b) backFrames.push(toBase64(b.data));
        }
        if (info.hasEmissive) {
          const em = engine.emissiveFrame(i);
          if (em) emissiveFrames.push(toBase64(em.data));
        }
      }
      const req: EngineExportRequest = {
        format,
        outDir: outDir.trim() || "out/export",
        width: info.width,
        height: info.height,
        fps: info.fps,
        loop: info.loop,
        anchor: [info.anchor[0], info.anchor[1]],
        ...(model.canvas.frameDurations ? { frameDurations: model.canvas.frameDurations } : {}),
        ...(model.events.length > 0 ? { events: model.events.map((e) => ({ frame: e.frame, name: e.name, ...(e.comment ? { comment: e.comment } : {}) })) } : {}),
        ...(model.clips.length > 0 ? { clips: model.clips.map((c) => ({ name: c.name, from: c.from, to: c.to, loop: c.loop })) } : {}),
        frames,
        ...(info.hasBack && backFrames.length === info.frames ? { backFrames } : {}),
        ...(info.hasEmissive && emissiveFrames.length === info.frames ? { emissiveFrames } : {}),
        trim,
        extrudePx,
        packer,
        dedupe,
        hitboxes,
        flow,
        ...(quantize > 0 ? { quantize } : {}),
        ...(codegen !== "none" ? { codegen, runtime } : {}),
      };
      const res = await transport.exportEngine(req);
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fx-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fx-modal fx-w18-modal fx-w18-modal--wide" role="dialog" aria-modal="true" aria-label="ゲームエンジン書き出し" data-testid="engine-export-modal">
        <div className="fx-w18-modal__head">
          <h2>ゲームエンジン向け書き出し</h2>
          <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        <div className="fx-w18-modal__body">
          <p className="fx-caption">
            対象: <span className="fx-mono">{doc.name}</span> — スプライトシート・メタデータ・モーションベクター・ゼロ依存ランタイムを一括出力します。
            {engine.info?.hasEmissive && "（発光マップ emissive 同期書き出し有効）"}
          </p>
          <div className="fx-w18-grid2">
            <label className="fx-w18-field">
              <span className="fx-w18-label">出力形式</span>
              <select
                className="fx-inline-select"
                data-testid="engine-export-format"
                value={format}
                onChange={(e) => {
                  const next = e.target.value as EngineExportRequest["format"];
                  setFormat(next);
                  if (next === "godot") setCodegen("gd");
                  else if (next === "unity") setCodegen("cs");
                  else if (next === "texturepacker") setCodegen("ts");
                }}
              >
                <option value="godot">Godot 4 (.tres + PNG)</option>
                <option value="unity">Unity (.meta + PNG)</option>
                <option value="texturepacker">TexturePacker / PixiJS (.json + PNG)</option>
                <option value="aseprite">Aseprite JSON (.json + PNG)</option>
                <option value="sheet">スプライトシートのみ (PNG + JSON)</option>
              </select>
            </label>
            <label className="fx-w18-field">
              <span className="fx-w18-label">出力先フォルダ（相対パス）</span>
              <input
                type="text"
                className="fx-inline-input fx-mono"
                data-testid="engine-export-outdir"
                value={outDir}
                onChange={(e) => setOutDir(e.target.value)}
              />
            </label>
          </div>
          <div className="fx-w18-grid3">
            <label className="fx-w18-field">
              <span className="fx-w18-label">配置パッカー</span>
              <select className="fx-inline-select" value={packer} onChange={(e) => setPacker(e.target.value as "shelf" | "maxrects")}>
                <option value="maxrects">MaxRects（省面積）</option>
                <option value="shelf">Shelf（棚詰め）</option>
              </select>
            </label>
            <label className="fx-w18-field">
              <span className="fx-w18-label">境界 Extrude</span>
              <select className="fx-inline-select" value={extrudePx} onChange={(e) => setExtrudePx(Number(e.target.value))}>
                <option value={0}>0 px</option>
                <option value={1}>1 px（滲み防止）</option>
                <option value={2}>2 px</option>
              </select>
            </label>
            <label className="fx-w18-field">
              <span className="fx-w18-label">パレット減色</span>
              <select className="fx-inline-select" value={quantize} onChange={(e) => setQuantize(Number(e.target.value))}>
                <option value={0}>なし（フルカラー）</option>
                <option value={16}>16 色</option>
                <option value={32}>32 色</option>
                <option value={64}>64 色</option>
              </select>
            </label>
          </div>
          <div className="fx-w18-grid2">
            <label className="fx-w18-field">
              <span className="fx-w18-label">型付きコード生成（codegen）</span>
              <select className="fx-inline-select" data-testid="engine-export-codegen" value={codegen} onChange={(e) => setCodegen(e.target.value as "none" | "ts" | "gd" | "cs")}>
                <option value="none">なし</option>
                <option value="gd">Godot GDScript (.gd)</option>
                <option value="cs">Unity C# (.cs)</option>
                <option value="ts">TypeScript (.ts)</option>
              </select>
            </label>
            <div className="fx-w18-checks">
              <label className="fx-w18-check">
                <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />
                余白トリム
              </label>
              <label className="fx-w18-check">
                <input type="checkbox" checked={dedupe} onChange={(e) => setDedupe(e.target.checked)} />
                重複コマ圧縮
              </label>
              <label className="fx-w18-check">
                <input type="checkbox" checked={hitboxes} onChange={(e) => setHitboxes(e.target.checked)} />
                当たり判定枠
              </label>
              <label className="fx-w18-check">
                <input type="checkbox" data-testid="engine-export-flow" checked={flow} onChange={(e) => setFlow(e.target.checked)} />
                フローマップ + 補間シェーダ
              </label>
              <label className="fx-w18-check">
                <input type="checkbox" data-testid="engine-export-runtime" disabled={codegen === "none"} checked={runtime && codegen !== "none"} onChange={(e) => setRuntime(e.target.checked)} />
                ゼロ依存ランタイムプレイヤー同梱
              </label>
            </div>
          </div>
          {error && <p className="fx-caption fx-text-danger" data-testid="engine-export-error">{error}</p>}
          {result && (
            <div className="fx-w18-result" data-testid="engine-export-result">
              <div className="fx-w18-result__head">
                <strong>書き出し完了</strong>
                <span className="fx-mono">{result.outDir}</span>
              </div>
              <ul className="fx-w18-result__list">
                {result.files.map((f) => (
                  <li key={f.name} className="fx-mono">
                    <span>{f.name}{f.note ? ` (${f.note})` : ""}</span>
                    <span>{(f.bytes / 1024).toFixed(1)} KB</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="fx-w18-modal__foot">
          <Button variant="ghost" size="sm" onClick={onClose}>
            閉じる
          </Button>
          <Button variant="primary" size="sm" data-testid="engine-export-submit" disabled={busy} onClick={() => void runExport()}>
            {busy ? "書き出し中…" : "書き出す"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export interface AiReviewBriefInput {
  fileName: string;
  filePath: string;
  model: GraphModel;
  text: string;
  fromFrame: number;
  toFrame: number;
  selection: readonly string[];
  uvBox: readonly [number, number, number, number] | null;
  pins?: readonly AiReviewPinBrief[];
  activeVariant?: string | null;
  compareBefore?: boolean;
  score: VisualScoreResult | null;
  warnings: readonly RenderWarning[];
  note: string;
}

/** AI への構造化レビュー指示 Markdown を組み立てる（純粋関数・テスト可能）。 */
export function buildAiReviewBrief(input: AiReviewBriefInput): string {
  const { fileName, filePath, model, text, fromFrame, toFrame, selection, uvBox, pins, activeVariant, compareBefore, score, warnings, note } = input;
  const lines: string[] = [];
  lines.push(`## fxgraph レビュー修正指示`);
  lines.push(`- 対象ファイル: \`${filePath || fileName}\``);
  lines.push(`- キャンバス: ${model.canvas.width}×${model.canvas.height}, ${model.canvas.frames} frames @ ${model.canvas.fps} fps (loop: ${model.canvas.loop})`);
  if (activeVariant) {
    lines.push(`- プレビュー中のバリアント: \`${activeVariant}\``);
  }
  if (compareBefore) {
    lines.push(`- プレビュー状態: 外部変更前との比較表示中`);
  }
  lines.push(`- 注目フレーム範囲: f${fromFrame}〜f${toFrame} (0 始まり)`);
  if (uvBox) {
    lines.push(`- 注目 UV 領域: [${uvBox[0]}, ${uvBox[1]}] 〜 [${uvBox[2]}, ${uvBox[3]}]`);
  }
  if (selection.length > 0) {
    lines.push(`- 選択中ノード: ${selection.map((id) => `\`${id}\``).join(", ")}`);
  }
  if (note.trim() !== "") {
    lines.push(``);
    lines.push(`### 修正リクエスト`);
    lines.push(note.trim());
  }
  if (pins && pins.length > 0) {
    lines.push(``);
    lines.push(`### 座標ピン留めコメント (${pins.length} 件)`);
    pins.forEach((pin, idx) => {
      const uvText = `[${pin.uv[0].toFixed(4)}, ${pin.uv[1].toFixed(4)}]`;
      const body = pin.comment.trim() || "（コメント未記入）";
      const rangeTag = pin.status === "out-of-range" ? " [範囲外]" : "";
      lines.push(`- **#${idx + 1}** f${pin.frame}${rangeTag} / UV ${uvText}: ${body}`);
      if (pin.status === "out-of-range") {
        lines.push(`  - 寄与候補: 取得不可（現在のフレーム数 ${model.canvas.frames} の範囲外）`);
      } else if (pin.status === "unavailable") {
        lines.push(`  - 寄与候補: 取得不可（グラフ未コンパイルまたは描画待機中）`);
      } else if (pin.contributors.length > 0) {
        for (const c of pin.contributors) {
          const pText = c.params.length > 0 ? ` — ${c.params.map((p) => `${p.name}=${p.value}`).join(", ")}` : "";
          lines.push(`  - 寄与候補: \`${c.id}\` (${c.type}, α≈${c.alphaPercent}%)${pText}`);
        }
      } else {
        lines.push(`  - 寄与候補: なし（この座標は透明領域）`);
      }
    });
  }
  if (model.params.length > 0) {
    const activeVariantDef = activeVariant ? model.variants.find((v) => v.name === activeVariant) : undefined;
    lines.push(``);
    lines.push(`### 現在の params${activeVariantDef ? `（バリアント \`${activeVariantDef.name}\` 適用）` : ""}`);
    for (const p of model.params) {
      const hasOverride = activeVariantDef && Object.prototype.hasOwnProperty.call(activeVariantDef.overrides, p.name);
      const effVal = hasOverride ? activeVariantDef!.overrides[p.name] : p.value;
      const suffix = hasOverride ? ` （既定: \`${JSON.stringify(p.value)}\`）` : "";
      lines.push(`- \`$${p.name}\` (${p.type}): \`${JSON.stringify(effVal)}\`${suffix}`);
    }
  }
  if (score) {
    lines.push(``);
    lines.push(`### ライブ品質スコア: ${score.score} 点 (${score.grade})`);
    const b = score.breakdown;
    lines.push(`- 明暗対比 ${b.contrast} / 時間リズム ${b.rhythm} / 輪郭明瞭度 ${b.clarity} / 余白構図 ${b.framing} / 連続性 ${b.continuity}`);
    for (const s of score.suggestions) lines.push(`- 提案: ${s}`);
  }
  if (warnings.length > 0) {
    lines.push(``);
    lines.push(`### 描画警告 (${warnings.length} 件)`);
    for (const w of warnings) lines.push(`- [${w.code}] ${w.message}`);
  }
  const lint = lintGraphText(text, registry).issues.filter((i) => i.code.startsWith("L_"));
  if (lint.length > 0) {
    lines.push(``);
    lines.push(`### 静的リント (${lint.length} 件)`);
    for (const item of lint.slice(0, 6)) {
      lines.push(`- [${item.code}] ${item.path}: ${item.message}`);
    }
  }
  return lines.join("\n");
}

/** GUI → AI 構造化レビュー指示コピーポップオーバー（UI 専用・.fx.json 非変更）。 */
export function AiReviewPopover({
  score,
  onClose,
}: {
  score: VisualScoreResult | null;
  onClose: () => void;
}): ReactNode {
  const { engine, ui } = useEditor();
  const { frame, selection, reviewPinMode, reviewPins, reviewDraft, layerView, activeVariant, compareBefore } = useUi();
  const previewVersion = usePreviewVersion();
  const doc = useDoc();
  const { model } = useSession();
  const maxFrame = Math.max(0, model.canvas.frames - 1);

  const fromFrame = Math.max(0, Math.min(maxFrame, reviewDraft.fromFrame ?? frame));
  const toFrame = Math.max(0, Math.min(maxFrame, reviewDraft.toFrame ?? Math.min(maxFrame, frame + 4)));
  const useUvBox = reviewDraft.useUvBox;
  const uv0 = reviewDraft.uv0;
  const uv1 = reviewDraft.uv1;
  const note = reviewDraft.note;
  const updateDraft = (patch: Partial<typeof reviewDraft>): void => {
    ui.set({ reviewDraft: { ...reviewDraft, ...patch } });
  };
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  const uvBox = useMemo<readonly [number, number, number, number] | null>(() => {
    if (!useUvBox) return null;
    const a = uv0.split(",").map((s) => Number(s.trim()));
    const b = uv1.split(",").map((s) => Number(s.trim()));
    if (a.length !== 2 || b.length !== 2 || a.some((v) => !Number.isFinite(v)) || b.some((v) => !Number.isFinite(v))) {
      return null;
    }
    return [Number(a[0]!.toFixed(2)), Number(a[1]!.toFixed(2)), Number(b[0]!.toFixed(2)), Number(b[1]!.toFixed(2))];
  }, [useUvBox, uv0, uv1]);

  // ピン位置・プレビュー世代・表示層が変わったときだけ GPU 1 パスサンプリングを実行し、
  // コメント入力（キータイプごと）では一切 GPU 読み出しを行わない。
  const pinGeometryKey = reviewPins.map((p) => `${p.id}@${p.frame}:${p.uv[0]},${p.uv[1]}`).join("|");
  const [inspectedMap, setInspectedMap] = useState<ReadonlyMap<string, { status: PinInspectStatus; contributors: ContributingNodeInfo[] }>>(
    () => new Map(),
  );
  useEffect(() => {
    void previewVersion;
    const next = new Map<string, { status: PinInspectStatus; contributors: ContributingNodeInfo[] }>();
    for (const pin of reviewPins) {
      next.set(pin.id, inspectContributingNodesAtUv(engine, model, pin.frame, pin.uv, 5, layerView));
    }
    setInspectedMap(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pinGeometryKey によりコメント変更時の不要再走査を防止
  }, [pinGeometryKey, previewVersion, engine, model, layerView, activeVariant, compareBefore]);

  const enrichedPins = useMemo<readonly AiReviewPinBrief[]>(
    () =>
      reviewPins.map((pin) => {
        const res = inspectedMap.get(pin.id) ?? inspectContributingNodesAtUv(engine, model, pin.frame, pin.uv, 5, layerView);
        return {
          id: pin.id,
          frame: pin.frame,
          uv: pin.uv,
          comment: pin.comment,
          contributors: res.contributors,
          status: res.status,
        };
      }),
    [reviewPins, inspectedMap, engine, model, layerView],
  );

  const updatePinComment = (pinId: string, comment: string): void => {
    ui.set({
      reviewPins: reviewPins.map((p) => (p.id === pinId ? { ...p, comment } : p)),
    });
  };

  const clampPinFrame = (pinId: string): void => {
    ui.set({
      reviewPins: reviewPins.map((p) => (p.id === pinId ? { ...p, frame: maxFrame } : p)),
    });
  };

  const deletePin = (pinId: string): void => {
    ui.set({ reviewPins: reviewPins.filter((p) => p.id !== pinId) });
  };

  const togglePinMode = (): void => {
    const next = !reviewPinMode;
    ui.set({
      reviewPinMode: next,
      ...(next ? { probe: false, normalLight: false, gizmos: false, playtest: false, seamCheck: false, tileCheck: false, variantMatrix: false } : {}),
    });
    if (next) onClose();
  };

  const brief = useMemo(
    () =>
      buildAiReviewBrief({
        fileName: doc.name,
        filePath: doc.path,
        model,
        text: doc.text,
        fromFrame: Math.min(fromFrame, toFrame),
        toFrame: Math.max(fromFrame, toFrame),
        selection,
        uvBox,
        pins: enrichedPins,
        activeVariant,
        compareBefore,
        score,
        warnings: engine.warnings(),
        note,
      }),
    [doc.name, doc.path, doc.text, model, fromFrame, toFrame, selection, uvBox, enrichedPins, activeVariant, compareBefore, score, engine, note],
  );

  const copyBrief = async (): Promise<void> => {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      setCopyStatus("failed");
      return;
    }
    try {
      await navigator.clipboard.writeText(brief);
      setCopyStatus("copied");
      setTimeout(() => setCopyStatus("idle"), 1600);
    } catch {
      setCopyStatus("failed");
    }
  };

  return (
    <div className="fx-pop fx-ai-pop" role="dialog" aria-label="AI へのレビュー指示を作成" data-testid="ai-review-popover">
      <div className="fx-ai-pop__head">
        <h3 className="fx-pop__title">AI 指示コピー</h3>
        <div className="fx-ai-pop__head-btns">
          <Button
            variant={reviewPinMode ? "primary" : "secondary"}
            size="sm"
            data-testid="ai-review-pin-mode"
            onClick={togglePinMode}
          >
            {reviewPinMode ? "ピン留め中…" : "ピン留め"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              updateDraft({ fromFrame: frame, toFrame: frame });
            }}
          >
            現在コマ (f{frame})
          </Button>
        </div>
      </div>
      <div className="fx-ai-pop__range">
        <label>
          開始 f
          <input
            type="number"
            className="fx-inline-input fx-mono"
            data-testid="ai-review-from"
            min={0}
            max={maxFrame}
            value={fromFrame}
            onChange={(e) => updateDraft({ fromFrame: Math.max(0, Math.min(maxFrame, Number(e.target.value) || 0)) })}
          />
        </label>
        <label>
          終了 f
          <input
            type="number"
            className="fx-inline-input fx-mono"
            data-testid="ai-review-to"
            min={0}
            max={maxFrame}
            value={toFrame}
            onChange={(e) => updateDraft({ toFrame: Math.max(0, Math.min(maxFrame, Number(e.target.value) || 0)) })}
          />
        </label>
        <label className="fx-w18-check">
          <input type="checkbox" checked={useUvBox} onChange={(e) => updateDraft({ useUvBox: e.target.checked })} />
          UV 領域指定
        </label>
      </div>
      {useUvBox && (
        <div className="fx-ai-pop__uv">
          <input type="text" className="fx-inline-input fx-mono" value={uv0} onChange={(e) => updateDraft({ uv0: e.target.value })} aria-label="UV 左上" placeholder="0.25, 0.25" />
          <span>〜</span>
          <input type="text" className="fx-inline-input fx-mono" value={uv1} onChange={(e) => updateDraft({ uv1: e.target.value })} aria-label="UV 右下" placeholder="0.75, 0.75" />
        </div>
      )}
      {enrichedPins.length > 0 && (
        <div className="fx-ai-pins" data-testid="ai-review-pins-list">
          <div className="fx-ai-pins__head">
            <span className="fx-caption">座標ピン留めコメント（{enrichedPins.length} 件・UI 専用）</span>
            <button
              type="button"
              className="fx-link-btn"
              data-testid="ai-review-pins-clear"
              onClick={() => ui.set({ reviewPins: [] })}
            >
              すべて消去
            </button>
          </div>
          {enrichedPins.map((pin, idx) => {
            const outOfRange = pin.status === "out-of-range";
            return (
              <div key={pin.id} className="fx-ai-pin-item" data-testid={`ai-review-pin-row-${idx}`}>
                <div className="fx-ai-pin-item__meta">
                  <button
                    type="button"
                    className={`fx-ai-pin-item__badge fx-mono${outOfRange ? " is-out-of-range" : ""}`}
                    title={outOfRange ? `現在のフレーム範囲 (0..${maxFrame}) 外` : `フレーム f${pin.frame} へ移動`}
                    disabled={outOfRange}
                    onClick={() => {
                      if (!outOfRange) ui.setFrame(pin.frame);
                    }}
                  >
                    #{idx + 1} · f{pin.frame}{outOfRange ? " (範囲外)" : ""} · ({pin.uv[0].toFixed(3)}, {pin.uv[1].toFixed(3)})
                  </button>
                  {outOfRange && (
                    <button
                      type="button"
                      className="fx-link-btn"
                      data-testid={`ai-review-pin-clamp-${idx}`}
                      onClick={() => clampPinFrame(pin.id)}
                    >
                      f{maxFrame}へ合わせる
                    </button>
                  )}
                  <button
                    type="button"
                    className="fx-ai-pin-item__del"
                    aria-label={`ピン #${idx + 1} を削除`}
                    data-testid={`ai-review-pin-delete-${idx}`}
                    onClick={() => deletePin(pin.id)}
                  >
                    ×
                  </button>
                </div>
                <input
                  type="text"
                  className="fx-inline-input"
                  data-testid={`ai-review-pin-comment-${idx}`}
                  placeholder="この座標への修正指示（例: ここの発光を弱めて角を丸くしたい）"
                  value={pin.comment}
                  onChange={(e) => updatePinComment(pin.id, e.target.value)}
                />
                {pin.contributors.length > 0 && (
                  <div className="fx-ai-pin-item__nodes fx-mono" data-testid={`ai-review-pin-nodes-${idx}`}>
                    {pin.contributors.map((c) => (
                      <span key={c.id} className="fx-ai-pin-node">
                        {c.id} ({c.type})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <textarea
        className="fx-ai-pop__note"
        data-testid="ai-review-note"
        rows={3}
        placeholder="修正したい内容（例: 終盤の残光が長すぎるので、f10〜14 で急激に消してほしい）"
        value={note}
        onChange={(e) => updateDraft({ note: e.target.value })}
      />
      <pre className="fx-ai-pop__preview fx-mono" data-testid="ai-review-preview">
        {brief}
      </pre>
      {copyStatus === "failed" && (
        <p className="fx-caption fx-error-text" role="alert" data-testid="ai-review-copy-error">
          クリップボードへ書き込めませんでした。上のテキストを選択して手動コピーしてください。
        </p>
      )}
      <div className="fx-pop__actions">
        <Button variant="ghost" size="sm" onClick={onClose}>
          閉じる
        </Button>
        <Button variant="primary" size="sm" data-testid="ai-review-copy" onClick={() => void copyBrief()}>
          {copyStatus === "copied" ? "コピーしました" : "指示をコピー"}
        </Button>
      </div>
    </div>
  );
}
