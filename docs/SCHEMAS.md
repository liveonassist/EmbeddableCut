# Schemas

Every format EmbeddableCut persists or exchanges has one owner, an explicit version, a schema it's validated against, and a migration from each version before. This page is the policy; `engine/src/schema/` is the code.

## The formats

| Format | Version | Owner | Where it lives |
| --- | --- | --- | --- |
| Project (`project.json`) | integer, `project.schemaVersion` | EmbeddableCut: `engine/src/shared/projects/migrations/` | the workspace, and inside every project document |
| Project document | integer, `schemaVersion` | EmbeddableCut: `engine/src/schema/project-document.ts` | the SDK's load and save, the render API, other clients |
| Asset record | integer, versioned with the document | EmbeddableCut: `engine/src/schema/asset.ts` | a project document's `assets` |
| Edit operation | the render API's `apiVersion` | EmbeddableCut: `render/lib/contract.mjs` | the SDK's `apply`, `render/edit.mjs`, the bridge |
| Bridge messages | `BRIDGE_VERSION` | EmbeddableCut: `sdk/src/bridge/protocol.ts` | iframe and WebView hosts ([`BRIDGE.md`](BRIDGE.md)) |
| Workspace layout | `"2.0"` in `.embeddablecut-workspace.json` | EmbeddableCut: `engine/src/infrastructure/storage/workspace-fs/` | the workspace folder |
| Bundle manifest (`.embeddablecut.zip`) | `"1.0"` | EmbeddableCut: `engine/src/features/project-bundle/` | project bundles |
| JSON snapshot | `"1.0"` | EmbeddableCut: `engine/src/features/project-bundle/` | the editor's JSON export |

`SCHEMA_VERSIONS` in `engine/src/schema/versions.ts` lists the current version of each data format in one place.

### The project document

The project document is the portable format: a project, the asset record for every media item it references, and the extensions it can't render faithfully without.

```json
{
  "format": "embeddablecut.project",
  "schemaVersion": 1,
  "project": { "id": "…", "schemaVersion": 1, "metadata": { "width": 1920, "height": 1080, "fps": 30 }, "timeline": { "…": "…" } },
  "assets": [{ "id": "…", "fileName": "clip.mp4", "mimeType": "video/mp4", "source": { "type": "url", "url": "https://…" }, "…": "…" }],
  "requires": [{ "kind": "effect", "id": "acme.glow" }]
}
```

It carries two versions on purpose. The envelope's `schemaVersion` counts changes to the envelope; `project.schemaVersion` counts changes to the project, the same number a workspace's `project.json` carries. Keeping them apart means a project migration never renumbers the envelope, and a change to the envelope never touches the project's numbering.

The editor's workspace keeps FreeCut's layout, under EmbeddableCut's file names: `project.json` per project and `metadata.json` per media. A document is assembled from those, and taken apart into them.

JSON Schema for each portable format is generated from the zod schema the engine validates with and committed in [`schemas/`](../schemas), for clients that don't run TypeScript. A test fails when the committed copy drifts; `npx vp test run src/schema -u` in `engine/` regenerates it.

## Versions

- **Data versions are not package versions.** A format's version counts changes to that data, nothing else. The SDK's semver, the render API's `apiVersion` and a format's `schemaVersion` move independently: an SDK release that writes the same data keeps every schema version.
- **Every change to a format bumps its version,** additive ones included, so a reader knows exactly what it's reading. One change, one bump, one migration.
- **Until EmbeddableCut's first release, its own formats change in place.** Nothing outside the repo reads them yet, so the project document, the asset record and the bridge stay at v1 and change without a bump or a migration. Versioning starts with the first release.
- **A version has one owner,** the module in the table above. Only that module defines the version, the schema and the migrations.
- **No implicit versions.** Everything is written with its version, and a project without one is refused.

## Reading

- **Older versions are migrated** forward step by step, each migration a pure function from version N to N+1 (`shared/projects/migrations/migrations.ts`), then normalized.
- **Unversioned projects are refused** with `SCHEMA_MIGRATION_FAILED` (`ProjectSchemaTooOldError` for a bare project). No migration reaches them.
- **Newer versions are refused** with `SCHEMA_TOO_NEW` (`ProjectSchemaTooNewError` for a bare project). Reading what it can and saving it back would silently drop what the newer version added, so an older engine never opens one.
- **Then the whole is validated.** A document that doesn't match its schema is refused with `SCHEMA_INVALID` and the paths of what's wrong. Nothing is partially read.
- **Unknown fields are errors, not losses.** The document, its project and its assets are strict, so a misspelled or foreign field is reported rather than dropped on the next save.
- **Repairs are reported.** Normalization that fixes something (overlapping items, a shape missing its type) and items whose media has no asset record come back as warnings beside the document, never silently.

`SchemaError.code` is one of `SCHEMA_UNKNOWN_FORMAT`, `SCHEMA_TOO_NEW`, `SCHEMA_MIGRATION_FAILED` and `SCHEMA_INVALID`. These are stable: hosts and the render API switch on them.

## Changing a format

1. Change the type and the zod schema in the owning module.
2. Bump its version and add the migration from the previous one (once released; see [Versions](#versions)). A migration never needs anything but the document: no network, no stores, no clock.
3. Regenerate the JSON Schema (`npx vp test run src/schema -u` in `engine/`) and commit it with the change.
4. Add a test that reads a document of the previous version and checks what the migration did.
5. Say what changed and why in the commit message.

Breaking changes are allowed when they make the format better; pre-1.0 they land without compatibility shims beyond the migration itself. What's never allowed is a change a reader can't detect, or data a migration throws away without saying so.

### The project schema

EmbeddableCut forked the project schema from FreeCut's at version 15, then collapsed those fifteen versions into a new version 1 and dropped their migrations. Projects saved before the reset, FreeCut's included, aren't read: one without a `schemaVersion` is refused as too old, and one at 2 to 15 as too new, since those numbers now belong to EmbeddableCut's own later versions. From version 1 on, the project schema changes with a bump and a migration, pre-1.0 included.

A track being ducked carries optional `sidechain` settings. `sourceTrackIds` lists one or more distinct source tracks in the same timeline. An absent sidechain leaves the mix unchanged.

A composition made as a compound clip carries optional `trackSources`: for each of its track IDs, the track in the parent timeline it was compounded from, which dissolving returns clips to when that track is still free. A composition without it dissolves onto the wrapper's lane and the free lanes above it, as older ones always have.

Fields EmbeddableCut added before the full fork, without a bump, which projects from before them simply lack:

| Field | Type | Meaning |
| --- | --- | --- |
| `frameRate` on video items | number, `> 0` | The rate the clip's picture updates at, held on a grid from timeline frame 0 (`shared/timeline/clip-frame-rate.ts`). Unset, or at or above the timeline's fps, plays every frame. |

## Extensions and other clients

- **A document names the custom effects, transitions and media providers it uses** in `requires`. A renderer or editor that hasn't registered one refuses the document instead of rendering it wrong; built-ins are never listed.
- **A `memory` asset has no bytes anywhere but the editor that added it,** which had no workspace. A document with one is a draft: upload the asset and swap it to a URL before saving it somewhere another session reads ([`MEDIA.md`](MEDIA.md#deferred-uploads)).
- **Credentials are never persisted.** An asset's `source` says where its bytes are; a URL that expires carries `expiresAt` and a stable `key` the host's resolver renews it from at open time.
- **Other clients read the JSON Schema** in `schemas/` and follow the same rules: migrate what's older, refuse what's newer, report what's repaired. A client that only displays a project may read a newer document read-only, but must never write it back.
