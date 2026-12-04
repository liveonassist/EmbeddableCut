// SPDX-License-Identifier: MIT

import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:signals/signals.dart';

import '../../controller.dart';
import '../../host/customization.dart';

/// Saves through the host's `save` action as the web does: every
/// `autoSaveInterval` minutes while there are unsaved changes (`auto`), and,
/// as only a phone needs, when the app goes to the background (`leave`):
/// a backgrounded app may be killed without another word.
class AutoSave {
  AutoSave(this._controller, this._customization) {
    _lifecycle = AppLifecycleListener(onHide: () => _save(SaveTrigger.leave));
    _stop = effect(() {
      final minutes =
          (_controller.state.settings.value['autoSaveInterval'] as num?) ?? 5;
      final dirty = _controller.state.isDirty.value;
      _timer?.cancel();
      _timer = minutes > 0 && dirty
          ? Timer(
              Duration(seconds: (minutes * 60).round()),
              () => _save(SaveTrigger.auto),
            )
          : null;
    });
  }

  final EditorController _controller;
  final EditorCustomization _customization;
  late final AppLifecycleListener _lifecycle;
  late final void Function() _stop;
  Timer? _timer;
  var _saving = false;

  Future<void> _save(SaveTrigger trigger) async {
    final save = _customization.actions.value.save;
    if (save == null || _saving || !_controller.state.isDirty.value) return;
    _saving = true;
    try {
      await save.run(_controller, trigger);
    } catch (_) {
      // The host's own failure; its Save button reports one the user asked for.
    } finally {
      _saving = false;
    }
  }

  void dispose() {
    _stop();
    _timer?.cancel();
    _lifecycle.dispose();
  }
}
