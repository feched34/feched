import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';

// Mikrofon sesinin karşı tarafa gitmeden önce geçtiği temizleme seçenekleri.
export type NoiseMode = 'off' | 'browser' | 'rnnoise' | 'deepfilter';

export const NOISE_MODES: Array<{ value: NoiseMode; label: string; hint: string }> = [
  { value: 'off', label: 'Kapalı', hint: 'Ham mikrofon sesi' },
  { value: 'browser', label: 'Standart', hint: 'Tarayıcının kendi filtresi' },
  { value: 'rnnoise', label: 'Yapay zeka', hint: 'RNNoise · hafif' },
  { value: 'deepfilter', label: 'Güçlü', hint: 'DeepFilterNet3 · öksürük ve ani sesler' },
];

const STORAGE_KEY = 'goccord.noiseMode';
const DEFAULT_MODE: NoiseMode = 'deepfilter';

export function savedNoiseMode(): NoiseMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (NOISE_MODES.some(m => m.value === value)) return value as NoiseMode;
  } catch {}
  return DEFAULT_MODE;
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
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.ctx = ctx;
    try {
      if (this.mode === 'rnnoise') this.filter = await createRnnoiseNode(ctx);
      if (this.mode === 'deepfilter') this.filter = await createDeepFilterNode(ctx);

      const highpass = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 80, Q: 0.7 });
      const compressor = new DynamicsCompressorNode(ctx, {
        threshold: -24, knee: 10, ratio: 4, attack: 0.003, release: 0.25,
      });
      const makeup = new GainNode(ctx, { gain: 1.6 });
      const limiter = new DynamicsCompressorNode(ctx, {
        threshold: -3, knee: 0, ratio: 20, attack: 0.001, release: 0.1,
      });
      const destination = ctx.createMediaStreamDestination();

      this.source = ctx.createMediaStreamSource(new MediaStream([track]));
      const chain: AudioNode[] = [this.source, ...(this.filter ? [this.filter] : []), highpass, compressor, makeup, limiter, destination];
      for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
      this.nodes = chain;

      await ctx.resume().catch(() => {});
      this.processedTrack = destination.stream.getAudioTracks()[0];
    } catch (err) {
      await this.teardown();
      throw err;
    }
  }

  private async teardown(): Promise<void> {
    this.nodes.forEach(n => { try { n.disconnect(); } catch {} });
    this.nodes = [];
    try { this.filter?.destroy(); } catch {}
    this.filter = null;
    this.source = null;
    this.processedTrack?.stop();
    this.processedTrack = undefined;
    if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}
