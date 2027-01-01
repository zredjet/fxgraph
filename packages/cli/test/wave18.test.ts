// Wave 18 統合テスト:
// - compile-shader（Godot / GLSL / Unity トランスパイル & 状態ノード拒否）
// - --flow（オプティカルフロー自動書き出し＋補間シェーダ生成）
// - --runtime（TS / GDScript / C# ゼロ依存プレイヤー生成）
// - daemon start / status / stop（常駐ワーカー経由の決定的バイト一致レンダリング）
// - enum / gradient params の --set・fxgraph set
// - draft --from-ref（全プリセット照合・--preset・--fit）
// - image.load のアニメ GIF / APNG 直接読み込み

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { afterAll, describe, expect, it } from "vitest";
import type { JsonValue } from "@fxgraph/core";
import { decodeApng, isApngBytes } from "../src/apng-decode";
import { encodeApng } from "../src/apng";
import { CHROMIUM_ARGS, RenderSession } from "../src/browser";
import { decodePng } from "../src/png";
import { root, runCli, runCliWithEnv } from "./helpers";

const temp = mkdtempSync(join(tmpdir(), "fxgraph-wave18-"));
// デーモン単体テスト用の隔離ロックファイル（並列実行中の他テストや開発者の常駐デーモンへ干渉させない）。
const isolatedDaemonLock = join(temp, "wave18-daemon.json");
afterAll(() => {
  // テスト途中で失敗しても隔離デーモンが残らないように止める。
  runCliWithEnv({ FXGRAPH_DAEMON_LOCK: isolatedDaemonLock }, "daemon", "stop");
  rmSync(temp, { recursive: true, force: true });
});

describe("Wave 18: compile-shader（ステートレスグラフのネイティブシェーダ書き出し）", () => {
  it("Godot / GLSL / Unity の各ターゲットへ変換し、params を uniform 化する", () => {
    const outGd = join(temp, "shockwave.gdshader");
    const rGd = runCli("compile-shader", "examples/shockwave.fx.json", "--target", "godot", "--out", outGd);
    expect(rGd.status, rGd.stdout + rGd.stderr).toBe(0);
    const gdCode = readFileSync(outGd, "utf8");
    expect(gdCode).toContain("shader_type canvas_item;");
    expect(gdCode).toContain("uniform float u_param_power");

    const outGlsl = join(temp, "orb.frag");
    const rGlsl = runCli("compile-shader", "examples/orb.fx.json", "--target", "glsl", "--out", outGlsl);
    expect(rGlsl.status, rGlsl.stdout + rGlsl.stderr).toBe(0);
    const glslCode = readFileSync(outGlsl, "utf8");
    expect(glslCode).toContain("#version 300 es");
    expect(glslCode).toContain("void main()");

    const outUnity = join(temp, "orb.shader");
    const rUnity = runCli("compile-shader", "examples/orb.fx.json", "--target", "unity", "--out", outUnity);
    expect(rUnity.status, rUnity.stdout + rUnity.stderr).toBe(0);
    const unityCode = readFileSync(outUnity, "utf8");
    expect(unityCode).toContain('Shader "FxGraph/');
    expect(unityCode).toContain("HLSLPROGRAM");
  });

  it("状態を持つノード（sim.fluid / particle.simulate）を含むグラフは明確なエラーで拒否する", () => {
    const r = runCli("compile-shader", "examples/fluid-smoke.fx.json", "--target", "godot");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("E_SHADER_EXPORT");
  });
});

describe("Wave 18: --flow（モーションベクター）＆ --runtime（ゼロ依存ランタイムプレイヤー）", () => {
  it("render --export --format godot --flow --codegen gd --runtime でフローマップ・補間シェーダ・ランタイムを一括書き出しする", () => {
    const outDir = join(temp, "flow-godot-out");
    const exportDir = join(temp, "flow-godot");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, "project.godot"), "[application]\n");
    const r = runCli(
      "render",
      "examples/shockwave.fx.json",
      "--out",
      outDir,
      "--export",
      exportDir,
      "--format",
      "godot",
      "--flow",
      "--codegen",
      "gd",
      "--runtime",
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);

    const flowPngPath = join(exportDir, "shockwave-flow.png");
    expect(existsSync(flowPngPath)).toBe(true);
    const flowPng = decodePng(readFileSync(flowPngPath));
    expect(flowPng.width).toBeGreaterThan(0);

    const shaderPath = join(exportDir, "shockwave.flow.gdshader");
    expect(existsSync(shaderPath)).toBe(true);
    expect(readFileSync(shaderPath, "utf8")).toContain("flow_strength");

    const catalogPath = join(exportDir, "fxgraph_catalog.gd");
    expect(existsSync(catalogPath)).toBe(true);
    expect(readFileSync(catalogPath, "utf8")).toContain("flow_image");

    const playerPath = join(exportDir, "fxgraph_player.gd");
    expect(existsSync(playerPath)).toBe(true);
    expect(readFileSync(playerPath, "utf8")).toContain("class_name FxGraphPlayer");
  });

  it("render --export --format unity --flow --codegen cs --runtime と texturepacker --codegen ts --runtime が動作する", () => {
    const outUnity = join(temp, "flow-unity");
    const rU = runCli(
      "render",
      "examples/orb.fx.json",
      "--out",
      join(temp, "flow-unity-out"),
      "--export",
      outUnity,
      "--format",
      "unity",
      "--flow",
      "--codegen",
      "cs",
      "--runtime",
    );
    expect(rU.status, rU.stdout + rU.stderr).toBe(0);
    expect(existsSync(join(outUnity, "orb-flow.png"))).toBe(true);
    expect(existsSync(join(outUnity, "orb.flow.shader"))).toBe(true);
    expect(existsSync(join(outUnity, "FxGraphPlayer.cs"))).toBe(true);

    const outTs = join(temp, "flow-ts");
    const rT = runCli(
      "render",
      "examples/orb.fx.json",
      "--out",
      join(temp, "flow-ts-out"),
      "--export",
      outTs,
      "--format",
      "texturepacker",
      "--codegen",
      "ts",
      "--runtime",
    );
    expect(rT.status, rT.stdout + rT.stderr).toBe(0);
    expect(existsSync(join(outTs, "fxgraph-player.ts"))).toBe(true);
    const tsPlayer = readFileSync(join(outTs, "fxgraph-player.ts"), "utf8");
    expect(tsPlayer).toContain("export class FxGraphPlayer");
    expect(tsPlayer).toContain("sequence?: readonly string[]");
  });
});

describe("Wave 18: enum / gradient params の --set と fxgraph set", () => {
  it("render --set と fxgraph set で enum・gradient を上書きできる", () => {
    const copyPath = join(temp, "nested-copy.fx.json");
    writeFileSync(copyPath, readFileSync(join(root, "examples/nested-parts-params.fx.json"), "utf8"));

    const setEnum = runCli("set", copyPath, "blendMode=screen");
    expect(setEnum.status, setEnum.stdout + setEnum.stderr).toBe(0);
    const setGrad = runCli("set", copyPath, 'palette=[[0,"#00000000"],[0.5,"#ff4400"],[1,"#ffffff"]]');
    expect(setGrad.status, setGrad.stdout + setGrad.stderr).toBe(0);
    expect(runCli("validate", copyPath).status).toBe(0);

    const outDir = join(temp, "enum-override");
    const r = runCli("render", copyPath, "--out", outDir, "--set", "blendMode=normal");
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});

describe("入れ子の部品の無効化", () => {
  it("無効にした部品の絵が残らない。入力があれば、その絵をそのまま出す", () => {
    const write = (name: string, wrap: Record<string, JsonValue>, disc: Record<string, JsonValue>, last: string): string => {
      const file = join(temp, `${name}.fx.json`);
      writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          canvas: { size: [32, 32], frames: 2, loop: true },
          parts: {
            fade: { inputs: ["src"], nodes: { dim: { type: "color.opacity", in: "src", opacity: 0.5 } }, out: "dim" },
            wrap: { inputs: ["src"], nodes: { sub: { type: "part.fade", src: "src" } }, out: "sub" },
            disc: { nodes: { ball: { type: "shape.circle", radius: 0.4 } }, out: "ball" },
            frame: { nodes: { sub: { type: "part.disc" } }, out: "sub" },
          },
          nodes: {
            dot: { type: "shape.circle", radius: 0.2 },
            w: { type: "part.wrap", src: "dot", ...wrap },
            f: { type: "part.frame", ...disc },
            both: { type: "composite.layers", in1: "w", in2: "f" },
            out: { type: "output.spritesheet", in: last },
          },
        }),
      );
      return file;
    };
    const sheet = (file: string): Buffer => {
      const out = join(temp, `${basename(file, ".fx.json")}-out`);
      const result = runCli("render", file, "--out", out);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      return readFileSync(join(out, basename(file).replace(".fx.json", ".sheet.png")));
    };
    // 比べる相手は、dot だけを描いたもの。
    const plain = sheet(write("nested-plain", {}, {}, "dot"));
    expect(sheet(write("nested-on", {}, {}, "both")).equals(plain)).toBe(false);
    expect(sheet(write("nested-off", { disabled: true }, { disabled: true }, "both")).equals(plain)).toBe(true);
  });
});

describe("Wave 18: 常駐レンダリングワーカー（fxgraph daemon）", () => {
  it("daemon start → status → render（ステートレス・状態ノード・2層で非 daemon とバイト一致＆renders 増加）→ stop が動作する", () => {
    const daemonEnv = { FXGRAPH_DAEMON_LOCK: isolatedDaemonLock, FXGRAPH_NO_DAEMON: "0" };
    const directEnv = { FXGRAPH_DAEMON_LOCK: isolatedDaemonLock, FXGRAPH_NO_DAEMON: "1" };

    // 隔離された daemon を起動してステータス確認
    const rStart = runCliWithEnv(daemonEnv, "daemon", "start", "--idle", "60", "--browsers", "1");
    expect(rStart.status, rStart.stdout + rStart.stderr).toBe(0);
    const before = JSON.parse(runCliWithEnv(daemonEnv, "daemon", "status", "--json").stdout) as {
      running: boolean;
      fresh: boolean;
      pid: number;
      renders: number;
      browsers: number;
      browserCap: number;
    };
    expect(before.running).toBe(true);
    expect(before.fresh).toBe(true);
    expect(before.browsers).toBe(1);
    expect(before.browserCap).toBe(1);

    // 異なる --browsers 指定で再 start した場合は稼働中通知に上限差分が出る。
    const rRestartWarn = runCliWithEnv(daemonEnv, "daemon", "start", "--browsers", "2", "--json");
    expect(rRestartWarn.status).toBe(0);
    expect(JSON.parse(rRestartWarn.stdout)).toMatchObject({ started: false, alreadyRunning: true, browserCap: 1, requestedBrowsers: 2 });

    // ステートレス（orb）・状態ノード（trail）・2 層（wrap-aura）で非 daemon と daemon のバイト完全一致を確認。
    let prevRenders = before.renders;
    for (const [name, sheets] of [
      ["orb", ["orb.sheet.png"]],
      ["trail", ["trail.sheet.png"]],
      ["wrap-aura", ["wrap-aura-front.sheet.png", "wrap-aura-back.sheet.png"]],
    ] as const) {
      const outDirect = join(temp, `daemon-direct-${name}`);
      const outDaemon = join(temp, `daemon-worker-${name}`);
      const rDirect = runCliWithEnv(directEnv, "render", `examples/${name}.fx.json`, "--out", outDirect);
      expect(rDirect.status, rDirect.stdout + rDirect.stderr).toBe(0);
      const rDaemon = runCliWithEnv(daemonEnv, "render", `examples/${name}.fx.json`, "--out", outDaemon);
      expect(rDaemon.status, rDaemon.stdout + rDaemon.stderr).toBe(0);
      for (const sheet of sheets) {
        expect(readFileSync(join(outDaemon, sheet)).equals(readFileSync(join(outDirect, sheet))), `${name}/${sheet}`).toBe(true);
      }
      // 実際にデーモン側で描画されたことを renders カウンタ増分で裏付ける（ローカルフォールバックによる偽陽性を防ぐ）。
      const after = JSON.parse(runCliWithEnv(daemonEnv, "daemon", "status", "--json").stdout) as { fresh: boolean; pid: number; renders: number };
      expect(after.fresh).toBe(true);
      expect(after.pid).toBe(before.pid);
      expect(after.renders).toBeGreaterThan(prevRenders);
      prevRenders = after.renders;
    }

    const rStop = runCliWithEnv(daemonEnv, "daemon", "stop");
    expect(rStop.status).toBe(0);
    const rStatusAfter = runCliWithEnv(daemonEnv, "daemon", "status", "--json");
    expect((JSON.parse(rStatusAfter.stdout) as { running: boolean }).running).toBe(false);
  });

  it("デーモンはワーカー隔離・期限切れ ID 拒否・不明ルート 404・同時返却のアイドル上限（<=2）・親 stdin EOF 自動停止を守る", async () => {
    const cliPath = fileURLToPath(new URL("../dist/fxgraph.js", import.meta.url));
    const lockPath = join(temp, "daemon-hardening.json");
    const child = spawn(process.execPath, [cliPath, "daemon", "start", "--foreground", "--exit-on-stdin-eof", "--idle", "60", "--browsers", "1"], {
      cwd: root,
      stdio: ["pipe", "ignore", "pipe"],
      env: { ...process.env, FXGRAPH_DAEMON_LOCK: lockPath },
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    try {
      const deadline = Date.now() + 15_000;
      let lock: { pid: number; port: number; token: string } | null = null;
      while (Date.now() < deadline) {
        if (existsSync(lockPath)) {
          try {
            const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as { pid: number; port: number; token: string };
            const h = await fetch(`http://127.0.0.1:${parsed.port}/health`, { headers: { "x-fxgraph-token": parsed.token } });
            if (h.ok) {
              lock = parsed;
              break;
            }
          } catch {
            // wait
          }
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(lock).not.toBeNull();
      const post = (path: string, body: Record<string, unknown>) =>
        fetch(`http://127.0.0.1:${lock!.port}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-fxgraph-token": lock!.token },
          body: JSON.stringify(body),
        });
      const health = async () =>
        (await (await fetch(`http://127.0.0.1:${lock!.port}/health`, { headers: { "x-fxgraph-token": lock!.token } })).json()) as {
          ok: boolean;
          workers: number;
          browsers: number;
          pooledPages: number;
        };

      // 1. Worker A で shockwave を描画して返却後、プールを再利用した Worker B が open() 前に描画しても前グラフが漏れない。
      const shock = JSON.parse(readFileSync(join(root, "examples/shockwave.fx.json"), "utf8")) as JsonValue;
      const w1 = ((await (await post("/worker/new", {})).json()) as { workerId: string }).workerId;
      expect(((await (await post("/worker/open", { workerId: w1, graph: shock })).json()) as { result: { ok: boolean } }).result.ok).toBe(true);
      expect(((await (await post("/worker/frame", { workerId: w1, frame: 3 })).json()) as { result: { ok: boolean } }).result.ok).toBe(true);
      expect((await post("/worker/close", { workerId: w1 })).status).toBe(200);

      const w2 = ((await (await post("/worker/new", {})).json()) as { workerId: string }).workerId;
      for (const [ep, payload] of [
        ["/worker/frame", { workerId: w2, frame: 3 }],
        ["/worker/layers", { workerId: w2, frame: 3 }],
        ["/worker/all", { workerId: w2 }],
        ["/worker/node", { workerId: w2, frame: 3, nodeId: "ring" }],
      ] as const) {
        const res = (await (await post(ep, payload)).json()) as { result: { ok: boolean; code?: string } };
        expect(res.result.ok, ep).toBe(false);
        expect(res.result.code, ep).toBe("E_RENDER");
      }
      expect((await post("/worker/close", { workerId: w2 })).status).toBe(200);

      // 2. 終了済み workerId への要求は 410 で拒否され、新ワーカーをリークしない。不明ルートも 404 でワーカーを増やさない。
      expect((await post("/worker/all", { workerId: w1 })).status).toBe(410);
      expect((await post("/worker/frame", { workerId: w1, frame: 0 })).status).toBe(410);
      expect((await post("/worker/nope", { workerId: w1 })).status).toBe(404);
      expect((await health()).workers).toBe(0);

      // 3. 5 ワーカーを同時返却しても idlePages 上限（2）を超えない。
      const ids = await Promise.all(Array.from({ length: 5 }, async () => ((await (await post("/worker/new", {})).json()) as { workerId: string }).workerId));
      await Promise.all(ids.map((id) => post("/worker/close", { workerId: id })));
      const hPool = await health();
      expect(hPool.workers).toBe(0);
      expect(hPool.pooledPages).toBeLessThanOrEqual(2);

      // 4. 親プロセスの stdin EOF で自動停止しロックファイルも片付く。
      child.stdin?.end();
      const code = await Promise.race([exited, new Promise<string>((r) => setTimeout(() => r("timeout"), 8000))]);
      expect(code).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      rmSync(lockPath, { force: true });
    }
  });

  it("WebGL2 コンテキストロスト検知・リサイズ失敗のトランザクション復旧・大容量分割バッチ転送が正しく動作する", async () => {
    const rendererBundle = readFileSync(fileURLToPath(new URL("../dist/renderer.js", import.meta.url)), "utf8");
    const makeCircle = (size: number): JsonValue => ({
      version: 1,
      canvas: { size: [size, size], frames: 2 },
      nodes: {
        c: { type: "shape.circle", radius: 0.35, softness: 0 },
        out: { type: "output.spritesheet", in: "c" },
      },
    });
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      // 1. コンテキストロスト後に warm レンダラが透明フレームを ok: true で返さず E_WEBGL を返す。
      const p1 = await browser.newPage();
      await p1.addScriptTag({
        content: `
          const origGetContext = HTMLCanvasElement.prototype.getContext;
          globalThis.__glList = [];
          HTMLCanvasElement.prototype.getContext = function(...args) {
            const ctx = origGetContext.apply(this, args);
            if (args[0] === "webgl2" && ctx) globalThis.__glList.push(ctx);
            return ctx;
          };
        `,
      });
      await p1.addScriptTag({ content: rendererBundle });
      const lostResult = await p1.evaluate((jsonText: string) => {
        const g = JSON.parse(jsonText) as JsonValue;
        const api = globalThis.__fxgraph;
        const o1 = api.open(g);
        if (o1 instanceof Promise || !o1.ok) return { step: "open1", ok: false };
        const f1 = api.renderFrame(0);
        if (!f1.ok) return { step: "frame1", ok: false };
        api.reset();
        const o2 = api.open(g);
        if (o2 instanceof Promise || !o2.ok) return { step: "open2", ok: false };
        const gl = (globalThis as unknown as { __glList: { getExtension(name: string): { loseContext(): void } | null }[] }).__glList.at(-1)!;
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        const afterLost = api.renderFrame(0);
        return { step: "afterLost", ok: afterLost.ok, code: afterLost.ok ? undefined : afterLost.code };
      }, JSON.stringify(makeCircle(32)));
      expect(lostResult).toEqual({ step: "afterLost", ok: false, code: "E_WEBGL" });
      await p1.close();

      // 2. 16x16 → 32x32 リサイズで FBO 構築失敗しても破壊されず、後続の 32x32 再オープンで正常画素を返す。
      const p2 = await browser.newPage();
      await p2.addScriptTag({
        content: `
          globalThis.__failNextFbo = false;
          const origCheck = WebGL2RenderingContext.prototype.checkFramebufferStatus;
          WebGL2RenderingContext.prototype.checkFramebufferStatus = function(target) {
            if (globalThis.__failNextFbo) {
              globalThis.__failNextFbo = false;
              return this.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
            }
            return origCheck.call(this, target);
          };
        `,
      });
      await p2.addScriptTag({ content: rendererBundle });
      const resizeResult = await p2.evaluate(
        ([g16Text, g32Text]: readonly [string, string]) => {
          const g16 = JSON.parse(g16Text) as JsonValue;
          const g32 = JSON.parse(g32Text) as JsonValue;
          const api = globalThis.__fxgraph;
          api.open(g16);
          api.renderFrame(0);
          (globalThis as unknown as { __failNextFbo: boolean }).__failNextFbo = true;
          const failedResize = api.open(g32);
          api.reset();
          const recoveredOpen = api.open(g32);
          const recoveredFrame = api.renderFrame(0);
          return {
            failedOk: failedResize instanceof Promise ? true : failedResize.ok,
            failedCode: failedResize instanceof Promise || failedResize.ok ? undefined : failedResize.code,
            recoveredOk: recoveredOpen instanceof Promise ? false : recoveredOpen.ok,
            frameOk: recoveredFrame.ok,
            frameB64: recoveredFrame.ok ? recoveredFrame.value : "",
          };
        },
        [JSON.stringify(makeCircle(16)), JSON.stringify(makeCircle(32))] as const,
      );
      expect(resizeResult.failedOk).toBe(false);
      expect(resizeResult.failedCode).toBe("E_WEBGL");
      expect(resizeResult.recoveredOk).toBe(true);
      expect(resizeResult.frameOk).toBe(true);

      const pRef = await browser.newPage();
      await pRef.addScriptTag({ content: rendererBundle });
      const refB64 = await pRef.evaluate((g32Text: string) => {
        const g32 = JSON.parse(g32Text) as JsonValue;
        globalThis.__fxgraph.open(g32);
        const f = globalThis.__fxgraph.renderFrame(0);
        return f.ok ? f.value : "";
      }, JSON.stringify(makeCircle(32)));
      expect(resizeResult.frameB64).toBe(refB64);
      expect(Buffer.from(resizeResult.frameB64, "base64").some((b) => b > 0)).toBe(true);
      await p2.close();
      await pRef.close();
    } finally {
      await browser.close();
    }

    // 3. 分割バッチ転送（maxBatchBytes=128KiB で 1 フレームずつ分割）と単一転送が状態付き 2 層グラフでバイト一致する。
    const session = await RenderSession.launch();
    try {
      const wrapAura = JSON.parse(readFileSync(join(root, "examples/wrap-aura.fx.json"), "utf8")) as JsonValue;
      await session.open(wrapAura);
      const single = await session.renderAllLayers();
      await session.open(wrapAura);
      const chunked = await session.renderAllLayers({ layers: ["front", "back"], maxBatchBytes: 128 * 1024 });
      expect(chunked.front).toHaveLength(single.front.length);
      expect(chunked.back).not.toBeNull();
      expect(chunked.back).toHaveLength(single.back!.length);
      expect(chunked.normal).toBeNull();
      expect(chunked.flow).toBeNull();
      expect(chunked.emissive).toBeNull();
      for (let i = 0; i < single.front.length; i++) {
        expect(Buffer.from(chunked.front[i]!).equals(Buffer.from(single.front[i]!)), `front ${i}`).toBe(true);
        expect(Buffer.from(chunked.back![i]!).equals(Buffer.from(single.back![i]!)), `back ${i}`).toBe(true);
      }
    } finally {
      await session.close();
    }
  });
});

describe("Wave 18: APNG デコーダと image.load でのアニメ APNG 読み込み", () => {
  it("encodeApng で生成した複数フレーム APNG を decodeApng と image.load で正しく展開して描画できる", () => {
    const w = 16;
    const h = 16;
    const makeFrame = (r: number, g: number, b: number): Uint8Array => {
      const buf = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        buf[i * 4] = r;
        buf[i * 4 + 1] = g;
        buf[i * 4 + 2] = b;
        buf[i * 4 + 3] = 255;
      }
      return buf;
    };
    const apngBytes = encodeApng({
      width: w,
      height: h,
      frames: [makeFrame(255, 40, 40), makeFrame(40, 255, 40), makeFrame(40, 80, 255)],
      fps: 12,
      repeat: true,
    });
    expect(isApngBytes(apngBytes)).toBe(true);
    const decoded = decodeApng(apngBytes);
    expect(decoded.frames).toHaveLength(3);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);

    const apngDir = join(temp, "apng-test");
    const graphPath = join(apngDir, "test.fx.json");
    const outDir = join(temp, "apng-out");
    writeFileSync(join(temp, "anim.png"), apngBytes);
    const graph = {
      version: 1,
      canvas: { size: [16, 16], frames: 3, fps: 12, loop: true },
      nodes: {
        src: { type: "image.load", path: "../anim.png", filter: "nearest" },
        out: { type: "output.spritesheet", in: "src" },
      },
    };
    // 相対パス ../ は禁止なので同じフォルダに配置
    const sameDir = mkdtempSync(join(tmpdir(), "fxgraph-apng-"));
    try {
      writeFileSync(join(sameDir, "anim.png"), apngBytes);
      graph.nodes.src.path = "anim.png";
      writeFileSync(join(sameDir, "apng-load.fx.json"), JSON.stringify(graph, null, 2));
      const r = runCli("render", join(sameDir, "apng-load.fx.json"), "--out", outDir);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const sheet = decodePng(readFileSync(join(outDir, "apng-load.sheet.png")));
      // コマ 0 は赤、コマ 1 は緑になっていることを確認
      const px0 = (4 * sheet.width + 4) * 4;
      const px1 = (4 * sheet.width + (16 + 4)) * 4;
      expect(sheet.data[px0]!).toBeGreaterThan(200);
      expect(sheet.data[px0 + 1]!).toBeLessThan(80);
      expect(sheet.data[px1 + 1]!).toBeGreaterThan(200);
      expect(sheet.data[px1]!).toBeLessThan(80);
    } finally {
      void graphPath;
      rmSync(sameDir, { recursive: true, force: true });
    }
  });
});

describe("Wave 18: draft --from-ref の全プリセット照合と --fit 最適化", () => {
  it("参照 GIF から全プリセット照合と --fit によるパラメータフィッティングが動作する", () => {
    const outGraph = join(temp, "fitted.fx.json");
    const r2 = runCli(
      "draft",
      outGraph,
      "--from-ref",
      "examples/assets/spinner.gif",
      "--preset",
      "burst-ice",
      "--fit",
      "--fit-count",
      "3",
      "--json",
    );
    expect(r2.status, r2.stdout + r2.stderr).toBe(0);
    expect(existsSync(outGraph)).toBe(true);
    const parsed = JSON.parse(r2.stdout) as {
      preset: string;
      topPresetCandidates?: { name: string; score: number }[];
      fit?: { evaluated: number; bestFitScore: number };
    };
    expect(parsed.preset).toBe("burst-ice");
    expect(parsed.topPresetCandidates && parsed.topPresetCandidates.length).toBeGreaterThan(0);
    expect(parsed.fit?.evaluated).toBeGreaterThanOrEqual(4);
    expect(runCli("validate", outGraph).status).toBe(0);
  });
});

describe("Wave 18: 静的 Web プレイグラウンド（build:playground）", () => {
  it("out/playground/index.html は外部 URL を一切含まない", () => {
    const htmlPath = join(root, "out/playground/index.html");
    if (!existsSync(htmlPath)) return;
    const html = readFileSync(htmlPath, "utf8");
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toContain("./playground.js");
    expect(html).toContain("./playground-data.js");
  });
});
