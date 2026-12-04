// SPDX-License-Identifier: MIT
//
// The sidebar's searchable, grouped pickers: the effect picker
// (effects-section.svelte), the transition preset picker (transition-panel)
// and grouped selects (the blend modes): a `bg-popover` panel, a search
// field, group titles and `text-xs` rows that light `bg-accent`. On a phone
// it's a sheet, with rows a finger can take.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import 'inspector_widgets.dart';

@immutable
class PickerOption<T> {
  const PickerOption(
    this.value,
    this.label, {
    this.search,
    this.leading,
    this.trailing,
  });

  final T value;
  final String label;

  /// What a query matches, lowercased; the label when null.
  final String? search;
  final Widget? leading;

  /// A row action at the right (a user preset's delete).
  final Widget? trailing;
}

@immutable
class PickerGroup<T> {
  const PickerGroup(this.title, this.options);

  final String? title;
  final List<PickerOption<T>> options;
}

/// Opens the picker beside [anchor] and completes with what was picked.
Future<T?> showPicker<T>({
  required BuildContext anchor,
  required List<PickerGroup<T>> groups,
  T? selected,
  String? searchHint,
  String? emptyText,
  double? width,
  double maxHeight = 420,
  bool smallTitles = false,
}) {
  final box = anchor.findRenderObject() as RenderBox?;
  return showEcPopover<T>(
    anchor: anchor,
    align: EcAlign.start,
    padding: EdgeInsets.zero,
    width: width ?? box?.size.width,
    builder: (context) => _PickerPanel<T>(
      groups: groups,
      selected: selected,
      searchHint: searchHint,
      emptyText: emptyText,
      maxHeight: maxHeight,
      smallTitles: smallTitles,
    ),
  );
}

class _PickerPanel<T> extends StatefulWidget {
  const _PickerPanel({
    required this.groups,
    required this.selected,
    required this.searchHint,
    required this.emptyText,
    required this.maxHeight,
    required this.smallTitles,
  });

  final List<PickerGroup<T>> groups;
  final T? selected;
  final String? searchHint;
  final String? emptyText;
  final double maxHeight;
  final bool smallTitles;

  @override
  State<_PickerPanel<T>> createState() => _PickerPanelState<T>();
}

class _PickerPanelState<T> extends State<_PickerPanel<T>> {
  final _query = signal('');
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final touch = context.density.isTouch;
    final sheet = context.prefersSheets;
    return SignalBuilder(
      builder: (context) {
        final query = _query.value.trim().toLowerCase();
        final groups = [
          for (final group in widget.groups)
            PickerGroup(group.title, [
              for (final option in group.options)
                if (query.isEmpty ||
                    (option.search ?? option.label.toLowerCase()).contains(
                      query,
                    ))
                  option,
            ]),
        ].where((group) => group.options.isNotEmpty).toList();
        final rows = <Widget>[];
        for (var i = 0; i < groups.length; i++) {
          final group = groups[i];
          if (i > 0) {
            rows.add(
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: SizedBox(height: 1, child: ColoredBox(color: c.muted)),
              ),
            );
          }
          if (group.title != null) {
            rows.add(
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                child: Text(
                  group.title!,
                  style: (widget.smallTitles ? EcType.micro : EcType.xs)
                      .copyWith(
                        color: c.mutedForeground,
                        fontWeight: widget.smallTitles ? null : FontWeight.w500,
                        fontVariations: widget.smallTitles
                            ? null
                            : const [FontVariation('wght', 500)],
                      ),
                ),
              ),
            );
          }
          for (final option in group.options) {
            rows.add(
              _PickerRow(
                option: option,
                selected: option.value == widget.selected,
                height: touch ? 44 : 28,
                onPressed: () => Navigator.of(context).pop(option.value),
              ),
            );
          }
        }
        if (rows.isEmpty) {
          rows.add(
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 8),
              child: Text(
                widget.emptyText ?? '',
                textAlign: TextAlign.center,
                style: inspectorLabel(context),
              ),
            ),
          );
        }
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (widget.searchHint != null)
              Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(
                  border: Border(bottom: BorderSide(color: c.border)),
                ),
                child: _SearchField(
                  controller: _controller,
                  hint: widget.searchHint!,
                  autofocus: !touch,
                  onChanged: (text) => _query.value = text,
                ),
              ),
            ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: sheet
                    ? MediaQuery.sizeOf(context).height * 0.6
                    : widget.maxHeight,
              ),
              child: EcScrollArea(
                padding: const EdgeInsets.all(4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: rows,
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

class _SearchField extends StatelessWidget {
  const _SearchField({
    required this.controller,
    required this.hint,
    required this.onChanged,
    this.autofocus = false,
  });

  final TextEditingController controller;
  final String hint;
  final ValueChanged<String> onChanged;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final style = EcType.xs.copyWith(color: c.foreground);
    return Container(
      height: 28,
      padding: const EdgeInsets.only(left: 8, right: 8),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(ec.radii.sm),
        border: Border.all(color: c.input),
      ),
      child: Row(
        spacing: 6,
        children: [
          Icon(LucideIcons.search, size: 14, color: c.mutedForeground),
          Expanded(
            child: TextField(
              controller: controller,
              autofocus: autofocus,
              onChanged: onChanged,
              style: style,
              cursorColor: c.foreground,
              cursorWidth: 1,
              decoration: InputDecoration.collapsed(
                hintText: hint,
                hintStyle: style.copyWith(color: c.mutedForeground),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _PickerRow<T> extends StatelessWidget {
  const _PickerRow({
    required this.option,
    required this.selected,
    required this.onPressed,
    required this.height,
  });

  final PickerOption<T> option;
  final bool selected;
  final VoidCallback onPressed;
  final double height;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final radius = BorderRadius.circular(context.ec.radii.sm);
    return EcPressable(
      sink: false,
      selected: selected,
      semanticLabel: option.label,
      borderRadius: radius,
      onPressed: onPressed,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final lit = interaction.hovered.value || selected;
          final foreground = lit ? c.accentForeground : c.popoverForeground;
          return Container(
            height: height,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            decoration: BoxDecoration(
              color: lit ? c.accent : c.accent.withValues(alpha: 0),
              borderRadius: radius,
            ),
            child: Row(
              spacing: 8,
              children: [
                ?option.leading,
                Expanded(
                  child: Text(
                    option.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: EcType.xs.copyWith(color: foreground),
                  ),
                ),
                ?option.trailing,
              ],
            ),
          );
        },
      ),
    );
  }
}

/// A picker's trigger: `variant="outline" h-7 justify-between px-2 text-xs`
/// with the value and a faint chevron, as the transition preset's.
class PickerTrigger extends StatelessWidget {
  const PickerTrigger({
    super.key,
    required this.label,
    required this.onPressed,
    this.icon = LucideIcons.chevronDown,
    this.muted = false,
  });

  final String label;
  final VoidCallback? onPressed;
  final IconData icon;

  /// A placeholder, not a value.
  final bool muted;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return PanelButton(
      onPressed: onPressed,
      expand: true,
      padding: 8,
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: EcType.xs.copyWith(
                color: muted ? c.mutedForeground : null,
              ),
            ),
          ),
          const SizedBox(width: 8),
          Icon(icon, size: 14, color: c.foreground.withValues(alpha: 0.5)),
        ],
      ),
    );
  }
}

/// A select with grouped options (`SelectGroup` + `SelectLabel`), drawn as
/// the kit's select trigger at `h-7 text-xs`.
class GroupedSelect<T> extends StatelessWidget {
  const GroupedSelect({
    super.key,
    required this.groups,
    required this.value,
    required this.onChanged,
    this.placeholder,
  });

  final List<PickerGroup<T>> groups;
  final T? value;
  final ValueChanged<T>? onChanged;
  final String? placeholder;

  @override
  Widget build(BuildContext context) {
    String? label;
    for (final group in groups) {
      for (final option in group.options) {
        if (option.value == value) label = option.label;
      }
    }
    return Builder(
      builder: (anchor) => _SelectTrigger(
        label: label ?? placeholder ?? '',
        muted: label == null,
        onPressed: onChanged == null
            ? null
            : () async {
                final picked = await showPicker<T>(
                  anchor: anchor,
                  groups: groups,
                  selected: value,
                  smallTitles: true,
                  maxHeight: 384,
                );
                if (picked != null && picked != value) onChanged!(picked);
              },
      ),
    );
  }
}

class _SelectTrigger extends StatelessWidget {
  const _SelectTrigger({
    required this.label,
    required this.onPressed,
    this.muted = false,
  });

  final String label;
  final VoidCallback? onPressed;
  final bool muted;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final radius = BorderRadius.circular(ec.radii.md);
    return EcDisabled(
      disabled: onPressed == null,
      child: EcPressable(
        sink: false,
        semanticLabel: label,
        borderRadius: radius,
        onPressed: onPressed,
        builder: (context, _) => EcOuterShadow(
          shadows: EcTailwind.shadowSm,
          borderRadius: radius,
          child: Container(
            height: 28,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(
              borderRadius: radius,
              border: Border.all(color: c.input),
            ),
            child: Row(
              spacing: 8,
              children: [
                Expanded(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: EcType.xs.copyWith(
                      color: muted ? c.mutedForeground : c.foreground,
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
    );
  }
}
