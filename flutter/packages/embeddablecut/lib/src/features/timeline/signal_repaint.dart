// SPDX-License-Identifier: MIT
//
// The seam between signals and Flutter's paint phase: a painter's `repaint`
// that fires when what it reads changes, so a playhead or a scrolled track
// repaints without any widget rebuilding.

import 'package:flutter/foundation.dart';
import 'package:signals/signals.dart';

/// Notifies its listeners whenever [read] would read something new. It
/// subscribes only while listened to, so a painter off screen costs nothing.
class SignalRepaint implements Listenable {
  SignalRepaint(this.read);

  /// Reads every signal a paint depends on.
  final void Function() read;

  final _listeners = <VoidCallback>[];
  EffectCleanup? _stop;

  @override
  void addListener(VoidCallback listener) {
    _listeners.add(listener);
    if (_stop != null) return;
    var first = true;
    _stop = effect(() {
      read();
      if (first) {
        first = false;
        return;
      }
      untracked(() {
        for (final listener in [..._listeners]) {
          listener();
        }
      });
    });
  }

  @override
  void removeListener(VoidCallback listener) {
    _listeners.remove(listener);
    if (_listeners.isEmpty) {
      _stop?.call();
      _stop = null;
    }
  }
}
