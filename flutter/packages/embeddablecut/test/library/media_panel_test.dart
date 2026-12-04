// SPDX-License-Identifier: MIT
//
// The media tab lays out on a desktop and a phone from the mirrored media,
// searches, collapses a section and switches to the list, without an engine.

import 'package:embeddablecut/src/controller.dart';
import 'package:embeddablecut/src/editor_scope.dart';
import 'package:embeddablecut/src/features/library/library_panel.dart';
import 'package:embeddablecut/src/features/library/library_service.dart';
import 'package:embeddablecut/src/features/library/media_card.dart';
import 'package:embeddablecut/src/theme/ec_theme.dart';
import 'package:embeddablecut/src/widgets/ec_toast.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> asset(String id, String name, String mime, int created) =>
    {
      'id': id,
      'fileName': name,
      'mimeType': mime,
      'duration': 75.0,
      'createdAt': created,
      'fileSize': 1000,
    };

Future<EditorController> pumpLibrary(
  WidgetTester tester, {
  required Size size,
  required TargetPlatform platform,
  LibraryTab tab = LibraryTab.media,
}) async {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  // No web view here: the engine fails to start, and calls wait in vain.
  final controller = EditorController();
  controller.ready.ignore();
  controller.services.registerSingleton(EcToaster());
  registerLibrary(controller.services);
  controller.state.apply({
    'rev': 1,
    'slices': {
      'media': {
        'upsert': {
          'v': asset('v', 'Beach.mp4', 'video/mp4', 2),
          'a': asset('a', 'Theme.mp3', 'audio/mpeg', 1),
          'i': asset('i', 'Logo.png', 'image/png', 3),
        },
      },
      'project': {
        'set': {
          'project': {'id': 'p', 'name': 'Trip'},
        },
      },
    },
  });
  await tester.pumpWidget(
    MaterialApp(
      theme: buildEditorTheme(EcTheme.dark, platform: platform),
      home: EditorScope(
        controller: controller,
        child: Scaffold(body: LibraryPanel(tab: tab)),
      ),
    ),
  );
  await tester.pump();
  return controller;
}

void main() {
  testWidgets('lists media by section, searches and switches to the list', (
    tester,
  ) async {
    final controller = await pumpLibrary(
      tester,
      size: const Size(320, 800),
      platform: TargetPlatform.macOS,
    );
    expect(tester.takeException(), isNull);
    expect(find.byType(MediaCard), findsNWidgets(3));
    expect(find.text('Beach.mp4'), findsOneWidget);
    expect(find.text('1:15'), findsNWidgets(2), reason: 'timed media only');

    final library = controller.services<LibraryService>();
    library.query.value = 'logo';
    await tester.pump();
    expect(find.byType(MediaCard), findsOneWidget);

    library
      ..query.value = ''
      ..view.value = MediaView.list;
    await tester.pump();
    expect(find.byType(MediaCard), findsNWidgets(3));
    expect(tester.takeException(), isNull);
    controller.dispose();
  });

  testWidgets(
    'a click selects, and Shift-click extends in the library\'s order',
    (tester) async {
      final controller = await pumpLibrary(
        tester,
        size: const Size(480, 800),
        platform: TargetPlatform.macOS,
      );
      final library = controller.services<LibraryService>();
      await tester.tap(find.text('Logo.png'));
      await tester.pump(const Duration(milliseconds: 400));
      expect(library.selection.value, ['i']);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shift);
      await tester.tap(find.text('Theme.mp3'));
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shift);
      await tester.pump(const Duration(milliseconds: 400));
      expect(library.selection.value, ['i', 'v', 'a']);
      expect(tester.takeException(), isNull);
      controller.dispose();
    },
  );

  testWidgets('lays out on a phone, and the catalogs too', (tester) async {
    for (final tab in [LibraryTab.media, LibraryTab.shapes]) {
      final controller = await pumpLibrary(
        tester,
        size: const Size(390, 500),
        platform: TargetPlatform.android,
        tab: tab,
      );
      expect(tester.takeException(), isNull, reason: '$tab');
      controller.dispose();
    }
  });
}
