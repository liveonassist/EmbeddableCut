// SPDX-License-Identifier: MIT

import 'dart:ui' show Brightness, Color;

import 'package:embeddablecut/src/theme/css_color.dart';
import 'package:embeddablecut/src/theme/ec_theme.dart';
import 'package:embeddablecut/src/theme/tokens.g.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('CSS colors land on the bytes Chrome paints', () {
    // Opaque colors read back from Chrome's 2D canvas; translucent ones from
    // its computed style, as the canvas's premultiplied alpha rounds them.
    const chrome = {
      'oklch(0.68 0.19 45)': 0xFFF3680F,
      'oklch(62% 0.19 45)': 0xFFDD5400,
      'oklch(0.5 0 0)': 0xFF636363,
      'oklch(0.65 0.18 142)': 0xFF40A937,
      'oklch(0.61 0.22 29)': 0xFFEA3227,
      'oklch(0.62 0.17 250)': 0xFF1289E7,
      // Out of sRGB: clipped per channel, after Chrome's D50 route.
      'oklch(0.9 0.3 140)': 0xFF4BFF00,
      'oklch(0.7 0.25 330)': 0xFFEE51E6,
      'hsl(358, 76%, 10%)': 0xFF2D0607,
      'hsl(210deg 40% 50% / 0.25)': 0x404D80B3,
      'rgb(12 200 99 / 40%)': 0x660CC863,
    };
    for (final MapEntry(key: css, value: argb) in chrome.entries) {
      test(css, () => expect(parseCssColor(css), Color(argb)));
    }

    test('color-mix in oklab, as the timeline join derives it', () {
      // color-mix(in oklab, var(--primary) 80%, white) as Chrome paints it:
      // exact from the generator, which mixes the unrounded oklch, and within
      // a step of 8 bits at runtime, which mixes the 8-bit primary.
      const chrome = Color(0xFFF98954);
      expect(EcColors.dark.timelineJoin, chrome);
      final mixed = cssColorMix(
        EcColors.dark.primary,
        const Color(0xFFFFFFFF),
        0.8,
      );
      for (final (a, b) in [
        (mixed.r, chrome.r),
        (mixed.g, chrome.g),
        (mixed.b, chrome.b),
      ]) {
        expect((a - b).abs() * 255, lessThanOrEqualTo(1.001));
      }
    });
  });

  test('CSS color syntaxes a host might pass', () {
    expect(parseCssColor('#f80'), const Color(0xFFFF8800));
    expect(parseCssColor('#ff880080'), const Color(0x80FF8800));
    expect(parseCssColor('rgba(255, 136, 0, 0.5)'), const Color(0x80FF8800));
    expect(parseCssColor('hsl(0 100% 50%)'), const Color(0xFFFF0000));
    expect(parseCssColor('  Orange '), const Color(0xFFFFA500));
    expect(tryParseCssColor('lab(50% 40 60)'), isNull);
    expect(() => parseCssColor('not a color'), throwsFormatException);
  });

  group('token overrides, by the web’s THEME_TOKENS names', () {
    test('every color token can be set and read back', () {
      for (final token in ecThemeTokens.where((t) => t != 'radius')) {
        const marker = Color(0xFF123456);
        final theme = EcTheme.resolve(tokens: {token: marker});
        expect(theme.colors[token], marker, reason: token);
      }
    });

    test('values arrive as setTheme gives them', () {
      final theme = EcTheme.resolve(
        mode: EcThemeMode.light,
        tokens: {
          'primary': 'oklch(0.7 0.15 250)',
          'radius': '0.75rem',
          'not-a-token': 'red',
          'border': '',
        },
      );
      expect(theme.brightness, Brightness.light);
      expect(theme.colors.primary, parseCssColor('oklch(0.7 0.15 250)'));
      expect(theme.colors.border, EcColors.light.border);
      expect(theme.radii.md, 10);
      // Derived from primary, so it follows the override.
      expect(
        theme.colors.timelineJoin,
        cssColorMix(theme.colors.primary, const Color(0xFFFFFFFF), 0.8),
      );
    });

    test('system follows the platform', () {
      final light = EcTheme.resolve(
        mode: EcThemeMode.system,
        platformBrightness: Brightness.light,
      );
      expect(light.colors, EcColors.light);
    });

    test('setTheme keeps what each shape of argument leaves out', () {
      final controller = EcThemeController();
      controller.setTheme({'primary': '#00ff00'});
      controller.setTheme('light');
      expect(controller.mode.value, EcThemeMode.light);
      expect(controller.tokens.value, {'primary': '#00ff00'});
      controller.setTheme({'tokens': <String, Object?>{}});
      expect(controller.mode.value, EcThemeMode.dark);
      expect(controller.tokens.value, isEmpty);
    });
  });
}
