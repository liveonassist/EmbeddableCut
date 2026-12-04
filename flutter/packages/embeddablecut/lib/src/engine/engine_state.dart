// SPDX-License-Identifier: MIT
//
// The engine's state as signals, from the page's mirror (`ui/src/native/
// mirror.ts`): the seam between the page's stores and everything drawn here.
// Hot values get a signal each, so the playhead moving at 60 Hz rebuilds only
// what draws the playhead.

import 'package:signals/signals.dart';

import '../models/project.dart';
import '../models/timeline.dart';

/// The slices the mirror sends; see `SLICES` in mirror.ts.
const mirroredSlices = [
  'items',
  'keyframes',
  'compositions',
  'media',
  'timeline',
  'navigation',
  'selection',
  'playback',
  'editor',
  'project',
  'mediaStatus',
  'settings',
];

/// The timeline tool in use (`activeTool`).
enum EditTool {
  select('select'),
  trimEdit('trim-edit'),
  razor('razor'),
  rateStretch('rate-stretch'),
  slip('slip'),
  slide('slide');

  const EditTool(this.wire);

  final String wire;

  static EditTool parse(Object? value) => EditTool.values.firstWhere(
    (tool) => tool.wire == value,
    orElse: () => EditTool.select,
  );
}

class EngineState {
  // --- keyed ---------------------------------------------------------------
  final items = signal<Map<String, TimelineItem>>(const {});
  final keyframes = signal<Map<String, ItemKeyframes>>(const {});
  final compositions = signal<Map<String, SubComposition>>(const {});
  final media = signal<Map<String, MediaAsset>>(const {});

  // --- timeline --------------------------------------------------------------
  final tracks = signal<List<Track>>(const []);
  final transitions = signal<List<Transition>>(const []);
  final markers = signal<List<Marker>>(const []);
  final inPoint = signal<int?>(null);
  final outPoint = signal<int?>(null);
  final maxItemEndFrame = signal(0);
  final fps = signal(30.0);
  final snapEnabled = signal(true);
  final audioSkimmingEnabled = signal(false);
  final isDirty = signal(false);
  final isTimelineLoading = signal(false);
  final canUndo = signal(false);
  final canRedo = signal(false);

  // --- navigation ------------------------------------------------------------
  final breadcrumbs = signal<List<Json>>(const []);
  final activeCompositionId = signal<String?>(null);

  // --- selection -------------------------------------------------------------
  final selectedItemIds = signal<List<String>>(const []);
  final selectedMarkerId = signal<String?>(null);
  final selectedTransitionId = signal<String?>(null);
  final selectedTrackIds = signal<List<String>>(const []);
  final activeTrackId = signal<String?>(null);
  final selectionType = signal<String?>(null);
  final activeTool = signal(EditTool.select);
  final editKeyframePanelOpen = signal(false);
  final expandedKeyframeLanes = signal<List<String>>(const []);

  // --- playback --------------------------------------------------------------
  final currentFrame = signal(0);
  final isPlaying = signal(false);
  final playbackRate = signal(1.0);
  final loop = signal(false);
  final volume = signal(1.0);
  final muted = signal(false);
  final masterBusDb = signal(0.0);
  final previewFrame = signal<int?>(null);
  final useProxy = signal(true);
  final previewQuality = signal<Object?>(null);

  // --- editor ---------------------------------------------------------------
  final linkedSelectionEnabled = signal(true);
  final editor = signal<Json>(const {});

  // --- project, media status, settings ------------------------------------------
  final project = signal<ProjectInfo?>(null);
  final projectJson = signal<Json?>(null);
  final importingIds = signal<List<String>>(const []);
  final brokenMediaIds = signal<List<String>>(const []);
  final proxyStatus = signal<Json>(const {});
  final proxyProgress = signal<Json>(const {});
  final transcriptStatus = signal<Json>(const {});
  final mediaNotification = signal<Json?>(null);
  final mediaError = signal<String?>(null);
  final settings = signal<Json>(const {});

  /// The mirror's revision last applied; a gap means a patch was lost.
  var rev = 0;

  late final selectedItemIdSet = computed(() => selectedItemIds.value.toSet());

  /// Items per track, ordered by start, rebuilt only when items change.
  late final itemsByTrack = computed(() {
    final byTrack = <String, List<TimelineItem>>{};
    for (final item in items.value.values) {
      (byTrack[item.trackId] ??= []).add(item);
    }
    for (final list in byTrack.values) {
      list.sort((a, b) => a.from.compareTo(b.from));
    }
    return byTrack;
  });

  /// Tracks top to bottom, as the timeline draws them.
  late final orderedTracks = computed(
    () => [...tracks.value]..sort((a, b) => a.order.compareTo(b.order)),
  );

  /// The frame the preview shows: a scrub's, else the playhead's.
  late final shownFrame = computed(
    () => previewFrame.value ?? currentFrame.value,
  );

  /// Applies one `state` event. Returns false when it skipped a revision, so
  /// the caller re-watches for a whole copy.
  bool apply(Map<String, Object?> patch) {
    final next = (patch['rev'] as num?)?.toInt() ?? rev + 1;
    final consecutive = next == rev + 1;
    rev = next;
    final slices =
        (patch['slices'] as Map?)?.cast<String, Object?>() ?? const {};
    batch(() {
      for (final MapEntry(key: name, value: raw) in slices.entries) {
        final slice = raw as Map<String, Object?>;
        switch (name) {
          case 'items':
            _keyed(items, slice, TimelineItem.new);
          case 'keyframes':
            _keyed(keyframes, slice, ItemKeyframes.new);
          case 'compositions':
            _keyed(compositions, slice, SubComposition.new);
          case 'media':
            _keyed(media, slice, MediaAsset.new);
          default:
            final set = slice['set'] as Map<String, Object?>?;
            if (set != null) _fields(name, set);
        }
      }
    });
    return consecutive;
  }

  void reset() {
    rev = 0;
    batch(() {
      items.value = const {};
      keyframes.value = const {};
      compositions.value = const {};
      media.value = const {};
    });
  }

  static void _keyed<T>(
    Signal<Map<String, T>> target,
    Map<String, Object?> slice,
    T Function(Json) build,
  ) {
    final upsert = slice['upsert'] as Map<String, Object?>?;
    final remove = slice['remove'] as List?;
    if (upsert == null && remove == null) return;
    final next = Map<String, T>.of(target.value);
    for (final id in remove ?? const []) {
      next.remove(id);
    }
    upsert?.forEach((id, json) => next[id] = build(json as Json));
    target.value = next;
  }

  void _fields(String slice, Map<String, Object?> set) {
    for (final MapEntry(:key, :value) in set.entries) {
      switch ((slice, key)) {
        case ('timeline', 'tracks'):
          tracks.value = _list(value, Track.new);
        case ('timeline', 'transitions'):
          transitions.value = _list(value, Transition.new);
        case ('timeline', 'markers'):
          markers.value = _list(value, Marker.new);
        case ('timeline', 'inPoint'):
          inPoint.value = _intOrNull(value);
        case ('timeline', 'outPoint'):
          outPoint.value = _intOrNull(value);
        case ('timeline', 'maxItemEndFrame'):
          maxItemEndFrame.value = _intOrNull(value) ?? 0;
        case ('timeline', 'fps'):
          fps.value = (value as num?)?.toDouble() ?? 30;
        case ('timeline', 'snapEnabled'):
          snapEnabled.value = value == true;
        case ('timeline', 'audioSkimmingEnabled'):
          audioSkimmingEnabled.value = value == true;
        case ('timeline', 'isDirty'):
          isDirty.value = value == true;
        case ('timeline', 'isTimelineLoading'):
          isTimelineLoading.value = value == true;
        case ('timeline', 'canUndo'):
          canUndo.value = value == true;
        case ('timeline', 'canRedo'):
          canRedo.value = value == true;
        case ('navigation', 'breadcrumbs'):
          breadcrumbs.value = _list(value, (json) => json);
        case ('navigation', 'activeCompositionId'):
          activeCompositionId.value = value as String?;
        case ('selection', 'selectedItemIds'):
          selectedItemIds.value = _strings(value);
        case ('selection', 'selectedMarkerId'):
          selectedMarkerId.value = value as String?;
        case ('selection', 'selectedTransitionId'):
          selectedTransitionId.value = value as String?;
        case ('selection', 'selectedTrackIds'):
          selectedTrackIds.value = _strings(value);
        case ('selection', 'activeTrackId'):
          activeTrackId.value = value as String?;
        case ('selection', 'selectionType'):
          selectionType.value = value as String?;
        case ('selection', 'activeTool'):
          activeTool.value = EditTool.parse(value);
        case ('selection', 'editKeyframePanelOpen'):
          editKeyframePanelOpen.value = value == true;
        case ('selection', 'expandedKeyframeLanes'):
          expandedKeyframeLanes.value = _strings(value);
        case ('playback', 'currentFrame'):
          currentFrame.value = _intOrNull(value) ?? 0;
        case ('playback', 'isPlaying'):
          isPlaying.value = value == true;
        case ('playback', 'playbackRate'):
          playbackRate.value = (value as num?)?.toDouble() ?? 1;
        case ('playback', 'loop'):
          loop.value = value == true;
        case ('playback', 'volume'):
          volume.value = (value as num?)?.toDouble() ?? 1;
        case ('playback', 'muted'):
          muted.value = value == true;
        case ('playback', 'masterBusDb'):
          masterBusDb.value = (value as num?)?.toDouble() ?? 0;
        case ('playback', 'previewFrame'):
          previewFrame.value = _intOrNull(value);
        case ('playback', 'useProxy'):
          useProxy.value = value == true;
        case ('playback', 'previewQuality'):
          previewQuality.value = value;
        case ('editor', _):
          if (key == 'linkedSelectionEnabled') {
            linkedSelectionEnabled.value = value == true;
          }
          editor.value = {...editor.value, key: value};
        case ('project', 'project'):
          final json = value as Json?;
          projectJson.value = json;
          project.value = json == null ? null : ProjectInfo.fromJson(json);
        case ('mediaStatus', 'importingIds'):
          importingIds.value = _strings(value);
        case ('mediaStatus', 'brokenMediaIds'):
          brokenMediaIds.value = _strings(value);
        case ('mediaStatus', 'proxyStatus'):
          proxyStatus.value = value as Json? ?? const {};
        case ('mediaStatus', 'proxyProgress'):
          proxyProgress.value = value as Json? ?? const {};
        case ('mediaStatus', 'transcriptStatus'):
          transcriptStatus.value = value as Json? ?? const {};
        case ('mediaStatus', 'notification'):
          mediaNotification.value = value as Json?;
        case ('mediaStatus', 'error'):
          mediaError.value = value as String?;
        case ('settings', _):
          settings.value = {...settings.value, key: value};
        default:
          break;
      }
    }
  }

  static List<T> _list<T>(Object? value, T Function(Json) build) => [
    for (final entry in (value as List?) ?? const [])
      if (entry is Json) build(entry),
  ];

  static List<String> _strings(Object? value) => [
    for (final entry in (value as List?) ?? const []) '$entry',
  ];

  static int? _intOrNull(Object? value) => (value as num?)?.round();
}
