// ノード単位の内容フィンガープリント計算（Wave 22 差分キャッシュ用）。
// 純粋な TypeScript（DOM・Node 非依存）。あるノードの出力テクスチャを決定する全要素
// （キャンバス寸法・フレーム数・ループ・pxScale・種別・disabled・パラメータ式・入力上流ハッシュ・画像リビジョン・状態ステップ分割）を
// 決定的な正規化文字列へ畳み込む。

import type { Registry } from "./compile";
import { flipbookGraph } from "./flipbook";
import { frameSlices } from "./pace";
import { canvasPxScale } from "./resolve";
import { volumeGraph } from "./volume";
import type { CompiledGraph, CompiledNode, ValueExpr } from "./types";

/** 2 つの 32bit FNV-1a ハッシュ（異なるシード）を連結した 16 桁 hex（衝突耐性と計算速度の両立）。 */
function hashString(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function canonicalStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (Object.is(v, -0) ? { __fxNegZero: true } : v));
}

function serializeValueExpr(expr: ValueExpr, imageVersions?: ReadonlyMap<string, number>): unknown {
  if (expr.kind === "file") {
    const ver = imageVersions?.get(expr.file.path) ?? 0;
    return { kind: "file", path: expr.file.path, width: expr.file.width, height: expr.file.height, frames: expr.file.frames ?? 1, ver };
  }
  return expr;
}

function isStatefulNode(node: CompiledNode, registry: Registry): boolean {
  const def = registry.get(node.type);
  return def?.impl.kind === "render" && def.impl.stateful === true;
}

/**
 * グラフ内の全ノードについて、出力テクスチャを一意に決めるフィンガープリント（16 桁 hex）を計算する。
 * 上流ノードのパラメータ・接続・キャンバス条件・画像のバージョンが変わっていなければ同一ハッシュになるため、
 * 下流ノードのみを編集した際に上流ノード（sim.* / particle.simulate / filter.trail 等）の再描画を安全にスキップできる。
 */
export function computeNodeFingerprints(
  graph: CompiledGraph,
  registry: Registry,
  imageVersions?: ReadonlyMap<string, number>,
  only?: readonly string[],
): Map<string, string> {
  const { canvas, nodes } = graph;
  const pxScale = canvasPxScale(canvas);
  const canvasKey = `${canvas.width}x${canvas.height}:${canvas.frames}:${canvas.loop ? 1 : 0}:${pxScale}`;

  /** 連番のノードのハッシュ。シートの絵は、コマのキャンバスと上流だけで決まり、グラフのフレーム数や時刻には依らない。 */
  const computeFlipbook = (id: string): string => {
    const book = graph.flipbooks.get(id)!;
    const inner = computeNodeFingerprints(flipbookGraph(graph, book), registry, imageVersions, [book.source]);
    return hashString(canonicalStringify({ flipbook: inner.get(book.source) ?? "missing", cells: book.cells, columns: book.columns }));
  };

  /** 立体のノードのハッシュ。断面の絵（上流）と、自身のパラメータ、キャンバスで決まる。 */
  const computeVolume = (id: string): string => {
    const volume = graph.volumes.get(id)!;
    const sources = volume.glow === null ? [volume.source] : [volume.source, volume.glow];
    const inner = computeNodeFingerprints(volumeGraph(graph, volume), registry, imageVersions, sources);
    const params = Object.entries(nodes[id]!.params).sort(([a], [b]) => (a < b ? -1 : 1));
    return hashString(canonicalStringify({ volume: inner.get(volume.source) ?? "missing", glow: volume.glow === null ? null : (inner.get(volume.glow) ?? "missing"), canvas: canvasKey, params }));
  };

  // 状態を持つノードが存在する場合はフレームごとの区切り数（substeps 最大値）も評価結果（dt）に影響する。
  let slicesKey = "";
  if (graph.pacers.length > 0) {
    const list: number[] = new Array(canvas.frames);
    for (let f = 0; f < canvas.frames; f++) list[f] = frameSlices(graph, registry, f);
    slicesKey = list.join(",");
  }

  const fingerprints = new Map<string, string>();
  const dependsOnStateful = new Map<string, boolean>();
  const visiting = new Set<string>();

  const compute = (id: string): string => {
    const existing = fingerprints.get(id);
    if (existing !== undefined) return existing;
    const node = nodes[id];
    if (!node || visiting.has(id)) return "missing";
    if (graph.flipbooks.has(id)) {
      const fp = computeFlipbook(id);
      fingerprints.set(id, fp);
      dependsOnStateful.set(id, false);
      return fp;
    }
    if (graph.volumes.has(id)) {
      const fp = computeVolume(id);
      fingerprints.set(id, fp);
      dependsOnStateful.set(id, false);
      return fp;
    }
    visiting.add(id);

    const inputKeys = Object.keys(node.inputs).sort();
    let hasStatefulDep = isStatefulNode(node, registry);
    const inputEntries: [string, string | null][] = [];

    if (node.disabled === true) {
      // バイパスノードは Renderer と同じ規則で主入力のみ（in 優先、なければ最初の非 null 入力）に依存する。
      const primaryKey =
        node.inputs.in !== undefined && node.inputs.in !== null
          ? "in"
          : (Object.keys(node.inputs).find((k) => node.inputs[k] !== null) ?? null);
      const primarySrc = primaryKey ? (node.inputs[primaryKey] ?? null) : null;
      const upHash = primarySrc ? compute(primarySrc) : null;
      if (primarySrc && dependsOnStateful.get(primarySrc)) hasStatefulDep = true;
      const payload = canonicalStringify({
        canvas: canvasKey,
        disabled: true,
        primary: upHash,
        ...(hasStatefulDep ? { slices: slicesKey } : {}),
      });
      const fp = hashString(payload);
      fingerprints.set(id, fp);
      dependsOnStateful.set(id, hasStatefulDep);
      visiting.delete(id);
      return fp;
    }

    for (const slot of inputKeys) {
      const src = node.inputs[slot] ?? null;
      if (src) {
        const upHash = compute(src);
        if (dependsOnStateful.get(src)) hasStatefulDep = true;
        inputEntries.push([slot, upHash]);
      } else {
        inputEntries.push([slot, null]);
      }
    }

    const paramKeys = Object.keys(node.params).sort();
    const paramEntries: [string, unknown][] = paramKeys.map((k) => [k, serializeValueExpr(node.params[k]!, imageVersions)]);

    const payload = canonicalStringify({
      canvas: canvasKey,
      type: node.type,
      inputs: inputEntries,
      params: paramEntries,
      ...(hasStatefulDep ? { slices: slicesKey } : {}),
    });
    const fp = hashString(payload);
    fingerprints.set(id, fp);
    dependsOnStateful.set(id, hasStatefulDep);
    visiting.delete(id);
    return fp;
  };

  // 連番の上流を調べるときは、コマの絵に要るノードだけを計算する。
  for (const id of only ?? Object.keys(nodes)) compute(id);
  return fingerprints;
}
