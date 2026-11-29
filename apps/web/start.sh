#!/bin/sh
# Container start: apply database migrations, then serve the web app.
#
# With INFISICAL_TOKEN set (the maintainers' deployment), settings come from
# Infisical's /web folder (docs/secrets.md; INFISICAL_DOMAIN and
# INFISICAL_PROJECT_ID say where). Without it, from plain environment variables,
# so the image works for anyone self-hosting.
set -e

if [ -n "$INFISICAL_TOKEN" ] && { [ -z "$INFISICAL_DOMAIN" ] || [ -z "$INFISICAL_PROJECT_ID" ]; }; then
  echo "INFISICAL_TOKEN is set, so INFISICAL_DOMAIN and INFISICAL_PROJECT_ID are needed too" >&2
  exit 1
fi

with_settings() {
  if [ -n "$INFISICAL_TOKEN" ]; then
    exec infisical run --domain="$INFISICAL_DOMAIN" --projectId="$INFISICAL_PROJECT_ID" \
      --env="${INFISICAL_ENV:-prod}" --path=/web --silent -- "$@"
  fi
  exec "$@"
}

web="$(cd "$(dirname "$0")" && pwd)"
(cd "$web/../../packages/db" && with_settings node_modules/.bin/prisma migrate deploy)
cd "$web"
# Idle connections stay open 120 s, longer than proxies and clients keep them (Traefik's pool, 90 s):
# the side that closes first must be theirs. With Node's 5 s, a request sent on a pooled connection
# just as the server closed it got a reset (a 502 through a proxy, for a POST too). The same as package.json's start.
with_settings node_modules/.bin/next start --keepAliveTimeout 120000
