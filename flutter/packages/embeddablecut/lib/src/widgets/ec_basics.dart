// SPDX-License-Identifier: MIT
//
// The kit's small parts: Label, Separator, Progress (ui/src/components/ui),
// and Badge (shadcn/ui's, as the web kit has none of its own).

import 'package:flutter/material.dart';

import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';

/// `text-sm font-medium leading-none`, at 70% beside a disabled control.
class EcLabel extends StatelessWidget {
  const EcLabel(this.text, {super.key, this.disabled = false});

  final String text;
  final bool disabled;

  @override
  Widget build(BuildContext context) => Opacity(
    opacity: disabled ? 0.7 : 1,
    child: Text(text, style: ecText(14, weight: 500, height: 1)),
  );
}

/// `shrink-0 bg-border`, a pixel across or down.
class EcSeparator extends StatelessWidget {
  const EcSeparator({super.key, this.vertical = false});

  final bool vertical;

  @override
  Widget build(BuildContext context) => SizedBox(
    width: vertical ? 1 : double.infinity,
    height: vertical ? double.infinity : 1,
    child: ColoredBox(color: context.ec.colors.border),
  );
}

/// `relative h-4 w-full overflow-hidden rounded-full bg-secondary`, filled
/// with `bg-primary` to [value] percent.
class EcProgress extends StatelessWidget {
  const EcProgress({super.key, required this.value, this.height = 16});

  /// 0–100, as on the web; null draws an empty track.
  final double? value;
  final double height;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return Semantics(
      value: value == null ? null : '${value!.round()}%',
      child: Container(
        height: height,
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: c.secondary,
          borderRadius: BorderRadius.circular(999),
        ),
        child: TweenAnimationBuilder<double>(
          tween: Tween(end: ((value ?? 0) / 100).clamp(0.0, 1.0)),
          duration: EcMotion.of(context, EcMotion.colors),
          curve: EcMotion.colorsCurve,
          builder: (context, fraction, _) => FractionallySizedBox(
            alignment: Alignment.centerLeft,
            widthFactor: fraction,
            child: ColoredBox(color: c.primary),
          ),
        ),
      ),
    );
  }
}

enum EcBadgeVariant { primary, secondary, destructive, outline }

/// `inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs
/// font-semibold`.
class EcBadge extends StatelessWidget {
  const EcBadge(
    this.label, {
    super.key,
    this.variant = EcBadgeVariant.primary,
    this.icon,
  });

  final String label;
  final EcBadgeVariant variant;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final (background, foreground, border, shadow) = switch (variant) {
      EcBadgeVariant.primary => (
        c.primary,
        c.primaryForeground,
        const Color(0x00000000),
        EcTailwind.shadow,
      ),
      EcBadgeVariant.secondary => (
        c.secondary,
        c.secondaryForeground,
        const Color(0x00000000),
        const <BoxShadow>[],
      ),
      EcBadgeVariant.destructive => (
        c.destructive,
        c.destructiveForeground,
        const Color(0x00000000),
        EcTailwind.shadow,
      ),
      EcBadgeVariant.outline => (
        null,
        c.foreground,
        c.border,
        const <BoxShadow>[],
      ),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(ec.radii.md),
        border: Border.all(color: border),
        boxShadow: shadow,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 4,
        children: [
          if (icon != null) Icon(icon, size: 12, color: foreground),
          Text(
            label,
            style: EcType.xs.copyWith(
              color: foreground,
              fontWeight: FontWeight.w600,
              fontVariations: const [FontVariation('wght', 600)],
            ),
          ),
        ],
      ),
    );
  }
}
