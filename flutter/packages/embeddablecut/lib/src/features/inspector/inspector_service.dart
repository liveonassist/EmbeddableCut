// SPDX-License-Identifier: MIT
//
// The inspector's seam with the engine. The page (`ui/src/native/
// inspector-methods.ts`) resolves what the web's properties sidebar shows,
// keyframes and all, and sends it as one model per section; edits go back by
// name, previewed while a control drags and committed once when it lets go,
// as the web's sidebar does.

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';
import 'package:signals/signals.dart';

import '../../controller.dart';
import '../../engine/engine_host.dart';
import '../../engine/engine_state.dart';
import '../../models/timeline.dart';

export '../../models/timeline.dart' show Json;

/// What the inspector needs of the engine: calls and events on the bridge.
abstract interface class InspectorBackend {
  Future<Object?> call(String method, [Object? params]);

  /// Registers for [event]; returns what unregisters.
  void Function() on(String event, void Function(Object? payload) handler);

  /// Whether the engine takes calls.
  ReadonlySignal<bool> get ready;
}

/// [InspectorBackend] over an editor's engine host.
class EngineInspectorBackend implements InspectorBackend {
  EngineInspectorBackend(this._host);

  final EngineHost _host;

  @override
  late final ReadonlySignal<bool> ready = computed(
    () => _host.status.value == EngineStatus.ready,
  );

  @override
  Future<Object?> call(String method, [Object? params]) async {
    await _host.ready;
    return _host.bridge.call(method, params);
  }

  @override
  void Function() on(String event, void Function(Object? payload) handler) =>
      _host.bridge.on(event, handler);
}

/// The sections the page models, by the names `buildModels` gives them.
const inspectorSections = [
  'transform',
  'video',
  'cornerPin',
  'text',
  'shape',
  'audio',
  'effects',
  'gif',
  'keyframes',
  'canvas',
  'markers',
  'transition',
  'marker',
  'animation',
];

/// The clip inspector's tabs (`ClipInspectorTab`), by the web's ids.
enum ClipTab { video, audio, effects, motion }

class InspectorService {
  InspectorService(this.backend, this.engine) {
    _stops
      ..add(
        backend.on('inspector', (payload) {
          if (payload is Map) apply(payload.cast<String, Object?>());
        }),
      )
      ..add(
        effect(() {
          if (!backend.ready.value) return;
          // A fresh page needs its watch again, and sends every section.
          untracked(_start);
        }),
      )
      ..add(
        effect(() {
          final playing = engine.isPlaying.value;
          final current = engine.currentFrame.value;
          // The web's inspector reads a frame that holds still while playing.
          if (!playing) untracked(() => frame.value = current);
        }),
      );
  }

  /// An inspector over [controller]'s engine.
  factory InspectorService.of(EditorController controller) => InspectorService(
    EngineInspectorBackend(controller.services<EngineHost>()),
    controller.state,
  );

  final InspectorBackend backend;
  final EngineState engine;

  late final Map<String, Signal<Json?>> _models = {
    for (final name in inspectorSections) name: signal<Json?>(null),
  };

  /// What the controls offer: effects, fonts, blend modes, presets.
  final catalog = signal<Json?>(null);

  /// The playhead as the inspector reads it: still while playing.
  final frame = signal(0);

  /// The clip inspector's tab, kept across selections as the web keeps it.
  final clipTab = signal(ClipTab.video);

  /// Effect panels a user folded, by effect id.
  final collapsedEffects = signal<Set<String>>(const {});

  final _stops = <void Function()>[];
  late final LiveEdits edits = LiveEdits(backend);

  ReadonlySignal<Json?> model(String section) => _models[section]!;

  /// Applies one `inspector` event: the sections that changed.
  void apply(Map<String, Object?> sections) => batch(() {
    for (final MapEntry(:key, :value) in sections.entries) {
      _models[key]?.value = value as Json?;
    }
  });

  Future<void> _start() async {
    try {
      final result = await backend.call('inspector.catalog');
      if (result is Map) catalog.value = result.cast<String, Object?>();
      await backend.call('inspector.watch');
    } on Object catch (error) {
      debugPrint('The inspector could not reach the engine: $error');
    }
  }

  // --- the selection, read once for every section ------------------------------

  List<TimelineItem>? _lastSelected;

  /// The selected items, the same list while none of them changes, so what
  /// reads it doesn't rebuild when another clip moves.
  late final selectedItems = computed(() {
    final byId = engine.items.value;
    final next = [for (final id in engine.selectedItemIds.value) ?byId[id]];
    final last = _lastSelected;
    if (last != null && listEquals(last, next)) return last;
    return _lastSelected = next;
  });

  Map<String, ItemKeyframes?>? _lastKeyframes;

  /// The selected items' keyframes, by item id: the same map while they hold.
  late final selectedKeyframes = computed(() {
    final all = engine.keyframes.value;
    final next = {
      for (final item in selectedItems.value) item.id: all[item.id],
    };
    final last = _lastKeyframes;
    if (last != null &&
        last.length == next.length &&
        next.entries.every((e) => identical(last[e.key], e.value))) {
      return last;
    }
    return _lastKeyframes = next;
  });

  List<Json>? _fonts;

  /// Every font the text tools offer, fetched once; the bundled ones until
  /// the full list arrives.
  Future<List<Json>> fonts() async {
    if (_fonts != null) return _fonts!;
    try {
      final result = await backend.call('inspector.fonts');
      if (result is List) {
        return _fonts = [
          for (final font in result.whereType<Map>())
            font.cast<String, Object?>(),
        ];
      }
    } on Object catch (error) {
      debugPrint('The font list could not be read: $error');
    }
    return catalog.value?.objects('fonts') ?? const [];
  }

  // --- edits -----------------------------------------------------------------

  /// Previews [op] while a control drags: at most once a frame.
  void live(String op, Json args) => edits.live(op, args);

  /// Makes [op], as one undo step.
  Future<void> commit(String op, Json args) => edits.commit(op, args);

  /// Calls one of the engine's actions (`timeline.addKeyframes`, …).
  Future<Object?> invoke(String action, [List<Object?> args = const []]) =>
      backend.call('actions.invoke', {'name': action, 'args': args});

  void dispose() {
    for (final stop in _stops) {
      stop();
    }
    edits.dispose();
    backend.call('inspector.unwatch').ignore();
  }
}

/// Live edits, coalesced to one engine call per frame; a commit replaces any
/// preview of the same edit still waiting, so the last value wins.
class LiveEdits {
  LiveEdits(this._backend, {this.scheduleFrame});

  final InspectorBackend _backend;

  /// Runs a callback before the next frame; Flutter's scheduler by default.
  final void Function(VoidCallback callback)? scheduleFrame;

  final _pending = <String, Json>{};
  var _scheduled = false;
  var _sending = false;
  var _disposed = false;

  /// One key per edit target, so two sliders dragged in a frame both land.
  static String keyOf(String op, Json args) {
    final target = <String>[];
    for (final MapEntry(:key, :value) in args.entries) {
      switch (key) {
        // The value itself, which every preview of one drag replaces.
        case 'value':
          break;
        // Field maps: the fields they set name the target.
        case 'updates' || 'patch':
          target.add('$key=${(value as Map?)?.keys.join('+')}');
        // A page handler's arguments: a span's index leads them.
        case 'args':
          final list = value as List?;
          if (list != null && list.length > 1) target.add('at=${list.first}');
        default:
          target.add('$key=$value');
      }
    }
    return '$op ${target.join(',')}';
  }

  void live(String op, Json args) {
    if (_disposed) return;
    _pending[keyOf(op, args)] = {'op': op, 'args': args};
    _schedule();
  }

  Future<void> commit(String op, Json args) async {
    _pending.remove(keyOf(op, args));
    if (_disposed) return;
    await _backend.call('inspector.commit', {'op': op, 'args': args});
  }

  void _schedule() {
    if (_scheduled || _sending) return;
    _scheduled = true;
    final schedule =
        scheduleFrame ??
        (callback) {
          SchedulerBinding.instance
            ..scheduleFrameCallback((_) => callback())
            ..scheduleFrame();
        };
    schedule(_flush);
  }

  Future<void> _flush() async {
    _scheduled = false;
    if (_pending.isEmpty || _disposed) return;
    final batch = [..._pending.values];
    _pending.clear();
    _sending = true;
    try {
      // One frame's previews, sent together; the next waits for them, so a
      // slow page never falls behind a fast drag.
      await Future.wait([
        for (final edit in batch)
          _backend.call('inspector.live', edit).catchError((Object _) => null),
      ]);
    } finally {
      _sending = false;
      if (_pending.isNotEmpty) _schedule();
    }
  }

  void dispose() {
    _disposed = true;
    _pending.clear();
  }
}

/// Reading a model's JSON the way the controls want it.
extension JsonRead on Json {
  double? number(String key) => (this[key] as num?)?.toDouble();
  int? integer(String key) => (this[key] as num?)?.round();
  String? string(String key) => this[key] as String?;
  bool? boolean(String key) => this[key] as bool?;
  Json? object(String key) => (this[key] as Map?)?.cast<String, Object?>();
  List<Json> objects(String key) => ((this[key] as List?) ?? const [])
      .whereType<Map>()
      .map((entry) => entry.cast<String, Object?>())
      .toList();
  List<String> strings(String key) =>
      ((this[key] as List?) ?? const []).map((entry) => '$entry').toList();
}

/// Unawaited, with failures reported rather than thrown at no one.
void fireAndForget(Future<Object?> future) => unawaited(
  future.then<void>(
    (_) {},
    onError: (Object error) => debugPrint('Inspector edit failed: $error'),
  ),
);
