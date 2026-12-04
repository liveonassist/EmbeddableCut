// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/scroll-area: a `w-2.5 p-[1px] border-l-transparent`
// scrollbar with a `rounded-full bg-border` thumb, shown while the pointer is
// over the area and for 600ms after (bits-ui's `type="hover"`). On touch it
// shows while scrolling, as an overlay scrollbar does.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../layout/window.dart';
import '../theme/ec_theme.dart';

class EcScrollArea extends StatefulWidget {
  const EcScrollArea({
    super.key,
    required this.child,
    this.controller,
    this.axis = Axis.vertical,
    this.padding,
  });

  final Widget child;
  final ScrollController? controller;
  final Axis axis;
  final EdgeInsets? padding;

  @override
  State<EcScrollArea> createState() => _EcScrollAreaState();
}

class _EcScrollAreaState extends State<EcScrollArea> {
  final _hovered = signal(false);
  ScrollController? _own;

  ScrollController get _controller =>
      widget.controller ?? (_own ??= ScrollController());

  @override
  void dispose() {
    _own?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final touch = EcDensity.of(context).isTouch;
    final thumb = context.ec.colors.border;
    final view = SingleChildScrollView(
      controller: _controller,
      scrollDirection: widget.axis,
      padding: widget.padding,
      child: widget.child,
    );
    // The scrollbar is 10px with a 1px border on its inner side and 1px of
    // padding: a 7px thumb, 1px from the edge.
    Widget bar(bool visible) => ScrollConfiguration(
      behavior: ScrollConfiguration.of(context).copyWith(scrollbars: false),
      child: RawScrollbar(
        controller: _controller,
        thumbVisibility: visible,
        thickness: 7,
        crossAxisMargin: 1,
        mainAxisMargin: 1,
        radius: const Radius.circular(999),
        thumbColor: thumb,
        timeToFade: const Duration(milliseconds: 600),
        child: view,
      ),
    );
    if (touch) return bar(false);
    return MouseRegion(
      onEnter: (_) => _hovered.value = true,
      onExit: (_) => _hovered.value = false,
      child: SignalBuilder(builder: (context) => bar(_hovered.value)),
    );
  }
}
