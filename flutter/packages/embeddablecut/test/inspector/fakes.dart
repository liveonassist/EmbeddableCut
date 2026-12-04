// SPDX-License-Identifier: MIT

import 'package:embeddablecut/src/features/inspector/inspector_service.dart';
import 'package:embeddablecut/src/models/timeline.dart';
import 'package:signals/signals.dart';

class FakeBackend implements InspectorBackend {
  final calls = <(String, Map<String, Object?>)>[];
  final _handlers = <String, List<void Function(Object?)>>{};

  @override
  final ready = signal(false);

  @override
  Future<Object?> call(String method, [Object? params]) async {
    calls.add((method, (params as Map?)?.cast<String, Object?>() ?? const {}));
    return null;
  }

  @override
  void Function() on(String event, void Function(Object? payload) handler) {
    (_handlers[event] ??= []).add(handler);
    return () => _handlers[event]?.remove(handler);
  }

  void emit(String event, Object? payload) {
    for (final handler in [...?_handlers[event]]) {
      handler(payload);
    }
  }

  Iterable<Map<String, Object?>> sent(String method, String op) => calls
      .where((call) => call.$1 == method && call.$2['op'] == op)
      .map((call) => call.$2);
}

TimelineItem item(
  String id, {
  String type = 'video',
  int from = 0,
  int duration = 60,
  String label = '',
  String? linkedGroupId,
}) => TimelineItem({
  'id': id,
  'type': type,
  'trackId': 't',
  'from': from,
  'durationInFrames': duration,
  'label': label,
  'linkedGroupId': ?linkedGroupId,
});
