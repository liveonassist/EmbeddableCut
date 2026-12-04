// SPDX-License-Identifier: MIT
//
// properties-sidebar/canvas-panel: what shows with nothing selected. The
// project's canvas (or a layer composition's): shape and resolution
// presets, width and height, swap and reset, how clips meet a new shape,
// the background; then duration and frame rate, and the markers.

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import '../../shell/timecode.dart';
import '../inspector_service.dart';
import '../sections/section_base.dart';
import '../widgets/color_picker.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/number_input.dart';
import 'feature_gate.dart';
import 'marker_panel.dart';

/// canvas-presets.ts: the shapes and resolutions offered.
const canvasAspects = [
  ('16:9', 16, 9),
  ('9:16', 9, 16),
  ('1:1', 1, 1),
  ('4:5', 4, 5),
];
const canvasResolutions = [
  ('720p', 720),
  ('1080p', 1080),
  ('1440p', 1440),
  ('4K', 2160),
];

/// The canvas of [aspect] whose shorter side is [shortSide], in even pixels.
(int, int) canvasSize((int, int) aspect, int shortSide) {
  final scale = shortSide / math.min(aspect.$1, aspect.$2);
  int even(int length) => ((length * scale) / 2).round() * 2;
  return (even(aspect.$1), even(aspect.$2));
}

/// The offered shape a canvas has, if any.
String? aspectOf(int width, int height) {
  final short = math.min(width, height);
  for (final (id, w, h) in canvasAspects) {
    final (ew, eh) = canvasSize((w, h), short);
    if (ew == width && eh == height) return id;
  }
  return null;
}

class CanvasPanel extends StatelessWidget {
  const CanvasPanel({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'canvas',
    builder: (context, inspector, model) {
      String t(String key, [String? fallback]) =>
          context.tr('editor.canvasPanel.$key', fallback);
      final layer = model.boolean('isLayerComposition') ?? false;
      final width = model.integer('width') ?? 1920;
      final height = model.integer('height') ?? 1080;
      final composition = model.object('composition');
      void size(int w, int h) =>
          inspector.run('canvas.size', {'width': w, 'height': h});
      void settings(Json change) => fireAndForget(
        inspector.invoke('timeline.changeProjectSettings', [change]),
      );
      final aspect = aspectOf(width, height);
      final short = math.min(width, height);
      final resolution = canvasResolutions
          .where((r) => r.$2 == short)
          .firstOrNull
          ?.$1;
      final framing = model['framing'];
      final background = model.string('backgroundColor') ?? '#000000';
      final resetBackground = layer
          ? model.string('projectBackgroundColor') ?? '#000000'
          : '#000000';
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 16,
        children: [
          PropertySection(
            title: layer
                ? t('composition', 'Composition')
                : t('canvas', 'Canvas'),
            icon: LucideIcons.layoutDashboard,
            children: [
              FeatureGate(
                id: 'project.size',
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      spacing: 4,
                      children: [
                        for (final (id, w, h) in canvasAspects)
                          Expanded(
                            child: _AspectButton(
                              id: id,
                              ratio: (w, h),
                              selected: aspect == id,
                              onPressed: () {
                                final (nw, nh) = canvasSize((w, h), short);
                                size(nw, nh);
                              },
                            ),
                          ),
                      ],
                    ),
                    PropertyRow(
                      label: t('resolution', 'Resolution'),
                      child: EcSelect<String>(
                        value: resolution ?? 'custom',
                        height: 28,
                        small: true,
                        label: t('resolution', 'Resolution'),
                        onChanged: (id) {
                          final next = canvasResolutions
                              .where((r) => r.$1 == id)
                              .firstOrNull;
                          if (next == null) return;
                          final shape = aspect == null
                              ? (width, height)
                              : canvasAspects
                                    .where((a) => a.$1 == aspect)
                                    .map((a) => (a.$2, a.$3))
                                    .first;
                          final (nw, nh) = canvasSize(shape, next.$2);
                          size(nw, nh);
                        },
                        options: [
                          for (final (id, _) in canvasResolutions)
                            EcSelectOption(id, id),
                          if (resolution == null)
                            EcSelectOption('custom', t('custom', 'Custom')),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      spacing: 4,
                      children: [
                        Expanded(
                          child: NumberInput(
                            value: width.toDouble(),
                            label: 'W',
                            unit: 'px',
                            min: 320,
                            max: 7680,
                            step: 2,
                            onChanged: (w) => size((w / 2).round() * 2, height),
                          ),
                        ),
                        InspectorIconButton(
                          icon: LucideIcons.link2Off,
                          label: context.tr(
                            'editor.layoutSection.lockAspect',
                            'Lock aspect ratio',
                          ),
                          onPressed: () {},
                        ),
                        Expanded(
                          child: NumberInput(
                            value: height.toDouble(),
                            label: 'H',
                            unit: 'px',
                            min: 240,
                            max: 4320,
                            step: 2,
                            onChanged: (h) => size(width, (h / 2).round() * 2),
                          ),
                        ),
                      ],
                    ),
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Row(
                        spacing: 8,
                        children: [
                          Expanded(
                            child: PanelButton(
                              expand: true,
                              icon: LucideIcons.arrowLeftRight,
                              label: t('swap', 'Swap'),
                              onPressed: () => size(height, width),
                            ),
                          ),
                          Expanded(
                            child: PanelButton(
                              expand: true,
                              icon: LucideIcons.rotateCcw,
                              label: layer
                                  ? t('matchProject', 'Match Project')
                                  : context.tr('common.reset', 'Reset'),
                              onPressed: () => layer
                                  ? size(
                                      model.integer('projectWidth') ?? 1920,
                                      model.integer('projectHeight') ?? 1080,
                                    )
                                  : size(1920, 1080),
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (framing != null)
                      PropertyRow(
                        label: t('framing', 'Clips'),
                        child: _FramingControl(
                          value: framing as String,
                          fitLabel: t('framingFit', 'Fit'),
                          fillLabel: t('framingFill', 'Fill'),
                          fitHint: t('framingFitHint'),
                          fillHint: t('framingFillHint'),
                          onChanged: (next) => settings({'framing': next}),
                        ),
                      ),
                  ],
                ),
              ),
              FeatureGate(
                id: 'project.background',
                child: PropertyRow(
                  label: t('background', 'Background'),
                  child: Row(
                    spacing: 4,
                    children: [
                      Expanded(
                        child: InspectorColorPicker(
                          color: background,
                          showHex: false,
                          onLiveChange: (color) => inspector.live(
                            'canvas.background',
                            {'value': color},
                          ),
                          onChanged: (color) => inspector.run(
                            'canvas.background',
                            {'value': color},
                          ),
                        ),
                      ),
                      ResetButton(
                        label: layer
                            ? t(
                                'matchProjectBackground',
                                'Match project background',
                              )
                            : t('resetToBlack', 'Reset to black'),
                        onPressed: () {
                          if (background == resetBackground) return;
                          inspector.run('canvas.background', {
                            'value': resetBackground,
                          });
                        },
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          const EcSeparator(),
          PropertySection(
            title: t('duration', 'Duration'),
            icon: LucideIcons.clock,
            children: composition != null
                ? _compositionRows(context, inspector, composition)
                : _projectRows(context, inspector, model, settings),
          ),
          if (!layer ||
              (inspector
                      .model('markers')
                      .value
                      ?.objects('markers')
                      .isNotEmpty ??
                  false)) ...[
            const EcSeparator(),
            MarkerList(defaultOpen: !layer),
          ],
        ],
      );
    },
  );

  List<Widget> _projectRows(
    BuildContext context,
    InspectorService inspector,
    Json model,
    void Function(Json change) settings,
  ) {
    String t(String key, String fallback) =>
        context.tr('editor.canvasPanel.$key', fallback);
    final fps = model.number('fps') ?? 30;
    final duration = model.integer('timelineDuration') ?? 0;
    Widget value(String text) => Text(
      text,
      style: EcType.xs.copyWith(
        color: context.ec.colors.mutedForeground,
        fontFeatures: EcType.tabular,
      ),
    );
    return [
      PropertyRow(
        label: t('duration', 'Duration'),
        child: value(formatTimecodeDotFrames(duration, fps)),
      ),
      PropertyRow(
        label: t('frameRate', 'Frame Rate'),
        child: _FrameRate(
          fps: fps,
          label: model.string('fpsLabel') ?? '$fps fps',
          options: model.objects('fpsOptions'),
          onChanged: (next) => settings({'fps': next}),
        ),
      ),
      PropertyRow(
        label: t('totalFrames', 'Total Frames'),
        child: value('$duration fr'),
      ),
    ];
  }

  List<Widget> _compositionRows(
    BuildContext context,
    InspectorService inspector,
    Json composition,
  ) {
    String t(String key, String fallback) =>
        context.tr('editor.canvasPanel.$key', fallback);
    final fps = composition.number('fps') ?? 30;
    final frames = composition.integer('durationInFrames') ?? 0;
    Widget value(String text) => Text(
      text,
      style: EcType.xs.copyWith(
        color: context.ec.colors.mutedForeground,
        fontFeatures: EcType.tabular,
      ),
    );
    return [
      PropertyRow(
        label: t('compositionDuration', 'Comp Duration'),
        child: composition.string('editorKind') != 'composite-2d'
            ? value('$frames fr')
            : _DurationField(
                frames: frames,
                fps: fps,
                onChanged: (next) =>
                    inspector.run('canvas.duration', {'value': next}),
                toSeconds: t('switchToSeconds', 'Switch to seconds'),
                toFrames: t('switchToFrames', 'Switch to frames'),
              ),
      ),
      PropertyRow(
        label: t('timecode', 'Timecode'),
        child: value(formatTimecodeDotFrames(frames, fps)),
      ),
      PropertyRow(
        label: t('frameRate', 'Frame Rate'),
        child: value('${composition['fps']} fps'),
      ),
    ];
  }
}

class _AspectButton extends StatelessWidget {
  const _AspectButton({
    required this.id,
    required this.ratio,
    required this.selected,
    required this.onPressed,
  });

  final String id;
  final (int, int) ratio;
  final bool selected;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final longest = math.max(ratio.$1, ratio.$2);
    final radius = BorderRadius.circular(ec.radii.md);
    return EcPressable(
      sink: false,
      selected: selected,
      semanticLabel: id,
      borderRadius: radius,
      onPressed: onPressed,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && !selected;
          final foreground = selected
              ? c.foreground
              : hovered
              ? c.accentForeground
              : c.mutedForeground;
          return AnimatedContainer(
            duration: EcMotion.of(context, EcMotion.colors),
            height: 48,
            decoration: BoxDecoration(
              color: selected
                  ? c.primary.withValues(alpha: 0.1)
                  : hovered
                  ? c.accent
                  : c.accent.withValues(alpha: 0),
              border: Border.all(color: selected ? c.primary : c.border),
              borderRadius: radius,
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              spacing: 4,
              children: [
                Container(
                  width: 16 * ratio.$1 / longest,
                  height: 16 * ratio.$2 / longest,
                  decoration: BoxDecoration(
                    border: Border.all(color: foreground),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
                Text(
                  id,
                  style: EcType.micro.copyWith(
                    color: foreground,
                    fontFeatures: EcType.tabular,
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// Fit or Fill (`canvas-framing.svelte`), in a bordered pill.
class _FramingControl extends StatelessWidget {
  const _FramingControl({
    required this.value,
    required this.fitLabel,
    required this.fillLabel,
    required this.fitHint,
    required this.fillHint,
    required this.onChanged,
  });

  final String value;
  final String fitLabel;
  final String fillLabel;
  final String fitHint;
  final String fillHint;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return Container(
      padding: const EdgeInsets.all(2),
      decoration: BoxDecoration(
        border: Border.all(color: c.border),
        borderRadius: BorderRadius.circular(ec.radii.md),
      ),
      child: Row(
        spacing: 2,
        children: [
          for (final (id, label, hint) in [
            ('fit', fitLabel, fitHint),
            ('fill', fillLabel, fillHint),
          ])
            Expanded(
              child: EcTooltip(
                message: hint,
                child: EcPressable(
                  sink: false,
                  selected: value == id,
                  semanticLabel: label,
                  borderRadius: BorderRadius.circular(3),
                  onPressed: () => onChanged(id),
                  builder: (context, interaction) => SignalBuilder(
                    builder: (context) => AnimatedContainer(
                      duration: EcMotion.of(context, EcMotion.colors),
                      height: 24,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: value == id
                            ? c.accent
                            : c.accent.withValues(alpha: 0),
                        borderRadius: BorderRadius.circular(3),
                      ),
                      child: Text(
                        label,
                        style: EcType.xs.copyWith(
                          color: value == id
                              ? c.accentForeground
                              : interaction.hovered.value
                              ? c.foreground
                              : c.mutedForeground,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// The project's frame rate, read-only when a host locks `project.frame-rate`.
class _FrameRate extends StatelessWidget {
  const _FrameRate({
    required this.fps,
    required this.label,
    required this.options,
    required this.onChanged,
  });

  final double fps;
  final String label;
  final List<Json> options;
  final ValueChanged<double> onChanged;

  @override
  Widget build(BuildContext context) {
    final text = Text(
      label,
      style: EcType.xs.copyWith(
        color: context.ec.colors.mutedForeground,
        fontFeatures: EcType.tabular,
      ),
    );
    return FeatureGateSwitch(
      id: 'project.frame-rate',
      off: text,
      on: EcSelect<double>(
        value: fps,
        height: 28,
        small: true,
        label: context.tr('editor.canvasPanel.frameRate', 'Frame Rate'),
        onChanged: onChanged,
        options: [
          for (final option in options)
            EcSelectOption(
              option.number('value')!,
              option.string('label') ?? '',
            ),
        ],
      ),
    );
  }
}

/// The composition's length, in frames or seconds by the unit's toggle.
class _DurationField extends StatefulWidget {
  const _DurationField({
    required this.frames,
    required this.fps,
    required this.onChanged,
    required this.toSeconds,
    required this.toFrames,
  });

  final int frames;
  final double fps;
  final ValueChanged<double> onChanged;
  final String toSeconds;
  final String toFrames;

  @override
  State<_DurationField> createState() => _DurationFieldState();
}

class _DurationFieldState extends State<_DurationField> {
  final _seconds = signal(false);

  @override
  Widget build(BuildContext context) => SignalBuilder(
    builder: (context) {
      final seconds = _seconds.value;
      return NumberInput(
        value: seconds ? widget.frames / widget.fps : widget.frames.toDouble(),
        min: seconds ? 1 / widget.fps : 1,
        step: seconds ? 0.1 : 1,
        unit: seconds ? 's' : 'fr',
        onUnitTap: () => _seconds.value = !seconds,
        unitTooltip: seconds ? widget.toFrames : widget.toSeconds,
        onChanged: (value) =>
            widget.onChanged(seconds ? value * widget.fps : value),
      );
    },
  );
}
