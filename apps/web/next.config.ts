import type { NextConfig } from "next";
import { join } from "node:path";
const root = join(import.meta.dirname, "../..");
export default {
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  poweredByHeader: false,
  serverExternalPackages: ["pg", "@node-rs/argon2", "ioredis", "imapflow", "mailparser", "nodemailer"],
  headers: async () => [{ source: "/(.*)", headers: [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "same-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
    { key: "Strict-Transport-Security", value: "max-age=31536000" },
  ] }],
} satisfies NextConfig;
