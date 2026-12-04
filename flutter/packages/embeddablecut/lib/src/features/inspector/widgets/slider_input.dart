// SPDX-License-Identifier: MIT
//
// ui/src/shared/ui/property-controls/slider-input.svelte: the inspector's
// DialKit-style slider. Label and value sit inside an `h-7 bg-secondary`
// track; a click snaps (to the step when there are ten or fewer, else to a
// decile within 1/32) with a spring, a drag scrubs with a rubber band past
// the ends, and the value (or a double-click) opens a field to type into.
//
// On touch the track takes a horizontal drag, so the panel still scrolls
// vertically under a finger, and a tap snaps as a click does.

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';

class SliderInput extends StatefulWidget {
  const SliderInput({
    super.key,
    required this.value,
    required this.onChanged,
    required this.min,
    required this.max,
    this.onLiveChange,
    this.step = 1,
    this.label,
    this.unit,
    this.format,
    this.formatInput,
    this.parseInput,
    this.enabled = true,
  });

  /// Null is "Mixed".
  final double? value;

  /// The committed value, on release.
  final ValueChanged<double> onChanged;

  /// Each value while dragging; the service coalesces them to a frame.
  final ValueChanged<double>? onLiveChange;
  final double min;
  final double max;
  final double step;
  final String? label;
  final String? unit;
  final String Function(double value)? format;
  final String Function(double value)? formatInput;
  final double? Function(String text)? parseInput;
  final bool enabled;

  static const _clickThreshold = 3.0;
  static const _snapTolerance = 1 / 32;
  static const _maxStretch = 6.0;
  static const _deadZone = 24.0;
  static const _maxCursorRange = 160.0;

  @override
  State<SliderInput> createState() => _SliderInputState();
}

/// Decimals in [step] as JavaScript prints it (`0.05` has two, `1` none).
int decimalsForStep(double step) {
  if (step == step.roundToDouble()) return 0;
  var text = step.toString();
  if (text.contains('e')) text = step.toStringAsFixed(10);
  text = text.replaceFirst(RegExp(r'0+$'), '');
  final dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

double roundToStep(double value, double step) {
  final raw = (value / step).round() * step;
  return double.parse(raw.toStringAsFixed(decimalsForStep(step)));
}

class _SliderInputState extends State<SliderInput>
    with TickerProviderStateMixin {
  final _hovered = signal(false);
  final _interacting = signal(false);
  final _dragging = signal(false);
  final _editing = signal(false);

  /// The fill, 0–100, as the drag or spring draws it.
  late final _fill = signal(_percentOf(_numeric));
  final _stretch = signal(0.0);

  /// What the user set, shown until the value from the engine catches up.
  final _local = signal<double?>(null);

  late final AnimationController _spring = AnimationController.unbounded(
    vsync: this,
  );
  late final AnimationController _band = AnimationController.unbounded(
    vsync: this,
  );
  final _text = TextEditingController();
  final _focus = FocusNode();
  final _sinceLive = Stopwatch();

  Offset? _down;
  var _isClick = true;
  double _width = 1;
  double? _dragValue;
  var _cancelEdit = false;

  /// The value text took this press: it opens the field, not a snap.
  var _valuePressed = false;

  bool get _mixed => widget.value == null;
  double get _numeric => widget.value ?? (widget.min + widget.max) / 2;
  double get _span =>
      widget.max - widget.min == 0 ? 1 : widget.max - widget.min;

  double _percentOf(double value) => (value - widget.min) / _span * 100;

  @override
  void initState() {
    super.initState();
    _spring.addListener(() => _fill.value = _spring.value);
    _band.addListener(() => _stretch.value = _band.value);
    _focus.addListener(() {
      if (!_focus.hasFocus && _editing.value) _commitText();
    });
  }

  @override
  void didUpdateWidget(SliderInput old) {
    super.didUpdateWidget(old);
    final changed = old.value != widget.value;
    batch(() {
      if (!_interacting.value && !_spring.isAnimating) {
        _fill.value = _percentOf(_numeric);
      }
      // The engine's value took over: it matches, or something else set it.
      final local = _local.value;
      if (local != null &&
          !_interacting.value &&
          !_editing.value &&
          (widget.value == local || changed)) {
        _local.value = null;
      }
    });
  }

  @override
  void dispose() {
    _spring.dispose();
    _band.dispose();
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  String _formatDisplay(double value) {
    if (widget.format != null) return widget.format!(value);
    final formatted = value.toStringAsFixed(decimalsForStep(widget.step));
    return widget.unit == null ? formatted : '$formatted${widget.unit}';
  }

  double _valueAt(double x) {
    final percent = (x / _width).clamp(0.0, 1.0);
    return (widget.min + percent * _span).clamp(widget.min, widget.max);
  }

  double _snapToDecile(double raw) {
    final normalized = (raw - widget.min) / _span;
    final nearest = (normalized * 10).round() / 10;
    if ((normalized - nearest).abs() <= SliderInput._snapTolerance) {
      return widget.min + nearest * _span;
    }
    return raw;
  }

  double _rubber(double x) {
    double past;
    double sign;
    if (x < 0) {
      past = -x;
      sign = -1;
    } else if (x > _width) {
      past = x - _width;
      sign = 1;
    } else {
      return 0;
    }
    final overflow = math.max(0.0, past - SliderInput._deadZone);
    return sign *
        SliderInput._maxStretch *
        math.sqrt(math.min(overflow / SliderInput._maxCursorRange, 1.0));
  }

  void _emitLive(double value) {
    final live = widget.onLiveChange ?? widget.onChanged;
    if (_sinceLive.isRunning &&
        _sinceLive.elapsedMilliseconds <
            EcNumberField.liveInterval.inMilliseconds) {
      return;
    }
    _sinceLive
      ..reset()
      ..start();
    live(value);
  }

  void _pressValue() {
    _valuePressed = true;
    // The track hears the same press in this dispatch, or never.
    WidgetsBinding.instance.addPostFrameCallback((_) => _valuePressed = false);
  }

  void _start(Offset local) {
    if (_valuePressed) {
      _valuePressed = false;
      return;
    }
    if (!widget.enabled || _editing.value) return;
    _down = local;
    _isClick = true;
    _dragValue = null;
    _spring.stop();
    _sinceLive
      ..stop()
      ..reset();
    _interacting.value = true;
  }

  void _move(Offset local, {bool force = false}) {
    final down = _down;
    if (down == null) return;
    if (_isClick &&
        (force || (local - down).distance > SliderInput._clickThreshold)) {
      _isClick = false;
      _dragging.value = true;
    }
    if (_isClick) return;
    final value = roundToStep(_valueAt(local.dx), widget.step);
    _dragValue = value;
    batch(() {
      _stretch.value = _rubber(local.dx);
      _fill.value = _percentOf(value);
      _local.value = value;
    });
    _emitLive(value);
  }

  void _end(Offset local) {
    if (_down == null) return;
    _down = null;
    if (_isClick) {
      final raw = _valueAt(local.dx);
      final steps = _span / widget.step;
      final snapped = steps <= 10
          ? (widget.min +
                    ((raw - widget.min) / widget.step).round() * widget.step)
                .clamp(widget.min, widget.max)
                .toDouble()
          : roundToStep(_snapToDecile(raw), widget.step);
      _spring.value = _fill.value;
      _spring.animateWith(
        SpringSimulation(
          const SpringDescription(mass: 0.8, stiffness: 300, damping: 25),
          _fill.value,
          _percentOf(snapped),
          0,
        ),
      );
      _local.value = snapped;
      widget.onChanged(roundToStep(snapped, widget.step));
    } else if (_dragValue != null) {
      widget.onChanged(_dragValue!);
    }
    if (_stretch.value != 0) {
      _band.value = _stretch.value;
      _band.animateWith(
        SpringSimulation(
          const SpringDescription(mass: 0.8, stiffness: 300, damping: 25),
          _stretch.value,
          0,
          0,
        ),
      );
    }
    batch(() {
      _interacting.value = false;
      _dragging.value = false;
    });
  }

  void _cancel() {
    _down = null;
    batch(() {
      _interacting.value = false;
      _dragging.value = false;
      _stretch.value = 0;
    });
  }

  void _openText() {
    if (!widget.enabled) return;
    final value = _local.value ?? _numeric;
    _text.text =
        widget.formatInput?.call(value) ??
        value.toStringAsFixed(decimalsForStep(widget.step));
    _text.selection = TextSelection(
      baseOffset: 0,
      extentOffset: _text.text.length,
    );
    _cancelEdit = false;
    _editing.value = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _focus.requestFocus();
    });
  }

  void _commitText() {
    if (!_editing.value) return;
    _editing.value = false;
    if (_cancelEdit) {
      _cancelEdit = false;
      return;
    }
    final raw = _text.text;
    final parsed = widget.parseInput != null
        ? widget.parseInput!(raw)
        : double.tryParse(raw.trim());
    if (parsed == null || parsed.isNaN) return;
    final rounded = roundToStep(
      parsed.clamp(widget.min, widget.max).toDouble(),
      widget.step,
    );
    batch(() {
      _fill.value = _percentOf(rounded);
      _local.value = rounded;
    });
    widget.onChanged(rounded);
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    final steps = _span / widget.step;
    final hashes = steps <= 10
        ? [
            for (var i = 1; i < steps.round(); i++)
              i * widget.step / _span * 100,
          ]
        : const [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0];
    final radius = BorderRadius.circular(ec.radii.md);
    final duration = EcMotion.of(context, EcMotion.colors);

    return LayoutBuilder(
      builder: (context, constraints) {
        _width = math.max(1, constraints.maxWidth);
        Widget track = SignalBuilder(
          builder: (context) {
            final active = _interacting.value || _hovered.value;
            final dragging = _dragging.value;
            final stretch = _stretch.value;
            final fill = _fill.value.clamp(0.0, 100.0);
            final local = _local.value;
            final editing = _editing.value;
            final display = _mixed && local == null
                ? 'Mixed'
                : _formatDisplay(local ?? _numeric);
            final labelWidth = widget.label == null
                ? 0.0
                : widget.label!.length * 6.0;
            final valueWidth = display.length * 7.2;
            final dodge =
                active &&
                (fill < (8 + labelWidth + 8) / _width * 100 ||
                    fill > (_width - 8 - valueWidth - 8) / _width * 100);
            final handleOpacity = !active
                ? 0.0
                : dodge
                ? 0.1
                : dragging
                ? 0.9
                : 0.5;
            final borderColor = dragging
                ? c.ring
                : active
                ? c.ring.withValues(alpha: 0.5)
                : c.input;
            return Transform.translate(
              offset: Offset(stretch < 0 ? stretch : 0, 0),
              child: SizedBox(
                width: _width + stretch.abs(),
                height: 28,
                child: AnimatedContainer(
                  duration: duration,
                  curve: EcMotion.colorsCurve,
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(
                    color: c.secondary,
                    borderRadius: radius,
                    border: Border.all(color: borderColor),
                  ),
                  child: Stack(
                    clipBehavior: Clip.none,
                    children: [
                      for (final pct in hashes)
                        Positioned(
                          left: pct / 100 * (_width - 2),
                          top: 0,
                          bottom: 0,
                          child: Center(
                            child: Container(
                              width: 1,
                              height: 8,
                              decoration: BoxDecoration(
                                color: c.foreground.withValues(
                                  alpha: active ? 0.15 : 0.08,
                                ),
                                borderRadius: BorderRadius.circular(999),
                              ),
                            ),
                          ),
                        ),
                      Positioned(
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: fill / 100 * (_width + stretch.abs() - 2),
                        child: AnimatedContainer(
                          duration: duration,
                          decoration: BoxDecoration(
                            color: c.foreground.withValues(
                              alpha: active ? 0.12 : 0.08,
                            ),
                            borderRadius: radius,
                          ),
                        ),
                      ),
                      Positioned(
                        left: math.max(
                          4,
                          fill / 100 * (_width + stretch.abs() - 2) - 1.5,
                        ),
                        top: 0,
                        bottom: 0,
                        child: Center(
                          child: AnimatedOpacity(
                            opacity: handleOpacity,
                            duration: duration,
                            child: AnimatedScale(
                              scale: active ? 1 : 0.25,
                              duration: const Duration(milliseconds: 200),
                              curve: EcMotionTokens.easeOutStrong,
                              child: Transform.scale(
                                scaleY: active && dodge ? 0.75 : 1,
                                child: Container(
                                  width: 3,
                                  height: 14,
                                  decoration: BoxDecoration(
                                    color: c.foreground.withValues(alpha: 0.9),
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                      if (widget.label != null)
                        Positioned(
                          left: 8,
                          top: 0,
                          bottom: 0,
                          child: Center(
                            child: Text(
                              widget.label!,
                              style: EcType.micro.copyWith(
                                color: c.mutedForeground,
                              ),
                            ),
                          ),
                        ),
                      if (editing)
                        Positioned(
                          right: 6,
                          top: 0,
                          bottom: 0,
                          child: Center(child: _field(context)),
                        )
                      else
                        Positioned(
                          right: 8,
                          top: 0,
                          bottom: 0,
                          child: Center(
                            child: _ValueText(
                              text: display,
                              mixed: _mixed && local == null,
                              onPress: _pressValue,
                              onTap: widget.enabled ? _openText : null,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            );
          },
        );

        if (touch) {
          track = GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTapDown: (d) => _start(d.localPosition),
            onTapUp: (d) => _end(d.localPosition),
            onTapCancel: () {
              if (!_dragging.value) _cancel();
            },
            onHorizontalDragStart: (d) {
              _start(d.localPosition);
              _move(d.localPosition, force: true);
            },
            onHorizontalDragUpdate: (d) => _move(d.localPosition, force: true),
            onHorizontalDragEnd: (_) => _end(Offset.zero),
            onHorizontalDragCancel: _cancel,
            child: track,
          );
        } else {
          track = MouseRegion(
            cursor: widget.enabled
                ? SystemMouseCursors.click
                : MouseCursor.defer,
            onEnter: (_) => _hovered.value = true,
            onExit: (_) => _hovered.value = false,
            child: Listener(
              behavior: HitTestBehavior.opaque,
              onPointerDown: (e) => _start(e.localPosition),
              onPointerMove: (e) => _move(e.localPosition),
              onPointerUp: (e) => _end(e.localPosition),
              onPointerCancel: (_) => _cancel(),
              child: GestureDetector(onDoubleTap: _openText, child: track),
            ),
          );
        }
        return Semantics(
          slider: true,
          label: widget.label,
          value: widget.value == null ? 'Mixed' : _formatDisplay(_numeric),
          enabled: widget.enabled,
          child: EcDisabled(disabled: !widget.enabled, child: track),
        );
      },
    );
  }

  Widget _field(BuildContext context) {
    final c = context.ec.colors;
    return Container(
      width: 56,
      height: 20,
      padding: const EdgeInsets.symmetric(horizontal: 4),
      alignment: Alignment.centerRight,
      decoration: BoxDecoration(
        color: c.background.withValues(alpha: 0.8),
        border: Border.all(color: c.ring),
        borderRadius: BorderRadius.circular(EcRadii.rounded),
      ),
      child: Shortcuts(
        shortcuts: const {
          SingleActivator(LogicalKeyboardKey.escape): DismissIntent(),
        },
        child: Actions(
          actions: {
            DismissIntent: CallbackAction<DismissIntent>(
              onInvoke: (_) {
                _cancelEdit = true;
                _focus.unfocus();
                return null;
              },
            ),
          },
          child: TextField(
            controller: _text,
            focusNode: _focus,
            textAlign: TextAlign.right,
            keyboardType: const TextInputType.numberWithOptions(
              decimal: true,
              signed: true,
            ),
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _focus.unfocus(),
            cursorColor: c.foreground,
            cursorWidth: 1,
            style: ecText(
              12,
              mono: true,
              height: 16 / 12,
              features: EcType.tabular,
              color: c.foreground,
            ),
            decoration: const InputDecoration.collapsed(hintText: null),
          ),
        ),
      ),
    );
  }
}

/// The value at the track's right: click to type (`cursor-text
/// hover:text-foreground`), italic and faint while mixed.
class _ValueText extends StatefulWidget {
  const _ValueText({
    required this.text,
    required this.mixed,
    required this.onPress,
    required this.onTap,
  });

  final String text;
  final bool mixed;

  /// Called first on a press, before the track hears of it.
  final VoidCallback onPress;
  final VoidCallback? onTap;

  @override
  State<_ValueText> createState() => _ValueTextState();
}

class _ValueTextState extends State<_ValueText> {
  final _hovered = signal(false);

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return MouseRegion(
      cursor: SystemMouseCursors.text,
      onEnter: (_) => _hovered.value = true,
      onExit: (_) => _hovered.value = false,
      child: Listener(
        // The track would take this press for a click-to-snap.
        onPointerDown: (_) => widget.onPress(),
        behavior: HitTestBehavior.opaque,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onTap,
          child: SignalBuilder(
            builder: (context) => Opacity(
              opacity: widget.mixed ? 0.5 : 1,
              child: Text(
                widget.text,
                style: ecText(
                  12,
                  mono: true,
                  height: 16 / 12,
                  features: EcType.tabular,
                  style: widget.mixed ? FontStyle.italic : null,
                  color: _hovered.value ? c.foreground : c.mutedForeground,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
