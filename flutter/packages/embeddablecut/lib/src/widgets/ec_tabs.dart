// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/tabs: a `h-9 rounded-lg bg-muted p-1
// text-muted-foreground` list whose active trigger is lifted out of it
// (`bg-background text-foreground shadow`), easing over 150ms: the web's
// indicator is the trigger itself, not a sliding bar.

import 'package:flutter/material.dart';

import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';
import 'ec_press.dart';
import 'ec_surface.dart';

class EcTab<T> {
  const EcTab(this.value, {this.label, this.icon, this.enabled = true});

  final T value;
  final String? label;
  final IconData? icon;
  final bool enabled;
}

class EcTabs<T> extends StatelessWidget {
  const EcTabs({
    super.key,
    required this.tabs,
    required this.value,
    required this.onChanged,
    this.expand = false,
  });

  final List<EcTab<T>> tabs;
  final T value;
  final ValueChanged<T> onChanged;

  /// Triggers share the list's full width (`w-full` with `flex-1` triggers).
  final bool expand;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final triggers = [
      for (final tab in tabs)
        _Trigger(
          tab: tab,
          active: tab.value == value,
          onPressed: tab.enabled ? () => onChanged(tab.value) : null,
        ),
    ];
    return Semantics(
      container: true,
      child: Container(
        height: 36,
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: c.muted,
          borderRadius: BorderRadius.circular(ec.radii.lg),
        ),
        child: Row(
          mainAxisSize: expand ? MainAxisSize.max : MainAxisSize.min,
          children: [
            for (final trigger in triggers)
              expand ? Expanded(child: trigger) : trigger,
          ],
        ),
      ),
    );
  }
}

class _Trigger<T> extends StatelessWidget {
  const _Trigger({
    required this.tab,
    required this.active,
    required this.onPressed,
  });

  final EcTab<T> tab;
  final bool active;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final radius = BorderRadius.circular(ec.radii.md);
    final foreground = active ? c.foreground : c.mutedForeground;
    return EcDisabled(
      disabled: onPressed == null,
      child: EcPressable(
        onPressed: onPressed,
        selected: active,
        semanticLabel: tab.label,
        borderRadius: radius,
        builder: (context, _) => EcSurface(
          duration: EcMotion.of(context, EcMotion.press),
          curve: EcMotion.pressCurve,
          decoration: BoxDecoration(
            color: active ? c.background : c.background.withValues(alpha: 0),
            borderRadius: radius,
            boxShadow: active ? EcTailwind.shadow : const [],
          ),
          child: SizedBox(
            height: 28,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: TweenAnimationBuilder<Color?>(
                tween: ColorTween(end: foreground),
                duration: EcMotion.of(context, EcMotion.press),
                curve: EcMotion.pressCurve,
                builder: (context, color, _) => Row(
                  mainAxisSize: MainAxisSize.min,
                  mainAxisAlignment: MainAxisAlignment.center,
                  spacing: 8,
                  children: [
                    if (tab.icon != null)
                      Icon(tab.icon, size: 16, color: color),
                    if (tab.label != null)
                      Text(
                        tab.label!,
                        maxLines: 1,
                        softWrap: false,
                        style: EcType.sm.copyWith(
                          color: color,
                          fontWeight: FontWeight.w500,
                          fontVariations: const [FontVariation('wght', 500)],
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
