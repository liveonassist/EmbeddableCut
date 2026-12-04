// SPDX-License-Identifier: MIT
//
// clip-panel/audio-section.svelte: gain (keyframable), fades, pitch, and the
// equalizer as the sidebar lays it out (`layoutMode="compact"`): the clip EQ
// switch, a preset, the response curve with a handle per band, and a row of
// cells per band. The curve is the page's own sampling of the filters.

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/keyframe_toggle.dart';
import '../widgets/number_input.dart';
import '../widgets/slider_input.dart';
import 'section_base.dart';

class AudioSection extends StatelessWidget {
  const AudioSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'audio',
    builder: (context, inspector, model) {
      final ids = idsOf(model);
      String t(String key, String fallback) =>
          context.tr('editor.audioSection.$key', fallback);
      final gain = inspector.numberEdit(
        'item.volume',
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
      ({ValueChanged<double> live, ValueChanged<double> commit}) pitch(
        String key,
      ) => inspector.numberEdit(
        'item.pitch',
        (value) => {'itemIds': ids, 'field': key, 'value': value},
      );
      Widget row(
        String label,
        String key,
        ({ValueChanged<double> live, ValueChanged<double> commit}) edit, {
        required double min,
        required double max,
        required double step,
        required String unit,
        required String resetLabel,
        required bool Function(double value) needsReset,
        Widget? keyframe,
      }) {
        final value = model.number(key);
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
                  step: step,
                  unit: unit,
                ),
              ),
              ?keyframe,
              ResetButton(
                label: resetLabel,
                onPressed: () {
                  if (value == null || needsReset(value)) edit.commit(0);
                },
              ),
            ],
          ),
        );
      }

      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PropertySection(
            title: t('audio', 'Audio'),
            icon: LucideIcons.volume2,
            children: [
              row(
                t('gain', 'Gain'),
                'volume',
                gain,
                min: -60,
                max: 12,
                step: 0.1,
                unit: 'dB',
                resetLabel: t('resetGain', 'Reset to 0 dB'),
                needsReset: (v) => v.abs() > 0.1,
                keyframe: KeyframeToggle(
                  itemIds: ids,
                  property: 'volume',
                  value: model.number('volume') ?? 0,
                ),
              ),
              row(
                t('fadeIn', 'Fade In'),
                'fadeIn',
                field('audioFadeIn'),
                min: 0,
                max: 5,
                step: 0.1,
                unit: 's',
                resetLabel: t('resetToZero', 'Reset to 0'),
                needsReset: (v) => v > 0.01,
              ),
              row(
                t('fadeOut', 'Fade Out'),
                'fadeOut',
                field('audioFadeOut'),
                min: 0,
                max: 5,
                step: 0.1,
                unit: 's',
                resetLabel: t('resetToZero', 'Reset to 0'),
                needsReset: (v) => v > 0.01,
              ),
            ],
          ),
          PropertySection(
            title: t('pitch', 'Pitch'),
            icon: LucideIcons.music,
            children: [
              row(
                t('semitones', 'Semi Tones'),
                'pitchSemitones',
                pitch('audioPitchSemitones'),
                min: -12,
                max: 12,
                step: 1,
                unit: 'st',
                resetLabel: t('resetSemitones', 'Reset semitone pitch'),
                needsReset: (v) => v != 0,
              ),
              row(
                t('cents', 'Cents'),
                'pitchCents',
                pitch('audioPitchCents'),
                min: -100,
                max: 100,
                step: 1,
                unit: 'ct',
                resetLabel: t('resetCents', 'Reset cent pitch'),
                needsReset: (v) => v != 0,
              ),
            ],
          ),
          PropertySection(
            title: t('equalizer', 'Equalizer'),
            children: [
              _Equalizer(
                inspector: inspector,
                ids: ids,
                eq: model.object('eq') ?? const {},
              ),
            ],
          ),
        ],
      );
    },
  );
}

class _Equalizer extends StatelessWidget {
  const _Equalizer({
    required this.inspector,
    required this.ids,
    required this.eq,
  });

  final InspectorService inspector;
  final List<String> ids;
  final Json eq;

  void _field(String field, Object value) => inspector.run('item.eq', {
    'itemIds': ids,
    'patch': {field: value},
  });

  void _live(String field, Object value) => inspector.live('item.eq', {
    'itemIds': ids,
    'patch': {field: value},
  });

  @override
  Widget build(BuildContext context) {
    final enabled = eq.boolean('enabled') ?? false;
    final disabled = eq.boolean('disabled') ?? true;
    final bands = eq.objects('bands');
    final presets =
        inspector.catalog.value?.objects('eqPresets') ?? const <Json>[];
    final anyGain = bands.any((band) => band.boolean('showsGain') ?? false);
    final anyQ = bands.any((band) => band.boolean('showsQ') ?? false);
    Widget cells(Widget Function(Json band) cell) => Row(
      spacing: 4,
      children: [for (final band in bands) Expanded(child: cell(band))],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 8, 8, 4),
          child: Row(
            spacing: 6,
            children: [
              EcSwitch(
                value: enabled,
                semanticLabel: 'Turn clip EQ ${enabled ? 'off' : 'on'}',
                onChanged: (value) => inspector.run('item.set', {
                  'itemIds': ids,
                  'updates': {'audioEqEnabled': value},
                }),
              ),
              Expanded(
                child: Opacity(
                  opacity: enabled ? 1 : 0.4,
                  child: EcSelect<String>(
                    value: eq.string('presetId'),
                    height: 28,
                    small: true,
                    placeholder: eq.string('presetPlaceholder'),
                    onChanged: enabled
                        ? (id) => inspector.run('item.eqPreset', {
                            'itemIds': ids,
                            'presetId': id,
                          })
                        : null,
                    options: [
                      for (final preset in presets)
                        EcSelectOption(
                          preset.string('id')!,
                          preset.string('label')!,
                        ),
                    ],
                  ),
                ),
              ),
              ResetButton(
                label: 'Reset EQ',
                onPressed: enabled
                    ? () => inspector.run('item.eqPreset', {
                        'itemIds': ids,
                        'presetId': 'flat',
                      })
                    : null,
              ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
          child: _EqCurve(
            curve: [
              for (final point in (eq['curve'] as List?) ?? const [])
                if (point is List && point.length == 2)
                  ((point[0] as num).toDouble(), (point[1] as num).toDouble()),
            ],
            bands: bands,
            disabled: disabled,
            onLive: (patch) =>
                inspector.live('item.eq', {'itemIds': ids, 'patch': patch}),
            onCommit: (patch) =>
                inspector.run('item.eq', {'itemIds': ids, 'patch': patch}),
          ),
        ),
        IgnorePointer(
          ignoring: disabled,
          child: Opacity(
            opacity: disabled ? 0.4 : 1,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
              child: Column(
                spacing: 4,
                children: [
                  cells(
                    (band) => _BandToggle(
                      label: band.string('label') ?? '',
                      on: band.boolean('enabled') ?? false,
                      onPressed: () => _field(
                        band.string('enabledField')!,
                        !(band.boolean('enabled') ?? false),
                      ),
                    ),
                  ),
                  cells(
                    (band) => _FilterTypeSelect(
                      band: band,
                      onChanged: (type) =>
                          _field(band.string('typeField')!, type),
                    ),
                  ),
                  cells(
                    (band) => NumberInput(
                      value: band.number('frequencyHz'),
                      onChanged: (v) =>
                          _field(band.string('frequencyField')!, v),
                      onLiveChange: (v) =>
                          _live(band.string('frequencyField')!, v),
                      unit: 'Hz',
                      min: band.number('minFrequencyHz'),
                      max: band.number('maxFrequencyHz'),
                      unitWidth: 0,
                    ),
                  ),
                  if (anyGain)
                    cells(
                      (band) => band.boolean('showsGain') ?? false
                          ? NumberInput(
                              value: band.number('gainDb'),
                              onChanged: (v) =>
                                  _field(band.string('gainField')!, v),
                              onLiveChange: (v) =>
                                  _live(band.string('gainField')!, v),
                              unit: 'dB',
                              min: -20,
                              max: 20,
                              step: 0.1,
                              unitWidth: 0,
                            )
                          : const SizedBox(),
                    ),
                  if (anyQ)
                    cells(
                      (band) => band.boolean('showsQ') ?? false
                          ? NumberInput(
                              value: band.number('q'),
                              onChanged: (v) =>
                                  _field(band.string('qField')!, v),
                              onLiveChange: (v) =>
                                  _live(band.string('qField')!, v),
                              unit: 'Q',
                              min: 0.3,
                              max: 10.3,
                              step: 0.05,
                              unitWidth: 0,
                            )
                          : const SizedBox(),
                    ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// A band's on/off (`h-7 rounded-[4px] text-[11px] font-semibold`).
class _BandToggle extends StatelessWidget {
  const _BandToggle({
    required this.label,
    required this.on,
    required this.onPressed,
  });

  final String label;
  final bool on;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return EcPressable(
      sink: false,
      toggled: on,
      semanticLabel: label,
      borderRadius: BorderRadius.circular(EcRadii.rounded),
      onPressed: onPressed,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) => AnimatedContainer(
          duration: EcMotion.of(context, EcMotion.colors),
          height: 28,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: on
                ? c.primary
                : c.secondary.withValues(
                    alpha: interaction.hovered.value ? 1 : 0.5,
                  ),
            border: Border.all(color: on ? c.primary : c.border),
            borderRadius: BorderRadius.circular(EcRadii.rounded),
          ),
          child: Text(
            label,
            style: ecText(
              11,
              weight: 600,
              color: on ? c.primaryForeground : c.mutedForeground,
            ),
          ),
        ),
      ),
    );
  }
}

/// The filter type's glyph, opening the band's types.
class _FilterTypeSelect extends StatelessWidget {
  const _FilterTypeSelect({required this.band, required this.onChanged});

  final Json band;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final options = band.objects('filterOptions');
    final current = band.string('type');
    final label =
        options
            .where((option) => option.string('value') == current)
            .firstOrNull
            ?.string('label') ??
        current ??
        '';
    return Builder(
      builder: (anchor) => EcTooltip(
        message: label,
        child: EcPressable(
          sink: false,
          semanticLabel: label,
          borderRadius: BorderRadius.circular(EcRadii.rounded),
          onPressed: () => showEcMenu(
            context: anchor,
            anchor: ecAnchorRect(anchor),
            align: EcAlign.start,
            entries: [
              for (final option in options)
                EcMenuCheckboxItem(
                  label: option.string('label') ?? '',
                  checked: option.string('value') == current,
                  onChanged: (_) => onChanged(
                    option.string('coerced') ?? option.string('value')!,
                  ),
                ),
            ],
          ),
          builder: (context, _) => Container(
            height: 24,
            decoration: BoxDecoration(
              color: c.background,
              border: Border.all(color: c.border),
              borderRadius: BorderRadius.circular(EcRadii.rounded),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              spacing: 2,
              children: [
                CustomPaint(
                  size: const Size(20, 12),
                  painter: EqGlyphPainter(
                    band.string('glyph') ?? '',
                    c.mutedForeground,
                  ),
                ),
                Icon(
                  LucideIcons.chevronDown,
                  size: 12,
                  color: c.mutedForeground.withValues(alpha: 0.6),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Draws an EQ filter glyph: absolute `M`, `L` and `C` commands in a
/// 20×12 box, as `filter-type-glyph.svelte` strokes them.
class EqGlyphPainter extends CustomPainter {
  const EqGlyphPainter(this.d, this.color);

  final String d;
  final Color color;

  static Path parse(String d, double scale) {
    final path = Path();
    final tokens = RegExp(r'[MLCZ]|-?[\d.]+').allMatches(d).map((m) => m[0]!);
    String? command;
    final numbers = <double>[];
    void flush() {
      final n = numbers.map((v) => v * scale).toList();
      switch (command) {
        case 'M' when n.length >= 2:
          path.moveTo(n[0], n[1]);
        case 'L' when n.length >= 2:
          path.lineTo(n[0], n[1]);
        case 'C' when n.length >= 6:
          path.cubicTo(n[0], n[1], n[2], n[3], n[4], n[5]);
        case 'Z':
          path.close();
      }
      numbers.clear();
    }

    for (final token in tokens) {
      if (RegExp('[MLCZ]').hasMatch(token)) {
        flush();
        command = token;
      } else {
        numbers.add(double.parse(token));
      }
    }
    flush();
    return path;
  }

  @override
  void paint(Canvas canvas, Size size) => canvas.drawPath(
    parse(d, size.width / 20),
    Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5
      ..strokeCap = StrokeCap.round,
  );

  @override
  bool shouldRepaint(EqGlyphPainter old) => old.d != d || old.color != color;
}

/// The response curve (`audio-eq-curve-editor.svelte`), `h-[220px]` on the
/// background, with a numbered handle per enabled band to drag.
class _EqCurve extends StatefulWidget {
  const _EqCurve({
    required this.curve,
    required this.bands,
    required this.disabled,
    required this.onLive,
    required this.onCommit,
  });

  final List<(double, double)> curve;
  final List<Json> bands;
  final bool disabled;
  final void Function(Json patch) onLive;
  final void Function(Json patch) onCommit;

  @override
  State<_EqCurve> createState() => _EqCurveState();
}

class _EqCurveState extends State<_EqCurve> {
  /// The band being dragged and where it is.
  final _drag = signal<(String, double, double?)?>(null);

  static const _width = 320.0;
  static const _height = 240.0;
  static const _padX = 2.0;
  static const _padTop = 2.0;
  static const _padBottom = 24.0;
  static const _minHz = 20.0;
  static const _maxHz = 19000.0;
  static const _baseline = -40.0;

  static double xOf(double hz) {
    final f = hz.clamp(_minHz, _maxHz);
    final t =
        (math.log(f) - math.log(_minHz)) /
        (math.log(_maxHz) - math.log(_minHz));
    return _padX + t * (_width - _padX * 2);
  }

  static double hzOf(double x) {
    final t = ((x - _padX) / (_width - _padX * 2)).clamp(0.0, 1.0);
    return _minHz * math.pow(_maxHz / _minHz, t);
  }

  static double yOfDisplay(double db) {
    final t = (0 - db.clamp(-80.0, 0.0)) / 80;
    return _padTop + t * (_height - _padTop - _padBottom);
  }

  static double yOfGain(double gain) =>
      yOfDisplay(_baseline + (gain.clamp(-20.0, 20.0) * 10).round() / 10);

  static double gainOf(double y) {
    final t = ((y - _padTop) / (_height - _padTop - _padBottom)).clamp(
      0.0,
      1.0,
    );
    final display = 0 - t * 80;
    return ((display - _baseline).clamp(-20.0, 20.0) * 10).round() / 10;
  }

  Json _patch(Json band, double hz, double? gain) => {
    band.string('frequencyField')!: hz.round().clamp(
      band.number('minFrequencyHz') ?? _minHz,
      band.number('maxFrequencyHz') ?? _maxHz,
    ),
    band.string('gainField')!: ?gain,
  };

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final ink = InspectorPalette.zinc300;
    return SizedBox(
      height: 220,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final sx = constraints.maxWidth / _width;
          final sy = constraints.maxHeight / _height;
          return Opacity(
            opacity: widget.disabled ? 0.6 : 1,
            child: ColoredBox(
              color: c.background,
              child: SignalBuilder(
                builder: (context) {
                  final drag = _drag.value;
                  return Stack(
                    clipBehavior: Clip.none,
                    children: [
                      Positioned.fill(
                        child: CustomPaint(
                          painter: _CurvePainter(widget.curve, ink, sx, sy),
                        ),
                      ),
                      for (final level in const [
                        0,
                        -10,
                        -20,
                        -30,
                        -40,
                        -50,
                        -60,
                        -70,
                        -80,
                      ])
                        Positioned(
                          left: 6,
                          top: yOfDisplay(level.toDouble()) * sy - 5,
                          child: Text(
                            level > 0 ? '+$level' : '$level',
                            style: ecText(
                              10,
                              height: 1,
                              color: ink.withValues(alpha: 0.4),
                            ),
                          ),
                        ),
                      for (final hz in const [
                        31,
                        62,
                        125,
                        250,
                        500,
                        1000,
                        2000,
                        4000,
                        8000,
                        16000,
                      ])
                        Positioned(
                          left: xOf(hz.toDouble()) * sx - 12,
                          width: 24,
                          bottom: 3,
                          child: Text(
                            hz >= 1000 ? '${hz ~/ 1000}k' : '$hz',
                            textAlign: TextAlign.center,
                            style: ecText(
                              10,
                              height: 1,
                              color: ink.withValues(alpha: 0.45),
                            ),
                          ),
                        ),
                      for (final (index, band) in widget.bands.indexed)
                        if ((band.boolean('enabled') ?? false) &&
                            band.number('frequencyHz') != null)
                          _handle(context, index, band, drag, sx, sy),
                      if (widget.disabled)
                        Positioned(
                          left: 0,
                          right: 0,
                          top: 8,
                          child: Text(
                            'Mixed EQ values',
                            textAlign: TextAlign.center,
                            style: inspectorMicro(context),
                          ),
                        ),
                    ],
                  );
                },
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _handle(
    BuildContext context,
    int index,
    Json band,
    (String, double, double?)? drag,
    double sx,
    double sy,
  ) {
    final c = context.ec.colors;
    final key = band.string('key') ?? '$index';
    final gainHandle =
        (band.boolean('showsGain') ?? false) && band.string('type') != 'notch';
    final active = drag?.$1 == key;
    final hz = active ? drag!.$2 : band.number('frequencyHz')!;
    final gain = active ? drag!.$3 : band.number('gainDb');
    final x = xOf(hz) * sx;
    final y = (gainHandle ? yOfGain(gain ?? 0) : yOfDisplay(_baseline)) * sy;
    final touch = context.density.isTouch;
    final size = active ? 20.0 : 18.0;
    final hit = touch ? 44.0 : size;
    void move(Offset global, BuildContext box) {
      final render = context.findRenderObject() as RenderBox?;
      if (render == null) return;
      final local = render.globalToLocal(global);
      final nextHz = hzOf(local.dx / sx);
      final nextGain = gainHandle ? gainOf(local.dy / sy) : null;
      _drag.value = (key, nextHz, nextGain);
      widget.onLive(_patch(band, nextHz, nextGain));
    }

    return Positioned(
      left: x - hit / 2,
      top: y - hit / 2,
      width: hit,
      height: hit,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onPanStart: widget.disabled
            ? null
            : (d) => move(d.globalPosition, context),
        onPanUpdate: widget.disabled
            ? null
            : (d) => move(d.globalPosition, context),
        onPanEnd: widget.disabled
            ? null
            : (_) {
                final last = _drag.value;
                _drag.value = null;
                if (last != null) {
                  widget.onCommit(_patch(band, last.$2, last.$3));
                }
              },
        onDoubleTap: widget.disabled
            ? null
            : () => widget.onCommit((band.object('resetPatch') ?? const {})),
        child: Center(
          child: AnimatedContainer(
            duration: EcMotion.of(context, EcMotion.colors),
            width: size,
            height: size,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: active ? c.foreground : c.primary,
              shape: BoxShape.circle,
              border: Border.all(color: c.background),
              boxShadow: EcTailwind.shadowSm,
            ),
            child: Text(
              '${index + 1}',
              style: ecText(
                8,
                weight: 600,
                mono: true,
                height: 1,
                color: active ? c.background : c.primaryForeground,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _CurvePainter extends CustomPainter {
  const _CurvePainter(this.curve, this.ink, this.sx, this.sy);

  final List<(double, double)> curve;
  final Color ink;
  final double sx;
  final double sy;

  @override
  void paint(Canvas canvas, Size size) {
    void dashed(Offset a, Offset b, Paint paint) {
      final length = (b - a).distance;
      final direction = (b - a) / length;
      for (var d = 0.0; d < length; d += 5) {
        canvas.drawLine(
          a + direction * d,
          a + direction * math.min(d + 2, length),
          paint,
        );
      }
    }

    for (final level in const [0, -10, -20, -30, -40, -50, -60, -70, -80]) {
      final y = _EqCurveState.yOfDisplay(level.toDouble()) * sy;
      final baseline = level == _EqCurveState._baseline;
      final paint = Paint()
        ..color = ink.withValues(alpha: baseline ? 0.28 : 0.1)
        ..strokeWidth = 1;
      final a = Offset(_EqCurveState._padX * sx, y);
      final b = Offset((_EqCurveState._width - _EqCurveState._padX) * sx, y);
      baseline ? canvas.drawLine(a, b, paint) : dashed(a, b, paint);
    }
    for (final hz in const [
      31,
      62,
      125,
      250,
      500,
      1000,
      2000,
      4000,
      8000,
      16000,
    ]) {
      final x = _EqCurveState.xOf(hz.toDouble()) * sx;
      dashed(
        Offset(x, _EqCurveState._padTop * sy),
        Offset(x, (_EqCurveState._height - _EqCurveState._padBottom) * sy),
        Paint()
          ..color = ink.withValues(alpha: 0.08)
          ..strokeWidth = 1,
      );
    }
    if (curve.length < 2) return;
    final path = Path();
    for (final (index, (hz, gain)) in curve.indexed) {
      final point = Offset(
        _EqCurveState.xOf(hz) * sx,
        _EqCurveState.yOfGain(gain) * sy,
      );
      index == 0
          ? path.moveTo(point.dx, point.dy)
          : path.lineTo(point.dx, point.dy);
    }
    canvas.drawPath(
      path,
      Paint()
        ..color = ink.withValues(alpha: 0.9)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2 * sx,
    );
  }

  @override
  bool shouldRepaint(_CurvePainter old) =>
      old.curve != curve || old.ink != ink || old.sx != sx || old.sy != sy;
}
