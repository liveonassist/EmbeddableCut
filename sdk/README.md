<!-- SPDX-License-Identifier: MIT -->
# EmbeddableCut SDK

Drive EmbeddableCut's editing engine from your own app: build and change projects, apply edit operations, render frames and export video in the browser, with or without the editor on screen.

```ts
import { createEditor } from '@embeddablecut/sdk'

const editor = await createEditor({ media: { local: false, url: true } })
await editor.createProject({ name: 'Launch', width: 1920, height: 1080, fps: 30 })

editor.apply([
  { op: 'addTrack', callerId: 'titles', kind: 'video' },
  { op: 'addText', trackId: { $ref: 'titles#/detail/trackId' }, text: 'Hello', durationInFrames: 90 },
])

const poster = await editor.renderFrame({ frame: 45, format: 'image/webp' })
const { blob } = await editor.export({ settings: { codec: 'avc', container: 'mp4', quality: 'high' } })

const document = editor.toDocument() // a portable project document, ready to store
editor.dispose()
```

## Projects

- `createProject({ name, width, height, fps })` starts an empty project.
- `loadDocument(json)` opens a project document. Older documents are migrated; newer or invalid ones are refused with a `SchemaError`, never read partially.
- `toDocument()` returns the project with every media asset it references, and the custom extensions it needs.
- `updateProject({ name?, width?, height?, fps?, backgroundColor?, framing? })` changes the loaded project, its timeline with it, as one undo step. Times survive a new frame rate, and clips that met still meet. Clips that fill the canvas meet its new shape letterboxed (`framing: 'fit'`), cropped (`'fill'`) or untouched (`'keep'`), as they do now when omitted; text, shapes and placed clips scale with it. `editor.framing` reads it back. `projectChange` fires with the new `ProjectInfo`, whoever changed it.
- `toBundle()` is the project as one file, with the bytes of the local media it uses; `loadBundle(file)` opens one, or a bare document's JSON. URL assets stay URLs, resolved again by their keys.

### Saving

`editor.dirty` says whether there are unsaved changes and the `dirty` event when that changes, for a `beforeunload` warning or a save button; `markSaved()` clears it. A document's URL assets may have expired by the time it's opened: give each a `key`, and `media.resolve` is asked by it before anything is read. `media.findMissing()` checks the lot and returns those that are gone, which then show as missing in the editor. A document's local assets open only where they were added; `toBundle()` carries them.

## Media

- `media.addUrl({ url, key })` adds a remote file, read in place with range requests; `media.resolve` in the options signs and renews URLs ([`docs/MEDIA.md`](../docs/MEDIA.md)).
- `media.addUrls(list, { concurrency, onProgress })` adds many, several probed at once, in order; one that fails is reported in its result. A URL with a comfortable `expiresAt`, or `fetchable: true`, isn't resolved until it's expiring or refused.
- `media.addFiles(files)` adds `File`s: into the workspace (OPFS unless the host names another), or held in memory with `workspace: 'none'`. `media.accept` in the options refuses files by type, length or size (`MEDIA_REFUSED`).
- `media.pending()`, `media.read(id)` and `media.replaceWithUrl(id, { url, key })` upload what the timeline uses when the user saves, swapping each asset to its URL in place ([deferred uploads](../docs/MEDIA.md#deferred-uploads)).
- `media.list()`, `media.get(id)` and `media.remove(ids)` read and remove the project's media, as asset records.

## Editing

`apply(op | ops)` runs edit operations as one undo step: `addTrack`, `addText`, `addItem`, `addClip`, `updateItem`, `moveItem`, `removeItems`, `split`, `trimStart`, `trimEnd`, the transition, keyframe, effect and transform ops, `setInOutPoints`, and any an extension adds (`editor.operations` lists them). `addClip` plays the part of its media from `sourceStartSeconds` to `sourceEndSeconds` (all of it by default), leaving the rest to trim out to, and leaves out its sound with `audio: false`. `setInOutPoints` marks the range the editor's export offers, both points in frames with `inPoint` before `outPoint`, or both `null` to clear them; past the timeline's end they're clamped to it, as the editor's markers are (the content's end, or 10 s into a shorter timeline). `export` takes its range from `inFrame` and `outFrame`, so pass them to export that range. With `insert: true` it makes room first: the clip at `from` is split, and everything after moves later on every track that ripples (unlocked, sync lock on). An op can refer to an earlier op's result with `{ "$ref": "<callerId>#/detail/<field>" }`. `undo()`, `redo()`, `canUndo` and `canRedo` work as in the editor.

### Transcript captions

```ts
if (await editor.prepareTranscript(mediaId) === 'ready') {
  const added = await editor.addTranscriptCaptions(mediaId, [clipId])
}
```

`prepareTranscript` reuses the media's stored transcript or runs transcription with the user's settings. It needs a workspace (OPFS by default). Cancelling the job, closing or replacing the project, or disposing the editor returns `'cancelled'`. A disabled `transcriptCaptions` with empty `cues` stays empty, so a clip can supply just the `style` for later.

`addTranscriptCaptions` uses the stored transcript without starting a job. Pass a nonempty list of clip IDs: it never guesses from the selection or playhead. It leaves existing captions alone, selects the new subtitle items and returns their count. One undo removes them. If the project closes or is replaced while the transcript loads, the call rejects with `NO_PROJECT`; disposal rejects it with `EDITOR_DISPOSED`.

## Exporting

`export({ settings, inFrame, outFrame, onProgress, signal })` renders the project in the browser with the same code as a server render, and returns the file with the settings it used and its `warnings`: machine-readable degradations such as `CODEC_FALLBACK`.

An `AbortSignal` cancels an export, for one the user called off or a short trial export a host runs in the background. The export then rejects with a `DOMException` named `AbortError`: at once while it prepares (fonts, the GPU check, resolving media), before the next frame while it renders. A signal already aborted starts nothing. A cancelled export releases its encoder, decoders and partial file, and leaves the editor as it was: playback, `renderFrame` and the next export work as before.

```ts
const controller = new AbortController()
const probe = editor.export({ inFrame: 0, outFrame: 60, signal: controller.signal })
controller.abort() // probe rejects with an AbortError
```

Gaussian blur falls back to Canvas2D. Other GPU effects need WebGPU, which some browsers lack (Firefox on Linux and Intel Macs, [`docs/BROWSERS.md`](../docs/BROWSERS.md)). There the preview draws the project without them, but an export refuses it rather than drop them unannounced. A host that wants the export to match the preview passes `gpuEffects: 'skip-if-unavailable'`: the effects are left out, and `warnings` carries `WEBGPU_EFFECTS_SKIPPED` for the host to tell the user. Transitions fall back to Canvas2D either way, with `WEBGPU_TRANSITION_FALLBACK`. `renderFrame` takes the same option, so a still matches the preview too.

```ts
const { blob, warnings } = await editor.export({ gpuEffects: 'skip-if-unavailable' })
if (warnings.some((w) => w.code === 'WEBGPU_EFFECTS_SKIPPED')) notify('Exported without effects: this browser has no WebGPU')
```

## Settings and guards

A host decides what its users may change. Both apply to every path into the engine: the editor UI, its shortcuts and `apply`.

```ts
const editor = await createEditor({
  // Forced over the user's persisted values for this editor; their own stay saved.
  settings: { values: { autoSaveInterval: 0 }, locked: ['autoSaveInterval'], hidden: ['hotkeyOverrides'] },
  // Asked with every item an edit would take off the timeline; false rolls the edit back.
  guards: { remove: (items) => !items.some((item) => item.mediaId === streamMediaId) },
})
```

- A locked setting can't be changed; a hidden one is left out of the settings dialog. `setSettingsPolicy(policy | null)` replaces the policy, and `dispose()` removes it.
- A refused edit leaves no undo step. In the UI it raises a `notification`; in `apply` it throws `EDIT_REFUSED` with the protected items as `details`, and the ops after it don't run. `setGuards(guards | null)` replaces the guards.
- Trimming, splitting (the left half keeps its id) or cutting a range out of an item doesn't remove it; deleting its media does, and is refused with it.

## The GPU

The editor keeps one WebGPU device for the page; the preview, effects, transitions and scopes share it. `editor.gpu.status()` says what it runs on and what happened to it: the adapter, the path (`webgpu` or `canvas2d`), the selection, device losses and recoveries, whether preview decoders opened in hardware, and how frames reach the GPU. The `gpu` event sends it on every change, `gpuDevice` when a device goes or a new one is ready.

- **A lost device recovers.** When the browser loses it (a driver reset, a GPU process crash), the preview draws on the 2D canvas, a new device is requested after a second, and everything rebuilds on it. After four losses in two minutes the editor stops (`recovery: 'exhausted'`) until `editor.gpu.reset()`.
- **Which GPU.** Browsers can't list GPUs: the editor can ask for a `low-power` or a `high-performance` one, and Chrome on Windows ignores that and uses the GPU Windows gave Chrome. Where the two requests get different GPUs, the default (`ask`) has the editor UI ask the user once and keep the answer; a host without the UI hears `gpuChoice` and calls `editor.gpu.choose(preference)`.
- **The host can decide instead**, with `gpu.selection`: `'default'` or a fixed preference never asks, and a function picks among the GPUs offered. `editor.gpu.select()` changes it later, moving to the other GPU if that changes the request.
- **Advice.** Where the preview struggles on an integrated GPU, system health says how to move the browser to a faster one (Windows' graphics settings, where the editor can't). `gpu.advice: false` turns it off.

```ts
const editor = await createEditor({
  // Always the discrete GPU where the browser lets us choose; no question, no advice.
  gpu: { selection: (offered) => (offered.length > 1 ? 'high-performance' : 'default'), advice: false },
})
editor.on('gpuDevice', (change) => change.kind === 'gone' && change.cause === 'lost' && report(editor.gpu.status()))
```

## Extensions

```ts
editor.extensions.install({
  id: 'acme.looks',
  effects: [tintEffect],             // WebGPU effect definitions
  transitions: [{ definition, renderer, gpu }],
  operations: { addLowerThird: (op) => { /* … */ } },
  mediaProviders: [acmeMediaProvider],
})
```

A document that uses a custom effect or transition lists it in `requires`, and an editor or renderer without that extension refuses the document with `EXTENSION_MISSING` instead of rendering it wrong. Install the same extensions wherever a document is opened: in the editor, in the browser that exports it, and on the render server.

## One editor per page

The engine's state is per page, so one editor is live at a time and `createEditor` refuses a second with `EDITOR_ACTIVE`. Dispose one before creating the next, or run several side by side in iframes.
