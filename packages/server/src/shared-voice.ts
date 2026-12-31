// Validation and choices for voice, used by the API and the browser.
import { z } from "zod";

const e164 = z.string().trim().transform((v) => v.replace(/[\s()-]/g, "")).pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, "Use the full number with country code, like +919876543210."));
const optionalId = z.union([z.literal(""), z.uuid()]).nullish().transform((v) => v || null);
const optional = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");

/** Languages a call can be held in. `builtin` marks the ones our own server can speak. */
export const VOICE_LANGUAGES = [
  { code: "en", name: "English", builtin: true }, { code: "hi", name: "Hindi", builtin: true }, { code: "te", name: "Telugu", builtin: false }, { code: "ta", name: "Tamil", builtin: false }, { code: "kn", name: "Kannada", builtin: false },
  { code: "ml", name: "Malayalam", builtin: false }, { code: "mr", name: "Marathi", builtin: false }, { code: "bn", name: "Bengali", builtin: false }, { code: "gu", name: "Gujarati", builtin: false }, { code: "pa", name: "Punjabi", builtin: false }, { code: "or", name: "Odia", builtin: false },
] as const;
export const BUILTIN_VOICES: Record<string, [string, string][]> = {
  en: [["af_heart", "Heart, American woman"], ["af_bella", "Bella, American woman"], ["am_michael", "Michael, American man"], ["bf_emma", "Emma, British woman"], ["bm_george", "George, British man"]],
  hi: [["hf_alpha", "Alpha, Hindi woman"], ["hf_beta", "Beta, Hindi woman"], ["hm_omega", "Omega, Hindi man"], ["hm_psi", "Psi, Hindi man"]],
};
export const SPEECH_KINDS = { groq: "Groq", openai: "OpenAI", sarvam: "Sarvam" } as const;

export const VoiceSettings = z.object({
  enabled: z.boolean(), language: z.enum(VOICE_LANGUAGES.map((l) => l.code) as [string, ...string[]]),
  greeting: z.string().trim().min(2, "Write what the agent says first.").max(500),
  sttConnectionId: optionalId, sttModel: optional(120), ttsConnectionId: optionalId, ttsModel: optional(120),
  voice: z.string().trim().min(1, "Choose a voice.").max(80), speed: z.number().min(0.5).max(2),
  endSilenceMs: z.int().min(300).max(2000), maxCallSeconds: z.int().min(30).max(3600),
  transferNumber: z.union([z.literal(""), e164]).nullish().transform((v) => v || null),
  callFrom: time, callUntil: time, timezone: z.string().min(1).max(60),
}).refine((s) => s.callFrom < s.callUntil, { path: ["callUntil"], message: "Must be later than the start." })
  .refine((s) => s.ttsConnectionId || BUILTIN_VOICES[s.language]?.some(([v]) => v === s.voice), { path: ["voice"], message: "Our own server doesn't have that voice in this language. Choose another, or use a speech provider." });

export const NewVoiceConnection = z.object({
  kind: z.enum(["groq", "openai", "sarvam", "twilio"]), name: z.string().trim().min(2, "Enter at least 2 characters.").max(80),
  accountId: optional(40), secret: z.string().trim().min(16, "That key looks too short.").max(300), shared: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).default(false),
}).refine((c) => (c.kind === "twilio") === !!c.accountId, { path: ["accountId"], message: "Twilio needs an Account SID, and other providers don't." })
  .refine((c) => !c.accountId || /^AC[0-9a-f]{32}$/.test(c.accountId), { path: ["accountId"], message: "A Twilio Account SID starts with AC and has 34 characters." });
export const NewVoiceNumber = z.object({ agentId: z.uuid("Choose an agent."), e164, carrier: z.enum(["twilio", "exotel"]), connectionId: optionalId })
  .refine((n) => (n.carrier === "twilio") === !!n.connectionId, { path: ["connectionId"], message: "Choose the Twilio connection. Exotel doesn't use one." });
export const NewVoiceConsent = z.object({
  phone: e164, person: z.string().trim().min(2, "Enter their name.").max(120), purpose: z.string().trim().min(5, "Say what they agreed to be called about.").max(300),
  evidence: z.string().trim().min(5, "Say how they agreed, and where the record is.").max(500), givenAt: z.iso.date("Enter the date they agreed."),
});
export const NewOutboundCall = z.object({ numberId: z.uuid("Choose a number to call from."), consentId: z.uuid("Choose who to call.") });
