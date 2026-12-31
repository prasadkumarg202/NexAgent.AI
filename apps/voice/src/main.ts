// Runs calls. It is its own process, so a web release never cuts a call off and calls never slow the website.
import { voiceServer } from "@agentops/server/voice-server";

const port = Number(process.env.PORT ?? 3001), maxCalls = Number(process.env.VOICE_MAX_CALLS || 4);
if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new Error("VOICE_MAX_CALLS must be a whole number above 0");
const server = voiceServer({ maxCalls });
server.http.listen(port, () => console.log(JSON.stringify({ level: "info", msg: "voice ready", port, maxCalls })));
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, async () => { await server.close().catch(() => {}); process.exit(0); });
