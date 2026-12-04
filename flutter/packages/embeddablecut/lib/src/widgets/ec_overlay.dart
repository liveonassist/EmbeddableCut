// SPDX-License-Identifier: MIT
//
// Floating layers: what bits-ui's Popper does for the web's popovers, menus,
// selects and tooltips (place beside an anchor, flip to the side with room,
// shift into the window, limit the height to what's left), with
// tailwindcss-animate's entrance (fade, zoom from 95%, an 8px slide from the
// anchor) as a paint-only animation. Sheets are the compact-touch stand-in.

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../layout/window.dart';
import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';

enum EcSide { top, bottom, left, right }

enum EcAlign { start, center, end }

/// [anchor]'s bounds in the coordinates of [navigator]'s overlay.
Rect ecAnchorRect(BuildContext anchor, {NavigatorState? navigator}) {
  final box = anchor.findRenderObject()! as RenderBox;
  final overlay =
      (navigator ?? Navigator.of(anchor)).overlay!.context.findRenderObject()!
          as RenderBox;
  return MatrixUtils.transformRect(
    box.getTransformTo(overlay),
    Offset.zero & box.size,
  );
}

/// Lays [child] out beside [anchor], as floating-ui's `offset`, `flip`,
/// `shift` and `size` do, and plays [progress] as tailwindcss-animate's
/// `animate-in`/`animate-out` with `zoom-*-95` and `slide-in-from-*-2`:
/// in paint only, so the layer never relayouts while it moves.
class EcAnchored extends SingleChildRenderObjectWidget {
  const EcAnchored({
    super.key,
    required this.anchor,
    required this.progress,
    this.side = EcSide.bottom,
    this.align = EcAlign.center,
    this.sideOffset = 4,
    this.margin = EdgeInsets.zero,
    this.minWidth = 0,
    this.matchAnchorWidth = false,
    super.child,
  });

  final Rect anchor;
  final Animation<double> progress;
  final EcSide side;
  final EcAlign align;
  final double sideOffset;

  /// How close to the window's edges the layer may come.
  final EdgeInsets margin;
  final double minWidth;

  /// At least as wide as the anchor: a select's `min-w-[anchor-width]`.
  final bool matchAnchorWidth;

  @override
  RenderEcAnchored createRenderObject(BuildContext context) => RenderEcAnchored(
    anchor: anchor,
    progress: progress,
    side: side,
    align: align,
    sideOffset: sideOffset,
    margin: margin,
    minWidth: minWidth,
    matchAnchorWidth: matchAnchorWidth,
  );

  @override
  void updateRenderObject(BuildContext context, RenderEcAnchored renderObject) {
    renderObject
      ..anchor = anchor
      ..progress = progress
      ..side = side
      ..align = align
      ..sideOffset = sideOffset
      ..margin = margin
      ..minWidth = minWidth
      ..matchAnchorWidth = matchAnchorWidth;
  }
}

class RenderEcAnchored extends RenderShiftedBox {
  RenderEcAnchored({
    required this._anchor,
    required this._progress,
    required this._side,
    required this._align,
    required this._sideOffset,
    required this._margin,
    required this._minWidth,
    required this._matchAnchorWidth,
  }) : super(null);

  Rect _anchor;
  set anchor(Rect value) {
    if (value == _anchor) return;
    _anchor = value;
    markNeedsLayout();
  }

  Animation<double> _progress;
  set progress(Animation<double> value) {
    if (value == _progress) return;
    if (attached) _progress.removeListener(markNeedsPaint);
    _progress = value;
    if (attached) _progress.addListener(markNeedsPaint);
    markNeedsPaint();
  }

  EcSide _side;
  set side(EcSide value) {
    if (value == _side) return;
    _side = value;
    markNeedsLayout();
  }

  EcAlign _align;
  set align(EcAlign value) {
    if (value == _align) return;
    _align = value;
    markNeedsLayout();
  }

  double _sideOffset;
  set sideOffset(double value) {
    if (value == _sideOffset) return;
    _sideOffset = value;
    markNeedsLayout();
  }

  EdgeInsets _margin;
  set margin(EdgeInsets value) {
    if (value == _margin) return;
    _margin = value;
    markNeedsLayout();
  }

  double _minWidth;
  set minWidth(double value) {
    if (value == _minWidth) return;
    _minWidth = value;
    markNeedsLayout();
  }

  bool _matchAnchorWidth;
  set matchAnchorWidth(bool value) {
    if (value == _matchAnchorWidth) return;
    _matchAnchorWidth = value;
    markNeedsLayout();
  }

  /// The side the layer ended up on, after flipping.
  EcSide resolvedSide = EcSide.bottom;

  final _transformLayer = LayerHandle<TransformLayer>();

  @override
  bool get alwaysNeedsCompositing => child != null;

  @override
  void dispose() {
    _transformLayer.layer = null;
    super.dispose();
  }

  @override
  void attach(PipelineOwner owner) {
    super.attach(owner);
    _progress.addListener(markNeedsPaint);
  }

  @override
  void detach() {
    _progress.removeListener(markNeedsPaint);
    super.detach();
  }

  @override
  bool get sizedByParent => true;

  @override
  Size computeDryLayout(BoxConstraints constraints) => constraints.biggest;

  @override
  void performLayout() {
    final child = this.child;
    if (child == null) return;
    final bounds = _margin.deflateRect(Offset.zero & size);
    final vertical = _side == EcSide.top || _side == EcSide.bottom;
    double room(EcSide side) => math.max(0.0, switch (side) {
      EcSide.bottom => bounds.bottom - _anchor.bottom - _sideOffset,
      EcSide.top => _anchor.top - _sideOffset - bounds.top,
      EcSide.right => bounds.right - _anchor.right - _sideOffset,
      EcSide.left => _anchor.left - _sideOffset - bounds.left,
    });
    final opposite = switch (_side) {
      EcSide.bottom => EcSide.top,
      EcSide.top => EcSide.bottom,
      EcSide.right => EcSide.left,
      EcSide.left => EcSide.right,
    };
    final minWidth = math.min(
      bounds.width,
      math.max(_minWidth, _matchAnchorWidth ? _anchor.width : 0.0),
    );
    BoxConstraints within(double main) => vertical
        ? BoxConstraints(
            minWidth: minWidth,
            maxWidth: bounds.width,
            maxHeight: main,
          )
        : BoxConstraints(
            minWidth: math.min(minWidth, main),
            maxWidth: main,
            maxHeight: bounds.height,
          );

    final whole = vertical ? bounds.height : bounds.width;
    child.layout(within(whole), parentUsesSize: true);
    final natural = vertical ? child.size.height : child.size.width;
    var side = _side;
    if (natural > room(_side) && room(opposite) > room(_side)) side = opposite;
    if (natural > room(side)) {
      child.layout(within(room(side)), parentUsesSize: true);
    }
    resolvedSide = side;

    final c = child.size;
    double along(double start, double length, double extent) =>
        switch (_align) {
          EcAlign.start => start,
          EcAlign.center => start + (length - extent) / 2,
          EcAlign.end => start + length - extent,
        };
    var offset = switch (side) {
      EcSide.bottom => Offset(
        along(_anchor.left, _anchor.width, c.width),
        _anchor.bottom + _sideOffset,
      ),
      EcSide.top => Offset(
        along(_anchor.left, _anchor.width, c.width),
        _anchor.top - _sideOffset - c.height,
      ),
      EcSide.right => Offset(
        _anchor.right + _sideOffset,
        along(_anchor.top, _anchor.height, c.height),
      ),
      EcSide.left => Offset(
        _anchor.left - _sideOffset - c.width,
        along(_anchor.top, _anchor.height, c.height),
      ),
    };
    offset = Offset(
      offset.dx.clamp(
        bounds.left,
        math.max(bounds.left, bounds.right - c.width),
      ),
      offset.dy.clamp(
        bounds.top,
        math.max(bounds.top, bounds.bottom - c.height),
      ),
    );
    (child.parentData! as BoxParentData).offset = offset;
  }

  /// Where the layer grows from: the middle of the edge facing the anchor,
  /// toward the aligned end, as `--bits-*-transform-origin` puts it.
  Offset _origin(Size c) {
    final across = switch (_align) {
      EcAlign.start => 0.0,
      EcAlign.center => 0.5,
      EcAlign.end => 1.0,
    };
    return switch (resolvedSide) {
      EcSide.bottom => Offset(c.width * across, 0),
      EcSide.top => Offset(c.width * across, c.height),
      EcSide.right => Offset(0, c.height * across),
      EcSide.left => Offset(c.width, c.height * across),
    };
  }

  Matrix4 _transform() {
    final child = this.child!;
    final t = _progress.value;
    final entering = _progress.status != AnimationStatus.reverse;
    final slide = entering ? (1 - t) * EcMotion.overlaySlide : 0.0;
    final shift = switch (resolvedSide) {
      EcSide.bottom => Offset(0, -slide),
      EcSide.top => Offset(0, slide),
      EcSide.right => Offset(-slide, 0),
      EcSide.left => Offset(slide, 0),
    };
    final scale = EcMotion.overlayScale + (1 - EcMotion.overlayScale) * t;
    final origin = _origin(child.size);
    final at = (child.parentData! as BoxParentData).offset + shift;
    return Matrix4.identity()
      ..translateByDouble(at.dx + origin.dx, at.dy + origin.dy, 0, 1)
      ..scaleByDouble(scale, scale, 1, 1)
      ..translateByDouble(-origin.dx, -origin.dy, 0, 1);
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    final child = this.child;
    if (child == null) return;
    final opacity = (_progress.value.clamp(0.0, 1.0) * 255).round();
    if (opacity == 0) {
      layer = null;
      return;
    }
    layer = context.pushOpacity(
      offset,
      opacity,
      (context, offset) => _transformLayer.layer = context.pushTransform(
        needsCompositing,
        offset,
        _transform(),
        (context, offset) => context.paintChild(child, offset),
        oldLayer: _transformLayer.layer,
      ),
      oldLayer: layer as OpacityLayer?,
    );
  }

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) {
    final child = this.child;
    if (child == null) return false;
    return result.addWithPaintTransform(
      transform: _transform(),
      position: position,
      hitTest: (result, position) => child.hitTest(result, position: position),
    );
  }

  @override
  void applyPaintTransform(RenderBox child, Matrix4 transform) {
    transform.multiply(_transform());
  }
}

/// The floating layer's own look: `rounded-md border bg-popover
/// text-popover-foreground shadow-md`, with [padding] inside.
class EcFloatingSurface extends StatelessWidget {
  const EcFloatingSurface({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.width,
  });

  final Widget child;
  final EdgeInsets padding;
  final double? width;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    return Material(
      type: MaterialType.transparency,
      child: Container(
        width: width,
        padding: padding,
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: ec.colors.popover,
          borderRadius: BorderRadius.circular(ec.radii.md),
          border: Border.all(color: ec.colors.border),
          boxShadow: EcTailwind.shadowMd,
        ),
        child: DefaultTextStyle.merge(
          style: TextStyle(color: ec.colors.popoverForeground),
          child: IconTheme.merge(
            data: IconThemeData(color: ec.colors.popoverForeground),
            child: child,
          ),
        ),
      ),
    );
  }
}

/// A route for a layer anchored to [anchor]: dismissed by a tap outside,
/// Escape or back, like the web's popovers and menus.
class EcPopupRoute<T> extends PopupRoute<T> {
  EcPopupRoute({
    required this.anchor,
    required this.builder,
    required this.duration,
    this.side = EcSide.bottom,
    this.align = EcAlign.center,
    this.sideOffset = 4,
    this.minWidth = 0,
    this.matchAnchorWidth = false,
    this.label = 'Dismiss',
    this.themes,
    super.settings,
  });

  final Rect anchor;

  /// The opener's themes, so the layer draws as where it was opened from
  /// rather than as the navigator it's pushed on: [ecCaptureThemes].
  final CapturedThemes? themes;
  final WidgetBuilder builder;
  final Duration duration;
  final EcSide side;
  final EcAlign align;
  final double sideOffset;
  final double minWidth;
  final bool matchAnchorWidth;
  final String label;

  @override
  Color? get barrierColor => null;

  @override
  bool get barrierDismissible => true;

  @override
  String? get barrierLabel => label;

  @override
  Duration get transitionDuration => duration;

  @override
  Widget buildPage(
    BuildContext context,
    Animation<double> animation,
    Animation<double> secondaryAnimation,
  ) {
    final media = MediaQuery.of(context);
    return EcAnchored(
      anchor: anchor,
      progress: CurvedAnimation(
        parent: animation,
        curve: EcMotion.overlayCurve,
      ),
      side: side,
      align: align,
      sideOffset: sideOffset,
      minWidth: minWidth,
      matchAnchorWidth: matchAnchorWidth,
      margin: media.padding + EdgeInsets.only(bottom: media.viewInsets.bottom),
      child:
          themes?.wrap(Builder(builder: builder)) ?? Builder(builder: builder),
    );
  }
}

/// [from]'s themes (the editor's `Theme`, text style, icon theme), to carry
/// onto a route pushed on [navigator], which sits above them.
CapturedThemes ecCaptureThemes(BuildContext from, NavigatorState navigator) =>
    InheritedTheme.capture(from: from, to: navigator.context);

/// Opens [builder] beside [anchor] (a widget's context): the web's popover.
/// On a compact touch window it opens as a sheet instead.
Future<T?> showEcPopover<T>({
  required BuildContext anchor,
  required WidgetBuilder builder,
  EcSide side = EcSide.bottom,
  EcAlign align = EcAlign.center,
  double sideOffset = 4,
  double? width,
  EdgeInsets padding = const EdgeInsets.all(16),
  bool sheetWhenCompact = true,
}) {
  if (sheetWhenCompact && anchor.prefersSheets) {
    return showEcSheet<T>(
      context: anchor,
      builder: (context) => Padding(padding: padding, child: builder(context)),
    );
  }
  final navigator = Navigator.of(anchor);
  return navigator.push(
    EcPopupRoute<T>(
      anchor: ecAnchorRect(anchor, navigator: navigator),
      themes: ecCaptureThemes(anchor, navigator),
      duration: EcMotion.of(anchor, EcMotion.overlay),
      side: side,
      align: align,
      sideOffset: sideOffset,
      builder: (context) => EcFloatingSurface(
        width: width,
        padding: padding,
        child: builder(context),
      ),
    ),
  );
}

/// A trigger that opens [content] in a popover when pressed. [trigger] gets
/// the opener to call from its own button.
class EcPopover extends StatelessWidget {
  const EcPopover({
    super.key,
    required this.trigger,
    required this.content,
    this.side = EcSide.bottom,
    this.align = EcAlign.center,
    this.width,
  });

  final Widget Function(BuildContext context, VoidCallback open) trigger;
  final WidgetBuilder content;
  final EcSide side;
  final EcAlign align;
  final double? width;

  @override
  Widget build(BuildContext context) => Builder(
    builder: (anchor) => trigger(
      anchor,
      () => showEcPopover<void>(
        anchor: anchor,
        builder: content,
        side: side,
        align: align,
        width: width,
      ),
    ),
  );
}

/// A sheet from the bottom of the window, drawn in the editor's tokens: the
/// compact-touch form of popovers, selects and panels. The web has none, so
/// its look is the popover's, with `--ease-drawer` for the slide.
Future<T?> showEcSheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  String? title,
  bool scrollControlled = true,
}) {
  final ec = context.ec;
  final radius = Radius.circular(ec.radii.lg);
  return showModalBottomSheet<T>(
    context: context,
    useRootNavigator: true,
    isScrollControlled: scrollControlled,
    useSafeArea: true,
    showDragHandle: true,
    backgroundColor: ec.colors.popover,
    barrierColor: ecBlack.withValues(alpha: 0.5),
    elevation: 0,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: radius),
      side: BorderSide(color: ec.colors.border),
    ),
    sheetAnimationStyle: AnimationStyle(
      duration: EcMotion.of(context, EcMotion.sheet),
      reverseDuration: EcMotion.of(context, EcMotion.sheet),
      curve: EcMotion.sheetCurve,
      reverseCurve: EcMotion.sheetCurve.flipped,
    ),
    builder: (context) => _SheetBody(title: title, child: builder(context)),
  );
}

class _SheetBody extends StatelessWidget {
  const _SheetBody({required this.child, this.title});

  final Widget child;
  final String? title;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final bottom = MediaQuery.paddingOf(context).bottom;
    return Theme(
      data: Theme.of(context).copyWith(
        bottomSheetTheme: BottomSheetThemeData(
          dragHandleColor: ec.colors.mutedForeground.withValues(alpha: 0.5),
          dragHandleSize: const Size(36, 4),
        ),
      ),
      child: DefaultTextStyle.merge(
        style: TextStyle(color: ec.colors.popoverForeground),
        child: Padding(
          padding: EdgeInsets.only(bottom: bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (title != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  child: Text(
                    title!,
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
              Flexible(child: child),
            ],
          ),
        ),
      ),
    );
  }
}
