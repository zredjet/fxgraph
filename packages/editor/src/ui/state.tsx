// 画面の状態。グラフの状態はファイルにしかないので（設計の柱 1）、ここにあるのは、見え方だけ
// （どの画面か、どのノードを選んでいるか、何フレーム目か、背景、明るさ）。

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { SourceImage } from "@fxgraph/core/render";
import type { GraphModel, ShadowGraph } from "../model/graph";
import type { PreviewEngine } from "../preview/engine";
import type { DocState, DocumentStore, EditOp } from "../sync/document";

export type Screen = "tune" | "graph";
export type Background = "dark" | "light" | "checker";
export type Theme = "dark" | "light";

export interface UiState {
  screen: Screen;
  /** 選んでいるノード。インスペクタに設定を出すのは、1 つだけ選んでいるとき。 */
  selection: readonly string[];
  theme: Theme;
  /** プレビューの背景。 */
  background: Background;
  /** 「調整」画面のプレビューの拡大率。null なら、画面に合わせる。 */
  zoom: number | null;
  /** 「調整」画面で、調整値の一覧の中から目立たせる調整値（「グラフ」画面から移ってきたとき）。 */
  focusParam: string | null;
  /** 何フレーム目か（0 始まり）。 */
  frame: number;
  playing: boolean;
  /** 「グラフ」画面で見ていた所。まだ開いていなければ null。 */
  graphView: { x: number; y: number; zoom: number } | null;
  /** プレビューに、粒の補助線を重ねるか（SPEC 14.4）。ブラウザに覚えておく。ファイルには書かない。 */
  guides: boolean;
  /**
   * 「グラフ」画面で、中を開いている部品（SPEC 14.5）。site は、絵を出す所（部品を使っているノードの ID。どこでも使っていなければ null）。
   * 開いていなければ null。画面の中だけで持つ（ファイルにも、ブラウザにも書かない。読み込み直すと、グラフに戻る）。
   */
  openPart: { part: string; site: string | null } | null;
}

const THEME_KEY = "fxgraph.editor.theme";
const GUIDES_KEY = "fxgraph.editor.guides";

function storedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function storedGuides(): boolean {
  try {
    return localStorage.getItem(GUIDES_KEY) === "on";
  } catch {
    return false;
  }
}

export class UiStore {
  private state: UiState = {
    screen: "tune",
    selection: [],
    theme: storedTheme(),
    background: "dark",
    zoom: null,
    focusParam: null,
    frame: 0,
    playing: false,
    graphView: null,
    guides: storedGuides(),
    openPart: null,
  };
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private frames = 1;
  private fps = 24;

  constructor() {
    document.documentElement.dataset.theme = this.state.theme;
  }

  getState = (): UiState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(patch: Partial<UiState>): void {
    this.state = { ...this.state, ...patch };
    if (patch.theme !== undefined) {
      document.documentElement.dataset.theme = patch.theme;
      try {
        localStorage.setItem(THEME_KEY, patch.theme);
      } catch {
        // 保存できない環境では、開いている間だけ切り替わる。
      }
    }
    if (patch.guides !== undefined) {
      try {
        localStorage.setItem(GUIDES_KEY, patch.guides ? "on" : "off");
      } catch {
        // 保存できない環境では、開いている間だけ切り替わる。
      }
    }
    for (const listener of this.listeners) listener();
  }

  /** プレビューのフレーム数と速さ。変わったら、再生の間隔を合わせる。 */
  setTiming(frames: number, fps: number): void {
    if (frames === this.frames && fps === this.fps) return;
    this.frames = frames;
    this.fps = fps;
    if (this.state.frame >= frames) this.set({ frame: 0 });
    if (this.state.playing) this.startTimer();
  }

  setFrame(frame: number): void {
    const wrapped = ((frame % this.frames) + this.frames) % this.frames;
    if (wrapped !== this.state.frame) this.set({ frame: wrapped });
  }

  /** フレーム送り。再生中なら、止めてから送る。 */
  step(delta: number): void {
    this.setPlaying(false);
    this.setFrame(this.state.frame + delta);
  }

  setPlaying(playing: boolean): void {
    if (playing === this.state.playing) return;
    clearInterval(this.timer);
    this.set({ playing });
    if (playing) this.startTimer();
  }

  private startTimer(): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.setFrame(this.state.frame + 1), 1000 / this.fps);
  }
}

export interface Editor {
  doc: DocumentStore;
  ui: UiStore;
  engine: PreviewEngine;
}

export const EditorContext = createContext<Editor | null>(null);

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error("EditorContext がありません。");
  return editor;
}

export function useDoc(): DocState {
  const { doc } = useEditor();
  return useSyncExternalStore(doc.subscribe, doc.getState);
}

export function useUi(): UiState {
  const { ui } = useEditor();
  return useSyncExternalStore(ui.subscribe, ui.getState);
}

/** プレビューの内容が変わるたびに増える数。これを依存に入れると、描き直せる。 */
export function usePreviewVersion(): number {
  const { engine } = useEditor();
  return useSyncExternalStore(engine.subscribe, engine.getVersion);
}

/** 今の中身から作った、画面用の形。 */
export interface Session {
  model: GraphModel;
  /** グラフが読み込む画像。読み込みが済んでいなければ null。 */
  images: ReadonlyMap<string, SourceImage> | null;
  /** 編集できるか。 */
  editable: boolean;
  /** 編集する。できなければ、理由を返す。できたら null。試しの編集（preview）は、やめる。 */
  edit(op: EditOp): string | null;
  /**
   * 試しに編集する。画面とプレビューだけを変えて、ファイルには書かない（点をつまんで動かしている間。SPEC 14.3）。
   * null を渡すと、やめる。
   */
  preview(op: EditOp | null): void;
  /** どこでも使っていない部品を開いている間の、絵を出すための仮のグラフ（SPEC 14.5）。なければ null。 */
  shadow: ShadowGraph | null;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("SessionContext がありません。");
  return session;
}

/** 選んでいるノード。なくなったノード、名前が変わったノードは、選択から外す。 */
export function useValidSelection(): readonly string[] {
  const { ui } = useEditor();
  const { selection } = useUi();
  const { model } = useSession();
  const valid = useMemo(() => {
    const ids = new Set(model.nodes.map((node) => node.id));
    const kept = selection.filter((id) => ids.has(id));
    return kept.length === selection.length ? selection : kept;
  }, [selection, model.nodes]);
  useEffect(() => {
    if (valid !== selection) ui.set({ selection: valid });
  }, [valid, selection, ui]);
  return valid;
}
