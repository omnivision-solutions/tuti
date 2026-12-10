#!/usr/bin/env bash
# The Claude hubs in CI. CLIPROXY_URL holds one or more hub addresses, space-separated, in the
# order to try them (one hub's machine can be down: the next takes over).
#
#   claude-hub.sh names          Each hub's host and network name, one per line: what to mask in logs.
#   claude-hub.sh pick           The number (1, 2, …) of the first hub that answers a one-token request
#                                with CLIPROXY_API_KEY and CLAUDE_MODEL; nothing when none does.
#   claude-hub.sh url N          Hub N's address.
#   claude-hub.sh check FILE...  Fails if a file contains CLAUDE_CODE_OAUTH_TOKEN, CLIPROXY_API_KEY
#                                or one of the names (any case), or can't be read.
#
# A short host name (no dot) is left out: it would match ordinary words ("hub" in "github").
# The values go to grep in a file, never on a command line other processes could read.
set -euo pipefail

names() {
  local url host
  for url in ${CLIPROXY_URL:-}; do
    host=${url#*://}; host=${host%%/*}; host=${host##*@}
    case $host in
      \[*\]*) host=${host#\[}; echo "${host%%\]*}"; continue ;; # IPv6: the address is specific enough
    esac
    host=${host%%:*}
    case $host in *.*) ;; *) continue ;; esac
    echo "$host"
    case $host in *[!0-9.]*.*.*) echo "${host#*.}" ;; esac # a name's domain; an IPv4 address has none
  done
}

# A one-token request, not a ping: a hub answers even when every account is at its limit.
# Two rounds through the list, for a blip, rather than curl's retries of one hub.
pick() {
  local round url n
  for round in 1 2; do
    n=0
    for url in ${CLIPROXY_URL:-}; do
      n=$((n + 1))
      if curl -sf -m 60 -o /dev/null "$url/v1/messages" \
        -H "Authorization: Bearer $CLIPROXY_API_KEY" -H "anthropic-version: 2023-06-01" \
        -H "content-type: application/json" \
        -d "{\"model\": \"$CLAUDE_MODEL\", \"max_tokens\": 1, \"messages\": [{\"role\": \"user\", \"content\": \"ok\"}]}"; then
        echo "$n"
        return
      fi
    done
  done
}

url() {
  # shellcheck disable=SC2206 # split like pick and names: on any whitespace, newlines too
  local hubs=(${CLIPROXY_URL:-})
  [[ $1 =~ ^[1-9][0-9]*$ ]] && [ "$1" -le "${#hubs[@]}" ] && echo "${hubs[$1 - 1]}"
}

check() {
  local status=0
  never=$(mktemp)
  trap 'rm -f "$never"' EXIT
  { printf '%s\n' "${CLAUDE_CODE_OAUTH_TOKEN:-}" "${CLIPROXY_API_KEY:-}"; names; } | awk NF > "$never"
  [ -s "$never" ] || return 0
  grep -qiFf "$never" -- "$@" || status=$?
  [ "$status" -eq 1 ] # 0 is a match, 2 an error: both fail
}

case ${1:-} in
  names) names ;;
  pick) pick ;;
  url) [ $# -eq 2 ] && url "$2" ;;
  check) shift; [ $# -gt 0 ] && check "$@" ;;
  *) echo "usage: claude-hub.sh names | pick | url N | check FILE..." >&2; exit 2 ;;
esac
