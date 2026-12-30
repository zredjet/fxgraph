// エディタ内 GUI Evolve 探索モーダル（Wave 15）。
// 現在グラフの params を決定的に変異させた 6 候補を共有 WebGL2 エンジンで描画・自動採点し、
// 気に入った案を 1 クリックで適用または variants へ保存する（探索中は UI 専用、確定時のみ 1 Undo）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { evaluateVisualScore, parseColor, type CompiledGraph, type JsonValue, type VisualScoreResult } from "@fxgraph/core";
import { collectMutableParams, generateEvolveCandidates, setGraphParamValue } from "@fxgraph/core/edit";
import { Button } from "../aizome/components";
import { buildModel } from "../model/graph";
import { applyVariantOp, setVariantOp } from "../model/ops";
import { PreviewEngine } from "../preview/engine";
import { ImageCanvas } from "./common";
import { useDoc, useEditor, usePreviewVersion, useSession, useUi } from "./state";

const MUTATE_LEVELS: readonly { value: number; label: string }[] = [
  { value: 0.2, label: "弱 (0.2)" },
  { value: 0.35, label: "中 (0.35)" },
  { value: 0.55, label: "強 (0.55)" },
];

interface RenderedCandidate {
  id: string;
  overrides: Record<string, JsonValue>;
  frames: readonly (ImageData | null)[];
  score: VisualScoreResult | null;
  failed: boolean;
}

function compositeFrontBack(front: ImageData | null, back: ImageData | null): ImageData | null {
  if (!back) return front;
  if (!front) return back;
  const out = new Uint8ClampedArray(back.data.length);
  for (let i = 0; i < back.data.length; i += 4) {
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

export function EvolveModal({ onClose }: { onClose: () => void }): ReactNode {
  const { engine, ui } = useEditor();
  const { frame, background } = useUi();
  const previewVersion = usePreviewVersion();
  const doc = useDoc();
  const { model, editable, edit } = useSession();

  const [seed, setSeed] = useState(1);
  const [mutate, setMutate] = useState(0.35);
  const [selectedParams, setSelectedParams] = useState<readonly string[]>([]);
  const [noWarnings, setNoWarnings] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const auxRef = useRef<PreviewEngine | null>(null);

  const allMutableParams = useMemo(() => (model.json ? collectMutableParams(model.json) : []), [model.json]);
  const activeOnlyParams = useMemo(
    () => selectedParams.filter((name) => allMutableParams.some((p) => p.name === name)),
    [selectedParams, allMutableParams],
  );

  const toggleParamScope = (name: string): void => {
    setSelectedParams((prev) => (prev.includes(name) ? prev.filter((p) => p !== name) : [...prev, name]));
  };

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
    return () => {
      auxRef.current?.dispose();
      auxRef.current = null;
    };
  }, []);

  const compiledSpecs = useMemo<{ id: string; overrides: Record<string, JsonValue>; compiled: CompiledGraph | null }[]>(() => {
    if (!model.json) return [];
    const candidates = generateEvolveCandidates(model.json, {
      count: 6,
      mutate,
      seed,
      ...(activeOnlyParams.length > 0 ? { only: activeOnlyParams } : {}),
    });
    return candidates.map((cand) => {
      let patched = doc.text;
      for (const [paramName, val] of Object.entries(cand.overrides)) {
        try {
          patched = setGraphParamValue(patched, paramName, val);
        } catch {
          // 存在しない param は飛ばす。
        }
      }
      return {
        id: cand.id,
        overrides: cand.overrides,
        compiled: buildModel(patched, doc.images)?.compiled ?? null,
      };
    });
  }, [model.json, doc.text, doc.images, mutate, seed, activeOnlyParams]);

  const [rendered, setRendered] = useState<RenderedCandidate[]>([]);
  const [hasEvaluated, setHasEvaluated] = useState(false);

  // CLI `fxgraph evolve --no-warnings` と同じ全フレーム評価を行い、再生ヘッド（frame）によって
  // 警告判定・ランキングが変動したり再採点されたりしないようにする。
  useEffect(() => {
    void previewVersion;
    const imgs = engine.loadedImages;
    if (!imgs) {
      setHasEvaluated(false);
      return;
    }
    if (!auxRef.current) auxRef.current = new PreviewEngine();
    const aux = auxRef.current;

    const results: RenderedCandidate[] = compiledSpecs.map((spec) => {
      if (!spec.compiled) {
        return { id: spec.id, overrides: spec.overrides, frames: [], score: null, failed: true };
      }
      const total = spec.compiled.canvas.frames;
      aux.setGraph(spec.compiled, imgs);

      const frameImgs: (ImageData | null)[] = [];
      const byteFrames: Uint8ClampedArray[] = [];
      for (let idx = 0; idx < total; idx++) {
        const front = aux.frame(idx);
        const back = spec.compiled.backSource !== null ? aux.backFrame(idx) : null;
        const img = compositeFrontBack(front, back);
        frameImgs.push(img);
        if (img) byteFrames.push(img.data);
      }
      const complete = byteFrames.length === total && total > 0;
      const score = complete
        ? evaluateVisualScore(byteFrames, spec.compiled.canvas.width, spec.compiled.canvas.height, spec.compiled.canvas.loop)
        : null;
      return { id: spec.id, overrides: spec.overrides, frames: frameImgs, score, failed: !complete || score === null };
    });

    // CLI evolve と同様に警告ゼロ候補優先・スコア降順・失敗候補は末尾（同点は ID 順で決定的）。
    results.sort((a, b) => {
      const validA = a.score !== null ? 1 : 0;
      const validB = b.score !== null ? 1 : 0;
      if (validA !== validB) return validB - validA;
      const cleanA = a.score !== null && a.score.warnings.length === 0 ? 1 : 0;
      const cleanB = b.score !== null && b.score.warnings.length === 0 ? 1 : 0;
      return cleanB - cleanA || (b.score?.score ?? -1) - (a.score?.score ?? -1) || a.id.localeCompare(b.id);
    });
    setRendered(results);
    setHasEvaluated(true);
  }, [compiledSpecs, engine, previewVersion]);

  const nextVariantName = (candId: string): string => {
    const existing = new Set(model.variants.map((v) => v.name));
    const base = `evolve_s${seed}_${candId}`;
    if (!existing.has(base)) return base;
    let n = 2;
    while (existing.has(`${base}_${n}`)) n++;
    return `${base}_${n}`;
  };

  const applyCandidate = (cand: RenderedCandidate): void => {
    if (!editable || cand.failed || !cand.score) return;
    void edit(applyVariantOp(cand.id, cand.overrides));
    ui.set({ activeVariant: null });
    onClose();
  };

  const saveCandidateVariant = (cand: RenderedCandidate): void => {
    if (!editable || cand.failed || !cand.score) return;
    const vName = nextVariantName(cand.id);
    void edit(setVariantOp(vName, cand.overrides));
    setSavedNotice(`バリアント "${vName}" を保存しました`);
  };

  const visibleCandidates = useMemo(
    () => (noWarnings ? rendered.filter((cand) => !cand.failed && cand.score !== null && cand.score.warnings.length === 0) : rendered),
    [rendered, noWarnings],
  );
  const excludedWarningCount = rendered.length - visibleCandidates.length;

  return createPortal(
    <div
      className="fx-modal-backdrop"
      data-testid="evolve-modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fx-modal fx-evolve-modal" role="dialog" aria-modal="true" aria-label="GUI Evolve 探索ギャラリー" data-testid="evolve-modal">
        <div className="fx-evolve__head">
          <div className="fx-evolve__title-group">
            <h2 className="fx-evolve__title">エボルブ探索（6 候補自動採点）</h2>
            <span className="fx-caption">params を決定的に変異させて比較します。適用・保存するまでファイルは変わりません。</span>
          </div>
          <div className="fx-evolve__controls">
            <div className="fx-segment" role="group" aria-label="変異の強さ">
              {MUTATE_LEVELS.map((lv) => (
                <button
                  key={lv.value}
                  type="button"
                  data-testid={`evolve-mutate-${lv.value}`}
                  aria-pressed={mutate === lv.value}
                  onClick={() => setMutate(lv.value)}
                >
                  {lv.label}
                </button>
              ))}
            </div>
            <span className="fx-evolve__seed fx-mono" data-testid="evolve-seed-label">
              seed {seed}
            </span>
            <Button variant="secondary" size="sm" data-testid="evolve-reroll" onClick={() => setSeed((s) => s + 1)}>
              別の案を生成
            </Button>
            <Button variant="ghost" size="sm" data-testid="evolve-close" onClick={onClose}>
              閉じる
            </Button>
          </div>
        </div>

        {allMutableParams.length > 0 && (
          <div className="fx-evolve__filters" data-testid="evolve-filters">
            <div className="fx-evolve__scope">
              <span className="fx-caption">変異対象（未選択＝すべて）:</span>
              <div className="fx-evolve__scope-pills" role="group" aria-label="変異対象パラメータ">
                {allMutableParams.map((spec) => {
                  const active = activeOnlyParams.includes(spec.name);
                  return (
                    <button
                      key={spec.name}
                      type="button"
                      className={`fx-evolve__scope-pill fx-mono${active ? " is-active" : ""}`}
                      aria-pressed={active}
                      data-testid={`evolve-only-${spec.name}`}
                      onClick={() => toggleParamScope(spec.name)}
                    >
                      {spec.name}
                    </button>
                  );
                })}
                {activeOnlyParams.length > 0 && (
                  <button
                    type="button"
                    className="fx-evolve__scope-pill fx-evolve__scope-reset"
                    data-testid="evolve-only-reset"
                    onClick={() => setSelectedParams([])}
                  >
                    すべてに戻す
                  </button>
                )}
              </div>
            </div>
            <label className="fx-evolve__warn-toggle" data-testid="evolve-no-warnings-label">
              <input
                type="checkbox"
                data-testid="evolve-no-warnings"
                checked={noWarnings}
                onChange={(e) => setNoWarnings(e.target.checked)}
              />
              <span>警告候補を除外</span>
              {noWarnings && excludedWarningCount > 0 && (
                <span className="fx-caption fx-mono" data-testid="evolve-excluded-count">
                  （{excludedWarningCount} 案除外）
                </span>
              )}
            </label>
          </div>
        )}

        {savedNotice && (
          <div className="fx-evolve__notice" role="status" data-testid="evolve-notice">
            {savedNotice}
          </div>
        )}

        {allMutableParams.length === 0 ? (
          <p className="fx-empty">自動変異できる数値・色パラメータが params にありません。</p>
        ) : !hasEvaluated ? (
          <p className="fx-empty" data-testid="evolve-loading">
            候補を描画・採点しています…
          </p>
        ) : noWarnings && rendered.length > 0 && visibleCandidates.length === 0 ? (
          <p className="fx-empty" data-testid="evolve-empty-filtered">
            すべての候補に描画警告または検証エラーがあったため除外されました。「別の案を生成」か変異の強さを下げてお試しください。
          </p>
        ) : visibleCandidates.length === 0 ? (
          <p className="fx-empty">有効な候補を生成できませんでした。</p>
        ) : (
          <div className="fx-evolve__grid" data-testid="evolve-grid">
            {visibleCandidates.map((cand, rankIdx) => {
              const previewImg = cand.frames.length > 0 ? (cand.frames[Math.max(0, Math.min(cand.frames.length - 1, frame))] ?? null) : null;
              const disabledAction = !editable || cand.failed || !cand.score;
              return (
              <div key={cand.id} className="fx-evolve__card" data-testid={`evolve-card-${rankIdx}`}>
                <div className="fx-evolve__card-head">
                  <span className="fx-mono fx-evolve__rank">
                    #{rankIdx + 1} · {cand.id}
                  </span>
                  {cand.score ? (
                    <span
                      className={`fx-score-badge fx-score-badge--${cand.score.grade.toLowerCase()}`}
                      data-testid={`evolve-score-${rankIdx}`}
                    >
                      <strong>{cand.score.score}</strong>
                      <span>{cand.score.grade}</span>
                    </span>
                  ) : (
                    <span className="fx-caption fx-error-text" data-testid={`evolve-failed-${rankIdx}`}>
                      範囲外/検証不可
                    </span>
                  )}
                </div>
                {cand.score && cand.score.warnings.length > 0 && (
                  <div className="fx-evolve__warnings fx-mono" data-testid={`evolve-warnings-${rankIdx}`}>
                    {cand.score.warnings.join(", ")}
                  </div>
                )}
                <div className="fx-evolve__stage" data-background={background}>
                  <ImageCanvas image={previewImg} className="fx-evolve__canvas" label={`エボルブ候補 ${cand.id}`} />
                </div>
                <div className="fx-evolve__chips">
                  {Object.entries(cand.overrides)
                    .slice(0, 4)
                    .map(([k, v]) => {
                      const isHex = typeof v === "string" && parseColor(v) !== null;
                      return (
                        <span key={k} className="fx-evolve__chip fx-mono" title={`${k} = ${String(v)}`}>
                          {isHex && <span className="fx-evolve__dot" style={{ backgroundColor: v }} />}
                          <span>
                            {k}:{typeof v === "number" ? String(v) : isHex ? v : String(v)}
                          </span>
                        </span>
                      );
                    })}
                </div>
                <div className="fx-evolve__actions">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={disabledAction}
                    data-testid={`evolve-apply-${rankIdx}`}
                    onClick={() => applyCandidate(cand)}
                  >
                    適用
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={disabledAction}
                    data-testid={`evolve-save-${rankIdx}`}
                    onClick={() => saveCandidateVariant(cand)}
                  >
                    バリアント保存
                  </Button>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
