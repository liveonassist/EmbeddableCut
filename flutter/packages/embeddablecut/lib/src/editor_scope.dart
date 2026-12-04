// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:get_it/get_it.dart';

import 'controller.dart';
import 'engine/engine_state.dart';

/// The editor below `EmbeddableCutEditor`: its controller and services. The
/// SDK's one InheritedWidget; it never changes while the editor lives, so
/// nothing rebuilds on it. State is read from signals.
class EditorScope extends InheritedWidget {
  const EditorScope({
    super.key,
    required this.controller,
    required super.child,
  });

  final EditorController controller;

  static EditorController of(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<EditorScope>();
    assert(scope != null, 'No EditorScope above this widget');
    return scope!.controller;
  }

  @override
  bool updateShouldNotify(EditorScope oldWidget) =>
      controller != oldWidget.controller;
}

extension EditorContext on BuildContext {
  EditorController get editor => EditorScope.of(this);
  EngineState get engine => EditorScope.of(this).state;
  GetIt get services => EditorScope.of(this).services;
}
