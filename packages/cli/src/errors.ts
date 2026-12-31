/**
 * CLI が自分で出すエラー。検証の Issue と同じ 4 点（コード、場所、メッセージ、修正方法）を持つ。
 * 終了コードは SPEC 10.4。入力の誤りは 1、描画時の失敗は 2。
 */
export class CliError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    message: string,
    readonly hint?: string,
    readonly exitCode: 1 | 2 = 1,
  ) {
    super(message);
  }
}
