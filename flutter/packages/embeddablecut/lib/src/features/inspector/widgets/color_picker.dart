// SPDX-License-Identifier: MIT
//
// ui/src/shared/ui/property-controls/color-picker.svelte, with its hex field
// and react-colorful's HexColorPicker (ported to Svelte on the web, from
// react-colorful 5.6.1, MIT, Copyright (c) 2020 Vlad Shilov): a swatch that
// opens a saturation square, hue and alpha bars, and an editable hex value.
// The picker previews while it drags and commits as it closes.
//
// The web's eyedropper samples the editor's own pixels; the preview here is
// another process's web view, which Flutter can't read, so it isn't offered.

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import 'inspector_widgets.dart';

/// Hue, saturation and value (0–100) with alpha (0–1): react-colorful's
/// HSVA, which survives a trip through black or grey without losing its hue.
@immutable
class Hsva {
  const Hsva(this.h, this.s, this.v, this.a);

  final double h;
  final double s;
  final double v;
  final double a;

  Hsva copyWith({double? h, double? s, double? v, double? a}) =>
      Hsva(h ?? this.h, s ?? this.s, v ?? this.v, a ?? this.a);

  static Hsva fromHex(String hex) {
    final color = parseHex(hex) ?? const Color(0xFF000000);
    final r = color.r, g = color.g, b = color.b;
    final max = math.max(r, math.max(g, b));
    final delta = max - math.min(r, math.min(g, b));
    final hh = delta == 0
        ? 0.0
        : max == r
        ? (g - b) / delta
        : max == g
        ? 2 + (b - r) / delta
        : 4 + (r - g) / delta;
    return Hsva(
      60 * (hh < 0 ? hh + 6 : hh),
      max == 0 ? 0 : delta / max * 100,
      max * 100,
      color.a,
    );
  }

  Color toColor() {
    final hh = h / 360 * 6;
    final ss = s / 100;
    final vv = v / 100;
    final i = hh.floor();
    final f = hh - i;
    final p = vv * (1 - ss);
    final q = vv * (1 - f * ss);
    final t = vv * (1 - (1 - f) * ss);
    final m = i % 6;
    final (r, g, b) = switch (m) {
      0 => (vv, t, p),
      1 => (q, vv, p),
      2 => (p, vv, t),
      3 => (p, q, vv),
      4 => (t, p, vv),
      _ => (vv, p, q),
    };
    return Color.from(alpha: a, red: r, green: g, blue: b);
  }

  /// `#rrggbb`, or `#rrggbbaa` when [alpha] and the color isn't opaque.
  String toHex({bool alpha = false}) {
    final color = toColor();
    String hex(double channel) =>
        (channel * 255).round().toRadixString(16).padLeft(2, '0');
    final rgb = '#${hex(color.r)}${hex(color.g)}${hex(color.b)}';
    return alpha && a < 1 ? '$rgb${hex(a)}' : rgb;
  }

  @override
  bool operator ==(Object other) =>
      other is Hsva &&
      other.h == h &&
      other.s == s &&
      other.v == v &&
      other.a == a;

  @override
  int get hashCode => Object.hash(h, s, v, a);
}

/// `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.
Color? parseHex(String value) {
  final text = value.trim();
  if (!text.startsWith('#')) return null;
  var digits = text.substring(1);
  if (digits.length == 3 || digits.length == 4) {
    digits = digits.split('').map((c) => '$c$c').join();
  }
  if (digits.length != 6 && digits.length != 8) return null;
  final rgb = int.tryParse(digits.substring(0, 6), radix: 16);
  final alpha = digits.length == 8
      ? int.tryParse(digits.substring(6), radix: 16)
      : 255;
  if (rgb == null || alpha == null) return null;
  return Color((alpha << 24) | rgb);
}

/// Any CSS color the engine stores, for a swatch.
Color swatchColor(String value) =>
    tryParseCssColor(value) ?? parseHex(value) ?? const Color(0x00000000);

/// The color control: swatch, `#` hex field and an optional reset.
class InspectorColorPicker extends StatefulWidget {
  const InspectorColorPicker({
    super.key,
    required this.color,
    required this.onChanged,
    this.onLiveChange,
    this.onReset,
    this.defaultColor,
    this.enabled = true,
    this.presets = const [],
    this.allowAlpha = false,
    this.showHex = true,
  });

  final String color;

  /// The committed color: the picker closing, a preset, the hex field.
  final ValueChanged<String> onChanged;
  final ValueChanged<String>? onLiveChange;
  final VoidCallback? onReset;
  final String? defaultColor;
  final bool enabled;
  final List<String> presets;
  final bool allowAlpha;

  /// The canvas panel's swatch shows its value as plain text instead.
  final bool showHex;

  @override
  State<InspectorColorPicker> createState() => _InspectorColorPickerState();
}

class _InspectorColorPickerState extends State<InspectorColorPicker> {
  late final _local = signal(widget.color);
  var _open = false;

  @override
  void didUpdateWidget(InspectorColorPicker old) {
    super.didUpdateWidget(old);
    if (!_open && old.color != widget.color) _local.value = widget.color;
  }

  void _live(String color) {
    _local.value = color;
    widget.onLiveChange?.call(color);
  }

  void _commit(String color) {
    _local.value = color;
    widget.onChanged(color);
  }

  Future<void> _openPicker(BuildContext anchor) async {
    _open = true;
    await showEcPopover<void>(
      anchor: anchor,
      align: EcAlign.start,
      padding: const EdgeInsets.all(8),
      builder: (context) => _PickerContent(
        initial: _local.value,
        presets: widget.presets,
        allowAlpha: widget.allowAlpha,
        onLive: _live,
        onPreset: (preset) {
          _commit(preset);
          Navigator.of(context).maybePop();
        },
        onHexCommit: _commit,
      ),
    );
    _open = false;
    if (mounted && _local.value != widget.color) widget.onChanged(_local.value);
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return EcDisabled(
      disabled: !widget.enabled,
      child: SignalBuilder(
        builder: (context) {
          final color = _local.value;
          return Row(
            spacing: 4,
            children: [
              Builder(
                builder: (anchor) => EcPressable(
                  sink: false,
                  semanticLabel: 'Open color picker',
                  borderRadius: BorderRadius.circular(EcRadii.rounded),
                  onPressed: () => _openPicker(anchor),
                  builder: (context, _) => _Swatch(color: color, size: 24),
                ),
              ),
              if (widget.showHex)
                Expanded(
                  child: _HexField(
                    color: color,
                    allowAlpha: widget.allowAlpha,
                    onLive: _live,
                    onCommit: _commit,
                  ),
                )
              else
                Expanded(
                  child: Text(
                    color.toUpperCase(),
                    style: ecText(10 + 2, mono: true, color: c.mutedForeground),
                  ),
                ),
              if (widget.onReset != null &&
                  widget.defaultColor != null &&
                  widget.color != widget.defaultColor)
                ResetButton(label: 'Reset', onPressed: widget.onReset),
            ],
          );
        },
      ),
    );
  }
}

/// `w-6 h-6 rounded border border-border`, over a checkerboard where the
/// color lets it through.
class _Swatch extends StatelessWidget {
  const _Swatch({required this.color, required this.size});

  final String color;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    clipBehavior: Clip.antiAlias,
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(EcRadii.rounded),
      border: Border.all(color: context.ec.colors.border),
    ),
    child: CustomPaint(painter: _CheckerPainter(swatchColor(color))),
  );
}

class _CheckerPainter extends CustomPainter {
  const _CheckerPainter(this.color, {this.cell = 4});

  final Color color;
  final double cell;

  // react-colorful's transparency checkerboard: white with 5% black squares.
  static const _paper = Color(0xFFFFFFFF);
  static const _ink = Color(0x0D000000);

  @override
  void paint(Canvas canvas, Size size) {
    if (color.a < 1) {
      canvas.drawRect(Offset.zero & size, Paint()..color = _paper);
      final ink = Paint()..color = _ink;
      for (var y = 0.0; y < size.height; y += cell) {
        for (var x = 0.0; x < size.width; x += cell) {
          if (((x / cell).floor() + (y / cell).floor()).isOdd) {
            canvas.drawRect(Rect.fromLTWH(x, y, cell, cell), ink);
          }
        }
      }
    }
    canvas.drawRect(Offset.zero & size, Paint()..color = color);
  }

  @override
  bool shouldRepaint(_CheckerPainter old) => old.color != color;
}

/// The hex field (`hex-input.svelte`): a draft of its own, live on every
/// complete value, committed on Enter or blur, reverted on Escape.
class _HexField extends StatefulWidget {
  const _HexField({
    required this.color,
    required this.allowAlpha,
    required this.onLive,
    required this.onCommit,
    this.boxed = false,
  });

  final String color;
  final bool allowAlpha;
  final ValueChanged<String> onLive;
  final ValueChanged<String> onCommit;

  /// The popover's bordered field rather than the inline one.
  final bool boxed;

  @override
  State<_HexField> createState() => _HexFieldState();
}

class _HexFieldState extends State<_HexField> {
  late final _controller = TextEditingController(text: _draftOf(widget.color));
  final _focus = FocusNode();
  final _focused = signal(false);
  final _hovered = signal(false);
  var _skipBlur = false;

  int get _max => widget.allowAlpha ? 8 : 6;

  String _draftOf(String color) => color.startsWith('#')
      ? color
            .substring(1)
            .replaceAll(RegExp('[^0-9a-fA-F]'), '')
            .substring(
              0,
              math.min(
                _max,
                color
                    .substring(1)
                    .replaceAll(RegExp('[^0-9a-fA-F]'), '')
                    .length,
              ),
            )
      : '';

  bool _complete(String draft) =>
      draft.length == 3 ||
      draft.length == 6 ||
      (widget.allowAlpha && (draft.length == 4 || draft.length == 8));

  @override
  void initState() {
    super.initState();
    _focus.addListener(() {
      _focused.value = _focus.hasFocus;
      if (_focus.hasFocus) return;
      if (_skipBlur) {
        _skipBlur = false;
        return;
      }
      _commit();
    });
  }

  @override
  void didUpdateWidget(_HexField old) {
    super.didUpdateWidget(old);
    if (!_focus.hasFocus) _controller.text = _draftOf(widget.color);
  }

  @override
  void dispose() {
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _commit() {
    final draft = _controller.text;
    if (_complete(draft)) {
      widget.onCommit('#$draft');
    } else {
      _controller.text = _draftOf(widget.color);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final style = ecText(12, mono: true, height: 16 / 12, color: c.foreground);
    final field = Row(
      spacing: 2,
      children: [
        Text('#', style: style.copyWith(color: c.mutedForeground)),
        Expanded(
          child: CallbackShortcuts(
            bindings: {
              const SingleActivator(LogicalKeyboardKey.escape): () {
                _controller.text = _draftOf(widget.color);
                _skipBlur = true;
                _focus.unfocus();
              },
            },
            child: TextField(
              controller: _controller,
              focusNode: _focus,
              style: style,
              cursorColor: c.foreground,
              cursorWidth: 1,
              textCapitalization: TextCapitalization.characters,
              autocorrect: false,
              enableSuggestions: false,
              inputFormatters: [
                FilteringTextInputFormatter.allow(RegExp('[0-9a-fA-F]')),
                LengthLimitingTextInputFormatter(_max),
                _UpperCase(),
              ],
              onChanged: (draft) {
                if (_complete(draft)) widget.onLive('#$draft');
              },
              onSubmitted: (_) {
                _commit();
                _skipBlur = true;
                _focus.unfocus();
              },
              decoration: const InputDecoration.collapsed(hintText: null),
            ),
          ),
        ),
      ],
    );
    return MouseRegion(
      onEnter: (_) => _hovered.value = true,
      onExit: (_) => _hovered.value = false,
      child: SignalBuilder(
        builder: (context) {
          final focused = _focused.value;
          if (widget.boxed) {
            return Container(
              height: 26,
              padding: const EdgeInsets.symmetric(horizontal: 8),
              decoration: BoxDecoration(
                color: c.input,
                border: Border.all(color: c.border),
                borderRadius: BorderRadius.circular(EcRadii.rounded),
                boxShadow: focused
                    ? [BoxShadow(color: c.ring, spreadRadius: 1)]
                    : null,
              ),
              child: field,
            );
          }
          return Container(
            height: 24,
            padding: const EdgeInsets.symmetric(horizontal: 4),
            decoration: BoxDecoration(
              color: focused
                  ? c.muted.withValues(alpha: 0.6)
                  : _hovered.value
                  ? c.muted.withValues(alpha: 0.4)
                  : c.muted.withValues(alpha: 0),
              borderRadius: BorderRadius.circular(EcRadii.rounded),
              boxShadow: focused
                  ? [BoxShadow(color: c.ring, spreadRadius: 1)]
                  : null,
            ),
            child: field,
          );
        },
      ),
    );
  }
}

class _UpperCase extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) => newValue.copyWith(text: newValue.text.toUpperCase());
}

/// The open picker: presets, the HSVA surfaces and the hex field.
class _PickerContent extends StatefulWidget {
  const _PickerContent({
    required this.initial,
    required this.presets,
    required this.allowAlpha,
    required this.onLive,
    required this.onPreset,
    required this.onHexCommit,
  });

  final String initial;
  final List<String> presets;
  final bool allowAlpha;
  final ValueChanged<String> onLive;
  final ValueChanged<String> onPreset;
  final ValueChanged<String> onHexCommit;

  @override
  State<_PickerContent> createState() => _PickerContentState();
}

class _PickerContentState extends State<_PickerContent> {
  late final _hsva = signal(Hsva.fromHex(widget.initial));
  late final _hex = signal(widget.initial);

  void _update(Hsva next) {
    _hsva.value = next;
    final hex = next.toHex(alpha: widget.allowAlpha);
    if (hex == _hex.value) return;
    _hex.value = hex;
    widget.onLive(hex);
  }

  @override
  Widget build(BuildContext context) {
    final sheet = context.prefersSheets;
    final width = sheet ? double.infinity : 200.0;
    return SignalBuilder(
      builder: (context) {
        final hsva = _hsva.value;
        return SizedBox(
          width: sheet ? null : width,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (widget.presets.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Wrap(
                    spacing: 4,
                    runSpacing: 4,
                    children: [
                      for (final preset in widget.presets)
                        EcTooltip(
                          message: preset,
                          child: EcPressable(
                            semanticLabel: preset,
                            borderRadius: BorderRadius.circular(
                              EcRadii.rounded,
                            ),
                            onPressed: () => widget.onPreset(preset),
                            builder: (context, _) =>
                                _Swatch(color: preset, size: sheet ? 32 : 24),
                          ),
                        ),
                    ],
                  ),
                ),
              HsvaPicker(
                value: hsva,
                alpha: widget.allowAlpha,
                onChanged: _update,
                height: sheet ? 260 : 200,
              ),
              const SizedBox(height: 8),
              _HexField(
                boxed: true,
                color: _hex.value,
                allowAlpha: widget.allowAlpha,
                onLive: (hex) {
                  _hsva.value = Hsva.fromHex(hex);
                  _hex.value = hex;
                  widget.onLive(hex);
                },
                onCommit: (hex) {
                  _hsva.value = Hsva.fromHex(hex);
                  _hex.value = hex;
                  widget.onHexCommit(hex);
                },
              ),
            ],
          ),
        );
      },
    );
  }
}

/// react-colorful's surfaces: a saturation square (with its 12px black
/// foot), a hue bar and, with [alpha], an alpha bar; 28px white pointers.
class HsvaPicker extends StatelessWidget {
  const HsvaPicker({
    super.key,
    required this.value,
    required this.onChanged,
    this.alpha = false,
    this.height = 200,
  });

  final Hsva value;
  final ValueChanged<Hsva> onChanged;
  final bool alpha;

  /// `.react-colorful { height: 200px }`
  final double height;

  // The picker's own drawing, as react-colorful's stylesheet sets it: the
  // spectrum is content, not chrome, so it doesn't follow the theme.
  static const _white = Color(0xFFFFFFFF);
  static const _black = Color(0xFF000000);
  static const _hues = [
    Color(0xFFFF0000),
    Color(0xFFFFFF00),
    Color(0xFF00FF00),
    Color(0xFF00FFFF),
    Color(0xFF0000FF),
    Color(0xFFFF00FF),
    Color(0xFFFF0000),
  ];

  @override
  Widget build(BuildContext context) {
    const bar = 24.0;
    final hue = Hsva(value.h, 100, 100, 1).toColor();
    final saturationHeight = height - bar - (alpha ? bar : 0);
    return SizedBox(
      height: height,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            height: saturationHeight,
            child: _Interactive(
              onMove: (dx, dy) =>
                  onChanged(value.copyWith(s: dx * 100, v: 100 - dy * 100)),
              pointer: Offset(value.s / 100, 1 - value.v / 100),
              bottomInset: 12,
              pointerColor: value.copyWith(a: 1).toColor(),
              background: ClipRRect(
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(8),
                ),
                child: Column(
                  children: [
                    Expanded(
                      child: DecoratedBox(
                        decoration: BoxDecoration(color: hue),
                        child: const DecoratedBox(
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              colors: [_white, Color(0x00FFFFFF)],
                            ),
                          ),
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.bottomCenter,
                                end: Alignment.topCenter,
                                colors: [_black, Color(0x00000000)],
                              ),
                            ),
                            child: SizedBox.expand(),
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(
                      height: 12,
                      child: ColoredBox(color: _black),
                    ),
                  ],
                ),
              ),
            ),
          ),
          SizedBox(
            height: bar,
            child: _Interactive(
              onMove: (dx, _) => onChanged(value.copyWith(h: dx * 360)),
              pointer: Offset(value.h / 360, 0.5),
              pointerColor: hue,
              background: ClipRRect(
                borderRadius: alpha
                    ? BorderRadius.zero
                    : const BorderRadius.vertical(bottom: Radius.circular(8)),
                child: const DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      colors: _hues,
                      stops: [0, 0.17, 0.33, 0.5, 0.67, 0.83, 1],
                    ),
                  ),
                  child: SizedBox.expand(),
                ),
              ),
            ),
          ),
          if (alpha)
            SizedBox(
              height: bar,
              child: _Interactive(
                onMove: (dx, _) => onChanged(value.copyWith(a: dx)),
                pointer: Offset(value.a, 0.5),
                pointerColor: value.toColor(),
                checker: true,
                background: ClipRRect(
                  borderRadius: const BorderRadius.vertical(
                    bottom: Radius.circular(8),
                  ),
                  child: CustomPaint(
                    painter: _CheckerPainter(const Color(0x00000000), cell: 8),
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          colors: [
                            value.copyWith(a: 0).toColor(),
                            value.copyWith(a: 1).toColor(),
                          ],
                        ),
                      ),
                      child: const SizedBox.expand(),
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

/// One react-colorful surface: drag or click anywhere to move its pointer.
class _Interactive extends StatelessWidget {
  const _Interactive({
    required this.onMove,
    required this.pointer,
    required this.pointerColor,
    required this.background,
    this.bottomInset = 0,
    this.checker = false,
  });

  final void Function(double dx, double dy) onMove;

  /// Where the pointer sits, 0–1 each way.
  final Offset pointer;
  final Color pointerColor;
  final Widget background;

  /// The saturation's black foot, which the pointer doesn't enter.
  final double bottomInset;
  final bool checker;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final width = constraints.maxWidth;
      final height = constraints.maxHeight - bottomInset;
      void at(Offset local) => onMove(
        (local.dx / width).clamp(0.0, 1.0),
        (local.dy / height).clamp(0.0, 1.0),
      );
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (d) => at(d.localPosition),
        onPanStart: (d) => at(d.localPosition),
        onPanUpdate: (d) => at(d.localPosition),
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            Positioned.fill(child: background),
            Positioned(
              left: pointer.dx * width - 14,
              top: pointer.dy * height - 14,
              child: IgnorePointer(
                child: Container(
                  width: 28,
                  height: 28,
                  clipBehavior: Clip.antiAlias,
                  decoration: const BoxDecoration(
                    color: HsvaPicker._white,
                    shape: BoxShape.circle,
                    boxShadow: [
                      BoxShadow(
                        color: Color(0x33000000),
                        offset: Offset(0, 2),
                        blurRadius: 4,
                      ),
                    ],
                  ),
                  padding: const EdgeInsets.all(2),
                  child: ClipOval(
                    child: CustomPaint(
                      painter: checker ? _CheckerPainter(pointerColor) : null,
                      child: checker ? null : ColoredBox(color: pointerColor),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      );
    },
  );
}
