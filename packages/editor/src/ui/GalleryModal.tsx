// フォルダ内エフェクト一覧ギャラリー（読み取り専用のオーバーレイモーダル）。
// 同じフォルダにある *.fx.json を一覧し、WebGL2 で 1 フレームずつサムネイルを描いて、クリックで切り替える。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { compileGraph, parseJson, registry, type EditorPresetSummary, type GalleryFileEntry } from "@fxgraph/core";
import { Renderer, type SourceImage } from "@fxgraph/core/render";
import { Badge, Button, Icon } from "../aizome/components";
import { decodeEncodedImage } from "../preview/engine";
import type { CreateFileRequest, Transport } from "../sync/transport";
import { ImageCanvas } from "./common";
import { useUi } from "./state";

/** 奥の層（back）と手前の層（front）をアルファ合成する。 */
function compositeLayers(bottom: Uint8Array, top: Uint8Array): Uint8Array {
  const out = new Uint8Array(bottom.length);
  for (let i = 0; i < bottom.length; i += 4) {
    const ta = top[i + 3]! / 255;
    if (ta <= 0) {
      out[i] = bottom[i]!;
      out[i + 1] = bottom[i + 1]!;
      out[i + 2] = bottom[i + 2]!;
      out[i + 3] = bottom[i + 3]!;
      continue;
    }
    if (ta >= 1) {
      out[i] = top[i]!;
      out[i + 1] = top[i + 1]!;
      out[i + 2] = top[i + 2]!;
      out[i + 3] = 255;
      continue;
    }
    const ba = bottom[i + 3]! / 255;
    const oa = ta + ba * (1 - ta);
    if (oa <= 0) continue;
    const inv = 1 / oa;
    out[i] = Math.round((top[i]! * ta + bottom[i]! * ba * (1 - ta)) * inv);
    out[i + 1] = Math.round((top[i + 1]! * ta + bottom[i + 1]! * ba * (1 - ta)) * inv);
    out[i + 2] = Math.round((top[i + 2]! * ta + bottom[i + 2]! * ba * (1 - ta)) * inv);
    out[i + 3] = Math.round(oa * 255);
  }
  return out;
}

export function GalleryModal({
  currentFile,
  transport,
  onPick,
  onCreate,
  onClose,
}: {
  currentFile: string;
  transport: Transport;
  onPick: (name: string) => void;
  onCreate?: (req: CreateFileRequest) => Promise<string | null>;
  onClose: () => void;
}): ReactNode {
  const { background } = useUi();
  const [files, setFiles] = useState<GalleryFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [thumbs, setThumbs] = useState<ReadonlyMap<string, ImageData>>(() => new Map());
  const [createOpen, setCreateOpen] = useState(false);
  const [createSource, setCreateSource] = useState<"current" | "preset">("current");
  const [createName, setCreateName] = useState(() => `${currentFile.replace(/\.fx\.json$/, "")}-copy.fx.json`);
  const [presets, setPresets] = useState<EditorPresetSummary[] | null>(null);
  const [selectedPreset, setSelectedPreset] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!createOpen || presets !== null || !transport.presets) return;
    let cancelled = false;
    transport.presets().then(
      (res) => {
        if (cancelled) return;
        setPresets(res.presets);
        if (res.presets.length > 0 && selectedPreset === "") {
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
  }, [createOpen, presets, selectedPreset, transport]);

  const handleCreateSubmit = async (): Promise<void> => {
    if (!onCreate) return;
    const trimmed = createName.trim();
    if (!trimmed) {
      setCreateError("ファイル名を入力してください。");
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    const err = await onCreate({
      name: trimmed,
      source: createSource,
      ...(createSource === "preset" ? { preset: selectedPreset } : {}),
    });
    setCreateBusy(false);
    if (err !== null) {
      setCreateError(err);
      return;
    }
    onClose();
  };

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    if (!transport.gallery) {
      setError("この環境ではフォルダ一覧を取得できません。");
      return;
    }
    transport.gallery().then(
      (res) => {
        if (!cancelled) setFiles(res.files);
      },
      (err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [transport]);

  // 1 つのオフスクリーン WebGL2 キャンバスを使い回して、各ファイルの代表フレームを順番に描く。
  useEffect(() => {
    if (!files || files.length === 0) return;
    let cancelled = false;
    let index = 0;
    let raf = 0;
    const canvas = document.createElement("canvas");
    let renderer: Renderer | null = null;
    let prevW = 0;
    let prevH = 0;
    const drawn = new Map<string, ImageData>();

    const cleanup = (): void => {
      renderer?.dispose();
      renderer = null;
    };

    // WebP の展開が非同期なので、待っている間に閉じられることがある。閉じた後は、レンダラを作らず、描かない。
    const step = async (): Promise<void> => {
      const started = performance.now();
      let added = false;
      while (!cancelled && index < files.length && performance.now() - started < 16) {
        const entry = files[index++]!;
        if (!entry.text || entry.errors > 0) continue;
        try {
          const parsed = parseJson(entry.text);
          if (parsed.value === undefined) continue;
          const compiled = compileGraph(parsed.value, registry, {
            image: (path) => {
              const img = entry.images[path];
              return img
                ? { width: img.width, height: img.height, ...(img.frames !== undefined ? { frames: img.frames } : {}) }
                : { error: `画像 "${path}" が見つかりません。` };
            },
          });
          const graph = compiled.graph;
          if (!graph) continue;
          const sources = new Map<string, SourceImage>();
          for (const [path, encoded] of Object.entries(entry.images)) {
            sources.set(path, await decodeEncodedImage(encoded));
          }
          if (cancelled) return;
          const { width, height, frames } = graph.canvas;
          if (renderer && prevW === width && prevH === height) {
            renderer.setGraph(graph, sources);
          } else {
            // 作れなかったとき（画像が大きすぎるなど）に、破棄したレンダラを、次のファイルで使わないようにする。
            cleanup();
            renderer = new Renderer(canvas, graph, registry, sources);
            prevW = width;
            prevH = height;
          }
          const sampleFrame = frames <= 1 ? 0 : Math.min(frames - 1, Math.floor(frames * 0.45));
          const layers = renderer.renderLayers(sampleFrame);
          const pixels = layers.back ? compositeLayers(layers.back, layers.front) : layers.front;
          drawn.set(entry.name, new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height));
          added = true;
        } catch {
          // 個別ファイルの描画失敗はスキップして残りを描く。
        }
      }
      if (cancelled) return;
      if (added) setThumbs(new Map(drawn));
      if (index < files.length) {
        raf = requestAnimationFrame(() => void step());
      } else {
        cleanup();
      }
    };

    raf = requestAnimationFrame(() => void step());
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      cleanup();
    };
  }, [files]);

  const filtered = useMemo(() => {
    if (!files) return [];
    const q = query.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.name.toLowerCase().includes(q) || f.description.toLowerCase().includes(q));
  }, [files, query]);

  return (
    <div
      className="fx-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fx-modal fx-gallery-modal" role="dialog" aria-label="フォルダ一覧" data-testid="gallery-modal">
        <div className="fx-gallery-modal__head">
          <h2>フォルダ内のエフェクト一覧</h2>
          {files && <span className="fx-caption">{files.length} 件</span>}
          <span className="fx-grow" />
          {onCreate && transport.createFile && (
            <Button
              variant={createOpen ? "secondary" : "ghost"}
              size="sm"
              iconStart="plus"
              data-testid="gallery-new-btn"
              onClick={() => {
                setCreateOpen((open) => !open);
                setCreateError(null);
              }}
            >
              新規・複製
            </Button>
          )}
          <div className="fx-gallery-modal__search">
            <Icon name="search" size={14} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              placeholder="ファイル名・説明で絞り込み…"
              aria-label="ファイルを絞り込み"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        {createOpen && (
          <form
            className="fx-gallery-create"
            data-testid="gallery-create-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateSubmit();
            }}
          >
            <div className="fx-segment" role="group" aria-label="作成方法">
              <button type="button" aria-pressed={createSource === "current"} onClick={() => setCreateSource("current")}>
                現在を複製
              </button>
              <button
                type="button"
                aria-pressed={createSource === "preset"}
                data-testid="gallery-source-preset"
                onClick={() => setCreateSource("preset")}
              >
                プリセットから
              </button>
            </div>
            {createSource === "preset" && (
              <select
                className="fx-inline-select"
                aria-label="プリセットを選択"
                data-testid="gallery-preset-select"
                value={selectedPreset}
                onChange={(e) => setSelectedPreset(e.target.value)}
              >
                {(presets ?? []).map((p) => {
                  const kindLabel = p.kind === "preset" ? "プリセット" : p.kind === "recipe" ? "レシピ" : "スプライト";
                  return (
                    <option key={`${p.kind}:${p.name}`} value={`${p.kind}:${p.name}`}>
                      [{kindLabel}] {p.name} — {p.description}
                    </option>
                  );
                })}
              </select>
            )}
            <input
              type="text"
              className="fx-inline-input fx-mono"
              data-testid="gallery-new-name"
              placeholder="new-effect.fx.json"
              aria-label="新しいファイル名"
              value={createName}
              onChange={(e) => {
                setCreateName(e.target.value);
                setCreateError(null);
              }}
            />
            <Button variant="primary" size="sm" type="submit" data-testid="gallery-create-submit" disabled={createBusy}>
              {createBusy ? "作成中…" : "作成して開く"}
            </Button>
            {createError && <span className="fx-caption fx-text-danger">{createError}</span>}
          </form>
        )}
        <div className="fx-gallery-modal__body">
          {error && <p className="fx-caption fx-gallery-modal__empty">{error}</p>}
          {!error && files === null && <p className="fx-caption fx-gallery-modal__empty">読み込んでいます…</p>}
          {!error && files !== null && filtered.length === 0 && <p className="fx-caption fx-gallery-modal__empty">一致するグラフがありません。</p>}
          {!error && filtered.length > 0 && (
            <div className="fx-gallery-grid">
              {filtered.map((entry) => {
                const active = entry.name === currentFile;
                const thumb = thumbs.get(entry.name);
                return (
                  <button
                    key={entry.name}
                    type="button"
                    className={`fx-gallery-card${active ? " fx-gallery-card--active" : ""}`}
                    data-testid={`gallery-card-${entry.name}`}
                    aria-current={active ? "true" : undefined}
                    onClick={() => {
                      onPick(entry.name);
                      onClose();
                    }}
                  >
                    <div className="fx-gallery-card__thumb" data-background={background}>
                      {thumb ? (
                        <ImageCanvas image={thumb} className="fx-gallery-card__canvas" />
                      ) : entry.errors > 0 ? (
                        <span className="fx-caption">エラー</span>
                      ) : (
                        <span className="fx-caption">描画中…</span>
                      )}
                      {active && (
                        <span className="fx-gallery-card__current">表示中</span>
                      )}
                    </div>
                    <div className="fx-gallery-card__meta">
                      <div className="fx-gallery-card__title">
                        <span className="fx-mono fx-gallery-card__name">{entry.name}</span>
                        {entry.errors > 0 ? (
                          <Badge tone="danger" dot>
                            エラー {entry.errors}
                          </Badge>
                        ) : entry.warnings > 0 ? (
                          <Badge>警告 {entry.warnings}</Badge>
                        ) : null}
                      </div>
                      {entry.description && <p className="fx-gallery-card__desc">{entry.description}</p>}
                      <span className="fx-gallery-card__spec fx-mono">
                        {entry.width > 0 ? `${entry.width}×${entry.height}・${entry.frames}f・${entry.fps}fps` : "読込エラー"}
                        {entry.loop ? "・loop" : ""}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
