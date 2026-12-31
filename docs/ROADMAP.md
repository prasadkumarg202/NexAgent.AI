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
| 6 to 9 | Customer creates an agent, picks a model, adds documents and tests it | Phase 2 | |
| 10, 11, 13, 14 | Agent goes on a website, a visitor writes, the chat shows in the inbox, a person takes over | ✅ | API, Browser |
| 12 | The AI answers from the customer's documents | ✅ | API, Browser, with a stand-in AI model |
| 15 to 18 | Usage is recorded, charged and reported | Usage in Phase 2, charges and reports in Phase 5 | |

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

Not built: approval requests for refunds and other high-risk actions. They need agent tools, which come later.

## Next phases

| Phase | Contents | Done when |
| --- | --- | --- |
| 2. Agents | AI service, providers with encrypted keys and fallback, agent builder and versions, documents and retrieval, playground, conversations, usage records | A customer's agent answers from its own documents. Another tenant's documents are never retrieved. A failed AI call costs nothing |
| 5a. MVP billing | Usage charges, limits, usage report | MVP steps 15 to 18 pass |
| 3b. Channels | WhatsApp, then browser voice, phone voice and email, each its own release | Signed webhooks tested, and repeats ignored |
| 4. Automation | CRM, appointments, our own workflow builder, webhooks | A lead from a chat moves through the pipeline |
| 5b. Billing | Razorpay, Cashfree, Stripe, invoices, credits, coupons, custom domains | A verified payment renews a plan once, even if the webhook repeats |
| 6. Growth | Template marketplace, analytics, reports, developer API, two-step sign-in | Set when Phase 5 ends |
