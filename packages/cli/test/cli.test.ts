import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registry, validateText } from "@fxgraph/core";
import { afterAll, describe, expect, it } from "vitest";
import { mapPool, root, runCli, runCliAsync, runCliWithEnv } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-cli-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function write(name: string, graph: unknown): string {
  const path = join(temp, name);
  writeFileSync(path, typeof graph === "string" ? graph : JSON.stringify(graph, null, 2));
  return path;
}

/** SPEC 10.1 の例と同じ誤り。filter.glow に radius と書いている。 */
const broken = {
  version: 1,
  canvas: { size: [32, 32], frames: 2 },
  nodes: {
    circle: { type: "shape.circle" },
    glow: { type: "filter.glow", in: "circle", radius: 6 },
    out: { type: "output.spritesheet", in: "glow" },
  },
};

describe("fxgraph validate", () => {
  it("問題がなければ終了コード 0", () => {
    const result = runCli("validate", "examples/shockwave.fx.json");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ok examples/shockwave.fx.json（警告 0 件）\n");
  });

  it("エラーがあれば終了コード 1。コード、場所、メッセージ、修正方法を出す（SPEC 10.1）", () => {
    const file = write("broken.fx.json", broken);
    const result = runCli("validate", file);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      [
        "error E_UNKNOWN_KEY nodes.glow.radius",
        '  ノード "glow"（filter.glow）に "radius" というパラメータはありません。',
        '  修正方法: "radiusPx" を使う。',
        `ng ${file}（エラー 1 件、警告 0 件）`,
        "",
      ].join("\n"),
    );
  });

  it("--json は SPEC 10.1 の形で出す", () => {
    const result = runCli("validate", write("broken-json.fx.json", broken), "--json");
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      issues: [
        {
          severity: "error",
          code: "E_UNKNOWN_KEY",
          path: "nodes.glow.radius",
          message: 'ノード "glow"（filter.glow）に "radius" というパラメータはありません。',
          hint: '"radiusPx" を使う。',
        },
      ],
    });
  });

  it("警告だけなら終了コード 0", () => {
    const graph = { ...broken, nodes: { circle: { type: "shape.circle", radius: 2 }, out: { type: "output.spritesheet", in: "circle" } } };
    const result = runCli("validate", write("warning.fx.json", graph));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("warning W_RANGE nodes.circle.radius");
  });

  it("JSON の構文エラーは 行:列 で示す", () => {
    const result = runCli("validate", write("syntax.fx.json", '{\n  "version": 1,\n}'));
    expect(result.status).toBe(1);
    // 場所は、閉じ括弧ではなくカンマを指す。
    expect(result.stdout).toContain("error E_PARSE 2:15");
    expect(result.stdout).toContain("修正方法: 末尾のカンマを消す。");
  });

  it("ファイルがなければ終了コード 1", () => {
    const result = runCli("validate", join(temp, "nothing.fx.json"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error E_FILE");
  });

  it("examples のグラフは、どれもエラーも警告もない", async () => {
    const examples = readdirSync(join(root, "examples")).filter((name) => name.endsWith(".fx.json"));
    expect(examples.length).toBeGreaterThanOrEqual(2);
    await mapPool(examples, 8, async (name) => {
      const result = await runCliAsync("validate", `examples/${name}`);
      expect(result.status, `${name}\n${result.stderr}`).toBe(0);
      expect(result.stdout, name).toBe(`ok examples/${name}（警告 0 件）\n`);
    });
  });
});

describe("fxgraph nodes", () => {
  it("引数なしは、全ノードの type と summary の一覧", () => {
    const result = runCli("nodes");
    expect(result.status).toBe(0);
    const types = result.stdout.split("\n").map((line) => line.split(/\s+/)[0]).filter((word) => word?.includes("."));
    expect(types).toEqual([...registry.keys()]);
    expect(types).toHaveLength(111);
  });

  it("type を指定すると、入力、パラメータ、使用例を出す", () => {
    const result = runCli("nodes", "filter.glow");
    expect(result.status).toBe(0);
    const words = [
      "filter.glow",
      "必須",
      "radiusPx",
      "厳密 0〜64",
      "strength",
      "0〜4",
      '"glow": { "type": "filter.glow", "in": "<接続元のノード ID>" }',
      '"glow": { "type": "filter.glow", "in": "<接続元のノード ID>", "radiusPx": 8, "strength": 1.2, "color": "#3aa0ff", "mode": "behind" }',
      "式で使える関数: min、max、clamp",
      "色の式の関数: mix(色, 色, 割合)、darken(色, 量)、lighten(色, 量)、alpha(色, 倍率)",
    ];
    for (const word of words) {
      expect(result.stdout).toContain(word);
    }
  });

  it("状態を持つノードには、その注記を出す（SPEC 14.2）", () => {
    for (const type of ["filter.trail", "particle.simulate"]) {
      const result = runCli("nodes", type);
      expect(result.status).toBe(0);
      expect(result.stdout, type).toContain("状態を持つ: 前のフレームの結果から、今のフレームを作る。");
      expect((JSON.parse(runCli("nodes", type, "--json").stdout) as { stateful?: boolean }).stateful, type).toBe(true);
    }
    expect(runCli("nodes", "particle.emit").stdout).not.toContain("状態を持つ:");
    expect((JSON.parse(runCli("nodes", "particle.emit", "--json").stdout) as { stateful?: boolean }).stateful).toBeUndefined();
  });

  it("type は、いくつでも並べて書ける。値の書き方の注記は、最後に 1 回だけ出す", () => {
    const result = runCli("nodes", "shape.ring", "transform.affine", "particle.emit");
    expect(result.status).toBe(0);
    for (const type of ["shape.ring", "transform.affine", "particle.emit"]) expect(result.stdout).toContain(`${type}\n  `);
    expect(result.stdout.split("式で使える関数:")).toHaveLength(2);
    expect(result.stdout.indexOf("式で使える関数:")).toBeGreaterThan(result.stdout.indexOf('"emit": { "type": "particle.emit"'));
    // 1 つずつ呼ぶより短い。
    const separate = ["shape.ring", "transform.affine", "particle.emit"].map((type) => runCli("nodes", type).stdout.length);
    expect(result.stdout.length).toBeLessThan(separate.reduce((sum, length) => sum + length, 0));
    // --json は配列になる。
    const list = JSON.parse(runCli("nodes", "shape.ring", "transform.affine", "--json").stdout) as { type: string }[];
    expect(list.map((item) => item.type)).toEqual(["shape.ring", "transform.affine"]);
    // どれか 1 つでも未知なら、エラーにする。
    const unknown = runCli("nodes", "shape.ring", "transform.afine");
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toContain('修正方法: "transform.affine" を使う。');
  });

  it("--json で機械可読にする", () => {
    const list = JSON.parse(runCli("nodes", "--json").stdout) as { type: string; summary: string }[];
    expect(list).toHaveLength(registry.size);
    const detail = JSON.parse(runCli("nodes", "noise.fbm", "--json").stdout) as { params: Record<string, { type: string; default: unknown; animatable: boolean; hardMax?: number }> };
    expect(detail.params.octaves).toMatchObject({ type: "int", default: 4, hardMin: 1, hardMax: 8, animatable: false });
    expect(detail.params.scale).toMatchObject({ type: "number", default: 4, min: 0.1, max: 64, animatable: true });
  });

  it("未知の type には候補を示す", () => {
    const result = runCli("nodes", "shape.rign");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('修正方法: "shape.ring" を使う。');
  });

  it("file 型のパラメータは「必須」と出し、使用例に仮のパスを入れる", () => {
    const result = runCli("nodes", "image.load");
    expect(result.stdout).toMatch(/path\s+file\s+必須/);
    expect(result.stdout).toContain('"load": { "type": "image.load", "path": "<画像のパス>" }');
  });

  it("任意の入力は、よく使う形の例に仮の名前で出す", () => {
    expect(runCli("nodes", "composite.layers").stdout).toContain('"in1": "<接続元のノード ID>", "in2": "<2 枚目のノード ID>", "in3": "<3 枚目のノード ID>", "mode": "add"');
  });

  it("--all は、全ノードの詳細を 1 回で出す", () => {
    const result = runCli("nodes", "--all");
    expect(result.status).toBe(0);
    for (const type of registry.keys()) expect(result.stdout).toContain(`\n${type}\n`.slice(type === "shape.circle" ? 1 : 0));
  });

  it("docs/NODES.md は、ノード定義から生成したものと一致する（作り直すには pnpm docs:nodes）", () => {
    const result = runCli("nodes", "--markdown");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(readFileSync(join(root, "docs/NODES.md"), "utf8"));
  });
});

describe("画像の読み込み（image.load）", () => {
  const graph = (path: unknown): unknown => ({
    version: 1,
    canvas: { size: [20, 20], frames: 1 },
    nodes: { sprite: { type: "image.load", path }, out: { type: "output.spritesheet", in: "sprite" } },
  });

  it("パスは、グラフファイルのあるフォルダからの相対パスで探す", () => {
    mkdirSync(join(temp, "art"), { recursive: true });
    copyFileSync(join(root, "examples/assets/slime.png"), join(temp, "art/slime.png"));
    const result = runCli("validate", write("image-ok.fx.json", graph("art/slime.png")));
    expect(result.stdout, result.stderr).toContain("（警告 0 件）");
    expect(result.status).toBe(0);
  });

  it("E_IMAGE: 画像がない。探した場所を示す", () => {
    const result = runCli("validate", write("image-missing.fx.json", graph("art/nothing.png")));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("error E_IMAGE nodes.sprite.path");
    expect(result.stdout).toContain(`画像 "art/nothing.png" がありません（探した場所: `);
    expect(result.stdout).toContain("修正方法: パスは、グラフファイルのあるフォルダからの相対パスで書く。");
  });

  it("E_IMAGE: PNG として読めない", () => {
    writeFileSync(join(temp, "broken.png"), "これは PNG ではない");
    const result = runCli("validate", write("image-broken.fx.json", graph("broken.png")));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('画像 "broken.png" を読めません。PNG ではありません。');
  });

  it.each([
    ["絶対パス", "/tmp/a.png", "絶対パスと URL は書けません"],
    ["URL", "https://example.com/a.png", "絶対パスと URL は書けません"],
    ["非対応画像", "art/a.jpg", "読み込めるのは PNG・APNG・GIF・WebP です"],
  ])("E_IMAGE: %s", (_name, path, message) => {
    const result = runCli("validate", write("image-path.fx.json", graph(path)));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("error E_IMAGE nodes.sprite.path");
    expect(result.stdout).toContain(message);
  });

  it("バックスラッシュの区切りには、修正方法を示す", () => {
    const result = runCli("validate", write("image-backslash.fx.json", graph("art\\slime.png")));
    expect(result.stdout).toContain('修正方法: "art/slime.png" と書く。');
  });

  it("E_MISSING_PARAM: path がない", () => {
    const result = runCli("validate", write("image-nopath.fx.json", graph(undefined)));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("error E_MISSING_PARAM nodes.sprite.path");
  });
});

describe("examples", () => {
  const graphs = readdirSync(join(root, "examples"))
    .filter((name) => name.endsWith(".fx.json"))
    .map((name) => JSON.parse(readFileSync(join(root, "examples", name), "utf8")) as { nodes: Record<string, { type: string }> });

  it("全ノードに、それを使う examples/ のグラフがある（SPEC 13 章）", () => {
    const used = new Set(graphs.flatMap((graph) => Object.values(graph.nodes).map((node) => node.type)));
    expect([...registry.keys()].filter((type) => !used.has(type))).toEqual([]);
  });
});

describe("スキル（skills/fxgraph）", () => {
  const skill = join(root, "skills/fxgraph");

  it("レシピは、examples/ の recipe-*.fx.json のコピー（作り直すには pnpm skill:sync）", () => {
    const sources = readdirSync(join(root, "examples")).filter((name) => name.startsWith("recipe-") && name.endsWith(".fx.json"));
    expect(sources.map((name) => name.replace(/^recipe-/, "")).sort()).toEqual(readdirSync(join(skill, "recipes")).sort());
    expect(sources).toHaveLength(7);
    for (const name of sources) {
      expect(readFileSync(join(skill, "recipes", name.replace(/^recipe-/, "")), "utf8"), name).toBe(readFileSync(join(root, "examples", name), "utf8"));
    }
  });

  it("プリセットは、samples/ のコピー。一覧（presets.md）は、グラフの内容から作ったもの（作り直すには pnpm skill:sync）", () => {
    // コピーと一覧が、原本と合っているかは、コピーを作るスクリプトに調べさせる。
    const result = spawnSync(process.execPath, [join(root, "scripts/sync-skill.mjs"), "--check"], { encoding: "utf8" });
    expect(result.status, result.stdout).toBe(0);
    const samples = readdirSync(join(root, "samples"))
      .filter((name) => name.endsWith(".fx.json"))
      .sort();
    expect(readdirSync(join(skill, "presets")).sort()).toEqual(samples);
    const index = readFileSync(join(skill, "presets.md"), "utf8");
    for (const name of samples) expect(index, name).toContain(`| \`${name}\` |`);
    // 一覧には、型と属性を、日本語で出す。
    expect(index).toContain("| `burst-fire.fx.json` | 放射 × 火 | 炎の爆発 |");
  });

  it("説明の中の、グラフ全体の例は検証を通る", () => {
    for (const file of ["SKILL.md", "format.md"]) {
      const text = readFileSync(join(skill, file), "utf8");
      const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1]!).filter((block) => block.includes('"version"'));
      expect(blocks.length, file).toBeGreaterThanOrEqual(1);
      for (const block of blocks) {
        // 画像のパスは仮のものなので、ファイルがあるかどうかは調べない。
        expect(validateText(block, registry).issues, `${file}: ${block.slice(0, 60)}`).toEqual([]);
      }
    }
  });

  it("説明に出てくるノードの種類は、すべて登録されている", () => {
    for (const file of ["SKILL.md", "format.md"]) {
      const text = readFileSync(join(skill, file), "utf8");
      const categories = [...new Set([...registry.keys()].map((type) => type.slice(0, type.indexOf("."))))].join("|");
      const mentioned = new Set([...text.matchAll(new RegExp(`\\b(?:${categories})\\.[a-z][a-zA-Z0-9]*`, "g"))].map((match) => match[0]));
      expect([...mentioned].filter((type) => !registry.has(type)), file).toEqual([]);
    }
  });
});

describe("レシピの色（色の式で作った影、縁、明るい色）", () => {
  type Stops = { kind: string; gradient?: { stops: { color: readonly number[] }[] }; value?: unknown };
  /** 検証を通した後の、ノードのパラメータ。 */
  function params(recipe: string, node: string): Record<string, Stops> {
    const result = validateText(readFileSync(join(root, `examples/recipe-${recipe}.fx.json`), "utf8"), registry);
    expect(result.issues, recipe).toEqual([]);
    return result.graph!.nodes[node]!.params as unknown as Record<string, Stops>;
  }
  /** プリマルチプライドの色を、ファイルに書く形（8 ビット、ストレートアルファ）にする。 */
  function bytes(color: readonly number[]): number[] {
    const alpha = color[3]!;
    return [0, 1, 2].map((i) => Math.round((alpha > 0 ? color[i]! / alpha : 0) * 255)).concat(Math.round(alpha * 255));
  }
  function parse(hex: string): number[] {
    const digits = hex.slice(1).padEnd(8, "f");
    return [0, 2, 4, 6].map((i) => parseInt(digits.slice(i, i + 2), 16));
  }
  /** 色の式に書き換える前に、手で決めてあった色に近いこと。各チャンネル 3 階調以内。 */
  function near(actual: readonly number[], hex: string, what: string): void {
    const got = bytes(actual);
    parse(hex).forEach((value, i) => expect(Math.abs(got[i]! - value), `${what}: ${got.join(",")} と ${hex}`).toBeLessThanOrEqual(3));
  }
  const stop = (param: Stops, index: number): readonly number[] => param.gradient!.stops[index]!.color;

  it("爆発: 既定の炎の色（#ff7a1a）では、暗い赤の縁、赤い残り火、黄の芯になる", () => {
    const fire = params("explosion", "fireColor").stops!;
    near(stop(fire, 1), "#7a1200", "炎の暗い縁");
    near(stop(fire, 3), "#ffe9a0", "炎の明るい芯");
    near(params("explosion", "fire").edgeColor!.value as number[], "#ff3a00", "溶ける縁");
    near(stop(params("explosion", "shockColor").stops!, 1), "#ffd9a0", "衝撃波");
    const spark = params("explosion", "sparkColor").stops!;
    near(stop(spark, 1), "#ffb347", "火花");
    near(stop(spark, 2), "#fff4d0", "火花の明るい部分");
    near(stop(params("explosion", "smokeColor").stops!, 1), "#2a2830c0", "煙の影");
  });

  it("結晶と煙: 既定の色では、影の色が、深い青（#1c3f8c）と、紫がかった灰色（#4a4654）になる", () => {
    const crystal = params("shatter", "tint").stops!;
    near(stop(crystal, 1), "#1c3f8c", "結晶の影");
    near(stop(crystal, 3), "#f2fbff", "結晶の明るい面");
    near(params("shatter", "edged").color!.value as number[], "#1c3f8c", "結晶の縁");
    near(stop(params("smoke", "tint").stops!, 1), "#4a4654", "煙の影");
  });
});

describe("Phase 1 の検証で作られたグラフ（examples/verification）", () => {
  it.concurrent.each(["heal", "poison", "ice", "thunder", "rock", "wind"])("%s は、エラーも警告もなく検証を通る", async (name) => {
    const result = await runCliAsync("validate", `examples/verification/${name}.fx.json`);
    expect(result.status, `${name}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toBe(`ok examples/verification/${name}.fx.json（警告 0 件）\n`);
  });
});

describe("サンプル集（samples）", () => {
  // 型と属性は、ファイルの名前から読む（ROADMAP の「サンプル集」）。描画は比べない。基準画像を持たない。
  const samples = readdirSync(join(root, "samples")).filter((name) => name.endsWith(".fx.json"));
  const pattern = /^(burst|gather|line|rise|fall|spin|linger)-(fire|water|ice|thunder|wind|earth|poison|light|dark|plain)(-[a-z0-9]+)*\.fx\.json$/;

  it.concurrent.each(samples)("%s は、名前が「型-属性」で、エラーも警告もなく検証を通る", async (name) => {
    expect(name).toMatch(pattern);
    const result = await runCliAsync("validate", `samples/${name}`);
    expect(result.status, `${name}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toBe(`ok samples/${name}（警告 0 件）\n`);
  });
});

describe("fxgraph new", () => {
  it.each(["effect", "loop"])("テンプレート %s を作る。そのまま検証を通り、警告もない", (template) => {
    const file = join(temp, `new-${template}.fx.json`);
    const created = runCli("new", file, "--template", template, "--size", "64x48", "--frames", "6");
    expect(created.status, created.stderr).toBe(0);
    expect(created.stdout).toContain(`created ${file}（テンプレート ${template}）`);
    const graph = JSON.parse(readFileSync(file, "utf8")) as { canvas: { size: number[]; frames: number } };
    expect(graph.canvas).toMatchObject({ size: [64, 48], frames: 6 });
    expect(runCli("validate", file).stdout).toBe(`ok ${file}（警告 0 件）\n`);
  });

  it("--image を付けると、スプライトの加工のテンプレートになる。パスは相対パスで、キャンバスは画像より 4px 大きい", () => {
    mkdirSync(join(temp, "sprites"), { recursive: true });
    copyFileSync(join(root, "examples/assets/slime.png"), join(temp, "sprites/slime.png"));
    const file = join(temp, "fx/new-sprite.fx.json");
    expect(runCli("new", file, "--image", join(temp, "sprites/slime.png")).status).toBe(0);
    const graph = JSON.parse(readFileSync(file, "utf8")) as { canvas: { size: number[] }; nodes: { sprite: { path: string } } };
    expect(graph.canvas.size).toEqual([20, 20]);
    expect(graph.nodes.sprite.path).toBe("../sprites/slime.png");
    expect(runCli("validate", file).stdout).toBe(`ok ${file}（警告 0 件）\n`);
  });

  it("すでにあるファイルは上書きしない。--force で上書きする", () => {
    const file = write("new-exists.fx.json", "{}");
    const refused = runCli("new", file);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("error E_FILE");
    expect(readFileSync(file, "utf8")).toBe("{}");
    expect(runCli("new", file, "--force").status).toBe(0);
    expect(readFileSync(file, "utf8")).toContain('"version": 1');
  });

  it("引数の誤りは終了コード 1", () => {
    expect(runCli("new", join(temp, "new-bad.json")).stderr).toContain("拡張子は .fx.json です");
    expect(runCli("new", join(temp, "new-bad.fx.json"), "--template", "efect").stderr).toContain("--template effect と書く。");
    expect(runCli("new", join(temp, "new-bad.fx.json"), "--size", "big").status).toBe(1);
    expect(runCli("new", join(temp, "new-bad.fx.json"), "--template", "sprite").stderr).toContain("--image");
    expect(existsSync(join(temp, "new-bad.fx.json"))).toBe(false);
  });

  it("--from でプリセット・レシピ・既存ファイルから作成でき、--size / --frames / --set が適用される", () => {
    const fromPreset = join(temp, "from-fire.fx.json");
    const r1 = runCli("new", fromPreset, "--from", "burst-fire", "--size", "96x96", "--frames", "12", "--set", "fireColor=#44ccff", "--set", "glow=1.4");
    expect(r1.status, r1.stderr).toBe(0);
    expect(r1.stdout).toContain("プリセット burst-fire");
    const g1 = JSON.parse(readFileSync(fromPreset, "utf8")) as { canvas: { size: number[]; frames: number }; params: { fireColor: { value: string }; glow: { value: number } } };
    expect(g1.canvas).toMatchObject({ size: [96, 96], frames: 12 });
    expect(g1.params.fireColor.value).toBe("#44ccff");
    expect(g1.params.glow.value).toBe(1.4);
    expect(runCli("validate", fromPreset).stdout).toBe(`ok ${fromPreset}（警告 0 件）\n`);

    const fromRecipe = join(temp, "from-slash.fx.json");
    const r2 = runCli("new", fromRecipe, "--from", "slash");
    expect(r2.status, r2.stderr).toBe(0);
    expect(r2.stdout).toContain("レシピ slash");
    expect(runCli("validate", fromRecipe).status).toBe(0);

    // 存在しないプリセットは候補を示す。
    const bad = runCli("new", join(temp, "nope.fx.json"), "--from", "burst-fir");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("--from burst-fire");
    expect(existsSync(join(temp, "nope.fx.json"))).toBe(false);
  });
});

describe("fxgraph presets（Wave 7）", () => {
  it("プリセットとレシピの一覧・検索・JSON 出力ができる", () => {
    const all = runCli("presets", "--json");
    expect(all.status, all.stderr).toBe(0);
    const list = JSON.parse(all.stdout) as { name: string; kind: string }[];
    expect(list.filter((e) => e.kind === "preset").length).toBeGreaterThanOrEqual(16);
    expect(list.filter((e) => e.kind === "recipe").length).toBeGreaterThanOrEqual(7);

    const ice = runCli("presets", "ice");
    expect(ice.status).toBe(0);
    expect(ice.stdout).toContain("burst-ice");
    expect(ice.stdout).not.toContain("burst-fire");
  });
});

describe("fxgraph part（Wave 7）", () => {
  it("part list で一覧を出し、part import で別ファイルの部品を取り込める（--as・--force 対応）", () => {
    const listed = runCli("part", "list", "examples/parts.fx.json", "--json");
    expect(listed.status, listed.stderr).toBe(0);
    const parts = JSON.parse(listed.stdout) as { name: string; type: string; label: string }[];
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ name: "orb", type: "part.orb", label: "回る玉" });

    const target = join(temp, "part-target.fx.json");
    copyFileSync(join(root, "examples/shockwave.fx.json"), target);
    const imported = runCli("part", "import", target, "examples/parts.fx.json", "orb");
    expect(imported.status, imported.stderr).toBe(0);
    expect(imported.stdout).toContain("imported part.orb");
    // 部品が参照するグラフ params（reach、flat）も自動で取り込まれ、エラーなく検証を通る。
    expect(imported.stdout).toContain("reach");
    expect(imported.stdout).toContain("flat");
    const validated = runCli("validate", target);
    expect(validated.status, validated.stdout).toBe(0);
    expect(validated.stdout).toContain(`ok ${target}`);

    // 同じ名前は --force なしで拒否、--as で別名取り込みできる。
    expect(runCli("part", "import", target, "examples/parts.fx.json", "orb").status).toBe(1);
    const aliased = runCli("part", "import", target, "examples/parts.fx.json", "orb", "--as", "orbAlt");
    expect(aliased.status, aliased.stderr).toBe(0);
    expect(aliased.stdout).toContain("別名 part.orbAlt");
    const afterList = JSON.parse(runCli("part", "list", target, "--json").stdout) as { name: string }[];
    expect(afterList.map((p) => p.name)).toEqual(["orb", "orbAlt"]);
  });
});

describe("fxgraph set（Wave 8）", () => {
  it("params と canvas.* を CST パッチで書き換え、触っていない行を 1 バイトも変えない", () => {
    const target = join(temp, "set-shock.fx.json");
    const original = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    writeFileSync(target, original);

    const res = runCli("set", target, "color=#3090ff", "power=1.5", "canvas.size=96x96", "canvas.frames=12", "canvas.anchor=0.5,0.8");
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(res.stdout).toContain("updated");

    const updated = readFileSync(target, "utf8");
    const origLines = original.split("\n");
    const nextLines = updated.split("\n");
    expect(nextLines).toHaveLength(origLines.length);
    // nodes 以降の行は 1 バイトも変わらない。
    for (let i = 8; i < origLines.length; i++) {
      expect(nextLines[i]).toBe(origLines[i]);
    }
    const parsed = JSON.parse(updated) as { canvas: { size: number[]; frames: number; anchor: number[] }; params: { color: { value: string }; power: { value: number } } };
    expect(parsed.canvas.size).toEqual([96, 96]);
    expect(parsed.canvas.frames).toBe(12);
    expect(parsed.canvas.anchor).toEqual([0.5, 0.8]);
    expect(parsed.params.color.value).toBe("#3090ff");
    expect(parsed.params.power.value).toBe(1.5);
    expect(runCli("validate", target).status).toBe(0);
  });

  it("書き換え後に検証エラーになる値や未知パラメータは、ファイルを変更せず終了コード 1 を返す", () => {
    const target = join(temp, "set-invalid.fx.json");
    const original = readFileSync(join(root, "examples/shockwave.fx.json"), "utf8");
    writeFileSync(target, original);

    // canvas.frames=0 は検証エラー -> ファイル未変更。
    const badFrames = runCli("set", target, "canvas.frames=0");
    expect(badFrames.status).toBe(1);
    expect(badFrames.stdout).toContain("ファイルは変更していません");
    expect(readFileSync(target, "utf8")).toBe(original);

    // 未知パラメータは候補を提示 -> ファイル未変更。
    const unknown = runCli("set", target, "colr=#ffffff");
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("color=#ffffff");
    expect(readFileSync(target, "utf8")).toBe(original);
  });
});

describe("fxgraph（その他）", () => {
  it("未知のコマンドは終了コード 1", () => {
    const result = runCli("draw");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error E_ARGS draw");
  });

  it("render は検証エラーがあれば描画しない。終了コード 1", () => {
    const out = join(temp, "out-broken");
    const result = runCli("render", write("broken-render.fx.json", broken), "--out", out);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("error E_UNKNOWN_KEY nodes.glow.radius");
    expect(existsSync(out)).toBe(false);
  });

  it("render の引数の誤りは終了コード 1", async () => {
    const results = await Promise.all([
      runCliAsync("render", "examples/shockwave.fx.json", "--scale", "0"),
      runCliAsync("render", "examples/shockwave.fx.json", "--bg", "red"),
      runCliAsync("render", "examples/shockwave.fx.json", "--nope"),
      // --manifest は --export と併用必須、--strict は --watch と併用不可。
      runCliAsync("render", "examples/shockwave.fx.json", "--manifest", join(temp, "m.json")),
      runCliAsync("render", "examples/shockwave.fx.json", "--watch", "--strict"),
      // diff の引数不足・競合。
      runCliAsync("diff", "examples/shockwave.fx.json"),
      runCliAsync("diff", "examples/shockwave.fx.json", "examples/orb.fx.json", "--set", "color=#ffffff"),
      // pack / preview の引数不足・誤り。
      runCliAsync("pack"),
      runCliAsync("pack", "examples/orb.fx.json"),
      runCliAsync("pack", "examples/orb.fx.json", "--out", join(temp, "p"), "--format", "bad"),
      runCliAsync("preview"),
      runCliAsync("preview", "examples/orb.fx.json", "--scale", "0"),
    ]);
    for (const r of results) expect(r.status).toBe(1);
  });
});

describe("fxgraph info（Wave 9）", () => {
  it("テキスト要約・--json・--mermaid をブラウザなしで出力できる", () => {
    const txt = runCli("info", "examples/hex-glitch.fx.json");
    expect(txt.status, txt.stderr).toBe(0);
    expect(txt.stdout).toContain("hex-glitch.fx.json");
    expect(txt.stdout).toContain("128×128");
    expect(txt.stdout).toContain("pattern 1");
    expect(txt.stdout).toContain("distort 1");
    expect(txt.stdout).toContain("$color");

    const jsonRes = runCli("info", "examples/hex-glitch.fx.json", "--json");
    expect(jsonRes.status, jsonRes.stderr).toBe(0);
    const info = JSON.parse(jsonRes.stdout) as {
      canvas: { size: [number, number]; frames: number; fps: number; loop: boolean };
      params: { name: string; type: string; usedBy: string[] }[];
      nodes: { rawCount: number; compiledCount: number; depth: number; estimatedPassesPerFrame: number; stateful: string[]; byCategory: Record<string, number> };
      memory: { frameBytes: number; allFramesBytes: number };
      outputs: { id: string; type: string; in: string }[];
    };
    expect(info.canvas).toMatchObject({ size: [128, 128], frames: 12, fps: 24, loop: false });
    expect(info.params.map((p) => p.name)).toContain("color");
    expect(info.nodes.rawCount).toBeGreaterThanOrEqual(8);
    expect(info.nodes.depth).toBeGreaterThanOrEqual(3);
    expect(info.nodes.estimatedPassesPerFrame).toBeGreaterThanOrEqual(info.nodes.compiledCount);
    expect(info.nodes.byCategory.pattern).toBe(1);
    expect(info.memory.frameBytes).toBe(128 * 128 * 4);
    expect(info.memory.allFramesBytes).toBe(128 * 128 * 4 * 12);
    expect(info.outputs).toHaveLength(1);

    const mmd = runCli("info", "examples/hex-glitch.fx.json", "--mermaid");
    expect(mmd.status, mmd.stderr).toBe(0);
    expect(mmd.stdout).toContain("flowchart LR");
    expect(mmd.stdout).toContain("pattern.grid");
    expect(mmd.stdout).toContain("-->");

    // 状態を持つノードも正しく検出される。
    const sparksInfo = JSON.parse(runCli("info", "examples/sparks.fx.json", "--json").stdout) as { nodes: { stateful: string[] } };
    expect(sparksInfo.nodes.stateful.length).toBeGreaterThanOrEqual(1);

    // エラーケース: 引数競合・不正なグラフ。
    expect(runCli("info", "examples/hex-glitch.fx.json", "--json", "--mermaid").status).toBe(1);
    expect(runCli("info", write("broken-info.fx.json", broken)).status).toBe(1);
  });

  it("render / pack の --variant・--codegen・audit の引数エラーは E_ARGS を返す（Wave 10）", () => {
    // --codegen は --export と併用必須。
    const badCodegen = runCli("render", "examples/shockwave.fx.json", "--codegen", "ts");
    expect(badCodegen.status).toBe(1);
    expect(badCodegen.stderr).toContain("E_ARGS");
    // 不正な codegen ターゲット。
    const badTarget = runCli("render", "examples/shockwave.fx.json", "--export", join(temp, "no"), "--codegen", "rust");
    expect(badTarget.status).toBe(1);
    expect(badTarget.stderr).toContain("E_ARGS");
    // 不正な --variant 構文。
    const badVar = runCli("render", "examples/shockwave.fx.json", "--variant", "broken");
    expect(badVar.status).toBe(1);
    expect(badVar.stderr).toContain("E_ARGS");
    // 重複 --variant 名。
    const dupVar = runCli("pack", "examples/shockwave.fx.json", "--out", join(temp, "no"), "--variant", "a:seed=1", "--variant", "a:seed=2");
    expect(dupVar.status).toBe(1);
    expect(dupVar.stderr).toContain("E_ARGS");
    // audit 引数なし。
    const badAudit = runCli("audit");
    expect(badAudit.status).toBe(1);
    expect(badAudit.stderr).toContain("E_ARGS");
  });

  it("Wave 12: fxgraph clean（ドライラン / --write / --json）と新コマンドの引数検査", () => {
    const dirtyFile = write(
      "dirty-clean.fx.json",
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4 },
          params: { color: "#ff5500", unused: 1.2 },
          nodes: {
            c: { type: "shape.circle" },
            dead: { type: "shape.rect" },
            fill: { type: "color.fill", in: "c", color: "$color" },
            out: { type: "output.spritesheet", in: "fill" },
          },
          groups: { g: { label: "死んだ枠", nodes: ["dead"] } },
          layout: { c: [0, 0], ghost: [10, 20] },
        },
        null,
        2,
      ),
    );
    const before = readFileSync(dirtyFile, "utf8");
    const dry = runCli("clean", dirtyFile, "--json");
    expect(dry.status, dry.stderr).toBe(0);
    const dryJson = JSON.parse(dry.stdout) as { files: { removedNodes: string[]; removedParams: string[]; prunedGroups: string[]; removedLayout: string[] }[] };
    expect(dryJson.files[0]?.removedNodes).toEqual(["dead"]);
    expect(dryJson.files[0]?.removedParams).toEqual(["unused"]);
    expect(dryJson.files[0]?.prunedGroups).toEqual(["g"]);
    expect(dryJson.files[0]?.removedLayout).toContain("ghost");
    expect(readFileSync(dirtyFile, "utf8")).toBe(before);

    const applied = runCli("clean", dirtyFile, "--write");
    expect(applied.status, applied.stderr).toBe(0);
    const cleaned = JSON.parse(readFileSync(dirtyFile, "utf8")) as { nodes: Record<string, unknown>; params: Record<string, unknown>; groups?: unknown };
    expect("dead" in cleaned.nodes).toBe(false);
    expect("unused" in cleaned.params).toBe(false);
    expect(cleaned.groups).toBeUndefined();
    expect(runCli("validate", dirtyFile).status).toBe(0);

    // 新コマンド引数エラーチェック
    expect(runCli("fix").status).toBe(1);
    expect(runCli("snapshot").status).toBe(1);
    expect(runCli("verify").status).toBe(1);
    expect(runCli("analyze").status).toBe(1);
    expect(runCli("clean").status).toBe(1);
  });

  it("clean --write は、主出力（out）だけを使っている、名前付きの出力もある部品を消さない", () => {
    const source = JSON.stringify(
      {
        version: 1,
        canvas: { size: [32, 32], frames: 4 },
        parts: {
          pair: {
            inputs: ["src"],
            nodes: { disc: { type: "shape.circle" }, dim: { type: "color.opacity", in: "src" } },
            out: "disc",
            outputs: { side: "dim" },
          },
        },
        nodes: {
          dot: { type: "shape.circle", radius: 0.1 },
          src: { type: "shape.ring" },
          dead: { type: "part.pair", src: "src" },
          aura: { type: "part.pair", src: "src" },
          out: { type: "output.spritesheet", in: "dot", back: "aura" },
        },
      },
      null,
      2,
    );
    const file = write("clean-part-out.fx.json", source);
    // src を使うのは、つないでいない出力 side だけ。部品の入力は省けないので、消さない。
    const applied = runCli("clean", file, "--write");
    expect(applied.status, applied.stdout + applied.stderr).toBe(0);
    const expected = JSON.parse(source) as { nodes: Record<string, unknown> };
    delete expected.nodes.dead;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(expected);
  });

  it("Wave 12 回帰: clean の連鎖掃除＆variants 整合・壊れた GIF / manifest の終了コード 1", () => {
    // 1. dead ノードだけが参照する param が連鎖的に消え、variants 側も整合する。
    const cascadeFile = write(
      "cascade-clean.fx.json",
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 4 },
          params: { mainColor: "#ff5500", deadOnly: 0.4 },
          variants: {
            vDeadOnly: { deadOnly: 0.9 },
            vMixed: { mainColor: "#00aaff", deadOnly: 0.8 },
          },
          nodes: {
            c: { type: "shape.circle" },
            dead: { type: "shape.rect", width: "$deadOnly" },
            fill: { type: "color.fill", in: "c", color: "$mainColor" },
            out: { type: "output.spritesheet", in: "fill" },
          },
        },
        null,
        2,
      ),
    );
    const res = runCli("clean", cascadeFile, "--write", "--json");
    expect(res.status, res.stderr).toBe(0);
    const report = JSON.parse(res.stdout) as { files: { removedNodes: string[]; removedParams: string[]; written: boolean }[] };
    expect(report.files[0]?.removedNodes).toEqual(["dead"]);
    expect(report.files[0]?.removedParams).toEqual(["deadOnly"]);
    expect(report.files[0]?.written).toBe(true);
    const cleaned = JSON.parse(readFileSync(cascadeFile, "utf8")) as { variants: Record<string, unknown> };
    expect(cleaned.variants).toEqual({ vMixed: { mainColor: "#00aaff" } });
    expect(runCli("validate", cascadeFile).status).toBe(0);

    // 2. 壊れた GIF を analyze に渡しても E_INTERNAL(2) ではなく E_IMAGE(1) で終わる。
    const badGif = join(temp, "broken.gif");
    writeFileSync(badGif, Buffer.from("GIF89a\x00\x00\x00\x00\x00\x00\x00;", "binary"));
    const analyzeBad = runCli("analyze", badGif);
    expect(analyzeBad.status).toBe(1);
    expect(analyzeBad.stderr).toContain("E_IMAGE");

    // 3. 壊れた manifest.json を verify に渡すと E_STRUCTURE(1) で終わる。
    const badSnapDir = join(temp, "bad-snaps");
    mkdirSync(badSnapDir, { recursive: true });
    writeFileSync(join(badSnapDir, "manifest.json"), "{broken json");
    const verifyBad = runCli("verify", cascadeFile, "--dir", badSnapDir);
    expect(verifyBad.status).toBe(1);
    expect(verifyBad.stderr).toContain("E_STRUCTURE");
  });

  it("Wave 13: diff --structure・recolor（--theme / --palette / --variant / --out）と新コマンド引数検査", () => {
    // 1. diff --structure（Chromium 不要で即座にノード・パラメータ・配線差分を抽出）
    const before = write(
      "struct-a.fx.json",
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 8 },
          params: { color: "#ff4400" },
          nodes: {
            c: { type: "shape.circle", radius: 0.3 },
            fill: { type: "color.fill", in: "c", color: "$color" },
            out: { type: "output.spritesheet", in: "fill" },
          },
        },
        null,
        2,
      ),
    );
    const after = write(
      "struct-b.fx.json",
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 12 },
          params: { color: "#00ccff", glow: 6 },
          nodes: {
            c: { type: "shape.circle", radius: 0.35 },
            fill: { type: "color.fill", in: "c", color: "$color" },
            g: { type: "filter.glow", in: "fill", radiusPx: "$glow" },
            out: { type: "output.spritesheet", in: "g" },
          },
        },
        null,
        2,
      ),
    );
    const structRes = runCli("diff", before, after, "--structure", "--json");
    expect(structRes.status, structRes.stderr).toBe(0);
    const diffJson = JSON.parse(structRes.stdout) as {
      identical: boolean;
      canvas: { key: string }[];
      params: { added: string[]; changed: { key: string }[] };
      nodes: { added: { id: string }[]; changed: { id: string; inputsChanged: { key: string }[] }[] };
    };
    expect(diffJson.identical).toBe(false);
    expect(diffJson.canvas.map((c) => c.key)).toEqual(["frames"]);
    expect(diffJson.params.added).toEqual(["glow"]);
    expect(diffJson.params.changed.map((c) => c.key)).toEqual(["color"]);
    expect(diffJson.nodes.added.map((n) => n.id)).toEqual(["g"]);
    expect(diffJson.nodes.changed.find((n) => n.id === "out")?.inputsChanged.map((i) => i.key)).toEqual(["in"]);

    // 2. recolor --theme --variant --write と --palette --out
    const recolorSrc = write("recolor-src.fx.json", readFileSync(join(root, "examples/shatter-flare.fx.json"), "utf8"));
    const addVar = runCli("recolor", recolorSrc, "--theme", "poison", "--variant", "toxic", "--write", "--json");
    expect(addVar.status, addVar.stderr).toBe(0);
    const addVarJson = JSON.parse(addVar.stdout) as { variant: string; changes: { target: string }[] };
    expect(addVarJson.variant).toBe("toxic");
    expect(addVarJson.changes.length).toBeGreaterThanOrEqual(2);
    expect(runCli("validate", recolorSrc).status).toBe(0);
    expect(JSON.parse(readFileSync(recolorSrc, "utf8")).variants.toxic).toBeDefined();

    const recoloredOut = join(temp, "recolored-cyber.fx.json");
    const palRes = runCli("recolor", recolorSrc, "--palette", "#120828,#b026ff,#ff44cc,#ffe8ff", "--out", recoloredOut, "--json");
    expect(palRes.status, palRes.stderr).toBe(0);
    expect(runCli("validate", recoloredOut).status).toBe(0);
    expect(JSON.parse(readFileSync(recoloredOut, "utf8")).params.coreColor.value).not.toBe("#48d8ff");

    // 3. 新コマンド引数エラーチェック
    expect(runCli("optimize").status).toBe(1);
    expect(runCli("score").status).toBe(1);
    expect(runCli("recolor").status).toBe(1);
    expect(runCli("recolor", recolorSrc, "--theme", "unknownTheme").status).toBe(1);
  });

  it("Wave 14: compose / parametrize（ブラウザ不要）と --packer / --jobs / evolve 引数検証", () => {
    // 1. compose: 2 グラフを遅延・合成モード付きで 1 グラフへ合成し validate を通す
    const merged = join(temp, "composed.fx.json");
    const compRes = runCli(
      "compose",
      "examples/shockwave.fx.json",
      "examples/painterly-crescent.fx.json",
      "--out",
      merged,
      "--mode",
      "add",
      "--delay",
      "0,4",
      "--json",
    );
    expect(compRes.status, compRes.stderr).toBe(0);
    const compJson = JSON.parse(compRes.stdout) as { out: string; frames: number; groups: string[]; nodeCount: number };
    expect(compJson.frames).toBe(18);
    expect(compJson.groups).toHaveLength(2);
    expect(compJson.nodeCount).toBeGreaterThanOrEqual(10);
    expect(runCli("validate", merged).status).toBe(0);

    // 2. parametrize: 直書きパラメータを未定義 params へ自動昇格
    const rawFile = write(
      "raw-hardcoded.fx.json",
      JSON.stringify(
        {
          version: 1,
          canvas: { size: [64, 64], frames: 8 },
          nodes: {
            n: { type: "noise.fbm", scale: 5, seed: 3 },
            c: { type: "shape.circle", radius: 0.32 },
            fill: { type: "color.fill", in: "c", color: "#ff6a2b" },
            out: { type: "output.spritesheet", in: "fill" },
          },
        },
        null,
        2,
      ),
    );
    const paramOut = join(temp, "parametrized.fx.json");
    const paramRes = runCli("parametrize", rawFile, "--out", paramOut, "--json");
    expect(paramRes.status, paramRes.stderr).toBe(0);
    const paramJson = JSON.parse(paramRes.stdout) as { promoted: { param: string }[] };
    expect(paramJson.promoted.length).toBeGreaterThanOrEqual(2);
    expect(runCli("validate", paramOut).status).toBe(0);
    const parsedParam = JSON.parse(readFileSync(paramOut, "utf8")) as { params: Record<string, unknown> };
    expect(Object.keys(parsedParam.params).length).toBe(paramJson.promoted.length);

    // 3. 引数エラー検証
    expect(runCli("compose", "examples/shockwave.fx.json", "--out", merged).status).toBe(1);
    expect(runCli("evolve").status).toBe(1);
    expect(runCli("parametrize").status).toBe(1);
    expect(runCli("pack", "examples/shockwave.fx.json", "--out", join(temp, "bad-p"), "--packer", "invalid").status).toBe(1);
    expect(runCli("render", "examples/shockwave.fx.json", "--jobs", "99").status).toBe(1);
  });

  it("daemon start の --browsers / FXGRAPH_DAEMON_BROWSERS は 4 点エラー規約を満たし、空文字環境変数は未指定扱いとする", () => {
    for (const bad of ["0", "9", "1.5", "NaN", "xx"]) {
      const res = runCli("daemon", "start", "--browsers", bad);
      expect(res.status, bad).toBe(1);
      expect(res.stderr, bad).toContain("error E_ARGS");
      expect(res.stderr, bad).toContain("--browsers");
      expect(res.stderr, bad).toContain("修正方法:");
    }
    const envBad = runCliWithEnv({ FXGRAPH_DAEMON_BROWSERS: "99" }, "daemon", "start");
    expect(envBad.status).toBe(1);
    expect(envBad.stderr).toContain("error E_ARGS");
    expect(envBad.stderr).toContain("FXGRAPH_DAEMON_BROWSERS");
    expect(envBad.stderr).toContain("修正方法:");
    // 空文字は未指定扱い（--idle の範囲外チェックへ到達して --browsers エラーにはならない）。
    const envEmpty = runCliWithEnv({ FXGRAPH_DAEMON_BROWSERS: "" }, "daemon", "start", "--idle", "1");
    expect(envEmpty.status).toBe(1);
    expect(envEmpty.stderr).toContain("--idle");
    expect(envEmpty.stderr).not.toContain("--browsers");
  });

  it("mapPool は例外発生後に未着手ジョブを新規実行せず、不正な concurrency でも安全に動作する", async () => {
    const started: number[] = [];
    await expect(
      mapPool([0, 1, 2, 3, 4], 2, async (item) => {
        started.push(item);
        if (item === 0) throw new Error("boom");
        await new Promise((r) => setTimeout(r, 20));
        return item;
      }),
    ).rejects.toThrow("boom");
    await new Promise((r) => setTimeout(r, 40));
    expect(started).toEqual([0, 1]);
    expect(await mapPool([10, 20], Number.NaN, async (n) => n * 2)).toEqual([20, 40]);
    expect(await mapPool([10, 20], 0, async (n) => n + 1)).toEqual([11, 21]);
  });
});
