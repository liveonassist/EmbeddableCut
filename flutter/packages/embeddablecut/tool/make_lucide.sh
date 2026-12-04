#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
#
# Generates the Lucide icon font and lib/src/theme/lucide.g.dart from
# lucide-static, at the version the web editor pins @lucide/svelte to, so both
# draw the same glyphs. Never bump it apart from the web's.
#
# Run from anywhere inside `nix develop .#flutter-check` (npm, node, dart).

set -euo pipefail

version='0.479.0'

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

(cd "$work" && npm pack --silent "lucide-static@$version" >/dev/null)
tar -xzf "$work/lucide-static-$version.tgz" -C "$work"

mkdir -p "$package/assets/icons"
cp "$work/package/font/lucide.ttf" "$package/assets/icons/lucide.ttf"
cp "$work/package/LICENSE" "$package/assets/icons/LICENSE-lucide.txt"
chmod 644 "$package/assets/icons/lucide.ttf" "$package/assets/icons/LICENSE-lucide.txt"

node "$package/tool/make_lucide_dart.mjs" \
  "$work/package/font/info.json" "$version" \
  >"$package/lib/src/theme/lucide.g.dart"
dart format "$package/lib/src/theme/lucide.g.dart" >/dev/null

echo "Lucide $version → assets/icons/lucide.ttf, lib/src/theme/lucide.g.dart"
