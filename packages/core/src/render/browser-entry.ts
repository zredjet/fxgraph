// ブラウザ用バンドルの入口。CLI がヘッドレス Chromium の空のページに読み込む（SPEC 10.2）。

import type { BrowserApi, BrowserResult, EncodedImage, ShaderVerifyRequest, ShaderVerifyResponse } from "../browser-api";
import { compileGraph } from "../graph/compile";
import { registry } from "../nodes/registry";
import { RenderError, Renderer, type SourceImage } from "./renderer";

let renderer: Renderer | null = null;
let currentMeta: { width: number; height: number; frames: number; hasBack: boolean; hasNormal: boolean; hasFlow: boolean; hasEmissive: boolean } | null = null;
/** 非同期 open（WebP デコード等）の完了前に reset/別 open が走った場合に古い完了結果を破棄するための世代番号。 */
let openGen = 0;

function guard<T>(run: () => T): BrowserResult<T> {
  try {
    return { ok: true, value: run() };
  } catch (error) {
    if (error instanceof RenderError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: "E_RENDER", message: error instanceof Error ? error.message : String(error) };
  }
}

async function guardAsync<T>(run: () => Promise<T>): Promise<BrowserResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof RenderError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: "E_RENDER", message: error instanceof Error ? error.message : String(error) };
  }
}

async function decodeEncodedImage(image: EncodedImage): Promise<SourceImage> {
  if (!image.webpFrames || image.webpFrames.length === 0) {
    return {
      width: image.width,
      height: image.height,
      data: fromBase64(image.data),
      ...(image.frames !== undefined && image.frames > 1 ? { frames: image.frames } : {}),
    };
  }
  const frameCount = image.frames ?? image.webpFrames.length;
  const frameW = Math.max(1, Math.round(image.width / frameCount));
  const frameH = image.height;
  const work = document.createElement("canvas");
  work.width = frameW;
  work.height = frameH;
  const wctx = work.getContext("2d", { willReadFrequently: true });
  if (!wctx) throw new RenderError("E_RENDER", "WebP デコード用の 2D コンテキストを作れませんでした。");

  const strip = new Uint8Array(image.width * image.height * 4);
  for (let i = 0; i < image.webpFrames.length; i++) {
    const f = image.webpFrames[i]!;
    const bytes = fromBase64(f.data);
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const bmp = await createImageBitmap(new Blob([copy], { type: "image/webp" }));
    if (!f.blend) wctx.clearRect(f.x, f.y, f.width, f.height);
    wctx.drawImage(bmp, f.x, f.y, f.width, f.height);
    bmp.close();
    const imgData = wctx.getImageData(0, 0, frameW, frameH).data;
    for (let y = 0; y < frameH; y++) {
      const srcOff = y * frameW * 4;
      const dstOff = (y * image.width + i * frameW) * 4;
      strip.set(imgData.subarray(srcOff, srcOff + frameW * 4), dstOff);
    }
    if (f.dispose) wctx.clearRect(f.x, f.y, f.width, f.height);
  }
  return {
    width: image.width,
    height: image.height,
    data: strip,
    ...(frameCount > 1 ? { frames: frameCount } : {}),
  };
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 同じ大きさの絵の列を、1 つのバイト列につなげる。 */
function joined(images: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(images.reduce((sum, image) => sum + image.length, 0));
  let offset = 0;
  for (const image of images) {
    all.set(image, offset);
    offset += image.length;
  }
  return all;
}

function validateShaderVerifyRequest(req: ShaderVerifyRequest): void {
  if (!req || typeof req !== "object") throw new RenderError("E_RENDER", "シェーダ検証リクエストが不正です。");
  if (req.target !== "glsl" && req.target !== "pixi" && req.target !== "wgsl") {
    throw new RenderError("E_RENDER", `未対応のシェーダ検証ターゲットです: ${String(req.target)}`);
  }
  if (typeof req.code !== "string" || req.code.length === 0 || req.code.length > 2 * 1024 * 1024) {
    throw new RenderError("E_RENDER", "シェーダコードが空またはサイズ上限を超えています。");
  }
  if (!Number.isInteger(req.width) || !Number.isInteger(req.height) || req.width < 1 || req.height < 1 || req.width > 4096 || req.height > 4096) {
    throw new RenderError("E_RENDER", `シェーダ検証のキャンバス寸法が範囲外です（${req.width}x${req.height}）。`);
  }
  if (!Number.isInteger(req.frames) || req.frames < 1 || req.frames > 4096) {
    throw new RenderError("E_RENDER", `シェーダ検証のフレーム数が範囲外です（${req.frames}）。`);
  }
  if (!Number.isFinite(req.fps) || req.fps <= 0 || req.fps > 1000) {
    throw new RenderError("E_RENDER", `シェーダ検証の FPS が範囲外です（${req.fps}）。`);
  }
  if (!Array.isArray(req.sampleFrames) || req.sampleFrames.length === 0 || req.sampleFrames.length > 64) {
    throw new RenderError("E_RENDER", "シェーダ検証のサンプルフレーム配列が不正です（1〜64 フレーム）。");
  }
  for (const f of req.sampleFrames) {
    if (!Number.isInteger(f) || f < 0 || f >= req.frames) {
      throw new RenderError("E_RENDER", `サンプルフレーム ${String(f)} が範囲外です（0..${req.frames - 1}）。`);
    }
  }
  if (!Array.isArray(req.uniforms) || req.uniforms.length > 256) {
    throw new RenderError("E_RENDER", "シェーダ検証の uniform 配列が不正です。");
  }
  if (req.textures && Object.keys(req.textures).length > 12) {
    throw new RenderError("E_RENDER", "シェーダ検証の外部テクスチャ数が上限（12）を超えています。");
  }
}

async function runShaderVerification(req: ShaderVerifyRequest): Promise<ShaderVerifyResponse> {
  validateShaderVerifyRequest(req);
  if (req.target === "wgsl") {
    const nav = typeof navigator !== "undefined" ? (navigator as unknown as { gpu?: { requestAdapter(): Promise<{ requestDevice(): Promise<{ createShaderModule(d: { code: string }): { getCompilationInfo(): Promise<{ messages: readonly { type: string; lineNum: number; message: string }[] }> }; destroy(): void } | null> } | null> } }) : null;
    if (!nav?.gpu) {
      return { compiled: false, compileLog: "WebGPU (navigator.gpu) が利用できない環境です。", gpuChecked: false };
    }
    const adapter = await nav.gpu.requestAdapter();
    const device = adapter ? await adapter.requestDevice() : null;
    if (!device) {
      return { compiled: false, compileLog: "WebGPU アダプタまたはデバイスを取得できませんでした。", gpuChecked: false };
    }
    try {
      const mod = device.createShaderModule({ code: req.code });
      const info = await mod.getCompilationInfo();
      const errors = info.messages
        .filter((m) => m.type === "error")
        .map((m) => `line ${m.lineNum}: ${m.message}`);
      return {
        compiled: errors.length === 0,
        compileLog: errors.join("\n"),
        gpuChecked: true,
      };
    } catch (error) {
      return {
        compiled: false,
        compileLog: `WebGPU 検証中に例外が発生しました: ${error instanceof Error ? error.message : String(error)}`,
        gpuChecked: true,
      };
    } finally {
      device.destroy();
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = req.width;
  canvas.height = req.height;
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: false, antialias: false });
  if (!gl) throw new RenderError("E_RENDER", "シェーダ検証用の WebGL2 コンテキストを作れませんでした。");
  const canFloat = Boolean(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));

  const resources: {
    programs: WebGLProgram[];
    shaders: WebGLShader[];
    textures: WebGLTexture[];
    fbos: WebGLFramebuffer[];
  } = { programs: [], shaders: [], textures: [], fbos: [] };

  const compileStage = (type: number, source: string): { shader: WebGLShader | null; log: string } => {
    const sh = gl.createShader(type);
    if (!sh) return { shader: null, log: "createShader failed" };
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) ?? "unknown compile error";
      gl.deleteShader(sh);
      return { shader: null, log };
    }
    resources.shaders.push(sh);
    return { shader: sh, log: "" };
  };

  try {
    const varying = req.target === "pixi" ? "vTextureCoord" : "v_uv";
    const pixiInW = req.target === "pixi" && req.pixiInputSize ? Math.max(req.width, Math.trunc(req.pixiInputSize[0])) : req.width;
    const pixiInH = req.target === "pixi" && req.pixiInputSize ? Math.max(req.height, Math.trunc(req.pixiInputSize[1])) : req.height;
    const pixiUvScaleX = req.width / Math.max(1, pixiInW);
    const pixiUvScaleY = req.height / Math.max(1, pixiInH);
    const vsSrc = `#version 300 es
out vec2 ${varying};
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  ${varying} = ${req.target === "pixi" ? `p * vec2(${pixiUvScaleX.toFixed(8)}, ${pixiUvScaleY.toFixed(8)})` : "p"};
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
    const vs = compileStage(gl.VERTEX_SHADER, vsSrc);
    if (!vs.shader) return { compiled: false, compileLog: `VS: ${vs.log}`, gpuChecked: true };
    const fs = compileStage(gl.FRAGMENT_SHADER, req.code);
    if (!fs.shader) return { compiled: false, compileLog: `FS: ${fs.log}`, gpuChecked: true };

    const prog = gl.createProgram();
    if (!prog) return { compiled: false, compileLog: "createProgram failed", gpuChecked: true };
    gl.attachShader(prog, vs.shader);
    gl.attachShader(prog, fs.shader);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) ?? "link failed";
      gl.deleteProgram(prog);
      return { compiled: false, compileLog: `LINK: ${log}`, gpuChecked: true };
    }
    resources.programs.push(prog);

    const makeFbo = (isFloat: boolean): { tex: WebGLTexture; fbo: WebGLFramebuffer } => {
      const tex = gl.createTexture();
      const fbo = gl.createFramebuffer();
      if (!tex || !fbo) {
        if (tex) gl.deleteTexture(tex);
        if (fbo) gl.deleteFramebuffer(fbo);
        throw new RenderError("E_RENDER", "シェーダ検証用フレームバッファを確保できませんでした。");
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (isFloat) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, req.width, req.height, 0, gl.RGBA, gl.HALF_FLOAT, null);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, req.width, req.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      resources.textures.push(tex);
      resources.fbos.push(fbo);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new RenderError("E_RENDER", `シェーダ検証用フレームバッファ（${req.width}x${req.height}）が不完全です。`);
      }
      return { tex, fbo };
    };

    const outTarget = makeFbo(false);
    let pixiFloatTarget: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null = null;
    let unpremulProg: WebGLProgram | null = null;
    if (req.target === "pixi") {
      pixiFloatTarget = makeFbo(canFloat);
      const uVs = compileStage(gl.VERTEX_SHADER, `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`);
      const uFs = compileStage(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float;
uniform sampler2D u_src;
out vec4 outCol;
void main() {
  vec4 c = clamp(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0), 0.0, 1.0);
  if (c.a < 0.5 / 255.0) outCol = vec4(0.0);
  else outCol = vec4(min(c.rgb / c.a, vec3(1.0)), c.a);
}`);
      if (!uVs.shader || !uFs.shader) {
        return { compiled: false, compileLog: `UNPREMUL: ${uVs.log || uFs.log}`, gpuChecked: true };
      }
      const up = gl.createProgram();
      if (!up) return { compiled: false, compileLog: "UNPREMUL: createProgram failed", gpuChecked: true };
      gl.attachShader(up, uVs.shader);
      gl.attachShader(up, uFs.shader);
      gl.linkProgram(up);
      if (!gl.getProgramParameter(up, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(up) ?? "link failed";
        gl.deleteProgram(up);
        return { compiled: false, compileLog: `UNPREMUL LINK: ${log}`, gpuChecked: true };
      }
      resources.programs.push(up);
      unpremulProg = up;
    }

    // 外部テクスチャ（image.load / uTexture）のバインド（本番レンダラと同じ float プリマルチプライ + RGBA16F でアップロード）
    let nextUnit = 0;
    gl.useProgram(prog);
    if (req.target === "pixi") {
      const dummy = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + nextUnit);
      gl.bindTexture(gl.TEXTURE_2D, dummy);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      resources.textures.push(dummy);
      const loc = gl.getUniformLocation(prog, "uTexture");
      if (loc) gl.uniform1i(loc, nextUnit);
      nextUnit++;
    }
    const maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    for (const [texName, img] of Object.entries(req.textures ?? {})) {
      const decoded = await decodeEncodedImage(img);
      if (decoded.width > maxTexSize || decoded.height > maxTexSize) {
        throw new RenderError("E_RENDER", `外部テクスチャ "${texName}" の寸法が上限（${maxTexSize}px）を超えています。`);
      }
      const tex = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + nextUnit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const premul = new Float32Array(decoded.width * decoded.height * 4);
      for (let p = 0; p < premul.length; p += 4) {
        const a = decoded.data[p + 3]! / 255;
        premul[p] = (decoded.data[p]! / 255) * a;
        premul[p + 1] = (decoded.data[p + 1]! / 255) * a;
        premul[p + 2] = (decoded.data[p + 2]! / 255) * a;
        premul[p + 3] = a;
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, decoded.width, decoded.height, 0, gl.RGBA, gl.FLOAT, premul);
      resources.textures.push(tex);
      const loc = gl.getUniformLocation(prog, texName);
      if (loc) gl.uniform1i(loc, nextUnit);
      nextUnit++;
    }

    const setLoc = (name: string) => gl.getUniformLocation(prog, name);
    const locSize = setLoc("u_size");
    if (locSize) gl.uniform2f(locSize, req.width, req.height);
    const locFps = setLoc("u_fps");
    if (locFps) gl.uniform1f(locFps, req.fps);
    const locFrames = setLoc("u_frames");
    if (locFrames) gl.uniform1i(locFrames, req.frames);
    const locLoop = setLoc("u_loop");
    if (locLoop) gl.uniform1i(locLoop, req.loop ? 1 : 0);
    if (req.target === "pixi") {
      const locInSize = setLoc("uInputSize");
      if (locInSize) gl.uniform4f(locInSize, pixiInW, pixiInH, 1 / Math.max(1, pixiInW), 1 / Math.max(1, pixiInH));
      const locInClamp = setLoc("uInputClamp");
      if (locInClamp) gl.uniform4f(locInClamp, 0.5 / pixiInW, 0.5 / pixiInH, (req.width - 0.5) / pixiInW, (req.height - 0.5) / pixiInH);
      const locOutFrame = setLoc("uOutputFrame");
      if (locOutFrame) gl.uniform4f(locOutFrame, 0, 0, req.width, req.height);
      const locBlend = setLoc("u_blendWithInput");
      if (locBlend) gl.uniform1f(locBlend, 0);
    }
    for (const u of req.uniforms) {
      const loc = setLoc(u.name);
      if (!loc) continue;
      if (u.type === "float") gl.uniform1f(loc, Number(u.value));
      else if (u.type === "int") gl.uniform1i(loc, Math.trunc(Number(u.value)));
      else if (u.type === "bool") gl.uniform1i(loc, u.value ? 1 : 0);
      else if (u.type === "vec2") {
        const v = u.value as readonly number[];
        gl.uniform2f(loc, v[0] ?? 0, v[1] ?? 0);
      } else if (u.type === "vec4") {
        const v = u.value as readonly number[];
        gl.uniform4f(loc, v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1);
      }
    }

    const locTime = setLoc("u_time");
    const dur = Math.max(req.frames / Math.max(req.fps, 1), 0.001);
    const renderedFrames: string[] = [];
    const pixels = new Uint8Array(req.width * req.height * 4);
    gl.viewport(0, 0, req.width, req.height);

    for (const f of req.sampleFrames) {
      const t = req.loop ? f / req.frames : req.frames > 1 ? f / (req.frames - 1) : 0;
      const uTime = t * dur;
      gl.useProgram(prog);
      if (locTime) gl.uniform1f(locTime, uTime);
      gl.bindFramebuffer(gl.FRAMEBUFFER, pixiFloatTarget ? pixiFloatTarget.fbo : outTarget.fbo);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (pixiFloatTarget && unpremulProg) {
        gl.useProgram(unpremulProg);
        gl.activeTexture(gl.TEXTURE0 + nextUnit);
        gl.bindTexture(gl.TEXTURE_2D, pixiFloatTarget.tex);
        const srcLoc = gl.getUniformLocation(unpremulProg, "u_src");
        if (srcLoc) gl.uniform1i(srcLoc, nextUnit);
        gl.bindFramebuffer(gl.FRAMEBUFFER, outTarget.fbo);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, outTarget.fbo);
      gl.readPixels(0, 0, req.width, req.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (gl.isContextLost()) {
        throw new RenderError("E_WEBGL", "シェーダ検証中に WebGL2 コンテキストが失われました。");
      }
      renderedFrames.push(toBase64(pixels));
    }

    return { compiled: true, compileLog: "", renderedFrames, gpuChecked: true };
  } finally {
    for (const p of resources.programs) gl.deleteProgram(p);
    for (const s of resources.shaders) gl.deleteShader(s);
    for (const t of resources.textures) gl.deleteTexture(t);
    for (const f of resources.fbos) gl.deleteFramebuffer(f);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

const api: BrowserApi = {
  open(json, options = {}) {
    const myGen = ++openGen;
    currentMeta = null;
    const entries = Object.entries(options.images ?? {});
    const hasWebp = entries.some(([, img]) => img.webpFrames && img.webpFrames.length > 0);
    const finish = (images: Map<string, SourceImage>) => {
      if (myGen !== openGen) {
        throw new RenderError("E_RENDER", "描画ワーカーがリセットされたため、古いグラフの読み込みを中断しました。");
      }
      // Node 側で検証済みだが、同じ検証をここでも通して CompiledGraph を作る。規則を 2 か所に持たないため。
      // 画像はここでは読めないので、Node 側が読んで渡したものだけを使う。
      const { graph, issues } = compileGraph(json, registry, {
        ...(options.node !== undefined ? { target: options.node } : {}),
        ...(options.disabledNodes && options.disabledNodes.length > 0 ? { disabledNodes: new Set(options.disabledNodes) } : {}),
        image: (path) => images.get(path) ?? { error: `画像 "${path}" が、レンダラに渡されていません。` },
      });
      if (!graph) {
        const first = issues.find((issue) => issue.severity === "error");
        throw new RenderError("E_RENDER", `検証を通っていないグラフは描画できません。${first ? `${first.code} ${first.path}: ${first.message}` : ""}`);
      }
      currentMeta = null;
      if (renderer && !renderer.contextLost) {
        try {
          // 既定の open() はグラフを開き直した（状態を捨てた）契約を厳守するため差分キャッシュ・状態メモリを破棄する。
          // evolve / --sweep 等のパラメータ探索時のみ keepCache: true で上流スキップ再描画を有効化する。
          if (!options.keepCache) {
            renderer.clearNodeCache();
            renderer.resetMemories();
          }
          renderer.setGraph(graph, images);
        } catch (error) {
          renderer.dispose();
          renderer = null;
          throw error;
        }
      } else {
        renderer?.dispose();
        renderer = null;
        renderer = new Renderer(document.createElement("canvas"), graph, registry, images);
      }
      currentMeta = {
        width: graph.canvas.width,
        height: graph.canvas.height,
        frames: graph.canvas.frames,
        hasBack: graph.backSource !== null,
        hasNormal: graph.normalSource !== null,
        hasFlow: graph.flowSource !== null,
        hasEmissive: graph.emissiveSource !== null,
      };
      return {
        ...currentMeta,
        renderer: renderer.rendererName,
        floatTargets: renderer.floatTargets,
      };
    };

    if (!hasWebp) {
      return guard(() => {
        const images = new Map<string, SourceImage>();
        for (const [path, image] of entries) {
          images.set(path, {
            width: image.width,
            height: image.height,
            data: fromBase64(image.data),
            ...(image.frames !== undefined && image.frames > 1 ? { frames: image.frames } : {}),
          });
        }
        return finish(images);
      });
    }

    return guardAsync(async () => {
      const images = new Map<string, SourceImage>();
      for (const [path, image] of entries) {
        images.set(path, await decodeEncodedImage(image));
      }
      return finish(images);
    });
  },
  renderFrame(frame) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      return toBase64(renderer.renderFrame(frame));
    });
  },
  renderLayers(frame) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const layers = renderer.renderLayers(frame);
      return {
        front: toBase64(layers.front),
        back: layers.back ? toBase64(layers.back) : null,
        normal: layers.normal ? toBase64(layers.normal) : null,
        flow: layers.flow ? toBase64(layers.flow) : null,
        emissive: layers.emissive ? toBase64(layers.emissive) : null,
      };
    });
  },
  renderAllLayers(options = {}) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const { width, height, frames, hasBack, hasNormal, hasFlow, hasEmissive } = currentMeta;
      const startFrame = options.startFrame ?? 0;
      const endFrame = options.endFrame ?? frames;
      if (!Number.isInteger(startFrame) || !Number.isInteger(endFrame) || startFrame < 0 || endFrame > frames || startFrame >= endFrame) {
        throw new RenderError("E_RENDER", `フレーム範囲（${startFrame}..${endFrame}）が不正です（全 ${frames} フレーム）。`);
      }
      const want = options.layers ? new Set(options.layers) : null;
      const wantBack = hasBack && (want === null || want.has("back"));
      const wantNormal = hasNormal && (want === null || want.has("normal"));
      const wantFlow = hasFlow && (want === null || want.has("flow"));
      const wantEmissive = hasEmissive && (want === null || want.has("emissive"));
      const count = endFrame - startFrame;
      const stride = width * height * 4;
      const frontAll = new Uint8Array(stride * count);
      const backAll = wantBack ? new Uint8Array(stride * count) : null;
      const normalAll = wantNormal ? new Uint8Array(stride * count) : null;
      const flowAll = wantFlow ? new Uint8Array(stride * count) : null;
      const emissiveAll = wantEmissive ? new Uint8Array(stride * count) : null;
      for (let i = 0; i < count; i++) {
        const f = startFrame + i;
        const layers = renderer.renderLayers(f);
        frontAll.set(layers.front, i * stride);
        if (backAll) {
          if (!layers.back) throw new RenderError("E_RENDER", `フレーム ${f} の奥の層（back）を取得できませんでした。`);
          backAll.set(layers.back, i * stride);
        }
        if (normalAll) {
          if (!layers.normal) throw new RenderError("E_RENDER", `フレーム ${f} の法線マップ層（normal）を取得できませんでした。`);
          normalAll.set(layers.normal, i * stride);
        }
        if (flowAll) {
          if (!layers.flow) throw new RenderError("E_RENDER", `フレーム ${f} のフロー層（flow）を取得できませんでした。`);
          flowAll.set(layers.flow, i * stride);
        }
        if (emissiveAll) {
          if (!layers.emissive) throw new RenderError("E_RENDER", `フレーム ${f} の発光マップ層（emissive）を取得できませんでした。`);
          emissiveAll.set(layers.emissive, i * stride);
        }
      }
      return {
        front: toBase64(frontAll),
        back: backAll ? toBase64(backAll) : null,
        normal: normalAll ? toBase64(normalAll) : null,
        flow: flowAll ? toBase64(flowAll) : null,
        emissive: emissiveAll ? toBase64(emissiveAll) : null,
      };
    });
  },
  renderNode(frame, nodeId) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const pixels = renderer.renderNode(frame, nodeId);
      return pixels ? toBase64(pixels) : null;
    });
  },
  renderFlipbook(nodeId, from, to) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const cells = renderer.renderFlipbook(nodeId, from, to);
      return cells ? toBase64(joined(cells)) : null;
    });
  },
  renderSlices(nodeId, frame) {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      const slices = renderer.renderSlices(nodeId, frame);
      return slices ? toBase64(joined(slices)) : null;
    });
  },
  clippedSlices() {
    return guard(() => {
      if (!renderer || !currentMeta) throw new RenderError("E_RENDER", "グラフを開く前に描画しようとしました。");
      return renderer.clippedSlices();
    });
  },
  encodeWebp(rgbaBase64, width, height, quality = 0.95) {
    return guard(() => {
      const rgba = fromBase64(rgbaBase64);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new RenderError("E_RENDER", "WebP エンコード用の 2D コンテキストを作れませんでした。");
      const copy = new Uint8ClampedArray(rgba.length);
      copy.set(rgba);
      ctx.putImageData(new ImageData(copy, width, height), 0, 0);
      const url = canvas.toDataURL("image/webp", quality);
      if (!url.startsWith("data:image/webp;base64,")) {
        throw new RenderError("E_RENDER", "この環境では WebP エンコードに対応していません。");
      }
      return url.slice("data:image/webp;base64,".length);
    });
  },
  verifyShader(req) {
    return guardAsync(() => runShaderVerification(req));
  },
  cacheStats() {
    return renderer ? { ...renderer.cacheStats } : null;
  },
  configureCache(options) {
    if (!renderer) return;
    if (options.enabled !== undefined) renderer.setCacheEnabled(options.enabled);
    if (options.maxBytes !== undefined) renderer.setCacheMaxBytes(options.maxBytes);
    if (options.clear) renderer.clearNodeCache();
  },
  reset() {
    openGen++;
    currentMeta = null;
    if (renderer) {
      if (renderer.contextLost) {
        renderer.dispose();
        renderer = null;
      } else {
        renderer.releaseGraphResources();
      }
    }
  },
  close() {
    openGen++;
    currentMeta = null;
    renderer?.dispose();
    renderer = null;
  },
};

(globalThis as typeof globalThis & { __fxgraph: BrowserApi }).__fxgraph = api;
