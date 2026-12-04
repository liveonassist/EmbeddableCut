// SPDX-License-Identifier: MIT

/// EmbeddableCut's video editor for Flutter apps: a native editor UI,
/// adapting to phones, foldables, tablets and desktops, over the engine the
/// web editor runs.
library;

export 'src/controller.dart';
export 'src/editor_scope.dart';
export 'src/features/shell/embeddablecut_editor.dart';
export 'src/host/customization.dart';
export 'src/layout/window.dart' show WindowClass, FoldPosture, EcDensity;
export 'src/theme/ec_theme.dart'
    show EcTheme, EcThemeController, EcThemeMode, EcThemed, buildEditorTheme;
export 'src/theme/lucide.g.dart' show LucideIcons;
export 'src/engine/bridge_client.dart' show BridgeException;
export 'src/engine/device_files.dart' show ImportMode;
export 'src/engine/engine_host.dart' show EngineStatus;
export 'src/engine/engine_state.dart' show EngineState, EditTool;
export 'src/engine/engine_view.dart';
export 'src/models/project.dart';
export 'src/models/timeline.dart';
