// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';

/// The inspector's `NumberInput`: the kit's field, holding what the user
/// set until the engine's value arrives, so a committed number never
/// flickers back for the frame the round trip takes.
class NumberInput extends StatefulWidget {
  const NumberInput({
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
    this.unitWidth = 20,
    this.onUnitTap,
    this.unitTooltip,
  });

  /// Null is "Mixed".
  final double? value;
  final ValueChanged<double> onChanged;
  final ValueChanged<double>? onLiveChange;
  final String? label;
  final String? unit;
  final double? min;
  final double? max;
  final double step;
  final String Function(double value)? format;
  final double? Function(String text)? parse;
  final bool enabled;
  final double unitWidth;
  final VoidCallback? onUnitTap;
  final String? unitTooltip;

  @override
  State<NumberInput> createState() => _NumberInputState();
}

class _NumberInputState extends State<NumberInput> {
  final _pending = signal<double?>(null);

  @override
  void didUpdateWidget(NumberInput old) {
    super.didUpdateWidget(old);
    final pending = _pending.peek();
    if (pending != null &&
        (widget.value == pending || old.value != widget.value)) {
      _pending.value = null;
    }
  }

  @override
  Widget build(BuildContext context) => SignalBuilder(
    builder: (context) => EcNumberField(
      value: _pending.value ?? widget.value,
      onChanged: (value) {
        _pending.value = value;
        widget.onChanged(value);
      },
      onLiveChange: widget.onLiveChange,
      label: widget.label,
      unit: widget.unit,
      min: widget.min,
      max: widget.max,
      step: widget.step,
      format: widget.format,
      parse: widget.parse,
      enabled: widget.enabled,
      unitWidth: widget.unitWidth,
      onUnitTap: widget.onUnitTap,
      unitTooltip: widget.unitTooltip,
    ),
  );
}
