// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../controller.dart';
import '../../editor_scope.dart';
import '../../host/customization.dart';
import '../../engine/engine_host.dart';
import '../../theme/ec_theme.dart';
import '../../widgets/ec_toast.dart';
import '../inspector/inspector_panel.dart';
import '../library/library_panel.dart';
import '../timeline/timeline_panel.dart';
import 'auto_save.dart';
import 'editor_layouts.dart';
import 'shell_state.dart';

/// The full editor for [controller], filling what it's given and adapting to
/// it: a phone, a foldable in any posture, a tablet, a desktop window.
///
/// [theme], [features], [actions] and [contributions] take the web editor's
/// names, so a host configures both the same way. Change them by rebuilding
/// with new values; the editor keeps its state.
class EmbeddableCutEditor extends StatefulWidget {
  const EmbeddableCutEditor({
    super.key,
    required this.controller,
    this.theme,
    this.features = const EditorFeatures(),
    this.actions = const EditorActions(),
    this.contributions = const EditorContributions(),
  });

  final EditorController controller;

  /// The editor's look; the dark theme when null.
  final EcThemeController? theme;
  final EditorFeatures features;
  final EditorActions actions;
  final EditorContributions contributions;

  @override
  State<EmbeddableCutEditor> createState() => _EmbeddableCutEditorState();
}

class _EmbeddableCutEditorState extends State<EmbeddableCutEditor> {
  late final EcThemeController _ownTheme = EcThemeController();
  void Function()? _syncTheme;

  @override
  void initState() {
    super.initState();
    final services = widget.controller.services;
    if (!services.isRegistered<ShellState>()) {
      services
        ..registerSingleton(ShellState())
        ..registerSingleton(
          EcToaster(),
          dispose: (toaster) => toaster.dispose(),
        )
        ..registerSingleton(
          AutoSave(widget.controller, services<EditorCustomization>()),
          dispose: (autoSave) => autoSave.dispose(),
        );
      registerTimeline(services);
      registerInspector(services);
      registerLibrary(services);
    }
    _apply();
    // The engine's notices, which the web's toaster would show.
    _stopNotices = widget.controller.services<EngineHost>().bridge.on(
      'notification',
      (payload) {
        final notice = payload as Map?;
        final message = notice?['message'];
        if (message is! String) return;
        final toaster = widget.controller.services<EcToaster>();
        switch (notice?['level']) {
          case 'error':
            toaster.error(message);
          case 'warning':
            toaster.warning(message);
          case 'success':
            toaster.success(message);
          default:
            toaster.info(message);
        }
      },
    );
  }

  void Function()? _stopNotices;

  @override
  void didUpdateWidget(EmbeddableCutEditor oldWidget) {
    super.didUpdateWidget(oldWidget);
    _apply();
  }

  void _apply() {
    final customization = widget.controller.services<EditorCustomization>();
    batch(() {
      customization.features.value = widget.features;
      customization.actions.value = widget.actions;
      customization.contributions.value = widget.contributions;
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // The engine's letterbox is its own pixels: it follows the native theme.
    final brightness = MediaQuery.platformBrightnessOf(context);
    final theme = widget.theme ?? _ownTheme;
    _syncTheme?.call();
    _syncTheme = effect(() {
      final resolved = theme.resolve(brightness);
      final c = resolved.colors;
      String css(Color color) =>
          '#${color.toARGB32().toRadixString(16).padLeft(8, '0').substring(2)}';
      widget.controller.setEngineTheme(
        resolved.brightness == Brightness.light ? 'light' : 'dark',
        {
          'preview-surround': css(c.previewSurround),
          'preview-letterbox': css(c.previewLetterbox),
        },
      ).ignore();
    });
  }

  @override
  void dispose() {
    _stopNotices?.call();
    _syncTheme?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => EditorScope(
    controller: widget.controller,
    child: EcThemed(
      controller: widget.theme ?? _ownTheme,
      child: Stack(
        children: [
          const Positioned.fill(child: EditorLayout()),
          // Positions itself, as sonner's toaster does.
          EcToasterHost(toaster: widget.controller.services<EcToaster>()),
        ],
      ),
    ),
  );
}
