// Audio maths for calls. Everything inside the engine is 16-bit mono PCM.

/** G.711 mu-law, the format of Twilio's streams. */
export function muLawDecode(b: Uint8Array): Int16Array {
  const out = new Int16Array(b.length);
  for (let i = 0; i < b.length; i++) {
    const u = ~b[i]! & 0xff, t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
    out[i] = u & 0x80 ? 0x84 - t : t - 0x84;
  }
  return out;
}
export function muLawEncode(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    let s = pcm[i]!; const sign = s < 0 ? 0x80 : 0;
    s = Math.min(Math.abs(s), 32635) + 0x84;
    const exp = 31 - Math.clz32(s) - 7;
    out[i] = ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

export const toBytes = (pcm: Int16Array) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
/** Copies, because a network buffer may start on an odd byte. */
export function fromBytes(b: Uint8Array): Int16Array { const n = b.length >> 1, out = new Int16Array(n); Buffer.from(out.buffer).set(b.subarray(0, n * 2)); return out; }

/** Windowed-sinc resampling. The low-pass follows the lower rate, so speech brought down to 8 kHz doesn't alias. */
export function resample(pcm: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return pcm;
  const ratio = from / to, cut = Math.min(1, to / from) * 0.95, half = Math.ceil(12 / cut), n = Math.floor(pcm.length / ratio), out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const c = i * ratio, lo = Math.ceil(c - half), hi = Math.floor(c + half);
    let sum = 0, w = 0;
    for (let j = lo; j <= hi; j++) {
      const x = j - c, px = Math.PI * x * cut, k = (px === 0 ? 1 : Math.sin(px) / px) * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
      w += k; sum += k * (pcm[Math.min(Math.max(j, 0), pcm.length - 1)] ?? 0);
    }
    out[i] = Math.max(-32768, Math.min(32767, Math.round(sum / w)));
  }
  return out;
}

export function wav(pcm: Int16Array, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([h, toBytes(pcm)]);
}
/** Reads 16-bit mono WAV. Tolerates streamed files, whose sizes are placeholders. */
export function readWav(b: Buffer): { pcm: Int16Array; rate: number } {
  if (b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WAVE") throw new Error("not a WAV file");
  let rate = 0;
  for (let p = 12; p + 8 <= b.length;) {
    const id = b.toString("latin1", p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === "fmt ") {
      if (b.readUInt16LE(p + 10) !== 1 || b.readUInt16LE(p + 22) !== 16) throw new Error("expected 16-bit mono WAV");
      rate = b.readUInt32LE(p + 12);
    }
    if (id === "data") { if (!rate) throw new Error("WAV has no format"); return { pcm: fromBytes(b.subarray(p + 8, Math.min(b.length, p + 8 + size))), rate }; }
    p += 8 + size + (size & 1);
  }
  throw new Error("WAV has no audio");
}

export interface VadOptions { rate: number; endSilenceMs: number; maxUtteranceMs?: number }
export type VadEvent = { type: "start" } | { type: "end"; audio: Int16Array };
/**
 * Finds where someone starts and stops talking. Works on 20 ms frames against a background level that it keeps
 * learning, so a noisy phone line doesn't read as speech. `strict` asks for longer, louder speech: it is on while
 * the agent talks, so an echo or a cough doesn't cut it off.
 */
export class Vad {
  strict = false;
  private frame: number; private buf = new Int16Array(0); private pre: Int16Array[] = []; private said: Int16Array[] = [];
  private noise = 120; private voiced = 0; private quiet = 0; private talking = false;
  constructor(private o: VadOptions) { this.frame = Math.round(o.rate / 50); }
  push(pcm: Int16Array): VadEvent[] {
    const all = new Int16Array(this.buf.length + pcm.length); all.set(this.buf); all.set(pcm, this.buf.length);
    const out: VadEvent[] = []; let p = 0;
    for (; p + this.frame <= all.length; p += this.frame) { const e = this.step(all.slice(p, p + this.frame)); if (e) out.push(e); }
    this.buf = all.slice(p);
    return out;
  }
  private step(f: Int16Array): VadEvent | undefined {
    let s = 0; for (const v of f) s += v * v;
    const rms = Math.sqrt(s / f.length), on = rms > Math.max(250, this.noise * (this.strict ? 5 : 3));
    // Falls quickly to a quieter line and rises slowly, so speech itself barely moves it.
    this.noise += (rms - this.noise) * (rms < this.noise ? 0.2 : on ? 0.0005 : 0.02);
    if (!this.talking) {
      this.pre.push(f); if (this.pre.length > 25) this.pre.shift(); // half a second, so the first sound isn't lost
      this.voiced = on ? this.voiced + 1 : Math.max(0, this.voiced - 1);
      if (this.voiced < (this.strict ? 15 : 5)) return;
      this.talking = true; this.quiet = 0; this.said = this.pre; this.pre = [];
      return { type: "start" };
    }
    this.said.push(f); this.quiet = on ? 0 : this.quiet + 1;
    if (this.quiet * 20 < this.o.endSilenceMs && this.said.length * 20 < (this.o.maxUtteranceMs ?? 28_000)) return;
    const audio = new Int16Array(this.said.length * this.frame); this.said.forEach((x, i) => audio.set(x, i * this.frame));
    this.talking = false; this.voiced = 0; this.said = [];
    return { type: "end", audio };
  }
}
