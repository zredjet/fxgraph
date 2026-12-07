// 静的ビルド版「ゼロインストール Web プレイグラウンド」のエントリポイント（Wave 18）。
// Node サーバーなしで、GitHub Pages 等の静的ホスティング上でそのまま WebGL2 プレビュー＆編集ができる。

import "aizome-tokens.css";
import "./aizome/fonts.css";
import "./aizome/components.css";
import "@xyflow/react/dist/base.css";
import "./styles.css";

import { useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "./aizome/components";
import { PreviewEngine } from "./preview/engine";
import { createBrowserTransport, type BrowserTransportController, type PlaygroundBundle } from "./sync/browserTransport";
import { DocumentStore } from "./sync/document";
import { App } from "./ui/App";
import { UiStore, type Editor } from "./ui/state";

declare global {
  interface Window {
    __FXGRAPH_PLAYGROUND__?: PlaygroundBundle;
    showOpenFilePicker?: (options?: {
      types?: { description?: string; accept: Record<string, string[]> }[];
      multiple?: boolean;
    }) => Promise<{ getFile(): Promise<File> }[]>;
    showSaveFilePicker?: (options?: {
      suggestedName?: string;
      types?: { description?: string; accept: Record<string, string[]> }[];
    }) => Promise<{
      createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
    }>;
  }
}

function PlaygroundShell({
  editor,
  controller,
}: {
  editor: Editor;
  controller: BrowserTransportController;
}): ReactNode {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);

  const openFile = async (): Promise<void> => {
    setStatus(null);
    if (typeof window.showOpenFilePicker === "function") {
      try {
        const handles = await window.showOpenFilePicker({
          multiple: false,
          types: [{ description: "fxgraph JSON", accept: { "application/json": [".json", ".fx.json"] } }],
        });
        const file = await handles[0]?.getFile();
        if (!file) return;
        const text = await file.text();
        controller.openLocalText(file.name, text);
        setStatus(`${file.name} を読み込みました`);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    fileInputRef.current?.click();
  };

  const saveFile = async (): Promise<void> => {
    setStatus(null);
    const { name, text } = controller.getCurrent();
    if (typeof window.showSaveFilePicker === "function") {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: "fxgraph JSON", accept: { "application/json": [".fx.json", ".json"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        setStatus(`${name} を保存しました`);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`${name} をダウンロードしました`);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", overflow: "hidden" }}>
      <div className="fx-playground-bar" data-testid="playground-bar">
        <span className="fx-playground-bar__badge">Web Playground</span>
        <span>ゼロインストール版（ブラウザ内で WebGL2 描画・localStorage に自動保存）</span>
        <span className="fx-grow" />
        {status && <span className="fx-mono">{status}</span>}
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.fx.json,application/json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void file.text().then((text) => {
              controller.openLocalText(file.name, text);
              setStatus(`${file.name} を読み込みました`);
            });
          }}
        />
        <Button variant="secondary" size="sm" data-testid="playground-open" onClick={() => void openFile()}>
          .fx.json を開く
        </Button>
        <Button variant="primary" size="sm" data-testid="playground-save" onClick={() => void saveFile()}>
          .fx.json を保存
        </Button>
      </div>
      <div style={{ flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column" }}>
        <App editor={editor} transport={controller.transport} />
      </div>
    </div>
  );
}

const bundle: PlaygroundBundle = window.__FXGRAPH_PLAYGROUND__ ?? { presets: [] };
const controller = createBrowserTransport(bundle);
const editor: Editor = {
  doc: new DocumentStore(controller.transport),
  ui: new UiStore(),
  engine: new PreviewEngine(),
};

createRoot(document.getElementById("root")!).render(<PlaygroundShell editor={editor} controller={controller} />);
void editor.doc.start();
