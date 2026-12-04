// SPDX-License-Identifier: MIT
//
// The whole panel lays out on a desktop and a phone, and a mouse drag
// previews a move without the engine.

import 'package:embeddablecut/src/controller.dart';
import 'package:embeddablecut/src/editor_scope.dart';
import 'package:embeddablecut/src/features/timeline/timeline_panel.dart';
import 'package:embeddablecut/src/features/timeline/timeline_surface.dart';
import 'package:embeddablecut/src/models/project.dart';
import 'package:embeddablecut/src/theme/ec_theme.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> clip(String id, String track, int from, String type) => {
  'id': id,
  'trackId': track,
  'type': type,
  'from': from,
  'durationInFrames': 60,
  'label': '$id.mp4',
  'mediaId': 'm',
};

Future<EditorController> pumpPanel(
  WidgetTester tester, {
  required Size size,
  TargetPlatform platform = TargetPlatform.macOS,
  Widget? above,
}) async {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  // No web view here: the engine fails to start, and calls wait in vain.
  final controller = EditorController();
  controller.ready.ignore();
  registerTimeline(controller.services);
  controller.state.apply({
    'rev': 1,
    'slices': {
      'items': {
        'upsert': {
          'a': clip('a', 'v1', 0, 'video'),
          'b': clip('b', 'v1', 90, 'video'),
          's': clip('s', 'a1', 0, 'audio'),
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
            },
          ],
          'fps': 30,
          'snapEnabled': true,
          'maxItemEndFrame': 150,
        },
      },
      'selection': {
        'set': {
          'selectedItemIds': ['b'],
        },
      },
    },
  });
  await tester.pumpWidget(
    MaterialApp(
      theme: buildEditorTheme(EcTheme.dark, platform: platform),
      home: EditorScope(
        controller: controller,
        child: Scaffold(
          body: Column(
            children: [
              ?above,
              const Expanded(child: TimelinePanel()),
            ],
          ),
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump();
  return controller;
}

void main() {
  testWidgets('lays out on a desktop and drags a clip with a mouse', (
    tester,
  ) async {
    final controller = await pumpPanel(tester, size: const Size(1400, 500));
    expect(tester.takeException(), isNull);
    final timeline = controller.services<TimelineServices>();
    expect(timeline.viewport.width.value, greaterThan(0));

    // Clip a starts at the tracks' left edge, below the ruler, in V1.
    final surface = tester.getTopLeft(find.byType(TimelineSurface));
    final sections = timeline.viewport.sections.value;
    final v1Top = sections.first.top + sections.first.rowTop('v1')!;
    final start = surface + Offset(30, 34 + v1Top + 50);
    final gesture = await tester.startGesture(
      start,
      kind: PointerDeviceKind.mouse,
    );
    await gesture.moveBy(const Offset(20, 0));
    await gesture.moveBy(const Offset(20, 0));
    await tester.pump();
    final preview = timeline.session.preview.value;
    expect(preview?.items['a']?.from, 12); // 40px at 100 px/s, 30 fps
    await gesture.up();
    await tester.pump();
    expect(timeline.session.preview.value, isNull);
    expect(tester.takeException(), isNull);
    controller.dispose();
  });

  testWidgets('lays out on a phone, narrow headers and folded tools', (
    tester,
  ) async {
    final controller = await pumpPanel(
      tester,
      size: const Size(390, 420),
      platform: TargetPlatform.android,
    );
    expect(tester.takeException(), isNull);
    final timeline = controller.services<TimelineServices>();
    final surface = tester.getTopLeft(find.byType(TimelineSurface));
    final sections = timeline.viewport.sections.value;
    final v1 =
        surface +
        Offset(30, 34 + sections.first.top + sections.first.rowTop('v1')! + 50);

    // A pan scrolls rather than moving the clip.
    timeline.viewport.zoomTo(2, 0);
    final pan = await tester.startGesture(v1);
    await pan.moveBy(const Offset(-30, 0));
    await pan.moveBy(const Offset(-30, 0));
    await pan.up();
    await tester.pump();
    expect(timeline.session.preview.value, isNull);
    expect(timeline.viewport.scrollX.value, greaterThan(0));
    timeline.viewport.scrollTo(0);
    await tester.pumpAndSettle();

    // A short hold picks the clip up; then it follows the finger.
    final hold = await tester.startGesture(v1);
    await tester.pump(const Duration(milliseconds: 300));
    await hold.moveBy(const Offset(20, 0));
    await hold.moveBy(const Offset(20, 0));
    await tester.pump();
    expect(timeline.session.preview.value?.items['a']?.from, 6);
    await hold.up();
    await tester.pump();

    // Two fingers zoom.
    timeline.viewport.zoomTo(0.5, 0);
    final level = timeline.viewport.zoomLevel.value;
    final a = await tester.startGesture(v1, pointer: 7);
    final b = await tester.startGesture(v1 + const Offset(60, 0), pointer: 8);
    await b.moveBy(const Offset(60, 0));
    await tester.pump();
    expect(timeline.viewport.zoomLevel.value, closeTo(level * 2, 1e-6));
    await a.up();
    await b.up();
    await tester.pump(const Duration(seconds: 1));
    expect(tester.takeException(), isNull);
    controller.dispose();
  });

  for (final height in [560.0, 300.0]) {
    testWidgets('track headers line up with their rows, ${height}px tall', (
      tester,
    ) async {
      final controller = await pumpPanel(
        tester,
        size: Size(840, height),
        platform: TargetPlatform.android,
      );
      final timeline = controller.services<TimelineServices>();
      final surface = tester.getTopLeft(find.byType(TimelineSurface));
      for (final section in timeline.viewport.sections.value) {
        for (final row in section.rows) {
          final rowTop =
              surface.dy + 34 + section.top + section.rowTop(row.track.id)!;
          final name = find.text(row.track.name);
          final header = tester.getRect(
            find
                .ancestor(of: name, matching: find.byType(AnimatedContainer))
                .first,
          );
          expect(header.top, closeTo(rowTop, 0.5), reason: row.track.name);
          expect(header.height, row.track.height, reason: row.track.name);
          // A section too short for its tracks still shows each one's top:
          // the header's toggles and the clip's label row.
          expect(
            rowTop,
            greaterThanOrEqualTo(surface.dy + 34 + section.top - 0.5),
            reason: row.track.name,
          );
        }
      }
      controller.dispose();
    });
  }

  testWidgets('a mouse drags fades, track heights and library media', (
    tester,
  ) async {
    final asset = MediaAsset({
      'id': 'm',
      'fileName': 'clip.mp4',
      'mimeType': 'video/mp4',
      'duration': 2,
    });
    final controller = await pumpPanel(
      tester,
      size: const Size(1400, 560),
      above: SizedBox(
        height: 40,
        child: TimelineMediaDraggable(
          media: [asset],
          feedback: const SizedBox(width: 20, height: 20),
          child: const ColoredBox(
            color: Color(0xFF000000),
            child: SizedBox(width: 80, height: 40, key: Key('media')),
          ),
        ),
      ),
    );
    final timeline = controller.services<TimelineServices>();
    final surface = tester.getTopLeft(find.byType(TimelineSurface));
    final sections = timeline.viewport.sections.value;
    final v1Top =
        surface.dy + 34 + sections.first.top + sections.first.rowTop('v1')!;

    // Clip a's fade-in handle sits at its left, on the label row's edge.
    final fade = await tester.startGesture(
      Offset(surface.dx + 2, v1Top + 2 + 27),
      kind: PointerDeviceKind.mouse,
    );
    await fade.moveBy(const Offset(25, 0));
    await tester.pump();
    expect(
      timeline.session.preview.value?.fades['a']?.fadeIn,
      closeTo(0.25, 0.04),
    );
    await fade.up();
    await tester.pump();

    // V1's header grows from its top edge.
    final header = tester.getRect(
      find
          .ancestor(
            of: find.text('V1'),
            matching: find.byType(AnimatedContainer),
          )
          .first,
    );
    final resize = await tester.startGesture(
      Offset(header.center.dx, header.top + 2),
      kind: PointerDeviceKind.mouse,
    );
    await resize.moveBy(const Offset(0, -10));
    await resize.moveBy(const Offset(0, -10));
    await tester.pump();
    expect(timeline.viewport.heightOverrides.value['v1'], greaterThan(100));
    await resize.up();
    await tester.pump();

    // Library media held over V1 shows where it would land.
    final media = tester.getCenter(find.byKey(const Key('media')));
    final drop = await tester.startGesture(
      media,
      kind: PointerDeviceKind.mouse,
    );
    await drop.moveTo(Offset(surface.dx + 400, v1Top + 50));
    await tester.pump();
    await drop.moveTo(Offset(surface.dx + 420, v1Top + 50));
    await tester.pump();
    final ghost = timeline.session.dropGhost.value?.items.single;
    expect(ghost?.trackId, 'v1');
    expect(ghost?.duration, 60);
    await drop.up();
    await tester.pump();
    expect(timeline.session.dropGhost.value, isNull);
    await tester.pump(const Duration(seconds: 1));
    controller.dispose();
  });
}
