// SPDX-License-Identifier: MIT

import 'package:flutter/material.dart';

import 'ec_press.dart';

/// A control's background, border and shadow, easing between states as a
/// CSS `transition` does. Painted as [Ink], so a ripple shows above it.
class EcSurface extends StatelessWidget {
  const EcSurface({
    super.key,
    required this.decoration,
    required this.duration,
    required this.curve,
    this.child,
  });

  final BoxDecoration decoration;
  final Duration duration;
  final Curve curve;
  final Widget? child;

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<Decoration>(
    tween: DecorationTween(end: decoration),
    duration: duration,
    curve: curve,
    child: child,
    builder: (context, decoration, child) =>
        Ink(decoration: decoration, child: child),
  );
}

/// The outside of a control: drawn at [opacity] and deaf to input when
/// [disabled] (`disabled:opacity-50`), and otherwise its [EcTapTarget]. The
/// target has to be outermost: every box above it would turn away a touch
/// outside what the control draws before the target saw it.
class EcDisabled extends StatelessWidget {
  const EcDisabled({
    super.key,
    required this.disabled,
    required this.child,
    this.opacity = 0.5,
  });

  final bool disabled;
  final double opacity;
  final Widget child;

  @override
  Widget build(BuildContext context) => disabled
      ? Opacity(
          opacity: opacity,
          child: IgnorePointer(child: child),
        )
      : EcTapTarget(child: child);
}

/// A box shadow drawn only outside the box, as CSS draws one: what a
/// see-through control (`bg-transparent shadow-sm`) needs, where Flutter's
/// would darken the inside too.
class EcOuterShadow extends StatelessWidget {
  const EcOuterShadow({
    super.key,
    required this.shadows,
    required this.borderRadius,
    required this.child,
  });

  final List<BoxShadow> shadows;
  final BorderRadius borderRadius;
  final Widget child;

  @override
  Widget build(BuildContext context) => CustomPaint(
    painter: _OuterShadowPainter(shadows, borderRadius),
    child: child,
  );
}

class _OuterShadowPainter extends CustomPainter {
  const _OuterShadowPainter(this.shadows, this.borderRadius);

  final List<BoxShadow> shadows;
  final BorderRadius borderRadius;

  @override
  void paint(Canvas canvas, Size size) {
    final box = borderRadius.toRRect(Offset.zero & size);
    canvas
      ..save()
      ..clipPath(
        Path()
          ..fillType = PathFillType.evenOdd
          ..addRect(box.outerRect.inflate(64))
          ..addRRect(box),
      );
    for (final shadow in shadows) {
      canvas.drawRRect(
        box.shift(shadow.offset).inflate(shadow.spreadRadius),
        shadow.toPaint(),
      );
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_OuterShadowPainter old) =>
      old.shadows != shadows || old.borderRadius != borderRadius;
}
