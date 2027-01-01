// 監視（`build --watch`、`render --watch`）で、前に読んだときからファイルが変わったかを調べる（SPEC 14.6）。
// 状態は、ファイルを読む直前に記録する。処理が終わってから記録すると、処理中の変更を「処理済み」とみなしてしまう。

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ImageInfo } from "@fxgraph/core";
import { CliError } from "./errors";
import { formatIssue } from "./format";
import type { ImageStore } from "./images";

interface FileState {
  stamp: string;
  content: string;
  /** 記録した内容と違うものを読んだ可能性がある。今の内容が記録と同じでも、変わったとみなす。 */
  inconsistent: boolean;
  /** 監視中の処理が書いた成果物ではない、外部から来た内容か。 */
  external: boolean;
}

const FOLDER = "folder:";

/**
 * ファイルの今の状態を表す文字列。なければ "missing"。
 * 更新時刻と大きさを保ったまま置き換えたファイル（`cp -p` など）も見つけるため、状態の変更時刻と inode も含める。
 */
export function fileStamp(file: string): string {
  try {
    const stat = statSync(file);
    return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
  } catch {
    return "missing";
  }
}

function hashOf(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** ファイルの内容のハッシュ。フォルダなら、直下のグラフファイルの名前の一覧。 */
function contentOf(path: string): string {
  try {
    return hashOf(readFileSync(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EISDIR") return "missing";
    try {
      return FOLDER + JSON.stringify(readdirSync(path).filter((name) => name.endsWith(".fx.json")).sort());
    } catch {
      return "missing";
    }
  }
}

/** 監視するファイルと、読む直前の状態。 */
export class WatchedFiles {
  private readonly states = new Map<string, FileState>();

  constructor(private readonly feedback: OutputFeedback) {}

  /** ファイルの数。入力に指定されたフォルダは数えない。 */
  get size(): number {
    return [...this.states.values()].filter((state) => !state.content.startsWith(FOLDER)).length;
  }

  paths(): Iterable<string> {
    return this.states.keys();
  }

  /** ファイルかフォルダを読む直前に呼ぶ。2 回目以降に内容が違えば、1 回の処理で違う内容を読んだことを記録する。 */
  record(file: string): void {
    const absolute = resolve(file);
    const stamp = fileStamp(absolute);
    const state = this.states.get(absolute);
    if (!state) {
      const content = contentOf(absolute);
      this.states.set(absolute, { stamp, content, inconsistent: false, external: !this.feedback.isOwn(absolute, content) });
    } else if (stamp !== state.stamp) {
      if (contentOf(absolute) === state.content) state.stamp = stamp;
      else state.inconsistent = true;
    }
  }

  /** 状態を記録してから、load で読む。読んでいる間に書き換えられたら、記録した内容を読んだとは限らないとみなす。 */
  read<T>(file: string, load: () => T): T {
    this.record(file);
    const state = this.states.get(resolve(file))!;
    try {
      return load();
    } finally {
      if (fileStamp(resolve(file)) !== state.stamp) state.inconsistent = true;
    }
  }

  /** 検証に渡す関数（ImageStore.info）を、画像を読む直前の状態を記録するようにする。 */
  imageInfo(graphFile: string, images: ImageStore): (path: string) => ImageInfo | { error: string; hint?: string } {
    const baseDir = dirname(resolve(graphFile));
    return (path) => this.read(resolve(baseDir, path), () => images.info(path));
  }

  /**
   * 記録した後に、内容が変わったファイル。
   * 更新時刻だけが変わったファイル（ほかのターゲットが同じ内容で書き直した成果物など）は、変わっていないとみなす。
   */
  changedFiles(): string[] {
    const changed: string[] = [];
    for (const [file, state] of this.states) {
      const stamp = fileStamp(file);
      if (!state.inconsistent && stamp === state.stamp) continue;
      if (state.inconsistent || contentOf(file) !== state.content) changed.push(file);
      else state.stamp = stamp;
    }
    return changed;
  }

  /** 読んだ内容のうち、外部から来たものを表す文字列。前の処理と同じなら、その間に外部からの変更を取り込んでいない。 */
  externalKey(): string {
    const external = [...this.states].filter(([, state]) => state.external);
    return JSON.stringify(external.map(([file, state]) => [file, state.inconsistent ? "inconsistent" : state.content]).sort());
  }

  /** 今の内容を、処理済みとみなす。 */
  accept(files: readonly string[]): void {
    for (const file of files) {
      this.states.delete(file);
      this.record(file);
    }
  }

  /** 同じファイルの、今の状態を記録し直したもの。 */
  refreshed(): WatchedFiles {
    const next = new WatchedFiles(this.feedback);
    for (const file of this.states.keys()) next.record(file);
    return next;
  }

  /** まだ記録していないファイルだけ、other の状態を引き継ぐ。 */
  addMissing(other: WatchedFiles): void {
    for (const [file, state] of other.states) {
      if (!this.states.has(file)) this.states.set(file, state);
    }
  }
}

/** 監視しているときだけ状態を記録して、load で読む。監視しないときは、読むだけ。 */
export function readWatched<T>(watched: WatchedFiles | undefined, file: string, load: () => T): T {
  return watched ? watched.read(file, load) : load();
}

/** 同じファイルを指すパスを、同じ文字列にする（シンボリックリンク、大文字と小文字を区別しないファイルシステム）。 */
export function canonical(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return resolve(file);
  }
}

/**
 * 監視中の処理が書いた成果物を、監視しているグラフが読むときに、処理を無限に繰り返さないようにする。
 * 成果物を順に読んでいるだけなら、外部からの変更を取り込んだ後のやり直しは、読んでいる成果物の数までで収まる。超えたら、循環しているとみなす。
 */
export class OutputFeedback {
  /** 書いたファイルと、最後に書いた内容。 */
  private readonly written = new Map<string, string>();
  /** 外部からの変更を取り込まずに、処理をやり直した回数。 */
  private rounds = 0;

  wrote(file: string, data: string | Uint8Array): void {
    this.written.set(canonical(file), hashOf(data));
  }

  /** その内容が、自分が最後に書いたものか。ほかのプログラムが書き換えた成果物や、消された成果物は、自分のものとみなさない。 */
  isOwn(file: string, content: string): boolean {
    return this.written.get(canonical(file)) === content;
  }

  /** 変わったのが自分の成果物だけで、これ以上やり直しても収まらないか。 */
  isStuck(changed: readonly string[], watched: Iterable<WatchedFiles>): boolean {
    if (!changed.every((file) => this.isOwn(file, contentOf(file)))) return false;
    const read = new Set<string>();
    for (const files of watched) {
      for (const file of files.paths()) if (this.written.has(canonical(file))) read.add(canonical(file));
    }
    return this.rounds >= read.size;
  }

  /** 処理するたび、または変更がないことを確認するたびに呼ぶ。repeated は、外部からの変更を取り込まずに、処理をやり直したか。 */
  endRound(repeated: boolean): void {
    this.rounds = repeated ? this.rounds + 1 : 0;
  }
}

let recording: OutputFeedback | null = null;

/** 監視を始めるときに呼ぶ。これ以後に writeOutput で書いた成果物を記録する。 */
export function recordOutputs(): OutputFeedback {
  recording = new OutputFeedback();
  return recording;
}

/** 成果物を書く。監視しているときは、書いた内容を記録する。途中で失敗しても、そこまでに書いたファイルは記録に残る。 */
export function writeOutput(file: string, data: string | Uint8Array): void {
  writeFileSync(file, data);
  recording?.wrote(file, data);
}

/** 循環の警告。 */
export function printFeedbackWarning(changed: readonly string[]): void {
  console.error(
    formatIssue({
      severity: "warning",
      code: "W_OUTPUT_CYCLE",
      path: changed[0] ?? "",
      message: "自分の書き出した成果物をグラフが読んでいて、処理のたびに内容が変わります。やり直しを止めました。ほかのファイルが変わると、また処理します。",
      hint: "グラフが読む画像と、書き出し先を、別のファイルにする。",
    }),
  );
}

/** 監視中のエラーを出す。CliError でないもの（書き込みの失敗、ブラウザの停止など）でも、監視は続ける。 */
export function printWatchError(error: unknown): void {
  const issue =
    error instanceof CliError
      ? { code: error.code, path: error.path, message: error.message, ...(error.hint ? { hint: error.hint } : {}) }
      : { code: "E_INTERNAL", path: "", message: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  console.error(formatIssue({ severity: "error", ...issue }));
}
