// SPDX-License-Identifier: MIT

import 'dart:ui' show DisplayFeature, DisplayFeatureState, DisplayFeatureType;

import 'package:embeddablecut/src/layout/window.dart';
import 'package:embeddablecut/src/theme/ec_theme.dart';
import 'package:embeddablecut/src/theme/lucide.g.dart';
import 'package:embeddablecut/src/widgets/ec_button.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('folds', () {
    const hinge = Rect.fromLTWH(420, 0, 20, 900);

    test('a vertical hinge through the middle splits the panes on it', () {
      final split = splitAroundFold(
        totalWidth: 860,
        fold: const Fold(hinge, halfOpen: true),
        primaryFraction: 0.3,
        gap: 0,
      );
      expect(split.primary, 420);
      expect(split.gap, 20);
    });

    test('a fold near the edge, or across, leaves the fraction', () {
      for (final fold in const [
        Fold(Rect.fromLTWH(100, 0, 0, 900), halfOpen: true),
        Fold(Rect.fromLTWH(0, 450, 860, 0), halfOpen: true),
      ]) {
        final split = splitAroundFold(
          totalWidth: 860,
          fold: fold,
          primaryFraction: 0.5,
          gap: 8,
        );
        expect(split.primary, 430);
        expect(split.gap, 8);
      }
    });

    test('posture from the hinge and how far it is bent', () {
      expect(const Fold(hinge, halfOpen: false).posture, FoldPosture.flat);
      expect(const Fold(hinge, halfOpen: true).posture, FoldPosture.book);
      expect(
        const Fold(Rect.fromLTWH(0, 440, 900, 0), halfOpen: true).posture,
        FoldPosture.tabletop,
      );
    });

    testWidgets('content beside a rail sees the fold in its own coordinates', (
      tester,
    ) async {
      Fold? seen;
      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(
            displayFeatures: [
              DisplayFeature(
                bounds: hinge,
                type: DisplayFeatureType.hinge,
                state: DisplayFeatureState.postureHalfOpened,
              ),
            ],
          ),
          child: FoldsInContent(
            origin: const Offset(80, 0),
            child: Builder(
              builder: (context) {
                seen = context.fold;
                return const SizedBox();
              },
            ),
          ),
        ),
      );
      expect(seen?.bounds, hinge.shift(const Offset(-80, 0)));
      expect(seen?.posture, FoldPosture.book);
    });
  });

  group('touch targets', () {
    Future<int> tapBeside(WidgetTester tester, EcDensity density) async {
      var taps = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: buildEditorTheme(EcTheme.dark.copyWith(density: density)),
          home: Center(
            child: EcIconButton(
              icon: LucideIcons.x,
              label: 'Close',
              dimension: 20,
              showTooltip: false,
              onPressed: () => taps++,
            ),
          ),
        ),
      );
      final box = tester.getRect(find.byType(EcIconButton));
      expect(box.size, const Size.square(20));
      // Outside what it draws, inside 44 square around its center.
      await tester.tapAt(box.center + const Offset(0, 20));
      await tester.pumpAndSettle();
      return taps;
    }

    testWidgets('reach 44px past a small control on touch', (tester) async {
      expect(await tapBeside(tester, EcDensity.touch), 1);
    });

    testWidgets('stay as drawn for a pointer', (tester) async {
      expect(await tapBeside(tester, EcDensity.pointer), 0);
    });
  });
}
