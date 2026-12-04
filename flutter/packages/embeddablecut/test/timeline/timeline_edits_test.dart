// SPDX-License-Identifier: MIT
//
// The handles beyond moves and trims: transitions, fades, volume, in and
// out, drops. Each previews natively and commits through the engine.

import 'package:embeddablecut/src/features/timeline/timeline_math.dart';
import 'package:embeddablecut/src/models/project.dart';
import 'package:embeddablecut/src/models/timeline.dart';
import 'package:flutter_test/flutter_test.dart';

import 'timeline_session_test.dart' show Harness, clip, expectCall;

const _transition = {
  'id': 't',
  'trackId': 'v1',
  'leftClipId': 'a',
  'rightClipId': 'b',
  'durationInFrames': 10,
};

Map<String, Object?> sourced(String id, int from, {int start = 0}) => clip(
  id,
  from,
  60,
  extra: {'sourceStart': start, 'sourceEnd': start + 60, 'sourceDuration': 300},
);

void main() {
  test('the select tool trims through a transition and removes it', () async {
    final h = Harness(
      [sourced('a', 0), sourced('b', 60, start: 100)],
      transitions: [_transition],
    );
    final trim = h.session.beginTrim(
      h.state.items.value['a']!,
      TrimIntent.trimEnd,
      breakTransition: true,
    );
    trim.update(h.px(-15));
    expect(h.session.preview.value!.hiddenTransitions, {'t'});
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.trimItemBreakingTransition', [
      'a',
      'end',
      -15,
      ['t'],
      {
        'itemIds': ['a'],
      },
    ]);
  });

  test('a transition lengthens only as far as its clips’ handles', () async {
    // a has 240 frames after it, b 100 before it: centered, 2 × 59 at most
    // by the clips' own length less a frame.
    final h = Harness(
      [sourced('a', 0), sourced('b', 60, start: 100)],
      transitions: [_transition],
    );
    final resize = h.session.beginTransitionResize(
      Transition(_transition),
      leftEdge: false,
    );
    resize.update(h.px(30));
    expect(h.session.preview.value!.transitionDurations['t'], 40);
    resize.update(h.px(500));
    expect(h.session.preview.value!.transitionDurations['t'], 59);
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.updateTransition', [
      't',
      {'durationInFrames': 59},
    ]);
  });

  test('a fade handle sets the fade in whole frames, as seconds', () async {
    final h = Harness([clip('a', 0, 90)]);
    final fade = h.session.beginFade(
      h.state.items.value['a']!,
      fadeIn: true,
      startOffset: 0,
    );
    fade.update(h.px(30));
    expect(h.session.preview.value!.fades['a']!.fadeIn, 1.0);
    expect(h.session.preview.value!.readout!.text, 'Fade In 1.00s');
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.updateItem', [
      'a',
      {'fadeIn': 1.0},
    ]);
  });

  test('the volume line moves a fifth as fast as the pointer', () async {
    final h = Harness([clip('s', 0, 90, track: 'a1', type: 'audio')]);
    final volume = h.session.beginVolume(h.state.items.value['s']!, height: 74);
    volume.update(0, dy: -10); // 10 / 50 of 72 dB, fifth: +2.9 dB
    expect(h.session.preview.value!.volumes['s'], 2.9);
    await h.session.endGesture();
    expectCall(h.calls.single, 'timeline.updateItem', [
      's',
      {'volume': 2.9},
    ]);
  });

  test('the in/out range slides whole, without its own undo step', () async {
    final h = Harness([clip('a', 0, 300)]);
    h.state.apply({
      'rev': 2,
      'slices': {
        'timeline': {
          'set': {'inPoint': 10, 'outPoint': 40},
        },
      },
    });
    final range = h.session.beginInOut('range');
    range.update(h.px(20));
    expect(h.session.inOutPreview.value, (inPoint: 30, outPoint: 60));
    await h.session.endGesture();
    expect(h.calls.map((c) => c.$1), [
      'playback.setPreviewFrame',
      'timeline.setInOutPointsWithoutHistory',
      'timeline.markDirty',
      'playback.setPreviewFrame',
    ]);
    expect(h.calls[1].$2, [30, 60]);
    expect(h.session.inOutPreview.value, isNull);
  });

  test('held media shows where it would land, end to end', () {
    final h = Harness([clip('a', 0, 30)]);
    h.session.previewDrop(
      [
        MediaAsset({
          'id': 'm1',
          'fileName': 'one.mp4',
          'mimeType': 'video/mp4',
          'duration': 2,
        }),
        MediaAsset({
          'id': 'm2',
          'fileName': 'two.png',
          'mimeType': 'image/png',
          'duration': 0,
        }),
      ],
      'v1',
      15,
    );
    final ghosts = h.session.dropGhost.value!.items;
    expect(ghosts.map((g) => (g.from, g.duration, g.type)), [
      (15, 60, ItemType.video),
      (75, 90, ItemType.image),
    ]);
    h.session.clearDrop();
    expect(h.session.dropGhost.value, isNull);
  });

  group('the envelope math', () {
    test('a linear fade’s gain is its progress', () {
      expect(fadeCurveGain(true, 0.25, 0, 0.52), closeTo(0.25, 1e-9));
      expect(fadeCurveGain(false, 0.25, 0, 0.52), closeTo(0.75, 1e-9));
      // A positive curve rises faster.
      expect(fadeCurveGain(true, 0.25, 0.5, 0.52), greaterThan(0.25));
    });

    test('the volume line sits at the web’s heights', () {
      expect(volumeLineY(12, 100), 12);
      expect(volumeLineY(0, 100), 50);
      expect(volumeLineY(-60, 100), 88);
      expect(volumeWaveformScale(0), 1);
    });
  });
}
