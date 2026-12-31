import type { Metadata } from "next";
import { headers } from "next/headers";
import { cache } from "react";
import { widget } from "@agentops/server";
import { VisitorChat } from "@/components/chat/visitor-chat";
import { pickLang, words } from "@/lib/chat-words";
import { brandStyle } from "@/lib/session";
const get = cache(widget.liveWidget);
export async function generateMetadata({ params }: PageProps<"/widget/[agentId]">): Promise<Metadata> { return { title: (await get((await params).agentId))?.title ?? "Chat" }; }
export default async function Page({ params }: PageProps<"/widget/[agentId]">) {
  const w = await get((await params).agentId), lang = pickLang(w?.language ?? "auto", (await headers()).get("accept-language") ?? "en");
  if (!w) return <main className="grid min-h-dvh place-items-center p-6 text-center" lang={lang}><p>{words(lang).unavailable}</p></main>;
  return <div style={brandStyle(w.color)} lang={lang}><VisitorChat config={widget.publicConfig(w)} lang={lang} /></div>;
}
