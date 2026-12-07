// 開いているグラフファイルと、その編集（SPEC 14.1）。
//
// グラフの状態は、ファイルにしかない（設計の柱 1）。ここが持つのは、最後に読んだファイルの中身と、
// まだ書き込みが済んでいない編集の操作だけ。画面に出す中身は、その 2 つから毎回作る。
//
// - 編集は「文字列を受け取り、書き換えた文字列を返す」操作（@fxgraph/core/edit）として受け取り、すぐに書き戻す。
// - 書き込みには、元にした中身のハッシュを付ける。ファイルが外部で変わっていれば（409）、返ってきた中身に対して
//   操作をやり直す。やり直せなかった操作は捨てて、知らせる。
// - 元に戻す、やり直すは、編集の前後の中身を覚えておいて戻す。ファイルが外部で変わったら、それより前には戻れない。

import { parseJson, type ChangeEvent, type GraphResponse, type ImageEntry, type RefInfo } from "@fxgraph/core";
import { describeChanges } from "./diff";
import type { CreateFileRequest, Transport } from "./transport";

/** 編集の操作。 */
export interface EditOp {
  /** 何の変更か。書き込めなかったときの知らせに出す（「ぼかしの半径の変更」など）。 */
  label: string;
  /** ファイルの中身を受け取り、書き換えた中身を返す。できなければ例外（EditError）。 */
  apply(text: string): string;
  /** 続けて行った同じ変更（スライダーを動かしている間など）を、元に戻すときに 1 回にまとめるためのキー。 */
  mergeKey?: string;
  /** 対象のノード。 */
  node?: string;
}

export type Notice =
  /** ファイルが外部で変更された。lines は、どのノードの何が変わったか。 */
  | { id: number; kind: "external"; lines: string[] }
  /** 書き込みがぶつかり、操作をやり直せなかった。 */
  | { id: number; kind: "conflict"; lines: string[] }
  /** そのほかの失敗。 */
  | { id: number; kind: "error"; title: string; lines: string[] };

export interface DocState {
  /** loading: 読み込み中。ready: 開いている。missing: ファイルがない。unreachable: サーバーに届かない。 */
  phase: "loading" | "ready" | "missing" | "unreachable";
  name: string;
  path: string;
  /** 画面に出す中身。ファイルが JSON として読めない間は、直前に読めた中身。 */
  text: string;
  images: Record<string, ImageEntry>;
  /** ファイルを JSON として読めないとき、その場所。読めている間は null。 */
  broken: { line: number; column: number } | null;
  /** 編集できるか。開いていて、ファイルを読めているときだけ。 */
  editable: boolean;
  sync: "synced" | "saving" | "offline";
  canUndo: boolean;
  canRedo: boolean;
  /** 過去の操作履歴ラベル一覧（直近が先頭・UI 表示専用・Wave 16）。 */
  undoLabels: readonly string[];
  /** やり直し可能な操作履歴ラベル一覧（次が先頭・UI 表示専用・Wave 16）。 */
  redoLabels: readonly string[];
  notices: Notice[];
  /** 外部の変更で変わったノード（「変更」の印を付ける）。 */
  changedNodes: readonly string[];
  /** CLI の `--ref` で渡された初期のキャラ参照。なければ null。 */
  ref: RefInfo | null;
  /** 同じフォルダにある *.fx.json の一覧（昇順）。ファイル切り替えに使う。 */
  files: readonly string[];
  /** 外部の変更が入る直前のグラフ本文（ビフォー・アフター比較用。ファイルには書かない）。 */
  beforeExternalText: string | null;
  /** 外部の変更が入る直前の画像一覧。 */
  beforeExternalImages: Record<string, ImageEntry> | null;
}

interface HistoryEntry {
  before: string;
  after: string;
  label: string;
  mergeKey: string | undefined;
  time: number;
}

export interface DocumentOptions {
  /** 今の時刻（ミリ秒）。テストで差し替える。 */
  now?: () => number;
  /** サーバーに届かなかったとき、やり直すまでの時間（ミリ秒）。 */
  retryMs?: number;
}

/** 同じ変更が続いたとみなす間隔（ミリ秒）。これより空けば、元に戻すときに別の 1 回になる。 */
const MERGE_MS = 1000;

export class DocumentStore {
  private state: DocState = {
    phase: "loading",
    name: "",
    path: "",
    text: "",
    images: {},
    broken: null,
    editable: false,
    sync: "synced",
    canUndo: false,
    canRedo: false,
    undoLabels: [],
    redoLabels: [],
    notices: [],
    changedNodes: [],
    ref: null,
    files: [],
    beforeExternalText: null,
    beforeExternalImages: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly retryMs: number;

  /** 最後に読めた（JSON として読める）ファイルの中身。 */
  private base: { text: string; revision: string } | null = null;
  /** 最後に見たファイルのハッシュ。読めない中身のときも入る。ファイルがなければ null。まだ見ていなければ undefined。 */
  private seenRevision: string | null | undefined;
  private imagesRevision: string | undefined;
  /** base に重ねてある、まだ書き込みが済んでいない操作。 */
  private pending: EditOp[] = [];
  private text = "";
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private writing = false;
  private offline = false;
  private checking = false;
  private latestEvent: ChangeEvent | null = null;
  private recheck = false;
  private nextNoticeId = 1;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  /** 書き込みが済むのを待っているもの。 */
  private readonly writeWaiters: (() => void)[] = [];
  /** 書き込みも、変更の確認も済むのを待っているもの。 */
  private readonly idleWaiters: (() => void)[] = [];

  constructor(
    private readonly transport: Transport,
    options: DocumentOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.retryMs = options.retryMs ?? 2000;
  }

  // ---- 画面から使うもの ----

  getState = (): DocState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** 読み込みと、変更の見張りを始める。 */
  async start(): Promise<void> {
    await this.reload();
    this.unsubscribe = this.transport.subscribe(
      (event) => void this.onChange(event),
      (connected) => {
        if (connected === !this.offline) return;
        this.offline = !connected;
        this.publish();
        if (connected) void this.flush();
      },
    );
  }

  stop(): void {
    this.unsubscribe?.();
    clearTimeout(this.retryTimer);
  }

  /**
   * 編集する。操作をすぐに画面へ反映し、ファイルへ書き戻す。
   * 操作そのものができなければ（対象がない、名前が使えない、など）、例外をそのまま投げる。
   */
  edit(op: EditOp): void {
    if (!this.state.editable) return;
    const before = this.text;
    const after = op.apply(before);
    if (after === before) return;
    const time = this.now();
    const last = this.past[this.past.length - 1];
    if (last && op.mergeKey !== undefined && last.mergeKey === op.mergeKey && last.after === before && time - last.time < MERGE_MS) {
      last.after = after;
      last.time = time;
    } else {
      this.past.push({ before, after, label: op.label, mergeKey: op.mergeKey, time });
    }
    this.future = [];
    this.pending.push(op);
    this.text = after;
    this.publish({ beforeExternalText: null, beforeExternalImages: null });
    void this.flush();
  }

  /** 同じフォルダの別のグラフファイルへ切り替える。未書き込みの操作が終わってから切り替える。 */
  async switchFile(name: string): Promise<void> {
    if (!this.transport.switchFile || name === this.state.name) return;
    await this.settled();
    try {
      const next = await this.transport.switchFile(name);
      this.offline = false;
      this.accept(next);
    } catch (error) {
      this.publish({
        notices: this.notice({
          kind: "error",
          title: "ファイルを切り替えられませんでした",
          lines: [error instanceof Error ? error.message : String(error)],
        }),
      });
    }
  }

  /** 同じフォルダに新しいグラフファイルを作成して切り替える。成功時は null、失敗時は理由を返す。 */
  async createFile(req: CreateFileRequest): Promise<string | null> {
    if (!this.transport.createFile) return "この環境ではファイルを作成できません。";
    await this.settled();
    try {
      const next = await this.transport.createFile(req);
      this.offline = false;
      this.accept(next);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  undo(): void {
    if (!this.state.editable) return;
    const entry = this.past.pop();
    if (!entry) return;
    this.future.push(entry);
    this.restore("元に戻す操作", entry.after, entry.before);
  }

  redo(): void {
    if (!this.state.editable) return;
    const entry = this.future.pop();
    if (!entry) return;
    // 続けて同じ変更をしても、やり直した分とはまとめない。
    this.past.push({ ...entry, mergeKey: undefined });
    this.restore("やり直す操作", entry.before, entry.after);
  }

  /** 操作履歴を複数ステップ一括で巻き戻し（delta < 0）またはやり直し（delta > 0）する（Wave 16）。 */
  jumpHistory(delta: number): void {
    if (!this.state.editable || delta === 0) return;
    if (delta < 0) {
      const steps = Math.min(-Math.trunc(delta), this.past.length);
      if (steps <= 0) return;
      const fromText = this.text;
      let targetText = fromText;
      for (let i = 0; i < steps; i++) {
        const entry = this.past.pop()!;
        this.future.push(entry);
        targetText = entry.before;
      }
      this.restore(`${steps} 件前へ戻す操作`, fromText, targetText);
    } else {
      const steps = Math.min(Math.trunc(delta), this.future.length);
      if (steps <= 0) return;
      const fromText = this.text;
      let targetText = fromText;
      for (let i = 0; i < steps; i++) {
        const entry = this.future.pop()!;
        this.past.push({ ...entry, mergeKey: undefined });
        targetText = entry.after;
      }
      this.restore(`${steps} 件先へやり直す操作`, fromText, targetText);
    }
  }

  dismissNotice(id: number): void {
    const notice = this.state.notices.find((candidate) => candidate.id === id);
    if (!notice) return;
    this.state = {
      ...this.state,
      notices: this.state.notices.filter((candidate) => candidate.id !== id),
      // 外部の変更の知らせを閉じたら、「変更」の印と比較スナップショットも消す。
      changedNodes: notice.kind === "external" ? [] : this.state.changedNodes,
      beforeExternalText: notice.kind === "external" ? null : this.state.beforeExternalText,
      beforeExternalImages: notice.kind === "external" ? null : this.state.beforeExternalImages,
    };
    this.emit();
  }

  /** 書き込みが済むまで待つ（テスト用）。 */
  async settled(): Promise<void> {
    while (this.writing || this.checking) await new Promise<void>((done) => this.idleWaiters.push(done));
  }

  // ---- 中身 ----

  /** from の中身を to に戻す。中身が from でなければ（外部で変わった）、できない。 */
  private restore(label: string, from: string, to: string): void {
    this.pending.push({
      label,
      apply: (text) => {
        if (text !== from) throw new Error("ファイルが外部で変わったので、それより前には戻れません。");
        return to;
      },
    });
    this.text = to;
    this.publish();
    void this.flush();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** 中の状態から、画面に出す状態を作り直して知らせる。 */
  private publish(patch: Partial<DocState> = {}): void {
    const phase = patch.phase ?? this.state.phase;
    const broken = patch.broken !== undefined ? patch.broken : this.state.broken;
    this.state = {
      ...this.state,
      ...patch,
      text: this.text,
      editable: phase === "ready" && broken === null,
      sync: this.offline ? "offline" : this.writing || this.pending.length > 0 ? "saving" : "synced",
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
      undoLabels: this.past.slice(-30).reverse().map((e) => e.label),
      redoLabels: this.future.slice(-30).reverse().map((e) => e.label),
    };
    this.emit();
    if (!this.writing) wake(this.writeWaiters);
    if (!this.writing && !this.checking) wake(this.idleWaiters);
  }

  private notice(notice: Omit<Extract<Notice, { kind: "external" }>, "id"> | Omit<Extract<Notice, { kind: "conflict" }>, "id"> | Omit<Extract<Notice, { kind: "error" }>, "id">): Notice[] {
    // 同じ種類の古い知らせは、新しいもので置き換える（Claude が続けて編集したときに、知らせが積み上がらないように）。
    const others = this.state.notices.filter((candidate) => candidate.kind !== notice.kind);
    return [...others, { ...notice, id: this.nextNoticeId++ } as Notice];
  }

  private async reload(): Promise<void> {
    let file: GraphResponse | null;
    try {
      file = await this.transport.get();
    } catch {
      this.offline = true;
      this.publish(this.base ? {} : { phase: "unreachable" });
      return;
    }
    this.offline = false;
    this.accept(file);
  }

  /** ファイルの変更の通知。自分の書き込みの通知なら、何もしない。 */
  private async onChange(event: ChangeEvent): Promise<void> {
    this.latestEvent = event;
    if (this.checking) {
      this.recheck = true;
      return;
    }
    this.checking = true;
    try {
      do {
        this.recheck = false;
        // 書き込みの途中なら、済むまで待つ。自分の書き込みの通知が、書き込みの応答より先に届くことがある。
        while (this.writing) await new Promise<void>((done) => this.writeWaiters.push(done));
        const latest = this.latestEvent;
        const fileChanged = latest.file !== undefined && this.state.name !== "" && latest.file !== this.state.name;
        if (!fileChanged && latest.revision === this.seenRevision && latest.imagesRevision === this.imagesRevision) continue;
        await this.reload();
        if (!this.offline) this.imagesRevision = latest.imagesRevision;
      } while (this.recheck);
    } finally {
      this.checking = false;
      this.publish();
    }
  }

  /** 読んだファイルを受け取る。 */
  private accept(file: GraphResponse | null): void {
    if (file === null) {
      // ファイルがなくなった。書き込んでいない操作は、行き先がないので捨てる。
      this.seenRevision = null;
      this.pending = [];
      this.past = [];
      this.future = [];
      this.text = this.base?.text ?? "";
      this.publish({ phase: "missing", broken: null });
      return;
    }
    const files = file.files ?? (file.name ? [file.name] : []);
    const switched = this.state.path !== "" && file.path !== this.state.path;
    if (!switched && file.revision === this.seenRevision) {
      // 中身は同じ。画像やフォルダ内一覧だけが変わった。
      this.publish({ phase: "ready", name: file.name, path: file.path, images: file.images, ref: file.ref ?? null, files });
      return;
    }
    this.rebase(file, switched);
  }

  /** 新しいファイルの中身を元にして、書き込んでいない操作をやり直す。 */
  private rebase(file: GraphResponse, switched = false): void {
    const previous = switched ? undefined : this.base?.text;
    const previousImages = switched ? null : this.state.images;
    const files = file.files ?? (file.name ? [file.name] : []);
    this.seenRevision = file.revision;
    // ファイルが外部で変わった（または別のファイルに切り替えた）ので、それより前には戻れない。
    this.past = [];
    this.future = [];
    if (switched) this.pending = [];

    const parsed = parseJson(file.text);
    if (parsed.value === undefined) {
      // JSON として読めない。直前に読めた中身を出したまま、編集を止める。
      const [line, column] = (parsed.issues[0]?.path ?? "1:1").split(":").map(Number);
      const dropped = this.pending;
      this.pending = [];
      this.text = switched ? "" : (this.base?.text ?? "");
      if (switched) this.base = null;
      this.publish({
        phase: "ready",
        name: file.name,
        path: file.path,
        images: file.images,
        ref: file.ref ?? null,
        files,
        broken: { line: line || 1, column: column || 1 },
        ...(switched ? { notices: [], changedNodes: [], beforeExternalText: null, beforeExternalImages: null } : {}),
        notices:
          dropped.length > 0
            ? this.notice({
                kind: "conflict",
                lines: ["同じときに、ファイルが外部で変更されました。", `ファイルを JSON として読めないため、${dropped.map((op) => op.label).join("、")}は取り消しました。`],
              })
            : switched
              ? []
              : this.state.notices,
      });
      return;
    }

    this.base = { text: file.text, revision: file.revision };
    let text = file.text;
    const kept: EditOp[] = [];
    const failures: string[] = [];
    for (const op of this.pending) {
      try {
        const next = op.apply(text);
        // 結果が変わらない操作（外部の変更と同じ内容だった）は、書き込むものがない。
        if (next === text) continue;
        text = next;
        kept.push(op);
      } catch (error) {
        const gone = op.node !== undefined && !nodeExists(text, op.node);
        const reason = gone ? `${op.node} がなくなったため、` : "";
        const detail = gone || !(error instanceof Error) ? "" : `（${error.message}）`;
        failures.push(`${reason}${op.label}は取り消しました${detail}。`);
      }
    }
    this.pending = kept;
    this.text = text;

    let notices = switched ? [] : this.state.notices;
    let changedNodes = switched ? [] : this.state.changedNodes;
    let beforeExternalText = switched ? null : this.state.beforeExternalText;
    let beforeExternalImages = switched ? null : this.state.beforeExternalImages;
    if (previous !== undefined && previous !== file.text) {
      const changes = describeChanges(previous, file.text);
      notices = this.notice({ kind: "external", lines: changes.lines });
      changedNodes = changes.nodes;
      beforeExternalText = previous;
      beforeExternalImages = previousImages;
      this.state = { ...this.state, notices };
    }
    if (failures.length > 0) notices = this.notice({ kind: "conflict", lines: ["同じときに、ファイルが外部で変更されました。", ...failures] });
    this.publish({
      phase: "ready",
      name: file.name,
      path: file.path,
      images: file.images,
      ref: file.ref ?? null,
      files,
      broken: null,
      notices,
      changedNodes,
      beforeExternalText,
      beforeExternalImages,
    });
    void this.flush();
  }

  /** 書き込んでいない操作を、ファイルへ書き戻す。書き込みは 1 つずつ。 */
  private async flush(): Promise<void> {
    if (this.writing || this.pending.length === 0 || !this.base || !this.state.editable) return;
    clearTimeout(this.retryTimer);
    this.writing = true;
    this.publish();
    try {
      while (this.pending.length > 0 && this.base && this.state.editable) {
        const text = this.text;
        const count = this.pending.length;
        const result = await this.transport.put(text, this.base.revision);
        if (result.kind === "ok") {
          // 書き込みの間に足された操作は、送った中身の上に重ねてあるので、そのまま残す。
          this.base = { text, revision: result.revision };
          this.seenRevision = result.revision;
          this.pending.splice(0, count);
          this.offline = false;
        } else if (result.kind === "conflict") {
          this.offline = false;
          this.accept(result.file);
        } else if (result.kind === "rejected") {
          // やり直しても通らない。操作を捨てて、ファイルの中身に戻す。
          const labels = this.pending.map((op) => op.label).join("、");
          this.pending = [];
          this.past = [];
          this.future = [];
          this.text = this.base.text;
          this.publish({ notices: this.notice({ kind: "error", title: "変更を書き込めませんでした", lines: [`${labels}は取り消しました。${result.message}`] }) });
        } else {
          this.offline = true;
          this.retryTimer = setTimeout(() => void this.flush(), this.retryMs);
          break;
        }
      }
    } finally {
      this.writing = false;
      this.publish();
    }
  }
}

function wake(waiters: (() => void)[]): void {
  for (const done of waiters.splice(0)) done();
}

function nodeExists(text: string, id: string): boolean {
  const json = parseJson(text).value;
  if (typeof json !== "object" || json === null || Array.isArray(json)) return false;
  const nodes = json.nodes;
  return typeof nodes === "object" && nodes !== null && !Array.isArray(nodes) && Object.hasOwn(nodes, id);
}
