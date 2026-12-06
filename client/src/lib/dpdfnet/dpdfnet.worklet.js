// Ses iş parçacığı: mikrofonu 10 ms'lik (480 örnek) parçalara bölüp DPDFNet işçisine yollar,
// temizlenmiş parçaları sırayla çalar. İşçi kısa süre gecikirse ses kesilmesin diye
// başta iki parçalık (20 ms) tampon biriktirilir.
const HOP = 480;
const PREFILL = 2;
const MAX_QUEUE = 8;

class DpdfnetProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.worker = null;
    this.input = new Float32Array(HOP);
    this.inputFill = 0;
    this.queue = [];
    this.current = null;
    this.offset = 0;
    this.playing = false;
    this.alive = true;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'connect') {
        this.worker = e.data.port;
        this.worker.onmessage = (m) => {
          this.queue.push(m.data);
          // Birikme olursa (ör. sekme bir an donduysa) gecikme büyümesin diye eskiler atılır.
          while (this.queue.length > MAX_QUEUE) this.queue.shift();
        };
      } else if (e.data && e.data.type === 'dispose') {
        this.alive = false;
        if (this.worker) this.worker.close();
        this.worker = null;
      }
    };
  }

  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0][0];
    if (!this.alive) return false;

    if (inp && this.worker) {
      let i = 0;
      while (i < inp.length) {
        const n = Math.min(inp.length - i, HOP - this.inputFill);
        this.input.set(inp.subarray(i, i + n), this.inputFill);
        this.inputFill += n;
        i += n;
        if (this.inputFill === HOP) {
          const chunk = this.input;
          this.worker.postMessage(chunk, [chunk.buffer]);
          this.input = new Float32Array(HOP);
          this.inputFill = 0;
        }
      }
    }

    if (!this.playing && this.queue.length >= PREFILL) this.playing = true;
    for (let i = 0; i < out.length; i++) {
      if (!this.current || this.offset >= HOP) {
        this.current = this.playing ? this.queue.shift() || null : null;
        this.offset = 0;
        if (!this.current) {
          // Tampon boşaldı: sessizlik çal, yeniden biriktir.
          this.playing = false;
          out.fill(0, i);
          break;
        }
      }
      out[i] = this.current[this.offset++];
    }
    return true;
  }
}

registerProcessor('goccord-dpdfnet', DpdfnetProcessor);
