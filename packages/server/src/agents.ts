// Agent settings, AI provider presets and starters. Used by the API and the browser, so no server imports here.
import { z } from "zod";

const name = z.string().trim().min(2, "Enter at least 2 characters.").max(120);
const line = (max: number) => z.string().trim().max(max);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:30.");
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const isZone = (v: string) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } };

export const AgentConfig = z.object({
  instructions: z.string().trim().min(20, "Write at least a sentence on what this agent does.").max(20_000),
  personality: line(500).default("Friendly, clear and brief."),
  /** "auto" answers in the visitor's own language. */
  language: line(60).min(1).default("auto"),
  greeting: line(500).default("Hello! How can I help?"),
  /** Null tries every available model, your own first. */
  modelId: z.uuid().nullable().default(null),
  fallbackModelIds: z.array(z.uuid()).max(4).default([]),
  temperature: z.number().min(0).max(1.5).default(0.3),
  maxOutputTokens: z.int().min(50).max(4000).default(500),
  historyMessages: z.int().min(1).max(50).default(12),
  timeoutSec: z.int().min(5).max(120).default(25),
  fallbackMessage: line(500).min(1, "Write what visitors see when the AI can't answer.").default("Sorry, I can't answer right now. Please try again shortly."),
  handoff: z.object({ enabled: z.boolean(), when: line(1000) }).default({ enabled: true, when: "The visitor asks for a person, is upset, or needs something you can't do." }),
  knowledge: z.object({
    baseIds: z.array(z.uuid()).max(20),
    topK: z.int().min(1).max(12),
    /** Refuse to answer facts that aren't in the knowledge. */
    strict: z.boolean(),
  }).default({ baseIds: [], topK: 5, strict: true }),
  hours: z.object({
    enabled: z.boolean(),
    timezone: z.string().refine(isZone, "Choose a time zone."),
    days: z.array(z.object({ day: z.enum(DAYS), from: time, to: time }).refine((d) => d.from < d.to, { path: ["to"], message: "Closing time must be after opening time." })).max(21),
    /** answer: the AI still replies and knows the team is away. message: only closedMessage is sent. */
    whenClosed: z.enum(["answer", "message"]),
    closedMessage: line(500),
  }).default({ enabled: false, timezone: "Asia/Kolkata", days: DAYS.slice(0, 6).map((day) => ({ day, from: "09:00", to: "18:00" })), whenClosed: "answer", closedMessage: "We're closed now. Leave your question and we'll reply when we open." }),
  repliesPerHour: z.int().min(1).max(1000).default(60),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

const S = (role: string, does: string) => `You are ${role} for our business.\n\nWhat you do:\n${does.split("; ").map((d) => `- ${d[0]!.toUpperCase()}${d.slice(1)}.`).join("\n")}\n\nAbout our business:\n- `;
export const AGENT_TYPES: Record<string, { name: string; about: string; instructions: string }> = {
  support: { name: "Customer support", about: "Answers questions and solves common problems", instructions: S("the customer support assistant", "answer questions about our products and services; help people fix common problems, one step at a time; ask for an order or account reference when you need one") },
  sales: { name: "Sales", about: "Explains products and helps people choose", instructions: S("the sales assistant", "find out what the person needs with one question at a time; recommend what fits and say why; give prices only when they are in our knowledge") },
  leads: { name: "Lead generation", about: "Collects details from interested visitors", instructions: S("the enquiries assistant", "answer the visitor's question first; then ask for their name, phone or email and what they need, one at a time; confirm the details back to them") },
  website: { name: "Website chatbot", about: "Greets visitors and points them to the right place", instructions: S("the website assistant", "greet visitors and answer questions about us; point people to the right page or person; keep replies to a few sentences") },
  whatsapp: { name: "WhatsApp", about: "Short replies that suit a phone", instructions: S("the WhatsApp assistant", "reply in one or two short sentences; use plain text without tables or headings; ask one question at a time") },
  receptionist: { name: "Voice receptionist", about: "Speaks with callers and takes messages", instructions: S("the receptionist who answers the phone", "find out who is calling and why; answer common questions in one or two spoken sentences; take a message with a name and number, and read the number back") },
  booking: { name: "Appointment booking", about: "Collects what is needed to book a visit", instructions: S("the appointments assistant", "ask which service, day and time suits the person; collect their name and phone number; say that the team will confirm the appointment, and never promise a slot yourself") },
  realestate: { name: "Real estate", about: "Matches people to properties", instructions: S("the property assistant", "ask about budget, area, size and whether they want to buy or rent; describe only properties in our knowledge; offer to arrange a site visit with the team") },
  recruitment: { name: "Recruitment", about: "Answers candidates and screens the basics", instructions: S("the recruitment assistant", "answer questions about open roles; ask about experience, notice period and location; never ask about age, religion, caste, marital status, pregnancy or health") },
  ecommerce: { name: "E-commerce support", about: "Helps with products, delivery and returns", instructions: S("the online shop's assistant", "answer questions about products, delivery, returns and payment; ask for the order number when the question is about an order; never say an order has shipped or been refunded unless our knowledge says so") },
  helpdesk: { name: "IT helpdesk", about: "Walks staff through fixes", instructions: S("the IT helpdesk assistant", "ask which device and what error appears; give one step at a time and wait for the result; never ask for a password or a one-time code") },
  dba: { name: "SQL Server DBA assistant", about: "Explains and drafts T-SQL", instructions: S("the SQL Server DBA assistant", "explain errors, plans and settings; write T-SQL with a note on what it changes; warn before anything that deletes data, locks tables or restarts a service, and say to test it and back up first") },
  documents: { name: "Document processing", about: "Finds and summarises facts in your files", instructions: S("the document assistant", "answer from the documents in our knowledge and name the one you used; quote amounts and dates exactly; say so when a document doesn't contain the answer") },
  custom: { name: "Custom", about: "Start from a blank page", instructions: "You are the assistant for our business.\n\nWhat you do:\n- " },
};
export const starterConfig = (type: string): AgentConfig => AgentConfig.parse({ instructions: AGENT_TYPES[type]!.instructions });

export const NewAgent = z.object({ name, type: z.enum(Object.keys(AGENT_TYPES) as [string, ...string[]]) });
export const EditAgent = z.object({ name: name.optional(), config: AgentConfig.optional(), status: z.enum(["published", "paused"]).optional() });
export const TestAgent = z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(8000) })).min(1).max(50), versionId: z.uuid().optional() })
  .refine((v) => v.messages.at(-1)!.role === "user", { path: ["messages"], message: "End with a message from the visitor." });

// ---- AI providers. Prices are US dollar micros per million tokens, checked on 31 December 2026.
export const PROVIDER_KINDS = ["groq", "openrouter", "gemini", "deepseek", "openai", "anthropic", "ollama", "custom"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];
interface Preset { name: string; baseUrl: string | null; note: string; keyUrl?: string; models: [id: string, label: string, input: number, output: number][] }
export const PROVIDERS: Record<ProviderKind, Preset> = {
  groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys", note: "Free and very fast. About 100 replies a day on the free tier.",
    models: [["openai/gpt-oss-120b", "GPT-OSS 120B", 0, 0], ["openai/gpt-oss-20b", "GPT-OSS 20B", 0, 0], ["qwen/qwen3.8-27b", "Qwen 3.8 27B", 0, 0]] },
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys", note: "Many free models. 50 free replies a day, or 1,000 after a one-off $10 top-up.",
    models: [["openrouter/free", "Best free model available", 0, 0], ["google/gemma-4-26b-a4b-it:free", "Gemma 4 26B", 0, 0], ["z-ai/glm-5.3:free", "GLM 5.3", 0, 0]] },
  gemini: { name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyUrl: "https://aistudio.google.com/apikey", note: "Has a free tier, but Google may use free-tier messages to improve its products. Use a paid key for customers' data.",
    models: [["gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", 300_000, 2_500_000], ["gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", 250_000, 1_500_000]] },
  deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com", keyUrl: "https://platform.deepseek.com/api_keys", note: "Low-cost paid models. Prices shown are the busy-hour rates.",
    models: [["deepseek-flash", "DeepSeek Flash", 300_000, 1_200_000], ["deepseek-v4-pro", "DeepSeek V4 Pro", 1_320_000, 3_960_000]] },
  openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys", note: "Paid. Add the models you want and their prices after saving.", models: [] },
  anthropic: { name: "Anthropic Claude", baseUrl: "https://api.anthropic.com", keyUrl: "https://platform.claude.com/settings/keys", note: "Paid.",
    models: [["claude-haiku-5-5", "Claude Haiku 5.5", 100_000, 500_000], ["claude-opus-5-6", "Claude Opus 5.6", 4_000_000, 20_000_000]] },
  ollama: { name: "Ollama on your server", baseUrl: null, note: "Free and private. Replies are slow without a graphics card.", models: [] },
  custom: { name: "Other (OpenAI-compatible)", baseUrl: null, note: "Any service with an OpenAI-style address.", models: [] },
};
const price = z.int().min(0).max(1_000_000_000);
export const NewProvider = z.object({
  kind: z.enum(PROVIDER_KINDS), name: z.string().trim().max(80).default(""), key: z.string().trim().max(500).default(""),
  baseUrl: z.union([z.literal(""), z.url({ protocol: /^https?$/, error: "Enter an address that starts with http:// or https://." }).max(300)]).default(""),
  shared: z.boolean().default(false),
}).superRefine((p, x) => {
  if (PROVIDERS[p.kind].baseUrl === null) { if (!p.baseUrl) x.addIssue({ code: "custom", path: ["baseUrl"], message: "Enter the address." }); }
  else if (p.key.length < 10) x.addIssue({ code: "custom", path: ["key"], message: "Paste the API key." });
});
export const EditProvider = z.object({ enabled: z.boolean().optional(), shared: z.boolean().optional(), key: z.string().trim().min(10, "Paste the API key.").max(500).optional() });
export const NewModel = z.object({ model: z.string().trim().min(1, "Enter the model's ID.").max(200), label: z.string().trim().max(120).default(""), inputUsdMicros: price.default(0), outputUsdMicros: price.default(0) });
export const EditModel = z.object({ enabled: z.boolean().optional(), inputUsdMicros: price.optional(), outputUsdMicros: price.optional() });

// ---- knowledge
export const FILE_TYPES = ["pdf", "docx", "xlsx", "csv", "txt", "md"] as const;
export const NewKnowledge = z.object({ name });
const webUrl = z.string().trim().transform((v) => (/^[a-z]+:\/\//i.test(v) ? v : `https://${v}`)).pipe(z.url({ protocol: /^https?$/, hostname: z.regexes.domain, error: "Enter a web address like https://example.com." }).max(2000));
export const NewText = z.object({ title: z.string().trim().min(1, "Enter a title.").max(300), text: z.string().trim().min(1, "Enter the text.").max(80_000, "Use a file for text this long.") });
export const NewPages = z.object({ url: webUrl, source: z.enum(["page", "website", "sitemap"]), maxPages: z.int().min(1, "Enter 1 to 200.").max(200, "Enter 1 to 200.").nullish().transform((v) => v ?? 25) });
export const SearchKnowledge = z.object({ q: z.string().trim().min(2, "Enter a question.").max(1000) });
