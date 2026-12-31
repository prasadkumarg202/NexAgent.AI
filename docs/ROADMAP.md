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
| 10 to 14 | Agent goes on a website, a visitor chats, a person can take over | Phase 3 | |
| 15 to 18 | Usage is recorded, charged and reported | ✅ Agent replies record it and obey the limits. Voice must call it | API, Browser |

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

Not in Phase 1: two-step sign-in, custom roles, support tickets, announcements, coupons, and per-customer limits in the screens. Per-customer limits are stored, and start to matter when agents send messages.

## Phase 2: agents and knowledge

| Feature | Status | Tested by |
| --- | --- | --- |
| Groq, OpenRouter, Gemini, DeepSeek, OpenAI, Claude, Ollama and any OpenAI-style service. Keys are checked, encrypted and never shown again | ✅ | API, with stand-ins for the providers. Not yet called with a real key |
| Platform and agency providers shared with the accounts below them | ✅ | API, Browser |
| Fallback between models, waiting limits, a pause after a rate limit. A failed reply costs nothing | ✅ | API |
| Agents: 14 starting types, instructions, language, creativity, memory length, hours, handoff, hourly limit | ✅ | API, Browser |
| Drafts, publishing, versions with a comparison, restore, pause | ✅ | API, Browser. Restore and pause by API only |
| Playground: live replies, tokens, time, models tried, knowledge used, errors | ✅ | API, Browser |
| Knowledge from PDF, DOCX, XLSX, CSV, TXT, Markdown, text, pages, websites and sitemaps | ✅ | Document service tests. CSV also in Browser |
| Search by meaning and by words, limited to one customer | ✅ | API, with stand-in embeddings. The real model is checked when the image is built |
| Deleted documents are no longer used | ✅ | API, Browser |

Not in Phase 2: tools and tool permissions (they arrive with the workflow builder in Phase 4), memory across separate chats, reading scanned PDFs, and storing originals outside the database. A customer can hold 500 documents and 300 MB.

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

## Next phases

| Phase | Contents | Done when |
| --- | --- | --- |
| 3a. Website | Chat widget, install script, live inbox, human takeover | MVP steps 10 to 14 pass in a browser |
| 3b. Channels | WhatsApp, then browser voice, phone voice and email, each its own release | Signed webhooks tested, and repeats ignored |
| 4. Automation | CRM, appointments, our own workflow builder, webhooks | A lead from a chat moves through the pipeline |
| 5b. More billing | Cashfree, Stripe, mandates, coupons, credit notes | A verified payment renews a plan once, even if the webhook repeats |
| 6. Growth | Template marketplace, analytics, reports, developer API, two-step sign-in | Set when Phase 5 ends |
