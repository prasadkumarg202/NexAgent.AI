FROM node:22-bookworm-slim AS base
RUN npm install -g pnpm@10.33.0
WORKDIR /app

FROM base AS build
ENV NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/voice/package.json apps/voice/
COPY packages/server/package.json packages/server/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

# Worker, calls, migrations and the first-admin command
FROM base AS services
ENV NODE_ENV=production
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/worker/package.json apps/worker/
COPY apps/voice/package.json apps/voice/
COPY packages/server/package.json packages/server/
RUN pnpm install --prod --frozen-lockfile --filter @agentops/worker --filter @agentops/voice --filter @agentops/server
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY --from=build /app/apps/voice/dist apps/voice/dist
COPY --from=build /app/packages/server/dist packages/server/dist
COPY db db
USER node
CMD ["node", "apps/worker/dist/main.mjs"]
