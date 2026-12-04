// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/select: a `h-9 rounded-md border-input bg-transparent
// px-3 py-2 text-sm shadow-sm` trigger with a 50% chevron, opening a menu at
// least as wide as itself, 4px below (`translate-y-1`), its value checked at
// the right. On a compact touch window the options open in a sheet.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../layout/window.dart';
import '../theme/ec_theme.dart';
import '../theme/lucide.g.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';
import 'ec_overlay.dart';
import 'ec_press.dart';
import 'ec_surface.dart';

class EcSelectOption<T> {
  const EcSelectOption(
    this.value,
    this.label, {
    this.icon,
    this.enabled = true,
  });

  final T value;
  final String label;
  final IconData? icon;
  final bool enabled;
}

class EcSelect<T> extends StatefulWidget {
  const EcSelect({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
    this.placeholder,
    this.label,
    this.height = 36,
    this.small = false,
  });

  final T? value;
  final List<EcSelectOption<T>> options;

  /// Null disables the select.
  final ValueChanged<T>? onChanged;
  final String? placeholder;

  /// A `SelectLabel` heading the options, and the sheet's title.
  final String? label;

  /// The trigger's height: the editor often sets `h-8` or `h-7`.
  final double height;

  /// `text-xs` in the trigger, as the inspector's selects set it.
  final bool small;

  @override
  State<EcSelect<T>> createState() => _EcSelectState<T>();
}

class _EcSelectState<T> extends State<EcSelect<T>> {
  /// Radix's `focus:ring-1`: the trigger keeps a ring while it holds focus
  /// from a click, as `:focus-visible` (which app.css strips) doesn't match.
  final _ringed = signal(false);
  final _focus = FocusNode();

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  EcSelectOption<T>? get _selected {
    for (final option in widget.options) {
      if (option.value == widget.value) return option;
    }
    return null;
  }

  Future<void> _open(BuildContext anchor) async {
    final T? picked;
    if (anchor.prefersSheets) {
      picked = await showEcSheet<T>(
        context: anchor,
        title: widget.label ?? widget.placeholder,
        builder: (context) =>
            _SheetOptions(options: widget.options, selected: widget.value),
      );
    } else {
      final navigator = Navigator.of(anchor);
      picked = await navigator.push<T>(
        EcPopupRoute<T>(
          anchor: ecAnchorRect(anchor, navigator: navigator),
          themes: ecCaptureThemes(anchor, navigator),
          duration: EcMotion.of(anchor, EcMotion.overlay),
          side: EcSide.bottom,
          align: EcAlign.start,
          sideOffset: 4,
          minWidth: 128,
          matchAnchorWidth: true,
          builder: (context) => _MenuOptions(
            options: widget.options,
            selected: widget.value,
            label: widget.label,
          ),
        ),
      );
      if (mounted) {
        _focus.requestFocus();
        _ringed.value = true;
      }
    }
    if (picked != null && picked != widget.value) {
      widget.onChanged?.call(picked);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final enabled = widget.onChanged != null;
    final selected = _selected;
    final text = widget.small ? EcType.xs : EcType.sm;
    final radius = BorderRadius.circular(ec.radii.md);
    return EcDisabled(
      disabled: !enabled,
      child: Focus(
        onFocusChange: (focused) {
          if (!focused) _ringed.value = false;
        },
        child: Builder(
          builder: (anchor) => EcPressable(
            sink: false,
            focusNode: _focus,
            semanticLabel: selected?.label ?? widget.placeholder,
            borderRadius: radius,
            onPressed: enabled ? () => _open(anchor) : null,
            builder: (context, _) => SignalBuilder(
              builder: (context) => EcOuterShadow(
                shadows: [
                  ...EcTailwind.shadowSm,
                  if (_ringed.value) BoxShadow(color: c.ring, spreadRadius: 1),
                ],
                borderRadius: radius,
                child: Container(
                  height: widget.height,
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  decoration: BoxDecoration(
                    borderRadius: radius,
                    border: Border.all(color: c.input),
                  ),
                  child: Row(
                    spacing: 8,
                    children: [
                      if (selected?.icon != null)
                        Icon(selected!.icon, size: 16, color: c.foreground),
                      Expanded(
                        child: Text(
                          selected?.label ?? widget.placeholder ?? '',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: text.copyWith(
                            color: selected == null
                                ? c.mutedForeground
                                : c.foreground,
                          ),
                        ),
                      ),
                      Icon(
                        LucideIcons.chevronDown,
                        size: 16,
                        color: c.foreground.withValues(alpha: 0.5),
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
  }
}

/// The open select: `p-1` options, `py-1.5 pl-2 pr-8 text-sm rounded-sm`,
/// highlighted `bg-accent`, the chosen one checked at `right-2`.
class _MenuOptions<T> extends StatefulWidget {
  const _MenuOptions({required this.options, this.selected, this.label});

  final List<EcSelectOption<T>> options;
  final T? selected;
  final String? label;

  @override
  State<_MenuOptions<T>> createState() => _MenuOptionsState<T>();
}

class _MenuOptionsState<T> extends State<_MenuOptions<T>> {
  late final _highlighted = signal<int?>(
    widget.options.indexWhere((o) => o.value == widget.selected),
  );

  void _move(int step) {
    final n = widget.options.length;
    var i = _highlighted.value ?? -1;
    for (var tries = 0; tries < n; tries++) {
      i = (i + step + n) % n;
      if (widget.options[i].enabled) {
        _highlighted.value = i;
        return;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = EcDensity.of(context).isTouch;
    return Shortcuts(
      shortcuts: const {
        SingleActivator(LogicalKeyboardKey.arrowDown): _Move(1),
        SingleActivator(LogicalKeyboardKey.arrowUp): _Move(-1),
      },
      child: Actions(
        actions: {
          _Move: CallbackAction<_Move>(onInvoke: (i) => _move(i.step)),
          ActivateIntent: CallbackAction<ActivateIntent>(
            onInvoke: (_) {
              final i = _highlighted.value;
              if (i != null && i >= 0) {
                Navigator.of(context).pop(widget.options[i].value);
              }
              return null;
            },
          ),
        },
        child: Focus(
          autofocus: true,
          child: EcFloatingSurface(
            padding: const EdgeInsets.all(4),
            child: IntrinsicWidth(
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (widget.label != null)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 6,
                        ),
                        child: Text(
                          widget.label!,
                          style: ecText(14, weight: 600, height: 20 / 14),
                        ),
                      ),
                    for (var i = 0; i < widget.options.length; i++)
                      _option(context, i, c, ec, touch),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _option(
    BuildContext context,
    int i,
    EcColors c,
    EcTheme ec,
    bool touch,
  ) {
    final option = widget.options[i];
    final radius = BorderRadius.circular(ec.radii.sm);
    return Opacity(
      opacity: option.enabled ? 1 : 0.5,
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          borderRadius: radius,
          mouseCursor: SystemMouseCursors.basic,
          overlayColor: const WidgetStatePropertyAll(Color(0x00000000)),
          onTap: option.enabled
              ? () => Navigator.of(context).pop(option.value)
              : null,
          onHover: (hovered) {
            if (hovered && option.enabled) _highlighted.value = i;
          },
          child: SignalBuilder(
            builder: (context) {
              final lit = _highlighted.value == i;
              final foreground = lit ? c.accentForeground : c.popoverForeground;
              return Ink(
                decoration: BoxDecoration(
                  color: lit ? c.accent : null,
                  borderRadius: radius,
                ),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    minHeight: touch ? EcDensity.touchTarget : 0,
                  ),
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(8, 6, 32, 6),
                    child: Stack(
                      clipBehavior: Clip.none,
                      alignment: Alignment.centerLeft,
                      children: [
                        Row(
                          spacing: 8,
                          children: [
                            if (option.icon != null)
                              Icon(option.icon, size: 16, color: foreground),
                            Flexible(
                              child: Text(
                                option.label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: EcType.sm.copyWith(color: foreground),
                              ),
                            ),
                          ],
                        ),
                        if (option.value == widget.selected)
                          Positioned(
                            right: -25,
                            child: Icon(
                              LucideIcons.check,
                              size: 16,
                              color: foreground,
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}

class _Move extends Intent {
  const _Move(this.step);

  final int step;
}

/// The options in a sheet: rows a finger can hit, the chosen one checked.
class _SheetOptions<T> extends StatelessWidget {
  const _SheetOptions({required this.options, this.selected});

  final List<EcSelectOption<T>> options;
  final T? selected;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return ListView(
      shrinkWrap: true,
      padding: const EdgeInsets.only(bottom: 8),
      children: [
        for (final option in options)
          Opacity(
            opacity: option.enabled ? 1 : 0.5,
            child: InkWell(
              onTap: option.enabled
                  ? () => Navigator.of(context).pop(option.value)
                  : null,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 48),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Row(
                    spacing: 12,
                    children: [
                      if (option.icon != null)
                        Icon(option.icon, size: 16, color: c.foreground),
                      Expanded(
                        child: Text(
                          option.label,
                          style: EcType.base.copyWith(color: c.foreground),
                        ),
                      ),
                      if (option.value == selected)
                        Icon(LucideIcons.check, size: 16, color: c.primary),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}
