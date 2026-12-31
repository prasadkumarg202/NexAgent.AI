// The call engine on its own: audio, sentences and turn-taking, with stand-ins for the providers.
import { describe, expect, it } from "vitest";
import type { AgentEvent, AgentResult } from "../src/services/agent-runner";
import { fromBytes, muLawDecode, muLawEncode, readWav, resample, toBytes, Vad, wav } from "../src/voice/audio";
import { CallSession, type CallDeps, type CallEvent, type Summary } from "../src/voice/session";
import { Sentences, speakable } from "../src/voice/text";

const tone = (ms: number, rate: number, hz = 300, amp = 8000) => Int16Array.from({ length: (rate * ms) / 1000 }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const hiss = (ms: number, rate: number, amp = 60) => Int16Array.from({ length: (rate * ms) / 1000 }, (_, i) => amp * Math.sin(i * 12.9898) * Math.cos(i * 78.233));
const power = (p: Int16Array) => Math.sqrt(p.reduce((a, v) => a + v * v, 0) / p.length);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("audio", () => {
  it("matches the G.711 reference values and survives a round trip", () => {
    expect([...muLawEncode(Int16Array.from([0, -1, 32767, -32768, 1000, -1000]))]).toEqual([0xff, 0x7f, 0x80, 0x00, 0xce, 0x4e]);
    expect([...muLawDecode(Uint8Array.from([0xff, 0x80, 0x00]))]).toEqual([0, 32124, -32124]);
    for (let b = 0; b < 256; b++) if (b !== 0x7f) expect(muLawEncode(muLawDecode(Uint8Array.of(b)))[0]).toBe(b);
  });
  it("keeps speech and removes what 8 kHz can't carry", () => {
    const keep = resample(tone(200, 24000, 1000), 24000, 8000), alias = resample(tone(200, 24000, 7000), 24000, 8000);
    expect(keep.length).toBe(1600); expect(power(keep)).toBeGreaterThan(5000); expect(power(alias)).toBeLessThan(150);
  });
  it("reads WAV files, including streamed ones, and refuses others", () => {
    const p = tone(20, 8000), f = wav(p, 8000); expect(readWav(f)).toEqual({ pcm: p, rate: 8000 });
    f.writeUInt32LE(0xffffffff, 40); expect(readWav(f).pcm).toEqual(p);
    expect(() => readWav(Buffer.from("<html>not audio</html>".repeat(5)))).toThrow();
    expect(fromBytes(toBytes(p))).toEqual(p);
  });
  it("finds speech over line noise, whatever size the pieces are", () => {
    for (const size of [160, 333, 4000]) {
      const v = new Vad({ rate: 8000, endSilenceMs: 500 }), all = [hiss(1000, 8000), tone(600, 8000), hiss(900, 8000)].flatMap((x) => [...x]), ev = [];
      for (let i = 0; i < all.length; i += size) ev.push(...v.push(Int16Array.from(all.slice(i, i + size))));
      expect(ev.map((e) => e.type)).toEqual(["start", "end"]);
      const ms = (ev[1] as { audio: Int16Array }).audio.length / 8; expect(ms).toBeGreaterThan(1000); expect(ms).toBeLessThan(1700);
    }
    const v = new Vad({ rate: 8000, endSilenceMs: 500 }); expect(v.push(hiss(3000, 8000, 150))).toEqual([]);
    v.strict = true; expect(v.push(tone(200, 8000))).toEqual([]); // too short to interrupt
  });
});

describe("text for speaking", () => {
  it("drops formatting and links", () => { expect(speakable("**Hi** [our site](https://a.b/c)\n- `one`\n2. two https://x.y")).toBe("Hi our site one two"); });
  it("gives out sentences as they complete, and not at abbreviations or decimals", () => {
    const s = new Sentences(200); expect(s.push("Dr. Rao is in. The fee is Rs. 500.50 to")).toEqual(["Dr. Rao is in."]); expect(s.push("day. ")).toEqual(["The fee is Rs. 500.50 today."]); expect(s.end()).toEqual([]);
    const h = new Sentences(200); expect([...h.push("नमस्ते। आप कैसे हैं? "), ...h.end()]).toEqual(["नमस्ते।", "आप कैसे हैं?"]);
  });
  it("splits what is too long for a provider without losing words", () => {
    const t = "word ".repeat(100).trim() + ".", out = new Sentences(60).push(t + " "); expect(out.every((x) => x.length <= 60)).toBe(true); expect(out.join(" ")).toBe(t);
  });
});

type Script = (n: number) => { say?: string[]; result?: Partial<AgentResult>; hang?: boolean };
function setup(o: Partial<CallDeps> & { heard?: string[]; script?: Script; clipMs?: number } = {}) {
  const log: string[] = [], sent: number[] = [], events: CallEvent[] = [], histories: string[][] = []; let summary: Summary | undefined, n = 0, clears = 0, closed = 0; const heard = [...(o.heard ?? [])];
  const deps: CallDeps = {
    greeting: "Hello there.", language: "en", endSilenceMs: 300, maxSeconds: 60, canTransfer: false, maxSentence: 200, idleSeconds: 60,
    listen: async () => heard.shift() ?? "", speak: async () => ({ pcm: tone(o.clipMs ?? 60, 24000), rate: 24000 }),
    async *answer(h, _id, signal): AsyncGenerator<AgentEvent, AgentResult> {
      histories.push(h.map((t) => `${t.role}:${t.content}`)); const s = o.script?.(n++) ?? { say: ["Sure. ", "We open at nine."] };
      for (const text of s.say ?? []) yield { type: "text", text };
      if (s.hang) await new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))));
      return { status: "answered", text: (s.say ?? []).join(""), sources: [], handoff: null, usage: null, latencyMs: 1, ...s.result };
    },
    record: async (role, text) => { log.push(`${role}:${text}`); return crypto.randomUUID(); }, handoff: async (r) => { log.push(`handoff:${r}`); }, finish: async (s) => { expect(summary).toBeUndefined(); summary = s; }, log: () => {}, ...o,
  };
  const call = new CallSession({ rate: 8000, send: (p) => sent.push(p.length), clear: () => clears++, close: () => closed++, event: (e) => events.push(e) }, deps);
  const utter = async (ms = 300) => { call.audio(tone(ms, 8000)); call.audio(hiss(400, 8000)); await wait(10); };
  return { call, log, sent, events, histories, utter, get summary() { return summary; }, get clears() { return clears; }, get closed() { return closed; } };
}

describe("a call", () => {
  it("greets, answers in order, and stores what was said", async () => {
    const t = setup({ heard: ["When do you open?"] }); t.call.start(); await wait(120);
    await t.utter(); await wait(250); await t.call.hangUp();
    expect(t.log).toEqual(["agent:Hello there.", "caller:When do you open?", "agent:Sure. We open at nine."]);
    expect(t.histories).toEqual([["user:When do you open?"]]);
    expect(t.summary).toMatchObject({ reason: "caller_hung_up", turns: 1, handoff: null, ttsCharacters: 33 }); expect(t.summary!.avgReplyMs).toBeGreaterThanOrEqual(300); expect(t.summary!.avgReplyMs).toBeLessThan(500); expect(t.closed).toBe(1);
    expect(t.sent.every((n) => n % 160 === 0)).toBe(true);
  });
  it("stops at once when interrupted, and stores only what was heard", async () => {
    const t = setup({ heard: ["Tell me everything", "Stop"], clipMs: 1000, script: (n) => (n ? { say: ["Okay."] } : { say: ["First part. ", "Second part. ", "Third part."] }) });
    t.call.start(); await wait(1100); await t.utter(); await wait(1200);
    const before = t.sent.length; t.call.audio(tone(400, 8000)); expect(t.clears).toBeGreaterThan(0); await wait(200); expect(t.sent.length).toBe(before);
    t.call.audio(hiss(400, 8000)); await wait(1200); await t.call.hangUp();
    expect(t.log).toEqual(["agent:Hello there.", "caller:Tell me everything", "agent:First part.", "caller:Stop", "agent:Okay."]);
    expect(t.histories[1]).toEqual(["user:Tell me everything", "assistant:First part.", "user:Stop"]);
  });
  it("carries on after a noise that wasn't words", async () => {
    const t = setup({ heard: ["Go on", ""], clipMs: 500, script: () => ({ say: ["One is here. ", "Two is here."] }) });
    t.call.start(); await wait(600); await t.utter(); await wait(150); await t.utter(500); await wait(1300); await t.call.hangUp();
    expect(t.log.at(-1)).toBe("agent:One is here. Two is here."); expect(t.histories).toHaveLength(1);
  });
  it("cancels a slow answer when the caller adds something", async () => {
    const t = setup({ heard: ["I want to", "book a table"], script: (n) => (n ? { say: ["Booked."] } : { hang: true }) });
    t.call.start(); await wait(100); await t.utter(); await t.utter(); await wait(200); await t.call.hangUp();
    expect(t.histories[1]).toEqual(["user:I want to", "user:book a table"]); expect(t.log.at(-1)).toBe("agent:Booked."); expect(t.summary!.turns).toBe(1);
  });
  it("speaks a fallback reply but doesn't count it as answered", async () => {
    const t = setup({ heard: ["Hi"], script: () => ({ result: { status: "fallback", text: "I can't check that now." } }) });
    t.call.start(); await wait(100); await t.utter(); await wait(200); await t.call.hangUp();
    expect(t.log.at(-1)).toBe("agent:I can't check that now."); expect(t.summary!.turns).toBe(0);
  });
  it("puts the caller through after saying so, when a number is set", async () => {
    const s: Script = () => ({ say: ["Of course."], result: { handoff: { reason: "Asked for a person" } } });
    const t = setup({ heard: ["Get me a human"], canTransfer: true, script: s }); t.call.start(); await wait(100); await t.utter(); await t.call.closed;
    expect(t.log.slice(-2)).toEqual(["handoff:Asked for a person", "agent:Of course. I'll put you through to someone now."]); expect(t.summary).toMatchObject({ reason: "agent_transfer", transferred: true });
    const u = setup({ heard: ["Get me a human"], script: s }); u.call.start(); await wait(100); await u.utter(); await wait(200); expect(u.summary).toBeUndefined(); await u.call.hangUp(); expect(u.summary).toMatchObject({ transferred: false, handoff: "Asked for a person" });
  });
  it("ends the call with an apology when the agent isn't available or can't hear", async () => {
    const t = setup({ heard: ["Hi"], script: () => ({ result: { status: "failed" } }) }); t.call.start(); await wait(100); await t.utter(); await t.call.closed;
    expect(t.log.at(-1)).toMatch(/^agent:Sorry/); expect(t.summary).toMatchObject({ reason: "agent_unavailable", turns: 0 });
    const u = setup({ listen: async () => { throw new Error("503"); } }); u.call.start(); await wait(100); await u.utter(); await u.utter(); await u.call.closed; expect(u.summary!.reason).toBe("speech_error");
    const v = setup({ speak: async () => { throw new Error("503"); } }); v.call.start(); await v.call.closed; expect(v.summary!.reason).toBe("speech_error");
  });
  it("asks a silent caller once, then ends the call, and never runs past the limit", async () => {
    const t = setup({ idleSeconds: 0.1 }); t.call.start(); await t.call.closed;
    expect(t.log).toEqual(["agent:Hello there.", "agent:Are you still there?", expect.stringMatching(/Goodbye/)]); expect(t.summary!.reason).toBe("caller_silent");
    const u = setup({ maxSeconds: 0.2, clipMs: 5000 }); u.call.start(); await u.call.closed; expect(u.summary!.reason).toBe("time_limit"); expect(u.sent.length).toBeLessThan(10);
  });
  it("closes once, whoever ends it first", async () => { const t = setup(); t.call.start(); await Promise.all([t.call.hangUp(), t.call.end("shutdown"), t.call.hangUp()]); expect(t.closed).toBe(1); });
});
