# embeddablecut

EmbeddableCut's video editor for Flutter apps: a native editor UI that adapts to phones, foldables, tablets and desktop windows, over the same engine as the web editor. Preview and export pixels are the web editor's own.

```dart
final controller = EditorController(productName: 'Acme Studio');
await controller.ready;
await controller.createProject(name: 'Trip', width: 1920, height: 1080, fps: 30);
await controller.addFiles([File(path)]);
final result = await controller.export();   // result.file is yours
```

`EditorController` is the host's handle: projects as portable documents (`loadDocument`, `toDocument`), edit operations (`apply`, from `schemas/edit-operation.v1.schema.json`), playback, media, export, and the engine's state as signals (`controller.state`). Dispose it when the editor goes.

## Platforms

Android 12+, iOS and macOS, through each platform's web view. Your app allows the editor's loopback server:

- **Android:** `android:networkSecurityConfig` permitting cleartext to `127.0.0.1` only, the `INTERNET` permission, `minSdk 31`.
- **iOS and macOS:** `NSAppTransportSecurity` → `NSAllowsLocalNetworking`. Sandboxed macOS apps also need `com.apple.security.network.client` and `network.server`.

`example/` has all of it.

## Building from source

The engine page isn't checked in: `just flutter page` builds it into `assets/editor/`. See [`flutter/AGENTS.md`](../../AGENTS.md).
