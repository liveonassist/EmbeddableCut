// SPDX-License-Identifier: MIT
//
// Type: IBM Plex Sans and Mono, bundled, at the web's sizes and line heights.

import 'package:flutter/widgets.dart';

import 'tokens.g.dart';

abstract final class EcFonts {
  static const package = 'embeddablecut';
  static const sans = 'IBM Plex Sans';
  static const mono = 'IBM Plex Mono';

  /// [sans] as `ThemeData.fontFamily` needs it, since that takes no package.
  static const sansInPackage = 'packages/$package/$sans';
}

/// A text style as a CSS rule would set it.
///
/// Plex Sans is a variable font, so its weight travels as a font variation:
/// `fontWeight` alone would leave the glyphs at the file's default. [height]
/// is CSS's unitless `line-height`, its leading split evenly above and below
/// as CSS does. [tracking] is `letter-spacing` in em.
TextStyle ecText(
  double size, {
  int weight = 400,
  Color? color,
  double? height,
  double tracking = 0,
  bool mono = false,
  FontStyle? style,
  List<FontFeature>? features,
  TextDecoration? decoration,
}) => TextStyle(
  fontFamily: mono ? EcFonts.mono : EcFonts.sans,
  package: EcFonts.package,
  fontSize: size,
  fontWeight: FontWeight.values[((weight / 100).round() - 1).clamp(0, 8)],
  fontVariations: mono ? null : [FontVariation('wght', weight.toDouble())],
  color: color,
  height: height,
  leadingDistribution: TextLeadingDistribution.even,
  letterSpacing: tracking == 0 ? null : tracking * size,
  fontStyle: style,
  fontFeatures: features,
  decoration: decoration,
);

/// The type scale. The roles are docs/DESIGN.md's; the sizes are Tailwind's,
/// at its line heights, as the kit's `text-*` classes set them. None carries a
/// color: text takes it from where it sits, as in CSS.
abstract final class EcType {
  /// Dialog titles, major section headers.
  static final headline = ecText(20, weight: 600, height: 1.3, tracking: -0.01);

  /// Panel titles, card headers.
  static final title = ecText(16, weight: 600, height: 1.4);

  /// Default UI text, descriptions, menu items.
  static final body = ecText(14, height: 1.5);

  /// Control labels, badges, captions.
  static final label = ecText(12, weight: 500, height: 1.4, tracking: 0.01);

  /// Timecode, frames, FPS, dimensions: every number an editor reads.
  static final mono = ecText(12, mono: true, height: 1.4, features: tabular);

  /// `text-[10px]`: the inspector's micro labels and units. Line height is
  /// inherited in CSS; this is the page's 1.5.
  static final micro = ecText(10, height: 1.5);

  /// `text-xs`
  static final xs = ecText(
    EcTailwind.textXs.size,
    height: EcTailwind.textXs.height,
  );

  /// `text-sm`
  static final sm = ecText(
    EcTailwind.textSm.size,
    height: EcTailwind.textSm.height,
  );

  /// `text-base`: also the page's own size, with preflight's line height.
  static final base = ecText(
    EcTailwind.textBase.size,
    height: EcTailwind.textBase.height,
  );

  /// `text-lg`
  static final lg = ecText(
    EcTailwind.textLg.size,
    height: EcTailwind.textLg.height,
  );

  /// `tabular-nums`
  static const tabular = [FontFeature.tabularFigures()];
}
