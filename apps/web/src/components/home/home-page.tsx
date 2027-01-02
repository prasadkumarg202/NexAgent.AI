import Link from "next/link";
import { config } from "@agentops/server";
import { button } from "../ui";
import { BrandPreview } from "./brand-preview";
import { PostsVideo } from "./posts-video";
// Lists only what works today. Add voice and WhatsApp once they are switched on and tested for real.
const DOES: [string, string][] = [
  ["Answers website visitors", "The agent replies from the business's own documents and web pages."],
  ["Passes the chat to a person", "When a visitor asks for someone, or the agent can't help, your client's team takes over in the same chat."],
  ["Keeps everything in one place", "Chats, leads, contacts and appointments sit together, with a history of each person."],
  ["Automates the follow-up", "Draw a workflow on screen: save a lead, set a reminder, tell the team, wait for approval."],
  ["Runs your reselling", "Add clients, set your own plans and prices, and send invoices."],
];
const STEPS: [string, string][] = [
  ["Send the sign-up form", "Your name, your agency and an email address are enough."],
  ["We check your request", "If we can take you on, we set up your account and send you an invitation link."],
  ["Open the link within 7 days", "Enter your name and choose a password."],
  ["Create your first AI agent", "Add a client, give the agent their information, and try it before it goes live."],
];
export function HomePage() {
  const { PLATFORM_NAME: name, CONTACT_EMAIL: email, CONTACT_WHATSAPP: phone } = config(), wrap = "mx-auto w-full max-w-6xl px-4 sm:px-8";
  const big = "min-h-12 px-6 text-base";
  return <>
    <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-card focus:p-3">Skip to content</a>
    <header className="border-b border-line bg-card"><div className={`${wrap} flex min-h-16 items-center justify-between gap-3`}>
      <p className="flex items-center gap-2.5 font-semibold"><span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-md bg-brand text-on-brand">{name[0]}</span>{name}</p>
      <nav aria-label="Account" className="flex items-center gap-1 sm:gap-2"><Link href="/login" className={button({ variant: "quiet" })}>Sign in</Link><Link href="/signup" className={button()}>Sign up</Link></nav>
    </div></header>
    <main id="main">
      <section className={`${wrap} grid items-center gap-x-14 gap-y-10 py-12 lg:grid-cols-[1fr_1.1fr] lg:py-20`}>
        <div><h1 className="text-4xl leading-[1.08] font-semibold sm:text-5xl">AI agents you can sell under your own brand</h1>
          <p className="mt-5 max-w-[46ch] text-lg text-soft">{name} helps agencies offer AI chat agents to their clients, with their own name, logo and colours.</p>
          <div className="mt-8 flex flex-wrap gap-3"><Link href="/signup" className={button({ className: big })}>Sign up</Link><a href="#how" className={button({ variant: "outline", className: big })}>How it works</a></div></div>
        <BrandPreview />
      </section>
      <section className={`${wrap} pb-14 lg:pb-20`}>
        <div className="mb-8 grid gap-x-14 gap-y-3 lg:grid-cols-2"><h2 className="text-3xl font-semibold">How AI agents run your LinkedIn posts</h2>
          <div className="max-w-[60ch]"><p className="text-lg text-soft">The agents research, write, check and design each post. It goes out at the time you planned, and only after you approve it.</p><p className="mt-2 text-soft">LinkedIn posting is open by invitation for now. The post in this video is an example.</p></div></div>
        <PostsVideo />
      </section>
      <section className="border-y border-line bg-card"><div className={`${wrap} grid gap-x-14 gap-y-8 py-14 lg:grid-cols-[1fr_2fr] lg:py-20`}>
        <h2 className="text-3xl font-semibold">What it does</h2>
        <dl className="divide-y divide-line">{DOES.map(([t, d]) => <div key={t} className="grid gap-x-8 gap-y-1 py-5 first:pt-0 last:pb-0 sm:grid-cols-[2fr_3fr]"><dt className="text-lg font-semibold">{t}</dt><dd className="text-base text-soft">{d}</dd></div>)}</dl>
      </div></section>
      <section id="how" className={`${wrap} scroll-mt-4 py-14 lg:py-20`}>
        <h2 className="text-3xl font-semibold">How to sign up</h2>
        <ol className="mt-8 grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">{STEPS.map(([t, d], i) => <li key={t} className="border-t-2 border-brand pt-4"><p className="num text-sm font-semibold text-soft">Step {i + 1}</p><h3 className="mt-1 text-lg font-semibold">{t}</h3><p className="mt-1 text-soft">{d}</p></li>)}</ol>
        <Link href="/signup" className={button({ className: `mt-10 ${big}` })}>Sign up</Link>
      </section>
    </main>
    <footer className="border-t border-line bg-card"><div className={`${wrap} flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-6 text-sm text-soft`}><p>{name}</p>
      {(email || phone) && <p className="flex flex-wrap gap-x-5 gap-y-1">{email && <a className="underline" href={`mailto:${email}`}>{email}</a>}{phone && <a className="underline" href={`https://wa.me/${phone.slice(1)}`}>WhatsApp {phone}</a>}</p>}</div></footer>
  </>;
}
