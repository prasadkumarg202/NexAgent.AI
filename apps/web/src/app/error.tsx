"use client";
import { Button } from "@/components/ui";
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) { return <main className="grid min-h-[70dvh] place-items-center px-4 text-center"><div><h1 className="text-2xl font-semibold">This page didn&apos;t load</h1><p className="mt-1 mb-5 text-soft">Something went wrong on our side. Nothing you saved is lost.</p><Button onClick={reset}>Try again</Button></div></main>; }
