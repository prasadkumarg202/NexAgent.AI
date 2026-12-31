# Deployment on a Hostinger VPS

Suggested size: 2 CPU cores and 8 GB of memory, with n8n on the same server. The document service uses up to 2 GB while reading. Ollama is optional, needs about 8 GB more, and is slow without a graphics card.

**Updating from Phase 1:** add `DB_RUNTIME_PASSWORD` and `AI_SERVICE_TOKEN` (each `openssl rand -hex 24`) and `SECRETS_KEY` (`openssl rand -base64 32`) to `.env` first.

**AI models:** sign in as Super Admin, open AI models and connect a provider. For Ollama, set `COMPOSE_PROFILES=ollama` in `.env`, start it, run `docker compose exec ollama ollama pull MODEL`, then connect it with the address `http://ollama:11434/v1`.

## 1. Before you start

Point the app's domain at the server with a DNS A record. Then check what uses the web ports:

```sh
docker ps --format '{{.Names}} {{.Ports}}' | grep -E ':(80|443)->'
docker network ls | grep traefik
```

- **Traefik is listed:** keep the Traefik line in `.env`. If the network isn't named `traefik-proxy`, change it in `infra/compose.traefik.yml`.
- **Nothing is listed:** use the Caddy line in `.env`.
- **Another project's Caddy or Nginx is listed:** use the shared line in `.env`, and set `SHARED_NETWORK` to that container's Docker network. Then add this app to that web server. For Caddy, back up its Caddyfile, add the lines below, run `caddy validate`, then `caddy reload`:

```
app.example.com {
	encode zstd gzip
	reverse_proxy nexagent-gateway:80
}
```

  Agencies' own domains don't work in this setup unless that web server also passes them on and asks this app before getting certificates.

## 2. Install

```sh
git clone https://github.com/prasadkumarg202/NexAgent.AI.git nexagent && cd nexagent
scripts/new-env.sh        # creates .env with random passwords
nano .env                 # set APP_URL, APP_HOST, COMPOSE_FILE and mail
docker compose up -d --build
docker compose ps         # web and worker should say healthy
```

Create the first Super Admin. The password is typed, not stored in your shell history:

```sh
read -rp "Email: " ADMIN_EMAIL; read -rp "Name: " ADMIN_NAME; read -rsp "Password (12+ characters): " ADMIN_PASSWORD; echo
export ADMIN_EMAIL ADMIN_NAME ADMIN_PASSWORD
docker compose run --rm migrate node packages/server/dist/create-admin.mjs
unset ADMIN_PASSWORD
```

This also adds the three example plans. Change their prices under Plans.

Keep a copy of `.env` somewhere safe and private. Settings are explained in `.env.example`.

### Agencies' own domains

- **Caddy:** nothing to do. It gets a certificate the first time someone opens a verified domain.
- **Traefik:** add these to the `command` of the Traefik container, with the value of `DOMAIN_CONFIG_TOKEN` from `.env`, then restart it. The restart interrupts n8n for a few seconds.

```yaml
- --providers.http.endpoint=http://nexagent-web:3000/api/v1/proxy/traefik
- --providers.http.headers.x-config-token=PASTE_DOMAIN_CONFIG_TOKEN
```

Set `TRAEFIK_RESOLVER` and `TRAEFIK_ENTRYPOINT` in `.env` to the names your Traefik uses. Agencies add their domain under Branding and see the DNS records to create. If the app's own domain is behind Cloudflare's orange cloud, agency domains won't verify, because the addresses won't match.

### Razorpay

Each seller connects its own account under **Getting paid**, including you, for payments from agencies. Start with test keys. The page shows the webhook address and events to set in Razorpay.

### Updating from a version without billing

Add `DOMAIN_CONFIG_TOKEN`, `TRAEFIK_RESOLVER` and `TRAEFIK_ENTRYPOINT` from `.env.example` to `.env`. Running plans are kept, and unpaid ones get an invoice within a minute.

## 3. Update and roll back

```sh
docker compose exec backup bash /backup.sh once
export TAG=$(git rev-parse --short HEAD); echo "Previous version: $TAG"
docker tag nexagent-web:latest nexagent-web:$TAG && docker tag nexagent-services:latest nexagent-services:$TAG
unset TAG
git pull && docker compose up -d --build
```

To go back, run `TAG=<previous version> docker compose up -d --no-build`. This changes the code, not the database. If an update changed the database in a way the old code can't use, restore the backup as well.

## 4. Backup and restore

A backup is taken when the stack starts and then daily, into `backups/`. Each one is read back in full before it counts. They sit on the same server, so copy them elsewhere too, for example with `rclone` to Cloudflare R2.

Practise a restore every month. It goes into a new database and doesn't touch the live one:

```sh
scripts/restore.sh backups/nexagent-YYYYMMDDTHHMMSSZ.dump
```

To switch to the restored copy, use the name that the script printed:

```sh
docker compose stop web worker backup
docker compose exec postgres psql -U owner -d postgres -c 'alter database nexagent rename to nexagent_old' -c 'alter database restore_NAME rename to nexagent'
docker compose up -d
```

On a new server, start the stack with the saved `.env` first, then do the same.

## 5. Watch it

- `https://your-domain/api/v1/health` checks the database and Redis. Point an uptime monitor at it.
- `docker compose logs -f web worker backup` shows one JSON line per event. Search for `"level":"error"`. Users see a `requestId` in failed replies that matches these lines.

## Cloudflare

If you turn on the orange cloud, set `CLIENT_IP_HEADER=cf-connecting-ip` and allow ports 80 and 443 only from Cloudflare's addresses. Without that second step, anyone can fake their address and get round the sign-in limits.
