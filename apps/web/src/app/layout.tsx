import type { Metadata } from "next";
import { Providers } from "@/components/providers";
import "./globals.css";
export const dynamic = "force-dynamic"; // every page is per user, and each needs its own CSP nonce
// Neutral on purpose: pages shared with agencies and customers must not show the platform name.
export const metadata: Metadata = { title: "Your account", robots: { index: false } };
export default function Root({ children }: { children: React.ReactNode }) { return <html lang="en"><body><Providers>{children}</Providers></body></html>; }
