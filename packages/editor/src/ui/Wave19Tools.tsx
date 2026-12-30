// Wave 19 GUI ツール：
// - ShaderExportModal（Godot 4 `.gdshader` / WebGL2・PixiJS `.frag` / Unity URP `.shader` のブラウザ内ライブ変換・コピー・ダウンロード）

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { exportGraphShader, type ShaderTarget, type ShaderUniformMeta } from "@fxgraph/core";
import { Button } from "../aizome/components";
import { registryFor } from "../model/parts";
import { useDoc, useSession } from "./state";

const SHADER_TARGET_META: readonly { target: ShaderTarget; label: string; ext: string; note: string }[] = [
  { target: "godot", label: "Godot 4", ext: ".gdshader", note: "canvas_item shader（.gdshader・color params は source_color uniform 化）" },
  { target: "glsl", label: "GLSL", ext: ".frag", note: "GLSL ES 3.00 fragment shader（.frag・WebGL2 / Phaser 対応）" },
  { target: "pixi", label: "PixiJS v8", ext: ".pixi.frag", note: "PixiJS v8 Filter / GlProgram GLSL 300 es（.pixi.frag・vTextureCoord / finalColor / プリマルチプライ出力）" },
  { target: "wgsl", label: "WebGPU", ext: ".wgsl", note: "WebGPU WGSL fragment shader（.wgsl・@group(0) @binding(0) FxUniforms 構造体自動生成）" },
  { target: "unity", label: "Unity URP", ext: ".shader", note: "URP HLSL ShaderLab（.shader・Color / Float Properties 自動出力）" },
];

function colorSwatchCss(uniform: ShaderUniformMeta): string | null {
  if (!uniform.isColor || !Array.isArray(uniform.defaultValue) || uniform.defaultValue.length < 3) return null;
  const r = Math.round(Math.max(0, Math.min(1, uniform.defaultValue[0] ?? 0)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, uniform.defaultValue[1] ?? 0)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, uniform.defaultValue[2] ?? 0)) * 255);
  const a = uniform.defaultValue[3] ?? 1;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(2)})`;
}

function downloadTextFile(text: string, filename: string): void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** ステートレスグラフを Godot / GLSL / Unity シェーダへライブ変換してコピー・保存するモーダル（UI 専用・Playground 動作対応）。 */
export function ShaderExportModal({ onClose }: { onClose: () => void }): ReactNode {
  const doc = useDoc();
  const { model } = useSession();
  const [target, setTarget] = useState<ShaderTarget>("godot");
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const baseName = useMemo(() => (doc.name || "effect").replace(/\.fx\.json$/, "") || "effect", [doc.name]);
  const targetMeta = SHADER_TARGET_META.find((m) => m.target === target) ?? SHADER_TARGET_META[0]!;

  const compiledOutput = useMemo(() => {
    if (!model.compiled) return null;
    return exportGraphShader(model.compiled, registryFor(doc.text), target, {
      name: baseName,
      ...(model.json !== null ? { rawGraph: model.json } : {}),
    });
  }, [model.compiled, model.json, doc.text, target, baseName]);

  const copyCode = async (): Promise<void> => {
    if (!compiledOutput || !compiledOutput.ok) return;
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      setCopyStatus("failed");
      return;
    }
    try {
      await navigator.clipboard.writeText(compiledOutput.code);
      setCopyStatus("copied");
      setTimeout(() => setCopyStatus("idle"), 1600);
    } catch {
      setCopyStatus("failed");
    }
  };

  const downloadCode = (): void => {
    if (!compiledOutput || !compiledOutput.ok) return;
    downloadTextFile(compiledOutput.code, `${baseName}${targetMeta.ext}`);
  };

  return createPortal(
    <div
      className="fx-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fx-modal fx-w18-modal fx-w18-modal--wide fx-shader-modal" role="dialog" aria-modal="true" aria-label="シェーダ書き出し" data-testid="shader-export-modal">
        <div className="fx-w18-modal__head">
          <h2>シェーダ書き出し（compile-shader）</h2>
          <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        <div className="fx-w18-modal__body">
          <div className="fx-shader-modal__targets">
            <div className="fx-segment" role="group" aria-label="シェーダ形式">
              {SHADER_TARGET_META.map((item) => (
                <button
                  key={item.target}
                  type="button"
                  data-testid={`shader-target-${item.target}`}
                  aria-pressed={target === item.target}
                  onClick={() => {
                    setTarget(item.target);
                    setCopyStatus("idle");
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="fx-caption">{targetMeta.note}</span>
          </div>

          {!model.compiled ? (
            <div className="fx-shader-modal__error" data-testid="shader-export-error">
              <strong>グラフの検証エラーを修正してください</strong>
              <p className="fx-caption">検証が通っているグラフのみネイティブシェーダへ変換できます。</p>
            </div>
          ) : !compiledOutput ? null : !compiledOutput.ok ? (
            <div className="fx-shader-modal__error" data-testid="shader-export-error">
              <strong>単一リアルタイムシェーダへ変換できません</strong>
              <p className="fx-caption">{compiledOutput.message}</p>
              <ul className="fx-shader-modal__list">
                {compiledOutput.unsupportedNodes.map((u) => (
                  <li key={u.id}>
                    <span className="fx-mono">
                      {u.id} ({u.type})
                    </span>
                    <span>{u.reason}</span>
                  </li>
                ))}
              </ul>
              <p className="fx-caption">状態を持つノードを含むエフェクトは「ゲームエンジン書き出し…」からスプライトシート（＋フローマップ補間）で書き出せます。</p>
            </div>
          ) : (
            <>
              <div className="fx-shader-modal__stats" data-testid="shader-export-stats">
                <span>
                  統合ノード: <strong className="fx-mono">{compiledOutput.fusedNodes}</strong>
                </span>
                <span>
                  Uniform: <strong className="fx-mono">{compiledOutput.uniforms.length}</strong>
                </span>
                <span>
                  出力ファイル: <strong className="fx-mono">{baseName}{targetMeta.ext}</strong>
                </span>
              </div>

              {compiledOutput.uniforms.length > 0 && (
                <div className="fx-shader-modal__uniforms" data-testid="shader-uniforms">
                  {compiledOutput.uniforms.map((u) => {
                    const swatch = colorSwatchCss(u);
                    return (
                      <span key={u.name} className="fx-shader-uniform" data-testid={`shader-uniform-${u.paramName}`}>
                        {swatch && <span className="fx-shader-uniform__swatch" style={{ backgroundColor: swatch }} aria-hidden="true" />}
                        <span className="fx-mono">{u.name}</span>
                        <span className="fx-shader-uniform__type fx-mono">{u.isColor ? "color" : u.type}</span>
                      </span>
                    );
                  })}
                </div>
              )}

              {compiledOutput.warnings.length > 0 && (
                <ul className="fx-shader-modal__warnings" data-testid="shader-export-warnings">
                  {compiledOutput.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}

              <pre className="fx-shader-modal__code fx-mono" data-testid="shader-export-code">
                {compiledOutput.code}
              </pre>
              {copyStatus === "failed" && (
                <p className="fx-caption fx-error-text" role="alert" data-testid="shader-export-copy-error">
                  クリップボードへ書き込めませんでした。上のコードを選択して手動コピーしてください。
                </p>
              )}
            </>
          )}
        </div>
        <div className="fx-w18-modal__foot">
          <Button variant="ghost" size="sm" onClick={onClose}>
            閉じる
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-testid="shader-export-copy"
            disabled={!compiledOutput || !compiledOutput.ok}
            onClick={() => void copyCode()}
          >
            {copyStatus === "copied" ? "コピーしました" : "コードをコピー"}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="shader-export-download"
            disabled={!compiledOutput || !compiledOutput.ok}
            onClick={downloadCode}
          >
            ダウンロード ({targetMeta.ext})
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
