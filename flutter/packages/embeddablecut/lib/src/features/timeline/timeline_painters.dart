// SPDX-License-Identifier: MIT
//
// The timeline's pixels. One painter per track section draws every clip,
// filmstrip, waveform, transition and handle in view; the ruler and the
// playhead have their own, so a frame change repaints only the playhead and
// a scroll only what scrolled. Each mirrors the web component it names.

import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';

import '../../engine/engine_state.dart';
import '../../models/timeline.dart';
import '../../theme/css_color.dart';
import '../../theme/lucide.g.dart';
import '../../theme/tokens.g.dart';
import '../../theme/type.dart';
import '../shell/timecode.dart';
import 'timeline_math.dart';
import 'timeline_media.dart';
import 'timeline_session.dart';
import 'timeline_style.dart';
import 'timeline_viewport.dart';

/// What every timeline painter reads: the services, and the theme.
class TimelinePaintContext {
  const TimelinePaintContext({
    required this.engine,
    required this.viewport,
    required this.session,
    required this.media,
    required this.colors,
    required this.touch,
    this.lockedLabel = 'Locked',
  });

  final EngineState engine;
  final TimelineViewport viewport;
  final TimelineSession session;
  final TimelineMedia media;
  final EcColors colors;

  /// Touch density: handles show on the selection rather than on hover.
  final bool touch;

  /// `timeline.track.locked`, in the editor's language.
  final String lockedLabel;

  @override
  bool operator ==(Object other) =>
      other is TimelinePaintContext &&
      identical(other.engine, engine) &&
      identical(other.session, session) &&
      other.colors == colors &&
      other.touch == touch &&
      other.lockedLabel == lockedLabel;

  @override
  int get hashCode => Object.hash(engine, session, colors, touch);
}

/// Laid-out labels, kept across frames: a scroll moves them, it doesn't
/// lay them out again.
class _TextCache {
  final _entries = <String, TextPainter>{};

  TextPainter get(
    String text,
    TextStyle style, {
    double maxWidth = double.infinity,
    String key = '',
  }) {
    final width = maxWidth.isFinite ? maxWidth.floorToDouble() : -1.0;
    final id = '$key\u0000$text\u0000$width\u0000${style.hashCode}';
    final cached = _entries.remove(id);
    if (cached != null) {
      _entries[id] = cached;
      return cached;
    }
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      textDirection: TextDirection.ltr,
      maxLines: 1,
      ellipsis: '…',
    )..layout(maxWidth: width < 0 ? double.infinity : math.max(0, width));
    _entries[id] = painter;
    if (_entries.length > 600) {
      _entries.remove(_entries.keys.first)?.dispose();
    }
    return painter;
  }
}

final _text = _TextCache();

TextPainter _icon(IconData icon, double size, Color color) => _text.get(
  String.fromCharCode(icon.codePoint),
  TextStyle(
    fontFamily: icon.fontFamily,
    package: icon.fontPackage,
    fontSize: size,
    height: 1,
    color: color,
  ),
  key: 'icon',
);

Paint _fill(Color color) => Paint()..color = color;

/// `--color-timeline-*` by item type, as use-item-metadata's
/// `ITEM_COLOR_CLASSES` fills them.
Color clipFill(ItemType type, EcColors c) => switch (type) {
  ItemType.audio => EcFixedColors.timelineAudio,
  ItemType.image => EcFixedColors.timelineImage.withValues(alpha: 0.3),
  ItemType.text => EcFixedColors.timelineText.withValues(alpha: 0.3),
  ItemType.shape => c.timelineShape.withValues(alpha: 0.3),
  ItemType.adjustment => TimelineColors.adjustmentFill,
  ItemType.composition => TimelineColors.compositionFill,
  _ => EcFixedColors.timelineVideo,
};

/// `hover:brightness-110`
const _brighter = ColorFilter.matrix([
  1.1, 0, 0, 0, 0, //
  0, 1.1, 0, 0, 0,
  0, 0, 1.1, 0, 0,
  0, 0, 0, 1, 0,
]);

// --- the ruler (timeline-markers.svelte) ---------------------------------

class RulerPainter extends CustomPainter {
  RulerPainter(this.ctx, {required super.repaint});

  final TimelinePaintContext ctx;

  @override
  void paint(Canvas canvas, Size size) {
    final c = ctx.colors;
    final viewport = ctx.viewport;
    final scrollX = viewport.scrollX.peek();
    final pps = viewport.pixelsPerSecond.peek();
    final fps = viewport.fps.peek();
    final width = size.width;
    final lane = TimelineMetrics.ioLaneHeight;

    canvas.drawRect(Offset.zero & size, _fill(TimelineColors.rulerBackground));
    // `border-b border-border/80`
    canvas.drawRect(
      Rect.fromLTWH(0, size.height - 1, width, 1),
      _fill(c.border.withValues(alpha: 0.8)),
    );

    // The tick canvas below the IO lane.
    final tickHeight = size.height - lane;
    final interval = rulerInterval(pps);
    final major = interval.seconds * pps;
    if (major > 0) {
      final first = math.max(0, (scrollX / major).floor() - 1);
      final last = ((scrollX + width) / major).ceil() + 1;
      final count = last - first + 1;
      final minorSpacing = major / interval.minorTicks;
      final showMinor = count < 72 && minorSpacing >= 14;
      final dpr =
          ui.PlatformDispatcher.instance.views.firstOrNull?.devicePixelRatio ??
          1;
      final hairline = 1 / math.min(dpr, 2);
      double align(double x) => (x * dpr).roundToDouble() / dpr;
      final majorPaint = Paint()
        ..color = TimelineColors.rulerMajorTick
        ..strokeWidth = hairline;
      final minorPaint = Paint()
        ..color = TimelineColors.rulerMinorTick
        ..strokeWidth = hairline;
      final bottom = lane + tickHeight;
      for (var i = first; i <= last; i++) {
        final x = align(i * major - scrollX);
        if (x < -1 || x > width + 1) continue;
        canvas.drawLine(Offset(x, bottom - 8), Offset(x, bottom), majorPaint);
      }
      if (showMinor) {
        for (var i = first; i <= last; i++) {
          for (var m = 1; m < interval.minorTicks; m++) {
            final x = align(i * major - scrollX + minorSpacing * m);
            if (x < -1 || x > width + 1) continue;
            canvas.drawLine(
              Offset(x, bottom - 4),
              Offset(x, bottom),
              minorPaint,
            );
          }
        }
      }
      // `text-[10px] text-muted-foreground`, drawn white at 60% as the canvas
      // does, `textBaseline = top` at (x + 6, 2).
      final style = ecText(10, color: TimelineColors.rulerLabel, height: 1);
      for (var i = first; i <= last; i++) {
        final x = i * major - scrollX;
        if (x < -major || x > width + 1) continue;
        final seconds = i * interval.seconds;
        final label = _text.get(
          formatTimecode((seconds * fps).round(), fps),
          style,
        );
        label.paint(canvas, Offset(x + 6, lane + 2));
      }
    }

    // The IO lane: `bg-black/25` and `border-b border-border/70`.
    canvas.drawRect(
      Rect.fromLTWH(0, 0, width, lane),
      _fill(TimelineColors.ioLaneBackdrop),
    );
    canvas.drawRect(
      Rect.fromLTWH(0, lane - 1, width, 1),
      _fill(c.border.withValues(alpha: 0.7)),
    );

    _paintInOut(canvas, size);
    _paintMarkers(canvas);
  }

  void _paintInOut(Canvas canvas, Size size) {
    final engine = ctx.engine;
    final viewport = ctx.viewport;
    final maxFrame = viewport.maxFrame.peek();
    final dragged = ctx.session.inOutPreview.peek();
    var inPoint = dragged != null ? dragged.inPoint : engine.inPoint.peek();
    var outPoint = dragged != null ? dragged.outPoint : engine.outPoint.peek();
    if (inPoint != null) inPoint = inPoint.clamp(0, maxFrame);
    if (outPoint != null) outPoint = outPoint.clamp(0, maxFrame);
    final lane = TimelineMetrics.ioLaneHeight;
    final c = ctx.colors;
    if (inPoint != null && outPoint != null && outPoint > inPoint) {
      // io-range-strip.svelte
      final left = viewport.frameToScreen(inPoint);
      final right = viewport.frameToScreen(outPoint);
      final rect = RRect.fromRectAndRadius(
        Rect.fromLTRB(left, 0, math.max(right, left + 2), lane),
        const Radius.circular(5),
      );
      canvas.drawRRect(
        rect,
        _fill(cssColorMix(c.mutedForeground, const Color(0xFF000000), 0.82)),
      );
      canvas.drawRRect(
        rect.deflate(0.5),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = c.mutedForeground.withValues(alpha: 0.7),
      );
    }
    final span = inPoint != null && outPoint != null
        ? viewport.frameToX(outPoint) - viewport.frameToX(inPoint)
        : null;
    // io-range-handle.svelte: a 6px grip, halved when the span is narrow.
    final grip = span == null ? 6.0 : math.max(0.0, math.min(6.0, span / 2));
    final handle = EcFixedColors.timelineIoHandle;
    void drawGrip(int frame, bool isIn) {
      final x = viewport.frameToScreen(frame);
      final rect = Rect.fromLTWH(isIn ? x : x - grip, 0, grip, lane);
      final rrect = RRect.fromRectAndCorners(
        rect,
        topLeft: Radius.circular(isIn ? 5 : 1),
        bottomLeft: Radius.circular(isIn ? 5 : 1),
        topRight: Radius.circular(isIn ? 1 : 5),
        bottomRight: Radius.circular(isIn ? 1 : 5),
      );
      canvas.drawRRect(
        rrect.inflate(1),
        Paint()
          ..color = handle.withValues(alpha: 0.45)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 1),
      );
      canvas.drawRRect(
        rrect,
        Paint()
          ..shader = ui.Gradient.linear(rect.topCenter, rect.bottomCenter, [
            cssColorMix(handle, const Color(0xFFFFFFFF), 0.92),
            cssColorMix(handle, const Color(0xFF000000), 0.78),
          ]),
      );
      canvas.drawRect(
        Rect.fromLTWH(rect.left + 1, 0, math.max(0, rect.width - 2), 1),
        _fill(const Color(0x59FFFFFF)),
      );
    }

    if (inPoint != null) drawGrip(inPoint, true);
    if (outPoint != null) drawGrip(outPoint, false);
  }

  void _paintMarkers(Canvas canvas) {
    final viewport = ctx.viewport;
    final selected = ctx.engine.selectedMarkerId.peek();
    for (final marker in ctx.engine.markers.peek()) {
      final x = viewport.frameToScreen(marker.frame);
      if (x < -16 || x > viewport.width.peek() + 16) continue;
      // marker-indicator.svelte: a 16×12 triangle from `top: -2px`, and a
      // white 24×18 one behind it when selected.
      if (marker.id == selected) {
        canvas.drawPath(
          Path()
            ..moveTo(x - 12, -4)
            ..lineTo(x + 12, -4)
            ..lineTo(x, 14)
            ..close(),
          _fill(TimelineColors.markerSelection),
        );
      }
      final triangle = Path()
        ..moveTo(x - 8, -2)
        ..lineTo(x + 8, -2)
        ..lineTo(x, 10)
        ..close();
      canvas.drawPath(
        triangle.shift(const Offset(0, 1)),
        Paint()
          ..color = TimelineColors.markerShadow
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 1),
      );
      canvas.drawPath(
        triangle,
        _fill(tryParseCssColor(marker.color) ?? EcFixedColors.timelineMarker),
      );
    }
  }

  @override
  bool shouldRepaint(RulerPainter oldDelegate) => oldDelegate.ctx != ctx;
}

// --- a track section (timeline-track.svelte, timeline-item/*) -------------

class SectionPainter extends CustomPainter {
  SectionPainter(this.ctx, this.kind, {required super.repaint});

  final TimelinePaintContext ctx;
  final TrackKind kind;

  @override
  void paint(Canvas canvas, Size size) {
    TrackSection? section;
    for (final s in ctx.viewport.sections.peek()) {
      if (s.kind == kind) section = s;
    }
    if (section == null) return;
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    final engine = ctx.engine;
    final byTrack = engine.itemsByTrack.peek();
    final preview = ctx.session.preview.peek();
    final c = ctx.colors;

    // Where each item draws: the engine's place, or the gesture's.
    final moved = <String, List<(TimelineItem, ItemPreview)>>{};
    final movedAway = <String>{};
    if (preview != null) {
      final byId = engine.items.peek();
      for (final MapEntry(key: id, value: p) in preview.items.entries) {
        final item = byId[id];
        if (item == null) continue;
        movedAway.add(id);
        (moved[p.trackId] ??= []).add((item, p));
      }
    }

    final firstSection = ctx.viewport.sections.peek().first.kind == kind;
    for (final (index, row) in section.rows.indexed) {
      final top = row.top - section.scrollY;
      final height = row.track.height;
      if (top > size.height || top + height < 0) continue;
      final rowRect = Rect.fromLTWH(0, top, size.width, height);
      _paintTrack(
        canvas,
        rowRect,
        row.track,
        byTrack[row.track.id] ?? const [],
        moved[row.track.id] ?? const [],
        movedAway,
        preview,
      );
      // track-row-frame: a hairline under each row, and over the first.
      final divider = _fill(c.border);
      if (index == 0 && firstSection) {
        canvas.drawRect(Rect.fromLTWH(0, top, size.width, 1), divider);
      }
      canvas.drawRect(
        Rect.fromLTWH(0, top + height - 1, size.width, 1),
        divider,
      );
    }
    canvas.restore();
  }

  void _paintTrack(
    Canvas canvas,
    Rect row,
    Track track,
    List<TimelineItem> items,
    List<(TimelineItem, ItemPreview)> moved,
    Set<String> movedAway,
    TimelinePreview? preview,
  ) {
    final viewport = ctx.viewport;
    final engine = ctx.engine;
    final session = ctx.session;
    final width = viewport.width.peek();
    final disabled = isTrackDisabled(track);
    final locked = track.locked;
    final selected = engine.selectedItemIdSet.peek();
    final hover = session.hover.peek();
    final tool = engine.activeTool.peek();
    final gesture = preview != null;

    // `getTimelineItemShellStyle`'s opacity: hidden 0.3, locked 0.6.
    final trackAlpha = disabled ? 0.3 : (locked ? 0.6 : 1.0);
    if (trackAlpha < 1) {
      canvas.saveLayer(
        row,
        Paint()..color = Color.fromRGBO(0, 0, 0, trackAlpha),
      );
    }

    void draw(TimelineItem item, int from, int duration, {double alpha = 1}) {
      final x = viewport.frameToScreen(from);
      final w = viewport.frameToX(duration);
      if (x > width || x + w < 0) return;
      final rect = Rect.fromLTWH(x, row.top + 1, w, row.height - 2);
      final isHovered =
          !ctx.touch && hover?.itemId == item.id && !gesture && !locked;
      _paintClip(
        canvas,
        item,
        rect,
        selected: selected.contains(item.id) && !locked,
        hovered: isHovered,
        alpha: alpha,
        from: from,
        duration: duration,
        preview: preview,
      );
      if (!locked) {
        _paintEdges(
          canvas,
          item,
          rect,
          intent: isHovered ? hover?.intent : null,
          selected: selected.contains(item.id),
          tool: tool,
          preview: preview,
          gesture: gesture,
        );
      }
    }

    for (final item in items) {
      if (movedAway.contains(item.id)) continue;
      draw(item, item.from, item.durationInFrames);
    }
    for (final (item, p) in moved) {
      final dimmed = preview?.dimmed.contains(item.id) ?? false;
      draw(item, p.from, p.duration, alpha: dimmed ? 0.8 : 1);
    }
    if (preview != null) {
      final byId = engine.items.peek();
      for (final MapEntry(key: id, value: ghost) in preview.ghosts.entries) {
        final item = byId[id];
        if (item == null || ghost.trackId != track.id) continue;
        draw(item, ghost.from, ghost.duration, alpha: 0.8);
      }
    }

    _paintDropGhosts(canvas, row, track);
    if (trackKindOf(track) != TrackKind.audio) {
      _paintTransitions(canvas, row, track, preview);
    }
    if (trackAlpha < 1) canvas.restore();

    if (locked) {
      // `text-xs text-muted-foreground font-mono`, centered.
      final label = _text.get(
        ctx.lockedLabel,
        ecText(12, mono: true, color: ctx.colors.mutedForeground, height: 1),
      );
      label.paint(
        canvas,
        Offset(
          row.center.dx - label.width / 2,
          row.center.dy - label.height / 2,
        ),
      );
    }
  }

  void _paintClip(
    Canvas canvas,
    TimelineItem item,
    Rect rect, {
    required bool selected,
    required bool hovered,
    required double alpha,
    required int from,
    required int duration,
    required TimelinePreview? preview,
  }) {
    final c = ctx.colors;
    final layered = alpha < 1 || hovered;
    if (layered) {
      final paint = Paint()..color = Color.fromRGBO(0, 0, 0, alpha);
      if (hovered) paint.colorFilter = _brighter;
      canvas.saveLayer(rect.inflate(2), paint);
    }
    // timeline-item-shell: `absolute inset-y-px rounded`, filled by type.
    final shell = RRect.fromRectAndRadius(rect, const Radius.circular(4));
    canvas.drawRRect(shell, _fill(clipFill(item.type, c)));

    // The content: `absolute inset-px rounded-[3px] overflow-hidden`.
    final inner = rect.deflate(1);
    if (inner.width > 0 && inner.height > 0) {
      canvas.save();
      canvas.clipRRect(
        RRect.fromRectAndRadius(inner, const Radius.circular(3)),
      );
      _paintContent(canvas, item, inner, duration, preview);
      canvas.restore();
    }

    final speed = preview?.speeds[item.id];
    if (speed != null) {
      // clip-indicators' stretch feedback: `bg-black/50` and the speed.
      canvas.drawRRect(
        RRect.fromRectAndRadius(inner, const Radius.circular(3)),
        _fill(TimelineColors.clipScrim),
      );
      final label = _text.get(
        '${speed.toStringAsFixed(2)}x',
        ecText(
          14,
          weight: 700,
          mono: true,
          color: TimelineColors.white,
          height: 1,
        ),
      );
      label.paint(
        canvas,
        inner.center - Offset(label.width / 2, label.height / 2),
      );
    }

    if (selected) {
      // `timeline-selection-indicator`: `border border-primary`, rounded.
      canvas.drawRRect(
        shell.deflate(0.5),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = c.primary,
      );
    }
    if (layered) canvas.restore();
  }

  void _paintContent(
    Canvas canvas,
    TimelineItem item,
    Rect inner,
    int duration,
    TimelinePreview? preview,
  ) {
    final c = ctx.colors;
    final engine = ctx.engine;
    final width = inner.width;
    final label = TimelineMetrics.clipLabelRowHeight;
    final mediaId = item.mediaId;
    final hasMediaVisuals = switch (item.type) {
      ItemType.video => mediaId != null,
      ItemType.audio => mediaId != null && item.compositionId == null,
      ItemType.image => mediaId != null && item.json['src'] != null,
      _ => false,
    };
    final linked = item.linkedGroupId != null;
    final ink = c.foreground;

    if (hasMediaVisuals || item.type == ItemType.composition) {
      // clip-content/types.ts' level of detail.
      final minVisual = item.type == ItemType.audio ? 12.0 : 20.0;
      final showLinkIcon = linked && width >= 48;
      final showLabel = width >= (linked ? 56 : 28);
      final showVisual = width >= minVisual;
      final settings = engine.settings.peek();
      if (showVisual && inner.height > label) {
        final visual = Rect.fromLTRB(
          inner.left,
          inner.top + label,
          inner.right,
          inner.bottom,
        );
        if (item.type == ItemType.video &&
            settings['showFilmstrips'] != false) {
          _paintFilmstrip(canvas, item, visual, preview);
        } else if (item.type == ItemType.audio &&
            mediaId != null &&
            settings['showWaveforms'] != false) {
          _paintWaveform(canvas, item, visual, preview);
        }
      }
      if (inner.height > label) {
        _paintEnvelope(
          canvas,
          item,
          Rect.fromLTRB(
            inner.left,
            inner.top + label,
            inner.right,
            inner.bottom,
          ),
          preview,
        );
      }
      // media-clip-label: `px-2 text-[11px] font-medium`, a row 24 high.
      var x = inner.left + 8;
      final rowCenter = inner.top + label / 2;
      if (showLinkIcon) {
        // `rounded p-0.5 bg-black/55 text-white/90` around a 12px link.
        final chip = RRect.fromRectAndRadius(
          Rect.fromLTWH(x, rowCenter - 8, 16, 16),
          const Radius.circular(4),
        );
        canvas.drawRRect(chip, _fill(TimelineColors.linkChip));
        _icon(
          LucideIcons.link2,
          12,
          TimelineColors.linkChipIcon,
        ).paint(canvas, Offset(x + 2, rowCenter - 6));
        x += 16 + 6;
      }
      if (showLabel) {
        final text = _text.get(
          item.label,
          ecText(11, weight: 500, color: ink, height: 1),
          maxWidth: inner.right - 8 - x,
        );
        text.paint(canvas, Offset(x, rowCenter - text.height / 2));
      }
    } else {
      // static-clip-content.svelte
      final pad = const Offset(8, 4);
      switch (item.type) {
        case ItemType.text || ItemType.adjustment:
          final kind = item.type == ItemType.text ? 'Text' : 'Adjustment Layer';
          final body = item.type == ItemType.text
              ? _plainText(item)
              : _effectsLabel(item);
          final small = _text.get(
            kind,
            ecText(10, color: c.mutedForeground, height: 1.5),
            maxWidth: width - 16,
          );
          small.paint(canvas, inner.topLeft + pad);
          final main = _text.get(
            body,
            ecText(
              EcTailwind.textXs.size,
              weight: 500,
              color: ink,
              height: EcTailwind.textXs.height,
            ),
            maxWidth: width - 16,
          );
          main.paint(canvas, inner.topLeft + pad + Offset(0, small.height));
        default:
          final text = _text.get(
            item.label,
            ecText(
              EcTailwind.textXs.size,
              weight: 500,
              color: ink,
              height: EcTailwind.textXs.height,
            ),
            maxWidth: width - 16,
          );
          text.paint(canvas, inner.topLeft + pad);
      }
    }

    _paintIndicators(canvas, item, inner);
  }

  /// fade-envelope-overlay.svelte: the faded corners darkened, and an audio
  /// clip's volume line, over the clip below its label row.
  void _paintEnvelope(
    Canvas canvas,
    TimelineItem item,
    Rect area,
    TimelinePreview? preview,
  ) {
    final audio = item.type == ItemType.audio;
    if (!audio && !hasVisualFades(item)) return;
    final fps = ctx.viewport.fps.peek();
    final fades = preview?.fades[item.id] ?? _fades(item);
    final curves = audio
        ? (
            inCurve: _num(item, 'audioFadeInCurve', 0),
            outCurve: _num(item, 'audioFadeOutCurve', 0),
            inX: _num(item, 'audioFadeInCurveX', 0.52),
            outX: _num(item, 'audioFadeOutCurveX', 0.52),
          )
        : (inCurve: 0.0, outCurve: 0.0, inX: 0.52, outX: 0.52);
    // `rgba(15,23,42,0.46)` over pictures, `rgba(0,0,0,0.5)` over sound.
    final shade = _fill(
      audio ? const Color(0x80000000) : const Color(0x750F172A),
    );
    for (final fadeIn in [true, false]) {
      final ratio = fadeRatio(
        fadeIn ? fades.fadeIn : fades.fadeOut,
        fps,
        item.durationInFrames,
      );
      if (ratio <= 0) continue;
      final width = area.width * ratio;
      final startX = fadeIn ? area.left : area.right - width;
      final curve = fadeIn ? curves.inCurve : curves.outCurve;
      final curveX = fadeIn ? curves.inX : curves.outX;
      final path = Path();
      final points = [
        for (var i = 0; i <= 24; i++)
          Offset(
            startX + width * i / 24,
            area.top +
                area.height *
                    (1 - fadeCurveGain(fadeIn, i / 24, curve, curveX)),
          ),
      ];
      if (fadeIn) {
        path
          ..moveTo(area.left, area.top)
          ..lineTo(area.left + width, area.top);
        for (final point in points.reversed) {
          path.lineTo(point.dx, point.dy);
        }
      } else {
        path.moveTo(startX, area.top);
        for (final point in points) {
          path.lineTo(point.dx, point.dy);
        }
        path.lineTo(area.right, area.top);
      }
      canvas.drawPath(path..close(), shade);
    }
    if (audio) {
      final volume = preview?.volumes[item.id] ?? item.volume;
      final y = area.top + volumeLineY(volume, 100) / 100 * area.height;
      final active =
          ctx.engine.selectedItemIdSet.peek().contains(item.id) ||
          (preview?.volumes.containsKey(item.id) ?? false);
      canvas.drawRect(
        Rect.fromLTWH(area.left, y, area.width, 1),
        _fill(active ? const Color(0xB8FFFFFF) : const Color(0x6BFFFFFF)),
      );
    }
  }

  static double _num(TimelineItem item, String key, double fallback) =>
      (item.json[key] as num?)?.toDouble() ?? fallback;

  static ({double fadeIn, double fadeOut}) _fades(TimelineItem item) =>
      item.type == ItemType.audio
      ? (fadeIn: item.audioFadeIn, fadeOut: item.audioFadeOut)
      : (fadeIn: _num(item, 'fadeIn', 0), fadeOut: _num(item, 'fadeOut', 0));

  /// video-fade-handles and audio-fade-handles: a white 10px tab with a
  /// pointer under it at each fade's end, on the label row's lower edge.
  void _paintFadeHandles(
    Canvas canvas,
    TimelineItem item,
    Rect rect,
    TimelinePreview? preview, {
    required bool shown,
  }) {
    final inner = rect.deflate(1);
    final editing = preview?.fades.containsKey(item.id) ?? false;
    // `opacity-0 @min-[44px]:opacity-40 @min-[64px]:opacity-100`
    final density = editing
        ? 1.0
        : inner.width >= 64
        ? 1.0
        : inner.width >= 44
        ? 0.4
        : 0.0;
    if (density == 0 || !(shown || editing)) return;
    final fps = ctx.viewport.fps.peek();
    final fades = preview?.fades[item.id] ?? _fades(item);
    final top = inner.top + TimelineMetrics.clipLabelRowHeight - 2;
    final alpha = density;
    for (final fadeIn in [true, false]) {
      final ratio = fadeRatio(
        fadeIn ? fades.fadeIn : fades.fadeOut,
        fps,
        item.durationInFrames,
      );
      final x = inner.left + (fadeIn ? ratio : 1 - ratio) * inner.width;
      final box = RRect.fromRectAndRadius(
        Rect.fromLTWH(x - 5, top, 10, 10),
        const Radius.circular(2),
      );
      canvas.drawRRect(
        box.inflate(1),
        _fill(Color.fromRGBO(15, 23, 42, 0.25 * alpha)),
      );
      canvas.drawRRect(box, _fill(Color.fromRGBO(255, 255, 255, alpha)));
      canvas.drawRRect(
        box.deflate(0.5),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = Color.fromRGBO(2, 6, 23, 0.7 * alpha),
      );
      canvas.drawPath(
        Path()
          ..moveTo(x - 3, top + 10)
          ..lineTo(x + 3, top + 10)
          ..lineTo(x, top + 14)
          ..close(),
        _fill(Color.fromRGBO(255, 255, 255, 0.9 * alpha)),
      );
    }
  }

  /// timeline-drop-ghost-previews: where held media would land, a dashed
  /// outline in its kind's color with its name.
  void _paintDropGhosts(Canvas canvas, Rect row, Track track) {
    final ghost = ctx.session.dropGhost.peek();
    if (ghost == null) return;
    final c = ctx.colors;
    for (final g in ghost.items) {
      if (g.trackId != track.id) continue;
      final x = ctx.viewport.frameToScreen(g.from);
      final w = ctx.viewport.frameToX(g.duration);
      final rect = Rect.fromLTWH(x, row.top, w, row.height);
      final color = switch (g.type) {
        ItemType.audio => EcFixedColors.timelineAudio,
        ItemType.image => EcFixedColors.timelineImage,
        _ => EcFixedColors.timelineVideo,
      };
      final box = RRect.fromRectAndRadius(rect, const Radius.circular(4));
      canvas.drawRRect(box, _fill(color.withValues(alpha: 0.2)));
      final border = Paint()
        ..color = color
        ..strokeWidth = 2
        ..style = PaintingStyle.stroke;
      final edge = rect.deflate(1);
      for (final (a, b) in [
        (edge.topLeft, edge.topRight),
        (edge.topRight, edge.bottomRight),
        (edge.bottomRight, edge.bottomLeft),
        (edge.bottomLeft, edge.topLeft),
      ]) {
        final length = (b - a).distance;
        if (length <= 0) continue;
        final step = (b - a) / length;
        for (var d = 0.0; d < length; d += 12) {
          canvas.drawLine(
            a + step * d,
            a + step * math.min(length, d + 6),
            border,
          );
        }
      }
      final label = _text.get(
        g.label,
        ecText(
          EcTailwind.textXs.size,
          color: c.foreground.withValues(alpha: 0.7),
          height: EcTailwind.textXs.height,
        ),
        maxWidth: math.max(0, w - 16),
      );
      label.paint(
        canvas,
        Offset(rect.left + 8, rect.center.dy - label.height / 2),
      );
    }
  }

  static String _plainText(TimelineItem item) {
    final text = (item.text ?? '').replaceAll(RegExp(r'\s+'), ' ').trim();
    return text.isEmpty ? 'Empty text' : text;
  }

  static String _effectsLabel(TimelineItem item) {
    final count = item.effects.where((e) => e['enabled'] != false).length;
    return count > 0 ? '$count effect${count > 1 ? 's' : ''}' : 'No effects';
  }

  /// clip-label-indicators and the missing-media chip.
  void _paintIndicators(Canvas canvas, TimelineItem item, Rect inner) {
    final engine = ctx.engine;
    if (inner.width < 28) return;
    final badges = <(String, Color)>[];
    final keyframes = engine.keyframes.peek()[item.id];
    final hasKeyframes = keyframes != null && keyframes.frames.isNotEmpty;
    if ((item.speed - 1).abs() > 0.0001 && isMediaItem(item)) {
      badges.add(('${item.speed.toStringAsFixed(2)}x', TimelineColors.badge));
    }
    if (item.isReversed) badges.add(('REV', TimelineColors.badge));
    final badgeStyle = ecText(
      10,
      weight: 700,
      mono: true,
      color: TimelineColors.white,
      height: 1,
    );
    // `absolute right-6 … flex items-center gap-1`, in the label row.
    var right = inner.right - 24;
    final centerY = inner.top + TimelineMetrics.clipLabelRowHeight / 2;
    for (final (text, color) in badges.reversed) {
      final label = _text.get(text, badgeStyle);
      final box = Rect.fromLTWH(
        right - label.width - 8,
        centerY - label.height / 2 - 2,
        label.width + 8,
        label.height + 4,
      );
      if (box.left < inner.left + 8) break;
      canvas.drawRRect(
        RRect.fromRectAndRadius(box, const Radius.circular(4)),
        _fill(color),
      );
      label.paint(canvas, Offset(box.left + 4, box.top + 2));
      right = box.left - 4;
    }
    if (hasKeyframes && right - 16 > inner.left + 8) {
      // keyframe-indicator: a 12px Lucide diamond in amber, half filled.
      final center = Offset(right - 8, centerY);
      final path = Path()
        ..moveTo(center.dx, center.dy - 5)
        ..lineTo(center.dx + 5, center.dy)
        ..lineTo(center.dx, center.dy + 5)
        ..lineTo(center.dx - 5, center.dy)
        ..close();
      canvas.drawPath(
        path,
        _fill(TimelineColors.keyframeIcon.withValues(alpha: 0.5)),
      );
      canvas.drawPath(
        path,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..strokeJoin = StrokeJoin.round
          ..color = TimelineColors.keyframeIcon,
      );
    }
    final mediaId = item.mediaId;
    if (mediaId != null && engine.brokenMediaIds.peek().contains(mediaId)) {
      final box = Rect.fromLTWH(
        inner.right - 4 - 16,
        inner.bottom - 4 - 16,
        16,
        16,
      );
      canvas.drawRRect(
        RRect.fromRectAndRadius(box, const Radius.circular(4)),
        _fill(ctx.colors.destructive.withValues(alpha: 0.9)),
      );
      _icon(
        LucideIcons.link2Off,
        12,
        ctx.colors.destructiveForeground,
      ).paint(canvas, box.topLeft + const Offset(2, 2));
    }
  }

  SourceTiming _timing(TimelineItem item) {
    final media = item.mediaId == null
        ? null
        : ctx.engine.media.peek()[item.mediaId!];
    final json = media?.json;
    return sourceTiming(
      item,
      fps: ctx.viewport.fps.peek(),
      mediaFps: (json?['fps'] as num?)?.toDouble(),
      mediaDuration: (json?['duration'] as num?)?.toDouble() ?? 0,
    );
  }

  /// clip-filmstrip: 16:9 tiles across the clip, each the frame nearest its
  /// middle, cover-cropped.
  void _paintFilmstrip(
    Canvas canvas,
    TimelineItem item,
    Rect area,
    TimelinePreview? preview,
  ) {
    final mediaId = item.mediaId!;
    final media = ctx.media;
    if (!media.hasFilmstrip(mediaId)) return;
    var timing = _timing(item);
    final slip = preview?.slipSeconds[item.id];
    if (slip != null) {
      timing = (
        start: timing.start + slip,
        end: timing.end == null ? null : timing.end! + slip,
        duration: timing.duration,
        trim: timing.trim,
        speed: timing.speed,
        reversed: timing.reversed,
      );
    }
    final pps = ctx.viewport.pixelsPerSecond.peek();
    final height = area.height;
    final tile = math.max(1.0, (height * 16 / 9).roundToDouble());
    final viewWidth = ctx.viewport.width.peek();
    final visibleStart = math.max(0.0, -area.left);
    final visibleEnd = math.min(area.width, viewWidth - area.left);
    if (visibleEnd <= visibleStart) return;
    final firstTile = (visibleStart / tile).floor();
    final lastTile = (visibleEnd / tile).ceil();
    final stride = math.max(1, ((lastTile - firstTile) / 64).ceil());
    final paint = Paint()..filterQuality = FilterQuality.low;
    for (var slot = firstTile; slot < lastTile; slot += stride) {
      final x = slot * tile;
      final w = tile * stride;
      final second = sourceSecondAt(timing, x + w / 2, pps);
      final image = media.frameNear(mediaId, second);
      if (image == null) continue;
      final dst = Rect.fromLTWH(area.left + x, area.top, w, height);
      final scale = math.max(w / image.width, height / image.height);
      final srcW = w / scale;
      final srcH = height / scale;
      final src = Rect.fromLTWH(
        (image.width - srcW) / 2,
        (image.height - srcH) / 2,
        srcW,
        srcH,
      );
      canvas.drawImageRect(image, src, dst, paint);
    }
  }

  /// clip-waveform: one column per pixel, the window's peak and mean shaped
  /// by `computeWaveformAmplitude`, mirrored about the middle.
  void _paintWaveform(
    Canvas canvas,
    TimelineItem item,
    Rect area,
    TimelinePreview? preview,
  ) {
    // `.bg-waveform-gradient`
    canvas.drawRect(
      area,
      Paint()
        ..shader = ui.Gradient.linear(
          area.topCenter,
          area.bottomCenter,
          [
            TimelineColors.waveformGradientEdge,
            TimelineColors.waveformGradientCenter,
            TimelineColors.waveformGradientEdge,
          ],
          const [0, 0.5, 1],
        ),
    );
    final pps = ctx.viewport.pixelsPerSecond.peek();
    final waveform = ctx.media.waveform(item.mediaId!, waveformLevelFor(pps));
    final centerY = area.center.dy;
    if (waveform == null || waveform.sampleCount == 0) {
      // No peaks: a flat `bg-foreground/20` line.
      canvas.drawRect(
        Rect.fromLTWH(area.left, centerY - 0.5, area.width, 1),
        _fill(ctx.colors.foreground.withValues(alpha: 0.2)),
      );
      return;
    }
    var timing = _timing(item);
    final slip = preview?.slipSeconds[item.id];
    if (slip != null) {
      timing = (
        start: timing.start + slip,
        end: timing.end == null ? null : timing.end! + slip,
        duration: timing.duration,
        trim: timing.trim,
        speed: timing.speed,
        reversed: timing.reversed,
      );
    }
    final viewWidth = ctx.viewport.width.peek();
    final startX = math.max(0, (-area.left).floor());
    final endX = math.min(area.width, viewWidth - area.left).ceil();
    if (endX <= startX) return;
    final rate = waveform.sampleRate;
    final count = waveform.sampleCount;
    final peaks = waveform.peaks;
    final stereo = waveform.stereo;
    final norm = waveform.maxPeak > 0 ? waveform.maxPeak : 1.0;
    // The waveform scales with the clip's gain; its well doesn't.
    final gain = volumeWaveformScale(preview?.volumes[item.id] ?? item.volume);
    final maxHeight = math.max(1.0, area.height / 2 - 3) * gain;
    final pointWindow = math.max(1 / rate, (1 / pps) * timing.speed * 0.5);
    final perPoint = math.max(1, (pointWindow * rate).ceil());
    final half = perPoint ~/ 2;
    final amplitudes = List<double>.filled(endX - startX + 1, 0);
    for (var x = startX; x <= endX; x++) {
      final second = sourceSecondAt(timing, x.toDouble(), pps);
      if (second < 0 || second > timing.duration || rate <= 0) continue;
      final index = math.min(count - 1, (second * rate).floor());
      if (index < 0) continue;
      final from = math.max(0, index - half);
      final to = math.min(count, index + half + 1);
      var peak = 0.0;
      var sum = 0.0;
      for (var i = from; i < to; i++) {
        final value = stereo
            ? math.max(peaks[i * 2], peaks[i * 2 + 1])
            : peaks[i];
        if (value > peak) peak = value;
        sum += value;
      }
      amplitudes[x - startX] =
          waveformAmplitude(peak, sum, to - from, norm) * maxHeight;
    }
    final path = Path()..moveTo(area.left + startX, centerY);
    for (var x = startX; x <= endX; x++) {
      path.lineTo(area.left + x, centerY - amplitudes[x - startX]);
    }
    for (var x = endX; x >= startX; x--) {
      path.lineTo(area.left + x, centerY + amplitudes[x - startX]);
    }
    path.close();
    canvas.drawPath(path, _fill(TimelineColors.waveformFill));
    canvas.drawPath(
      path,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 0.75
        ..color = TimelineColors.waveformStroke,
    );
  }

  /// Trim handles (trim-handles.svelte), rate-stretch handles
  /// (stretch-handles.svelte) and the halos of a gesture (edge-halos).
  void _paintEdges(
    Canvas canvas,
    TimelineItem item,
    Rect rect, {
    required TrimIntent? intent,
    required bool selected,
    required EditTool tool,
    required TimelinePreview? preview,
    required bool gesture,
  }) {
    final halo = preview?.halos[item.id];
    if (halo != null) {
      if (halo.start) {
        _edge(
          canvas,
          rect,
          true,
          halo.constrainedStart
              ? TimelineColors.constrained
              : TimelineColors.free,
        );
      }
      if (halo.end) {
        _edge(
          canvas,
          rect,
          false,
          halo.constrainedEnd
              ? TimelineColors.constrained
              : TimelineColors.free,
        );
      }
      return;
    }
    final fading = preview?.fades.containsKey(item.id) ?? false;
    if ((hasVisualFades(item) || item.type == ItemType.audio) &&
        tool == EditTool.select &&
        (!gesture || fading)) {
      _paintFadeHandles(
        canvas,
        item,
        rect,
        preview,
        shown: selected || (!ctx.touch && intent != null) || _hovered(item),
      );
    }
    if (gesture) return;
    final trimTool = tool == EditTool.select || tool == EditTool.trimEdit;
    if (tool == EditTool.rateStretch &&
        (intent != null || (ctx.touch && selected))) {
      if (!isRateStretchable(item)) return;
      // A 1px `bg-primary/85` line at each edge, ringed white/12.
      for (final start in [true, false]) {
        final x = start ? rect.left : rect.right - 1;
        final line = Rect.fromLTWH(x, rect.top, 1, rect.height);
        canvas.drawRect(line.inflate(1), _fill(TimelineColors.stretchRing));
        canvas.drawRect(
          line,
          _fill(ctx.colors.primary.withValues(alpha: 0.85)),
        );
      }
      return;
    }
    if (!trimTool) return;
    if (ctx.touch) {
      // On touch the selection carries its handles: nothing hovers.
      if (!selected) return;
      _edge(canvas, rect, true, TimelineColors.trim);
      _edge(canvas, rect, false, TimelineColors.trim);
      return;
    }
    if (intent == null) return;
    final colors = intent.isRoll
        ? TimelineColors.roll
        : intent.isRipple
        ? TimelineColors.ripple
        : TimelineColors.trim;
    _edge(canvas, rect, intent.isStart, colors, roll: intent.isRoll);
  }

  bool _hovered(TimelineItem item) =>
      !ctx.touch && ctx.session.hover.peek()?.itemId == item.id;

  /// One edge: a 2px line with its glow and an 8px fade inward; a roll adds
  /// the same mirrored outside.
  void _edge(
    Canvas canvas,
    Rect rect,
    bool start,
    EdgeColors colors, {
    bool roll = false,
  }) {
    void side(bool inward) {
      final towardRight = start == inward;
      final x = start
          ? (inward ? rect.left : rect.left - 2)
          : (inward ? rect.right - 2 : rect.right);
      final line = Rect.fromLTWH(x, rect.top, 2, rect.height);
      canvas.drawRect(
        line,
        Paint()
          ..color = colors.glow
          ..maskFilter = MaskFilter.blur(BlurStyle.normal, colors.glowBlur / 2),
      );
      canvas.drawRect(line, _fill(colors.edge));
      final fade = towardRight
          ? Rect.fromLTWH(line.right, rect.top, 8, rect.height)
          : Rect.fromLTWH(line.left - 8, rect.top, 8, rect.height);
      canvas.drawRect(
        fade,
        Paint()
          ..shader = ui.Gradient.linear(
            towardRight ? fade.centerLeft : fade.centerRight,
            towardRight ? fade.centerRight : fade.centerLeft,
            [colors.fade, colors.fade.withValues(alpha: 0)],
          ),
      );
    }

    side(true);
    if (roll) side(false);
  }

  /// transition-item.svelte's bridge over the cut.
  void _paintTransitions(
    Canvas canvas,
    Rect row,
    Track track,
    TimelinePreview? preview,
  ) {
    final engine = ctx.engine;
    final byId = engine.items.peek();
    final selectedId = engine.selectedTransitionId.peek();
    final hover = ctx.session.hover.peek();
    final viewport = ctx.viewport;
    final c = ctx.colors;
    for (var t in engine.transitions.peek()) {
      if (t.trackId != track.id) continue;
      if (preview?.hiddenTransitions.contains(t.id) ?? false) continue;
      final resized = preview?.transitionDurations[t.id];
      if (resized != null) {
        t = Transition({...t.json, 'durationInFrames': resized});
      }
      var left = byId[t.leftClipId];
      var right = byId[t.rightClipId];
      if (left == null || right == null) continue;
      if (preview?.items[left.id] case final p?) {
        left = TimelineItem({
          ...left.json,
          'from': p.from,
          'durationInFrames': p.duration,
        });
      }
      if (preview?.items[right.id] case final p?) {
        right = TimelineItem({
          ...right.json,
          'from': p.from,
          'durationInFrames': p.duration,
        });
      }
      final (x, w) = transitionBridgeRect(left, right, t, viewport.frameToX);
      final screenX = x - viewport.scrollX.peek();
      if (screenX > viewport.width.peek() || screenX + w < 0) continue;
      final rect = Rect.fromLTRB(
        screenX,
        row.top + TimelineMetrics.clipLabelRowHeight + 1,
        screenX + w,
        row.bottom - 1,
      );
      final selected = t.id == selectedId;
      final orange = selected || hover?.itemId == 'transition:${t.id}';
      final box = RRect.fromRectAndRadius(rect, const Radius.circular(2));
      // `shadow-[0_0_0_1px_…]`: a 1px ring outside the border.
      canvas.drawRRect(
        box.inflate(0.5),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = orange
              ? cssColorMix(c.primary, const Color(0x00000000), 0.18)
              : TimelineColors.transitionRing,
      );
      if (orange) {
        canvas.drawRRect(box, _fill(c.primary.withValues(alpha: 0.1)));
      }
      canvas.drawRRect(
        box.deflate(0.5),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = orange
              ? c.primary.withValues(alpha: 0.9)
              : TimelineColors.transitionBorder,
      );
      final innerBox = rect.deflate(1);
      canvas.drawRect(
        Rect.fromLTWH(innerBox.left, innerBox.top, innerBox.width, 1),
        _fill(TimelineColors.transitionTopLine),
      );
      canvas.drawRect(
        Rect.fromLTWH(innerBox.left, innerBox.bottom - 1, innerBox.width, 1),
        _fill(TimelineColors.transitionBottomLine),
      );
      if (resized != null) {
        // `ring-2 ring-inset ring-purple-400` while resizing.
        canvas.drawRRect(
          box.deflate(1),
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2
            ..color = TimelineColors.adjustmentBorder,
        );
      } else if (selected) {
        // `ring-2 ring-inset ring-primary`
        canvas.drawRRect(
          box.deflate(1),
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2
            ..color = c.primary,
        );
      }
    }
  }

  @override
  bool shouldRepaint(SectionPainter oldDelegate) =>
      oldDelegate.ctx != ctx || oldDelegate.kind != kind;
}

// --- overlays: snap guide, marquee, readouts --------------------------------

/// timeline-guidelines.svelte's snap line, the marquee, and the gesture's
/// floating readout, over the tracks.
class OverlayPainter extends CustomPainter {
  OverlayPainter(this.ctx, {required super.repaint});

  final TimelinePaintContext ctx;

  @override
  void paint(Canvas canvas, Size size) {
    final c = ctx.colors;
    final snap = ctx.session.snapFrame.peek();
    if (snap != null) {
      final x = ctx.viewport.frameToScreen(snap).roundToDouble();
      final line = Rect.fromLTWH(x, 0, 1, size.height);
      canvas.drawRect(
        line.inflate(2),
        Paint()
          ..color = c.timelineSnap.withValues(alpha: 0.9)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2),
      );
      canvas.drawRect(line, _fill(c.timelineSnap.withValues(alpha: 0.9)));
    }

    final marquee = ctx.session.marquee.peek();
    if (marquee != null) {
      final rect = Rect.fromLTRB(
        marquee.left,
        marquee.top,
        marquee.right,
        marquee.bottom,
      );
      canvas.drawRect(
        rect,
        _fill(c.primary.withValues(alpha: TimelineColors.marqueeFillAlpha)),
      );
      _dashedRect(canvas, rect.deflate(1), c.primary);
    }

    final drag = ctx.session.trackDrag.peek();
    if (drag != null) {
      // The track drop indicator, across the lanes too.
      for (final section in ctx.viewport.sections.peek()) {
        if (section.kind != drag.kind || section.rows.isEmpty) continue;
        final rows = section.rows;
        final index = drag.insertIndex.clamp(0, rows.length);
        final gap = index == rows.length
            ? rows.last.top + rows.last.track.height
            : rows[index].top;
        final y = section.top + gap - section.scrollY;
        canvas.drawRect(
          Rect.fromLTWH(0, y - 1, size.width, 2),
          _fill(c.primary),
        );
      }
    }

    final readout = ctx.session.preview.peek()?.readout;
    if (readout != null) _paintReadout(canvas, readout);
  }

  static void _dashedRect(Canvas canvas, Rect rect, Color color) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 2
      ..style = PaintingStyle.stroke;
    void dashed(Offset a, Offset b) {
      final length = (b - a).distance;
      final direction = (b - a) / length;
      for (var d = 0.0; d < length; d += 12) {
        canvas.drawLine(
          a + direction * d,
          a + direction * math.min(length, d + 6),
          paint,
        );
      }
    }

    dashed(rect.topLeft, rect.topRight);
    dashed(rect.topRight, rect.bottomRight);
    dashed(rect.bottomRight, rect.bottomLeft);
    dashed(rect.bottomLeft, rect.topLeft);
  }

  void _paintReadout(Canvas canvas, Readout readout) {
    final viewport = ctx.viewport;
    final item = ctx.engine.items.peek()[readout.itemId];
    if (item == null) return;
    final p = ctx.session.preview.peek()?.items[item.id];
    final from = p?.from ?? item.from;
    final duration = p?.duration ?? item.durationInFrames;
    final trackId = p?.trackId ?? item.trackId;
    double? top;
    for (final s in viewport.sections.peek()) {
      final rowTop = s.rowTop(trackId);
      if (rowTop != null) top = s.top + rowTop + 1;
    }
    if (top == null) return;
    final left = viewport.frameToScreen(from);
    final right = left + viewport.frameToX(duration);
    if (readout.edge == null) {
      // floating-readout.svelte: `rounded bg-slate-950/95 px-1.5 py-0.5
      // text-[10px] font-medium text-white shadow-lg`, 6px over the clip.
      final text = _text.get(
        readout.text,
        ecText(10, weight: 500, color: TimelineColors.white, height: 1.5),
      );
      // Over a handle when it names one, else over the clip's middle.
      final at = readout.at;
      final anchorX = at == null ? (left + right) / 2 : left + at.dx;
      final anchorY = at == null ? top : top + at.dy;
      final box = Rect.fromCenter(
        center: Offset(
          anchorX,
          math.max(4, anchorY - 6) - (text.height + 4) / 2,
        ),
        width: text.width + 12,
        height: text.height + 4,
      );
      _shadowBox(canvas, box, oklch(0.129, 0.042, 264.695, 0.95), 4);
      text.paint(canvas, box.topLeft + const Offset(6, 2));
      return;
    }
    // trim-info-overlay.svelte: delta over duration, `font-mono text-[11px]
    // font-semibold`, on `bg-neutral-950/90` ringed white/15.
    final style = ecText(
      11,
      weight: 600,
      mono: true,
      color: TimelineColors.white,
      height: 1.25,
      features: EcType.tabular,
    );
    final delta = _text.get(readout.text, style);
    final detail = _text.get(
      readout.detail ?? '',
      style.copyWith(color: const Color(0xCCFFFFFF)),
    );
    final w = math.max(58.0, math.max(delta.width, detail.width) + 12);
    final h = delta.height + detail.height + 4;
    final edgeX = readout.edge! ? left : right;
    final box = Rect.fromLTWH(
      readout.edge! ? edgeX - 2 : edgeX - w + 2,
      top - h,
      w,
      h,
    );
    _shadowBox(canvas, box, oklch(0.145, 0, 0, 0.9), 2);
    canvas.drawRRect(
      RRect.fromRectAndRadius(box, const Radius.circular(2)),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1
        ..color = const Color(0x26FFFFFF),
    );
    delta.paint(canvas, Offset(box.center.dx - delta.width / 2, box.top + 2));
    detail.paint(
      canvas,
      Offset(box.center.dx - detail.width / 2, box.top + 2 + delta.height),
    );
  }

  static void _shadowBox(Canvas canvas, Rect box, Color color, double radius) {
    final rrect = RRect.fromRectAndRadius(box, Radius.circular(radius));
    canvas.drawRRect(
      rrect.shift(const Offset(0, 2)),
      Paint()
        ..color = const Color(0x73000000)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 4),
    );
    canvas.drawRRect(rrect, _fill(color));
  }

  @override
  bool shouldRepaint(OverlayPainter oldDelegate) => oldDelegate.ctx != ctx;
}

// --- the playhead and the skim line ----------------------------------------

/// playhead-marks.svelte over the ruler and tracks, with the hover skim line
/// (timeline-preview-scrubber-visual.svelte). The only painter that reads
/// the playing frame.
class PlayheadPainter extends CustomPainter {
  PlayheadPainter(this.ctx, {required super.repaint});

  final TimelinePaintContext ctx;

  @override
  void paint(Canvas canvas, Size size) {
    final viewport = ctx.viewport;
    final engine = ctx.engine;
    final maxFrame = viewport.maxFrame.peek();
    final width = viewport.width.peek();
    final scrollX = viewport.scrollX.peek();
    final top = TimelineMetrics.ioLaneHeight;
    final c = ctx.colors;

    final skim = engine.previewFrame.peek();
    final scrubbing = ctx.session.scrubFrame.peek() != null;
    if (skim != null && !scrubbing && !engine.isPlaying.peek()) {
      final frame = skim.clamp(0, maxFrame);
      final x = viewport.frameToScreen(frame);
      if (x >= -1 && x <= width + 1) {
        final tool = engine.activeTool.peek();
        final (line, handle) = switch (tool) {
          EditTool.razor => (
            TimelineColors.skimLineRazor,
            TimelineColors.skimHandleRazor,
          ),
          EditTool.rateStretch => (
            TimelineColors.skimLineStretch,
            TimelineColors.skimHandleStretch,
          ),
          EditTool.trimEdit => (
            TimelineColors.skimLineTrim,
            TimelineColors.skimHandleTrim,
          ),
          _ => (TimelineColors.skimLine, TimelineColors.skimHandle),
        };
        canvas.drawRect(
          Rect.fromLTRB(x, top + 12, x + 1, size.height),
          _fill(line),
        );
        canvas.drawRRect(
          RRect.fromRectAndCorners(
            Rect.fromLTWH(x + 0.5 - 4, top, 8, 12),
            bottomLeft: const Radius.circular(2),
            bottomRight: const Radius.circular(2),
          ),
          _fill(handle),
        );
        // `-top-[22px] rounded bg-black/80 px-1.5 py-0.5 font-mono
        // text-[10px] leading-3`, above the ruler.
        final label = _text.get(
          formatTimecode(frame, viewport.fps.peek()),
          ecText(10, mono: true, color: TimelineColors.white, height: 1.2),
        );
        final box = Rect.fromLTWH(
          x + 0.5 - (label.width + 12) / 2,
          -22,
          label.width + 12,
          label.height + 4,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(box, const Radius.circular(4)),
          _fill(TimelineColors.skimTooltip),
        );
        label.paint(canvas, box.topLeft + const Offset(6, 2));
      }
    }

    final frame = (ctx.session.scrubFrame.peek() ?? engine.currentFrame.peek())
        .clamp(0, maxFrame);
    final x = (viewport.frameToX(frame)).roundToDouble() - scrollX;
    if (x < -8 || x > width + 8) return;
    final playhead = c.timelinePlayhead;
    // The line: `w-px -translate-x-1/2`, glowing at 65%.
    final line = Rect.fromLTRB(x - 0.5, top, x + 0.5, size.height);
    canvas.drawRect(
      line.inflate(1.5),
      Paint()
        ..color = cssColorMix(playhead, const Color(0x00000000), 0.65)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2.5),
    );
    canvas.drawRect(line, _fill(playhead));
    // The flag: `h-3 w-2 rounded-b-[2px] border border-timeline-playhead/60`.
    final flag = RRect.fromRectAndCorners(
      Rect.fromLTWH(x - 4, top, 8, 12),
      bottomLeft: const Radius.circular(2),
      bottomRight: const Radius.circular(2),
    );
    canvas.drawRRect(
      flag.inflate(1),
      Paint()
        ..color = cssColorMix(playhead, const Color(0x00000000), 0.55)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3.5),
    );
    canvas.drawRRect(flag, _fill(playhead));
    canvas.drawRRect(
      flag.deflate(0.5),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1
        ..color = playhead.withValues(alpha: 0.6),
    );
  }

  @override
  bool shouldRepaint(PlayheadPainter oldDelegate) => oldDelegate.ctx != ctx;
}
