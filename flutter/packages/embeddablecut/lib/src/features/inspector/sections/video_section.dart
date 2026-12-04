// SPDX-License-Identifier: MIT
//
// clip-panel/video-section.svelte (Playback and Cropping), corner-pin-
// section.svelte and gif-section.svelte.

import 'package:flutter/widgets.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/keyframe_toggle.dart';
import '../widgets/number_input.dart';
import '../widgets/slider_input.dart';
import 'section_base.dart';

class PlaybackSection extends StatelessWidget {
  const PlaybackSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'video',
    builder: (context, inspector, model) {
      final ids = idsOf(model, 'videoItemIds');
      if (ids.isEmpty) return const SizedBox.shrink();
      final fps = model.number('projectFps') ?? 30;
      final speed = inspector.numberEdit(
        'video.speed',
        (value) => {'itemIds': ids, 'value': value},
      );
      final frameRate = inspector.numberEdit(
        'video.frameRate',
        (value) => {'itemIds': ids, 'value': value},
      );
      ({ValueChanged<double> live, ValueChanged<double> commit}) field(
        String key,
      ) => inspector.numberEdit(
        'item.set',
        (value) => {
          'itemIds': ids,
          'updates': {key: value},
        },
      );
      final fadeIn = field('fadeIn'), fadeOut = field('fadeOut');
      Widget fade(
        String key,
        String label,
        ({ValueChanged<double> live, ValueChanged<double> commit}) edit,
      ) => PropertyRow(
        label: label,
        child: Row(
          spacing: 4,
          children: [
            Expanded(
              child: SliderInput(
                value: model.number(key),
                onChanged: edit.commit,
                onLiveChange: edit.live,
                min: 0,
                max: 5,
                step: 0.1,
                unit: 's',
              ),
            ),
            ResetButton(
              label: context.tr(
                'editor.videoSection.resetToZero',
                'Reset to zero',
              ),
              onPressed: (model.number(key) ?? 1) > 0.01
                  ? () => inspector.run('item.set', {
                      'itemIds': ids,
                      'updates': {key: 0},
                    })
                  : () {},
            ),
          ],
        ),
      );
      return PropertySection(
        title: context.tr('editor.videoSection.playback', 'Playback'),
        icon: LucideIcons.video,
        children: [
          PropertyRow(
            label: context.tr('editor.videoSection.speed', 'Speed'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: SliderInput(
                    value: model.number('speed'),
                    onChanged: speed.commit,
                    onLiveChange: speed.live,
                    min: 0.1,
                    max: 10,
                    step: 0.01,
                    unit: 'x',
                  ),
                ),
                ResetButton(
                  label: context.tr(
                    'editor.videoSection.resetSpeed',
                    'Reset Speed',
                  ),
                  onPressed: () =>
                      inspector.run('video.resetSpeed', {'itemIds': ids}),
                ),
              ],
            ),
          ),
          PropertyRow(
            label: context.tr('editor.videoSection.frameRate', 'Frame Rate'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: SliderInput(
                    value: model.number('frameRate'),
                    onChanged: frameRate.commit,
                    onLiveChange: frameRate.live,
                    min: 1,
                    max: fps,
                    unit: 'fps',
                  ),
                ),
                ResetButton(
                  label: context.tr(
                    'editor.videoSection.resetFrameRate',
                    'Reset Frame Rate',
                  ),
                  onPressed: () => inspector.run('video.frameRate', {
                    'itemIds': ids,
                    'value': fps,
                  }),
                ),
              ],
            ),
          ),
          fade(
            'fadeIn',
            context.tr('editor.videoSection.fadeIn', 'Fade In'),
            fadeIn,
          ),
          fade(
            'fadeOut',
            context.tr('editor.videoSection.fadeOut', 'Fade Out'),
            fadeOut,
          ),
        ],
      );
    },
  );
}

class CroppingSection extends StatelessWidget {
  const CroppingSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'video',
    builder: (context, inspector, model) {
      final ids = idsOf(model, 'cropItemIds');
      final crop = model.object('crop') ?? const {};
      final values = model.object('cropValues') ?? const {};
      final maxWidth = model.number('maxWidth') ?? 1;
      final maxHeight = model.number('maxHeight') ?? 1;
      final maxSoftness = model.number('maxSoftness') ?? 1;
      String format(double value) => value.toStringAsFixed(0);
      Widget row({
        required String edge,
        required String property,
        required String label,
        required String resetLabel,
        required double min,
        required double max,
      }) {
        final edit = inspector.numberEdit(
          'crop.set',
          (value) => {'itemIds': ids, 'edge': edge, 'value': value},
        );
        final value = crop.number(property);
        return PropertyRow(
          label: label,
          child: Row(
            spacing: 4,
            children: [
              Expanded(
                child: SliderInput(
                  value: value,
                  onChanged: edit.commit,
                  onLiveChange: edit.live,
                  min: min,
                  max: max,
                  unit: 'px',
                  format: format,
                  formatInput: format,
                ),
              ),
              KeyframeToggle(
                itemIds: ids,
                property: property,
                value: value ?? 0,
                values: valuesOf(values.object(property)),
              ),
              ResetButton(
                label: resetLabel,
                onPressed: () {
                  final perItem = valuesOf(values.object(property)) ?? const {};
                  if (perItem.values.every((v) => v.abs() <= 0.01)) return;
                  edit.commit(0);
                },
              ),
            ],
          ),
        );
      }

      return PropertySection(
        title: context.tr('editor.videoSection.cropping', 'Cropping'),
        icon: LucideIcons.crop,
        children: [
          row(
            edge: 'left',
            property: 'cropLeft',
            label: context.tr('editor.videoSection.cropLeft', 'Crop Left'),
            resetLabel: context.tr(
              'editor.videoSection.resetCropLeft',
              'Reset Crop Left',
            ),
            min: 0,
            max: maxWidth,
          ),
          row(
            edge: 'right',
            property: 'cropRight',
            label: context.tr('editor.videoSection.cropRight', 'Crop Right'),
            resetLabel: context.tr(
              'editor.videoSection.resetCropRight',
              'Reset Crop Right',
            ),
            min: 0,
            max: maxWidth,
          ),
          row(
            edge: 'top',
            property: 'cropTop',
            label: context.tr('editor.videoSection.cropTop', 'Crop Top'),
            resetLabel: context.tr(
              'editor.videoSection.resetCropTop',
              'Reset Crop Top',
            ),
            min: 0,
            max: maxHeight,
          ),
          row(
            edge: 'bottom',
            property: 'cropBottom',
            label: context.tr('editor.videoSection.cropBottom', 'Crop Bottom'),
            resetLabel: context.tr(
              'editor.videoSection.resetCropBottom',
              'Reset Crop Bottom',
            ),
            min: 0,
            max: maxHeight,
          ),
          row(
            edge: 'softness',
            property: 'cropSoftness',
            label: context.tr('editor.videoSection.softness', 'Softness'),
            resetLabel: context.tr(
              'editor.videoSection.resetSoftness',
              'Reset Softness',
            ),
            min: -maxSoftness,
            max: maxSoftness,
          ),
        ],
      );
    },
  );
}

class CornerPinSection extends StatelessWidget {
  const CornerPinSection({super.key});

  static const _corners = [
    ('topLeft', 'TL'),
    ('topRight', 'TR'),
    ('bottomRight', 'BR'),
    ('bottomLeft', 'BL'),
  ];

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'cornerPin',
    builder: (context, inspector, model) {
      final itemId = model.string('itemId')!;
      final editing = model.boolean('editing') ?? false;
      return PropertySection(
        title: context.tr('editor.cornerPinSection.title', 'Corner Pin'),
        icon: LucideIcons.maximize2,
        defaultOpen: false,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: PanelButton(
                    expand: true,
                    icon: LucideIcons.maximize2,
                    variant: editing
                        ? EcButtonVariant.primary
                        : EcButtonVariant.outline,
                    tooltip: editing
                        ? context.tr('editor.cornerPinSection.exitEditor')
                        : context.tr('editor.cornerPinSection.editOnPreview'),
                    label: editing
                        ? context.tr(
                            'editor.cornerPinSection.editing',
                            'Editing',
                          )
                        : context.tr('editor.cornerPinSection.edit', 'Edit'),
                    onPressed: () => inspector.run('cornerPin.edit', {
                      'itemId': itemId,
                      'value': !editing,
                    }),
                  ),
                ),
                if (model.boolean('hasAnyOffset') ?? false)
                  ResetButton(
                    label: context.tr('editor.cornerPinSection.reset', 'Reset'),
                    onPressed: () => inspector.run('cornerPin.reset', {
                      'itemIds': [itemId],
                    }),
                  ),
              ],
            ),
          ),
          for (final (corner, label) in _corners)
            PropertyRow(
              label: label,
              child: Row(
                spacing: 4,
                children: [
                  for (final axis in [0, 1])
                    Expanded(
                      child: NumberInput(
                        value: ((model[corner] as List?)?[axis] as num?)
                            ?.toDouble(),
                        min: -2000,
                        max: 2000,
                        unit: axis == 0 ? 'x' : 'y',
                        onChanged: (value) => inspector.run('cornerPin.set', {
                          'itemIds': [itemId],
                          'corner': corner,
                          'axis': axis,
                          'value': value,
                        }),
                      ),
                    ),
                ],
              ),
            ),
        ],
      );
    },
  );
}

class GifSection extends StatelessWidget {
  const GifSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'gif',
    builder: (context, inspector, model) {
      final ids = idsOf(model);
      final speed = inspector.numberEdit(
        'gif.speed',
        (value) => {'itemIds': ids, 'value': value},
      );
      return PropertySection(
        title: context.tr('editor.gifSection.animation', 'Animation'),
        icon: LucideIcons.image,
        children: [
          PropertyRow(
            label: context.tr('editor.gifSection.speed', 'Speed'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: NumberInput(
                    value: model.number('speed'),
                    onChanged: speed.commit,
                    onLiveChange: speed.live,
                    min: 0.1,
                    max: 10,
                    step: 0.1,
                    unit: 'x',
                  ),
                ),
                ResetButton(
                  label: context.tr(
                    'editor.gifSection.resetSpeed',
                    'Reset to 1x',
                  ),
                  onPressed: () {
                    if (((model.number('speed') ?? 0) - 1).abs() > 0.01) {
                      speed.commit(1);
                    }
                  },
                ),
              ],
            ),
          ),
        ],
      );
    },
  );
}
