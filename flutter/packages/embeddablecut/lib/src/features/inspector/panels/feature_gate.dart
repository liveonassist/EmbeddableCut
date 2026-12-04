// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../editor_scope.dart';
import '../../../host/customization.dart';
import '../../../models/timeline.dart';

/// `<Feature id>`: a built-in piece a host can switch off. Hidden, nothing
/// draws; locked, it draws dimmed and takes no input.
class FeatureGate extends StatelessWidget {
  const FeatureGate({
    super.key,
    required this.id,
    required this.child,
    this.items = const [],
  });

  final String id;
  final List<TimelineItem> items;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final features = context.services<EditorCustomization>().features;
    return SignalBuilder(
      builder: (context) => switch (features.value.mode(id, items: items)) {
        FeatureMode.on => child,
        FeatureMode.hidden => const SizedBox.shrink(),
        FeatureMode.locked => Semantics(
          enabled: false,
          child: IgnorePointer(child: Opacity(opacity: 0.5, child: child)),
        ),
      },
    );
  }
}

/// One thing while a feature is on, another while a host hides or locks it:
/// the frame rate's select, read-only text when it can't change.
class FeatureGateSwitch extends StatelessWidget {
  const FeatureGateSwitch({
    super.key,
    required this.id,
    required this.on,
    required this.off,
  });

  final String id;
  final Widget on;
  final Widget off;

  @override
  Widget build(BuildContext context) {
    final features = context.services<EditorCustomization>().features;
    return SignalBuilder(
      builder: (context) =>
          features.value.mode(id) == FeatureMode.on ? on : off,
    );
  }
}
