# Tuti web app: dashboard, portals, auth and API. Build from the repo root:
#   docker build -f apps/web/Dockerfile -t tuti-web .
# Configure it with environment variables (see apps/web/.env.example); the
# container applies database migrations, then serves on $PORT (3000).
# Use the multi-platform image indexes so each build gets its own architecture.
FROM infisical/cli:0.46.1@sha256:b310292a52e03f1dd16afc5d35a7c5bc0aa937b67a2d47113ec8fcac8f677f39 AS infisical
FROM mirror.gcr.io/library/node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
RUN apk add --no-cache libc6-compat openssl && apk upgrade --no-cache
# pnpm, the version in package.json's packageManager
RUN corepack enable

# Only the web app and the workspace packages it uses, with a lockfile to match.
FROM base AS pruner
WORKDIR /app
COPY . .
RUN pnpm dlx turbo@2.11.6 prune @tuti/web --docker

# Dependencies in a stage of their own: they change less often than the code, and the final image takes them from here.
FROM base AS deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=tuti-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir=/pnpm-store

FROM deps AS builder
COPY --from=pruner /app/out/full/ .
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# The build needs no secrets. These placeholders (for this command only) satisfy
# modules that read their settings on import; real values come at run time.
RUN --mount=type=cache,id=tuti-next-cache,target=/app/apps/web/.next/cache \
    APP_URL=https://tuti.example PORTAL_URL_TEMPLATE='https://{project}.tuti.example' \
    BETTER_AUTH_SECRET=build-time-placeholder-not-used-at-run-time \
    pnpm turbo run build --filter=@tuti/web

FROM base AS runner
# The optional secrets loader is a static binary. No installer or extra APK repository.
COPY --from=infisical /bin/infisical /usr/local/bin/infisical
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Don't run production as root
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 tuti
# The pruned workspace: pnpm's node_modules link across packages, and the Prisma
# CLI (for migrations at start) lives in packages/db.
# ponytail: ships dev dependencies too; Next's standalone output plus the Prisma CLI
# alone would shrink the image, when its size starts to matter.
# What changes least comes first, so a deploy sends only the layers after it. Turborepo's cache stays behind.
COPY --from=deps --chown=tuti:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=tuti:nodejs /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=tuti:nodejs /app/packages ./packages
COPY --from=builder --chown=tuti:nodejs /app/apps ./apps
USER tuti
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
EXPOSE 3000
# Coolify must expose SOURCE_COMMIT during the build (docs/operations.md). CI passes it explicitly.
ARG SOURCE_COMMIT
LABEL org.opencontainers.image.revision="${SOURCE_COMMIT}"
CMD ["/app/apps/web/start.sh"]
