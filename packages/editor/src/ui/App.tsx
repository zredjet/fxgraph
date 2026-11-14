// 画面の全体（SPEC 14.1「画面の設計」）。上部のバーで、「調整」と「グラフ」の 2 画面を切り替える。

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ImageEntry, Issue } from "@fxgraph/core";
import type { SourceImage } from "@fxgraph/core/render";
import { Alert, Badge, Button, Icon } from "../aizome/components";
import { buildModel, issueInner, issueNode, issuePart, type GraphModel, type ShadowGraph } from "../model/graph";
import { shadowText } from "../model/parts";
import { decodeBase64 } from "../preview/engine";
import type { DocState, EditOp, Notice } from "../sync/document";
import type { Transport } from "../sync/transport";
import { Layer, useLayer } from "./common";
import { GraphScreen } from "./GraphScreen";
import { EditorContext, SessionContext, useEditor, useUi, type Editor, type Session } from "./state";
import { TuneScreen } from "./TuneScreen";

/**
 * グラフが読み込む画像の中身を取ってくる。全部そろうまでは null。
 * 中身はキー（ハッシュ）で覚えておき、同じ画像を 2 度は取らない。
 */
function useImages(transport: Transport, entries: Record<string, ImageEntry>): ReadonlyMap<string, SourceImage> | null {
  const [cache] = useState(() => new Map<string, SourceImage>());
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    let cancelled = false;
    for (const entry of Object.values(entries)) {
      if (!("key" in entry) || cache.has(entry.key)) continue;
      const { key } = entry;
      transport.image(key).then(
        (image) => {
          cache.set(key, { width: image.width, height: image.height, data: decodeBase64(image.data) });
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
  // 点をつまんで動かしている間の、試しの編集。ファイルには書かず、画面とプレビューだけを変える（SPEC 14.3）。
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

  // どこでも使っていない部品を開いている間は、絵を出すために、部品を使うノードを仮に足したグラフを描く（SPEC 14.5）。
  // 足したノードは、出力につながらないので、最終の絵は変わらない。ファイルには書かない。
  const opened = useSyncExternalStore(editor.ui.subscribe, () => editor.ui.getState().openPart?.part ?? null);
  const shadow = useMemo<ShadowGraph | null>(() => {
    const part = opened === null ? undefined : model?.parts.find((candidate) => candidate.name === opened);
    if (!part || part.uses.length > 0) return null;
    const stand = shadowText(text, part.name, part.inputs);
    return stand ? { part: part.name, site: stand.site, sources: stand.sources, compiled: buildModel(stand.text, doc.images)?.compiled ?? null } : null;
  }, [opened, model, text, doc.images]);

  // 検証を通ったグラフだけを、プレビューへ渡す。通らない間は、直前に描けた絵のまま。
  useLayoutEffect(() => {
    const graph = shadow?.compiled ?? model?.compiled;
    if (!graph || !images) return;
    editor.engine.setGraph(graph, images);
    editor.ui.setTiming(graph.canvas.frames, graph.canvas.fps);
  }, [editor, model, shadow, images]);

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
  const session = useMemo<Session | null>(() => (model ? { model, images, editable: doc.editable, edit, preview: setDraft, shadow } : null), [model, images, doc.editable, edit, shadow]);

  return (
    <EditorContext.Provider value={editor}>
      <div className="fx-app" data-phase={doc.phase} data-sync={doc.sync}>
        <TopBar doc={doc} model={model} />
        <Banners doc={doc} hasContent={model !== null} />
        {session ? (
          <SessionContext.Provider value={session}>
            <Screens />
          </SessionContext.Provider>
        ) : (
          <main className="fx-main">{doc.phase === "loading" && <p className="fx-empty">読み込んでいます。</p>}</main>
        )}
        <Notices notices={doc.notices} />
      </div>
    </EditorContext.Provider>
  );
}

function Screens(): ReactNode {
  const { screen } = useUi();
  return screen === "tune" ? <TuneScreen /> : <GraphScreen />;
}

// ---- 上部のバー ----

function TopBar({ doc, model }: { doc: DocState; model: GraphModel | null }): ReactNode {
  const { ui, doc: store } = useEditor();
  const { screen, theme } = useUi();
  const warnings = model ? model.issues.length - model.errors.length : 0;
  const errors = model?.errors.length ?? 0;
  const problems = useLayer();

  // 元に戻す、やり直すのキー。入力欄の中では、欄の中の文字を戻す（ブラウザの動き）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      event.preventDefault();
      if (event.shiftKey) store.redo();
      else store.undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [store]);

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
      <span className="fx-bar__file">{doc.name}</span>
      {model?.description && <span className="fx-bar__desc">{model.description}</span>}
      <span className="fx-grow" />
      <div className="fx-bar__group">
        <button type="button" className="fx-bar__icon" aria-label="元に戻す" disabled={!doc.canUndo || !doc.editable} onClick={() => store.undo()}>
          <Icon name="undo" size={18} />
        </button>
        <button type="button" className="fx-bar__icon" aria-label="やり直す" disabled={!doc.canRedo || !doc.editable} onClick={() => store.redo()}>
          <Icon name="redo" size={18} />
        </button>
      </div>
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
      <span className="fx-bar__status" data-testid="sync">
        <span className="fx-bar__dot" />
        {syncText}
      </span>
      <button
        type="button"
        className="fx-bar__icon"
        aria-label={theme === "dark" ? "明るい表示に切り替える" : "暗い表示に切り替える"}
        onClick={() => ui.set({ theme: theme === "dark" ? "light" : "dark" })}
      >
        <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
      </button>
    </header>
  );
}

/** 問題の一覧。コード、場所、メッセージ、直し方の 4 点（`fxgraph validate` と同じ）と、そのノードを開くボタン。 */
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
              {issue.hint && <p className="fx-problem__hint">直し方: {issue.hint}</p>}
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

// ---- 読めないとき、届かないとき ----

function Banners({ doc, hasContent }: { doc: DocState; hasContent: boolean }): ReactNode {
  const { engine } = useEditor();
  useSyncExternalStore(engine.subscribe, engine.getVersion);
  const kept = hasContent ? "直前に読めた内容を表示しています。" : "";
  const banners: ReactNode[] = [];
  if (doc.phase === "unreachable") {
    banners.push(
      <Alert key="unreachable" tone="danger" title="サーバーに接続できません">
        `fxgraph editor` が動いているかを確かめてから、このページを読み込み直してください。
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

// ---- 知らせ ----

function Notices({ notices }: { notices: Notice[] }): ReactNode {
  const { doc } = useEditor();
  if (notices.length === 0) return null;
  return (
    <div className="fx-notices">
      {notices.map((notice) => {
        if (notice.kind !== "external") {
          // 書き込めなかった知らせは、Aizome の Alert で出す（キャンバスの「書き込みがぶつかったとき」）。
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
            </div>
            <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={() => doc.dismissNotice(notice.id)} />
          </div>
        );
      })}
    </div>
  );
}
