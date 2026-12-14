# Tuti worker: background jobs on Hatchet (duplicate detection). Build from the
# repo root:
#   docker build -f apps/worker/Dockerfile -t tuti-worker .
# Not needed with JOBS_DRIVER=inline (jobs then run inside the web app).
# Use the multi-platform image indexes so each build gets its own architecture.
FROM infisical/cli:0.45.19@sha256:85b575210eae15c6a70c87f80b98513e9e97a736e122609932e03f9c7d5cd4f2 AS infisical
FROM mirror.gcr.io/library/node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
RUN apk add --no-cache libc6-compat openssl && apk upgrade --no-cache
RUN corepack enable

# Only the worker and the workspace packages it uses (no Next.js, no web app).
FROM base AS pruner
WORKDIR /app
COPY . .
RUN pnpm dlx turbo@2.11.6 prune @tuti/worker --docker

FROM base AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=tuti-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir=/pnpm-store
COPY --from=pruner /app/out/full/ .
RUN pnpm turbo run build --filter=@tuti/worker
# The bundle (dist/, workspace code inlined by tsup) and its production
# dependencies only. Peers aren't auto-installed: @prisma/client would pull in the
# whole Prisma CLI, which the worker never runs.
RUN --mount=type=cache,id=tuti-pnpm-store,target=/pnpm-store \
    pnpm --filter=@tuti/worker deploy --prod --legacy --config.auto-install-peers=false \
      --store-dir=/pnpm-store /prod/worker \
    && test -f /prod/worker/dist/index.js \
    && chmod +x /prod/worker/start.sh

FROM base AS runner
# The optional secrets loader is a static binary. No installer or extra APK repository.
COPY --from=infisical /bin/infisical /usr/local/bin/infisical
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 worker
COPY --from=builder --chown=worker:nodejs /prod/worker ./
USER worker
# No HTTP port: it connects out to Hatchet.
# Coolify must expose SOURCE_COMMIT during the build (docs/operations.md). CI passes it explicitly.
ARG SOURCE_COMMIT
LABEL org.opencontainers.image.revision="${SOURCE_COMMIT}"
CMD ["/app/start.sh"]
