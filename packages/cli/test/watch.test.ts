// `build --watch` と `render --watch` が、ファイルの変更を見落とさないことのテスト（SPEC 14.6「監視して、書き出し直す」）。
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { decodePng } from "../src/png";
import { OutputFeedback, WatchedFiles } from "../src/watch-files";
import { BLUE_WEBP, RED_WEBP, startCliIn, type RunningCli } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-watch-"));
const RED = [255, 32, 16, 255];
const BLUE = [16, 64, 255, 255];

let running: RunningCli | null = null;
afterEach(async () => {
  await running?.stop("SIGKILL");
  running = null;
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const count = (output: string, pattern: RegExp): number => output.match(pattern)?.length ?? 0;
const BUILT = /^build fxgraph\.config\.json/gm;

/** 1 枚の画像をキャンバス全体に描くグラフ。extra は、出力につながらない（検証の警告 W_UNREACHABLE が出る）。 */
function imageGraph(path: string, size: number, frames: number, extra = false): string {
  return JSON.stringify({
    version: 1,
    canvas: { size: [size, size], frames, fps: 12 },
    nodes: {
      pic: { type: "image.load", path, fit: "stretch", filter: "nearest" },
      soft: { type: "filter.blur", in: "pic", radiusPx: 2 },
      ...(extra ? { extra: { type: "shape.circle" } } : {}),
      out: { type: "output.spritesheet", in: "soft" },
    },
  });
}

function setup(name: string, targets: readonly { name: string; inputs: string[]; out: string }[]): string {
  const work = join(temp, name);
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "pic.webp"), RED_WEBP);
  writeFileSync(
    join(work, "fxgraph.config.json"),
    JSON.stringify({ version: 1, cacheDir: "cache", targets: targets.map((target) => ({ kind: "export", format: "sheet", ...target })) }),
  );
  return work;
}

/** シートの最初のコマの、中央の画素。ファイルがないか、書いている途中で読めなければ、空。 */
function centerOf(file: string, size: number): number[] {
  try {
    const png = decodePng(readFileSync(file));
    const offset = ((size / 2) * png.width + size / 2) * 4;
    return [...png.data.subarray(offset, offset + 4)];
  } catch {
    return [];
  }
}

/** 常駐デーモンを使わず、ブラウザを子プロセスとして起動させる。 */
function startWithoutDaemon(work: string, ...args: string[]): RunningCli {
  const before = process.env.FXGRAPH_NO_DAEMON;
  process.env.FXGRAPH_NO_DAEMON = "1";
  try {
    return startCliIn(work, ...args);
  } finally {
    if (before === undefined) delete process.env.FXGRAPH_NO_DAEMON;
    else process.env.FXGRAPH_NO_DAEMON = before;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("WatchedFiles", () => {
  it("読んでいる間に書き換えられたら、後で同じ内容に戻っても、変わったとみなす", () => {
    const file = join(temp, "torn.txt");
    writeFileSync(file, "same");
    const watched = new WatchedFiles(new OutputFeedback());
    const seen = watched.read(file, () => {
      writeFileSync(file, "");
      return readFileSync(file, "utf8");
    });
    writeFileSync(file, "same");
    expect(seen).toBe("");
    expect(watched.changedFiles()).toEqual([file]);
  });

  it("大きさと更新時刻が同じ置き換えも見つけ、同じ内容の書き直しは変わっていないとみなす", async () => {
    const file = join(temp, "kept.txt");
    const time = new Date(1_700_000_000_000);
    const write = async (text: string): Promise<void> => {
      // 時刻の粒度が数ミリ秒のファイルシステムでも、状態の変更時刻が進むようにする。
      await sleep(30);
      writeFileSync(file, text);
      utimesSync(file, time, time);
    };
    await write("old");
    const watched = new WatchedFiles(new OutputFeedback());
    watched.record(file);
    await write("old");
    expect(watched.changedFiles()).toEqual([]);
    await write("new");
    expect(watched.changedFiles()).toEqual([file]);
  });
});

describe("fxgraph build --watch", () => {
  it("描画中に画像を差し替えても見落とさず、描き直す。変わっていなければ、ビルドを繰り返さない", async () => {
    const work = setup("build-race", [{ name: "s", inputs: ["pic.fx.json"], out: "dist" }]);
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 512, 32, true));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    // 検証の警告は、画像を読んだ後、描画を始める前に出る。
    await cli.waitFor((output) => output.includes("W_UNREACHABLE"));
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    expect(count(cli.output(), BUILT)).toBe(0);

    await cli.waitFor((output) => count(output, BUILT) === 2);
    expect(centerOf(join(work, "dist/pic.sheet.png"), 512)).toEqual(BLUE);

    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(count(cli.output(), BUILT)).toBe(2);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("検証エラーになったグラフと画像も監視を続け、直すとビルドし直す", async () => {
    const work = setup("build-broken", [{ name: "s", inputs: ["pic.fx.json"], out: "dist" }]);
    const graph = join(work, "pic.fx.json");
    writeFileSync(graph, imageGraph("pic.webp", 16, 1));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("監視しています"));
    const rendered = /^build fxgraph\.config\.json.*再描画 1 件/gm;
    expect(count(cli.output(), rendered)).toBe(1);

    writeFileSync(graph, "{ broken");
    await cli.waitFor((output) => count(output, /^ng /gm) === 1);
    writeFileSync(graph, imageGraph("pic.webp", 32, 1));
    await cli.waitFor((output) => count(output, rendered) === 2);

    // 画像が読めないとき。
    rmSync(join(work, "pic.webp"));
    await cli.waitFor((output) => count(output, /^ng /gm) === 2);
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    await cli.waitFor((output) => count(output, rendered) === 3);
    expect(centerOf(join(work, "dist/pic.sheet.png"), 32)).toEqual(BLUE);

    // 設定ファイルが読めないとき。エラーを繰り返さず、直すとビルドし直す。
    const config = join(work, "fxgraph.config.json");
    const text = readFileSync(config, "utf8");
    writeFileSync(config, "{ broken");
    await cli.waitFor((output) => /^error E_\w+ .*fxgraph\.config\.json/m.test(output));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(count(cli.output(), /^error E_\w+ .*fxgraph\.config\.json/gm)).toBe(1);
    const before = count(cli.output(), BUILT);
    writeFileSync(config, text);
    await cli.waitFor((output) => count(output, BUILT) === before + 1);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("別のターゲットの成果物を読むグラフは、成果物が変わると描き直し、同じ内容で書き直されただけなら繰り返さない", async () => {
    const work = setup("build-chain", [
      { name: "use", inputs: ["use.fx.json"], out: "dist" },
      { name: "base", inputs: ["base.fx.json"], out: "dist" },
    ]);
    writeFileSync(join(work, "base.fx.json"), imageGraph("pic.webp", 16, 1));
    writeFileSync(join(work, "use.fx.json"), imageGraph("dist/base.sheet.png", 16, 1));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    await cli.waitFor(() => centerOf(join(work, "dist/use.sheet.png"), 16)[0] === RED[0]);
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    await cli.waitFor(() => centerOf(join(work, "dist/use.sheet.png"), 16)[2] === BLUE[2]);

    await new Promise((resolve) => setTimeout(resolve, 1000));
    const settled = count(cli.output(), BUILT);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(count(cli.output(), BUILT)).toBe(settled);

    // 成果物を消しても、循環とみなさずに、両方を作り直す。
    rmSync(join(work, "dist"), { recursive: true });
    await cli.waitFor(() => centerOf(join(work, "dist/use.sheet.png"), 16)[2] === BLUE[2]);
    expect(cli.output()).not.toContain("W_OUTPUT_CYCLE");
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("成果物が変わったためのビルドの途中で、元の画像を差し替えても、循環とみなさずに描き直す", async () => {
    const work = setup("build-chain-race", [
      { name: "use", inputs: ["use.fx.json"], out: "dist" },
      { name: "base", inputs: ["base.fx.json"], out: "dist" },
    ]);
    const use = join(work, "dist/use.sheet.png");
    writeFileSync(join(work, "base.fx.json"), imageGraph("pic.webp", 16, 1));
    writeFileSync(join(work, "use.fx.json"), imageGraph("dist/base.sheet.png", 512, 24, true));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    await cli.waitFor(() => centerOf(use, 512)[0] === RED[0]);
    await sleep(1500);
    const validated = count(cli.output(), /W_UNREACHABLE/g);
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    // 1 回目は画像の変更、2 回目は成果物の変更によるビルド。2 回目が use を描いている間に、base の画像を戻す。
    await cli.waitFor((output) => count(output, /W_UNREACHABLE/g) === validated + 2);
    writeFileSync(join(work, "pic.webp"), RED_WEBP);
    await cli.waitFor((output) => count(output, /W_UNREACHABLE/g) === validated + 3);
    await cli.waitFor(() => centerOf(use, 512)[0] === RED[0]);
    await sleep(1500);
    expect(centerOf(use, 512)).toEqual(RED);
    expect(cli.output()).not.toContain("W_OUTPUT_CYCLE");
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("描いている途中の合図で、ブラウザだけが終わって監視が残ることがない", async () => {
    const work = setup("build-signal", [{ name: "s", inputs: ["pic.fx.json"], out: "dist" }]);
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 512, 32, true));
    for (const [signal, code] of [["SIGINT", 0], ["SIGHUP", null]] as const) {
      rmSync(join(work, "cache"), { recursive: true, force: true });
      running = startWithoutDaemon(work, "build", "--watch");
      const cli = running;
      await cli.waitFor((output) => output.includes("W_UNREACHABLE"));
      // ブラウザが起動して、描き始めるまで待つ。
      await sleep(700);
      expect(count(cli.output(), BUILT)).toBe(0);
      expect(await cli.stop(signal)).toBe(code);
    }
  });

  it("1 回のビルドの途中で画像を差し替えて、すぐ元に戻しても、差し替えた絵の成果物を残さない", async () => {
    const work = setup("build-revert", [
      { name: "first", inputs: ["first.fx.json"], out: "first" },
      { name: "second", inputs: ["second.fx.json"], out: "second" },
      { name: "third", inputs: ["third.fx.json"], out: "third" },
    ]);
    writeFileSync(join(work, "other.webp"), RED_WEBP);
    writeFileSync(join(work, "first.fx.json"), imageGraph("pic.webp", 512, 24, true));
    writeFileSync(join(work, "second.fx.json"), imageGraph("pic.webp", 16, 1));
    writeFileSync(join(work, "third.fx.json"), imageGraph("other.webp", 500, 32));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    const second = join(work, "second/second.sheet.png");
    await cli.waitFor((output) => output.includes("W_UNREACHABLE"));
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    await cli.waitFor(() => centerOf(second, 16)[2] === BLUE[2]);
    writeFileSync(join(work, "pic.webp"), RED_WEBP);
    expect(count(cli.output(), BUILT)).toBe(0);

    await cli.waitFor((output) => count(output, BUILT) === 2);
    expect(centerOf(second, 16)).toEqual(RED);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("成果物が毎回変わる設定でも、ビルドを繰り返さない。警告を出して、監視は続ける", async () => {
    const work = setup("build-cycle", [
      { name: "red", inputs: ["red/base.fx.json"], out: "dist" },
      { name: "use", inputs: ["use.fx.json"], out: "dist" },
      { name: "blue", inputs: ["blue/base.fx.json"], out: "dist" },
    ]);
    writeFileSync(join(work, "blue.webp"), BLUE_WEBP);
    for (const [name, image] of [["red", "../pic.webp"], ["blue", "../blue.webp"]] as const) {
      mkdirSync(join(work, name));
      writeFileSync(join(work, name, "base.fx.json"), imageGraph(image, 16, 1));
    }
    writeFileSync(join(work, "use.fx.json"), imageGraph("dist/base.sheet.png", 16, 1));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("W_OUTPUT_CYCLE"));
    expect(count(cli.output(), BUILT)).toBe(2);
    await sleep(1500);
    expect(count(cli.output(), BUILT)).toBe(2);
    expect(count(cli.output(), /W_OUTPUT_CYCLE/g)).toBe(1);

    writeFileSync(join(work, "use.fx.json"), imageGraph("dist/base.sheet.png", 32, 1));
    await cli.waitFor((output) => count(output, BUILT) > 2);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("入力のフォルダに、後から置いたグラフと、消してから作り直したグラフもビルドする", async () => {
    const work = setup("build-folder", [{ name: "s", inputs: ["fx"], out: "dist" }]);
    mkdirSync(join(work, "fx"));
    const graph = (name: string): string => join(work, `fx/${name}.fx.json`);
    writeFileSync(graph("a"), imageGraph("../pic.webp", 16, 1));
    writeFileSync(graph("b"), imageGraph("../pic.webp", 16, 1));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("監視しています（4 ファイル）"));
    rmSync(graph("b"));
    await cli.waitFor((output) => count(output, BUILT) === 2);
    writeFileSync(graph("b"), imageGraph("../pic.webp", 32, 1));
    await cli.waitFor((output) => count(output, BUILT) === 3);
    expect(centerOf(join(work, "dist/b.sheet.png"), 32)).toEqual(RED);
    writeFileSync(graph("c"), imageGraph("../pic.webp", 16, 1));
    await cli.waitFor((output) => count(output, BUILT) === 4);
    expect(centerOf(join(work, "dist/c.sheet.png"), 16)).toEqual(RED);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("成果物を書き込めなくても監視を続ける", async () => {
    const work = setup("build-write", [{ name: "s", inputs: ["pic.fx.json"], out: "dist" }]);
    const sheet = join(work, "dist/pic.sheet.png");
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 16, 1));
    running = startCliIn(work, "build", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("監視しています"));
    rmSync(sheet);
    mkdirSync(sheet);
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    await cli.waitFor((output) => output.includes("EISDIR"));
    await sleep(800);
    expect(count(cli.output(), /^error /gm)).toBe(1);
    rmSync(sheet, { recursive: true });
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 32, 1));
    await cli.waitFor((output) => count(output, BUILT) === 2);
    expect(centerOf(sheet, 32)).toEqual(BLUE);
    expect(await cli.stop("SIGINT")).toBe(0);
  });
});

describe.skipIf(process.platform === "win32")("fxgraph build（監視しない）", () => {
  it("1 回しか読めない設定ファイル（標準入力）を読める", () => {
    const work = setup("build-stdin", []);
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 16, 1));
    const config = { version: 1, cacheDir: join(work, "cache"), targets: [{ name: "s", kind: "export", format: "sheet", inputs: [join(work, "pic.fx.json")], out: join(work, "dist") }] };
    writeFileSync(join(work, "config.json"), JSON.stringify(config));
    // spawnSync の input はソケットになり、Linux では /dev/stdin として開けないので、パイプで渡す。
    const command = 'cat config.json | "$0" "$1" build /dev/stdin';
    const result = spawnSync("sh", ["-c", command, process.execPath, resolve("packages/cli/dist/fxgraph.js")], { cwd: work, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(centerOf(join(work, "dist/pic.sheet.png"), 16)).toEqual(RED);
  });
});

describe("fxgraph render --watch", () => {
  it("描画中に画像を差し替えても見落とさず、描き直す", async () => {
    const work = setup("render-race", []);
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 512, 32, true));
    running = startCliIn(work, "render", "pic.fx.json", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("W_UNREACHABLE"));
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    expect(count(cli.output(), / rendered /g)).toBe(0);

    await cli.waitFor((output) => count(output, / rendered /g) === 2);
    expect(centerOf(join(work, "out/pic/pic.sheet.png"), 512)).toEqual(BLUE);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(count(cli.output(), / rendered /g)).toBe(2);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it.each([
    ["直接", "dist/pic.sheet.png", false],
    ["シンボリックリンク経由", "alias/pic.sheet.png", false],
    ["書き出しが途中で失敗し続ける", "dist/pic.sheet.png", true],
  ])("自分の成果物を読むグラフを、無限に描き直さない（%s）", async (label, path, failing) => {
    const work = setup(`render-cycle-${path.split("/")[0]}-${failing}`, []);
    const sheet = join(work, "dist/pic.sheet.png");
    mkdirSync(join(work, "dist"));
    symlinkSync("dist", join(work, "alias"));
    // シートを書いた後の、JSON の書き込みだけを失敗させる。
    if (failing) mkdirSync(join(work, "dist/pic.sheet.json"));
    writeFileSync(sheet, RED_WEBP);
    const colors = ["#ff2010", "#1040ff"];
    writeFileSync(
      join(work, "pic.fx.json"),
      JSON.stringify({
        version: 1,
        canvas: { size: [16, 16], frames: 1, fps: 12 },
        nodes: {
          pic: { type: "image.load", path },
          swap: { type: "color.paletteSwap", in: "pic", from: colors, to: [...colors].reverse() },
          out: { type: "output.spritesheet", in: "swap" },
        },
      }),
    );
    running = startCliIn(work, "render", "pic.fx.json", "--export", "dist", "--format", "sheet", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("W_OUTPUT_CYCLE"));
    const drawn = failing ? /^error E_WRITE/gm : / rendered /g;
    // 最初の画像は外部のものなので、自分の成果物を読むのは 2 回目から。
    expect(count(cli.output(), drawn), label).toBe(3);
    await sleep(1500);
    expect(count(cli.output(), drawn), label).toBe(3);
    expect(count(cli.output(), /W_OUTPUT_CYCLE/g)).toBe(1);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("--image で差し替える前の画像がなくても、置けば描き直す", async () => {
    const work = setup("render-original", []);
    const graph = JSON.parse(imageGraph("original.webp", 16, 1)) as { nodes: { pic: { fit?: string } } };
    delete graph.nodes.pic.fit;
    writeFileSync(join(work, "pic.fx.json"), JSON.stringify(graph));
    running = startCliIn(work, "render", "pic.fx.json", "--image", "pic.webp", "--watch");
    const cli = running;
    await cli.waitFor((output) => output.includes("E_IMAGE"));
    writeFileSync(join(work, "original.webp"), BLUE_WEBP);
    await cli.waitFor((output) => count(output, / rendered /g) === 1);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("--image と同じフォルダへの書き出しは、表記が違っても、監視を始める前にエラーにする", () => {
    const work = setup("render-same-folder", []);
    mkdirSync(join(work, "sprites"));
    writeFileSync(join(work, "sprites/slime.webp"), RED_WEBP);
    symlinkSync("sprites", join(work, "alias"));
    writeFileSync(join(work, "pic.fx.json"), imageGraph("sprites/slime.webp", 16, 1));
    for (const dir of ["sprites", "./sprites/", "alias"]) {
      const args = ["render", "pic.fx.json", "--image", "sprites", "--export", dir, "--format", "sheet", "--watch"];
      const result = spawnSync(process.execPath, [resolve("packages/cli/dist/fxgraph.js"), ...args], { cwd: work, encoding: "utf8", timeout: 10_000 });
      expect(result.status, dir).toBe(1);
      expect(result.stderr, dir).toContain("error E_ARGS --export");
    }
    expect(readdirSync(join(work, "sprites"))).toEqual(["slime.webp"]);
  });

  it("--image とは別のフォルダへの書き出しは、監視でき、成果物が増え続けない", async () => {
    const work = setup("render-other-folder", []);
    mkdirSync(join(work, "sprites"));
    writeFileSync(join(work, "sprites/slime.webp"), RED_WEBP);
    writeFileSync(join(work, "pic.fx.json"), imageGraph("sprites/slime.webp", 16, 1));
    // 書き出し先が、画像のフォルダの下にある場合。画像として読むのは、フォルダの直下だけ。
    running = startCliIn(work, "render", "pic.fx.json", "--image", "sprites", "--export", "sprites/out", "--format", "sheet", "--watch");
    const cli = running;
    await cli.waitFor((output) => count(output, / rendered /g) === 1);
    await sleep(1500);
    expect(count(cli.output(), / rendered /g)).toBe(1);
    expect(await cli.stop("SIGINT")).toBe(0);
  });

  it("待っている間にブラウザが止まっても、起動し直して描く", async () => {
    const work = setup("render-crash", []);
    writeFileSync(join(work, "pic.fx.json"), imageGraph("pic.webp", 16, 1));
    running = startWithoutDaemon(work, "render", "pic.fx.json", "--watch");
    const cli = running;
    await cli.waitFor((output) => count(output, / rendered /g) === 1);
    const children = spawnSync("pgrep", ["-P", String(cli.child.pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    expect(children.length).toBeGreaterThan(0);
    for (const pid of children) process.kill(Number(pid), "SIGKILL");
    await sleep(300);
    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    await cli.waitFor((output) => count(output, / rendered /g) === 2);
    expect(centerOf(join(work, "out/pic/pic.sheet.png"), 16)).toEqual(BLUE);
    expect(count(cli.output(), /^error /gm)).toBe(0);
    expect(await cli.stop("SIGINT")).toBe(0);
  });
});
