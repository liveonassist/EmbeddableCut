// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/tooltip: `bg-primary text-primary-foreground px-3
// py-1.5 text-xs rounded-md`, 4px above its trigger, after the editor's 300ms
// `delayDuration` and at once while another has just closed (bits-ui's skip
// delay). A pointer hovers for it; a finger long-presses.

import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../layout/window.dart';
import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/type.dart';
import 'ec_overlay.dart';

class EcTooltip extends StatefulWidget {
  const EcTooltip({
    super.key,
    required this.message,
    required this.child,
    this.side = EcSide.top,
    this.align = EcAlign.center,
    this.maxWidth,
  });

  final String message;
  final Widget child;
  final EcSide side;
  final EcAlign align;
  final double? maxWidth;

  /// `<TooltipProvider delayDuration={300}>` in the editor's root.
  static const delay = Duration(milliseconds: 300);

  /// bits-ui's `skipDelayDuration`.
  static const skipDelay = Duration(milliseconds: 300);

  /// How long a long-pressed tooltip stays.
  static const touchShow = Duration(milliseconds: 1500);

  @override
  State<EcTooltip> createState() => _EcTooltipState();
}

class _EcTooltipState extends State<EcTooltip>
    with SingleTickerProviderStateMixin {
  static DateTime? _lastClosed;

  final _portal = OverlayPortalController();
  late final _animation = AnimationController(vsync: this);
  late final _curved = CurvedAnimation(
    parent: _animation,
    curve: EcMotion.overlayCurve,
  );
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    _curved.dispose();
    _animation.dispose();
    super.dispose();
  }

  void _show() {
    _timer?.cancel();
    _animation.duration = EcMotion.of(context, EcMotion.overlay);
    _portal.show();
    _animation.forward();
  }

  void _hide() {
    _timer?.cancel();
    if (!_portal.isShowing) return;
    _lastClosed = DateTime.now();
    _animation.reverse().whenCompleteOrCancel(() {
      if (mounted && _animation.isDismissed) _portal.hide();
    });
  }

  void _hoverIn() {
    final last = _lastClosed;
    final warm =
        last != null && DateTime.now().difference(last) < EcTooltip.skipDelay;
    _timer?.cancel();
    if (warm) {
      _show();
    } else {
      _timer = Timer(EcTooltip.delay, _show);
    }
  }

  void _longPress() {
    _show();
    _timer = Timer(EcTooltip.touchShow, _hide);
  }

  @override
  Widget build(BuildContext context) {
    final touch = EcDensity.of(context).isTouch;
    Widget trigger = widget.child;
    if (touch) {
      trigger = RawGestureDetector(
        behavior: HitTestBehavior.translucent,
        gestures: {
          LongPressGestureRecognizer:
              GestureRecognizerFactoryWithHandlers<LongPressGestureRecognizer>(
                () => LongPressGestureRecognizer(debugOwner: this),
                (recognizer) => recognizer.onLongPress = _longPress,
              ),
        },
        child: trigger,
      );
    } else {
      trigger = MouseRegion(
        onEnter: (_) => _hoverIn(),
        onExit: (_) => _hide(),
        child: Listener(onPointerDown: (_) => _hide(), child: trigger),
      );
    }
    return OverlayPortal(
      controller: _portal,
      overlayChildBuilder: _bubble,
      child: trigger,
    );
  }

  Widget _bubble(BuildContext context) {
    final ec = context.ec;
    final box = this.context.findRenderObject() as RenderBox?;
    final overlay =
        Overlay.of(this.context).context.findRenderObject() as RenderBox?;
    if (box == null || overlay == null || !box.hasSize) {
      return const SizedBox.shrink();
    }
    final anchor = MatrixUtils.transformRect(
      box.getTransformTo(overlay),
      Offset.zero & box.size,
    );
    return IgnorePointer(
      child: EcAnchored(
        anchor: anchor,
        progress: _curved,
        side: widget.side,
        align: widget.align,
        margin: MediaQuery.paddingOf(context),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: widget.maxWidth ?? double.infinity,
          ),
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: ec.colors.primary,
              borderRadius: BorderRadius.circular(ec.radii.md),
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              child: Text(
                widget.message,
                style: EcType.xs.copyWith(color: ec.colors.primaryForeground),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
