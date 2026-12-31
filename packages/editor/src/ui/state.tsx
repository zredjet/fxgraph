// 画面の状態。グラフの状態はファイルにしかないので（設計の柱 1）、ここにあるのは、見え方だけ
// （どの画面か、どのノードを選んでいるか、何フレーム目か、背景、明るさ）。

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { SourceImage } from "@fxgraph/core/render";
import type { GraphModel, ShadowGraph } from "../model/graph";
import type { LoadedAudioClip, SfxPreset } from "../preview/audio";
import type { PreviewEngine } from "../preview/engine";
import type { DocState, DocumentStore, EditOp } from "../sync/document";
import type { Transport } from "../sync/transport";

export type Screen = "tune" | "graph";
export type Background = "dark" | "light" | "checker";
export type Theme = "dark" | "light";
export type RefMode = "off" | "silhouette" | "custom";
export type LayerView = "all" | "front" | "back";
export type PlaybackSpeed = 0.25 | 0.5 | 1;
export type GridOverlay = "off" | "guides" | "grid";
export type VisionMode = "normal" | "protanopia" | "deuteranopia" | "tritanopia" | "grayscale";
export type SimDebugLayer = "off" | "all" | "field" | "source" | "obstacle";

export interface AiReviewPin {
  readonly id: string;
  readonly frame: number;
  readonly uv: readonly [number, number];
  readonly comment: string;
}

export interface AiReviewDraft {
  readonly fromFrame: number | null;
  readonly toFrame: number | null;
  readonly useUvBox: boolean;
  readonly uv0: string;
  readonly uv1: string;
  readonly note: string;
}

export const EMPTY_AI_REVIEW_DRAFT: AiReviewDraft = {
  fromFrame: null,
  toFrame: null,
  useUvBox: false,
  uv0: "0.25, 0.25",
  uv1: "0.75, 0.75",
  note: "",
};

export interface CustomRef {
  name: string;
  url: string;
  width: number;
  height: number;
  /** アニメーション参照（GIF / スプライトシート）の各コマ URL。省略時は url を全フレーム共通表示。 */
  frameUrls?: readonly string[];
}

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
  /** 再生の速さ（倍率。0.25、0.5、1）。ファイルには書かない。 */
  speed: PlaybackSpeed;
  /** オニオンスキン（前後のフレームを半透明で重ねて表示）。ファイルには書かない。 */
  onionSkin: boolean;
  /** 「グラフ」画面の小プレビューで、選択中の 1 ノードだけを表示するか（ソロプレビュー）。ファイルには書かない。 */
  soloPreview: boolean;
  /** 外部変更前のプレビューを表示して比較するか（ファイルには書かない）。 */
  compareBefore: boolean;
  /** プレビューのピクセル・UV スポイト（ファイルには書かない）。 */
  probe: boolean;
  /** プレビューの 2D ライト試照モード（法線マップ検証用。ファイルには書かない）。 */
  normalLight: boolean;
  /** プレビューの補助グリッド（中央線・セーフマージン / ピクセル格子。ファイルには書かない）。 */
  gridOverlay: GridOverlay;
  /** プレビュー上の直接操作ギズモ（中心・半径・線・曲線・基準点。ファイルには書かない）。 */
  gizmos: boolean;
  /** 「調整」画面でプレビュー表示中のバリアント名。null なら既定（ファイルそのまま）。ファイルには書かない。 */
  activeVariant: string | null;
  /** 区間ループ再生中のクリップ名。null なら全フレームを再生する（ファイルには書かない）。 */
  activeClip: string | null;
  /** 「調整」画面でバリアント一覧を同時比較マトリクス表示するか（ファイルには書かない）。 */
  variantMatrix: boolean;
  /** プレビューの色覚特性シミュレーション（通常 / P型 / D型 / T型 / 明度。ファイルには書かない）。 */
  visionMode: VisionMode;
  /** 「調整」画面のインゲーム風クリック試射（Playtest）モード（ファイルには書かない）。 */
  playtest: boolean;
  /** 「グラフ」画面の上流パイプライン工程サムネイル帯を表示するか（ファイルには書かない）。 */
  pipelineStrip: boolean;
  /** 「グラフ」画面のミニマップ表示（ファイルには書かない）。 */
  showMinimap: boolean;
  /** 「グラフ」画面のノード負荷プロファイラ表示（ファイルには書かない）。 */
  showProfiler: boolean;
  /** 「グラフ」画面の小プレビューで固定表示中のノード ID（null で未固定。ファイルには書かない・Wave 16）。 */
  pinnedNode: string | null;
  /** 「調整」画面プレビュー上のタイト当たり判定（ヒットボックス）オーバーレイ表示（ファイルには書かない・Wave 16）。 */
  showHitbox: boolean;
  /** 「調整」画面プレビューのループ継ぎ目比較ビュー（最終・先頭・差分ヒートマップ。ファイルには書かない・Wave 17）。 */
  seamCheck: boolean;
  /** 「調整」画面プレビューの 3×3 タイリング確認ビュー（ファイルには書かない・Wave 17）。 */
  tileCheck: boolean;
  /** 「調整」画面の複数ノード・タイミング一覧パネルを開くか（ファイルには書かない）。 */
  timeline: boolean;
  /** 「グラフ」画面で見ていた位置。まだ開いていなければ null。 */
  graphView: { x: number; y: number; zoom: number } | null;
  /** プレビューに、粒の補助線を重ねるか（SPEC 14.4）。ブラウザに覚えておく。ファイルには書かない。 */
  guides: boolean;
  /** プレビューに重ねる参照キャラ（ファイルには書かない）。 */
  refMode: RefMode;
  /** ユーザーが選んだ、または CLI `--ref` で渡された参照画像。 */
  refCustom: CustomRef | null;
  /** 2 層出力（output.*.back あり）のプレビューで表示する層。 */
  layerView: LayerView;
  /**
   * 「グラフ」画面で、中を開いている部品（SPEC 14.5）。site は、表示対象の使用箇所（部品を使っているノードの ID。どこでも使っていなければ null）。
   * 開いていなければ null。画面の中だけで持つ（ファイルにも、ブラウザにも書かない。読み込み直すと、グラフに戻る）。
   */
  openPart: { part: string; site: string | null } | null;
  /** 手触りプレイテスト用プロシージャル SE プリセット（UI 専用・Wave 18）。 */
  sfxPreset: SfxPreset;
  /** 手触りプレイテスト用ローカル WAV 波形＆再生クリップ（UI 専用・Wave 18）。 */
  audioClip: LoadedAudioClip | null;
  /** 手触りプレイテスト用：イベント／発火時にプレビュー画面を揺らす（UI 専用・Wave 18）。 */
  screenShake: boolean;
  /** 手触りプレイテスト用：イベントフレームで一時停止感（2.5× 溜め）をプレビュー再現（UI 専用・Wave 18）。 */
  hitstop: boolean;
  /** 「グラフ」画面の左サイドバー・ノードパレット開閉（UI 専用・ファイルには書かない・Wave 19）。 */
  showPalette: boolean;
  /** 「グラフ」画面で折りたたんでいるグループ ID 一覧（UI 専用・ファイルには書かない・Wave 19）。 */
  collapsedGroups: readonly string[];
  /** `sim.*`（sim.fluid / sim.wave / sim.reaction）のデバッグ可視化オーバーレイ種別（UI 専用・.fx.json 非書き込み・Wave 22）。 */
  simDebugLayer: SimDebugLayer;
  /** デバッグ可視化対象の `sim.*` ノード ID（null のときは先頭の sim.* ノードを自動選択。UI 専用・Wave 22）。 */
  simDebugNodeId: string | null;
  /** プレビューをクリックして AI レビュー用座標ピンを打つモード（UI 専用・.fx.json 非書き込み・Wave 22）。 */
  reviewPinMode: boolean;
  /** プレビュー上にピン留めされた AI レビューコメント一覧（UI 専用・.fx.json 非書き込み・Wave 22）。 */
  reviewPins: readonly AiReviewPin[];
  /** AI レビュー指示ポップオーバーの下書き状態（ピン留めモード遷移中も保持・UI 専用・.fx.json 非書き込み）。 */
  reviewDraft: AiReviewDraft;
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
    speed: 1,
    onionSkin: false,
    soloPreview: false,
    compareBefore: false,
    probe: false,
    normalLight: false,
    gridOverlay: "off",
    gizmos: false,
    activeVariant: null,
    activeClip: null,
    variantMatrix: false,
    visionMode: "normal",
    playtest: false,
    pipelineStrip: false,
    showMinimap: false,
    showProfiler: false,
    pinnedNode: null,
    showHitbox: false,
    seamCheck: false,
    tileCheck: false,
    timeline: false,
    graphView: null,
    guides: storedGuides(),
    refMode: "off",
    refCustom: null,
    layerView: "all",
    openPart: null,
    sfxPreset: "off",
    audioClip: null,
    screenShake: false,
    hitstop: false,
    showPalette: false,
    collapsedGroups: [],
    simDebugLayer: "off",
    simDebugNodeId: null,
    reviewPinMode: false,
    reviewPins: [],
    reviewDraft: EMPTY_AI_REVIEW_DRAFT,
  };
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frames = 1;
  private fps = 24;
  private frameDurations: readonly number[] | undefined;
  private clipRange: readonly [number, number] | null = null;
  private eventFrames: ReadonlySet<number> = new Set();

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

  /** プレビューのフレーム数と速さ（可変フレーム長を含む）。変わったら、再生の間隔を合わせる。 */
  setTiming(frames: number, fps: number, frameDurations?: readonly number[]): void {
    const sameDurations =
      frameDurations === this.frameDurations ||
      (frameDurations !== undefined &&
        this.frameDurations !== undefined &&
        frameDurations.length === this.frameDurations.length &&
        frameDurations.every((v, i) => v === this.frameDurations![i]));
    if (frames === this.frames && fps === this.fps && sameDurations) return;
    this.frames = frames;
    this.fps = fps;
    this.frameDurations = frameDurations;
    if (this.state.frame >= frames) this.set({ frame: 0 });
    if (this.state.playing) this.startTimer();
  }

  /** クリップ区間ループの範囲を設定する（null で全フレーム再生へ戻す）。 */
  setClipRange(range: readonly [number, number] | null): void {
    const same =
      (range === null && this.clipRange === null) ||
      (range !== null && this.clipRange !== null && range[0] === this.clipRange[0] && range[1] === this.clipRange[1]);
    if (same) return;
    this.clipRange = range;
    if (range !== null && (this.state.frame < range[0] || this.state.frame > range[1])) {
      this.set({ frame: Math.max(0, Math.min(this.frames - 1, range[0])) });
    }
    if (this.state.playing) this.startTimer();
  }

  setFrame(frame: number): void {
    const wrapped = ((frame % this.frames) + this.frames) % this.frames;
    if (wrapped !== this.state.frame) this.set({ frame: wrapped });
  }

  /** フレーム送り。再生中なら、止めてから送る。 */
  step(delta: number): void {
    this.setPlaying(false);
    if (this.clipRange) {
      const [lo, hi] = this.clipRange;
      const span = Math.max(1, hi - lo + 1);
      const next = lo + ((((this.state.frame - lo + delta) % span) + span) % span);
      this.setFrame(next);
      return;
    }
    this.setFrame(this.state.frame + delta);
  }

  setPlaying(playing: boolean): void {
    if (playing === this.state.playing) return;
    clearTimeout(this.timer);
    this.set({ playing });
    if (playing) this.startTimer();
  }

  /** 再生速度を変える。再生中なら間隔をすぐ合わせる。 */
  setSpeed(speed: PlaybackSpeed): void {
    if (speed === this.state.speed) return;
    this.set({ speed });
    if (this.state.playing) this.startTimer();
  }

  /** ヒットストップ演出に使うイベントフレーム集合を登録する（UI 専用）。 */
  setEventFrames(frames: readonly number[]): void {
    this.eventFrames = new Set(frames);
  }

  private startTimer(): void {
    clearTimeout(this.timer);
    const mult = this.frameDurations?.[this.state.frame] ?? 1;
    const hitstopMult = this.state.hitstop && (this.eventFrames.size > 0 ? this.eventFrames.has(this.state.frame) : this.state.frame === Math.floor(this.frames * 0.25)) ? 2.5 : 1;
    const ms = Math.max(8, Math.round((1000 * mult * hitstopMult) / (this.fps * this.state.speed)));
    this.timer = setTimeout(() => {
      if (!this.state.playing) return;
      if (this.clipRange) {
        const [lo, hi] = this.clipRange;
        const next = this.state.frame >= hi || this.state.frame < lo ? lo : this.state.frame + 1;
        this.setFrame(next);
      } else {
        this.setFrame(this.state.frame + 1);
      }
      this.startTimer();
    }, ms);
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

/** 今の内容から作った、画面用の形。 */
export interface Session {
  model: GraphModel;
  /** グラフが読み込む画像。読み込みが済んでいなければ null。 */
  images: ReadonlyMap<string, SourceImage> | null;
  /** 編集できるか。 */
  editable: boolean;
  /** 編集する。できなければ、理由を返す。できたら null。試しの編集（preview）は、やめる。 */
  edit(op: EditOp): string | null;
  /**
   * 試しに編集する。画面とプレビューだけを変えて、ファイルには書かない（点をドラッグして動かしている間。SPEC 14.3）。
   * null を渡すと、やめる。
   */
  preview(op: EditOp | null): void;
  /** どこでも使っていない部品を開いている間の、絵を出すための仮のグラフ（SPEC 14.5）。なければ null。 */
  shadow: ShadowGraph | null;
  /** サーバーとの通信（書き出し・プリセット・新規作成に使う）。 */
  transport: Transport;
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
