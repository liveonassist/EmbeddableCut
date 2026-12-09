# Bridge

The bridge drives an editor from outside its page: from the page that embeds it in an iframe, or from a native shell that shows it in a WebView. It's JSON messages mapped onto the SDK's `Editor`, so anything a host can do with `createEditor` it can do over the bridge. `sdk/src/bridge/` is the implementation; this page is the reference another implementation (Dart, Swift, Kotlin) follows.

The protocol is versioned on its own: `BRIDGE_VERSION` (1) changes when a message's shape changes, independently of the SDK's version and of the data formats in [`SCHEMAS.md`](SCHEMAS.md).

## Connecting

| Where the editor runs | Transport | How it connects |
| --- | --- | --- |
| An iframe (`mountEditorFrame`) | a `MessagePort` | The editor page posts `{"protocol":"embeddablecut.bridge","version":1,"type":"hello"}` to its parent. The host answers with `{…,"type":"connect"}` and the port, posted to the frame's origin only. The page accepts connections only from the origins in its `?parent=` parameter. |
| A WebView | strings | The shell adds a JavaScript channel named `EmbeddableCutHost` before the page loads. The page sends JSON with `EmbeddableCutHost.postMessage(json)`, and the shell sends JSON by running `window.embeddableCutBridge.receive(json)`. |

Both start with the guest's `ready` event. Send nothing before it.

## Messages

Every message carries `"protocol": "embeddablecut.bridge"` and `"version": 1`.

```jsonc
// host → editor: a request
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 7, "method": "timeline.apply",
  "params": { "operations": [{ "op": "addText", "text": "Hello" }] } }

// editor → host: its response, matched by id
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 7, "ok": true, "result": [{ "op": "addText", "detail": { "id": "…", "trackId": "…", "from": 0 } }] }
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 8, "ok": false,
  "error": { "code": "SCHEMA_TOO_NEW", "message": "…", "details": [] } }

// editor → host: an event
{ "protocol": "embeddablecut.bridge", "version": 1, "event": "playback", "payload": { "frame": 120, "playing": true } }
```

`id` is the host's to choose; responses can arrive out of order. A request in another protocol version is answered with `BRIDGE_VERSION`, an unknown method with `UNKNOWN_METHOD`. A request cancelled with `request.cancel` fails with `ABORTED` ([below](#cancelling-a-request)). Every other error code is the editor's own: `EditorError` codes (`NO_PROJECT`, `EXTENSION_MISSING`, `MEDIA_SOURCE_DISABLED`, …) and `SchemaError` codes (`SCHEMA_INVALID`, `SCHEMA_TOO_NEW`, …).

### Methods

| Method | Params | Result |
| --- | --- | --- |
| `editor.describe` | — | `sdkVersion`, `bridgeVersion`, `schemaVersions`, `operations`, `platform` (what the browser supports: `getPlatformSupport()`), `workspace`: `"folder"`, `"private"` or `"none"` |
| `editor.storagePersisted` | — | whether the origin's storage is persistent, or `null` where the browser can't say |
| `editor.requestPersistentStorage` | — | whether it is now. Firefox asks the user, so send it from a gesture in the host page |
| `project.create` | `name`, `width?`, `height?`, `fps?`, `backgroundColor?` | the project's `id`, `name`, `width`, `height`, `fps`, `backgroundColor` |
| `project.update` | `name?`, `width?`, `height?`, `fps?`, `backgroundColor?`, `framing?`: `"fit"`, `"fill"` or `"keep"` | the project |
| `project.load` | `document`: a project document | `project`, `migrated`, `warnings` |
| `project.open` | `projectId`, `allowUpgrade?` | the project (a workspace project) |
| `project.toDocument` | — | the project document |
| `project.toBundle` | — | a binary result: the project and its local media in one file |
| `project.isDirty` | — | whether there are unsaved changes |
| `project.markSaved` | — | `null` |
| `project.save`, `project.close` | — | `null` |
| `timeline.apply` | `operations`: edit operations ([`schemas/edit-operation.v1.schema.json`](../schemas/edit-operation.v1.schema.json)) | each op's `op`, `callerId`, `detail` |
| `timeline.undo`, `timeline.redo` | — | `null` |
| `timeline.get` | — | the timeline as it would be saved |
| `timeline.zoomToFit` | — | `null` |
| `playback.play`, `playback.pause` | — | `null` |
| `playback.seek` | `frame` | `null` |
| `playback.state` | — | `frame`, `playing` |
| `media.list` | — | asset records |
| `media.addUrl` | `url`, `fileName?`, `mimeType?`, `key?`, `expiresAt?`, `fetchable?` | the new asset record |
| `render.frame` | `frame?`, `atSeconds?`, `width?`, `height?`, `format?`, `quality?`, `gpuEffects?` (as `render.export`) | a binary result |
| `render.export` | `settings?`, `inFrame?`, `outFrame?`, `gpuEffects?`: `"require"` (the default) or `"skip-if-unavailable"` ([`sdk/README.md`](../sdk/README.md#exporting)). Cancellable ([below](#cancelling-a-request)) | a binary result with `durationSeconds`, `settings`, `warnings` |
| `request.cancel` | `id` of a request the host sent | `null`, whether or not that request could stop |
| `gpu.status` | — | the GPU's status, as `editor.gpu.status()` ([`sdk/README.md`](../sdk/README.md#the-gpu)) |
| `gpu.options` | — | the GPUs the browser offers for each power preference |
| `gpu.select` | `selection`: `"ask"`, `"default"`, `"low-power"`, `"high-performance"`, or `"host"` to be asked with `gpuSelect` events | `null` |
| `gpu.answerSelect` | `id` of a `gpuSelect` event, `preference`: `"default"`, `"low-power"` or `"high-performance"` | `null` |
| `gpu.choose` | `preference`: the user's choice, under `ask` | `null` |
| `gpu.ask` | — | whether the editor's GPU dialog opened (`false` where there's nothing to choose) |
| `gpu.reset` | — | `null` |
| `settings.setPolicy` | `policy`: `{ "values"?, "locked"?, "hidden"? }` (setting keys), or `null` | `null` |
| `ui.setTheme` | `theme`: `"dark"`, `"light"`, `"system"`, or `{ "mode", "tokens" }` | `null` |
| `ui.setFeatures` | `features`: `{ "<feature id>": true \| false \| "locked" }`, replacing the last set ([EMBEDDING.md](EMBEDDING.md#hiding-and-locking-features)) | `null` |
| `ui.setActions` | `actions`: `{ "save"?, "exportVideo"?, "exportBundle"?, "deliver"?, "help"?: true \| { "label"?, "icon"? }, "saveAs"?: { "label", "icon"? } }`, the actions the host takes over, replacing the last set ([Actions](#actions)) | `null` |
| `ui.openPanel` | `id`: a built-in media sidebar tab's or a contributed panel's ([EMBEDDING.md](EMBEDDING.md#media-sidebar-panels)) | `true`, or `false` when no tab the user could open has that `id` |
| `ui.runDefaultAction` | `id` of a waiting action | `null`, once the editor's own behavior has run |
| `ui.completeAction` | `id` of a waiting action, `error?` | `null` |

A **binary result** is `{ "mimeType", "fileName"?, "data", "encoding"? }`. Over a port `data` is a `Blob`, which a port carries by reference so the file is never read into memory; over strings it's base64 and `encoding` is `"base64"`. A transport with a channel of its own for bytes (`BridgeTransport.sendBinary`) sends them there instead, and the result carries `ref` and `size` in place of `data`: the native page uploads them to its shell's loopback server, since base64 through a web view's string channel stalls both sides on anything the size of a video.

### Cancelling a request

`request.cancel` with a request's `id` stops it, if it can stop: `render.export` and `render.exportWithProgress` can. The cancelled request then fails with `ABORTED`, having released what it held, and the editor carries on as before; one that can't stop runs to its end and answers as usual. A host that disconnects cancels whatever it left running.

```jsonc
// host → editor
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 9, "method": "render.export", "params": { "inFrame": 0, "outFrame": 60 } }
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 10, "method": "request.cancel", "params": { "id": 9 } }
// editor → host
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 10, "ok": true, "result": null }
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 9, "ok": false, "error": { "code": "ABORTED", "message": "Render cancelled" } }
```

`RemoteEditor.call` does this for a `signal`: `framed.editor.call('render.export', { inFrame: 0, outFrame: 60 }, { signal })` rejects with an `AbortError` as soon as the signal aborts, and sends `request.cancel`.

### Native shells

The page native shells load (`native.html`, `ui/src/native/`) serves the methods above and adds what a native editor UI needs, through `ServeBridgeOptions.methods`. They follow the engine rather than a version, since the page ships inside the shell that loads it ([`flutter/AGENTS.md`](../flutter/AGENTS.md#the-engine)):

| Method | What it does |
| --- | --- |
| `state.watch` | `slices`: mirrors the engine's state as `state` events, `{ rev, slices: { <name>: { set?, upsert?, remove? } } }`: each slice whole first, then what changed |
| `actions.invoke`, `actions.list` | `name` (`timeline.splitItem`, `selection.selectItems`, …), `args`: the engine's own actions, as the web editor's components call them |
| `media.addDeviceFiles` | `files`: `{ id, fileName, mimeType? }` the shell serves at `/files/<id>`, added as URL media keyed `device:<id>` |
| `media.followFilmstrip`, `media.unfollowFilmstrip` | `filmstrip` events with new frames packed into one upload |
| `media.waveform` | `mediaId`, `pixelsPerSecond`: peaks as float32, uploaded |
| `render.exportWithProgress` | `render.export`, with `exportProgress` events. Cancellable |

### Events

| Event | Payload |
| --- | --- |
| `ready` | — |
| `project` | the project's `id`, `name`, `width`, `height`, `fps`, `backgroundColor`, after a create, load or open |
| `projectChange` | the project, after its name, canvas, frame rate or background changed |
| `change` | — (anything in the project changed: an edit, its settings, undo or redo) |
| `dirty` | whether there are unsaved changes, when that changes |
| `playback` | `frame`, `playing` |
| `notification` | `level` (`info`, `success`, `warning`, `error`), `message`, for a host showing no editor UI |
| `action` | `id`, `action`, and `trigger` for a save or `file` for a delivery: an action the host took over ([Actions](#actions)) |
| `gpu` | the GPU's status, whenever it changes |
| `gpuDevice` | `kind`: `"gone"` (with `cause`: `"lost"` or `"released"`) or `"ready"`, and `generation` |
| `gpuChoice` | the GPUs offered, when the selection is `ask` and the user should choose (a host without the editor UI asks them, then calls `gpu.choose`) |
| `gpuSelect` | `id`, `options`: under `gpu.select` `"host"`, the GPUs offered, for the host to answer with `gpu.answerSelect` |

### Actions

A host can take over saving, exporting, the export dialog's download and help ([EMBEDDING.md](EMBEDDING.md#taking-over-saving-and-exporting)). It names them in `ui.setActions`; from then on, when the user saves or exports, the editor sends an `action` event instead of doing it, and waits.

```jsonc
// editor → host
{ "protocol": "embeddablecut.bridge", "version": 1, "event": "action",
  "payload": { "id": 3, "action": "save", "trigger": "auto" } }
// host → editor: optionally, the editor's own behavior first (here, the workspace save)
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 41, "method": "ui.runDefaultAction", "params": { "id": 3 } }
// host → editor: always, once the host is done; an error is shown to the user
{ "protocol": "embeddablecut.bridge", "version": 1, "id": 42, "method": "ui.completeAction", "params": { "id": 3 } }
```

- `ui.setActions` takes each action as `true`, or as `{ "label", "icon" }` (a Lucide name) to rename its button or menu entry. `saveAs` always has a `label`: the editor has none of its own to fall back on.
- `action` is `save`, `saveAs`, `exportVideo`, `exportBundle`, `deliver` or `help`. A `save` carries its `trigger` (`user`, `auto`, `leave`, `export`); a `deliver` carries the rendered `file` as a binary result, with `subtitles` (`fileName`, `content`) when the export wrote a sidecar.
- Every action waits for its `ui.completeAction`: the Save button spins and the unsaved marker stays until then. `error` fails it as the editor's own failures do.
- When the host disconnects, the actions it took go back to the editor's own, and those still waiting fail.
