// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/dropdown-menu and context-menu: the same menu with two
// label and separator styles. A dropdown opens under its trigger; a context
// menu opens at the pointer, on a right click or, on touch, a long press.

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

sealed class EcMenuEntry {
  const EcMenuEntry();
}

class EcMenuItem extends EcMenuEntry {
  const EcMenuItem({
    required this.label,
    this.icon,
    this.shortcut,
    this.onSelected,
    this.enabled = true,
    this.inset = false,
  });

  final String label;
  final IconData? icon;

  /// Shown at the end, `text-xs tracking-widest text-muted-foreground`.
  final String? shortcut;
  final VoidCallback? onSelected;
  final bool enabled;

  /// `pl-8`, lining up with checkbox items.
  final bool inset;
}

class EcMenuCheckboxItem extends EcMenuEntry {
  const EcMenuCheckboxItem({
    required this.label,
    required this.checked,
    required this.onChanged,
    this.enabled = true,
  });

  final String label;
  final bool checked;
  final ValueChanged<bool> onChanged;
  final bool enabled;
}

class EcMenuLabel extends EcMenuEntry {
  const EcMenuLabel(this.text, {this.inset = false});

  final String text;
  final bool inset;
}

class EcMenuSeparator extends EcMenuEntry {
  const EcMenuSeparator();
}

class EcMenuSub extends EcMenuEntry {
  const EcMenuSub({
    required this.label,
    required this.entries,
    this.icon,
    this.inset = false,
  });

  final String label;
  final IconData? icon;
  final List<EcMenuEntry> entries;
  final bool inset;
}

/// Which of the web's two menus: they differ in labels and separators.
enum EcMenuKind { dropdown, context }

/// Closes a menu and every menu it opened.
const _closeAll = Object();

/// Opens [entries] beside [anchor] (in the navigator overlay's coordinates).
Future<void> showEcMenu({
  required BuildContext context,
  required Rect anchor,
  required List<EcMenuEntry> entries,
  EcMenuKind kind = EcMenuKind.dropdown,
  EcSide side = EcSide.bottom,
  EcAlign align = EcAlign.center,
  double sideOffset = 4,
}) async {
  final navigator = Navigator.of(context);
  await navigator.push<Object?>(
    EcPopupRoute<Object?>(
      anchor: anchor,
      themes: ecCaptureThemes(context, navigator),
      duration: EcMotion.of(context, EcMotion.overlay),
      side: side,
      align: align,
      sideOffset: sideOffset,
      builder: (context) => _MenuPanel(entries: entries, kind: kind),
    ),
  );
}

/// A trigger that opens a dropdown menu under itself.
class EcDropdownMenu extends StatelessWidget {
  const EcDropdownMenu({
    super.key,
    required this.entries,
    required this.trigger,
    this.align = EcAlign.center,
  });

  final List<EcMenuEntry> Function() entries;
  final Widget Function(BuildContext context, VoidCallback open) trigger;
  final EcAlign align;

  @override
  Widget build(BuildContext context) => Builder(
    builder: (anchor) => trigger(
      anchor,
      () => showEcMenu(
        context: anchor,
        anchor: ecAnchorRect(anchor),
        entries: entries(),
        align: align,
      ),
    ),
  );
}

/// Opens a context menu at the pointer: a right click, or a long press on
/// touch.
class EcContextMenu extends StatelessWidget {
  const EcContextMenu({
    super.key,
    required this.entries,
    required this.child,
    this.longPress = true,
  });

  final List<EcMenuEntry> Function() entries;
  final Widget child;

  /// Whether a long press on touch opens it. Off where a long press picks
  /// the thing up instead, and a hold released in place calls [openAt].
  final bool longPress;

  /// Opens [entries] as a context menu at [global].
  static void openAt(
    BuildContext context,
    Offset global,
    List<EcMenuEntry> entries,
  ) => EcContextMenu(
    entries: () => entries,
    child: const SizedBox(),
  )._open(context, global);

  void _open(BuildContext context, Offset global) {
    final navigator = Navigator.of(context);
    final overlay = navigator.overlay!.context.findRenderObject()! as RenderBox;
    showEcMenu(
      context: context,
      anchor: Rect.fromLTWH(
        overlay.globalToLocal(global).dx,
        overlay.globalToLocal(global).dy,
        0,
        0,
      ),
      entries: entries(),
      kind: EcMenuKind.context,
      side: EcSide.right,
      align: EcAlign.start,
      sideOffset: 2,
    );
  }

  @override
  Widget build(BuildContext context) {
    final touch = EcDensity.of(context).isTouch;
    return GestureDetector(
      behavior: HitTestBehavior.translucent,
      onSecondaryTapUp: (details) => _open(context, details.globalPosition),
      onLongPressStart: touch && longPress
          ? (details) {
              HapticFeedback.mediumImpact();
              _open(context, details.globalPosition);
            }
          : null,
      child: child,
    );
  }
}

class _MenuPanel extends StatefulWidget {
  const _MenuPanel({required this.entries, required this.kind});

  final List<EcMenuEntry> entries;
  final EcMenuKind kind;

  @override
  State<_MenuPanel> createState() => _MenuPanelState();
}

class _MenuPanelState extends State<_MenuPanel> {
  final _highlighted = signal<int?>(null);
  final _keys = <int, GlobalKey>{};

  bool _actionable(int i) => switch (widget.entries[i]) {
    EcMenuItem(:final enabled) || EcMenuCheckboxItem(:final enabled) => enabled,
    EcMenuSub() => true,
    _ => false,
  };

  void _move(int step) {
    final count = widget.entries.length;
    var i = _highlighted.value ?? (step > 0 ? -1 : count);
    for (var tries = 0; tries < count; tries++) {
      i = (i + step) % count;
      if (i < 0) i += count;
      if (_actionable(i)) {
        _highlighted.value = i;
        return;
      }
    }
  }

  Future<void> _activate(int i) async {
    final navigator = Navigator.of(context);
    switch (widget.entries[i]) {
      case EcMenuItem(:final onSelected, enabled: true):
        navigator.pop(_closeAll);
        onSelected?.call();
      case EcMenuCheckboxItem(:final checked, :final onChanged, enabled: true):
        navigator.pop(_closeAll);
        onChanged(!checked);
      case EcMenuSub(:final entries):
        final anchor = _keys[i]?.currentContext;
        if (anchor == null) return;
        final result = await navigator.push<Object?>(
          EcPopupRoute<Object?>(
            anchor: ecAnchorRect(anchor, navigator: navigator),
            themes: ecCaptureThemes(context, navigator),
            duration: EcMotion.of(context, EcMotion.overlay),
            side: EcSide.right,
            align: EcAlign.start,
            sideOffset: 0,
            builder: (context) =>
                _MenuPanel(entries: entries, kind: widget.kind),
          ),
        );
        if (identical(result, _closeAll) && mounted) navigator.pop(_closeAll);
      default:
    }
  }

  KeyEventResult _key(FocusNode node, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowDown) {
      _move(1);
    } else if (key == LogicalKeyboardKey.arrowUp) {
      _move(-1);
    } else if (key == LogicalKeyboardKey.home) {
      _highlighted.value = null;
      _move(1);
    } else if (key == LogicalKeyboardKey.end) {
      _highlighted.value = null;
      _move(-1);
    } else if (key == LogicalKeyboardKey.arrowLeft) {
      Navigator.of(context).maybePop();
    } else if (key == LogicalKeyboardKey.enter ||
        key == LogicalKeyboardKey.space ||
        (key == LogicalKeyboardKey.arrowRight &&
            widget.entries[_highlighted.value ?? 0] is EcMenuSub)) {
      final i = _highlighted.value;
      if (i != null) _activate(i);
    } else {
      return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    return Focus(
      autofocus: true,
      onKeyEvent: _key,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minWidth: 128),
        child: EcFloatingSurface(
          padding: const EdgeInsets.all(4),
          child: IntrinsicWidth(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var i = 0; i < widget.entries.length; i++) _entry(ec, i),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _entry(EcTheme ec, int i) {
    final c = ec.colors;
    final context = widget.kind == EcMenuKind.context;
    return switch (widget.entries[i]) {
      EcMenuSeparator() => SizedBox(
        height: 9,
        child: CustomPaint(painter: _Bleed(context ? c.border : c.muted)),
      ),
      EcMenuLabel(:final text, :final inset) =>
        context
            ? Padding(
                padding: EdgeInsets.fromLTRB(inset ? 32 : 8, 4, 8, 4),
                child: Text(
                  text.toUpperCase(),
                  style: ecText(
                    10,
                    weight: 600,
                    height: 1.5,
                    tracking: EcTailwind.trackingWider,
                    color: c.mutedForeground,
                  ),
                ),
              )
            : Padding(
                padding: EdgeInsets.fromLTRB(inset ? 32 : 8, 6, 8, 6),
                child: Text(
                  text,
                  style: EcType.sm.copyWith(
                    fontWeight: FontWeight.w600,
                    fontVariations: const [FontVariation('wght', 600)],
                  ),
                ),
              ),
      EcMenuItem(:final label, :final icon, :final shortcut, :final inset) =>
        _row(
          i,
          leading: icon == null ? null : Icon(icon),
          inset: inset,
          label: label,
          trailing: shortcut == null
              ? null
              : Text(
                  shortcut,
                  style: EcType.xs.copyWith(
                    color: c.mutedForeground,
                    letterSpacing: EcTailwind.trackingWidest * 12,
                  ),
                ),
        ),
      EcMenuCheckboxItem(:final label, :final checked) => _row(
        i,
        checkbox: checked,
        inset: true,
        label: label,
      ),
      EcMenuSub(:final label, :final icon, :final inset) => _row(
        i,
        leading: icon == null ? null : Icon(icon),
        inset: inset,
        label: label,
        trailing: const Icon(LucideIcons.chevronRight),
      ),
    };
  }

  Widget _row(
    int i, {
    required String label,
    Widget? leading,
    Widget? trailing,
    bool inset = false,
    bool? checkbox,
  }) {
    final ec = context.ec;
    final touch = EcDensity.of(context).isTouch;
    final enabled = _actionable(i);
    final key = _keys.putIfAbsent(i, GlobalKey.new);
    final radius = BorderRadius.circular(ec.radii.sm);
    return Opacity(
      key: key,
      opacity: enabled ? 1 : 0.5,
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          onTap: enabled ? () => _activate(i) : null,
          onHover: (hovered) {
            if (hovered && enabled) _highlighted.value = i;
            if (!hovered && _highlighted.value == i) _highlighted.value = null;
          },
          mouseCursor: SystemMouseCursors.basic,
          borderRadius: radius,
          overlayColor: const WidgetStatePropertyAll(Color(0x00000000)),
          child: SignalBuilder(
            builder: (context) {
              final lit = _highlighted.value == i;
              final foreground = lit
                  ? ec.colors.accentForeground
                  : ec.colors.popoverForeground;
              return Ink(
                decoration: BoxDecoration(
                  color: lit ? ec.colors.accent : null,
                  borderRadius: radius,
                ),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    minHeight: touch ? EcDensity.touchTarget : 0,
                  ),
                  child: Padding(
                    padding: EdgeInsets.fromLTRB(
                      inset || checkbox != null ? 32 : 8,
                      6,
                      8,
                      6,
                    ),
                    child: IconTheme.merge(
                      data: IconThemeData(size: 16, color: foreground),
                      child: DefaultTextStyle(
                        style: EcType.sm.copyWith(color: foreground),
                        child: Stack(
                          clipBehavior: Clip.none,
                          alignment: Alignment.centerLeft,
                          children: [
                            if (checkbox == true)
                              const Positioned(
                                left: -25,
                                child: Icon(LucideIcons.check),
                              ),
                            Row(
                              spacing: 8,
                              children: [
                                ?leading,
                                Expanded(
                                  child: Text(
                                    label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                ?trailing,
                              ],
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
        ),
      ),
    );
  }
}

/// `-mx-1 my-1 h-px`: a line across the menu's padding, edge to edge.
class _Bleed extends CustomPainter {
  const _Bleed(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) => canvas.drawRect(
    Rect.fromLTWH(-4, (size.height - 1) / 2, size.width + 8, 1),
    Paint()..color = color,
  );

  @override
  bool shouldRepaint(_Bleed old) => old.color != color;
}
