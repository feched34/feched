/// <reference lib="webworker" />
// DPDFNet (Ceva, Apache-2.0) gürültü engelleme modelini çalıştıran arka plan işçisi.
// Ses, AudioWorklet'ten 10 ms'lik (480 örnek) parçalar halinde gelir; her parça için
// STFT → model → ters STFT yapılır ve temizlenmiş parça geri gönderilir.
import * as ort from 'onnxruntime-web/wasm';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';

const MODEL_URL = '/models/dpdfnet2_48khz_hr.onnx';
const STATE_URL = '/models/dpdfnet2_48khz_hr.state.json';
const N = 960;          // pencere (20 ms @ 48 kHz)
const HOP = 480;        // adım (10 ms)
const BINS = N / 2 + 1; // 481

// Bir parçanın işlenmesi bu süreyi sürekli aşarsa bilgisayar yetişemiyor demektir.
const BUDGET_MS = 8.5;
const WARMUP_FRAMES = 100;
const WINDOW_FRAMES = 200;

type InMessage =
  | { type: 'init'; port: MessagePort }
  | { type: 'dispose' };

let session: ort.InferenceSession | null = null;
let state: Float32Array;
let port: MessagePort | null = null;

// Vorbis penceresi; %50 örtüşmede w²[n] + w²[n+HOP] = 1, yani ters STFT'de bölme gerekmez.
const window_ = new Float32Array(N);
for (let n = 0; n < N; n++) {
  const s = Math.sin((0.5 * Math.PI * (n + 0.5)) / (N / 2));
  window_[n] = Math.sin(0.5 * Math.PI * s * s);
}

// 960 ikinin kuvveti olmadığı için doğrudan DFT; kosinüs/sinüs tabloları önceden hesaplanır.
const cosT = new Float32Array(N);
const sinT = new Float32Array(N);
for (let i = 0; i < N; i++) {
  cosT[i] = Math.cos((2 * Math.PI * i) / N);
  sinT[i] = Math.sin((2 * Math.PI * i) / N);
}

const history = new Float32Array(N);   // son 960 giriş örneği
const frame = new Float32Array(N);
const spec = new Float32Array(BINS * 2);
const time = new Float32Array(N);
const overlap = new Float32Array(HOP); // önceki karenin ikinci yarısı

function forward(): void {
  for (let n = 0; n < N; n++) frame[n] = history[n] * window_[n];
  for (let k = 0; k < BINS; k++) {
    let re = 0, im = 0, idx = 0;
    for (let n = 0; n < N; n++) {
      re += frame[n] * cosT[idx];
      im -= frame[n] * sinT[idx];
      idx += k; if (idx >= N) idx -= N;
    }
    spec[2 * k] = re;
    spec[2 * k + 1] = im;
  }
}

function inverse(out: Float32Array): void {
  const nyq = out[2 * (BINS - 1)];
  for (let n = 0; n < N; n++) {
    let acc = out[0] + (n & 1 ? -nyq : nyq);
    let idx = n;
    for (let k = 1; k < BINS - 1; k++) {
      acc += 2 * (out[2 * k] * cosT[idx] - out[2 * k + 1] * sinT[idx]);
      idx += n; if (idx >= N) idx -= N;
    }
    time[n] = (acc / N) * window_[n];
  }
}

function initialState(meta: Record<string, string>): Float32Array {
  const s = new Float32Array(Number(meta.state_size));
  const erbSize = Number(meta.erb_norm_state_size);
  s.set(meta.erb_norm_init.split(',').map(Number), 0);
  s.set(meta.spec_norm_init.split(',').map(Number), erbSize);
  return s;
}

let warmup = 0;
let windowFrames = 0;
let overBudgetFrames = 0;
let reported = false;

async function process(input: Float32Array): Promise<Float32Array> {
  const started = performance.now();
  history.copyWithin(0, HOP);
  history.set(input, HOP);
  forward();

  const result = await session!.run({
    spec: new ort.Tensor('float32', spec, [1, 1, BINS, 2]),
    state_in: new ort.Tensor('float32', state, [state.length]),
  });
  state = result.state_out.data as Float32Array;
  inverse(result.spec_e.data as Float32Array);

  const output = new Float32Array(HOP);
  for (let n = 0; n < HOP; n++) output[n] = overlap[n] + time[n];
  overlap.set(time.subarray(HOP));

  trackBudget(performance.now() - started);
  return output;
}

function trackBudget(ms: number): void {
  if (reported) return;
  if (warmup < WARMUP_FRAMES) { warmup++; return; }
  windowFrames++;
  if (ms > BUDGET_MS) overBudgetFrames++;
  if (windowFrames >= WINDOW_FRAMES) {
    // Karelerin dörtte biri bütçeyi aşıyorsa ses takılmaya başlar.
    if (overBudgetFrames / windowFrames > 0.25) {
      reported = true;
      self.postMessage({ type: 'overbudget' });
    }
    windowFrames = 0;
    overBudgetFrames = 0;
  }
}

async function init(audioPort: MessagePort): Promise<void> {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortMjsUrl };
  const [created, initial] = await Promise.all([
    ort.InferenceSession.create(MODEL_URL, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }),
    fetchInitialState(),
  ]);
  session = created;
  state = initial;

  // Kareler sırayla işlenir; işlem sürerken gelenler kuyrukta bekler.
  let chain = Promise.resolve();
  port = audioPort;
  port.onmessage = (e: MessageEvent<Float32Array>) => {
    const input = e.data;
    chain = chain.then(async () => {
      const out = await process(input);
      port?.postMessage(out, [out.buffer]);
    }).catch(err => {
      self.postMessage({ type: 'error', message: String(err) });
    });
  };
  self.postMessage({ type: 'ready' });
}

// Modelin başlangıç durumu (normalizasyon değerleri); ONNX dosyasının üst verisinden çıkarıldı.
async function fetchInitialState(): Promise<Float32Array> {
  const res = await fetch(STATE_URL);
  if (!res.ok) throw new Error('DPDFNet başlangıç durumu yüklenemedi');
  return initialState(await res.json());
}

self.onmessage = (e: MessageEvent<InMessage>) => {
  if (e.data.type === 'init') {
    init(e.data.port).catch(err => self.postMessage({ type: 'error', message: String(err) }));
  } else if (e.data.type === 'dispose') {
    port?.close();
    port = null;
    void session?.release();
    session = null;
    self.close();
  }
};
