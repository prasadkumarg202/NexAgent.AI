# NexAgent AI

A white-label platform for agencies that sell AI chat and voice agents. The platform owner sells plans to agencies. Each agency sells to its own customers, under its own brand and at its own prices.

**Built so far: Phase 1, and branding and billing.** Sign-in, tenants, roles, admin and agency dashboards, customers, plans, subscriptions, usage limits, GST invoices, Razorpay, prepaid credit, agency domains, branding and the audit log. The agent runner works, but it has no screens yet. [docs/ROADMAP.md](docs/ROADMAP.md) says exactly what works and what doesn't.

| Document | What it covers |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | Services, tenant isolation, and the choices on free LLMs, n8n and voice |
| [Database](docs/DATABASE.md) | ER diagram, for what exists and what is planned |
| [Roadmap](docs/ROADMAP.md) | Phases, MVP checklist and status |
| [Deployment](docs/DEPLOYMENT.md) | Hostinger VPS install, updates, backup, restore and rollback |
| [Security](docs/SECURITY.md) | Checklist, with what is still open |
| [API](docs/openapi.json) | OpenAPI file, generated from the code |

## Work on it

Needs Node 22, pnpm, and PostgreSQL 16 and Redis installed locally. Tests start their own throwaway servers.

```sh
pnpm install
pnpm test        # API, access rules, billing and jobs, against a real database
pnpm typecheck && pnpm lint
pnpm build && pnpm test:e2e   # the built app in a real browser
pnpm openapi     # after changing a route
```

| Folder | Contents |
| --- | --- |
| `apps/web` | Next.js screens, and the mount point for the API |
| `apps/worker` | Background jobs: mail, subscription renewals, clean-up |
| `packages/server` | All API routes, services and validation |
| `db/migrations` | SQL, applied in order. Never edit one that has been applied |
| `infra` | Dockerfile, proxy settings, backup script |
