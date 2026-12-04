# SPDX-License-Identifier: MIT

# List upstream recipes and their descriptions.
default:
    @just --list upstream

# Fetch FreeCut's main branch, adding the `upstream` remote if it's missing.
[working-directory('..')]
fetch:
    scripts/tasks/upstream.sh fetch

# Show FreeCut's commits after `since` (the fork point by default), and where the files they touch live here.
[working-directory('..')]
status since="":
    scripts/tasks/upstream.sh status {{ since }}
