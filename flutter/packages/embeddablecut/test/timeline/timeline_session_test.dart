// SPDX-License-Identifier: MIT
//
// Gestures preview where the engine will land them, and commit through the
// engine's own actions with the arguments its signatures take.

import 'package:embeddablecut/src/engine/engine_state.dart';
import 'package:embeddablecut/src/features/timeline/timeline_math.dart';
import 'package:embeddablecut/src/features/timeline/timeline_session.dart';
import 'package:embeddablecut/src/features/timeline/timeline_viewport.dart';
import 'package:embeddablecut/src/host/customization.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:signals/signals.dart';

Map<String, Object?> clip(
  String id,
  int from,
  int duration, {
  String track = 'v1',
  String type = 'video',
  Map<String, Object?> extra = const {},
}) => {
  'id': id,
  'trackId': track,
  'type': type,
  'from': from,
  'durationInFrames': duration,
  ...extra,
};

Map<String, Object?> track(String id, String kind, double order) => {
  'id': id,
  'name': id.toUpperCase(),
  'kind': kind,
  'height': 100,
  'order': order,
};

class Harness {
  Harness(
    List<Map<String, Object?>> items, {
    List<String> selected = const [],
    List<Map<String, Object?>> transitions = const [],
    List<Map<String, Object?>> markers = const [],
    String? selectedMarker,
  }) {
    state.apply({
      'rev': 1,
      'slices': {
        'items': {
          'upsert': {for (final item in items) item['id']! as String: item},
        },
        'timeline': {
          'set': {
            'tracks': [
              track('v2', 'video', 0),
              track('v1', 'video', 1),
              track('a1', 'audio', 2),
            ],
            'transitions': transitions,
            'markers': markers,
            'fps': 30,
            'snapEnabled': true,
            'maxItemEndFrame': 300,
          },
        },
        'selection': {
          'set': {
            'selectedItemIds': selected,
            'selectedMarkerId': selectedMarker,
          },
        },
        'editor': {
          'set': {'linkedSelectionEnabled': true},
        },
      },
    });
    viewport
      ..width.value = 1000
      ..height.value = 403;
  }

  final state = EngineState();
  late final viewport = TimelineViewport(state);
  final calls = <(String, List<Object?>)>[];
  late final session = TimelineSession(
    engine: state,
    viewport: viewport,
    features: signal(const EditorFeatures()),
    invoke: (action, [args = const []]) async {
      calls.add((action, args));
      return null;
    },
  );

  /// Pixels for [frames] at 100% zoom and 30 fps.
  double px(num frames) => frames / 30 * 100;
}

void expectCall(
  (String, List<Object?>) call,
  String action,
  List<Object?> args,
) {
  expect(call.$1, action);
  expect(call.$2, args);
}

void main() {
  test('a move snaps the clip’s end to the next clip and commits it', () async {
    final h = Harness([clip('a', 0, 30), clip('b', 60, 30)], selected: ['a']);
    final move = h.session.beginMove(h.state.items.value['a']!);
    // 28 frames right puts the end at 58: two from b's start.
    move.update(h.px(28));
    expect(h.session.snapFrame.value, 60);
    expect(h.session.preview.value!.items['a']!.from, 30);
    await h.session.endGesture();
    expect(h.calls.single.$1, 'timeline.moveItems');
    expect(h.calls.single.$2, [
      [
        {'id': 'a', 'from': 30},
      ],
    ]);
    expect(h.session.preview.value, isNull);
  });

  test('a move into a clip settles beside it, as the drop will', () async {
    final h = Harness([clip('a', 0, 30), clip('b', 60, 30)]);
    final move = h.session.beginMove(h.state.items.value['a']!);
    move.update(h.px(70)); // 70..100 overlaps b; its end is nearer
    expect(h.session.preview.value!.items['a']!.from, 90);
  });

  test('a move across lanes changes the track; Alt copies', () async {
    final h = Harness([clip('a', 0, 30)]);
    final move = h.session.beginMove(h.state.items.value['a']!);
    move.update(h.px(10), trackId: 'v2');
    expect(h.session.preview.value!.items['a']!.trackId, 'v2');
    move.update(h.px(10), trackId: 'a1'); // a video clip stays on video
    expect(h.session.preview.value!.items['a']!.trackId, 'v1');
    move.update(h.px(40), trackId: 'v2', alt: true);
    expect(h.session.preview.value!.ghosts.keys, ['a']);
    await h.session.endGesture();
    expect(h.calls.single.$1, 'timeline.duplicateItems');
    expect(h.calls.single.$2, [
      ['a'],
      [
        {'from': 40, 'trackId': 'v2'},
      ],
    ]);
  });

  test('a linked pair moves together, its audio on its own track', () async {
    final h = Harness([
      clip('v', 0, 30, extra: {'linkedGroupId': 'g'}),
      clip(
        's',
        0,
        30,
        track: 'a1',
        type: 'audio',
        extra: {'linkedGroupId': 'g'},
      ),
    ]);
    final move = h.session.beginMove(h.state.items.value['v']!);
    move.update(h.px(15), trackId: 'v2');
    final preview = h.session.preview.value!.items;
    expect(preview['v']!.trackId, 'v2');
    expect(preview['s']!.trackId, 'a1');
    expect(preview['s']!.from, 15);
  });

  test('a trim stops where the source ends and says so', () async {
    final h = Harness([
      clip('a', 0, 30, extra: {'sourceStart': 0, 'sourceDuration': 40}),
      clip('b', 60, 30),
    ]);
    final trim = h.session.beginTrim(
      h.state.items.value['a']!,
      TrimIntent.trimEnd,
    );
    trim.update(h.px(25));
    final preview = h.session.preview.value!;
    expect(preview.items['a']!.duration, 40);
    expect(preview.halos['a']!.constrainedEnd, isTrue);
    expect(preview.readout?.text, '+00:10');
    await h.session.endGesture();
    expect(h.calls.single.$1, 'timeline.trimItemEnd');
    expect(h.calls.single.$2, [
      'a',
      10,
      {
        'itemIds': ['a'],
      },
    ]);
  });

  test('a ripple trim shifts what follows and commits as a ripple', () async {
    final h = Harness([clip('a', 0, 30), clip('b', 40, 30)]);
    final trim = h.session.beginTrim(
      h.state.items.value['a']!,
      TrimIntent.rippleStart,
    );
    trim.update(h.px(10));
    final preview = h.session.preview.value!.items;
    expect(preview['a']!.from, 0);
    expect(preview['a']!.duration, 20);
    expect(preview['b']!.from, 30);
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.rippleTrimItem', ['a', 'start', 10]);
  });

  test('a roll moves the cut between two clips', () async {
    final h = Harness([
      clip('a', 0, 30, extra: {'sourceStart': 0, 'sourceDuration': 100}),
      clip('b', 30, 30, extra: {'sourceStart': 20, 'sourceDuration': 100}),
    ]);
    final roll = h.session.beginTrim(
      h.state.items.value['b']!,
      TrimIntent.rollStart,
    );
    roll.update(h.px(-30)); // b can reach back only 20 source frames
    final preview = h.session.preview.value!.items;
    expect(preview['b']!.from, 10);
    expect(preview['a']!.duration, 10);
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.rollingTrimItems', ['a', 'b', -20]);
  });

  test('a rate stretch plays the whole source in the new length', () async {
    final h = Harness([
      clip('a', 0, 90, extra: {'sourceStart': 0, 'sourceEnd': 90}),
    ]);
    final stretch = h.session.beginStretch(
      h.state.items.value['a']!,
      startHandle: false,
    );
    stretch.update(h.px(-45));
    expect(h.session.preview.value!.speeds['a'], closeTo(2, 1e-9));
    await h.session.endGesture();
    expect(h.calls.single.$1, 'timeline.rateStretchItem');
    expect(h.calls.single.$2.sublist(0, 3), ['a', 0, 45]);
  });

  test('a slip moves the source the other way, within it', () async {
    final h = Harness([
      clip(
        'a',
        0,
        30,
        extra: {'sourceStart': 10, 'sourceEnd': 40, 'sourceDuration': 100},
      ),
    ]);
    final slip = h.session.beginSlip(h.state.items.value['a']!);
    slip.update(h.px(25)); // reveals earlier content: only 10 frames exist
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.slipItem', ['a', -10]);
  });

  test(
    'selecting a clip takes its link group; toggling takes it back',
    () async {
      final h = Harness(
        [
          clip('v', 0, 30, extra: {'linkedGroupId': 'g'}),
          clip(
            's',
            0,
            30,
            track: 'a1',
            type: 'audio',
            extra: {'linkedGroupId': 'g'},
          ),
          clip('x', 40, 30),
        ],
        selected: ['x', 'v', 's'],
      );
      await h.session.selectItem(h.state.items.value['v']!, toggle: true);
      expectCall(h.calls.single, 'selection.selectItems', [
        ['x'],
      ]);
    },
  );

  test('Delete removes a selected marker before clips', () async {
    final h = Harness(
      [clip('a', 0, 30)],
      selected: ['a'],
      markers: [
        {'id': 'm', 'frame': 10},
      ],
      selectedMarker: 'm',
    );
    await h.session.deleteSelection();
    expect(h.calls.map((c) => c.$1), [
      'timeline.removeMarker',
      'selection.clearSelection',
    ]);
  });

  test('a locked track’s clips don’t move', () {
    final h = Harness([clip('a', 0, 30)]);
    h.state.apply({
      'rev': 2,
      'slices': {
        'timeline': {
          'set': {
            'tracks': [
              {...track('v1', 'video', 1), 'locked': true},
            ],
          },
        },
      },
    });
    expect(h.session.cohortOf(h.state.items.value['a']!), isEmpty);
  });

  group('the viewport', () {
    test('zooming keeps the time under the pointer in place', () {
      final h = Harness([clip('a', 0, 3000)]);
      h.viewport.scrollTo(500);
      final before = (h.viewport.scrollX.value + 300) / 100;
      h.viewport.zoomTo(2, 300);
      expect((h.viewport.scrollX.value + 300) / 200, closeTo(before, 1e-9));
    });

    test('video tracks sit at the bottom of their pane', () {
      final h = Harness([clip('a', 0, 30)]);
      final video = h.viewport.sections.value.first;
      expect(video.kind, TrackKind.video);
      // 200 tall pane, two 100px tracks: no zone left but the least 24px,
      // so the pane scrolls to show the tracks.
      expect(video.zoneHeight, 24);
      expect(video.scrollY, video.maxScrollY);
      expect(video.rowTop('v1'), 100);
    });
  });
}
