// SPDX-License-Identifier: MIT

import 'package:embeddablecut/src/features/timeline/timeline_hotkeys.dart';
import 'package:embeddablecut/src/features/timeline/timeline_math.dart';
import 'package:embeddablecut/src/models/timeline.dart';
import 'package:flutter_test/flutter_test.dart';

TimelineItem clip(
  String id,
  int from,
  int duration, {
  String track = 'v1',
  String type = 'video',
  Map<String, Object?> extra = const {},
}) => TimelineItem({
  'id': id,
  'trackId': track,
  'type': type,
  'from': from,
  'durationInFrames': duration,
  ...extra,
});

void main() {
  test('the ruler steps through the web’s intervals as zoom changes', () {
    expect(rulerInterval(200), (seconds: 0.5, minorTicks: 3));
    expect(rulerInterval(100), (seconds: 1.0, minorTicks: 4));
    expect(rulerInterval(30), (seconds: 5.0, minorTicks: 2));
    expect(rulerInterval(0.1), (seconds: 1800.0, minorTicks: 2));
  });

  group('snapping', () {
    final items = [
      clip('a', 0, 30),
      clip('b', 60, 30),
      clip('c', 0, 50, track: 'v2'),
    ];
    final transitions = [
      Transition({
        'id': 't',
        'trackId': 'v1',
        'leftClipId': 'a',
        'rightClipId': 'b',
        'durationInFrames': 10,
      }),
    ];

    test('drops a transition’s inner edges for its midpoint', () {
      final edges = itemSnapEdges(items, transitions, {'v1', 'v2'});
      final frames = edges.map((e) => e.frame).toList();
      expect(frames, isNot(contains(30))); // a's end, under the transition
      expect(frames, contains(65)); // b.from + ceil(10 / 2)
      expect(frames, orderedEquals([...frames]..sort()));
    });

    test('ignores hidden tracks and excluded items', () {
      final edges = itemSnapEdges(items, const [], {'v1'}, exclude: {'b'});
      expect(edges.map((e) => e.itemId).toSet(), {'a'});
    });

    test('finds the nearest target strictly inside the threshold', () {
      final edges = itemSnapEdges(items, const [], {'v1', 'v2'});
      expect(nearestSnapTarget(57, edges, 4)?.frame, 60);
      expect(nearestSnapTarget(56, edges, 4), isNull);
      expect(nearestSnapTarget(49, edges, 4, exclude: {'c'}), isNull);
    });

    test('snaps a span by whichever end is nearer', () {
      final edges = itemSnapEdges(items, const [], {'v1'});
      // A 20-frame span starting at 38 ends at 58: its end is 2 from 60.
      final (start, target) = snapSpan(38, 20, edges, 4);
      expect(start, 40);
      expect(target?.frame, 60);
    });

    test('the threshold is wider when zoomed out', () {
      expect(snapThresholdFrames(1, 100, 30), 3);
      expect(snapThresholdFrames(0.25, 25, 30), 20);
    });
  });

  group('trimming', () {
    test('a clip extends no further than its source', () {
      final item = clip(
        'a',
        100,
        60,
        extra: {'sourceStart': 30, 'sourceEnd': 90, 'sourceDuration': 120},
      );
      // Start: 30 source frames before it, so 30 timeline frames at 1x.
      expect(clampTrimAmount(item, true, -50, 30), -30);
      // End: 120 - 30 = 90 frames of source from its start.
      expect(clampTrimAmount(item, false, 100, 30), 30);
      // At 2x a source frame is half a timeline frame.
      final fast = clip(
        'b',
        0,
        30,
        extra: {'sourceStart': 30, 'sourceDuration': 120, 'speed': 2.0},
      );
      expect(clampTrimAmount(fast, true, -50, 30), -15);
    });

    test('never trims to nothing', () {
      final item = clip('a', 0, 10);
      expect(clampTrimAmount(item, true, 25, 30), 9);
      expect(clampTrimAmount(item, false, -25, 30), -9);
    });

    test('stops at the next clip unless a transition joins them', () {
      final a = clip('a', 0, 30);
      final b = clip('b', 40, 30);
      expect(clampToAdjacentItems(a, false, 25, [a, b]), 10);
      expect(clampToAdjacentItems(b, true, -25, [a, b]), -10);
      expect(
        clampToAdjacentItems(a, false, 25, [a, b], overlapAllowed: {'b'}),
        25,
      );
    });
  });

  test('a drop settles into the nearer free space', () {
    final spans = [(from: 30, end: 60), (from: 90, end: 120)];
    expect(nearestAvailableSpace(0, 20, spans), 0);
    expect(nearestAvailableSpace(35, 20, spans), 10);
    expect(nearestAvailableSpace(50, 20, spans), 60);
    expect(nearestAvailableSpace(95, 40, spans), 120);
  });

  test('a rate stretch keeps the whole source after rounding', () {
    final resolved = resolveDurationAndSpeed(90, 45, 30, 30);
    expect(resolved.duration, 45);
    expect(resolved.speed, closeTo(2, 1e-9));
    final limits = stretchDurationLimits(90, 30, 30);
    expect(limits.min, 6); // 90 frames at 16x
    expect(limits.max, (90 / 30 * 30 / 0.1).floor()); // at 0.1x
  });

  test('the video and audio sections share the height at the divider', () {
    final layout = sectionLayout(
      viewportHeight: 403,
      videoHeight: 200,
      audioHeight: 100,
    );
    expect(layout.hasSections, isTrue);
    expect(layout.videoPane, 200);
    expect(layout.audioPane, 200);
    final dragged = sectionLayout(
      viewportHeight: 403,
      videoHeight: 200,
      audioHeight: 100,
      divider: 1000,
    );
    expect(dragged.audioPane, 36); // the least room: 1.5 label rows
  });

  test('a transition’s bridge straddles the cut by its alignment', () {
    final left = clip('a', 0, 60);
    final right = clip('b', 60, 60);
    expect(transitionBridgeFrames(left, right, 20, 0.5), (50, 70));
    expect(transitionBridgeFrames(left, right, 20, 1), (40, 60));
  });

  test('joins pieces of one split with no source gap', () {
    TimelineItem piece(String id, int from, int sourceStart) => clip(
      id,
      from,
      30,
      extra: {
        'originId': 'o',
        'mediaId': 'm',
        'sourceStart': sourceStart,
        'sourceEnd': sourceStart + 30,
      },
    );
    expect(canJoinItems(piece('a', 0, 0), piece('b', 30, 30)), isTrue);
    expect(canJoinItems(piece('a', 0, 0), piece('b', 30, 40)), isFalse);
    expect(canJoinItems(piece('a', 0, 0), piece('b', 31, 30)), isFalse);
  });

  test('hotkeys read and print as the web’s', () {
    expect(normalizeBinding('Shift+Ctrl+Z'), 'mod+shift+z');
    expect(normalizeBinding('cmd+='), 'mod+equal');
    expect(formatHotkey('mod+shift+z'), 'Ctrl + Shift + Z');
    expect(formatHotkey('mod+alt+l', mac: true), 'Cmd + Option + L');
    expect(formatHotkey('bracketleft'), '[');
  });
}
