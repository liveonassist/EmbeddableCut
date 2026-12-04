#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# EmbeddableCut is a full fork of FreeCut, which nothing merges from; this
# shows what FreeCut has done since, to port by hand. See docs/UPSTREAM.md.
set -euo pipefail

UPSTREAM_URL=https://github.com/walterlow/freecut.git

ensure_remote() {
  if ! git remote get-url upstream >/dev/null 2>&1; then
    git remote add upstream "$UPSTREAM_URL"
    # Nothing here is ever pushed to FreeCut.
    git remote set-url --push upstream DISABLED
  fi
}

case "${1:-}" in
fetch)
  ensure_remote
  git fetch upstream main
  ;;
status)
  # The fork point stays the merge base for good, since nothing merges after it.
  since="${2:-$(git merge-base HEAD upstream/main)}"
  git rev-parse --verify --quiet "$since^{commit}" >/dev/null || {
    echo "not a commit: $since" >&2
    exit 2
  }
  echo "FreeCut commits after $(git rev-parse --short "$since"):"
  git log --oneline --no-merges "$since..upstream/main" | head -50
  echo
  echo "The files they change, with their Svelte twin or nothing where the path no longer exists here:"
  git diff --name-only "$since" upstream/main | while read -r path; do
    rel="${path#src/}"
    if [ "$rel" = "$path" ]; then
      echo "  $path"
      continue
    fi
    if [ -e "engine/src/$rel" ]; then
      echo "  $path -> engine/src/$rel"
      continue
    fi
    stem="${rel%.ts}"
    stem="${stem%.tsx}"
    twin=""
    for candidate in "$stem.svelte" "$stem.svelte.ts" "$stem.ts" "$stem"; do
      if [ -e "ui/src/$candidate" ]; then
        twin="ui/src/$candidate"
        break
      fi
    done
    echo "  $path${twin:+ -> $twin}"
  done
  ;;
*)
  echo "usage: upstream.sh fetch | status [since]" >&2
  exit 2
  ;;
esac
