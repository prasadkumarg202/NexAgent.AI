"use client";
import { Activity, BookOpenText, Bot, Building2, CalendarDays, ContactRound, ChevronsUpDown, Cpu, CreditCard, FileText, Globe, History, Inbox, KanbanSquare, Landmark, LayoutDashboard, LogOut, Menu, MessagesSquare, Palette, Phone, Receipt, Ticket, UserPlus, UserRound, Users, Workflow, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { cn } from "./ui";
const ICONS = { dashboard: LayoutDashboard, accounts: Building2, plans: Receipt, team: Users, branding: Palette, billing: CreditCard, audit: History, inbox: Inbox, website: Globe, voice: Phone, usage: Activity, invoices: FileText, payments: Landmark, agents: Bot, knowledge: BookOpenText, models: Cpu, contacts: ContactRound, leads: KanbanSquare, appointments: CalendarDays, workflows: Workflow, channels: MessagesSquare, tickets: Ticket, signups: UserPlus };
export interface NavItem { href: string; label: string; icon: keyof typeof ICONS; /** Things waiting for an answer. */ count?: number }

export function Shell({ brand, logo, account, role, items, user, signOutTo, canSwitch, children }: { brand: string; logo: string | null; account?: string; role: string; items: NavItem[]; user: { name: string; email: string }; signOutTo: string; canSwitch: boolean; children: React.ReactNode }) {
  const path = usePathname(), [open, setOpen] = useState(false), home = items[0]!.href;
  const link = "flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-medium";
  return <div className="lg:grid lg:min-h-dvh lg:grid-cols-[15.5rem_1fr]">
    <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-card focus:p-3">Skip to content</a>
    <header className="print:hidden border-b border-line bg-card lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-r lg:border-b-0">
      <div className="flex min-h-16 items-center justify-between gap-2 px-5">
        <Link href={home} className="flex min-w-0 items-center gap-2.5 font-semibold">{logo ? <img src={logo} alt={brand} className="max-h-9 max-w-40 object-contain" /> : <><span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-md bg-brand text-on-brand">{brand[0]}</span><span className="truncate">{brand}</span></>}</Link>
        <button type="button" aria-expanded={open} aria-controls="nav" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen(!open)} className="grid size-11 place-items-center lg:hidden">{open ? <X /> : <Menu />}</button>
      </div>
      <div id="nav" className={cn("flex-1 flex-col px-3 pb-4 lg:flex", open ? "flex" : "hidden")}>
        {account && <p className="truncate px-3 pb-3 text-sm text-soft">{account}</p>}
        <nav aria-label="Main" className="space-y-0.5">{items.map((i) => { const Icon = ICONS[i.icon], on = i.href === home ? path === home : path.startsWith(i.href);
          return <Link key={i.href} href={i.href} onClick={() => setOpen(false)} aria-current={on ? "page" : undefined} className={cn(link, on ? "bg-tint text-ink" : "text-soft hover:bg-paper hover:text-ink")}><Icon aria-hidden className="size-4.5" />{i.label}{!!i.count && <span className="num ml-auto rounded bg-warn-bg px-1.5 text-warn">{i.count}<span className="sr-only"> waiting</span></span>}</Link>; })}</nav>
        <div className="mt-6 space-y-0.5 border-t border-line pt-3 lg:mt-auto">
          <div className="px-3 pb-2 text-sm"><p className="truncate font-medium">{user.name}</p><p className="truncate text-soft">{role}</p></div>
          {canSwitch && <Link href="/?switch=1" className={cn(link, "text-soft hover:bg-paper hover:text-ink")}><ChevronsUpDown aria-hidden className="size-4.5" />Switch account</Link>}
          <Link href="/account" className={cn(link, "text-soft hover:bg-paper hover:text-ink")}><UserRound aria-hidden className="size-4.5" />Your account</Link>
          <button type="button" className={cn(link, "w-full text-soft hover:bg-paper hover:text-ink")} onClick={async () => { try { await api("POST", "/auth/logout"); } finally { location.assign(signOutTo); } }}><LogOut aria-hidden className="size-4.5" />Sign out</button>
        </div>
      </div>
    </header>
    <main id="main" className="mx-auto w-full max-w-6xl min-w-0 px-4 py-7 sm:px-8">{children}</main>
  </div>;
}
