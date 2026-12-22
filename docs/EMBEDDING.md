# Embedding the editor

`@embeddablecut/ui` puts the editor, or just its preview, in any page, whatever framework the page uses. The editor is driven through the SDK's `Editor` ([`sdk/README.md`](../sdk/README.md)), the same API a host without the UI uses.

## Choosing a mode

| | What you get | Instances per page |
| --- | --- | --- |
| `mountEditor(target, options)` | The full editor in a shadow root (or straight in the page with `isolation: 'none'`), driven by an in-page `Editor` | one at a time |
| `mountEditorFrame(target, { src })` | The full editor in an iframe, driven by a `RemoteEditor` over the [bridge](BRIDGE.md) | any number |
| `mountPreview(target, { editor })` | Only the playable composition, for hosts with their own editing UI | one, beside the editor's engine |
| `mountApp(target)` | The whole app: landing page, projects, docs, editor (what `web/` ships) | one |
| `createEditor()` from the SDK (the kit's library exports it too) | No UI: edit, play, render and export headless | one per page |

The engine's state is per page, so a second `mountEditor` is refused until the first is unmounted. Editors in iframes each have their own engine.

## Serving

- The editor needs WebCodecs, and WebGPU for GPU effects and transitions. Gaussian blur falls back to Canvas2D. Without WebGPU the preview leaves other GPU effects out and an export refuses a project that has them, unless the host exports (or renders a frame) with `gpuEffects: 'skip-if-unavailable'` ([`sdk/README.md`](../sdk/README.md#exporting)). Cross-origin isolation is optional: only the AI features (transcription, text to speech) use it, to run their models on the CPU with threads, and without it they run on one. To have it, serve the host page (and the iframe page) with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`). Those headers come with a cost to the host: an isolated page has to be loaded as a page, not navigated to within a single-page app, and can only embed cross-origin content that opts in.
- `npm run build` in `ui/` writes the library to `dist/lib/` (`embeddablecut.js`, with the stylesheet inside it, plus its workers and chunks) and the iframe page to `dist/embed/` (`embed.html`, which loads its assets relatively, so it can be served from any path).
- Hosts in this workspace can import `@embeddablecut/ui` as source and bundle it with Vite and `@sveltejs/vite-plugin-svelte`, resolving `@/` and `$lib` as `web/vite.config.ts` does.
- Hosts outside this workspace vendor the kit: `npm run build:kit` in `ui/` (or `just ui kit`) writes `dist/kit/` with the library in `lib/`, declarations for the UI's and the SDK's API in `types/` (`types/index.d.ts`, with every specifier relative, so they don't depend on this workspace's `@/` or `$lib`), the JSON Schemas in `schemas/`, and `kit.json` naming the revision it was built from. Serve `lib/` from the host's own origin, since workers can't load cross-origin, and import `lib/embeddablecut.js` at runtime.
- onnxruntime-web resolves to its build without the wasm inlined (the `onnxruntime-web-use-extern-wasm` condition); every session loads the wasm from the CDN pinned in `ort-runtime.ts`, and Transformers.js from its own. The AI features then need network access to `cdn.jsdelivr.net`.

## The editor in the page

```ts
import { mountEditor } from '@embeddablecut/ui'

const mounted = await mountEditor(document.getElementById('editor')!, { theme: 'light' })
const { editor } = mounted
await editor.createProject({ name: 'Promo', width: 1920, height: 1080, fps: 30 })
const track = editor.timeline.tracks.find((t) => t.kind !== 'audio')!
await editor.apply([{ op: 'addText', id: 'title', text: 'Hello', from: 0, durationInFrames: 90, trackId: track.id }])

// Later:
await mounted.unmount()
```

- **Size:** the editor fills its container, which needs a height. The shadow host has inline-size containment, so the editor's minimum width never widens a host's grid or flex track; the editor's layout is dense, and works best from about 1280px wide. Narrower, the sidebars give up width to keep the preview at least 480px, toolbar buttons drop their labels, and below 960px the properties sidebar closes until there's room again.
- **Isolation:** in a shadow root, the editor's stylesheet stays inside and the host's styles stay out; dialogs, menus and tooltips portal inside the editor. Keyboard shortcuts only see keys typed inside it. Click the canvas or timeline to give it focus, or call `mounted.focus()` once the editor is visible to enable shortcuts before the first click. Two things can't live in a shadow root and go on the host's document, once: the IBM Plex fonts and the stylesheet's `@property` rules (Tailwind's `--tw-*` defaults).
- **Showing it all:** `editor.zoomToFit()` zooms the timeline until all of it shows. Asked while the editor is hidden (a host laying out a project first), it happens once it has a size.
- **Opening a project:** `document` (a project document) or `projectId` with a `workspace` in the options open one while mounting; `editor.loadDocument`, `openProject` and `createProject` do it any time.
- **Browsers:** in Firefox and WebKit (Safari, `WKWebView`) the workspace is always private storage, imported files are copied into it, and storage can be evicted until it's made persistent. Read `getPlatformSupport()` and `editor.workspaceKind`, and call `editor.requestPersistentStorage()` from a user gesture where projects live in the browser ([`BROWSERS.md`](BROWSERS.md)).

## The editor in an iframe

```ts
import { mountEditorFrame } from '@embeddablecut/ui'

const framed = await mountEditorFrame(document.getElementById('editor')!, {
  src: '/embeddablecut/embed.html',
  theme: 'dark',
})
await framed.editor.call('project.create', { name: 'Framed' })
const doc = await framed.editor.call('project.toDocument')
framed.unmount()
```

`gpu` takes `EditorOptions.gpu` ([`sdk/README.md`](../sdk/README.md#the-gpu)). A fixed selection and `advice: false` reach the frame in its URL, so it never asks its user before the host's policy arrives; a `selection` function stays in the host page, and the frame asks it over the bridge (`gpuSelect`). The `gpu`, `gpuDevice` and `gpuChoice` events and the `gpu.*` methods carry the rest.

`embed.html` accepts connections only from its own origin and those named in `?parent=` (`mountEditorFrame` adds yours). A WebView talks to the same page over a string channel instead ([`FLUTTER.md`](FLUTTER.md)).

## Theming

- `theme: 'dark' | 'light' | 'system'` picks a theme; `mounted.setTheme(...)` switches it at runtime. Dark is the default.
- Any token can be overridden: `setTheme({ mode: 'dark', tokens: { primary: 'oklch(0.7 0.15 250)', 'preview-surround': '#101418' } })`, or a plain `{ token: value }` record, which keeps the current mode and replaces the overrides. `THEME_TOKENS` lists them: the semantic colors (`background`, `primary`, `border`, …), panel and timeline surfaces, the surfaces around footage (`preview-surround`, `preview-letterbox`, `meter-well`, `strip`, `waveform-well`, …) and `radius`. [`DESIGN.md`](DESIGN.md) gives the default values.
- With `isolation: 'none'`, `data-theme` on the editor's `.ec-root` picks the theme, and the tokens can be set in the page's CSS.
- `productName: 'Acme Studio'` (`mountEditor` or `mountEditorFrame`) is what the editor's copy calls itself, in notices like "Acme Studio cannot access 2 media files" and its accessible label. It's `EmbeddableCut` otherwise. A mounted editor shows no logo and links nowhere outside itself: its help is the host's ([actions](#taking-over-saving-and-exporting)).

## Extending the UI

Contributions come from the host (`ui` in the mount options, or `mounted.configure(ui)` to replace them) and from extensions (`Extension.ui`, see [`sdk/README.md`](../sdk/README.md)). Each piece of content is a Svelte component or, for any other framework, `{ render(container, context) }` returning a cleanup.

```ts
await mountEditor(target, {
  ui: {
    toolbar: [
      { id: 'publish', label: 'Publish', icon: 'upload', region: 'right', onSelect: ({ editor }) => publish(editor.toDocument()) },
    ],
    panels: [
      {
        id: 'brand-assets',
        title: 'Brand',
        icon: 'palette',
        region: 'media',
        content: {
          render(container, { editor }) {
            const root = createRoot(container) // e.g. React
            root.render(<BrandPanel editor={editor} />)
            return () => root.unmount()
          },
        },
      },
    ],
    menus: [
      { id: 'approve', menu: 'clip', label: 'Send for review', onSelect: ({ item }) => review(item.id) },
    ],
    components: { 'project-menu': { render: (el) => mountProjectSwitcher(el) } },
  },
})
```

| Contribution | Where it appears |
| --- | --- |
| `toolbar` | The top bar's `left`, `center` or `right` group, or `timeline` before the timeline tools: a button (`onSelect`) or your own control (`content`) |
| `panels` | `media`: a tab in the left sidebar; `inspector`: beside the properties sidebar; `bottom`: beside the timeline |
| `inspector` | A section in the clip inspector, for the items `when` accepts |
| `menus` | The context menu of a `clip` or `media` item. `track` and `timeline` entries are accepted but not shown yet |
| `components` | Replaces a built-in region: `toolbar`, `media-sidebar`, `properties-sidebar`, `preview`, `timeline`, `project-menu` |

Icons are Lucide names (`'upload'`) or components. `order` places a contribution among the built-ins, which sit at multiples of 100.

### Media sidebar panels

A `media` panel is a tab in the left sidebar's rail, placed among the built-in tabs by `order`. Without one it goes after them all (`order` 1000), as it always has; on a tie the built-in tab comes first. `MEDIA_SIDEBAR_TABS` lists the built-in ones:

| Tab | `id` | `order` |
| --- | --- | --- |
| Media | `media` | 100 |
| Text | `text` | 200 |
| Shapes | `shapes` | 300 |
| Effects | `effects` | 400 |
| Transitions | `transitions` | 500 |
| Lottie | `lottie` | 600 |
| Transcript | `transcript` | 700 |
| AI | `ai` | 800 |

`initialPanel` opens the sidebar on a tab from the first paint, and `openPanel(id)` opens it on one later, either by a built-in tab's `id` or a contributed panel's. `openPanel` answers `false`, and changes nothing, when no tab the user could open has that id: one that doesn't exist, or a built-in tab hidden or locked by [`features`](#hiding-and-locking-features). A built-in tab opened either way is remembered for the workspace, as one the user picks is. To make a panel the first tab and the one open:

```ts
const mounted = await mountEditor(target, {
  ui: { panels: [{ id: 'brand-assets', title: 'Brand', icon: 'palette', region: 'media', order: 0, content: brandPanel }] },
  initialPanel: 'brand-assets',
})
mounted.openPanel('media')   // later: back to the media library
```

`mountEditorFrame` takes `initialPanel` too, as `embed.html`'s `?panel=` parameter (which a WebView loading the page can set itself), and its `openPanel` resolves to the same answer over the bridge (`ui.openPanel`).

## Taking over saving and exporting

`actions` replaces what the editor does when the user saves, exports or asks for help, wherever they ask: the toolbar, the menus, the shortcuts and auto-save. Each handler gets `{ editor, runDefault }`, and `runDefault()` still does what the editor would have.

```ts
const mounted = await mountEditor(target, {
  document: await api.load(projectId),
  actions: {
    save: async ({ editor, trigger }) => {
      await api.save(projectId, editor.toDocument())   // trigger: 'user', 'auto', 'leave' or 'export'
    },
    saveAs: { label: 'Save a copy', icon: 'copy', run: () => api.duplicate(projectId) },
    exportVideo: async ({ editor, runDefault }) => {
      if (await api.canRender()) await api.render(projectId, editor.toDocument())  // a server render, no dialog
      else await runDefault()                                                      // the export dialog after all
    },
    deliver: {
      label: 'Publish',
      icon: 'upload',
      run: async ({ file }) => api.publish(projectId, file.blob, file.mimeType),
    },
    help: () => openHelpPanel(),
  },
  settings: { values: { autoSaveInterval: 1 }, locked: ['autoSaveInterval'] },
})
mounted.setActions({ help: () => openHelpPanel() })   // replaces every handler given before
```

| Action | Replaces | `runDefault()` |
| --- | --- | --- |
| `save` | Save, its shortcut, auto-save, saving before leaving for the projects page (`trigger: 'leave'`) and before a project zip (`'export'`) | Writes a workspace project to its workspace; nothing for a project opened from a document |
| `saveAs` | Nothing: it adds a menu beside Save, with `label` in it | Saves as Save does without a handler |
| `exportVideo` | Export › Video and its shortcut | Opens the export dialog |
| `exportBundle` | Export › Project zip | Asks where to save the zip and writes it |
| `deliver` | The export dialog's Download | Downloads the file |
| `help` | The toolbar's User Guide | Opens the app's user guide; a mounted editor has none, so it shows the button only with a handler |

- **Name an action** as `{ label, icon, run }` instead of a bare handler, and the editor calls it that wherever it offers it: `exportVideo: { label: 'Publish', icon: 'upload', run }` turns Export into Publish. `deliver`'s does the same for Download.
- **One way to export is a button, not a menu:** with `export.bundle` off ([features](#hiding-and-locking-features)), Export runs `exportVideo` at a click, under its name.
- **Saving marks the project clean** once the handler resolves, unless the timeline changed while it ran; a handler that throws leaves it dirty, and the user sees the save fail. Other handlers' errors are shown to the user too. `saveAs` saves the same way.
- **The editor announces only its own saves.** A host's `save` or `saveAs` says how it went itself; the editor shows only a failure.
- **Auto-save** runs `save` every `autoSaveInterval` minutes while there are unsaved changes. To save on every edit instead, listen to `editor.on('change')` and save from there.
- **Saving to disk:** with no backend, write `await editor.toBundle()` (or `JSON.stringify(editor.toDocument())` when all media is at URLs) to a file the user picks, and open it with `editor.loadBundle(file)`. `editor.dirty`, its event and `editor.markSaved()` are for the host's own save UI ([`sdk/README.md`](../sdk/README.md#saving)).
- A project zip is built from the workspace's copy, so a `save` handler wanting the zip to have the latest edits calls `runDefault()` when `trigger` is `'export'`.
- In an iframe, `mountEditorFrame(target, { src, actions })` and `framed.setActions(...)` take the same handlers, given `{ editor: RemoteEditor, runDefault }`; a named action's `icon` is a Lucide name. Over the bridge they're `ui.setActions` and the `action` event ([BRIDGE.md](BRIDGE.md#actions)).

## Hiding and locking features

A host can switch off the editor's own features: hidden ones don't render, locked ones render disabled and take no input, and either way their keyboard shortcuts don't fire. Settings and edits are policed by the engine itself, so they hold for shortcuts and the SDK too.

```ts
const mounted = await mountEditor(target, {
  features: {
    'toolbar.workspaces': false,
    ai: false,                                  // every ai.* feature, wherever it appears
    'project.size': 'locked',                   // a fixed 1080×1920 canvas
    'clip.delete': ({ items }) => !items.some((item) => item.mediaId === streamMediaId),
  },
  settings: { values: { autoSaveInterval: 0 }, locked: ['autoSaveInterval'] },
  guards: { remove: (items) => !items.some((item) => item.mediaId === streamMediaId) },
})
mounted.setFeatures({ export: 'locked' })       // replaces every switch given before
```

- **Ids are hierarchical.** `toolbar` covers every `toolbar.*`; a value on a parent and one on a child combine, the more restrictive winning. `FEATURE_IDS` lists them all.
- **A value** is `true` (the default), `false` (hidden), `'locked'`, or a predicate returning one. A predicate gets `{ editor, id, items, track? }`: `items` are the clips the feature acts on (the selection, unless the UI names them), `track` the track a track action is for. It's asked again as the selection changes.
- **Features hide UI; guards forbid edits.** `clip.delete: false` removes the menu item and the Delete shortcut, but the clip can still go by ripple delete, cutting, deleting its track or its media. To keep it on the timeline whatever the user does, add a guard (`EditorOptions.guards`, [`sdk/README.md`](../sdk/README.md#settings-and-guards)); a refused edit is rolled back and the user is told why.
- **Settings** (`EditorOptions.settings`) force values, lock keys (enforced in the settings store, so no toggle or shortcut changes them) and hide keys from the settings dialog. The user's own values stay saved for other editors on the origin.
- In an iframe, `mountEditorFrame(target, { src, features })` and `framed.setFeatures(...)` take values only (predicates can't cross to the frame), and the bridge's `settings.setPolicy` sets the settings policy.

| Ids | What they switch |
| --- | --- |
| `toolbar.project`, `.workspaces`, `.docs`, `.whats-new`, `.settings`, `.shortcuts`, `.language`, `.health`, `.save`, `.render-queue` | The top bar's built-in pieces: the back button and project name, the Edit/Color/Animate switcher, help, What's New, the settings and shortcuts dialogs, the language picker, system health diagnostics, Save, the render queue |
| `export`, `export.video`, `export.bundle` | The Export menu, and its video and project-zip entries |
| `project.size`, `project.frame-rate`, `project.background` | Changing the project: the canvas panel's size, shape and framing, its frame rate (shown read-only when off), its background, and the offer to match the project to the first clip added |
| `sidebar.media`, `.text`, `.shapes`, `.effects`, `.transitions`, `.stickers`, `.transcript`, `.ai` | The left sidebar's tabs; `sidebar` is the whole sidebar |
| `media.relink`, `media.proxy`, `media.delete` | A media item's menu entries, and deleting from the library |
| `inspector.canvas`, `inspector.video`, `.audio`, `.effects`, `.animation` | The properties sidebar's canvas panel and clip tabs; `inspector` is the whole sidebar |
| `timeline.trim-tool`, `.razor`, `.rate-stretch`, `.slip-slide`, `.history`, `.in-out`, `.markers`, `.record`, `.snap`, `.audio-skimming`, `.keyframes`, `.linked-selection` | The timeline header's tools and toggles, with their shortcuts |
| `clip.delete`, `.ripple-delete`, `.clipboard`, `.join`, `.link`, `.reverse`, `.freeze-frame`, `.compound` | A clip's menu entries and shortcuts |
| `track.add`, `track.delete`, `track.close-gaps` | A track header's menu entries |
| `track.save-frame` | Saving a picture of one track, in the track header's menu and beside the preview's Save frame button |
| `track.ducking` | Signal-based ducking on audio tracks, in the mixer and track header menu |
| `ai.generate`, `.transcript`, `.captions`, `.speech`, `.scenes`, `.cleanup`, `.media` | AI wherever it appears: the AI and transcript tabs, caption generation, text to speech, scene detection, silence and filler removal, media analysis, interpolation and upscaling |
