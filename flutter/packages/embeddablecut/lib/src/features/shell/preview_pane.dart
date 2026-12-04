// SPDX-License-Identifier: MIT

import '../../i18n/strings.dart';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../engine/engine_host.dart';
import '../../engine/engine_view.dart';
import '../../layout/window.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/type.dart';
import '../../widgets/ec_button.dart';
import 'timecode.dart';

/// The engine's preview, with the transport under it. The engine draws the
/// footage and its letterbox; this draws the surround and the controls.
class PreviewPane extends StatelessWidget {
  const PreviewPane({super.key, this.showTransport = true});

  final bool showTransport;

  @override
  Widget build(BuildContext context) {
    final colors = context.ec.colors;
    return ColoredBox(
      color: colors.previewSurround,
      child: Column(
        children: [
          Expanded(
            child: Padding(
              padding: EdgeInsets.zero,
              child: ClipRect(
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    EngineView(
                      controller: context.editor,
                      background: colors.previewLetterbox,
                    ),
                    const _EngineStatusOverlay(),
                  ],
                ),
              ),
            ),
          ),
          if (showTransport) const TransportBar(),
        ],
      ),
    );
  }
}

/// What shows over the preview while the engine starts, or if it can't.
class _EngineStatusOverlay extends StatelessWidget {
  const _EngineStatusOverlay();

  @override
  Widget build(BuildContext context) {
    final editor = context.editor;
    final colors = context.ec.colors;
    return SignalBuilder(
      builder: (context) => switch (editor.status.value) {
        EngineStatus.ready => const SizedBox.shrink(),
        // Starting is quick; the letterbox shows meanwhile, as loading rarely
        // looks like loading.
        EngineStatus.starting => const SizedBox.shrink(),
        EngineStatus.failed => ColoredBox(
          color: colors.previewLetterbox,
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    LucideIcons.triangleAlert,
                    size: 24,
                    color: colors.mutedForeground,
                  ),
                  const SizedBox(height: 12),
                  Text(
                    editor.failure.value ?? 'The editor engine stopped.',
                    textAlign: TextAlign.center,
                    style: EcType.body.copyWith(color: colors.mutedForeground),
                  ),
                  const SizedBox(height: 16),
                  // The project comes back as it was moments before.
                  EcButton(
                    label: 'Reload',
                    icon: LucideIcons.rotateCcw,
                    variant: EcButtonVariant.outline,
                    size: EcButtonSize.sm,
                    onPressed: editor.recover,
                  ),
                ],
              ),
            ),
          ),
        ),
      },
    );
  }
}

/// Timecode and transport, as the web's preview controls lay them out.
class TransportBar extends StatelessWidget {
  const TransportBar({super.key});

  @override
  Widget build(BuildContext context) {
    final editor = context.editor;
    final engine = editor.state;
    final colors = context.ec.colors;
    final touch = context.density.isTouch;
    final button = touch ? 44.0 : 32.0;
    final mono = EcType.mono.copyWith(
      color: colors.mutedForeground,
      fontFeatures: const [FontFeature.tabularFigures()],
    );

    void step(int delta) {
      final end = engine.maxItemEndFrame.value;
      editor.seek((engine.currentFrame.value + delta).clamp(0, end));
    }

    return Shortcuts(
      shortcuts: const {
        SingleActivator(LogicalKeyboardKey.space): _TogglePlay(),
      },
      child: Actions(
        actions: {
          _TogglePlay: CallbackAction<_TogglePlay>(
            onInvoke: (_) => editor.togglePlayback(),
          ),
        },
        child: SizedBox(
          height: touch ? 52 : 40,
          child: LayoutBuilder(
            builder: (context, constraints) {
              // Timecodes need room beside five buttons; a narrow pane keeps
              // play and the frame steps, and the time moves into the middle.
              final roomy = constraints.maxWidth >= button * 5 + 200;
              return Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8),
                child: Row(
                  children: [
                    Expanded(
                      child: SignalBuilder(
                        builder: (context) => Text(
                          formatTimecodeCompact(
                            engine.shownFrame.value,
                            engine.fps.value,
                          ),
                          style: mono.copyWith(color: colors.foreground),
                        ),
                      ),
                    ),
                    if (roomy)
                      EcIconButton(
                        icon: LucideIcons.skipBack,
                        label: context.t(
                          'projects.settings.hotkeys.items.goToStart',
                        ),
                        dimension: button,
                        onPressed: () => editor.seek(0),
                      ),
                    EcIconButton(
                      icon: LucideIcons.stepBack,
                      label: context.t(
                        'projects.settings.hotkeys.items.previousFrame',
                      ),
                      dimension: button,
                      onPressed: () => step(-1),
                    ),
                    SignalBuilder(
                      builder: (context) => EcIconButton(
                        icon: engine.isPlaying.value
                            ? LucideIcons.pause
                            : LucideIcons.play,
                        label: context.t(
                          engine.isPlaying.value
                              ? 'preview.controls.pauseTooltip'
                              : 'preview.controls.playTooltip',
                        ),
                        dimension: button,
                        iconSize: 18,
                        onPressed: editor.togglePlayback,
                      ),
                    ),
                    EcIconButton(
                      icon: LucideIcons.stepForward,
                      label: context.t(
                        'projects.settings.hotkeys.items.nextFrame',
                      ),
                      dimension: button,
                      onPressed: () => step(1),
                    ),
                    if (roomy)
                      EcIconButton(
                        icon: LucideIcons.skipForward,
                        label: context.t(
                          'projects.settings.hotkeys.items.goToEnd',
                        ),
                        dimension: button,
                        onPressed: () =>
                            editor.seek(engine.maxItemEndFrame.value),
                      ),
                    // Kept when empty, so the buttons stay centered.
                    Expanded(
                      child: !roomy
                          ? const SizedBox.shrink()
                          : SignalBuilder(
                              builder: (context) => Text(
                                formatTimecodeCompact(
                                  engine.maxItemEndFrame.value,
                                  engine.fps.value,
                                ),
                                textAlign: TextAlign.end,
                                style: mono,
                              ),
                            ),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}

class _TogglePlay extends Intent {
  const _TogglePlay();
}
