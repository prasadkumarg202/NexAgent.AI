# Architecture

## Services

```mermaid
flowchart LR
  B[Browser] --> P[Traefik or Caddy]
  V[Visitor's chat widget] -.-> P
  P --> W[web: Next.js screens and REST API]
  P -.-> AI[ai: FastAPI, LLM and RAG]
  W --> DB[(PostgreSQL 16 + pgvector)]
  W --> R[(Redis)]
  K[worker: mail, WhatsApp, renewals] --> DB
  AI -.-> DB
  AI -.-> L[Ollama / Groq / OpenRouter / DeepSeek / Gemini / others]
  N[n8n on the same VPS] -.-> P
  BK[backup] --> DB
```

Solid lines exist today. Dotted lines arrive in Phases 2 to 4. It is one application with two helpers, not a set of microservices, because one VPS and one team can run that.

| Choice | Reason |
| --- | --- |
| PostgreSQL directly, not self-hosted Supabase | Supabase adds about ten containers. We need the database, Row Level Security and pgvector, and all three are in plain PostgreSQL. |
| Our own sessions, not Supabase Auth | Invitations, suspension and branded sign-in are tied to tenants. Sessions are random tokens stored as hashes, so they can be ended at once. |
| One route table in `packages/server/src/api.ts` | Every request gets the same origin check, sign-in check, validation and logging. The API document is generated from it. |
| Python only for documents and embeddings | Its document libraries are the strongest. Calls to AI models are made from TypeScript, beside the usage and tenant rules, so a reply crosses one service fewer. |

## Tenant isolation

The structure is fixed as platform, then agency, then customer. A trigger stops accounts being moved.

1. Every signed-in request opens a transaction and sets `app.user_id` for that transaction only.
2. Every table has Row Level Security. Policies call `app.org_ids('permission')`, which works out the accounts that user can reach from their memberships.
3. The app connects as `agentops_app`, which owns nothing and can't bypass these rules. Sign-in uses `agentops_auth`, which can't read customer or billing tables. Jobs use `agentops_worker`.
4. The API also checks permissions, so people get a clear "not found" or "no permission".

If a developer forgets a filter in a query, the database still returns only that tenant's rows. The tests run queries with no application code in front to prove it.

Later data follows the same rule: agents, messages, documents and embeddings each carry a customer id and the same policies. Files are stored under the customer's id, and each background job carries the customer it runs for.

## Free LLMs: what they can and can't do

All of these are supported through one OpenAI-compatible adapter, so changing provider is a setting. Anthropic gets its own adapter. Limits below were read from the providers' pages in late 2026 and change often.

| Option | Cost | Limit | Good for |
| --- | --- | --- | --- |
| Groq free plan | Free | [100 requests a day and 200,000 tokens a day](https://console.groq.com/docs/rate-limits) for GPT-OSS and Qwen models | Demos and testing. Very fast, so good for voice trials |
| OpenRouter `:free` models | Free | [50 requests a day, or 1,000 a day after buying $10 of credit](https://openrouter.ai/docs/api/reference/limits.md) | Trials, and as a fallback |
| Gemini unpaid | Free | Google [uses the content, people may read it, and personal data must not be sent](https://ai.google.dev/gemini-api/terms) | Our own testing only, never customer chats |
| Ollama on the VPS | Free | No quota, but a VPS without a GPU is slow and handles few chats at once | Embeddings, small models, low-traffic agents |
| DeepSeek API | Paid per token | Check current prices before launch | Low-cost production traffic |
| Agency's or customer's own key | They pay | Their own limits | Any agent, with no AI cost to the platform |

**What follows from this:** a free quota is shared by every customer on the platform. At about 10 messages a chat, Groq's 100 requests cover roughly 10 chats a day in total. Free models are therefore the default for trials and testing. A paying customer's agent needs its own key, a low-cost paid model, or Ollama on a big enough server. The agent runner will move to the next model when a quota runs out, and will show an honest fallback message when all fail.

## n8n

n8n on Hostinger can run behind the scenes: our alerts, reports, CRM syncs and workflows that we build. Its [licence](https://docs.n8n.io/n8n-community-license/community-license/license-faq) doesn't allow white-labelling it or letting customers build workflows on it, even if it is hidden. The workflow builder that customers use is therefore our own: see [WORKFLOWS.md](WORKFLOWS.md). n8n calls our webhooks and API, and never reads the database.

## Voice

| Part | Free option | Limit |
| --- | --- | --- |
| Speech to text | Whisper on Groq, or on the VPS | Groq free: [100 requests and 2 hours of audio a day](https://console.groq.com/docs/rate-limits) |
| Text to speech | Kokoro on the VPS | English and Hindi. Other Indian languages need a paid provider |
| Phone line | None | Phone numbers and minutes always cost money, from Exotel, Twilio, MyOperator or another SIP provider |

Calls run in their own process, `apps/voice`, so a web release doesn't cut them off. Twilio, Exotel and the browser each have a small adapter, and so does each speech provider. Setup, speed and limits are in [VOICE.md](VOICE.md).

## Money

Amounts are whole paise. A subscription copies the plan's price when it starts, so editing a plan never changes an existing bill. Payments can't be edited or deleted, and each reference counts once. 

- **Usage:** each AI reply or call adds one row to `usage_records`. `app.usage_charges` prices it, and screens, limits and invoices all use that one function.
- **Billing a month:** a marker, `usage_from`, moves forward in the same transaction that makes the invoice, so usage is never billed twice or missed. Months follow Indian time.
- **Renewals:** an invoice is made 7 days before a plan renews. Paying it extends the plan. Prepaid credit pays it by itself when it covers the full amount.
- **Online payments:** the buyer goes to a Razorpay page in the seller's own account. The web app checks the webhook's signature and stores it. The worker checks it again, then calls `app.settle`. If no webhook comes, the worker asks Razorpay. Money for a bill that was already paid or withdrawn becomes credit.
- **Domains:** the host name decides the brand. An address that isn't verified shows nothing.
