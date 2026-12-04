// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../controller.dart';
import 'engine_host.dart';

/// The engine's preview: the web view the engine runs in. Place it once per
/// controller; it keeps its engine when it moves between layouts.
class EngineView extends StatelessWidget {
  const EngineView({
    super.key,
    required this.controller,
    this.background = const Color(0x00000000),
  });

  final EditorController controller;

  /// Shown until the engine paints, and behind its letterbox.
  final Color background;

  @override
  Widget build(BuildContext context) {
    final host = controller.services<EngineHost>();
    return ColoredBox(
      color: background,
      child: SignalBuilder(
        builder: (context) =>
            host.serving.value ? host.buildView() : const SizedBox.expand(),
      ),
    );
  }
}
