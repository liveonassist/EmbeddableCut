// SPDX-License-Identifier: MIT
//
// ui/src/shared/ui/property-controls/number-input.svelte: the inspector's
// compact number field. Drag its label or unit sideways to scrub (Shift for a
// tenth of a step), wheel over it to step, type to set; arrows step, Shift
// arrows ten steps, Enter commits, Escape reverts. A null value is "Mixed",
// a multi-selection's differing values.
//
// On touch the whole field scrubs: a horizontal drag scrubs and a tap starts
// typing, since a finger can't aim at a 10px label.

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../layout/window.dart';
import '../theme/ec_theme.dart';
import '../theme/motion.dart';
import '../theme/type.dart';
import 'ec_surface.dart';
import 'ec_tooltip.dart';

class EcNumberField extends StatefulWidget {
  const EcNumberField({
    super.key,
    required this.value,
    required this.onChanged,
    this.onLiveChange,
    this.label,
    this.unit,
    this.min,
    this.max,
    this.step = 1,
    this.format,
    this.parse,
    this.enabled = true,
    this.scrub = true,
    this.placeholder,
    this.unitWidth = 20,
    this.onUnitTap,
    this.unitTooltip,
  });

  /// Null shows "Mixed".
  final double? value;

  /// The committed value: on Enter, blur, a step, or the end of a scrub.
  final ValueChanged<double> onChanged;

  /// Each value while scrubbing, at most once a frame; [onChanged] without it.
  final ValueChanged<double>? onLiveChange;
  final String? label;
  final String? unit;
  final double? min;
  final double? max;
  final double step;
  final String Function(double value)? format;
  final double? Function(String text)? parse;
  final bool enabled;
  final bool scrub;
  final String? placeholder;

  /// The unit's width, so fields with different units line up.
  final double unitWidth;

  /// Makes the unit a button, for a unit that switches (frames ⇄ seconds).
  final VoidCallback? onUnitTap;
  final String? unitTooltip;

  /// The web throttles live changes to one per 16ms.
  static const liveInterval = Duration(milliseconds: 16);

  @override
  State<EcNumberField> createState() => _EcNumberFieldState();
}

class _EcNumberFieldState extends State<EcNumberField> {
  late final _controller = TextEditingController(text: _display());
  final _focus = FocusNode();
  final _focused = signal(false);
  final _scrubbing = signal(false);
  final _sinceLive = Stopwatch();
  double _scrubStart = 0;
  double _scrubFrom = 0;
  double? _scrubValue;

  @override
  void didUpdateWidget(EcNumberField old) {
    super.didUpdateWidget(old);
    if (!_focus.hasFocus && !_scrubbing.value) _controller.text = _display();
  }

  @override
  void dispose() {
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  double _clamp(double v) {
    var r = v;
    if (widget.min != null && r < widget.min!) r = widget.min!;
    if (widget.max != null && r > widget.max!) r = widget.max!;
    return r;
  }

  String _format(double v) =>
      widget.format?.call(v) ??
      (widget.step >= 1 ? '${v.round()}' : v.toStringAsFixed(2));

  String _display() => widget.value == null ? '' : _format(widget.value!);

  void _commit() {
    final raw = _controller.text;
    final parsed = widget.parse?.call(raw) ?? double.tryParse(raw.trim());
    if (parsed == null || parsed.isNaN) {
      _controller.text = _display();
      return;
    }
    final v = _clamp(parsed);
    _controller.text = _format(v);
    widget.onChanged(v);
  }

  void _stepBy(int steps) {
    final v = _clamp((widget.value ?? 0) + steps * widget.step);
    _controller.text = _format(v);
    widget.onChanged(v);
  }

  bool get _canScrub => widget.scrub && widget.enabled;

  void _scrubBegin(double x) {
    if (!_canScrub) return;
    _scrubStart = x;
    _scrubFrom = widget.value ?? 0;
    _scrubValue = _scrubFrom;
    _sinceLive
      ..reset()
      ..start();
    _scrubbing.value = true;
  }

  void _scrubMove(double x) {
    if (!_scrubbing.value) return;
    final fine = HardwareKeyboard.instance.isShiftPressed ? 0.1 : 1.0;
    final v = _clamp(_scrubFrom + (x - _scrubStart) * fine * widget.step);
    _scrubValue = v;
    _controller.text = _format(v);
    final live = widget.onLiveChange;
    if (live != null && _sinceLive.elapsed >= EcNumberField.liveInterval) {
      _sinceLive
        ..reset()
        ..start();
      live(v);
    }
  }

  void _scrubEnd() {
    if (!_scrubbing.value) return;
    final v = _scrubValue;
    _scrubbing.value = false;
    _scrubValue = null;
    if (v != null) widget.onChanged(v);
    FocusManager.instance.primaryFocus?.unfocus();
  }

  void _wheel(PointerSignalEvent event) {
    if (!widget.enabled || _focus.hasFocus || event is! PointerScrollEvent) {
      return;
    }
    GestureBinding.instance.pointerSignalResolver.register(event, (event) {
      final scroll = event as PointerScrollEvent;
      final fine = HardwareKeyboard.instance.isShiftPressed ? 0.1 : 1.0;
      final direction = scroll.scrollDelta.dy < 0 ? 1 : -1;
      final v = _clamp((widget.value ?? 0) + direction * widget.step * fine);
      _controller.text = _format(v);
      widget.onChanged(v);
    });
  }

  /// A part of the field a pointer scrubs from: the label and the unit.
  Widget _scrubZone(Widget child) => Listener(
    behavior: HitTestBehavior.opaque,
    onPointerDown: (e) => _scrubBegin(e.position.dx),
    onPointerMove: (e) => _scrubMove(e.position.dx),
    onPointerUp: (_) => _scrubEnd(),
    onPointerCancel: (_) => _scrubEnd(),
    child: child,
  );

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = EcDensity.of(context).isTouch;
    final mixed = widget.value == null;
    final micro = EcType.micro.copyWith(color: c.mutedForeground);
    final text = ecText(
      12,
      mono: true,
      height: 16 / 12,
      features: EcType.tabular,
      color: mixed ? c.mutedForeground : c.foreground,
      style: mixed ? FontStyle.italic : null,
    );

    Widget input = Shortcuts(
      shortcuts: {
        const SingleActivator(LogicalKeyboardKey.arrowUp): const _StepIntent(1),
        const SingleActivator(LogicalKeyboardKey.arrowDown): const _StepIntent(
          -1,
        ),
        const SingleActivator(LogicalKeyboardKey.arrowUp, shift: true):
            const _StepIntent(10),
        const SingleActivator(LogicalKeyboardKey.arrowDown, shift: true):
            const _StepIntent(-10),
        const SingleActivator(LogicalKeyboardKey.escape): const _RevertIntent(),
      },
      child: Actions(
        actions: {
          _StepIntent: CallbackAction<_StepIntent>(
            onInvoke: (intent) => _stepBy(intent.steps),
          ),
          _RevertIntent: CallbackAction<_RevertIntent>(
            onInvoke: (_) {
              _controller.text = _display();
              _focus.unfocus();
              return null;
            },
          ),
        },
        child: Focus(
          onFocusChange: (focused) {
            _focused.value = focused;
            if (!focused) _commit();
          },
          child: TextField(
            controller: _controller,
            focusNode: _focus,
            enabled: widget.enabled,
            style: text,
            cursorColor: c.foreground,
            cursorWidth: 1,
            keyboardType: const TextInputType.numberWithOptions(
              decimal: true,
              signed: true,
            ),
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _focus.unfocus(),
            decoration: InputDecoration.collapsed(
              hintText: mixed ? 'Mixed' : widget.placeholder,
              hintStyle: text.copyWith(
                color: (mixed ? c.mutedForeground : c.foreground).withValues(
                  alpha: 0.5,
                ),
              ),
            ),
          ),
        ),
      ),
    );
    input = Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: input,
    );

    Widget? label = widget.label == null
        ? null
        : Padding(
            padding: const EdgeInsets.only(left: 8, right: 4),
            child: Text(widget.label!, style: micro),
          );
    Widget unitBox(Color color) => ConstrainedBox(
      constraints: BoxConstraints(minWidth: widget.unitWidth),
      child: Padding(
        padding: EdgeInsets.only(
          left: widget.onUnitTap == null ? 0 : 4,
          right: 8,
        ),
        child: Text(
          widget.unit!,
          style: micro.copyWith(color: color),
          textAlign: TextAlign.right,
        ),
      ),
    );
    Widget? unit;
    if (widget.unit != null && widget.onUnitTap != null) {
      unit = _UnitButton(
        onTap: widget.enabled ? widget.onUnitTap! : null,
        tooltip: widget.unitTooltip,
        builder: (hovered) =>
            unitBox(hovered ? c.foreground : c.mutedForeground),
      );
    } else if (widget.unit != null) {
      unit = unitBox(c.mutedForeground);
    }
    if (unit != null && widget.onUnitTap == null && !touch) {
      unit = MouseRegion(
        cursor: _canScrub
            ? SystemMouseCursors.resizeLeftRight
            : MouseCursor.defer,
        child: _scrubZone(unit),
      );
    }
    if (label != null && !touch) {
      label = MouseRegion(
        cursor: _canScrub
            ? SystemMouseCursors.resizeLeftRight
            : MouseCursor.defer,
        child: _scrubZone(label),
      );
    }

    final plain = Row(
      children: [
        ?label,
        Expanded(child: input),
        ?unit,
      ],
    );
    var row = plain as Widget;
    if (touch) {
      row = SignalBuilder(
        builder: (context) {
          if (_focused.value) return plain;
          return GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: widget.enabled
                ? () {
                    _focus.requestFocus();
                    _controller.selection = TextSelection(
                      baseOffset: 0,
                      extentOffset: _controller.text.length,
                    );
                  }
                : null,
            onHorizontalDragStart: _canScrub
                ? (d) => _scrubBegin(d.globalPosition.dx)
                : null,
            onHorizontalDragUpdate: _canScrub
                ? (d) => _scrubMove(d.globalPosition.dx)
                : null,
            onHorizontalDragEnd: _canScrub ? (_) => _scrubEnd() : null,
            onHorizontalDragCancel: _canScrub ? _scrubEnd : null,
            child: IgnorePointer(child: plain),
          );
        },
      );
    }

    final radius = BorderRadius.circular(ec.radii.md);
    final duration = EcMotion.of(context, EcMotion.colors);
    return EcDisabled(
      disabled: !widget.enabled,
      child: Listener(
        onPointerSignal: _wheel,
        child: SignalBuilder(
          builder: (context) {
            final lit = _focused.value || _scrubbing.value;
            return AnimatedContainer(
              duration: duration,
              curve: EcMotion.colorsCurve,
              height: 28,
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                color: c.secondary,
                borderRadius: radius,
                border: Border.all(color: lit ? c.ring : c.input),
                boxShadow: lit
                    ? [BoxShadow(color: c.ring, spreadRadius: 1)]
                    : null,
              ),
              child: row,
            );
          },
        ),
      ),
    );
  }
}

class _StepIntent extends Intent {
  const _StepIntent(this.steps);

  final int steps;
}

class _RevertIntent extends Intent {
  const _RevertIntent();
}

/// The switchable unit: `cursor-pointer hover:text-foreground`.
class _UnitButton extends StatefulWidget {
  const _UnitButton({required this.onTap, required this.builder, this.tooltip});

  final VoidCallback? onTap;
  final String? tooltip;
  final Widget Function(bool hovered) builder;

  @override
  State<_UnitButton> createState() => _UnitButtonState();
}

class _UnitButtonState extends State<_UnitButton> {
  final _hovered = signal(false);

  @override
  Widget build(BuildContext context) {
    Widget button = Semantics(
      button: true,
      label: widget.tooltip,
      child: MouseRegion(
        cursor: widget.onTap == null
            ? SystemMouseCursors.forbidden
            : SystemMouseCursors.click,
        onEnter: (_) => _hovered.value = true,
        onExit: (_) => _hovered.value = false,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onTap,
          child: SignalBuilder(
            builder: (context) => widget.builder(_hovered.value),
          ),
        ),
      ),
    );
    if (widget.tooltip != null) {
      button = EcTooltip(message: widget.tooltip!, child: button);
    }
    return button;
  }
}
