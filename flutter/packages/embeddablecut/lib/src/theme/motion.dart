// SPDX-License-Identifier: MIT
//
// Motion: the kit's classes' timings. app.css's easings where the kit names
// them; otherwise Tailwind's and tailwindcss-animate's defaults.

import 'package:flutter/widgets.dart';

import 'tokens.g.dart';

abstract final class EcMotion {
  /// `duration-150 ease-out-strong`: buttons' and tabs' color and press.
  static const press = EcTailwind.transitionDuration;
  static const pressCurve = EcMotionTokens.easeOutStrong;

  /// A bare `transition` or `transition-colors`.
  static const colors = EcTailwind.transitionDuration;
  static const colorsCurve = EcTailwind.transitionCurve;

  /// `animate-in`/`animate-out` (menus, popovers, selects, tooltips): the
  /// plugin's default duration, with CSS's default timing, `ease`.
  static const overlay = EcTailwind.transitionDuration;
  static const overlayCurve = Curves.ease;

  /// `duration-200` on dialogs.
  static const dialog = Duration(milliseconds: 200);

  /// `--ease-drawer`, for sheets: the web's "iOS-like drawer/panel slide".
  static const sheet = Duration(milliseconds: 300);
  static const sheetCurve = EcMotionTokens.easeDrawer;

  /// How far `slide-in-from-*-2` moves: Tailwind's `2`.
  static const overlaySlide = EcTailwind.spacing * 2;

  /// `zoom-in-95`
  static const overlayScale = 0.95;

  /// [duration], or none when the platform asks for reduced motion.
  static Duration of(BuildContext context, Duration duration) =>
      MediaQuery.disableAnimationsOf(context) ? Duration.zero : duration;
}
