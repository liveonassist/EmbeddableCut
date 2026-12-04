// SPDX-License-Identifier: MIT
//
// properties-sidebar/transition-panel: the selected transition's preset (a
// searchable picker by category), duration, placement, ease, direction, its
// presentation's own parameters, and delete.

import 'package:flutter/material.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../sections/section_base.dart';
import '../widgets/color_picker.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/picker.dart';
import '../widgets/slider_input.dart';

class TransitionPanel extends StatelessWidget {
  const TransitionPanel({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'transition',
    builder: (context, inspector, model) {
      String t(String key, [String? fallback, Map<String, Object?>? params]) =>
          context.tr(
            'editor.transitionPanel.$key',
            fallback,
            params ?? const {},
          );
      if (model.boolean('missing') ?? false) {
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 64),
          child: Column(
            children: [
              Icon(
                LucideIcons.zap,
                size: 32,
                color: context.ec.colors.mutedForeground.withValues(alpha: 0.5),
              ),
              const SizedBox(height: 8),
              Text(
                t('notFound', 'Transition not found'),
                style: inspectorLabel(context),
              ),
            ],
          ),
        );
      }
      final fps = model.number('fps') ?? 30;
      void set(Json updates, {bool live = false}) {
        final args = {'updates': updates};
        live
            ? inspector.live('transition.set', args)
            : inspector.run('transition.set', args);
      }

      final minDuration = model.number('minDuration') ?? 1;
      final maxDuration = model.number('maxDuration') ?? fps;
      double clampDuration(double frames) =>
          frames.round().toDouble().clamp(minDuration, maxDuration);
      final timings = model.strings('timings');
      final directions = model.strings('directions');
      const easeLabels = {
        'linear': ('easeLinear', 'Linear'),
        'ease-in': ('easeIn', 'In'),
        'ease-out': ('easeOut', 'Out'),
        'ease-in-out': ('easeInOut', 'In & Out'),
      };
      const directionLabels = {
        'from-left': ('directionLeft', 'Left'),
        'from-right': ('directionRight', 'Right'),
        'from-top': ('directionTop', 'Top'),
        'from-bottom': ('directionBottom', 'Bottom'),
      };
      return PropertySection(
        title: t('sectionTitle', 'Transition'),
        icon: LucideIcons.zap,
        children: [
          PropertyRow(
            label: t('preset', 'Preset'),
            tooltip: t('presetTooltip', 'Transition style preset'),
            child: Builder(
              builder: (anchor) => PickerTrigger(
                label: model.string('presentationLabel') ?? '',
                onPressed: () async {
                  final picked = await showPicker<String>(
                    anchor: anchor,
                    selected: model.string('presentation'),
                    maxHeight: 460,
                    searchHint: t('searchTransitions', 'Search transitions'),
                    emptyText: t('noTransitionsFound', 'No transitions found'),
                    groups: [
                      for (final group in model.objects('groups'))
                        PickerGroup(group.string('title'), [
                          for (final option in group.objects('options'))
                            PickerOption(
                              option.string('value')!,
                              option.string('label')!,
                              search:
                                  '${option.string('search')} '
                                  '${group.string('title')?.toLowerCase()}',
                            ),
                        ]),
                    ],
                  );
                  if (picked != null) {
                    inspector.run('transition.presentation', {'value': picked});
                  }
                },
              ),
            ),
          ),
          PropertyRow(
            label: t('duration', 'Duration'),
            tooltip: t('durationTooltip', 'Transition duration'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: SliderInput(
                    value: model.number('durationInFrames'),
                    onChanged: (frames) =>
                        set({'durationInFrames': clampDuration(frames)}),
                    min: minDuration,
                    max: maxDuration,
                    format: (frames) => '${(frames / fps).toStringAsFixed(2)}s',
                    formatInput: (frames) => (frames / fps).toStringAsFixed(2),
                    parseInput: (text) {
                      final seconds = double.tryParse(
                        text.trim().replaceFirst(
                          RegExp(r's$', caseSensitive: false),
                          '',
                        ),
                      );
                      return seconds == null ? null : seconds * fps;
                    },
                  ),
                ),
                ResetButton(
                  label: t('resetToDefault', 'Reset to 1s'),
                  onPressed: () => set({
                    'durationInFrames': clampDuration(
                      model.number('defaultDuration') ?? fps,
                    ),
                  }),
                ),
              ],
            ),
          ),
          PropertyRow(
            label: t('placement', 'Placement'),
            tooltip: t(
              'placementTooltip',
              'Position the transition before, across, or after the cut',
            ),
            child: SegmentedChoice<double>(
              value: model.number('alignment'),
              onChanged: (alignment) => set({'alignment': alignment}),
              options: [
                for (final placement in model.objects('placements'))
                  () {
                    final value = placement.number('value')!;
                    final (
                      key,
                      fallback,
                      titleKey,
                      titleFallback,
                    ) = switch (value) {
                      1 => (
                        'placementLeft',
                        'Left',
                        'placementLeftTooltip',
                        'Place transition before the cut',
                      ),
                      0 => (
                        'placementRight',
                        'Right',
                        'placementRightTooltip',
                        'Place transition after the cut',
                      ),
                      _ => (
                        'placementCenter',
                        'Center',
                        'placementCenterTooltip',
                        'Center transition on the cut',
                      ),
                    };
                    final enabled = placement.boolean('enabled') ?? false;
                    final title = t(titleKey, titleFallback);
                    return (
                      value: value,
                      label: t(key, fallback),
                      enabled: enabled,
                      tooltip: enabled
                          ? title
                          : t(
                              'placementDisabled',
                              '{{title}} (not enough source handle)',
                              {'title': title},
                            ),
                    );
                  }(),
              ],
            ),
          ),
          if (timings.isNotEmpty)
            PropertyRow(
              label: t('ease', 'Ease'),
              tooltip: t('easeTooltip', 'Easing curve for the transition'),
              child: SegmentedChoice<String>(
                value: model.string('timing'),
                onChanged: (timing) => set({'timing': timing}),
                options: [
                  for (final timing in timings)
                    (
                      value: timing,
                      label: t(easeLabels[timing]!.$1, easeLabels[timing]!.$2),
                      enabled: true,
                      tooltip: null,
                    ),
                ],
              ),
            ),
          if ((model.boolean('hasDirection') ?? false) && directions.isNotEmpty)
            PropertyRow(
              label: t('direction', 'Direction'),
              tooltip: t(
                'directionTooltip',
                'Direction for the transition motion',
              ),
              child: SegmentedChoice<String>(
                value: model.string('direction'),
                onChanged: (direction) => set({'direction': direction}),
                options: [
                  for (final direction in directions)
                    if (directionLabels.containsKey(direction))
                      (
                        value: direction,
                        label: t(
                          directionLabels[direction]!.$1,
                          directionLabels[direction]!.$2,
                        ),
                        enabled: true,
                        tooltip: null,
                      ),
                ],
              ),
            ),
          for (final parameter in model.objects('parameters'))
            PropertyRow(
              label: parameter.string('label') ?? '',
              tooltip: parameter.string('description'),
              child: Row(
                spacing: 4,
                children: [
                  Expanded(
                    child: parameter.string('type') == 'number'
                        ? SliderInput(
                            value: parameter.number('value'),
                            onChanged: (value) => inspector.run(
                              'transition.parameter',
                              {'key': parameter.string('key'), 'value': value},
                            ),
                            onLiveChange: (value) => inspector.live(
                              'transition.parameter',
                              {'key': parameter.string('key'), 'value': value},
                            ),
                            min: parameter.number('min') ?? 0,
                            max: parameter.number('max') ?? 1,
                            step: parameter.number('step') ?? 1,
                            format: (value) {
                              final step = parameter.number('step') ?? 1;
                              final decimals = decimalsForStep(step)
                                  .clamp(0, 3);
                              final unit = parameter.string('unit') ?? '';
                              return '${value.toStringAsFixed(decimals)}$unit';
                            },
                          )
                        : InspectorColorPicker(
                            color: parameter.string('value') ?? '#000000',
                            showHex: false,
                            onChanged: (color) => inspector.run(
                              'transition.parameter',
                              {'key': parameter.string('key'), 'value': color},
                            ),
                          ),
                  ),
                  ResetButton(
                    label: t('resetParam', 'Reset {{label}}', {
                      'label': parameter.string('label'),
                    }),
                    onPressed: parameter.boolean('isDefault') ?? true
                        ? null
                        : () => inspector.run('transition.parameter', {
                            'key': parameter.string('key'),
                            'reset': true,
                          }),
                  ),
                ],
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: PanelButton(
              expand: true,
              variant: EcButtonVariant.destructive,
              icon: LucideIcons.trash2,
              label: context.tr('common.delete', 'Delete'),
              onPressed: () => inspector.run('transition.remove'),
            ),
          ),
        ],
      );
    },
  );
}
