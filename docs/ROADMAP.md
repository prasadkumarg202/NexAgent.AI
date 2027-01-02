# Roadmap and checklist

A line is ticked only when it is built and has a passing test. "Tested by" names the test: **API** is `pnpm test`, **Browser** is `pnpm test:e2e`, **Stack** is a manual run of the full Docker Compose setup.

## MVP workflow

| # | Step | Status | Tested by |
| --- | --- | --- | --- |
| 1 | Super Admin creates an agency | ✅ | API, Browser |
| 2 | Agency signs in | ✅ | API, Browser |
| 3 | Agency sets its branding | ✅ | API, Browser |
| 4 | Agency creates a customer | ✅ | API, Browser |
| 5 | Customer gets access | ✅ | API, Browser |
| 6 | Customer creates an agent | ✅ | API, Browser |
| 7 | Customer picks an AI provider and model | ✅ | API, Browser, with stand-in models |
| 8 | Customer adds documents | ✅ | API, Browser |
| 9 | Customer tests the agent | ✅ | API, Browser, with stand-in models |
| 10, 11, 13, 14 | Agent goes on a website, a visitor writes, the chat shows in the inbox, a person takes over | ✅ | API, Browser |
| 12 | The AI answers from the customer's documents | ✅ | API, Browser, with a stand-in AI model |
| 15 to 18 | Usage is recorded, charged and reported | ✅ Agent replies and calls record it and obey the limits | API, Browser |

The website widget, usage charges and the usage report are part of the MVP, so they come before WhatsApp, voice and email.

## Phase 1: foundation

| Feature | Status | Tested by |
| --- | --- | --- |
| Sign-in, sign-out, password reset and change, attempt limits | ✅ | API. The change-password form has no automated test |
| Three-level tenancy, enforced in the database | ✅ | API |
| Five roles, invitations, team management | ✅ | API, Browser |
| Suspend and activate agencies and customers | ✅ | API, Browser |
| Platform and agency dashboards, with real figures only | ✅ | API, Browser |
| Plans, trials, plan changes, cancellation, grace period, expiry | ✅ | API |
| Customer and seat limits, safe under parallel requests | ✅ | API |
| Recording bank and UPI payments | ✅ | API, Browser |
| Branding: name, colours, logo, favicon, sign-in page, email sender | ✅ | API, Browser. Uploads tested by API only |
| Audit log that can't be edited | ✅ | API |
| Mail queue with retries | ✅ | API, with a stand-in mail server. Not yet sent through a real one |
| Docker Compose, daily backup, restore | ✅ | Stack, with Caddy. The Traefik option is not yet tried on the VPS |

## Home page and sign-up

| Feature | Status | Tested by |
| --- | --- | --- |
| Public home page on the platform's own address. Agencies' addresses never show it | ✅ | Browser |
| Sign-up form, and a screen to approve, decline or delete requests. Approving creates the agency and its invitation | ✅ | API, Browser |
| Email to Super Admins about a new request | ✅ | API. Sent only once a mail server is set, not yet through a real one |

Not in Phase 1: two-step sign-in, custom roles, support tickets, announcements, coupons, and per-customer limits in the screens. Per-customer limits are stored, and start to matter when agents send messages.

## Phase 2: agents and knowledge

| Feature | Status | Tested by |
| --- | --- | --- |
| Groq, OpenRouter, Gemini, DeepSeek, OpenAI, Claude, Ollama and any OpenAI-style service. Keys are checked, encrypted and never shown again | ✅ | API, with stand-ins. Ollama also tried by hand with a real model (qwen3:1.7b, 4 processor cores, 1 to 3 seconds a reply). The paid and free cloud services are not yet called with a real key |
| Platform and agency providers shared with the accounts below them | ✅ | API, Browser |
| Fallback between models, waiting limits, a pause after a rate limit. A failed reply costs nothing | ✅ | API |
| Agents: 14 starting types, instructions, language, creativity, memory length, hours, handoff, hourly limit | ✅ | API, Browser |
| Drafts, publishing, versions with a comparison, restore, pause | ✅ | API, Browser. Restore and pause by API only |
| Playground: live replies, tokens, time, models tried, knowledge used, errors | ✅ | API, Browser |
| Knowledge from PDF, DOCX, XLSX, CSV, TXT, Markdown, text, pages, websites and sitemaps | ✅ | Document service tests. CSV also in Browser |
| Search by meaning and by words, limited to one customer | ✅ | API, with stand-in embeddings. The real model is checked when the image is built |
| Deleted documents are no longer used | ✅ | API, Browser |

Not in Phase 2: tools and tool permissions (not built yet), memory across separate chats, reading scanned PDFs, and storing originals outside the database. A customer can hold 500 documents and 300 MB.

## Phase 3a: website chat

| Feature | Status | Tested by |
| --- | --- | --- |
| Install script, limited to the websites the customer lists | ✅ | API, Browser |
| Colours, title, welcome message, pre-chat form, English, Hindi, Telugu and Tamil labels | ✅ | API, Browser. Telugu and Tamil wording not yet read by a native speaker |
| Chat history for returning visitors, file upload, phone layout | ✅ | API, Browser |
| Chat picture upload | Built | No automated test yet |
| Inbox with live updates, search, priority, assignment and team notes | ✅ | API, Browser. Search has no automated test |
| Take over, give back to the AI, close | ✅ | API, Browser |
| Queue for a person when the visitor asks, the agent asks or the AI fails, with an email alert | ✅ | API. Email not yet sent through a real server |
| AI replies in the chat, from the customer's documents, with usage recorded once | ✅ | API, Browser, with a stand-in AI model |

Approval requests for refunds and other high-risk actions are a workflow step. The agent itself still can only talk.

## Phase 3b: WhatsApp and email

Meta is a stand-in in every test, so nothing here has been tried with a real WhatsApp number yet. [Setup and limits](CHANNELS.md).

| Feature | Status | Tested by |
| --- | --- | --- |
| Connect several WhatsApp numbers for each customer, through Meta's official API only | ✅ | API, Browser |
| Signed webhooks, repeats ignored, delivery and read status in order | ✅ | API, Browser |
| AI answers, handoff to a person, replies from the inbox | ✅ | API, Browser |
| Approved templates: read from Meta, submit new ones, send. The 24-hour rule and STOP | ✅ | API, Browser |
| Receive pictures and PDFs | ✅ | API |
| Connect a mailbox, read new mail without changing it | ✅ | API, against a real Dovecot server. The connect form itself is only opened in the browser test |
| Drafts that a person approves, edits or drops. Replies stay in the email thread | ✅ | API, with a stand-in mail server, Browser |
| Sort email, mark urgent, close spam, find contact details | ✅ | API, with a stand-in AI model. How well real models sort is not measured |
| Support tickets, opened by the AI or from any chat | ✅ | API, Browser |

Not built: sending files, turning voice notes into text, Outlook and Microsoft 365, signing up to WhatsApp inside our dashboard, and copies in the mailbox's Sent folder.

## Branding, domains and billing

| Feature | Status | Tested by |
| --- | --- | --- |
| Usage records, counted once even when repeated. Failed AI calls record nothing | ✅ | API |
| Limits on messages and voice for the customer, its cap, and its agency | ✅ | API |
| Reseller pricing: monthly, annual, setup fee, agreed price, usage, extra seats and agents | ✅ | API |
| Monthly usage invoices and reports by email, for customers and agencies | ✅ | API. The month end is simulated |
| Platform revenue share, before tax and after refunds | ✅ | API. Refunds in the share have no test |
| Invoices with GST, numbered per seller and financial year | ✅ | API, Browser. Have an accountant check the format |
| Prepaid credit that renews a plan by itself, with a low-credit email | ✅ | API |
| Razorpay, each seller with its own account | ✅ | API, Browser, against a stand-in. Not yet tried with a real Razorpay test account |
| Agency web addresses with ownership proof and certificates | ✅ | API, Browser. Routing tried with real Caddy and Traefik. Not yet with a public certificate |
| Only the agency's brand on its own address | ✅ | Browser |

Not built: Cashfree, Stripe, automatic card or UPI mandates, credit notes, coupons, referral discounts, part-period refunds on a plan change, an agency's own mail server, custom email templates, and PDF files made on the server. An invoice prints to PDF from the browser.

## Voice

How to set it up, and what is free: [VOICE.md](VOICE.md).

| Feature | Status | Tested by |
| --- | --- | --- |
| Spoken calls in the browser, with interruption, time limits and a transcript | ✅ | API, Browser. Also once with the real speech models. The AI model was a stand-in |
| Free listening and speaking on our own server, English and Hindi | ✅ | By hand on 4 cores. CI builds the image and checks an English sentence |
| Groq, OpenAI and Sarvam for speech, with our own server as the fallback | Built | Never called with a real key |
| Twilio: answer, call out, pass to a person | ✅ | API, with signed stand-in requests. No real call yet |
| Exotel: answer | ✅ | API, with a stand-in stream. No real call yet |
| No outbound call without recorded consent, or outside calling hours | ✅ | API |
| Voice minutes counted once, and stopped at the plan's limit | ✅ | API, Browser |
| One customer can't reach another's calls, numbers or keys | ✅ | API |

Not built: call recording, AI summaries and mood, bookings and CRM updates in a call, Exotel outbound calls and transfer, MyOperator and SIP, voicemail detection, and speech cost in reports.

## CRM and workflows

How it works, and how to call it from other systems: [WORKFLOWS.md](WORKFLOWS.md).

| Feature | Status | Tested by |
| --- | --- | --- |
| Contacts with tags, own fields, notes, chats and a history that nobody can edit | ✅ | API, Browser |
| Leads in a pipeline with score, value and owner. Follow-ups with an email when due | ✅ | API, Browser. Email not yet sent through a real server |
| Appointments. One person can't be booked twice at the same time | ✅ | API, Browser |
| CSV import that never overwrites, and export safe to open in a spreadsheet | ✅ | API, Browser. Export by API only |
| Contacts added from chats, and optional AI notes | ✅ | API, with a stand-in AI model |
| Visual builder with branches, repeats, waits, retries and error paths | ✅ | API, Browser |
| Starts: message, quiet chat, ended call, lead, stage change, appointment, schedule, webhook | ✅ | API. Lead and webhook also in Browser. WhatsApp and email start working with those channels |
| Steps: AI, knowledge search, reply, WhatsApp template, email from the customer's mailbox, pass to a person, tell the team, save and update leads, book, follow up, approval, call another system | ✅ | API. Some in Browser |
| Versions, tests without side effects, run history, stop, run again | ✅ | API, Browser. Copying a version back, stop and run again by API only |
| One customer can't reach another's contacts, workflows or runs | ✅ | API |

Not built: agents that book or change records by themselves during a chat, Google and Outlook calendars, and a public booking page.

## Next phases

| Phase | Contents | Done when |
| --- | --- | --- |
| 4b. More automation | Agent tools, WhatsApp template and email steps, calendars | An agent books a visit in a chat, within its permissions |
| 5b. More billing | Cashfree, Stripe, mandates, coupons, credit notes | A verified payment renews a plan once, even if the webhook repeats |
| 6. Growth | Template marketplace, analytics, reports, developer API, two-step sign-in | Set when Phase 5 ends |
