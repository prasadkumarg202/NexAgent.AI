"use client";
import { Mic, PhoneOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Button, Panel } from "../ui";
import { reason } from "./words";

type Phase = "idle" | "connecting" | "listening" | "thinking" | "speaking";
const SAY: Record<Phase, string> = { idle: "", connecting: "Connecting…", listening: "Listening. Speak now.", thinking: "Working out a reply…", speaking: "The agent is speaking. You can interrupt." };
const RATE = 16000;

/** Holds the microphone, the speaker and the connection of one call. */
async function dial(agentId: string, on: { event(e: any): void; closed(): void }, signal: AbortSignal) {
  const undo: (() => void)[] = [], stop = () => { while (undo.length) undo.pop()!(); };
  signal.addEventListener("abort", stop);
  try {
    if (!navigator.mediaDevices) throw new Error("Calls need a secure (https) address.");
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }).catch((e: Error) => { throw new Error(e.name === "NotAllowedError" ? "Allow the microphone for this site, then try again." : "No working microphone was found."); });
    undo.push(() => mic.getTracks().forEach((t) => t.stop()));
    const input = new AudioContext(), output = new AudioContext({ sampleRate: RATE });
    undo.push(() => { void input.close(); void output.close(); });
    await input.audioWorklet.addModule("/voice-mic.js");
    const t = await api("POST", `/agents/${agentId}/voice/browser-call`);
    signal.throwIfAborted();
    const url = new URL(t.url, location.href); url.protocol = url.protocol.replace("http", "ws");
    const ws = new WebSocket(url); ws.binaryType = "arraybuffer";
    undo.push(() => ws.close(1000));

    const node = new AudioWorkletNode(input, "voice-mic", { numberOfOutputs: 0 });
    node.port.onmessage = (e) => { if (ws.readyState === WebSocket.OPEN) ws.send(e.data); };
    ws.onopen = () => { ws.send(JSON.stringify({ type: "start", ticket: t.ticket })); input.createMediaStreamSource(mic).connect(node); };

    let next = 0; const playing = new Set<AudioBufferSourceNode>();
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        const m = JSON.parse(e.data);
        if (m.type === "clear") { playing.forEach((s) => s.stop()); playing.clear(); next = 0; } else on.event(m);
        return;
      }
      const pcm = new Int16Array(e.data); if (!pcm.length) return;
      const buf = output.createBuffer(1, pcm.length, RATE), ch = buf.getChannelData(0); pcm.forEach((v, i) => { ch[i] = v / 32768; });
      const s = output.createBufferSource(); s.buffer = buf; s.connect(output.destination); s.onended = () => playing.delete(s); playing.add(s);
      // A short lead hides small delays on the network.
      if (next < output.currentTime) next = output.currentTime + 0.06;
      s.start(next); next += buf.duration;
    };
    ws.onclose = () => { stop(); on.closed(); };
  } catch (e) { stop(); throw e; }
}

export function TestCall({ agentId, blocker }: { agentId: string; blocker: string | null }) {
  const router = useRouter(), [phase, setPhase] = useState<Phase>("idle"), [lines, setLines] = useState<{ role: string; text: string }[]>([]), [note, setNote] = useState("");
  const call = useRef<AbortController | null>(null), log = useRef<HTMLOListElement>(null);
  useEffect(() => () => call.current?.abort(), []);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [lines]);
  const start = async () => {
    const c = new AbortController(); call.current = c; let why = "";
    setPhase("connecting"); setLines([]); setNote("");
    try {
      await dial(agentId, {
        event: (e) => { if (e.type === "state") setPhase(e.state); if (e.type === "transcript") setLines((l) => [...l, { role: e.role, text: e.text }]); if (e.type === "ended") why = reason(e.reason); },
        closed: () => { if (c.signal.aborted && !why) return; setPhase("idle"); setNote(why || "The call couldn't be connected. The voice service may be off or busy."); router.refresh(); },
      }, c.signal);
    } catch (e) { setPhase("idle"); if (!c.signal.aborted) setNote((e as Error).message); }
  };
  const hangUp = () => { call.current?.abort(); setPhase("idle"); setNote("You ended the call."); setTimeout(() => router.refresh(), 800); };
  return <Panel title="Test call"><div className="space-y-4 p-5">
    <p className="text-soft">Talk to the agent from this browser. It uses your plan&apos;s voice minutes, as a real call would.</p>
    {blocker ? <p className="rounded-md bg-warn-bg px-3 py-2 text-sm text-warn">{blocker}</p>
      : phase === "idle" ? <Button onClick={() => void start()}><Mic aria-hidden className="size-4" />Start test call</Button> : <Button variant="danger" onClick={hangUp}><PhoneOff aria-hidden className="size-4" />End call</Button>}
    <p role="status" className="min-h-5 text-sm font-medium">{phase === "idle" ? note : SAY[phase]}</p>
    {lines.length > 0 && <Transcript ref={log} lines={lines} />}
  </div></Panel>;
}
export function Transcript({ lines, ref, className = "max-h-80 overflow-y-auto" }: { lines: { role: string; text: string }[]; ref?: React.Ref<HTMLOListElement>; className?: string }) {
  return <ol ref={ref} aria-label="What was said" className={`${className} space-y-3`}>{lines.map((l, i) => <li key={i}><p className="text-sm text-soft">{l.role === "caller" ? "Caller" : l.role === "agent" ? "Agent" : "Note"}</p><p className="break-words">{l.text}</p></li>)}</ol>;
}
