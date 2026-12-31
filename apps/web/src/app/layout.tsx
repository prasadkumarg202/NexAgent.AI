import type { Metadata } from "next";
import { brandMeta } from "@/lib/brand-meta";
import { brandStyle, site, siteBrand } from "@/lib/session";
import { Providers } from "@/components/providers";
import "./globals.css";
export const dynamic = "force-dynamic"; // every page is per user, and each needs its own CSP nonce
// Neutral on purpose: pages shared with agencies and customers must not show the platform name.
export async function generateMetadata(): Promise<Metadata> { const s = await site(); return { title: "Your account", ...(s?.kind === "agency" ? await brandMeta(s.slug) : {}), robots: { index: false } }; }
export default async function Root({ children }: { children: React.ReactNode }) {
  const s = await site(), b = await siteBrand();
  return <html lang="en"><body style={b ? brandStyle(b.primary_color) : undefined}><Providers>{s ? children : <main className="grid min-h-dvh place-items-center px-4 text-center"><div><h1 className="text-2xl font-semibold">Nothing is set up at this address</h1><p className="mt-1 text-soft">Check the address, or ask whoever gave it to you.</p></div></main>}</Providers></body></html>;
}
