import workletUrl from './dpdfnet.worklet.js?url';

// Model 10 MB; yavaş bağlantıda ilk indirme 20 saniyeyi geçebiliyor.
const READY_TIMEOUT_MS = 60_000;

export type DpdfnetNode = AudioWorkletNode & { destroy(): void };

// DPDFNet ses düğümünü kurar: AudioWorklet ses akışını taşır, model ayrı bir işçide çalışır.
// Model yüklenemezse hata fırlatır; bilgisayar zamanında yetişemezse onOverBudget çağrılır.
export async function createDpdfnetNode(ctx: AudioContext, onOverBudget: () => void): Promise<DpdfnetNode> {
  if (ctx.sampleRate !== 48000) throw new Error(`DPDFNet 48 kHz ister, ses bağlamı ${ctx.sampleRate} Hz`);
  if (typeof WebAssembly !== 'object') throw new Error('WebAssembly desteklenmiyor');

  const worker = new Worker(new URL('./dpdfnet.worker.ts', import.meta.url), { type: 'module' });
  const channel = new MessageChannel();

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('DPDFNet zamanında yüklenemedi')), READY_TIMEOUT_MS);
      worker.onmessage = (e: MessageEvent<{ type: string; message?: string }>) => {
        if (e.data.type === 'ready') { clearTimeout(timer); resolve(); }
        else if (e.data.type === 'error') { clearTimeout(timer); reject(new Error(e.data.message)); }
      };
      worker.onerror = (e) => { clearTimeout(timer); reject(new Error(e.message || 'DPDFNet işçisi başlatılamadı')); };
      worker.postMessage({ type: 'init', port: channel.port2 }, [channel.port2]);
    });

    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'goccord-dpdfnet', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    node.port.postMessage({ type: 'connect', port: channel.port1 }, [channel.port1]);

    worker.onmessage = (e: MessageEvent<{ type: string; message?: string }>) => {
      if (e.data.type === 'overbudget') onOverBudget();
      else if (e.data.type === 'error') console.warn('DPDFNet hatası:', e.data.message);
    };

    return Object.assign(node, {
      destroy: () => {
        node.port.postMessage({ type: 'dispose' });
        worker.postMessage({ type: 'dispose' });
        setTimeout(() => worker.terminate(), 1000);
      },
    });
  } catch (err) {
    worker.terminate();
    channel.port1.close();
    throw err;
  }
}
