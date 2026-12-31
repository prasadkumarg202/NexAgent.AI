import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  APP_URL: z.url().default("http://localhost:3000"),
  PLATFORM_NAME: z.string().default("AgentOps AI"),
  DATABASE_URL_APP: z.string().min(1),
  DATABASE_URL_AUTH: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** Set only when a proxy you control always overwrites this header. */
  CLIENT_IP_HEADER: z.string().default("x-forwarded-for"),
  SMTP_URL: z.string().optional(),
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
