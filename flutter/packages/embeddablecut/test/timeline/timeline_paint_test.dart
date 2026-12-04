// SPDX-License-Identifier: MIT
//
// The painters draw every kind of clip, mid-gesture, without throwing, and
// only the playhead repaints when the frame changes.

import 'dart:typed_data';

import 'package:embeddablecut/src/engine/engine_state.dart';
import 'package:embeddablecut/src/features/timeline/signal_repaint.dart';
import 'package:embeddablecut/src/features/timeline/timeline_math.dart';
import 'package:embeddablecut/src/features/timeline/timeline_media.dart';
import 'package:embeddablecut/src/features/timeline/timeline_painters.dart';
import 'package:embeddablecut/src/features/timeline/timeline_session.dart';
import 'package:embeddablecut/src/features/timeline/timeline_viewport.dart';
import 'package:embeddablecut/src/host/customization.dart';
import 'package:embeddablecut/src/theme/tokens.g.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:signals/signals.dart';

class _NoReads implements MediaReads {
  @override
  Future<int> followFilmstrip(String mediaId) async => 1;
  @override
  Future<void> unfollowFilmstrip(int id) async {}
  @override
  void Function() onFilmstrip(void Function(Map<String, Object?>) on) => () {};
  @override
  Future<Waveform?> waveform(String mediaId, int level) async => Waveform(
    peaks: Float32List.fromList(List.generate(2000, (i) => (i % 50) / 50)),
    channels: 1,
    sampleRate: 500,
    maxPeak: 1,
    duration: 4,
  );
  @override
  Future<Uint8List> take(String ref) async => Uint8List(0);
}

class _CountingPainter extends CustomPainter {
  _CountingPainter(this.inner, this.onPaint) : super(repaint: inner);

  final CustomPainter inner;
  final VoidCallback onPaint;

  @override
  void paint(Canvas canvas, Size size) {
    onPaint();
    inner.paint(canvas, size);
  }

  @override
  bool shouldRepaint(_CountingPainter old) => false;
}

void main() {
  testWidgets('every kind of clip paints, mid-trim', (tester) async {
    final state = EngineState()
      ..apply({
        'rev': 1,
        'slices': {
          'items': {
            'upsert': {
              for (final (i, type) in [
                'video',
                'text',
                'shape',
                'image',
                'adjustment',
                'composition',
              ].indexed)
                't$i': {
                  'id': 't$i',
                  'trackId': 'v1',
                  'type': type,
                  'from': i * 40,
                  'durationInFrames': 40,
                  'label': type,
                  'mediaId': 'm',
                  'speed': i == 0 ? 2 : 1,
                  'linkedGroupId': i == 0 ? 'g' : null,
                },
              'a': {
                'id': 'a',
                'trackId': 'a1',
                'type': 'audio',
                'from': 0,
                'durationInFrames': 80,
                'mediaId': 'm',
                'linkedGroupId': 'g',
              },
            },
          },
          'keyframes': {
            'upsert': {
              't1': {
                'itemId': 't1',
                'properties': [
                  {
                    'property': 'x',
                    'keyframes': [
                      {'frame': 3},
                    ],
                  },
                ],
              },
            },
          },
          'timeline': {
            'set': {
              'tracks': [
                {
                  'id': 'v1',
                  'name': 'V1',
                  'kind': 'video',
                  'height': 100,
                  'order': 0,
                },
                {
                  'id': 'a1',
                  'name': 'A1',
                  'kind': 'audio',
                  'height': 100,
                  'order': 1,
                  'locked': true,
                },
              ],
              'transitions': [
                {
                  'id': 'x',
                  'trackId': 'v1',
                  'leftClipId': 't0',
                  'rightClipId': 't1',
                  'durationInFrames': 10,
                },
              ],
              'markers': [
                {'id': 'm1', 'frame': 20, 'color': 'oklch(0.65 0.2 250)'},
              ],
              'inPoint': 10,
              'outPoint': 100,
              'fps': 30,
              'maxItemEndFrame': 240,
            },
          },
          'selection': {
            'set': {
              'selectedItemIds': ['t0', 't2'],
              'selectedTransitionId': 'x',
            },
          },
          'playback': {
            'set': {'currentFrame': 12, 'previewFrame': 30},
          },
        },
      });
    final viewport = TimelineViewport(state)
      ..width.value = 800
      ..height.value = 203;
    final session = TimelineSession(
      engine: state,
      viewport: viewport,
      invoke: (action, [args = const []]) async => null,
      features: signal(const EditorFeatures()),
    );
    final media = TimelineMedia(_NoReads())
      ..attach(viewport, filmstrips: () => true, waveforms: () => true);
    final ctx = TimelinePaintContext(
      engine: state,
      viewport: viewport,
      session: session,
      media: media,
      colors: EcColors.dark,
      touch: false,
    );
    session
      ..beginTrim(state.items.value['t2']!, TrimIntent.rippleEnd)
      ..gesture!.update(20)
      ..snapFrame.value = 80
      ..setHover(const TimelineHover('t3', TrimIntent.trimStart));

    var playheadPaints = 0;
    var sectionPaints = 0;
    final playhead = SignalRepaint(() {
      state.currentFrame.value;
    });
    final section = SignalRepaint(() {
      viewport.scrollX.value;
      session.trackRevision('v1').value;
    });
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: SizedBox(
          width: 800,
          height: 237,
          child: Stack(
            children: [
              RepaintBoundary(
                child: CustomPaint(
                  size: const Size(800, 34),
                  painter: RulerPainter(ctx, repaint: const _Never()),
                ),
              ),
              RepaintBoundary(
                child: CustomPaint(
                  size: const Size(800, 100),
                  painter: _CountingPainter(
                    SectionPainter(ctx, TrackKind.video, repaint: section),
                    () => sectionPaints++,
                  ),
                ),
              ),
              RepaintBoundary(
                child: CustomPaint(
                  size: const Size(800, 100),
                  painter: SectionPainter(
                    ctx,
                    TrackKind.audio,
                    repaint: section,
                  ),
                ),
              ),
              RepaintBoundary(
                child: CustomPaint(
                  size: const Size(800, 237),
                  painter: OverlayPainter(ctx, repaint: const _Never()),
                ),
              ),
              RepaintBoundary(
                child: CustomPaint(
                  size: const Size(800, 237),
                  painter: _CountingPainter(
                    PlayheadPainter(ctx, repaint: playhead),
                    () => playheadPaints++,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    // Let the waveform arrive and the media revision settle.
    await tester.pump(const Duration(milliseconds: 50));
    expect(tester.takeException(), isNull);

    final sectionsBefore = sectionPaints;
    final playheadBefore = playheadPaints;
    state.currentFrame.value = 13;
    await tester.pump();
    expect(playheadPaints, playheadBefore + 1);
    expect(sectionPaints, sectionsBefore);

    await session.endGesture();
    media.dispose();
  });
}

class _Never implements Listenable {
  const _Never();
  @override
  void addListener(VoidCallback listener) {}
  @override
  void removeListener(VoidCallback listener) {}
}
