import type { Metadata } from "next";
import { Providers } from "@/components/providers";
import { config } from "@agentops/server";
import "./globals.css";
export const dynamic = "force-dynamic"; // every page is per user, and each needs its own CSP nonce
export const generateMetadata = (): Metadata => ({ title: config().PLATFORM_NAME, robots: { index: false } });
export default function Root({ children }: { children: React.ReactNode }) { return <html lang="en"><body><Providers>{children}</Providers></body></html>; }
