// SPDX-License-Identifier: MIT
//
// animate-workspace/animation-preset-library-edit.svelte: the clip
// inspector's Animation tab. Quick presets apply as the web's do (Replace,
// default settings, on the page); "Applied" lists what animates the first
// clip, each removable, each a jump to where it starts.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../sections/section_base.dart';
import '../widgets/inspector_widgets.dart';

class AnimationTab extends StatelessWidget {
  const AnimationTab({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'animation',
    builder: (context, inspector, model) {
      final ids = idsOf(model);
      final itemId = model.string('firstItemId');
      final from = model.integer('firstItemFrom') ?? 0;
      final duration = model.integer('firstItemDuration') ?? 1;
      final manual = model.object('manual') ?? const {};
      final trimmed = model.integer('trimmed') ?? 0;
      final applications = model.objects('applications');
      final hasAny =
          (manual.integer('count') ?? 0) > 0 || applications.isNotEmpty;
      String count(int n) => context.tr(
        'editor.animateStages.keyframeCount',
        n == 1 ? '{{count}} keyframe' : '{{count}} keyframes',
        const {},
        n,
      );
      void jump(int frame) {
        final local = frame.clamp(0, duration - 1 < 0 ? 0 : duration - 1);
        fireAndForget(inspector.invoke('playback.pause'));
        fireAndForget(
          inspector.invoke('playback.setCurrentFrame', [from + local]),
        );
      }

      final presets = model.objects('presets');
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 16,
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 8,
            children: [
              _Heading(
                title: context.tr(
                  'editor.editAnimation.quickTitle',
                  'Quick animate',
                ),
                hint: context.tr(
                  'editor.editAnimation.quickHint',
                  'Add a ready-made clip animation. It stays editable in the timing lane.',
                ),
              ),
              for (var i = 0; i < presets.length; i += 3)
                Row(
                  spacing: 6,
                  children: [
                    for (var j = i; j < i + 3; j++)
                      Expanded(
                        child: j < presets.length
                            ? _PresetTile(
                                label: presets[j].string('label') ?? '',
                                reason: presets[j].string('reason'),
                                onPressed: () =>
                                    inspector.run('motion.quickPreset', {
                                      'itemIds': ids,
                                      'presetId': presets[j].string('id'),
                                    }),
                              )
                            : const SizedBox(),
                      ),
                  ],
                ),
            ],
          ),
          if (hasAny) ...[
            const EcSeparator(),
            Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 8,
              children: [
                _Heading(
                  title: context.tr(
                    'editor.animateStages.appliedTitle',
                    'Applied',
                  ),
                  hint: context.tr(
                    'editor.editAnimation.appliedHint',
                    'Everything currently moving on this clip.',
                  ),
                ),
                Container(
                  padding: const EdgeInsets.all(8),
                  decoration: BoxDecoration(
                    color: context.ec.colors.secondary.withValues(alpha: 0.2),
                    border: Border.all(
                      color: context.ec.colors.border.withValues(alpha: 0.6),
                    ),
                    borderRadius: BorderRadius.circular(context.ec.radii.md),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    spacing: 4,
                    children: [
                      if ((manual.integer('count') ?? 0) > 0)
                        _AppliedRow(
                          label: context.tr(
                            'editor.animateStages.manualKeyframes',
                            'Manual keyframes',
                          ),
                          detail:
                              '${manual.strings('properties').join(', ')} · '
                              '${count(manual.integer('count')!)}',
                          removeLabel: context.tr(
                            'editor.animateStages.removeManualKeyframes',
                            'Remove manual keyframes',
                          ),
                          onRemove: () => fireAndForget(
                            inspector.invoke('timeline.removeManualKeyframes', [
                              itemId,
                            ]),
                          ),
                          onNavigate: manual.integer('firstFrame') == null
                              ? null
                              : () => jump(manual.integer('firstFrame')!),
                        ),
                      if (trimmed > 0)
                        _AppliedRow(
                          label: context.tr(
                            'timeline.keyframeEditor.trimmedKeyframesLabel',
                            'Keyframes outside the clip',
                          ),
                          detail: context.tr(
                            'timeline.keyframeEditor.trimmedKeyframesDetail',
                            '{{count}} hidden',
                            const {},
                            trimmed,
                          ),
                          removeLabel: context.tr(
                            'timeline.keyframeEditor.trimAnimation',
                            'Trim animation',
                          ),
                          onRemove: () => fireAndForget(
                            inspector.invoke(
                              'timeline.trimAnimationToItemBounds',
                              [itemId],
                            ),
                          ),
                        ),
                      for (final application in applications)
                        _AppliedRow(
                          label: application.string('name') ?? '',
                          detail:
                              '${context.tr('editor.animateStages.generatedKeyframes', 'Generated keyframes')} · '
                              '${count(application.integer('count') ?? 0)}',
                          removeLabel: context.tr(
                            'editor.animateStages.removePresetApplication',
                            'Remove {{name}} keyframes',
                            {'name': application.string('name')},
                          ),
                          onRemove: () => fireAndForget(
                            inspector.invoke(
                              'timeline.removePresetKeyframeApplication',
                              [itemId, application.string('id')],
                            ),
                          ),
                          onNavigate: () =>
                              jump(application.integer('firstFrame') ?? 0),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ],
        ],
      );
    },
  );
}

class _Heading extends StatelessWidget {
  const _Heading({required this.title, required this.hint});

  final String title;
  final String hint;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    spacing: 2,
    children: [
      Text(
        title,
        style: ecText(
          12,
          weight: 500,
          height: 16 / 12,
          color: context.ec.colors.foreground,
        ),
      ),
      Text(
        hint,
        style: EcType.micro.copyWith(
          height: 1.375,
          color: context.ec.colors.mutedForeground,
        ),
      ),
    ],
  );
}

/// A quick preset: `min-h-14 rounded-md border-border/60 p-1.5 text-[10px]`.
/// The web's tile animates a thumbnail of the motion, a CSS animation the
/// native tile doesn't draw.
class _PresetTile extends StatelessWidget {
  const _PresetTile({
    required this.label,
    required this.reason,
    required this.onPressed,
  });

  final String label;
  final String? reason;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final radius = BorderRadius.circular(ec.radii.md);
    final disabled = reason != null;
    Widget tile = EcPressable(
      sink: false,
      semanticLabel: label,
      borderRadius: radius,
      onPressed: disabled ? null : onPressed,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && !disabled;
          final foreground = disabled
              ? c.mutedForeground.withValues(alpha: 0.4)
              : hovered
              ? c.foreground
              : c.mutedForeground;
          return AnimatedContainer(
            duration: EcMotion.of(context, EcMotion.colors),
            constraints: const BoxConstraints(minHeight: 56),
            padding: const EdgeInsets.all(6),
            decoration: BoxDecoration(
              color: hovered
                  ? c.secondary.withValues(alpha: 0.4)
                  : c.secondary.withValues(alpha: 0),
              border: Border.all(
                color: hovered ? c.border : c.border.withValues(alpha: 0.6),
              ),
              borderRadius: radius,
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              spacing: 4,
              children: [
                Icon(LucideIcons.wandSparkles, size: 16, color: foreground),
                Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: EcType.micro.copyWith(color: foreground),
                ),
              ],
            ),
          );
        },
      ),
    );
    if (reason != null) tile = EcTooltip(message: reason!, child: tile);
    return tile;
  }
}

class _AppliedRow extends StatelessWidget {
  const _AppliedRow({
    required this.label,
    required this.detail,
    required this.removeLabel,
    required this.onRemove,
    this.onNavigate,
  });

  final String label;
  final String detail;
  final String removeLabel;
  final VoidCallback onRemove;
  final VoidCallback? onNavigate;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final content = Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: ecText(11, weight: 500, color: c.foreground),
          ),
          Text(
            detail,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: EcType.micro.copyWith(color: c.mutedForeground),
          ),
        ],
      ),
    );
    return Container(
      decoration: BoxDecoration(
        color: c.background.withValues(alpha: 0.5),
        border: Border.all(color: c.border.withValues(alpha: 0.6)),
        borderRadius: BorderRadius.circular(ec.radii.md),
      ),
      child: Row(
        children: [
          Expanded(
            child: onNavigate == null
                ? content
                : EcPressable(
                    sink: false,
                    semanticLabel: label,
                    borderRadius: BorderRadius.horizontal(
                      left: Radius.circular(ec.radii.md),
                    ),
                    onPressed: onNavigate,
                    builder: (context, interaction) => SignalBuilder(
                      builder: (context) => ColoredBox(
                        color: interaction.hovered.value
                            ? c.secondary.withValues(alpha: 0.35)
                            : c.secondary.withValues(alpha: 0),
                        child: content,
                      ),
                    ),
                  ),
          ),
          InspectorIconButton(
            icon: LucideIcons.x,
            label: removeLabel,
            dimension: context.density.isTouch ? 36 : 20,
            iconSize: 12,
            onPressed: onRemove,
          ),
          const SizedBox(width: 4),
        ],
      ),
    );
  }
}
