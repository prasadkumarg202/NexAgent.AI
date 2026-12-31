import Link from "next/link";
import { button } from "@/components/ui";
export default function NotFound() { return <main className="grid min-h-[70dvh] place-items-center px-4 text-center"><div><h1 className="text-2xl font-semibold">Page not found</h1><p className="mt-1 mb-5 text-soft">It may have moved, or you may not have access to it.</p><Link href="/" className={button()}>Go to your dashboard</Link></div></main>; }
