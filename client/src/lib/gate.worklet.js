// Ses eşiği (ses aktivasyonu) ve seviye ölçer. Ses iş parçacığında çalışır;
// tarayıcı sekmesi arka plandayken yavaşlatılan zamanlayıcılara bağlı değildir.
const FLOOR_DB = -100;
const WINDOW_SECONDS = 0.02; // seviye 20 ms'lik pencerede ölçülür
const HANGOVER_SECONDS = 0.35; // sözcük sonları kesilmesin diye kapı geç kapanır
const REPORT_SECONDS = 0.05; // ana sayfaya 50 ms'de bir seviye bildirilir

class GoccordGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.threshold = FLOOR_DB;
    this.sum = 0;
    this.count = 0;
    this.levelDb = FLOOR_DB;
    this.sinceLoud = 0;
    this.sinceReport = 0;
    this.gain = 1;
    this.open = true;
    this.alive = true;
    this.windowFrames = Math.round(sampleRate * WINDOW_SECONDS);
    this.port.onmessage = (e) => {
      if (e.data?.type === 'threshold') this.threshold = Number(e.data.value);
      if (e.data?.type === 'dispose') this.alive = false;
    };
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return this.alive;
    const frames = output.length;

    if (input) {
      for (let i = 0; i < input.length; i++) this.sum += input[i] * input[i];
      this.count += input.length;
    }
    if (this.count >= this.windowFrames) {
      this.levelDb = Math.max(FLOOR_DB, 10 * Math.log10(this.sum / this.count + 1e-10));
      this.sum = 0;
      this.count = 0;
    }

    const seconds = frames / sampleRate;
    if (this.threshold <= FLOOR_DB || this.levelDb >= this.threshold) this.sinceLoud = 0;
    else this.sinceLoud += seconds;
    this.open = this.sinceLoud < HANGOVER_SECONDS;

    // Açılış 5 ms, kapanış 40 ms'lik yumuşak geçişle: tık sesi olmaz.
    const target = this.open ? 1 : 0;
    const coeff = 1 - Math.exp(-1 / (sampleRate * (this.open ? 0.005 : 0.04)));
    for (let i = 0; i < frames; i++) {
      this.gain += (target - this.gain) * coeff;
      output[i] = input ? input[i] * this.gain : 0;
    }

    this.sinceReport += seconds;
    if (this.sinceReport >= REPORT_SECONDS) {
      this.sinceReport = 0;
      this.port.postMessage({ db: this.levelDb, open: this.open });
    }
    return this.alive;
  }
}

registerProcessor('goccord-gate', GoccordGate);
