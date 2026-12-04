// SPDX-License-Identifier: MIT
//
// The inspector's building blocks, ported from ui/src/shared/ui/property-
// controls (PropertySection, PropertyRow, PropertyGroupHeader) and the
// sidebar's recurring button idioms, at the web's sizes. On touch, a row grows
// to a finger's height around controls that draw exactly as on the web.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../i18n/strings.dart';
import '../../../widgets/kit.dart';

/// Tailwind palette colors the web's inspector names directly rather than
/// through a token (`text-amber-500` for keyframes, `bg-purple-500/10` for
/// the adjustment-layer hint): Tailwind 4's values, so they match.
abstract final class InspectorPalette {
  /// `amber-500`: keyframe diamonds.
  static final amber500 = oklch(0.769, 0.188, 70.08);

  /// `purple-500`: the adjustment-layer hint.
  static final purple500 = oklch(0.627, 0.265, 303.9);

  /// `zinc-300`: the EQ curve's ink.
  static final zinc300 = oklch(0.871, 0.006, 286.286);
}

extension InspectorStrings on BuildContext {
  /// The web's `t(key, { defaultValue })`: the editor's string for [key], or
  /// [fallback] where no language has one. Read inside a SignalBuilder.
  String tr(
    String key, [
    String? fallback,
    Map<String, Object?> params = const {},
    int? count,
  ]) {
    final text = t(key, params: params, count: count);
    if (text != key || fallback == null) return text;
    return fallback.replaceAllMapped(
      RegExp(r'\{\{\s*([\w.]+)\s*\}\}'),
      (match) =>
          '${{...params, 'count': ?count}[match.group(1)] ?? match.group(0)}',
    );
  }
}

/// `text-[10px]`, the inspector's micro labels.
TextStyle inspectorMicro(BuildContext context) =>
    EcType.micro.copyWith(color: context.ec.colors.mutedForeground);

/// `text-xs text-muted-foreground`
TextStyle inspectorLabel(BuildContext context) =>
    EcType.xs.copyWith(color: context.ec.colors.mutedForeground);

/// Collapsible property group (`PropertySection`): a chevron, an icon and an
/// uppercase title over its rows. Shift-clicking a header folds or unfolds
/// every section at once, as on the web.
class PropertySection extends StatefulWidget {
  const PropertySection({
    super.key,
    required this.title,
    required this.children,
    this.icon,
    this.defaultOpen = true,
  });

  final String title;
  final IconData? icon;
  final bool defaultOpen;
  final List<Widget> children;

  @override
  State<PropertySection> createState() => _PropertySectionState();
}

class _PropertySectionState extends State<PropertySection> {
  /// Every mounted section's open state, so Shift can drive all of them.
  static final _all = <Signal<bool>>{};

  late final _open = signal(widget.defaultOpen);
  final _hovered = signal(false);

  @override
  void initState() {
    super.initState();
    _all.add(_open);
  }

  @override
  void dispose() {
    _all.remove(_open);
    super.dispose();
  }

  void _toggle() {
    final next = !_open.value;
    if (HardwareKeyboard.instance.isShiftPressed) {
      batch(() {
        for (final open in _all) {
          open.value = next;
        }
      });
    } else {
      _open.value = next;
    }
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final muted = c.mutedForeground;
    final touch = context.density.isTouch;
    final duration = EcMotion.of(context, EcMotion.colors);
    return SignalBuilder(
      builder: (context) {
        final open = _open.value;
        final header = Semantics(
          button: true,
          expanded: open,
          label: widget.title,
          child: MouseRegion(
            onEnter: (_) => _hovered.value = true,
            onExit: (_) => _hovered.value = false,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: _toggle,
              // `px-2 -mx-2`: the hover fill reaches past the rows' edges.
              child: LayoutBuilder(
                builder: (context, constraints) => SizedBox(
                  height: touch ? 44 : 32,
                  child: OverflowBox(
                    minWidth: constraints.maxWidth + 16,
                    maxWidth: constraints.maxWidth + 16,
                    child: AnimatedContainer(
                      duration: duration,
                      curve: EcMotion.colorsCurve,
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      decoration: BoxDecoration(
                        color: _hovered.value
                            ? c.secondary.withValues(alpha: 0.5)
                            : c.secondary.withValues(alpha: 0),
                        borderRadius: BorderRadius.circular(ec.radii.md),
                      ),
                      child: Row(
                        spacing: 8,
                        children: [
                          AnimatedRotation(
                            turns: open ? 0.25 : 0,
                            duration: duration,
                            curve: EcMotion.colorsCurve,
                            child: Icon(
                              LucideIcons.chevronRight,
                              size: 12,
                              color: muted,
                            ),
                          ),
                          if (widget.icon != null)
                            Icon(widget.icon, size: 12, color: muted),
                          Expanded(
                            child: Text(
                              widget.title.toUpperCase(),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: ecText(
                                12,
                                weight: 600,
                                height: 16 / 12,
                                tracking: EcTailwind.trackingWide,
                                color: muted,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            header,
            if (open)
              Padding(
                padding: const EdgeInsets.only(top: 4, bottom: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: widget.children,
                ),
              ),
          ],
        );
      },
    );
  }
}

/// Label on the left, control on the right (`PropertyRow`).
class PropertyRow extends StatelessWidget {
  const PropertyRow({
    super.key,
    required this.label,
    required this.child,
    this.tooltip,
    this.alignTop = false,
    this.dimmed = false,
  });

  final String label;
  final Widget child;
  final String? tooltip;

  /// `items-start`, for a control taller than one line.
  final bool alignTop;

  /// `opacity-50`, beside a disabled effect.
  final bool dimmed;

  @override
  Widget build(BuildContext context) {
    final touch = context.density.isTouch;
    Widget text = ConstrainedBox(
      constraints: const BoxConstraints(minWidth: 56),
      child: Text(label, style: inspectorLabel(context)),
    );
    if (tooltip != null) {
      text = EcTooltip(message: tooltip!, side: EcSide.left, child: text);
    }
    Widget row = ConstrainedBox(
      // A finger needs the height a pointer doesn't: the controls draw the
      // same, the row around them grows.
      constraints: BoxConstraints(minHeight: touch ? 44 : 36),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          crossAxisAlignment: alignTop
              ? CrossAxisAlignment.start
              : CrossAxisAlignment.center,
          spacing: 8,
          children: [
            Padding(
              padding: EdgeInsets.only(top: alignTop ? 6 : 0),
              child: text,
            ),
            Expanded(child: child),
          ],
        ),
      ),
    );
    if (dimmed) row = Opacity(opacity: 0.5, child: row);
    return row;
  }
}

/// A full-width group heading (`PropertyGroupHeader`): `text-[10px]
/// font-semibold uppercase tracking-[0.08em] text-muted-foreground`.
class PropertyGroupHeader extends StatelessWidget {
  const PropertyGroupHeader(this.text, {super.key, this.weight = 600});

  final String text;
  final int weight;

  @override
  Widget build(BuildContext context) => Text(
    text.toUpperCase(),
    style: ecText(
      10,
      weight: weight,
      height: 1.5,
      tracking: 0.08,
      color: context.ec.colors.mutedForeground,
    ),
  );
}

/// `<Button variant="ghost" size="icon" class="h-7 w-7">` with a `w-3.5`
/// icon: the reset, lock and toggle buttons beside nearly every control.
class InspectorIconButton extends StatelessWidget {
  const InspectorIconButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.active = false,
    this.color,
    this.dimension = 28,
    this.iconSize = 14,
    this.variant = EcButtonVariant.ghost,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;

  /// `variant="secondary"` for a toggled one (alignment, style).
  final bool active;

  /// `text-primary` for a lit lock.
  final Color? color;
  final double dimension;
  final double iconSize;
  final EcButtonVariant variant;

  @override
  Widget build(BuildContext context) {
    final button = EcIconButton(
      icon: icon,
      label: label,
      onPressed: onPressed,
      variant: active ? EcButtonVariant.secondary : variant,
      dimension: dimension,
      iconSize: iconSize,
    );
    if (color == null) return button;
    return DefaultTextStyle.merge(
      style: TextStyle(color: color),
      child: button,
    );
  }
}

/// The rotate-ccw reset beside a control.
class ResetButton extends StatelessWidget {
  const ResetButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.small = false,
  });

  final String label;
  final VoidCallback? onPressed;

  /// `h-6 w-6` with a `w-3` icon, as the effect panels draw it.
  final bool small;

  @override
  Widget build(BuildContext context) => InspectorIconButton(
    icon: LucideIcons.rotateCcw,
    label: label,
    onPressed: onPressed,
    dimension: small ? 24 : 28,
    iconSize: small ? 12 : 14,
  );
}

/// `<Button size="sm" class="h-7 text-xs">`: the sidebar's compact text
/// button, in any variant.
class PanelButton extends StatelessWidget {
  const PanelButton({
    super.key,
    required this.onPressed,
    this.label,
    this.icon,
    this.variant = EcButtonVariant.outline,
    this.height = 28,
    this.fontSize = 12,
    this.expand = false,
    this.tooltip,
    this.padding = 12,
    this.child,
  });

  final VoidCallback? onPressed;
  final String? label;
  final IconData? icon;
  final EcButtonVariant variant;
  final double height;
  final double fontSize;
  final bool expand;
  final String? tooltip;
  final double padding;
  final Widget? child;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final inherited =
        DefaultTextStyle.of(context).style.color ?? ec.colors.foreground;
    final colors = ecButtonColors(ec.colors, variant, inherited: inherited);
    final radius = BorderRadius.circular(ec.radii.md);
    final enabled = onPressed != null;
    Widget button = EcPressable(
      onPressed: onPressed,
      borderRadius: radius,
      semanticLabel: label ?? tooltip,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && enabled;
          final foreground = hovered
              ? colors.hoverForeground ?? colors.foreground
              : colors.foreground;
          final background = hovered
              ? colors.hoverBackground ?? colors.background
              : colors.background;
          return EcSurface(
            duration: EcMotion.of(context, EcMotion.press),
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
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: padding),
                child: IconTheme.merge(
                  data: IconThemeData(size: 12, color: foreground),
                  child: DefaultTextStyle(
                    style: ecText(
                      fontSize,
                      weight: 500,
                      height: 16 / 12,
                      color: foreground,
                    ),
                    child: Row(
                      mainAxisSize: expand
                          ? MainAxisSize.max
                          : MainAxisSize.min,
                      mainAxisAlignment: MainAxisAlignment.center,
                      spacing: 6,
                      children: [
                        if (icon != null) Icon(icon),
                        if (child != null)
                          Flexible(child: child!)
                        else if (label != null)
                          Flexible(
                            child: Text(
                              label!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                    ),
                  ),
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

/// A pill of options in `bg-secondary rounded-md p-0.5`, the chosen one lifted
/// as `bg-background shadow-sm`: transition placement, ease and direction.
class SegmentedChoice<T> extends StatelessWidget {
  const SegmentedChoice({
    super.key,
    required this.options,
    required this.value,
    required this.onChanged,
    this.expand = true,
  });

  final List<({T value, String label, bool enabled, String? tooltip})> options;
  final T? value;
  final ValueChanged<T> onChanged;
  final bool expand;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return Container(
      padding: const EdgeInsets.all(2),
      decoration: BoxDecoration(
        color: c.secondary,
        borderRadius: BorderRadius.circular(ec.radii.md),
      ),
      child: Row(
        mainAxisSize: expand ? MainAxisSize.max : MainAxisSize.min,
        spacing: 2,
        children: [
          for (final option in options)
            _wrap(
              _SegmentButton(
                label: option.label,
                selected: option.value == value,
                tooltip: option.tooltip,
                onPressed: option.enabled
                    ? () => onChanged(option.value)
                    : null,
              ),
            ),
        ],
      ),
    );
  }

  Widget _wrap(Widget child) => expand ? Expanded(child: child) : child;
}

class _SegmentButton extends StatelessWidget {
  const _SegmentButton({
    required this.label,
    required this.selected,
    required this.onPressed,
    this.tooltip,
  });

  final String label;
  final bool selected;
  final VoidCallback? onPressed;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    Widget button = EcPressable(
      sink: false,
      selected: selected,
      semanticLabel: label,
      borderRadius: BorderRadius.circular(EcRadii.rounded),
      onPressed: onPressed,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && onPressed != null;
          return EcSurface(
            duration: EcMotion.of(context, EcMotion.colors),
            curve: EcMotion.colorsCurve,
            decoration: BoxDecoration(
              color: selected
                  ? c.background
                  : c.background.withValues(alpha: 0),
              borderRadius: BorderRadius.circular(EcRadii.rounded),
              boxShadow: selected ? EcTailwind.shadowSm : const [],
            ),
            child: SizedBox(
              height: 28,
              child: Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: EcType.xs.copyWith(
                      color: selected || hovered
                          ? c.foreground
                          : c.mutedForeground,
                    ),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
    if (tooltip != null) button = EcTooltip(message: tooltip!, child: button);
    return EcDisabled(disabled: onPressed == null, opacity: 0.4, child: button);
  }
}

/// `border-t border-border my-3`, between groups inside one section.
class InspectorDivider extends StatelessWidget {
  const InspectorDivider({super.key, this.vertical = 12});

  final double vertical;

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.symmetric(vertical: vertical),
    child: const EcSeparator(),
  );
}

/// `text-[10px] leading-snug text-muted-foreground`: a hint under a control.
class InspectorHint extends StatelessWidget {
  const InspectorHint(this.text, {super.key, this.padding});

  final String text;
  final EdgeInsets? padding;

  @override
  Widget build(BuildContext context) => Padding(
    padding: padding ?? const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
    child: Text(
      text,
      style: EcType.micro.copyWith(
        height: 1.375,
        color: context.ec.colors.mutedForeground,
      ),
    ),
  );
}

/// An On/Off button that reads as a switch (`variant={on ? 'secondary' :
/// 'ghost'}`), the shape panel's idiom.
class OnOffButton extends StatelessWidget {
  const OnOffButton({
    super.key,
    required this.value,
    required this.onChanged,
    this.onLabel = 'On',
    this.offLabel = 'Off',
    this.mixedLabel,
  });

  /// Null is mixed: the button disables.
  final bool? value;
  final ValueChanged<bool> onChanged;
  final String onLabel;
  final String offLabel;
  final String? mixedLabel;

  @override
  Widget build(BuildContext context) => PanelButton(
    expand: true,
    variant: value == true ? EcButtonVariant.secondary : EcButtonVariant.ghost,
    label: value == null
        ? (mixedLabel ?? offLabel)
        : value!
        ? onLabel
        : offLabel,
    onPressed: value == null ? null : () => onChanged(!value!),
  );
}
