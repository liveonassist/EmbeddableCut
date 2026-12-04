// SPDX-License-Identifier: MIT
//
// The timeline's interaction state and its edits. Gestures preview natively,
// with the engine's own clamps and snaps ported (timeline_math.dart), and
// commit through the engine's actions, which ripple, link and undo as on the
// web: use-timeline-drag, use-timeline-trim, use-rate-stretch and
// use-timeline-slip-slide, reduced to what a pointer or a finger drives.

import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' show Offset;

import 'package:signals/signals.dart';

import '../../engine/engine_state.dart';
import '../../host/customization.dart';
import '../../models/project.dart';
import '../../models/timeline.dart';
import '../shell/timecode.dart';
import 'timeline_math.dart';
import 'timeline_style.dart';
import 'timeline_viewport.dart';

/// Calls an engine action by name (`EditorController.invoke`).
typedef InvokeAction = Future<Object?> Function(
  String action, [
  List<Object?> args,
]);

/// Where an item draws while a gesture moves it.
class ItemPreview {
  const ItemPreview(this.from, this.duration, this.trackId);

  final int from;
  final int duration;
  final String trackId;

  int get end => from + duration;

  @override
  bool operator ==(Object other) =>
      other is ItemPreview &&
      other.from == from &&
      other.duration == duration &&
      other.trackId == trackId;

  @override
  int get hashCode => Object.hash(from, duration, trackId);
}

/// An edge lit by a gesture (trim-constants.ts' `ActiveEdgeState`).
class EdgeHalo {
  const EdgeHalo({
    this.start = false,
    this.end = false,
    this.constrainedStart = false,
    this.constrainedEnd = false,
  });

  final bool start;
  final bool end;
  final bool constrainedStart;
  final bool constrainedEnd;
}

/// What the timeline draws instead of the engine's state while a gesture
/// runs.
class TimelinePreview {
  const TimelinePreview({
    this.items = const {},
    this.ghosts = const {},
    this.halos = const {},
    this.slipSeconds = const {},
    this.speeds = const {},
    this.readout,
    this.dimmed = const {},
    this.hiddenTransitions = const {},
    this.transitionDurations = const {},
    this.fades = const {},
    this.volumes = const {},
    this.touched = const {},
  });

  /// Items drawn elsewhere: moved, trimmed, rippled or stretched.
  final Map<String, ItemPreview> items;

  /// Copies an Alt-drag would make, keyed by the item they copy.
  final Map<String, ItemPreview> ghosts;
  final Map<String, EdgeHalo> halos;

  /// Source seconds a slip shifts each item's picture by.
  final Map<String, double> slipSeconds;

  /// A rate stretch's speed, shown over the clip.
  final Map<String, double> speeds;

  /// The floating readout over the clip a gesture holds.
  final Readout? readout;

  /// Items drawn at `DRAG_OPACITY` (the dragged cohort).
  final Set<String> dimmed;

  /// Transitions a trim breaks (`useTransitionBreakPreviewStore`).
  final Set<String> hiddenTransitions;

  /// A resized transition's length.
  final Map<String, int> transitionDurations;

  /// A fade being dragged: each item's fade in and out, in seconds.
  final Map<String, ({double fadeIn, double fadeOut})> fades;

  /// A clip's gain being dragged, in dB.
  final Map<String, double> volumes;

  /// Tracks drawn differently for reasons the maps above don't name.
  final Set<String> touched;

  /// Tracks whose drawing this preview changes.
  Set<String> tracks(Map<String, TimelineItem> byId) => {
    for (final entry in items.entries) ...[
      entry.value.trackId,
      ?byId[entry.key]?.trackId,
    ],
    for (final ghost in ghosts.values) ghost.trackId,
    for (final id in halos.keys) ?byId[id]?.trackId,
    for (final id in slipSeconds.keys) ?byId[id]?.trackId,
    for (final id in fades.keys) ?byId[id]?.trackId,
    for (final id in volumes.keys) ?byId[id]?.trackId,
    ...touched,
  };
}

/// clip-floating-layer.svelte's readouts: a move's signed delta over the
/// clip's middle (`FloatingReadout`), or a trim's delta and new length over
/// the dragged edge (`TrimInfoOverlay`).
class Readout {
  const Readout(this.itemId, this.text, {this.detail, this.edge, this.at});

  final String itemId;
  final String text;

  /// The trim's resulting duration, on a second line.
  final String? detail;

  /// The trimmed edge: true for the start, false for the end, null for the
  /// middle.
  final bool? edge;

  /// Over a point of the clip instead of its middle: pixels from its left
  /// (a fade handle) and from its top (the volume line).
  final Offset? at;
}

/// `formatSignedFrameDelta` (shared/utils/time-utils.ts).
String formatSignedFrameDelta(int frames, double fps) {
  final parts = formatTimecode(frames.abs(), fps).split(':');
  while (parts.length > 2 && parts.first == '00') {
    parts.removeAt(0);
  }
  return '${frames > 0 ? '+' : '-'}${parts.join(':')}';
}

/// The clip edge or body under a pointer, for the handles and cursors.
class TimelineHover {
  const TimelineHover(this.itemId, this.intent);

  final String itemId;
  final TrimIntent? intent;

  @override
  bool operator ==(Object other) =>
      other is TimelineHover &&
      other.itemId == itemId &&
      other.intent == intent;

  @override
  int get hashCode => Object.hash(itemId, intent);
}

/// One drag in progress.
sealed class TimelineGesture {
  /// [dx] content pixels from where it began; [trackId] the lane under the
  /// pointer, if any.
  /// [dy] is how far down it has moved, for gestures that go up and down.
  void update(double dx, {String? trackId, bool alt = false, double dy = 0});
  Future<void> commit();
}

class TimelineSession {
  TimelineSession({
    required this.engine,
    required this.viewport,
    required this.invoke,
    required this.features,
  });

  final EngineState engine;
  final TimelineViewport viewport;
  final InvokeAction invoke;
  final ReadonlySignal<EditorFeatures> features;

  final preview = signal<TimelinePreview?>(null);

  /// The frame a gesture snapped to (`activeSnapTarget`), for its guide.
  final snapFrame = signal<int?>(null);

  final hover = signal<TimelineHover?>(null);

  /// A touch's "select more": taps add to and take from the selection, as
  /// Cmd/Ctrl-click does with a mouse.
  final multiSelect = signal(false);

  /// The marquee, in tracks-area coordinates.
  final marquee =
      signal<({double left, double top, double right, double bottom})?>(null);

  /// The playhead while the user drags it, ahead of the engine's echo.
  final scrubFrame = signal<int?>(null);

  /// In and out while a handle or the range is dragged.
  final inOutPreview = signal<({int? inPoint, int? outPoint})?>(null);

  /// Media held over the tracks: where it would land.
  final dropGhost = signal<DropGhost?>(null);

  /// A track header being dragged: its lanes, and where they'd go.
  final trackDrag = signal<TrackDrag?>(null);

  /// Each track's drawing generation: a preview or a hover that touches a
  /// track bumps only it, so a gesture repaints the lanes it moves through.
  final _trackRevisions = <String, Signal<int>>{};

  Signal<int> trackRevision(String trackId) =>
      _trackRevisions.putIfAbsent(trackId, () => signal(0));

  Map<String, TimelineItem> get _byId => engine.items.peek();

  void _touch(Iterable<String> trackIds) {
    for (final id in trackIds.toSet()) {
      trackRevision(id).value++;
    }
  }

  void setPreview(TimelinePreview? next) {
    final byId = _byId;
    final before = preview.peek()?.tracks(byId) ?? const <String>{};
    batch(() {
      preview.value = next;
      _touch({...before, ...?next?.tracks(byId)});
    });
  }

  void setHover(TimelineHover? next) {
    final before = hover.peek();
    if (before == next) return;
    batch(() {
      hover.value = next;
      _touch([?_byId[before?.itemId]?.trackId, ?_byId[next?.itemId]?.trackId]);
    });
  }

  // --- reads ---------------------------------------------------------------

  bool _enabled(String feature, [List<TimelineItem> items = const []]) =>
      features.peek().mode(feature, items: items) == FeatureMode.on;

  Track? trackOf(String trackId) {
    for (final track in engine.tracks.peek()) {
      if (track.id == trackId) return track;
    }
    return null;
  }

  bool isLocked(TimelineItem item) => trackOf(item.trackId)?.locked ?? false;

  /// The items a gesture on [anchor] carries: the selection if [anchor] is
  /// in it, with links when linked selection is on, on unlocked tracks.
  List<String> cohortOf(TimelineItem anchor) {
    final byId = _byId;
    final selected = engine.selectedItemIds.peek();
    final base = selected.contains(anchor.id) ? selected : [anchor.id];
    final ids = engine.linkedSelectionEnabled.peek()
        ? expandWithLinked(byId, base)
        : base;
    return [
      for (final id in ids)
        if (byId[id] case final item? when !isLocked(item)) id,
    ];
  }

  List<SnapTarget> _snapTargets(Set<String> exclude) => itemSnapEdges(
    _byId.values,
    engine.transitions.peek(),
    visibleTrackIds(engine.tracks.peek()),
    exclude: exclude,
  );

  int get _snapThreshold => snapThresholdFrames(
    viewport.zoomLevel.peek(),
    viewport.pixelsPerSecond.peek(),
    viewport.fps.peek(),
  );

  bool get _snapOn => engine.snapEnabled.peek();

  Readout? _deltaReadout(String itemId, int frames) => frames == 0
      ? null
      : Readout(itemId, formatSignedFrameDelta(frames, viewport.fps.peek()));

  // --- selection -------------------------------------------------------------

  /// A click or tap on [item] (use-timeline-item-pointer-handlers'
  /// `handleClick`): select it and its links, or with [toggle] add it to
  /// or take it from the selection.
  Future<void> selectItem(TimelineItem item, {bool toggle = false}) async {
    if (isLocked(item)) return;
    final byId = _byId;
    final linked = engine.linkedSelectionEnabled.peek();
    final target = linked ? linkedItemIds(byId.values, item) : [item.id];
    final selected = engine.selectedItemIds.peek();
    toggle = toggle || multiSelect.peek();
    List<String> next;
    if (toggle) {
      if (target.any(selected.contains)) {
        next = [
          for (final id in selected)
            if (!target.contains(id)) id,
        ];
      } else {
        next = linked
            ? expandWithLinked(byId, [...selected, ...target])
            : {...selected, ...target}.toList();
      }
    } else {
      next = target;
    }
    await invoke('selection.selectItems', [next]);
  }

  Future<void> selectItems(List<String> ids) =>
      invoke('selection.selectItems', [ids]);

  Future<void> clearSelection() => invoke('selection.clearSelection');

  Future<void> selectTransition(String id) =>
      invoke('selection.selectTransition', [id]);

  Future<void> selectMarker(String? id) =>
      invoke('selection.selectMarker', [id]);

  /// Selects what a marquee from [a] to [b] (content frames and lanes)
  /// touches, with the links of what it touches.
  List<String> itemsIn(int fromFrame, int toFrame, Set<String> trackIds) {
    final ids = [
      for (final item in _byId.values)
        if (trackIds.contains(item.trackId) &&
            item.from < toFrame &&
            item.end > fromFrame &&
            !isLocked(item))
          item.id,
    ];
    return engine.linkedSelectionEnabled.peek()
        ? expandWithLinked(_byId, ids)
        : ids;
  }

  // --- the playhead ------------------------------------------------------------

  var _scrubSending = false;
  int? _scrubPending;
  Timer? _scrubRelease;

  /// Starts a scrub: the playhead follows the pointer at once, the engine as
  /// fast as it answers (timeline-markers.svelte's ruler scrub).
  void beginScrub(int frame) {
    _scrubRelease?.cancel();
    scrubFrame.value = frame;
    unawaited(invoke('playback.pause').catchError((_) => null));
    _sendScrub(frame);
  }

  void updateScrub(int frame) {
    if (scrubFrame.peek() == frame) return;
    scrubFrame.value = frame;
    _sendScrub(frame);
  }

  void _sendScrub(int frame) {
    if (_scrubSending) {
      _scrubPending = frame;
      return;
    }
    _scrubSending = true;
    invoke('playback.setScrubFrame', [frame]).whenComplete(() {
      _scrubSending = false;
      final next = _scrubPending;
      _scrubPending = null;
      if (next != null) _sendScrub(next);
    }).ignore();
  }

  Future<void> endScrub() async {
    final frame = scrubFrame.peek();
    if (frame == null) return;
    _scrubPending = null;
    await invoke('playback.setScrubFrame', [frame]).catchError((_) => null);
    await invoke('playback.setPreviewFrame', [null]).catchError((_) => null);
    // Hold the local playhead until the engine's echo arrives.
    _scrubRelease = Timer(const Duration(milliseconds: 250), () {
      scrubFrame.value = null;
    });
  }

  /// A tap on the ruler: the playhead goes there.
  Future<void> seek(int frame) => invoke('playback.setCurrentFrame', [
    frame.clamp(0, viewport.maxFrame.peek()),
  ]);

  var _skimSending = false;
  int? _skimPending;
  var _skimHasPending = false;

  /// The hover skim (`setPreviewFrame`): the preview shows the frame under
  /// the pointer. Null returns it to the playhead.
  void skim(int? frame) {
    if (_skimSending) {
      _skimPending = frame;
      _skimHasPending = true;
      return;
    }
    _skimSending = true;
    invoke('playback.setPreviewFrame', [frame]).whenComplete(() {
      _skimSending = false;
      if (_skimHasPending) {
        _skimHasPending = false;
        skim(_skimPending);
      }
    }).ignore();
  }

  // --- edits ---------------------------------------------------------------

  /// The razor at content x [x] on [item] (`handleClick` for `razor`).
  Future<void> razor(TimelineItem item, double x, {bool snap = false}) async {
    if (isLocked(item) || !_enabled('timeline.razor', [item])) return;
    List<SnapTarget>? targets;
    if (snap) {
      targets = [
        ..._snapTargets(const {}),
        SnapTarget(engine.currentFrame.peek(), SnapKind.playhead),
        for (final marker in engine.markers.peek())
          SnapTarget(marker.frame, SnapKind.marker),
      ];
    }
    final frame = razorSplitFrame(
      x: x,
      playhead: engine.currentFrame.peek(),
      playing: engine.isPlaying.peek(),
      frameToX: viewport.frameToX,
      xToFrame: viewport.xToFrame,
      targets: targets,
    );
    await invoke('timeline.splitItem', [item.id, frame]);
    final linked = engine.linkedSelectionEnabled.peek();
    await selectItems(linked ? linkedItemIds(_byId.values, item) : [item.id]);
  }

  /// Splits the selected clips under the playhead (a phone's quick action).
  Future<void> splitSelectionAtPlayhead() async {
    final frame = engine.previewFrame.peek() ?? engine.currentFrame.peek();
    final byId = _byId;
    final groups = <String>{};
    for (final id in engine.selectedItemIds.peek()) {
      final item = byId[id];
      if (item == null || !item.covers(frame) || item.from == frame) continue;
      if (isLocked(item) || !_enabled('timeline.razor', [item])) continue;
      // splitItem splits an item's links with it.
      final group = item.linkedGroupId;
      if (group != null && engine.linkedSelectionEnabled.peek()) {
        if (!groups.add(group)) continue;
      }
      await invoke('timeline.splitItem', [item.id, frame]);
    }
  }

  List<TimelineItem> get _selectedItems => [
    for (final id in engine.selectedItemIds.peek()) ?_byId[id],
  ];

  bool canDelete() =>
      _selectedItems.isNotEmpty && _enabled('clip.delete', _selectedItems);

  /// Delete: the selected transition, marker, or clips
  /// (use-editing-shortcuts' `deleteSelection`).
  Future<void> deleteSelection() async {
    final transition = engine.selectedTransitionId.peek();
    if (transition != null) {
      await invoke('timeline.removeTransition', [transition]);
      await clearSelection();
      return;
    }
    final marker = engine.selectedMarkerId.peek();
    if (marker != null) {
      if (!_enabled('timeline.markers')) return;
      await invoke('timeline.removeMarker', [marker]);
      await clearSelection();
      return;
    }
    if (!canDelete()) return;
    await invoke('timeline.removeItems', [engine.selectedItemIds.peek()]);
  }

  Future<void> rippleDeleteSelection() async {
    final items = _selectedItems;
    if (items.isEmpty || !_enabled('clip.ripple-delete', items)) return;
    await invoke('timeline.rippleDeleteItems', [
      [for (final item in items) item.id],
    ]);
    await clearSelection();
  }

  /// Duplicates the selection right after itself, on its own tracks.
  Future<void> duplicateSelection() async {
    final items = _selectedItems.where((item) => !isLocked(item)).toList();
    if (items.isEmpty || !_enabled('clip.clipboard', items)) return;
    final start = items.map((i) => i.from).reduce(math.min);
    final end = items.map((i) => i.end).reduce(math.max);
    var shift = end - start;
    final others = _byId.values.toList();
    for (final item in items) {
      final free = nearestAvailableSpace(
        item.from + shift,
        item.durationInFrames,
        _trackSpans(others, item.trackId, const {}),
      );
      if (free != null && free > item.from + shift) {
        shift += free - (item.from + shift);
      }
    }
    await invoke('timeline.duplicateItems', [
      [for (final item in items) item.id],
      [
        for (final item in items)
          {'from': item.from + shift, 'trackId': item.trackId},
      ],
    ]);
  }

  Future<void> joinItems(List<String> ids) =>
      invoke('timeline.joinItems', [ids]);

  static List<({int from, int end})> _trackSpans(
    Iterable<TimelineItem> items,
    String trackId,
    Set<String> exclude,
  ) => [
    for (final item in items)
      if (item.trackId == trackId && !exclude.contains(item.id))
        (from: item.from, end: item.end),
  ]..sort((a, b) => a.from.compareTo(b.from));

  // --- gestures ------------------------------------------------------------

  TimelineGesture? _gesture;
  TimelineGesture? get gesture => _gesture;

  T _begin<T extends TimelineGesture>(T gesture) {
    _gesture = gesture;
    return gesture;
  }

  Future<void> endGesture() async {
    final gesture = _gesture;
    _gesture = null;
    try {
      await gesture?.commit();
    } finally {
      batch(() {
        setPreview(null);
        snapFrame.value = null;
      });
    }
  }

  void cancelGesture() {
    if (_gesture is InOutGesture) {
      inOutPreview.value = null;
      skim(null);
    }
    _gesture = null;
    batch(() {
      setPreview(null);
      snapFrame.value = null;
    });
  }

  /// Starts moving [anchor] and its cohort; [duplicate] (Alt) copies
  /// instead.
  MoveGesture beginMove(TimelineItem anchor, {bool duplicate = false}) =>
      _begin(MoveGesture._(this, anchor, duplicate));

  TransitionResizeGesture beginTransitionResize(
    Transition transition, {
    required bool leftEdge,
  }) => _begin(TransitionResizeGesture._(this, transition, leftEdge));

  /// [startOffset] is the pointer's x in the clip at the press.
  FadeGesture beginFade(
    TimelineItem item, {
    required bool fadeIn,
    required double startOffset,
  }) => _begin(FadeGesture._(this, item, fadeIn, startOffset));

  /// [height] is the envelope's: the clip below its label row.
  VolumeGesture beginVolume(TimelineItem item, {required double height}) =>
      _begin(VolumeGesture._(this, item, height));

  /// [which] is `in`, `out` or `range`.
  InOutGesture beginInOut(String which) => _begin(
    InOutGesture._(this, which, engine.inPoint.peek(), engine.outPoint.peek()),
  );

  /// A double click on a fade handle: no fade.
  Future<void> resetFade(TimelineItem item, {required bool fadeIn}) {
    final audio = item.type == ItemType.audio;
    final key = fadeIn
        ? (audio ? 'audioFadeIn' : 'fadeIn')
        : (audio ? 'audioFadeOut' : 'fadeOut');
    return invoke('timeline.updateItem', [
      item.id,
      {key: 0},
    ]);
  }

  /// A double click on the volume line: unity gain.
  Future<void> resetVolume(TimelineItem item) => invoke('timeline.updateItem', [
    item.id,
    {'volume': 0},
  ]);

  /// Media held over [trackId] at [frame]: ghosts where it would land, end
  /// to end, as `planTrackMediaDropPlacements` lays a multi-drop out.
  void previewDrop(List<MediaAsset> media, String? trackId, int frame) {
    if (trackId == null || media.isEmpty) {
      dropGhost.value = null;
      return;
    }
    final fps = viewport.fps.peek();
    var at = math.max(0, frame);
    final ghosts =
        <
          ({
            String trackId,
            int from,
            int duration,
            String label,
            ItemType type,
          })
        >[];
    for (final asset in media) {
      final type = asset.isAudio
          ? ItemType.audio
          : asset.isImage
          ? ItemType.image
          : ItemType.video;
      var duration = (asset.duration * fps).round();
      if (duration <= 0) {
        duration = (type == ItemType.image ? fps * 3 : fps).round();
      }
      ghosts.add((
        trackId: trackId,
        from: at,
        duration: duration,
        label: asset.fileName,
        type: type,
      ));
      at += duration;
    }
    final before = dropGhost.peek();
    batch(() {
      dropGhost.value = DropGhost(ghosts);
      _touch([trackId, ...?before?.items.map((g) => g.trackId)]);
    });
  }

  void clearDrop() {
    final before = dropGhost.peek();
    if (before == null) return;
    batch(() {
      dropGhost.value = null;
      _touch(before.items.map((g) => g.trackId));
    });
  }

  /// [breakTransition]: the select tool on an edge under a transition
  /// trims through it and removes it, as the web does.
  TrimGesture beginTrim(
    TimelineItem item,
    TrimIntent intent, {
    bool breakTransition = false,
  }) => _begin(TrimGesture._(this, item, intent, breakTransition));

  /// The transitions at one edge of [item]: its start's or its end's.
  List<Transition> transitionsAt(TimelineItem item, {required bool start}) => [
    for (final t in engine.transitions.peek())
      if (start ? t.rightClipId == item.id : t.leftClipId == item.id) t,
  ];

  StretchGesture beginStretch(TimelineItem item, {required bool startHandle}) =>
      _begin(StretchGesture._(this, item, startHandle));

  SlipGesture beginSlip(TimelineItem item) => _begin(SlipGesture._(this, item));

  SlideGesture beginSlide(TimelineItem item) =>
      _begin(SlideGesture._(this, item));

  // Used by the gestures.
  List<Transition> get _transitions => engine.transitions.peek();
  double get _timelineFps => viewport.fps.peek();

  int? _compositionDuration(TimelineItem item) {
    final id = item.compositionId;
    if (id == null) return null;
    final json = engine.compositions.peek()[id]?.json;
    return (json?['durationInFrames'] as num?)?.round();
  }

  Set<String> _transitionPartners(String itemId) => {
    for (final t in _transitions) ...[
      if (t.leftClipId == itemId) t.rightClipId,
      if (t.rightClipId == itemId) t.leftClipId,
    ],
  };
}

/// use-timeline-drag: the cohort follows the pointer, its span snapping by
/// either end to clip edges, then settles into the nearest free space.
class MoveGesture extends TimelineGesture {
  MoveGesture._(this._session, this.anchor, this.duplicate) {
    final byId = _session._byId;
    ids = _session.cohortOf(anchor);
    if (!ids.contains(anchor.id)) ids = [anchor.id, ...ids];
    for (final id in ids) {
      final item = byId[id];
      if (item != null) _initial[id] = item;
    }
    _targets = _session._snapTargets(duplicate ? const {} : ids.toSet());
    _lanes = _session.viewport.lanes.peek();
  }

  final TimelineSession _session;
  final TimelineItem anchor;
  bool duplicate;
  late List<String> ids;
  final _initial = <String, TimelineItem>{};
  late List<SnapTarget> _targets;
  late List<Track> _lanes;
  Map<String, ItemPreview> _result = const {};

  /// Whether the cohort can stay on [track]: video and visuals on video
  /// tracks, audio on audio (`findCompatibleTrackForItemType`).
  static bool fits(TimelineItem item, Track track) {
    final kind = trackKindOf(track);
    if (kind == null) return true;
    return item.type == ItemType.audio
        ? kind == TrackKind.audio
        : kind == TrackKind.video;
  }

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    if (alt != duplicate) {
      duplicate = alt;
      _targets = _session._snapTargets(duplicate ? const {} : ids.toSet());
    }
    final viewport = _session.viewport;
    final delta = viewport.pixelsToFrames(dx);
    final items = _initial.values.toList();
    final groupStart = items.map((i) => i.from).reduce(math.min) + delta;
    final groupEnd = items.map((i) => i.end).reduce(math.max) + delta;
    var start = math.max(0.0, groupStart);
    SnapTarget? snapped;
    if (_session._snapOn && groupEnd - groupStart > 0) {
      final (frame, target) = snapSpan(
        start,
        (groupEnd - groupStart).round(),
        _targets,
        _session._snapThreshold,
      );
      start = frame;
      snapped = target;
    }
    var shift = (start - groupStart + delta).round();
    final minFrom = items.map((i) => i.from).reduce(math.min);
    if (minFrom + shift < 0) shift = -minFrom;

    // Lanes: the anchor's kind moves by however many lanes the pointer
    // crossed; the other kind stays (a linked clip keeps its track).
    final anchorIndex = _lanes.indexWhere((t) => t.id == anchor.trackId);
    var laneShift = 0;
    if (trackId != null && anchorIndex >= 0) {
      final target = _lanes.indexWhere((t) => t.id == trackId);
      if (target >= 0 && fits(anchor, _lanes[target])) {
        laneShift = target - anchorIndex;
      }
    }
    final anchorKind = trackKindOf(_lanes[math.max(0, anchorIndex)]);
    String trackFor(TimelineItem item) {
      if (laneShift == 0) return item.trackId;
      final index = _lanes.indexWhere((t) => t.id == item.trackId);
      if (index < 0 || trackKindOf(_lanes[index]) != anchorKind) {
        return item.trackId;
      }
      final next = (index + laneShift).clamp(0, _lanes.length - 1);
      return fits(item, _lanes[next]) ? _lanes[next].id : item.trackId;
    }

    // Settle into free space as the drop will (`findNearestAvailableSpace`),
    // the whole cohort by the largest correction.
    final others = _session._byId.values;
    final exclude = duplicate ? const <String>{} : ids.toSet();
    var forward = 0;
    var backward = 0;
    final proposed = <String, ItemPreview>{};
    var blocked = false;
    for (final item in items) {
      final p = ItemPreview(
        item.from + shift,
        item.durationInFrames,
        trackFor(item),
      );
      proposed[item.id] = p;
      final free = nearestAvailableSpace(
        p.from,
        p.duration,
        TimelineSession._trackSpans(others, p.trackId, exclude),
      );
      if (free == null) {
        blocked = true;
        continue;
      }
      final correction = free - p.from;
      if (correction > forward) forward = correction;
      if (correction < backward) backward = correction;
    }
    final correction = forward.abs() >= backward.abs() ? forward : backward;
    _result = blocked
        ? const {}
        : {
            for (final MapEntry(:key, :value) in proposed.entries)
              key: ItemPreview(
                value.from + correction,
                value.duration,
                value.trackId,
              ),
          };
    final anchorPreview = _result[anchor.id] ?? proposed[anchor.id]!;
    batch(() {
      _session.setPreview(
        TimelinePreview(
          items: duplicate ? const {} : (_result.isEmpty ? proposed : _result),
          ghosts: duplicate ? (_result.isEmpty ? proposed : _result) : const {},
          dimmed: duplicate ? const {} : ids.toSet(),
          readout: _session._deltaReadout(
            anchor.id,
            anchorPreview.from - anchor.from,
          ),
        ),
      );
      _session.snapFrame.value = snapped?.frame;
    });
  }

  @override
  Future<void> commit() async {
    if (_result.isEmpty) return;
    if (duplicate) {
      await _session.invoke('timeline.duplicateItems', [
        _result.keys.toList(),
        [
          for (final p in _result.values)
            {'from': p.from, 'trackId': p.trackId},
        ],
      ]);
      return;
    }
    final updates = [
      for (final MapEntry(key: id, value: p) in _result.entries)
        if (_initial[id] case final item?
            when item.from != p.from || item.trackId != p.trackId)
          {
            'id': id,
            'from': p.from,
            if (p.trackId != item.trackId) 'trackId': p.trackId,
          },
    ];
    if (updates.isEmpty) return;
    // Every item gets its new from, moved or not, as the web's drop sends.
    await _session.invoke('timeline.moveItems', [
      [
        for (final MapEntry(key: id, value: p) in _result.entries)
          {
            'id': id,
            'from': p.from,
            if (p.trackId != _initial[id]!.trackId) 'trackId': p.trackId,
          },
      ],
    ]);
  }
}

/// use-timeline-trim: an edge follows the pointer, snapping to clip edges,
/// held by the source's bounds and the clips beside it. Ripple shifts what
/// follows; roll moves the cut between two clips.
class TrimGesture extends TimelineGesture {
  TrimGesture._(this._session, this.item, this.intent, this.breakTransition) {
    if (breakTransition) {
      broken = [
        for (final t in _session.transitionsAt(item, start: start)) t.id,
      ];
    }
    final byId = _session._byId;
    final trackItems = byId.values.where((i) => i.trackId == item.trackId);
    final (left, right) = editNeighbors(
      item,
      trackItems,
      _session._transitions,
      byId,
    );
    neighbor = intent.isRoll ? (start ? left : right) : null;
    // `resolveTrimItemIds`: the selection, with links, whose same edge lines
    // up with this one.
    final edge = start ? item.from : item.end;
    trimmedIds = [
      for (final id in _session.cohortOf(item))
        if (byId[id] case final other?
            when (start ? other.from : other.end) == edge)
          id,
    ];
    if (!trimmedIds.contains(item.id)) trimmedIds = [item.id];
    final exclude = {...trimmedIds, ?neighbor?.id};
    if (intent.isRipple) {
      for (final other in trackItems) {
        if (other.from >= item.end) exclude.add(other.id);
      }
      exclude.addAll(_session._transitionPartners(item.id));
    }
    _exclude = exclude;
    _targets = _session._snapTargets(const {});
  }

  final TimelineSession _session;
  final TimelineItem item;
  final TrimIntent intent;
  final bool breakTransition;
  List<String> broken = const [];
  TimelineItem? neighbor;
  late List<String> trimmedIds;
  late Set<String> _exclude;
  late List<SnapTarget> _targets;
  var delta = 0;

  bool get start => intent.isStart;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final fps = _session._timelineFps;
    var requested = _session.viewport.pixelsToFrames(dx).round();
    SnapTarget? snapped;
    if (_session._snapOn) {
      final edge = (start ? item.from : item.end) + requested;
      snapped = nearestSnapTarget(
        edge.toDouble(),
        _targets,
        _session._snapThreshold,
        exclude: _exclude,
      );
      if (snapped != null) {
        requested = snapped.frame - (start ? item.from : item.end);
      }
    }
    final byId = _session._byId;
    var clamped = requested;
    final trimmed = [for (final id in trimmedIds) ?byId[id]];
    int tightest(int a, int b) =>
        requested < 0 ? math.max(a, b) : math.min(a, b);
    for (final other in intent.isRoll || intent.isRipple ? [item] : trimmed) {
      clamped = tightest(
        clamped,
        clampTrimAmount(
          other,
          start,
          clamped,
          fps,
          compositionDuration: _session._compositionDuration(other),
        ),
      );
      if (!intent.isRipple) {
        clamped = tightest(
          clamped,
          clampToAdjacentItems(
            other,
            start,
            clamped,
            byId.values,
            overlapAllowed: {
              // A broken transition's partner is a neighbor like any other.
              if (!breakTransition || other.id != item.id)
                ..._session._transitionPartners(other.id),
              ?this.neighbor?.id,
            },
          ),
        );
      }
    }
    final neighbor = this.neighbor;
    if (neighbor != null) {
      // The neighbor's opposite edge moves by the same frames.
      final onNeighbor = clampTrimAmount(
        neighbor,
        !start,
        clamped,
        fps,
        compositionDuration: _session._compositionDuration(neighbor),
      );
      clamped = tightest(clamped, onNeighbor);
    }
    delta = clamped;
    final constrained = clamped != requested;

    final items = <String, ItemPreview>{};
    ItemPreview trimmedPreview(TimelineItem i) => start
        ? ItemPreview(i.from + delta, i.durationInFrames - delta, i.trackId)
        : ItemPreview(i.from, i.durationInFrames + delta, i.trackId);
    if (intent.isRipple) {
      // Ripple anchors the clip's start and shifts what follows by the
      // change in its length.
      final change = start ? -delta : delta;
      items[item.id] = ItemPreview(
        item.from,
        item.durationInFrames + change,
        item.trackId,
      );
      for (final other in byId.values) {
        if (other.trackId == item.trackId &&
            other.id != item.id &&
            other.from >= item.end) {
          items[other.id] = ItemPreview(
            other.from + change,
            other.durationInFrames,
            other.trackId,
          );
        }
      }
    } else if (neighbor != null) {
      items[item.id] = trimmedPreview(item);
      items[neighbor.id] = start
          ? ItemPreview(
              neighbor.from,
              neighbor.durationInFrames + delta,
              neighbor.trackId,
            )
          : ItemPreview(
              neighbor.from + delta,
              neighbor.durationInFrames - delta,
              neighbor.trackId,
            );
    } else {
      for (final other in trimmed) {
        items[other.id] = trimmedPreview(other);
      }
    }
    final halos = <String, EdgeHalo>{
      for (final id
          in intent.isRipple || neighbor != null ? [item.id] : trimmedIds)
        id: EdgeHalo(
          start: start,
          end: !start,
          constrainedStart: start && constrained,
          constrainedEnd: !start && constrained,
        ),
      if (neighbor != null)
        neighbor.id: EdgeHalo(
          start: !start,
          end: start,
          constrainedStart: !start && constrained,
          constrainedEnd: start && constrained,
        ),
    };
    batch(() {
      _session.setPreview(
        TimelinePreview(
          items: items,
          halos: halos,
          hiddenTransitions: broken.toSet(),
          touched: broken.isEmpty ? const {} : {item.trackId},
          readout: delta == 0
              ? null
              : Readout(
                  item.id,
                  formatSignedFrameDelta(start ? -delta : delta, fps),
                  detail: formatTimecodeCompact(
                    (items[item.id]?.duration ?? item.durationInFrames),
                    fps,
                  ),
                  edge: start,
                ),
        ),
      );
      _session.snapFrame.value = snapped?.frame;
    });
  }

  @override
  Future<void> commit() async {
    if (delta == 0) return;
    final handle = start ? 'start' : 'end';
    if (breakTransition) {
      await _session.invoke('timeline.trimItemBreakingTransition', [
        item.id,
        handle,
        delta,
        broken,
        {'itemIds': trimmedIds},
      ]);
      return;
    }
    if (intent.isRipple) {
      await _session.invoke('timeline.rippleTrimItem', [
        item.id,
        handle,
        delta,
      ]);
      return;
    }
    if (neighbor case final neighbor?) {
      await _session.invoke(
        'timeline.rollingTrimItems',
        start ? [neighbor.id, item.id, delta] : [item.id, neighbor.id, delta],
      );
      return;
    }
    await _session.invoke(
      start ? 'timeline.trimItemStart' : 'timeline.trimItemEnd',
      [
        item.id,
        delta,
        {'itemIds': trimmedIds},
      ],
    );
  }
}

/// use-rate-stretch: an edge changes the clip's length and its speed with
/// it, keeping all of its source.
class StretchGesture extends TimelineGesture {
  StretchGesture._(this._session, this.item, this.startHandle) {
    _targets = item.type == ItemType.image
        ? const []
        : _session._snapTargets({item.id});
    sourceDuration = stretchSourceDuration(item, _session._timelineFps);
    sourceFps = item.sourceFps ?? _session._timelineFps;
  }

  final TimelineSession _session;
  final TimelineItem item;
  final bool startHandle;
  late final List<SnapTarget> _targets;
  late final int sourceDuration;
  late final double sourceFps;
  int? newFrom;
  int? newDuration;
  double? newSpeed;

  bool get _looping => item.type == ItemType.image;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final fps = _session._timelineFps;
    var delta = _session.viewport.pixelsToFrames(dx).round();
    SnapTarget? snapped;
    if (_session._snapOn && !_looping) {
      final edge = (startHandle ? item.from : item.end) + delta;
      snapped = nearestSnapTarget(
        edge.toDouble(),
        _targets,
        _session._snapThreshold,
      );
      if (snapped != null) {
        delta = snapped.frame - (startHandle ? item.from : item.end);
      }
    }
    if (_looping) {
      newFrom = item.from;
      newDuration = item.durationInFrames;
      newSpeed = loopingStretchSpeed(item.speed, delta);
    } else {
      final limits = stretchDurationLimits(sourceDuration, sourceFps, fps);
      final proposed =
          (startHandle
                  ? item.durationInFrames - delta
                  : item.durationInFrames + delta)
              .clamp(limits.min, limits.max);
      final resolved = resolveDurationAndSpeed(
        sourceDuration,
        proposed,
        sourceFps,
        fps,
      );
      newDuration = resolved.duration;
      newSpeed = resolved.speed;
      newFrom = startHandle
          ? item.from + item.durationInFrames - resolved.duration
          : item.from;
    }
    batch(() {
      _session.setPreview(
        TimelinePreview(
          items: {item.id: ItemPreview(newFrom!, newDuration!, item.trackId)},
          halos: {item.id: EdgeHalo(start: startHandle, end: !startHandle)},
          speeds: {item.id: newSpeed!},
        ),
      );
      _session.snapFrame.value = snapped?.frame;
    });
  }

  @override
  Future<void> commit() async {
    final from = newFrom;
    final duration = newDuration;
    final speed = newSpeed;
    if (from == null || duration == null || speed == null) return;
    final changed = _looping
        ? (speed - item.speed).abs() > 0.01
        : duration != item.durationInFrames;
    if (!changed) return;
    await _session.invoke('timeline.rateStretchItem', [
      item.id,
      from,
      duration,
      speed,
    ]);
  }
}

/// Slip: the clip stays, its source window moves under it (dragging right
/// reveals earlier content, as Resolve does).
class SlipGesture extends TimelineGesture {
  SlipGesture._(this._session, this.item) {
    final byId = _session._byId;
    linked = _session.engine.linkedSelectionEnabled.peek()
        ? [
            for (final id in linkedItemIds(byId.values, item))
              if (byId[id] case final other?
                  when other.from == item.from &&
                      other.durationInFrames == item.durationInFrames)
                other,
          ]
        : [item];
  }

  final TimelineSession _session;
  final TimelineItem item;
  late final List<TimelineItem> linked;
  var sourceDelta = 0;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final fps = _session._timelineFps;
    final sourceFps = item.sourceFps ?? fps;
    final frames = _session.viewport.pixelsToFrames(dx).round();
    final requested = -timelineToSourceFrames(
      frames,
      item.speed,
      fps,
      sourceFps,
    );
    var clamped = requested;
    for (final other in linked) {
      clamped = clampSlipDelta(other, clamped);
    }
    sourceDelta = clamped;
    _session.setPreview(
      TimelinePreview(
        slipSeconds: {
          for (final other in linked) other.id: clamped / sourceFps,
        },
        halos: {
          for (final other in linked)
            other.id: EdgeHalo(
              start: true,
              end: true,
              constrainedStart: clamped != requested && requested < clamped,
              constrainedEnd: clamped != requested && requested > clamped,
            ),
        },
        readout: _session._deltaReadout(
          item.id,
          -sourceToTimelineFrames(clamped, item.speed, sourceFps, fps),
        ),
      ),
    );
  }

  @override
  Future<void> commit() async {
    if (sourceDelta == 0) return;
    await _session.invoke('timeline.slipItem', [item.id, sourceDelta]);
  }
}

/// Slide: the clip moves between its neighbors, which trim to keep the
/// cuts closed.
class SlideGesture extends TimelineGesture {
  SlideGesture._(this._session, this.item) {
    final byId = _session._byId;
    final (left, right) = editNeighbors(
      item,
      byId.values.where((i) => i.trackId == item.trackId),
      _session._transitions,
      byId,
    );
    this.left = left;
    this.right = right;
  }

  final TimelineSession _session;
  final TimelineItem item;
  TimelineItem? left;
  TimelineItem? right;
  var delta = 0;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final fps = _session._timelineFps;
    final byId = _session._byId;
    final requested = _session.viewport.pixelsToFrames(dx).round();
    var clamped = requested;
    if (item.from + clamped < 0) clamped = -item.from;
    final walls = {item.id, ?left?.id, ?right?.id};
    int tighter(int a, int b) => a.abs() < b.abs() ? a : b;
    if (left case final left?) {
      clamped = tighter(clamped, clampTrimAmount(left, false, clamped, fps));
      clamped = tighter(
        clamped,
        clampToAdjacentItems(
          left,
          false,
          clamped,
          byId.values,
          overlapAllowed: walls,
        ),
      );
    }
    if (right case final right?) {
      clamped = tighter(clamped, clampTrimAmount(right, true, clamped, fps));
      clamped = tighter(
        clamped,
        clampToAdjacentItems(
          right,
          true,
          clamped,
          byId.values,
          overlapAllowed: walls,
        ),
      );
    }
    // Without a neighbor on a side, the next clip there is a wall.
    final trackItems = byId.values.where(
      (i) => i.trackId == item.trackId && !walls.contains(i.id),
    );
    if (left == null && clamped < 0) {
      for (final other in trackItems) {
        if (other.end <= item.from) {
          clamped = math.max(clamped, other.end - item.from);
        }
      }
    }
    if (right == null && clamped > 0) {
      for (final other in trackItems) {
        if (other.from >= item.end) {
          clamped = math.min(clamped, other.from - item.end);
        }
      }
    }
    delta = clamped;
    final constrained = clamped != requested;
    _session.setPreview(
      TimelinePreview(
        items: {
          item.id: ItemPreview(
            item.from + delta,
            item.durationInFrames,
            item.trackId,
          ),
          if (left case final left?)
            left.id: ItemPreview(
              left.from,
              left.durationInFrames + delta,
              left.trackId,
            ),
          if (right case final right?)
            right.id: ItemPreview(
              right.from + delta,
              right.durationInFrames - delta,
              right.trackId,
            ),
        },
        halos: {
          item.id: EdgeHalo(
            start: true,
            end: true,
            constrainedStart: constrained && requested < clamped,
            constrainedEnd: constrained && requested > clamped,
          ),
        },
        readout: _session._deltaReadout(item.id, delta),
      ),
    );
  }

  @override
  Future<void> commit() async {
    if (delta == 0) return;
    await _session.invoke('timeline.slideItem', [
      item.id,
      delta,
      left?.id,
      right?.id,
    ]);
  }
}

/// Media held over the tracks (`TimelineDropGhostPreviews`): one ghost per
/// clip the drop would make, laid end to end from the pointer's frame.
class DropGhost {
  const DropGhost(this.items);

  final List<
    ({String trackId, int from, int duration, String label, ItemType type})
  >
  items;
}

/// A track header dragged up or down (use-track-drag): the lanes whose clips
/// move, and the gap between lanes they'd land in.
class TrackDrag {
  const TrackDrag({
    required this.anchorId,
    required this.trackIds,
    required this.kind,
    required this.offsetY,
    required this.insertIndex,
  });

  final String anchorId;
  final List<String> trackIds;
  final TrackKind kind;

  /// How far the pointer has moved since the press.
  final double offsetY;

  /// The gap, among the section's lanes, they'd land in.
  final int insertIndex;
}

/// use-transition-resize: either edge of a transition's bridge lengthens it,
/// up to what both clips' hidden footage allows.
class TransitionResizeGesture extends TimelineGesture {
  TransitionResizeGesture._(this._session, this.transition, this.leftEdge) {
    final byId = _session._byId;
    final left = byId[transition.leftClipId];
    final right = byId[transition.rightClipId];
    max = left == null || right == null
        ? math.max(1, transition.durationInFrames)
        : transitionResizeMax(left, right, transition, _session._timelineFps);
  }

  final TimelineSession _session;
  final Transition transition;
  final bool leftEdge;
  late final int max;
  int? duration;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    var delta = _session.viewport.pixelsToFrames(dx).round();
    if (leftEdge) delta = -delta;
    duration = (transition.durationInFrames + delta).clamp(
      1,
      max < 1 ? 1 : max,
    );
    _session.setPreview(
      TimelinePreview(
        transitionDurations: {transition.id: duration!},
        touched: {transition.trackId},
      ),
    );
  }

  @override
  Future<void> commit() async {
    final next = duration;
    if (next == null || next == transition.durationInFrames) return;
    await _session.invoke('timeline.updateTransition', [
      transition.id,
      {'durationInFrames': next},
    ]);
  }
}

/// use-fade-editors: a fade handle dragged along its clip, in whole frames.
class FadeGesture extends TimelineGesture {
  FadeGesture._(this._session, this.item, this.fadeIn, this.startOffset);

  final TimelineSession _session;
  final TimelineItem item;
  final bool fadeIn;

  /// The pointer's x in the clip at the press.
  final double startOffset;
  double? seconds;

  bool get _audio => item.type == ItemType.audio;
  String get _inKey => _audio ? 'audioFadeIn' : 'fadeIn';
  String get _outKey => _audio ? 'audioFadeOut' : 'fadeOut';

  static double _seconds(TimelineItem item, String key) =>
      (item.json[key] as num?)?.toDouble() ?? 0;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final fps = _session._timelineFps;
    final width = _session.viewport.frameToX(item.durationInFrames);
    final value = fadeSecondsAt(
      fadeIn: fadeIn,
      width: width,
      offset: startOffset + dx,
      fps: fps,
      durationFrames: item.durationInFrames,
    );
    seconds = value;
    final fadeInNow = fadeIn ? value : _seconds(item, _inKey);
    final fadeOutNow = fadeIn ? _seconds(item, _outKey) : value;
    final ratio = fadeRatio(value, fps, item.durationInFrames);
    _session.setPreview(
      TimelinePreview(
        fades: {item.id: (fadeIn: fadeInNow, fadeOut: fadeOutNow)},
        readout: Readout(
          item.id,
          '${fadeIn ? 'Fade In' : 'Fade Out'} ${value.toStringAsFixed(2)}s',
          at: Offset(
            fadeIn ? ratio * width : (1 - ratio) * width,
            TimelineMetrics.clipLabelRowHeight,
          ),
        ),
      ),
    );
  }

  @override
  Future<void> commit() async {
    final value = seconds;
    if (value == null) return;
    final key = fadeIn ? _inKey : _outKey;
    if ((value - _seconds(item, key)).abs() <= 0.0001) return;
    await _session.invoke('timeline.updateItem', [
      item.id,
      {key: value},
    ]);
  }
}

/// The volume line across an audio clip, dragged up or down: a fifth of the
/// line's travel per pixel, for fine control (`getAudioVolumeDbFromDragDelta`).
class VolumeGesture extends TimelineGesture {
  VolumeGesture._(this._session, this.item, this.height);

  final TimelineSession _session;
  final TimelineItem item;

  /// The envelope's height: the clip below its label row.
  final double height;
  double? volume;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final next = volumeAfterDrag(item.volume, dy, height);
    volume = next;
    _session.setPreview(
      TimelinePreview(
        volumes: {item.id: next},
        readout: Readout(
          item.id,
          'Volume ${next >= 0 ? '+' : ''}${next.toStringAsFixed(1)} dB',
          at: Offset(
            _session.viewport.frameToX(item.durationInFrames) / 2,
            TimelineMetrics.clipLabelRowHeight +
                volumeLineY(next, 100) / 100 * height,
          ),
        ),
      ),
    );
  }

  @override
  Future<void> commit() async {
    final next = volume;
    if (next == null || (next - item.volume).abs() <= 0.05) return;
    await _session.invoke('timeline.updateItem', [
      item.id,
      {'volume': next},
    ]);
  }
}

/// The in or out handle, or the range between them, dragged along the
/// ruler's IO lane (timeline-in-out-markers, timeline-markers' range drag).
class InOutGesture extends TimelineGesture {
  InOutGesture._(this._session, this.which, this.startIn, this.startOut);

  final TimelineSession _session;

  /// `in`, `out` or `range`.
  final String which;
  final int? startIn;
  final int? startOut;

  @override
  void update(double dx, {String? trackId, bool alt = false, double dy = 0}) {
    final viewport = _session.viewport;
    final max = viewport.maxFrame.peek();
    final delta = viewport.pixelsToFrames(dx).round();
    int? nextIn = startIn;
    int? nextOut = startOut;
    int skim;
    switch (which) {
      case 'in':
        nextIn = ((startIn ?? 0) + delta).clamp(0, max);
        skim = nextIn;
      case 'out':
        nextOut = ((startOut ?? max) + delta).clamp(1, max < 1 ? 1 : max);
        skim = math.max(0, nextOut - 1);
      default:
        final span = math.max(1, (startOut ?? 0) - (startIn ?? 0));
        nextIn = ((startIn ?? 0) + delta).clamp(0, math.max(0, max - span));
        nextOut = nextIn + span;
        skim = nextIn;
    }
    _session.inOutPreview.value = (inPoint: nextIn, outPoint: nextOut);
    _session.skim(skim);
  }

  @override
  Future<void> commit() async {
    final preview = _session.inOutPreview.peek();
    if (preview == null) return;
    try {
      switch (which) {
        case 'in':
          if (preview.inPoint != startIn) {
            await _session.invoke('timeline.setInPoint', [preview.inPoint]);
          }
        case 'out':
          if (preview.outPoint != startOut) {
            await _session.invoke('timeline.setOutPoint', [preview.outPoint]);
          }
        default:
          if (preview.inPoint != startIn) {
            await _session.invoke('timeline.setInOutPointsWithoutHistory', [
              preview.inPoint,
              preview.outPoint,
            ]);
            await _session.invoke('timeline.markDirty');
          }
      }
    } finally {
      _session.inOutPreview.value = null;
      _session.skim(null);
    }
  }
}
