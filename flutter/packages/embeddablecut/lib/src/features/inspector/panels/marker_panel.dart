// SPDX-License-Identifier: MIT
//
// properties-sidebar/marker-panel: the selected marker (frame, time, label,
// color, delete) and the list of every marker.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../editor_scope.dart';
import '../../../widgets/kit.dart';
import '../../shell/timecode.dart';
import '../inspector_service.dart';
import '../sections/section_base.dart';
import '../widgets/color_picker.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/number_input.dart';

const _defaultMarkerColor = 'oklch(0.65 0.20 250)';
const _markerPresets = [
  'oklch(0.65 0.20 250)',
  'oklch(0.65 0.20 30)',
  'oklch(0.70 0.20 140)',
  'oklch(0.70 0.18 85)',
  'oklch(0.60 0.20 310)',
  'oklch(0.70 0.15 180)',
];

class MarkerPanel extends StatelessWidget {
  const MarkerPanel({super.key});

  @override
  Widget build(BuildContext context) {
    final inspector = context.services<InspectorService>();
    final engine = context.engine;
    return SignalBuilder(
      builder: (context) {
        final id = engine.selectedMarkerId.value;
        final marker = engine.markers.value
            .where((entry) => entry.id == id)
            .firstOrNull;
        final markers = inspector.model('markers').value?.objects('markers');
        final defaultName =
            markers
                ?.where((entry) => entry.string('id') == id)
                .firstOrNull
                ?.string('defaultName') ??
            '';
        String t(String key, String fallback) =>
            context.tr('editor.markerPanel.$key', fallback);
        void update(Json updates) =>
            inspector.run('marker.set', {'id': id, 'updates': updates});
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 16,
          children: [
            if (marker == null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 40),
                child: Column(
                  children: [
                    Icon(
                      LucideIcons.mapPin,
                      size: 32,
                      color: context.ec.colors.mutedForeground.withValues(
                        alpha: 0.5,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      t('notFound', 'Marker not found'),
                      style: inspectorLabel(context),
                    ),
                  ],
                ),
              )
            else
              PropertySection(
                title: t('title', 'Marker'),
                icon: LucideIcons.mapPin,
                children: [
                  PropertyRow(
                    label: t('frame', 'Frame'),
                    child: NumberInput(
                      value: marker.frame.toDouble(),
                      min: 0,
                      unit: 'fr',
                      onChanged: (frame) =>
                          update({'frame': frame.round().clamp(0, 1 << 31)}),
                    ),
                  ),
                  PropertyRow(
                    label: t('time', 'Time'),
                    child: Text(
                      formatTimecodeDotFrames(marker.frame, engine.fps.value),
                      style: EcType.mono.copyWith(
                        fontSize: 12,
                        color: context.ec.colors.mutedForeground,
                      ),
                    ),
                  ),
                  PropertyRow(
                    label: t('label', 'Label'),
                    child: _LabelField(
                      key: ValueKey(marker.id),
                      value: marker.label ?? '',
                      placeholder: defaultName,
                      onChanged: (label) =>
                          update({'label': label.isEmpty ? null : label}),
                    ),
                  ),
                  PropertyRow(
                    label: t('color', 'Color'),
                    child: InspectorColorPicker(
                      color: marker.color,
                      presets: _markerPresets,
                      defaultColor: _defaultMarkerColor,
                      onChanged: (color) => update({'color': color}),
                      onReset: () => update({'color': _defaultMarkerColor}),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: PanelButton(
                      expand: true,
                      variant: EcButtonVariant.destructive,
                      icon: LucideIcons.trash2,
                      label: t('deleteMarker', 'Delete Marker'),
                      onPressed: () =>
                          inspector.run('marker.remove', {'id': marker.id}),
                    ),
                  ),
                ],
              ),
            const EcSeparator(),
            const MarkerList(),
          ],
        );
      },
    );
  }
}

/// The marker's label: sent as typed, a beat after typing pauses.
class _LabelField extends StatefulWidget {
  const _LabelField({
    super.key,
    required this.value,
    required this.placeholder,
    required this.onChanged,
  });

  final String value;
  final String placeholder;
  final ValueChanged<String> onChanged;

  @override
  State<_LabelField> createState() => _LabelFieldState();
}

class _LabelFieldState extends State<_LabelField> {
  late final _controller = TextEditingController(text: widget.value);
  final _focus = FocusNode();
  Timer? _debounce;

  @override
  void didUpdateWidget(_LabelField old) {
    super.didUpdateWidget(old);
    if (!_focus.hasFocus && _controller.text != widget.value) {
      _controller.text = widget.value;
    }
  }

  @override
  void dispose() {
    if (_debounce?.isActive ?? false) widget.onChanged(_controller.text);
    _debounce?.cancel();
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final style = EcType.xs.copyWith(color: c.foreground);
    return Container(
      height: 28,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      alignment: Alignment.centerLeft,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(ec.radii.md),
        border: Border.all(color: c.input),
        boxShadow: EcTailwind.shadowSm,
      ),
      child: TextField(
        controller: _controller,
        focusNode: _focus,
        style: style,
        cursorColor: c.foreground,
        cursorWidth: 1,
        onChanged: (text) {
          _debounce?.cancel();
          _debounce = Timer(
            const Duration(milliseconds: 250),
            () => widget.onChanged(text),
          );
        },
        decoration: InputDecoration.collapsed(
          hintText: widget.placeholder,
          hintStyle: style.copyWith(color: c.mutedForeground),
        ),
      ),
    );
  }
}

/// Every marker by frame (`marker-list.svelte`): select one to jump to it.
class MarkerList extends StatelessWidget {
  const MarkerList({super.key, this.defaultOpen = true});

  final bool defaultOpen;

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'markers',
    builder: (context, inspector, model) {
      final engine = context.engine;
      final markers = model.objects('markers');
      String t(String key, String fallback) =>
          context.tr('editor.markerList.$key', fallback);
      return PropertySection(
        title: t('title', 'Markers'),
        icon: LucideIcons.mapPin,
        defaultOpen: defaultOpen,
        children: [
          if (markers.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
              child: Column(
                children: [
                  Text(
                    t('empty', 'No markers'),
                    style: inspectorLabel(context),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    t('emptyHint', 'Press M to add a marker at the playhead'),
                    textAlign: TextAlign.center,
                    style: EcType.micro.copyWith(
                      height: 1.25,
                      color: context.ec.colors.mutedForeground.withValues(
                        alpha: 0.7,
                      ),
                    ),
                  ),
                ],
              ),
            )
          else ...[
            SignalBuilder(
              builder: (context) => Column(
                spacing: 2,
                children: [
                  for (final marker in markers)
                    _MarkerRow(
                      marker: marker,
                      active:
                          marker.string('id') == engine.selectedMarkerId.value,
                      fps: engine.fps.value,
                      removeLabel: t('remove', 'Remove marker'),
                      onSelect: () => inspector.run('marker.select', {
                        'id': marker.string('id'),
                        'frame': marker.integer('frame'),
                      }),
                      onRemove: () => inspector.run('marker.remove', {
                        'id': marker.string('id'),
                      }),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 6, 8, 0),
              child: Align(
                alignment: Alignment.centerLeft,
                child: GestureDetector(
                  onTap: () => inspector.run('marker.clearAll'),
                  child: Text(
                    t('clearAll', 'Clear all'),
                    style: inspectorMicro(context),
                  ),
                ),
              ),
            ),
          ],
        ],
      );
    },
  );
}

class _MarkerRow extends StatelessWidget {
  const _MarkerRow({
    required this.marker,
    required this.active,
    required this.fps,
    required this.removeLabel,
    required this.onSelect,
    required this.onRemove,
  });

  final Json marker;
  final bool active;
  final double fps;
  final String removeLabel;
  final VoidCallback onSelect;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    final radius = BorderRadius.circular(ec.radii.md);
    return EcPressable(
      sink: false,
      selected: active,
      semanticLabel: marker.string('name'),
      borderRadius: radius,
      onPressed: onSelect,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value;
          return AnimatedContainer(
            duration: EcMotion.of(context, EcMotion.colors),
            height: touch ? 44 : 28,
            padding: const EdgeInsets.only(left: 8),
            decoration: BoxDecoration(
              color: active
                  ? c.secondary
                  : c.secondary.withValues(alpha: hovered ? 0.5 : 0),
              borderRadius: radius,
            ),
            child: Row(
              spacing: 8,
              children: [
                Container(
                  width: 10,
                  height: 10,
                  decoration: BoxDecoration(
                    color: swatchColor(marker.string('color') ?? ''),
                    shape: BoxShape.circle,
                    border: Border.all(color: ecBlack.withValues(alpha: 0.2)),
                  ),
                ),
                Expanded(
                  child: Text(
                    marker.string('name') ?? '',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: EcType.xs.copyWith(color: c.foreground),
                  ),
                ),
                Text(
                  formatTimecodeDotFrames(marker.integer('frame') ?? 0, fps),
                  style: ecText(
                    10,
                    mono: true,
                    features: EcType.tabular,
                    color: c.mutedForeground,
                  ),
                ),
                // Hover reveals it on the web; a finger can't hover.
                Opacity(
                  opacity: hovered || touch ? 1 : 0,
                  child: InspectorIconButton(
                    icon: LucideIcons.trash2,
                    label: removeLabel,
                    dimension: touch ? 36 : 24,
                    iconSize: 12,
                    onPressed: onRemove,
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
