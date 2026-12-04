// SPDX-License-Identifier: MIT
//
// Toasts as the web shows them: svelte-sonner 1.2.3's Toaster, `theme="dark"
// position="bottom-right" closeButton richColors`. Sonner's own stylesheet
// outranks the kit's Tailwind classes there, so these are sonner's colors
// (EcSonnerColors, generated) in either editor theme, in the system font, as
// sonner sets it. Three show, stacked; hovering spreads them out and holds
// their timers; a swipe down or right dismisses one.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../layout/window.dart';
import '../theme/lucide.g.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';

enum EcToastType { normal, success, info, warning, error, loading }

@immutable
final class EcToastAction {
  const EcToastAction(this.label, this.onPressed);

  final String label;
  final VoidCallback onPressed;
}

@immutable
final class EcToastData {
  const EcToastData({
    required this.id,
    required this.title,
    this.description,
    this.type = EcToastType.normal,
    this.action,
    this.cancel,
    this.duration = EcToaster.lifetime,
    this.removed = false,
  });

  final int id;
  final String title;
  final String? description;
  final EcToastType type;
  final EcToastAction? action;
  final EcToastAction? cancel;
  final Duration duration;

  /// Leaving: animating out before it's dropped.
  final bool removed;

  EcToastData copyWith({
    String? title,
    String? description,
    EcToastType? type,
    bool? removed,
  }) => EcToastData(
    id: id,
    title: title ?? this.title,
    description: description ?? this.description,
    type: type ?? this.type,
    action: action,
    cancel: cancel,
    duration: duration,
    removed: removed ?? this.removed,
  );
}

/// The toasts on screen, as a signal; [EcToasterHost] draws them. One per
/// editor, in its services.
final class EcToaster {
  /// sonner's TOAST_LIFETIME.
  static const lifetime = Duration(milliseconds: 4000);

  /// How long a toast takes to leave (sonner's 400ms transitions).
  static const exit = Duration(milliseconds: 400);

  final toasts = signal<List<EcToastData>>(const []);

  /// While true (the pointer is over the toasts), nothing times out.
  final paused = signal(false);

  final _timers = <int, Timer>{};
  final _left = <int, Duration>{};
  final _started = <int, Stopwatch>{};
  var _next = 0;

  int show(
    String title, {
    String? description,
    EcToastType type = EcToastType.normal,
    EcToastAction? action,
    EcToastAction? cancel,
    Duration duration = lifetime,
  }) {
    final toast = EcToastData(
      id: _next++,
      title: title,
      description: description,
      type: type,
      action: action,
      cancel: cancel,
      duration: duration,
    );
    toasts.value = [toast, ...toasts.value];
    if (type != EcToastType.loading) _arm(toast.id, duration);
    return toast.id;
  }

  int success(String title, {String? description}) =>
      show(title, description: description, type: EcToastType.success);

  int error(String title, {String? description}) =>
      show(title, description: description, type: EcToastType.error);

  int info(String title, {String? description}) =>
      show(title, description: description, type: EcToastType.info);

  int warning(String title, {String? description}) =>
      show(title, description: description, type: EcToastType.warning);

  /// Stays until [update]d to another type or [dismiss]ed.
  int loading(String title, {String? description}) =>
      show(title, description: description, type: EcToastType.loading);

  /// Changes a toast in place, as sonner's `toast.success(msg, { id })`.
  void update(int id, {String? title, String? description, EcToastType? type}) {
    toasts.value = [
      for (final t in toasts.value)
        t.id == id
            ? t.copyWith(title: title, description: description, type: type)
            : t,
    ];
    if (type != null && type != EcToastType.loading) _arm(id, lifetime);
  }

  void dismiss(int id) {
    _timers.remove(id)?.cancel();
    _left.remove(id);
    _started.remove(id);
    if (!toasts.value.any((t) => t.id == id && !t.removed)) return;
    toasts.value = [
      for (final t in toasts.value) t.id == id ? t.copyWith(removed: true) : t,
    ];
    Timer(exit, () {
      toasts.value = [
        for (final t in toasts.value)
          if (t.id != id) t,
      ];
    });
  }

  void pause() {
    if (paused.value) return;
    paused.value = true;
    for (final id in _timers.keys.toList()) {
      _timers.remove(id)!.cancel();
      _left[id] = _left[id]! - _started[id]!.elapsed;
    }
  }

  void resume() {
    if (!paused.value) return;
    paused.value = false;
    for (final MapEntry(:key, :value) in _left.entries.toList()) {
      _start(key, value);
    }
  }

  void _arm(int id, Duration duration) {
    _left[id] = duration;
    if (!paused.value) _start(id, duration);
  }

  void _start(int id, Duration left) {
    _timers[id]?.cancel();
    _started[id] = Stopwatch()..start();
    _timers[id] = Timer(
      left.isNegative ? Duration.zero : left,
      () => dismiss(id),
    );
  }

  void dispose() {
    for (final timer in _timers.values) {
      timer.cancel();
    }
  }
}

/// Draws [toaster]'s toasts at the bottom right: put it over the editor in a
/// Stack.
class EcToasterHost extends StatelessWidget {
  const EcToasterHost({super.key, required this.toaster});

  final EcToaster toaster;

  /// sonner's VISIBLE_TOASTS_AMOUNT, TOAST_WIDTH and GAP.
  static const visible = 3;
  static const width = 356.0;
  static const gap = 14.0;

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    final mobile = media.size.width <= 600;
    final offset = mobile ? 16.0 : 24.0;
    return Positioned(
      right: offset + media.padding.right,
      left: mobile ? offset + media.padding.left : null,
      bottom: offset + media.padding.bottom,
      child: MouseRegion(
        onEnter: (_) => toaster.pause(),
        onExit: (_) => toaster.resume(),
        child: SignalBuilder(
          builder: (context) => _Stack(
            toasts: toaster.toasts.value,
            expanded: toaster.paused.value,
            // The window has no size on its first frame.
            width: mobile
                ? (media.size.width - offset * 2).clamp(0.0, width)
                : width,
            toaster: toaster,
          ),
        ),
      ),
    );
  }
}

/// sonner's stacking: the newest in front, older ones `14px` higher per step
/// and 5% smaller, cut to the front one's height; spread out with gaps when
/// expanded.
class _Stack extends StatefulWidget {
  const _Stack({
    required this.toasts,
    required this.expanded,
    required this.width,
    required this.toaster,
  });

  final List<EcToastData> toasts;
  final bool expanded;
  final double width;
  final EcToaster toaster;

  @override
  State<_Stack> createState() => _StackState();
}

class _StackState extends State<_Stack> {
  /// Measured heights, by toast id: placement reads them a frame late, as
  /// sonner reads `offsetHeight` after mount.
  final _heights = signal<Map<int, double>>(const {});

  void _measured(int id, double height) {
    if (_heights.value[id] == height) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _heights.value = {
        for (final MapEntry(:key, :value) in _heights.value.entries)
          if (widget.toasts.any((t) => t.id == key)) key: value,
        id: height,
      };
    });
  }

  @override
  Widget build(BuildContext context) =>
      SignalBuilder(builder: (context) => _build(_heights.value));

  Widget _build(Map<int, double> heights) {
    final live = widget.toasts.where((t) => !t.removed).toList();
    final frontHeight = live.isEmpty ? 0.0 : (heights[live.first.id] ?? 0);
    var stackHeight = 0.0;
    final children = <Widget>[];
    var before = 0;
    var offset = 0.0;
    for (final toast in widget.toasts) {
      final index = toast.removed ? before : before++;
      final height = heights[toast.id] ?? 0;
      final front = index == 0;
      final y = widget.expanded ? -offset : -EcToasterHost.gap * index;
      if (!toast.removed) offset += height + EcToasterHost.gap;
      stackHeight = math.max(
        stackHeight,
        widget.expanded ? offset : frontHeight + EcToasterHost.gap * index,
      );
      // Anchored at the bottom with no height limit, so each lays out (and is
      // measured) at its own height whatever the stack's.
      children.add(
        Positioned(
          key: ValueKey(toast.id),
          left: 0,
          right: 0,
          bottom: 0,
          child: _Placed(
            toast: toast,
            y: y,
            scale: widget.expanded ? 1 : 1 - index * 0.05,
            clipTo: widget.expanded || front ? null : frontHeight,
            visible: index < EcToasterHost.visible,
            width: widget.width,
            toaster: widget.toaster,
            onHeight: (h) => _measured(toast.id, h),
          ),
        ),
      );
    }
    return SizedBox(
      width: widget.width,
      height: math.max(stackHeight, frontHeight),
      child: Stack(
        clipBehavior: Clip.none,
        alignment: Alignment.bottomCenter,
        children: children.reversed.toList(),
      ),
    );
  }
}

class _Placed extends StatefulWidget {
  const _Placed({
    required this.toast,
    required this.y,
    required this.scale,
    required this.clipTo,
    required this.visible,
    required this.width,
    required this.toaster,
    required this.onHeight,
  });

  final EcToastData toast;
  final double y;
  final double scale;
  final double? clipTo;
  final bool visible;
  final double width;
  final EcToaster toaster;
  final ValueChanged<double> onHeight;

  @override
  State<_Placed> createState() => _PlacedState();
}

class _PlacedState extends State<_Placed> {
  final _mounted = signal(false);
  final _swipe = signal(Offset.zero);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _mounted.value = true;
    });
  }

  @override
  Widget build(BuildContext context) {
    final duration = EcMotion.of(context, EcToaster.exit);
    return SignalBuilder(
      builder: (context) {
        final entered = _mounted.value && !widget.toast.removed;
        final swipe = _swipe.value;
        final dragging = swipe != Offset.zero;
        return AnimatedSlide(
          duration: dragging ? Duration.zero : duration,
          curve: Curves.ease,
          offset: entered ? Offset.zero : const Offset(0, 1),
          child: AnimatedContainer(
            duration: dragging ? Duration.zero : duration,
            curve: Curves.ease,
            transform: Matrix4.translationValues(
              swipe.dx,
              widget.y + swipe.dy,
              0,
            )..scaleByDouble(widget.scale, widget.scale, 1, 1),
            transformAlignment: Alignment.bottomCenter,
            child: AnimatedOpacity(
              duration: duration,
              curve: Curves.ease,
              opacity: entered && widget.visible ? 1 : 0,
              child: GestureDetector(
                onPanUpdate: (d) {
                  final next = _swipe.value + d.delta;
                  _swipe.value = Offset(
                    math.max(0, next.dx),
                    math.max(0, next.dy),
                  );
                },
                onPanEnd: (_) {
                  final s = _swipe.value;
                  if (s.distance >= 45) {
                    widget.toaster.dismiss(widget.toast.id);
                  } else {
                    _swipe.value = Offset.zero;
                  }
                },
                child: _Measured(
                  onHeight: widget.clipTo == null ? widget.onHeight : null,
                  child: SizedBox(
                    width: widget.width,
                    child: _ToastCard(
                      toast: widget.toast,
                      toaster: widget.toaster,
                      collapsedHeight: widget.clipTo,
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Reports its height after each layout, when [onHeight] is given.
class _Measured extends SingleChildRenderObjectWidget {
  const _Measured({required this.onHeight, super.child});

  final ValueChanged<double>? onHeight;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderMeasured(onHeight);

  @override
  void updateRenderObject(BuildContext context, _RenderMeasured renderObject) {
    renderObject.onHeight = onHeight;
  }
}

class _RenderMeasured extends RenderProxyBox {
  _RenderMeasured(this.onHeight);

  ValueChanged<double>? onHeight;

  @override
  void performLayout() {
    super.performLayout();
    onHeight?.call(size.height);
  }
}

/// One toast. Behind the front one, collapsed, it's an empty card of the
/// front one's [collapsedHeight], as sonner hides a back toast's content.
class _ToastCard extends StatelessWidget {
  const _ToastCard({
    required this.toast,
    required this.toaster,
    this.collapsedHeight,
  });

  final EcToastData toast;
  final EcToaster toaster;
  final double? collapsedHeight;

  @override
  Widget build(BuildContext context) {
    final (background, border, foreground) = switch (toast.type) {
      EcToastType.success => (
        EcSonnerColors.successBg,
        EcSonnerColors.successBorder,
        EcSonnerColors.successText,
      ),
      EcToastType.info => (
        EcSonnerColors.infoBg,
        EcSonnerColors.infoBorder,
        EcSonnerColors.infoText,
      ),
      EcToastType.warning => (
        EcSonnerColors.warningBg,
        EcSonnerColors.warningBorder,
        EcSonnerColors.warningText,
      ),
      EcToastType.error => (
        EcSonnerColors.errorBg,
        EcSonnerColors.errorBorder,
        EcSonnerColors.errorText,
      ),
      _ => (
        EcSonnerColors.normalBg,
        EcSonnerColors.normalBorder,
        EcSonnerColors.normalText,
      ),
    };
    final rich =
        toast.type != EcToastType.normal && toast.type != EcToastType.loading;
    // sonner's font stack starts at `system-ui`: an unknown family here
    // falls back to the platform's own, which is that.
    final text = TextStyle(
      fontFamily: 'system-ui',
      fontSize: 13,
      color: foreground,
      leadingDistribution: TextLeadingDistribution.even,
    );
    final decoration = BoxDecoration(
      color: background,
      border: Border.all(color: border),
      borderRadius: BorderRadius.circular(EcSonnerColors.radius),
      // `0px 4px 12px`, in Flutter's blur radius.
      boxShadow: const [
        BoxShadow(
          color: EcSonnerColors.shadow,
          offset: Offset(0, 4),
          blurRadius: 9.5263,
        ),
      ],
    );
    if (collapsedHeight != null) {
      return Container(height: collapsedHeight, decoration: decoration);
    }
    return Semantics(
      liveRegion: true,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: decoration,
            child: Row(
              spacing: 6,
              children: [
                if (toast.type != EcToastType.normal)
                  Padding(
                    padding: const EdgeInsets.only(right: 4),
                    child: Transform.translate(
                      offset: const Offset(-4, 0),
                      child: SizedBox.square(
                        dimension: 16,
                        child: OverflowBox(
                          maxWidth: 20,
                          maxHeight: 20,
                          child: _SonnerIcon(toast.type, foreground),
                        ),
                      ),
                    ),
                  ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    spacing: 2,
                    children: [
                      Text(
                        toast.title,
                        style: text.copyWith(
                          fontWeight: FontWeight.w500,
                          height: 1.5,
                        ),
                      ),
                      if (toast.description != null)
                        Text(
                          toast.description!,
                          style: text.copyWith(
                            height: 1.4,
                            color: rich
                                ? foreground
                                : EcSonnerColors.description,
                          ),
                        ),
                    ],
                  ),
                ),
                if (toast.cancel != null)
                  _SonnerButton(
                    label: toast.cancel!.label,
                    background: EcSonnerColors.cancelBg,
                    foreground: EcSonnerColors.normalText,
                    onPressed: () {
                      toaster.dismiss(toast.id);
                      toast.cancel!.onPressed();
                    },
                  ),
                if (toast.action != null)
                  _SonnerButton(
                    label: toast.action!.label,
                    background: EcSonnerColors.normalText,
                    foreground: EcSonnerColors.normalBg,
                    onPressed: () {
                      toaster.dismiss(toast.id);
                      toast.action!.onPressed();
                    },
                  ),
              ],
            ),
          ),
          Positioned(
            left: -7,
            top: -7,
            child: _CloseButton(
              background: background,
              border: border,
              foreground: foreground,
              onPressed: () => toaster.dismiss(toast.id),
            ),
          ),
        ],
      ),
    );
  }
}

class _SonnerButton extends StatelessWidget {
  const _SonnerButton({
    required this.label,
    required this.background,
    required this.foreground,
    required this.onPressed,
  });

  final String label;
  final Color background;
  final Color foreground;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => GestureDetector(
    onTap: onPressed,
    child: MouseRegion(
      cursor: SystemMouseCursors.click,
      child: Container(
        height: 24,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: background,
          borderRadius: BorderRadius.circular(4),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontFamily: 'system-ui',
            fontSize: 12,
            fontWeight: FontWeight.w500,
            color: foreground,
          ),
        ),
      ),
    ),
  );
}

/// The 20px circle at the top left corner, `translate(-35%, -35%)`.
class _CloseButton extends StatelessWidget {
  const _CloseButton({
    required this.background,
    required this.border,
    required this.foreground,
    required this.onPressed,
  });

  final Color background;
  final Color border;
  final Color foreground;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final touch = EcDensity.of(context).isTouch;
    return Semantics(
      button: true,
      label: MaterialLocalizations.of(context).closeButtonLabel,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onPressed,
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: Padding(
            padding: EdgeInsets.all(touch ? 12 : 0),
            child: Transform.translate(
              offset: Offset(touch ? -12 : 0, touch ? -12 : 0),
              child: Container(
                width: 20,
                height: 20,
                decoration: BoxDecoration(
                  color: background,
                  shape: BoxShape.circle,
                  border: Border.all(color: border),
                ),
                child: Icon(LucideIcons.x, size: 12, color: foreground),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// sonner's filled icons, drawn on a 20 unit grid: a disc (or triangle) with
/// its mark knocked out.
class _SonnerIcon extends StatelessWidget {
  const _SonnerIcon(this.type, this.color);

  final EcToastType type;
  final Color color;

  @override
  Widget build(BuildContext context) {
    if (type == EcToastType.loading) {
      return Padding(
        padding: const EdgeInsets.all(2),
        child: CircularProgressIndicator(strokeWidth: 1.5, color: color),
      );
    }
    return CustomPaint(
      size: const Size.square(20),
      painter: _IconPainter(type, color),
    );
  }
}

class _IconPainter extends CustomPainter {
  const _IconPainter(this.type, this.color);

  final EcToastType type;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    canvas
      ..scale(size.width / 20)
      ..saveLayer(Offset.zero & const Size.square(20), Paint());
    final fill = Paint()..color = color;
    if (type == EcToastType.warning) {
      canvas.drawPath(
        Path()
          ..moveTo(8.5, 3.2)
          ..quadraticBezierTo(10, 0.8, 11.5, 3.2)
          ..lineTo(17.9, 14.8)
          ..quadraticBezierTo(19.2, 17.2, 16.4, 17.2)
          ..lineTo(3.6, 17.2)
          ..quadraticBezierTo(0.8, 17.2, 2.1, 14.8)
          ..close(),
        fill,
      );
    } else {
      canvas.drawCircle(const Offset(10, 10), 8, fill);
    }
    final cut = Paint()
      ..blendMode = BlendMode.clear
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final dot = Paint()..blendMode = BlendMode.clear;
    switch (type) {
      case EcToastType.success:
        canvas.drawPath(
          Path()
            ..moveTo(6.6, 10.2)
            ..lineTo(8.9, 12.5)
            ..lineTo(13.4, 7.6),
          cut,
        );
      case EcToastType.info:
        canvas
          ..drawCircle(const Offset(10, 6.4), 1, dot)
          ..drawLine(const Offset(10, 9.2), const Offset(10, 13.8), cut);
      case EcToastType.error:
        canvas
          ..drawLine(const Offset(10, 6), const Offset(10, 10.6), cut)
          ..drawCircle(const Offset(10, 13.6), 1, dot);
      case EcToastType.warning:
        canvas
          ..drawLine(const Offset(10, 7.4), const Offset(10, 11.2), cut)
          ..drawCircle(const Offset(10, 14), 1, dot);
      default:
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_IconPainter old) =>
      old.type != type || old.color != color;
}
