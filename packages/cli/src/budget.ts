// アセット予算ガード（Wave 12: `audit --budget` / `build` / `verify` で共有）。
// テクスチャ上限・推定 VRAM（MB）・ファイル容量（KB）・フレーム数・平均フィルレートを検証する。

import type { JsonObject, JsonValue } from "@fxgraph/core";
import { CliError } from "./errors";

export interface BudgetSpec {
  /** テクスチャ 1 辺の最大ピクセル数（幅・高さそれぞれの上限）。 */
  maxTextureSize?: number;
  /** 全体または対象アセット合計の推定 VRAM 上限（MB。RGBA8 = width × height × 4 bytes 換算）。 */
  maxVramMb?: number;
  /** 1 ファイルあたりの最大バイトサイズ（KB）。 */
  maxFileKb?: number;
  /** 1 ファイルあたりの厳密最大バイト数（bytes・Wave 16）。 */
  maxFileBytes?: number;
  /** 1 グラフあたりの最大フレーム数。 */
  maxFrames?: number;
  /** 1 グラフあたりの推定フィルレート上限（平均不透明被覆率 × フレーム数）。 */
  maxFillRate?: number;
}

export interface BudgetSubject {
  name: string;
  sheetWidth: number;
  sheetHeight: number;
  fileBytes?: number;
  frames?: number;
  avgCoverage?: number;
}

export interface BudgetViolation {
  subject: string;
  metric: keyof BudgetSpec;
  actual: number;
  limit: number;
  message: string;
}

export interface BudgetReport {
  totalVramBytes: number;
  totalVramMb: number;
  totalFileBytes: number;
  totalFileKb: number;
  violations: BudgetViolation[];
}

export function hasBudget(spec: BudgetSpec | undefined): spec is BudgetSpec {
  if (!spec) return false;
  return (
    spec.maxTextureSize !== undefined ||
    spec.maxVramMb !== undefined ||
    spec.maxFileKb !== undefined ||
    spec.maxFileBytes !== undefined ||
    spec.maxFrames !== undefined ||
    spec.maxFillRate !== undefined
  );
}

/** CLI の `--budget maxTextureSize=1024,maxVramMb=8,maxFileKb=256,max-bytes=200KB` 等を解析する。 */
export function parseBudgetText(text: string): BudgetSpec {
  const trimmed = text.trim();
  if (trimmed === "") return {};
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as JsonValue;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parseBudgetObject(parsed as JsonObject, "--budget");
      }
    } catch {
      throw new CliError("E_ARGS", "--budget", `予算の JSON "${text}" を読めませんでした。`, '`--budget maxTextureSize=1024,maxVramMb=16` のように書く。');
    }
  }
  const spec: BudgetSpec = {};
  const aliases: Record<string, keyof BudgetSpec> = {
    maxTextureSize: "maxTextureSize",
    "max-texture": "maxTextureSize",
    "max-texture-size": "maxTextureSize",
    texture: "maxTextureSize",
    maxTexture: "maxTextureSize",
    maxVramMb: "maxVramMb",
    "max-vram": "maxVramMb",
    "max-vram-mb": "maxVramMb",
    vram: "maxVramMb",
    maxVram: "maxVramMb",
    maxFileKb: "maxFileKb",
    "max-kb": "maxFileKb",
    "max-file-kb": "maxFileKb",
    fileKb: "maxFileKb",
    kb: "maxFileKb",
    maxFileBytes: "maxFileBytes",
    "max-bytes": "maxFileBytes",
    "max-file-bytes": "maxFileBytes",
    maxBytes: "maxFileBytes",
    bytes: "maxFileBytes",
    maxFrames: "maxFrames",
    "max-frames": "maxFrames",
    frames: "maxFrames",
    maxFillRate: "maxFillRate",
    "max-fill": "maxFillRate",
    "max-fill-rate": "maxFillRate",
    fillRate: "maxFillRate",
    fill: "maxFillRate",
  };
  for (const part of trimmed.split(",")) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf("=");
    if (eq <= 0) {
      throw new CliError("E_ARGS", "--budget", `"${piece}" は "項目=数値" の形で書きます。`, '`--budget maxTextureSize=1024,maxVramMb=16,maxFileKb=256` のように書く。');
    }
    const rawKey = piece.slice(0, eq).trim();
    const key = aliases[rawKey];
    if (!key) {
      throw new CliError("E_ARGS", "--budget", `未知の予算項目 "${rawKey}" です。`, "maxTextureSize、maxVramMb、maxFileKb、maxFileBytes、maxFrames、maxFillRate を使う。");
    }
    const valStr = piece.slice(eq + 1).trim();
    const unitMatch = valStr.match(/^([0-9]+(?:\.[0-9]+)?)\s*(mb|kb|px|b)?$/i);
    const num = unitMatch ? Number(unitMatch[1]) : Number.NaN;
    const unit = (unitMatch?.[2] ?? "").toLowerCase();
    if (!Number.isFinite(num) || num <= 0) {
      throw new CliError("E_ARGS", `--budget:${rawKey}`, `${rawKey} は正の数値です（実際は "${valStr}"）。`);
    }
    if (key === "maxFileBytes") {
      spec.maxFileBytes = unit === "mb" ? Math.round(num * 1024 * 1024) : unit === "kb" ? Math.round(num * 1024) : Math.round(num);
    } else {
      spec[key] = num;
    }
  }
  return spec;
}

/** `fxgraph.config.json` 内の `budget` オブジェクトを検証・解析する。 */
export function parseBudgetObject(raw: JsonObject, path: string): BudgetSpec {
  const allowed: (keyof BudgetSpec)[] = ["maxTextureSize", "maxVramMb", "maxFileKb", "maxFileBytes", "maxFrames", "maxFillRate"];
  const spec: BudgetSpec = {};
  for (const [k, v] of Object.entries(raw)) {
    const mapped: keyof BudgetSpec | undefined = k === "maxBytes" ? "maxFileBytes" : allowed.includes(k as keyof BudgetSpec) ? (k as keyof BudgetSpec) : undefined;
    if (!mapped) {
      throw new CliError("E_ARGS", `${path}.${k}`, `budget に "${k}" というキーはありません。使えるのは ${allowed.join("、")} です。`);
    }
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw new CliError("E_ARGS", `${path}.${k}`, `${k} は正の数値です（実際は ${JSON.stringify(v)}）。`);
    }
    spec[mapped] = v;
  }
  return spec;
}

/** 対象アセット一覧を予算と照合し、合計値と違反一覧を返す。 */
export function evaluateBudget(subjects: readonly BudgetSubject[], spec: BudgetSpec): BudgetReport {
  let totalVramBytes = 0;
  let totalFileBytes = 0;
  const violations: BudgetViolation[] = [];

  for (const s of subjects) {
    const vramBytes = s.sheetWidth * s.sheetHeight * 4;
    totalVramBytes += vramBytes;
    if (s.fileBytes !== undefined) totalFileBytes += s.fileBytes;

    if (spec.maxTextureSize !== undefined && (s.sheetWidth > spec.maxTextureSize || s.sheetHeight > spec.maxTextureSize)) {
      const actual = Math.max(s.sheetWidth, s.sheetHeight);
      violations.push({
        subject: s.name,
        metric: "maxTextureSize",
        actual,
        limit: spec.maxTextureSize,
        message: `${s.name}: テクスチャサイズ ${s.sheetWidth}×${s.sheetHeight}px が上限 ${spec.maxTextureSize}px を超えています`,
      });
    }
    if (spec.maxFileKb !== undefined && s.fileBytes !== undefined) {
      const kb = s.fileBytes / 1024;
      if (kb > spec.maxFileKb) {
        violations.push({
          subject: s.name,
          metric: "maxFileKb",
          actual: Number(kb.toFixed(1)),
          limit: spec.maxFileKb,
          message: `${s.name}: ファイル容量 ${kb.toFixed(1)} KB が上限 ${spec.maxFileKb} KB を超えています`,
        });
      }
    }
    if (spec.maxFileBytes !== undefined && s.fileBytes !== undefined && s.fileBytes > spec.maxFileBytes) {
      violations.push({
        subject: s.name,
        metric: "maxFileBytes",
        actual: s.fileBytes,
        limit: spec.maxFileBytes,
        message: `${s.name}: ファイル容量 ${s.fileBytes} bytes が上限 ${spec.maxFileBytes} bytes を超えています`,
      });
    }
    if (spec.maxFrames !== undefined && s.frames !== undefined && s.frames > spec.maxFrames) {
      violations.push({
        subject: s.name,
        metric: "maxFrames",
        actual: s.frames,
        limit: spec.maxFrames,
        message: `${s.name}: フレーム数 ${s.frames} が上限 ${spec.maxFrames} を超えています`,
      });
    }
    if (spec.maxFillRate !== undefined && s.frames !== undefined && s.avgCoverage !== undefined) {
      const fillRate = s.avgCoverage * s.frames;
      if (fillRate > spec.maxFillRate) {
        violations.push({
          subject: s.name,
          metric: "maxFillRate",
          actual: Number(fillRate.toFixed(2)),
          limit: spec.maxFillRate,
          message: `${s.name}: 推定フィルレート ${fillRate.toFixed(2)}（平均被覆率 × フレーム数）が上限 ${spec.maxFillRate} を超えています`,
        });
      }
    }
  }

  const totalVramMb = totalVramBytes / (1024 * 1024);
  const totalFileKb = totalFileBytes / 1024;
  if (spec.maxVramMb !== undefined && totalVramMb > spec.maxVramMb) {
    violations.push({
      subject: "(total)",
      metric: "maxVramMb",
      actual: Number(totalVramMb.toFixed(2)),
      limit: spec.maxVramMb,
      message: `合計推定 VRAM ${totalVramMb.toFixed(2)} MB が上限 ${spec.maxVramMb} MB を超えています`,
    });
  }

  return {
    totalVramBytes,
    totalVramMb: Number(totalVramMb.toFixed(3)),
    totalFileBytes,
    totalFileKb: Number(totalFileKb.toFixed(1)),
    violations,
  };
}
