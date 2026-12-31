// One live call: hears the caller, asks the agent, and speaks the reply sentence by sentence.
// Knows nothing about phones, browsers, databases or providers. Those are passed in.
import type { AgentEvent, AgentResult } from "../services/agent-runner";
import { resample, Vad } from "./audio";
import type { Clip } from "./speech";
import { LINES, Sentences, speakable } from "./text";

/** The caller's side: a browser or a phone company's stream. */
export interface Link {
  rate: number;
  send(pcm: Int16Array): void;
  /** Throw away audio that was sent and not yet played. */
  clear(): void;
  close(): void;
  event?(e: CallEvent): void;
}
export type CallEvent = { type: "state"; state: "listening" | "thinking" | "speaking" } | { type: "transcript"; role: "caller" | "agent"; text: string } | { type: "ended"; reason: EndReason };
export type EndReason = "caller_hung_up" | "agent_transfer" | "caller_silent" | "time_limit" | "agent_unavailable" | "speech_error" | "error" | "shutdown";
export type Turn = { role: "user" | "assistant"; content: string };
export interface Summary { reason: EndReason; seconds: number; turns: number; sttSeconds: number; ttsCharacters: number; avgReplyMs: number | null; handoff: string | null; transferred: boolean }

export interface CallDeps {
  greeting: string; language: string; endSilenceMs: number; maxSeconds: number; canTransfer: boolean; maxSentence: number;
  /** Seconds of quiet before asking whether the caller is there. */
  idleSeconds?: number;
  listen(c: Clip, signal: AbortSignal): Promise<string>;
  speak(text: string, signal: AbortSignal): Promise<Clip>;
  answer(history: Turn[], messageId: string, signal: AbortSignal): AsyncGenerator<AgentEvent, AgentResult>;
  /** Stores a line of the transcript and returns its id. */
  record(role: "caller" | "agent", text: string): Promise<string>;
  handoff(reason: string): Promise<void>;
  finish(s: Summary): Promise<void>;
  log(level: "info" | "error", msg: string, extra?: object): void;
}

const CHUNK_MS = 100, LEAD_MS = 500;
interface Item { text: string; pcm: Int16Array; sent: number; startsAt: number }

/** Sends audio only slightly ahead of real time, so an interruption stops it at once and no carrier buffer overflows. */
class Player {
  private queue: Item[] = []; private done: Item[] = []; private until = 0; private timer?: NodeJS.Timeout; private paused = false; private waiters: (() => void)[] = [];
  onFirst?: () => void;
  constructor(private link: Link, private changed: () => void) {}
  get busy() { return this.queue.length > 0 || this.until > Date.now(); }
  get isPaused() { return this.paused; }
  add(text: string, pcm: Int16Array) { this.queue.push({ text, pcm, sent: 0, startsAt: 0 }); this.pump(); this.changed(); }
  private pump = () => {
    clearTimeout(this.timer);
    if (this.paused) return;
    const now = Date.now(), step = (this.link.rate * CHUNK_MS) / 1000, frame = this.link.rate / 50;
    while (this.queue.length && this.until - now < LEAD_MS) {
      const it = this.queue[0]!, start = Math.max(now, this.until);
      if (it.sent === 0) it.startsAt = start;
      let c = it.pcm.subarray(it.sent, it.sent + step); it.sent += c.length;
      // Carriers want whole 20 ms frames, so the last piece is filled up with silence.
      if (c.length % frame) { const full = new Int16Array(Math.ceil(c.length / frame) * frame); full.set(c); c = full; }
      this.link.send(c); this.until = start + (c.length * 1000) / this.link.rate;
      this.onFirst?.(); this.onFirst = undefined;
      if (it.sent >= it.pcm.length) this.done.push(this.queue.shift()!);
    }
    if (this.queue.length) this.timer = setTimeout(this.pump, CHUNK_MS / 2);
    else this.timer = setTimeout(() => { if (!this.queue.length && !this.paused) { this.changed(); this.release(); } }, Math.max(0, this.until - now) + 5);
  };
  /** Stops at once, and keeps what the caller hasn't heard in case it was only a noise. */
  pause() {
    if (this.paused) return;
    this.paused = true; clearTimeout(this.timer); this.link.clear();
    const now = Date.now(), ms = (i: Item) => (i.pcm.length * 1000) / this.link.rate;
    // Less than 60% heard counts as not heard, and is said again if we carry on.
    const again = [...this.done, ...this.queue.filter((i) => i.sent)].filter((i) => now - i.startsAt < ms(i) * 0.6);
    this.done = [...this.done, ...this.queue.filter((i) => i.sent)].filter((i) => !again.includes(i));
    this.queue = [...again.map((i) => ({ ...i, sent: 0 })), ...this.queue.filter((i) => !i.sent)];
    this.until = 0;
  }
  resume() { if (this.paused) { this.paused = false; this.pump(); } }
  /** Text the caller really heard since the last call to this. */
  takeHeard() { const t = this.done.map((i) => i.text).join(" "); this.done = []; return t; }
  drop() { clearTimeout(this.timer); if (this.busy) this.link.clear(); this.queue = []; this.until = 0; this.paused = false; this.release(); }
  drained() { return this.busy || this.paused ? new Promise<void>((r) => this.waiters.push(r)) : Promise.resolve(); }
  private release() { const w = this.waiters; this.waiters = []; w.forEach((r) => r()); }
}

const aborted = (s: AbortSignal) => new Promise<never>((_, no) => { const f = () => no(new DOMException("stopped", "AbortError")); if (s.aborted) f(); else s.addEventListener("abort", f, { once: true }); });

export class CallSession {
  readonly closed: Promise<void>;
  private all = new AbortController(); private turn?: AbortController; private replying: Promise<void> = Promise.resolve(); private hearing: Promise<void> = Promise.resolve();
  private vad: Vad; private player: Player; private history: Turn[] = []; private started = Date.now(); private over = false; private resolveClosed!: () => void;
  private talking = false; private thinking = false; private pending = 0; private idle?: NodeJS.Timeout; private limit?: NodeJS.Timeout; private nudged = false; private state = "";
  private turns = 0; private sttSeconds = 0; private ttsCharacters = 0; private replyMs: number[] = []; private sttFails = 0; private handedOff: string | null = null; private transferred = false;

  constructor(private link: Link, private d: CallDeps) {
    this.closed = new Promise((r) => (this.resolveClosed = r));
    this.vad = new Vad({ rate: link.rate, endSilenceMs: d.endSilenceMs });
    this.player = new Player(link, () => this.refresh());
  }
  start() {
    this.limit = setTimeout(() => void this.end("time_limit"), this.d.maxSeconds * 1000);
    this.run((s) => this.sayLine(this.d.greeting, s));
  }
  audio(pcm: Int16Array) {
    if (this.over) return;
    this.vad.strict = this.player.busy;
    for (const e of this.vad.push(pcm)) {
      if (e.type === "start") { this.talking = true; this.player.pause(); }
      else { this.talking = false; this.pending++; const at = Date.now() - this.d.endSilenceMs; this.hearing = this.hearing.then(() => this.heard(e.audio, at)).finally(() => { this.pending--; this.refresh(); }); }
      this.refresh();
    }
  }
  hangUp() { return this.end("caller_hung_up"); }

  private async heard(audio: Int16Array, at: number) {
    if (this.over) return;
    let text = "";
    try {
      this.sttSeconds += audio.length / this.link.rate;
      text = await this.d.listen({ pcm: audio, rate: this.link.rate }, this.all.signal); this.sttFails = 0;
    } catch (e) {
      if (this.over) return;
      this.d.log("error", "speech to text failed", { error: (e as Error).message });
      if (++this.sttFails >= 2) return this.giveUp("speech_error");
    }
    if (this.over) return;
    // A cough or a passing car: carry on from where we stopped.
    if (!/[\p{L}\p{N}]/u.test(text)) return void (this.talking || this.player.resume());
    this.nudged = false;
    this.turn?.abort(); this.player.pause(); await this.replying;
    if (this.over) return;
    this.player.drop();
    try {
      const id = await this.d.record("caller", text);
      this.history.push({ role: "user", content: text }); this.link.event?.({ type: "transcript", role: "caller", text });
      this.run((s) => this.reply(id, at, s));
    } catch (e) { this.d.log("error", "could not store what the caller said", { error: (e as Error).message }); void this.end("error"); }
  }

  /** Runs one turn of ours. Whatever happens, what the caller heard is stored. */
  private run(work: (s: AbortSignal) => Promise<EndReason | void>) {
    const ac = (this.turn = new AbortController()), signal = AbortSignal.any([ac.signal, this.all.signal]);
    this.replying = (async () => {
      let next: EndReason | void = undefined;
      try { next = await work(signal); await Promise.race([this.player.drained(), aborted(signal)]); }
      catch (e) { if (!signal.aborted) { this.d.log("error", "turn failed", { error: (e as Error).message }); next = "speech_error"; } }
      this.thinking = false;
      const said = this.player.takeHeard();
      if (said) {
        this.history.push({ role: "assistant", content: said });
        try { await this.d.record("agent", said); this.link.event?.({ type: "transcript", role: "agent", text: said }); }
        catch (e) { this.d.log("error", "could not store a reply", { error: (e as Error).message }); }
      }
      if (next && !signal.aborted) void this.end(next);
      this.refresh();
    })();
  }
  private async voice(text: string, signal: AbortSignal) {
    const c = await this.d.speak(text, signal);
    if (signal.aborted) return;
    this.ttsCharacters += text.length; this.player.add(text, resample(c.pcm, c.rate, this.link.rate));
  }
  private async sayLine(text: string, signal: AbortSignal) { const s = new Sentences(this.d.maxSentence); for (const x of [...s.push(text), ...s.end()]) await this.voice(x, signal); }

  private async reply(messageId: string, at: number, signal: AbortSignal): Promise<EndReason | void> {
    this.thinking = true; this.refresh();
    this.player.onFirst = () => { this.thinking = false; this.replyMs.push(Date.now() - at); this.refresh(); };
    const split = new Sentences(this.d.maxSentence);
    // Speech is made while the model is still writing, one sentence at a time and in order.
    let speech: Promise<void> = Promise.resolve(), any = false;
    const queue = (list: string[]) => { for (const x of list) { any = true; speech = speech.then(() => (signal.aborted ? undefined : this.voice(x, signal))); speech.catch(() => {}); } };
    // The runner keeps its history from the caller's first words. Some models refuse one that opens with a reply.
    const first = this.history.findIndex((t) => t.role === "user"), it = this.d.answer(this.history.slice(first), messageId, signal), stop = aborted(signal); stop.catch(() => {});
    let r: AgentResult;
    for (;;) { const n = await Promise.race([it.next(), stop]); if (n.done) { r = n.value; break; } queue(split.push(n.value.text)); }
    queue(split.end());
    if (r.status === "failed") { await this.trouble(signal); return "agent_unavailable"; }
    if (!any && r.text) queue([...split.push(r.text), ...split.end()]);
    if (r.status === "answered") this.turns++;
    await Promise.race([speech, stop]);
    if (r.handoff && !this.handedOff) {
      this.handedOff = r.handoff.reason;
      await this.d.handoff(r.handoff.reason).catch((e: Error) => this.d.log("error", "handoff failed", { error: e.message }));
      const l = LINES[this.d.language];
      if (this.d.canTransfer) { if (l) await this.voice(l.transfer, signal); this.transferred = true; return "agent_transfer"; }
      if (l && !any) await this.voice(l.handoff, signal);
    }
  }
  private async trouble(signal: AbortSignal) { const l = LINES[this.d.language]; if (l) await this.voice(l.trouble, signal).catch(() => {}); }
  private giveUp(reason: EndReason) { this.turn?.abort(); this.player.drop(); this.run(async (s) => { await this.trouble(s); return reason; }); }

  /** Works out what the caller should see, and starts or stops the quiet timer. */
  private refresh() {
    if (this.over) return;
    const s = this.player.busy && !this.player.isPaused ? "speaking" : this.thinking || this.pending ? "thinking" : "listening";
    if (s !== this.state) this.link.event?.({ type: "state", state: (this.state = s) as "listening" });
    clearTimeout(this.idle);
    if (s === "listening" && !this.talking) this.idle = setTimeout(() => this.quiet(), (this.d.idleSeconds ?? 12) * 1000);
  }
  private quiet() {
    const l = LINES[this.d.language], again = this.nudged; this.nudged = true;
    if (!l) { if (again) void this.end("caller_silent"); else this.refresh(); return; }
    this.run(async (s) => { await this.sayLine(again ? l.goodbye : l.stillThere, s); if (again) return "caller_silent"; });
  }

  async end(reason: EndReason) {
    if (this.over) return this.closed;
    this.over = true; clearTimeout(this.idle); clearTimeout(this.limit);
    const seconds = Math.ceil((Date.now() - this.started) / 1000);
    this.player.pause(); this.all.abort(); this.link.event?.({ type: "ended", reason });
    // A transfer happens when we let go of the stream, so everything is stored first.
    await this.replying.catch(() => {}); await this.hearing.catch(() => {}); this.player.drop();
    const n = this.replyMs.length;
    try {
      await this.d.finish({ reason, seconds, turns: this.turns, sttSeconds: Math.round(this.sttSeconds * 10) / 10, ttsCharacters: this.ttsCharacters, avgReplyMs: n ? Math.round(this.replyMs.reduce((a, b) => a + b, 0) / n) : null, handoff: this.handedOff, transferred: this.transferred && reason === "agent_transfer" });
    } catch (e) { this.d.log("error", "could not close the call", { error: (e as Error).message }); }
    this.link.close(); this.resolveClosed();
  }
}
