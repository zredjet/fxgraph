// 画面の全体（SPEC 14.1「画面の設計」）。上部のバーで、「調整」と「グラフ」の 2 画面を切り替える。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { lintGraphText, registry, type ImageEntry, type Issue, type LintIssue } from "@fxgraph/core";
import { parametrizeGraph, setGraphParamValue } from "@fxgraph/core/edit";
import type { SourceImage } from "@fxgraph/core/render";
import { Alert, Badge, Button, Icon } from "../aizome/components";
import { buildModel, issueInner, issueNode, issuePart, type GraphModel, type ShadowGraph } from "../model/graph";
import { cleanGraphOp, parametrizeGraphOp } from "../model/ops";
import { shadowText } from "../model/parts";
import { decodeEncodedImage } from "../preview/engine";
import type { DocState, EditOp, Notice } from "../sync/document";
import type { Transport } from "../sync/transport";
import { Layer, useLayer } from "./common";
import { GalleryModal } from "./GalleryModal";
import { GraphScreen } from "./GraphScreen";
import { EMPTY_AI_REVIEW_DRAFT, EditorContext, SessionContext, useEditor, useUi, type Editor, type Session } from "./state";
import { TuneScreen } from "./TuneScreen";

/**
 * グラフが読み込む画像の内容を取ってくる。全部そろうまでは null。
 * 内容はキー（ハッシュ）で覚えておき、同じ画像を 2 度は取らない。
 */
function useImages(transport: Transport, entries: Record<string, ImageEntry>): ReadonlyMap<string, SourceImage> | null {
  const [cache] = useState(() => new Map<string, SourceImage>());
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    let cancelled = false;
    for (const entry of Object.values(entries)) {
      if (!("key" in entry) || cache.has(entry.key)) continue;
      const { key } = entry;
      transport
        .image(key)
        .then((image) => decodeEncodedImage(image))
        .then(
          (decoded) => {
            cache.set(key, decoded);
            if (!cancelled) setLoaded((count) => count + 1);
          },
          () => undefined,
        );
    }
    return () => {
      cancelled = true;
    };
  }, [cache, entries, transport]);

  return useMemo(() => {
    const result = new Map<string, SourceImage>();
    for (const [path, entry] of Object.entries(entries)) {
      if (!("key" in entry)) continue;
      const image = cache.get(entry.key);
      if (!image) return null;
      result.set(path, image);
    }
    return result;
    // loaded は、画像を取り終えるたびに作り直すために依存に入れている。
  }, [cache, entries, loaded]);
}

export function App({ editor, transport }: { editor: Editor; transport: Transport }): ReactNode {
  const doc = useSyncExternalStore(editor.doc.subscribe, editor.doc.getState);
  // 点をドラッグして動かしている間の、試しの編集。ファイルには書かず、画面とプレビューだけを変える（SPEC 14.3）。
  const [draft, setDraft] = useState<EditOp | null>(null);
  const text = useMemo(() => {
    if (!draft || !doc.editable) return doc.text;
    try {
      return draft.apply(doc.text);
    } catch {
      return doc.text;
    }
  }, [draft, doc.text, doc.editable]);
  const model = useMemo(() => (text === "" ? null : buildModel(text, doc.images)), [text, doc.images]);
  const images = useImages(transport, doc.images);
  const compareBefore = useSyncExternalStore(editor.ui.subscribe, () => editor.ui.getState().compareBefore);
  const activeVariant = useSyncExternalStore(editor.ui.subscribe, () => editor.ui.getState().activeVariant);
  const activeClip = useSyncExternalStore(editor.ui.subscribe, () => editor.ui.getState().activeClip);
  const beforeEntries = useMemo(() => doc.beforeExternalImages ?? {}, [doc.beforeExternalImages]);
  const beforeImages = useImages(transport, beforeEntries);
  const beforeModel = useMemo(
    () => (compareBefore && doc.beforeExternalText !== null ? buildModel(doc.beforeExternalText, doc.beforeExternalImages ?? doc.images) : null),
    [compareBefore, doc.beforeExternalText, doc.beforeExternalImages, doc.images],
  );

  // 比較対象（外部変更前のスナップショット）がなくなったら、比較表示を外す。
  useEffect(() => {
    if (doc.beforeExternalText === null && editor.ui.getState().compareBefore) {
      editor.ui.set({ compareBefore: false });
    }
  }, [doc.beforeExternalText, editor.ui]);

  // 選択中バリアントがファイルから消えたら、既定表示へ戻す。
  useEffect(() => {
    if (activeVariant !== null && model && !model.variants.some((v) => v.name === activeVariant)) {
      editor.ui.set({ activeVariant: null });
    }
    if (model && model.variants.length === 0 && editor.ui.getState().variantMatrix) {
      editor.ui.set({ variantMatrix: false });
    }
  }, [activeVariant, model, editor.ui]);

  // 選択中クリップの区間を再生ループへ反映する（ファイルから消えたら全体再生へ戻す）。
  useEffect(() => {
    if (activeClip === null || !model) {
      editor.ui.setClipRange(null);
      return;
    }
    const found = model.clips.find((c) => c.name === activeClip);
    if (!found) {
      editor.ui.set({ activeClip: null });
      editor.ui.setClipRange(null);
      return;
    }
    editor.ui.setClipRange([found.from, found.to]);
  }, [activeClip, model, editor.ui]);

  // バリアントプレビュー中（ファイルは書き換えず、メモリ上だけ上書きしてコンパイルする）。
  const variantCompiled = useMemo(() => {
    if (activeVariant === null || !model) return null;
    const variant = model.variants.find((v) => v.name === activeVariant);
    if (!variant) return null;
    let patched = text;
    for (const [paramName, value] of Object.entries(variant.overrides)) {
      try {
        patched = setGraphParamValue(patched, paramName, value);
      } catch {
        // 削除済みパラメータ等は無視して残りを適用する。
      }
    }
    return buildModel(patched, doc.images)?.compiled ?? null;
  }, [activeVariant, model, text, doc.images]);

  // どこでも使っていない部品を開いている間は、絵を出すために、部品を使うノードを仮に追加したグラフを描く（SPEC 14.5）。
  // 追加したノードは、出力につながらないので、最終の絵は変わらない。ファイルには書かない。
  const opened = useSyncExternalStore(editor.ui.subscribe, () => editor.ui.getState().openPart?.part ?? null);
  const shadow = useMemo<ShadowGraph | null>(() => {
    const part = opened === null ? undefined : model?.parts.find((candidate) => candidate.name === opened);
    if (!part || part.uses.length > 0) return null;
    const stand = shadowText(text, part.name, part.inputs);
    return stand ? { part: part.name, site: stand.site, sources: stand.sources, compiled: buildModel(stand.text, doc.images)?.compiled ?? null } : null;
  }, [opened, model, text, doc.images]);

  // 検証を通ったグラフだけを、プレビューへ渡す。通らない間は、直前に描けた絵のまま。
  // 外部変更前との比較がオンの間は、外部変更前のコンパイル済みグラフを描く（ファイルは変えない）。
  useLayoutEffect(() => {
    if (compareBefore && beforeModel?.compiled) {
      const useImgs = doc.beforeExternalImages ? beforeImages : images;
      if (!useImgs) return;
      editor.engine.setGraph(beforeModel.compiled, useImgs);
      editor.ui.setTiming(beforeModel.compiled.canvas.frames, beforeModel.compiled.canvas.fps, beforeModel.compiled.canvas.frameDurations);
      return;
    }
    const graph = variantCompiled ?? shadow?.compiled ?? model?.compiled;
    if (!graph || !images) return;
    editor.engine.setGraph(graph, images);
    editor.ui.setTiming(graph.canvas.frames, graph.canvas.fps, graph.canvas.frameDurations);
  }, [editor, model, shadow, variantCompiled, images, compareBefore, beforeModel, beforeImages, doc.beforeExternalImages]);

  // ファイル自体が切り替わったときだけ、ドキュメント固有の UI 状態（座標ピン・AI 下書き・Sim 可視化）をリセットする。
  // 調整↔グラフ画面タブの往復では維持される。
  const prevDocPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevDocPathRef.current !== null && prevDocPathRef.current !== doc.path) {
      editor.ui.set({
        reviewPinMode: false,
        reviewPins: [],
        reviewDraft: EMPTY_AI_REVIEW_DRAFT,
        simDebugLayer: "off",
        simDebugNodeId: null,
      });
    }
    prevDocPathRef.current = doc.path;
  }, [doc.path, editor.ui]);

  // --ref で渡された参照キャラを、起動時に 1 回だけプレビューへ反映する。
  const refApplied = useRef(false);
  useEffect(() => {
    if (refApplied.current || !doc.ref) return;
    refApplied.current = true;
    if (doc.ref.kind === "silhouette") {
      editor.ui.set({ refMode: "silhouette" });
    } else {
      editor.ui.set({
        refMode: "custom",
        refCustom: {
          name: doc.ref.name,
          url: `/api/ref/${doc.ref.key}`,
          width: doc.ref.width,
          height: doc.ref.height,
          ...(doc.ref.frameKeys && doc.ref.frameKeys.length > 1
            ? { frameUrls: doc.ref.frameKeys.map((k) => `/api/ref/${k}`) }
            : {}),
        },
      });
    }
  }, [doc.ref, editor.ui]);

  const edit = useCallback(
    (op: EditOp): string | null => {
      setDraft(null);
      try {
        editor.doc.edit(op);
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    [editor],
  );
  const session = useMemo<Session | null>(
    () => (model ? { model, images, editable: doc.editable, edit, preview: setDraft, shadow, transport } : null),
    [model, images, doc.editable, edit, shadow, transport],
  );

  return (
    <EditorContext.Provider value={editor}>
      <div className="fx-app" data-phase={doc.phase} data-sync={doc.sync}>
        <TopBar doc={doc} model={model} transport={transport} />
        <Banners doc={doc} hasContent={model !== null} />
        {session ? (
          <SessionContext.Provider value={session}>
            <Screens key={doc.path} />
          </SessionContext.Provider>
        ) : (
          <main className="fx-main">{doc.phase === "loading" && <p className="fx-empty">読み込んでいます。</p>}</main>
        )}
        <Notices notices={doc.notices} canCompare={doc.beforeExternalText !== null} />
      </div>
    </EditorContext.Provider>
  );
}

function Screens(): ReactNode {
  const { screen } = useUi();
  return screen === "tune" ? <TuneScreen /> : <GraphScreen />;
}

// ---- 上部のバー ----

function TopBar({ doc, model, transport }: { doc: DocState; model: GraphModel | null; transport: Transport }): ReactNode {
  const { ui, doc: store } = useEditor();
  const { screen, theme } = useUi();
  const warnings = model ? model.issues.length - model.errors.length : 0;
  const errors = model?.errors.length ?? 0;
  const problems = useLayer();
  const lintMenu = useLayer();
  const fileMenu = useLayer();
  const historyMenu = useLayer();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const lintIssues = useMemo<LintIssue[]>(
    () => (doc.text && model ? lintGraphText(doc.text, registry).issues.filter((i) => i.code.startsWith("L_")) : []),
    [doc.text, model],
  );
  const lintWarnCount = useMemo(() => lintIssues.filter((i) => i.severity === "warning" || i.severity === "error").length, [lintIssues]);
  const canParametrize = useMemo(() => {
    if (!doc.text || !doc.editable || errors > 0) return false;
    try {
      return parametrizeGraph(doc.text, registry).promoted.length > 0;
    } catch {
      return false;
    }
  }, [doc.text, doc.editable, errors]);

  // 元に戻す、やり直すのキー。入力欄の中では、欄の中の文字を戻す（ブラウザの動き）。
  // あわせてプレビュー再生のショートカット（Space で再生/停止、←/→ または ,/. でコマ送り、Home/End で先頭/末尾）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const inText = target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        if (inText) return;
        event.preventDefault();
        if (event.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || inText) return;
      if (target?.closest('[role="slider"], [role="menu"], [role="dialog"], .fx-plot, .fx-band')) return;

      const key = event.key;
      if (key === " " || event.code === "Space") {
        if (target?.closest('button:not(.fx-frame), a, [role="button"], [role="switch"], [role="menuitem"], [role="menuitemradio"]')) return;
        event.preventDefault();
        ui.setPlaying(!ui.getState().playing);
        return;
      }
      if (key === "," || key === ".") {
        event.preventDefault();
        ui.step(key === "," ? -1 : 1);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        if (target?.closest(".react-flow__node")) return;
        event.preventDefault();
        ui.step(key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (key === "Home" || key === "End") {
        const frames = model?.compiled?.canvas.frames ?? model?.canvas.frames ?? 1;
        event.preventDefault();
        ui.setPlaying(false);
        ui.setFrame(key === "Home" ? 0 : Math.max(0, frames - 1));
        return;
      }
      if (key === "?") {
        event.preventDefault();
        setShortcutsOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [store, ui, model]);

  const syncText = !doc.editable ? "編集できません" : doc.sync === "synced" ? "ファイルと同期済み" : doc.sync === "saving" ? "書き込んでいます" : "サーバーに接続できません";

  return (
    <header className="fx-bar">
      <span className="fx-bar__name">fxgraph</span>
      <div className="fx-bar__tabs" role="group" aria-label="画面">
        <button type="button" className="fx-bar__tab" aria-pressed={screen === "tune"} onClick={() => ui.set({ screen: "tune" })}>
          調整
        </button>
        <button type="button" className="fx-bar__tab" aria-pressed={screen === "graph"} onClick={() => ui.set({ screen: "graph" })}>
          グラフ
        </button>
      </div>
      <span className="fx-bar__rule" />
      {doc.files.length > 1 ? (
        <>
          <button
            type="button"
            ref={fileMenu.setAnchor}
            className="fx-bar__file fx-bar__file-btn"
            aria-label="ファイルを切り替え"
            aria-haspopup="menu"
            aria-expanded={fileMenu.open}
            onClick={() => fileMenu.setOpen(!fileMenu.open)}
          >
            <span>{doc.name}</span>
            <Icon name="chevron-down" size={14} />
          </button>
          <button
            type="button"
            className="fx-bar__file-btn"
            aria-label="フォルダ一覧"
            data-testid="open-gallery"
            title="同じフォルダのエフェクト一覧・新規作成"
            onClick={() => setGalleryOpen(true)}
          >
            一覧
          </button>
          {fileMenu.open && (
            <Layer anchor={fileMenu.anchor} align="start" onClose={() => fileMenu.setOpen(false)}>
              <div className="fx-menu fx-file-menu" role="menu" aria-label="ファイルを切り替え">
                {doc.files.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className="fx-menu__item fx-mono"
                    role="menuitemradio"
                    aria-checked={name === doc.name}
                    onClick={() => {
                      fileMenu.setOpen(false);
                      if (name === doc.name) return;
                      ui.set({ selection: [], openPart: null, graphView: null, frame: 0, compareBefore: false, activeVariant: null, activeClip: null, variantMatrix: false, playtest: false, pinnedNode: null, seamCheck: false, tileCheck: false, reviewPinMode: false, reviewPins: [], reviewDraft: EMPTY_AI_REVIEW_DRAFT, simDebugLayer: "off", simDebugNodeId: null });
                      void store.switchFile(name);
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </Layer>
          )}
        </>
      ) : (
        <>
          <span className="fx-bar__file">{doc.name}</span>
          {transport.gallery && (
            <button
              type="button"
              className="fx-bar__file-btn"
              aria-label="フォルダ一覧"
              data-testid="open-gallery"
              title="同じフォルダのエフェクト一覧・新規作成"
              onClick={() => setGalleryOpen(true)}
            >
              一覧
            </button>
          )}
        </>
      )}
      {model?.description && <span className="fx-bar__desc">{model.description}</span>}
      <span className="fx-grow" />
      <div className="fx-bar__group">
        <button type="button" className="fx-bar__icon" aria-label="元に戻す" disabled={!doc.canUndo || !doc.editable} onClick={() => store.undo()}>
          <Icon name="undo" size={18} />
        </button>
        <button type="button" className="fx-bar__icon" aria-label="やり直す" disabled={!doc.canRedo || !doc.editable} onClick={() => store.redo()}>
          <Icon name="redo" size={18} />
        </button>
        <button
          type="button"
          ref={historyMenu.setAnchor}
          className="fx-bar__history"
          data-testid="history-toggle"
          aria-label="操作履歴"
          aria-haspopup="dialog"
          aria-expanded={historyMenu.open}
          disabled={(!doc.canUndo && !doc.canRedo) || !doc.editable}
          title="操作履歴から任意の時点へジャンプ"
          onClick={() => historyMenu.setOpen(!historyMenu.open)}
        >
          <span>履歴</span>
          {doc.undoLabels.length > 0 && <span className="fx-bar__history-count fx-tabular">{doc.undoLabels.length}</span>}
        </button>
      </div>
      {historyMenu.open && (
        <Layer anchor={historyMenu.anchor} align="end" onClose={() => historyMenu.setOpen(false)}>
          <div className="fx-pop fx-history-pop" role="dialog" aria-label="操作履歴" data-testid="history-popover">
            <h3 className="fx-pop__title">操作履歴</h3>
            {doc.redoLabels.length > 0 && (
              <div className="fx-history__sec">
                <span className="fx-history__sec-label">やり直し（クリックで進む）</span>
                {doc.redoLabels.map((label, idx) => (
                  <button
                    key={`redo-${idx}`}
                    type="button"
                    className="fx-history__item fx-history__item--redo"
                    data-testid={`history-redo-${idx}`}
                    onClick={() => {
                      store.jumpHistory(idx + 1);
                      historyMenu.setOpen(false);
                    }}
                  >
                    <span className="fx-history__step fx-mono">+{idx + 1}</span>
                    <span className="fx-history__label">{label}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="fx-history__current" data-testid="history-current">
              ● 現在の状態
            </div>
            {doc.undoLabels.length > 0 && (
              <div className="fx-history__sec">
                <span className="fx-history__sec-label">過去の操作（クリックで直前へ戻す）</span>
                {doc.undoLabels.map((label, idx) => (
                  <button
                    key={`undo-${idx}`}
                    type="button"
                    className="fx-history__item"
                    data-testid={`history-undo-${idx}`}
                    onClick={() => {
                      store.jumpHistory(-(idx + 1));
                      historyMenu.setOpen(false);
                    }}
                  >
                    <span className="fx-history__step fx-mono">-{idx + 1}</span>
                    <span className="fx-history__label">{label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Layer>
      )}
      {model && errors + warnings > 0 ? (
        <button
          type="button"
          ref={problems.setAnchor}
          className="fx-bar__status"
          data-testid="validation"
          aria-haspopup="dialog"
          aria-expanded={problems.open}
          onClick={() => problems.setOpen(!problems.open)}
        >
          <Icon name={errors > 0 ? "alert-circle" : "alert-triangle"} size={16} />
          {errors > 0 ? `エラー ${errors} 件` : `警告 ${warnings} 件`}
        </button>
      ) : (
        <span className="fx-bar__status" data-testid="validation">
          <Icon name="check-circle" size={16} />
          検証は問題なし
        </span>
      )}
      {problems.open && model && (
        <Layer anchor={problems.anchor} align="end" onClose={() => problems.setOpen(false)}>
          <Problems issues={model.issues} model={model} onOpen={() => problems.setOpen(false)} />
        </Layer>
      )}
      {model && (
        <button
          type="button"
          ref={lintMenu.setAnchor}
          className={`fx-bar__lint${lintWarnCount > 0 ? " fx-bar__lint--warn" : ""}`}
          data-testid="lint-toggle"
          aria-label="静的リント診断"
          aria-haspopup="dialog"
          aria-expanded={lintMenu.open}
          title="ループ周期性・params 範囲・未使用要素・直書き色の静的リント"
          onClick={() => lintMenu.setOpen(!lintMenu.open)}
        >
          <span>リント</span>
          {lintIssues.length > 0 && <span className="fx-bar__lint-count fx-tabular">{lintIssues.length}</span>}
        </button>
      )}
      {lintMenu.open && model && (
        <Layer anchor={lintMenu.anchor} align="end" onClose={() => lintMenu.setOpen(false)}>
          <LintPopover
            issues={lintIssues}
            model={model}
            editable={doc.editable}
            canParametrize={canParametrize}
            onClean={() => {
              store.edit(cleanGraphOp());
              lintMenu.setOpen(false);
            }}
            onParametrize={() => {
              store.edit(parametrizeGraphOp());
              lintMenu.setOpen(false);
            }}
            onClose={() => lintMenu.setOpen(false)}
          />
        </Layer>
      )}
      <span className="fx-bar__status" data-testid="sync">
        <span className="fx-bar__dot" />
        {syncText}
      </span>
      <button
        type="button"
        className="fx-bar__icon fx-bar__help"
        aria-label="ショートカット一覧"
        title="ショートカット一覧（?）"
        onClick={() => setShortcutsOpen((open) => !open)}
      >
        ?
      </button>
      <button
        type="button"
        className="fx-bar__icon"
        aria-label={theme === "dark" ? "明るい表示に切り替える" : "暗い表示に切り替える"}
        onClick={() => ui.set({ theme: theme === "dark" ? "light" : "dark" })}
      >
        <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
      </button>
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {galleryOpen && (
        <GalleryModal
          currentFile={doc.name}
          transport={transport}
          onPick={(name) => {
            if (name === doc.name) return;
            ui.set({ selection: [], openPart: null, graphView: null, frame: 0, compareBefore: false, activeVariant: null, activeClip: null, variantMatrix: false, playtest: false, pinnedNode: null, seamCheck: false, tileCheck: false, reviewPinMode: false, reviewPins: [], reviewDraft: EMPTY_AI_REVIEW_DRAFT, simDebugLayer: "off", simDebugNodeId: null });
            void store.switchFile(name);
          }}
          onCreate={async (req) => {
            const error = await store.createFile(req);
            if (error === null) {
              ui.set({ selection: [], openPart: null, graphView: null, frame: 0, compareBefore: false, activeVariant: null, activeClip: null, variantMatrix: false, playtest: false, pinnedNode: null, seamCheck: false, tileCheck: false, reviewPinMode: false, reviewPins: [], reviewDraft: EMPTY_AI_REVIEW_DRAFT, simDebugLayer: "off", simDebugNodeId: null });
            }
            return error;
          }}
          onClose={() => setGalleryOpen(false)}
        />
      )}
    </header>
  );
}

const SHORTCUT_GROUPS = [
  {
    title: "再生・確認",
    items: [
      ["Space", "再生 / 停止"],
      ["← / → または , / .", "1 フレーム戻る / 進む"],
      ["Home / End", "先頭 / 末尾フレームへ移動"],
    ],
  },
  {
    title: "編集共通",
    items: [
      ["Ctrl / Cmd + Z", "元に戻す"],
      ["Ctrl / Cmd + Shift + Z", "やり直す"],
      ["?", "このショートカット一覧を開閉"],
    ],
  },
  {
    title: "グラフ画面",
    items: [
      ["Ctrl / Cmd + K", "ノードを検索してジャンプ"],
      ["Ctrl / Cmd + C / V", "選択中のノードをコピー / 貼り付け"],
      ["Ctrl / Cmd + D", "選択中のノードを複製"],
      ["M", "選択中のノードを無効化 / 有効化（バイパス）"],
      ["F", "グラフ全体を表示"],
      ["Delete / Backspace", "選択中のノード・線を削除"],
      ["Shift + ドラッグ", "複数ノードを囲んで選択"],
    ],
  },
  {
    title: "曲線・タイミング一覧",
    items: [
      ["Shift + ドラッグ", "フレーム吸着を外して細かく調整"],
    ],
  },
] as const;

function ShortcutsDialog({ onClose }: { onClose: () => void }): ReactNode {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fx-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="fx-modal fx-shortcuts-modal" role="dialog" aria-label="ショートカット一覧" data-testid="shortcuts-dialog">
        <div className="fx-shortcuts-modal__head">
          <h2>キーボードショートカット</h2>
          <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        <div className="fx-shortcuts-modal__body">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="fx-shortcuts-group">
              <h3>{group.title}</h3>
              {group.items.map(([keys, desc]) => (
                <div key={keys} className="fx-shortcuts-row">
                  <span className="fx-kbd">{keys}</span>
                  <span>{desc}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 問題の一覧。コード、場所、メッセージ、修正方法の 4 点（`fxgraph validate` と同じ）と、そのノードを開くボタン。 */
function Problems({ issues, model, onOpen }: { issues: Issue[]; model: GraphModel; onOpen: () => void }): ReactNode {
  const { ui } = useEditor();
  const ids = new Set(model.nodes.map((node) => node.id));
  return (
    <div className="fx-problems" role="dialog" aria-label="問題">
      <div className="fx-problems__head">
        <span>問題</span>
        <span className="fx-caption">{issues.length} 件</span>
      </div>
      <div className="fx-problems__list">
        {issues.map((issue, index) => {
          const node = issueNode(issue);
          // 部品の中の問題。その部品の中を開いて、そのノードを選ぶ（SPEC 14.5）。
          const part = model.parts.find((candidate) => candidate.name === issuePart(issue));
          const inner = part ? issueInner(issue, part.name) : null;
          return (
            <div key={index} className="fx-problem">
              <div className="fx-problem__code">
                {issue.severity === "error" ? (
                  <Badge tone="danger" dot>
                    エラー
                  </Badge>
                ) : (
                  <Badge>警告</Badge>
                )}
                <span>{issue.code}</span>
              </div>
              <span className="fx-problem__path">{issue.path}</span>
              <p>{issue.message}</p>
              {issue.hint && <p className="fx-problem__hint">修正方法: {issue.hint}</p>}
              {node !== null && ids.has(node) && (
                <div className="fx-problem__open">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      ui.set({ screen: "graph", openPart: null, selection: [node] });
                      onOpen();
                    }}
                  >
                    {node} を開く
                  </Button>
                </div>
              )}
              {part && (
                <div className="fx-problem__open">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      ui.set({
                        screen: "graph",
                        openPart: { part: part.name, site: part.uses[0] ?? null },
                        selection: inner !== null && part.nodes.some((candidate) => candidate.id === inner) ? [inner] : [],
                      });
                      onOpen();
                    }}
                  >
                    部品「{part.label}」の中を開く
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 静的リント診断ポップオーバー（Wave 17: @fxgraph/core lintGraphText 連動＋1 クリック修正）。 */
function LintPopover({
  issues,
  model,
  editable,
  canParametrize,
  onClean,
  onParametrize,
  onClose,
}: {
  issues: readonly LintIssue[];
  model: GraphModel;
  editable: boolean;
  canParametrize: boolean;
  onClean: () => void;
  onParametrize: () => void;
  onClose: () => void;
}): ReactNode {
  const { ui } = useEditor();
  const nodeIds = new Set(model.nodes.map((n) => n.id));
  const hasCleanable = issues.some((i) => i.code === "L_UNUSED_PARAM" || i.code === "L_UNUSED_PART");
  const nodeFromPath = (path: string): string | null => {
    const m = /^nodes\.([a-zA-Z0-9_]+)/.exec(path);
    return m && nodeIds.has(m[1]!) ? m[1]! : null;
  };
  return (
    <div className="fx-problems fx-lint-pop" role="dialog" aria-label="静的リント診断" data-testid="lint-popover">
      <div className="fx-problems__head">
        <span>静的リント（fxgraph lint）</span>
        <span className="fx-caption">{issues.length} 件</span>
      </div>
      {editable && (hasCleanable || canParametrize) && (
        <div className="fx-lint-pop__actions">
          {hasCleanable && (
            <Button variant="secondary" size="sm" data-testid="lint-fix-clean" onClick={onClean}>
              未使用を整理
            </Button>
          )}
          {canParametrize && (
            <Button variant="secondary" size="sm" data-testid="lint-fix-parametrize" onClick={onParametrize}>
              主要値を $param へ昇格
            </Button>
          )}
        </div>
      )}
      <div className="fx-problems__list">
        {issues.length === 0 ? (
          <p className="fx-caption fx-lint-pop__empty">静的リントの指摘はありません。</p>
        ) : (
          issues.map((issue, idx) => {
            const targetNode = nodeFromPath(issue.path);
            return (
              <div key={idx} className="fx-problem" data-testid={`lint-item-${issue.code}`}>
                <div className="fx-problem__code">
                  <Badge tone={issue.severity === "error" ? "danger" : "neutral"} dot={issue.severity === "error"}>
                    {issue.severity === "error" ? "エラー" : issue.severity === "warning" ? "警告" : "提案"}
                  </Badge>
                  <span>{issue.code}</span>
                </div>
                <span className="fx-problem__path">{issue.path}</span>
                <p>{issue.message}</p>
                {issue.hint && <p className="fx-problem__hint">ヒント: {issue.hint}</p>}
                {targetNode && (
                  <div className="fx-problem__open">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        ui.set({ screen: "graph", openPart: null, selection: [targetNode] });
                        onClose();
                      }}
                    >
                      {targetNode} を開く
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ---- 読めないとき、届かないとき ----

function Banners({ doc, hasContent }: { doc: DocState; hasContent: boolean }): ReactNode {
  const { engine } = useEditor();
  useSyncExternalStore(engine.subscribe, engine.getVersion);
  const kept = hasContent ? "直前に読めた内容を表示しています。" : "";
  const banners: ReactNode[] = [];
  if (doc.phase === "unreachable") {
    banners.push(
      <Alert key="unreachable" tone="danger" title="サーバーに接続できません">
        `fxgraph editor` が動いているかを確認してから、このページを読み込み直してください。
      </Alert>,
    );
  }
  if (doc.phase === "missing") {
    banners.push(
      <Alert key="missing" tone="danger" title="ファイルがありません">
        グラフファイルが見つかりません。{kept}ファイルが戻ると、自動で読み直します。それまで、編集はできません。
      </Alert>,
    );
  }
  if (doc.broken) {
    banners.push(
      <Alert key="broken" tone="danger" title="ファイルを JSON として読めません">
        {doc.broken.line} 行 {doc.broken.column} 列に構文エラーがあります。{kept}ファイルが直ると、自動で読み直します。それまで、編集はできません。
      </Alert>,
    );
  }
  if (engine.error !== null) {
    banners.push(
      <Alert key="render" tone="danger" title="プレビューを描けません">
        {engine.error}
      </Alert>,
    );
  }
  return banners.length > 0 ? <div className="fx-banners">{banners}</div> : null;
}

// ---- 通知 ----

function Notices({ notices, canCompare }: { notices: Notice[]; canCompare: boolean }): ReactNode {
  const { doc, ui } = useEditor();
  const { compareBefore } = useUi();
  if (notices.length === 0) return null;
  return (
    <div className="fx-notices">
      {notices.map((notice) => {
        if (notice.kind !== "external") {
          // 書き込めなかった通知は、Aizome の Alert で出す（キャンバスの「書き込みが競合したとき」）。
          return (
            <div key={notice.id} className="fx-notice-alert" data-kind={notice.kind}>
              <Alert
                tone={notice.kind === "conflict" ? "warning" : "danger"}
                title={notice.kind === "conflict" ? "変更を書き込めませんでした" : notice.title}
                onClose={() => doc.dismissNotice(notice.id)}
              >
                {notice.lines.join("")}
              </Alert>
            </div>
          );
        }
        return (
          <div key={notice.id} className="fx-notice" role="status" data-kind={notice.kind}>
            <span className="fx-notice__icon">
              <Icon name="info" size={20} />
            </span>
            <div className="fx-notice__text">
              <span className="fx-notice__title">ファイルが外部で変更されました</span>
              {notice.lines.map((line, index) => (
                <span key={index} className="fx-notice__line">
                  {line}
                </span>
              ))}
              {canCompare && (
                <div className="fx-notice__actions">
                  <Button variant="secondary" size="sm" onClick={() => ui.set({ compareBefore: !compareBefore })}>
                    {compareBefore ? "変更後を見る" : "変更前と比較"}
                  </Button>
                </div>
              )}
            </div>
            <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={() => doc.dismissNotice(notice.id)} />
          </div>
        );
      })}
    </div>
  );
}
