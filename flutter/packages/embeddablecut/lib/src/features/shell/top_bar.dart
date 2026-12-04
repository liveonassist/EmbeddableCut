// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../layout/window.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/type.dart';
import '../../widgets/ec_button.dart';
import '../../widgets/ec_menu.dart';
import '../../widgets/ec_overlay.dart';
import '../library/library_panel.dart';

/// The editor's top bar: the way out, the project, history, the host's
/// buttons, Save and Export. The web's toolbar, gated by `toolbar.*`.
class EditorTopBar extends StatelessWidget {
  const EditorTopBar({super.key});

  @override
  Widget build(BuildContext context) {
    final editor = context.editor;
    final engine = editor.state;
    final customization = context.services<EditorCustomization>();
    final colors = context.ec.colors;
    final touch = context.density.isTouch;
    final compact = context.windowClass.isCompact;
    final button = touch ? 44.0 : 32.0;

    return Container(
      height: touch ? 52 : 44,
      decoration: BoxDecoration(
        color: colors.panelHeader,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: SignalBuilder(
        builder: (context) {
          final features = customization.features.value;
          final actions = customization.actions.value;
          final toolbar = [...customization.contributions.value.toolbar]
            ..sort((a, b) => a.order.compareTo(b.order));
          Widget hosted(ToolbarContribution entry) => EcIconButton(
            icon: entry.icon ?? LucideIcons.circleDot,
            label: entry.label,
            dimension: button,
            onPressed: () => entry.onSelect(editor),
          );
          return Row(
            children: [
              if (actions.close case final close?)
                EcIconButton(
                  icon: close.icon ?? LucideIcons.arrowLeft,
                  label: close.label ?? context.t('media.library.back'),
                  dimension: button,
                  onPressed: () => close.run(editor, null),
                ),
              if (features.shows('toolbar.project'))
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    child: SignalBuilder(
                      builder: (context) {
                        final project = engine.project.value;
                        return Row(
                          children: [
                            Flexible(
                              child: Text(
                                project?.name ?? '',
                                overflow: TextOverflow.ellipsis,
                                style: EcType.label.copyWith(
                                  color: colors.foreground,
                                ),
                              ),
                            ),
                            if (engine.isDirty.value) ...[
                              const SizedBox(width: 6),
                              Container(
                                width: 6,
                                height: 6,
                                decoration: BoxDecoration(
                                  color: colors.mutedForeground,
                                  shape: BoxShape.circle,
                                ),
                              ),
                            ],
                            if (project != null && !compact) ...[
                              const SizedBox(width: 10),
                              Text(
                                '${project.width}×${project.height} · '
                                '${_fps(project.fps)} fps',
                                style: EcType.mono.copyWith(
                                  color: colors.mutedForeground,
                                ),
                              ),
                            ],
                          ],
                        );
                      },
                    ),
                  ),
                )
              else
                const Spacer(),
              for (final entry in toolbar)
                if (entry.region == ToolbarRegion.left) hosted(entry),
              if (features.shows('timeline.history')) ...[
                SignalBuilder(
                  builder: (context) => EcIconButton(
                    icon: LucideIcons.undo2,
                    label: context.t('timeline.header.undo'),
                    dimension: button,
                    onPressed:
                        engine.canUndo.value &&
                            features.enabled('timeline.history')
                        ? editor.undo
                        : null,
                  ),
                ),
                SignalBuilder(
                  builder: (context) => EcIconButton(
                    icon: LucideIcons.redo2,
                    label: context.t('timeline.header.redo'),
                    dimension: button,
                    onPressed:
                        engine.canRedo.value &&
                            features.enabled('timeline.history')
                        ? editor.redo
                        : null,
                  ),
                ),
              ],
              for (final entry in toolbar)
                if (entry.region != ToolbarRegion.left) hosted(entry),
              if (actions.help case final help?)
                if (features.shows('toolbar.docs'))
                  EcIconButton(
                    icon: help.icon ?? LucideIcons.circleHelp,
                    label: help.label ?? 'Help',
                    dimension: button,
                    onPressed: () => help.run(editor, null),
                  ),
              if (actions.save case final save?)
                if (features.shows('toolbar.save'))
                  EcIconButton(
                    icon: save.icon ?? LucideIcons.save,
                    label: save.label ?? context.t('toolbar.save'),
                    dimension: button,
                    onPressed: features.enabled('toolbar.save')
                        ? () => save.run(editor, SaveTrigger.user)
                        : null,
                  ),
              if (features.shows('export.video') ||
                  features.shows('export.bundle')) ...[
                const SizedBox(width: 6),
                _ExportButton(compact: compact),
              ],
            ],
          );
        },
      ),
    );
  }

  static String _fps(double fps) =>
      fps == fps.roundToDouble() ? '${fps.round()}' : fps.toStringAsFixed(2);
}

/// The web toolbar's export control: a button for whichever of the video
/// and the project zip shows, a menu of both when both do.
class _ExportButton extends StatelessWidget {
  const _ExportButton({required this.compact});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    final editor = context.editor;
    final customization = context.services<EditorCustomization>();
    final features = customization.features.value;
    final actions = customization.actions.value;

    void exportVideo() => actions.exportVideo != null
        ? actions.exportVideo!.run(editor, null)
        : showExportSheet(context);
    void downloadBundle() => actions.exportBundle != null
        ? actions.exportBundle!.run(editor, null)
        : exportBundle(context);

    final video = features.shows('export.video');
    final bundle = features.shows('export.bundle');
    final videoLabel =
        actions.exportVideo?.label ?? context.t('toolbar.export');
    final bundleLabel =
        actions.exportBundle?.label ?? context.t('toolbar.downloadProjectZip');
    final (label, icon, onPressed) = switch ((video, bundle)) {
      (true, false) => (
        videoLabel,
        actions.exportVideo?.icon ?? LucideIcons.download,
        features.enabled('export.video') ? exportVideo : null,
      ),
      (false, _) => (
        bundleLabel,
        actions.exportBundle?.icon ?? LucideIcons.folderArchive,
        features.enabled('export.bundle') ? downloadBundle : null,
      ),
      (true, true) => (
        context.t('toolbar.export'),
        LucideIcons.download,
        () {
          final box = context.findRenderObject()! as RenderBox;
          showEcMenu(
            context: context,
            anchor: box.localToGlobal(Offset.zero) & box.size,
            align: EcAlign.end,
            entries: [
              EcMenuItem(
                label:
                    actions.exportVideo?.label ??
                    context.t('toolbar.exportVideo'),
                icon: actions.exportVideo?.icon ?? LucideIcons.video,
                enabled: features.enabled('export.video'),
                onSelected: exportVideo,
              ),
              EcMenuItem(
                label: bundleLabel,
                icon: actions.exportBundle?.icon ?? LucideIcons.folderArchive,
                enabled: features.enabled('export.bundle'),
                onSelected: downloadBundle,
              ),
            ],
          );
        },
      ),
    };
    return EcButton(
      label: compact ? null : label,
      icon: icon,
      trailingIcon: video && bundle && !compact
          ? LucideIcons.chevronDown
          : null,
      size: compact ? EcButtonSize.icon : EcButtonSize.sm,
      tooltip: compact ? label : null,
      onPressed: onPressed,
    );
  }
}
