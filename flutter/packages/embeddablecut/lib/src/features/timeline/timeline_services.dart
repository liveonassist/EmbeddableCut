// SPDX-License-Identifier: MIT
//
// The timeline's services, one set per editor (registered by
// `registerTimeline` in the editor's own container): the viewport, the
// session, the media it draws, the shortcuts, and the calls to the engine.

import 'dart:async';

import 'package:signals/signals.dart';

import '../../engine/engine_host.dart';
import '../../engine/engine_state.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../widgets/ec_toast.dart';
import 'timeline_hotkeys.dart';
import 'timeline_math.dart';
import 'timeline_media.dart';
import 'timeline_session.dart';
import 'timeline_viewport.dart';

class TimelineServices {
  TimelineServices({
    required this.host,
    required this.customization,
    this.strings,
    this.toaster,
  }) {
    viewport = TimelineViewport(engine);
    session = TimelineSession(
      engine: engine,
      viewport: viewport,
      invoke: invoke,
      features: customization.features,
    );
    hotkeys = TimelineHotkeys(engine, customization.features);
    media = TimelineMedia(EngineMediaReads(host))
      ..attach(
        viewport,
        filmstrips: () => engine.settings.value['showFilmstrips'] != false,
        waveforms: () => engine.settings.value['showWaveforms'] != false,
      );
    // Playing keeps the playhead in view, a page at a time.
    _stops.add(
      effect(() {
        if (!engine.isPlaying.value) return;
        final frame = engine.currentFrame.value;
        untracked(() => viewport.follow(frame));
      }),
    );
  }

  final EngineHost host;
  final EditorCustomization customization;

  /// The web's translations; null leaves keys as they are (tests).
  final EditorStrings? strings;

  /// Where drops and pastes say how they went, as the web's toasts do.
  final EcToaster? toaster;
  late final TimelineViewport viewport;
  late final TimelineSession session;
  late final TimelineHotkeys hotkeys;
  late final TimelineMedia media;
  final _stops = <EffectCleanup>[];

  EngineState get engine => host.state;

  /// The web's string for [key] (`t`), for what isn't a widget: menus.
  String tr(String key, {Map<String, Object?> params = const {}, int? count}) =>
      strings?.t(key, params: params, count: count) ?? key;

  /// An engine action by name, once the engine takes calls.
  Future<Object?> invoke(String action, [List<Object?> args = const []]) async {
    await host.ready;
    return host.bridge.call('actions.invoke', {'name': action, 'args': args});
  }

  /// A page method (ui/src/native/timeline-methods.ts).
  Future<Object?> call(String method, [Object? params]) async {
    await host.ready;
    return host.bridge.call(method, params);
  }

  Future<void> toggleTrack(String trackId, String toggle) async {
    await call('timeline.toggleTrack', {'trackId': trackId, 'toggle': toggle});
  }

  Future<void> addTrack(String kind) async {
    await call('timeline.addTrack', {'kind': kind});
  }

  Future<void> removeTracks(List<String> trackIds) async {
    await call('timeline.removeTracks', {'trackIds': trackIds});
  }

  /// Library media dropped on [trackId] at [frame], placed as the web's
  /// track drop places it: one after another, a video's audio on an audio
  /// track, around what's already there. What couldn't land is toasted.
  Future<void> dropMedia(
    List<String> mediaIds, {
    required String trackId,
    required int frame,
  }) async {
    final notices = await call('timeline.dropMedia', {
      'mediaIds': mediaIds,
      'trackId': trackId,
      'frame': frame,
    });
    for (final notice in (notices as List?) ?? const []) {
      _toast(notice);
    }
  }

  /// Moves the clips of [trackId] (and the other selected lanes of its
  /// section) to the gap [insertIndex], or onto a new track.
  Future<void> moveTrackContents(
    String trackId, {
    required List<String> selectedTrackIds,
    required int insertIndex,
    bool createNew = false,
  }) => call('timeline.moveTrackContents', {
    'trackId': trackId,
    'selectedTrackIds': selectedTrackIds,
    'insertIndex': insertIndex,
    'createNew': createNew,
  });

  Future<void> setTrackHeight(
    String trackId,
    double height, {
    bool all = false,
  }) => call('timeline.setTrackHeight', {
    'trackId': trackId,
    'height': height,
    'all': all,
  });

  Future<void> resetTrackHeights(String trackId, {bool all = false}) =>
      call('timeline.resetTrackHeights', {'trackId': trackId, 'all': all});

  /// The clipboard (use-clipboard-shortcuts): Copy and Cut take the selected
  /// clips, or Copy a selected transition's settings; Paste puts them at the
  /// playhead.
  Future<void> copy() async => _toast(await call('timeline.copy'));
  Future<void> cut() async => _toast(await call('timeline.cut'));
  Future<void> paste() async => _toast(await call('timeline.paste'));

  void _toast(Object? notice) {
    if (notice is! Map) return;
    final message = notice['message'];
    if (message is! String) return;
    final description = notice['description'] as String?;
    final toaster = this.toaster;
    if (toaster == null) return;
    switch (notice['type']) {
      case 'error':
        toaster.error(message, description: description);
      case 'warning':
        toaster.warning(message, description: description);
      default:
        toaster.success(message, description: description);
    }
  }

  bool _on(String feature) =>
      customization.features.peek().mode(feature) == FeatureMode.on;

  /// Runs what [binding] means to the timeline (the web's timeline shortcut
  /// hooks). Returns false when it means nothing here.
  bool handleBinding(String binding, {bool repeat = false}) {
    final actions = hotkeys.actionsFor(binding);
    // Shift with Mark In or Out marks at the skimmed frame
    // (use-in-out-shortcuts' `addShiftModifier`).
    if (actions.isEmpty && binding.contains('shift+')) {
      final plain = binding.replaceFirst('shift+', '');
      final atPreview = hotkeys
          .actionsFor(plain)
          .where((a) => a == 'MARK_IN' || a == 'MARK_OUT');
      if (atPreview.isNotEmpty) {
        final frame = engine.previewFrame.peek() ?? engine.currentFrame.peek();
        _fire(
          atPreview.first == 'MARK_IN'
              ? 'timeline.setInPoint'
              : 'timeline.setOutPoint',
          [frame],
        );
        return true;
      }
    }
    // J, K and L shuttle (use-playback-shortcuts), unremappable on the web.
    if (actions.isEmpty) {
      switch (binding) {
        case 'l' when !repeat:
          _fire('playback.shuttleForward');
          return true;
        case 'j' when !repeat:
          _fire('playback.shuttleReverse');
          return true;
        case 'k' when engine.isPlaying.peek() && !repeat:
          _fire('playback.pause');
          return true;
      }
      return false;
    }
    for (final action in actions) {
      if (_run(action)) return true;
    }
    return false;
  }

  void _fire(String action, [List<Object?> args = const []]) =>
      unawaited(invoke(action, args).catchError((_) => null));

  void _seek(int frame) {
    _fire('playback.setPreviewFrame', [null]);
    _fire('playback.setCurrentFrame', [frame]);
  }

  List<int> _snapPoints() => {
    for (final edge in itemSnapEdges(
      engine.items.peek().values,
      engine.transitions.peek(),
      visibleTrackIds(engine.tracks.peek()),
    ))
      edge.frame,
    for (final marker in engine.markers.peek()) marker.frame,
  }.toList()..sort();

  bool _run(String action) {
    final frame = engine.currentFrame.peek();
    final skim = engine.previewFrame.peek() ?? frame;
    final selected = engine.selectedItemIds.peek();
    switch (action) {
      case 'PLAY_PAUSE':
        _fire('playback.togglePlayPause');
      case 'PREVIOUS_FRAME':
        _fire('playback.pause');
        _seek(frame > 0 ? frame - 1 : 0);
      case 'NEXT_FRAME':
        _fire('playback.pause');
        _seek(frame + 1);
      case 'GO_TO_START':
        _seek(0);
      case 'GO_TO_END':
        _seek(engine.maxItemEndFrame.peek());
      case 'NEXT_SNAP_POINT':
        final next = _snapPoints().where((f) => f > frame).firstOrNull;
        if (next != null) _seek(next);
      case 'PREVIOUS_SNAP_POINT':
        final previous = _snapPoints().where((f) => f < frame).lastOrNull;
        if (previous != null) _seek(previous);
      case 'SPLIT_AT_PLAYHEAD_ALT':
        _fire('timeline.splitAllItemsAtFrame', [skim]);
      case 'SPLIT_AT_CURSOR':
        final hovered = session.hover.peek()?.itemId;
        final item = hovered == null ? null : engine.items.peek()[hovered];
        if (item != null && skim > item.from && skim < item.end) {
          _fire('timeline.splitItem', [item.id, skim]);
        }
      case 'JOIN_ITEMS':
        final byId = engine.items.peek();
        final items = [for (final id in selected) ?byId[id]];
        if (!canJoinAll(items)) return false;
        _fire('timeline.joinItems', [selected]);
      case 'DELETE_SELECTED' || 'DELETE_SELECTED_ALT':
        unawaited(session.deleteSelection().catchError((_) {}));
      case 'RIPPLE_DELETE' || 'RIPPLE_DELETE_ALT':
        unawaited(session.rippleDeleteSelection().catchError((_) {}));
      case 'FREEZE_FRAME':
        if (selected.length != 1) return false;
        _fire('timeline.insertFreezeFrame', [selected.first, frame]);
      case 'LINK_AUDIO_VIDEO':
        if (!canLinkSelection(engine.items.peek(), selected)) return false;
        _fire('timeline.linkItems', [selected]);
      case 'UNLINK_AUDIO_VIDEO':
        if (selected.isEmpty) return false;
        _fire('timeline.unlinkItems', [selected]);
      case 'TOGGLE_LINKED_SELECTION':
        _fire('editor.toggleLinkedSelectionEnabled');
      case 'UNDO':
        _fire('history.undo');
      case 'REDO':
        _fire('history.redo');
      case 'ZOOM_IN':
        viewport.zoomIn();
      case 'ZOOM_OUT':
        viewport.zoomOut();
      case 'ZOOM_TO_FIT':
        viewport.zoomToFit();
      case 'ZOOM_TO_100' || 'ZOOM_TO_100_ALT':
        viewport.zoomTo100(skim);
      case 'SELECTION_TOOL':
        _fire('selection.setActiveTool', ['select']);
      case 'TRIM_EDIT_TOOL':
        _toggleTool('trim-edit');
      case 'RAZOR_TOOL':
        _toggleTool('razor');
      case 'RATE_STRETCH_TOOL':
        _toggleTool('rate-stretch');
      case 'TOGGLE_SNAP':
        _fire('timeline.toggleSnap');
      case 'ADD_MARKER':
        _fire('timeline.addMarker', [skim]);
      case 'REMOVE_MARKER':
        final marker = engine.selectedMarkerId.peek();
        if (marker == null) return false;
        _fire('timeline.removeMarker', [marker]);
        _fire('selection.clearSelection');
      case 'PREVIOUS_MARKER':
        final previous = engine.markers
            .peek()
            .map((m) => m.frame)
            .where((f) => f < frame)
            .fold<int?>(null, (best, f) => best == null || f > best ? f : best);
        if (previous != null) _fire('playback.setCurrentFrame', [previous]);
      case 'NEXT_MARKER':
        final next = engine.markers
            .peek()
            .map((m) => m.frame)
            .where((f) => f > frame)
            .fold<int?>(null, (best, f) => best == null || f < best ? f : best);
        if (next != null) _fire('playback.setCurrentFrame', [next]);
      case 'COPY':
        if (selected.isEmpty && engine.selectedTransitionId.peek() == null) {
          return false;
        }
        unawaited(copy().catchError((_) {}));
      case 'CUT':
        if (selected.isEmpty) return false;
        unawaited(cut().catchError((_) {}));
      case 'PASTE':
        unawaited(paste().catchError((_) {}));
      case 'MARK_IN':
        _fire('timeline.setInPoint', [frame]);
      case 'MARK_OUT':
        _fire('timeline.setOutPoint', [frame]);
      case 'CLEAR_IN_OUT':
        _fire('timeline.clearInOutPoints');
      default:
        return false;
    }
    return true;
  }

  void _toggleTool(String tool) {
    final current = engine.activeTool.peek().wire;
    _fire('selection.setActiveTool', [current == tool ? 'select' : tool]);
  }

  /// Whether [tool] shows in the header and its shortcut works.
  bool toolShown(String feature) =>
      customization.features.peek().mode(feature) != FeatureMode.hidden;

  bool toolEnabled(String feature) => _on(feature);

  void dispose() {
    for (final stop in _stops) {
      stop();
    }
    media.dispose();
  }
}
