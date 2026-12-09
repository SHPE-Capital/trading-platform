# syntax=docker/dockerfile:1
#
# Multi-stage build producing one small runtime image shared by all three
# server processes (api / paper-trading / real-trading) — they're the same
# compiled dist/ output, just started with a different entrypoint and PORT,
# exactly matching the existing npm start:* scripts. docker/docker-compose.local.yml
# selects which one each service runs via `command:`.
#
# A `lambda` stage (for the backtest worker, built from this same dist/
# output) lands here in a follow-up once the EC2 side is proven out —
# deliberately not started yet, see the AWS deployment plan.
#
# Node version: pin to whatever is current LTS at deploy time — 22 as of
# this writing, but confirm before shipping since this file will outlive
# that being current.

FROM node:22-alpine AS deps
WORKDIR /app
# package-lock.json copied separately so this layer only rebuilds when
# dependencies actually change, not on every source edit.
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
WORKDIR /app
COPY . .
RUN npm run build

# Hot-reload target used only by docker/docker-compose.dev.yml. Source is bind-mounted
# over /app while node_modules remains in a named volume populated from here.
FROM deps AS development
WORKDIR /app
ENV NODE_ENV=development
COPY . .
CMD ["npm", "run", "dev:api"]

# Second, production-only install — the runtime image ships neither
# devDependencies (typescript, ts-node, jest, eslint, ...) nor source .ts
# files, only the compiled dist/ output and what it needs at runtime.
FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS server
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app
# Bar, quote and trade cache. Created owned by `app` so a fresh named volume
# mounted here inherits a directory the non-root user can write.
RUN mkdir -p /data/marketdata && chown app:app /data/marketdata
ENV MARKET_DATA_DIR=/data/marketdata
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER app

# Every server process (api/paper/real) mounts the same Express app and
# therefore the same /health route (app/index.ts) — see runtime/bootstrap.ts.
# PORT is set per-service in docker/docker-compose.local.yml.
# busybox wget (part of alpine) instead of `node -e`: starting a Node process
# every 30 s per container cost more CPU and memory than the check itself.
# Shell form so $PORT expands; wget exits non-zero on a non-2xx response.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8080}/health" || exit 1

# Default: API-only mode. docker/docker-compose.local.yml overrides `command:` for the
# paper-trading and real-trading services to run their own dist/ entrypoint.
CMD ["node", "dist/index.js"]
