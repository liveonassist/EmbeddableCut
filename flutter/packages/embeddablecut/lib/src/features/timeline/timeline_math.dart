// SPDX-License-Identifier: MIT
//
// Ports of the engine's pure timeline functions, so a gesture's live preview
// lands where the engine's action will put it. Each names its source under
// engine/src/features/timeline/ (or ui/src/features/timeline/). The engine's
// own action re-checks everything on commit; these only have to agree.

import 'dart:math' as math;

import '../../models/timeline.dart';
import 'timeline_style.dart';

// --- tracks (utils/classic-tracks.ts, group-utils.ts) ----------------------

enum TrackKind { video, audio }

final _videoName = RegExp(r'^V(\d+)$', caseSensitive: false);
final _audioName = RegExp(r'^A(\d+)$', caseSensitive: false);

/// `getTrackKind`: the track's kind, or its classic name's.
TrackKind? trackKindOf(Track track) {
  if (track.kind == 'video') return TrackKind.video;
  if (track.kind == 'audio') return TrackKind.audio;
  if (_videoName.hasMatch(track.name)) return TrackKind.video;
  if (_audioName.hasMatch(track.name)) return TrackKind.audio;
  return null;
}

/// `isTrackDisabled`: a video track hidden, an audio track muted.
bool isTrackDisabled(Track track) => switch (trackKindOf(track)) {
  TrackKind.audio => track.muted,
  TrackKind.video => !track.visible,
  null => !track.visible || track.muted,
};

/// The tracks the timeline draws, top to bottom: group containers and the
/// children of collapsed groups aren't lanes.
List<Track> laneTracks(List<Track> ordered) {
  final collapsed = {
    for (final track in ordered)
      if (track.isGroup && track.isCollapsed) track.id,
  };
  return [
    for (final track in ordered)
      if (!track.isGroup && !collapsed.contains(track.parentTrackId)) track,
  ];
}

/// `getVisibleTrackIds`: tracks whose items snap, as shown ones do.
Set<String> visibleTrackIds(List<Track> tracks) {
  final hidden = {
    for (final track in tracks)
      if (!track.visible) track.id,
  };
  return {
    for (final track in tracks)
      if (track.visible && !hidden.contains(track.parentTrackId)) track.id,
  };
}

// --- ruler (components/timeline-ruler-viewport-canvas.ts) -------------------

typedef RulerInterval = ({double seconds, int minorTicks});

/// `getTimelineRulerInterval`
RulerInterval rulerInterval(double pixelsPerSecond) {
  if (pixelsPerSecond >= 180) return (seconds: 15 / 30, minorTicks: 3);
  if (pixelsPerSecond >= 120) return (seconds: 25 / 30, minorTicks: 3);
  if (pixelsPerSecond >= 80) return (seconds: 1, minorTicks: 4);
  if (pixelsPerSecond >= 50) return (seconds: 2, minorTicks: 2);
  if (pixelsPerSecond >= 24) return (seconds: 5, minorTicks: 2);
  if (pixelsPerSecond >= 12) return (seconds: 10, minorTicks: 2);
  if (pixelsPerSecond >= 4) return (seconds: 30, minorTicks: 3);
  if (pixelsPerSecond >= 2) return (seconds: 60, minorTicks: 3);
  if (pixelsPerSecond >= 1) return (seconds: 120, minorTicks: 2);
  if (pixelsPerSecond >= 0.5) return (seconds: 300, minorTicks: 2);
  if (pixelsPerSecond >= 0.2) return (seconds: 600, minorTicks: 3);
  return (seconds: 1800, minorTicks: 2);
}

// --- layout (utils/timeline-layout.ts, utils/track-resize.ts) ---------------

double _clamp(double value, double min, double max) =>
    math.max(min, math.min(max, value));

/// `getZoomToFitLevel`
double zoomToFitLevel(double containerWidth, double contentSeconds) {
  final duration = math.max(10.0, contentSeconds);
  final target = math.max(0.0, containerWidth - 50);
  return _clamp(target / (duration * 100), TimelineZoom.min, TimelineZoom.max);
}

/// `getTimelineRightScrollRoom`
double rightScrollRoom(double viewportWidth) =>
    viewportWidth <= 0 ? 240 : _clamp(viewportWidth * 0.35, 240, 480);

/// `getTimelineWidth`: content plus room to scroll past its end.
double timelineWidth(double contentWidth, double viewportWidth) =>
    viewportWidth <= 0
    ? math.max(0, contentWidth)
    : math.max(viewportWidth, contentWidth + rightScrollRoom(viewportWidth));

/// `getTrackSectionLayout`'s result.
typedef SectionLayout = ({
  bool hasSections,
  double videoPane,
  double audioPane,
  double minDivider,
  double maxDivider,
});

/// `getTrackSectionLayout`: video above the divider, audio below.
/// [divider] is where the user put it, or null for the middle.
SectionLayout sectionLayout({
  required double viewportHeight,
  required double videoHeight,
  required double audioHeight,
  double? divider,
}) {
  final hasSections = videoHeight > 0 && audioHeight > 0;
  if (!hasSections) {
    final available = math.max(0.0, viewportHeight);
    return (
      hasSections: false,
      videoPane: videoHeight > 0 ? available.roundToDouble() : 0,
      audioPane: videoHeight <= 0 && audioHeight > 0
          ? available.roundToDouble()
          : 0,
      minDivider: 0,
      maxDivider: 0,
    );
  }
  final available = math.max(
    0.0,
    viewportHeight - TimelineMetrics.sectionDividerHeight,
  );
  final minSpacer = math.min(
    (TimelineMetrics.clipLabelRowHeight * 1.5).roundToDouble(),
    (available / 2).floorToDouble(),
  );
  final maxDivider = math.max(minSpacer, available - minSpacer);
  final position = _clamp(divider ?? available / 2, minSpacer, maxDivider);
  return (
    hasSections: true,
    videoPane: math.max(0, position.roundToDouble()),
    audioPane: math.max(0, (available - position).roundToDouble()),
    minDivider: minSpacer,
    maxDivider: maxDivider,
  );
}

// --- snapping (utils/timeline-snap-utils.ts) --------------------------------

enum SnapKind { itemStart, itemEnd, playhead, marker, grid }

class SnapTarget {
  const SnapTarget(this.frame, this.kind, [this.itemId]);

  final int frame;
  final SnapKind kind;
  final String? itemId;

  @override
  bool operator ==(Object other) =>
      other is SnapTarget &&
      other.frame == frame &&
      other.kind == kind &&
      other.itemId == itemId;

  @override
  int get hashCode => Object.hash(frame, kind, itemId);
}

/// `getFilteredItemSnapEdges`: item edges on visible tracks, minus the inner
/// edges of transitions, plus each transition's midpoint. Sorted by frame,
/// as `findNearestSnapTarget` searches them.
List<SnapTarget> itemSnapEdges(
  Iterable<TimelineItem> items,
  List<Transition> transitions,
  Set<String> visibleTracks, {
  Set<String> exclude = const {},
  bool transitionMidpoints = true,
}) {
  final byId = {for (final item in items) item.id: item};
  final suppressEnd = <String>{};
  final suppressStart = <String>{};
  final edges = <SnapTarget>[];
  for (final t in transitions) {
    suppressEnd.add(t.leftClipId);
    suppressStart.add(t.rightClipId);
    final left = byId[t.leftClipId];
    final right = byId[t.rightClipId];
    if (transitionMidpoints &&
        left != null &&
        right != null &&
        visibleTracks.contains(left.trackId) &&
        visibleTracks.contains(right.trackId) &&
        !exclude.contains(left.id) &&
        !exclude.contains(right.id)) {
      edges.add(
        SnapTarget(
          right.from + (t.durationInFrames / 2).ceil(),
          SnapKind.itemStart,
          t.rightClipId,
        ),
      );
    }
  }
  for (final item in byId.values) {
    if (!visibleTracks.contains(item.trackId) || exclude.contains(item.id)) {
      continue;
    }
    if (!suppressStart.contains(item.id)) {
      edges.add(SnapTarget(item.from, SnapKind.itemStart, item.id));
    }
    if (!suppressEnd.contains(item.id)) {
      edges.add(SnapTarget(item.end, SnapKind.itemEnd, item.id));
    }
  }
  return edges..sort((a, b) => a.frame.compareTo(b.frame));
}

/// `findNearestSnapTargetExcluding` over targets sorted by frame: the
/// nearest strictly within [threshold] frames.
SnapTarget? nearestSnapTarget(
  double frame,
  List<SnapTarget> sorted,
  num threshold, {
  Set<String>? exclude,
}) {
  if (sorted.isEmpty) return null;
  var low = 0;
  var high = sorted.length - 1;
  var position = -1;
  while (low <= high) {
    final middle = (low + high) >> 1;
    if (sorted[middle].frame <= frame) {
      position = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  bool excluded(SnapTarget t) =>
      exclude != null && t.itemId != null && exclude.contains(t.itemId);
  SnapTarget? nearest;
  var best = threshold.toDouble();
  var left = position;
  var right = position + 1;
  while (left >= 0 || right < sorted.length) {
    if (left >= 0) {
      final candidate = sorted[left];
      final distance = (candidate.frame - frame).abs();
      if (distance >= best && distance > 0) {
        left = -1;
      } else {
        if (!excluded(candidate) && distance < best) {
          nearest = candidate;
          best = distance;
        }
        left--;
      }
    }
    if (right < sorted.length) {
      final candidate = sorted[right];
      final distance = (candidate.frame - frame).abs();
      if (distance >= best && distance > 0) {
        right = sorted.length;
      } else {
        if (!excluded(candidate) && distance < best) {
          nearest = candidate;
          best = distance;
        }
        right++;
      }
    }
  }
  return nearest;
}

/// `calculateAdaptiveSnapThreshold`, in frames.
int snapThresholdFrames(double zoomLevel, double pixelsPerSecond, double fps) {
  final pixels = TimelineMetrics.baseSnapThreshold / math.sqrt(zoomLevel);
  return math.max(1, (pixels / pixelsPerSecond * fps).ceil());
}

/// The drag's `calculateMagneticSnap`: snap whichever of the span's ends is
/// nearer a target; returns the snapped start and what it snapped to.
(double, SnapTarget?) snapSpan(
  double start,
  int duration,
  List<SnapTarget> targets,
  int threshold,
) {
  if (targets.isEmpty) return (start, null);
  final end = start + duration;
  final atStart = nearestSnapTarget(start, targets, threshold);
  final atEnd = nearestSnapTarget(end, targets, threshold);
  final startDistance = atStart == null
      ? double.infinity
      : (start - atStart.frame).abs();
  final endDistance = atEnd == null
      ? double.infinity
      : (end - atEnd.frame).abs();
  if (startDistance < endDistance && atStart != null) {
    return (atStart.frame.toDouble(), atStart);
  }
  if (atEnd != null) return ((atEnd.frame - duration).toDouble(), atEnd);
  return (start, null);
}

// --- source frames (utils/source-calculations.ts) ---------------------------

const minSpeed = 0.1;
const maxSpeed = 16.0;

bool isMediaItem(TimelineItem item) =>
    item.type == ItemType.video ||
    item.type == ItemType.audio ||
    item.type == ItemType.composition;

double _fps(double? fps, double fallback) =>
    fps == null || !fps.isFinite || fps <= 0 ? fallback : fps;

/// `timelineToSourceFrames`
int timelineToSourceFrames(
  num timelineFrames,
  double speed,
  double timelineFps, [
  double? sourceFps,
]) {
  final tl = _fps(timelineFps, 30);
  final src = _fps(sourceFps, tl);
  return (timelineFrames / tl * src * speed).round();
}

/// `sourceToTimelineFrames`
int sourceToTimelineFrames(
  num sourceFrames,
  double speed,
  double sourceFps, [
  double? timelineFps,
]) {
  final src = _fps(sourceFps, 30);
  final tl = _fps(timelineFps, src);
  return (sourceFrames / src * tl / speed).floor();
}

/// `clampTrimAmount` (utils/trim-utils.ts): a trim held to the source's
/// bounds and a frame of duration. Start: positive shrinks; end: positive
/// extends.
int clampTrimAmount(
  TimelineItem item,
  bool startHandle,
  int amount,
  double timelineFps, {
  int? compositionDuration,
}) {
  var clamped = amount;
  if (isMediaItem(item)) {
    final speed = item.speed;
    final sourceStart = item.sourceStart;
    final sourceEnd = item.sourceEnd;
    final sourceDuration = compositionDuration ?? item.sourceDuration;
    final sourceFps = item.sourceFps ?? timelineFps;
    int maxStart(int frames) =>
        sourceToTimelineFrames(frames, speed, sourceFps, timelineFps);
    if (startHandle) {
      if (amount < 0) {
        final maxExtend = item.isReversed && sourceDuration != null
            ? maxStart(sourceDuration - (sourceEnd ?? sourceDuration))
            : maxStart(sourceStart);
        if (-amount > maxExtend) clamped = -maxExtend;
      }
    } else if (item.isReversed) {
      final maxDuration = item.durationInFrames + maxStart(sourceStart);
      if (item.durationInFrames + amount > maxDuration) {
        clamped = maxDuration - item.durationInFrames;
      }
    } else if (sourceDuration != null) {
      final maxDuration = sourceToTimelineFrames(
        math.max(0, sourceDuration - sourceStart),
        speed,
        sourceFps,
        timelineFps,
      );
      if (item.durationInFrames + amount > maxDuration) {
        clamped = maxDuration - item.durationInFrames;
      }
    }
  }
  final duration = item.durationInFrames;
  if (startHandle) {
    if (duration - clamped <= 0) return duration - 1;
  } else if (duration + clamped <= 0) {
    return -duration + 1;
  }
  return clamped;
}

/// `clampToAdjacentItems`: a trim stops at the next clip on its track,
/// except those in [overlapAllowed] (a transition's other clip).
int clampToAdjacentItems(
  TimelineItem item,
  bool startHandle,
  int amount,
  Iterable<TimelineItem> trackItems, {
  Set<String> overlapAllowed = const {},
}) {
  if (!startHandle && amount > 0) {
    var nearest = double.infinity;
    for (final other in trackItems) {
      if (other.id == item.id || other.trackId != item.trackId) continue;
      if (overlapAllowed.contains(other.id)) continue;
      if (other.from >= item.end) nearest = math.min(nearest, other.from * 1.0);
    }
    if (nearest.isFinite && amount > nearest - item.end) {
      return (nearest - item.end).toInt();
    }
  } else if (startHandle && amount < 0) {
    var nearest = double.negativeInfinity;
    for (final other in trackItems) {
      if (other.id == item.id || other.trackId != item.trackId) continue;
      if (overlapAllowed.contains(other.id)) continue;
      if (other.end <= item.from) nearest = math.max(nearest, other.end * 1.0);
    }
    if (nearest.isFinite) {
      final room = (item.from - nearest).toInt();
      if (-amount > room) return room > 0 ? -room : 0;
    }
  }
  return amount;
}

/// `findEditNeighborsWithTransitions`: the clips touching each edge, or
/// joined to it by a transition.
(TimelineItem?, TimelineItem?) editNeighbors(
  TimelineItem item,
  Iterable<TimelineItem> trackItems,
  List<Transition> transitions,
  Map<String, TimelineItem> byId,
) {
  TimelineItem? left;
  TimelineItem? right;
  for (final other in trackItems) {
    if (other.id == item.id || other.trackId != item.trackId) continue;
    if (other.end == item.from && (left == null || other.from > left.from)) {
      left = other;
    }
    if (other.from == item.end && (right == null || other.from < right.from)) {
      right = other;
    }
  }
  if (left != null && right != null) return (left, right);
  TimelineItem? linkedLeft;
  TimelineItem? linkedRight;
  for (final t in transitions) {
    if (t.rightClipId == item.id) {
      final candidate = byId[t.leftClipId];
      if (candidate?.trackId == item.trackId) linkedLeft = candidate;
    }
    if (t.leftClipId == item.id) {
      final candidate = byId[t.rightClipId];
      if (candidate?.trackId == item.trackId) linkedRight = candidate;
    }
  }
  return (left ?? linkedLeft, right ?? linkedRight);
}

// --- collisions (utils/collision-utils.ts) ----------------------------------

bool _overlaps(int s1, int e1, int s2, int e2) => s1 < e2 && s2 < e1;

/// `findNearestAvailableSpace` over one track's items: [from] if free,
/// else the nearer gap before or after the clip in the way.
int? nearestAvailableSpace(
  int from,
  int duration,
  List<({int from, int end})> trackItems,
) {
  ({int from, int end})? collisionAt(int at) {
    for (final item in trackItems) {
      if (_overlaps(at, at + duration, item.from, item.end)) return item;
    }
    return null;
  }

  final collision = collisionAt(from);
  if (collision == null) return from;

  int? backward() {
    final back = collision.from - duration;
    if (back < 0) return null;
    return collisionAt(back) == null ? back : null;
  }

  int? forward() {
    var at = from;
    for (var i = 0; i < 1000; i++) {
      final hit = collisionAt(at);
      if (hit == null) return at;
      at = hit.end;
    }
    return null;
  }

  final toBack = from - (collision.from - duration);
  final toFront = collision.end - from;
  return toBack <= toFront
      ? (backward() ?? forward())
      : (forward() ?? backward());
}

// --- smart trim (utils/smart-trim-zones.ts) ---------------------------------

enum TrimIntent {
  trimStart,
  trimEnd,
  rippleStart,
  rippleEnd,
  rollStart,
  rollEnd,
}

extension TrimIntentEdge on TrimIntent {
  bool get isStart =>
      this == TrimIntent.trimStart ||
      this == TrimIntent.rippleStart ||
      this == TrimIntent.rollStart;
  bool get isRipple =>
      this == TrimIntent.rippleStart || this == TrimIntent.rippleEnd;
  bool get isRoll => this == TrimIntent.rollStart || this == TrimIntent.rollEnd;
}

/// `resolveSmartTrimIntent` without hover retention: which edge action a
/// pointer [x] pixels into a clip [width] wide means. [edgeZone] grows on
/// touch, where a finger needs more room than the web's 12px.
TrimIntent? smartTrimIntent({
  required double x,
  required double width,
  required bool hasLeftNeighbor,
  required bool hasRightNeighbor,
  bool hasStartBridge = false,
  bool hasEndBridge = false,
  bool preferRipple = false,
  double edgeZone = 12,
  double rollZone = 4,
}) {
  if (width <= 0) return null;
  final toStart = math.max(0.0, x);
  final toEnd = math.max(0.0, width - x);
  final start = toStart <= toEnd;
  final distance = start ? toStart : toEnd;
  if (distance > edgeZone) return null;
  if (start) {
    if (hasLeftNeighbor && distance <= rollZone) return TrimIntent.rollStart;
    return preferRipple || hasStartBridge
        ? TrimIntent.rippleStart
        : TrimIntent.trimStart;
  }
  if (hasRightNeighbor && distance <= rollZone) return TrimIntent.rollEnd;
  return preferRipple || hasEndBridge
      ? TrimIntent.rippleEnd
      : TrimIntent.trimEnd;
}

// --- rate stretch (hooks/use-rate-stretch.svelte.ts) ------------------------

double clampSpeed(double speed) => _clamp(speed, minSpeed, maxSpeed);

double _calculateSpeed(
  int sourceDuration,
  int timelineDuration,
  double sourceFps,
  double timelineFps,
) => timelineDuration <= 0
    ? 1
    : (sourceDuration * timelineFps) / (timelineDuration * sourceFps);

double _exactDuration(
  int sourceDuration,
  double speed,
  double sourceFps,
  double timelineFps,
) => speed <= 0 || sourceFps <= 0 || timelineFps <= 0
    ? 1
    : sourceDuration / sourceFps * timelineFps / speed;

/// `getDurationLimits` for video and audio.
({int min, int max}) stretchDurationLimits(
  int sourceDuration,
  double sourceFps,
  double timelineFps,
) {
  final min = math.max(
    1,
    _exactDuration(sourceDuration, maxSpeed, sourceFps, timelineFps).ceil(),
  );
  final max = math.max(
    min,
    sourceToTimelineFrames(sourceDuration, minSpeed, sourceFps, timelineFps),
  );
  return (min: min, max: max);
}

/// `resolveDurationAndSpeed`: a duration and the speed that plays the whole
/// source span in it, after frame rounding.
({int duration, double speed}) resolveDurationAndSpeed(
  int sourceDuration,
  num proposed,
  double sourceFps,
  double timelineFps,
) {
  var duration = math.max(1, proposed.round());
  double speedFor(int d) =>
      clampSpeed(_calculateSpeed(sourceDuration, d, sourceFps, timelineFps));
  var speed = speedFor(duration);
  for (var i = 0; i < 5; i++) {
    final needed = timelineToSourceFrames(
      duration,
      speed,
      timelineFps,
      sourceFps,
    );
    if (needed > sourceDuration) {
      final bounded = math.max(
        1,
        sourceToTimelineFrames(sourceDuration, speed, sourceFps, timelineFps),
      );
      if (bounded == duration) break;
      duration = bounded;
      speed = speedFor(duration);
      continue;
    }
    if (needed < sourceDuration && (speed - maxSpeed).abs() < 1e-6) {
      final least = math.max(
        1,
        _exactDuration(sourceDuration, speed, sourceFps, timelineFps).ceil(),
      );
      if (least == duration) break;
      duration = least;
      speed = speedFor(duration);
      continue;
    }
    break;
  }
  return (duration: duration, speed: speed);
}

/// The source span a rate stretch keeps (`handleStretchStart`).
int stretchSourceDuration(TimelineItem item, double timelineFps) {
  final sourceStart = item.sourceStart;
  if (item.sourceEnd case final end?) return math.max(1, end - sourceStart);
  if (item.sourceDuration case final total? when total > 0) {
    return total - sourceStart;
  }
  return timelineToSourceFrames(
    item.durationInFrames,
    item.speed,
    timelineFps,
    item.sourceFps ?? timelineFps,
  );
}

/// `isRateStretchableItem`
bool isRateStretchable(TimelineItem item) =>
    isMediaItem(item) ||
    (item.type == ItemType.image && item.label.toLowerCase().endsWith('.gif'));

/// `getLoopingMediaStretchPreviewSpeed`: a GIF's speed after a drag.
double loopingStretchSpeed(double initial, num deltaFrames) =>
    (clampSpeed(initial - (deltaFrames / 30) * 0.1) * 100).round() / 100;

// --- slip (utils/slip-utils.ts) ---------------------------------------------

/// `computeClampedSlipDelta`, in source frames.
int clampSlipDelta(TimelineItem item, int delta) {
  final sourceEnd = item.sourceEnd;
  if (sourceEnd == null) return 0;
  var clamped = delta;
  if (item.sourceStart + clamped < 0) clamped = -item.sourceStart;
  final total = item.sourceDuration;
  if (total != null && sourceEnd + clamped > total) {
    clamped = total - sourceEnd;
  }
  return clamped;
}

// --- razor (utils/razor-snap.ts) --------------------------------------------

/// `getRazorSplitPosition`: the split frame for a cursor at [x] content
/// pixels; snaps to the playhead within 10px, or to [targets] within 12px.
int razorSplitFrame({
  required double x,
  required int playhead,
  required bool playing,
  required double Function(num frame) frameToX,
  required int Function(double x) xToFrame,
  List<SnapTarget>? targets,
}) {
  if (targets != null && targets.isNotEmpty) {
    SnapTarget? nearest;
    var best = 12.0;
    for (final target in targets) {
      final distance = (x - frameToX(target.frame)).abs();
      if (distance < best) {
        best = distance;
        nearest = target;
      }
    }
    if (nearest != null) return nearest.frame;
  }
  if (!playing && (x - frameToX(playhead)).abs() <= 10) return playhead;
  return xToFrame(x);
}

// --- linked items (utils/linked-items.ts) -----------------------------------

/// `getLinkedItemIds`: the item and those sharing its link group.
List<String> linkedItemIds(Iterable<TimelineItem> items, TimelineItem item) {
  final group = item.linkedGroupId;
  if (group == null) return [item.id];
  return [
    for (final other in items)
      if (other.linkedGroupId == group) other.id,
  ];
}

/// `expandSelectionWithLinkedItems`
List<String> expandWithLinked(
  Map<String, TimelineItem> byId,
  Iterable<String> ids,
) {
  final groups = <String>{};
  final result = <String>{};
  for (final id in ids) {
    final item = byId[id];
    if (item == null) continue;
    result.add(id);
    if (item.linkedGroupId case final group?) groups.add(group);
  }
  if (groups.isNotEmpty) {
    for (final item in byId.values) {
      if (groups.contains(item.linkedGroupId)) result.add(item.id);
    }
  }
  return result.toList();
}

/// `canJoinItems` (utils/clip-utils.ts): two pieces of one split, side by
/// side with no source gap between them.
bool canJoinItems(TimelineItem left, TimelineItem right) {
  if (left.json['originId'] != right.json['originId']) return false;
  if (left.trackId != right.trackId) return false;
  final leftSource = left.compositionId ?? left.mediaId;
  final rightSource = right.compositionId ?? right.mediaId;
  if (leftSource == null || leftSource != rightSource) return false;
  if (left.end != right.from) return false;
  if (left.speed != right.speed) return false;
  final leftSourceEnd =
      left.sourceEnd ?? left.sourceStart + left.durationInFrames * left.speed;
  return (leftSourceEnd - right.sourceStart).abs() <= 0.5;
}

/// `canJoinMultipleItems`
bool canJoinAll(List<TimelineItem> items) {
  if (items.length < 2) return false;
  final sorted = [...items]..sort((a, b) => a.from.compareTo(b.from));
  for (var i = 0; i < sorted.length - 1; i++) {
    if (!canJoinItems(sorted[i], sorted[i + 1])) return false;
  }
  return true;
}

/// `canLinkSelection`: the selection, with its links, isn't one link group.
bool canLinkSelection(Map<String, TimelineItem> byId, List<String> ids) {
  final unique = ids.toSet().where(byId.containsKey).toList();
  if (unique.length < 2) return false;
  final expanded = expandWithLinked(byId, unique);
  if (expanded.length < 2) return false;
  final first = byId[expanded.first]!;
  final group = linkedItemIds(byId.values, first).toSet();
  return group.length != expanded.length || !expanded.every(group.contains);
}

// --- transitions (utils/transition-preview-geometry.ts, transition-item) ----

/// `getTransitionBridgeBounds`
(int, int) transitionBridgeFrames(
  TimelineItem left,
  TimelineItem right,
  int duration,
  double alignment,
) {
  if ((left.end - right.from).abs() <= 1) {
    final safe = math.max(1, duration);
    final a = alignment.isFinite ? alignment.clamp(0.0, 1.0) : 0.5;
    final leftPortion = (safe * a).floor();
    return (left.end - leftPortion, right.from + safe - leftPortion);
  }
  return (left.end - duration, left.end);
}

/// transition-item.svelte's `getTransitionPixelPosition`: the bridge's
/// left and width in content pixels, at least 10 wide, within its clips.
(double, double) transitionBridgeRect(
  TimelineItem left,
  TimelineItem right,
  Transition transition,
  double Function(num frame) frameToX,
) {
  final (leftFrame, rightFrame) = transitionBridgeFrames(
    left,
    right,
    transition.durationInFrames,
    transition.alignment,
  );
  final bridgeLeft = frameToX(leftFrame);
  final bridgeRight = frameToX(rightFrame);
  final natural = bridgeRight - bridgeLeft;
  final clipsStart = frameToX(left.from).roundToDouble();
  final clipsEnd = frameToX(right.end).roundToDouble();
  final maxVisual = math.max(natural, clipsEnd - clipsStart);
  final width = math.min(math.max(natural, 10.0), maxVisual);
  final centered = natural >= width
      ? bridgeLeft
      : ((bridgeLeft + bridgeRight) / 2 - width / 2).roundToDouble();
  final x = math.min(math.max(centered, clipsStart), clipsEnd - width);
  return (x, width);
}

// --- waveforms (components/clip-waveform/amplitude.ts) ----------------------

/// `computeWaveformAmplitude`: a window of peaks as a height, 0..1.
double waveformAmplitude(
  double windowPeak,
  double windowSum,
  int sampleCount,
  double normalizationPeak,
) {
  if (sampleCount <= 0 || normalizationPeak <= 0) return 0;
  final peak = math.min(1.0, windowPeak / normalizationPeak);
  final mean = math.min(1.0, windowSum / sampleCount / normalizationPeak);
  final linear = peak * 0.85 + mean * 0.15;
  return linear <= 0.001 ? 0 : math.pow(linear, 0.72).toDouble();
}

// --- media timing (clip-content/use-media-clip.svelte.ts) -------------------

/// `useMediaSourceTiming`: where a clip's frames come from, in seconds.
typedef SourceTiming = ({
  double start,
  double? end,
  double duration,
  double trim,
  double speed,
  bool reversed,
});

SourceTiming sourceTiming(
  TimelineItem item, {
  required double fps,
  double? mediaFps,
  double mediaDuration = 0,
}) {
  final sourceFps = mediaFps != null && mediaFps > 0 ? mediaFps : fps;
  final durationFrames = math.max(
    1,
    item.sourceDuration ?? item.durationInFrames,
  );
  final startFrames = math.max(0, item.sourceStart);
  final total = mediaDuration > 0 ? mediaDuration : durationFrames / sourceFps;
  double toSeconds(int frames) => mediaDuration > 0
      ? frames / durationFrames * mediaDuration
      : frames / sourceFps;
  return (
    start: toSeconds(startFrames),
    end: item.sourceEnd == null ? null : toSeconds(item.sourceEnd!),
    duration: total,
    trim: item.trimStart / fps,
    speed: item.speed,
    reversed: item.isReversed,
  );
}

/// The source second shown [x] pixels into a clip drawn at
/// [pixelsPerSecond], as the filmstrip and waveform sample it.
double sourceSecondAt(SourceTiming timing, double x, double pixelsPerSecond) {
  final start = math.max(0.0, timing.start + timing.trim);
  final offset = x / pixelsPerSecond * timing.speed;
  if (!timing.reversed) return start + offset;
  final end = math.min(
    timing.duration,
    math.max(start, timing.end ?? timing.duration),
  );
  return end - offset;
}

// --- hotkeys (engine/src/config/hotkeys.ts) ---------------------------------

/// `formatHotkeyBinding`: `Ctrl + Shift + Z`, or `Cmd + Shift + Z` on a Mac.
String formatHotkey(String binding, {bool mac = false}) {
  const labels = {
    'semicolon': ';',
    'quote': "'",
    'backquote': '`',
    'space': 'Space',
    'comma': ',',
    'period': '.',
    'bracketleft': '[',
    'bracketright': ']',
    'minus': '-',
    'equal': '=',
    'slash': '/',
    'backslash': '\\',
    'left': 'Left',
    'right': 'Right',
    'up': 'Up',
    'down': 'Down',
    'home': 'Home',
    'end': 'End',
    'delete': 'Delete',
    'backspace': 'Backspace',
    'escape': 'Esc',
  };
  return binding
      .split('+')
      .map(
        (token) => switch (token) {
          'mod' => mac ? 'Cmd' : 'Ctrl',
          'alt' => mac ? 'Option' : 'Alt',
          'shift' => 'Shift',
          _ =>
            labels[token] ??
                (RegExp(r'^[a-z]$').hasMatch(token)
                    ? token.toUpperCase()
                    : token),
        },
      )
      .join(' + ');
}

// --- transition length (utils/transition-utils.ts) --------------------------

/// `getAvailableHandle`: frames of hidden source past one edge of a clip.
double availableHandle(TimelineItem clip, bool start, double timelineFps) {
  switch (clip.type) {
    case ItemType.text || ItemType.shape || ItemType.adjustment:
      return double.infinity;
    case ItemType.image:
      return double.infinity;
    case ItemType.audio:
      return 0;
    default:
      final sourceFps = clip.sourceFps ?? timelineFps;
      if (start) {
        return sourceToTimelineFrames(
          clip.sourceStart,
          clip.speed,
          sourceFps,
          timelineFps,
        ).toDouble();
      }
      final duration = clip.sourceDuration ?? 0;
      final end = clip.sourceEnd ?? clip.sourceDuration ?? 0;
      return sourceToTimelineFrames(
        math.max(0, duration - end),
        clip.speed,
        sourceFps,
        timelineFps,
      ).toDouble();
  }
}

/// `getMaxTransitionDurationForHandles`: the longest transition both clips'
/// hidden footage covers, split by [alignment].
int maxTransitionDuration(
  TimelineItem left,
  TimelineItem right,
  double alignment,
  double timelineFps,
) {
  final byClips = math.min(left.durationInFrames, right.durationInFrames) - 1;
  if (byClips < 1) return 0;
  final tail = availableHandle(left, false, timelineFps);
  final head = availableHandle(right, true, timelineFps);
  final a = alignment.isFinite ? alignment.clamp(0.0, 1.0) : 0.5;
  bool fits(int duration) {
    final leftPortion = (duration * a).floor();
    final rightPortion = duration - leftPortion;
    return rightPortion <= tail && leftPortion <= head;
  }

  var low = 1;
  var high = byClips;
  var best = 0;
  while (low <= high) {
    final mid = (low + high) ~/ 2;
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/// use-transition-resize's longest length for a transition: its handles'
/// limit when its clips touch, else the shorter clip less a frame; never
/// less than it already is.
int transitionResizeMax(
  TimelineItem left,
  TimelineItem right,
  Transition transition,
  double timelineFps,
) {
  final current = transition.durationInFrames;
  final adjacent = (left.end - right.from).abs() <= 1;
  final limit = adjacent
      ? maxTransitionDuration(left, right, transition.alignment, timelineFps)
      : math.min(left.durationInFrames, right.durationInFrames) - 1;
  return math.max(1, math.max(current, limit));
}

// --- fades and volume (utils/audio-fade.ts, audio-volume.ts) ----------------

/// `supportsVisualFadeControls`
bool hasVisualFades(TimelineItem item) =>
    item.type == ItemType.video || item.type == ItemType.composition;

/// `getAudioFadeRatio`: a fade's share of its clip.
double fadeRatio(double seconds, double fps, int durationFrames) {
  if (seconds <= 0 || durationFrames <= 0) return 0;
  return (seconds * fps / durationFrames).clamp(0.0, 1.0);
}

/// `getAudioFadeSecondsFromOffset`: a fade handle dragged to [offset] pixels
/// into a clip [width] wide, in whole frames, as seconds.
double fadeSecondsAt({
  required bool fadeIn,
  required double width,
  required double offset,
  required double fps,
  required int durationFrames,
}) {
  if (width <= 0 || durationFrames <= 0 || fps <= 0) return 0;
  final x = offset.clamp(0.0, width);
  final pixels = fadeIn ? x : width - x;
  final frames = (pixels / width * durationFrames).round().clamp(
    0,
    durationFrames,
  );
  return frames / fps;
}

const volumeDbMin = -60.0;
const volumeDbMax = 12.0;

/// `clampAudioVolumeDb`
double clampVolumeDb(double volume) =>
    ((volume * 10).round() / 10).clamp(volumeDbMin, volumeDbMax);

/// `getAudioVolumeLineY`: the volume line's y in a box [height] tall.
double volumeLineY(double volumeDb, double height) {
  final db = clampVolumeDb(volumeDb);
  const top = 12.0;
  final bottom = height - 12;
  final center = (top + bottom) / 2;
  if (db >= 0) return top + (volumeDbMax - db) / volumeDbMax * (center - top);
  return center + (-db) / (-volumeDbMin) * (bottom - center);
}

/// `getAudioVolumeDbFromDragDelta`: fine, a fifth of the line's travel.
double volumeAfterDrag(double startDb, double deltaY, double height) {
  final usable = math.max(1.0, height - 24);
  return clampVolumeDb(
    startDb - deltaY / usable * (volumeDbMax - volumeDbMin) * 0.2,
  );
}

/// `getAudioVisualizationScale`: the waveform's height for a clip's gain.
double volumeWaveformScale(double volumeDb) =>
    math.pow(10, clampVolumeDb(volumeDb) / 40).toDouble().clamp(0.06, 2.5);

double _clampCurve(double curve) {
  final value = curve.isFinite ? curve : 0.0;
  return ((value * 100).round() / 100).clamp(-1.0, 1.0);
}

double _clampCurveX(double? x) {
  final v = x != null && x.isFinite ? x : 0.52;
  return ((v * 1000).round() / 1000).clamp(0.04, 0.96);
}

double _solveExponent(double base, double target) {
  double unit(double v) => v.clamp(0.0001, 0.9999);
  final e = math.log(unit(target)) / math.log(unit(base));
  if (!e.isFinite) return 12;
  return e.clamp(1.0, 12.0);
}

/// `evaluateAudioFadeInCurve` / `evaluateAudioFadeOutCurve`: the gain at
/// [progress] through a fade, shaped by its curve point.
double fadeCurveGain(
  bool fadeIn,
  double progress,
  double curve,
  double? curveX,
) {
  final p = progress.clamp(0.0, 1.0);
  final x = _clampCurveX(curveX);
  final c = _clampCurve(curve);
  if (fadeIn) {
    final linear = x;
    final y = c >= 0 ? linear + c * (1 - linear) : linear + c * linear;
    if ((y - x).abs() <= 0.0001) return p;
    if (y > x) {
      return 1 - math.pow(1 - p, _solveExponent(1 - x, 1 - y)).toDouble();
    }
    return math.pow(p, _solveExponent(x, y)).toDouble();
  }
  final linear = 1 - x;
  final y = c >= 0 ? linear + c * (1 - linear) : linear + c * linear;
  if ((y - linear).abs() <= 0.0001) return 1 - p;
  if (y > linear) {
    return 1 - math.pow(p, _solveExponent(x, 1 - y)).toDouble();
  }
  return math.pow(1 - p, _solveExponent(1 - x, y)).toDouble();
}
