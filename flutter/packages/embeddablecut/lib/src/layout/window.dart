// SPDX-License-Identifier: MIT
//
// Size classes, folds and input density. Every layout decision goes through
// these rather than device checks: a tablet, an unfolded phone and a narrow
// desktop window are the same thing to a layout.

import 'dart:math' as math;
import 'dart:ui' show DisplayFeature, DisplayFeatureState, DisplayFeatureType;

import 'package:flutter/material.dart';

import '../theme/ec_theme.dart';

/// Material's window size classes, in logical pixels of available width.
enum WindowClass {
  compact,
  medium,
  expanded,
  large;

  static WindowClass ofWidth(double width) => width < 600
      ? compact
      : width < 840
      ? medium
      : width < 1200
      ? expanded
      : large;

  bool get isCompact => this == compact;
  bool get atLeastMedium => index >= medium.index;
  bool get atLeastExpanded => index >= expanded.index;
}

/// How a foldable is held.
enum FoldPosture {
  /// Open flat: the hinge is there, but nothing bends around it.
  flat,

  /// Half open, hinge top to bottom: two pages side by side.
  book,

  /// Half open, hinge side to side: a screen standing over a keyboard.
  tabletop,
}

/// A fold or hinge across the window.
@immutable
class Fold {
  const Fold(this.bounds, {required this.halfOpen});

  /// Where the fold is: a line for a seamless fold, the hinge's width for one
  /// that hides pixels. Window coordinates, or content's below [FoldsInContent].
  final Rect bounds;

  /// Bent rather than flat.
  final bool halfOpen;

  /// The fold runs top to bottom, so panes sit side by side across it.
  bool get isVertical => bounds.height > bounds.width;

  FoldPosture get posture => !halfOpen
      ? FoldPosture.flat
      : isVertical
      ? FoldPosture.book
      : FoldPosture.tabletop;

  /// This fold as seen from content whose top left corner is at [origin].
  Fold inContent(Offset origin) =>
      Fold(bounds.shift(-origin), halfOpen: halfOpen);

  @override
  bool operator ==(Object other) =>
      other is Fold && other.bounds == bounds && other.halfOpen == halfOpen;

  @override
  int get hashCode => Object.hash(bounds, halfOpen);
}

extension WindowContext on BuildContext {
  WindowClass get windowClass =>
      WindowClass.ofWidth(MediaQuery.sizeOf(this).width);

  /// The fold across this window, if any: a hinge or fold, never a camera
  /// cutout.
  Fold? get fold {
    for (final feature in MediaQuery.displayFeaturesOf(this)) {
      if (feature.type == DisplayFeatureType.cutout) continue;
      return Fold(
        feature.bounds,
        halfOpen: feature.state == DisplayFeatureState.postureHalfOpened,
      );
    }
    return null;
  }
}

/// Moves the folds below into the coordinates of content placed at [origin]
/// in the window, so [AdaptivePanes] can split on one without knowing what's
/// around it. It couldn't measure its own position: it has none until after
/// its first layout, and a route transition moves it for a while after that.
class FoldsInContent extends StatelessWidget {
  const FoldsInContent({super.key, required this.origin, required this.child});

  final Offset origin;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    return MediaQuery(
      data: media.copyWith(
        displayFeatures: [
          for (final feature in media.displayFeatures)
            DisplayFeature(
              bounds: feature.bounds.shift(-origin),
              type: feature.type,
              state: feature.state,
            ),
        ],
      ),
      child: child,
    );
  }
}

/// Two panes side by side that respect a fold: they split on one that runs
/// down through the middle of them, and otherwise share the width by
/// [primaryFraction]. Below [minWidth] they stack, primary on top.
class AdaptivePanes extends StatelessWidget {
  const AdaptivePanes({
    super.key,
    required this.primary,
    required this.secondary,
    this.primaryFraction = 0.5,
    this.minWidth = 600,
    this.gap = 0,
    this.splitOnFlatFold = true,
  });

  final Widget primary;
  final Widget secondary;
  final double primaryFraction;
  final double minWidth;
  final double gap;

  /// Whether a fold lying flat still divides the panes: worth it for two
  /// things of equal standing, though a flat fold is no obstacle to content.
  final bool splitOnFlatFold;

  @override
  Widget build(BuildContext context) {
    final contextFold = context.fold;
    final fold =
        contextFold != null && !contextFold.halfOpen && !splitOnFlatFold
        ? null
        : contextFold;
    return LayoutBuilder(
      builder: (context, constraints) {
        if (constraints.maxWidth < minWidth) {
          final primaryFlex = (primaryFraction * 1000).round();
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Flexible(flex: primaryFlex, child: primary),
              SizedBox(height: gap),
              Flexible(flex: 1000 - primaryFlex, child: secondary),
            ],
          );
        }
        final widths = splitAroundFold(
          totalWidth: constraints.maxWidth,
          fold: fold,
          primaryFraction: primaryFraction,
          gap: gap,
        );
        return Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: widths.primary, child: primary),
            SizedBox(width: widths.gap),
            Expanded(child: secondary),
          ],
        );
      },
    );
  }
}

/// Whether [fold] runs down through the middle of content [totalWidth] wide,
/// rather than near an edge, where splitting on it would squeeze a pane.
bool foldSplits({required double totalWidth, required Fold? fold}) {
  if (fold == null || !fold.isVertical) return false;
  final left = fold.bounds.left;
  return left > totalWidth * 0.25 && left < totalWidth * 0.75;
}

/// How wide the primary pane and the gap after it are: on a fold through the
/// middle, the primary pane ends at the hinge and the gap covers it.
({double primary, double gap}) splitAroundFold({
  required double totalWidth,
  required Fold? fold,
  required double primaryFraction,
  required double gap,
}) {
  if (foldSplits(totalWidth: totalWidth, fold: fold)) {
    return (primary: fold!.bounds.left, gap: math.max(fold.bounds.width, gap));
  }
  return (primary: totalWidth * primaryFraction, gap: gap);
}

/// What input the UI is drawn for.
///
/// [pointer] is mouse first, at the web's exact sizes. [touch] looks the same
/// but every control takes taps across at least [touchTarget] logical pixels,
/// however small it draws.
enum EcDensity {
  pointer,
  touch;

  /// The smallest hit area on [touch]: Apple's 44 points, a little under
  /// Material's 48, as the editor's controls are dense.
  static const touchTarget = 44.0;

  /// From the platform, never the device: phones, tablets and foldables take
  /// fingers first even with a keyboard attached, and desktops a mouse, at any
  /// window size. A host can choose otherwise with `EcTheme.density`.
  static EcDensity forPlatform(TargetPlatform platform) => switch (platform) {
    TargetPlatform.android ||
    TargetPlatform.iOS ||
    TargetPlatform.fuchsia => touch,
    TargetPlatform.macOS ||
    TargetPlatform.windows ||
    TargetPlatform.linux => pointer,
  };

  static EcDensity of(BuildContext context) {
    final theme = Theme.of(context);
    return theme.extension<EcTheme>()?.density ?? forPlatform(theme.platform);
  }

  bool get isTouch => this == touch;
}

extension EcDensityContext on BuildContext {
  EcDensity get density => EcDensity.of(this);

  /// Compact and touch: where the kit's popovers and selects become sheets.
  bool get prefersSheets => density.isTouch && windowClass.isCompact;
}
