// エディタの「フォルダ一覧」で、画像を読むグラフのサムネイルが、プレビューと同じ絵になることのテスト。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM_ARGS } from "../src/browser";
import { startEditorServer, type EditorServer } from "../src/editor/server";
import { encodeGif } from "../src/gif";
import { encodeAnimatedWebp } from "../src/webp";
import { REFLECT_MS } from "./editor-harness";
import { BLUE_WEBP, RED_WEBP } from "./helpers";

const SIZE = 16;
/** テストで使う、画像の大きさの上限。2 コマを横に並べた画像は入る。 */
const LIMIT = SIZE * 2;
const RED = [255, 32, 16, 255];
const BLUE = [16, 64, 255, 255];

const solid = (color: readonly number[]): Uint8Array => Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, i) => color[i % 4]!);

describe("エディタのフォルダ一覧: 画像を読むグラフのサムネイル", () => {
  let browser: Browser;
  let server: EditorServer;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "fxgraph-gallery-"));
    const add = (name: string, image: string, bytes: Uint8Array, cell?: number, size = SIZE): void => {
      writeFileSync(join(dir, image), bytes);
      const pic = { type: "image.load", path: image, ...(cell === undefined ? {} : { cell }) };
      writeFileSync(
        join(dir, `${name}.fx.json`),
        JSON.stringify({ version: 1, canvas: { size: [size, size], frames: 1, fps: 12 }, nodes: { pic, out: { type: "output.spritesheet", in: "pic" } } }),
      );
    };
    add("a-still-webp", "still.webp", RED_WEBP);
    add("b-anim-webp", "anim.webp", encodeAnimatedWebp([RED_WEBP, BLUE_WEBP], SIZE, SIZE, [100, 100], true));
    add("c-anim-webp-second", "anim2.webp", encodeAnimatedWebp([RED_WEBP, BLUE_WEBP], SIZE, SIZE, [100, 100], true), 1);
    add("d-anim-gif", "anim.gif", encodeGif({ width: SIZE, height: SIZE, frames: [solid(RED), solid(BLUE)], delayCs: 10, repeat: true, background: null }));
    // 寸法は読めるが、ブラウザでは展開できない WebP。ほかのサムネイルの描画を止めない。
    const damaged = Buffer.from(RED_WEBP);
    damaged.fill(0xff, 25);
    add("e-damaged-webp", "damaged.webp", damaged);
    add("f-after-damaged", "last.webp", BLUE_WEBP);
    // 上限を超える画像。レンダラを作り直す途中で失敗する。次の、前と同じ大きさのファイルを、破棄したレンダラで描かない
    // （描くと、composite.layers のつないでいない入力が、透明ではなく黒になる）。
    const large = LIMIT * 2;
    const white = new Uint8Array(large * large * 4).fill(255);
    add("g-too-large", "large.gif", encodeGif({ width: large, height: large, frames: [white], delayCs: 10, repeat: true, background: null }), undefined, large);
    writeFileSync(
      join(dir, "h-after-too-large.fx.json"),
      JSON.stringify({
        version: 1,
        canvas: { size: [SIZE, SIZE], frames: 1, fps: 12 },
        nodes: { pic: { type: "image.load", path: "last.webp" }, layers: { type: "composite.layers", in1: "pic" }, out: { type: "output.spritesheet", in: "layers" } },
      }),
    );
    server = await startEditorServer({ file: join(dir, "a-still-webp.fx.json"), port: 0 });
    browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  });

  afterAll(async () => {
    await browser?.close();
    await server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("静止 WebP、アニメーションの WebP と GIF を、1 コマずつ正しく描く。閉じて開き直しても描く", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    // 画像の大きさの上限が小さい環境にする。
    await page.addInitScript((limit) => {
      const context = (globalThis as unknown as { WebGL2RenderingContext: { prototype: { MAX_TEXTURE_SIZE: number; getParameter(name: number): unknown } } }).WebGL2RenderingContext;
      const original = context.prototype.getParameter;
      context.prototype.getParameter = function (name) {
        return name === this.MAX_TEXTURE_SIZE ? limit : original.call(this, name);
      };
    }, LIMIT);
    await page.goto(server.url, { waitUntil: "domcontentloaded" });
    await page.locator('.fx-app[data-phase="ready"]').waitFor();

    // サムネイルを描いている途中で閉じても、エラーにならない。
    const gallery = page.locator('[data-testid="gallery-modal"]');
    await page.locator('[data-testid="open-gallery"]').click();
    await gallery.waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => gallery.count()).toBe(0);
    await page.locator('[data-testid="open-gallery"]').click();
    await gallery.waitFor();

    /** 左端、中央、右端の画素。 */
    const pixels = async (name: string): Promise<number[][]> => {
      const canvas = page.locator(`[data-testid="gallery-card-${name}.fx.json"] canvas`);
      await canvas.waitFor({ timeout: REFLECT_MS });
      return canvas.evaluate((element) => {
        const target = element as unknown as {
          width: number;
          height: number;
          getContext(id: "2d"): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } };
        };
        const context = target.getContext("2d");
        return [1, target.width / 2, target.width - 2].map((x) => [...context.getImageData(x, target.height / 2, 1, 1).data]);
      });
    };
    const near = (actual: number[][], color: readonly number[]): boolean => actual.every((pixel) => pixel.every((value, i) => Math.abs(value - color[i]!) <= 2));

    const expected: [string, number[]][] = [
      ["a-still-webp", RED],
      ["b-anim-webp", RED],
      ["c-anim-webp-second", BLUE],
      ["d-anim-gif", RED],
      ["f-after-damaged", BLUE],
      ["h-after-too-large", BLUE],
    ];
    const wrong: string[] = [];
    for (const [name, color] of expected) {
      const actual = await pixels(name);
      if (!near(actual, color)) wrong.push(`${name}: ${JSON.stringify(actual)}`);
    }
    // 上限を超える画像のファイルは、描けていないこと（描けていれば、次のファイルの確認に意味がない）。
    expect(await page.locator('[data-testid="gallery-card-g-too-large.fx.json"] canvas').count()).toBe(0);
    if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: `${process.env.EDITOR_SCREENSHOT}-gallery-images.png` });
    expect(wrong).toEqual([]);
    expect(failures).toEqual([]);
    await page.close();
  });
});
