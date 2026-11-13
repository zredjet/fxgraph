// エディタのページ（SPEC 14.1）。中身は、画面のバンドル（packages/editor。editor.js と editor.css）が描く。
//
// ページは、このサーバー以外から何も読み込めない（Content-Security-Policy）。スクリプトもスタイルも、
// 同じサーバーが渡すバンドルだけを読む。ページの中に直接書いたスクリプトは動かない。

export const EDITOR_HTML = `<!doctype html>
<html lang="ja" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>fxgraph editor</title>
<link rel="stylesheet" href="/editor.css">
</head>
<body>
<div id="root"></div>
<script src="/editor.js"></script>
</body>
</html>
`;
