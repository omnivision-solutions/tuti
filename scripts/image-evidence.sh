#!/usr/bin/env bash
# Record a local image by immutable ID. Pass a running container's .Image to inventory a deployment.
set -euo pipefail
umask 077
if [[ $# -lt 3 || $# -gt 4 || ! $2 =~ ^[0-9a-f]{40}$ || ($# == 4 && $4 != --scan) ]]; then
  echo 'Usage: image-evidence.sh IMAGE EXPECTED_COMMIT NEW_DIRECTORY [--scan]' >&2
  exit 2
fi

id=$(docker image inspect --format '{{.Id}}' "$1")
revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id")
if [[ $revision != "$2" ]]; then
  echo 'Image revision missing or different from the expected commit.' >&2
  exit 1
fi

mkdir -- "$3"
out=$(cd "$3" && pwd)
archive=$(mktemp "$out/../.image-XXXXXXXXXX")
trap 'rm -f "$archive"' EXIT
# Share a read-only copy with both tools. Neither needs the Docker socket.
docker image save "$id" > "$archive"
mounts=(-v "$archive:/image.tar:ro")
syft=anchore/syft:v1.57.2@sha256:e97e20b6e6d1699c60296b66ab337941724f9bd06ac279d893eda89601fc4b2a
docker run --rm --network none -e SYFT_CHECK_FOR_APP_UPDATE=false "${mounts[@]}" \
  "$syft" scan docker-archive:/image.tar -o spdx-json > "$out/sbom.spdx.json"
# An image entry by itself is not an inventory. Both images contain Alpine, Node and Go packages.
jq -e '
  [.packages[].externalRefs[]? | select(.referenceType == "purl") | .referenceLocator | split("/")[0]]
  | (["pkg:apk", "pkg:npm", "pkg:golang"] - .) == []
' "$out/sbom.spdx.json" > /dev/null

result=not-run
status=0
grype=anchore/grype:v0.121.2@sha256:6a36234da13f9faa327306ac0b3dab3405cfa2b4eb20c8f904125a8707863913
if [[ ${4:-} == --scan ]]; then
  # Retain the result even on failure. Grype also reads the checkout's .grype.yaml, if present.
  if [[ -f .grype.yaml ]]; then mounts+=(-v "$PWD/.grype.yaml:/repo/.grype.yaml:ro"); fi
  docker run --rm "${mounts[@]}" -w /repo \
    "$grype" docker-archive:/image.tar --only-fixed --fail-on high || status=$?
  if ((status == 0)); then result=passed; else result=failed; fi
fi

if command -v sha256sum >/dev/null; then
  hash=$(sha256sum < "$out/sbom.spdx.json")
else
  hash=$(shasum -a 256 < "$out/sbom.spdx.json")
fi
jq -n --arg image "$id" --arg revision "$revision" --arg sha "${hash%% *}" --arg syft "$syft" \
  --arg grype "$grype" --arg result "$result" --argjson status "$status" \
  '{recordedAt: (now | todate), imageId: $image, revision: $revision, sbom: {sha256: $sha, tool: $syft},
    scan: (if $result == "not-run" then {result: $result}
           else {tool: $grype, onlyFixed: true, failOn: "high", result: $result, exitCode: $status} end)}' > "$out/image.json"
exit "$status"
