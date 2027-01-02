# NexAgent AI

A white-label platform for agencies that sell AI chat and voice agents. The platform owner sells plans to agencies. Each agency sells to its own customers, under its own brand and at its own prices.

**Built so far: Phases 1 and 2, and branding and billing.** Sign-in, tenants, roles, dashboards, plans, subscriptions, usage limits, GST invoices, Razorpay, prepaid credit, agency domains, branding and the audit log. AI providers with fallback, an agent builder with versions and a test chat, and knowledge from documents and websites. [docs/ROADMAP.md](docs/ROADMAP.md) says exactly what works and what doesn't.

| Document | What it covers |
| --- | --- |
| [CRM and workflows](docs/WORKFLOWS.md) | How workflows run, webhooks, and calling n8n |
| [Voice](docs/VOICE.md) | Setting up calls, what is free and what isn't |
| [Architecture](docs/ARCHITECTURE.md) | Services, tenant isolation, and the choices on free LLMs, n8n and voice |
| [Database](docs/DATABASE.md) | ER diagram, for what exists and what is planned |
| [Roadmap](docs/ROADMAP.md) | Phases, MVP checklist and status |
| [Deployment](docs/DEPLOYMENT.md) | Hostinger VPS install, updates, backup, restore and rollback |
| [Security](docs/SECURITY.md) | Checklist, with what is still open |
| [API](docs/openapi.json) | OpenAPI file, generated from the code |

## Work on it

Needs Node 22, pnpm, Python 3.13, and PostgreSQL 16 with pgvector and Redis installed locally. Tests start their own throwaway servers. Set `PYTHON` if the packages below are in a virtual environment.

```sh
pnpm install
pip install -r services/ai/requirements.txt -r services/ai/requirements-dev.txt
(cd services/ai && python -m pytest)
pnpm test        # API, access rules, billing and jobs, against a real database
pnpm typecheck && pnpm lint
pnpm build && pnpm test:e2e   # the built app in a real browser
pnpm openapi     # after changing a route
```

| Folder | Contents |
| --- | --- |
| `apps/web` | Next.js screens, and the mount point for the API |
| `apps/worker` | Background jobs: mail, WhatsApp and mailboxes, subscription renewals, reading documents, running workflows, clean-up |
| `services/ai` | Python service that reads documents and web pages, and makes embeddings |
| `packages/server` | All API routes, services and validation |
| `db/migrations` | SQL, applied in order. Never edit one that has been applied |
| `scripts/home-video` | The home page animation: edit `index.html`, then run `render.mjs` |
| `infra` | Dockerfile, proxy settings, backup script |
