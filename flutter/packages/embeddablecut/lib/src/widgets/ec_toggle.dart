// SPDX-License-Identifier: MIT
//
// Toggle and ToggleGroup. The web kit has none of its own, so these are
// shadcn/ui's (new-york), the source of the rest of the kit: `rounded-md
// text-sm font-medium hover:bg-muted hover:text-muted-foreground`, on as
// `bg-accent text-accent-foreground`.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';
import 'ec_press.dart';
import 'ec_surface.dart';
import 'ec_tooltip.dart';

enum EcToggleVariant { normal, outline }

/// `default` (`h-9 px-2 min-w-9`), `sm` (`h-8 px-1.5`), `lg` (`h-10 px-2.5`).
enum EcToggleSize { md, sm, lg }

class EcToggle extends StatelessWidget {
  const EcToggle({
    super.key,
    required this.pressed,
    required this.onChanged,
    this.icon,
    this.label,
    this.tooltip,
    this.variant = EcToggleVariant.normal,
    this.size = EcToggleSize.md,
  });

  final bool pressed;

  /// Null disables the toggle.
  final ValueChanged<bool>? onChanged;
  final IconData? icon;
  final String? label;
  final String? tooltip;
  final EcToggleVariant variant;
  final EcToggleSize size;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final (height, padding) = switch (size) {
      EcToggleSize.md => (36.0, 8.0),
      EcToggleSize.sm => (32.0, 6.0),
      EcToggleSize.lg => (40.0, 10.0),
    };
    final outline = variant == EcToggleVariant.outline;
    final radius = BorderRadius.circular(ec.radii.md);
    final inherited = DefaultTextStyle.of(context).style.color ?? c.foreground;
    final enabled = onChanged != null;
    final duration = EcMotion.of(context, EcMotion.colors);
    Widget toggle = EcPressable(
      sink: false,
      toggled: pressed,
      semanticLabel: label ?? tooltip,
      borderRadius: radius,
      onPressed: enabled ? () => onChanged!(!pressed) : null,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && enabled;
          final (background, foreground) = pressed
              ? (c.accent, c.accentForeground)
              : hovered
              ? (
                  outline ? c.accent : c.muted,
                  outline ? c.accentForeground : c.mutedForeground,
                )
              : (null, inherited);
          final box = EcSurface(
            duration: duration,
            curve: EcMotion.colorsCurve,
            decoration: BoxDecoration(
              color: background ?? const Color(0x00000000),
              borderRadius: radius,
              border: outline ? Border.all(color: c.input) : null,
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(minWidth: height),
              child: SizedBox(
                height: height,
                child: Padding(
                  padding: EdgeInsets.symmetric(horizontal: padding),
                  child: IconTheme.merge(
                    data: IconThemeData(size: 16, color: foreground),
                    child: DefaultTextStyle(
                      style: EcType.sm.copyWith(
                        color: foreground,
                        fontWeight: FontWeight.w500,
                        fontVariations: const [FontVariation('wght', 500)],
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        mainAxisAlignment: MainAxisAlignment.center,
                        spacing: 8,
                        children: [
                          if (icon != null) Icon(icon),
                          if (label != null) Text(label!, maxLines: 1),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          );
          return outline
              ? EcOuterShadow(
                  shadows: EcTailwind.shadowSm,
                  borderRadius: radius,
                  child: box,
                )
              : box;
        },
      ),
    );
    if (tooltip != null) toggle = EcTooltip(message: tooltip!, child: toggle);
    return EcDisabled(disabled: !enabled, child: toggle);
  }
}

class EcToggleOption<T> {
  const EcToggleOption(this.value, {this.icon, this.label, this.tooltip});

  final T value;
  final IconData? icon;
  final String? label;
  final String? tooltip;
}

/// Toggles in a row, `gap-1`: one on at a time ([multiple] false, where
/// pressing the one that's on turns it off, as Radix does), or any number.
class EcToggleGroup<T> extends StatelessWidget {
  const EcToggleGroup({
    super.key,
    required this.options,
    required this.selected,
    required this.onChanged,
    this.multiple = false,
    this.variant = EcToggleVariant.normal,
    this.size = EcToggleSize.md,
  });

  final List<EcToggleOption<T>> options;
  final Set<T> selected;
  final ValueChanged<Set<T>>? onChanged;
  final bool multiple;
  final EcToggleVariant variant;
  final EcToggleSize size;

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    spacing: 4,
    children: [
      for (final option in options)
        EcToggle(
          pressed: selected.contains(option.value),
          icon: option.icon,
          label: option.label,
          tooltip: option.tooltip,
          variant: variant,
          size: size,
          onChanged: onChanged == null
              ? null
              : (on) => onChanged!(
                  multiple
                      ? (on
                            ? {...selected, option.value}
                            : ({...selected}..remove(option.value)))
                      : (on ? {option.value} : <T>{}),
                ),
        ),
    ],
  );
}
