// SPDX-License-Identifier: MIT
//
// The ruler and the tracks, and every pointer on them. One state machine
// over raw pointer events, so the timeline decides itself what a touch
// means: on a mouse, the web's gestures as they are (timeline-content,
// timeline-markers, the clip's pointer handlers); on touch, a pan scrolls,
// two fingers zoom, a short hold picks a clip up, the selection's handles
// trim, and a hold that doesn't move opens the menu.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../engine/engine_state.dart';
import '../../i18n/strings.dart';
import '../../layout/window.dart';
import '../../models/project.dart';
import '../../models/timeline.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/type.dart';
import '../../widgets/ec_menu.dart';
import '../../widgets/ec_overlay.dart';
import 'signal_repaint.dart';
import 'timeline_math.dart';
import 'timeline_menus.dart';
import 'timeline_painters.dart';
import 'timeline_services.dart';
import 'timeline_session.dart';
import 'timeline_style.dart';
import 'timeline_viewport.dart';

/// What lies under a point of the surface.
class TimelineHit {
  const TimelineHit({
    this.ruler = false,
    this.marker,
    this.section,
    this.track,
    this.item,
    this.itemRect,
    this.intent,
    this.transition,
    this.labelRow = false,
    this.io,
    this.fadeIn,
    this.volume = false,
    this.transitionLeftEdge,
    this.breaksTransition = false,
  });

  final bool ruler;
  final Marker? marker;
  final TrackSection? section;
  final Track? track;
  final TimelineItem? item;

  /// The item's rect on screen, tracks-area coordinates.
  final Rect? itemRect;
  final TrimIntent? intent;
  final Transition? transition;

  /// In the clip's label row: a slide, not a slip, in trim-edit.
  final bool labelRow;

  /// The ruler's IO lane: `in` or `out` handle, or the `range` between.
  final String? io;

  /// A fade handle: true for the fade in, false for the fade out.
  final bool? fadeIn;

  /// An audio clip's volume line.
  final bool volume;

  /// A transition's resize edge: true for its left, false for its right.
  final bool? transitionLeftEdge;

  /// A select-tool trim of an edge under a transition, which removes it.
  final bool breaksTransition;
}

enum _Mode {
  idle,
  pending,
  scroll,
  pinch,
  scrub,
  edit,
  marquee,
  marker,
  divider,
}

class TimelineSurface extends StatefulWidget {
  const TimelineSurface({super.key, required this.timeline});

  final TimelineServices timeline;

  @override
  State<TimelineSurface> createState() => _TimelineSurfaceState();
}

class _TimelineSurfaceState extends State<TimelineSurface>
    with SingleTickerProviderStateMixin {
  TimelineServices get t => widget.timeline;
  TimelineViewport get viewport => t.viewport;
  TimelineSession get session => t.session;
  EngineState get engine => t.engine;

  late final Ticker _ticker = createTicker(_tick);
  Duration _lastTick = Duration.zero;

  // The pointers down, and what the first one is doing.
  final _pointers = <int, Offset>{};
  var _mode = _Mode.idle;
  int? _primary;
  PointerDeviceKind _kind = PointerDeviceKind.mouse;
  Offset _down = Offset.zero;
  Offset _last = Offset.zero;
  double _downScrollX = 0;
  TimelineHit _hit = const TimelineHit();
  Timer? _hold;
  var _held = false;
  VelocityTracker? _velocity;
  TrackKind? _scrollSection;
  var _secondaryDown = false;

  // Pinch.
  double _pinchDistance = 0;
  double _pinchLevel = 1;

  // Momentum: the wheel's smoothed velocity, a touch's fling.
  double _wheelVelocity = 0;
  double _wheelVerticalVelocity = 0;
  TrackKind? _wheelSection;
  Duration? _lastWheel;
  FrictionSimulation? _flingX;
  FrictionSimulation? _flingY;
  Duration _flingStart = Duration.zero;
  double _flingOriginX = 0;
  double _flingOriginY = 0;

  /// The pointer near an edge during a drag scrolls the timeline under it.
  double _edgeVelocity = 0;

  int? _lastSnapFrame;
  final _cursor = signal<MouseCursor>(MouseCursor.defer);

  bool get _touch =>
      _kind != PointerDeviceKind.mouse && _kind != PointerDeviceKind.trackpad;

  double get _ruler => TimelineMetrics.rulerHeight;

  @override
  void dispose() {
    _hold?.cancel();
    _ticker.dispose();
    super.dispose();
  }

  // --- geometry ----------------------------------------------------------

  TimelineHit _hitTest(Offset p, {required bool touch}) {
    if (p.dy < _ruler) {
      // io-range-handle: an 18px hit centered on each point, reaching 6px
      // below the lane; the strip between them drags the range.
      final lane = TimelineMetrics.ioLaneHeight;
      if (p.dy < lane + (touch ? 12 : 6)) {
        final inPoint = engine.inPoint.peek();
        final outPoint = engine.outPoint.peek();
        final reach = touch ? EcDensity.touchTarget / 2 : 9.0;
        if (outPoint != null &&
            (p.dx - viewport.frameToScreen(outPoint)).abs() <= reach) {
          return const TimelineHit(ruler: true, io: 'out');
        }
        if (inPoint != null &&
            (p.dx - viewport.frameToScreen(inPoint)).abs() <= reach) {
          return const TimelineHit(ruler: true, io: 'in');
        }
      }
      final markers = engine.markers.peek();
      if (p.dy < 16) {
        for (final marker in markers.reversed) {
          final x = viewport.frameToScreen(marker.frame);
          if ((p.dx - x).abs() <= (touch ? 16 : 10)) {
            return TimelineHit(ruler: true, marker: marker);
          }
        }
      }
      final inPoint = engine.inPoint.peek();
      final outPoint = engine.outPoint.peek();
      if (p.dy < TimelineMetrics.ioLaneHeight &&
          inPoint != null &&
          outPoint != null &&
          p.dx > viewport.frameToScreen(inPoint) &&
          p.dx < viewport.frameToScreen(outPoint)) {
        return const TimelineHit(ruler: true, io: 'range');
      }
      return const TimelineHit(ruler: true);
    }
    final y = p.dy - _ruler;
    for (final section in viewport.sections.peek()) {
      if (y < section.top || y >= section.top + section.height) continue;
      final row = section.rowAt(y - section.top);
      if (row == null) return TimelineHit(section: section);
      final track = row.track;
      final rowTop = section.top + row.top - section.scrollY;
      final contentX = p.dx + viewport.scrollX.peek();
      final items = engine.itemsByTrack.peek()[track.id] ?? const [];
      final selected = engine.selectedItemIdSet.peek();
      final tool = engine.activeTool.peek();

      // Transitions sit over the cut, below the label row; their middle
      // 24px passes through to the clip edges (`CUT_PASS_THROUGH_ZONE`).
      if (trackKindOf(track) != TrackKind.audio &&
          y - rowTop > TimelineMetrics.clipLabelRowHeight + 1) {
        final byId = engine.items.peek();
        for (final transition in engine.transitions.peek()) {
          if (transition.trackId != track.id) continue;
          final left = byId[transition.leftClipId];
          final right = byId[transition.rightClipId];
          if (left == null || right == null) continue;
          final (x, w) = transitionBridgeRect(
            left,
            right,
            transition,
            viewport.frameToX,
          );
          final cut = viewport.frameToX(
            (left.end - right.from).abs() <= 1 ? right.from : left.end,
          );
          if (contentX < x || contentX > x + w) continue;
          // transition-item's `w-2` resize edges, where there's slack.
          final edge = touch ? 16.0 : 8.0;
          final alignment = transition.alignment.clamp(0.0, 1.0);
          bool? leftEdge;
          if (alignment > 0 && contentX - x <= edge) leftEdge = true;
          if (alignment < 1 && x + w - contentX <= edge) leftEdge = false;
          if (leftEdge != null || (contentX - cut).abs() > 12) {
            return TimelineHit(
              section: section,
              track: track,
              transition: transition,
              transitionLeftEdge: leftEdge,
            );
          }
        }
      }

      // A selected clip's handles reach out past it on touch.
      final reach = touch ? EcDensity.touchTarget / 2 : 0.0;
      TimelineItem? found;
      for (final item in items) {
        final x = viewport.frameToX(item.from);
        final w = viewport.frameToX(item.durationInFrames);
        final extra = reach > 0 && selected.contains(item.id) ? reach : 0.0;
        if (contentX >= x - extra && contentX < x + w + extra) {
          // Prefer the clip the point is actually inside.
          if (found == null || (contentX >= x && contentX < x + w)) {
            found = item;
          }
        }
      }
      if (found == null) {
        return TimelineHit(section: section, track: track);
      }
      final x = viewport.frameToScreen(found.from);
      final w = viewport.frameToX(found.durationInFrames);
      final rect = Rect.fromLTWH(x, rowTop + 1, w, track.height - 2);
      final labelRow = y - rowTop <= TimelineMetrics.clipLabelRowHeight + 1;
      if (!track.locked && tool == EditTool.select) {
        final handles = _envelopeHit(found, rect, p, touch: touch);
        if (handles != null) {
          return TimelineHit(
            section: section,
            track: track,
            item: found,
            itemRect: rect,
            labelRow: labelRow,
            fadeIn: handles.fadeIn,
            volume: handles.volume,
          );
        }
      }
      TrimIntent? intent;
      var breaks = false;
      if (!track.locked &&
          (tool == EditTool.select ||
              tool == EditTool.trimEdit ||
              tool == EditTool.rateStretch)) {
        if (touch) {
          if (selected.contains(found.id)) {
            final zone = math.min(EcDensity.touchTarget / 2, w / 3);
            if ((p.dx - x).abs() <= zone) intent = TrimIntent.trimStart;
            if ((p.dx - (x + w)).abs() <= zone) intent = TrimIntent.trimEnd;
            if (intent != null && tool == EditTool.trimEdit) {
              intent = intent.isStart
                  ? TrimIntent.rippleStart
                  : TrimIntent.rippleEnd;
            }
            if (intent != null && tool == EditTool.select) {
              breaks = session
                  .transitionsAt(found, start: intent.isStart)
                  .isNotEmpty;
            }
          }
        } else if (tool == EditTool.rateStretch) {
          final local = p.dx - x;
          if (local <= 12) intent = TrimIntent.trimStart;
          if (local >= w - 12) intent = TrimIntent.trimEnd;
        } else {
          (intent, breaks) = _edgeIntent(found, p.dx - x, w, tool);
        }
      }
      return TimelineHit(
        section: section,
        track: track,
        item: found,
        itemRect: rect,
        intent: intent,
        labelRow: labelRow,
        breaksTransition: breaks,
      );
    }
    return const TimelineHit();
  }

  /// A fade handle or the volume line under [p], on a clip the select tool
  /// points at: handles show on the selection, or under a mouse.
  ({bool? fadeIn, bool volume})? _envelopeHit(
    TimelineItem item,
    Rect rect,
    Offset p, {
    required bool touch,
  }) {
    final audio = item.type == ItemType.audio;
    if (!audio && !hasVisualFades(item)) return null;
    final inner = rect.deflate(1);
    final selected = engine.selectedItemIdSet.peek().contains(item.id);
    final y = p.dy - _ruler;
    // `@min-[44px]:pointer-events-auto`
    if (inner.width >= 44 && (selected || !touch)) {
      final fps = viewport.fps.peek();
      final fadeIn = audio
          ? item.audioFadeIn
          : (item.json['fadeIn'] as num?)?.toDouble() ?? 0;
      final fadeOut = audio
          ? item.audioFadeOut
          : (item.json['fadeOut'] as num?)?.toDouble() ?? 0;
      final top = inner.top + TimelineMetrics.clipLabelRowHeight + 3;
      // `before:-inset-[9px]` around a 10px handle; a finger gets 44.
      final reach = touch ? EcDensity.touchTarget / 2 : 14.0;
      for (final isIn in [true, false]) {
        final ratio = fadeRatio(
          isIn ? fadeIn : fadeOut,
          fps,
          item.durationInFrames,
        );
        final x = inner.left + (isIn ? ratio : 1 - ratio) * inner.width;
        if ((p.dx - x).abs() <= reach && (y - top).abs() <= reach) {
          return (fadeIn: isIn, volume: false);
        }
      }
    }
    if (audio && inner.height > TimelineMetrics.clipLabelRowHeight) {
      final top = inner.top + TimelineMetrics.clipLabelRowHeight;
      final height = inner.bottom - top;
      final line = top + volumeLineY(item.volume, 100) / 100 * height;
      // The line's `h-2` band; wider for a finger.
      if ((y - line).abs() <= (touch ? 10 : 4) &&
          p.dx >= inner.left &&
          p.dx <= inner.right) {
        return (fadeIn: null, volume: true);
      }
    }
    return null;
  }

  (TrimIntent?, bool) _edgeIntent(
    TimelineItem item,
    double x,
    double w,
    EditTool tool,
  ) {
    final byId = engine.items.peek();
    final transitions = engine.transitions.peek();
    final (left, right) = editNeighbors(
      item,
      engine.itemsByTrack.peek()[item.trackId] ?? const [],
      transitions,
      byId,
    );
    final intent = smartTrimIntent(
      x: x,
      width: w,
      hasLeftNeighbor: left != null,
      hasRightNeighbor: right != null,
      hasStartBridge: transitions.any((tr) => tr.rightClipId == item.id),
      hasEndBridge: transitions.any((tr) => tr.leftClipId == item.id),
      preferRipple: tool == EditTool.trimEdit,
    );
    // The select tool trims a bridged edge through its transition, which
    // goes (`shouldDestroyTransitionAtHandle`).
    if (tool == EditTool.select && intent != null && intent.isRipple) {
      return (intent.isStart ? TrimIntent.trimStart : TrimIntent.trimEnd, true);
    }
    return (intent, false);
  }

  /// The lane under a tracks-area y, for a drag across tracks.
  String? _laneAt(double y) {
    for (final section in viewport.sections.peek()) {
      if (y < section.top || y >= section.top + section.height) continue;
      return section.rowAt(y - section.top)?.track.id;
    }
    return null;
  }

  int _frameAt(double screenX) => viewport
      .xToFrame(screenX + viewport.scrollX.peek())
      .clamp(0, viewport.maxFrame.peek());

  // --- pointers ----------------------------------------------------------

  void _onDown(PointerDownEvent e) {
    _pointers[e.pointer] = e.localPosition;
    if (_pointers.length == 2 &&
        (_mode == _Mode.pending || _mode == _Mode.scroll) &&
        e.kind == PointerDeviceKind.touch) {
      _startPinch();
      return;
    }
    if (_pointers.length > 1) return;
    _stopMomentum();
    _primary = e.pointer;
    _kind = e.kind;
    _down = e.localPosition;
    _last = e.localPosition;
    _downScrollX = viewport.scrollX.peek();
    _held = false;
    _velocity = VelocityTracker.withKind(e.kind);
    _hit = _hitTest(e.localPosition, touch: _touch);
    _secondaryDown = e.buttons & kSecondaryButton != 0;

    if (_secondaryDown) {
      _mode = _Mode.idle;
      _contextMenu(e.position, e.localPosition, _hit);
      return;
    }
    if (e.buttons & kMiddleMouseButton != 0) {
      _mode = _Mode.scroll;
      _scrollSection = _hit.section?.kind;
      return;
    }

    final hit = _hit;
    if (hit.ruler && hit.io != null) {
      if (_touch) {
        _mode = _Mode.pending;
      } else {
        _beginEdit(session.beginInOut(hit.io!));
      }
      return;
    }
    if (hit.ruler) {
      if (hit.marker != null) {
        _mode = _Mode.marker;
        unawaited(session.selectMarker(hit.marker!.id).catchError((_) {}));
        return;
      }
      _mode = _Mode.scrub;
      if (engine.selectedMarkerId.peek() != null) {
        unawaited(session.selectMarker(null).catchError((_) {}));
      }
      session.beginScrub(_frameAt(e.localPosition.dx));
      return;
    }

    final item = hit.item;
    final tool = engine.activeTool.peek();
    if (_handleGesture(hit) != null) {
      // A mouse takes a handle on the press; a finger once it moves.
      if (_touch) {
        _mode = _Mode.pending;
      } else {
        _beginEdit(_handleGesture(hit)!());
      }
      return;
    }
    if (!_touch && item != null && !session.isLocked(item)) {
      // A mouse starts edge and tool gestures on the press, as the web.
      if (hit.intent != null &&
          (tool == EditTool.select || tool == EditTool.trimEdit)) {
        _beginTrim(item, hit.intent!, breaks: hit.breaksTransition);
        return;
      }
      if (tool == EditTool.rateStretch && isRateStretchable(item)) {
        _beginEdit(
          session.beginStretch(item, startHandle: hit.intent?.isStart ?? false),
        );
        return;
      }
    }
    if (_touch &&
        item != null &&
        hit.intent != null &&
        !session.isLocked(item)) {
      // A finger on a selected clip's handle trims (or stretches) at once.
      _mode = _Mode.pending;
      return;
    }
    _mode = _Mode.pending;
    if (_touch) {
      _hold = Timer(const Duration(milliseconds: 260), _onHold);
    }
  }

  void _onMove(PointerMoveEvent e) {
    if (!_pointers.containsKey(e.pointer)) return;
    _pointers[e.pointer] = e.localPosition;
    if (_mode == _Mode.pinch) {
      _updatePinch();
      return;
    }
    if (e.pointer != _primary) return;
    _velocity?.addPosition(e.timeStamp, e.localPosition);
    final p = e.localPosition;
    final delta = p - _last;
    _last = p;
    switch (_mode) {
      case _Mode.pending:
        _pendingMove(p);
      case _Mode.scroll:
        viewport.scrollBy(-delta.dx);
        if (_scrollSection != null) {
          viewport.scrollSectionBy(_scrollSection!, -delta.dy);
        }
      case _Mode.scrub:
        session.updateScrub(_frameAt(p.dx));
        _edgeScroll(p.dx);
      case _Mode.edit:
        _updateEdit();
        _edgeScroll(p.dx);
      case _Mode.marquee:
        _updateMarquee();
        _edgeScroll(p.dx);
      case _Mode.marker:
        // Markers move on release; nothing to preview but the skim.
        break;
      case _Mode.idle || _Mode.pinch || _Mode.divider:
        break;
    }
  }

  /// What a press on a handle starts: an in or out point, a transition's
  /// edge, a fade, the volume line.
  TimelineGesture Function()? _handleGesture(TimelineHit hit) {
    final item = hit.item;
    if (hit.io != null) return () => session.beginInOut(hit.io!);
    final transition = hit.transition;
    final leftEdge = hit.transitionLeftEdge;
    if (transition != null && leftEdge != null) {
      return () {
        unawaited(session.selectTransition(transition.id).catchError((_) {}));
        return session.beginTransitionResize(transition, leftEdge: leftEdge);
      };
    }
    final rect = hit.itemRect;
    if (item == null || rect == null || session.isLocked(item)) return null;
    final fadeIn = hit.fadeIn;
    if (fadeIn != null) {
      return () => session.beginFade(
        item,
        fadeIn: fadeIn,
        startOffset: _down.dx - rect.left - 1,
      );
    }
    if (hit.volume) {
      return () => session.beginVolume(
        item,
        height: rect.height - 2 - TimelineMetrics.clipLabelRowHeight,
      );
    }
    return null;
  }

  void _pendingMove(Offset p) {
    final moved = p - _down;
    final hit = _hit;
    final item = hit.item;
    final tool = engine.activeTool.peek();
    if (_touch && _handleGesture(hit) != null) {
      if (moved.distance > 4) {
        _hold?.cancel();
        _beginEdit(_handleGesture(hit)!());
        _updateEdit();
      }
      return;
    }
    if (_touch) {
      if (_held) {
        if (moved.distance > 4) _startHeldDrag();
        return;
      }
      if (item != null && hit.intent != null && moved.dx.abs() > 4) {
        _hold?.cancel();
        if (tool == EditTool.rateStretch) {
          _beginEdit(
            session.beginStretch(item, startHandle: hit.intent!.isStart),
          );
        } else {
          _beginTrim(item, hit.intent!, breaks: hit.breaksTransition);
        }
        _updateEdit();
        return;
      }
      if (moved.distance > kTouchSlop) {
        _hold?.cancel();
        _mode = _Mode.scroll;
        _scrollSection = hit.section?.kind;
        viewport.scrollBy(-moved.dx);
        if (_scrollSection != null) {
          viewport.scrollSectionBy(_scrollSection!, -moved.dy);
        }
      }
      return;
    }
    if (moved.distance <= TimelineMetrics.dragThreshold) return;
    if (item == null) {
      if (hit.transition == null) {
        _mode = _Mode.marquee;
        _updateMarquee();
      }
      return;
    }
    if (session.isLocked(item)) return;
    switch (tool) {
      case EditTool.select:
        _beginMove(item);
      case EditTool.trimEdit:
        if (isMediaItem(item)) {
          _beginEdit(
            hit.labelRow ? session.beginSlide(item) : session.beginSlip(item),
          );
        }
      case EditTool.slip:
        if (isMediaItem(item)) _beginEdit(session.beginSlip(item));
      case EditTool.slide:
        if (isMediaItem(item)) _beginEdit(session.beginSlide(item));
      case EditTool.razor || EditTool.rateStretch:
        return;
    }
    if (_mode == _Mode.edit) _updateEdit();
  }

  /// A finger held still: pick the clip up (or open the menu on release).
  void _onHold() {
    if (_mode != _Mode.pending) return;
    final item = _hit.item;
    if (item == null || session.isLocked(item)) {
      _held = true;
      unawaited(HapticFeedback.mediumImpact());
      return;
    }
    _held = true;
    unawaited(HapticFeedback.mediumImpact());
    if (!engine.selectedItemIdSet.peek().contains(item.id)) {
      unawaited(session.selectItem(item).catchError((_) {}));
    }
  }

  void _startHeldDrag() {
    final item = _hit.item;
    if (item == null || session.isLocked(item)) {
      _mode = _Mode.scroll;
      _scrollSection = _hit.section?.kind;
      return;
    }
    final tool = engine.activeTool.peek();
    switch (tool) {
      case EditTool.trimEdit when isMediaItem(item):
        _beginEdit(
          _hit.labelRow ? session.beginSlide(item) : session.beginSlip(item),
        );
      case EditTool.slip when isMediaItem(item):
        _beginEdit(session.beginSlip(item));
      case EditTool.slide when isMediaItem(item):
        _beginEdit(session.beginSlide(item));
      case EditTool.rateStretch when isRateStretchable(item):
        _beginEdit(session.beginStretch(item, startHandle: false));
      default:
        _beginMove(item);
    }
    _updateEdit();
  }

  void _beginMove(TimelineItem item) {
    // The web's mousedown selects an unselected clip before it moves.
    if (!engine.selectedItemIdSet.peek().contains(item.id)) {
      unawaited(session.selectItem(item).catchError((_) {}));
    }
    _beginEdit(
      session.beginMove(
        item,
        duplicate: HardwareKeyboard.instance.isAltPressed,
      ),
    );
  }

  void _beginTrim(TimelineItem item, TrimIntent intent, {bool breaks = false}) {
    if (breaks) {
      _beginEdit(session.beginTrim(item, intent, breakTransition: true));
      return;
    }
    // Alt forces a roll, Shift a ripple, on a plain trim
    // (`resolveTrimEditModes`).
    final keyboard = HardwareKeyboard.instance;
    var resolved = intent;
    if (intent == TrimIntent.trimStart || intent == TrimIntent.trimEnd) {
      if (keyboard.isShiftPressed) {
        resolved = intent.isStart
            ? TrimIntent.rippleStart
            : TrimIntent.rippleEnd;
      } else if (keyboard.isAltPressed) {
        resolved = intent.isStart ? TrimIntent.rollStart : TrimIntent.rollEnd;
      }
    }
    _beginEdit(session.beginTrim(item, resolved));
  }

  void _beginEdit(TimelineGesture gesture) {
    _hold?.cancel();
    _mode = _Mode.edit;
    _lastSnapFrame = null;
    session.setHover(null);
  }

  void _updateEdit() {
    final gesture = session.gesture;
    if (gesture == null) return;
    final dx = (_last.dx + viewport.scrollX.peek()) - (_down.dx + _downScrollX);
    gesture.update(
      dx,
      trackId: _laneAt(_last.dy - _ruler),
      alt: HardwareKeyboard.instance.isAltPressed,
      dy: _last.dy - _down.dy,
    );
    final snap = session.snapFrame.peek();
    if (snap != null && snap != _lastSnapFrame && _touch) {
      unawaited(HapticFeedback.selectionClick());
    }
    _lastSnapFrame = snap;
  }

  void _updateMarquee() {
    final scrollDelta = viewport.scrollX.peek() - _downScrollX;
    final a = Offset(_down.dx - scrollDelta, _down.dy - _ruler);
    final b = Offset(_last.dx, _last.dy - _ruler);
    session.marquee.value = (
      left: math.min(a.dx, b.dx),
      top: math.max(0, math.min(a.dy, b.dy)),
      right: math.max(a.dx, b.dx),
      bottom: math.max(a.dy, b.dy),
    );
  }

  Future<void> _finishMarquee() async {
    final rect = session.marquee.peek();
    session.marquee.value = null;
    if (rect == null) return;
    final from = viewport.xToFrame(rect.left + viewport.scrollX.peek());
    final to = viewport.xToFrame(rect.right + viewport.scrollX.peek());
    final tracks = <String>{};
    for (final section in viewport.sections.peek()) {
      for (final row in section.rows) {
        final top = section.top + row.top - section.scrollY;
        if (top < rect.bottom && top + row.track.height > rect.top) {
          tracks.add(row.track.id);
        }
      }
    }
    final ids = session.itemsIn(from, to, tracks);
    final keyboard = HardwareKeyboard.instance;
    if (keyboard.isShiftPressed ||
        keyboard.isMetaPressed ||
        keyboard.isControlPressed) {
      await session.selectItems(
        {...engine.selectedItemIds.peek(), ...ids}.toList(),
      );
    } else {
      await session.selectItems(ids);
    }
  }

  void _onUp(PointerUpEvent e) =>
      _release(e.pointer, e.position, cancelled: false);

  void _onCancel(PointerCancelEvent e) =>
      _release(e.pointer, e.position, cancelled: true);

  void _release(int pointer, Offset global, {required bool cancelled}) {
    _pointers.remove(pointer);
    if (_mode == _Mode.pinch) {
      if (_pointers.isEmpty) _mode = _Mode.idle;
      return;
    }
    if (pointer != _primary) return;
    _hold?.cancel();
    _edgeVelocity = 0;
    final mode = _mode;
    _mode = _Mode.idle;
    _primary = null;
    if (cancelled) {
      if (mode == _Mode.edit) session.cancelGesture();
      if (mode == _Mode.scrub) unawaited(session.endScrub());
      session.marquee.value = null;
      return;
    }
    switch (mode) {
      case _Mode.pending:
        if (_held) {
          // Held without moving: the menu.
          _contextMenu(global, _down, _hit);
        } else {
          _tap();
        }
      case _Mode.scroll:
        _fling();
      case _Mode.scrub:
        unawaited(session.endScrub());
      case _Mode.edit:
        final gesture = session.gesture;
        unawaited(session.endGesture().catchError((_) {}));
        if ((_last - _down).distance <= TimelineMetrics.dragThreshold) {
          _doubleTapReset(gesture);
        }
      case _Mode.marquee:
        unawaited(_finishMarquee().catchError((_) {}));
      case _Mode.marker:
        final marker = _hit.marker;
        if (marker != null && (_last - _down).distance > 3) {
          unawaited(
            t
                .invoke('timeline.updateMarker', [
                  marker.id,
                  {'frame': _frameAt(_last.dx)},
                ])
                .catchError((_) => null),
          );
        }
      case _Mode.idle || _Mode.pinch || _Mode.divider:
        break;
    }
  }

  DateTime? _lastHandleTap;
  String? _lastHandleKey;

  /// A double click on a fade handle or the volume line resets it.
  void _doubleTapReset(TimelineGesture? gesture) {
    final key = switch (gesture) {
      FadeGesture(:final item, :final fadeIn) => '${item.id}:fade:$fadeIn',
      VolumeGesture(:final item) => '${item.id}:volume',
      _ => null,
    };
    if (key == null) return;
    final now = DateTime.now();
    final again =
        _lastHandleKey == key &&
        _lastHandleTap != null &&
        now.difference(_lastHandleTap!) < kDoubleTapTimeout;
    _lastHandleKey = again ? null : key;
    _lastHandleTap = again ? null : now;
    if (!again) return;
    switch (gesture) {
      case FadeGesture(:final item, :final fadeIn):
        unawaited(session.resetFade(item, fadeIn: fadeIn).catchError((_) {}));
      case VolumeGesture(:final item):
        unawaited(session.resetVolume(item).catchError((_) {}));
      default:
        break;
    }
  }

  /// A click or tap that didn't move.
  void _tap() {
    final hit = _hit;
    final item = hit.item;
    final keyboard = HardwareKeyboard.instance;
    if (hit.transition != null) {
      unawaited(
        session.selectTransition(hit.transition!.id).catchError((_) {}),
      );
      return;
    }
    if (item == null) {
      if (hit.track != null || hit.section != null) {
        unawaited(session.clearSelection().catchError((_) {}));
      }
      return;
    }
    if (session.isLocked(item)) return;
    final tool = engine.activeTool.peek();
    if (tool == EditTool.razor) {
      unawaited(
        session
            .razor(
              item,
              _down.dx + viewport.scrollX.peek(),
              snap: keyboard.isShiftPressed,
            )
            .catchError((_) {}),
      );
      return;
    }
    unawaited(
      session
          .selectItem(
            item,
            toggle: keyboard.isMetaPressed || keyboard.isControlPressed,
          )
          .catchError((_) {}),
    );
  }

  void _contextMenu(Offset global, Offset local, TimelineHit hit) {
    final controller = context.editor;
    List<EcMenuEntry> entries;
    final item = hit.item;
    if (item != null) {
      if (session.isLocked(item)) return;
      if (!engine.selectedItemIdSet.peek().contains(item.id)) {
        unawaited(session.selectItem(item).catchError((_) {}));
      }
      final rect = hit.itemRect;
      entries = clipMenu(
        t,
        controller,
        item,
        closerToStart: rect == null || local.dx < rect.center.dx,
      );
    } else if (hit.transition != null) {
      final id = hit.transition!.id;
      unawaited(session.selectTransition(id).catchError((_) {}));
      entries = [
        EcMenuItem(
          label: 'Remove Transition',
          icon: LucideIcons.trash2,
          onSelected: () => unawaited(
            t.invoke('timeline.removeTransition', [id]).catchError((_) => null),
          ),
        ),
      ];
    } else if (hit.track != null) {
      entries = gapMenu(
        t,
        controller,
        trackId: hit.track!.id,
        frame: _frameAt(local.dx),
      );
    } else {
      return;
    }
    if (entries.isEmpty) return;
    final overlay =
        Navigator.of(context).overlay!.context.findRenderObject()! as RenderBox;
    final at = overlay.globalToLocal(global);
    unawaited(
      showEcMenu(
        context: context,
        anchor: Rect.fromLTWH(at.dx, at.dy, 0, 0),
        entries: entries,
        kind: EcMenuKind.context,
        side: EcSide.right,
        align: EcAlign.start,
        sideOffset: 2,
      ),
    );
  }

  // --- hover (pointer only) ------------------------------------------------

  void _onHover(PointerHoverEvent e) {
    if (e.kind != PointerDeviceKind.mouse) return;
    _kind = e.kind;
    final hit = _hitTest(e.localPosition, touch: false);
    final tool = engine.activeTool.peek();
    if (hit.transition != null) {
      session.setHover(TimelineHover('transition:${hit.transition!.id}', null));
    } else if (hit.item != null && !session.isLocked(hit.item!)) {
      session.setHover(TimelineHover(hit.item!.id, hit.intent));
    } else {
      session.setHover(null);
    }
    _cursor.value = switch (hit) {
      TimelineHit(io: 'range') => SystemMouseCursors.move,
      TimelineHit(io: _?) => SystemMouseCursors.resizeColumn,
      TimelineHit(transitionLeftEdge: _?) => SystemMouseCursors.resizeLeftRight,
      TimelineHit(fadeIn: _?) => SystemMouseCursors.resizeLeftRight,
      TimelineHit(volume: true) => SystemMouseCursors.resizeUpDown,
      TimelineHit(ruler: true, marker: _?) => SystemMouseCursors.grab,
      TimelineHit(ruler: true) => SystemMouseCursors.resizeLeftRight,
      TimelineHit(item: _?) when tool == EditTool.razor =>
        SystemMouseCursors.precise,
      TimelineHit(item: _?, intent: _?) => SystemMouseCursors.resizeLeftRight,
      TimelineHit(item: _?) when tool == EditTool.rateStretch =>
        SystemMouseCursors.precise,
      _ => MouseCursor.defer,
    };
    // The skim: the preview follows the pointer while paused.
    if (!engine.isPlaying.peek()) {
      final frame = _frameAt(e.localPosition.dx);
      if (engine.previewFrame.peek() != frame) session.skim(frame);
    }
  }

  void _onExit(PointerExitEvent e) {
    session.setHover(null);
    if (_mode == _Mode.idle && engine.previewFrame.peek() != null) {
      session.skim(null);
    }
  }

  // --- wheel, trackpad, pinch ----------------------------------------------

  void _onSignal(PointerSignalEvent e) {
    if (e is PointerScrollEvent) {
      GestureBinding.instance.pointerSignalResolver.register(e, (event) {
        final scroll = event as PointerScrollEvent;
        final keyboard = HardwareKeyboard.instance;
        if (keyboard.isControlPressed || keyboard.isMetaPressed) {
          // `computeWheelZoomStep`, anchored at the cursor.
          final dy = scroll.scrollDelta.dy;
          if (dy == 0) return;
          final level = viewport.zoomLevel.peek();
          viewport.zoomTo(
            dy > 0
                ? level / TimelineZoom.wheelFactor
                : level * TimelineZoom.wheelFactor,
            scroll.localPosition.dx,
          );
          return;
        }
        final now = scroll.timeStamp;
        if (_lastWheel == null ||
            now - _lastWheel! > const Duration(milliseconds: 100)) {
          _wheelVelocity = 0;
          _wheelVerticalVelocity = 0;
        }
        _lastWheel = now;
        // `SCROLL_SENSITIVITY` 1.5, `SCROLL_SMOOTHING` 0.15: Shift scrolls
        // the section under the pointer, anything else the time.
        if (keyboard.isShiftPressed) {
          final delta =
              (scroll.scrollDelta.dx != 0
                  ? scroll.scrollDelta.dx
                  : scroll.scrollDelta.dy) *
              1.5;
          _wheelSection = _hitTest(
            scroll.localPosition,
            touch: false,
          ).section?.kind;
          _wheelVerticalVelocity = _wheelVerticalVelocity * 0.85 + delta * 0.15;
        } else {
          final delta =
              (scroll.scrollDelta.dy != 0
                  ? scroll.scrollDelta.dy
                  : scroll.scrollDelta.dx) *
              1.5;
          _wheelVelocity = _wheelVelocity * 0.85 + delta * 0.15;
        }
        _startTicker();
      });
    }
  }

  Offset? _panZoomStart;
  double _panZoomLevel = 1;

  void _onPanZoomStart(PointerPanZoomStartEvent e) {
    _stopMomentum();
    _panZoomStart = e.localPosition;
    _panZoomLevel = viewport.zoomLevel.peek();
    _scrollSection = _hitTest(e.localPosition, touch: false).section?.kind;
    _last = Offset.zero;
  }

  void _onPanZoomUpdate(PointerPanZoomUpdateEvent e) {
    final start = _panZoomStart;
    if (start == null) return;
    if ((e.scale - 1).abs() > 0.01) {
      viewport.zoomTo(_panZoomLevel * e.scale, start.dx);
      return;
    }
    final delta = e.pan - _last;
    _last = e.pan;
    viewport.scrollBy(-delta.dx);
    if (_scrollSection != null) {
      viewport.scrollSectionBy(_scrollSection!, -delta.dy);
    }
  }

  void _onPanZoomEnd(PointerPanZoomEndEvent e) => _panZoomStart = null;

  void _startPinch() {
    _hold?.cancel();
    if (_mode == _Mode.edit) session.cancelGesture();
    _mode = _Mode.pinch;
    final points = _pointers.values.toList();
    _pinchDistance = (points[0] - points[1]).distance;
    _pinchLevel = viewport.zoomLevel.peek();
  }

  void _updatePinch() {
    if (_pointers.length < 2) return;
    final points = _pointers.values.take(2).toList();
    final distance = (points[0] - points[1]).distance;
    if (_pinchDistance <= 0) return;
    final focal = (points[0] + points[1]) / 2;
    viewport.zoomTo(_pinchLevel * distance / _pinchDistance, focal.dx);
  }

  // --- momentum and edge scrolling ------------------------------------------

  void _fling() {
    final velocity = _velocity?.getVelocity().pixelsPerSecond ?? Offset.zero;
    if (velocity.distance < kMinFlingVelocity) return;
    _flingX = FrictionSimulation(0.135, 0, -velocity.dx);
    _flingY = _scrollSection == null
        ? null
        : FrictionSimulation(0.135, 0, -velocity.dy);
    _flingOriginX = 0;
    _flingOriginY = 0;
    _flingStart = _lastTick;
    _startTicker(resetFling: true);
  }

  void _edgeScroll(double x) {
    final width = viewport.width.peek();
    const zone = 40.0;
    if (x < zone) {
      _edgeVelocity = -((zone - x) / zone).clamp(0.0, 1.0) * 18;
    } else if (x > width - zone) {
      _edgeVelocity = ((x - (width - zone)) / zone).clamp(0.0, 1.0) * 18;
    } else {
      _edgeVelocity = 0;
    }
    if (_edgeVelocity != 0) _startTicker();
  }

  var _flingPending = false;

  void _startTicker({bool resetFling = false}) {
    if (resetFling) _flingPending = true;
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _stopMomentum() {
    _wheelVelocity = 0;
    _wheelVerticalVelocity = 0;
    _flingX = null;
    _flingY = null;
  }

  void _tick(Duration elapsed) {
    final frames = _lastTick == Duration.zero
        ? 1.0
        : (elapsed - _lastTick).inMicroseconds / 16667;
    _lastTick = elapsed;
    if (_flingPending) {
      _flingPending = false;
      _flingStart = elapsed;
    }
    var active = false;

    // The wheel: velocity decays by `SCROLL_FRICTION` per 60 Hz frame.
    if (_wheelVelocity.abs() >= 0.5) {
      viewport.scrollBy(_wheelVelocity * frames);
      _wheelVelocity *= math.pow(0.8, frames);
      active = true;
    } else {
      _wheelVelocity = 0;
    }
    if (_wheelVerticalVelocity.abs() >= 0.5 && _wheelSection != null) {
      viewport.scrollSectionBy(_wheelSection!, _wheelVerticalVelocity * frames);
      _wheelVerticalVelocity *= math.pow(0.8, frames);
      active = true;
    } else {
      _wheelVerticalVelocity = 0;
    }

    final flingX = _flingX;
    if (flingX != null) {
      final time = (elapsed - _flingStart).inMicroseconds / 1e6;
      final x = flingX.x(time);
      viewport.scrollBy(x - _flingOriginX);
      _flingOriginX = x;
      final flingY = _flingY;
      if (flingY != null && _scrollSection != null) {
        final y = flingY.x(time);
        viewport.scrollSectionBy(_scrollSection!, y - _flingOriginY);
        _flingOriginY = y;
      }
      if (flingX.isDone(time) && (flingY?.isDone(time) ?? true)) {
        _flingX = null;
        _flingY = null;
      } else {
        active = true;
      }
    }

    if (_edgeVelocity != 0 &&
        (_mode == _Mode.edit ||
            _mode == _Mode.scrub ||
            _mode == _Mode.marquee)) {
      viewport.scrollBy(_edgeVelocity * frames);
      switch (_mode) {
        case _Mode.edit:
          _updateEdit();
        case _Mode.scrub:
          session.updateScrub(_frameAt(_last.dx));
        case _Mode.marquee:
          _updateMarquee();
        default:
          break;
      }
      active = true;
    }
    if (!active) _ticker.stop();
  }

  // --- build ---------------------------------------------------------------

  @override
  Widget build(BuildContext context) =>
      SignalBuilder(builder: (context) => _build(context));

  Widget _build(BuildContext context) {
    final ec = context.ec;
    final paint = TimelinePaintContext(
      engine: engine,
      viewport: viewport,
      session: session,
      media: t.media,
      colors: ec.colors,
      touch: context.density.isTouch,
      lockedLabel: context.t('timeline.track.locked'),
    );
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final height = math.max(0.0, constraints.maxHeight - _ruler);
        // The layout is the viewport's size; set it after this frame.
        SchedulerBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          batch(() {
            viewport.width.value = width;
            viewport.height.value = height;
          });
        });
        return DragTarget<Object>(
          onWillAcceptWithDetails: (details) =>
              mediaOfDrag(details.data) != null,
          onMove: _onMediaMove,
          onLeave: (_) => session.clearDrop(),
          onAcceptWithDetails: _onMediaDrop,
          builder: (context, _, _) => _listener(paint, width, height),
        );
      },
    );
  }

  Widget _listener(TimelinePaintContext paint, double width, double height) =>
      Listener(
        onPointerDown: _onDown,
        onPointerMove: _onMove,
        onPointerUp: _onUp,
        onPointerCancel: _onCancel,
        onPointerHover: _onHover,
        onPointerSignal: _onSignal,
        onPointerPanZoomStart: _onPanZoomStart,
        onPointerPanZoomUpdate: _onPanZoomUpdate,
        onPointerPanZoomEnd: _onPanZoomEnd,
        behavior: HitTestBehavior.opaque,
        child: SignalBuilder(
          builder: (context) => MouseRegion(
            cursor: _cursor.value,
            onExit: _onExit,
            child: _layers(paint, width, height),
          ),
        ),
      );

  // --- media dropped from the library ------------------------------------

  /// Where held media would land: the lane under the pointer, or the
  /// nearest lane of its kind; a pointer over a section's empty zone takes
  /// the section's nearest lane.
  ({String trackId, int frame})? _dropTarget(
    Offset global,
    List<MediaAsset> media,
  ) {
    final box = context.findRenderObject() as RenderBox?;
    if (box == null || !box.hasSize) return null;
    final local = box.globalToLocal(global);
    final wantsAudio = media.first.isAudio;
    final y = local.dy - _ruler;
    final lanes = viewport.lanes.peek();
    bool fits(Track track) =>
        (trackKindOf(track) == TrackKind.audio) == wantsAudio;
    String? trackId;
    for (final section in viewport.sections.peek()) {
      if (y < section.top || y >= section.top + section.height) continue;
      final row = section.rowAt(y - section.top);
      if (row != null && fits(row.track)) trackId = row.track.id;
      if (row == null && section.rows.isNotEmpty) {
        final above =
            y - section.top + section.scrollY < section.rows.first.top;
        final edge = above ? section.rows.first : section.rows.last;
        if (fits(edge.track)) trackId = edge.track.id;
      }
    }
    trackId ??= lanes.where(fits).firstOrNull?.id;
    if (trackId == null) return null;
    return (trackId: trackId, frame: _frameAt(local.dx));
  }

  void _onMediaMove(DragTargetDetails<Object> details) {
    final media = mediaOfDrag(details.data);
    if (media == null) return;
    final target = _dropTarget(details.offset, media);
    session.previewDrop(media, target?.trackId, target?.frame ?? 0);
  }

  void _onMediaDrop(DragTargetDetails<Object> details) {
    final media = mediaOfDrag(details.data);
    session.clearDrop();
    if (media == null) return;
    final target = _dropTarget(details.offset, media);
    if (target == null) return;
    unawaited(
      t
          .dropMedia(
            [for (final asset in media) asset.id],
            trackId: target.trackId,
            frame: target.frame,
          )
          .catchError((_) {}),
    );
  }

  Widget _layers(TimelinePaintContext paint, double width, double height) {
    final ruler = _rulerRepaint ??= SignalRepaint(() {
      viewport.scrollX.value;
      viewport.pixelsPerSecond.value;
      viewport.width.value;
      engine.markers.value;
      engine.selectedMarkerId.value;
      engine.inPoint.value;
      engine.outPoint.value;
      session.inOutPreview.value;
      engine.fps.value;
      engine.maxItemEndFrame.value;
    });
    final overlay = _overlayRepaint ??= SignalRepaint(() {
      session.snapFrame.value;
      session.marquee.value;
      session.trackDrag.value;
      viewport.sections.value;
      session.preview.value;
      viewport.scrollX.value;
    });
    final playhead = _playheadRepaint ??= SignalRepaint(() {
      engine.currentFrame.value;
      engine.previewFrame.value;
      engine.isPlaying.value;
      engine.activeTool.value;
      session.scrubFrame.value;
      viewport.scrollX.value;
      viewport.pixelsPerSecond.value;
      viewport.maxFrame.value;
    });
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Positioned(
          left: 0,
          top: 0,
          right: 0,
          height: _ruler,
          child: RepaintBoundary(
            child: CustomPaint(painter: RulerPainter(paint, repaint: ruler)),
          ),
        ),
        Positioned(
          left: 0,
          right: 0,
          top: _ruler,
          bottom: 0,
          child: SignalBuilder(
            builder: (context) {
              final sections = viewport.sections.value;
              return Stack(
                children: [
                  for (final section in sections)
                    Positioned(
                      left: 0,
                      right: 0,
                      top: section.top,
                      height: section.height,
                      child: RepaintBoundary(
                        child: CustomPaint(
                          painter: SectionPainter(
                            paint,
                            section.kind,
                            repaint: _sectionRepaint(section.kind),
                          ),
                        ),
                      ),
                    ),
                  if (sections.length > 1)
                    Positioned(
                      left: 0,
                      right: 0,
                      top: sections.first.top + sections.first.height,
                      height: TimelineMetrics.sectionDividerHeight,
                      child: _DividerLine(color: paint.colors.border),
                    ),
                  if (engine.items.value.isEmpty) const _EmptyState(),
                  Positioned.fill(
                    child: IgnorePointer(
                      child: RepaintBoundary(
                        child: CustomPaint(
                          painter: OverlayPainter(paint, repaint: overlay),
                        ),
                      ),
                    ),
                  ),
                ],
              );
            },
          ),
        ),
        Positioned.fill(
          child: IgnorePointer(
            child: RepaintBoundary(
              child: CustomPaint(
                painter: PlayheadPainter(paint, repaint: playhead),
              ),
            ),
          ),
        ),
      ],
    );
  }

  SignalRepaint? _rulerRepaint;
  SignalRepaint? _overlayRepaint;
  SignalRepaint? _playheadRepaint;
  final _sectionRepaints = <TrackKind, SignalRepaint>{};

  SignalRepaint _sectionRepaint(TrackKind kind) => _sectionRepaints.putIfAbsent(
    kind,
    () => SignalRepaint(() {
      viewport.scrollX.value;
      viewport.pixelsPerSecond.value;
      viewport.width.value;
      final sections = viewport.sections.value;
      engine.items.value;
      engine.transitions.value;
      engine.keyframes.value;
      engine.selectedItemIdSet.value;
      engine.selectedTransitionId.value;
      engine.activeTool.value;
      engine.brokenMediaIds.value;
      engine.settings.value;
      engine.media.value;
      t.media.revision.value;
      for (final section in sections) {
        if (section.kind != kind) continue;
        for (final row in section.rows) {
          session.trackRevision(row.track.id).value;
        }
      }
      // A transition's hover isn't on a track's revision.
      session.hover.value;
    }),
  );
}

/// What a library drag carries onto the timeline: one [MediaAsset], or
/// several. Anything else isn't a drop the timeline takes.
List<MediaAsset>? mediaOfDrag(Object? data) => switch (data) {
  MediaAsset() => [data],
  List<MediaAsset>(isNotEmpty: true) => data,
  _ => null,
};

/// A media item the library lets the user drag onto the timeline: a long
/// press picks it up on touch, a drag on a pointer. It carries [media]
/// under the finger or cursor, which is where it lands.
class TimelineMediaDraggable extends StatefulWidget {
  const TimelineMediaDraggable({
    super.key,
    required this.media,
    required this.feedback,
    required this.child,
    this.onHold,
  });

  /// One asset, or several selected together, in order.
  final List<MediaAsset> media;
  final Widget feedback;
  final Widget child;

  /// On touch, a hold released without moving, at where it was held: what
  /// a long press does when it isn't picking something up (a menu).
  final void Function(Offset global)? onHold;

  @override
  State<TimelineMediaDraggable> createState() => _TimelineMediaDraggableState();
}

class _TimelineMediaDraggableState extends State<TimelineMediaDraggable> {
  /// Where the current hold began, and whether it has travelled.
  Offset? _held;
  var _moved = false;

  @override
  Widget build(BuildContext context) {
    final media = widget.media;
    final feedback = widget.feedback;
    final child = widget.child;
    final data = media.length == 1 ? media.first : media;
    if (context.density.isTouch) {
      return Listener(
        onPointerDown: (event) {
          _held = event.position;
          _moved = false;
        },
        child: LongPressDraggable<Object>(
          data: data,
          feedback: feedback,
          dragAnchorStrategy: pointerDragAnchorStrategy,
          hapticFeedbackOnStart: true,
          onDragUpdate: (details) {
            final held = _held;
            if (held != null && (details.globalPosition - held).distance > 8) {
              _moved = true;
            }
          },
          onDragEnd: (_) {
            final held = _held;
            if (!_moved && held != null) widget.onHold?.call(held);
            _held = null;
          },
          child: child,
        ),
      );
    }
    return Draggable<Object>(
      data: data,
      feedback: feedback,
      dragAnchorStrategy: pointerDragAnchorStrategy,
      child: child,
    );
  }
}

/// The section divider in the tracks: the line, and its drag.
class _DividerLine extends StatelessWidget {
  const _DividerLine({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) => Center(
    child: Container(
      height: 1,
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.8),
        boxShadow: const [
          BoxShadow(color: Color(0x26FFFFFF), offset: Offset(0, 1)),
        ],
      ),
    ),
  );
}

/// timeline-content's empty state, over the tracks.
class _EmptyState extends StatelessWidget {
  const _EmptyState();

  @override
  Widget build(BuildContext context) =>
      SignalBuilder(builder: (context) => _build(context));

  Widget _build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return Positioned.fill(
      top: 64 - TimelineMetrics.rulerHeight,
      child: IgnorePointer(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 24),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
              decoration: BoxDecoration(
                color: c.background.withValues(alpha: 0.85),
                borderRadius: BorderRadius.circular(ec.radii.xl),
                border: Border.all(color: c.border.withValues(alpha: 0.8)),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    context.t('timeline.emptyTitle'),
                    textAlign: TextAlign.center,
                    style: EcType.sm.copyWith(
                      fontWeight: FontWeight.w600,
                      fontVariations: const [FontVariation('wght', 600)],
                      color: c.foreground,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    context.t('timeline.emptyDescription'),
                    textAlign: TextAlign.center,
                    style: EcType.xs.copyWith(color: c.mutedForeground),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
