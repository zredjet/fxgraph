// Web Audio API によるゼロ依存プロシージャル SE 合成＋ローカル WAV デコード＆波形抽出（Wave 18）。
// すべてブラウザ UI 専用で、.fx.json には一切書き込まない（設計の柱 1）。

export type SfxPreset = "off" | "explosion" | "slash" | "thunder" | "hit" | "sparkle" | "heal" | "magic";

export interface SfxPresetDef {
  id: SfxPreset;
  label: string;
}

export const SFX_PRESETS: readonly SfxPresetDef[] = [
  { id: "off", label: "SE オフ" },
  { id: "explosion", label: "爆発" },
  { id: "slash", label: "斬撃" },
  { id: "thunder", label: "落雷" },
  { id: "hit", label: "打撃ヒット" },
  { id: "sparkle", label: "閃光・星" },
  { id: "heal", label: "回復チャイム" },
  { id: "magic", label: "魔法詠唱" },
];

export interface LoadedAudioClip {
  name: string;
  durationSec: number;
  /** タイムライン背景波形用の正規化ピーク配列（0..1、長さ 64）。 */
  peaks: readonly number[];
  buffer: AudioBuffer;
}

let sharedCtx: AudioContext | null = null;
let cachedNoiseBuffer: AudioBuffer | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === "suspended") {
    void sharedCtx.resume().catch(() => undefined);
  }
  return sharedCtx;
}

/** 決定的な整数ハッシュで 1 秒間のホワイトノイズバッファを生成する。 */
function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (cachedNoiseBuffer && cachedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return cachedNoiseBuffer;
  }
  const length = ctx.sampleRate;
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let s = 0x12345678;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    data[i] = (s / 0xffffffff) * 2 - 1;
  }
  cachedNoiseBuffer = buf;
  return buf;
}

/** プロシージャル SE を 1 発鳴らす（外部音声ファイル不要）。 */
export function playProceduralSfx(preset: SfxPreset, volume = 0.35): void {
  if (preset === "off") return;
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const master = ctx.createGain();
  master.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), now);
  master.connect(ctx.destination);

  if (preset === "explosion") {
    // 低域ピッチ降下 + ローパスノイズの爆発音
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.38);
    og.gain.setValueAtTime(0.9, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(og).connect(master);
    osc.start(now);
    osc.stop(now + 0.44);

    const noise = ctx.createBufferSource();
    noise.buffer = getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1600, now);
    filter.frequency.exponentialRampToValueAtTime(180, now + 0.45);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.85, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    noise.connect(filter).connect(ng).connect(master);
    noise.start(now);
    noise.stop(now + 0.5);
    return;
  }

  if (preset === "slash") {
    // ハイパス風切りノイズ + 鋭い金属スイープ
    const noise = ctx.createBufferSource();
    noise.buffer = getNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.setValueAtTime(2.4, now);
    bp.frequency.setValueAtTime(3600, now);
    bp.frequency.exponentialRampToValueAtTime(650, now + 0.16);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.01, now);
    ng.gain.linearRampToValueAtTime(0.95, now + 0.025);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    noise.connect(bp).connect(ng).connect(master);
    noise.start(now);
    noise.stop(now + 0.2);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1450, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.11);
    og.gain.setValueAtTime(0.4, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(og).connect(master);
    osc.start(now);
    osc.stop(now + 0.13);
    return;
  }

  if (preset === "thunder") {
    // 鋭い放電クラック + 残響ランブル
    const noise = ctx.createBufferSource();
    noise.buffer = getNoiseBuffer(ctx);
    const hp = ctx.createBiquadFilter();
    hp.type = "bandpass";
    hp.frequency.setValueAtTime(2200, now);
    hp.frequency.exponentialRampToValueAtTime(260, now + 0.52);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(1.0, now);
    ng.gain.exponentialRampToValueAtTime(0.18, now + 0.08);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
    noise.connect(hp).connect(ng).connect(master);
    noise.start(now);
    noise.stop(now + 0.58);

    const saw = ctx.createOscillator();
    const sg = ctx.createGain();
    saw.type = "sawtooth";
    saw.frequency.setValueAtTime(110, now);
    saw.frequency.exponentialRampToValueAtTime(42, now + 0.4);
    sg.gain.setValueAtTime(0.35, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    saw.connect(sg).connect(master);
    saw.start(now);
    saw.stop(now + 0.44);
    return;
  }

  if (preset === "hit") {
    // 短いパンチ + クリックアタック
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.09);
    og.gain.setValueAtTime(1.0, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(og).connect(master);
    osc.start(now);
    osc.stop(now + 0.12);

    const noise = ctx.createBufferSource();
    noise.buffer = getNoiseBuffer(ctx);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(2400, now);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.55, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    noise.connect(lp).connect(ng).connect(master);
    noise.start(now);
    noise.stop(now + 0.07);
    return;
  }

  if (preset === "sparkle") {
    // 3 音アルペジオのきらめき
    const notes = [1046.5, 1318.5, 1568.0, 2093.0];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.035;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.45, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
      osc.connect(g).connect(master);
      osc.start(t0);
      osc.stop(t0 + 0.2);
    });
    return;
  }

  if (preset === "heal") {
    // 上昇する和音チャイム
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.06;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.4, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
      osc.connect(g).connect(master);
      osc.start(t0);
      osc.stop(t0 + 0.36);
    });
    return;
  }

  // magic: 上昇シマー + 共振スイープ
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const g = ctx.createGain();
  osc1.type = "sine";
  osc2.type = "triangle";
  osc1.frequency.setValueAtTime(320, now);
  osc1.frequency.exponentialRampToValueAtTime(880, now + 0.32);
  osc2.frequency.setValueAtTime(480, now);
  osc2.frequency.exponentialRampToValueAtTime(1320, now + 0.32);
  g.gain.setValueAtTime(0.001, now);
  g.gain.linearRampToValueAtTime(0.45, now + 0.05);
  g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
  osc1.connect(g);
  osc2.connect(g);
  g.connect(master);
  osc1.start(now);
  osc2.start(now);
  osc1.stop(now + 0.4);
  osc2.stop(now + 0.4);
}

/** 読み込んだ AudioBuffer を 1 回再生する。 */
export function playAudioBuffer(buffer: AudioBuffer, volume = 0.6): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), ctx.currentTime);
  src.connect(gain).connect(ctx.destination);
  src.start();
}

/** AudioBuffer の波形から正規化ピーク配列（長さ bins）を抽出する。 */
export function extractWaveformPeaks(buffer: AudioBuffer, bins = 64): number[] {
  const channel = buffer.getChannelData(0);
  const count = Math.max(8, bins);
  const peaks = new Array<number>(count).fill(0);
  const step = Math.max(1, Math.floor(channel.length / count));
  let maxPeak = 0.001;
  for (let b = 0; b < count; b++) {
    const start = b * step;
    const end = Math.min(channel.length, start + step);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(channel[i] ?? 0);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }
  for (let b = 0; b < count; b++) {
    peaks[b] = Number((peaks[b]! / maxPeak).toFixed(3));
  }
  return peaks;
}

/** ローカルの WAV / 音声ファイルをデコードし、再生バッファとタイムライン波形ピークを返す。 */
export async function decodeAudioFile(file: File): Promise<LoadedAudioClip> {
  const ctx = getAudioContext();
  if (!ctx) throw new Error("このブラウザでは Web Audio API が利用できません。");
  const arrayBuffer = await file.arrayBuffer();
  const buffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  return {
    name: file.name,
    durationSec: buffer.duration,
    peaks: extractWaveformPeaks(buffer, 64),
    buffer,
  };
}
