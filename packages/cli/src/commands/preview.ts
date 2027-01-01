import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileGraph, parseJson, registry, sheetLayout, validateText, type CompiledGraph, type JsonObject, type JsonValue } from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { buildSilhouette, composeSheet, compositeOver } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { encodePng } from "../png";
import { loadRefSpec, parseRefGrid, type RefSpec } from "../ref";
import { flipbookWarnings, frameStats, loopSeam, renderWarnings } from "../stats";
import { parseVariants, type VariantSpec } from "../variants";
import { applyOverrides, expandPaths, extractGraphVariants, graphName, parseBackground, parseScale } from "./render";

const USAGE =
  "`fxgraph preview <file または フォルダ>... [--out <file.html>] [--scale <n>] [--title <題名>] [--interactive] [--all-variants] [--variant <名前>:<k>=<v>,...]... [--bg <color>] [--ref <silhouette|PNG|GIF>] [--ref-grid <列>x<行>] [--jobs <n>]` の形で実行する。";

interface GalleryItem {
  name: string;
  baseName: string;
  groupId: number;
  variantName?: string;
  source: string;
  description: string;
  width: number;
  height: number;
  scale: number;
  frames: number;
  columns: number;
  rows: number;
  fps: number;
  loop: boolean;
  anchor: [number, number];
  frameDurations?: number[];
  events?: { frame: number; name: string }[];
  clips?: { name: string; from: number; to: number; loop: boolean }[];
  warnings: string[];
  params: { name: string; value: string }[];
  sheetDataUri: string;
  backSheetDataUri?: string;
}

interface EmbeddedRefData {
  name: string;
  width: number;
  height: number;
  frames: string[];
  delaysMs?: number[];
}

interface PreviewHtmlOptions {
  interactiveDefault: boolean;
  initialBgHex?: string;
  ref?: EmbeddedRefData;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function safeJsonScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}`;
}

function encodeRefForHtml(spec: RefSpec | null, defaultWidth: number, defaultHeight: number): EmbeddedRefData | undefined {
  if (!spec) return undefined;
  if (spec.kind === "silhouette") {
    const sil = buildSilhouette(defaultWidth, defaultHeight);
    const png = encodePng(sil.width, sil.height, sil.data);
    return {
      name: "silhouette",
      width: sil.width,
      height: sil.height,
      frames: [`data:image/png;base64,${Buffer.from(png).toString("base64")}`],
    };
  }
  const first = spec.frames[0];
  if (!first) return undefined;
  const frames = spec.frames.map((img) => {
    const png = encodePng(img.width, img.height, img.data);
    return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  });
  return {
    name: basename(spec.path),
    width: first.width,
    height: first.height,
    frames,
    ...(spec.delaysMs && spec.delaysMs.length === frames.length ? { delaysMs: spec.delaysMs } : {}),
  };
}

function extractParamBadges(json: JsonValue): { name: string; value: string }[] {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return [];
  const raw = (json as JsonObject).params;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  return Object.entries(raw).map(([name, entry]) => {
    const val = typeof entry === "object" && entry !== null && !Array.isArray(entry) && "value" in entry ? entry.value : entry;
    return { name, value: typeof val === "string" ? val : JSON.stringify(val) };
  });
}

function buildGalleryHtml(title: string, items: readonly GalleryItem[], opts: PreviewHtmlOptions): string {
  const safeTitle = escapeHtml(title);
  const { interactiveDefault, initialBgHex, ref } = opts;
  const initialBgMode = initialBgHex ? "custom" : "dark";
  const pickerHex = initialBgHex ?? "#fafbfd";
  const hasRef = ref !== undefined;
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;">
<title>${safeTitle}</title>
<style>
  :root {
    --bg: #0e131e; --surface: #151b29; --subtle: #1c2436; --border: #2a344a;
    --text: #e6ecf5; --muted: #93a0b8; --primary: #6c9ef8; --primary-soft: rgba(108,158,248,0.16);
    --warn: #f5b942; --ok: #47c985; --custom-bg: ${escapeHtml(pickerHex)};
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", sans-serif; }
  header { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border); }
  header h1 { margin: 0; font-size: 15px; font-weight: 600; }
  .grow { flex: 1; }
  .ctrl { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  button, input[type="search"], select { font: inherit; color: var(--text); background: var(--subtle); border: 1px solid var(--border); border-radius: 6px; padding: 4px 10px; }
  button { cursor: pointer; }
  button:hover { border-color: var(--primary); }
  button[aria-pressed="true"] { background: var(--primary-soft); border-color: var(--primary); color: #a8c7ff; }
  input[type="search"] { width: 190px; }
  input[type="color"] { width: 28px; height: 26px; padding: 1px; border: 1px solid var(--border); border-radius: 6px; background: var(--subtle); cursor: pointer; }
  main { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 14px; padding: 16px; }
  main[hidden], section[hidden], .ctrl[hidden] { display: none; }
  .card { display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
  .card[hidden] { display: none; }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--border); }
  .card-name { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge { font-size: 11px; padding: 1px 6px; border-radius: 99px; font-weight: 600; }
  .badge-ok { background: rgba(71,201,133,0.16); color: var(--ok); }
  .badge-warn { background: rgba(245,185,66,0.18); color: var(--warn); }
  .stage { position: relative; display: flex; align-items: center; justify-content: center; height: 220px; padding: 10px; background: #000; }
  body[data-bg="light"] .stage { background: #f2f4f8; }
  body[data-bg="custom"] .stage { background: var(--custom-bg); }
  body[data-bg="checker"] .stage { background-image: linear-gradient(45deg, #2b303b 25%, transparent 25%), linear-gradient(-45deg, #2b303b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2b303b 75%), linear-gradient(-45deg, transparent 75%, #2b303b 75%); background-size: 16px 16px; background-position: 0 0, 0 8px, 8px -8px, -8px 0; background-color: #3a404f; }
  .stage canvas { max-width: 100%; max-height: 100%; image-rendering: pixelated; }
  .event-pill { position: absolute; top: 6px; left: 8px; padding: 2px 7px; border-radius: 99px; background: rgba(245,185,66,0.9); color: #0e131e; font-size: 11px; font-weight: 700; pointer-events: none; }
  .event-pill[hidden] { display: none; }
  .scrub { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-top: 1px solid var(--border); background: var(--subtle); }
  .scrub input[type="range"] { flex: 1; accent-color: var(--primary); }
  .frame-num { font-family: ui-monospace, monospace; font-size: 11px; color: var(--muted); min-width: 44px; text-align: right; }
  .meta { padding: 8px 12px 10px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
  .desc { color: var(--text); font-size: 12px; }
  .tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
  .tag { font-family: ui-monospace, monospace; font-size: 11px; padding: 1px 6px; border-radius: 4px; background: var(--subtle); border: 1px solid var(--border); color: var(--muted); }
  .pg { display: flex; flex-direction: column; gap: 12px; padding: 16px; height: calc(100vh - 58px); }
  .pg-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; }
  .pg-wrap { position: relative; flex: 1; min-height: 360px; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: #0a0e17; }
  body[data-bg="light"] .pg-wrap { background: #e8edf5; }
  body[data-bg="custom"] .pg-wrap { background: var(--custom-bg); }
  body[data-bg="checker"] .pg-wrap { background-image: linear-gradient(45deg, #2b303b 25%, transparent 25%), linear-gradient(-45deg, #2b303b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2b303b 75%), linear-gradient(-45deg, transparent 75%, #2b303b 75%); background-size: 20px 20px; background-position: 0 0, 0 10px, 10px -10px, -10px 0; background-color: #3a404f; }
  .pg-wrap canvas { display: block; width: 100%; height: 100%; cursor: crosshair; }
  .pg-hint { position: absolute; left: 12px; bottom: 10px; padding: 4px 10px; border-radius: 6px; background: rgba(14,19,30,0.78); color: var(--muted); font-size: 12px; pointer-events: none; }
  .pg-events { position: absolute; right: 12px; top: 12px; display: flex; flex-direction: column; gap: 4px; pointer-events: none; }
  .pg-ev { padding: 2px 8px; border-radius: 6px; background: rgba(245,185,66,0.92); color: #0e131e; font-family: ui-monospace, monospace; font-size: 11px; font-weight: 700; }
  .var-chip { font-size: 12px; padding: 3px 9px; }
</style>
</head>
<body data-bg="${initialBgMode}">
<header>
  <h1>${safeTitle}</h1>
  <div class="ctrl">
    <button type="button" id="mode-gallery" aria-pressed="${interactiveDefault ? "false" : "true"}">一覧</button>
    <button type="button" id="mode-playground" aria-pressed="${interactiveDefault ? "true" : "false"}">プレイグラウンド</button>
  </div>
  <span style="color:var(--muted)" id="count-label">${items.length} 件</span>
  <span class="grow"></span>
  <input type="search" id="filter" placeholder="名前・説明で絞り込み…" aria-label="エフェクトを絞り込み">
  <div class="ctrl">
    <button type="button" id="toggle-play" aria-pressed="true">一時停止</button>
    <button type="button" data-speed="0.25" aria-pressed="false">0.25×</button>
    <button type="button" data-speed="0.5" aria-pressed="false">0.5×</button>
    <button type="button" data-speed="1" aria-pressed="true">1×</button>
  </div>
  <div class="ctrl">
    <button type="button" data-bg="dark" aria-pressed="${initialBgMode === "dark" ? "true" : "false"}">暗</button>
    <button type="button" data-bg="light" aria-pressed="false">明</button>
    <button type="button" data-bg="checker" aria-pressed="false">市松</button>
    <button type="button" data-bg="custom" aria-pressed="${initialBgMode === "custom" ? "true" : "false"}">指定色</button>
    <input type="color" id="bg-color-picker" value="${escapeHtml(pickerHex)}" title="背景色を選択" aria-label="カスタム背景色">
    <button type="button" id="toggle-anchor" aria-pressed="false">基準点</button>
    <button type="button" id="toggle-ref" aria-pressed="${hasRef ? "true" : "false"}"${hasRef ? "" : " hidden"}>参照画像</button>
  </div>
</header>
<main id="grid"${interactiveDefault ? " hidden" : ""}></main>
<section id="playground" class="pg"${interactiveDefault ? "" : " hidden"}>
  <div class="pg-bar">
    <label>エフェクト: <select id="pg-select"></select></label>
    <div class="ctrl" id="pg-variants" hidden></div>
    <label>クリップ: <select id="pg-clip"><option value="">全体</option></select></label>
    <label>拡大: <select id="pg-scale"><option value="1">1×</option><option value="2" selected>2×</option><option value="3">3×</option><option value="4">4×</option></select></label>
    <button type="button" id="pg-additive" aria-pressed="false">加算合成</button>
    <button type="button" id="pg-ref-layer" aria-pressed="false"${hasRef ? "" : " hidden"}>参照を前面</button>
    <button type="button" id="pg-ref-alpha" aria-pressed="false"${hasRef ? "" : " hidden"}>参照 50%</button>
    <button type="button" id="pg-burst">中央に連打テスト</button>
    <button type="button" id="pg-clear">クリア</button>
    <span class="grow"></span>
    <span style="color:var(--muted)" id="pg-active">発生中: 0</span>
  </div>
  <div class="pg-wrap">
    <canvas id="pg-canvas"></canvas>
    <div class="pg-events" id="pg-events"></div>
    <div class="pg-hint">クリックまたはドラッグでカーソル位置（基準点合わせ）に発生 / スペースで中央発生${hasRef ? ` / 参照: ${escapeHtml(ref.name)}` : ""}</div>
  </div>
</section>
<script>
const ITEMS = ${safeJsonScript(items)};
const REF_DATA = ${safeJsonScript(ref ?? null)};
const grid = document.getElementById("grid");
const pgSection = document.getElementById("playground");
const bgPicker = document.getElementById("bg-color-picker");
let playing = true;
let speed = 1;
let showAnchor = false;
let showRef = Boolean(REF_DATA);
let refInFront = false;
let refHalfAlpha = false;
let customBgHex = ${safeJsonScript(pickerHex)};
const cards = [];

const refImages = REF_DATA
  ? REF_DATA.frames.map((uri) => {
      const im = new Image();
      im.src = uri;
      return im;
    })
  : [];

function hexLuma(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function isLightStageBg() {
  const mode = document.body.dataset.bg;
  if (mode === "light") return true;
  if (mode === "custom") return hexLuma(customBgHex) >= 0.5;
  return false;
}

function drawRefFitted(ctx, dx, dy, dw, dh, frameIndex) {
  if (!showRef || !REF_DATA || refImages.length === 0) return;
  const im = refImages[frameIndex % refImages.length];
  if (!im || !im.complete || im.naturalWidth === 0) return;
  const scale = Math.min(dw / im.naturalWidth, dh / im.naturalHeight);
  const rw = Math.round(im.naturalWidth * scale);
  const rh = Math.round(im.naturalHeight * scale);
  const rx = Math.round(dx + (dw - rw) * 0.5);
  const ry = Math.round(dy + (dh - rh) * 0.5);
  ctx.save();
  ctx.globalAlpha = refHalfAlpha ? 0.5 : 1;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(im, rx, ry, rw, rh);
  ctx.restore();
}

for (const item of ITEMS) {
  const el = document.createElement("article");
  el.className = "card";
  el.dataset.search = (item.name + " " + item.baseName + " " + (item.variantName || "") + " " + item.description + " " + item.source).toLowerCase();

  const head = document.createElement("div");
  head.className = "card-head";
  const title = document.createElement("span");
  title.className = "card-name";
  title.textContent = item.name;
  const badge = document.createElement("span");
  badge.className = "badge " + (item.warnings.length ? "badge-warn" : "badge-ok");
  badge.textContent = item.warnings.length ? item.warnings.join(", ") : "OK";
  head.append(title, badge);

  const stage = document.createElement("div");
  stage.className = "stage";
  const canvas = document.createElement("canvas");
  canvas.width = item.width * item.scale;
  canvas.height = item.height * item.scale;
  const eventPill = document.createElement("span");
  eventPill.className = "event-pill";
  eventPill.hidden = true;
  stage.append(canvas, eventPill);

  const scrub = document.createElement("div");
  scrub.className = "scrub";
  const range = document.createElement("input");
  range.type = "range";
  range.min = "0";
  range.max = String(Math.max(0, item.frames - 1));
  range.value = "0";
  const frameLabel = document.createElement("span");
  frameLabel.className = "frame-num";
  frameLabel.textContent = "1 / " + item.frames;
  scrub.append(range, frameLabel);

  const meta = document.createElement("div");
  meta.className = "meta";
  if (item.description) {
    const desc = document.createElement("div");
    desc.className = "desc";
    desc.textContent = item.description;
    meta.append(desc);
  }
  const info = document.createElement("div");
  const clipText = item.clips && item.clips.length ? " / clips: " + item.clips.map((c) => c.name).join(",") : "";
  info.textContent = item.width + "×" + item.height + " / " + item.frames + "f / " + item.fps + "fps / " + (item.loop ? "loop" : "1回") + clipText;
  meta.append(info);
  if (item.params.length) {
    const tags = document.createElement("div");
    tags.className = "tags";
    for (const p of item.params) {
      const t = document.createElement("span");
      t.className = "tag";
      t.textContent = p.name + "=" + p.value;
      tags.append(t);
    }
    meta.append(tags);
  }

  el.append(head, stage, scrub, meta);
  grid.append(el);

  const img = new Image();
  const backImg = item.backSheetDataUri ? new Image() : null;
  const state = { item, el, canvas, ctx: canvas.getContext("2d"), img, backImg, range, frameLabel, eventPill, frame: 0, acc: 0, manual: false };
  img.onload = () => drawCard(state);
  img.src = item.sheetDataUri;
  if (backImg && item.backSheetDataUri) {
    backImg.onload = () => drawCard(state);
    backImg.src = item.backSheetDataUri;
  }
  range.addEventListener("input", () => {
    state.frame = Number(range.value);
    state.manual = true;
    drawCard(state);
  });
  cards.push(state);
}

for (const im of refImages) {
  im.addEventListener("load", () => {
    for (const c of cards) drawCard(c);
  });
}

function frameDurationSec(item, frame) {
  const mult = item.frameDurations && item.frameDurations.length === item.frames ? (item.frameDurations[frame] || 1) : 1;
  return Math.max(0.005, mult / item.fps);
}

function drawCard(c) {
  const { item, ctx, canvas, img, backImg } = c;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!img.complete || img.naturalWidth === 0) return;
  const cw = item.width * item.scale;
  const ch = item.height * item.scale;
  const sx = (c.frame % item.columns) * cw;
  const sy = Math.floor(c.frame / item.columns) * ch;
  ctx.imageSmoothingEnabled = false;
  if (backImg && backImg.complete && backImg.naturalWidth > 0) {
    ctx.drawImage(backImg, sx, sy, cw, ch, 0, 0, cw, ch);
    if (!refInFront) drawRefFitted(ctx, 0, 0, cw, ch, c.frame);
    ctx.drawImage(img, sx, sy, cw, ch, 0, 0, cw, ch);
    if (refInFront) drawRefFitted(ctx, 0, 0, cw, ch, c.frame);
  } else {
    if (!refInFront) drawRefFitted(ctx, 0, 0, cw, ch, c.frame);
    ctx.drawImage(img, sx, sy, cw, ch, 0, 0, cw, ch);
    if (refInFront) drawRefFitted(ctx, 0, 0, cw, ch, c.frame);
  }
  if (showAnchor) {
    const ax = Math.round(item.anchor[0] * cw) + 0.5;
    const ay = Math.round(item.anchor[1] * ch) + 0.5;
    ctx.strokeStyle = "rgba(0,0,0,0.8)";
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(ax - 8, ay); ctx.lineTo(ax + 8, ay); ctx.moveTo(ax, ay - 8); ctx.lineTo(ax, ay + 8); ctx.stroke();
    ctx.strokeStyle = "#38e0ff";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(ax - 8, ay); ctx.lineTo(ax + 8, ay); ctx.moveTo(ax, ay - 8); ctx.lineTo(ax, ay + 8); ctx.stroke();
  }
  c.range.value = String(c.frame);
  c.frameLabel.textContent = (c.frame + 1) + " / " + item.frames;
  if (item.events && item.events.length) {
    const names = item.events.filter((ev) => ev.frame === c.frame).map((ev) => ev.name);
    if (names.length) {
      c.eventPill.textContent = names.join(" / ");
      c.eventPill.hidden = false;
    } else {
      c.eventPill.hidden = true;
    }
  }
}

// ---- インゲーム風プレイグラウンド ----
const pgCanvas = document.getElementById("pg-canvas");
const pgCtx = pgCanvas.getContext("2d");
const pgSelect = document.getElementById("pg-select");
const pgVariantsEl = document.getElementById("pg-variants");
const pgClip = document.getElementById("pg-clip");
const pgScale = document.getElementById("pg-scale");
const pgAddBtn = document.getElementById("pg-additive");
const pgActiveEl = document.getElementById("pg-active");
const pgEventsEl = document.getElementById("pg-events");
let pgAdditive = false;
let pgInstances = [];
let pgEventBadges = [];
let pgRefFrameAcc = 0;
let pgRefFrame = 0;

for (let i = 0; i < cards.length; i++) {
  const opt = document.createElement("option");
  opt.value = String(i);
  opt.textContent = cards[i].item.name;
  pgSelect.append(opt);
}

function refreshVariantChips() {
  const curIdx = Number(pgSelect.value) || 0;
  const cur = cards[curIdx];
  pgVariantsEl.innerHTML = "";
  if (!cur) {
    pgVariantsEl.hidden = true;
    return;
  }
  const siblings = cards
    .map((c, idx) => ({ idx, item: c.item }))
    .filter((entry) => entry.item.groupId === cur.item.groupId);
  if (siblings.length <= 1) {
    pgVariantsEl.hidden = true;
    return;
  }
  pgVariantsEl.hidden = false;
  for (const sib of siblings) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "var-chip";
    btn.textContent = sib.item.variantName || "default";
    btn.setAttribute("aria-pressed", String(sib.idx === curIdx));
    btn.addEventListener("click", () => {
      pgSelect.value = String(sib.idx);
      refreshClipsSelect();
      refreshVariantChips();
    });
    pgVariantsEl.append(btn);
  }
}

function refreshClipsSelect() {
  const card = cards[Number(pgSelect.value) || 0];
  pgClip.innerHTML = '<option value="">全体</option>';
  if (card && card.item.clips) {
    for (const cl of card.item.clips) {
      const opt = document.createElement("option");
      opt.value = cl.name;
      opt.textContent = cl.name + " (" + cl.from + "–" + cl.to + (cl.loop ? " loop" : "") + ")";
      pgClip.append(opt);
    }
  }
}
refreshClipsSelect();
refreshVariantChips();
pgSelect.addEventListener("change", () => {
  refreshClipsSelect();
  refreshVariantChips();
});
pgAddBtn.addEventListener("click", () => {
  pgAdditive = !pgAdditive;
  pgAddBtn.setAttribute("aria-pressed", String(pgAdditive));
});

const toggleRefBtn = document.getElementById("toggle-ref");
if (toggleRefBtn) {
  toggleRefBtn.addEventListener("click", () => {
    showRef = !showRef;
    toggleRefBtn.setAttribute("aria-pressed", String(showRef));
    for (const c of cards) drawCard(c);
  });
}
const pgRefLayerBtn = document.getElementById("pg-ref-layer");
if (pgRefLayerBtn) {
  pgRefLayerBtn.addEventListener("click", () => {
    refInFront = !refInFront;
    pgRefLayerBtn.setAttribute("aria-pressed", String(refInFront));
    for (const c of cards) drawCard(c);
  });
}
const pgRefAlphaBtn = document.getElementById("pg-ref-alpha");
if (pgRefAlphaBtn) {
  pgRefAlphaBtn.addEventListener("click", () => {
    refHalfAlpha = !refHalfAlpha;
    pgRefAlphaBtn.setAttribute("aria-pressed", String(refHalfAlpha));
    for (const c of cards) drawCard(c);
  });
}

function resizePg() {
  const rect = pgCanvas.parentElement.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    pgCanvas.width = Math.round(rect.width);
    pgCanvas.height = Math.round(rect.height);
  }
}
window.addEventListener("resize", resizePg);

function spawnAt(x, y) {
  const card = cards[Number(pgSelect.value) || 0];
  if (!card) return;
  const clipName = pgClip.value;
  const clip = clipName && card.item.clips ? card.item.clips.find((c) => c.name === clipName) : null;
  const from = clip ? clip.from : 0;
  const to = clip ? clip.to : card.item.frames - 1;
  const loop = clip ? clip.loop : card.item.loop;
  pgInstances.push({
    card,
    x,
    y,
    scale: Number(pgScale.value) || 2,
    frame: from,
    from,
    to,
    loop,
    acc: 0,
    lastEvFrame: -1,
  });
}

function logPgEvent(text) {
  pgEventBadges.push({ text, ttl: 1.0 });
  if (pgEventBadges.length > 6) pgEventBadges.shift();
  pgEventsEl.innerHTML = "";
  for (const b of pgEventBadges) {
    const span = document.createElement("span");
    span.className = "pg-ev";
    span.textContent = b.text;
    pgEventsEl.append(span);
  }
}

let pgDragging = false;
let pgDragCool = 0;
pgCanvas.addEventListener("pointerdown", (e) => {
  const rect = pgCanvas.getBoundingClientRect();
  spawnAt(e.clientX - rect.left, e.clientY - rect.top);
  pgDragging = true;
  pgDragCool = 0.08;
});
pgCanvas.addEventListener("pointermove", (e) => {
  if (!pgDragging || pgDragCool > 0) return;
  const rect = pgCanvas.getBoundingClientRect();
  spawnAt(e.clientX - rect.left, e.clientY - rect.top);
  pgDragCool = 0.09;
});
window.addEventListener("pointerup", () => { pgDragging = false; });
document.getElementById("pg-burst").addEventListener("click", () => {
  resizePg();
  const cx = pgCanvas.width * 0.5;
  const cy = pgCanvas.height * 0.5;
  for (let i = 0; i < 5; i++) {
    spawnAt(cx + (i - 2) * 36, cy + ((i % 2) * 2 - 1) * 18);
  }
});
document.getElementById("pg-clear").addEventListener("click", () => { pgInstances = []; });
window.addEventListener("keydown", (e) => {
  if (pgSection.hidden) return;
  const tag = document.activeElement?.tagName;
  if (e.code === "Space" && tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA") {
    e.preventDefault();
    resizePg();
    spawnAt(pgCanvas.width * 0.5, pgCanvas.height * 0.5);
  }
});

function setMode(interactive) {
  grid.hidden = interactive;
  pgSection.hidden = !interactive;
  document.getElementById("mode-gallery").setAttribute("aria-pressed", String(!interactive));
  document.getElementById("mode-playground").setAttribute("aria-pressed", String(interactive));
  if (interactive) resizePg();
}
document.getElementById("mode-gallery").addEventListener("click", () => setMode(false));
document.getElementById("mode-playground").addEventListener("click", () => setMode(true));
if (${interactiveDefault ? "true" : "false"}) resizePg();

let last = performance.now();
function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (pgDragCool > 0) pgDragCool = Math.max(0, pgDragCool - dt);
  if (playing && refImages.length > 1) {
    pgRefFrameAcc += dt * speed;
    let refGuard = 0;
    while (refGuard++ < refImages.length) {
      const delayMs = REF_DATA && REF_DATA.delaysMs && REF_DATA.delaysMs[pgRefFrame] ? Math.max(10, REF_DATA.delaysMs[pgRefFrame]) : 1000 / 12;
      const durSec = delayMs / 1000;
      if (pgRefFrameAcc < durSec) break;
      pgRefFrameAcc -= durSec;
      pgRefFrame = (pgRefFrame + 1) % refImages.length;
    }
  }

  if (playing && !grid.hidden) {
    for (const c of cards) {
      if (c.manual || c.item.frames <= 1) continue;
      c.acc += dt * speed;
      let guard = 0;
      let advanced = false;
      while (guard < c.item.frames) {
        const dur = frameDurationSec(c.item, c.frame);
        if (c.acc < dur) break;
        c.acc -= dur;
        c.frame = (c.frame + 1) % c.item.frames;
        advanced = true;
        guard++;
      }
      if (advanced) drawCard(c);
    }
  }

  if (!pgSection.hidden) {
    if (pgCanvas.width === 0 || pgCanvas.height === 0) resizePg();
  }
  if (!pgSection.hidden && pgCanvas.width > 0 && pgCanvas.height > 0) {
    pgCtx.clearRect(0, 0, pgCanvas.width, pgCanvas.height);
    // 基準グリッド
    pgCtx.strokeStyle = isLightStageBg() ? "rgba(20,30,50,0.08)" : "rgba(180,200,240,0.08)";
    pgCtx.lineWidth = 1;
    pgCtx.beginPath();
    for (let gx = 0; gx < pgCanvas.width; gx += 48) { pgCtx.moveTo(gx + 0.5, 0); pgCtx.lineTo(gx + 0.5, pgCanvas.height); }
    for (let gy = 0; gy < pgCanvas.height; gy += 48) { pgCtx.moveTo(0, gy + 0.5); pgCtx.lineTo(pgCanvas.width, gy + 0.5); }
    pgCtx.stroke();

    const curCard = cards[Number(pgSelect.value) || 0];
    const refBoxW = curCard ? curCard.item.width * (Number(pgScale.value) || 2) : 256;
    const refBoxH = curCard ? curCard.item.height * (Number(pgScale.value) || 2) : 256;
    const curAnchor = curCard ? curCard.item.anchor : [0.5, 0.5];
    const refDx = Math.round(pgCanvas.width * 0.5 - curAnchor[0] * refBoxW);
    const refDy = Math.round(pgCanvas.height * 0.5 - curAnchor[1] * refBoxH);

    const drawInstLayer = (inst, layerImg) => {
      const { item } = inst.card;
      if (!layerImg || !layerImg.complete || layerImg.naturalWidth === 0) return;
      const cw = item.width * item.scale;
      const ch = item.height * item.scale;
      const dw = item.width * inst.scale;
      const dh = item.height * inst.scale;
      const sx = (inst.frame % item.columns) * cw;
      const sy = Math.floor(inst.frame / item.columns) * ch;
      const dx = Math.round(inst.x - item.anchor[0] * dw);
      const dy = Math.round(inst.y - item.anchor[1] * dh);
      pgCtx.save();
      pgCtx.imageSmoothingEnabled = false;
      pgCtx.globalCompositeOperation = pgAdditive ? "lighter" : "source-over";
      pgCtx.drawImage(layerImg, sx, sy, cw, ch, dx, dy, dw, dh);
      pgCtx.restore();
    };

    const alive = [];
    for (const inst of pgInstances) {
      const { item } = inst.card;
      if (playing) {
        inst.acc += dt * speed;
        let done = false;
        let guard = 0;
        const maxSteps = Math.max(1, item.frames);
        while (guard++ < maxSteps && inst.acc >= frameDurationSec(item, inst.frame)) {
          inst.acc -= frameDurationSec(item, inst.frame);
          if (inst.frame < inst.to) {
            inst.frame++;
          } else if (inst.loop) {
            inst.frame = inst.from;
            inst.lastEvFrame = -1;
          } else {
            done = true;
            break;
          }
        }
        if (done) continue;
      }
      if (item.events && inst.frame !== inst.lastEvFrame) {
        inst.lastEvFrame = inst.frame;
        for (const ev of item.events) {
          if (ev.frame === inst.frame) logPgEvent(item.name + " @" + ev.frame + ": " + ev.name);
        }
      }
      alive.push(inst);
    }
    pgInstances = alive;

    for (const inst of pgInstances) {
      if (inst.card.backImg) drawInstLayer(inst, inst.card.backImg);
    }
    if (!refInFront) drawRefFitted(pgCtx, refDx, refDy, refBoxW, refBoxH, pgRefFrame);
    for (const inst of pgInstances) {
      drawInstLayer(inst, inst.card.img);
    }
    if (refInFront) drawRefFitted(pgCtx, refDx, refDy, refBoxW, refBoxH, pgRefFrame);

    pgActiveEl.textContent = "発生中: " + pgInstances.length;
    if (pgEventBadges.length > 0) {
      let changed = false;
      for (const b of pgEventBadges) { b.ttl -= dt; if (b.ttl <= 0) changed = true; }
      if (changed) {
        pgEventBadges = pgEventBadges.filter((b) => b.ttl > 0);
        pgEventsEl.innerHTML = "";
        for (const b of pgEventBadges) {
          const span = document.createElement("span");
          span.className = "pg-ev";
          span.textContent = b.text;
          pgEventsEl.append(span);
        }
      }
    }
  }

  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

document.getElementById("toggle-play").addEventListener("click", (e) => {
  playing = !playing;
  if (playing) for (const c of cards) c.manual = false;
  e.currentTarget.setAttribute("aria-pressed", String(playing));
  e.currentTarget.textContent = playing ? "一時停止" : "再生";
});
document.querySelectorAll("[data-speed]").forEach((btn) => {
  btn.addEventListener("click", () => {
    speed = Number(btn.dataset.speed);
    document.querySelectorAll("[data-speed]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
  });
});
function setBgMode(mode) {
  document.body.dataset.bg = mode;
  document.querySelectorAll("button[data-bg]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.bg === mode)));
}
document.querySelectorAll("button[data-bg]").forEach((btn) => {
  btn.addEventListener("click", () => setBgMode(btn.dataset.bg));
});
bgPicker.addEventListener("input", () => {
  customBgHex = bgPicker.value;
  document.documentElement.style.setProperty("--custom-bg", customBgHex);
  setBgMode("custom");
});
document.getElementById("toggle-anchor").addEventListener("click", (e) => {
  showAnchor = !showAnchor;
  e.currentTarget.setAttribute("aria-pressed", String(showAnchor));
  for (const c of cards) drawCard(c);
});
document.getElementById("filter").addEventListener("input", (e) => {
  const q = e.currentTarget.value.trim().toLowerCase();
  let shown = 0;
  for (const c of cards) {
    const match = !q || c.el.dataset.search.includes(q);
    c.el.hidden = !match;
    if (match) shown++;
  }
  document.getElementById("count-label").textContent = shown + " / " + cards.length + " 件";
});
</script>
</body>
</html>
`;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
}

/**
 * `fxgraph preview` — 外部通信ゼロの単一 HTML アニメーション確認ギャラリー（＆プレイグラウンド）を書き出す。
 */
export async function runPreview(args: string[]): Promise<number> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      scale: { type: "string" },
      title: { type: "string" },
      interactive: { type: "boolean" },
      "all-variants": { type: "boolean" },
      variant: { type: "string", multiple: true },
      bg: { type: "string" },
      ref: { type: "string" },
      "ref-grid": { type: "string" },
      jobs: { type: "string" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "preview", "ギャラリーへ載せるグラフファイルかフォルダを指定してください。", USAGE);
  }
  const outPath = values.out ?? "out/preview.html";
  const scale = parseScale(values.scale) ?? 1;
  const title = values.title ?? "fxgraph プレビューギャラリー";
  const interactive = values.interactive === true;
  const allVariants = values["all-variants"] === true;
  const cliVariants = parseVariants(values.variant ?? []);
  const bgRgb = parseBackground(values.bg);
  const initialBgHex = bgRgb ? rgbToHex(bgRgb) : undefined;
  const refSpec = loadRefSpec(values.ref, parseRefGrid(values["ref-grid"]));
  const parallelJobs = parseJobsOption(values.jobs);

  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "preview", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const jobs: {
    file: string;
    name: string;
    baseName: string;
    groupId: number;
    variantName?: string;
    graph: CompiledGraph;
    json: JsonValue;
    images: ImageStore;
  }[] = [];
  let hadError = false;
  for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
    const file = files[fileIdx]!;
    const base = graphName(file);
    const text = readGraphFile(file);
    const variantList: (VariantSpec | null)[] = [];
    if (allVariants) {
      variantList.push(null);
      const map = new Map<string, VariantSpec>();
      for (const v of extractGraphVariants(file)) map.set(v.name, v);
      for (const v of cliVariants) map.set(v.name, v);
      variantList.push(...map.values());
    } else if (cliVariants.length > 0) {
      variantList.push(...cliVariants);
    } else {
      variantList.push(null);
    }
    for (const variant of variantList) {
      const images = new ImageStore(file);
      let validated;
      if (variant && variant.overrides.length > 0) {
        const parsed = parseJson(text);
        if (parsed.value !== undefined) {
          const overridden = applyOverrides(parsed.value, variant.overrides);
          const compiled = compileGraph(overridden, registry, { image: images.info });
          const issues = [...parsed.issues, ...compiled.issues];
          const ok = !issues.some((i) => i.severity === "error");
          validated = { ok, issues, graph: ok ? compiled.graph : null, parts: compiled.parts, json: overridden };
        } else {
          validated = validateText(text, registry, { image: images.info });
        }
      } else {
        validated = validateText(text, registry, { image: images.info });
      }
      for (const issue of validated.issues) console.error(formatIssue(issue));
      if (!validated.ok || !validated.graph || validated.json === undefined) {
        const { errors, warnings } = countIssues(validated.issues);
        console.error(`ng ${file}${variant ? `（バリアント ${variant.name}）` : ""}（エラー ${errors} 件、警告 ${warnings} 件）。`);
        hadError = true;
        continue;
      }
      jobs.push({
        file,
        name: variant ? `${base}:${variant.name}` : base,
        baseName: base,
        groupId: fileIdx,
        ...(variant ? { variantName: variant.name } : {}),
        graph: validated.graph,
        json: validated.json,
        images,
      });
    }
  }
  if (hadError) return 1;

  const launchStarted = performance.now();
  const session = await RenderSession.launch();
  let rendererName = "";
  let drawStarted = launchStarted;
  let drawEnded = launchStarted;
  const items: GalleryItem[] = [];

  try {
    drawStarted = performance.now();
    const rendered = await runParallel(session, jobs, parallelJobs, async (worker, job) => {
      const { width, height, frames: frameCount, fps, loop, anchor, frameDurations } = job.graph.canvas;
      const opened = await worker.open(job.json, { images: job.images.encoded() });
      const all = await worker.renderAllLayers();
      const combined = all.back ? all.front.map((f, i) => compositeOver(all.back![i]!, f)) : all.front;
      const stats = combined.map((f, i) => frameStats(i, f, width, height));
      const seam = loop ? loopSeam(combined) : null;
      const warnings = [...renderWarnings(stats, loop, seam), ...(await flipbookWarnings(worker, job.graph))].map((w) => w.code);
      const layout = sheetLayout(frameCount, width, height, { scale });
      const frontSheet = composeSheet(all.back ? all.front : combined, width, height, layout, false, false);
      const frontPng = encodePng(frontSheet.width, frontSheet.height, frontSheet.data);
      const sheetDataUri = `data:image/png;base64,${Buffer.from(frontPng).toString("base64")}`;
      let backSheetDataUri: string | undefined;
      if (all.back) {
        const backSheet = composeSheet(all.back, width, height, layout, false, false);
        const backPng = encodePng(backSheet.width, backSheet.height, backSheet.data);
        backSheetDataUri = `data:image/png;base64,${Buffer.from(backPng).toString("base64")}`;
      }
      const description =
        typeof job.json === "object" && job.json !== null && !Array.isArray(job.json) && typeof (job.json as JsonObject).description === "string"
          ? ((job.json as JsonObject).description as string)
          : "";
      return {
        renderer: opened.renderer,
        item: {
          name: job.name,
          baseName: job.baseName,
          groupId: job.groupId,
          ...(job.variantName ? { variantName: job.variantName } : {}),
          source: basename(job.file),
          description,
          width,
          height,
          scale,
          frames: frameCount,
          columns: layout.columns,
          rows: layout.rows,
          fps,
          loop,
          anchor: [anchor[0], anchor[1]] as [number, number],
          ...(frameDurations ? { frameDurations: [...frameDurations] } : {}),
          ...(job.graph.events.length > 0 ? { events: job.graph.events.map((e) => ({ frame: e.frame, name: e.name })) } : {}),
          ...(job.graph.clips.length > 0 ? { clips: job.graph.clips.map((c) => ({ name: c.name, from: c.from, to: c.to, loop: c.loop })) } : {}),
          warnings,
          params: extractParamBadges(job.json),
          sheetDataUri,
          ...(backSheetDataUri ? { backSheetDataUri } : {}),
        },
      };
    });
    for (const r of rendered) {
      if (!rendererName) rendererName = r.renderer;
      items.push(r.item);
    }
    drawEnded = performance.now();
  } finally {
    await session.close();
  }

  const firstItem = items[0];
  const embeddedRef = encodeRefForHtml(refSpec, firstItem?.width ?? 128, firstItem?.height ?? 128);
  const html = buildGalleryHtml(title, items, {
    interactiveDefault: interactive,
    ...(initialBgHex ? { initialBgHex } : {}),
    ...(embeddedRef ? { ref: embeddedRef } : {}),
  });
  try {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(outPath, html, "utf8");
  } catch (error) {
    throw new CliError("E_WRITE", outPath, `プレビュー HTML を書き込めませんでした（${error instanceof Error ? error.message : String(error)}）。`, undefined, 2);
  }
  const ended = performance.now();
  const extras = [
    interactive ? "プレイグラウンド初期表示" : "",
    allVariants ? "全バリアント展開" : "",
    initialBgHex ? `初期背景 ${initialBgHex}` : "",
    embeddedRef ? `参照 ${embeddedRef.name}` : "",
  ]
    .filter(Boolean)
    .join("、");
  console.log(`preview ${items.length} 件 → ${outPath}（${(Buffer.byteLength(html) / 1024).toFixed(1)} KB、外部通信なし${extras ? `、${extras}` : ""}）`);
  console.log(`所要時間: ${seconds(ended - started)}（起動 ${seconds(drawStarted - launchStarted)}、描画 ${seconds(drawEnded - drawStarted)}、書き出し ${seconds(ended - drawEnded)}）。描画: ${rendererName}`);
  return 0;
}
