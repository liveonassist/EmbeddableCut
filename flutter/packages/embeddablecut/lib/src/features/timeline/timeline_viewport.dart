// SPDX-License-Identifier: MIT
//
// What part of the timeline is on screen: zoom (zoom-store.ts, local to each
// editor as on the web), horizontal scroll, and the video and audio
// sections' layout and vertical scroll (timeline.svelte, track-resize.ts).
// Everything that draws reads it; nothing in it rebuilds a widget.

import 'dart:math' as math;

import 'package:signals/signals.dart';

import '../../engine/engine_state.dart';
import '../../models/timeline.dart';
import 'timeline_math.dart';
import 'timeline_style.dart';

/// One of the timeline's two stacks: video tracks above the divider over
/// their new-track zone, audio tracks below it above theirs.
class TrackSection {
  const TrackSection({
    required this.kind,
    required this.top,
    required this.height,
    required this.zoneHeight,
    required this.rows,
    required this.scrollY,
  });

  final TrackKind kind;

  /// Where the pane starts, below the ruler.
  final double top;
  final double height;

  /// The empty band that drops onto a new track: above video, below audio.
  final double zoneHeight;

  /// Each track with its top in the section's content.
  final List<({Track track, double top})> rows;

  /// How far the pane's content is scrolled.
  final double scrollY;

  double get contentHeight =>
      zoneHeight + rows.fold(0.0, (sum, row) => sum + row.track.height);

  double get maxScrollY => math.max(0, contentHeight - height);

  /// The row under [y] (pane coordinates), if any.
  ({Track track, double top})? rowAt(double y) {
    final contentY = y + scrollY;
    for (final row in rows) {
      if (contentY >= row.top && contentY < row.top + row.track.height) {
        return row;
      }
    }
    return null;
  }

  /// [trackId]'s top in pane coordinates.
  double? rowTop(String trackId) {
    for (final row in rows) {
      if (row.track.id == trackId) return row.top - scrollY;
    }
    return null;
  }
}

class TimelineViewport {
  TimelineViewport(this.engine);

  final EngineState engine;

  /// `level`: pixels per second over 100.
  final zoomLevel = signal(1.0);
  final _scrollX = signal(0.0);

  /// The tracks' visible width and height, below the ruler, beside the
  /// headers. The layout writes them.
  final width = signal(0.0);
  final height = signal(0.0);

  /// The divider's position from the top, once moved; null centers it.
  final divider = signal<double?>(null);

  /// How far the video section is scrolled from where it rests
  /// ([videoRestScroll]).
  final videoScrollOffset = signal(0.0);
  final audioScrollY = signal(0.0);

  late final pixelsPerSecond = computed(
    () => zoomLevel.value * TimelineZoom.pixelsPerSecondAt100,
  );
  late final fps = computed(
    () => engine.fps.value > 0 ? engine.fps.value : 30.0,
  );

  /// The content's length in seconds, at least 10 (timeline-content's
  /// `actualDuration`).
  late final contentSeconds = computed(
    () => math.max(engine.maxItemEndFrame.value / fps.value, 10.0),
  );

  /// The last frame a scrub or the playhead may reach (`maxTimelineFrame`).
  late final maxFrame = computed(
    () => (contentSeconds.value * fps.value).floor(),
  );

  late final contentWidth = computed(
    () => timelineWidth(
      contentSeconds.value * pixelsPerSecond.value,
      width.value,
    ),
  );

  late final maxScrollX = computed(
    () => math.max(0.0, contentWidth.value - width.value),
  );

  /// The horizontal scroll, held inside the content.
  late final scrollX = computed(
    () => _scrollX.value.clamp(0.0, maxScrollX.value),
  );

  /// The tracks the timeline draws, by section.
  /// A row resize under way: the height it began at, and whether it sizes
  /// every track (Alt).
  ({double start, bool all})? resizing;

  /// Heights a row resize is previewing, before the engine has them.
  final heightOverrides = signal<Map<String, double>>(const {});

  late final lanes = computed(() {
    final overrides = heightOverrides.value;
    return [
      for (final track in laneTracks(engine.orderedTracks.value))
        if (trackKindOf(track) != null)
          if (overrides[track.id] case final height?)
            Track({...track.json, 'height': height})
          else
            track,
    ];
  });

  late final sections = computed(() {
    final tracks = lanes.value;
    final video = [
      for (final t in tracks)
        if (trackKindOf(t) == TrackKind.video) t,
    ];
    final audio = [
      for (final t in tracks)
        if (trackKindOf(t) == TrackKind.audio) t,
    ];
    double sum(List<Track> list) =>
        list.fold(0.0, (total, track) => total + track.height);
    final layout = sectionLayout(
      viewportHeight: height.value,
      videoHeight: sum(video),
      audioHeight: sum(audio),
      divider: divider.value,
    );
    final result = <TrackSection>[];
    if (video.isNotEmpty) {
      final zone = math.max(
        TimelineMetrics.minZoneHeight,
        layout.videoPane - sum(video),
      );
      var top = zone;
      final rows = [
        for (final track in video)
          (track: track, top: (top += track.height) - track.height),
      ];
      final content = zone + sum(video);
      final max = math.max(0.0, content - layout.videoPane);
      result.add(
        TrackSection(
          kind: TrackKind.video,
          top: 0,
          height: layout.videoPane,
          zoneHeight: zone,
          rows: rows,
          scrollY: (videoRestScroll(zone, max) + videoScrollOffset.value).clamp(
            0.0,
            max,
          ),
        ),
      );
    }
    if (audio.isNotEmpty) {
      final zone = math.max(
        TimelineMetrics.minZoneHeight,
        layout.audioPane - sum(audio),
      );
      var top = 0.0;
      final rows = [
        for (final track in audio)
          (track: track, top: (top += track.height) - track.height),
      ];
      final content = zone + sum(audio);
      final max = math.max(0.0, content - layout.audioPane);
      result.add(
        TrackSection(
          kind: TrackKind.audio,
          top: layout.hasSections
              ? layout.videoPane + TimelineMetrics.sectionDividerHeight
              : 0,
          height: layout.audioPane,
          zoneHeight: zone,
          rows: rows,
          scrollY: audioScrollY.value.clamp(0.0, max),
        ),
      );
    }
    return result;
  });

  late final sectionBounds = computed(() {
    final tracks = lanes.value;
    double sum(TrackKind kind) => tracks
        .where((t) => trackKindOf(t) == kind)
        .fold(0.0, (total, track) => total + track.height);
    return sectionLayout(
      viewportHeight: height.value,
      videoHeight: sum(TrackKind.video),
      audioHeight: sum(TrackKind.audio),
      divider: divider.value,
    );
  });

  // --- conversions, read without subscribing (for gestures and paint) ----

  double get _pps => pixelsPerSecond.peek();
  double get _fps => fps.peek();

  /// A frame's x in the content.
  double frameToX(num frame) => frame / _fps * _pps;

  /// A frame's x on screen, the tracks' left edge at 0.
  double frameToScreen(num frame) => frameToX(frame) - scrollX.peek();

  /// The nearest frame to a content x.
  int xToFrame(double x) => (x / _pps * _fps).round();

  /// The frame under a content x, unrounded.
  double xToFramePrecise(double x) => x / _pps * _fps;

  double pixelsToFrames(double pixels) => pixels / _pps * _fps;

  // --- scrolling -------------------------------------------------------

  void scrollTo(double x) => _scrollX.value = x.clamp(0.0, maxScrollX.peek());

  void scrollBy(double dx) => scrollTo(scrollX.peek() + dx);

  /// Where the video section rests: its tracks against the divider, as the
  /// web anchors them (`getBottomAnchoredSectionScrollTop`), unless they
  /// overflow the pane; then the top track's header and label row show,
  /// rather than the bottom one's lower half.
  static double videoRestScroll(double zone, double maxScroll) =>
      math.min(zone, maxScroll);

  /// Scrolls [section] by [dy], down positive.
  void scrollSectionBy(TrackKind section, double dy) {
    for (final s in sections.peek()) {
      if (s.kind != section) continue;
      final next = (s.scrollY + dy).clamp(0.0, s.maxScrollY);
      if (section == TrackKind.video) {
        videoScrollOffset.value =
            next - videoRestScroll(s.zoneHeight, s.maxScrollY);
      } else {
        audioScrollY.value = next;
      }
    }
  }

  // --- zooming (zoom-anchor.ts) ------------------------------------------

  /// Zooms to [level], keeping the time under [anchorX] (screen x) there.
  void zoomTo(double level, double anchorX) {
    final next = level.clamp(TimelineZoom.min, TimelineZoom.max);
    final maxSeconds = contentWidth.peek() / _pps;
    final anchorSeconds = ((scrollX.peek() + anchorX) / _pps).clamp(
      0.0,
      maxSeconds,
    );
    batch(() {
      zoomLevel.value = next;
      _scrollX.value = math.max(
        0,
        anchorSeconds * next * TimelineZoom.pixelsPerSecondAt100 - anchorX,
      );
    });
  }

  /// Zooms keeping the playhead where it is on screen (the header's
  /// buttons and slider).
  void zoomAroundPlayhead(double level) {
    final frame = engine.currentFrame.peek();
    final seconds = (frame / _fps).clamp(0.0, contentWidth.peek() / _pps);
    zoomTo(level, seconds * _pps - scrollX.peek());
  }

  void zoomIn() =>
      zoomAroundPlayhead(zoomLevel.peek() * TimelineZoom.buttonFactor);

  void zoomOut() =>
      zoomAroundPlayhead(zoomLevel.peek() / TimelineZoom.buttonFactor);

  /// `handleZoomToFit`: the whole content in view, from the start.
  void zoomToFit() {
    final w = width.peek();
    if (w <= 0) return;
    batch(() {
      zoomLevel.value = zoomToFitLevel(w, contentSeconds.peek());
      _scrollX.value = 0;
    });
  }

  /// `ZOOM_TO_100`: 100%, around [frame].
  void zoomTo100(int frame) {
    final screen = frameToScreen(frame);
    zoomTo(1, screen.clamp(0.0, width.peek()));
  }

  /// The header slider's log scale (timeline-header-zoom-controls.svelte).
  static double sliderToZoom(double value) =>
      TimelineZoom.min *
      math.pow(TimelineZoom.max / TimelineZoom.min, value).toDouble();

  static double zoomToSlider(double zoom) =>
      math.log(zoom / TimelineZoom.min) /
      math.log(TimelineZoom.max / TimelineZoom.min);

  /// Keeps [frame] on screen while playing: when it passes the right edge,
  /// the view turns a page so it sits near the left.
  void follow(int frame) {
    final w = width.peek();
    if (w <= 0) return;
    final x = frameToX(frame);
    final left = scrollX.peek();
    if (x > left + w * 0.95 || x < left) scrollTo(x - w * 0.05);
  }
}
