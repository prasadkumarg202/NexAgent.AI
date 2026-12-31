// Turns the microphone into 16 kHz audio in 20 ms pieces. Runs on the browser's audio thread.
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 16000; this.pos = 0; this.sum = 0; this.count = 0; this.out = new Int16Array(320); this.n = 0; }
  process(inputs) {
    const input = inputs[0][0];
    if (input) for (let i = 0; i < input.length; i++) {
      this.sum += input[i]; this.count++; this.pos++;
      if (this.pos < this.step) continue;
      this.pos -= this.step;
      const v = Math.max(-1, Math.min(1, this.sum / this.count));
      this.out[this.n++] = v * 32767; this.sum = 0; this.count = 0;
      if (this.n === 320) { this.port.postMessage(this.out.buffer, [this.out.buffer]); this.out = new Int16Array(320); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("voice-mic", Mic);
