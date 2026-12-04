#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Fetches IBM Plex from IBM's own releases into assets/fonts/: the variable
# Sans (the face Google Fonts serves the web editor, weight 100–700) and the
# static Mono weights the web loads (400, 500, 600), with the OFL.
#
# Run from anywhere inside `nix develop .#flutter-check` (curl, unzip).

set -euo pipefail

sans_tag='@ibm/plex-sans-variable@0.2.0'
mono_tag='@ibm/plex-mono@2.5.0'

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$package/assets/fonts"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() {
  local tag="$1" asset="$2" encoded
  encoded="$(printf '%s' "$tag" | sed -e 's/@/%40/g' -e 's|/|%2F|g')"
  curl --fail --silent --show-error --location \
    --output "$work/$asset" \
    "https://github.com/IBM/plex/releases/download/$encoded/$asset"
  mkdir -p "$work/${asset%.zip}"
  unzip -q -o "$work/$asset" -d "$work/${asset%.zip}"
}

fetch "$sans_tag" plex-sans-variable.zip
fetch "$mono_tag" ibm-plex-mono.zip

mkdir -p "$out"
cp "$work/plex-sans-variable/fonts/complete/ttf/IBM Plex Sans Var-Roman.ttf" \
  "$out/IBMPlexSans-Variable.ttf"
for weight in Regular Medium SemiBold; do
  cp "$work/ibm-plex-mono/ibm-plex-mono/fonts/complete/ttf/IBMPlexMono-$weight.ttf" "$out/"
done
cp "$work/ibm-plex-mono/ibm-plex-mono/LICENSE.txt" "$out/OFL.txt"

echo "IBM Plex ($sans_tag, $mono_tag) → $out"
