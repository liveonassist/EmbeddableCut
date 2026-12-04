# Flutter

`package:embeddablecut` ([`flutter/packages/embeddablecut/`](../flutter/packages/embeddablecut/)) is EmbeddableCut's editor for Flutter apps: a native editor UI, drawn in Flutter and adapting to phones, foldables, tablets and desktop windows, over the same engine the web editor runs. Preview and export pixels are the web editor's own; the timeline, inspector, library and every control around the preview are native.

```dart
final controller = EditorController(productName: 'Acme Studio');

EmbeddableCutEditor(
  controller: controller,
  theme: EcThemeController(mode: EcThemeMode.system, tokens: {'primary': 'oklch(0.7 0.15 250)'}),
  features: const EditorFeatures({'sidebar.ai': FeatureMode.hidden, 'export.bundle': FeatureMode.locked}),
  actions: EditorActions(
    save: HostAction((controller, trigger) async {
      await store(await controller.toDocument());
      await controller.markSaved();
    }),
  ),
)
```

## How it works

| | |
| --- | --- |
| The engine | The web engine, unchanged, in the platform's web view: WebView (Chromium) on Android, WKWebView on iOS and macOS, WebView2 on Windows. The web view is the preview pane, with the web editor's own canvas gizmos. |
| The page | `native.html` (`ui/src/native/`), bundled in the package: the engine, the preview, and the [bridge](BRIDGE.md#native-shells). |
| State | The page mirrors the engine's stores to Dart, which keeps them as signals (`controller.state`): the timeline, selection, playback, media, settings. |
| Edits | The engine's own actions, called by name, so native edits ripple, link, snap and undo exactly as web ones do. Hosts use the schema'd [edit operations](../schemas/edit-operation.v1.schema.json) (`controller.apply`). |
| Bytes | A loopback server in the app (`127.0.0.1`, a token on every request) serves the page and the device's media with Range, and takes exports, frames, filmstrips and waveforms back in chunks. |

## Layouts

The editor decides from the window it has, never the device:

- **Phones**: preview over the timeline, a tool bar whose panels open in a dock above it, so the preview stays live while you work.
- **Tablets, unfolded phones, narrow desktop windows**: the preview beside one side panel, split on a book-posture hinge.
- **Desktops** (1200px and wider): the web editor's three columns.
- **Tabletop posture**: the picture above the hinge, everything you touch below it.

On touch, every control takes taps across at least 44px however small it draws, and the canvas gizmos take fingers.

## Customizing

The same names as the web editor's ([EMBEDDING.md](EMBEDDING.md)), so a host configures both from one list:

- `theme`: dark (the default), light or system, and any of `THEME_TOKENS` as CSS values or `Color`s.
- `features`: hide or lock any of `FEATURE_IDS`, by id or with a rule per clip or track.
- `actions`: take over save (and save-as), export, the export's delivery, help, and the way out.
- `contributions`: panels, toolbar buttons, inspector sections, menu entries for clips, tracks, media and the timeline, and replacements for whole slots (toolbar, sidebars, preview, timeline).

## The host's part

- **Storage.** Projects are portable documents (`toDocument`, `loadDocument`); where they're kept is the host's. Saving runs the host's `save` action every `autoSaveInterval` minutes and whenever the app goes to the background.
- **Media.** `controller.addFiles` takes device files: copied into the app's storage on phones (pickers hand out copies the system clears), linked in place on desktops. A project names them by an id that outlives their paths.
- **Platform setup**, as `flutter/example/` has it: Android allows cleartext to `127.0.0.1` only and needs `minSdk 31`; iOS and macOS set `NSAllowsLocalNetworking`; sandboxed macOS apps need the network client and server entitlements.

## Platforms

| | Status |
| --- | --- |
| Android 12+ | Runs: verified on a Pixel Fold emulator (import, edit on the canvas, play, export). GPU effects need a web view with WebGPU (Chrome 146+). A renderer the system kills is answered: the editor offers Reload and the project comes back. |
| iOS, macOS | WebKit support is in the engine ([BROWSERS.md](BROWSERS.md)), verified in WebKit on Linux; not yet run on Apple hardware. |
| Windows | WebView2 wired, compiled, not yet run. |
| Linux | Not yet: it needs WPE WebKit, which nixpkgs doesn't package. |

## Without the editor UI

Everything a client exchanges with EmbeddableCut is JSON with a published schema, so a Flutter app can also work without the native editor:

- **Headless editing**: `EditorController` without `EmbeddableCutEditor` drives the engine (create, load, `apply`, export) with no UI on screen.
- **On a server**: the host's own service runs the render CLIs: `embeddablecut-edit` applies a file of edit operations to a project, `embeddablecut-render` renders one to a file ([RENDERING.md](RENDERING.md)).
- **The rules for documents** are the same everywhere ([SCHEMAS.md](SCHEMAS.md)): migrate what's older, refuse what's newer, report repairs, and never write back a document you couldn't fully read.

[`flutter/AGENTS.md`](../flutter/AGENTS.md) is the contributor's guide: commands, conventions, test devices.
