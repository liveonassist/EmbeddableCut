// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/button-variants.ts: every variant and size, to the
// pixel. Focus draws nothing, as app.css's `*:focus-visible` rule removes the
// kit's rings on the web.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';
import 'ec_press.dart';
import 'ec_surface.dart';
import 'ec_tooltip.dart';

/// `variant`: the web's `default` is [primary].
enum EcButtonVariant { primary, destructive, outline, secondary, ghost, link }

/// `size`: the web's `default` is [md].
enum EcButtonSize { md, sm, lg, icon }

/// How a variant draws at rest and under the pointer.
typedef EcButtonColors = ({
  Color? background,
  Color? hoverBackground,
  Color foreground,
  Color? hoverForeground,
  Color? border,
  List<BoxShadow> shadow,
});

EcButtonColors ecButtonColors(
  EcColors c,
  EcButtonVariant variant, {
  required Color inherited,
}) => switch (variant) {
  EcButtonVariant.primary => (
    background: c.primary,
    hoverBackground: c.primary.withValues(alpha: 0.9),
    foreground: c.primaryForeground,
    hoverForeground: null,
    border: null,
    shadow: EcTailwind.shadow,
  ),
  EcButtonVariant.destructive => (
    background: c.destructive,
    hoverBackground: c.destructive.withValues(alpha: 0.9),
    foreground: c.destructiveForeground,
    hoverForeground: null,
    border: null,
    shadow: EcTailwind.shadowSm,
  ),
  EcButtonVariant.outline => (
    background: c.background,
    hoverBackground: c.accent,
    foreground: inherited,
    hoverForeground: c.accentForeground,
    border: c.input,
    shadow: EcTailwind.shadowSm,
  ),
  EcButtonVariant.secondary => (
    background: c.secondary,
    hoverBackground: c.secondary.withValues(alpha: 0.8),
    foreground: c.secondaryForeground,
    hoverForeground: null,
    border: null,
    shadow: EcTailwind.shadowSm,
  ),
  EcButtonVariant.ghost => (
    background: null,
    hoverBackground: c.accent,
    foreground: inherited,
    hoverForeground: c.accentForeground,
    border: null,
    shadow: const [],
  ),
  EcButtonVariant.link => (
    background: null,
    hoverBackground: null,
    foreground: c.primary,
    hoverForeground: null,
    border: null,
    shadow: const [],
  ),
};

/// The web's `<Button>`: [label] and [icon] (Lucide, `size-4`), or any
/// [child]. Disabled when [onPressed] is null.
class EcButton extends StatelessWidget {
  const EcButton({
    super.key,
    this.label,
    this.icon,
    this.trailingIcon,
    this.child,
    required this.onPressed,
    this.variant = EcButtonVariant.primary,
    this.size = EcButtonSize.md,
    this.tooltip,
    this.semanticLabel,
    this.expand = false,
  });

  final String? label;
  final IconData? icon;
  final IconData? trailingIcon;
  final Widget? child;
  final VoidCallback? onPressed;
  final EcButtonVariant variant;
  final EcButtonSize size;
  final String? tooltip;
  final String? semanticLabel;

  /// `w-full`
  final bool expand;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final inherited =
        DefaultTextStyle.of(context).style.color ?? ec.colors.foreground;
    final colors = ecButtonColors(ec.colors, variant, inherited: inherited);
    final (height, width, padding) = switch (size) {
      EcButtonSize.md => (36.0, null, 16.0),
      EcButtonSize.sm => (32.0, null, 12.0),
      EcButtonSize.lg => (40.0, null, 32.0),
      EcButtonSize.icon => (36.0, 36.0, 0.0),
    };
    final text = size == EcButtonSize.sm ? EcType.xs : EcType.sm;
    final radius = BorderRadius.circular(ec.radii.md);
    final enabled = onPressed != null;
    final duration = EcMotion.of(context, EcMotion.press);

    Widget button = EcPressable(
      onPressed: onPressed,
      borderRadius: radius,
      semanticLabel: semanticLabel ?? label ?? tooltip,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && enabled;
          final foreground = hovered
              ? colors.hoverForeground ?? colors.foreground
              : colors.foreground;
          final background = hovered
              ? colors.hoverBackground ?? colors.background
              : colors.background;
          final style = text.copyWith(
            color: foreground,
            fontWeight: FontWeight.w500,
            fontVariations: const [FontVariation('wght', 500)],
          );
          final content = Row(
            mainAxisSize: expand ? MainAxisSize.max : MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            spacing: 8,
            children: [
              if (icon != null) Icon(icon),
              if (child != null)
                Flexible(child: child!)
              else if (label != null)
                Flexible(
                  child: variant == EcButtonVariant.link
                      ? _LinkText(label!, style: style, underline: hovered)
                      : Text(
                          label!,
                          maxLines: 1,
                          softWrap: false,
                          overflow: TextOverflow.ellipsis,
                        ),
                ),
              if (trailingIcon != null) Icon(trailingIcon),
            ],
          );
          return EcSurface(
            duration: duration,
            curve: EcMotion.pressCurve,
            decoration: BoxDecoration(
              color: background ?? const Color(0x00000000),
              borderRadius: radius,
              border: colors.border == null
                  ? null
                  : Border.all(color: colors.border!),
              boxShadow: colors.shadow,
            ),
            child: SizedBox(
              height: height,
              width: width,
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: padding),
                child: IconTheme.merge(
                  data: IconThemeData(size: 16, color: foreground),
                  child: DefaultTextStyle(style: style, child: content),
                ),
              ),
            ),
          );
        },
      ),
    );
    if (tooltip != null) button = EcTooltip(message: tooltip!, child: button);
    return EcDisabled(disabled: !enabled, child: button);
  }
}

/// `underline-offset-4 hover:underline`: Flutter can't move an underline, so
/// the glyphs are drawn as a shadow 4px above an invisible copy whose
/// underline stays put, and the whole shifts down to where the text was.
class _LinkText extends StatelessWidget {
  const _LinkText(this.text, {required this.style, required this.underline});

  final String text;
  final TextStyle style;
  final bool underline;

  @override
  Widget build(BuildContext context) {
    if (!underline) {
      return Text(text, maxLines: 1, softWrap: false, style: style);
    }
    const offset = 4.0;
    return Transform.translate(
      offset: const Offset(0, offset),
      child: Text(
        text,
        maxLines: 1,
        softWrap: false,
        style: style.copyWith(
          color: const Color(0x00000000),
          shadows: [
            Shadow(color: style.color!, offset: const Offset(0, -offset)),
          ],
          decoration: TextDecoration.underline,
          decorationColor: style.color,
        ),
      ),
    );
  }
}

/// A square icon-only button: `<Button variant="ghost" size="icon">`, the
/// web's toolbar idiom, sized by [dimension] (`h-9 w-9` by default) and
/// named by [label] for its tooltip and screen readers.
class EcIconButton extends StatelessWidget {
  const EcIconButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.variant = EcButtonVariant.ghost,
    this.dimension = 36,
    this.iconSize = 16,
    this.active = false,
    this.showTooltip = true,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;
  final EcButtonVariant variant;
  final double dimension;
  final double iconSize;

  /// Drawn as if hovered, for a toggled tool: `bg-accent`.
  final bool active;
  final bool showTooltip;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final inherited =
        DefaultTextStyle.of(context).style.color ?? ec.colors.foreground;
    final colors = ecButtonColors(ec.colors, variant, inherited: inherited);
    final radius = BorderRadius.circular(ec.radii.md);
    final enabled = onPressed != null;
    final duration = EcMotion.of(context, EcMotion.press);
    Widget button = EcPressable(
      onPressed: onPressed,
      borderRadius: radius,
      semanticLabel: label,
      toggled: active ? true : null,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final lit = active || (interaction.hovered.value && enabled);
          final foreground = lit
              ? colors.hoverForeground ?? colors.foreground
              : colors.foreground;
          return EcSurface(
            duration: duration,
            curve: EcMotion.pressCurve,
            decoration: BoxDecoration(
              color:
                  (lit
                      ? colors.hoverBackground ?? colors.background
                      : colors.background) ??
                  const Color(0x00000000),
              borderRadius: radius,
              border: colors.border == null
                  ? null
                  : Border.all(color: colors.border!),
              boxShadow: colors.shadow,
            ),
            child: SizedBox.square(
              dimension: dimension,
              child: Icon(icon, size: iconSize, color: foreground),
            ),
          );
        },
      ),
    );
    if (showTooltip) button = EcTooltip(message: label, child: button);
    return EcDisabled(disabled: !enabled, child: button);
  }
}
