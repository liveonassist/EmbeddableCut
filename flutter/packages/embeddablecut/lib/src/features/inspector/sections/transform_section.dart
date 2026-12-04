// SPDX-License-Identifier: MIT
//
// clip-panel/layout-section.svelte (Transform) and fill-section.svelte
// (Composite): position, size, rotation, anchor and flip; opacity, blend
// and corner radius. Values are the page's, resolved at the playhead with
// keyframes applied; an edit to an animated property keys it there.

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/keyframe_toggle.dart';
import '../widgets/number_input.dart';
import '../widgets/picker.dart';
import '../widgets/slider_input.dart';
import 'section_base.dart';

class TransformSection extends StatelessWidget {
  const TransformSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'transform',
    builder: (context, inspector, model) {
      final ids = idsOf(model);
      final mediaIds = idsOf(model, 'mediaItemIds');
      final width = model.number('width');
      final height = model.number('height');
      final locked = model.boolean('aspectLocked') ?? true;
      final ratio = width != null && height != null && height > 0
          ? width / height
          : 1.0;
      ({ValueChanged<double> live, ValueChanged<double> commit}) axis(
        String key,
        List<String> targets,
      ) => inspector.numberEdit(
        'transform.set',
        (value) => {'itemIds': targets, 'key': key, 'value': value},
      );
      ({ValueChanged<double> live, ValueChanged<double> commit}) size(
        String key,
      ) => inspector.numberEdit(
        'transform.size',
        (value) => {
          'itemIds': ids,
          'axis': key,
          'value': value,
          'locked': locked && width != null && height != null,
          'ratio': ratio,
        },
      );
      void reset(String what, List<String> targets) =>
          inspector.run('transform.reset', {'itemIds': targets, 'what': what});
      final x = axis('x', ids), y = axis('y', ids);
      final w = size('width'), h = size('height');
      final rotation = axis('rotation', ids);
      final anchorX = axis('anchorX', mediaIds);
      final anchorY = axis('anchorY', mediaIds);

      Widget positionAxis(
        String key,
        ({ValueChanged<double> live, ValueChanged<double> commit}) edit,
      ) => Row(
        spacing: 2,
        children: [
          Expanded(
            child: NumberInput(
              value: model.number(key),
              onChanged: edit.commit,
              onLiveChange: edit.live,
              label: key.toUpperCase(),
              unit: 'px',
            ),
          ),
          KeyframeToggle(
            itemIds: ids,
            property: key,
            value: model.number(key) ?? 0,
          ),
        ],
      );

      return PropertySection(
        title: context.tr('editor.layoutSection.transform', 'Transform'),
        icon: LucideIcons.move,
        children: [
          PropertyRow(
            label: context.tr('editor.layoutSection.position', 'Position'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(child: positionAxis('x', x)),
                Expanded(child: positionAxis('y', y)),
                ResetButton(
                  label: context.tr(
                    'editor.layoutSection.resetPosition',
                    'Reset to center',
                  ),
                  onPressed: () => reset('position', ids),
                ),
              ],
            ),
          ),
          PropertyRow(
            label: context.tr('editor.layoutSection.size', 'Size'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: NumberInput(
                    value: width,
                    onChanged: w.commit,
                    onLiveChange: w.live,
                    label: 'W',
                    unit: 'px',
                    min: 1,
                    max: 7680,
                  ),
                ),
                KeyframeToggle(
                  itemIds: ids,
                  property: 'width',
                  value: width ?? 100,
                ),
                InspectorIconButton(
                  icon: locked ? LucideIcons.link2 : LucideIcons.link2Off,
                  label: locked
                      ? context.tr(
                          'editor.layoutSection.unlockAspect',
                          'Unlock aspect ratio',
                        )
                      : context.tr(
                          'editor.layoutSection.lockAspect',
                          'Lock aspect ratio',
                        ),
                  color: locked ? context.ec.colors.primary : null,
                  onPressed: () => inspector.run('transform.aspectLock', {
                    'itemIds': ids,
                    'value': !locked,
                  }),
                ),
                Expanded(
                  child: NumberInput(
                    value: height,
                    onChanged: h.commit,
                    onLiveChange: h.live,
                    label: 'H',
                    unit: 'px',
                    min: 1,
                    max: 7680,
                  ),
                ),
                KeyframeToggle(
                  itemIds: ids,
                  property: 'height',
                  value: height ?? 100,
                ),
                ResetButton(
                  label: context.tr(
                    'editor.layoutSection.resetSize',
                    'Reset to original size',
                  ),
                  onPressed: () => reset('size', ids),
                ),
              ],
            ),
          ),
          PropertyRow(
            label: context.tr('editor.layoutSection.rotation', 'Rotation'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: SliderInput(
                    value: model.number('rotation'),
                    onChanged: rotation.commit,
                    onLiveChange: rotation.live,
                    min: -180,
                    max: 180,
                    unit: '°',
                  ),
                ),
                KeyframeToggle(
                  itemIds: ids,
                  property: 'rotation',
                  value: model.number('rotation') ?? 0,
                ),
                ResetButton(
                  label: context.tr(
                    'editor.layoutSection.resetRotation',
                    'Reset rotation',
                  ),
                  onPressed: () => reset('rotation', ids),
                ),
              ],
            ),
          ),
          if (mediaIds.isNotEmpty) ...[
            PropertyRow(
              label: context.tr('editor.layoutSection.anchor', 'Anchor'),
              child: Row(
                spacing: 4,
                children: [
                  for (final (key, edit) in [
                    ('anchorX', anchorX),
                    ('anchorY', anchorY),
                  ])
                    Expanded(
                      child: Row(
                        spacing: 2,
                        children: [
                          Expanded(
                            child: NumberInput(
                              value: model.number(key),
                              onChanged: edit.commit,
                              onLiveChange: edit.live,
                              label: key == 'anchorX' ? 'X' : 'Y',
                              unit: 'px',
                            ),
                          ),
                          KeyframeToggle(
                            itemIds: mediaIds,
                            property: key,
                            value: model.number(key) ?? 0,
                          ),
                        ],
                      ),
                    ),
                  ResetButton(
                    label: context.tr(
                      'editor.layoutSection.resetAnchor',
                      'Reset anchor to center',
                    ),
                    onPressed: () => reset('anchor', mediaIds),
                  ),
                ],
              ),
            ),
            PropertyRow(
              label: context.tr('editor.layoutSection.flip', 'Flip'),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  for (final (key, on, mixed, aria) in [
                    (
                      'flipHorizontal',
                      'editor.layoutSection.horizontal',
                      'editor.layoutSection.horizontalMixed',
                      'editor.layoutSection.flipHorizontalAria',
                    ),
                    (
                      'flipVertical',
                      'editor.layoutSection.vertical',
                      'editor.layoutSection.verticalMixed',
                      'editor.layoutSection.flipVerticalAria',
                    ),
                  ])
                    Flexible(
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        spacing: 8,
                        children: [
                          EcSwitch(
                            value: model.boolean(key) ?? false,
                            semanticLabel: context.tr(aria, key),
                            onChanged: (value) =>
                                inspector.run('transform.flip', {
                                  'itemIds': mediaIds,
                                  'axis': key,
                                  'value': value,
                                }),
                          ),
                          Flexible(
                            child: Text(
                              context.tr(
                                model[key] == null ? mixed : on,
                                '${key == 'flipHorizontal' ? 'Horizontal' : 'Vertical'}'
                                '${model[key] == null ? ' (mixed)' : ''}',
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: inspectorLabel(context),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ],
        ],
      );
    },
  );
}

class CompositeSection extends StatelessWidget {
  const CompositeSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'transform',
    builder: (context, inspector, model) {
      final ids = idsOf(model, 'paintableItemIds');
      if (ids.isEmpty) return const SizedBox.shrink();
      final opacity = inspector.numberEdit(
        'transform.set',
        (value) => {'itemIds': ids, 'key': 'opacity', 'value': value / 100},
      );
      final radius = inspector.numberEdit(
        'transform.set',
        (value) => {'itemIds': ids, 'key': 'cornerRadius', 'value': value},
      );
      final hasMask = model.boolean('hasShapeMask') ?? false;
      final blend = hasMask ? 'normal' : model.string('blendMode');
      return SignalBuilder(
        builder: (context) {
          final groups =
              inspector.catalog.value?.objects('blendModes') ?? const [];
          return PropertySection(
            title: context.tr('editor.fillSection.composite', 'Composite'),
            icon: LucideIcons.droplet,
            children: [
              PropertyRow(
                label: context.tr('editor.fillSection.opacity', 'Opacity'),
                child: Row(
                  spacing: 4,
                  children: [
                    Expanded(
                      child: SliderInput(
                        value: model.number('opacity'),
                        onChanged: opacity.commit,
                        onLiveChange: opacity.live,
                        min: 0,
                        max: 100,
                        unit: '%',
                      ),
                    ),
                    KeyframeToggle(
                      itemIds: ids,
                      property: 'opacity',
                      value: model.number('opacityRaw') ?? 1,
                    ),
                    ResetButton(
                      label: context.tr(
                        'editor.fillSection.resetOpacity',
                        'Reset to 100%',
                      ),
                      onPressed: () => inspector.run('transform.reset', {
                        'itemIds': ids,
                        'what': 'opacity',
                      }),
                    ),
                  ],
                ),
              ),
              PropertyRow(
                label: context.tr('editor.fillSection.blend', 'Blend'),
                child: BlendSelect(
                  groups: groups,
                  value: blend,
                  placeholder: hasMask || blend != null
                      ? context.tr('editor.fillSection.blendNormal', 'Normal')
                      : context.tr('editor.fillSection.blendMixed', 'Mixed'),
                  onChanged: hasMask
                      ? null
                      : (mode) => inspector.run('item.set', {
                          'itemIds': ids,
                          'updates': {'blendMode': mode},
                        }),
                ),
              ),
              PropertyRow(
                label: context.tr('editor.fillSection.radius', 'Radius'),
                child: Row(
                  spacing: 4,
                  children: [
                    Expanded(
                      child: NumberInput(
                        value: model.number('cornerRadius'),
                        onChanged: radius.commit,
                        onLiveChange: radius.live,
                        min: 0,
                        max: 1000,
                        unit: 'px',
                      ),
                    ),
                    KeyframeToggle(
                      itemIds: ids,
                      property: 'cornerRadius',
                      value: model.number('cornerRadius') ?? 0,
                    ),
                    ResetButton(
                      label: context.tr(
                        'editor.fillSection.resetRadius',
                        'Reset to 0',
                      ),
                      onPressed: () => inspector.run('transform.reset', {
                        'itemIds': ids,
                        'what': 'cornerRadius',
                      }),
                    ),
                  ],
                ),
              ),
            ],
          );
        },
      );
    },
  );
}

/// The blend select, its modes grouped under `text-[10px]` labels.
class BlendSelect extends StatelessWidget {
  const BlendSelect({
    super.key,
    required this.groups,
    required this.value,
    required this.placeholder,
    required this.onChanged,
  });

  final List<Json> groups;
  final String? value;
  final String placeholder;
  final ValueChanged<String>? onChanged;

  @override
  Widget build(BuildContext context) => GroupedSelect<String>(
    value: value,
    placeholder: placeholder,
    onChanged: onChanged,
    groups: [
      for (final group in groups)
        PickerGroup(group.string('label'), [
          for (final mode in group.objects('modes'))
            PickerOption(mode.string('value')!, mode.string('label')!),
        ]),
    ],
  );
}
