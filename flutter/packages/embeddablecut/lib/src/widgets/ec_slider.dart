// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/slider: a `h-1.5 rounded-full bg-primary/20` track,
// its `bg-primary` range, and a `h-4 w-4 rounded-full border-primary/50
// bg-background shadow` thumb kept inside the track (bits-ui's "contain").

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../layout/window.dart';
import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import 'ec_press.dart';

class EcSlider extends StatelessWidget {
  const EcSlider({
    super.key,
    required this.value,
    required this.onChanged,
    this.onChangeEnd,
    this.min = 0,
    this.max = 100,
    this.step = 1,
    this.semanticLabel,
  });

  final double value;

  /// Null disables the slider.
  final ValueChanged<double>? onChanged;

  /// `onValueCommit`: when the drag or key press ends.
  final ValueChanged<double>? onChangeEnd;
  final double min;
  final double max;
  final double step;
  final String? semanticLabel;

  static const _thumb = 16.0;

  double _snap(double v) {
    final clamped = v.clamp(min, max).toDouble();
    if (step <= 0) return clamped;
    return (min + ((clamped - min) / step).round() * step)
        .clamp(min, max)
        .toDouble();
  }

  double _valueAt(double x, double width) {
    final usable = (width - _thumb).clamp(1.0, double.infinity);
    return _snap(min + ((x - _thumb / 2) / usable) * (max - min));
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final enabled = onChanged != null;
    final touch = EcDensity.of(context).isTouch;
    final fraction = max > min
        ? ((value - min) / (max - min)).clamp(0.0, 1.0)
        : 0.0;
    void set(double v) {
      if (v != value) onChanged?.call(v);
    }

    void stepBy(double steps) {
      final v = _snap(value + steps * step);
      set(v);
      onChangeEnd?.call(v);
    }

    return Semantics(
      slider: true,
      label: semanticLabel,
      value: value.toStringAsFixed(step < 1 ? 2 : 0),
      enabled: enabled,
      child: FocusableActionDetector(
        enabled: enabled,
        shortcuts: const {
          SingleActivator(LogicalKeyboardKey.arrowRight): _Step(1),
          SingleActivator(LogicalKeyboardKey.arrowUp): _Step(1),
          SingleActivator(LogicalKeyboardKey.arrowLeft): _Step(-1),
          SingleActivator(LogicalKeyboardKey.arrowDown): _Step(-1),
          SingleActivator(LogicalKeyboardKey.pageUp): _Step(10),
          SingleActivator(LogicalKeyboardKey.pageDown): _Step(-10),
        },
        actions: {
          _Step: CallbackAction<_Step>(
            onInvoke: (intent) => stepBy(intent.steps),
          ),
        },
        child: EcTapTarget(
          minSize: touch ? const Size(0, EcDensity.touchTarget) : Size.zero,
          child: LayoutBuilder(
            builder: (context, constraints) {
              final width = constraints.maxWidth;
              final track = Stack(
                clipBehavior: Clip.none,
                alignment: Alignment.centerLeft,
                children: [
                  Container(
                    height: 6,
                    clipBehavior: Clip.antiAlias,
                    decoration: BoxDecoration(
                      color: c.primary.withValues(alpha: 0.2),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    alignment: Alignment.centerLeft,
                    child: FractionallySizedBox(
                      widthFactor: fraction,
                      heightFactor: 1,
                      child: ColoredBox(color: c.primary),
                    ),
                  ),
                  Positioned(
                    left: fraction * (width - _thumb),
                    child: Opacity(
                      opacity: enabled ? 1 : 0.5,
                      child: AnimatedContainer(
                        duration: EcMotion.of(context, EcMotion.colors),
                        curve: EcMotion.colorsCurve,
                        width: _thumb,
                        height: _thumb,
                        decoration: BoxDecoration(
                          color: c.background,
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: c.primary.withValues(alpha: 0.5),
                          ),
                          boxShadow: EcTailwind.shadow,
                        ),
                      ),
                    ),
                  ),
                ],
              );
              final sized = SizedBox(
                height: _thumb,
                width: width,
                child: track,
              );
              if (!enabled) return sized;
              if (touch) {
                return GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapUp: (d) {
                    final v = _valueAt(d.localPosition.dx, width);
                    set(v);
                    onChangeEnd?.call(v);
                  },
                  onHorizontalDragUpdate: (d) =>
                      set(_valueAt(d.localPosition.dx, width)),
                  onHorizontalDragEnd: (_) => onChangeEnd?.call(value),
                  child: sized,
                );
              }
              // Radix moves the thumb on pointer down, before any drag.
              return Listener(
                behavior: HitTestBehavior.opaque,
                onPointerDown: (e) => set(_valueAt(e.localPosition.dx, width)),
                onPointerMove: (e) => set(_valueAt(e.localPosition.dx, width)),
                onPointerUp: (e) =>
                    onChangeEnd?.call(_valueAt(e.localPosition.dx, width)),
                child: sized,
              );
            },
          ),
        ),
      ),
    );
  }
}

class _Step extends Intent {
  const _Step(this.steps);

  final double steps;
}
