# Flutter SDK

`flutter/` is `package:embeddablecut`, EmbeddableCut's editor for Flutter apps on Android, iOS, macOS, Windows and Linux: a native editor UI, adapting to phones, foldables, tablets and desktop windows, over the same engine the web editor runs. `flutter/example/` is a host app that embeds it.

## Commands

Run inside `nix develop` (or `nix develop .#flutter-check` without Android) from `flutter/packages/embeddablecut/`:

```bash
just flutter page                  # build the engine page into assets/editor/ (needed before anything runs)
flutter pub get
flutter analyze --no-pub           # must be clean; infos count
flutter test --no-pub
dart format .                      # 2-space, unlike the rest of the repo
cd ../../example && flutter run -d <device>
```

`assets/editor/` is generated and gitignored: a fresh checkout runs `just flutter page` first.

## Layout

```
packages/embeddablecut/lib/
├── embeddablecut.dart     # the public API; anything not exported is internal
└── src/
    ├── engine/            # the WebView, the bridge client, the loopback server, the state mirror
    ├── models/            # what the UI draws, mapped from the mirror's JSON at the seam
    ├── controller.dart    # EditorController: the host's handle, and the services' container
    ├── theme/             # tokens ported from ui/src/styles/app.css, fonts, Lucide
    ├── layout/window.dart # size classes, folds, AdaptivePanes (NoFlex's)
    ├── widgets/           # ec_* kit, ports of ui/src/components/ui. Build UI from these
    └── features/<area>/   # editor shell, preview, timeline, inspector, media, export
```

## The engine

The UI is native; the engine is the web one, unchanged, in a web view. Preview and export pixels are therefore the web editor's own.

- The web view shows `native.html` (`ui/src/native/`): the engine, the editor's preview with its canvas gizmos, and the bridge. It is the preview pane; everything around it is Flutter.
- Web views are behind `EngineWebView` (`engine/engine_web_view.dart`): Flutter's own `webview_flutter` on Android (Chromium) and iOS and macOS (WKWebView), and WebView2 through `webview_windows` on Windows, which `webview_flutter` doesn't cover. Windows is compiled, not yet run on hardware. Linux (WPE WebKit) isn't wired: nixpkgs has no WPE WebKit, and the editor says so. `flutter_inappwebview` was dropped because its Android plugin doesn't build under AGP 9.
- The web view belongs to `EngineHost`, not to a widget, so the preview moves between layouts without the engine restarting. Only one `EngineView` may be on screen at a time.
- **The engine can be restarted in place** (`EngineHost.restart`, `EditorController.recover`): a new web view with the same state and bridge, loading the snapshot the controller takes 3 s after each change. The failed state offers it as Reload. WKWebView's terminations arrive as `webContentProcessTerminated`. Android's `webview_flutter` has no `onRenderProcessGone`, and a renderer dying unanswered ends the app: the package's Android plugin (`android/`, `EmbeddableCutPlugin`) wraps its web view client in one that answers it, destroys the dead view and tells Dart. Checked on the emulator with CDP's `Page.crash`: the app stays, Reload brings the project back.
- **Host apps configure their platforms** (the example does): Android allows cleartext to `127.0.0.1` only (`network_security_config.xml`) and needs `minSdk 31`; iOS and macOS set `NSAllowsLocalNetworking`; the macOS sandbox needs `network.client` and `network.server`.
- **One loopback server per process** (`LoopbackServer`, `127.0.0.1`, a random token on every request) serves the page, the host's media files with `Range`, and takes bytes back from the page in chunks (exports, bundles, frames, filmstrips, waveforms). Page and server share an origin: a secure context, so WebGPU, WebCodecs and OPFS work.
- **The port is remembered** (`shared_preferences`): the page's origin includes it, and the engine's caches (filmstrips, waveforms, proxies) live in that origin's storage.
- Calls and events go over the bridge (`docs/BRIDGE.md`) as JSON on the JavaScript channel. Never put bulk bytes on it: base64 through a JS channel stalls both threads.
- **State comes from the mirror, not from calls.** `state.watch` sends each slice once and then only what changed: items, keyframes and media per id, everything else per slice. `EngineState` turns that into signals. Nothing downstream asks the page for state.
- Edits are the engine's own actions through `actions.invoke` (an allowlist in `ui/src/native/actions.ts`), so ripple, linking, snapping and undo behave exactly as on the web. The page and the Dart package ship together, so the allowlist isn't a public contract; the schema'd edit ops are.

## Test devices

`nix develop` provides the emulator; AVDs live in `.cache/android/avd` beside the bare repo.

```bash
avdmanager create avd -n ec_fold -k "system-images;android-36;google_apis_playstore;x86_64" --device pixel_fold
emulator -avd ec_fold -no-window -gpu swiftshader_indirect -no-boot-anim -no-audio
adb shell dumpsys SurfaceFlinger --display-id               # a foldable has two displays
adb exec-out screencap -d <display id> -p > shot.png
```

- **Headless needs `-gpu swiftshader_indirect`:** `-gpu host` without a window segfaults on boot (no GL context).
- The image's web view is Chrome 133: no WebGPU (Android's arrived with compatibility mode in 146), and no H.264 encoder, so exports fall back to WebM. Editing, preview, playback and export work; GPU effects need a newer web view or a real device.
- Files pushed into `/sdcard/Android/data/<app>/` aren't readable by the app; `adb push` to `/data/local/tmp`, then `run-as <app> cp` into `files/`. The example imports `--dart-define=SMOKE_MEDIA=<path>` at start.

## Reactivity: signals only

NoFlex's rules (`test/conventions_test.dart` enforces them): no `setState`, `ChangeNotifier`, `ValueNotifier`, `StreamBuilder`, `FutureBuilder`, Provider, Riverpod or bloc.

- `signal()` holds state, `computed()` derives it, `batch()` groups writes, `effect()` reacts outside the tree.
- `SignalBuilder` is the rebuild boundary; keep it tight. The playhead changes every frame: only what draws it reads it.
- **Bridge external state once, at the seam.** The mirror feeds `EngineState`; the web view's lifecycle feeds `EngineHost`. Nothing downstream listens to a stream.
- `StatefulWidget` is for lifecycle and imperative objects only (controllers, focus nodes, tickers).

## Dependency injection

An SDK can't use the host's `GetIt.instance`: each `EditorController` owns a `GetIt.asNewInstance()`, and widgets below `EmbeddableCutEditor` reach it through `EditorScope.of(context)`. That scope is the one `InheritedWidget`; services are read from it, never passed down.

## Adaptive layout

Decide from available width through `layout/window.dart`, never from device checks.

- Compact (`< 600`): preview over timeline, tools in a bottom bar, panels as sheets.
- Medium (`600–840`) and a book-posture fold: preview beside the inspector, timeline below; panes split on the hinge.
- Expanded (`>= 840`): the web's layout: media, preview and properties side by side, timeline below, resizable.
- Tabletop posture: the preview takes the top half, timeline and tools the bottom.
- Touch targets are at least 44 logical pixels on touch-first devices, however dense the drawing: a trim handle hits wider than it draws.

## Design

The web editor is the reference: `docs/DESIGN.md`, `ui/src/styles/app.css`, `ui/src/components/ui/`.

- Tokens, not values: colors, radii and type come from `EcTheme` (dark, light, system, and the same token overrides as `THEME_TOKENS`). Never hard-code them.
- IBM Plex Sans and Mono are bundled; Lucide icons are the web's version (0.479.0), generated by `tool/make_lucide.sh`. Never Material `Icons.*`.
- Native touches sit on top of the tokens (ripple, predictive back, iOS swipe), never a stock Material or Cupertino look.

## Conventions

- Every source file starts with `// SPDX-License-Identifier: MIT`.
- Put Unicode (`’`, `·`, `–`) directly in strings.
- Comments explain why. Only high-quality tests.
