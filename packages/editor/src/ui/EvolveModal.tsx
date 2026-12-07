// エディタ内 GUI Evolve 探索モーダル（Wave 15）。
// 現在グラフの params を決定的に変異させた 6 候補を共有 WebGL2 エンジンで描画・自動採点し、
// 気に入った案を 1 クリックで適用または variants へ保存する（探索中は UI 専用、確定時のみ 1 Undo）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { evaluateVisualScore, parseColor, type CompiledGraph, type JsonValue, type VisualScoreResult } from "@fxgraph/core";
import { generateEvolveCandidates, setGraphParamValue } from "@fxgraph/core/edit";
import { Button } from "../aizome/components";
import { buildModel } from "../model/graph";
import { applyVariantOp, setVariantOp } from "../model/ops";
import { PreviewEngine } from "../preview/engine";
import { ImageCanvas } from "./common";
import { useDoc, useEditor, useSession, useUi } from "./state";

const MUTATE_LEVELS: readonly { value: number; label: string }[] = [
  { value: 0.2, label: "弱 (0.2)" },
  { value: 0.35, label: "中 (0.35)" },
  { value: 0.55, label: "強 (0.55)" },
];

interface RenderedCandidate {
  id: string;
  overrides: Record<string, JsonValue>;
  preview: ImageData | null;
  score: VisualScoreResult | null;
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
  const doc = useDoc();
  const { model, editable, edit } = useSession();

  const [seed, setSeed] = useState(1);
  const [mutate, setMutate] = useState(0.35);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const auxRef = useRef<PreviewEngine | null>(null);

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
    const candidates = generateEvolveCandidates(model.json, { count: 6, mutate, seed });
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
  }, [model.json, doc.text, doc.images, mutate, seed]);

  const [rendered, setRendered] = useState<RenderedCandidate[]>([]);

  useEffect(() => {
    const imgs = engine.loadedImages;
    if (!imgs) return;
    if (!auxRef.current) auxRef.current = new PreviewEngine();
    const aux = auxRef.current;

    const results: RenderedCandidate[] = compiledSpecs.map((spec) => {
      if (!spec.compiled) {
        return { id: spec.id, overrides: spec.overrides, preview: null, score: null };
      }
      const total = spec.compiled.canvas.frames;
      const previewIdx = Math.max(0, Math.min(total - 1, frame));
      aux.setGraph(spec.compiled, imgs);

      // 採点用サンプルフレーム（最大 6 フレーム：先頭・現在・末尾を必ず含む）。
      const idxSet = new Set<number>([0, previewIdx, total - 1]);
      const sampleCount = Math.min(total, 6);
      for (let i = 0; i < sampleCount; i++) {
        idxSet.add(sampleCount <= 1 ? 0 : Math.round((i * (total - 1)) / (sampleCount - 1)));
      }
      const indices = [...idxSet].sort((a, b) => a - b);

      let previewImg: ImageData | null = null;
      const byteFrames: Uint8ClampedArray[] = [];
      for (const idx of indices) {
        const front = aux.frame(idx);
        const back = spec.compiled.backSource !== null ? aux.backFrame(idx) : null;
        const img = compositeFrontBack(front, back);
        if (idx === previewIdx) previewImg = img;
        if (img) byteFrames.push(img.data);
      }
      const score =
        byteFrames.length > 0
          ? evaluateVisualScore(byteFrames, spec.compiled.canvas.width, spec.compiled.canvas.height, spec.compiled.canvas.loop)
          : null;
      return { id: spec.id, overrides: spec.overrides, preview: previewImg, score };
    });

    // スコア降順に並べる（同点は生成 ID 順で決定的）。
    results.sort((a, b) => (b.score?.score ?? -1) - (a.score?.score ?? -1) || a.id.localeCompare(b.id));
    setRendered(results);
  }, [compiledSpecs, frame, engine]);

  const nextVariantName = (candId: string): string => {
    const existing = new Set(model.variants.map((v) => v.name));
    const base = `evolve_s${seed}_${candId}`;
    if (!existing.has(base)) return base;
    let n = 2;
    while (existing.has(`${base}_${n}`)) n++;
    return `${base}_${n}`;
  };

  const applyCandidate = (cand: RenderedCandidate): void => {
    if (!editable) return;
    void edit(applyVariantOp(cand.id, cand.overrides));
    ui.set({ activeVariant: null });
    onClose();
  };

  const saveCandidateVariant = (cand: RenderedCandidate): void => {
    if (!editable) return;
    const vName = nextVariantName(cand.id);
    void edit(setVariantOp(vName, cand.overrides));
    setSavedNotice(`バリアント "${vName}" を保存しました`);
  };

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

        {savedNotice && (
          <div className="fx-evolve__notice" role="status" data-testid="evolve-notice">
            {savedNotice}
          </div>
        )}

        {rendered.length === 0 ? (
          <p className="fx-empty">自動変異できる数値・色パラメータが params にありません。</p>
        ) : (
          <div className="fx-evolve__grid" data-testid="evolve-grid">
            {rendered.map((cand, rankIdx) => (
              <div key={cand.id} className="fx-evolve__card" data-testid={`evolve-card-${rankIdx}`}>
                <div className="fx-evolve__card-head">
                  <span className="fx-mono fx-evolve__rank">
                    #{rankIdx + 1} · {cand.id}
                  </span>
                  {cand.score && (
                    <span
                      className={`fx-score-badge fx-score-badge--${cand.score.grade.toLowerCase()}`}
                      data-testid={`evolve-score-${rankIdx}`}
                    >
                      <strong>{cand.score.score}</strong>
                      <span>{cand.score.grade}</span>
                    </span>
                  )}
                </div>
                <div className="fx-evolve__stage" data-background={background}>
                  <ImageCanvas image={cand.preview} className="fx-evolve__canvas" label={`エボルブ候補 ${cand.id}`} />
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
                    disabled={!editable}
                    data-testid={`evolve-apply-${rankIdx}`}
                    onClick={() => applyCandidate(cand)}
                  >
                    適用
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!editable}
                    data-testid={`evolve-save-${rankIdx}`}
                    onClick={() => saveCandidateVariant(cand)}
                  >
                    バリアント保存
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
