// SPDX-License-Identifier: MIT
//
// clip-panel/shape-section.svelte and its controls: type, path, fill,
// stroke, joins, the kind's geometry, trim paths and taper, and masking.
// Edits run the web's own `useShapeSectionHandlers` on the page by name.

import 'package:flutter/widgets.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../widgets/color_picker.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/keyframe_toggle.dart';
import '../widgets/number_input.dart';
import '../widgets/slider_input.dart';
import 'section_base.dart';

class _Shape {
  const _Shape(this.inspector, this.ids);

  final InspectorService inspector;
  final List<String> ids;

  Json _args(String handler, List<Object?> args) => {
    'itemIds': ids,
    'handler': handler,
    'args': args,
  };

  void call(String handler, [List<Object?> args = const []]) =>
      inspector.run('shape', _args(handler, args));

  void live(String handler, [List<Object?> args = const []]) =>
      inspector.live('shape', _args(handler, args));
}

/// `PropertySliderControl`: a slider, its keyframe diamond, its reset.
class PropertySliderControl extends StatelessWidget {
  const PropertySliderControl({
    super.key,
    required this.value,
    required this.onChanged,
    required this.min,
    required this.max,
    this.onLiveChange,
    this.step = 1,
    this.unit,
    this.onReset,
    this.resetLabel,
    this.keyframe,
  });

  final double? value;
  final ValueChanged<double> onChanged;
  final ValueChanged<double>? onLiveChange;
  final double min;
  final double max;
  final double step;
  final String? unit;
  final VoidCallback? onReset;
  final String? resetLabel;
  final KeyframeToggle? keyframe;

  @override
  Widget build(BuildContext context) => Row(
    spacing: 4,
    children: [
      Expanded(
        child: SliderInput(
          value: value,
          onChanged: onChanged,
          onLiveChange: onLiveChange,
          min: min,
          max: max,
          step: step,
          unit: unit,
        ),
      ),
      ?keyframe,
      if (onReset != null)
        ResetButton(label: resetLabel ?? '', onPressed: onReset),
    ],
  );
}

class ShapeSection extends StatelessWidget {
  const ShapeSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'shape',
    builder: (context, inspector, model) {
      final shape = _Shape(inspector, idsOf(model));
      final shared = model.object('shared') ?? const {};
      final visibility = model.object('visibility') ?? const {};
      final reset = context.tr(
        'editor.shapeSection.resetToDefault',
        'Reset to default',
      );
      String t(String key, String fallback) =>
          context.tr('editor.shapeSection.$key', fallback);
      final type = shared.string('shapeType');
      final pathId = model.string('pathItemId');
      final editingPath = model.boolean('editingPath') ?? false;
      final isMaskOnly = visibility.boolean('isMaskOnly') ?? false;
      final pathClosed = shared.boolean('pathClosed');
      final fillEnabled = shared.boolean('fillEnabled');
      final fillType = shared.string('fillType');
      final strokeEnabled = shared.boolean('strokeEnabled');
      final strokeWidth = shared.number('strokeWidth');
      final showFill = visibility.boolean('showFill') ?? false;
      final showStroke = visibility.boolean('showStroke') ?? false;
      final strokeOn = showStroke && strokeEnabled != false;
      final isMask = shared.boolean('isMask');
      final maskInvert = shared.boolean('maskInvert');

      Widget slider(
        String label, {
        required String field,
        required double min,
        required double max,
        double step = 1,
        String? unit,
        required String commit,
        String? live,
        List<Object?> before = const [],
        double? resetTo,
        String? keyframe,
        double keyframeDefault = 0,
      }) => PropertyRow(
        label: label,
        child: PropertySliderControl(
          value: shared.number(field),
          onChanged: (value) => shape.call(commit, [...before, value]),
          onLiveChange: live == null
              ? null
              : (value) => shape.live(live, [...before, value]),
          min: min,
          max: max,
          step: step,
          unit: unit,
          resetLabel: reset,
          onReset: resetTo == null
              ? null
              : () => shape.call('resetNumericProperty', [field, resetTo]),
          keyframe: keyframe == null
              ? null
              : KeyframeToggle(
                  itemIds: shape.ids,
                  property: keyframe,
                  value: shared.number(field) ?? keyframeDefault,
                ),
        ),
      );

      Widget colorRow(
        String label,
        String color,
        String commit,
        String live,
        String resetTo,
      ) => PropertyRow(
        label: label,
        child: InspectorColorPicker(
          color: color,
          onChanged: (value) => shape.call(commit, [value]),
          onLiveChange: (value) => shape.live(live, [value]),
          onReset: () => shape.call(commit, [resetTo]),
          defaultColor: resetTo,
        ),
      );

      Widget strokePath(
        String key,
        String fallback,
        String property,
        double min,
        double max,
        String unit,
        double resetTo,
      ) => slider(
        t(key, fallback),
        field: property,
        min: min,
        max: max,
        unit: unit,
        commit: 'commitStrokePathProperty',
        live: 'previewStrokePathProperty',
        before: [property],
        resetTo: resetTo,
        keyframe: property,
        keyframeDefault: resetTo,
      );

      Widget groupTitle(String text) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 0, 4, 4),
        child: PropertyGroupHeader(text, weight: 500),
      );

      final showsCornerRadius = const [
        'rectangle',
        'triangle',
        'star',
        'polygon',
      ].contains(type);

      return PropertySection(
        title: t('shape', 'Shape'),
        icon: LucideIcons.shapes,
        children: [
          PropertyRow(
            label: t('type', 'Type'),
            child: EcSelect<String>(
              value: type,
              height: 28,
              small: true,
              placeholder: type == null
                  ? t('mixed', 'Mixed')
                  : t('selectShape', 'Select shape'),
              onChanged: (value) =>
                  shape.call('handleShapeTypeChange', [value]),
              options: [
                for (final option in model.objects('shapeTypes'))
                  EcSelectOption(
                    option.string('value')!,
                    option.string('label')!,
                  ),
              ],
            ),
          ),
          if (pathId != null) ...[
            PropertyRow(
              label: t('path', 'Path'),
              child: Row(
                spacing: 8,
                children: [
                  PanelButton(
                    icon: LucideIcons.mousePointer2,
                    variant: editingPath
                        ? EcButtonVariant.primary
                        : EcButtonVariant.outline,
                    label: editingPath
                        ? context.tr('common.done', 'Done')
                        : t('editPath', 'Edit Path'),
                    onPressed: () => inspector.run('shape.editPath', {
                      'itemId': pathId,
                      'value': !editingPath,
                    }),
                  ),
                  if (!isMaskOnly)
                    PanelButton(
                      label: t('reversePath', 'Reverse Path'),
                      onPressed: () => shape.call('handleReversePath'),
                    ),
                ],
              ),
            ),
            if (visibility.boolean('showPathClosure') ?? false) ...[
              PropertyRow(
                label: t('pathClosure', 'Path'),
                child: Row(
                  spacing: 4,
                  children: [
                    for (final (closed, key, fallback) in [
                      (false, 'openPath', 'Open'),
                      (true, 'closedPath', 'Closed'),
                    ])
                      Expanded(
                        child: PanelButton(
                          expand: true,
                          variant: pathClosed == closed
                              ? EcButtonVariant.secondary
                              : EcButtonVariant.ghost,
                          label: t(key, fallback),
                          onPressed: () =>
                              shape.call('handlePathClosedChange', [closed]),
                        ),
                      ),
                  ],
                ),
              ),
              InspectorHint(
                pathClosed == false
                    ? t(
                        'openPathHint',
                        'Open paths use strokes and endpoint caps; they do not render a fill.',
                      )
                    : t(
                        'closedPathHint',
                        'Closed paths support fills, joins, and a selectable first vertex.',
                      ),
              ),
            ],
            if (editingPath && !isMaskOnly && pathClosed == true)
              PropertyRow(
                label: t('firstVertex', 'First Vertex'),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: PanelButton(
                    label: t('setSelectedFirst', 'Set Selected First'),
                    onPressed: model['selectedVertexIndex'] == null
                        ? null
                        : () => shape.call('handleSetFirstVertex'),
                  ),
                ),
              ),
          ],
          if (showFill)
            PropertyRow(
              label: t('fill', 'Fill'),
              child: OnOffButton(
                value: fillEnabled,
                onLabel: t('on', 'On'),
                offLabel: t('off', 'Off'),
                onChanged: (value) =>
                    shape.call('handleFillEnabledChange', [value]),
              ),
            ),
          if (showFill && fillEnabled != false) ...[
            PropertyRow(
              label: t('fillType', 'Fill Type'),
              child: EcSelect<String>(
                value: fillType,
                height: 28,
                small: true,
                placeholder: t('mixed', 'Mixed'),
                onChanged: (value) =>
                    shape.call('handleFillTypeChange', [value]),
                options: [
                  EcSelectOption('solid', t('fillTypeSolid', 'Solid')),
                  EcSelectOption(
                    'linear',
                    t('fillTypeLinear', 'Linear Gradient'),
                  ),
                ],
              ),
            ),
            if (fillType == 'linear') ...[
              colorRow(
                t('gradientStartColor', 'Start Color'),
                shared.string('gradientStartColor') ??
                    shared.string('fillColor') ??
                    '#3b82f6',
                'handleGradientStartColorChange',
                'handleGradientStartColorLiveChange',
                '#3b82f6',
              ),
              colorRow(
                t('gradientEndColor', 'End Color'),
                shared.string('gradientEndColor') ?? '#8b5cf6',
                'handleGradientEndColorChange',
                'handleGradientEndColorLiveChange',
                '#8b5cf6',
              ),
              slider(
                t('gradientAngle', 'Gradient Angle'),
                field: 'gradientAngle',
                min: -180,
                max: 180,
                unit: '°',
                commit: 'handleGradientAngleChange',
                live: 'handleGradientAngleLiveChange',
                resetTo: 0,
              ),
              PropertyRow(
                label: t('gradientColors', 'Colors'),
                child: PanelButton(
                  expand: true,
                  label: t('swapGradientColors', 'Swap Colors'),
                  onPressed: () => shape.call('handleSwapGradientColors'),
                ),
              ),
            ] else if (fillType == 'solid')
              colorRow(
                t('fillColor', 'Fill Color'),
                shared.string('fillColor') ?? '#3b82f6',
                'handleFillColorChange',
                'handleFillColorLiveChange',
                '#3b82f6',
              ),
          ],
          if (showStroke)
            PropertyRow(
              label: t('stroke', 'Stroke'),
              child: OnOffButton(
                value: strokeEnabled,
                onLabel: t('on', 'On'),
                offLabel: t('off', 'Off'),
                onChanged: (value) =>
                    shape.call('handleStrokeEnabledChange', [value]),
              ),
            ),
          if (visibility.boolean('showNoAppearanceNotice') ?? false)
            Container(
              margin: const EdgeInsets.all(4),
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              decoration: BoxDecoration(
                color: context.ec.colors.muted.withValues(alpha: 0.3),
                border: Border.all(color: context.ec.colors.border),
                borderRadius: BorderRadius.circular(context.ec.radii.md),
              ),
              child: Row(
                spacing: 8,
                children: [
                  Expanded(
                    child: Text(
                      t(
                        'noVisibleAppearance',
                        'This shape has no visible fill or stroke.',
                      ),
                      style: inspectorMicro(context),
                    ),
                  ),
                  PanelButton(
                    variant: EcButtonVariant.ghost,
                    height: 24,
                    fontSize: 10,
                    padding: 8,
                    label: t('enableStroke', 'Enable Stroke'),
                    onPressed: () =>
                        shape.call('handleStrokeEnabledChange', [true]),
                  ),
                ],
              ),
            ),
          if (strokeOn) ...[
            slider(
              t('strokeWidth', 'Stroke W.'),
              field: 'strokeWidth',
              min: 1,
              max: 50,
              unit: 'px',
              commit: 'handleStrokeWidthChange',
              live: 'handleStrokeWidthLiveChange',
              resetTo: pathId != null ? 4 : 1,
            ),
            if (strokeWidth == null || strokeWidth > 0)
              colorRow(
                t('strokeColor', 'Stroke Color'),
                (shared.string('strokeColor') ?? '').isEmpty
                    ? '#3b82f6'
                    : shared.string('strokeColor')!,
                'handleStrokeColorChange',
                'handleStrokeColorLiveChange',
                '',
              ),
            if (visibility.boolean('showLineCap') ?? false)
              PropertyRow(
                label: t('lineCap', 'Line Cap'),
                child: EcSelect<String>(
                  value: shared.string('strokeLineCap'),
                  height: 28,
                  small: true,
                  onChanged: (value) => shape.call('updateShapeItems', [
                    {'strokeLineCap': value},
                  ]),
                  options: [
                    EcSelectOption('butt', t('capButt', 'Butt')),
                    EcSelectOption('round', t('capRound', 'Round')),
                    EcSelectOption('square', t('capSquare', 'Square')),
                  ],
                ),
              ),
            if (visibility.boolean('showLineJoin') ?? false)
              PropertyRow(
                label: t('lineJoin', 'Line Join'),
                child: EcSelect<String>(
                  value: shared.string('strokeLineJoin'),
                  height: 28,
                  small: true,
                  onChanged: (value) => shape.call('updateShapeItems', [
                    {'strokeLineJoin': value},
                  ]),
                  options: [
                    EcSelectOption('miter', t('joinMiter', 'Miter')),
                    EcSelectOption('round', t('joinRound', 'Round')),
                    EcSelectOption('bevel', t('joinBevel', 'Bevel')),
                  ],
                ),
              ),
            if ((visibility.boolean('showLineJoin') ?? false) &&
                shared.string('strokeLineJoin') == 'miter')
              slider(
                t('miterLimit', 'Miter Limit'),
                field: 'strokeMiterLimit',
                min: 1,
                max: 20,
                step: 0.5,
                commit: 'handleStrokeMiterLimitChange',
                live: 'handleStrokeMiterLimitLiveChange',
                resetTo: 4,
              ),
          ],
          if (showsCornerRadius)
            slider(
              t('radius', 'Radius'),
              field: 'cornerRadius',
              min: 0,
              max: 100,
              unit: 'px',
              commit: 'handleCornerRadiusChange',
              live: 'handleCornerRadiusLiveChange',
              resetTo: 0,
            ),
          if (type == 'triangle')
            PropertyRow(
              label: t('direction', 'Direction'),
              child: Row(
                spacing: 4,
                children: [
                  for (final (value, icon, key, fallback) in [
                    ('up', LucideIcons.arrowUp, 'directionUp', 'Up'),
                    ('down', LucideIcons.arrowDown, 'directionDown', 'Down'),
                    ('left', LucideIcons.arrowLeft, 'directionLeft', 'Left'),
                    (
                      'right',
                      LucideIcons.arrowRight,
                      'directionRight',
                      'Right',
                    ),
                  ])
                    InspectorIconButton(
                      icon: icon,
                      label: t(key, fallback),
                      active: shared['direction'] == value,
                      onPressed: () =>
                          shape.call('handleDirectionChange', [value]),
                    ),
                ],
              ),
            ),
          if (type == 'star' || type == 'polygon')
            PropertyRow(
              label: t('points', 'Points'),
              child: NumberInput(
                value: shared.number('points'),
                min: 3,
                max: 12,
                onChanged: (value) => shape.call('handlePointsChange', [value]),
                onLiveChange: (value) =>
                    shape.live('handlePointsLiveChange', [value]),
              ),
            ),
          if (type == 'star')
            slider(
              t('innerRadius', 'Inner R.'),
              field: 'innerRadius',
              min: 0.1,
              max: 0.9,
              step: 0.05,
              commit: 'handleInnerRadiusChange',
              live: 'handleInnerRadiusLiveChange',
              resetTo: 0.5,
            ),
          if (visibility.boolean('showTrimPaths') ?? false) ...[
            const InspectorDivider(),
            groupTitle(t('trimPaths', 'Trim Paths')),
            strokePath('trimStart', 'Start', 'trimPathStart', 0, 100, '%', 0),
            strokePath('trimEnd', 'End', 'trimPathEnd', 0, 100, '%', 100),
            strokePath(
              'trimOffset',
              'Offset',
              'trimPathOffset',
              -360,
              360,
              '°',
              0,
            ),
          ],
          if (visibility.boolean('showTaper') ?? false) ...[
            const InspectorDivider(),
            groupTitle(t('taper', 'Taper')),
            strokePath(
              'taperStartWidth',
              'Start Width',
              'taperStartWidth',
              0,
              200,
              '%',
              100,
            ),
            strokePath(
              'taperStartLength',
              'Start Length',
              'taperStartLength',
              0,
              100,
              '%',
              0,
            ),
            strokePath(
              'taperEndWidth',
              'End Width',
              'taperEndWidth',
              0,
              200,
              '%',
              100,
            ),
            strokePath(
              'taperEndLength',
              'End Length',
              'taperEndLength',
              0,
              100,
              '%',
              0,
            ),
          ],
          const InspectorDivider(),
          PropertyRow(
            label: t('useAsMask', 'Use as Mask'),
            child: OnOffButton(
              value: isMask,
              onLabel: t('on', 'On'),
              offLabel: t('off', 'Off'),
              mixedLabel: t('mixed', 'Mixed'),
              onChanged: (value) => shape.call('handleIsMaskChange', [value]),
            ),
          ),
          if (isMask != false) ...[
            PropertyRow(
              label: t('maskType', 'Mask Type'),
              child: EcSelect<String>(
                value: shared.string('maskType'),
                height: 28,
                small: true,
                placeholder: shared['maskType'] == null
                    ? t('mixed', 'Mixed')
                    : t('selectType', 'Select type'),
                onChanged: isMask == true
                    ? (value) => shape.call('handleMaskTypeChange', [value])
                    : null,
                options: [
                  EcSelectOption(
                    'clip',
                    t('maskTypeClip', 'Clip (Hard edges)'),
                  ),
                  EcSelectOption(
                    'alpha',
                    t('maskTypeAlpha', 'Alpha (Soft edges)'),
                  ),
                ],
              ),
            ),
            if (shared.string('maskType') == 'alpha')
              slider(
                t('feather', 'Feather'),
                field: 'maskFeather',
                min: 0,
                max: 100,
                unit: 'px',
                commit: 'handleMaskFeatherChange',
                live: 'handleMaskFeatherLiveChange',
                resetTo: 10,
              ),
            slider(
              context.tr('editor.fillSection.opacity', 'Opacity'),
              field: 'maskOpacity',
              min: 0,
              max: 100,
              unit: '%',
              commit: 'handleMaskOpacityChange',
              live: 'handleMaskOpacityLiveChange',
              resetTo: 100,
            ),
            PropertyRow(
              label: t('invert', 'Invert'),
              child: OnOffButton(
                value: isMask == true ? maskInvert : null,
                onLabel: t('on', 'On'),
                offLabel: t('off', 'Off'),
                mixedLabel: t('mixed', 'Mixed'),
                onChanged: (value) =>
                    shape.call('handleMaskInvertChange', [value]),
              ),
            ),
          ],
        ],
      );
    },
  );
}
