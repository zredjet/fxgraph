// 複数ノードのタイミング一覧パネル（TuneScreen の折りたたみパネル）。
// 全ノードの tween / keys / particle 区間を横棒で一覧表示し、プレイヘッド連動・スクラブ・
// ノードへジャンプ・tween の start/end、keys のひし形、particle の start ドラッグ編集を行う。

import { useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { extractAllHitboxes, type EaseName, type FrameHitbox, type JsonObject } from "@fxgraph/core";
import { Button } from "../aizome/components";
import { insertKey, snapTime, snapValue, type RawKey } from "../model/curve";
import { nodeValueOp, setClipsOp, setEventsOp, setFrameDurationsOp } from "../model/ops";
import {
  TIMELINE_EASE_OPTIONS,
  applyKeysCurvePoint,
  applyTrackEase,
  applyTweenCurvePoint,
  applyTweenTiming,
  evaluateTrackCurve,
  extractCurveControlPoints,
  extractTimelineTracks,
  frameToNormTime,
  moveTimelineKey,
  normTimeToFrame,
  shiftParticleStart,
  shiftTimelineSpan,
  type TimelineDragMode,
  type TimelineTrack,
} from "../model/timeline";
import { formatNumber } from "../model/values";
import { useEditor, usePreviewVersion, useSession, useUi } from "./state";

const RULER_TICKS = [0, 0.25, 0.5, 0.75, 1] as const;
const DURATION_PRESETS = [0.5, 1, 1.5, 2, 3] as const;
const CLIP_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

type ActiveDrag =
  | { kind: "span"; trackId: string; start: number; end: number }
  | { kind: "key"; trackId: string; keyIndex: number; keyTimes: number[] }
  | { kind: "event"; eventIndex: number; frame: number };

export function TimelinePanel(): ReactNode {
  const { ui, engine } = useEditor();
  const { frame, activeClip, audioClip } = useUi();
  const { model, editable, edit, preview } = useSession();
  const previewVersion = usePreviewVersion();
  const tracks = useMemo(() => extractTimelineTracks(model), [model]);
  const energyMetrics = useMemo<FrameHitbox[]>(() => {
    void previewVersion;
    const info = engine.info;
    if (!info || info.frames <= 0) return [];
    const frames: Uint8ClampedArray[] = [];
    for (let i = 0; i < info.frames; i++) {
      const img = engine.frame(i);
      if (!img) return [];
      frames.push(img.data);
    }
    return extractAllHitboxes(frames, info.width, info.height, info.anchor, 0.15);
  }, [engine, previewVersion]);
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const [expandedCurves, setExpandedCurves] = useState<readonly string[]>([]);
  const [editingEvent, setEditingEvent] = useState<{ index: number | null; name: string; comment: string; frame: number } | null>(null);
  const [editingClip, setEditingClip] = useState<{ index: number | null; name: string; from: string; to: string; loop: boolean } | null>(null);
  const rulerRef = useRef<HTMLDivElement>(null);

  const toggleCurveExpanded = (trackId: string): void => {
    setExpandedCurves((cur) => (cur.includes(trackId) ? cur.filter((id) => id !== trackId) : [...cur, trackId]));
  };

  const activeClipObj = activeClip !== null ? model.clips.find((c) => c.name === activeClip) ?? null : null;
  const currentDuration = model.canvas.frameDurations?.[frame] ?? 1;
  const hasCustomDurations = model.canvas.frameDurations !== undefined && model.canvas.frameDurations.some((d) => Math.abs(d - 1) > 1e-6);

  const setCurrentFrameDuration = (nextVal: number): void => {
    if (!editable || !Number.isFinite(nextVal) || nextVal < 0.05 || nextVal > 100) return;
    const base = Array.from({ length: model.canvas.frames }, (_, i) => model.canvas.frameDurations?.[i] ?? 1);
    if (frame >= 0 && frame < base.length) base[frame] = Number(nextVal.toFixed(2));
    edit(setFrameDurationsOp(base, `フレーム ${frame + 1} のコマ尺を ${base[frame]}× に変更`));
  };

  const maxFrame = Math.max(0, model.canvas.frames - 1);
  const clipValidation = useMemo(() => {
    if (!editingClip) return { ok: false as const, error: null as string | null };
    const name = editingClip.name.trim();
    if (name === "") return { ok: false as const, error: null as string | null };
    if (!CLIP_NAME_RE.test(name)) {
      return { ok: false as const, error: "クリップ名は英数字で始め、英数字・.・_・- だけ使えます。" };
    }
    if (model.clips.some((item, i) => i !== editingClip.index && item.name === name)) {
      return { ok: false as const, error: `クリップ名 "${name}" はすでに使われています。` };
    }
    const rawFrom = editingClip.from.trim();
    const rawTo = editingClip.to.trim();
    const from = rawFrom === "" ? Number.NaN : Number(rawFrom);
    const to = rawTo === "" ? Number.NaN : Number(rawTo);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > maxFrame || to < 0 || to > maxFrame) {
      return { ok: false as const, error: `開始・終了フレームは 0〜${maxFrame} の整数にしてください。` };
    }
    if (from > to) {
      return { ok: false as const, error: "開始フレームは終了フレーム以下にしてください。" };
    }
    return { ok: true as const, name, from, to, error: null as string | null };
  }, [editingClip, model.clips, maxFrame]);

  const submitClipEdit = (): void => {
    if (!editingClip || !clipValidation.ok) return;
    const { name, from, to } = clipValidation;
    const entry = { name, from, to, loop: editingClip.loop };
    const next =
      editingClip.index === null
        ? [...model.clips, entry]
        : model.clips.map((item, i) => (i === editingClip.index ? entry : item));
    edit(setClipsOp(next, editingClip.index === null ? `クリップ ${name} の追加` : `クリップ ${name} の編集`));
    setEditingClip(null);
  };

  const deleteEditingClip = (): void => {
    if (!editingClip || editingClip.index === null) return;
    const target = model.clips[editingClip.index];
    const next = model.clips.filter((_, i) => i !== editingClip.index);
    if (target && activeClip === target.name) ui.set({ activeClip: null });
    edit(setClipsOp(next, `クリップ ${target?.name ?? ""} の削除`));
    setEditingClip(null);
  };

  const playheadT = frameToNormTime(frame, model.canvas);
  const playheadPct = `${(playheadT * 100).toFixed(2)}%`;

  const timeFromClientX = (element: HTMLElement, clientX: number): number => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const scrubAt = (element: HTMLElement, clientX: number): void => {
    const t = timeFromClientX(element, clientX);
    ui.setPlaying(false);
    ui.setFrame(normTimeToFrame(t, model.canvas));
  };

  const onRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const target = rulerRef.current;
    if (!target || event.button !== 0) return;
    target.setPointerCapture(event.pointerId);
    scrubAt(target, event.clientX);
  };

  const onRulerPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const target = rulerRef.current;
    if (!target || !target.hasPointerCapture(event.pointerId)) return;
    scrubAt(target, event.clientX);
  };

  const onRulerPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const target = rulerRef.current;
    if (target?.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
  };

  const startBarDrag = (event: ReactPointerEvent<HTMLElement>, track: TimelineTrack, mode: TimelineDragMode, lane: HTMLDivElement | null): void => {
    if (!editable || !track.editable || !lane || event.button !== 0) return;
    if (track.kind === "tween" && !track.rawTween) return;
    if (track.kind === "keys") return;
    event.preventDefault();
    event.stopPropagation();

    const origStart = track.start;
    const origEnd = track.end;
    const initialT = timeFromClientX(lane, event.clientX);
    const anchorOffset = mode === "move" ? initialT - origStart : 0;
    let latest: [number, number] = [origStart, origEnd];

    const buildOp = (nextStart: number, nextEnd: number) => {
      if (track.kind === "particle") {
        const val = nextStart === 0 && !track.hasExplicitStart ? undefined : nextStart;
        return nodeValueOp(track.nodeId, "start", `${track.nodeId} 開始時刻`, val, false);
      }
      return nodeValueOp(track.nodeId, track.paramName, track.label, applyTweenTiming(track.rawTween!, nextStart, nextEnd), false);
    };

    setDrag({ kind: "span", trackId: track.id, start: origStart, end: origEnd });

    const onMove = (moveEvent: PointerEvent): void => {
      const targetT = timeFromClientX(lane, moveEvent.clientX);
      const next: [number, number] =
        track.kind === "particle"
          ? shiftParticleStart(track.particleSpan ?? 0, targetT, anchorOffset, model.canvas, moveEvent.shiftKey)
          : shiftTimelineSpan(origStart, origEnd, mode, targetT, anchorOffset, model.canvas, moveEvent.shiftKey);
      if (next[0] === latest[0] && next[1] === latest[1]) return;
      latest = next;
      setDrag({ kind: "span", trackId: track.id, start: next[0], end: next[1] });
      preview(buildOp(next[0], next[1]));
    };

    const finish = (commit: boolean): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDrag(null);
      if (commit && (latest[0] !== origStart || latest[1] !== origEnd)) {
        edit(buildOp(latest[0], latest[1]));
      } else {
        preview(null);
      }
    };

    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const startKeyDrag = (event: ReactPointerEvent<HTMLElement>, track: TimelineTrack, keyIndex: number, lane: HTMLDivElement | null): void => {
    if (!editable || !track.editable || !track.rawKeys || !lane || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const origTimes = [...track.keyTimes];
    let latestRaw = track.rawKeys;
    let latestTimes = origTimes;

    setDrag({ kind: "key", trackId: track.id, keyIndex, keyTimes: origTimes });

    const onMove = (moveEvent: PointerEvent): void => {
      const targetT = timeFromClientX(lane, moveEvent.clientX);
      const { nextRaw, nextTimes } = moveTimelineKey(track.rawKeys!, origTimes, keyIndex, targetT, model.canvas, moveEvent.shiftKey);
      if (nextTimes[keyIndex] === latestTimes[keyIndex]) return;
      latestRaw = nextRaw;
      latestTimes = nextTimes;
      setDrag({ kind: "key", trackId: track.id, keyIndex, keyTimes: nextTimes });
      preview(nodeValueOp(track.nodeId, track.paramName, track.label, nextRaw, false));
    };

    const finish = (commit: boolean): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDrag(null);
      if (commit && latestTimes[keyIndex] !== origTimes[keyIndex]) {
        edit(nodeValueOp(track.nodeId, track.paramName, track.label, latestRaw, false));
      } else {
        preview(null);
      }
    };

    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const startEventDrag = (event: ReactPointerEvent<HTMLElement>, index: number): void => {
    const ruler = rulerRef.current;
    const ev = model.events[index];
    if (!ev || !ruler || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const startX = event.clientX;
    const origFrame = ev.frame;
    let latestFrame = origFrame;
    let dragged = false;

    const replaceFrame = (nextFrame: number) =>
      model.events.map((item, i) => (i === index ? { ...item, frame: nextFrame } : item));

    const onMove = (moveEvent: PointerEvent): void => {
      if (!editable) return;
      if (!dragged && Math.abs(moveEvent.clientX - startX) < 4) return;
      dragged = true;
      const targetT = timeFromClientX(ruler, moveEvent.clientX);
      const nextFrame = normTimeToFrame(targetT, model.canvas);
      if (nextFrame === latestFrame) return;
      latestFrame = nextFrame;
      setDrag({ kind: "event", eventIndex: index, frame: nextFrame });
      preview(setEventsOp(replaceFrame(nextFrame), `イベント ${ev.name} の移動`));
    };

    const finish = (commit: boolean): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDrag(null);
      if (!dragged) {
        ui.setPlaying(false);
        ui.setFrame(origFrame);
        if (editable) {
          setEditingEvent({ index, name: ev.name, comment: ev.comment ?? "", frame: origFrame });
        }
        return;
      }
      if (commit && latestFrame !== origFrame) {
        edit(setEventsOp(replaceFrame(latestFrame), `イベント ${ev.name} の移動`));
      } else {
        preview(null);
      }
    };

    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const submitEventEdit = (): void => {
    if (!editingEvent) return;
    const name = editingEvent.name.trim();
    if (name === "") return;
    const comment = editingEvent.comment.trim();
    const entry = { frame: editingEvent.frame, name, ...(comment ? { comment } : {}) };
    const next =
      editingEvent.index === null
        ? [...model.events, entry]
        : model.events.map((item, i) => (i === editingEvent.index ? entry : item));
    edit(setEventsOp(next, editingEvent.index === null ? `イベント ${name} の追加` : `イベント ${name} の編集`));
    setEditingEvent(null);
  };

  const deleteEditingEvent = (): void => {
    if (!editingEvent || editingEvent.index === null) return;
    const target = model.events[editingEvent.index];
    const next = model.events.filter((_, i) => i !== editingEvent.index);
    edit(setEventsOp(next, `イベント ${target?.name ?? ""} の削除`));
    setEditingEvent(null);
  };

  const hasEditable = tracks.some((track) => track.editable);

  return (
    <div className="fx-tl" data-testid="timeline-panel" role="region" aria-label="タイミング一覧">
      <div className="fx-tl__head">
        <div className="fx-tl__meta" title={hasEditable ? "バー端・キーひし形・粒バー・イベント旗をドラッグして時刻を調整" : undefined}>
          <span className="fx-tl__title">タイミング（{tracks.length}）</span>
          {editable && (
            <button
              type="button"
              className="fx-tl__add-event"
              data-testid="tl-add-event"
              title={`現在のフレーム（f${frame}）にイベントを追加`}
              onClick={() => setEditingEvent({ index: null, name: "hit", comment: "", frame })}
            >
              + イベント
            </button>
          )}
        </div>
        <div
          ref={rulerRef}
          className="fx-tl__ruler"
          data-testid="tl-ruler"
          role="slider"
          aria-label="再生位置"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, model.canvas.frames - 1)}
          aria-valuenow={frame}
          tabIndex={0}
          onPointerDown={onRulerPointerDown}
          onPointerMove={onRulerPointerMove}
          onPointerUp={onRulerPointerUp}
          onPointerCancel={onRulerPointerUp}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              ui.step(-1);
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              ui.step(1);
            }
          }}
        >
          {RULER_TICKS.map((tick) => (
            <span key={tick} className={`fx-tl__tick${tick === 1 ? " fx-tl__tick--end" : ""}`} style={{ left: `${tick * 100}%` }}>
              <span>{tick}</span>
            </span>
          ))}
          {activeClipObj && (
            <span
              className="fx-tl__clip-span"
              data-testid="tl-active-clip-span"
              style={{
                left: `${(frameToNormTime(activeClipObj.from, model.canvas) * 100).toFixed(2)}%`,
                width: `${Math.max(2, (frameToNormTime(activeClipObj.to, model.canvas) - frameToNormTime(activeClipObj.from, model.canvas)) * 100).toFixed(2)}%`,
              }}
              aria-hidden="true"
            />
          )}
          {model.events.map((ev, index) => {
            const evFrame = drag?.kind === "event" && drag.eventIndex === index ? drag.frame : ev.frame;
            const leftPct = `${(frameToNormTime(evFrame, model.canvas) * 100).toFixed(2)}%`;
            return (
              <span
                key={`${ev.name}-${index}`}
                className={`fx-tl__event${drag?.kind === "event" && drag.eventIndex === index ? " fx-tl__event--dragging" : ""}`}
                data-testid={`tl-event-${index}`}
                style={{ left: leftPct }}
                title={`f${evFrame}: ${ev.name}${ev.comment ? ` — ${ev.comment}` : ""}（クリックで編集・ドラッグで移動）`}
                onPointerDown={(e) => startEventDrag(e, index)}
              >
                <span className="fx-tl__event-label">{ev.name}</span>
              </span>
            );
          })}
          <span className="fx-tl__playhead" style={{ left: playheadPct }} aria-hidden="true" />
        </div>
      </div>

      {energyMetrics.length > 0 && (() => {
        const n = energyMetrics.length;
        const maxCov = Math.max(0.05, ...energyMetrics.map((m) => m.coverage));
        const maxLum = Math.max(0.1, ...energyMetrics.map((m) => m.peakLuma));
        const xOf = (idx: number): number => (n <= 1 ? 50 : (idx / (n - 1)) * 100);
        const covPts = energyMetrics.map((m, i) => `${xOf(i).toFixed(2)},${(22 - (m.coverage / maxCov) * 19).toFixed(2)}`).join(" ");
        const areaPts = `0,22 ${covPts} 100,22`;
        const lumPts = energyMetrics.map((m, i) => `${xOf(i).toFixed(2)},${(22 - (m.peakLuma / maxLum) * 19).toFixed(2)}`).join(" ");
        const cur = energyMetrics[Math.min(n - 1, Math.max(0, frame))];
        return (
          <div className="fx-tl__spark-row" data-testid="timeline-sparkline">
            <div className="fx-tl__spark-label" title="フレーム別の可視面積（面）と最大輝度（線）">
              <span>エネルギー</span>
              {cur && (
                <span className="fx-mono fx-tl__spark-val">
                  {Math.round(cur.coverage * 100)}%
                </span>
              )}
            </div>
            <div
              className="fx-tl__spark-track"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                scrubAt(e.currentTarget, e.clientX);
              }}
            >
              <svg className="fx-tl__spark-svg" viewBox="0 0 100 24" preserveAspectRatio="none" aria-label="フレーム別エネルギー波形">
                <polygon className="fx-tl__spark-area" points={areaPts} />
                <polyline className="fx-tl__spark-cov" points={covPts} />
                <polyline className="fx-tl__spark-lum" points={lumPts} />
              </svg>
              <span className="fx-tl__playhead" style={{ left: playheadPct }} aria-hidden="true" />
            </div>
          </div>
        );
      })()}

      {audioClip && (
        <div className="fx-tl__spark-row fx-tl__wave-row" data-testid="timeline-waveform">
          <div className="fx-tl__spark-label" title={`読み込み済み SE: ${audioClip.name} (${audioClip.durationSec.toFixed(2)}s)`}>
            <span className="fx-tl__name">音声 {audioClip.name}</span>
            <span className="fx-mono fx-tl__spark-val">{audioClip.durationSec.toFixed(2)}s</span>
          </div>
          <div
            className="fx-tl__spark-track"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              scrubAt(e.currentTarget, e.clientX);
            }}
          >
            <svg className="fx-tl__spark-svg" viewBox="0 0 100 24" preserveAspectRatio="none" aria-label="読み込み済み音声の波形">
              {audioClip.peaks.map((amp, i) => {
                const x = (i / Math.max(1, audioClip.peaks.length)) * 100;
                const w = 100 / Math.max(1, audioClip.peaks.length) - 0.35;
                const h = Math.max(1, amp * 20);
                return <rect key={i} className="fx-tl__wave-bar" x={x} y={12 - h / 2} width={Math.max(0.5, w)} height={h} />;
              })}
            </svg>
            <span className="fx-tl__playhead" style={{ left: playheadPct }} aria-hidden="true" />
          </div>
        </div>
      )}

      <div className="fx-tl__subbar" data-testid="tl-clips-durations">
        <div className="fx-tl__subgroup" role="group" aria-label="クリップ区間">
          <span className="fx-tl__sublabel">クリップ</span>
          <button
            type="button"
            className="fx-tl__pill"
            data-testid="tl-clip-all"
            aria-pressed={activeClip === null}
            onClick={() => ui.set({ activeClip: null })}
          >
            全体
          </button>
          {model.clips.map((clip, index) => (
            <span key={clip.name} className="fx-tl__clip-chip">
              <button
                type="button"
                className="fx-tl__pill"
                data-testid={`tl-clip-${clip.name}`}
                aria-pressed={activeClip === clip.name}
                title={`f${clip.from}〜f${clip.to}${clip.loop ? "（ループ）" : ""} を区間再生（もう一度押すと全体へ戻る）`}
                onClick={() => {
                  const next = activeClip === clip.name ? null : clip.name;
                  ui.set({ activeClip: next });
                  if (next !== null) ui.setFrame(clip.from);
                }}
              >
                {clip.name}
                <span className="fx-tl__pill-range">
                  {clip.from}–{clip.to}
                </span>
              </button>
              {editable && (
                <button
                  type="button"
                  className="fx-tl__pill-edit"
                  aria-label={`クリップ ${clip.name} を編集`}
                  onClick={() => setEditingClip({ index, name: clip.name, from: String(clip.from), to: String(clip.to), loop: clip.loop })}
                >
                  ✎
                </button>
              )}
            </span>
          ))}
          {editable && (
            <button
              type="button"
              className="fx-tl__add-event"
              data-testid="tl-add-clip"
              onClick={() => {
                const used = new Set(model.clips.map((c) => c.name));
                const defaults = ["intro", "loop", "outro"];
                let fresh = defaults.find((d) => !used.has(d)) ?? "";
                if (!fresh) {
                  for (let n = 1; ; n++) {
                    if (!used.has(`clip${n}`)) {
                      fresh = `clip${n}`;
                      break;
                    }
                  }
                }
                setEditingClip({
                  index: null,
                  name: fresh,
                  from: String(frame),
                  to: String(Math.min(model.canvas.frames - 1, frame + Math.max(1, Math.floor(model.canvas.frames / 4)))),
                  loop: fresh === "loop",
                });
              }}
            >
              + クリップ
            </button>
          )}
        </div>

        <div className="fx-tl__subgroup fx-tl__subgroup--right" role="group" aria-label="現在フレームのコマ尺">
          <span className="fx-tl__sublabel fx-mono">f{frame} コマ尺</span>
          {DURATION_PRESETS.map((mult) => (
            <button
              key={mult}
              type="button"
              className="fx-tl__pill fx-mono"
              data-testid={`tl-dur-${mult}`}
              aria-pressed={Math.abs(currentDuration - mult) < 0.01}
              disabled={!editable}
              onClick={() => setCurrentFrameDuration(mult)}
            >
              {mult}×
            </button>
          ))}
          {editable && hasCustomDurations && (
            <button
              type="button"
              className="fx-tl__add-event"
              data-testid="tl-dur-reset"
              title="全フレームのコマ尺を 1× に戻す"
              onClick={() => edit(setFrameDurationsOp(undefined, "コマ尺を均等に戻す"))}
            >
              均等に戻す
            </button>
          )}
        </div>
      </div>

      {editingClip && (
        <form
          className="fx-tl__event-form"
          data-testid="tl-clip-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitClipEdit();
          }}
        >
          <input
            type="text"
            className="fx-inline-input fx-mono"
            data-testid="tl-clip-name-input"
            placeholder="クリップ名（例: intro, loop, outro）"
            value={editingClip.name}
            autoFocus
            onChange={(e) => setEditingClip({ ...editingClip, name: e.target.value })}
          />
          <label className="fx-tl__num-label">
            開始 f
            <input
              type="number"
              className="fx-inline-input fx-mono fx-tl__num-input"
              data-testid="tl-clip-from-input"
              min={0}
              max={maxFrame}
              value={editingClip.from}
              onChange={(e) => setEditingClip({ ...editingClip, from: e.target.value })}
            />
          </label>
          <label className="fx-tl__num-label">
            終了 f
            <input
              type="number"
              className="fx-inline-input fx-mono fx-tl__num-input"
              data-testid="tl-clip-to-input"
              min={0}
              max={maxFrame}
              value={editingClip.to}
              onChange={(e) => setEditingClip({ ...editingClip, to: e.target.value })}
            />
          </label>
          <label className="fx-tl__num-label">
            <input
              type="checkbox"
              checked={editingClip.loop}
              onChange={(e) => setEditingClip({ ...editingClip, loop: e.target.checked })}
            />
            ループ
          </label>
          <Button variant="primary" size="sm" type="submit" data-testid="tl-clip-save" disabled={!clipValidation.ok}>
            {editingClip.index === null ? "追加" : "更新"}
          </Button>
          {editingClip.index !== null && (
            <Button variant="ghost" size="sm" data-testid="tl-clip-delete" onClick={deleteEditingClip}>
              削除
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setEditingClip(null)}>
            閉じる
          </Button>
          {clipValidation.error && (
            <span className="fx-expr-err" role="status" data-testid="tl-clip-error">
              {clipValidation.error}
            </span>
          )}
        </form>
      )}

      {editingEvent && (
        <form
          className="fx-tl__event-form"
          data-testid="tl-event-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitEventEdit();
          }}
        >
          <span className="fx-caption fx-mono">f{editingEvent.frame}</span>
          <input
            type="text"
            className="fx-inline-input fx-mono"
            data-testid="tl-event-name-input"
            placeholder="イベント名（例: hit, se_slash）"
            value={editingEvent.name}
            autoFocus
            onChange={(e) => setEditingEvent({ ...editingEvent, name: e.target.value })}
          />
          <input
            type="text"
            className="fx-inline-input"
            placeholder="メモ（任意）"
            value={editingEvent.comment}
            onChange={(e) => setEditingEvent({ ...editingEvent, comment: e.target.value })}
          />
          <Button variant="primary" size="sm" type="submit" data-testid="tl-event-save" disabled={editingEvent.name.trim() === ""}>
            {editingEvent.index === null ? "追加" : "更新"}
          </Button>
          {editingEvent.index !== null && (
            <Button variant="ghost" size="sm" data-testid="tl-event-delete" onClick={deleteEditingEvent}>
              削除
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setEditingEvent(null)}>
            閉じる
          </Button>
        </form>
      )}

      {tracks.length === 0 ? (
        <p className="fx-tl__empty">このグラフには時間変化するパラメータ（tween・keys・粒）がありません。</p>
      ) : (
        <div className="fx-tl__rows">
          {tracks.map((track) => {
            const curveExpanded = track.isNumericCurve === true && expandedCurves.includes(track.id);
            return (
              <div key={track.id} className="fx-tl__track-wrap">
                <TimelineRow
                  track={track}
                  playheadPct={playheadPct}
                  activeDrag={drag && drag.kind !== "event" && drag.trackId === track.id ? drag : null}
                  editable={editable}
                  curveExpanded={curveExpanded}
                  onToggleCurve={() => toggleCurveExpanded(track.id)}
                  onJump={() => ui.set({ screen: "graph", selection: [track.nodeId], openPart: null })}
                  onBarDragStart={startBarDrag}
                  onKeyDragStart={startKeyDrag}
                />
                {curveExpanded && (
                  <TimelineCurveEditor
                    track={track}
                    playheadT={playheadT}
                    editable={editable}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TimelineRow({
  track,
  playheadPct,
  activeDrag,
  editable,
  curveExpanded,
  onToggleCurve,
  onJump,
  onBarDragStart,
  onKeyDragStart,
}: {
  track: TimelineTrack;
  playheadPct: string;
  activeDrag: Exclude<ActiveDrag, { kind: "event" }> | null;
  editable: boolean;
  curveExpanded: boolean;
  onToggleCurve: () => void;
  onJump: () => void;
  onBarDragStart: (event: ReactPointerEvent<HTMLElement>, track: TimelineTrack, mode: TimelineDragMode, lane: HTMLDivElement | null) => void;
  onKeyDragStart: (event: ReactPointerEvent<HTMLElement>, track: TimelineTrack, keyIndex: number, lane: HTMLDivElement | null) => void;
}): ReactNode {
  const laneRef = useRef<HTMLDivElement>(null);
  const keyTimes = activeDrag?.kind === "key" ? activeDrag.keyTimes : track.keyTimes;
  const start = activeDrag?.kind === "span" ? activeDrag.start : keyTimes.length > 0 ? Math.min(...keyTimes) : track.start;
  const end = activeDrag?.kind === "span" ? activeDrag.end : keyTimes.length > 0 ? Math.max(...keyTimes) : track.end;
  const widthPct = Math.max(0.8, (end - start) * 100);
  const canDragTween = editable && track.editable && track.kind === "tween";
  const canDragParticle = editable && track.editable && track.kind === "particle";
  const canDragKeys = editable && track.editable && track.kind === "keys";
  const rangeText = `${start.toFixed(2)}–${end.toFixed(2)}`;
  const tooltip = `${track.label}（${track.nodeType}） ${rangeText}${track.ease ? ` / ${track.ease}` : ""}`;

  return (
    <div className="fx-tl__row" data-testid={`tl-track-${track.nodeId}-${track.paramName}`}>
      <div className="fx-tl__label-wrap">
        {track.isNumericCurve ? (
          <button
            type="button"
            className={`fx-tl__curve-btn${curveExpanded ? " fx-tl__curve-btn--open" : ""}`}
            data-testid={`tl-curve-toggle-${track.nodeId}-${track.paramName}`}
            aria-expanded={curveExpanded}
            aria-label={`${track.label} のカーブエディタを${curveExpanded ? "閉じる" : "開く"}`}
            title={curveExpanded ? "カーブエディタを閉じる" : "カーブエディタを展開（値とイージングを直接編集）"}
            onClick={onToggleCurve}
          >
            {curveExpanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className="fx-tl__curve-spacer" aria-hidden="true" />
        )}
        <button type="button" className="fx-tl__label" title={`${track.nodeId} をグラフ画面で開く`} onClick={onJump}>
          <span className={`fx-tl__dot fx-tl__dot--${track.kind}`} aria-hidden="true" />
          <span className="fx-tl__name">{track.label}</span>
        </button>
      </div>
      <div ref={laneRef} className="fx-tl__lane">
        {RULER_TICKS.slice(1, -1).map((tick) => (
          <span key={tick} className="fx-tl__grid" style={{ left: `${tick * 100}%` }} aria-hidden="true" />
        ))}
        <span className="fx-tl__playhead" style={{ left: playheadPct }} aria-hidden="true" />
        <div
          className={`fx-tl__bar fx-tl__bar--${track.kind}${canDragTween || canDragParticle ? " fx-tl__bar--editable" : ""}${activeDrag?.kind === "span" ? " fx-tl__bar--dragging" : ""}`}
          style={{ left: `${start * 100}%`, width: `${widthPct}%` }}
          title={tooltip}
          onPointerDown={canDragTween || canDragParticle ? (event) => onBarDragStart(event, track, "move", laneRef.current) : undefined}
        >
          {canDragTween && (
            <>
              <span
                className="fx-tl__handle fx-tl__handle--start"
                data-testid={`tl-handle-start-${track.nodeId}-${track.paramName}`}
                title="開始時刻をドラッグ"
                onPointerDown={(event) => onBarDragStart(event, track, "start", laneRef.current)}
              />
              <span
                className="fx-tl__handle fx-tl__handle--end"
                data-testid={`tl-handle-end-${track.nodeId}-${track.paramName}`}
                title="終了時刻をドラッグ"
                onPointerDown={(event) => onBarDragStart(event, track, "end", laneRef.current)}
              />
            </>
          )}
          {canDragParticle && (
            <span
              className="fx-tl__handle fx-tl__handle--start fx-tl__handle--particle"
              data-testid={`tl-handle-start-${track.nodeId}-start`}
              title="パーティクル開始時刻をドラッグ"
              onPointerDown={(event) => onBarDragStart(event, track, "start", laneRef.current)}
            />
          )}
          {activeDrag?.kind === "span" && <span className="fx-tl__badge">{rangeText}</span>}
        </div>
        {keyTimes.map((kt, index) => (
          <span
            key={index}
            className={`fx-tl__key${canDragKeys ? " fx-tl__key--editable" : ""}${activeDrag?.kind === "key" && activeDrag.keyIndex === index ? " fx-tl__key--dragging" : ""}`}
            data-testid={canDragKeys ? `tl-key-${track.nodeId}-${track.paramName}-${index}` : undefined}
            style={{ left: `${kt * 100}%` }}
            title={`キー ${index + 1}（t=${kt.toFixed(2)}）${canDragKeys ? " — ドラッグで時刻移動" : ""}`}
            onPointerDown={canDragKeys ? (event) => onKeyDragStart(event, track, index, laneRef.current) : undefined}
          />
        ))}
        {activeDrag?.kind === "key" && (
          <span className="fx-tl__badge fx-tl__badge--key" style={{ left: `${(keyTimes[activeDrag.keyIndex] ?? 0) * 100}%` }}>
            t={(keyTimes[activeDrag.keyIndex] ?? 0).toFixed(2)}
          </span>
        )}
      </div>
    </div>
  );
}

const CURVE_SVG_H = 84;
const CURVE_PAD_TOP = 10;
const CURVE_PAD_BOT = 10;

/** 数値 tween / keys トラックの直下に展開する 2D インタラクティブ SVG カーブエディタ（Wave 19）。 */
function TimelineCurveEditor({
  track,
  playheadT,
  editable,
}: {
  track: TimelineTrack;
  playheadT: number;
  editable: boolean;
}): ReactNode {
  const { model, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);
  const [liveRaw, setLiveRaw] = useState<JsonObject | null>(null);
  const [draggingPt, setDraggingPt] = useState<number | null>(null);

  const kind = track.kind === "keys" ? "keys" : "tween";
  const baseRaw = kind === "keys" ? track.rawKeys : track.rawTween;
  const activeRaw = liveRaw ?? baseRaw;
  if (!activeRaw) return null;

  const points = extractCurveControlPoints(activeRaw, kind);
  const samples = evaluateTrackCurve(activeRaw, kind, 72);
  const bounds = track.valueBounds ?? { min: 0, max: 1, step: 0.01 };

  // 実際のカーブ値（overshoot 含む）も収まる縦レンジを決める。
  const allVals = [...samples.map((p) => p[1]), ...points.map((p) => p.v), bounds.min, bounds.max].filter(Number.isFinite);
  const vMin = Math.min(...allVals);
  const vMax = Math.max(...allVals);
  const span = vMax > vMin ? vMax - vMin : 1;

  const yPctOf = (v: number): number => {
    const norm = (v - vMin) / span;
    return CURVE_SVG_H - CURVE_PAD_BOT - norm * (CURVE_SVG_H - CURVE_PAD_TOP - CURVE_PAD_BOT);
  };

  const valueFromClientY = (svg: SVGSVGElement, clientY: number): number => {
    const rect = svg.getBoundingClientRect();
    if (rect.height <= 0) return vMin;
    const localY = ((clientY - rect.top) / rect.height) * CURVE_SVG_H;
    const norm = Math.max(0, Math.min(1, (CURVE_SVG_H - CURVE_PAD_BOT - localY) / (CURVE_SVG_H - CURVE_PAD_TOP - CURVE_PAD_BOT)));
    return vMin + norm * span;
  };

  const timeFromClientX = (svg: SVGSVGElement, clientX: number): number => {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const linePath = samples
    .map(([t, v], idx) => `${idx === 0 ? "M" : "L"} ${(t * 100).toFixed(2)} ${yPctOf(v).toFixed(2)}`)
    .join(" ");
  const baselineY = (CURVE_SVG_H - CURVE_PAD_BOT).toFixed(2);
  const areaPath = samples.length > 0 ? `${linePath} L 100 ${baselineY} L 0 ${baselineY} Z` : "";

  const currentEase = typeof activeRaw.ease === "string" ? activeRaw.ease : "linear";
  const easeInList = (TIMELINE_EASE_OPTIONS as readonly string[]).includes(currentEase);
  const limit = {
    ...(bounds.hardMin !== undefined ? { hardMin: bounds.hardMin } : {}),
    ...(bounds.hardMax !== undefined ? { hardMax: bounds.hardMax } : {}),
  };

  const startPointDrag = (event: ReactPointerEvent<HTMLElement>, index: number): void => {
    if (!editable || !svgRef.current || event.button !== 0 || !baseRaw) return;
    event.preventDefault();
    event.stopPropagation();
    const svg = svgRef.current;
    const origRaw = baseRaw;
    const origKeyTimes = points.map((p) => p.t);
    let latestRaw = origRaw;

    setDraggingPt(index);
    setLiveRaw(origRaw);

    const onMove = (moveEvent: PointerEvent): void => {
      const nextT = timeFromClientX(svg, moveEvent.clientX);
      const nextV = valueFromClientY(svg, moveEvent.clientY);
      const nextRaw =
        kind === "tween"
          ? applyTweenCurvePoint(origRaw, index === 0 ? "start" : "end", nextT, nextV, model.canvas, bounds.step, moveEvent.shiftKey, limit)
          : applyKeysCurvePoint(origRaw, origKeyTimes, index, nextT, nextV, model.canvas, bounds.step, moveEvent.shiftKey, limit).nextRaw;
      latestRaw = nextRaw;
      setLiveRaw(nextRaw);
      preview(nodeValueOp(track.nodeId, track.paramName, track.label, nextRaw, false));
    };

    const finish = (commit: boolean): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDraggingPt(null);
      setLiveRaw(null);
      if (commit && JSON.stringify(latestRaw) !== JSON.stringify(origRaw)) {
        edit(nodeValueOp(track.nodeId, track.paramName, track.label, latestRaw, false));
      } else {
        preview(null);
      }
    };

    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const onCurveDoubleClick = (event: ReactMouseEvent<SVGSVGElement>): void => {
    if (!editable || kind !== "keys" || !svgRef.current || !baseRaw) return;
    const entries = (Array.isArray(baseRaw.keys) ? baseRaw.keys : []) as RawKey[];
    const t = snapTime(timeFromClientX(svgRef.current, event.clientX), model.canvas, event.shiftKey);
    const v = snapValue(valueFromClientY(svgRef.current, event.clientY), bounds.step, event.shiftKey, limit);
    const inserted = insertKey(entries, points.map((p) => p.t), t, v);
    if (inserted.added) {
      edit(nodeValueOp(track.nodeId, track.paramName, track.label, { ...baseRaw, keys: inserted.keys }, false));
    }
  };

  const activePoint = draggingPt !== null ? points[draggingPt] : null;

  return (
    <div className="fx-tl__curve" data-testid={`tl-curve-${track.nodeId}-${track.paramName}`}>
      <div className="fx-tl__curve-ctrl">
        <div className="fx-tl__curve-range fx-mono">
          <span>max {formatNumber(vMax)}</span>
          <span>min {formatNumber(vMin)}</span>
        </div>
        <label className="fx-tl__curve-ease">
          <span>補間</span>
          <select
            className="fx-inline-select fx-mono"
            data-testid={`tl-curve-ease-${track.nodeId}-${track.paramName}`}
            disabled={!editable}
            value={easeInList ? currentEase : "linear"}
            onChange={(e) => {
              const next = applyTrackEase(activeRaw, kind, e.target.value as EaseName);
              edit(nodeValueOp(track.nodeId, track.paramName, track.label, next, false));
            }}
          >
            {TIMELINE_EASE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </label>
        <span className="fx-tl__curve-readout fx-mono">
          {activePoint ? `t=${activePoint.t.toFixed(2)} v=${formatNumber(activePoint.v)}` : kind === "keys" ? "点をドラッグ / ダブルクリック追加" : "始点・終点を 2D ドラッグ"}
        </span>
      </div>
      <div className="fx-tl__curve-lane">
        <svg
          ref={svgRef}
          className="fx-tl__curve-svg"
          viewBox={`0 0 100 ${CURVE_SVG_H}`}
          preserveAspectRatio="none"
          aria-label={`${track.label} の値カーブ`}
          onDoubleClick={onCurveDoubleClick}
        >
          <line x1={0} y1={CURVE_PAD_TOP} x2={100} y2={CURVE_PAD_TOP} className="fx-tl__curve-grid" vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={CURVE_SVG_H / 2} x2={100} y2={CURVE_SVG_H / 2} className="fx-tl__curve-grid fx-tl__curve-grid--mid" vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={CURVE_SVG_H - CURVE_PAD_BOT} x2={100} y2={CURVE_SVG_H - CURVE_PAD_BOT} className="fx-tl__curve-grid" vectorEffect="non-scaling-stroke" />
          {RULER_TICKS.slice(1, -1).map((tick) => (
            <line key={tick} x1={tick * 100} y1={0} x2={tick * 100} y2={CURVE_SVG_H} className="fx-tl__curve-grid" vectorEffect="non-scaling-stroke" />
          ))}
          {areaPath && <path d={areaPath} className={`fx-tl__curve-area fx-tl__curve-area--${kind}`} />}
          {linePath && <path d={linePath} className={`fx-tl__curve-path fx-tl__curve-path--${kind}`} vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="fx-tl__playhead" style={{ left: `${(playheadT * 100).toFixed(2)}%` }} aria-hidden="true" />
        {points.map((pt, idx) => (
          <button
            key={idx}
            type="button"
            className={`fx-tl__curve-pt fx-tl__curve-pt--${kind}${draggingPt === idx ? " fx-tl__curve-pt--dragging" : ""}`}
            data-testid={`tl-curve-pt-${track.nodeId}-${track.paramName}-${idx}`}
            style={{
              left: `${(pt.t * 100).toFixed(2)}%`,
              top: `${((yPctOf(pt.v) / CURVE_SVG_H) * 100).toFixed(2)}%`,
            }}
            disabled={!editable}
            aria-label={`${track.label} の制御点 ${idx + 1}（t=${pt.t.toFixed(2)}, 値=${formatNumber(pt.v)}）`}
            title={`t=${pt.t.toFixed(2)}, 値=${formatNumber(pt.v)}（ドラッグで時刻と値を同時調整・Shift で自由）`}
            onPointerDown={(e) => startPointDrag(e, idx)}
          />
        ))}
      </div>
    </div>
  );
}
