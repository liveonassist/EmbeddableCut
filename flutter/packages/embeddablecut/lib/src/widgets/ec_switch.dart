// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/switch, and the native checkbox the web styles with
// `h-4 w-4 accent-primary`.

import 'package:flutter/material.dart';

import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import 'ec_press.dart';
import 'ec_surface.dart';

/// `h-5 w-9 rounded-full border-2 border-transparent shadow-sm`, `bg-primary`
/// on and `bg-input` off, with a `h-4 w-4 bg-background shadow-lg` thumb.
class EcSwitch extends StatelessWidget {
  const EcSwitch({
    super.key,
    required this.value,
    required this.onChanged,
    this.semanticLabel,
  });

  final bool value;

  /// Null disables the switch.
  final ValueChanged<bool>? onChanged;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final enabled = onChanged != null;
    final duration = EcMotion.of(context, EcMotion.colors);
    return EcDisabled(
      disabled: !enabled,
      child: EcPressable(
        sink: false,
        button: false,
        toggled: value,
        semanticLabel: semanticLabel,
        mouseCursor: SystemMouseCursors.click,
        borderRadius: BorderRadius.circular(999),
        onPressed: enabled ? () => onChanged!(!value) : null,
        builder: (context, _) => EcSurface(
          duration: duration,
          curve: EcMotion.colorsCurve,
          decoration: BoxDecoration(
            color: value ? c.primary : c.input,
            borderRadius: BorderRadius.circular(999),
            boxShadow: EcTailwind.shadowSm,
          ),
          child: SizedBox(
            width: 36,
            height: 20,
            child: Padding(
              padding: const EdgeInsets.all(2),
              child: AnimatedAlign(
                duration: duration,
                curve: EcMotion.colorsCurve,
                alignment: value ? Alignment.centerRight : Alignment.centerLeft,
                child: Container(
                  width: 16,
                  height: 16,
                  decoration: BoxDecoration(
                    color: c.background,
                    shape: BoxShape.circle,
                    boxShadow: EcTailwind.shadowLg,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Chrome's own checkbox, which the web draws (`<input type="checkbox"
/// class="h-4 w-4 accent-primary">`): measured from Chrome at 16px, a 1px
/// border and 2px corners, and when checked an [accent] fill with the check
/// in the unchecked fill's color.
class EcCheckbox extends StatelessWidget {
  const EcCheckbox({
    super.key,
    required this.value,
    required this.onChanged,
    this.accent,
    this.semanticLabel,
  });

  final bool value;

  /// Null disables the checkbox.
  final ValueChanged<bool>? onChanged;

  /// `accent-*`: [EcColors.primary] by default.
  final Color? accent;
  final String? semanticLabel;

  // Chrome's form controls, dark and light color-scheme.
  static const _darkFill = Color(0xFF3B3B3B);
  static const _darkBorder = Color(0xFF858585);
  static const _lightFill = Color(0xFFFFFFFF);
  static const _lightBorder = Color(0xFF767676);

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final dark = ec.brightness == Brightness.dark;
    final fill = dark ? _darkFill : _lightFill;
    final enabled = onChanged != null;
    return EcDisabled(
      disabled: !enabled,
      child: EcPressable(
        sink: false,
        button: false,
        toggled: value,
        semanticLabel: semanticLabel,
        borderRadius: BorderRadius.circular(2),
        onPressed: enabled ? () => onChanged!(!value) : null,
        builder: (context, _) => SizedBox.square(
          dimension: 16,
          child: CustomPaint(
            painter: _CheckboxPainter(
              checked: value,
              accent: accent ?? ec.colors.primary,
              fill: fill,
              border: dark ? _darkBorder : _lightBorder,
            ),
          ),
        ),
      ),
    );
  }
}

class _CheckboxPainter extends CustomPainter {
  const _CheckboxPainter({
    required this.checked,
    required this.accent,
    required this.fill,
    required this.border,
  });

  final bool checked;
  final Color accent;
  final Color fill;
  final Color border;

  @override
  void paint(Canvas canvas, Size size) {
    final box = RRect.fromRectAndRadius(
      Offset.zero & size,
      const Radius.circular(2),
    );
    if (!checked) {
      canvas
        ..drawRRect(box, Paint()..color = border)
        ..drawRRect(box.deflate(1), Paint()..color = fill);
      return;
    }
    canvas.drawRRect(box, Paint()..color = accent);
    // Chromium's NativeThemeBase check, in fractions of the box.
    final w = size.width;
    final h = size.height;
    canvas.drawPath(
      Path()
        ..moveTo(w * 0.2, h * 0.5)
        ..relativeLineTo(w * 0.2, h * 0.2)
        ..lineTo(w * 0.8, h * 0.2),
      Paint()
        ..color = fill
        ..style = PaintingStyle.stroke
        ..strokeWidth = h * 0.16,
    );
  }

  @override
  bool shouldRepaint(_CheckboxPainter old) =>
      old.checked != checked ||
      old.accent != accent ||
      old.fill != fill ||
      old.border != border;
}
