// エディタの画面の入口（SPEC 14.1）。`fxgraph editor` のサーバーが返すページに読み込まれる。
//
// スタイルは、ここから読み込んだものが editor.css にまとまる（scripts/build.mjs）。
// aizome-tokens.css は、Aizome の tokens.json からビルド時に作る。

import "aizome-tokens.css";
import "./aizome/fonts.css";
import "./aizome/components.css";
import "@xyflow/react/dist/base.css";
import "./styles.css";

import { createRoot } from "react-dom/client";
import { PreviewEngine } from "./preview/engine";
import { DocumentStore } from "./sync/document";
import { httpTransport } from "./sync/transport";
import { App } from "./ui/App";
import { UiStore, type Editor } from "./ui/state";

const transport = httpTransport();
const editor: Editor = { doc: new DocumentStore(transport), ui: new UiStore(), engine: new PreviewEngine() };

createRoot(document.getElementById("root")!).render(<App editor={editor} transport={transport} />);
void editor.doc.start();
