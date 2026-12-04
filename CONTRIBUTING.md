# Contributing

Thanks for your interest in EmbeddableCut! This page covers how changes land. For building and running from source, start with [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md); for code conventions, read the `AGENTS.md` in the root and in each directory you touch — they're written for people as much as for tools.

## Workflow

- Work in the Nix dev shell (`nix develop`). It is the only supported toolchain.
- Keep commits small and focused: `area: imperative summary` (`engine: keep linked clips together through a ripple trim`), then a body explaining **why**.
- Before opening a pull request, run the gates CI runs:

  ```sh
  just check all
  just check nix
  ```

- Architecture changes — anything that bends an invariant in [`engine/AGENTS.md`](engine/AGENTS.md) — need a discussion in the pull request description first.

## FreeCut

EmbeddableCut is a full fork of [FreeCut](https://github.com/walterlow/freecut): nothing merges from it, and any file can change. A FreeCut fix or feature worth having is ported by hand; [`docs/UPSTREAM.md`](docs/UPSTREAM.md) explains how. A fix to code both projects share can be offered to FreeCut too.

Files that came from FreeCut aren't format-clean. Reformat one only in a commit of its own, so the commits that change behavior stay readable.

## Licensing

EmbeddableCut is [MIT](LICENSE), and so is everything contributed to it.

- **Your own work,** including what you write with tools such as AI assistants: you're responsible for being entitled to contribute it.
- **Someone else's code only with its license.** Put it in a commit of its own, keep its copyright and license notice, and say in the pull request where it came from and what its license is. Its license must allow distribution under MIT.
- New source files carry an SPDX header: `// SPDX-License-Identifier: MIT`.
