# FreeCut

EmbeddableCut is a full fork of [FreeCut](https://github.com/walterlow/freecut). It forked at FreeCut's `5ceeeb38` (29 October 2026), the last FreeCut commit merged here, and nothing merges from FreeCut any more. Any file can change, move, or be renamed or restructured as the design asks. A FreeCut fix or feature worth having is ported by hand.

## Where FreeCut's files went

FreeCut is one React app under `src/`. At the fork, its framework-free half lived in the engine at the same paths, and its UI had been ported to Svelte in `ui/`, file for file. Paths only drift from here, but this is still where to look first for FreeCut's file:

| FreeCut | Here |
| --- | --- |
| `src/<path>` (everything without React) | `engine/src/<path>` |
| `src/<path>.tsx` (React components) | `ui/src/<path>.svelte`, or a folder `ui/src/<path>/` for a file of several components |
| `src/<path>/use-<name>.ts` (React hooks) | `ui/src/<path>/use-<name>.svelte.ts` |
| `src/<path>.ts` (UI-only helpers beside components) | `ui/src/<path>.ts` |
| `src/main.tsx`, `src/bootstrap.ts` | `ui/src/main.ts`, `ui/src/bootstrap.ts` |
| `src/index.css` | `ui/src/styles/app.css` |
| `src/routes/`, `src/routeTree.gen.ts` | `ui/src/routes/` and `ui/src/app/route-tree.ts` |
| `headless/<file>` | `render/<file>` |
| `scripts/check-*.mjs`, allowlists | `scripts/checks/` |
| `scripts/changelog-*.mjs`, `preview-sync-stress.mjs`, `CHANGELOG.md` | `ui/scripts/`, `ui/CHANGELOG.md` |
| `index.html`, `headless.html`, `public/`, `vite.config.ts` | `web/` |
| `DESIGN.md`, `PRODUCT.md` | `docs/` |

The renderer (`engine/src/runtime/renderer/`, `engine/src/infrastructure/gpu-*/` and `render/`) had left FreeCut's behind well before the fork: frames compose on the GPU ([`RENDERING.md`](RENDERING.md#performance)), and `render/` is a CLI and a container rather than FreeCut's HTTP service. A FreeCut renderer change rarely applies as written.

## Porting a change

```sh
just upstream fetch          # adds the `upstream` remote if needed; its push URL is disabled
just upstream status [since] # FreeCut's commits after `since` (the fork point by default), and where their files live here
```

- **Read the change, then write it here.** `git show <commit>` or `git diff <from> upstream/main -- src/<path>` gives FreeCut's diff. Carry what applies into our file, and review it like any outside code.
- **A React change goes into its Svelte twin** following [`ui/AGENTS.md`](../ui/AGENTS.md#porting-from-react). A new React file is ported where the table above puts it.
- **One port, one commit,** naming FreeCut's commit in the body (`Ported from FreeCut <sha>`), so `git log --grep` shows what's already been carried and `just upstream status <sha>` can start after it. FreeCut is MIT like us, so its code needs no notice beyond the one in `LICENSE`.
- **FreeCut's brand and community links aren't carried:** its logo and Discord icon, `src/config/community.ts` and `src/shared/utils/github-stars.ts`.
- **EmbeddableCut names itself.** Files the editor writes are EmbeddableCut's (`.embeddablecut-workspace.json`, `.embeddablecut.zip`, `EmbeddableCutProjects`, …). Locale strings name the product as `{{productName}}`, so a ported string saying "FreeCut" gets the same substitution, and a name FreeCut adds (`.freecut-<x>`) gets ours.
- **The project schema is ours** ([`SCHEMAS.md`](SCHEMAS.md#the-project-schema)). A FreeCut migration doesn't port as a migration: if its change is worth having, make it a change to our schema, with our next version.
- `just check all` is the bar for a port, and `just check render` too for one that touches rendering.
- Never push to the `upstream` remote. A fix to code both projects share can be offered to FreeCut as a pull request from a fork of theirs.
