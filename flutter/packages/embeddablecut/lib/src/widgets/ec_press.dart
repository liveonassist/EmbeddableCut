// SPDX-License-Identifier: MIT
//
// How the kit's controls answer input: hover and press as signals, the web's
// `active:scale-[0.97]` sink, and touch hit areas that reach past what a dense
// control draws.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../layout/window.dart';
import '../theme/motion.dart';

/// Whether a control is held. Fed by `InkWell.onHighlightChanged`, which a
/// scroll taking over the gesture also ends.
final class Press {
  /// A tap lifts within a frame of landing, which would show nothing; the
  /// sink holds at least this long.
  static const minimum = Duration(milliseconds: 90);

  final down = signal(false);
  final _held = Stopwatch();
  Timer? _release;

  void update(bool pressed) {
    _release?.cancel();
    if (pressed) {
      _held
        ..reset()
        ..start();
      down.value = true;
      return;
    }
    final left = minimum - _held.elapsed;
    if (left <= Duration.zero) {
      down.value = false;
    } else {
      _release = Timer(left, () => down.value = false);
    }
  }

  void dispose() => _release?.cancel();
}

/// One control's interaction state, as signals its builder reads.
final class EcInteraction {
  final hovered = signal(false);
  final press = Press();

  void dispose() => press.dispose();
}

/// Scales [child] to [scale] while [press] is held: `active:scale-[0.97]`
/// with the kit's `duration-150 ease-out-strong` both ways.
class EcSink extends StatelessWidget {
  const EcSink({
    super.key,
    required this.press,
    required this.child,
    this.scale = 0.97,
  });

  final Press press;
  final double scale;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final duration = EcMotion.of(context, EcMotion.press);
    return SignalBuilder(
      builder: (_) => AnimatedScale(
        scale: press.down.value ? scale : 1,
        duration: duration,
        curve: EcMotion.pressCurve,
        child: child,
      ),
    );
  }
}

/// A pressable control: tap, long press, hover and the press sink. Wrap the
/// finished control (tooltip and all) in `EcDisabled`, which gives it its
/// touch target.
///
/// [builder] draws the control from the [EcInteraction]; read its signals in
/// a `SignalBuilder` so only the drawing rebuilds. Paint backgrounds with
/// [Ink] so Android's ripple shows above them.
class EcPressable extends StatefulWidget {
  const EcPressable({
    super.key,
    required this.builder,
    this.onPressed,
    this.onLongPress,
    this.sink = true,
    this.borderRadius,
    this.mouseCursor = SystemMouseCursors.basic,
    this.focusNode,
    this.autofocus = false,
    this.semanticLabel,
    this.button = true,
    this.selected,
    this.toggled,
  });

  final Widget Function(BuildContext context, EcInteraction interaction)
  builder;
  final VoidCallback? onPressed;
  final VoidCallback? onLongPress;

  /// Whether the control sinks while pressed, as those with `active:scale`
  /// on the web do.
  final bool sink;
  final BorderRadius? borderRadius;

  /// Tailwind 4's buttons keep the default arrow, so the kit's do too.
  final MouseCursor mouseCursor;
  final FocusNode? focusNode;
  final bool autofocus;
  final String? semanticLabel;
  final bool button;
  final bool? selected;
  final bool? toggled;

  @override
  State<EcPressable> createState() => _EcPressableState();
}

class _EcPressableState extends State<EcPressable> {
  final _interaction = EcInteraction();

  @override
  void dispose() {
    _interaction.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onPressed != null || widget.onLongPress != null;
    final transparent = const WidgetStatePropertyAll(Color(0x00000000));
    Widget control = Material(
      type: MaterialType.transparency,
      borderRadius: widget.borderRadius,
      child: InkWell(
        onTap: widget.onPressed,
        onLongPress: widget.onLongPress,
        onHover: (hovered) => _interaction.hovered.value = hovered,
        onHighlightChanged: _interaction.press.update,
        borderRadius: widget.borderRadius,
        mouseCursor: enabled ? widget.mouseCursor : SystemMouseCursors.basic,
        overlayColor: transparent,
        focusNode: widget.focusNode,
        autofocus: widget.autofocus,
        excludeFromSemantics: true,
        child: widget.builder(context, _interaction),
      ),
    );
    if (widget.sink && enabled) {
      control = EcSink(press: _interaction.press, child: control);
    }
    return Semantics(
      button: widget.button,
      enabled: enabled,
      selected: widget.selected,
      toggled: widget.toggled,
      label: widget.semanticLabel,
      onTap: widget.onPressed,
      child: control,
    );
  }
}

/// On touch, takes taps up to [EcDensity.touchTarget] square around [child]
/// without changing its layout, and hands them to [child] at its center.
///
/// The area only reaches as far as the parent's own bounds, as a parent hit
/// tests only within itself: give dense touch controls room around them.
class EcTapTarget extends SingleChildRenderObjectWidget {
  const EcTapTarget({super.key, super.child, this.minSize});

  /// Defaults to [EcDensity.touchTarget] square on touch, nothing on pointer.
  final Size? minSize;

  Size _resolve(BuildContext context) =>
      minSize ??
      (EcDensity.of(context).isTouch
          ? const Size.square(EcDensity.touchTarget)
          : Size.zero);

  @override
  RenderObject createRenderObject(BuildContext context) =>
      RenderTapTarget(_resolve(context));

  @override
  void updateRenderObject(BuildContext context, RenderTapTarget renderObject) {
    renderObject.minSize = _resolve(context);
  }
}

class RenderTapTarget extends RenderProxyBox {
  RenderTapTarget(this.minSize);

  Size minSize;

  @override
  bool hitTest(BoxHitTestResult result, {required Offset position}) {
    if (super.hitTest(result, position: position)) return true;
    final child = this.child;
    if (child == null) return false;
    final dx = math.max(0.0, minSize.width - size.width) / 2;
    final dy = math.max(0.0, minSize.height - size.height) / 2;
    final area = Rect.fromLTRB(-dx, -dy, size.width + dx, size.height + dy);
    if (!area.contains(position)) return false;
    // Pull the position into the child along whichever axes it's outside, so
    // a wide control (a slider) still gets the x it was touched at.
    final insideX = position.dx >= 0 && position.dx <= size.width;
    final insideY = position.dy >= 0 && position.dy <= size.height;
    final at = Offset(
      insideX ? position.dx : size.width / 2,
      insideY ? position.dy : size.height / 2,
    );
    final transform = Matrix4.identity();
    if (!insideX) {
      transform
        ..setEntry(0, 0, 0)
        ..setEntry(0, 3, at.dx);
    }
    if (!insideY) {
      transform
        ..setEntry(1, 1, 0)
        ..setEntry(1, 3, at.dy);
    }
    return result.addWithRawTransform(
      transform: transform,
      position: position,
      hitTest: (result, _) => child.hitTest(result, position: at),
    );
  }
}
