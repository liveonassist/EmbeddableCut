// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../editor_scope.dart';
import '../inspector_service.dart';

/// Builds from one section's model, and draws nothing while there is none
/// (nothing it applies to is selected). Rebuilds only when that model does.
class ModelSection extends StatelessWidget {
  const ModelSection({super.key, required this.section, required this.builder});

  final String section;
  final Widget Function(
    BuildContext context,
    InspectorService inspector,
    Json model,
  )
  builder;

  @override
  Widget build(BuildContext context) {
    final inspector = context.services<InspectorService>();
    return SignalBuilder(
      builder: (context) {
        final model = inspector.model(section).value;
        if (model == null) return const SizedBox.shrink();
        return builder(context, inspector, model);
      },
    );
  }
}

extension InspectorEdits on InspectorService {
  /// The pair a dragging control needs: preview each value, commit the last.
  ({ValueChanged<double> live, ValueChanged<double> commit}) numberEdit(
    String op,
    Json Function(double value) args,
  ) => (
    live: (value) => live(op, args(value)),
    commit: (value) => fireAndForget(commit(op, args(value))),
  );

  /// Commits [op] without a preview first: a button, a select.
  void run(String op, [Json args = const {}]) =>
      fireAndForget(commit(op, args));
}

List<String> idsOf(Json model, [String key = 'itemIds']) => model.strings(key);

/// A model's per-item values (`{id: number}`), for keyframes per item.
Map<String, double>? valuesOf(Json? values) => values == null
    ? null
    : {
        for (final MapEntry(:key, :value) in values.entries)
          if (value is num) key: value.toDouble(),
      };
