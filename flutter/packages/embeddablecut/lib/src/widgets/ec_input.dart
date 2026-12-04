// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/input and textarea: `h-9 rounded-md border
// border-input bg-transparent px-3 py-1 text-base md:text-sm shadow-sm`.
// No focus ring: app.css's `*:focus-visible` rule removes it on the web.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../theme/ec_theme.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';
import 'ec_surface.dart';

/// `text-base md:text-sm`: 16px under Tailwind's `md` breakpoint, where
/// phones would zoom into anything smaller, 14px from it.
TextStyle ecFieldText(BuildContext context) =>
    MediaQuery.sizeOf(context).width < EcTailwind.breakpointMd
    ? EcType.base
    : EcType.sm;

class EcInput extends StatefulWidget {
  const EcInput({
    super.key,
    this.controller,
    this.focusNode,
    this.placeholder,
    this.onChanged,
    this.onSubmitted,
    this.enabled = true,
    this.autofocus = false,
    this.keyboardType,
    this.textInputAction,
    this.obscureText = false,
    this.inputFormatters,
    this.mono = false,
    this.multiline = false,
    this.minLines = 3,
    this.maxLines,
  });

  final TextEditingController? controller;
  final FocusNode? focusNode;
  final String? placeholder;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final bool enabled;
  final bool autofocus;
  final TextInputType? keyboardType;
  final TextInputAction? textInputAction;
  final bool obscureText;
  final List<TextInputFormatter>? inputFormatters;

  /// `font-mono`, for values an editor reads precisely.
  final bool mono;

  /// The textarea: `min-h-[60px] py-2 resize-none`, growing with its text.
  final bool multiline;
  final int minLines;
  final int? maxLines;

  @override
  State<EcInput> createState() => _EcInputState();
}

class _EcInputState extends State<EcInput> {
  TextEditingController? _ownController;

  TextEditingController get _controller =>
      widget.controller ?? (_ownController ??= TextEditingController());

  @override
  void dispose() {
    _ownController?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    var style = ecFieldText(context).copyWith(color: c.foreground);
    if (widget.mono) {
      style = style
          .merge(ecText(style.fontSize!, mono: true))
          .copyWith(fontFeatures: EcType.tabular);
    }
    final field = TextField(
      controller: _controller,
      focusNode: widget.focusNode,
      enabled: widget.enabled,
      autofocus: widget.autofocus,
      keyboardType: widget.multiline
          ? TextInputType.multiline
          : widget.keyboardType,
      textInputAction: widget.textInputAction,
      obscureText: widget.obscureText,
      inputFormatters: widget.inputFormatters,
      onChanged: widget.onChanged,
      onSubmitted: widget.onSubmitted,
      minLines: widget.multiline ? widget.minLines : 1,
      maxLines: widget.multiline ? widget.maxLines : 1,
      style: style,
      cursorColor: c.foreground,
      cursorWidth: 1,
      decoration: InputDecoration.collapsed(
        hintText: widget.placeholder,
        hintStyle: style.copyWith(color: c.mutedForeground),
      ),
    );
    final radius = BorderRadius.circular(ec.radii.md);
    return EcDisabled(
      disabled: !widget.enabled,
      child: EcOuterShadow(
        shadows: EcTailwind.shadowSm,
        borderRadius: radius,
        child: Container(
          height: widget.multiline ? null : 36,
          constraints: widget.multiline
              ? const BoxConstraints(minHeight: 60)
              : null,
          padding: EdgeInsets.symmetric(
            horizontal: 12,
            vertical: widget.multiline ? 8 : 4,
          ),
          alignment: widget.multiline
              ? Alignment.topLeft
              : Alignment.centerLeft,
          decoration: BoxDecoration(
            borderRadius: radius,
            border: Border.all(color: c.input),
          ),
          child: field,
        ),
      ),
    );
  }
}
