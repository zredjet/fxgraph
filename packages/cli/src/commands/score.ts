// `fxgraph score <file または フォルダ>... [--min-score <0-100>] [--json]`（Wave 13）。
// 描画結果から 5 つの定量ビジュアル品質指標（明暗コントラスト・時間リズム・シルエット明瞭度・余白バランス・終端/ループ連続性）
// を 0〜100 点で算出し、ランク（S/A/B/C/D）と具体的な改善ヒントを返す。AI レビューと CI 品質ゲートの双方で使う。

import { parseArgs } from "node:util";
import {
  SCORE_PROFILES,
  evaluateVisualScore,
  registry,
  suggest,
  validateText,
  type CompiledGraph,
  type JsonValue,
  type QualityBreakdown,
  type QualityGrade,
  type ScoreProfile,
} from "@fxgraph/core";
import { RenderSession, parseJobsOption, runParallel } from "../browser";
import { compositeOver } from "../contact";
import { CliError } from "../errors";
import { countIssues, formatIssue, formatTable, readGraphFile } from "../format";
import { ImageStore } from "../images";
import { expandPaths } from "./render";

export { evaluateVisualScore, type QualityBreakdown };

const USAGE = "`fxgraph score <file または フォルダ>... [--profile default|ui-glass|light-bg] [--min-score <0-100>] [--jobs <n>] [--json]` の形で実行する。";

export function parseScoreProfile(text: string | undefined): ScoreProfile {
  if (text === undefined) return "default";
  const found = SCORE_PROFILES.find((p) => p === text);
  if (found) return found;
  const near = suggest(text, SCORE_PROFILES);
  throw new CliError(
    "E_ARGS",
    "--profile",
    `--profile に "${text}" という評価軸はありません。使えるのは ${SCORE_PROFILES.join("、")} です。`,
    near ? `--profile ${near} と書く。` : "`--profile default`、`--profile ui-glass`、`--profile light-bg` のいずれかを指定する。",
  );
}

export interface ScoreFileReport {
  file: string;
  ok: boolean;
  score: number;
  grade: QualityGrade;
  profile: ScoreProfile;
  breakdown: QualityBreakdown;
  warnings: string[];
  suggestions: string[];
  error?: string;
}

export async function runScore(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      profile: { type: "string" },
      "min-score": { type: "string" },
      jobs: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    throw new CliError("E_ARGS", "score", "採点するグラフファイルかフォルダを指定してください。", USAGE);
  }
  const files = expandPaths(positionals, /\.fx\.json$/);
  if (files.length === 0) {
    throw new CliError("E_ARGS", "score", `${positionals.join("、")} にグラフファイル（*.fx.json）がありません。`, USAGE);
  }

  const minScore = values["min-score"] !== undefined ? Number(values["min-score"]) : undefined;
  if (minScore !== undefined && (!Number.isFinite(minScore) || minScore < 0 || minScore > 100)) {
    throw new CliError("E_ARGS", "--min-score", `--min-score は 0〜100 の数値です（実際は ${values["min-score"]}）。`);
  }
  const profile = parseScoreProfile(values.profile);
  const parallelJobs = parseJobsOption(values.jobs);
  const asJson = values.json === true;

  const jobs: { file: string; graph: CompiledGraph; json: JsonValue; images: ImageStore }[] = [];
  const reports: ScoreFileReport[] = [];
  let hadFailure = false;

  for (const file of files) {
    const text = readGraphFile(file);
    const images = new ImageStore(file);
    const validated = validateText(text, registry, { image: images.info });
    if (!validated.ok || !validated.graph || validated.json === undefined) {
      hadFailure = true;
      if (!asJson) {
        for (const issue of validated.issues) console.error(formatIssue(issue));
        const { errors, warnings } = countIssues(validated.issues);
        console.error(`ng ${file}（エラー ${errors} 件、警告 ${warnings} 件）。`);
      }
      reports.push({
        file,
        ok: false,
        score: 0,
        grade: "D",
        profile,
        breakdown: { contrast: 0, rhythm: 0, clarity: 0, framing: 0, continuity: 0 },
        warnings: [],
        suggestions: [],
        error: validated.issues.find((i) => i.severity === "error")?.message ?? "検証エラー",
      });
      continue;
    }
    jobs.push({ file, graph: validated.graph, json: validated.json, images });
  }

  if (jobs.length > 0) {
    const session = await RenderSession.launch();
    try {
      const evaluated = await runParallel(session, jobs, parallelJobs, async (worker, job) => {
        const opened = await worker.open(job.json, { images: job.images.encoded() });
        const frames: Uint8Array[] = [];
        for (let i = 0; i < job.graph.canvas.frames; i++) {
          if (opened.hasBack) {
            const layers = await worker.renderLayers(i);
            frames.push(compositeOver(layers.back!, layers.front));
          } else {
            frames.push(await worker.renderFrame(i));
          }
        }
        return { job, evalRes: evaluateVisualScore(frames, job.graph.canvas.width, job.graph.canvas.height, job.graph.canvas.loop, { profile }) };
      });
      for (const { job, evalRes } of evaluated) {
        const passed = minScore === undefined || evalRes.score >= minScore;
        if (!passed) hadFailure = true;
        reports.push({
          file: job.file,
          ok: passed,
          ...evalRes,
        });
      }
    } finally {
      await session.close();
    }
  }

  const avgScore = reports.length > 0 ? Math.round(reports.reduce((s, r) => s + r.score, 0) / reports.length) : 0;

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ version: 1, profile, averageScore: avgScore, ...(minScore !== undefined ? { minScore } : {}), files: reports }, null, 2)}\n`);
  } else {
    const profileLabel = profile !== "default" ? `、profile ${profile}` : "";
    console.log(`score ${reports.length} 件（平均 ${avgScore} 点 / 100${profileLabel}${minScore !== undefined ? `、合格基準 ${minScore} 点` : ""}）`);
    console.log(
      formatTable([
        ["file", "score", "grade", "contrast", "rhythm", "clarity", "framing", "continuity", "warnings"],
        ...reports.map((r) => [
          r.file,
          r.error ? "ERR" : `${r.score}`,
          r.grade,
          `${r.breakdown.contrast}`,
          `${r.breakdown.rhythm}`,
          `${r.breakdown.clarity}`,
          `${r.breakdown.framing}`,
          `${r.breakdown.continuity}`,
          r.error ? r.error : r.warnings.join(", ") || "なし",
        ]),
      ]),
    );
    for (const r of reports) {
      if (r.suggestions.length > 0) {
        console.log(`\n${r.file} の改善ヒント:`);
        for (const tip of r.suggestions) console.log(`  - ${tip}`);
      }
    }
  }

  return hadFailure ? 1 : 0;
}
