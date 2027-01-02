import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  APP_URL: z.url().default("http://localhost:3000"),
  PLATFORM_NAME: z.string().default("NexAgent AI"),
  /** Shown at the foot of the home page. Leave empty to show nothing. */
  CONTACT_EMAIL: z.email().optional(),
  CONTACT_WHATSAPP: z.string().regex(/^\+\d{8,15}$/, "must be + and the country code, then digits only").optional(),
  DATABASE_URL_APP: z.string().min(1),
  DATABASE_URL_AUTH: z.string().min(1),
  DATABASE_URL_RUNTIME: z.string().min(1),
  /** 32 random bytes in base64. Encrypts AI keys and channel credentials. Losing it means entering them all again. */
  SECRETS_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes in base64"),
  REDIS_URL: z.string().min(1),
  /** Our own speech service, for example http://speech:8000/v1. Without it, every voice agent needs a speech provider. */
  SPEECH_URL: z.url().optional(),
  /** Where browsers and phone companies open audio streams. Only for development: normally it is APP_URL. */
  VOICE_URL: z.url().optional(),
  /** Set only when a proxy you control always overwrites this header. */
  CLIENT_IP_HEADER: z.string().default("x-forwarded-for"),
  SMTP_URL: z.string().optional(),
  /** Shared with Traefik, which reads the list of agency domains. Leave empty with Caddy. */
  DOMAIN_CONFIG_TOKEN: z.string().min(16).optional(),
  TRAEFIK_RESOLVER: z.string().default("letsencrypt"),
  TRAEFIK_ENTRYPOINT: z.string().default("websecure"),
  /** The Python service that reads documents and makes embeddings. Without it, search uses words only. */
  AI_SERVICE_URL: z.url().optional(),
  AI_SERVICE_TOKEN: z.string().optional(),
});
export type Config = z.infer<typeof schema>;

let cached: Config | undefined;
/** Read lazily, so building the app needs no secrets. */
export function config(): Config {
  if (cached) return cached;
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ""));
  const r = schema.safeParse(env);
  if (!r.success) throw new Error("Invalid environment: " + r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
  return (cached = r.data);
}
export const isSecure = () => config().APP_URL.startsWith("https://");
/** The same site on another host name, keeping the scheme and port. */
export function urlOn(host?: string | null) {
  if (!host) return config().APP_URL.replace(/\/$/, "");
  const u = new URL(config().APP_URL);
  return `${u.protocol}//${host}${u.port ? ":" + u.port : ""}`;
}
