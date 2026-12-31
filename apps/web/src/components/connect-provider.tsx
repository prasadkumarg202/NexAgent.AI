"use client";
import { PROVIDER_KINDS, PROVIDERS, type OrgType, type ProviderKind } from "@agentops/server/shared";
import { useState } from "react";
import { Form } from "./form";
import { cn, Panel } from "./ui";
export function ConnectProvider({ orgId, type, below }: { orgId: string; type: OrgType; below: string }) {
  const [kind, setKind] = useState<ProviderKind | null>(null), p = kind && PROVIDERS[kind];
  return <Panel title="Connect a provider"><div className="p-5">
    <div role="radiogroup" aria-label="Provider" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{PROVIDER_KINDS.filter((k) => type === "platform" || PROVIDERS[k].baseUrl).map((k) =>
      <button key={k} type="button" role="radio" aria-checked={k === kind} onClick={() => setKind(k)} className={cn("flex flex-col rounded-md border p-3 text-left", k === kind ? "border-brand bg-tint" : "border-line hover:bg-paper")}><span className="block font-semibold">{PROVIDERS[k].name}</span><span className="block text-sm text-soft">{PROVIDERS[k].note}</span></button>)}</div>
    {p && <div className="mt-6 max-w-xl">{p.keyUrl && <p className="mb-4 text-sm">Get a key from <a className="underline" href={p.keyUrl} target="_blank" rel="noreferrer">{new URL(p.keyUrl).host}</a>, then paste it here. We check it before saving, store it encrypted and never show it again.</p>}
      <Form key={kind} onDone={() => setKind(null)} spec={{ schema: "NewProvider", method: "POST", url: `/orgs/${orgId}/providers`, submit: "Check and connect", done: `${p.name} connected`, fields: [
        { name: "kind", label: "", type: "hidden", value: kind }, { name: "name", label: "Name to show", value: p.name },
        ...(p.baseUrl ? [] : [{ name: "baseUrl", label: "Address", value: kind === "ollama" ? "http://ollama:11434/v1" : "", hint: "The part before /chat/completions." }]),
        { name: "key", label: "API key", type: "password", optional: !p.baseUrl },
        ...(type === "customer" ? [] : [{ name: "shared", label: `Share with ${below}`, type: "checkbox" as const, value: true, hint: "They can use its models, but never see the key. You pay the provider." }]),
      ] }} /></div>}
  </div></Panel>;
}
