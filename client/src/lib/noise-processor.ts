import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';

// Mikrofon sesinin karşı tarafa gitmeden önce geçtiği temizleme seçenekleri.
export type NoiseMode = 'off' | 'browser' | 'rnnoise' | 'deepfilter';

export const NOISE_MODES: Array<{ value: NoiseMode; label: string; hint: string }> = [
  { value: 'off', label: 'Kapalı', hint: 'Ham mikrofon sesi' },
  { value: 'browser', label: 'Standart', hint: 'Tarayıcının kendi filtresi' },
  { value: 'rnnoise', label: 'Yapay zeka', hint: 'RNNoise · hafif' },
  { value: 'deepfilter', label: 'Güçlü', hint: 'DPDFNet · öksürük ve ani sesler' },
];

const STORAGE_KEY = 'goccord.noiseMode';
// Telefonlarda ağır model ısınma ve pil tüketimi yapar; varsayılan hafif modeldir.
function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return nav.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '');
}

export function defaultNoiseMode(): NoiseMode {
  return isMobileDevice() ? 'rnnoise' : 'deepfilter';
}

export function savedNoiseMode(): NoiseMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (NOISE_MODES.some(m => m.value === value)) return value as NoiseMode;
  } catch {}
  return defaultNoiseMode();
}

export function saveNoiseMode(mode: NoiseMode): void {
  try { localStorage.setItem(STORAGE_KEY, mode); } catch {}
}

// Yapay zeka filtreleri gürültüyü kendisi temizler; tarayıcının filtresi üstüne binince
// ses boğuklaşır. Yankı engeli ve otomatik kazanç her durumda açık kalır.
export function captureOptions(mode: NoiseMode) {
  return {
    echoCancellation: mode !== 'off',
    noiseSuppression: mode === 'browser',
    autoGainControl: true,
    channelCount: 1,
    sampleRate: 48000,
  };
}

// Ses eşiği (ses aktivasyonu): mikrofon bu seviyenin altındayken karşıya ses gitmez.
// -100 kapalı demektir.
const THRESHOLD_KEY = 'goccord.vadThreshold';
export const GATE_OFF = -100;

export function savedGateThreshold(): number {
  try {
    const value = Number(localStorage.getItem(THRESHOLD_KEY));
    if (Number.isFinite(value) && value <= 0 && value >= GATE_OFF && localStorage.getItem(THRESHOLD_KEY) !== null) return value;
  } catch {}
  return GATE_OFF;
}

let gateThreshold = savedGateThreshold();
// Çalışan kapı düğümleri; eşik değişince hepsine hemen iletilir.
const activeGates = new Set<AudioWorkletNode>();
export function setGateThreshold(db: number): void {
  gateThreshold = Math.max(GATE_OFF, Math.min(0, Math.round(db)));
  try { localStorage.setItem(THRESHOLD_KEY, String(gateThreshold)); } catch {}
  activeGates.forEach(gate => gate.port.postMessage({ type: 'threshold', value: gateThreshold }));
}

// Son ölçülen mikrofon seviyesi (dBFS, filtreden sonra). Seviye göstergesi bunu okur.
let micLevelDb = GATE_OFF;
let gateOpen = true;
export function micLevel(): { db: number; open: boolean } {
  return { db: micLevelDb, open: gateOpen };
}

async function createGateNode(ctx: AudioContext): Promise<AudioWorkletNode | null> {
  try {
    const { default: url } = await import('./gate.worklet.js?url');
    await ctx.audioWorklet.addModule(url);
    const gate = new AudioWorkletNode(ctx, 'goccord-gate', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
    });
    gate.port.onmessage = (e: MessageEvent<{ db: number; open: boolean }>) => {
      micLevelDb = e.data.db;
      gateOpen = e.data.open;
    };
    gate.port.postMessage({ type: 'threshold', value: gateThreshold });
    activeGates.add(gate);
    return gate;
  } catch (err) {
    // Kapı kurulamazsa ses yine gider; yalnızca gösterge ve eşik çalışmaz.
    console.warn('Ses eşiği başlatılamadı:', err);
    return null;
  }
}

let rnnoiseBinary: Promise<ArrayBuffer> | null = null;

async function createRnnoiseNode(ctx: AudioContext): Promise<AudioNode & { destroy(): void }> {
  const [lib, worklet, wasm, simd] = await Promise.all([
    import('@sapphi-red/web-noise-suppressor'),
    import('@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url'),
    import('@sapphi-red/web-noise-suppressor/rnnoise.wasm?url'),
    import('@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url'),
  ]);
  rnnoiseBinary ??= lib.loadRnnoise({ url: wasm.default, simdUrl: simd.default }).catch(err => {
    rnnoiseBinary = null;
    throw err;
  });
  const [binary] = await Promise.all([rnnoiseBinary, ctx.audioWorklet.addModule(worklet.default)]);
  return new lib.RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: binary });
}

async function createDpdfnet(ctx: AudioContext, onOverBudget: () => void): Promise<AudioNode & { destroy(): void }> {
  const { createDpdfnetNode } = await import('./dpdfnet');
  return createDpdfnetNode(ctx, onOverBudget);
}

async function createDeepFilterNode(ctx: AudioContext): Promise<AudioNode & { destroy(): void }> {
  const { DeepFilterNet3Core } = await import('deepfilternet3-noise-filter');
  const core = new DeepFilterNet3Core({ sampleRate: 48000, noiseReductionLevel: 80 });
  await core.initialize();
  const node = await core.createAudioWorkletNode(ctx);
  return Object.assign(node, { destroy: () => core.destroy() });
}

/**
 * Mikrofonu sırasıyla şu zincirden geçirir:
 * filtre (RNNoise / DeepFilterNet3) → 80 Hz altını kesme → sıkıştırıcı → tepe sınırlayıcı.
 * Sıkıştırıcı ve sınırlayıcı öksürük gibi ani patlamaları karşı tarafa ulaşmadan bastırır.
 */
export class MicProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  name = 'goccord-mic';
  processedTrack?: MediaStreamTrack;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private filter: (AudioNode & { destroy(): void }) | null = null;
  private nodes: AudioNode[] = [];
  private gate: AudioWorkletNode | null = null;

  constructor(private readonly mode: NoiseMode) {}

  init = async (opts: AudioProcessorOptions): Promise<void> => {
    await this.build(opts.track);
  };

  restart = async (opts: AudioProcessorOptions): Promise<void> => {
    await this.teardown();
    await this.build(opts.track);
  };

  destroy = async (): Promise<void> => {
    await this.teardown();
  };

  private async build(track: MediaStreamTrack): Promise<void> {
    const needsModel = this.mode === 'rnnoise' || this.mode === 'deepfilter';
    let ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.ctx = ctx;
    try {
      // Firefox, mikrofonla farklı hızdaki bağlamı birbirine bağlayamaz. Model 48 kHz
      // istediği için o modlarda hata yukarı iletilir (tarayıcı filtresine geçilir);
      // model gerekmiyorsa cihazın kendi hızında devam edilir.
      try {
        this.source = ctx.createMediaStreamSource(new MediaStream([track]));
      } catch (err) {
        if (needsModel) throw err;
        await ctx.close().catch(() => {});
        ctx = new AudioContext({ latencyHint: 'interactive' });
        this.ctx = ctx;
        this.source = ctx.createMediaStreamSource(new MediaStream([track]));
      }
      if (this.mode === 'rnnoise') this.filter = await createRnnoiseNode(ctx);
      if (this.mode === 'deepfilter') this.filter = await this.createStrongFilter(ctx);

      const highpass = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 80, Q: 0.7 });
      const compressor = new DynamicsCompressorNode(ctx, {
        threshold: -24, knee: 10, ratio: 4, attack: 0.003, release: 0.25,
      });
      const makeup = new GainNode(ctx, { gain: 1.6 });
      const limiter = new DynamicsCompressorNode(ctx, {
        threshold: -3, knee: 0, ratio: 20, attack: 0.001, release: 0.1,
      });
      const destination = ctx.createMediaStreamDestination();
      this.gate = await createGateNode(ctx);

      const shaping = this.mode === 'off' ? [] : [highpass, compressor, makeup, limiter];
      const chain: AudioNode[] = [this.source, ...(this.filter ? [this.filter] : []), ...shaping, ...(this.gate ? [this.gate] : []), destination];
      for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
      this.nodes = chain;

      await ctx.resume().catch(() => {});
      this.processedTrack = destination.stream.getAudioTracks()[0];
    } catch (err) {
      await this.teardown();
      throw err;
    }
  }

  /** Hangi güçlü modelin çalıştığı: 'dpdfnet', 'deepfilternet3' ya da null. */
  activeModel: 'dpdfnet' | 'deepfilternet3' | null = null;

  // Micup gibi: önce DPDFNet, olmazsa DeepFilterNet3.
  private async createStrongFilter(ctx: AudioContext): Promise<AudioNode & { destroy(): void }> {
    try {
      const node = await createDpdfnet(ctx, () => void this.fallBackToDeepFilter(ctx));
      this.activeModel = 'dpdfnet';
      return node;
    } catch (err) {
      console.warn('DPDFNet başlatılamadı, DeepFilterNet3 kullanılıyor:', err);
      const node = await createDeepFilterNode(ctx);
      this.activeModel = 'deepfilternet3';
      return node;
    }
  }

  // Bilgisayar DPDFNet'e yetişemiyorsa görüşme sürerken daha hafif modele geçilir.
  private async fallBackToDeepFilter(ctx: AudioContext): Promise<void> {
    if (this.ctx !== ctx || this.activeModel !== 'dpdfnet' || !this.source || !this.filter) return;
    console.warn("DPDFNet bu bilgisayarda yetişemiyor, DeepFilterNet3'e geçiliyor");
    try {
      const next = await createDeepFilterNode(ctx);
      if (this.ctx !== ctx || !this.source || !this.filter) { next.destroy(); return; }
      const old = this.filter;
      const after = this.nodes[this.nodes.indexOf(old) + 1];
      this.source.disconnect();
      old.disconnect();
      this.source.connect(next);
      next.connect(after);
      this.nodes[this.nodes.indexOf(old)] = next;
      this.filter = next;
      this.activeModel = 'deepfilternet3';
      old.destroy();
    } catch (err) {
      console.warn("DeepFilterNet3'e geçilemedi, DPDFNet ile devam ediliyor:", err);
    }
  }

  private async teardown(): Promise<void> {
    if (this.gate) {
      this.gate.port.postMessage({ type: 'dispose' });
      activeGates.delete(this.gate);
      this.gate = null;
    }
    micLevelDb = GATE_OFF;
    gateOpen = true;
    this.nodes.forEach(n => { try { n.disconnect(); } catch {} });
    this.nodes = [];
    try { this.filter?.destroy(); } catch {}
    this.filter = null;
    this.activeModel = null;
    this.source = null;
    this.processedTrack?.stop();
    this.processedTrack = undefined;
    if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}
