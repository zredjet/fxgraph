// 描画キャッシュのキー（`fxgraph build`）のテスト。参照画像を差し替えたら、古い描画結果を使わないことを確認する。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { EncodedImage, EncodedWebpFrame, JsonValue } from "@fxgraph/core";
import { computeRenderCacheKey } from "../src/cache";
import { ImageStore } from "../src/images";
import { decodePng } from "../src/png";
import { BLUE_WEBP, RED_WEBP, runCliAsync } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-cache-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const graph: JsonValue = {
  version: 1,
  canvas: { size: [16, 16], frames: 1, fps: 12 },
  nodes: {
    pic: { type: "image.load", path: "pic.webp" },
    out: { type: "output.spritesheet", in: "pic" },
  },
};

const keyOf = (image: EncodedImage): string => computeRenderCacheKey(graph, { "pic.webp": image });

describe("描画キャッシュのキー", () => {
  it("同じ寸法の別の WebP に差し替えるとキーが変わり、元に戻すと同じキーに戻る", () => {
    const work = join(temp, "store");
    mkdirSync(work, { recursive: true });
    const keyFor = (webp: Uint8Array): string => {
      writeFileSync(join(work, "pic.webp"), webp);
      const store = new ImageStore(join(work, "pic.fx.json"));
      expect(store.info("pic.webp")).toEqual({ width: 16, height: 16 });
      return computeRenderCacheKey(graph, store.encoded());
    };
    const red = keyFor(RED_WEBP);
    expect(keyFor(BLUE_WEBP)).not.toBe(red);
    expect(keyFor(RED_WEBP)).toBe(red);
  });

  it("寸法と画素が同じでも、フレーム数が違えばキーが変わる", () => {
    const image: EncodedImage = { width: 64, height: 1, data: Buffer.alloc(64 * 4, 255).toString("base64") };
    const still = keyOf(image);
    const two = keyOf({ ...image, frames: 2 });
    const four = keyOf({ ...image, frames: 4 });
    expect(new Set([still, two, four]).size).toBe(3);
    expect(keyOf({ ...image, frames: 2 })).toBe(two);
  });

  it("webpFrames のどの項目が変わってもキーが変わり、フレームの区切りもあいまいにならない", () => {
    const frame: EncodedWebpFrame = { x: 0, y: 0, width: 16, height: 16, blend: true, dispose: false, data: "AAAA" };
    const withFrames = (...webpFrames: EncodedWebpFrame[]): string => keyOf({ width: 32, height: 16, frames: 2, data: "", webpFrames });
    const changes: Partial<EncodedWebpFrame>[] = [{ x: 2 }, { y: 2 }, { width: 8 }, { height: 8 }, { blend: false }, { dispose: true }, { data: "BBBB" }];
    const keys = [
      withFrames(frame, frame),
      ...changes.map((change) => withFrames(frame, { ...frame, ...change })),
      withFrames({ ...frame, data: "BBBB" }, frame),
      // つなげると同じ文字列になる組。
      withFrames({ ...frame, data: "AAAABBBB" }, { ...frame, data: "CCCC" }),
      withFrames({ ...frame, data: "AAAA" }, { ...frame, data: "BBBBCCCC" }),
      withFrames({ ...frame, x: 1, y: 12 }, frame),
      withFrames({ ...frame, x: 11, y: 2 }, frame),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(withFrames(frame, frame)).toBe(keys[0]);
  });
});

describe("fxgraph build の描画キャッシュ", () => {
  it("WebP を同じ寸法の別の絵に差し替えると描き直し、同じ画像ならキャッシュを使う", async () => {
    const work = join(temp, "build");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "pic.fx.json"), JSON.stringify(graph));
    const config = join(work, "fxgraph.config.json");
    writeFileSync(
      config,
      JSON.stringify({ version: 1, cacheDir: "cache", targets: [{ name: "sheet", kind: "export", inputs: ["pic.fx.json"], out: "dist", format: "sheet" }] }),
    );
    const build = async (): Promise<{ stdout: string; center: number[] }> => {
      const result = await runCliAsync("build", config);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      const png = decodePng(readFileSync(join(work, "dist/pic.sheet.png")));
      const offset = (8 * png.width + 8) * 4;
      return { stdout: result.stdout, center: [...png.data.subarray(offset, offset + 4)] };
    };

    writeFileSync(join(work, "pic.webp"), RED_WEBP);
    const first = await build();
    expect(first.stdout).toContain("キャッシュヒット 0 件 / 再描画 1 件");
    expect(first.center).toEqual([255, 32, 16, 255]);

    const same = await build();
    expect(same.stdout).toContain("キャッシュヒット 1 件 / 再描画 0 件");
    expect(same.center).toEqual(first.center);

    writeFileSync(join(work, "pic.webp"), BLUE_WEBP);
    const swapped = await build();
    expect(swapped.stdout).toContain("キャッシュヒット 0 件 / 再描画 1 件");
    expect(swapped.center).toEqual([16, 64, 255, 255]);
  });
});
