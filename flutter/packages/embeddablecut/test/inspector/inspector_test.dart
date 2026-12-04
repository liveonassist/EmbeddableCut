// SPDX-License-Identifier: MIT
//
// The inspector over a fake engine: drags reach the page at most once a
// frame and commit once; the panel follows the selection; keyframe diamonds
// read the mirror; the header names linked clips as one.

import 'package:embeddablecut/src/controller.dart';
import 'package:embeddablecut/src/editor_scope.dart';
import 'package:embeddablecut/src/features/inspector/inspector_panel.dart';
import 'package:embeddablecut/src/features/inspector/inspector_service.dart';
import 'package:embeddablecut/src/features/inspector/widgets/keyframe_toggle.dart';
import 'package:embeddablecut/src/features/inspector/widgets/slider_input.dart';
import 'package:embeddablecut/src/models/timeline.dart';
import 'package:embeddablecut/src/theme/ec_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

void main() {
  group('live edits', () {
    test('send one preview per edit per frame, and the last value', () async {
      final backend = FakeBackend();
      final frames = <VoidCallback>[];
      final edits = LiveEdits(backend, scheduleFrame: frames.add);
      for (var value = 1; value <= 5; value++) {
        edits.live('transform.set', {
          'itemIds': ['a'],
          'key': 'rotation',
          'value': value,
        });
      }
      edits.live('transform.set', {
        'itemIds': ['a'],
        'key': 'x',
        'value': 9,
      });
      expect(frames, hasLength(1));
      frames.single();
      await Future<void>.delayed(Duration.zero);
      final previews = backend.sent('inspector.live', 'transform.set').toList();
      expect(previews.map((p) => (p['args']! as Map)['value']), [5, 9]);
    });

    test('a commit replaces the preview still waiting for its frame', () async {
      final backend = FakeBackend();
      final frames = <VoidCallback>[];
      final edits = LiveEdits(backend, scheduleFrame: frames.add);
      final args = {
        'itemIds': ['a'],
        'key': 'rotation',
      };
      edits.live('transform.set', {...args, 'value': 3});
      await edits.commit('transform.set', {...args, 'value': 4});
      frames.single();
      await Future<void>.delayed(Duration.zero);
      expect(backend.sent('inspector.live', 'transform.set'), isEmpty);
      expect(backend.sent('inspector.commit', 'transform.set').single['args'], {
        ...args,
        'value': 4,
      });
    });
  });

  test('previews of one control share a key; of two controls, not', () {
    String text(Object value) => LiveEdits.keyOf('text', {
      'itemIds': ['t'],
      'handler': 'handleFontSizeLiveChange',
      'args': [value],
    });
    String field(String key) => LiveEdits.keyOf('item.set', {
      'itemIds': ['v'],
      'updates': {key: 1},
    });
    expect(text(10), text(20));
    expect(field('fadeIn'), isNot(field('fadeOut')));
  });

  group('keyframe diamond', () {
    final items = {
      'a': item('a', from: 100, duration: 60),
      'b': item('b', from: 100, duration: 60),
    };
    ItemKeyframes lane(String id, List<int> frames) => ItemKeyframes({
      'itemId': id,
      'properties': [
        {
          'property': 'opacity',
          'keyframes': [
            for (final frame in frames)
              {'id': '$id$frame', 'frame': frame, 'value': 1},
          ],
        },
      ],
    });

    test('is filled only when every item has a keyframe at the playhead', () {
      KeyframeToggleState at(int frame) => KeyframeToggleState.of(
        itemIds: const ['a', 'b'],
        items: items,
        keyframes: {
          'a': lane('a', [0, 10]),
          'b': lane('b', [10]),
        },
        blockedRanges: null,
        property: 'opacity',
        frame: frame,
      );
      expect(at(110).hasKeyframe, isTrue);
      expect(at(100).hasKeyframe, isFalse);
      expect(at(100).hasAnyKeyframes, isTrue);
      expect(at(100).relativeFrame, 0);
      expect(at(99).outsideBounds, isTrue);
      expect(at(160).outsideBounds, isTrue);
    });

    test('is blocked where a transition owns the frame', () {
      final state = KeyframeToggleState.of(
        itemIds: const ['a'],
        items: items,
        keyframes: const {},
        blockedRanges: {
          'a': [
            {'start': 50, 'end': 60, 'message': 'In a transition'},
          ],
        },
        property: 'x',
        frame: 155,
      );
      expect(state.blockedMessage, 'In a transition');
      expect(state.hasAnyKeyframes, isFalse);
    });
  });

  test('the header names a video and its linked audio as one clip', () {
    String count(int n) => '$n clips selected';
    final linked = headerOf([
      item('v', label: 'Beach.mp4', linkedGroupId: 'g'),
      item('s', type: 'audio', label: 'Beach audio', linkedGroupId: 'g'),
    ], count);
    expect(linked, ('Beach.mp4', 'Beach.mp4, Beach audio'));
    final two = headerOf([
      item('v', label: 'One'),
      item('w', label: 'Two'),
    ], count);
    expect(two, ('2 clips selected', 'One, Two'));
  });

  group('the panel', () {
    late EditorController controller;
    late FakeBackend backend;

    Future<void> pump(
      WidgetTester tester, {
      Size size = const Size(1400, 900),
    }) async {
      tester.view
        ..physicalSize = size
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      controller = EditorController();
      controller.ready.ignore();
      backend = FakeBackend();
      controller.services.registerSingleton(
        InspectorService(backend, controller.state),
        dispose: (inspector) => inspector.dispose(),
      );
      addTearDown(controller.dispose);
      await tester.pumpWidget(
        MaterialApp(
          theme: buildEditorTheme(EcTheme.dark, platform: TargetPlatform.macOS),
          home: EditorScope(
            controller: controller,
            child: const Scaffold(
              body: Align(
                alignment: Alignment.topRight,
                child: SizedBox(width: 320, child: InspectorPanel()),
              ),
            ),
          ),
        ),
      );
    }

    void select(List<String> ids) => controller.state.apply({
      'rev': controller.state.rev + 1,
      'slices': {
        'selection': {
          'set': {'selectedItemIds': ids},
        },
      },
    });

    testWidgets('shows the canvas with nothing selected', (tester) async {
      await pump(tester);
      backend.emit('inspector', {
        'canvas': {
          'isLayerComposition': false,
          'width': 1080,
          'height': 1920,
          'backgroundColor': '#000000',
          'framing': 'fit',
          'fps': 30,
          'fpsLabel': '30 fps',
          'fpsOptions': [
            {'value': 30, 'label': '30 fps'},
          ],
          'timelineDuration': 90,
        },
        'markers': {'markers': const []},
      });
      await tester.pump();
      expect(find.text('CANVAS'), findsOneWidget);
      expect(find.text('9:16'), findsOneWidget);
      expect(find.text('1080p'), findsOneWidget);
      expect(find.text('90 fr'), findsOneWidget);

      await tester.tap(find.text('16:9'));
      await tester.pump();
      expect(backend.sent('inspector.commit', 'canvas.size').single['args'], {
        'width': 1920,
        'height': 1080,
      });
    });

    testWidgets('gives a video clip its tabs, and a drag commits once', (
      tester,
    ) async {
      await pump(tester);
      controller.state.apply({
        'rev': 1,
        'slices': {
          'items': {
            'upsert': {'v': item('v', label: 'Beach.mp4').json},
          },
        },
      });
      select(['v']);
      backend.emit('inspector', {
        'transform': {
          'itemIds': ['v'],
          'mediaItemIds': ['v'],
          'paintableItemIds': ['v'],
          'x': 0,
          'y': 0,
          'width': 1920,
          'height': 1080,
          'rotation': 0,
          'anchorX': 960,
          'anchorY': 540,
          'aspectLocked': true,
          'opacity': 100,
          'opacityRaw': 1,
          'cornerRadius': 0,
          'blendMode': 'normal',
        },
      });
      await tester.pump();
      for (final tab in ['Video', 'Audio', 'Effects', 'Animation']) {
        expect(find.text(tab), findsOneWidget);
      }
      expect(find.text('TRANSFORM'), findsOneWidget);
      expect(find.text('Beach.mp4'), findsOneWidget);

      final rotation = find.byType(SliderInput).first;
      final gesture = await tester.startGesture(tester.getCenter(rotation));
      for (var step = 0; step < 6; step++) {
        await gesture.moveBy(const Offset(8, 0));
      }
      await tester.pump();
      await gesture.up();
      // Past the double-click window, which opens the field instead.
      await tester.pump(const Duration(milliseconds: 500));
      final commits = backend.sent('inspector.commit', 'transform.set');
      expect(commits, hasLength(1));
      expect((commits.single['args']! as Map)['key'], 'rotation');
      expect(
        backend.sent('inspector.live', 'transform.set').length,
        lessThanOrEqualTo(2),
      );
    });

    testWidgets('lays out in a phone’s dock', (tester) async {
      await pump(tester, size: const Size(390, 844));
      expect(find.text('PROPERTIES'), findsNothing);
      expect(tester.takeException(), isNull);
    });
  });
}
